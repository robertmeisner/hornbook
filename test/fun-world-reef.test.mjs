// The glowing reef (components/fun-worlds/worlds/reef) without a browser: it shows every fact of the sample and none that is not there, says what it does
// not know, gives each thing a place of its own, and its numbers hold: the eddies, the ways, the coral heads, the leap of the whale and the pearls.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import test from 'node:test';
import { saysWhatItLeavesOut } from './fun-world-crowd.mjs';
import { actOf, finishedWork, pageOf, THREE } from './fun-world-scene.mjs';
import { facts } from './fun-worlds-form.mjs';

const root = new URL('../components/fun-worlds/', import.meta.url), of = (path) => import(new URL(path, root).href);
/** A file of the world. A world that is not there is a failed case, never a broken test file. */
const part = async (file) => { const url = new URL(`worlds/reef/${file}`, root); assert.ok(existsSync(url), `the world reef has no ${file}`); return import(url.href); };
const { Echo } = await of('stage/echo.js'), { eye, fit } = await of('stage/camera-pose.js');
const { Cast } = await of('stage/kit/cast.js'), { day, moments } = await of('sample.js');

/** The world on a wide page or on a phone. `still`: reduced motion, in which everything stands where it belongs at once. */
class Play {
  constructor(def, list, { tall = false, still = true, look = 'dark' } = {}) {
    this.name = tall ? 'phone' : 'wide'; this.echo = new Echo(); this.at = 0;
    this.act = actOf(def, finishedWork(list), { tall, look, still }); this.live = this.act.live; this.kit = this.act.kit;
  }
  tell({ state, flows }, { since = null, moments: told = [], fast = false } = {}) {
    this.work = state.work; this.pace = fast ? 2.6 : 1;
    this.act.tell({ state, flows, since, moments: this.echo.number(told, this.at += 9), fast, instant: !told.length }); return this;
  }
  run(seconds = 0.1) { for (let i = 0; i < seconds * 20; i++) this.act.frame(0.05, { px: 1300, work: this.work, pace: this.pace }); return this; }
  /** The things that can be found, by their names. */
  things() { return new Map(this.live.things().filter((t) => !t.hidden).map((t) => [t.id, t])); }
  /** Puts the eye where the first view wants it. Answers (x, y, z) → [x, y in pixels of the page, pixels for one unit there]. */
  eye() {
    const { camera } = this.act, { h, w } = pageOf(this.name === 'phone'), ty = Math.tan(camera.fov * Math.PI / 360), first = this.live.view(null);
    const p = fit(first, first.holds, { tx: ty * w / h, ty }), v = new THREE.Vector3(); this.live.guard?.(p); camera.position.set(...eye(p)); camera.lookAt(...p.at); camera.updateMatrixWorld();
    return (x, y, z) => { v.set(x, y, z).applyMatrix4(camera.matrixWorldInverse); const one = h / 2 / ty / -v.z; return [w / 2 + v.x * one, h / 2 - v.y * one, one]; };
  }
  end() { this.act.dispose(); }
}
const PAGES = [{ tall: false }, { tall: true }], world = async () => (await part('index.js')).default;
const far = (p, q) => Math.hypot(p.x - q.x, p.y - q.y, p.z - q.z), pairs = (list) => list.flatMap((a, i) => list.slice(i + 1).map((b) => [a, b]));
/** Plays every sample moment and every step of the sample day, and asks `look(play, step, name)` each time. */
async function all(look) {
  const def = await world();
  for (const page of PAGES) {
    for (const [name, step] of Object.entries(moments)) { const play = new Play(def, step.finished, page); play.tell(step).run(); look(play, step, `${play.name}, ${name}`); play.end(); }
    const play = new Play(def, day[0].finished, page); let list = day[0].finished;
    for (const [i, step] of day.entries()) {
      if (step.finished !== list) { play.live.finished(null); list = step.finished; }
      play.tell(step).run(); look(play, step, `${play.name}, step ${i} of the day`);
    }
    play.end();
  }
}

test('every fact has its thing, and there is no thing without a fact', async () => {
  await all((play, { state, flows }, when) => {
    const things = play.things(), ids = [...things.keys()], names = (list) => list.map((x) => x.id);
    const need = [...names(state.stations).filter((id) => id !== 'station:landing' || !state.landing), ...names(state.tasks), ...names(state.agents),
      ...state.others.map((p) => `project:${p.key}`), ...(state.landing ? ['landing'] : []), ...(state.project.needsYou ? ['needs'] : []), ...names(flows)];
    assert.deepEqual(need.filter((id) => !things.has(id)), [], `${when}: missing`);
    assert.deepEqual(ids.filter((id) => !need.includes(id) && !/^(?:way|extra|day):|^station:landing$/.test(id)), [], `${when}: not in the facts`);
    const waits = state.tasks.filter((t) => t.station === 'accept').length; assert.equal(play.live.swarm.pearls.pool.n, waits, `${when}: a pearl for each task to accept`);
  });
});

test('each finished task of the list has a place of its own', async () => {
  const def = await world();
  for (const page of PAGES) for (const [name, step] of Object.entries(moments)) {
    const play = new Play(def, step.finished, page); play.tell(step).run(); const at = play.live.finishedAt(), n = step.state.done.listed;
    if (n) { assert.equal(at.count, n, name); const places = new Set(Array.from({ length: n }, (_, i) => [...at.places.subarray(i * 3, i * 3 + 3)].map((x) => x.toFixed(3)).join()));
      assert.equal(places.size, n, `${play.name}, ${name}`); assert.ok(![...places].some((p) => p.includes('NaN'))); }
    play.end();
  }
});

test('a landing shows the test files of the facts, and nothing as passed that nobody knows; the last hour shows its ways and no others', async () => {
  await all((play, { state, flows }, when) => {
    const { whale, currents } = play.live, u = whale.uniforms, spots = []; const { glow } = play.kit.lights;
    if (state.landing) {
      const { tests, failed } = state.landing; play.kit.lights.glow = (at, size, colour, power, kind, ...more) => { if (kind === 'spot' && colour === play.kit.ink.red) spots.push(at);
        return glow.call(play.kit.lights, at, size, colour, power, kind, ...more); };
      play.run(0.05); delete play.kit.lights.glow; assert.equal(spots.length, failed.length, `${when}: a red light for each failed file`);
      assert.equal(u.uKnown.value, tests ? 1 : 0, when); assert.equal(u.uGreen.value, 0, when);
      if (tests) assert.deepEqual([whale.lights.geometry.getAttribute('position').count, Math.round(u.uPassed.value)], [tests.total, tests.done], `${when}: all and passed`);
      else assert.equal(u.uPassed.value, 0, `${when}: nothing passed that is not known`);
    } else assert.equal(u.uPassed.value, 0, `${when}: no landing, no test file`);
    const fish = Object.fromEntries(currents.runs.filter((r) => r.count).map((r) => [`way:${r.way}`, r.count]));
    assert.deepEqual(fish, Object.fromEntries(flows.map((f) => [f.id, f.count])), `${when}: one fish for each task that went`);
    assert.equal(currents.fish.n, flows.reduce((n, f) => n + f.count, 0), when);
  });
});

test('a way nobody expected is shown too', async () => {
  const def = await world(), flows = [['idea>accept', 3, false], ['waiting>build', 2, true], ['refine>done', 1, false]].map(([way, count, back]) => ({ id: `way:${way}`,
    from: way.split('>')[0], to: way.split('>')[1], back, count, strength: 0.4, tasks: [], last: '2026-03-02T14:05:00Z' }));
  for (const page of PAGES) {
    const play = new Play(def, moments.busy.finished, page).tell({ state: moments.busy.state, flows }).run(), things = play.things();
    for (const f of flows) assert.ok(things.get(f.id)?.along.every((p) => [p.x, p.y, p.z].every(Number.isFinite) && p.y > 0), `${play.name}: ${f.id}`);
    assert.equal(play.live.currents.fish.n, 6); play.end();
  }
});

test('with reduced motion everything stands still, and a day or a task lights up exactly its own', async () => {
  const def = await world();
  for (const page of PAGES) for (const name of ['busy', 'failed', 'quiet']) {
    const step = moments[name], play = new Play(def, step.finished, page); play.tell(step).run(1);
    const places = () => JSON.stringify([play.live.things().map(({ id, at, anchor, along, size }) => [id, at, anchor, along, size]), [...play.live.finishedAt().places]]), first = places();
    for (let i = 0; i < 10; i++) { play.run(0.05); assert.equal(places(), first, `${play.name}, ${name}, picture ${i}`); }
    const { list, days } = finishedWork(step.finished), last = days.at(-1), own = list.slice(last.from, last.from + last.count).map((f) => f.id);
    for (const ids of [own, [list[7].id], [list[0].id, list.at(-1).id]]) {
      play.live.finished(ids); play.run(1); const lit = [...play.live.reef.lights[0].array].flatMap((x, i) => (x > 0 ? [list[i]?.id] : []));
      assert.deepEqual(lit.sort(), [...ids].sort()); assert.ok(play.live.reef.lamps.uniforms.uLit.value > 0.9);
    }
    play.live.finished(null); play.run(2); assert.ok(play.live.reef.lamps.uniforms.uLit.value < 0.01, 'and none is lit when nobody asks'); play.end();
  }
});

// ----- places -----
/** The same hour with twice as much of everything: each task, agent and project has a twin. */
function twice({ state, flows }) {
  const twin = (key) => key && `${key}b`, both = (list, change) => [...list, ...list.map((x) => ({ ...x, ...change(x) }))];
  return { flows, state: { ...state,
    tasks: both(state.tasks, (t) => ({ id: `${t.id}b`, key: twin(t.key), agent: t.agent && `${t.agent}b` })), agents: both(state.agents, (a) => ({ id: `${a.id}b`, run: `${a.run}b`, task: twin(a.task) })),
    landing: state.landing && { ...state.landing, tasks: [...state.landing.tasks, ...state.landing.tasks.map(twin)] },
    stations: state.stations.map((s) => ({ ...s, count: ['done', 'version'].includes(s.key) ? s.count : s.count * 2, tasks: [...s.tasks, ...s.tasks.map(twin)] })),
    others: both(state.others, (p) => ({ key: twin(p.key), name: `${p.name} 2` })) } };
}
test('no two big things share a place, in the busy moment and with twice as much of everything', async () => {
  const def = await world(), { LEAST } = await part('places.js');
  for (const page of PAGES) for (const [name, step] of [['busy', moments.busy], ['twice as busy', twice(moments.busy)]]) {
    const play = new Play(def, moments.busy.finished, page).tell(step).run(1), things = [...play.things().values()].filter((t) => t.at);
    const of = (kind) => things.filter((t) => t.id.startsWith(`${kind}:`)); assert.equal(of('task').length, step.state.tasks.length);
    for (const kind of ['task', 'agent', 'project']) for (const [a, b] of pairs(of(kind))) {
      const least = LEAST[kind] * (a.size + b.size); assert.ok(far(a.at, b.at) >= least, `${play.name}, ${name}: ${a.id} and ${b.id} are ${far(a.at, b.at).toFixed(2)} apart, and ${least.toFixed(2)} is the least`);
    }
    const big = ['task', 'agent', 'project'].flatMap(of); for (const [a, b] of pairs(big)) assert.ok(far(a.at, b.at) > 0.3, `${play.name}, ${name}: ${a.id} and ${b.id}`); play.end();
  }
});

test('another project keeps its place while others come and go, and more than there is room for stand together with their number', async () => {
  const def = await world(), { LEAST } = await part('places.js'), step = moments.usual, one = step.state.others[0], some = (keys) => ({ ...step, state: { ...step.state,
    others: keys.map((key) => ({ ...one, key, name: `Project ${key}` })) } });
  for (const page of PAGES) {
    const keys = Array.from({ length: 12 }, (_, i) => `p${i}`), play = new Play(def, step.finished, page).tell(some(keys)).run();
    const at = () => new Map([...play.things().values()].filter((t) => t.id.startsWith('project:')).map((t) => [t.id.slice(8), { ...t, at: { x: t.at.x, y: t.at.y, z: t.at.z } }]));
    const check = (list, places) => { assert.deepEqual([...places.keys()].sort(), [...list].sort());
      for (const [a, b] of pairs([...places.values()])) assert.ok(far(a.at, b.at) >= LEAST.project * (a.size + b.size), `${play.name}: ${a.id} and ${b.id}`); };
    const first = at(); check(keys, first);
    const left = keys.filter((k) => k !== 'p2'); play.tell(some(left)).run(); const second = at(); check(left, second);
    const more = ['a new one', ...left]; play.tell(some(more)).run(); const third = at(); check(more, third);
    for (const k of left) { assert.deepEqual(second.get(k).at, first.get(k).at, k); assert.deepEqual(third.get(k).at, first.get(k).at, k); }
    assert.ok(!play.things().has('extra:others'));
    play.tell(some([...more, 'x', 'y', 'z'])).run(); assert.equal(at().size, 12); const rest = play.things().get('extra:others');
    assert.match(rest.words.head, /^3 more projects$/); assert.notEqual(rest.label, false); assert.ok([...at().values()].every((t) => far(t.at, rest.at) >= 12 * LEAST.project));
    play.end();
  }
});

// ----- what is not known -----
/** Every fact that STATE.md allows to be null is null; the landing, the agents, the tasks, the project and the other projects stay. */
function unknown(value, type) {
  const link = (t) => facts[/\(#(.+)\)$/.exec(t)?.[1]];
  if (type.startsWith('list of ')) return value.map((v) => unknown(v, type.slice(8))); const table = link(type); if (!table) return value;
  return Object.fromEntries(Object.entries(value).map(([k, v]) => { const own = table[k], bare = own.replace(/, or null$/, '');
    return [k, own === bare || (k === 'landing' && v) ? unknown(v, bare) : null]; }));
}
test('what the facts do not know is drawn without a fault, and neither a word nor a sign makes a guess', async () => {
  const def = await world(), { state, finished, flows } = moments.failed, nothing = unknown(state, '[the state](#the-state)');
  assert.deepEqual([nothing.landing.tests, nothing.agents[0].minutes, nothing.agents[0].life, nothing.project.needsYou, nothing.others[0].done, nothing.computer], [null, null, null, null, null, null]);
  assert.equal(nothing.tasks.length, state.tasks.length);
  for (const page of PAGES) {
    const play = new Play(def, finished, page).tell({ state: nothing, flows }).run(1), { live } = play, things = play.things();
    for (const id of [...nothing.tasks, ...nothing.agents].map((x) => x.id)) assert.ok(things.has(id), id);
    assert.ok(!things.has('needs'), 'nobody says that something waits'); assert.equal(live.solids.pools.bottle.n, 0);
    assert.deepEqual([...things.values()].flatMap((t) => (t.words ? [t.words.head, t.words.text] : [])).filter((w) => /null|undefined|NaN/.test(w)), []);
    assert.deepEqual([live.whale.uniforms.uKnown.value, live.whale.uniforms.uPassed.value, live.whale.uniforms.uGreen.value], [0, 0, 0], 'no test file counts as passed');
    const info = live.solids.pools.boat.data.aInfo.array, boats = Array.from({ length: nothing.agents.length }, (_, i) => [...info.slice(i * 4, i * 4 + 4)]);
    for (const [, steps] of boats) assert.equal(steps, 0, 'no porthole says how far an agent is');
    for (const pool of [...Object.values(live.solids.pools), live.swarm.pool, live.currents.fish, live.currents.strips, live.currents.eddies]) for (const [name, a] of Object.entries(pool.data)) {
      assert.ok(a.array.slice(0, pool.n * a.itemSize).every(Number.isFinite), `${play.name}: ${name}`); }
    for (const o of live.far.all.values()) assert.equal(o.reef.uniforms.uKnown.value, 0, 'the reef of a project that does not say how much it finished has no polyp');
    assert.equal(live.paint.look.uLoad.goal, null, 'the kelp follows no guess of the computer'); play.end();
  }
});

test('a last hour that nobody knows does not look like one in which nothing moved', async () => {
  const def = await world(), { state, finished } = moments.quiet, hour = 3600000, draw = (since, flows = []) => {
    const play = new Play(def, finished).tell({ state, flows }, { since }).run(2), { strips } = play.live.currents, say = play.things().get('extra:hour');
    const out = { words: say && `${say.words.head}. ${say.words.text}`, label: say?.label, strips: ['aWay', 'aTone'].map((k) => [...strips.data[k].array.slice(0, strips.n * 4)].map((x) => x.toFixed(3)).join()).join('; ') }; play.end(); return out;
  };
  // null: the whole hour is on record (STATE.md), and so it is on the live page; since the shown time: nothing of the hour is known
  const calm = draw(null), whole = draw(state.time - hour), unknown = draw(state.time), partly = draw(state.time - hour / 3), known = draw(null, moments.usual.flows);
  assert.deepEqual(calm, whole, 'a calm hour looks the same, however the facts say that all of it is known');
  assert.equal(calm.words, undefined); assert.equal(known.words, undefined);
  assert.match(unknown.words, /not known/); assert.notEqual(unknown.label, false, 'it stands in the picture'); assert.notEqual(unknown.strips, calm.strips, 'the ways themselves look different');
  assert.match(partly.words, /only since \d\d:\d\d/); assert.notEqual(partly.strips, calm.strips);
});

// ----- faults the first try of this world had -----
test('a project that has just begun has its landing to point at, and none is shown that is not there', async () => {
  const def = await world();
  for (const page of PAGES) {
    const play = new Play(def, moments.begun.finished, page).tell(moments.begun).run(1), things = play.things(); assert.ok(things.has('station:landing')); assert.ok(!things.has('landing'));
    assert.ok(play.live.whale.root.visible); assert.equal(play.live.whale.uniforms.uSleep.value, 1, 'the whale sleeps'); play.end();
  }
});
test('a landing that is given up throws no amber: amber waits for the person', async () => {
  const def = await world();
  for (const page of PAGES) for (const look of ['dark', 'light']) {
    const play = new Play(def, moments.failed.finished, { ...page, still: false, look }).tell(moments.failed).run(1), { sparks, lights, ink } = play.kit, said = [];
    for (const [kit, call, colour] of [[sparks, 'burst', 1], [sparks, 'fly', 2], [lights, 'stamp', 2]]) { const own = kit[call]; kit[call] = (...given) => { said.push(given[colour]); return own.apply(kit, given); }; }
    const { landing, ...rest } = moments.failed.state, state = { ...rest, landing: null, alarms: [], tasks: rest.tasks.map((t) => (t.station === 'landing' ? { ...t, station: 'waiting' } : t)) };
    play.tell({ state, flows: moments.failed.flows }, { moments: [{ kind: 'dropped', target: 'landing', to: 'landing', at: state.at, tone: 'bad', words: 'It did not land', tasks: landing.tasks }] }).run(0.2);
    assert.ok(said.includes(ink.red)); assert.ok(!said.includes(ink.amber)); play.end();
  }
});
test('the name "Done" stays clear of the whale in the first view, also while the whale lies deep', async () => {
  const def = await world(), { landing, ...rest } = moments.failed.state;
  for (const page of PAGES) for (const name of ['busy', 'failed', 'given up', 'quiet', 'usual']) {
    const step = moments[name] ?? moments.failed, play = new Play(def, step.finished, { ...page, still: false }).tell(step).run(1);
    if (name === 'given up') { const tasks = rest.tasks.map((t) => (t.station === 'landing' ? { ...t, station: 'waiting' } : t)); assert.ok(landing.tasks.length);
      play.tell({ state: { ...rest, landing: null, tasks }, flows: step.flows }, { moments: [{ kind: 'dropped', target: 'landing', to: 'landing', at: rest.at, tone: 'bad', words: 'It did not land' }] }).run(3); }
    // the box of the name, on the side of its anchor it asks for, against the body of the whale; in pixels
    const seen = play.eye(), { anchor, side } = play.things().get('station:done'), [x, y] = seen(anchor.x, anchor.y, anchor.z), [w, h] = [96, 40];
    const middle = { above: [x, y - 11 - h / 2], below: [x, y + 11 + h / 2], left: [x - 11 - w / 2, y], right: [x + 11 + w / 2, y] }[side]; assert.ok(middle, side);
    for (const [bx, by, bz, r] of play.live.whale.body) { const [cx, cy, one] = seen(bx, by, bz), dx = Math.max(0, Math.abs(cx - middle[0]) - w / 2), dy = Math.max(0, Math.abs(cy - middle[1]) - h / 2);
      assert.ok(Math.hypot(dx, dy) > r * one + 40, `${play.name}, ${name}: ${Math.round(Math.hypot(dx, dy) - r * one)} pixels between them`); }
    play.end();
  }
});
test('on a phone the name of the landing stands clear above the whale, and no task or boat lies beyond the edge of the page', async () => {
  const def = await world();
  for (const name of ['usual', 'busy', 'failed']) {
    const play = new Play(def, moments[name].finished, { tall: true, still: false }).tell(moments[name]).run(3), seen = play.eye(), things = play.things(), { anchor, side } = things.get('landing');
    // its box as the page measures it, over the anchor and inside the page of 390 pixels
    const [ax, ay] = seen(anchor.x, anchor.y, anchor.z), [w, h] = [205, 40], x = Math.min(390 - 8 - w / 2, Math.max(8 + w / 2, ax)), y = ay - 11 - h / 2; assert.equal(side, 'above');
    for (const [bx, by, bz, r] of play.live.whale.body) { const [cx, cy, one] = seen(bx, by, bz), dx = Math.max(0, Math.abs(cx - x) - w / 2), dy = Math.max(0, Math.abs(cy - y) - h / 2);
      assert.ok(Math.hypot(dx, dy) > r * one, `${name}: ${Math.round(Math.hypot(dx, dy) - r * one)} pixels between them`); }
    for (const [id, t] of things) if (/^(?:task|agent):/.test(id) && !t.hidden) { const [px] = seen(t.at.x, t.at.y, t.at.z); assert.ok(px > 0 && px < 390, `${name}: ${id} at ${Math.round(px)}`); }
    play.end();
  }
});
test('with one idea its station has its name beside the jellyfish and not on its arms', async () => {
  const def = await world(), { begun } = moments, [idea] = begun.state.tasks.filter((t) => t.station === 'idea').concat(begun.state.tasks), one = { ...idea, station: 'idea', agent: null, stopped: false };
  const state = { ...begun.state, tasks: [one], agents: [], stations: begun.state.stations.map((s) => ({ ...s, count: s.key === 'idea' ? 1 : s.count && 0, tasks: s.key === 'idea' ? [one.key] : [], agents: [] })) };
  for (const page of PAGES) {
    const play = new Play(def, [], page).tell({ state, flows: [] }).run(1), { anchor } = play.things().get('station:idea'), { at, size } = play.things().get(one.id), bell = size / 1.1;
    assert.ok(anchor.y > at.y + bell || anchor.y < at.y - bell * 3.6 || Math.abs(anchor.x - at.x) > bell * 1.4, `${play.name}: ${anchor.y - at.y}`); play.end();
  }
});
test('on a phone a boat goes ahead to where its task is going, and does not cross the middle of the picture with it', async () => {
  const def = await world(), step = moments.busy, own = step.state.tasks.filter((t) => t.station === 'build' && t.agent), before = { ...step.state, tasks: step.state.tasks.map((t) => (own.includes(t)
    ? { ...t, station: 'ready' } : t)), agents: step.state.agents.map((a) => (a.station === 'build' ? { ...a, station: 'ready' } : a)) };
  const play = new Play(def, step.finished, { tall: true, still: false }).tell({ state: before, flows: step.flows }).run(1);
  play.tell(step, { moments: own.map((t) => ({ kind: 'move', target: t.id, to: 'build', at: step.state.at, tone: 'plain', words: 'It moved', task: t.key, from: 'ready', back: false })) });
  const boats = step.state.agents.filter((a) => own.some((t) => t.key === a.task)).map((a) => a.id); assert.ok(boats.length > 4);
  for (let i = 0; i < 6; i++) { play.run(0.4); if (i < 2) continue; const things = play.things(), middle = boats.filter((id) => Math.abs(things.get(id).at.x) < 1.6);
    assert.ok(middle.length <= boats.length / 3, `after ${((i + 1) * 0.4).toFixed(1)} s ${middle.length} of ${boats.length} boats are in the middle`); }
  play.end();
});
test('eleven landed tasks on a phone: each pearl sinks about as far as the others', async () => {
  const { curls, fitting } = await part('leap.js'), { TALL, hanging, seated } = await part('places.js');
  const own = Array.from({ length: 11 }, (_, i) => task(`T-${i}`, 'accept')), homes = [...hanging(own, seated(own.map((t) => t.id)), new Map(), TALL.room.accept).spots.values()].map((s) => TALL.centres.accept[1] + s.y);
  const places = curls(11, true), order = fitting(places, homes); assert.deepEqual([...order].sort(), [...places].sort(), 'the same places, dealt out anew');
  const falls = order.map((p, i) => p[1] - homes[i]); assert.ok(Math.min(...falls) >= 0.6 * Math.max(...falls), falls.map((f) => f.toFixed(1)).join(' '));
});
test('in the replay few rings are in the picture at once', async () => {
  const def = await world();
  for (const page of PAGES) {
    const play = new Play(def, day[0].finished, { ...page, still: false }).tell(day[0]).run(1), { lights } = play.kit, { stamp } = lights; let now = 0, most = 0; const open = [];
    lights.stamp = (at, size, colour, kind, seconds = 1.2) => { open.push(now + seconds); most = Math.max(most, open.filter((end) => end > now).length); return stamp.call(lights, at, size, colour, kind, seconds); };
    for (const step of day.slice(1)) { play.tell(step, { moments: step.moments, fast: true }); for (let i = 0; i < 4; i++) { play.run(0.05); now += 0.05; } }
    assert.ok(most > 0 && most <= 4, `${play.name}: ${most} rings at once`); play.end();
  }
});

// ----- the numbers: eddies, ways, heads of coral, and from where a thing is seen -----
const task = (key, station = 'ready') => ({ id: `task:${key}`, key, station, priority: 'medium' }), tasks = (n, station) => Array.from({ length: n }, (_, i) => task(`T-${i}`, station));
const days = (...counts) => { let from = 0; return counts.map((count, i) => { const d = { id: `day:2030-01-0${i + 1}`, from, count }; from += count; return d; }); };
const apart = (p, q) => Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);

test('a pile grows with its number but stays in its room, and no two tasks share a place', async () => {
  const { eddy } = await part('places.js'), few = eddy(tasks(4), new Map(), 4.2), many = eddy(tasks(120), new Map(), 4.2);
  assert.ok(few.reach < many.reach && many.reach < 6); for (const [p, q] of pairs([...many.spots.values()])) assert.ok(far(p, q) > 0.15);
});
test('what is worked on stands outside, with room for its boats', async () => {
  const { eddy } = await part('places.js'), { spots } = eddy(tasks(9, 'build'), new Map([['T-3', 1]]), 5.4), out = (id) => Math.hypot(spots.get(id).x / 1.12, spots.get(id).y / 0.78);
  for (let i = 0; i < 9; i++) if (i !== 3) assert.ok(out('task:T-3') > out(`task:T-${i}`));
});
test('every way begins and ends in the water, on a wide and on a tall page', async () => {
  const { TALL, WAYS, WIDE, isBack, wayPoints } = await part('places.js');
  for (const arrangement of [WIDE, TALL]) for (const way of WAYS) {
    const points = wayPoints(way, arrangement); assert.ok(points.length >= 3, way);
    for (const p of points) assert.ok(p.every(Number.isFinite) && p[1] > 0 && p[1] < arrangement.surface, `${way}: ${p}`);
  }
  assert.ok(isBack('review>build') && !isBack('build>review'));
});
test('each day is one head, the last one on top, and new work sprouts beside it', async () => {
  const { planReef } = await part('places.js'), { heads, total } = planReef(days(40, 10, 90, 25, 60), 225), own = heads.filter((h) => h.id), buds = heads.filter((h) => h.bud), top = own.at(-1);
  assert.equal(own.length, 5); assert.equal(own.reduce((n, h) => n + h.count, 0), 225); assert.equal(buds[0].first, 225); assert.ok(total > 225);
  for (const h of own) assert.ok(top.y >= h.y); for (const b of buds) assert.ok(Math.hypot(b.x - top.x, b.z - top.z) < 4);
});
test('finished work without a day has a place too, and a new project has room for its first', async () => {
  const { planReef, unfolded } = await part('places.js'), { heads } = planReef([], 130); assert.equal(heads.filter((h) => !h.bud).reduce((n, h) => n + h.count, 0), 130);
  const first = planReef([], 0); assert.ok(first.heads.every((h) => h.bud)); assert.equal(first.heads[0].first, 0); assert.ok(unfolded(0) < 0.05 && unfolded(1) === 1);
});
test('the eye turns until nothing stands before the thing, and no farther', async () => {
  const { clearance, clearest } = await part('sight.js'), look = { at: [0, 5, 0], az: 0, el: 0, dist: 10 }; assert.deepEqual(clearest(look, []), look);
  const wall = [0, 5, 5, 1], best = clearest(look, [wall]), eye = [Math.sin(best.az) * Math.cos(best.el) * 10, 5 + Math.sin(best.el) * 10, Math.cos(best.az) * Math.cos(best.el) * 10];
  assert.ok(clearance(look.at, [0, 5, 10], [wall]) < 0); assert.ok(clearance(look.at, eye, [wall]) > 0.5); assert.ok(Math.abs(best.az) < 1.2);
});
test('what the hill or the whale covers is told apart from what stands free', async () => {
  const { behindHill, blocked } = await part('sight.js'), p = { x: 0, y: 5, z: -12 }, front = { x: 0, y: 8, z: 45 }, behind = { x: 0, y: 8, z: -45 };
  assert.ok(behindHill(p, front, 1)); assert.ok(!behindHill(p, behind, 1)); assert.ok(!behindHill({ ...p, y: 20 }, { ...front, y: 20 }, 1));
  assert.ok(!behindHill(p, front, 0) && !behindHill({ x: -20, y: 5, z: 5 }, front, 1));
  assert.ok(blocked({ x: 0, y: 15, z: -20 }, { x: 0, y: 15, z: 40 }, [[0, 15, 0, 3]])); assert.ok(!blocked({ x: 0, y: 15, z: 5 }, front, [[0, 15, 0, 3]]));
  assert.ok(!blocked({ x: 0, y: 15, z: 1 }, { x: 0, y: 15, z: 40 }, [[0, 15, 0, 3]]), 'a thing on the whale is not behind it');
});
test('on a phone the stations stand in a zigzag, each clear of the next one on its side', async () => {
  const { TALL } = await part('places.js'), { centres: c, room } = TALL, way = ['idea', 'refine', 'ready', 'build', 'review', 'waiting'];
  way.forEach((key, i) => { assert.equal(c[key][0] < 0, i % 2 === 0); if (i > 1) { const under = way[i - 2]; assert.ok(c[key][1] - c[under][1] > (room[key] + room[under]) * 0.78, `${under} and ${key}`); } });
});

// ----- the numbers of the leap: one pearl for each landed task, none lost on the way, and a whale that comes back to where it sleeps -----
test('one landed task gives one pearl, eleven give eleven, each in its own place under the surface', async () => {
  const { curls } = await part('leap.js'), { arrangement } = await part('places.js');
  for (const tall of [false, true]) for (const n of [0, 1, 2, 3, 7, 11, 24]) {
    const places = curls(n, tall), { surface } = arrangement(tall); assert.equal(places.length, n); for (const p of places) assert.ok(p.every(Number.isFinite) && p[1] < surface - 1 && p[1] > 8, `${p}`);
    for (const [p, q] of pairs(places)) assert.ok(apart(p, q) > 0.9);
  }
});
test('pearls let go one after the other, and the last of many does not wait long', async () => {
  const { OVER, leaves } = await part('leap.js');
  for (const n of [1, 3, 11, 40]) for (let i = 1; i < n; i++) assert.ok(leaves(i, n) > leaves(i - 1, n)); assert.ok(leaves(39, 40) < OVER - 2);
});
test('as many pearls hang at the station as tasks wait there', async () => {
  const { arrangement, hanging, seated } = await part('places.js');
  for (const tall of [false, true]) { const { room, centres, surface } = arrangement(tall);
    for (const n of [1, 7, 60]) { const own = tasks(n, 'accept'), { spots } = hanging(own, seated(own.map((t) => t.id)), new Map(), room.accept);
      assert.equal(spots.size, n); for (const s of spots.values()) assert.ok(centres.accept[1] + s.y + s.size < surface); } }
});
test('the whale stands out of the water in the leap, beside the door, and ends where it sleeps', async () => {
  const { BREAKS, OVER, leapAt, leapOf } = await part('leap.js'), { arrangement } = await part('places.js');
  for (const tall of [false, true]) {
    const { surface, whale, centres } = arrangement(tall), keys = leapOf(tall), p = {}; let top = -Infinity;
    const nose = (t) => { leapAt(keys, t, p); const c = Math.cos(p.yaw * Math.PI / 180), a = p.pitch * Math.PI / 180;
      return [p.x + Math.cos(a) * c * 5 * whale.size, p.y + Math.sin(a) * c * 5 * whale.size]; };
    for (let t = 0; t <= OVER; t += 0.05) top = Math.max(top, nose(t)[1]);
    assert.ok(nose(BREAKS - 0.4)[1] < surface && nose(BREAKS + 0.4)[1] > surface); assert.ok(top > surface + 5 * whale.size && top < surface + 7 * whale.size, `${top}`);
    const crest = leapAt(keys, 3.4, {});
    assert.ok(crest.y > surface + 2 * whale.size, 'the body clears the water');
    assert.ok(crest.y > leapAt(keys, 2.8, {}).y && crest.y > leapAt(keys, 4.2, {}).y);
    assert.ok(nose(5)[1] < surface && p.y < surface, 'back in the water');
    const beside = Math.abs(nose(2.8)[0] - centres.version[0]); assert.ok(beside > 1.5 && beside < 6, `${beside}`);
    leapAt(keys, OVER, p); assert.deepEqual([p.x, p.y, p.z], whale.asleep); leapAt(keys, 0, p); assert.deepEqual([p.x, p.y, p.z], whale.awake);
  }
});
test('the first view holds the breaching whale from the rise to the splash, even on a phone', async () => {
  const { Rig } = await of('stage/camera.js');
  for (const page of PAGES) {
    const play = new Play(await world(), moments.usual.finished, { ...page, still: false });
    const { w, h } = pageOf(page.tall), { whale } = play.live, { camera } = play.act, area = { w, h, free: [0, 0, w, h] };
    const ty = Math.tan(camera.fov * Math.PI / 360), rig = new Rig(), v = new THREE.Vector3();
    play.tell(moments.usual).run();
    const home = () => { const view = play.live.view(null); return fit(view, view.holds, { tx: ty * w / h, ty }); };
    rig.use({ home, guard: (p) => play.live.guard(p), limits: play.live.limits });
    rig.frame(0.05, camera, area);
    whale.leap([[2, 15, 0]], false); rig.goHome(1.6);
    for (let i = 1; i <= 105; i++) {
      rig.frame(0.05, camera, area); play.run(0.05);
      if (i === 80) {
        const hand = new Rig(), before = rig.seen, copy = camera.clone();
        hand.use({ home: () => before, limits: play.live.limits });
        hand.frame(0.05, copy, area);
        hand.slide(1 / w, 0, { tx: ty * w / h, ty });
        hand.frame(0.05, copy, area);
        assert.ok(Math.abs(before.at[1] - hand.now.at[1]) < 1e-6, 'a horizontal drag must not pull the view down');
      }
      for (const [x, y, z, r] of whale.body) {
        v.set(x, y, z).applyMatrix4(camera.matrixWorldInverse);
        const scale = h / 2 / ty / -v.z;
        assert.ok(scale > 0 && (Math.abs(v.x) + r) * scale < w / 2 && (Math.abs(v.y) + r) * scale < h / 2,
          `${w} at ${i / 20} s: ${v.toArray()}, radius ${r}`);
      }
    }
    play.end();
  }
});
test('a pearl begins and ends exactly where it belongs, and goes down', async () => {
  const { settling, sinking } = await part('leap.js'), from = { x: 9, y: 21, z: 0 }, to = { x: 17, y: 16, z: 1 }, out = {};
  for (const way of [sinking, settling]) { way(0, from, to, 0.3, out); assert.ok(far(out, from) < 0.4); way(1, from, to, 0.3, out); assert.ok(far(out, to) < 1e-6); }
});
test('a pearl that waits keeps its place when others leave and arrive, and a new one takes the free seat', async () => {
  const { hanging, seated } = await part('places.js'), place = (seats, ids) => hanging(ids.map((id) => ({ ...task(id, 'accept'), id })), seats, new Map(), 3.6).spots;
  const ids = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j'], first = seated(ids), before = place(first, ids), stay = ids.filter((id) => !'bg'.includes(id));
  const next = seated(stay, first), after = place(next, stay); for (const id of stay) assert.deepEqual(after.get(id), before.get(id));
  const more = [...stay, 'z'], then = place(seated(more, next), more); for (const id of stay) assert.deepEqual(then.get(id), before.get(id));
  assert.equal(then.get('z').x, before.get('b').x);
  const many = Array.from({ length: 45 }, (_, i) => `n${i}`), few = many.slice(40), late = seated(few, seated(many), true);
  assert.equal(late.room, 68); assert.equal(seated(few, late, false).room, 10); // the gaps close only when nothing falls any more
});
test('pearls hang apart from each other, however many there are', async () => {
  const { hanging, seated } = await part('places.js');
  for (const n of [2, 10, 45]) { const own = tasks(n, 'accept'); for (const [p, q] of pairs([...hanging(own, seated(own.map((t) => t.id)), new Map([['T-1', 1]]), 3.6).spots.values()])) assert.ok(far(p, q) > 0.3); }
});
test('what has landed stays under the whale until the word comes, whatever pulls it towards the next station', async () => {
  const { clinging } = await part('leap.js'), rider = { x: 5, y: 11, z: -2 }, cast = new Cast({ place: (d, out) => Object.assign(out, d.station === 'landing' ? rider : { x: 18, y: 10, z: 0 }) });
  cast.sync([task('A', 'landing')], true); cast.frame(0.016); cast.sync([task('A', 'accept')]); const a = cast.get('task:A'), from = { ...a.at };
  for (let t = 0; t < 3; t += 0.016) { a.trip = null; cast.frame(0.016); rider.x = 5 + Math.sin(t) * 0.5; clinging(from, rider, a.at, 0.016); assert.ok(far(a.at, rider) < 0.3); }
});
test('a landing is told apart from one that was given up', async () => {
  const { outcome } = await part('leap.js'), was = { key: 'A+B', tasks: ['A', 'B'] }, open = (...own) => ({ landing: null, tasks: own });
  assert.equal(outcome(null, open()), null); assert.equal(outcome(was, { landing: was, tasks: [] }), null);
  const done = (...ids) => finishedWork(ids.map((id) => ({ id, title: id, at: null })));
  assert.deepEqual(outcome(was, open(task('A', 'accept')), done('B')), { landed: ['A', 'B'], dropped: false });
  assert.deepEqual(outcome(was, open(task('A', 'accept')), done()), { landed: ['A'], dropped: false }, 'B was closed: it did not land');
  assert.deepEqual(outcome(was, open(task('A', 'waiting')), done()), { landed: [], dropped: true }, 'given up, and B was closed');
  assert.deepEqual(outcome(was, open(task('A', 'waiting'), task('B', 'accept')), done()), { landed: ['B'], dropped: false });
  // a newer one stands before it
  assert.equal(outcome(was, { landing: { key: 'C', tasks: ['C'] }, tasks: [task('A', 'landing'), task('B', 'landing')] }), null);
  assert.deepEqual(outcome(was, open(task('A', 'waiting'), task('B', 'waiting')), done()), { landed: [], dropped: true });
});
/** Two tasks in a landing, and what the page tells when it is over. after: the tasks that are still open then. */
async function ending(page, after, told, use) {
  const { state, flows, finished } = moments.usual, own = [task('A', 'landing'), task('B', 'landing')], rest = state.tasks.filter((t) => t.station !== 'landing');
  const say = (tasks, landing) => ({ flows, state: { ...state, tasks: [...rest, ...tasks], landing } }), play = new Play(await world(), finished, { ...page, still: false });
  play.tell(say(own, { ...state.landing, key: 'A+B', tasks: ['A', 'B'] })).run(1);
  play.tell(say(after, null), { moments: told.map((m) => ({ target: 'landing', place: 'station:landing', time: state.time, ...m })) }).run(4.4); use(play); play.end();
}
test('a landing that was given up while one of its tasks was closed makes no leap and no ball', async () => {
  for (const page of PAGES) for (const told of [[{ kind: 'dropped', tone: 'bad', tasks: ['A', 'B'] }], [{ kind: 'closed', target: 'task:B', task: 'B', from: 'landing' }]]) {
    await ending(page, [task('A', 'waiting')], told, ({ live, name }) => {
      assert.equal(live.whale.leaping, false, `${name}: no leap`); assert.equal(live.whale.busy, false, name); assert.equal(live.story.held, null, name);
      for (const key of ['A', 'B']) assert.ok(!live.swarm.get(`task:${key}`)?.tale, `${name}: ${key} is no ball`);
    });
  }
});
test('a landing that brought in one of its two tasks makes one ball', async () => {
  for (const page of PAGES) for (const after of [[task('A', 'accept')], [task('A', 'accept'), task('B', 'waiting')]]) {
    await ending(page, after, [{ kind: 'landed', tone: 'good', tasks: ['A'] }], ({ live, name }) => {
      assert.ok(live.whale.leaping, `${name}: it leaps`); assert.deepEqual(['A', 'B'].filter((key) => live.swarm.get(`task:${key}`)?.tale), ['A'], `${name}: one ball`);
    });
  }
});
test('with more open tasks than it draws a sign says how many are not drawn, and with fewer there is none', async () => {
  const reef = await world(); saysWhatItLeavesOut(reef, { most: 520 }); saysWhatItLeavesOut(reef, { station: 'accept', most: 200 });
});
