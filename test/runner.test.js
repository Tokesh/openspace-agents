// Тесты настоящих запусков скриптов (не демо): остановка, выход из офиса, скрипты с вопросами.
// Сотрудники берутся из временной папки, твоя папка agents/ не трогается.
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const PORT = 4798;
const BASE = `http://127.0.0.1:${PORT}`;
const H = { 'Content-Type': 'application/json', 'X-Agent-Office': '1' };
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-office-runner-'));
const AGENTS = path.join(TMP, 'agents');
fs.mkdirSync(AGENTS);

const agent = (id, command) => fs.writeFileSync(path.join(AGENTS, `${id}.md`), `---\nname: ${id}\ntype: script\ncommand: ${command}\ncwd: ${TMP}\n---\n\nтест\n`);
// скрипт запускает «долгого ребёнка» и сообщает его PID — как run-skill-on-prs.sh запускает claude и docker
agent('tree', `bash -c 'sleep 300 & echo CHILD=$!; wait'`);
agent('asks', `bash -c 'echo "Применить? [y/N]"; read answer; echo "ответ:[$answer]"'`);
agent('tree2', `bash -c 'sleep 300 & echo CHILD=$!; wait'`);
// интерактивные: как apply-triage.sh — печатают план и ждут y/N на недописанной строке
const interactive = (id, command) => fs.writeFileSync(path.join(AGENTS, `${id}.md`), `---\nname: ${id}\ntype: script\ncommand: ${command}\ncwd: ${TMP}\ninteractive: true\n---\n\nтест\n`);
interactive('ask-bash', `bash -c 'for n in 1 2; do echo "#$n план"; printf "  Применить? [y/N] "; read a; echo "#$n:[$a]"; done'`);
fs.writeFileSync(path.join(TMP, 'ask.py'), 'print("#7 лейблы: +bug")\na = input("  Применить? [y/N] ").strip()\nprint("#7:", "применено" if a == "y" else "пропущено")\n');
interactive('ask-py', 'python3 -I ask.py');

fs.writeFileSync(path.join(TMP, 'config.json'), JSON.stringify({ githubToken: 'keep-me', repos: ['a/b'] }));

const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function startServer() {
  const srv = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: { ...process.env, PORT: String(PORT), AGENTS_DIR: AGENTS, RUNS_DIR: path.join(TMP, 'runs'), READ_FILE: path.join(TMP, 'read.json'), CONFIG_PATH: path.join(TMP, 'config.json'), GITHUB_TOKEN: 'test' },
    stdio: 'ignore',
  });
  return srv;
}
async function waitUp() {
  for (let i = 0; i < 50; i++) { try { await fetch(BASE + '/api/state'); return; } catch { await sleep(100); } }
  throw new Error('сервер не запустился');
}
async function runAndGetChild(id) {
  await fetch(`${BASE}/api/agents/${id}/run`, { method: 'POST', headers: H });
  for (let i = 0; i < 40; i++) {
    await sleep(100);
    const run = (await (await fetch(BASE + '/api/state')).json()).agents.find((a) => a.id === id).run;
    const m = run && run.output.match(/CHILD=(\d+)/);
    if (m) return Number(m[1]);
  }
  throw new Error('скрипт не сообщил PID ребёнка');
}

let server;
test.before(async () => { server = startServer(); await waitUp(); });
test.after(() => { try { server.kill('SIGKILL'); } catch {} fs.rmSync(TMP, { recursive: true, force: true }); });

test('«Остановить» гасит и всё, что скрипт запустил', async () => {
  const child = await runAndGetChild('tree');
  assert.ok(alive(child), 'дочерний процесс не запустился');
  await fetch(`${BASE}/api/agents/tree/stop`, { method: 'POST', headers: H });
  for (let i = 0; i < 30 && alive(child); i++) await sleep(100);
  assert.ok(!alive(child), `дочерний процесс ${child} продолжает работать после «Остановить»`);
});

test('скрипт, который задаёт вопрос, не зависает, а получает пустой ответ', async () => {
  await fetch(`${BASE}/api/agents/asks/run`, { method: 'POST', headers: H });
  let run;
  for (let i = 0; i < 30; i++) {
    await sleep(100);
    run = (await (await fetch(BASE + '/api/state')).json()).agents.find((a) => a.id === 'asks').run;
    if (run.status !== 'working') break;
  }
  assert.notEqual(run.status, 'working', 'скрипт завис в ожидании ответа');
  assert.match(run.output, /ответ:\[\]/);
});

async function waitRun(id, pred, ms = 4000) {
  let run;
  for (let i = 0; i < ms / 100; i++) {
    await sleep(100);
    run = (await (await fetch(BASE + '/api/state')).json()).agents.find((a) => a.id === id).run;
    if (run && pred(run)) return run;
  }
  assert.fail(`не дождались нужного состояния, последнее: ${JSON.stringify(run && { status: run.status, waiting: run.waiting, prompt: run.prompt, tail: run.output.slice(-120) })}`);
}
const answer = (id, text) => fetch(`${BASE}/api/agents/${id}/input`, { method: 'POST', headers: H, body: JSON.stringify({ text }) });

test('интерактивный скрипт: офис видит вопрос, передаёт ответы, скрипт доходит до конца', async () => {
  await fetch(`${BASE}/api/agents/ask-bash/run`, { method: 'POST', headers: H });
  let run = await waitRun('ask-bash', (r) => r.waiting);
  assert.match(run.prompt, /Применить\? \[y\/N\]/);
  assert.match(run.output, /#1 план/, 'план перед вопросом не виден');
  assert.equal((await answer('ask-bash', 'y')).status, 200);
  run = await waitRun('ask-bash', (r) => r.waiting && r.output.includes('#1:[y]'));
  await answer('ask-bash', 'n');
  run = await waitRun('ask-bash', (r) => r.status !== 'working');
  assert.equal(run.status, 'done');
  assert.match(run.output, /#1:\[y\][\s\S]*#2:\[n\]/);
});

test('интерактивный Python-скрипт с input(), как triage_apply.py', async () => {
  await fetch(`${BASE}/api/agents/ask-py/run`, { method: 'POST', headers: H });
  const run = await waitRun('ask-py', (r) => r.waiting);
  assert.match(run.output, /#7 лейблы: \+bug/, 'Python не показал план до вопроса');
  await answer('ask-py', 'y');
  const done = await waitRun('ask-py', (r) => r.status !== 'working');
  assert.match(done.output, /#7: применено/);
});

test('пока скрипт печатает, «ждёт ответа» не появляется; обычному скрипту ответить нельзя', async () => {
  const r = await answer('asks', 'y');
  assert.equal(r.status, 409);
  const st = (await (await fetch(BASE + '/api/state')).json()).agents.find((a) => a.id === 'tree');
  assert.ok(!st.run || !st.run.waiting);
});

test('Ctrl+C по офису останавливает и запущенные скрипты', async () => {
  const child = await runAndGetChild('tree2');
  assert.ok(alive(child));
  server.kill('SIGINT');
  await new Promise((r) => server.once('exit', r));
  for (let i = 0; i < 30 && alive(child); i++) await sleep(100);
  assert.ok(!alive(child), `после закрытия офиса процесс ${child} остался работать в фоне`);
});

test('добавленный репозиторий сохраняется в config.json, токен и прочее не трогаются', async () => {
  const srv = startServer();
  try {
    await waitUp();
    const res = await fetch(BASE + '/api/repos', { method: 'POST', headers: H, body: JSON.stringify({ repo: 'git@github.com:c/d.git' }) });
    assert.equal(res.status, 200);
    let cfg = JSON.parse(fs.readFileSync(path.join(TMP, 'config.json'), 'utf8'));
    assert.deepEqual(cfg.repos, ['a/b', 'c/d']);
    assert.equal(cfg.githubToken, 'keep-me');
    await fetch(BASE + '/api/repos/remove', { method: 'POST', headers: H, body: JSON.stringify({ repo: 'a/b' }) });
    cfg = JSON.parse(fs.readFileSync(path.join(TMP, 'config.json'), 'utf8'));
    assert.deepEqual(cfg.repos, ['c/d']);
  } finally { srv.kill(); await sleep(200); }
});
