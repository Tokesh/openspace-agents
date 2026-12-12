#!/usr/bin/env node
// Agent Office — локальный сервер. Без зависимостей, нужен только Node 18+.
// Запуск:  node server.js          (по-настоящему)
//          node server.js --demo   (фейковые новости и запуски, ничего не выполняет)

const http = require('http');
const fs = require('fs');
const path = require('path');
const { spawn, execFile } = require('child_process');

const ROOT = __dirname;
const DEMO = process.argv.includes('--demo');
const CONFIG_PATH = process.env.CONFIG_PATH || path.join(ROOT, 'config.json');
const AGENTS_DIR = process.env.AGENTS_DIR || path.join(ROOT, 'agents');
const RUNS_DIR = process.env.RUNS_DIR || path.join(ROOT, 'runs');
const PUBLIC_DIR = path.join(ROOT, 'public');

// Первый запуск: папки agents/ ещё нет — кладём туда примеры из examples/agents
if (!fs.existsSync(AGENTS_DIR)) {
  fs.mkdirSync(AGENTS_DIR, { recursive: true });
  const ex = path.join(ROOT, 'examples', 'agents');
  for (const f of fs.existsSync(ex) ? fs.readdirSync(ex) : []) {
    if (f.endsWith('.md')) fs.copyFileSync(path.join(ex, f), path.join(AGENTS_DIR, f));
  }
}
fs.mkdirSync(RUNS_DIR, { recursive: true });

function loadConfig() {
  const defaults = {
    port: 4777,
    githubToken: '',
    repos: [],
    claudeCommand: 'claude',
    newsRefreshSeconds: 120,
    issuesSinceDays: 7,
  };
  try {
    return { ...defaults, ...JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8')) };
  } catch {
    return defaults;
  }
}
let config = loadConfig();
if (process.env.PORT) config.port = Number(process.env.PORT);
// в демо без настроек показываем новости одного репозитория, чтобы было на что посмотреть
if (DEMO && !config.repos.length) config.repos = ['opensearch-project/opensearch-api-specification'];

// ---------- Репозитории ----------
// Список хранится в config.json (поле repos). Меняется из интерфейса; остальные поля файла
// (токен и т.д.) не трогаем. В демо-режиме список живёт только в памяти.

// owner/name, https://github.com/owner/name, git@github.com:owner/name.git -> owner/name
function normalizeRepo(input) {
  const s = String(input || '').trim()
    .replace(/^(https?:\/\/)?(www\.)?github\.com[/:]/i, '')
    .replace(/^git@github\.com:/i, '')
    .replace(/\.git$/i, '');
  const m = s.match(/^([A-Za-z0-9-]{1,39})\/([A-Za-z0-9._-]{1,100})(?:[/?#].*)?$/);
  return m && !/^\.+$/.test(m[2]) ? `${m[1]}/${m[2]}` : null;
}

function saveRepos(repos) {
  config.repos = repos;
  newsCache = { at: 0, data: null };
  if (DEMO) return;
  let raw = {};
  try { raw = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8')); } catch {}
  raw.repos = repos;
  fs.writeFileSync(CONFIG_PATH, JSON.stringify(raw, null, 2) + '\n');
}

async function addRepo(input) {
  let repo = normalizeRepo(input);
  if (!repo) throw Object.assign(new Error('Не похоже на репозиторий. Нужно в виде owner/name или ссылкой на GitHub.'), { status: 400 });
  if (!DEMO) {
    // проверяем, что репозиторий существует, и берём точное написание имени
    try { repo = (await gh(`/repos/${repo}`)).full_name || repo; }
    catch (e) {
      if (/GitHub 404/.test(e.message)) throw Object.assign(new Error(`На GitHub нет репозитория ${repo} (или к нему нет доступа у токена).`), { status: 404 });
      // нет токена или нет сети — добавляем без проверки, новости потом сами покажут ошибку
    }
  }
  const lower = repo.toLowerCase();
  if (!config.repos.some((r) => r.toLowerCase() === lower)) saveRepos([...config.repos, repo]);
  return repo;
}

function removeRepo(input) {
  const repo = normalizeRepo(input) || String(input);
  saveRepos(config.repos.filter((r) => r.toLowerCase() !== repo.toLowerCase()));
}

// ---------- Агенты: файлы agents/*.md ----------

function parseAgentFile(file) {
  const raw = fs.readFileSync(path.join(AGENTS_DIR, file), 'utf8');
  const meta = {};
  let body = raw;
  const m = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  if (m) {
    body = m[2];
    for (const line of m[1].split(/\r?\n/)) {
      const kv = line.match(/^\s*([A-Za-z_]+)\s*:\s*(.*)$/);
      if (kv) {
        // снимаем кавычки, только если ими обёрнуто всё значение: name: "Триажёр" -> Триажёр,
        // а command: bash -c 'echo hi' остаётся как есть
        let v = kv[2].trim();
        const q = v.match(/^(["'])(.*)\1$/);
        if (q && !q[2].includes(q[1])) v = q[2];
        meta[kv[1]] = v;
      }
    }
  }
  const id = file.replace(/\.md$/, '');
  return {
    id,
    name: meta.name || id,
    role: meta.role || '',
    color: meta.color || '#4f8ef7',
    // type: claude (по умолчанию) — запускает Claude Code с промптом;
    //       script — запускает команду из поля command
    type: meta.type === 'script' ? 'script' : 'claude',
    skill: meta.skill || '',
    command: meta.command || '',
    cwd: meta.cwd || '',
    allowedTools: meta.allowedTools || '',
    // interactive: true — скрипт задаёт вопросы, на них можно отвечать из офиса
    interactive: /^(true|yes|да|1)$/i.test(meta.interactive || ''),
    prompt: body.trim(),
  };
}

function listAgents() {
  return fs
    .readdirSync(AGENTS_DIR)
    .filter((f) => f.endsWith('.md'))
    .sort()
    .map(parseAgentFile);
}

function expandHome(p) {
  if (!p) return p;
  return p.startsWith('~') ? path.join(process.env.HOME || '', p.slice(1)) : p;
}

// ---------- Запуски ----------

// Учебный интерактивный скрипт для демо: выглядит как apply-triage.sh, но ничего не делает
const DEMO_ASK_SCRIPT = `
const rl = require('readline').createInterface({ input: process.stdin });
const R = 'opensearch-project/opensearch-api-specification';
const plans = [
  { n: 1392, title: '[BUG] Synonym token filter expand, lenient and updateable are declared boolean, but settings responses return strings',
    sum: 'bug: expand/lenient/updateable объявлены boolean, а GET _settings отдаёт строки; фикс в открытом PR #1393', add: ['bug'], rm: ['untriaged'], action: 'none', conf: 'high' },
  { n: 1376, title: 'eslint-plugin-4.4.0.tgz: 1 vulnerabilities (highest severity is: 5.3)',
    sum: 'уязвимость в dev-зависимости линтера, к спецификации не относится', add: ['maintenance'], rm: ['untriaged'], action: 'comment', conf: 'medium',
    comment: 'Thanks! This is a dev-only dependency used by the linter.\\nWe will pick it up in the next dependency bump.' },
];
let i = 0;
const ask = () => {
  if (i >= plans.length) { console.log('Очередь: triage/TODO.md'); rl.close(); return; }
  const p = plans[i];
  const out = ['#' + p.n + ' ' + p.title, '  https://github.com/' + R + '/issues/' + p.n, '  ' + p.sum,
    '  лейблы: +' + (p.add.join(', +') || '—') + '  −' + (p.rm.join(', −') || '—'), '  действие: ' + p.action, '  уверенность: ' + p.conf];
  if (p.comment) { out.push('  комментарий:'); p.comment.split('\\n').forEach((l) => out.push('    | ' + l)); }
  console.log(out.join('\\n'));
  process.stdout.write('  Применить? [y/N] ');
};
rl.on('line', (ans) => {
  const yes = ['y', 'yes', 'д', 'да'].includes(ans.trim().toLowerCase());
  console.log('#' + plans[i].n + ': ' + (yes ? 'применено (демо, в GitHub ничего не ушло)' : 'пропущено') + '\\n');
  i++; ask();
});
rl.on('close', () => { if (i < plans.length) console.log('(ответов больше нет — остальное пропущено)'); process.exit(0); });
console.log('К применению: ' + plans.map((p) => p.n).join(' '));
ask();
`;

const runs = {}; // agentId -> { status, startedAt, finishedAt, output, logFile }

function runAgent(agent) {
  if (runs[agent.id] && runs[agent.id].status === 'working') {
    throw new Error('Этот сотрудник уже работает');
  }
  const startedAt = new Date();
  const stamp = startedAt.toISOString().replace(/[:.]/g, '-');
  const logFile = path.join(RUNS_DIR, `${agent.id}-${stamp}.log`);
  const state = { status: 'working', startedAt: startedAt.toISOString(), finishedAt: null, output: '', logFile: path.basename(logFile) };
  runs[agent.id] = state;

  const append = (chunk) => {
    const s = chunk.toString();
    state.output += s;
    if (state.output.length > 200000) state.output = state.output.slice(-200000);
    fs.appendFileSync(logFile, s);
    if (agent.interactive) watchForQuestion();
  };
  // Интерактивный скрипт «ждёт ответа», если замолчал на недописанной строке:
  // так выглядит любой вопрос вроде «Применить? [y/N] » — курсор остаётся после него.
  let quietTimer = null;
  const watchForQuestion = () => {
    state.waiting = false; state.prompt = '';
    clearTimeout(quietTimer);
    quietTimer = setTimeout(() => {
      if (state.status !== 'working' || state.output.endsWith('\n') || !state.output.length) return;
      state.waiting = true;
      state.prompt = state.output.slice(state.output.lastIndexOf('\n') + 1).trim();
      state.askedAt = new Date().toISOString();
    }, 350);
    quietTimer.unref();
  };
  const finish = (ok, note) => {
    clearTimeout(quietTimer); state.waiting = false; state.prompt = '';
    if (note) append(note);
    state.status = ok ? 'done' : 'error';
    state.finishedAt = new Date().toISOString();
  };

  if (DEMO && !agent.interactive) {
    const lines = [
      `Демо-режим: ничего не запускается по-настоящему.\n`,
      agent.type === 'script' ? `$ ${agent.command}\n` : `$ claude -p "${agent.prompt.slice(0, 60)}…"\n`,
      'Читаю репозиторий…\n',
      'Нашёл 3 новых issue, разбираю…\n',
      'Готово: 2 помечены как bug, 1 — дубликат #812.\n',
    ];
    lines.forEach((l, i) => setTimeout(() => append(l), 900 * (i + 1)));
    setTimeout(() => finish(true), 900 * (lines.length + 1));
    return state;
  }

  let child;
  const cwd = expandHome(agent.cwd) || process.env.HOME || ROOT;
  if (DEMO) {
    // демо для интерактивных: учебный скрипт с планом и вопросом, в GitHub ничего не уходит
    append(`Демо-режим: учебный скрипт с вопросами, в GitHub ничего не уходит.\n$ ${agent.command}\n`);
    child = spawn(process.execPath, ['-e', DEMO_ASK_SCRIPT], { detached: true, stdio: ['pipe', 'pipe', 'pipe'] });
  } else if (!fs.existsSync(cwd)) {
    finish(false, `Папка не найдена: ${cwd}\n`);
    return state;
  }

  if (child) {
    // уже запущен учебный демо-скрипт
  } else if (agent.type === 'script') {
    if (!agent.command) {
      finish(false, 'У скрипта не заполнено поле command\n');
      return state;
    }
    append(`$ ${agent.command}\n`);
    child = spawn(agent.command, { cwd, shell: true, env: process.env, detached: true, stdio: [agent.interactive ? 'pipe' : 'ignore', 'pipe', 'pipe'] });
  } else {
    let prompt = agent.prompt;
    if (agent.skill) prompt = `Используй скилл ${agent.skill}.\n\n${prompt}`;
    const args = ['-p', prompt];
    if (agent.allowedTools) args.push('--allowedTools', agent.allowedTools);
    append(`$ ${config.claudeCommand} -p "…" ${agent.allowedTools ? '--allowedTools ' + agent.allowedTools : ''}\n(папка: ${cwd})\n\n`);
    child = spawn(config.claudeCommand, args, { cwd, env: process.env, detached: true, stdio: [agent.interactive ? 'pipe' : 'ignore', 'pipe', 'pipe'] });
  }

  child.stdout.on('data', append);
  child.stderr.on('data', append);
  child.on('error', (e) =>
    finish(false, `\nНе удалось запустить: ${e.message}\n` +
      (e.code === 'ENOENT' && agent.type !== 'script' ? 'Похоже, Claude Code не установлен или не в PATH. Укажи полный путь в config.json → claudeCommand.\n' : ''))
  );
  const header = state.output.length;
  child.on('close', (code) => {
    const silent = state.output.length === header;
    if (state.status === 'working') finish(code === 0, code === 0 ? (silent ? '(команда ничего не вывела: значит, показывать нечего)\n' : '') : `\n(код выхода ${code})\n`);
  });
  state.pid = child.pid;
  state._child = child;
  state.interactive = agent.interactive;
  if (child.stdin) child.stdin.on('error', () => {}); // скрипт закрылся раньше, чем мы ответили — не падаем
  return state;
}

// Ответ на вопрос интерактивного скрипта: пишем строку ему на вход и в лог
function answerAgent(id, text) {
  const st = runs[id];
  if (!st || st.status !== 'working') throw new Error('Сотрудник сейчас не работает');
  if (!st._child || !st._child.stdin) throw new Error('Этот скрипт не принимает ответы. Включи «Скрипт задаёт вопросы» в настройках сотрудника.');
  const line = String(text ?? '').replace(/[\r\n]+/g, ' ');
  st._child.stdin.write(line + '\n');
  st.output += `${line}\n`;
  try { fs.appendFileSync(path.join(RUNS_DIR, st.logFile), `${line}\n`); } catch {}
  st.waiting = false; st.prompt = '';
}

// Каждый запуск живёт в своей группе процессов (detached), поэтому остановка
// гасит не только скрипт, но и всё, что он запустил: claude, docker, xargs-потоки.
function killTree(child, signal) {
  try { process.kill(-child.pid, signal); } catch { try { child.kill(signal); } catch {} }
}
function stopAgent(id, note = '\n(остановлено вручную)\n') {
  const st = runs[id];
  if (st && st.status === 'working' && st._child) {
    const child = st._child;
    killTree(child, 'SIGTERM');
    setTimeout(() => { if (child.exitCode === null && child.signalCode === null) killTree(child, 'SIGKILL'); }, 5000).unref();
    st.status = 'error';
    st.finishedAt = new Date().toISOString();
    st.output += note;
  }
}
// Офис закрывают (Ctrl+C) — останавливаем и всё, что он запустил, чтобы ничего не осталось работать в фоне
let shuttingDown = false;
function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  const active = Object.keys(runs).filter((id) => runs[id].status === 'working');
  if (active.length) console.log(`\n  Останавливаю запущенное: ${active.join(', ')}`);
  active.forEach((id) => stopAgent(id, '\n(остановлено: офис закрыли)\n'));
  setTimeout(() => process.exit(0), active.length ? 600 : 0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

function publicRun(st) {
  if (!st) return null;
  const { _child, ...rest } = st;
  return rest;
}

// ---------- Новости GitHub ----------

let cachedToken = null;
function getToken() {
  return new Promise((resolve) => {
    const t = config.githubToken || process.env.GITHUB_TOKEN || process.env.GH_TOKEN;
    if (t) return resolve(t);
    if (cachedToken) return resolve(cachedToken);
    // Пробуем взять токен из GitHub CLI (gh auth login)
    execFile('gh', ['auth', 'token'], (err, out) => {
      cachedToken = err ? null : out.trim() || null;
      resolve(cachedToken);
    });
  });
}

async function gh(url, opts = {}) {
  const token = await getToken();
  if (!token) throw new Error('NO_TOKEN');
  const res = await fetch(url.startsWith('http') ? url : `https://api.github.com${url}`, {
    ...opts,
    headers: {
      Accept: 'application/vnd.github+json',
      Authorization: `Bearer ${token}`,
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'agent-office',
      ...(opts.headers || {}),
    },
  });
  if (res.status === 205 || res.status === 204) return null;
  if (res.status === 401) throw new Error('BAD_TOKEN');
  if (!res.ok) throw new Error(`GitHub ${res.status}: ${(await res.text()).slice(0, 200)}`);
  return res.json();
}

const REASONS = {
  author: { label: 'Ответ на твой PR/issue', kind: 'mine' },
  comment: { label: 'Новый комментарий в обсуждении', kind: 'reviewed' },
  review_requested: { label: 'Просят твоё ревью', kind: 'action' },
  mention: { label: 'Тебя упомянули', kind: 'action' },
  team_mention: { label: 'Упомянули твою команду', kind: 'action' },
  assign: { label: 'Тебя назначили', kind: 'action' },
  state_change: { label: 'Статус изменился', kind: 'reviewed' },
  subscribed: { label: 'Новое в репозитории', kind: 'repo' },
  manual: { label: 'Ты подписан', kind: 'repo' },
  ci_activity: { label: 'CI', kind: 'repo' },
};

function apiToHtml(apiUrl, repoFull) {
  if (!apiUrl) return `https://github.com/${repoFull}`;
  return apiUrl
    .replace('https://api.github.com/repos/', 'https://github.com/')
    .replace('/pulls/', '/pull/')
    .replace('/commits/', '/commit/');
}

let newsCache = { at: 0, data: null };

async function fetchNews(force) {
  if (DEMO) return demoNews();
  const maxAge = (config.newsRefreshSeconds || 120) * 1000;
  if (!force && newsCache.data && Date.now() - newsCache.at < maxAge) return newsCache.data;

  const items = [];
  const errors = [];
  try {
    const notifs = await gh('/notifications?all=false&per_page=50');
    for (const n of notifs) {
      const r = REASONS[n.reason] || { label: n.reason, kind: 'repo' };
      if (config.repos.length && !config.repos.includes(n.repository.full_name) && r.kind === 'repo') continue;
      items.push({
        id: 'n' + n.id,
        threadId: n.id,
        source: 'notification',
        kind: r.kind,
        label: r.label,
        type: n.subject.type, // PullRequest | Issue | ...
        title: n.subject.title,
        repo: n.repository.full_name,
        url: apiToHtml(n.subject.url, n.repository.full_name),
        updatedAt: n.updated_at,
        unread: n.unread,
      });
    }
  } catch (e) {
    errors.push(['NO_TOKEN', 'BAD_TOKEN'].includes(e.message) ? 'NO_TOKEN' : 'Уведомления: ' + e.message);
  }

  const since = new Date(Date.now() - (config.issuesSinceDays || 7) * 86400000).toISOString();
  for (const repo of config.repos) {
    try {
      const issues = await gh(`/repos/${repo}/issues?state=open&sort=created&direction=desc&per_page=20&since=${since}`);
      for (const is of issues) {
        if (is.pull_request) continue;
        if (is.created_at < since) continue;
        items.push({
          id: 'i' + is.id,
          source: 'issue',
          kind: 'issue',
          label: 'Новый issue',
          type: 'Issue',
          title: `#${is.number} ${is.title}`,
          repo,
          url: is.html_url,
          updatedAt: is.created_at,
          author: is.user && is.user.login,
          unread: true,
        });
      }
    } catch (e) {
      if (!['NO_TOKEN', 'BAD_TOKEN'].includes(e.message)) errors.push(`${repo}: ${e.message}`);
      else if (!errors.includes('NO_TOKEN')) errors.push('NO_TOKEN');
    }
  }

  items.sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1));
  const data = { items, errors, fetchedAt: new Date().toISOString() };
  newsCache = { at: Date.now(), data };
  return data;
}

function demoNews() {
  const now = Date.now();
  const ago = (m) => new Date(now - m * 60000).toISOString();
  const items = [];
  config.repos.forEach((R, idx) => {
    if (R === 'opensearch-project/opensearch-api-specification') {
      items.push(
        { id: 'd1', threadId: 'd1', source: 'notification', kind: 'mine', label: 'Ответ на твой PR/issue', type: 'PullRequest', title: 'Add missing params to cat.indices', repo: R, url: `https://github.com/${R}/pulls`, updatedAt: ago(12), unread: true },
        { id: 'd2', threadId: 'd2', source: 'notification', kind: 'reviewed', label: 'Новый комментарий в обсуждении', type: 'PullRequest', title: 'Fix search_pipeline response schema', repo: R, url: `https://github.com/${R}/pulls`, updatedAt: ago(48), unread: true },
        { id: 'd3', source: 'issue', kind: 'issue', label: 'Новый issue', type: 'Issue', title: '#999 [BUG] knn query missing from spec', repo: R, url: `https://github.com/${R}/issues`, updatedAt: ago(95), author: 'someone', unread: true },
        { id: 'd4', threadId: 'd4', source: 'notification', kind: 'action', label: 'Просят твоё ревью', type: 'PullRequest', title: 'Update ml-commons namespace', repo: R, url: `https://github.com/${R}/pulls`, updatedAt: ago(200), unread: true },
        { id: 'd5', source: 'issue', kind: 'issue', label: 'Новый issue', type: 'Issue', title: '#1001 Document _plugins/_flow_framework', repo: R, url: `https://github.com/${R}/issues`, updatedAt: ago(600), author: 'contributor', unread: true },
      );
      return;
    }
    // для любых других репозиториев — пара выдуманных новостей, чтобы было видно фильтр
    const key = R.toLowerCase().replace(/[^a-z0-9]+/g, '-');
    items.push(
      { id: `d-${key}-1`, source: 'issue', kind: 'issue', label: 'Новый issue', type: 'Issue', title: `#${100 + idx * 7} Demo issue in ${R.split('/')[1]}`, repo: R, url: `https://github.com/${R}/issues`, updatedAt: ago(30 + idx * 25), author: 'demo-user', unread: true },
      { id: `d-${key}-2`, threadId: `d-${key}-2`, source: 'notification', kind: 'reviewed', label: 'Новый комментарий в обсуждении', type: 'PullRequest', title: `Demo PR discussion in ${R.split('/')[1]}`, repo: R, url: `https://github.com/${R}/pulls`, updatedAt: ago(140 + idx * 40), unread: true },
    );
  });
  items.sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1));
  return { items, errors: [], fetchedAt: new Date().toISOString(), demo: true };
}

// ---------- Прочитанное ----------
// GitHub умеет помечать прочитанными только уведомления. Новые issues из репозитория
// офис помечает сам и хранит отметки в файле .read-news.json рядом с server.js.
const READ_FILE = process.env.READ_FILE || path.join(ROOT, '.read-news.json');
let readIds = new Set();
try { readIds = new Set(JSON.parse(fs.readFileSync(READ_FILE, 'utf8'))); } catch {}
function saveRead() {
  const list = [...readIds].slice(-3000); // храним последние, чтобы файл не рос бесконечно
  readIds = new Set(list);
  fs.writeFileSync(READ_FILE, JSON.stringify(list));
}
function withRead(data) {
  return { ...data, items: data.items.map((i) => ({ ...i, unread: i.unread && !readIds.has(i.id) })) };
}
async function currentItems() {
  return (DEMO ? demoNews() : newsCache.data || (await fetchNews(false))).items;
}

async function markRead(ids) {
  const items = await currentItems();
  const errors = [];
  for (const id of ids) {
    readIds.add(id);
    const item = items.find((i) => i.id === id);
    // уведомление отмечаем прочитанным и на самом GitHub
    if (!DEMO && item && item.threadId) {
      try { await gh(`/notifications/threads/${encodeURIComponent(item.threadId)}`, { method: 'PATCH' }); }
      catch (e) { errors.push(e.message); }
    }
  }
  saveRead();
  return errors;
}

// ---------- HTTP ----------

// Версия интерфейса: меняется при перезапуске сервера и при изменении файлов в public/.
// Открытая вкладка сверяет её и сама перезагружается — старый код в браузере не остаётся.
const BOOT = Date.now().toString(36);
function buildId() {
  let latest = 0;
  for (const f of fs.readdirSync(PUBLIC_DIR)) { try { latest = Math.max(latest, fs.statSync(path.join(PUBLIC_DIR, f)).mtimeMs); } catch {} }
  return `${BOOT}-${Math.round(latest).toString(36)}`;
}

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.png': 'image/png', '.svg': 'image/svg+xml' };

function send(res, code, obj) {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(obj));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let b = '';
    req.on('data', (c) => {
      b += c;
      if (b.length > 1e6) reject(new Error('too big'));
    });
    req.on('end', () => {
      try {
        resolve(b ? JSON.parse(b) : {});
      } catch (e) {
        reject(e);
      }
    });
  });
}

const slug = (s) =>
  String(s)
    .toLowerCase()
    .replace(/[^a-z0-9а-яё]+/gi, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 40) || 'agent';

function serializeAgent(a) {
  const fm = ['---', `name: ${a.name}`];
  if (a.role) fm.push(`role: ${a.role}`);
  fm.push(`color: ${a.color || '#4f8ef7'}`);
  fm.push(`type: ${a.type === 'script' ? 'script' : 'claude'}`);
  if (a.skill) fm.push(`skill: ${a.skill}`);
  if (a.command) fm.push(`command: ${a.command}`);
  if (a.cwd) fm.push(`cwd: ${a.cwd}`);
  if (a.allowedTools) fm.push(`allowedTools: ${a.allowedTools}`);
  if (a.interactive === true || a.interactive === 'true' || a.interactive === 'on') fm.push('interactive: true');
  fm.push('---', '', (a.prompt || '').trim(), '');
  return fm.join('\n');
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const p = url.pathname;

  // Защита: изменяющие запросы только со своей страницы (кастомный заголовок не отправить с чужого сайта без CORS)
  if (req.method !== 'GET' && req.headers['x-agent-office'] !== '1') return send(res, 403, { error: 'forbidden' });

  try {
    if (p === '/api/state' && req.method === 'GET') {
      const agents = listAgents().map((a) => ({ ...a, run: publicRun(runs[a.id]) }));
      return send(res, 200, { agents, demo: DEMO, repos: config.repos, build: buildId() });
    }
    if (p === '/api/news' && req.method === 'GET') {
      return send(res, 200, withRead(await fetchNews(url.searchParams.get('force') === '1')));
    }
    let m;
    if ((m = p.match(/^\/api\/agents\/([^/]+)\/run$/)) && req.method === 'POST') {
      const agent = listAgents().find((a) => a.id === m[1]);
      if (!agent) return send(res, 404, { error: 'Нет такого сотрудника' });
      return send(res, 200, { run: publicRun(runAgent(agent)) });
    }
    if ((m = p.match(/^\/api\/agents\/([^/]+)\/stop$/)) && req.method === 'POST') {
      stopAgent(m[1]);
      return send(res, 200, { ok: true });
    }
    if ((m = p.match(/^\/api\/agents\/([^/]+)\/input$/)) && req.method === 'POST') {
      const body = await readBody(req);
      try { answerAgent(m[1], body.text); } catch (e) { return send(res, 409, { error: e.message }); }
      return send(res, 200, { ok: true });
    }
    if (p === '/api/agents' && req.method === 'POST') {
      const a = await readBody(req);
      if (!a.name) return send(res, 400, { error: 'Нужно имя' });
      let id = a.id || slug(a.name);
      const file = path.join(AGENTS_DIR, `${id}.md`);
      if (!a.id && fs.existsSync(file)) id = `${id}-${Date.now().toString(36)}`;
      fs.writeFileSync(path.join(AGENTS_DIR, `${id}.md`), serializeAgent(a));
      return send(res, 200, { id });
    }
    if ((m = p.match(/^\/api\/agents\/([^/]+)$/)) && req.method === 'DELETE') {
      const file = path.join(AGENTS_DIR, `${path.basename(m[1])}.md`);
      if (fs.existsSync(file)) {
        // не удаляем насовсем — переносим в agents/_archive
        fs.mkdirSync(path.join(AGENTS_DIR, '_archive'), { recursive: true });
        fs.renameSync(file, path.join(AGENTS_DIR, '_archive', path.basename(file)));
      }
      return send(res, 200, { ok: true });
    }
    if (p === '/api/repos' && req.method === 'GET') return send(res, 200, { repos: config.repos });
    if (p === '/api/repos' && req.method === 'POST') {
      const body = await readBody(req);
      try { const repo = await addRepo(body.repo); return send(res, 200, { repo, repos: config.repos }); }
      catch (e) { return send(res, e.status || 500, { error: e.message }); }
    }
    if (p === '/api/repos/remove' && req.method === 'POST') {
      const body = await readBody(req);
      removeRepo(body.repo);
      return send(res, 200, { repos: config.repos });
    }
    if (p === '/api/news/read-all' && req.method === 'POST') {
      // можно передать ids — тогда отмечаются только они (например, все новости одного репозитория)
      const body = await readBody(req).catch(() => ({}));
      const want = Array.isArray(body && body.ids) ? new Set(body.ids) : null;
      const ids = withRead({ items: await currentItems() }).items.filter((i) => i.unread && (!want || want.has(i.id))).map((i) => i.id);
      const errors = await markRead(ids);
      return send(res, 200, { ok: true, count: ids.length, errors });
    }
    if ((m = p.match(/^\/api\/news\/([^/]+)\/read$/)) && req.method === 'POST') {
      const errors = await markRead([decodeURIComponent(m[1])]);
      return send(res, 200, { ok: true, errors });
    }

    // статика
    let filePath = path.join(PUBLIC_DIR, p === '/' ? 'index.html' : path.normalize(p).replace(/^(\.\.[/\\])+/, ''));
    if (!filePath.startsWith(PUBLIC_DIR) || !fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
      res.writeHead(404);
      return res.end('not found');
    }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(filePath)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    fs.createReadStream(filePath).pipe(res);
  } catch (e) {
    send(res, 500, { error: e.message });
  }
});

server.listen(config.port, '127.0.0.1', () => {
  console.log(`\n  🏢 Agent Office${DEMO ? ' (демо)' : ''}: http://localhost:${config.port}\n`);
});
