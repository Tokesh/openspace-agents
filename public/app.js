// Agent Office — панель управления. Сцена живёт в scene.js
(() => {
  'use strict';

  const api = async (url, opts = {}) => {
    const res = await fetch(url, { ...opts, headers: { 'Content-Type': 'application/json', 'X-Agent-Office': '1', ...(opts.headers || {}) } });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || res.statusText);
    return data;
  };

  let agents = [];
  let selectedId = null;
  let news = { items: [], errors: [] };
  let newsFilter = 'all';
  let repos = [];
  let repoFilter = 'all';
  try { repoFilter = localStorage.getItem('office.repo') || 'all'; } catch {}
  const seenDone = new Set();
  const dismissed = new Map(); // агент -> вопрос, окно которого закрыли (Esc)

  const $ = (s) => document.querySelector(s);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const STATUS = { working: 'Работает', done: 'Готово', error: 'Ошибка', asking: 'Ждёт ответа' };
  const stateOf = (run) => (run ? (run.status === 'working' && run.waiting ? 'asking' : run.status) : '');

  Scene.init(document.getElementById('office'), {
    onAgent: (id) => { dismissed.delete(id); selectAgent(id); },
    onBoard: () => showTab('news'),
    isSeen: (key) => seenDone.has(key),
  });

  // ---------- вкладки ----------
  function showTab(name) {
    document.querySelectorAll('.tab').forEach((t) => { const on = t.dataset.tab === name; t.classList.toggle('active', on); t.setAttribute('aria-selected', on); });
    document.querySelectorAll('.panel').forEach((p) => p.classList.toggle('active', p.id === 'panel-' + name));
  }
  document.querySelectorAll('.tab').forEach((t) => t.addEventListener('click', () => showTab(t.dataset.tab)));

  function selectAgent(id) {
    selectedId = selectedId === id && $('#panel-team').classList.contains('active') ? id : id;
    const a = agents.find((x) => x.id === id);
    if (a && a.run && a.run.status !== 'working') seenDone.add(a.id + a.run.finishedAt);
    Scene.setSelected(selectedId);
    showTab('team');
    renderTeam();
  }

  // ---------- команда ----------
  function renderTeam() {
    const list = $('#agentList');
    list.innerHTML = agents.map((a) => {
      const st = stateOf(a.run);
      return `<li><button class="agent ${a.id === selectedId ? 'sel' : ''}" data-id="${esc(a.id)}">
        <span class="avatar" style="--c:${esc(a.color)}"></span>
        <span class="who"><span class="nm">${esc(a.name)}</span><span class="rl">${esc(a.role || (a.type === 'script' ? 'Скрипт' : 'Claude Code'))}</span></span>
        <span class="state ${st}">${STATUS[st] || 'Свободен'}</span></button></li>`;
    }).join('') || '<li class="empty">В офисе пока никого. Добавь первого сотрудника.</li>';
    list.querySelectorAll('[data-id]').forEach((el) => el.addEventListener('click', () => selectAgent(el.dataset.id)));
    renderDetail();
  }

  // Вопрос интерактивного скрипта: для [y/N] — кнопки, для остального — поле ответа
  function askBox(run) {
    const yn = /\[(y\/n|y\/N|Y\/n|да\/нет)\]/i.test(run.prompt);
    return `<div class="ask" role="group" aria-label="Скрипт ждёт ответа">
      <h3>Скрипт ждёт ответа</h3>
      <p class="q">${esc(run.prompt)}</p>
      ${yn ? `<div class="actions"><button class="btn primary" data-answer="y">Да, применить</button><button class="btn quiet" data-answer="n">Нет, пропустить</button></div>` : ''}
      <form id="answerForm" class="answer"><input id="answerText" placeholder="${yn ? 'Или свой ответ' : 'Ответ'}" autocomplete="off"><button class="btn quiet" type="submit">Ответить</button></form>
      <p class="hint-line">План, о котором спрашивают, в логе ниже.</p>
    </div>`;
  }

  // ---------- диалоговое окно, как в игре ----------
  // Показывает вопрос скрипта: портрет, что скрипт сказал перед вопросом, и кнопки ответа.
  let dialogKey = '';
  let dialogFor = null; // { id, askedAt } — чей вопрос сейчас в окне
  function hideDialog() {
    // чей вопрос на экране, хранится прямо на окне — так он не теряется при перерисовках
    const box = $('#dialog');
    if (box.dataset.agent) dismissed.set(box.dataset.agent, box.dataset.asked);
    $('#dialog').hidden = true; dialogKey = ''; dialogFor = null;
  }
  const linkify = (t) => esc(t).replace(/https?:\/\/[^\s<]+/g, (u) => `<a href="${u}" target="_blank" rel="noopener">${u.replace(/^https?:\/\/(www\.)?/, '')}</a>`);
  function questionContext(run) {
    // текст между предыдущим вопросом (или началом) и текущим вопросом, не длиннее 18 строк
    const lines = run.output.split('\n');
    lines.pop(); // последняя строка — сам вопрос
    const out = [];
    for (let i = lines.length - 1; i >= 0 && out.length < 18; i--) {
      const ln = lines[i];
      if (run.prompt && ln.trim().startsWith(run.prompt)) break; // дошли до прошлого вопроса и ответа
      out.unshift(ln);
    }
    while (out.length && !out[0].trim()) out.shift();
    const indent = Math.min(...out.filter((l) => l.trim()).map((l) => l.match(/^\s*/)[0].length), 99);
    return out.map((l) => l.slice(indent === 99 ? 0 : indent)).join('\n');
  }
  function renderDialog() {
    const box = $('#dialog');
    const waiting = agents.filter((a) => a.run && a.run.status === 'working' && a.run.waiting && dismissed.get(a.id) !== a.run.askedAt);
    const a = waiting.find((x) => x.id === selectedId) || waiting[0];
    if (!a) {
      if (!box.hidden) { box.hidden = true; dialogKey = ''; dialogFor = null; }
      // помним, чей был вопрос, пока сотрудник ещё работает: Esc в момент перерисовки всё равно сработает
      if (box.dataset.agent && !agents.some((x) => x.id === box.dataset.agent && x.run && x.run.status === 'working')) { delete box.dataset.agent; delete box.dataset.asked; }
      return;
    }
    const key = a.id + a.run.askedAt;
    if (key === dialogKey) return;
    dialogKey = key;
    const run = a.run;
    dialogFor = { id: a.id, askedAt: run.askedAt };
    box.dataset.agent = a.id; box.dataset.asked = run.askedAt;
    const yn = /\[(y\/n|да\/нет)\]/i.test(run.prompt);
    const question = run.prompt.replace(/\s*\[(y\/n|да\/нет)\]\s*/i, '').trim() || run.prompt;
    const more = waiting.length > 1 ? `<span class="dlg-more">ещё ждут: ${waiting.filter((x) => x !== a).map((x) => esc(x.name)).join(', ')}</span>` : '';
    box.innerHTML = `
      <img class="dlg-face" alt="" src="${Scene.portrait(a.id, a.color)}" style="--c:${esc(a.color)}">
      <div class="dlg-main">
        <div class="dlg-name">${esc(a.name)} ${more}</div>
        <div class="dlg-text">${linkify(questionContext(run))}</div>
        <p class="dlg-q">${esc(question)}</p>
        ${yn ? `<div class="dlg-choices">
            <button class="dlg-btn yes" data-a="y"><kbd>Y</kbd> Да</button>
            <button class="dlg-btn no" data-a="n"><kbd>N</kbd> Нет</button>
          </div>` : ''}
        <form class="dlg-free" ${yn ? 'hidden' : ''}><input placeholder="Твой ответ" autocomplete="off"><button class="dlg-btn" type="submit">Ответить</button></form>
        ${yn ? '<button class="dlg-link" data-free>Ответить по-другому</button>' : ''}
      </div>
      <button class="dlg-close" title="Скрыть (Esc). Открыть снова — клик по сотруднику" aria-label="Скрыть">×</button>`;
    box.hidden = false;
    box.classList.remove('enter'); void box.offsetWidth; box.classList.add('enter');
    const text = box.querySelector('.dlg-text'); text.scrollTop = text.scrollHeight;
    const send = async (answer) => {
      box.querySelectorAll('.dlg-btn, .dlg-free input').forEach((el) => (el.disabled = true));
      try { await api(`/api/agents/${a.id}/input`, { method: 'POST', body: JSON.stringify({ text: answer }) }); }
      catch (e) { ask('Ответ не отправлен', `<p>${esc(e.message)}</p>`, 'Понятно'); }
      dialogKey = ''; dialogFor = null; box.hidden = true; refresh();
    };
    box.querySelectorAll('[data-a]').forEach((b) => (b.onclick = () => send(b.dataset.a)));
    const free = box.querySelector('.dlg-free');
    free.onsubmit = (e) => { e.preventDefault(); send(free.querySelector('input').value); };
    const fb = box.querySelector('[data-free]');
    if (fb) fb.onclick = () => { free.hidden = false; fb.hidden = true; free.querySelector('input').focus(); };
    box.querySelector('.dlg-close').onclick = hideDialog;
    (box.querySelector('.dlg-btn.yes') || free.querySelector('input')).focus({ preventScroll: true });
  }
  document.addEventListener('keydown', (e) => {
    const box = $('#dialog');
    if (!$('#modal').hidden) return;
    if (e.key === 'Escape') { if (!box.hidden || box.dataset.agent) hideDialog(); return; }
    if (box.hidden) return;
    if (/INPUT|TEXTAREA|SELECT/.test(e.target.tagName)) return;
    const k = e.key.toLowerCase();
    const btn = box.querySelector(`[data-a="${k === 'y' || k === 'н' ? 'y' : k === 'n' || k === 'т' ? 'n' : ''}"]`);
    if (btn && !btn.disabled) { e.preventDefault(); btn.click(); }
  });

  let lastKey = '';
  function renderDetail() {
    const box = $('#agentDetail');
    const a = agents.find((x) => x.id === selectedId);
    if (!a) { box.hidden = true; lastKey = ''; return; }
    box.hidden = false;
    const run = a.run;
    const key = JSON.stringify([a, run && run.status, run && run.output && run.output.length, run && run.waiting, run && run.prompt]);
    if (key === lastKey) return;
    lastKey = key;
    const working = run && run.status === 'working';
    const prevOut = box.querySelector('.log');
    const prevAnswer = box.querySelector('#answerText');
    const typed = prevAnswer ? prevAnswer.value : '';
    const hadFocus = prevAnswer && document.activeElement === prevAnswer;
    const stick = !prevOut || prevOut.scrollTop + prevOut.clientHeight >= prevOut.scrollHeight - 12;
    const facts = [a.type === 'script' ? 'Скрипт' : 'Claude Code'];
    if (a.skill) facts.push(`скилл <code>${esc(a.skill)}</code>`);
    if (a.cwd) facts.push(`в папке <code>${esc(a.cwd)}</code>`);
    box.innerHTML = `
      <div class="detail-head">
        <span class="avatar big" style="--c:${esc(a.color)}"></span>
        <div><h2>${esc(a.name)}</h2><p class="facts">${facts.join(', ')}</p></div>
      </div>
      <div class="prompt"><h3>${a.type === 'script' ? 'Команда' : 'Задание'}</h3><p>${esc(a.type === 'script' ? a.command : a.prompt)}</p></div>
      <div class="actions">
        ${working ? '<button class="btn stop" id="stopBtn">Остановить</button>' : '<button class="btn primary" id="runBtn">Запустить</button>'}
        <button class="btn quiet" id="editBtn">Изменить</button>
        <button class="btn quiet" id="archBtn">Убрать в архив</button>
      </div>
      ${run && working && run.waiting ? askBox(run) : ''}
      ${run ? `<div class="run"><h3>${working ? 'Работает с' : STATUS[run.status] + ', запуск в'} ${new Date(run.startedAt).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })}</h3>
        <pre class="log">${esc(run.output || 'Запускаю…')}</pre><p class="hint-line">Полный лог в <code>runs/${esc(run.logFile)}</code></p></div>` : ''}
    `;
    const out = box.querySelector('.log');
    if (out && (stick || (run && run.waiting))) out.scrollTop = out.scrollHeight;
    const ans = box.querySelector('#answerText');
    if (ans) {
      ans.value = typed;
      if (hadFocus) ans.focus();
      const send = async (text) => {
        box.querySelectorAll('.ask button, .ask input').forEach((el) => (el.disabled = true));
        try { await api(`/api/agents/${a.id}/input`, { method: 'POST', body: JSON.stringify({ text }) }); }
        catch (e) { ask('Ответ не отправлен', `<p>${esc(e.message)}</p>`, 'Понятно'); }
        refresh();
      };
      box.querySelectorAll('[data-answer]').forEach((b) => (b.onclick = () => send(b.dataset.answer)));
      box.querySelector('#answerForm').onsubmit = (e) => { e.preventDefault(); send(ans.value); };
    }
    if ($('#runBtn')) $('#runBtn').onclick = () => confirmRun(a);
    if ($('#stopBtn')) $('#stopBtn').onclick = async () => { await api(`/api/agents/${a.id}/stop`, { method: 'POST' }); refresh(); };
    $('#editBtn').onclick = () => fillForm(a);
    $('#archBtn').onclick = async () => {
      if (!(await ask(`Убрать «${a.name}» в архив?`, `<p>Файл переедет в <code>agents/_archive/</code>. Вернуть его можно, перенеся файл обратно.</p>`, 'Убрать в архив'))) return;
      await api(`/api/agents/${a.id}`, { method: 'DELETE' }); selectedId = null; Scene.setSelected(null); refresh();
    };
  }

  function ask(title, html, okText) {
    return new Promise((resolve) => {
      $('#modalTitle').textContent = title;
      $('#modalBody').innerHTML = html;
      $('#modalOk').textContent = okText || 'Ок';
      const m = $('#modal'); m.hidden = false; $('#modalOk').focus();
      const done = (v) => { m.hidden = true; document.removeEventListener('keydown', onKey); resolve(v); };
      const onKey = (e) => { if (e.key === 'Escape') done(false); };
      document.addEventListener('keydown', onKey);
      $('#modalOk').onclick = () => done(true);
      $('#modalCancel').onclick = () => done(false);
    });
  }

  async function confirmRun(a) {
    const what = a.type === 'script'
      ? `<p>Выполнится команда:</p><pre>${esc(a.command)}</pre>`
      : `<p>Claude Code получит задание:</p><pre>${esc((a.skill ? `Используй скилл ${a.skill}.\n\n` : '') + a.prompt)}</pre>${a.allowedTools ? `<p class="hint-line">Без вопросов разрешено: <code>${esc(a.allowedTools)}</code></p>` : ''}`;
    const ok = await ask(`Запустить ${a.name}?`, `${what}<p class="hint-line">Папка: <code>${esc(a.cwd || '~')}</code></p>`, 'Запустить');
    if (!ok) return;
    try { await api(`/api/agents/${a.id}/run`, { method: 'POST' }); } catch (e) { ask('Запуск не удался', `<p>${esc(e.message)}</p>`, 'Понятно'); }
    refresh();
  }

  // ---------- форма ----------
  const form = $('#agentForm');
  function syncFormType() {
    const t = form.type.value;
    form.querySelectorAll('[data-for]').forEach((el) => (el.hidden = el.dataset.for !== t));
  }
  form.type.addEventListener('change', syncFormType);
  function fillForm(a) {
    form.reset();
    ['id', 'name', 'role', 'type', 'color', 'skill', 'allowedTools', 'command', 'cwd', 'prompt'].forEach((k) => { if (a[k] != null) form[k].value = a[k]; });
    form.interactive.checked = !!a.interactive;
    $('#formTitle').textContent = `Изменить: ${a.name}`;
    syncFormType(); showTab('edit');
  }
  function clearForm() { form.reset(); form.id.value = ''; $('#formTitle').textContent = 'Новый сотрудник'; syncFormType(); }
  $('#formReset').onclick = clearForm;
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const data = Object.fromEntries(new FormData(form).entries());
    data.interactive = form.type.value === 'script' && form.interactive.checked;
    try {
      const r = await api('/api/agents', { method: 'POST', body: JSON.stringify(data) });
      clearForm(); await refresh(); selectAgent(r.id);
    } catch (err) { ask('Не сохранилось', `<p>${esc(err.message)}</p>`, 'Понятно'); }
  });
  syncFormType();

  // ---------- новости ----------
  const FILTERS = [['all', 'Все'], ['mine', 'Мои PR'], ['reviewed', 'Где я ревьюил'], ['action', 'Ждут меня'], ['issue', 'Новые issues']];
  function ago(iso) {
    const m = Math.max(0, Math.round((Date.now() - new Date(iso)) / 60000));
    if (m < 1) return 'только что';
    if (m < 60) return `${m} мин`;
    const h = Math.round(m / 60); if (h < 24) return `${h} ч`;
    return `${Math.round(h / 24)} дн`;
  }
  async function markRead(ids) {
    // сразу показываем как прочитанное, сервер догонит
    news.items = news.items.map((i) => (ids.includes(i.id) ? { ...i, unread: false } : i));
    renderNews();
    try {
      const r = ids.length === 1 ? await api(`/api/news/${encodeURIComponent(ids[0])}/read`, { method: 'POST' }) : await api('/api/news/read-all', { method: 'POST', body: JSON.stringify({ ids }) });
      if (r.errors && r.errors.length) ask('GitHub не принял отметку', `<p>В офисе новость отмечена прочитанной, а на GitHub — нет:</p><pre>${esc(r.errors.join('\n'))}</pre>`, 'Понятно');
    } catch (e) { ask('Не получилось', `<p>${esc(e.message)}</p>`, 'Понятно'); loadNews(false); }
  }

  // ---------- репозитории ----------
  const REPO_COLORS = ['#ffc86b', '#7fe3e0', '#ff7a6b', '#b79cff', '#8fdc7a', '#f59fd0', '#6fb4ff', '#e8e0c8'];
  const OTHER = '__other';
  const repoColor = (r) => { const i = repos.indexOf(r); return i < 0 ? '#9a9aa8' : REPO_COLORS[i % REPO_COLORS.length]; };
  const repoShort = (r) => {
    const name = r.split('/')[1] || r;
    return repos.filter((x) => (x.split('/')[1] || x).toLowerCase() === name.toLowerCase()).length > 1 ? r : name;
  };
  const inRepo = (i) => repoFilter === 'all' || (repoFilter === OTHER ? !repos.includes(i.repo) : i.repo === repoFilter);
  function setRepoFilter(r) {
    repoFilter = r;
    try { localStorage.setItem('office.repo', r); } catch {}
    renderNews();
  }

  function renderRepos() {
    if (repoFilter !== 'all' && repoFilter !== OTHER && !repos.includes(repoFilter)) repoFilter = 'all';
    const unreadIn = (pred) => news.items.filter((i) => i.unread && pred(i)).length;
    const others = news.items.some((i) => !repos.includes(i.repo));
    const chip = (key, label, title, color, n) => `<button class="repo ${repoFilter === key ? 'on' : ''}" role="radio" aria-checked="${repoFilter === key}" data-r="${esc(key)}" title="${esc(title)}" style="--c:${color}">${color ? '<span class="sq"></span>' : ''}<span class="nm">${esc(label)}</span>${n ? `<b>${n}</b>` : ''}</button>`;
    $('#repoChips').innerHTML = [
      chip('all', 'Все репозитории', 'Новости из всех репозиториев', '', 0),
      ...repos.map((r) => chip(r, repoShort(r), r, repoColor(r), unreadIn((i) => i.repo === r))),
      others ? chip(OTHER, 'Другие', 'Уведомления из репозиториев не из списка: ответы тебе, упоминания и т.п.', '#9a9aa8', unreadIn((i) => !repos.includes(i.repo))) : '',
    ].join('');
    $('#repoChips').querySelectorAll('.repo').forEach((b) => (b.onclick = () => setRepoFilter(b.dataset.r)));

    $('#repoList').innerHTML = repos.map((r) => `
      <li style="--c:${repoColor(r)}"><span class="sq"></span><a href="https://github.com/${esc(r)}" target="_blank" rel="noopener">${esc(r)}</a>
        <button class="btn quiet tiny" data-rm="${esc(r)}" aria-label="Убрать ${esc(r)}">Убрать</button></li>`).join('')
      || '<li class="none">Репозиториев нет. Будут видны только личные уведомления.</li>';
    $('#repoList').querySelectorAll('[data-rm]').forEach((b) => (b.onclick = async () => {
      try { repos = (await api('/api/repos/remove', { method: 'POST', body: JSON.stringify({ repo: b.dataset.rm }) })).repos; renderSubtitle(); loadNews(true); }
      catch (e) { showRepoErr(e.message); }
    }));
  }
  function showRepoErr(msg) { const e = $('#repoErr'); e.hidden = !msg; e.textContent = msg || ''; }
  $('#repoEdit').onclick = () => {
    const p = $('#repoPanel'); p.hidden = !p.hidden;
    $('#repoEdit').setAttribute('aria-expanded', String(!p.hidden));
    if (!p.hidden) $('#repoInput').focus();
  };
  $('#repoForm').onsubmit = async (ev) => {
    ev.preventDefault();
    const input = $('#repoInput'), btn = ev.target.querySelector('button');
    btn.disabled = true; showRepoErr('');
    try {
      const r = await api('/api/repos', { method: 'POST', body: JSON.stringify({ repo: input.value }) });
      repos = r.repos; input.value = '';
      renderSubtitle();
      setRepoFilter(r.repo);
      loadNews(true);
    } catch (e) { showRepoErr(e.message); }
    btn.disabled = false;
  };
  function renderSubtitle() {
    $('#subtitle').textContent = repos.length ? repos.map(repoShort).join(', ') : 'Твоя команда агентов';
  }

  function renderNews() {
    renderRepos();
    const unreadOf = (k) => news.items.filter((i) => i.unread && inRepo(i) && (k === 'all' || i.kind === k)).length;
    $('#newsChips').innerHTML = FILTERS.map(([k, t]) => {
      const n = unreadOf(k);
      return `<button class="chip k-${k} ${newsFilter === k ? 'on' : ''}" data-k="${k}">${t}${n ? `<b>${n}</b>` : ''}</button>`;
    }).join('');
    $('#newsChips').querySelectorAll('.chip').forEach((c) => (c.onclick = () => { newsFilter = c.dataset.k; renderNews(); }));

    const note = $('#newsNote');
    if (news.errors && news.errors.includes('NO_TOKEN')) {
      note.hidden = false;
      note.innerHTML = 'GitHub не пускает: токена нет или он не подходит. Выполни <code>gh auth login</code> в терминале или впиши токен в <code>config.json</code>, потом перезапусти офис.';
    } else if (news.errors && news.errors.length) { note.hidden = false; note.textContent = news.errors.join('\n'); }
    else note.hidden = true;

    const items = news.items.filter((i) => inRepo(i) && (newsFilter === 'all' || i.kind === newsFilter));
    $('#newsList').innerHTML = items.map((n) => `
      <li class="k-${n.kind} ${n.unread ? '' : 'read'}">
        <span class="pin"></span>
        <div class="body">
          <p class="why">${esc(n.label)} <time>${ago(n.updatedAt)}</time></p>
          <a href="${esc(n.url)}" target="_blank" rel="noopener" data-open="${esc(n.id)}">${esc(n.title)}</a>
          <p class="where" style="--c:${repoColor(n.repo)}"><span class="sq"></span>${esc(n.repo)}${n.author ? `, автор ${esc(n.author)}` : ''}</p>
        </div>
        ${n.unread ? `<button class="btn quiet tiny" data-read="${esc(n.id)}" title="${n.threadId ? 'Отметить прочитанным здесь и на GitHub' : 'Отметить прочитанным'}">Прочитано</button>` : ''}
      </li>`).join('') || `<li class="empty">${newsFilter === 'all' && repoFilter === 'all' ? (repos.length ? 'Новостей нет. Доска чистая.' : 'Добавь репозиторий кнопкой «Репозитории», чтобы видеть новые issues.') : 'Здесь пусто.'}</li>`;
    $('#newsList').querySelectorAll('[data-read]').forEach((btn) => (btn.onclick = () => markRead([btn.dataset.read])));
    // открыл ссылку — значит, прочитал
    $('#newsList').querySelectorAll('[data-open]').forEach((a) => a.addEventListener('click', () => {
      const it = news.items.find((i) => i.id === a.dataset.open);
      if (it && it.unread) setTimeout(() => markRead([it.id]), 0);
    }));
    const unread = unreadOf('all');
    $('#readAll').hidden = !items.some((i) => i.unread);
    $('#readAll').textContent = repoFilter === 'all' && newsFilter === 'all' ? 'Прочитать всё' : 'Прочитать всё здесь';
    $('#newsCount').textContent = news.items.filter((i) => i.unread).length || '';
    $('#newsFetched').textContent = news.fetchedAt ? `Обновлено в ${new Date(news.fetchedAt).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })}` : '';
    Scene.setNews(news.items);
  }

  let knownNews = null;
  async function loadNews(force) {
    try {
      news = await api('/api/news' + (force ? '?force=1' : ''));
      const ids = new Set(news.items.map((i) => i.id));
      if (knownNews ? [...ids].some((id) => !knownNews.has(id)) : news.items.length) setTimeout(Scene.postman, knownNews ? 0 : 1200);
      knownNews = ids;
    } catch (e) { news = { items: [], errors: [e.message] }; }
    renderNews();
  }
  $('#refreshNews').onclick = () => loadNews(true);
  // «Прочитать всё» отмечает только то, что сейчас видно (выбранный репозиторий и раздел)
  $('#readAll').onclick = () => markRead(news.items.filter((i) => i.unread && inRepo(i) && (newsFilter === 'all' || i.kind === newsFilter)).map((i) => i.id));

  let refreshSeq = 0, appliedSeq = 0;
  async function refresh() {
    const seq = ++refreshSeq;
    try {
      const s = await api('/api/state');
      if (seq < appliedSeq) return; // пришёл ответ на более старый запрос — он уже неактуален
      appliedSeq = seq;
      // сервер перезапустили или файлы офиса обновились — перезагружаем страницу, чтобы не работать на старом коде
      if (s.build && window.__build && s.build !== window.__build && !document.querySelector('#modal:not([hidden])') && !(document.activeElement && /INPUT|TEXTAREA/.test(document.activeElement.tagName))) { location.reload(); return; }
      if (s.build && !window.__build) window.__build = s.build;
      agents = s.agents;
      $('#demoBadge').hidden = !s.demo;
      if (s.repos && s.repos.join() !== repos.join()) { repos = s.repos; renderRepos(); }
      renderSubtitle();
      Scene.setAgents(agents, selectedId);
      const waiting = agents.filter((a) => a.run && a.run.waiting);
      document.title = waiting.length ? `(?) ${waiting.map((a) => a.name).join(', ')} ждёт ответа — Agent Office` : 'Agent Office';
      renderTeam();
      renderDialog();
    } catch (e) { /* сервер перезапускается */ }
  }

  refresh();
  loadNews();
  setInterval(refresh, 1500);
  setInterval(() => loadNews(false), 60000);
})();
