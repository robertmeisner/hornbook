// The world "City at night" without a browser. First its plan, its calendar and the eye that finds every window; then the whole city, played with the
// sample facts: it names what they hold and nothing else, everything has a place of its own, and what was not recorded is not shown as known.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { saysWhatItLeavesOut } from './fun-world-crowd.mjs';
import { copy, Scene } from './fun-world-scene.mjs';

const from = (file) => import(`../components/fun-worlds/${file}`), [{ Aside }, { calendar, moonAge, moonName }, { LAND, deckAt, waysOf }, { planOf },
  { berth, cells, onBridge, roomFor, stack }, { cuts, eyeAt }, { default: city }, { day, moments }] = await Promise.all([
  ...['aside', 'calendar', 'map', 'plan', 'places', 'sightline', 'index'].map((name) => from(`worlds/city/${name}.js`)), from('sample.js')]);

// ----- the plan of the city and the calendar of its towers -----
const dayOf = (text, from, count) => ({ id: `day:${text ?? ''}`, day: text, from, count });
const days = [dayOf(null, 0, 20), dayOf('2026-11-30', 20, 4), dayOf('2026-12-10', 24, 196), dayOf('2026-12-24', 220, 30)];

test('every finished task has a window of its own', () => {
  const c = calendar(days, 250, '2026-12-24'),
    seen = new Set();
  for (let i = 0; i < 250; i++) {
    const p = [...c.places.slice(i * 3, i * 3 + 3)].map((x) => x.toFixed(2)).join();
    assert.ok(!p.includes('NaN'));
    seen.add(p);
  }
  assert.equal(seen.size, 250);
  assert.equal(c.current.day, 'day:2026-12-24');
  assert.ok(c.total > 250, 'room for what is still to come');
});
test('days stand in the street of their week, the newest in front', () => {
  const at = (id) => calendar(days, 250, '2026-12-24').houses.find((h) => h.day === id);
  assert.equal(at('day:2026-12-24').row, 0);
  assert.equal(at('day:2026-12-24').column, 3);
  assert.equal(at('day:2026-12-10').row, 2);
});
test('a day beyond measure stays a tower that fits', () => {
  const big = calendar([dayOf('2026-12-24', 0, 40000)], 40000, '2026-12-24').houses[0];
  assert.ok(big.wide < 3.7 && big.floors * big.high < 14);
});
test('a new project has parks and a first plot, one without a list still has windows', () => {
  const fresh = calendar([], 0, '2026-12-24');
  assert.equal(fresh.current.count, 0);
  assert.equal(fresh.parks.length, 20);
  const other = calendar([], 38, '2026-12-24');
  assert.equal(other.current.from, 38);
  assert.ok(!Number.isNaN(other.places[37 * 3]));
});
test('new work after the list was made goes into the tower of today', () => {
  assert.equal(calendar(days, 260, '2026-12-24').current.count, 40);
  const next = calendar(days, 250, '2026-12-25');
  assert.equal(next.current.from, 250);
  assert.equal(next.current.column, 4);
});
test('things stand inside their station however many there are', () => {
  for (const tall of [false, true]) {
    const { areas } = planOf(tall);
    for (const n of [1, 6, 21, 60]) {
      const a = areas.build,
        c = cells(n, a, 4.4);
      for (let i = 0; i < n; i++) {
        const [x, z] = c.at(i);
        assert.ok(x > a[0] && x < a[2] && z > a[1] && z < a[3]);
      }
    }
    const low = stack(0, 131, areas.ready)[1],
      high = stack(130, 131, areas.ready)[1];
    assert.ok(high > low && high < 4);
    assert.ok(berth(3, areas.idea, tall).every(Number.isFinite));
  }
  assert.equal(roomFor(3), 6);
  assert.equal(roomFor(200), 200);
});
test('the convoy moves over the bridge with the share of the tests, and the ways join', () => {
  for (const tall of [false, true]) {
    const plan = planOf(tall),
      ways = waysOf(plan, { tower: [4, 5, -14], ship: [5, 18, -20] });
    assert.ok(onBridge(plan, 0.9, 0)[0] > onBridge(plan, 0.2, 0)[0]);
    assert.ok(deckAt(0.5) > deckAt(0));
    for (const w of Object.values(ways)) assert.ok(w.length > 1 && w.flat().every(Number.isFinite));
  }
});
test('the moon is the real one', () => {
  assert.equal(moonName(moonAge(Date.UTC(2026, 11, 24))), 'Full moon');
  assert.equal(moonName(moonAge(Date.UTC(2026, 11, 9))), 'New moon');
});

// ----- every finished task that is picked can be seen: the eye finds a side, and the houses in between make way -----

/** Ten weeks of invented work: quiet days, busy ones and some with nothing. */
function book() {
  const days = [{ id: 'day:', day: null, from: 0, count: 114 }];
  let from = 114;
  for (let i = 70; i >= 0; i--) {
    const count = i % 11 === 3 ? 0 : 3 + ((i * 37) % 120),
      day = new Date(Date.UTC(2026, 11, 24) - i * 864e5).toISOString().slice(0, 10);
    if (count) days.push({ id: `day:${day}`, day, from, count });
    from += count;
  }
  return { days, total: from };
}
function made(tall) {
  const { days, total } = book(),
    plan = planOf(tall),
    city = Object.assign(calendar(days, total, '2026-12-24'), { x: plan.city[0], z: plan.city[1] });
  for (let i = 0; i < city.places.length; i += 3) {
    city.places[i] += city.x;
    city.places[i + 1] += LAND;
    city.places[i + 2] += city.z;
  }
  const { accept } = plan.areas,
    tree = { x0: accept[0] - 3.5, x1: accept[0] - 0.7, z0: accept[1] + 0.2, z1: accept[1] + 3, top: 5.4 },
    kit = { finished: { get: (key) => ({ n: Number(key) }) }, chosen: null, still: true },
    aside = new Aside(kit, { city }, new Float32Array(96), { tree });
  return { aside, city, days, total, kit };
}

for (const tall of [false, true])
  test(`nothing stands between the eye and any window (${tall ? 'phone' : 'wide'})`, () => {
    const { aside, total, kit } = made(tall),
      sunk = [];
    for (let n = 1; n <= total; n++) {
      const v = aside.window(n, 12),
        at = { x: v.at[0], y: v.at[1], z: v.at[2] },
        eye = eyeAt(at, v.az, v.el, v.dist);
      kit.chosen = `task:${n}`;
      aside.again = 0;
      aside.frame(0.1, eye);
      aside.boxes.forEach((b, i) => {
        if (!aside.own.has(i) && !aside.sink[i + 1]) assert.ok(!cuts(at, eye, b), `window ${n} is behind house ${i} (the last one is the tree)`);
      });
      assert.ok(!aside.hides(at, eye), `window ${n} counts as hidden`);
      sunk.push(aside.down.size);
    }
    assert.ok(sunk.reduce((a, b) => a + b, 0) / total < 4, 'only a few houses make way');
  });
test('a picked day is seen as a tower, and the city stands up again', () => {
  const { aside, days, kit } = made(false),
    d = days.at(-20),
    v = aside.day(d.from, d.count);
  assert.ok(v.holds.length > 1 && v.el > 0.4);
  aside.pick(Array.from({ length: d.count }, (_, i) => `task:${d.from + i + 1}`));
  aside.frame(1, eyeAt({ x: v.holds[0][0], y: 4, z: v.holds[0][2] }, v.az, v.el, 20));
  assert.ok(aside.on);
  aside.pick(null);
  kit.chosen = null;
  aside.frame(1, { x: 0, y: 10, z: 0 });
  assert.ok(!aside.on && aside.sink.every((k) => k === 0));
});
test('a window on the far side of its house is hidden', () => {
  const { aside, city } = made(false),
    front = [...city.sides].findIndex((s, i) => s === 0 && i > 400) * 3,
    at = { x: city.places[front], y: city.places[front + 1], z: city.places[front + 2] };
  assert.ok(aside.hides(at, { x: at.x, y: 40, z: at.z - 30 }));
});

// ----- the whole city and the facts -----
const SHAPES = [['wide', false], ['phone', true]], HOUR = 3600e3;
const far = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z), sorted = (list) => [...list].sort();
/** Two things of a kind stand at least `share` of their sizes added up apart; without a share they do not even touch. */
function apart(things, what, share = () => 1) {
  things.forEach((a, i) => things.slice(0, i).forEach((b) => {
    const least = (a.size + b.size) * share(a, b), d = far(a.at, b.at);
    assert.ok(d >= least, `${what}: ${a.id} and ${b.id} are ${d.toFixed(2)} apart, not ${least.toFixed(2)}`);
  }));
}
/** What must be named for these facts, besides ways, days and extras. */
function wanted(state) {
  const stations = state.stations.filter((s) => !(s.key === 'landing' && state.landing)).map((s) => s.id);
  return sorted([...stations, ...state.tasks.map((t) => t.id), ...state.agents.map((a) => a.id), ...state.others.map((o) => `project:${o.key}`),
    ...(state.landing ? ['landing'] : []), ...(state.project.needsYou ? ['needs'] : [])]);
}
/** The city names what the facts hold and nothing else, counts what they count and says what they do not know. */
function agrees(scene, { state, flows, finished }, what, since = null) {
  const all = scene.live.things().filter((t) => !t.hidden), things = scene.things(); assert.equal(things.size, all.length, `${what}: every name once`);
  for (const [id, t] of things) if (t.at) assert.ok([t.at.x, t.at.y, t.at.z, t.size].every(Number.isFinite), `${what}: ${id} has a place`);
  const free = /^(way|day|extra):/; assert.deepEqual(sorted([...things.keys()].filter((id) => !free.test(id))), wanted(state), what);
  const days = new Set(scene.live.finishedWork.days.map((d) => d.id)), ways = new Set(things.keys());
  for (const id of things.keys()) if (id.startsWith('day:')) assert.ok(days.has(id), `${what}: ${id} is a day with finished work`);
  // each listed finished task has a window of its own
  const { places, count } = scene.live.finishedAt(), seen = new Set(); assert.equal(count, state.done.listed, `${what}: finished work`);
  for (let i = 0; i < count; i++) seen.add([0, 1, 2].map((k) => places[i * 3 + k].toFixed(2)).join());
  assert.equal(seen.size, count, `${what}: a window for each of ${finished.length ? count : 'none'}`); assert.ok(![...seen].some((p) => p.includes('NaN')));
  // the bridge counts what the check counted, and nothing when nobody counted
  const tests = state.landing?.tests, lamps = tests?.total ? { all: tests.total, passed: tests.done, failed: tests.failed.length } : null;
  assert.deepEqual(scene.live.bridge.lit, lamps, `${what}: the lamps of the bridge`);
  // each way of the last hour, and no other
  for (const f of flows) assert.ok(ways.has(f.id), `${what}: ${f.id}`);
  const driven = [...scene.live.traffic.runs].filter(([, r]) => r.count).map(([name, r]) => [`way:${name}`, r.count]);
  assert.deepEqual(new Map(driven), new Map(flows.map((f) => [f.id, f.count])), `${what}: the last hour`);
  assert.equal(things.has('extra:roads'), since !== null, `${what}: says when that hour is not on record`);
  assert.equal(things.has('extra:review'), !state.stations.find((s) => s.key === 'review').known, `${what}: says when reviews are not on record`);
}

for (const [name, tall] of SHAPES) {
  test(`every sample moment is shown with its facts and nothing else (${name})`, () => {
    for (const [key, sample] of Object.entries(moments)) { const scene = new Scene(city, sample, { tall }); agrees(scene, sample, key); scene.end(); }
  });
  test(`the city follows a whole day step by step (${name})`, () => {
    const scene = new Scene(city, day[0], { tall });
    day.forEach((step, i) => { scene.show(step, { moments: step.moments, seconds: 0.1 }); agrees(scene, step, `step ${i}`); }); scene.end();
  });
  test(`other projects keep their places while some come and go, however many there are (${name})`, () => {
    const { state, flows, finished } = moments.busy, project = (i) => ({ ...state.others[0], key: `p${i}`, name: `Project ${i}`, done: i * 9 });
    const from = (a, b) => Array.from({ length: b - a + 1 }, (_, i) => a + i), scene = new Scene(city, moments.busy, { tall });
    const step = (numbers, what) => {
      const now = { state: { ...state, others: numbers.map(project) }, flows, finished }; scene.show(now); agrees(scene, now, what);
      const things = [...scene.things().values()].filter((t) => t.id.startsWith('project:')); apart(things, what);
      return new Map(things.map((t) => [t.id, t.at]));
    };
    const stay = (before, after, what) => {
      for (const [id, at] of after) if (before.has(id)) assert.ok(far(at, before.get(id)) < 1e-9, `${what}: ${id} stays`);
    };
    const six = step(from(1, 6), 'six others'), five = step([1, 3, 4, 5, 6], 'one has gone'); stay(six, five, 'one has gone');
    const twelve = step(from(1, 12), 'twelve others'); stay(five, twelve, 'twelve');
    const left = step(from(2, 12), 'the first has left'); stay(twelve, left, 'the first has left');
    stay(left, step([...from(2, 12), 13], 'a new one has come'), 'a new one'); assert.ok(!scene.things().has('extra:projects'));
    step(from(1, 40), 'forty others'); assert.match(scene.things().get('extra:projects').words.head, /28 more/); scene.end();
  });
  test(`tasks, agents and other projects do not share a place, not even with twice as much work (${name})`, () => {
    // rooms in the yard stand side by side and in layers: there they may touch, which is their height of 0.95 beside a length of 1.7
    const { state } = moments.busy, again = (list, own) => list.concat(list.map((x) => ({ ...x, ...own(x) }))), two = (k) => `${k}-2`;
    const twice = { ...state, tasks: again(state.tasks, (t) => ({ id: two(t.id), key: two(t.key), agent: t.agent && two(t.agent) })),
      agents: again(state.agents, (a) => ({ id: two(a.id), run: two(a.run), task: a.task && two(a.task) })),
      others: again(state.others, (o) => ({ key: two(o.key) })), landing: { ...state.landing, tasks: state.landing.tasks.flatMap((k) => [k, two(k)]) },
      stations: state.stations.map((s) => ({ ...s, count: s.key === 'done' ? s.count : s.count && s.count * 2, tasks: s.tasks.flatMap((k) => [k, two(k)]) })) };
    const crowded = { ...state, agents: again(state.agents, (a) => ({ id: two(a.id), run: two(a.run) })) }; // as many agents again on the same tasks
    const yard = new Set(twice.stations.find((s) => s.key === 'ready').tasks.map((k) => `task:${k}`));
    for (const [what, now] of Object.entries({ busy: state, twice, crowded })) {
      const sample = { ...moments.busy, state: now }, scene = new Scene(city, sample, { tall });
      for (let i = 0; i < 4; i++) {
        const all = [...scene.things().values()], of = (kind) => all.filter((t) => t.id.startsWith(kind)); agrees(scene, sample, what);
        apart(of('task:'), `${what}, tasks`, (a, b) => (yard.has(a.id) && yard.has(b.id) ? 0.95 / 1.7 : 1)); apart(of('agent:'), `${what}, agents`);
        apart(of('project:'), `${what}, others`); scene.run(3);
      }
      scene.end();
    }
  });
  test(`the place where a landing failed is in the first view, wherever the check has come to (${name})`, () => {
    const scene = new Scene(city, moments.failed, { tall }), { aside, stations } = scene.live, { total } = moments.failed.state.landing.tests, spots = [];
    const [ship] = aside.fixed;
    for (let i = 0; i <= 20; i++) {
      const now = copy(moments.failed); now.state.landing.tests.done = Math.min(total - 1, Math.round((total * i) / 20));
      scene.show({ ...moments.failed, ...now }); scene.look(); scene.run(0.1);
      const { anchor, at } = scene.things().get('landing'), eye = scene.live.camera.position, what = `${i * 5} % of the check`; spots.push(at);
      for (const p of [anchor, at]) assert.ok(scene.spot(p).seen, `${what}: lies in the picture`);
      const behind = scene.live.hides(stations.landing.anchor) || [...aside.boxes, ship].some((b) => cuts(anchor, eye, b));
      assert.ok(!behind, `${what}: nothing stands before it`);
    }
    assert.ok(spots.every((p, i) => i === 0 || p.x > spots[i - 1].x), 'it moves along with the check'); scene.end();
  });
}

test('what is not on record is shown without a fault and without a guess', () => {
  const { state, flows, finished } = moments.failed, none = (o, ...keys) => ({ ...o, ...Object.fromEntries(keys.map((k) => [k, null])) });
  const run = ['task', 'step', 'stepName', 'minutes', 'stepMinutes', 'quietMinutes', 'life', 'model', 'effort'];
  const bare = { ...state, project: none(state.project, 'release', 'needsYou'), computer: null, testPlaces: null, done: none(state.done, 'today'),
    tasks: state.tasks.map((t) => ({ ...none(t, 'stage', 'priority', 'holder', 'agent', 'since'), stopped: false })),
    landing: none(state.landing, 'step', 'stepName', 'tests', 'share', 'minutesLeft'),
    agents: state.agents.map((a) => none(a, ...run, 'stopped')), others: state.others.map((o) => none(o, 'release', 'needsYou', 'done')),
    stations: state.stations.map((s) => ({ ...s, count: null })) };
  const onTasks = { ...bare, agents: bare.agents.map((a, i) => ({ ...a, task: state.agents[i].task })) };
  for (const [, tall] of SHAPES) for (const now of [bare, onTasks]) {
    const scene = new Scene(city, { state: now, flows, finished }, { tall }), said = []; const { letters } = scene.live.kit, { set } = letters;
    letters.set = (key, text, ...more) => { said.push(String(text)); return set.call(letters, key, text, ...more); };
    scene.run(0.5); agrees(scene, { state: now, flows, finished }, 'nothing known'); assert.ok(!scene.live.sights.ship.visible, 'no airship without a version');
    const words = [...said, ...[...scene.things().values()].flatMap((t) => (t.words ? [t.words.head, t.words.text] : []))].join('\n');
    assert.doesNotMatch(words, /null|undefined|NaN/); assert.match(scene.things().get('extra:power').words.text, /not recorded/);
    assert.equal(scene.live.bridge.front, 0.5, 'the convoy waits in the middle'); scene.end();
  }
});
test('a last hour that nobody wrote down as a whole does not look like a calm one', () => {
  const { usual } = moments, since = usual.state.time - HOUR / 4, scene = new Scene(city, usual), { dash } = scene.live.traffic; assert.equal(dash.value, 0);
  scene.show(usual, { since }); agrees(scene, usual, 'counted for a quarter of an hour', since); assert.equal(dash.value, 1);
  assert.match(scene.things().get('extra:roads').words.head, /from \d\d:\d\d/);
  const none = { ...usual, flows: [] }; scene.show(none); agrees(scene, none, 'a calm hour'); assert.equal(dash.value, 0);
  scene.show(usual); assert.equal(dash.value, 0); scene.end();
});
for (const [name, tall] of SHAPES) test(`the red pillar over a failed landing stands, however much was moved in the hour (${name})`, () => {
  const { failed } = moments, flows = failed.flows.slice(0, 4).map((f) => ({ ...f, count: 50, strength: 1.5 })),
    scene = new Scene(city, { ...failed, flows }, { tall }), { lights, ink } = scene.live.kit, { beam } = lights, { max } = lights.beams;
  const pillars = []; let asked = 0;
  lights.beam = (a, b, wideA, wideB, colour, ...more) => {
    const before = lights.beams.n; beam.call(lights, a, b, wideA, wideB, colour, ...more); asked++;
    if (wideA === 1 && colour === ink.red) pillars.push(lights.beams.n > before);
  };
  assert.equal(flows.reduce((n, f) => n + f.count, 0), 200); scene.run(0.05);
  assert.ok(asked > max, `${asked} lines of light are more than one picture holds`);
  assert.deepEqual(pillars, [true], 'the pillar is among the lines that are drawn'); scene.end();
});
test('a way that nobody expected is shown and goes again', () => {
  const { usual } = moments, scene = new Scene(city, usual);
  const odd = { ...usual.flows[0], id: 'way:landing>ready', from: 'landing', to: 'ready', back: true, count: 2 };
  const now = { ...usual, flows: [...usual.flows, odd] }; scene.show(now); agrees(scene, now, 'one more way'); scene.show(usual);
  assert.ok(!scene.things().has('way:landing>ready')); scene.end();
});
test('nothing moves for somebody who wants no motion', () => {
  for (const [name, tall] of SHAPES) for (const key of ['busy', 'failed', 'quiet']) {
    const scene = new Scene(city, moments[key], { tall, still: true }), before = scene.things();
    for (let i = 0; i < 10; i++) { scene.run(0.5); assert.deepEqual(scene.things(), before, `${key} (${name})`); } scene.end();
  }
});
test('looking at a day or at one task lights exactly that work', () => {
  const { quiet } = moments, scene = new Scene(city, quiet), { live } = scene, { lamps } = live.skyline;
  const lit = () => { scene.run(2); return [...lamps.attribute.array].flatMap((on, i) => (on && lamps.uniforms.uLit.value > 0.9 ? [i + 1] : [])); };
  const houses = (numbers) => new Set(numbers.map((n) => live.skyline.city.houses.findIndex((h) => n > h.from && n <= h.from + h.count)));
  for (const d of live.finishedWork.days.slice(-3)) {
    live.finished(d.items.map((f) => f.id)); const now = lit(); assert.deepEqual(now, d.items.map((f) => f.n), d.id);
    assert.equal(houses(now).size, 1, `${d.id} is one tower`);
  }
  const one = live.finishedWork.list[7]; live.finished([one.id]); assert.deepEqual(lit(), [one.n]);
  live.finished(null); assert.deepEqual(lit(), []); scene.end();
});
test('with more open tasks than it draws a sign says how many are not drawn, and with fewer there is none', () => saysWhatItLeavesOut(city, { most: 900 }));
