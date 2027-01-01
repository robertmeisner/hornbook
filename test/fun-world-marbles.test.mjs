// The marble run (components/fun-worlds/worlds/marbles) without a browser: first the plain numbers behind it, then the whole world on a stage of
// stand-ins. Does everything in the facts have a name and a place of its own, does nothing else, and does the picture say no more than the facts?
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { crowdOf, layoutFor, partOf, plateOf, rangeOf, refineAt, seats, smallerFor, stageAt } from '../components/fun-worlds/worlds/marbles/crew.js';
import { bowlful, heap, MARBLE, queue, wagonOf } from '../components/fun-worlds/worlds/marbles/heaps.js';
import { hurtPins, PIN_ROWS, pinInRow, pinRow } from '../components/fun-worlds/worlds/marbles/pins.js';
import { planOf, shapeOf } from '../components/fun-worlds/worlds/marbles/plan.js';
import { ages, rings } from '../components/fun-worlds/worlds/marbles/rings.js';
import { MOST, slotAt, slotsOf } from '../components/fun-worlds/worlds/marbles/slots.js';
import { goesBack } from '../components/fun-worlds/worlds/marbles/ways.js';
import { actOf, finishedWork } from './fun-world-scene.mjs';
import { saysWhatItLeavesOut } from './fun-world-crowd.mjs';

const { Echo } = await import('../components/fun-worlds/stage/echo.js');
const { clockTime } = await import('../components/fun-worlds/worlds/marbles/clock.js');
const { day, moments } = await import('../components/fun-worlds/sample.js');

const world = (await import('../components/fun-worlds/worlds/marbles/index.js')).default;

/** The world on a stage, wide or as on a phone. */
class Stage {
  constructor({ tall = false, still = false, sample = moments.busy }) {
    this.act = actOf({ ...world, id: 'marbles' }, finishedWork(sample.finished), { tall, still });
    this.live = this.act.live; this.tell(sample); this.run(1);
  }
  tell({ state, flows, since: from = null }, { told = [], since = from, instant = !told.length } = {}) {
    this.state = state; this.act.tell({ state, flows, since, moments: told, fast: false, instant });
  }
  run(seconds) { for (let i = 0; i < seconds * 20; i++) this.act.frame(0.05, { px: 1300, work: this.state.work, pace: 1 }); }
  /** What is written in the world: its key → its text. */
  get signs() { return new Map([...this.act.kit.letters.signs].map(([key, s]) => [key, s.text])); }
  places() { return this.live.things().map((t) => [t.id, ...(t.at ? [t.at.x, t.at.y, t.at.z] : [])]); }
  end() { this.act.dispose(); }
}
const both = (play) => { for (const tall of [false, true]) play(tall, tall ? 'on a phone' : 'wide'); };
const far = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z), ids = (list) => list.map((x) => x.id).sort();
const count = (n, of) => Array.from({ length: n }, (_, i) => of(i));

// ----- the plain numbers -----
const machine = (tall, n = {}) => planOf(tall, layoutFor(crowd(n), shapeOf(tall)));
const crowd = (n) => ({ after: 0, review: 0, build: 0, refine: 0, ...n }), wide = shapeOf(false), phone = shapeOf(true);
const people = (n) => ['after', 'review', 'build'].flatMap((part) => count(n[part], (i) => ({ id: `${part} ${i}`, part, task: `T-${i % 3}` })));

test('the machine is higher with another shelf, and a phone gives those who refine a shelf of their own', () => {
  assert.ok(machine(false, { build: 12 }).height > machine(false, { build: 2 }).height + 2);
  assert.equal(machine(false, { refine: 4 }).own, null);
  assert.ok(machine(true, { refine: 4 }).own.y < machine(true, { refine: 4 }).top.y);
});
test('every way of the plan is made of plain numbers and begins where the last one ended', () => both((tall) => {
  for (const rows of [1, 2, 3]) {
    const { ways } = machine(tall, { after: rows - 1, review: rows * 2, build: rows * 2 });
    for (const [name, w] of Object.entries(ways)) assert.ok(w.points.length > 1 && w.points.flat().every(Number.isFinite), `${name} ${rows}`);
    assert.deepEqual(ways['build>review'].points[0], ways['ready>build'].points.at(-1));
  }
}));
test('a heap has a place for each marble, none inside another, and shrinks instead of spilling', () => {
  const bin = machine(false).bins.ready;
  for (const n of [1, 4, 30, 108, 260]) {
    const h = heap(bin, n), all = count(n, (i) => h.at(i, {}));
    for (const p of all) assert.ok(p.x > bin.x0 - 0.01 && p.x < bin.x1 + 0.01 && p.y < bin.y + 3, `${n}`);
    for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) assert.ok(far(all[i], all[j]) > h.r * 1.98, `${n}: ${i} in ${j}`);
  }
  assert.equal(heap(bin, 4).r, MARBLE); assert.ok(heap(bin, 100).layers > heap(bin, 20).layers); assert.ok(heap(bin, 260).r < MARBLE);
});
test('ideas stay in the bowl, each at a place of its own', () => {
  const { bowl } = machine(false);
  for (const n of [1, 24, 90]) {
    const { r, places } = bowlful(bowl, n); assert.equal(places.length, n);
    for (const p of places) assert.ok(far(p, bowl) + r < bowl.r + 0.02);
    for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) assert.ok(far(places[i], places[j]) > r * 1.98, `${n}: ${i} in ${j}`);
  }
});
test('work without an agent waits in the middle of its part and stays inside it', () => {
  const at = { x: 3, y: 0, z: 0, wide: 2 };
  for (const n of [1, 3, 30]) {
    const q = queue(at, n), x = count(n, (i) => q.at(i, {}).x); assert.ok(Math.min(...x) > 2 && Math.max(...x) < 4, `${n}`);
  }
});
test('each task of a landing can be told from the others at the first sight, and the wagon stays on the drum', () => both((tall) => {
  const { drum } = shapeOf(tall), el = tall ? 0.1 : 0.095, seen = (p) => [p.x, p.y * Math.cos(el) - p.z * Math.sin(el)];
  for (const n of [1, 3, 8, 15, 20, 40]) {
    const wagon = wagonOf(n, tall), all = count(n, (i) => wagon.at(i, {})); assert.ok(wagon.half * 2 < drum.x1 - drum.x0, `${n}`);
    for (const p of all) assert.ok(Math.abs(p.x) + p.r < wagon.half + 0.01, `${n}`);
    for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) {
      const [a, b] = [seen(all[i]), seen(all[j])]; assert.ok(Math.hypot(a[0] - b[0], a[1] - b[1]) >= 2 * wagon.r, `${n}: ${i} before ${j}`);
    }
  }
}));
test('a way back leads to an earlier station', () => {
  assert.ok(goesBack('landing', 'waiting') && goesBack('build', 'ready') && goesBack('accept', 'ready'));
  assert.ok(!goesBack('idea', 'ready') && !goesBack('done', 'version'));
});
test('every pin has one row, the row finds it again, and as many pins fail as files did', () => {
  for (const i of [0, 63, 64, 700, 1126]) assert.equal(pinInRow(i >> 6, pinRow(i)), i);
  assert.equal(new Set(count(64, pinRow)).size, PIN_ROWS);
  for (const [n, of] of [[0, 240], [1, 240], [30, 240], [5, 5], [1, 1]]) {
    const hurt = [...hurtPins(n, of, 2)]; assert.equal(hurt.length, n); assert.ok(hurt.every((i) => i >= 0 && i < of));
  }
});
test('finished work fits its glass, few as well as thousands', () => {
  const glass = { r: 1.4, h: 7.7 };
  for (const n of [1, 38, 2551, 9000]) { const g = rings(n, glass); assert.ok(g.at(n - 1).y + g.r < glass.h, `${n}`); }
  assert.deepEqual(ages([{ day: 'a' }, { day: 'b' }, { day: 'c' }], 'c'), [0, 1, 2]);
});

test('an agent stands where its task stands; who merges stands with neither the builders nor the reviewers', () => {
  assert.equal(partOf({ station: 'build', kind: 'check' }), 'build'); assert.equal(partOf({ station: 'review', kind: 'review' }), 'review');
  for (const station of ['waiting', 'landing', 'accept', 'version']) assert.equal(partOf({ station, kind: 'merge' }), 'after');
  assert.deepEqual(crowdOf([{ station: 'refine' }, { station: 'waiting' }, { station: 'build' }]), { after: 1, review: 0, build: 1, refine: 1 });
});
test('there is a place for everybody, in the part of the own station and on as few rows as can be', () => {
  const crews = [{}, { build: 3, review: 1 }, { build: 11 }, { review: 7, build: 3 }, { after: 2, build: 2, review: 2 }, { after: 9, build: 20, review: 9 }];
  for (const s of [wide, phone]) for (const n of crews) {
    const all = crowd(n), layout = layoutFor(all, s), seated = seats(people(all), new Map(), layout);
    assert.equal(seated.size, all.after + all.review + all.build);
    assert.equal(new Set([...seated.values()].map((p) => `${p.row} ${p.column}`)).size, seated.size);
    for (const p of seated.values()) {
      const [from, to] = rangeOf(p.part, layout); assert.ok(p.row < layout.rows && p.column >= from && p.column < to);
    }
  }
  assert.equal(layoutFor(crowd({ build: 4, review: 3 }), wide).rows, 1); assert.equal(layoutFor(crowd({ build: 11 }), wide).rows, 2);
});
test('agents of one task stand side by side', () => {
  const layout = layoutFor(crowd({ review: 7, build: 3 }), wide);
  const list = ['a', 'b', 'c', 'a', 'b', 'c', 'a'].map((task, i) => ({ id: `${i}`, part: 'review', task })), seated = seats(list, new Map(), layout);
  for (const task of ['a', 'b', 'c']) {
    const mine = list.filter((x) => x.task === task).map((x) => seated.get(x.id)), columns = mine.map((p) => p.column);
    assert.equal(new Set(mine.map((p) => p.row)).size, 1); assert.equal(Math.max(...columns) - Math.min(...columns), mine.length - 1);
  }
  const more = seats([...list.slice(0, 3), { id: 'new', part: 'review', task: 'a' }], seated, layout), [a, b] = [more.get('new'), more.get('0')];
  assert.equal(Math.abs(a.column - b.column) + Math.abs(a.row - b.row), 1);
});
test('nobody moves without a reason, and the layout changes only when it must', () => {
  const n = crowd({ review: 2, build: 3 }), layout = layoutFor(n, wide), list = people(n), first = seats(list, new Map(), layout);
  assert.equal(layoutFor(crowd({ review: 2, build: 4 }), wide, layout), layout);
  const next = seats(list.slice(1), first, layout); for (const a of list.slice(1)) assert.equal(next.get(a.id), first.get(a.id));
  const high = layoutFor(crowd({ review: 4, build: 5 }), wide); assert.equal(high.rows, 2);
  assert.equal(smallerFor(crowd({ review: 3, build: 4 }), wide, high), null); assert.equal(smallerFor(n, wide, high).rows, 1);
  assert.equal(smallerFor(crowd({ review: 1 }), wide, layoutFor(crowd({ after: 1, review: 1 }), wide)).after, 0);
});
test('stages stay apart, and the parts are divided by a gap', () => both((tall) => {
  for (const n of [{}, { review: 7, build: 3 }, { after: 1, review: 2, build: 2 }, { after: 5, review: 20, build: 20 }]) {
    const plan = machine(tall, n), x = count(plan.columns, plan.xOf);
    for (let i = 1; i < x.length; i++) assert.ok(x[i] - x[i - 1] > 1.38 * plan.k + ([plan.after, plan.cut].includes(i) ? plan.gap : 0) * 0.9);
    assert.ok(x[0] - 0.69 * plan.k > plan.shelf.x0 && x.at(-1) + 0.69 * plan.k < plan.shelf.x1);
    assert.ok(stageAt(plan, { row: 0, column: 0 }).k > 0);
  }
  for (const refine of [1, 3, 8]) {
    const plan = machine(tall, { refine }), at = count(refine, (i) => refineAt(plan, i, refine));
    for (let i = 1; i < refine; i++) assert.ok(at[i].x - at[i - 1].x > 1.35 * at[i].k);
  }
}));
test('a plate counts tasks, and agents when that is another number', () => {
  assert.deepEqual(plateOf('Review', 3, 7), { text: 'Review 3', brief: 'Review 3', more: '7 agents' });
  assert.equal(plateOf('Building', 2, 2).more, ''); assert.equal(plateOf('Building', 1, 0).more, '');
  assert.match(plateOf('Review', null, 0).text, /not on record/); assert.doesNotMatch(plateOf('Review', null, 0).brief, /\d/);
});
test('another project keeps its place while others come and go, and no two stand at one place', () => {
  const twelve = count(MOST, (i) => `p${i}`), first = slotsOf(twelve, new Map()); assert.equal(first.size, 12);
  const next = slotsOf([...twelve.filter((k) => k !== 'p4'), 'new'], first);
  for (const k of twelve) if (k !== 'p4') assert.equal(next.get(k), first.get(k));
  assert.equal(new Set(next.values()).size, 12); assert.ok(next.has('new'));
  assert.equal(slotsOf([...twelve, 'p12', 'p13'], first).size, MOST);        // the last two find none: they stand together
  both((tall) => {
    const at = count(MOST + 1, (i) => slotAt(shapeOf(tall).others, i));
    for (let i = 0; i < at.length; i++) for (let j = 0; j < i; j++) assert.ok(far(at[i], at[j]) >= 1.7, `${i} at ${j}`);
  });
});

// ----- the whole world -----
/** Names everything the facts hold, and nothing else. */
function namesTheFacts(stage, when) {
  const { state, live } = stage, named = live.things().map((t) => t.id), of = (kind) => named.filter((id) => id.startsWith(kind)).sort();
  assert.equal(new Set(named).size, named.length, `${when}: a name twice`);
  for (const [kind, list] of [['task:', state.tasks], ['agent:', state.agents], ['project:', state.others.map((p) => ({ id: `project:${p.key}` }))]]) {
    assert.deepEqual(of(kind), ids(list), `${when}: ${kind}`);
  }
  assert.deepEqual(of('station:'), ids(state.stations).filter((id) => id !== 'station:landing' || !state.landing), `${when}: stations`);
  assert.equal(named.includes('landing'), Boolean(state.landing), `${when}: landing`);
  assert.equal(named.includes('needs'), Boolean(state.project.needsYou), `${when}: needs`);
  const { places, count: n } = live.finishedAt(); assert.equal(n, state.done.listed, `${when}: finished`);
  const spots = count(n, (i) => [...places.slice(i * 3, i * 3 + 3)]); assert.ok(spots.flat().every(Number.isFinite), when);
  assert.equal(new Set(spots.map((p) => p.map((c) => c.toFixed(3)).join())).size, n, `${when}: finished tasks at one place`);
}
test('every sample moment, wide and on a phone: all that is there has its name, and nothing else', () => both((tall, shape) => {
  for (const [key, sample] of Object.entries(moments)) {
    const stage = new Stage({ tall, sample }); namesTheFacts(stage, `${key}, ${shape}`); stage.end();
  }
}));
test('every step of the sample day, wide and on a phone, one after another as they happen', () => both((tall, shape) => {
  const stage = new Stage({ tall, sample: day[0] }), echo = new Echo();
  day.forEach((step, i) => {
    stage.tell(step, { told: echo.number(step.moments, i * 9), instant: false }); stage.run(0.4); namesTheFacts(stage, `step ${i}, ${shape}`);
  });
  stage.end();
}));
test('with reduced motion everything keeps its place', () => both((tall, shape) => {
  for (const key of ['busy', 'failed']) {
    const stage = new Stage({ tall, still: true, sample: moments[key] }), before = stage.places(), done = [...stage.live.finishedAt().places];
    for (let i = 0; i < 10; i++) { stage.run(0.05); assert.deepEqual(stage.places(), before, `${key}, ${shape}, picture ${i}`); }
    assert.deepEqual([...stage.live.finishedAt().places], done); stage.end();
  }
}));
test('a day or one task lights up exactly those', () => {
  const stage = new Stage({}), { list, days } = stage.act.kit.finished, { lamps } = stage.live.done;
  const lit = () => { stage.run(3); return lamps.uniforms.uLit.value > 0.9 ? list.filter((f) => lamps.attribute.array[f.n - 1]).map((f) => f.id) : []; };
  const some = days.find((d) => d.items.length > 2).items.map((f) => f.id);
  for (const want of [some, [list[7].id]]) { stage.live.finished(want.map((id) => `task:${id.replace(/^task:/, '')}`)); assert.deepEqual(lit(), want); }
  assert.equal([...lamps.attribute.array].filter(Boolean).length, 1);
  stage.live.finished(null); assert.deepEqual(lit(), []); stage.end();
});

test('the drum has a pin for each test file: as many gold and red ones as passed and failed, and none is gold when nobody knows', () => {
  for (const key of ['usual', 'busy', 'failed', 'past']) {
    const stage = new Stage({ sample: moments[key] }); stage.run(4); const { tests } = moments[key].state.landing, { pins, uniforms: u } = stage.live.drum;
    const all = count(pins.count, (i) => i), gold = u.uKnown.value ? all.filter((i) => pins.passed(i, u.uDone.value)).length : 0;
    assert.equal(gold, tests?.done ?? 0, key); assert.equal(all.filter((i) => pins.marks.array[i * 4 + 3]).length, tests?.failed.length ?? 0, key);
    if (tests) assert.equal(pins.count, tests.total); else assert.match(stage.signs.get('tests'), /not on record/);
    stage.end();
  }
});
test('every way of the last hour is there with its number, and no other', () => both((tall, shape) => {
  const stage = new Stage({ tall }), odd = { id: 'way:accept>ready', from: 'accept', to: 'ready', back: true, count: 2, strength: 0.3, tasks: [], last: '' };
  for (const flows of [...Object.values(moments).map((m) => m.flows), [...moments.usual.flows, odd]]) {
    stage.tell({ state: moments.busy.state, flows }); stage.run(0.2);
    const { streams, returns } = stage.live, shown = [...streams.names.map((name, i) => [`way:${name}`, streams.goal[i].count]),
      ...[...returns.ways, ...returns.loose].map((w) => [w.id, w.count])].filter(([, n]) => n);
    assert.deepEqual(shown.sort(), flows.map((f) => [f.id, f.count]).sort(), shape);
    const named = new Set(stage.live.things().map((t) => t.id)); for (const f of flows) assert.ok(named.has(f.id), `${f.id} ${shape}`);
  }
  stage.end();
}));
test('the bench says how much of the last hour is known', () => {
  const stage = new Stage({ sample: moments.quiet }), { state } = moments.quiet;
  assert.match(stage.signs.get('hour'), /no task moved/);
  stage.tell(moments.usual); assert.equal(stage.signs.has('hour'), false);
  stage.tell({ state, flows: [] }, { since: new Date(2026, 2, 3, 9, 5).getTime() }); assert.match(stage.signs.get('hour'), /since 0?9:05/); stage.end();
});

test('a task whose agent stopped at another station lies at its own station, and the agent keeps its place', () => both((tall, shape) => {
  const { state, ...rest } = moments.usual, task = state.tasks.find((t) => t.station === 'build' && t.agent), stop = (a) => ({ ...a, stopped: 'It gave no sign of life.' });
  const at = (own, station) => ({ ...rest, state: { ...state, tasks: state.tasks.map((t) => (t === task ? { ...t, station: own, stopped: true } : t)),
    agents: state.agents.map((a) => (a.id === task.agent ? { ...stop(a), station } : a)) } });
  const stage = new Stage({ tall, still: true, sample: at('build', 'build') }), where = (id) => { const { x, y, z } = stage.live.at(id); return { x, y, z }; };
  const seat = where(task.agent); assert.ok(far(where(task.id), seat) < 3, `${shape}: at work it lies on the stage of its agent`);
  for (const [own, agent] of [['ready', 'build'], ['ready', 'ready'], ['waiting', 'waiting']]) {      // the facts of the page say the station of the task for both
    stage.tell(at(own, agent)); stage.run(1); const { x0, x1, y } = stage.live.plan.bins[own], p = where(task.id);
    assert.ok(p.x > x0 && p.x < x1 && Math.abs(p.y - y) < 2, `${shape}, ${own}: ${JSON.stringify(p)} in ${JSON.stringify([x0, x1, y])}`);
  }
  stage.tell(at('ready', 'build')); stage.run(1); assert.deepEqual(where(task.agent), seat, `${shape}: the agent stays`); stage.end();
}));

/** The same moment, of which nobody wrote down what STATE.md allows to be missing. */
function unknown({ state, finished }) {
  const none = (o, ...keys) => ({ ...o, ...Object.fromEntries(keys.map((k) => [k, null])) });
  return { flows: [], since: state.time, finished: finished.map((f) => none(f, 'priority', 'at')), state: { ...state, computer: null, testPlaces: null, alarms: [],
    project: none(state.project, 'release', 'needsYou'), tasks: state.tasks.map((t) => none(t, 'stage', 'priority', 'holder', 'agent', 'since')),
    agents: state.agents.map((a) => ({ ...none(a, 'task', 'step', 'stepName', 'minutes', 'stepMinutes', 'quietMinutes', 'life', 'model', 'effort', 'stopped'),
      round: 0 })),
    landing: none(state.landing, 'step', 'stepName', 'tests', 'share', 'minutesLeft'), done: none(state.done, 'today'),
    stations: state.stations.map((s) => ({ ...none(s, 'count'), known: false })), others: state.others.map((p) => none(p, 'release', 'needsYou', 'done')) } };
}
test('what nobody wrote down is shown as unknown, never as a guess', () => both((tall, shape) => {
  const stage = new Stage({ tall, sample: unknown(moments.busy) }), { signs, live } = stage; stage.run(1); namesTheFacts(stage, shape);
  const { state } = stage, counted = new Set([`Done ${state.done.count}`, `Counted since ${clockTime(state.time)}`, `${state.agents.filter((a) => a.station === 'refine').length} refining`]);
  for (const [key, text] of signs) {      // agents and finished work are known
    assert.doesNotMatch(text, /null|undefined|NaN/, key);
    if (/\d/.test(text)) assert.ok(counted.has(text) || /(^| · )\d+ agents$/.test(text), `${key} says “${text}” ${shape}`);
  }
  assert.match(signs.get('version'), /\?/); assert.match(signs.get('tests'), /not on record/); assert.match(signs.get('hour'), /Counted since/);
  assert.equal(live.works.dial?.pointer.visible ?? false, false); assert.equal(live.works.tray.arm.visible, false);
  stage.end();
}));
test('the lamp for the last sign of life is out when none is on record, and mint when one is', () => {
  for (const [life, colour] of [[null, 'pale'], [0.9, 'mint'], [0.2, 'amber']]) {
    const { state, ...rest } = moments.usual, agents = state.agents.map((a) => ({ ...a, life }));
    const stage = new Stage({ sample: { ...rest, state: { ...state, agents } } });
    const { live } = stage, { ink } = stage.act.kit, told = [], add = live.beads.add.bind(live.beads), t = [...live.stages][0];
    live.beads.add = (x, y, z, r, c, glow, ...more) => {
      if (y > t.at.y + 2 * t.at.k) told.push([c, glow]);                      // over the arch
      add(x, y, z, r, c, glow, ...more);
    };
    live.stages.signs.lamps(t, 0);
    assert.equal(told.length, 1); assert.equal(told[0][0], ink[colour]); assert.equal(told[0][1] > 0, life !== null); stage.end();
  }
});

/** Twice as much of everything. */
const twice = ({ state, flows, finished }) => {
  const more = (list, field, name) => [...list, ...list.map((x) => ({ ...x, [field]: `${x[field]}${name}` }))];
  const tasks = [...state.tasks, ...state.tasks.map((t) => ({ ...t, id: `${t.id}b`, key: `${t.key}b`, agent: t.agent && `${t.agent}b` }))];
  const agents = [...state.agents, ...state.agents.map((a) => ({ ...a, id: `${a.id}b`, run: `${a.run}b`, task: a.task && `${a.task}b` }))];
  const landing = { ...state.landing, tasks: [...state.landing.tasks, ...state.landing.tasks.map((k) => `${k}b`)] };
  return { flows, finished, state: { ...state, tasks, agents, landing, others: more(state.others, 'key', '-b') } };
};
test('in the busy moment and with twice as much work no two tasks, agents or projects stand in each other', () => both((tall, shape) => {
  // How far apart: marbles and glass boxes as far as both are big. The thing of an agent is a ball round the whole height of its stage, so there the
  // width of the stage counts, 1.38 of its scale; its ball is 0.9 of it.
  const apart = { 'task:': (a, b) => a.size + b.size, 'project:': (a, b) => a.size + b.size, 'agent:': (a, b) => ((a.size + b.size) / 2 / 0.9) * 1.38 };
  for (const [name, sample] of [['busy', moments.busy], ['twice as busy', twice(moments.busy)]]) {
    const stage = new Stage({ tall, still: true, sample }), things = stage.live.things(); namesTheFacts(stage, `${name}, ${shape}`);
    for (const [kind, least] of Object.entries(apart)) {
      const all = things.filter((t) => t.id.startsWith(kind) && !t.hidden);
      all.forEach((a, i) => { for (const b of all.slice(0, i)) assert.ok(far(a.at, b.at) >= least(a, b) * 0.999, `${name}, ${shape}: ${a.id} in ${b.id}`); });
    }
    stage.end();
  }
}));
test('more projects than there are places stand together in one box that says how many they are', () => both((tall, shape) => {
  const { state, ...rest } = moments.usual, others = count(MOST + 3, (i) => ({ ...state.others[0], key: `p${i}`, name: `Project ${i}` }));
  const stage = new Stage({ tall, sample: { ...rest, state: { ...state, others } } }); namesTheFacts(stage, shape);
  assert.equal(stage.live.things().find((t) => t.id === 'extra:projects').words.head, '3 more projects');
  assert.equal(stage.signs.get('box rest'), '3 more');
  stage.tell({ ...rest, state: { ...state, others: others.slice(0, 5) } }); stage.run(0.1); namesTheFacts(stage, shape);
  assert.equal(stage.signs.has('box rest'), false);
  stage.end();
}));

test('when a shelf goes while an agent on it leaves, its stage folds away where it stands', () => {
  const { state, ...rest } = moments.busy, at = (agents) => ({ ...rest, state: { ...state, agents } }), stage = new Stage({ sample: at(state.agents) });
  const { live } = stage, high = [...live.seated].filter(([, s]) => s.row > 0).map(([id]) => id), last = high[0];
  const few = state.agents.filter((a) => a.id === last || (a.station === 'refine' && !high.includes(a.id)));
  stage.tell(at(few), { instant: false }); stage.run(4.9); assert.equal(live.plan.shelves.length, 2);     // the shelf waits some seconds before it goes
  const t = live.stages.get(last), { x, z } = t.at; stage.run(0.05);
  stage.act.kit.now += 1; stage.tell(at(few.filter((a) => a.id !== last)), { instant: false }); assert.equal(live.plan.shelves.length, 1);
  assert.ok(t.leaving); stage.run(0.1); assert.deepEqual([t.at.x, t.at.z], [x, z]);
  stage.run(1); assert.equal([...live.stages].includes(t), false); namesTheFacts(stage, 'after the shelf has gone'); stage.end();
});
test('the words of the landing are gone while the drum is out of sight', () => both((tall, shape) => {
  const stage = new Stage({ tall }), { live, act: { camera } } = stage, { anchor, at } = live.things().find((t) => t.id === 'landing');
  const look = ({ x, y, z }, back) => {
    camera.position.set(x, y, z + back); camera.lookAt(x, y, z); camera.updateMatrixWorld(); return live.hides(anchor);
  };
  assert.equal(look(at, 30), false, shape); assert.equal(look(live.at('agent:a13'), 5), true, shape); stage.end();
}));
test('with more open tasks than it draws a sign says how many are not drawn, and with fewer there is none', () => saysWhatItLeavesOut(world, { most: 1200 }));
// DH-3182: the world writes its plates itself, so they are read off the drawn shelves.
test('the plates of the shelves say the names of the stations they are told', () => both((tall, where) => {
  for (const name of ['quiet', 'busy']) {
    const stage = new Stage({ tall, sample: moments[name] }), { signs } = stage;
    for (const [part, word] of [['idea', 'Idea'], ['refine', 'Refinement'], ['ready', 'Ready'], ['build', 'Build'], ['review', 'Review']]) assert.match(signs.get(part), new RegExp(`^${word} \\d`), `${name} ${where}: ${part}`);
    assert.deepEqual([...signs.values()].filter((text) => /\b(ideas|refining|building)\b/i.test(text)), [], `${name} ${where}: no plate has another word for a station`);
    stage.end();
  }
}));
