// Agent Office — пиксельная сцена с освещением.
// Всё рисуется в маленький буфер 384×216, потом масштабируется целым множителем.
(() => {
  'use strict';

  const W = 384, H = 216, WALL = 66;
  const OUT = '#1a1424';

  // ---------- утилиты ----------
  const hexToRgb = (h) => { const n = parseInt(h.replace('#', ''), 16); return [n >> 16, (n >> 8) & 255, n & 255]; };
  const rgb = (r, g, b) => `rgb(${r | 0},${g | 0},${b | 0})`;
  const shade = (hex, k) => { const [r, g, b] = hexToRgb(hex); return k < 0 ? rgb(r * (1 + k), g * (1 + k), b * (1 + k)) : rgb(r + (255 - r) * k, g + (255 - g) * k, b + (255 - b) * k); };
  const mix = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t);
  const hash = (s) => { let h = 2166136261; for (const c of String(s)) { h ^= c.charCodeAt(0); h = Math.imul(h, 16777619); } return h >>> 0; };
  const rand = (seed) => () => ((seed = Math.imul(seed ^ (seed >>> 15), 2246822507) ^ Math.imul(seed ^ (seed >>> 13), 3266489909)) >>> 0) / 4294967296;

  // ---------- спрайты ----------
  const HEAD = [
    '...oooooo...',
    '..ohhhhhho..',
    '.ohhhhhhhho.',
    '.ohhssssHho.',
    '.ohssssssho.',
    '.osesssseso.',
    '.o' + 's'.repeat(8) + 'o.',
    '..oSssssSo..',
    '...oossoo...',
  ];
  const TORSO = [
    '..ottwwtto..',
    '.otttttttto.',
    'otTttttttTto',
    'otTttttttTto',
    'osTttttttTso',
    '.oppppppppo.',
  ];
  const LEGS = {
    idle: ['..opppopppo.', '..opPpopPpo.', '..opppopppo.', '..obbbobbbo.', '..ooooooooo.'],
    a: ['..opppopppo.', '..opPpopPpo.', '..obbbopppo.', '..ooooobbbo.', '......ooooo.'],
    b: ['..opppopppo.', '..opPpopPpo.', '..opppobbbo.', '..obbbooooo.', '..ooooo.....'],
  };
  const BACK = [
    '...oooooo...',
    '..ohhhhhho..',
    '.ohhhhhhhho.',
    '.ohhhhhhhho.',
    '.ohhHhhHhho.',
    '.ohhhhhhhho.',
    '.oHhhhhhhHo.',
    '..oHHHHHHo..',
    '...osssso...',
    '..otttttto..',
    '.otttttttto.',
    'otttttttttto',
    'otTttttttTto',
    'otTttttttTto',
    'ooTTTTTTTToo',
  ];

  const SKINS = [['#f6d0a8', '#d9a77e'], ['#e8b48a', '#c48c62'], ['#c98e5e', '#a06a40'], ['#8d5a3b', '#6b4029']];
  const HAIRS = [['#2a1d18', '#3d2a22'], ['#6b3e22', '#8a552f'], ['#d8a24a', '#b8822e'], ['#c9c4d6', '#9a96aa'], ['#a8402f', '#7f2d21'], ['#22284a', '#343d6a']];

  function renderMap(rows, pal) {
    const c = document.createElement('canvas');
    c.width = rows[0].length; c.height = rows.length;
    const x = c.getContext('2d');
    rows.forEach((row, j) => [...row].forEach((ch, i) => { const col = pal[ch]; if (col) { x.fillStyle = col; x.fillRect(i, j, 1, 1); } }));
    return c;
  }

  function makeLook(id, color) {
    const h = hash(id);
    const [s, S] = SKINS[h % SKINS.length];
    const [hh, H2] = HAIRS[(h >>> 4) % HAIRS.length];
    const base = { o: OUT, h: hh, H: H2, s, S, e: '#1a1424', t: color, T: shade(color, -0.28), w: shade(color, 0.55), p: '#2e3550', P: '#232842', b: '#1c1a24' };
    const hi = { ...base, o: '#ffc86b' };
    const build = (pal) => ({
      idle: renderMap([...HEAD, ...TORSO, ...LEGS.idle], pal),
      a: renderMap([...HEAD, ...TORSO, ...LEGS.a], pal),
      b: renderMap([...HEAD, ...TORSO, ...LEGS.b], pal),
      back: renderMap(BACK, pal),
      backStand: renderMap([...BACK.slice(0, 15), ...LEGS.idle], pal),
    });
    return { normal: build(base), hi: build(hi), skin: s };
  }

  // ---------- раскладка ----------
  const DESKS = [];
  for (let r = 0; r < 2; r++) for (let c = 0; c < 4; c++) DESKS.push({ x: 30 + c * 86, y: 100 + r * 64, lamp: (r + c) % 2 === 0 });
  const BOARD = { x: 250, y: 12, w: 82, h: 38 };
  const DOOR = { x: 214, y: 20, w: 24, h: 46 };
  const WINDOW = { x: 18, y: 10, w: 104, h: 42 };
  const COFFEE = { x: 344, y: 40 };
  const RACK = { x: 186, y: 26 };
  const CLOCK = { x: 152, y: 16 };

  // ---------- состояние ----------
  let canvas, ctx, buf, b, light, l, S = 3, labels, lc, LS = 3, DPR = 1;
  let agents = [], selectedId = null, hoverId = null, news = [];
  const sprites = {};
  const particles = [];
  let postman = null;
  let handlers = {};
  let skyline = null;

  function px(x, y, w, h, c) { b.fillStyle = c; b.fillRect(Math.round(x), Math.round(y), w, h); }

  // ---------- время суток ----------
  const forcedHour = parseFloat(new URLSearchParams(location.search).get('hour'));
  function daylight(now) {
    const d = new Date(now);
    const t = isNaN(forcedHour) ? d.getHours() + d.getMinutes() / 60 : forcedHour;
    // 0 — ночь, 1 — день; плавно утром 6–9 и вечером 17–20
    if (t < 6 || t >= 20) return 0;
    if (t < 9) return (t - 6) / 3;
    if (t < 17) return 1;
    return 1 - (t - 17) / 3;
  }

  // ---------- комната ----------
  function buildSkyline() {
    const r = rand(7);
    const out = [];
    let x = 0;
    while (x < WINDOW.w) {
      const w = 8 + Math.floor(r() * 12), h = 10 + Math.floor(r() * 22);
      const wins = [];
      for (let wy = 3; wy < h - 2; wy += 4) for (let wx = 2; wx < w - 2; wx += 3) if (r() < 0.45) wins.push([wx, wy, r()]);
      out.push({ x, w, h, wins, tone: r() });
      x += w + Math.floor(r() * 3);
    }
    return out;
  }

  function drawWindow(now, day) {
    const { x, y, w, h } = WINDOW;
    px(x - 3, y - 3, w + 6, h + 6, '#2a1f2e');
    px(x - 2, y - 2, w + 4, h + 4, '#5a4038');
    // небо
    const night = [24, 28, 64], dusk = [214, 120, 110], dayc = [126, 186, 230];
    const top = day < 0.5 ? mix(night, dusk, day * 2) : mix(dusk, dayc, (day - 0.5) * 2);
    const bot = day < 0.5 ? mix([52, 44, 96], [250, 176, 120], day * 2) : mix([250, 176, 120], [196, 226, 246], (day - 0.5) * 2);
    for (let j = 0; j < h; j++) { px(x, y + j, w, 1, rgb(...mix(top, bot, j / h))); }
    // звёзды или облака
    if (day < 0.4) {
      const r = rand(3);
      for (let i = 0; i < 26; i++) { const sx = x + Math.floor(r() * w), sy = y + Math.floor(r() * h * 0.6); if ((Math.floor(now / 700) + i) % 5) px(sx, sy, 1, 1, `rgba(255,246,210,${0.9 - day * 2})`); }
      // луна
      px(x + w - 22, y + 6, 6, 6, '#f4ecd0'); px(x + w - 20, y + 6, 4, 1, '#fffbe8'); px(x + w - 21, y + 7, 2, 2, '#e2d8b8');
    } else {
      const off = (now / 400) % (w + 40);
      [[0, 8], [46, 16], [80, 5]].forEach(([o, cy]) => { const cx = x + ((o + off) % (w + 40)) - 20; for (let i = 0; i < 3; i++) { const bx = Math.max(x, cx + i * 4), bw = Math.min(x + w, cx + i * 4 + 12) - bx; if (bw > 0) px(bx, y + cy - (i === 1 ? 2 : 0), bw, 4, 'rgba(255,255,255,.75)'); } });
    }
    // город
    skyline.forEach((bd) => {
      const by = y + h - bd.h;
      const c = mix([30, 30, 54], [92, 108, 134], day);
      px(x + bd.x, by, Math.min(bd.w, w - bd.x), bd.h, rgb(...mix(c, [c[0] + 12, c[1] + 12, c[2] + 18], bd.tone)));
      if (day < 0.7) bd.wins.forEach(([wx, wy, p]) => { if (bd.x + wx < w - 1 && p < 0.8 - day) px(x + bd.x + wx, by + wy, 1, 2, p < 0.3 ? '#ffd889' : '#ffeab8'); });
    });
    // рама
    px(x + w / 2 - 1, y, 2, h, '#5a4038'); px(x, y + 20, w, 2, '#5a4038');
    px(x - 4, y + h + 3, w + 8, 3, '#6d5040'); px(x - 4, y + h + 6, w + 8, 1, '#3e2c26');
    // кактус на подоконнике
    px(x + 6, y + h - 1, 6, 4, '#b76a46'); px(x + 8, y + h - 8, 2, 7, '#4f9a5c'); px(x + 6, y + h - 6, 2, 3, '#4f9a5c'); px(x + 10, y + h - 5, 2, 2, '#4f9a5c');
  }

  function drawWall(now, day) {
    // обои с вертикальной полоской
    px(0, 0, W, WALL, '#2b3a4a');
    for (let x = 0; x < W; x += 12) px(x, 0, 1, WALL - 14, '#273546');
    // панели внизу стены
    px(0, WALL - 14, W, 14, '#3a2e33'); px(0, WALL - 14, W, 1, '#4c3c40');
    for (let x = 6; x < W; x += 24) px(x, WALL - 11, 18, 8, '#33282d');
    px(0, WALL - 2, W, 2, '#1f171c');
    drawWindow(now, day);
    // полка с книгами
    px(132, 34, 46, 2, '#6d5040'); px(132, 36, 46, 1, '#3e2c26');
    const books = ['#c0564b', '#e0b45a', '#4f7fb8', '#6aa86e', '#8a6ab8', '#d98a4f', '#4fa3a0', '#e6dcc6'];
    let bx = 134; books.forEach((c, i) => { const bh = 7 + (i * 5) % 4, bw = 3 + (i % 2); px(bx, 34 - bh, bw, bh, c); px(bx, 34 - bh, bw, 1, shade(c, 0.25)); bx += bw + (i === 4 ? 3 : 0); });
    px(bx + 2, 30, 6, 4, '#7fb08a'); px(bx + 3, 27, 4, 3, '#8fc49a');
    // часы с настоящим временем
    const cx = CLOCK.x, cy = CLOCK.y;
    px(cx - 6, cy - 6, 13, 13, '#2a1f2e'); px(cx - 5, cy - 5, 11, 11, '#efe6d2'); px(cx - 5, cy - 5, 11, 1, '#fff8e8');
    const d = new Date(now);
    const hand = (ang, len, c) => { for (let i = 1; i <= len; i++) px(cx + Math.round(Math.sin(ang) * i), cy - Math.round(Math.cos(ang) * i), 1, 1, c); };
    hand(((d.getHours() % 12) + d.getMinutes() / 60) / 12 * Math.PI * 2, 3, '#2a1f2e');
    hand(d.getMinutes() / 60 * Math.PI * 2, 4, '#2a1f2e');
    px(cx, cy, 1, 1, '#c0564b');
    // серверная стойка — у стены
    const rx = RACK.x, ry = RACK.y;
    px(rx - 1, ry - 1, 20, 42, OUT); px(rx, ry, 18, 40, '#262b38'); px(rx, ry, 18, 1, '#394054');
    for (let i = 0; i < 6; i++) {
      px(rx + 2, ry + 3 + i * 6, 14, 4, '#1b1f2a');
      const on = (Math.floor(now / (230 + i * 70)) + i) % 3;
      px(rx + 3, ry + 4 + i * 6, 1, 1, on ? '#7fe3e0' : '#2d4a50');
      px(rx + 5, ry + 4 + i * 6, 1, 1, on === 1 ? '#ffc86b' : '#4a3d22');
      px(rx + 8, ry + 5 + i * 6, 7, 1, '#2f3544');
    }
    // дверь
    px(DOOR.x - 2, DOOR.y - 2, DOOR.w + 4, DOOR.h + 2, '#2a1f2e');
    px(DOOR.x, DOOR.y, DOOR.w, DOOR.h, '#6e4a36'); px(DOOR.x + 2, DOOR.y + 2, DOOR.w - 4, 18, '#7d5640'); px(DOOR.x + 2, DOOR.y + 23, DOOR.w - 4, 20, '#7d5640');
    px(DOOR.x + DOOR.w - 5, DOOR.y + 22, 2, 2, '#ffc86b');
    // табличка над дверью
    px(DOOR.x + 5, DOOR.y - 9, 14, 5, '#1d2a30'); px(DOOR.x + 7, DOOR.y - 8, 10, 3, '#7fe3e0');
    // доска объявлений
    const B = BOARD;
    px(B.x - 3, B.y - 3, B.w + 6, B.h + 6, '#2a1f2e'); px(B.x - 2, B.y - 2, B.w + 4, B.h + 4, '#6d4a30');
    px(B.x, B.y, B.w, B.h, '#c49562');
    const rr = rand(11); for (let i = 0; i < 70; i++) px(B.x + Math.floor(rr() * B.w), B.y + Math.floor(rr() * B.h), 1, 1, rr() < 0.5 ? '#b5864f' : '#d0a573');
    const colors = { mine: '#ffd889', reviewed: '#a9d2ff', action: '#ff9d90', issue: '#9fe6b4', repo: '#e6dfef' };
    const unread = news.filter((n) => n.unread);
    unread.slice(0, 12).forEach((n, i) => {
      const col = i % 6, row = Math.floor(i / 6);
      const tilt = (hash(n.id) % 3) - 1;
      const nx = B.x + 4 + col * 13, ny = B.y + 4 + row * 17 + tilt;
      px(nx + 1, ny + 1, 10, 12, 'rgba(0,0,0,.25)');
      px(nx, ny, 10, 12, colors[n.kind] || '#eee');
      px(nx + 2, ny + 4, 6, 1, 'rgba(40,30,40,.35)'); px(nx + 2, ny + 6, 4, 1, 'rgba(40,30,40,.35)'); px(nx + 2, ny + 8, 5, 1, 'rgba(40,30,40,.35)');
      px(nx + 4, ny, 2, 2, '#d0463b'); px(nx + 4, ny, 1, 1, '#ff8a7a');
    });
    if (!unread.length) { px(B.x + B.w / 2 - 6, B.y + 14, 12, 10, '#efe6d2'); px(B.x + B.w / 2 - 3, B.y + 18, 6, 1, '#9fe6b4'); px(B.x + B.w / 2 - 1, B.y + 14, 2, 2, '#d0463b'); }
    // кофейный уголок
    const C = COFFEE;
    px(C.x - 14, C.y + 12, 38, 14, '#5a4038'); px(C.x - 14, C.y + 12, 38, 2, '#7a5a4a'); px(C.x - 14, C.y + 25, 38, 1, '#2a1f2e');
    px(C.x - 1, C.y - 3, 14, 15, OUT); px(C.x, C.y - 2, 12, 13, '#3b3f4c'); px(C.x + 2, C.y, 8, 3, '#1f222b');
    px(C.x + 3, C.y + 1, 2, 1, '#ff7a6b'); px(C.x + 3, C.y + 6, 6, 4, '#1f222b');
    px(C.x + 4, C.y + 8, 4, 3, '#efe6d2');
    px(C.x + 16, C.y + 7, 5, 5, '#efe6d2'); px(C.x + 17, C.y + 8, 3, 1, '#6b4029');
    px(C.x - 11, C.y + 6, 7, 6, '#4fa3a0'); px(C.x - 10, C.y + 5, 5, 1, '#5fc0bc');
  }

  function drawFloor() {
    const base = ['#6b4a38', '#664636', '#70503c', '#634434'];
    const r = rand(5);
    for (let y = WALL; y < H; y += 6) {
      let x = -Math.floor(r() * 30);
      while (x < W) { const w = 26 + Math.floor(r() * 20); px(x, y, w, 6, base[Math.floor(r() * base.length)]); px(x, y, 1, 6, '#523828'); x += w; }
      px(0, y, W, 1, '#58402f');
    }
    // ковёр под рабочей зоной
    px(18, 92, W - 36, 116, '#25424a'); px(20, 94, W - 40, 112, '#2c4f57');
    for (let ry = 104; ry < 200; ry += 8) for (let rx = 30 + ((ry / 8) % 2) * 8; rx < W - 30; rx += 16) px(rx, ry, 2, 2, '#30565e');
    px(24, 98, W - 48, 1, '#3d6a6f'); px(24, 201, W - 48, 1, '#3d6a6f'); px(24, 98, 1, 104, '#3d6a6f'); px(W - 25, 98, 1, 104, '#3d6a6f');
    // тень от стены
    px(0, WALL, W, 2, 'rgba(10,6,14,.35)');
  }

  function bigPlant(x, y, now) {
    const sway = Math.round(Math.sin(now / 1100 + x) * 0.8);
    px(x - 1, y + 11, 14, 2, 'rgba(10,6,14,.35)');
    px(x, y, 12, 12, OUT); px(x + 1, y + 1, 10, 10, '#c9734c'); px(x + 1, y + 1, 10, 2, '#de8a60');
    const leaves = [[2, -12, 3, 13], [6, -18, 3, 19], [9, -10, 3, 11], [-2, -8, 4, 3], [10, -15, 4, 3], [0, -16, 3, 3], [5, -21, 3, 3]];
    leaves.forEach(([lx, ly, w, h], i) => px(x + lx + (i > 2 ? sway : 0), y + ly, w, h, i % 2 ? '#4f9a5c' : '#5fb46b'));
  }

  // ---------- столы ----------
  function drawDesk(d, agent, now) {
    const st = agent && agent.run ? agent.run.status : null;
    const x = d.x, y = d.y;
    // тень
    px(x + 2, y + 22, 46, 3, 'rgba(10,6,14,.35)');
    // ножки
    px(x + 2, y + 14, 2, 9, '#3a2a22'); px(x + 44, y + 14, 2, 9, '#3a2a22');
    // столешница
    px(x - 1, y - 1, 50, 17, OUT);
    px(x, y, 48, 12, '#a07856'); px(x, y, 48, 1, '#bc946c'); px(x, y + 12, 48, 3, '#7a573e'); px(x, y + 15, 48, 1, '#5e4230');
    // монитор
    px(x + 15, y - 15, 20, 15, OUT); px(x + 16, y - 14, 18, 12, '#2a2e3a');
    let scr = '#161a24';
    if (st === 'working') scr = '#10303a'; else if (st === 'error') scr = (Math.floor(now / 400) % 2) ? '#4a1a1e' : '#2a1216'; else if (st === 'done') scr = '#12302a'; else if (agent) scr = '#1c2230';
    px(x + 17, y - 13, 16, 9, scr);
    if (st === 'working') {
      const scroll = Math.floor(now / 160);
      for (let i = 0; i < 4; i++) { const k = (scroll + i) * 7; const w = 3 + (k % 11); const ind = (k >> 2) % 3 * 2; px(x + 18 + ind, y - 12 + i * 2, Math.min(w, 14 - ind), 1, ['#7fe3e0', '#ffc86b', '#a9d2ff', '#9fe6b4'][k % 4]); }
      if (Math.floor(now / 500) % 2) px(x + 18 + ((scroll * 3) % 12), y - 6, 1, 1, '#ffffff');
    } else if (st === 'done') {
      px(x + 22, y - 9, 1, 1, '#9fe6b4'); px(x + 23, y - 8, 1, 1, '#9fe6b4'); px(x + 24, y - 9, 1, 1, '#9fe6b4'); px(x + 25, y - 10, 1, 1, '#9fe6b4'); px(x + 26, y - 11, 1, 1, '#9fe6b4');
    } else if (st === 'error') {
      px(x + 24, y - 12, 2, 4, '#ff7a6b'); px(x + 24, y - 7, 2, 1, '#ff7a6b');
    } else if (agent) {
      px(x + 23, y - 10, 4, 3, '#2c3a52');
    }
    px(x + 23, y - 1, 4, 2, '#2a2e3a');
    // клавиатура и мышь
    px(x + 15, y + 4, 20, 4, '#2a2e3a'); for (let i = 0; i < 9; i++) px(x + 16 + i * 2, y + 5, 1, 1, '#4a5064');
    px(x + 37, y + 5, 3, 4, '#2a2e3a');
    // кружка цвета сотрудника
    if (agent) { px(x + 41, y + 2, 4, 5, agent.color); px(x + 41, y + 2, 4, 1, shade(agent.color, 0.4)); px(x + 45, y + 3, 1, 3, agent.color); }
    // лампа
    if (d.lamp) { px(x + 3, y + 7, 6, 2, '#2a2e3a'); px(x + 5, y - 6, 2, 13, '#3a3f4c'); px(x + 3, y - 9, 7, 4, '#ffc86b'); px(x + 3, y - 9, 7, 1, '#ffe2a6'); }
    else { px(x + 4, y + 3, 7, 6, '#efe6d2'); px(x + 5, y + 4, 5, 1, '#c9bfa8'); px(x + 5, y + 6, 4, 1, '#c9bfa8'); }
  }

  function drawChair(d) {
    const x = d.x, y = d.y;
    px(x + 23, y + 29, 2, 4, '#26222f'); px(x + 18, y + 33, 12, 1, '#26222f');
    px(x + 15, y + 19, 18, 11, OUT); px(x + 16, y + 20, 16, 9, '#3c3550'); px(x + 16, y + 20, 16, 1, '#544a6e'); px(x + 16, y + 28, 16, 1, '#2d2840');
  }

  // ---------- карта проходимости ----------
  // Сотрудник — это точка «ноги» (центр по x, низ по y). Столы, стулья и растения — препятствия.
  const CELL = 4, GX = Math.ceil(W / CELL), GY = Math.ceil(H / CELL);
  const PLANTS = [{ x: 6, y: 186, stand: [30, 203] }, { x: W - 18, y: 186, stand: [W - 30, 203] }, { x: 166, y: WALL - 2, stand: [190, WALL + 16] }];
  let grid = null;
  function blockedPoint(cx, fy) {
    if (cx < 8 || cx > W - 8 || fy < WALL + 6 || fy > H - 6) return true;
    for (const d of DESKS) {
      if (cx > d.x - 7 && cx < d.x + 55 && fy > d.y - 17 && fy < d.y + 20) return true; // стол + монитор с учётом роста
      if (cx > d.x + 9 && cx < d.x + 39 && fy > d.y + 19 && fy < d.y + 34) return true; // стул
    }
    for (const p of PLANTS) if (cx > p.x - 5 && cx < p.x + 17 && fy > p.y - 8 && fy < p.y + 14) return true;
    return false;
  }
  // с запасом: точка считается занятой, если мебель ближе чем pad пикселей
  function blockedPad(cx, fy, pad) {
    return blockedPoint(cx, fy) || blockedPoint(cx - pad, fy) || blockedPoint(cx + pad, fy) || blockedPoint(cx, fy - pad) || blockedPoint(cx, fy + pad);
  }
  function buildGrid() {
    grid = new Uint8Array(GX * GY);
    for (let gy = 0; gy < GY; gy++) for (let gx = 0; gx < GX; gx++) grid[gy * GX + gx] = blockedPad(gx * CELL + CELL / 2, gy * CELL + CELL / 2, 2) ? 1 : 0;
  }
  const cellOf = (x, y) => [Math.max(0, Math.min(GX - 1, Math.floor(x / CELL))), Math.max(0, Math.min(GY - 1, Math.floor(y / CELL)))];
  const free = (gx, gy) => gx >= 0 && gy >= 0 && gx < GX && gy < GY && !grid[gy * GX + gx];
  function nearestFree(gx, gy) {
    if (free(gx, gy)) return [gx, gy];
    for (let r = 1; r < 24; r++) for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) {
      if (Math.max(Math.abs(dx), Math.abs(dy)) === r && free(gx + dx, gy + dy)) return [gx + dx, gy + dy];
    }
    return [gx, gy];
  }
  function lineFree(a, b2, pad = 0) {
    const n = Math.ceil(Math.hypot(b2.x - a.x, b2.y - a.y) / 1);
    for (let k = 1; k <= n; k++) { const t = k / n, x = a.x + (b2.x - a.x) * t, y = a.y + (b2.y - a.y) * t; if (pad ? blockedPad(x, y, pad) : blockedPoint(x, y)) return false; }
    return true;
  }
  const DIRS = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]];
  function findPath(fx, fy, tx, ty) {
    const [sx, sy] = nearestFree(...cellOf(fx, fy)), [ex, ey] = nearestFree(...cellOf(tx, ty));
    const start = sy * GX + sx, end = ey * GX + ex;
    const prev = new Int32Array(GX * GY).fill(-1); prev[start] = start;
    const q = [start];
    for (let qi = 0; qi < q.length; qi++) {
      const c = q[qi]; if (c === end) break;
      const cx = c % GX, cy = (c / GX) | 0;
      for (const [dx, dy] of DIRS) {
        const nx = cx + dx, ny = cy + dy;
        if (!free(nx, ny) || (dx && dy && (!free(cx + dx, cy) || !free(cx, cy + dy)))) continue;
        const n = ny * GX + nx; if (prev[n] !== -1) continue;
        prev[n] = c; q.push(n);
      }
    }
    if (prev[end] === -1) return [];
    const cells = []; for (let c = end; c !== start; c = prev[c]) cells.push(c);
    const pts = cells.reverse().map((c) => ({ x: (c % GX) * CELL + CELL / 2, y: ((c / GX) | 0) * CELL + CELL / 2 }));
    if (!blockedPoint(tx, ty)) pts.push({ x: tx, y: ty });
    // сглаживание: срезаем углы, где путь свободен по прямой
    const out = []; let from = { x: fx, y: fy };
    for (let i = 0; i < pts.length;) {
      let j = pts.length - 1;
      while (j > i && !lineFree(from, pts[j], 1.5)) j--;
      out.push(pts[j]); from = pts[j]; i = j + 1;
    }
    return out;
  }
  function floorPoint() {
    for (let i = 0; i < 60; i++) {
      const p = { x: 14 + Math.random() * (W - 28), y: WALL + 8 + Math.random() * (H - WALL - 16) };
      if (!blockedPad(p.x, p.y, 5)) return p;
    }
    return { x: 100, y: WALL + 14 };
  }

  // ---------- личное пространство ----------
  const others = (self) => Object.values(sprites).filter((o) => o !== self && !o.seated);
  function endOf(o) { const e = o.path.length ? o.path[o.path.length - 1] : { x: o.x + 6, y: o.y }; return e; }
  // занято ли место: кто-то там стоит или туда идёт
  function occupied(x, y, self) {
    return others(self).some((o) => { const e = endOf(o); return (Math.abs(e.x - x) < 13 && Math.abs(e.y - y) < 8) || (!o.moving && Math.abs(o.x + 6 - x) < 13 && Math.abs(o.y - y) < 8); });
  }
  // ближайшее свободное место рядом с желаемой точкой (очередь у кофемашины и т.п.)
  // кто кому уступает: спешащий на работу важнее, дальше — по порядку в списке
  function priority(o) { return (o.status === 'working' ? 1000 : 0) + (o.order || 0); }
  function freeSpot(x, y, self) {
    const offs = [[0, 0], [-15, 0], [15, 0], [-30, 0], [30, 0], [0, 11], [-15, 11], [15, 11], [-45, 0], [45, 0], [0, 22]];
    for (const [dx, dy] of offs) {
      const px2 = x + dx, py2 = y + dy;
      if (!blockedPoint(px2, py2) && !occupied(px2, py2, self)) return [px2, py2];
    }
    return [x, y];
  }

  // ---------- реплики ----------
  const LINES = {
    coffee: ['Кофе-брейк ☕', 'Ещё чашку — и за ревью', 'Двойной эспрессо', 'Кто допил кофе?!'],
    boardNews: ['О, новый issue', 'Кто-то ответил на PR!', 'Свежие новости', 'Надо глянуть'],
    boardEmpty: ['Пусто… подозрительно', 'Всё прочитано 👌', 'Тишина'],
    windowNight: ['Город не спит', 'Уже поздно…', 'Красиво ночью'],
    windowDay: ['Хорошая погода', 'Выйти бы погулять', 'Солнце!'],
    plant: ['Полью фикус 💧', 'Расти большой', 'Цветку тоже нужен отдых'],
    start: ['Погнали!', 'Беру задачу', 'Так-так…', 'Сейчас сделаю'],
    done: ['Готово!', 'Сделано ✓', 'Ура!', 'Принимайте работу'],
    error: ['Упс…', 'Что-то сломалось', 'Хм, ошибка', 'Это не я!'],
    hello: ['Привет!', 'Чем помочь?', 'Я тут!', 'Слушаю'],
    giveWay: ['Проходи', 'После тебя', 'Ой, извини', 'Разминёмся'],
    ask: ['Нужно твоё решение', 'Применять?', 'Глянь, пожалуйста', 'Жду ответа'],
    mail: ['Почта!', 'Что там пришло?'],
    chats: [
      ['Видел новый PR?', 'Ага, там 400 файлов 😅'],
      ['CI опять красный', 'Перезапусти, обычно помогает'],
      ['Кто сломал main?', 'Точно не я'],
      ['Спеку обновили?', 'Почти, пара схем осталась'],
      ['Обед?', 'После мерджа'],
      ['Ревью оставишь?', 'Только LGTM, без вопросов 😄'],
      ['Опять мердж-конфликт', 'Классика'],
    ],
  };
  const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];
  function say(sp, text, ms = 2800) { sp.speech = { text, until: performance.now() + ms }; }

  // ---------- распорядок: сотрудник выполняет шаги по очереди ----------
  // шаг: {go:[x,y]} идти · {seat} к своему стулу · {sit}/{stand} · {pose} · {face} · {say} · {wait} · {waitFor} · {fn}
  function plan(sp, type, steps) { sp.act = { type, steps, i: 0, waitUntil: 0 }; sp.path = []; sp.pose = null; }
  function seatPoint(sp) { return { x: sp.desk.x + 24, y: sp.desk.y + 30 }; }
  function runAct(sp, now) {
    const a = sp.act; if (!a || sp.path.length) return;
    if (a.waitUntil && now < a.waitUntil) return;
    if (a.i >= a.steps.length) { sp.act = null; return; }
    const s = a.steps[a.i];
    if (s.waitFor && !s.waitFor() && now < (a.waitForUntil || (a.waitForUntil = now + 6000))) return;
    a.i++; a.waitUntil = 0; a.waitForUntil = 0;
    if (s.go) { sp.sit = false; const [gx, gy] = s.exact ? s.go : freeSpot(s.go[0], s.go[1], sp); sp.path = findPath(sp.x + 6, sp.y, gx, gy); }
    if (s.seat && sp.desk) { const st = seatPoint(sp); sp.path = sp.sit ? [] : [...findPath(sp.x + 6, sp.y, st.x, st.y + 8), st]; }
    if (s.stand) { if (sp.sit && sp.desk) sp.path = [{ x: sp.x + 6, y: sp.desk.y + 38 }]; sp.sit = false; }
    if (s.sit) sp.sit = true;
    if ('pose' in s) sp.pose = s.pose;
    if (s.face) sp.dir = s.face;
    if (s.say) say(sp, typeof s.say === 'string' ? s.say : pick(s.say), s.sayMs);
    if (s.fn) s.fn(sp, now);
    if (s.wait) a.waitUntil = now + (Array.isArray(s.wait) ? s.wait[0] + Math.random() * (s.wait[1] - s.wait[0]) : s.wait);
  }

  function idleSprites() {
    return agents.map((a) => sprites[a.id]).filter((sp) => sp && sp.status !== 'working' && (!sp.act || sp.act.type === 'wander'));
  }

  function pickActivity(sp, now) {
    const day = daylight(Date.now());
    const unread = news.some((n) => n.unread);
    const opts = [
      ['wander', 30], ['coffee', 16], ['board', unread ? 18 : 7], ['window', 9], ['plant', 6],
      ['chat', idleSprites().filter((o) => o !== sp).length ? 16 : 0],
      ['nap', sp.desk && day < 0.3 ? 8 : 0],
    ];
    let r = Math.random() * opts.reduce((t, o) => t + o[1], 0), type = 'wander';
    for (const [k, w] of opts) { if ((r -= w) < 0) { type = k; break; } }
    const p = floorPoint();
    switch (type) {
      case 'coffee':
        return plan(sp, type, [{ go: [COFFEE.x + 6, WALL + 8] }, { pose: 'back', say: LINES.coffee, wait: 2600, fn: () => { for (let i = 0; i < 6; i++) particles.push({ x: COFFEE.x + 5, y: COFFEE.y + 5, vx: (Math.random() - 0.5) * 0.01, vy: -0.015, g: 0, life: 1500, c: 'rgba(230,238,232,.6)' }); } },
          { pose: null, fn: (s2, t) => { s2.mug = true; s2.mugUntil = t + 14000; } }, { go: [p.x, p.y] }, { wait: [1500, 3500] }]);
      case 'board':
        return plan(sp, type, [{ go: [BOARD.x + 8 + Math.random() * 66, WALL + 8] }, { pose: 'back', fn: (s2) => say(s2, pick(news.some((n) => n.unread) ? LINES.boardNews : LINES.boardEmpty)), wait: 3500 }, { pose: null }, { wait: 800 }]);
      case 'window':
        return plan(sp, type, [{ go: [WINDOW.x + 14 + Math.random() * 76, WALL + 8] }, { pose: 'back', say: day > 0.5 ? LINES.windowDay : LINES.windowNight, wait: 4500 }, { pose: null }]);
      case 'plant': {
        const pl = pick(PLANTS);
        return plan(sp, type, [{ go: pl.stand }, { face: pl.x < sp.x ? -1 : 1, say: LINES.plant, wait: 2600, fn: () => { for (let i = 0; i < 8; i++) particles.push({ x: pl.x + 6 + (Math.random() - 0.5) * 8, y: pl.y - 16, vx: 0, vy: 0.02 + Math.random() * 0.01, g: 0, life: 700, c: '#7fc8ff' }); } }]);
      }
      case 'nap':
        return plan(sp, type, [{ seat: true }, { sit: true, pose: 'nap', wait: [14000, 26000] }, { stand: true, pose: null }, { wait: 600 }]);
      case 'chat': {
        const partner = pick(idleSprites().filter((o) => o !== sp));
        const [q, a] = pick(LINES.chats);
        let m = floorPoint(), mx = m.x;
        for (let k = 0; k < 40; k++) {
          m = floorPoint(); mx = Math.max(22, Math.min(W - 22, m.x));
          const ok = [mx - 9, mx + 9].every((x) => !blockedPad(x, m.y, 3) && !occupied(x, m.y, sp) && !occupied(x, m.y, partner));
          if (ok) break;
        }
        plan(partner, 'chatB', [{ go: [mx + 9, m.y], exact: true }, { face: -1, wait: 7500 }, { wait: 600 }]);
        return plan(sp, type, [{ go: [mx - 9, m.y], exact: true }, { waitFor: () => !partner.path.length }, { face: 1, say: q, wait: 2400 },
          { fn: () => { if (partner.act && partner.act.type === 'chatB') { partner.dir = -1; say(partner, a); } }, wait: 2800 }, { wait: 500 }]);
      }
      default:
        return plan(sp, 'wander', [{ go: [p.x, p.y] }, { wait: [1500, 4500] }]);
    }
  }

  // ---------- персонажи ----------
  function syncSprites() {
    const now = performance.now();
    agents.forEach((a, i) => {
      let sp = sprites[a.id];
      if (!sp || sp.color !== a.color) {
        const p = sp ? { x: sp.x + 6, y: sp.y } : floorPoint();
        sp = sprites[a.id] = { x: p.x - 6, y: p.y, path: [], act: null, look: makeLook(a.id, a.color), color: a.color, frame: 0, dir: 1, status: undefined, mug: false, sit: false, pose: null, speech: null };
        plan(sp, 'wander', [{ wait: 400 + Math.random() * 2500 }]);
      }
      sp.desk = DESKS[i] || null; sp.order = agents.length - i; sp.id = a.id;
      const st = a.run ? a.run.status : null;
      if (sp.status === 'working' && st !== 'working') {
        if (st === 'done') { confetti(sp.x + 6, sp.y - 26); plan(sp, 'celebrate', [{ stand: true }, { pose: 'jump', say: LINES.done, wait: 2600 }, { pose: null }]); }
        else plan(sp, 'oops', [{ stand: true }, { pose: 'oops', say: LINES.error, wait: 2600 }, { pose: null }]);
      }
      sp.status = st;
      const waiting = !!(a.run && a.run.status === 'working' && a.run.waiting);
      sp.waiting = waiting;
    });
    Object.keys(sprites).forEach((id) => { if (!agents.find((a) => a.id === id)) delete sprites[id]; });
  }

  function updateSprite(sp, dt, now) {
    if (sp.status === 'working' && (!sp.act || sp.act.type !== 'work')) {
      if (sp.desk) plan(sp, 'work', [{ seat: true }, { sit: true, pose: null, say: LINES.start }, { wait: 1e12 }]);
      else plan(sp, 'work', [{ say: LINES.start }, { wait: 1e12 }]);
    }
    if (sp.status !== 'working' && !sp.act) pickActivity(sp, now);
    runAct(sp, now);

    sp.moving = false;
    if (sp.path.length) {
      const t = sp.path[0];
      const cx = sp.x + 6, dx = t.x - cx, dy = t.y - sp.y, dist = Math.hypot(dx, dy);
      const speed = (sp.act && sp.act.type === 'work' ? 0.06 : 0.03) * dt;
      if (dist <= speed) { sp.x = t.x - 6; sp.y = t.y; sp.path.shift(); }
      else {
        const ux = dx / dist, uy = dy / dist;
        let nx = sp.x + ux * speed, ny = sp.y + uy * speed;
        // садимся на стул или встаём с него — идём строго по прямой, без уворотов и перестроений
        const end = sp.path[sp.path.length - 1];
        const precise = Math.hypot(end.x - cx, end.y - sp.y) <= 12 && ((sp.path.length === 1 && blockedPoint(end.x, end.y)) || blockedPoint(cx, sp.y));
        if (precise) { sp.x = nx; sp.y = ny; sp.moving = true; if (Math.abs(dx) > 0.3) sp.dir = dx > 0 ? 1 : -1; }
        else {
        // обходим тех, кто впереди: шаг в сторону, перпендикулярно движению
        let yieldNow = false;
        const ghost = now < (sp.ghostUntil || 0);
        // не наступаем на пятки: если вплотную к кому-то, тот, у кого приоритет ниже, сбавляет шаг
        if (!ghost) for (const o of others(sp)) {
          if (o.realMove && Math.abs(o.x - sp.x) < 10 && Math.abs(o.y - sp.y) < 6 && priority(o) > priority(sp)) {
            nx = sp.x + ux * speed * 0.3; ny = sp.y + uy * speed * 0.3;
            if (o.realMove && now >= (sp.noYieldUntil || 0)) { const ax = o.x - sp.x, ay = o.y - sp.y; if (ax * ux + ay * uy > 0) { nx = sp.x; ny = sp.y; yieldNow = true; } } // сосед впереди реально идёт — ждём
            break;
          }
        }
        if (!ghost) for (const o of others(sp)) {
          const ox = o.x + 6 - (cx + ux * 6), oy = o.y - (sp.y + uy * 6);
          const near = (ox / 12) ** 2 + (oy / 7) ** 2;
          if (near < 1) {
            // в сторону от соседа; выбранную сторону держим полсекунды, чтобы не дёргаться
            if (!(now < (sp.sideUntil || 0))) { sp.side = ux * oy - uy * ox > 0 ? -1 : 1; sp.sideUntil = now + 600; }
            const side = sp.side;
            const sx = -uy * side, sy = ux * side;
            const tx2 = nx + sx * speed * 1.2, ty2 = ny + sy * speed * 1.2;
            if (!blockedPoint(tx2 + 6, ty2)) { nx = tx2; ny = ty2; }
            else if (o.realMove && priority(o) > priority(sp) && now >= (sp.noYieldUntil || 0)) yieldNow = true; // тесно — уступает тот, у кого ниже приоритет
          }
        }
        if (yieldNow) {
          sp.yielded = (sp.yielded || 0) + dt;
          if (sp.yielded > 700) { sp.yielded = 0; sp.noYieldUntil = now + 1500; } // хватит уступать — проходим
        } else if (blockedPoint(nx + 6, ny)) {
          // шаг ведёт в мебель — не шагаем, а строим маршрут заново от текущей точки
          sp.path = blockedPoint(end.x, end.y) ? [...findPath(cx, sp.y, end.x, end.y + 8), end] : findPath(cx, sp.y, end.x, end.y);
        } else { sp.x = nx; sp.y = ny; }
        }
      }
      sp.moving = true;
      if (Math.abs(dx) > 0.3) sp.dir = dx > 0 ? 1 : -1;
    }
    if (!sp.moving && !sp.sit) {
      // стоим слишком близко — плавно расходимся
      for (const o of others(sp)) {
        const ox = o.x - sp.x, oy = o.y - sp.y;
        if (Math.abs(ox) < 11 && Math.abs(oy) < 6) {
          // расходимся в разные стороны: при точном совпадении решает порядок в списке
          const dirx = Math.abs(ox) < 0.5 ? ((sp.order || 0) > (o.order || 0) ? 1 : -1) : -Math.sign(ox);
          const step = 0.02 * dt;
          if (!blockedPoint(sp.x + dirx * step + 6, sp.y)) sp.x += dirx * step;
          else if (!blockedPoint(sp.x - dirx * step + 6, sp.y)) sp.x -= dirx * step;
          else { const diry = oy <= 0 ? 1 : -1; if (!blockedPoint(sp.x + 6, sp.y + diry * step)) sp.y += diry * step; }
        }
      }
    }
    // ждёт ответа — напоминает о вопросе, пока не ответишь
    if (sp.waiting && (!sp.speech || !LINES.ask.includes(sp.speech.text) || now > sp.speech.until)) say(sp, sp.askLine || (sp.askLine = pick(LINES.ask)), 60000);
    if (!sp.waiting && sp.askLine) { if (sp.speech && sp.speech.text === sp.askLine) sp.speech = null; sp.askLine = null; }
    if (sp.mug && now > sp.mugUntil) sp.mug = false;
    // нет продвижения к точке маршрута 2 секунды — разруливаем
    if (sp.path.length) {
      const wp = sp.path[0], key = sp.path.length + ':' + wp.x + ':' + wp.y;
      const d = Math.hypot(wp.x - (sp.x + 6), wp.y - sp.y);
      if (sp.stallKey !== key || d < sp.bestDist - 1) { sp.stallKey = key; sp.bestDist = d; sp.stallT = 0; }
      else sp.stallT += dt;
      if (sp.stallT > 1200) {
        sp.stallT = 0; sp.bestDist = 1e9;
        const blocker = others(sp).find((o) => Math.hypot(o.x - sp.x, o.y - sp.y) < 16);
        if (blocker && sp.status !== 'working' && priority(sp) < priority(blocker) + (blocker.status === 'working' ? 0 : 1)) {
          say(sp, pick(LINES.giveWay), 1800); sp.path = []; sp.act = null; sp.pose = null; // уступаем и идём заниматься другим
        } else if (blocker) {
          sp.noYieldUntil = now + 1500; sp.ghostUntil = now + 1200; // мы главнее — проходим
        } else {
          const end = sp.path[sp.path.length - 1];
          sp.path = blockedPoint(end.x, end.y) ? [...findPath(sp.x + 6, sp.y, end.x, end.y + 8), end] : findPath(sp.x + 6, sp.y, end.x, end.y);
        }
      }
    } else { sp.stallT = 0; sp.stallKey = null; }
    sp.realMove = sp.lastX !== undefined && Math.hypot(sp.x - sp.lastX, sp.y - sp.lastY) > 0.05;
    sp.lastX = sp.x; sp.lastY = sp.y;
    sp.seated = sp.sit && !sp.path.length && !!sp.desk;
    sp.frame += dt;
  }

  function drawPerson(sp, now, hi) {
    const set = hi ? sp.look.hi : sp.look.normal;
    let x = Math.round(sp.x), y = Math.round(sp.y);
    if (sp.seated) {
      const nod = sp.pose === 'nap' ? Math.round(Math.sin(now / 900)) : 0;
      b.drawImage(set.back, x, y - 22 + Math.max(0, nod));
      if (sp.status === 'working') {
        const k = Math.floor(now / 110) % 2;
        px(x - 1, y - 13 - k, 2, 3, OUT); px(x - 1, y - 13 - k, 1, 2, sp.look.skin);
        px(x + 11, y - 13 - (1 - k), 2, 3, OUT); px(x + 12, y - 13 - (1 - k), 1, 2, sp.look.skin);
      }
      return;
    }
    let bob = sp.moving ? Math.floor(sp.frame / 130) % 2 : 0;
    if (sp.pose === 'jump') bob = Math.round(Math.abs(Math.sin(now / 130)) * 4);
    if (sp.pose === 'oops') x += Math.round(Math.sin(now / 40));
    px(x + 1, y - 1, 10, 2, 'rgba(10,6,14,.4)');
    const img = sp.pose === 'back' ? set.backStand : sp.moving ? (Math.floor(sp.frame / 130) % 2 ? set.a : set.b) : set.idle;
    b.save();
    if (sp.dir < 0 && sp.pose !== 'back') { b.translate(x + 12, 0); b.scale(-1, 1); b.drawImage(img, 0, y - 20 - bob); }
    else b.drawImage(img, x, y - 20 - bob);
    b.restore();
    if (sp.mug && sp.pose !== 'back') { const mx = sp.dir > 0 ? x + 11 : x - 2; px(mx, y - 8 - bob, 3, 3, '#efe6d2'); if (Math.floor(now / 300) % 3 === 0) px(mx + 1, y - 11 - bob, 1, 1, 'rgba(255,255,255,.5)'); }
  }

  // ---------- пиксельные иконки над головой ----------
  // Большой мигающий «?» — сотрудник ждёт твоего ответа
  function askBubble(cx, top, now) {
    const w = 17, h = 15, x = Math.round(cx - w / 2), y = Math.round(top - h - Math.abs(Math.sin(now / 220)) * 3);
    const on = Math.floor(now / 500) % 2 === 0;
    const bg = on ? '#ffc86b' : '#ffdf9e';
    px(x - 1, y, w + 2, h, OUT); px(x, y - 1, w, h + 2, OUT); px(x, y, w, h, bg); px(x, y, w, 1, '#fff1cf');
    px(x + 7, y + h + 1, 3, 1, OUT); px(x + 8, y + h + 1, 1, 2, OUT); px(x + 7, y + h, 3, 1, bg);
    const c = '#3a2508';
    // «?» толщиной в 2 пикселя
    px(x + 6, y + 2, 5, 2, c); px(x + 10, y + 3, 2, 3, c); px(x + 8, y + 6, 3, 2, c); px(x + 8, y + 8, 2, 2, c); px(x + 8, y + 11, 2, 2, c);
    px(x + 5, y + 3, 2, 2, c);
  }

  function iconBubble(cx, top, kind, now) {
    if (kind === 'ask') return askBubble(cx, top, now);
    const w = 13, h = 9, x = Math.round(cx - w / 2), y = Math.round(top - h);
    const bg = kind === 'error' ? '#ff7a6b' : kind === 'done' ? '#9fe6b4' : kind === 'ask' ? '#ffc86b' : '#e6eee8';
    px(x - 1, y, w + 2, h, OUT); px(x, y - 1, w, h + 2, OUT); px(x, y, w, h, bg); px(x, y, w, 1, shade(bg, 0.4));
    px(x + 5, y + h + 1, 3, 1, OUT); px(x + 6, y + h + 1, 1, 2, OUT); px(x + 5, y + h, 3, 1, bg);
    if (kind === 'working') { for (let i = 0; i < 3; i++) { const up = Math.floor(now / 180) % 3 === i ? 1 : 0; px(x + 3 + i * 3, y + 4 - up, 2, 2, '#2c4f57'); } }
    if (kind === 'done') { [[3, 4], [4, 5], [5, 6], [6, 5], [7, 4], [8, 3], [9, 2]].forEach(([i, j]) => px(x + i, y + j, 1, 2, '#1d4a2c')); }
    if (kind === 'ask') { const k = Math.floor(now / 400) % 2; px(x + 5, y + 1 + k, 3, 1, '#3a2508'); px(x + 8, y + 2 + k, 1, 2, '#3a2508'); px(x + 6, y + 4 + k, 2, 1, '#3a2508'); px(x + 6, y + 5 + k, 1, 1, '#3a2508'); px(x + 6, y + 7, 1, 1, '#3a2508'); }
    if (kind === 'error') { px(x + 6, y + 2, 1, 4, '#3a0d0d'); px(x + 6, y + 7, 1, 1, '#3a0d0d'); }
  }

  // ---------- частицы ----------
  function confetti(x, y) {
    const cols = ['#ffc86b', '#7fe3e0', '#ff7a6b', '#9fe6b4', '#a9d2ff'];
    for (let i = 0; i < 26; i++) particles.push({ x, y, vx: (Math.random() - 0.5) * 0.12, vy: -0.08 - Math.random() * 0.08, g: 0.00025, life: 1600 + Math.random() * 600, c: cols[i % cols.length] });
  }
  function steam(now) {
    if (Math.random() < 0.04) particles.push({ x: COFFEE.x + 5 + Math.random() * 2, y: COFFEE.y + 5, vx: (Math.random() - 0.5) * 0.004, vy: -0.012, g: 0, life: 1800, c: 'rgba(230,238,232,.55)' });
  }
  function updateParticles(dt) {
    for (let i = particles.length - 1; i >= 0; i--) {
      const p = particles[i]; p.vy += p.g * dt; p.x += p.vx * dt; p.y += p.vy * dt; p.life -= dt;
      if (p.life <= 0) particles.splice(i, 1);
    }
  }

  // ---------- почтальон ----------
  function sendPostman() {
    if (postman) return;
    postman = { x: DOOR.x + 6, y: WALL + 4, phase: 'in', frame: 0, dir: 1, moving: true, look: makeLook('postman-7', '#3d6fd6'), status: null };
  }
  function updatePostman(dt) {
    if (!postman) return;
    if (postman.phase === 'pin') { postman.wait -= dt; if (postman.wait <= 0) { postman.phase = 'out'; postman.moving = true; } return; }
    const t = postman.phase === 'in' ? { x: BOARD.x + 34, y: WALL + 8 } : { x: DOOR.x + 6, y: WALL + 4 };
    const dx = t.x - postman.x, dy = t.y - postman.y, d = Math.hypot(dx, dy);
    if (d < 1) { if (postman.phase === 'in') { postman.phase = 'pin'; postman.wait = 1600; postman.moving = false; idleSprites().forEach((sp) => { if (Math.random() < 0.5) plan(sp, 'board', [{ say: LINES.mail, wait: 500 }, { go: [BOARD.x + 8 + Math.random() * 66, WALL + 8] }, { pose: 'back', fn: (s2) => say(s2, pick(LINES.boardNews)), wait: 3200 }, { pose: null }]); }); } else postman = null; return; }
    const k = Math.min(1, (0.045 * dt) / d);
    postman.x += dx * k; postman.y += dy * k; postman.dir = dx > 0 ? 1 : -1; postman.frame += dt; postman.moving = true;
  }

  // ---------- свет ----------
  function glow(x, y, r, color, a) {
    const g = l.createRadialGradient(x, y, 0, x, y, r);
    g.addColorStop(0, color.replace('A', a)); g.addColorStop(1, color.replace('A', 0));
    l.fillStyle = g; l.fillRect(x - r, y - r, r * 2, r * 2);
  }

  function drawLighting(now, day) {
    const amb = mix([58, 66, 112], [255, 250, 242], day);
    l.globalCompositeOperation = 'source-over';
    l.fillStyle = rgb(...amb); l.fillRect(0, 0, W, H);
    l.globalCompositeOperation = 'lighter';
    // дневной свет из окна
    glow(WINDOW.x + WINDOW.w / 2, WINDOW.y + 60, 110, 'rgba(150,170,220,A)', 0.25 + day * 0.25);
    // лампы на столах
    const flick = 0.92 + Math.sin(now / 90) * 0.02;
    DESKS.forEach((d, i) => {
      const a = agents[i];
      if (d.lamp) glow(d.x + 6, d.y + 4, 46, 'rgba(255,190,110,A)', 0.55 * flick);
      const st = a && a.run ? a.run.status : null;
      if (st === 'working' && a.run.waiting) glow(d.x + 25, d.y - 4, 40, 'rgba(255,190,90,A)', 0.5 + Math.sin(now / 250) * 0.12);
      else if (st === 'working') glow(d.x + 25, d.y - 4, 38, 'rgba(110,220,230,A)', 0.55 + Math.sin(now / 200) * 0.05);
      else if (st === 'error') glow(d.x + 25, d.y - 4, 30, 'rgba(255,110,100,A)', 0.45);
      else if (st === 'done') glow(d.x + 25, d.y - 4, 26, 'rgba(140,230,170,A)', 0.35);
      else if (a) glow(d.x + 25, d.y - 4, 18, 'rgba(120,140,220,A)', 0.2);
    });
    // кофемашина, доска, табличка
    glow(COFFEE.x + 6, COFFEE.y + 4, 34, 'rgba(255,170,110,A)', 0.4);
    glow(BOARD.x + BOARD.w / 2, BOARD.y + 6, 60, 'rgba(255,210,150,A)', 0.42);
    glow(DOOR.x + 12, DOOR.y - 6, 22, 'rgba(110,220,230,A)', 0.4);
    glow(RACK.x + 9, RACK.y + 20, 22, 'rgba(110,220,230,A)', 0.25);
    // общий потолочный свет
    glow(W / 2, 120, 230, 'rgba(255,220,180,A)', 0.18);
    l.globalCompositeOperation = 'source-over';
    b.globalCompositeOperation = 'multiply';
    b.drawImage(light, 0, 0);
    b.globalCompositeOperation = 'source-over';
  }

  function vignette() {
    const g = b.createRadialGradient(W / 2, H / 2, H * 0.45, W / 2, H / 2, W * 0.7);
    g.addColorStop(0, 'rgba(10,8,20,0)'); g.addColorStop(1, 'rgba(10,8,20,.45)');
    b.fillStyle = g; b.fillRect(0, 0, W, H);
  }

  // ---------- подписи (в полном разрешении) ----------
  function nameTag(x, y, text, sel, status) {
    const fs = 12 * DPR;
    lc.font = `600 ${fs}px "Rubik", system-ui, -apple-system, sans-serif`;
    const tw = lc.measureText(text).width;
    const dot = status ? 6 * DPR : 0;
    const padX = 8 * DPR, gap = dot ? 5 * DPR : 0;
    const w = Math.round(tw + padX * 2 + dot + gap), h = Math.round(19 * DPR);
    const X = Math.round(x * LS - w / 2), Y = Math.round(y * LS);
    lc.fillStyle = sel ? '#ffc86b' : 'rgba(14,22,28,.85)';
    roundRect(X, Y, w, h, h / 2); lc.fill();
    if (dot) {
      lc.fillStyle = { working: '#7fe3e0', done: '#9fe6b4', error: '#ff7a6b', ask: '#ffc86b' }[status];
      lc.beginPath(); lc.arc(X + padX + dot / 2, Y + h / 2, dot / 2, 0, Math.PI * 2); lc.fill();
    }
    lc.fillStyle = sel ? '#1d1608' : '#e6eee8';
    lc.textAlign = 'left'; lc.textBaseline = 'middle';
    lc.fillText(text, X + padX + dot + gap, Y + h / 2 + 0.5 * DPR);
  }
  function roundRect(x, y, w, h, r) { lc.beginPath(); lc.moveTo(x + r, y); lc.arcTo(x + w, y, x + w, y + h, r); lc.arcTo(x + w, y + h, x, y + h, r); lc.arcTo(x, y + h, x, y, r); lc.arcTo(x, y, x + w, y, r); lc.closePath(); }

  function speechBubble(x, y, text, left) {
    const fs = 12 * DPR;
    lc.font = `500 ${fs}px "Rubik", system-ui, -apple-system, sans-serif`;
    const tw = lc.measureText(text).width;
    const pad = 8 * DPR, h = Math.round(22 * DPR), w = Math.round(tw + pad * 2), tail = 5 * DPR;
    let X = Math.round(x * LS - w / 2); X = Math.max(4 * DPR, Math.min(labels.width - w - 4 * DPR, X));
    const Y = Math.round(y * LS - h - tail);
    lc.globalAlpha = Math.min(1, left / 250);
    lc.fillStyle = 'rgba(8,14,18,.35)'; roundRect(X + 2 * DPR, Y + 2 * DPR, w, h, 7 * DPR); lc.fill();
    lc.fillStyle = '#f4f1e6'; roundRect(X, Y, w, h, 7 * DPR); lc.fill();
    const tx = Math.max(X + 10 * DPR, Math.min(X + w - 10 * DPR, x * LS));
    lc.beginPath(); lc.moveTo(tx - 5 * DPR, Y + h - 1); lc.lineTo(tx, Y + h + tail); lc.lineTo(tx + 5 * DPR, Y + h - 1); lc.closePath(); lc.fill();
    lc.fillStyle = '#1b2329'; lc.textAlign = 'left'; lc.textBaseline = 'middle';
    lc.fillText(text, X + pad, Y + h / 2 + 0.5 * DPR);
    lc.globalAlpha = 1;
  }
  function zzz(x, y, now) {
    lc.font = `600 ${11 * DPR}px "Rubik", system-ui, sans-serif`;
    lc.textAlign = 'center'; lc.textBaseline = 'middle';
    for (let i = 0; i < 3; i++) {
      const t = ((now / 1400 + i / 3) % 1);
      lc.globalAlpha = Math.sin(t * Math.PI);
      lc.fillStyle = '#a9d2ff';
      lc.font = `600 ${(9 + t * 6) * DPR}px "Rubik", system-ui, sans-serif`;
      lc.fillText('z', (x + t * 8) * LS, (y - t * 14) * LS);
    }
    lc.globalAlpha = 1;
  }

  // ---------- главный цикл ----------
  let last = performance.now();
  function frame(now) {
    const dt = Math.min(50, now - last); last = now;
    const wall = Date.now();
    const day = daylight(wall);

    agents.forEach((a) => sprites[a.id] && updateSprite(sprites[a.id], dt, now));
    updatePostman(dt); steam(now); updateParticles(dt);

    b.clearRect(0, 0, W, H);
    drawFloor();
    drawWall(wall, day);

    const items = [];
    DESKS.forEach((d, i) => { items.push({ y: d.y + 15, draw: () => drawDesk(d, agents[i], now) }); items.push({ y: d.y + 31, draw: () => drawChair(d) }); });
    agents.forEach((a) => { const sp = sprites[a.id]; if (sp) items.push({ y: sp.y, draw: () => drawPerson(sp, now, a.id === hoverId || a.id === selectedId) }); });
    if (postman) items.push({ y: postman.y, draw: () => { drawPerson(postman, now, false); const bx = postman.dir > 0 ? postman.x - 2 : postman.x + 10; px(bx, postman.y - 10, 4, 6, '#8a5a3a'); px(bx, postman.y - 10, 4, 1, '#a8744e'); } });
    items.push({ y: 196, draw: () => bigPlant(6, 186, now) }, { y: 196, draw: () => bigPlant(W - 18, 186, now) }, { y: WALL + 10, draw: () => bigPlant(166, WALL - 2, now) });
    items.sort((p, q) => p.y - q.y).forEach((o) => o.draw());

    particles.forEach((p) => px(p.x, p.y, 1, 1, p.c));

    drawLighting(wall, day);

    // эмиссия поверх света: экраны и светодиоды остаются яркими
    b.globalCompositeOperation = 'lighter';
    DESKS.forEach((d, i) => { const a = agents[i]; if (a && a.run && a.run.status === 'working') { b.fillStyle = 'rgba(90,190,200,.18)'; b.fillRect(d.x + 17, d.y - 13, 16, 9); } });
    b.globalCompositeOperation = 'source-over';

    // иконки над головами
    agents.forEach((a) => {
      const sp = sprites[a.id]; if (!sp) return;
      const st = sp.status;
      const seen = handlers.isSeen && a.run && handlers.isSeen(a.id + a.run.finishedAt);
      const cx = sp.seated ? sp.desk.x + 25 : sp.x + 6;
      const top = sp.seated ? sp.desk.y - 18 : sp.y - 23 - (sp.pose === 'jump' ? 4 : 0);
      if (st === 'working') iconBubble(cx, top - (sp.waiting ? Math.round(Math.abs(Math.sin(now / 250)) * 2) : 0), sp.waiting ? 'ask' : 'working', now);
      else if ((st === 'done' || st === 'error') && !seen) iconBubble(cx, top - Math.round(Math.abs(Math.sin(now / 300)) * 2), st, now);
      if (a.id === selectedId && !st) { const ay = top - 3 + Math.round(Math.sin(now / 250)); px(cx - 2, ay, 5, 1, '#ffc86b'); px(cx - 1, ay + 1, 3, 1, '#ffc86b'); px(cx, ay + 2, 1, 1, '#ffc86b'); }
    });
    if (postman && postman.phase === 'pin') { const cx = postman.x + 6, top = postman.y - 23; iconBubble(cx, top, 'working', now); }

    vignette();

    ctx.imageSmoothingEnabled = false;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(buf, 0, 0, W * S, H * S);

    lc.clearRect(0, 0, labels.width, labels.height);
    const tnow = performance.now();
    agents.forEach((a) => {
      const sp = sprites[a.id]; if (!sp) return;
      const cx = sp.x + 6;
      nameTag(cx, sp.seated ? sp.y + 5 : sp.y + 3, a.name, a.id === selectedId, sp.waiting ? 'ask' : sp.status);
      const headTop = sp.seated ? sp.y - 24 : sp.y - 24;
      const hasIcon = sp.status === 'working' || ((sp.status === 'done' || sp.status === 'error') && !(handlers.isSeen && a.run && handlers.isSeen(a.id + a.run.finishedAt)));
      if (sp.pose === 'nap' && sp.seated) zzz(cx + 4, sp.y - 22, now);
      if (sp.speech && tnow < sp.speech.until) speechBubble(sp.seated ? sp.desk.x + 25 : cx, (sp.seated ? sp.desk.y - 18 : headTop) - (sp.waiting ? 21 : hasIcon ? 13 : 1), sp.speech.text, sp.speech.until - tnow);
    });

    requestAnimationFrame(frame);
  }

  // ---------- ввод ----------
  function toLogical(e) {
    const r = canvas.getBoundingClientRect();
    return { x: ((e.clientX - r.left) / r.width) * W, y: ((e.clientY - r.top) / r.height) * H };
  }
  function agentAt(x, y) {
    let hit = null, best = 1e9;
    agents.forEach((a) => {
      const sp = sprites[a.id]; if (!sp) return;
      const bx = sp.x, by = sp.seated ? sp.y - 4 : sp.y;
      if (x >= bx - 2 && x <= bx + 14 && y >= by - 22 && y <= by + 6) { const d = Math.abs(bx + 6 - x) + Math.abs(by - 10 - y); if (d < best) { best = d; hit = a; } }
    });
    if (!hit) DESKS.forEach((d, i) => { if (agents[i] && x >= d.x && x <= d.x + 48 && y >= d.y - 15 && y <= d.y + 32) hit = agents[i]; });
    return hit;
  }
  const onBoard = (x, y) => x >= BOARD.x - 3 && x <= BOARD.x + BOARD.w + 3 && y >= BOARD.y - 3 && y <= BOARD.y + BOARD.h + 3;

  function resize() {
    const stage = canvas.parentElement.parentElement;
    const fit = Math.max(1, Math.min((stage.clientWidth - 40) / W, (stage.clientHeight - 40) / H));
    S = Math.ceil(fit);
    const cw = Math.floor(W * fit), ch = Math.floor(H * fit);
    canvas.width = W * S; canvas.height = H * S;
    canvas.style.width = cw + 'px'; canvas.style.height = ch + 'px';
    DPR = window.devicePixelRatio || 1;
    labels.width = Math.round(cw * DPR); labels.height = Math.round(ch * DPR);
    labels.style.width = cw + 'px'; labels.style.height = ch + 'px';
    LS = labels.width / W;
  }

  window.Scene = {
    init(c, h) {
      canvas = c; ctx = c.getContext('2d'); handlers = h || {};
      const frameEl = document.createElement('div'); frameEl.className = 'frame';
      c.parentNode.insertBefore(frameEl, c); frameEl.appendChild(c);
      labels = document.createElement('canvas'); labels.className = 'labels'; labels.setAttribute('aria-hidden', 'true');
      frameEl.appendChild(labels); lc = labels.getContext('2d');
      buf = document.createElement('canvas'); buf.width = W; buf.height = H; b = buf.getContext('2d');
      light = document.createElement('canvas'); light.width = W; light.height = H; l = light.getContext('2d');
      skyline = buildSkyline(); buildGrid();
      resize(); window.addEventListener('resize', resize);
      if (window.ResizeObserver) new ResizeObserver(resize).observe(canvas.parentElement.parentElement);
      canvas.addEventListener('click', (e) => {
        const p = toLogical(e);
        if (onBoard(p.x, p.y)) return handlers.onBoard && handlers.onBoard();
        const a = agentAt(p.x, p.y);
        if (a) {
          const sp = sprites[a.id];
          if (sp && sp.status !== 'working' && !sp.seated) { say(sp, pick(LINES.hello), 2000); if (!sp.pose) { sp.pose = 'jump'; setTimeout(() => { if (sp.pose === 'jump') sp.pose = null; }, 600); } }
          if (handlers.onAgent) handlers.onAgent(a.id);
        }
      });
      canvas.addEventListener('mousemove', (e) => {
        const p = toLogical(e); const a = agentAt(p.x, p.y);
        hoverId = a ? a.id : null;
        canvas.style.cursor = a || onBoard(p.x, p.y) ? 'pointer' : 'default';
      });
      canvas.addEventListener('mouseleave', () => (hoverId = null));
      requestAnimationFrame(frame);
    },
    setAgents(list, sel) { agents = list; selectedId = sel; syncSprites(); },
    setSelected(sel) { selectedId = sel; },
    setNews(items) { news = items || []; },
    postman: sendPostman,
    // пиксельный портрет сотрудника для диалогового окна: голова и плечи, крупно
    portrait(id, color, scale = 6) {
      const look = (sprites[id] && sprites[id].look) || makeLook(id, color);
      const src = look.normal.idle;
      const c = document.createElement('canvas');
      c.width = 14 * scale; c.height = 15 * scale;
      const x = c.getContext('2d');
      x.imageSmoothingEnabled = false;
      x.drawImage(src, 0, 0, 12, 14, scale, scale, 12 * scale, 14 * scale);
      return c.toDataURL();
    },
    // для автотестов (test/scene.test.js)
    _test: { blockedPoint, findPath, lineFree, DESKS, W, H, WALL, sprites: () => sprites },
    _debug: () => Object.entries(sprites).map(([id, sp]) => {
      const end = sp.path.length ? sp.path[sp.path.length - 1] : null;
      return {
        id, x: sp.x + 6, y: sp.y, act: sp.act && sp.act.type, status: sp.status, seated: sp.seated, moving: sp.moving, pathLen: sp.path.length,
        desk: sp.desk ? { x: sp.desk.x, y: sp.desk.y } : null,
        blocked: blockedPoint(sp.x + 6, sp.y),
        seatOff: sp.seated ? Math.abs(sp.x + 6 - (sp.desk.x + 24)) + Math.abs(sp.y - (sp.desk.y + 30)) : 0,
        overlapAgent: !sp.seated && Object.values(sprites).some((o) => o !== sp && !o.seated && Math.abs(o.x - sp.x) < 9 && Math.abs(o.y - sp.y) < 5),
        heading: end ? { x: end.x, y: end.y } : null,
      };
    }),
  };
})();
