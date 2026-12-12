// Запускает public/scene.js в Node без браузера: подменяет canvas, DOM и время.
// Сцена думает, что работает в браузере, а мы прокручиваем кадры с любой скоростью.
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const SCENE_SRC = fs.readFileSync(path.join(__dirname, '..', 'public', 'scene.js'), 'utf8');

// «Холст», который принимает любые команды рисования и ничего не делает
function fakeContext() {
  const noop = () => {};
  return new Proxy({}, {
    get(target, prop) {
      if (prop in target) return target[prop];
      if (prop === 'measureText') return (t) => ({ width: String(t).length * 6 });
      if (prop === 'createRadialGradient' || prop === 'createLinearGradient') return () => ({ addColorStop: noop });
      return noop;
    },
    set(target, prop, value) { target[prop] = value; return true; },
  });
}

function fakeElement(tag) {
  const el = {
    tagName: tag, style: {}, width: 0, height: 0, className: '', parentElement: null,
    getContext: () => fakeContext(),
    setAttribute() {}, addEventListener() {},
    appendChild(child) { child.parentElement = el; child.parentNode = el; return child; },
    insertBefore(child) { child.parentElement = el; child.parentNode = el; return child; },
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 1152, height: 648 }),
  };
  el.parentNode = el.parentElement;
  return el;
}

// Детерминированный генератор случайных чисел — один и тот же seed даёт одну и ту же «жизнь» офиса
function seeded(seed) {
  return () => {
    seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function createOffice({ seed = 1, hour = 14 } = {}) {
  let clock = 1000;
  let rafCallback = null;
  const timers = [];

  const stage = fakeElement('main');
  stage.clientWidth = 1200; stage.clientHeight = 700;
  const canvas = fakeElement('canvas');
  canvas.parentElement = stage; canvas.parentNode = stage;

  const math = Object.create(Math);
  math.random = seeded(seed);

  const sandbox = {
    Math: math,
    console,
    URLSearchParams,
    location: { search: `?hour=${hour}` },
    performance: { now: () => clock },
    Date: class extends Date { static now() { return 1796000000000 + clock; } },
    requestAnimationFrame: (cb) => { rafCallback = cb; },
    setTimeout: (fn, ms) => { timers.push({ at: clock + ms, fn }); },
    document: { createElement: (tag) => fakeElement(tag) },
    devicePixelRatio: 1,
    addEventListener() {},
  };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(SCENE_SRC, sandbox, { filename: 'scene.js' });

  const Scene = sandbox.Scene;
  Scene.init(canvas, { isSeen: () => false });

  return {
    Scene,
    get time() { return clock; },
    // Прокрутить офис вперёд на ms миллисекунд, вызывая check после каждого кадра
    run(ms, check) {
      const end = clock + ms;
      while (clock < end) {
        clock += 50;
        for (let i = timers.length - 1; i >= 0; i--) if (timers[i].at <= clock) { const t = timers.splice(i, 1)[0]; t.fn(); }
        const cb = rafCallback; rafCallback = null;
        if (cb) cb(clock);
        if (check) check(Scene._debug(), clock);
      }
    },
  };
}

// Набор сотрудников для тестов
function makeAgents(n) {
  const colors = ['#e8a33d', '#5b8def', '#4fb477', '#c46bd6', '#e0565b', '#3bb3b0', '#8a7fb0', '#d9a441', '#6aa8ff', '#ff7a6b'];
  return Array.from({ length: n }, (_, i) => ({ id: `agent-${i}`, name: `Agent ${i}`, color: colors[i % colors.length], run: null }));
}

module.exports = { createOffice, makeAgents };
