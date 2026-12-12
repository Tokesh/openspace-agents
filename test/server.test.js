// Тесты сервера: запускаем его в демо-режиме на отдельном порту и стучимся в API.
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('child_process');
const path = require('path');
const os = require('os');

const PORT = 4799;
const BASE = `http://127.0.0.1:${PORT}`;
const H = { 'Content-Type': 'application/json', 'X-Agent-Office': '1' };
let server;
const TMP = require('fs').mkdtempSync(path.join(os.tmpdir(), 'agent-office-test-'));
const READ_FILE = path.join(TMP, 'read.json');

test.before(async () => {
  server = spawn(process.execPath, [path.join(__dirname, '..', 'server.js'), '--demo'], { env: { ...process.env, PORT: String(PORT), RUNS_DIR: path.join(TMP, 'runs'), READ_FILE, AGENTS_DIR: path.join(TMP, 'agents'), CONFIG_PATH: path.join(TMP, 'config.json') }, stdio: 'ignore' });
  for (let i = 0; i < 50; i++) {
    try { await fetch(BASE + '/api/state'); return; } catch { await new Promise((r) => setTimeout(r, 100)); }
  }
  throw new Error('сервер не запустился');
});
test.after(() => { server && server.kill(); require('fs').rmSync(TMP, { recursive: true, force: true }); });

test('при первом запуске в офисе появляются сотрудники-примеры', async () => {
  const s = await (await fetch(BASE + '/api/state')).json();
  assert.deepEqual(s.agents.map((a) => a.id).sort(), ['asker', 'courier', 'reviewer']);
});

test('отдаёт список сотрудников из папки agents/', async () => {
  const s = await (await fetch(BASE + '/api/state')).json();
  assert.ok(Array.isArray(s.agents) && s.agents.length > 0, 'нет сотрудников');
  for (const a of s.agents) {
    assert.ok(a.id && a.name, `у сотрудника нет id или имени: ${JSON.stringify(a)}`);
    assert.ok(['claude', 'script'].includes(a.type), `неизвестный тип ${a.type}`);
  }
});

test('чужой сайт не может запустить агента (нужен заголовок X-Agent-Office)', async () => {
  const s = await (await fetch(BASE + '/api/state')).json();
  const res = await fetch(`${BASE}/api/agents/${s.agents[0].id}/run`, { method: 'POST' });
  assert.equal(res.status, 403);
});

test('сервер не отдаёт файлы за пределами public/', async () => {
  for (const p of ['/../server.js', '/..%2fserver.js', '/../config.json']) {
    const res = await fetch(BASE + p);
    const body = await res.text();
    assert.ok(!body.includes('githubToken') && !body.includes('require('), `по адресу ${p} утёк файл`);
  }
});

test('запуск: «работает» → «готово», лог сохраняется', async () => {
  const s = await (await fetch(BASE + '/api/state')).json();
  const plain = s.agents.find((a) => !a.interactive); // интерактивный ждал бы ответа
  assert.ok(plain, 'нет сотрудника без вопросов');
  const id = plain.id;
  const r = await (await fetch(`${BASE}/api/agents/${id}/run`, { method: 'POST', headers: H })).json();
  assert.equal(r.run.status, 'working');
  let st;
  for (let i = 0; i < 40; i++) {
    await new Promise((res) => setTimeout(res, 250));
    st = (await (await fetch(BASE + '/api/state')).json()).agents.find((a) => a.id === id).run;
    if (st.status !== 'working') break;
  }
  assert.equal(st.status, 'done');
  assert.ok(st.output.length > 0 && st.logFile, 'нет вывода или лога');
});

test('новости в демо-режиме приходят с типами для фильтров', async () => {
  const n = await (await fetch(BASE + '/api/news')).json();
  assert.ok(n.items.length > 0);
  const kinds = new Set(n.items.map((i) => i.kind));
  for (const k of ['mine', 'reviewed', 'action', 'issue']) assert.ok(kinds.has(k), `нет новостей типа ${k}`);
});

test('любую новость, включая новый issue, можно отметить прочитанной', async () => {
  const before = await (await fetch(BASE + '/api/news')).json();
  const issue = before.items.find((i) => i.kind === 'issue' && i.unread);
  assert.ok(issue, 'в демо нет непрочитанного issue');
  const r = await fetch(`${BASE}/api/news/${encodeURIComponent(issue.id)}/read`, { method: 'POST', headers: H });
  assert.equal(r.status, 200);
  const after = await (await fetch(BASE + '/api/news')).json();
  assert.equal(after.items.find((i) => i.id === issue.id).unread, false, 'issue остался непрочитанным');
  assert.ok(after.items.some((i) => i.unread), 'отметка задела другие новости');
});

test('«Прочитать всё» отмечает все новости, и отметки переживают перезапрос', async () => {
  const r = await (await fetch(BASE + '/api/news/read-all', { method: 'POST', headers: H })).json();
  assert.ok(r.count > 0);
  const after = await (await fetch(BASE + '/api/news?force=1')).json();
  assert.ok(after.items.every((i) => !i.unread), 'остались непрочитанные');
  const saved = JSON.parse(require('fs').readFileSync(READ_FILE, 'utf8'));
  assert.ok(saved.length >= after.items.length, 'отметки не сохранились в файл');
});

test('в демо интерактивный сотрудник задаёт учебный вопрос и принимает ответ', async () => {
  const fs = require('fs');
  const s = await (await fetch(BASE + '/api/state')).json();
  const ia = s.agents.find((a) => a.interactive);
  if (!ia) return; // в этой папке нет интерактивных сотрудников
  await fetch(`${BASE}/api/agents/${ia.id}/run`, { method: 'POST', headers: H });
  let run;
  for (let i = 0; i < 40; i++) { await new Promise((r) => setTimeout(r, 150)); run = (await (await fetch(BASE + '/api/state')).json()).agents.find((a) => a.id === ia.id).run; if (run.waiting) break; }
  assert.ok(run.waiting, 'учебный вопрос не появился');
  for (const ans of ['y', 'n']) {
    await fetch(`${BASE}/api/agents/${ia.id}/input`, { method: 'POST', headers: H, body: JSON.stringify({ text: ans }) });
    await new Promise((r) => setTimeout(r, 900));
  }
  run = (await (await fetch(BASE + '/api/state')).json()).agents.find((a) => a.id === ia.id).run;
  assert.equal(run.status, 'done');
  assert.match(run.output, /применено \(демо/);
  assert.match(run.output, /пропущено/);
});

test('репозитории: добавить ссылкой, увидеть его новости, убрать', async () => {
  const post = (u, body) => fetch(BASE + u, { method: 'POST', headers: H, body: JSON.stringify(body) });
  const bad = await post('/api/repos', { repo: 'просто текст' });
  assert.equal(bad.status, 400, 'мусор не должен добавляться');

  const r = await (await post('/api/repos', { repo: 'https://github.com/opensearch-project/OpenSearch.git' })).json();
  assert.equal(r.repo, 'opensearch-project/OpenSearch');
  // повторное добавление (в другом регистре) не дублирует
  const again = await (await post('/api/repos', { repo: 'OpenSearch-Project/opensearch' })).json();
  assert.equal(again.repos.filter((x) => x.toLowerCase() === 'opensearch-project/opensearch').length, 1);

  const s = await (await fetch(BASE + '/api/state')).json();
  assert.ok(s.repos.includes('opensearch-project/OpenSearch'));
  const news = await (await fetch(BASE + '/api/news')).json();
  assert.ok(news.items.some((i) => i.repo === 'opensearch-project/OpenSearch'), 'нет новостей нового репозитория');

  // «Прочитать всё» только по этому репозиторию не трогает остальные
  const ids = news.items.filter((i) => i.repo === 'opensearch-project/OpenSearch').map((i) => i.id);
  await post('/api/news/read-all', { ids });
  const after = await (await fetch(BASE + '/api/news')).json();
  assert.ok(after.items.filter((i) => ids.includes(i.id)).every((i) => !i.unread));

  const rm = await (await post('/api/repos/remove', { repo: 'opensearch-project/OpenSearch' })).json();
  assert.ok(!rm.repos.includes('opensearch-project/OpenSearch'));
  const gone = await (await fetch(BASE + '/api/news')).json();
  assert.ok(!gone.items.some((i) => i.repo === 'opensearch-project/OpenSearch'));
});
