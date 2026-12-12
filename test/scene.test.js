// Тесты поведения офиса. Запуск: npm test  (или node --test test/)
// Каждый тест прокручивает несколько минут жизни офиса за секунды и проверяет правила на каждом кадре.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createOffice, makeAgents } = require('./harness');

// Сколько разных «жизней» офиса прогонять. Больше: TEST_SEEDS=20 npm test
const SEEDS = Array.from({ length: Number(process.env.TEST_SEEDS) || 5 }, (_, i) => i + 1 + Number(process.env.TEST_SEED_OFFSET || 0));
const MINUTE = 60 * 1000;

// Человек нарисован «за» столом, если ноги в полосе стола/монитора
function behindDesk(s, desks) {
  return desks.find((d) => s.x > d.x - 6 && s.x < d.x + 54 && s.y > d.y - 15 && s.y < d.y + 15);
}
const nearOwnSeat = (s) => s.desk && Math.abs(s.x - (s.desk.x + 24)) <= 2 && s.y >= s.desk.y + 29 && s.y <= s.desk.y + 39;

function simulate({ seed, hour, agents = 8, minutes = 3, schedule = [] }, check) {
  const office = createOffice({ seed, hour });
  const list = makeAgents(agents);
  office.Scene.setAgents(list, null);
  const desks = office.Scene._test.DESKS;
  let elapsed = 0;
  const events = [...schedule].sort((a, b) => a.at - b.at);
  while (elapsed < minutes * MINUTE) {
    const next = events.length ? Math.min(events[0].at, minutes * MINUTE) : minutes * MINUTE;
    office.run(next - elapsed, (snap, t) => check && check(snap, t, desks));
    elapsed = next;
    while (events.length && events[0].at <= elapsed) {
      const e = events.shift();
      e.ids.forEach((i) => { list[i] = { ...list[i], run: { status: e.status, startedAt: 'x', finishedAt: e.status === 'working' ? null : String(elapsed) } }; });
      office.Scene.setAgents(list.map((a) => ({ ...a })), null);
    }
  }
  return office;
}

// Расписание запусков: часть сотрудников работает, потом заканчивает
const WORK = [
  { at: 20000, ids: [0, 1, 2], status: 'working' },
  { at: 70000, ids: [0], status: 'done' },
  { at: 75000, ids: [1], status: 'error' },
  { at: 90000, ids: [3, 4], status: 'working' },
  { at: 140000, ids: [2, 3, 4], status: 'done' },
];

test('поиск пути: маршрут никогда не проходит сквозь мебель', () => {
  const { Scene } = createOffice({ seed: 7 });
  const { blockedPoint, findPath, lineFree, W, H } = Scene._test;
  let rnd = 12345;
  const r = () => ((rnd = (rnd * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
  const freePoint = () => { for (;;) { const p = { x: 8 + r() * (W - 16), y: 70 + r() * (H - 76) }; if (!blockedPoint(p.x, p.y)) return p; } };
  for (let i = 0; i < 400; i++) {
    const a = freePoint(), b = freePoint();
    const path = findPath(a.x, a.y, b.x, b.y);
    assert.ok(path.length > 0, `нет пути из (${a.x | 0},${a.y | 0}) в (${b.x | 0},${b.y | 0})`);
    let from = a;
    for (const p of path) {
      assert.ok(lineFree(from, p), `отрезок (${from.x | 0},${from.y | 0})→(${p.x | 0},${p.y | 0}) задевает мебель`);
      from = p;
    }
    const end = path[path.length - 1];
    assert.ok(Math.hypot(end.x - b.x, end.y - b.y) < 6, 'маршрут не доходит до цели');
  }
});

for (const hour of [14, 2]) {
  const when = hour === 14 ? 'днём' : 'ночью';

  test(`никто не ходит сквозь столы и стулья (${when})`, () => {
    for (const seed of SEEDS) {
      simulate({ seed, hour, schedule: WORK }, (snap, t) => {
        for (const s of snap) {
          if (s.seated) continue;
          if (s.blocked) assert.ok(nearOwnSeat(s), `seed ${seed}, ${t | 0} мс: ${s.id} (${s.act}) стоит в мебели в точке (${s.x | 0},${s.y | 0})`);
        }
      });
    }
  });

  test(`никто не оказывается за столом, где его закрывает монитор (${when})`, () => {
    for (const seed of SEEDS) {
      simulate({ seed, hour, schedule: WORK }, (snap, t, desks) => {
        for (const s of snap) {
          if (s.seated) continue;
          const d = behindDesk(s, desks);
          assert.ok(!d, `seed ${seed}, ${t | 0} мс: ${s.id} (${s.act}) за столом (${d && d.x},${d && d.y}) в точке (${s.x | 0},${s.y | 0})`);
        }
      });
    }
  });

  test(`сотрудники не наслаиваются друг на друга (${when})`, () => {
    for (const seed of SEEDS) {
      let samples = 0, overlaps = 0;
      const streak = {};
      simulate({ seed, hour, agents: 8, schedule: WORK }, (snap, t) => {
        for (const s of snap) {
          samples++;
          if (s.overlapAgent) { overlaps++; streak[s.id] = (streak[s.id] || 0) + 50; }
          else streak[s.id] = 0;
          if (streak[s.id] > 2500) { const o = snap.find((q) => q !== s && !q.seated && Math.abs(q.x - s.x) < 9 && Math.abs(q.y - s.y) < 5); assert.fail(`seed ${seed}, ${t | 0} мс: ${s.id} (${s.act}) больше 2,5 с стоит в ${o && o.id} (${o && o.act}) в точке (${s.x | 0},${s.y | 0})`); }
        }
      });
      assert.ok(overlaps / samples < 0.03, `seed ${seed}: наслоений ${(100 * overlaps / samples).toFixed(1)}% кадров (допустимо < 3%)`);
    }
  });

  test(`никто не застревает по дороге, даже дёргаясь на месте (${when})`, () => {
    for (const seed of SEEDS) {
      const best = {}, since = {};
      simulate({ seed, hour, schedule: WORK }, (snap, t) => {
        for (const s of snap) {
          if (!s.heading) { best[s.id] = null; continue; }
          const d = Math.hypot(s.heading.x - s.x, s.heading.y - s.y);
          const key = s.heading.x + ':' + s.heading.y;
          const b = best[s.id];
          if (!b || b.key !== key || d < b.d - 2) { best[s.id] = { key, d }; since[s.id] = t; }
          assert.ok(t - since[s.id] <= 8000, `seed ${seed}, ${t | 0} мс: ${s.id} (${s.act}) 8 с не приближается к цели (${s.heading.x | 0},${s.heading.y | 0}), стоит в (${s.x | 0},${s.y | 0})`);
        }
      });
    }
  });
}

test('работающий сотрудник садится ровно на свой стул и не встаёт, пока работает', () => {
  for (const seed of SEEDS) {
    for (const hour of [14, 2]) {
      const startedAt = 20000;
      simulate({ seed, hour, schedule: WORK, minutes: 2.5 }, (snap, t) => {
        for (const s of snap) {
          if (s.status !== 'working') continue;
          if (s.seated) assert.equal(s.seatOff, 0, `seed ${seed}: ${s.id} сидит мимо стула на ${s.seatOff} px`);
        }
      });
      // отдельно: через 20 секунд после запуска все работающие уже сидят на своих стульях
      const office = createOffice({ seed, hour });
      const list = makeAgents(8);
      office.Scene.setAgents(list, null);
      office.run(startedAt);
      [0, 1, 2].forEach((i) => { list[i] = { ...list[i], run: { status: 'working' } }; });
      office.Scene.setAgents(list.map((a) => ({ ...a })), null);
      office.run(20000);
      for (const s of office.Scene._debug().slice(0, 3)) {
        assert.ok(s.seated && s.seatOff === 0, `seed ${seed}, ${hour}ч: ${s.id} не сел за 20 секунд (стоит в ${s.x | 0},${s.y | 0}, занят: ${s.act})`);
      }
    }
  }
});

test('после работы сотрудник встаёт и снова занимается своими делами', () => {
  for (const seed of SEEDS) {
    const office = simulate({ seed, hour: 14, schedule: WORK, minutes: 3 });
    const snap = office.Scene._debug();
    for (const id of ['agent-0', 'agent-1', 'agent-2', 'agent-3', 'agent-4']) {
      const s = snap.find((x) => x.id === id);
      assert.notEqual(s.act, 'work', `seed ${seed}: ${id} всё ещё «работает» после окончания`);
    }
  }
});
