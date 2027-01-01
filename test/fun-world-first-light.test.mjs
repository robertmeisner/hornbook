// DH-2902: the world First Light of Fun mode, played without a browser: a stand-in takes the place of the graphics card, and what is judged is what the
// world names, where it puts it and what it counts. What only a picture shows is judged by test/fun-world-first-light-drawn.test.mjs and by eye.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import test from 'node:test';
import { crowded, saysWhatItLeavesOut, waiting } from './fun-world-crowd.mjs';
import { actOf, finishedWork, pageOf, Scene } from './fun-world-scene.mjs';
import { worldFacts, worldMoments } from '../src/ui-assets/fun/world-facts.mjs';

const SHARED = '../components/fun-worlds/', HOME = `${SHARED}worlds/first-light/`;
const there = existsSync(new URL(`${HOME}index.js`, import.meta.url));
/** Without the world every case says so at once, and none of them ends in a fault of the import. */
const part = (name) => { assert.ok(there, 'the world First Light is there: components/fun-worlds/worlds/first-light/index.js'); return import(`${HOME}${name}.js`); };
const { day, moments } = await import(`${SHARED}sample.js`), { labelWords } = await import(`${SHARED}stage/label-words.js`);

const SHAPES = [['wide', false], ['phone', true]];
/** The world on the stage. tell(sample): jump there; with moments it is told as a story. run(seconds, step): pictures, `each` after every one. */
async function play({ tall = false, still = false, look = 'dark', finished }) {
  const act = actOf({ id: 'first-light', name: 'First Light', ...(await part('index')).default }, finished, { tall, look, still }); let work = 0;
  return { act, live: act.live,
    tell({ state, flows, since = null }, told = [], fast = false) {
      work = state.work; act.tell({ state, flows, since, moments: told.map((m) => ({ ...m, nth: 1 })), fast, instant: !told.length }); },
    run(seconds, { step = 0.1, pace = 1, each = () => {} } = {}) { for (let i = 0; i < seconds / step; i++) { act.frame(step, { px: 1300, work, pace }); each(); } } };
}
/** Plays `use` once in every shape of page with one book of finished work, and takes the world down. */
async function onBoth(finished, use, more = {}) {
  for (const [name, tall] of SHAPES) { const p = await play({ tall, finished, ...more }); try { use(p, name); } finally { p.act.dispose(); } }
}
const bakery = Object.entries(moments).filter(([key]) => key !== 'begun'), book = (sample) => finishedWork(sample.finished);
const names = (list) => list.map((x) => x.id), sorted = (list) => [...list].sort();
const placeOf = (t) => t.at ?? t.along[t.along.length >> 1], far = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);

/** The names a world must give for these facts, and beside them the ones it may give. */
function wanted({ state, flows }) {
  const must = [...names(state.stations).filter((id) => id !== 'station:landing' || !state.landing), ...names(state.tasks), ...names(state.agents),
    ...(state.landing ? ['landing'] : []), ...(state.project.needsYou ? ['needs'] : []), ...state.others.map((p) => `project:${p.key}`), ...names(flows)];
  return { must, may: ['station:landing', `version:${state.project.release}`] };
}
function namesWhatIsThere(live, sample, when) {
  const things = live.things(), ids = names(things), { must, may } = wanted(sample), told = new Set(ids), seen = things.filter((t) => !t.hidden);
  assert.equal(told.size, ids.length, `${when}: each name once`); assert.deepEqual(must.filter((id) => !told.has(id)), [], `${when}: all that is there has its name`);
  assert.deepEqual(ids.filter((id) => !must.includes(id) && !may.includes(id) && !/^(?:way|extra):/.test(id)), [], `${when}: nothing is named that is not there`);
  for (const t of things) assert.ok([placeOf(t).x, placeOf(t).y, placeOf(t).z, t.size].every(Number.isFinite) && t.size > 0, `${when}: ${t.id} has a place`);
  assert.deepEqual(sample.flows.filter((f) => !seen.some((t) => t.id === f.id)), [], `${when}: a way that was taken can be found`);
  const moving = live.streams.names.filter((name, i) => live.streams.goal[i].count > 0).map((name) => `way:${name}`);
  assert.deepEqual(sorted(moving), sorted(names(sample.flows)), `${when}: the ways of the last hour, and no other`);
}
function showsFinished(live, { state }, when) {
  const at = live.finishedAt(), n = state.done.listed; if (!n) return;
  const spots = Array.from({ length: n }, (_, i) => [...at.places.slice(i * 3, i * 3 + 3)].join());
  assert.equal(at.count, n, when); assert.ok(at.places.slice(0, n * 3).every(Number.isFinite), when); assert.equal(new Set(spots).size, n, `${when}: a place of its own`);
}
function showsTests(live, { state: { landing } }, when) {
  if (!landing) return; const { files, passed, failed, known } = live.heart.shown, red = live.heart.ring.geometry.attributes.aBad.array.filter((x) => x > 0).length;
  assert.equal(red, landing.failed.length, `${when}: a red blade for each failed test`); assert.equal(new Set(failed).size, landing.failed.length, when);
  if (landing.tests) assert.deepEqual([files, live.heart.ring.geometry.instanceCount, passed, known], [landing.tests.total, landing.tests.total, landing.tests.done, true], when);
  else if (landing.share === null) assert.deepEqual([passed, known], [0, false], `${when}: nothing counts as passed when nobody knows it`);
}

// ----- what it names -----
test('every sample moment has all its names and no other, a place for each finished task and a blade for each test file', async () => {
  await onBoth(book(moments.quiet), (p, shape) => {
    for (const [key, sample] of bakery) { p.tell(sample); p.run(1); for (const look of [namesWhatIsThere, showsFinished, showsTests]) look(p.live, sample, `${shape}, ${key}`); }
  });
  await onBoth(book(moments.begun), (p, shape) => { p.tell(moments.begun); p.run(1); namesWhatIsThere(p.live, moments.begun, `${shape}, begun`); });
});

test('every step of the sample day has all its names and no other while it is told as a story', async () => {
  await onBoth(book(day.at(-1)), (p, shape) => day.forEach((step, i) => {
    p.tell(step, i ? step.moments : []); p.run(0.5);
    for (const look of [namesWhatIsThere, showsFinished, showsTests]) look(p.live, step, `${shape}, step ${i}`);
  }));
});

test('a way that nobody expected is there, too, and only as long as somebody took it', async () => {
  const flow = { id: 'way:accept>build', from: 'accept', to: 'build', back: true, count: 2, strength: 0.3, tasks: ['BK-1', 'BK-2'], last: moments.usual.state.at };
  await onBoth(book(moments.usual), ({ live, tell, run }, shape) => {
    const odd = { ...moments.usual, flows: [...moments.usual.flows, flow] }; tell(odd); run(0.5); namesWhatIsThere(live, odd, shape);
    tell(moments.usual); run(0.5); assert.ok(!live.things().some((t) => t.id === flow.id && !t.hidden), 'gone with the hour');
  });
});

test('many failed tests are as many red blades, and none of them takes the place of another', async () => {
  const { state } = moments.failed, failed = Array.from({ length: 23 }, (_, i) => `loaf-${i}.test`), tests = { ...state.landing.tests, failed };
  const sample = { ...moments.failed, state: { ...state, landing: { ...state.landing, failed, tests } } };
  await onBoth(book(sample), ({ live, tell, run }, shape) => { tell(sample); run(1); showsTests(live, sample, shape); });
});

test('the hour before the records began is told, and nothing is told when all of the hour is on record', async () => {
  await onBoth(book(moments.usual), ({ live, tell, run }) => {
    const said = () => live.things().find((t) => t.id === 'extra:since'); tell(moments.quiet); run(0.2); assert.equal(said(), undefined);
    tell({ ...moments.quiet, since: moments.quiet.state.time - 600000 }); run(0.2); assert.match(said().words.text, /not known/);
    assert.match(said().words.head, /10 minutes/);
  });
});

test('a landing that failed leaves the way of light in its own colours, for nothing failed there', async () => {
  for (const look of ['dark', 'light']) await onBoth(book(moments.failed), ({ live, tell, run }, shape) => {
    tell(moments.failed); run(1); const { lights, ink } = live.river.kit, { beam } = lights, seen = []; assert.ok(live.heart.fail > 0.9);
    lights.beam = (...args) => seen.push(args[4]); live.river.frame(0.1, {}); lights.beam = beam;
    assert.ok(seen.length > 6 && !seen.includes(ink.red), `${shape}, ${look}`);
  }, { look });
});

// ----- reduced motion, and finished work that is lit -----
test('the label of what waits for the person has every one of its gems as something to keep off, and each of them answers a pointer', async () => {
  const { Spots } = await import(`${SHARED}stage/spots.js`);
  for (const n of [1, 3, 5]) { const sample = waiting(moments.usual, n); await onBoth(book(sample), (p, shape) => {
    p.tell(sample); const rests = () => { const { anchor: { x, y, z } } = p.live.things().find((t) => t.id === 'needs'); return [x, y, z]; }, from = rests();
    p.run(2); assert.deepEqual(rests(), from, `${shape}, ${n}: its label rests while the gems sway`); p.act.camera.position.set(0, 0, 90); p.act.camera.updateMatrixWorld();
    const spots = new Spots(), [w, h] = shape === 'phone' ? [390, 844] : [1440, 900];
    spots.read({ act: p.act, book: book(sample), w, h, names: new Set() }); const others = spots.obstacles().filter(([, , , id]) => id !== 'needs');
    const gems = p.live.waits.holds().map(([x, y, z]) => spots.project(x, y, z, {})); assert.equal(gems.length, n, shape);
    for (const g of gems) {
      assert.ok(others.some(([x, y, r]) => Math.hypot(x - g.x, y - g.y) < 1 && r > 3), `${shape}: a gem that its own label may cover`);
      for (const [touch, reach] of [[false, 9], [true, 26]]) assert.equal(spots.under(g.x, g.y, { reach, most: 1, touch })[0]?.id, 'needs', `${shape}, ${n}: ${touch ? 'a finger' : 'the mouse'} finds it`);
    }
  }); }
});
// What the panel's page lays over the picture, measured there at both widths: its buttons, the sentence and the time line.
const WALLS = {
  wide: [[40, 17, 212, 45], [236, 16, 319, 46], [1189, 17, 1400, 45], [40, 58, 440, 124], [960, 58, 1400, 94], [0, 789, 1440, 900]],
  phone: [[18, 17, 190, 45], [214, 16, 297, 46], [161, 54, 372, 81], [8, 611, 382, 671], [8, 679, 382, 715], [0, 723, 390, 844]],
};
test('on the page of the panel the finished count has its place in the free part of the picture', async () => {
  const def = { id: 'first-light', name: 'First Light', ...(await part('index')).default };
  for (const [shape, tall] of SHAPES) for (const [name, sample] of bakery) {
    const scene = new Scene(def, sample, { tall, still: true }), walls = WALLS[shape].map(([l, t, r, b]) => [l - 6, t - 6, r + 6, b + 6]);   // the stage keeps labels 6 off
    const done = scene.things().get('station:done'), { x, y } = scene.look(null, walls).spot(done.anchor ?? done.at), [l, t, r, b] = scene.free, says = `${shape}, ${name}: ${x}, ${y}`;
    assert.ok(x > l + 30 && x < r - 30 && y > t + 40 && y < b, `${says}: with room for the words over it`);
    for (const [left, top, right, bottom] of walls) assert.ok(x < left || x > right || y - 40 > bottom || y < top, `${says}: not under a part of the page`);
    scene.end();
  }
});
test('up to five things that wait stand whole inside the first picture, clear of what the page lays over it', async () => {
  const def = { id: 'first-light', name: 'First Light', ...(await part('index')).default };
  for (const [shape, tall] of SHAPES) for (const n of [1, 2, 3, 4, 5]) {
    const scene = new Scene(def, waiting(moments.usual, n), { tall, still: true }), gems = scene.live.waits.holds(); scene.look(null, WALLS[shape]); assert.equal(gems.length, n);
    const [l, t, r, b] = scene.free;
    gems.forEach(([x, y, z, size], i) => { const s = scene.spot({ x, y, z }), far = size * s.unit, says = `${shape}, gem ${i + 1} of ${n}: ${s.x}, ${s.y} and ${far} around it, free is ${scene.free}`;
      assert.ok(s.x - far >= l && s.x + far <= r && s.y - far >= t && s.y + far <= b, says); });
    scene.end();
  }
});
test('in reduced motion every place stays the same over ten pictures', async () => {
  await onBoth(book(moments.quiet), ({ live, tell, run }, shape) => {
    for (const [key, sample] of bakery) {
      tell(sample); run(0.3); const where = () => live.things().flatMap((t) => (t.along ?? [t.at]).concat(t.anchor ?? []).map((p) => [t.id, p.x, p.y, p.z].join()));
      const first = where(), stars = [...live.finishedAt().places];
      run(1, { each: () => { assert.deepEqual(where(), first, `${shape}, ${key}`); } }); assert.deepEqual([...live.finishedAt().places], stars);
    }
  }, { still: true });
});

test('in reduced motion the ring stays where it is when a landing begins, goes on, ends or is given up, and only its light fades', async () => {
  const over = { ...moments.usual, state: { ...moments.usual.state, landing: null } }, told = (kind) => [{ kind, target: 'landing', tasks: [], time: over.state.time }];
  const MOVES = ['uShake', 'uThrow', 'uSpread', 'uSwing', 'uFeast'];
  await onBoth(book(moments.usual), ({ live, tell, run }, shape) => {
    const u = live.heart.uniforms, seen = (key) => MOVES.map((k) => u[k].value).join() + (key ? '' : `|${u.uDone.value}`); tell(over); run(0.2); const rest = seen(1);
    for (const [kind, sample, light] of [['landing', moments.usual, 'uOpen'], ['landed', over, 'uFlash'], ['landing', moments.usual, 'uOpen'],
      ['landing-step', moments.usual, 'uOpen'], ['dropped', over, 'uDrop']]) {
      tell(sample, told(kind)); run(0.1); assert.ok(u[light].value > 0, `${shape}, ${kind}: it is told by light`); const first = seen();
      run(2, { each: () => { assert.equal(seen(1), rest, `${shape}, ${kind}`); assert.equal(seen(), first, `${shape}, ${kind}: the front edge is there at once`); } });
    }
    run(3); assert.equal(u.uDrop.value, 0, 'and the light is gone again');
  }, { still: true });
});

test('a day or one task that is lit marks exactly these finished tasks', async () => {
  const finished = book(moments.busy);
  await onBoth(finished, ({ live, tell, run }) => {
    tell(moments.busy); run(0.2); const lit = () => [...live.arm.lamps.attribute.array].flatMap((on, i) => (on ? [finished.list[i]?.id ?? i] : []));
    for (const ids of [names(finished.days.at(-1).items), [finished.list[7].id]]) { live.finished(ids); run(1); assert.deepEqual(lit(), ids);
      assert.ok(live.arm.lamps.uniforms.uLit.value > 0.9); }
    live.finished(null); run(3); assert.ok(live.arm.lamps.uniforms.uLit.value < 0.01, 'and none afterwards');
  });
});

test('another project that is landing opens its prism, and all that its light is worked out from is a number', async () => {
  const { state } = moments.usual, sample = { ...moments.usual, state: { ...state, others: state.others.map((p) => ({ ...p, landing: true })) } };
  await onBoth(book(sample), ({ live, tell, run }, shape) => {
    tell(moments.usual); run(1); tell(sample); run(3); assert.equal([...live.others.all()].length, state.others.length);
    for (const { heart: { uniforms: u } } of live.others.all()) {
      for (const [k, { value }] of Object.entries(u)) if (typeof value === 'number') assert.ok(Number.isFinite(value), `${shape}: ${k} is ${value}`);
      assert.ok(u.uOpen.value > 0.9 && u.uShare.value === 1, `${shape}: its fan of light is whole, for how far it is nobody told`);
    }
  });
});

// ----- facts that nobody knows -----
/** The sample moment with all that STATE.md allows to be unknown. */
function unknown({ state, flows, finished }) {
  const none = (o, keys) => ({ ...o, ...Object.fromEntries(keys.split(' ').map((k) => [k, null])) });
  return { flows, finished: finished.map((f) => none(f, 'priority at')), state: { ...none(state, 'computer testPlaces'), project: none(state.project, 'release needsYou'),
    tasks: state.tasks.map((t) => none(t, 'stage priority holder agent since')), landing: none(state.landing, 'step stepName tests share minutesLeft'),
    agents: state.agents.map((a) => none(a, 'task step stepName minutes stepMinutes quietMinutes life model effort stopped')),
    stations: state.stations.map((s) => ({ ...s, count: null, known: false })), done: { ...state.done, today: null },
    others: state.others.map((o) => none(o, 'release needsYou done')) } };
}
test('with every fact unknown that can be unknown it draws, says no guess and counts no test file as passed', async () => {
  const sample = unknown(moments.busy);
  await onBoth(book(sample), ({ live, tell, run }, shape) => {
    tell(sample); run(2); namesWhatIsThere(live, sample, shape); showsFinished(live, sample, shape); showsTests(live, sample, shape);
    assert.ok(!live.things().some((t) => t.id === 'needs' || t.id.startsWith('version:')), 'what may wait or be out is not made up');
    for (const t of live.things()) {
      const words = t.words ?? labelWords(t.id, { state: sample.state, flows: sample.flows, finished: book(sample) }, shape === 'phone');
      assert.doesNotMatch(`${words?.head} ${words?.text ?? ''}`, /null|undefined|NaN|% |passed|minutes? left/, `${shape}, ${t.id}`);
    }
    // whose last sign of life nobody knows is neither lively nor silent
    assert.deepEqual([...live.crew.birds.all.values()].map((a) => a.known), sample.state.agents.map(() => false));
    for (const o of live.others.all()) assert.equal(o.arm.shown, 0, 'no star for finished work that nobody counted');
  });
});

// ----- places -----
const apart = (list) => { let least = Infinity;
  list.forEach((p, i) => list.slice(i + 1).forEach((q) => { least = Math.min(least, Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2])); })); return least; };
/** The same moment with twice as much work: every task, agent and other project once more. */
function twice(sample) {
  const { state } = sample, again = (list, more) => [...list, ...list.map((x) => ({ ...x, id: `${x.id}b`, ...more(x) }))], key = (k) => (k ? `${k}b` : k);
  return { ...sample, state: { ...state, tasks: again(state.tasks, (t) => ({ key: key(t.key), agent: key(t.agent) })),
    agents: again(state.agents, (a) => ({ run: key(a.run), task: key(a.task) })), others: again(state.others, (p) => ({ key: key(p.key) })) } };
}
// How near two things may come, from the middle of one to the middle of the other. Gems: never less than what both measure, in a pile and in the glass
// of the prism, too; a thing is as large as its gem and 0.2 of reach. Birds: 1.4, for a body measures 0.7 from its middle to the beak that is drawn
// thickest; their wings, 1.6 long and thin, may cross. Other projects: 20, for the ring of a landing there measures 9.8.
const AIR = 0.2, LEAST_BIRDS = 1.4, LEAST_PROJECTS = 20;
test('in a busy hour and with twice as much work every agent, open task and other project keeps a place of its own', async () => {
  for (const [much, sample] of [['busy', moments.busy], ['twice as much', twice(moments.busy)], ['failed, twice', twice(moments.failed)]]) {
    await onBoth(book(sample), ({ live, tell, run }, shape) => {
      tell(sample); run(6); const least = { task: Infinity, agent: Infinity, project: Infinity };
      run(60, { step: 0.25, each: () => {
        const things = live.things();
        for (const kind of Object.keys(least)) {
          const all = things.filter((t) => t.id.startsWith(`${kind}:`));
          all.forEach((a, i) => { for (const b of all.slice(i + 1)) {
            least[kind] = Math.min(least[kind], far(a.at, b.at) - (kind === 'task' ? a.size + b.size - 2 * AIR : 0)); } });
        }
      } });
      assert.ok(least.task >= -0.001, `${shape}, ${much}: two gems stand ${-least.task} in each other`);
      assert.ok(least.agent >= LEAST_BIRDS, `${shape}, ${much}: two agents come as near as ${least.agent}`);
      assert.ok(least.project >= LEAST_PROJECTS, `${shape}, ${much}: two projects stand ${least.project} apart`);
    });
  }
});

test('of twelve other projects one leaves and a new one comes: the others keep their places, and no two share one', async () => {
  const other = (i) => ({ ...moments.busy.state.others[0], key: `p${i}`, name: `Project ${i}` });
  const told = (numbers) => ({ ...moments.busy, state: { ...moments.busy.state, others: numbers.map(other) } }), twelve = Array.from({ length: 12 }, (_, i) => i);
  await onBoth(book(moments.busy), ({ live, tell, run }, shape) => {
    const spots = () => new Map(live.things().filter((t) => t.id.startsWith('project:')).map((t) => [t.id, [t.at.x, t.at.y, t.at.z]]));
    tell(told(twelve)); run(1); const before = spots(), later = [...twelve.filter((i) => i !== 4), 12]; assert.equal(before.size, 12);
    tell(told(later)); run(1); const after = spots(); namesWhatIsThere(live, told(later), shape);
    assert.deepEqual(sorted(after.keys()), sorted(later.map((i) => `project:p${i}`)), 'the one that left is gone');
    for (const [id, at] of after) if (before.has(id)) assert.deepEqual(at, before.get(id), `${shape}: ${id} keeps its place`);
    for (const all of [before, after]) assert.ok(apart([...all.values()]) >= LEAST_PROJECTS, `${shape}: ${apart([...all.values()])}`);
    tell(told([...later, 20, 21, 22])); run(1); const rest = live.things().find((t) => t.id === 'extra:others');
    assert.equal(spots().size, 12); assert.match(`${rest.words.head} ${rest.words.text}`, /\b3\b/, 'the rest stand together and say how many they are');
    assert.ok(apart([...spots().values(), [rest.at.x, rest.at.y, rest.at.z]]) >= LEAST_PROJECTS);
    const wish = told([...later, 20, 21, 22]); wish.state.others.slice(-3).forEach((p, i) => Object.assign(p, { failed: 0, stopped: i === 0 ? 1 : 0, needsYou: i })); tell(wish);
    assert.deepEqual([rest.words.head, rest.words.text, rest.words.tone], ['3 more projects', '1 agent stopped, 3 for you', 'bad'], `${shape}: and why they need a look`);
  });
});

// ----- the numbers behind the places -----
const placed = (at, cells, way) => at.seats(cells).seats.map((s) => at.onLens(s, 0, at.lightOf(way), [0, 0, 0]));
test('gems on a lens never stand in each other, few or many', async () => {
  const at = await part('places');
  for (const way of [false, true]) {
    assert.ok(apart(placed(at, [2.2, 3.3, 2.2, 2.2, 3.3], way)) > 2); assert.ok(apart(placed(at, Array(12).fill(3.3), way)) > 3);
    assert.ok(apart(placed(at, Array(130).fill(1.06), way)) > 0.8);
  }
});
test('a pile grows with its number, and an empty lens keeps its size', async () => {
  const { seats } = await part('places'), reach = (n) => seats(Array(n).fill(1.06)).reach;
  assert.ok(reach(20) < reach(60) && reach(60) < reach(130) && reach(130) < 8); assert.equal(seats([]).rim, seats([2.2]).rim);
});
test('a long pile of ready tasks and a wide ring of builds leave a gap between them', async () => {
  const { lensAt, lightOf, onLens, seats } = await part('places'), light = lightOf(false);
  const pile = seats(Array(100).fill(1.06)).seats.map((s) => onLens(s, 0, light, lensAt('ready', light)));
  const ring = seats(Array(11).fill(2.75)).seats.map((s) => onLens(s, 0, light, lensAt('build', light)));
  const least = Math.min(...pile.map((p) => Math.min(...ring.map((q) => apart([p, q]))))); assert.ok(least > 3, `${least}`);
});
test('the line of the landing runs round the whole ring and reaches the prism', async () => {
  const { RING, landingLine } = await part('places'), line = landingLine(), out = line.map(([x, y]) => Math.hypot(x, y)), side = (f) => line.some(f);
  assert.ok(out.filter((d) => d > RING.inner && d < RING.inner + RING.rows * RING.step).length >= 24); assert.ok(Math.min(...out) < 5);
  assert.ok(side(([x]) => x > 14) && side(([x]) => x < -14) && side(([, y]) => y > 14) && side(([, y]) => y < -14));
});
test('every way has a length, on a wide and on a tall page', async () => {
  const { WAYS, lightOf, wayPoints } = await part('places');
  for (const tall of [false, true]) for (const way of WAYS) {
    const p = wayPoints(...way.split('>'), lightOf(tall)); assert.ok(p.length > 1 && p.flat().every(Number.isFinite), way); assert.ok(apart(p) > 0.01, way);
  }
});
test('every finished task has a star of its own, the newest nearest to the prism', async () => {
  const { arm } = await part('places');
  const list = Array.from({ length: 300 }, (_, i) => ({ day: `2026-11-${String(1 + Math.floor(i / 30)).padStart(2, '0')}`, priority: 'medium' })), a = arm(list, 340);
  assert.equal(a.stars.length, 340); assert.equal(a.days.length, 11); assert.ok(a.stars.every((s) => s.at.every(Number.isFinite)));
  assert.ok(a.stars[339].s < a.stars[0].s); assert.equal(arm([], 0).stars.length, 0);
});
test('with more open tasks than it draws a sign says how many are not drawn, and with fewer there is none', async () => {
  const { default: light } = await part('index'); saysWhatItLeavesOut(light, { most: 420 });
  saysWhatItLeavesOut(light, { most: 415, asks: 5 });                // what waits for the person is drawn first and takes its places from the crowd
  saysWhatItLeavesOut(light, { station: 'landing', most: 12 });      // in the glass of the prism
});

// ----- what waits and what is chosen come before the crowd -----
/** The gems of the last picture as { x, y, z, size, tint }, and the glows as { x, y, z, col }. */
function drawnGems({ live }) {
  const { mesh, data } = live.crew.gems, m = mesh.instanceMatrix.array, t = data.aTint.array;
  return Array.from({ length: mesh.count }, (_, i) => ({ x: m[i * 16 + 12], y: m[i * 16 + 13], z: m[i * 16 + 14], size: Math.hypot(...m.slice(i * 16, i * 16 + 3)), tint: [...t.slice(i * 3, i * 3 + 3)] }));
}
const lightsOf = ({ geometry, data }, place, colour) => Array.from({ length: geometry.instanceCount }, (_, i) => { const p = data[place].array, c = data.aCol.array;
  return { x: p[i * 4], y: p[i * 4 + 1], z: p[i * 4 + 2], ours: Math.hypot(c[i * 4] - colour.r, c[i * 4 + 1] - colour.g, c[i * 4 + 2] - colour.b) < 0.01 }; });
test('with 450 open tasks everything that waits for the person, its light and the chosen task are drawn', async () => {
  for (const station of ['ready', 'idea']) for (const n of [1, 5]) { const sample = waiting(crowded(450, station), n); await onBoth(book(sample), (p, shape) => {
    const { act: { kit }, live, tell, run } = p, id = 'task:MANY-449'; tell(sample); kit.chosen = id; run(3); const when = `${shape}, ${station}, ${n} waiting`;
    const gems = drawnGems(p), { amber } = kit.ink, { at } = live.crew.tasks.get(id), all = gems.filter((g) => far({ x: g.tint[0], y: g.tint[1], z: g.tint[2] }, { x: amber.r, y: amber.g, z: amber.b }) < 0.01);
    assert.equal(all.length, n, `${when}: an amber gem for each`); assert.ok(gems.some((g) => far(g, at) < 0.01), `${when}: the chosen gem`);
    const seen = kit.seen(amber).clone(), glows = lightsOf(kit.lights.glows, 'aPos', seen), pillars = lightsOf(kit.lights.beams, 'aA', seen);
    for (const g of all) { assert.equal(glows.filter((l) => l.ours && far(l, g) < 0.01).length, 2, `${when}: its rings and its glow`);
      assert.ok(pillars.some((l) => l.ours && far(l, g) < 0.01), `${when}: its pillar`); }
    assert.ok(lightsOf(kit.lights.glows, 'aPos', seen).some((l) => far(l, at) < 0.01), `${when}: the light of the chosen gem`);
  }); }
});
test('the chosen task of a big pile is as large as one in work, also on its way, and every other gem keeps its place', async () => {
  const sample = crowded(370, 'ready'), id = 'task:MANY-200', next = structuredClone(sample); next.state.tasks.find((t) => t.id === id).station = 'build';
  await onBoth(book(sample), ({ act: { kit }, live, tell, run }, shape) => {
    tell(sample); run(2); const places = () => live.things().filter((t) => t.id.startsWith('task:') && t.id !== id).map(({ id: name, at: { x, y, z } }) => [name, { x, y, z }]), before = places();
    const of = () => { const { at } = live.crew.tasks.get(id); return drawnGems({ live }).find((g) => far(g, at) < 0.01).size; }, small = of(), { t } = kit;
    kit.chosen = id; run(3); assert.ok(of() >= 0.59 * 1.5, `${shape}: ${of()} beside ${small}`); assert.ok(of() >= small * 2, shape);
    kit.t = t - 2; tell(sample); run(2); const now = places(); assert.equal(now.length, before.length);
    now.forEach(([name, at], i) => assert.ok(name === before[i][0] && far(at, before[i][1]) < 0.001, `${shape}: ${name} keeps its place`));
    let least = Infinity; tell(next, [{ kind: 'move', target: id, task: id.slice(5), from: 'ready', to: 'build', time: next.state.time }]); run(4, { each: () => { least = Math.min(least, of()); } });
    assert.ok(least >= 0.59 * 1.5, `${shape}: on its way it is never smaller than ${least}`);
  });
});

test('the label of the chosen gem stands over it also on its way into the prism', async () => {
  const sample = crowded(20, 'waiting'), id = 'task:MANY-7', next = structuredClone(sample); next.state.tasks.find((t) => t.id === id).station = 'landing';
  next.state.landing = { ...moments.busy.state.landing, tasks: [id.slice(5)] };
  await onBoth(book(sample), ({ act: { kit }, live, tell, run }, shape) => {
    tell(sample); kit.chosen = id; run(3); let way = 0;
    tell(next, [{ kind: 'move', target: id, task: id.slice(5), from: 'waiting', to: 'landing', time: next.state.time }]);
    run(4, { each: () => {
      const gem = live.crew.tasks.get(id), things = live.things(), { at, anchor, side } = things.find((t) => t.id === id), body = things.find((t) => t.id === 'extra:chosen')?.body?.[0];
      if (!gem.trip) { assert.ok(!way || (!anchor && !body), `${shape}: in the prism it is a light like the others`); return; }
      way++; assert.ok(anchor && side === 'above' && anchor.y > at.y + 1, `${shape}: picture ${way} of the way has the label over the gem`);
      assert.ok(body && far({ x: body[0], y: body[1], z: body[2] }, at) < 0.001 && body[3] > 1, `${shape}: picture ${way} of the way has the body the label keeps off`);
    } });
    assert.ok(way > 5 && !live.crew.tasks.get(id).trip, `${shape}: ${way} pictures of the way, and it came there`);
  });
});

// ----- one short darkness for what waits -----
/** A new page: what was played last is forgotten. */
const forget = async () => (await import(`${HOME}veil.js`).catch(() => ({}))).forget?.();
const dark = ({ live }) => live.veil?.dark ?? 0, one = waiting(moments.usual, 1);
/** Plays on and says how dark it was at most and is now, for how long it was, the largest step between two pictures, and for how long other names stood back. */
function watch(p, seconds = 5, pace = 1) {
  let most = 0, last = 0, now = 0, step = 0, hushed = 0, was = dark(p);
  p.run(seconds, { step: 0.05, pace, each: () => { now += 0.05; const d = dark(p); most = Math.max(most, d); step = Math.max(step, Math.abs(d - was)); was = d; if (d > 0) last = now; if (p.live.quiet) hushed += 0.05; } });
  return { most, last, now: was, step, hushed };
}
const later = (sample, seconds, more = {}) => ({ ...sample, state: { ...sample.state, ...more, time: sample.state.time + seconds * 1000 } });
const alarm = (kind) => ({ ...one, state: { ...one.state, trouble: true, alarms: [{ kind, target: 'landing', words: 'It went wrong', task: null, title: null, action: null }, ...one.state.alarms] } });
const beside = (more) => ({ ...one, state: { ...one.state, trouble: true, others: one.state.others.map((o) => ({ ...o, ...more })) } });
const needs = (time) => [{ kind: 'needs', target: 'needs', count: 1, time }];
const NONE = [
  ['nothing waits', waiting(moments.usual, 0)], ['nobody knows whether something waits', { ...one, state: { ...one.state, project: { ...one.state.project, needsYou: null }, alarms: [] } }],
  ['a test failed', alarm('failed')], ['an agent stopped', alarm('stopped')], ['a test failed in another project', beside({ failed: 1 })], ['an agent stopped in another project', beside({ stopped: 1 })],
  ['a task is chosen', one, { before: (p) => { p.act.kit.chosen = one.state.tasks[0].id; } }], ['finished work is lit', one, { before: (p) => p.live.finished([`task:${one.finished[3].id}`]) }],
  ['it is the past', { ...one, state: { ...one.state, past: true } }], ['it is the replay', one, { pace: 2.6 }], ['the look is light', one, { look: 'light' }], ['motion is reduced', one, { still: true }],
];
test('the world gets dark once around what waits when it opens, only the names of what waits stay, and within about four seconds all is back', async () => {
  for (const n of [1, 5]) { const sample = waiting(moments.usual, n); for (const [shape, tall] of SHAPES) {
    await forget(); const p = await play({ tall, finished: book(sample) });
    try {
      p.tell(sample); const { most, last, now, step, hushed } = watch(p, 6), when = `${shape}, ${n} waiting`; assert.ok(most > 0.9, `${when}: as dark as ${most}`);
      assert.ok(last > 2 && last < 4.3 && now === 0, `${when}: over after ${last} seconds`); assert.ok(step < 0.2, `${when}: no jump, ${step}`);
      assert.ok(hushed > 2 && hushed < 4.3 && !p.live.quiet, `${when}: the other names stood back for ${hushed} seconds`);
    } finally { p.act.dispose(); }
  } }
});
for (const [why, sample, { before = () => {}, pace = 1, look = 'dark', still = false } = {}] of NONE) test(`it does not get dark when ${why}`, async () => {
  for (const [shape, tall] of SHAPES) {
    await forget(); const p = await play({ tall, look, still, finished: book(sample) });
    try { p.tell(sample); before(p); assert.equal(watch(p, 5, pace).most, 0, `${shape}: when the world opens`);
      const news = later(sample, 90); p.tell(news, needs(news.state.time)); assert.equal(watch(p, 5, pace).most, 0, `${shape}: when something new waits`); } finally { p.act.dispose(); }
  }
});
/** What the page itself tells a world of a project in which this waits, and of the mill beside it. */
const SHOP = { key: 'shop', name: 'Shop', release: null, stages: {}, tasks: [{ id: 'DH-7', title: 'Opening hours', stage: 'ACCEPTANCE', priority: null, holder: null }], runs: [], landing: null, lately: [], unknown: [] };
const ACCEPT = { task: 'DH-7', what: 'Accept result', action: 'Accept' }, ANSWER = { task: 'DH-2', what: 'Answer groom question', action: 'Answer' }, OPENED = Date.parse('2026-12-20T10:00:00.000Z');
const told = ({ waits = [ACCEPT], shop = {}, mill = {}, key = 'shop', past = false }, seconds = 0) => {
  const at = new Date(OPENED + seconds * 1000).toISOString(), projects = [{ ...SHOP, waiting: waits.length, waits, ...shop }, { ...SHOP, key: 'mill', name: 'Mill', waiting: 0, waits: [], ...mill }];
  return worldFacts({ now: { at, projects }, history: { projects: projects.map(({ key }) => ({ key, events: [], landing: null, unknown: [], tasks: {} })) }, finished: finishedWork([]), key, past });
};
const ended = (kind, seconds, more) => ({ lately: [{ kind, id: 'z', at: new Date(OPENED + seconds * 1000).toISOString(), ...more }] });
const failedRun = (seconds) => ended('run', seconds, { task: 'DH-3', workflow: 'hornbook-task', name: 'Build', verdict: 'failed', says: 'failed' });
const failedLanding = (seconds) => ended('landing', seconds, { tasks: ['DH-3'], outcome: 'failed' });
for (const [why, opens, news] of [['nothing failed', {}, {}], ['a run failed lately', { shop: failedRun(-60) }, { shop: failedRun(89) }], ['a run failed lately in another project', { mill: failedRun(-60) }, { mill: failedRun(89) }],
  ['a landing failed and is over', null, { shop: failedLanding(89) }]]) test(`by the page's own facts it ${why === 'nothing failed' ? 'gets' : 'does not get'} dark when ${why}`, async () => {
  const right = (most, when) => assert.ok(why === 'nothing failed' ? most > 0.9 : most === 0, `${when}: as dark as ${most}`);
  for (const [shape, tall] of SHAPES) for (const [when, first, next] of [['when the world opens', opens], ['together with something new that waits', { waits: [] }, { waits: [ACCEPT, ANSWER], ...news }]]) {
    if (!first) continue; await forget(); const p = await play({ tall, finished: finishedWork([]) }), was = told(first);
    try { p.tell(was); if (next) { p.run(1); const is = told(next, 90), happened = worldMoments(was, is); assert.ok(happened.some((m) => m.kind === 'needs'), 'the page tells that something new waits'); p.tell(is, happened); }
      right(watch(p).most, `${shape}, ${when}`); } finally { p.act.dispose(); }
  }
});
test('it gets dark again when something new waits, but not within a minute', async () => {
  await forget(); const p = await play({ finished: book(one) }), tell = (seconds, moments = []) => { const next = later(one, seconds); p.tell(next, moments.length ? needs(next.state.time) : []); return watch(p).most; };
  try {
    assert.ok(tell(0) > 0.9, 'when it opens'); assert.equal(tell(30, ['needs']), 0, 'half a minute later'); assert.equal(tell(70), 0, 'nothing new'); assert.ok(tell(75, ['needs']) > 0.9, 'after the minute');
    assert.equal(tell(120, ['needs']), 0, 'the minute counts from the last one');
  } finally { p.act.dispose(); }
  const back = await play({ finished: book(one) }), late = await play({ finished: book(one) });
  try { back.tell(later(one, 130)); assert.equal(watch(back).most, 0, 'who comes back to the world within the minute sees none'); back.act.dispose();
    late.tell(later(one, 200)); assert.ok(watch(late).most > 0.9, 'and later one'); } finally { late.act.dispose(); }
});
/** What is seen after the world got dark at its opening, one telling after the other and each a jump, for which the page tells no moments. anew: with a new
 * list of finished work, for which the stage makes the world anew. */
const APPROVE = { task: 'DH-7', what: 'Approve READY', action: 'Approve' }, BUILT = { tasks: [{ ...SHOP.tasks[0], stage: 'IMPLEMENTING' }] };
const BOTH = [ACCEPT, ANSWER], ALL = { key: null, mill: { waiting: 1, waits: [ACCEPT] } }, away = { ...ALL, mill: { waiting: null, waits: [] } }, lost = { ...ALL, mill: { ...away.mill, tasks: null } };
for (const [why, plays, opens, ...next] of [
  ['the same still waits after fifteen minutes', false, {}, [900, {}]], ['something new waits after fifteen minutes', true, {}, [900, { waits: BOTH }]],
  ['another thing took its place in fifteen minutes', true, {}, [900, { waits: [ANSWER] }]], ['one task asks for a second answer', true, { waits: [ANSWER] }, [900, { waits: [ANSWER, ANSWER] }]],
  ['the same task waits with another request after fifteen minutes', true, {}, [900, { waits: [APPROVE] }]],
  ['the page comes back to the same from a past in which its task stood at another station', false, {}, [90, { past: true, shop: BUILT }], [180, {}]], ['the page comes back from the past to something new', true, {}, [90, { past: true }], [180, { waits: BOTH }]],
  ['a new list of finished work comes with the same', false, {}, [90, {}, 'anew']], ['a new list of finished work comes with something new', true, {}, [90, { waits: BOTH }, 'anew']],
  ['a project is back with the same', false, ALL, [90, lost], [180, ALL]], ['a project is back with one more', true, ALL, [90, lost], [180, { ...ALL, mill: { waiting: 2, waits: BOTH } }]],
  ['a project whose tasks stayed known is back with the same', false, ALL, [90, away], [180, ALL]],
  ['a result that was sent back waits again', true, {}, [900, { waits: [], shop: BUILT }], [1800, {}]],
]) test(`after a jump it ${plays ? 'gets' : 'does not get'} dark when ${why}`, async () => {
  await forget(); let p = await play({ finished: finishedWork([]) }), most = 0;
  try {
    p.tell(told(opens)); assert.ok(watch(p).most > 0.9, 'when it opens');
    for (const [i, [seconds, facts, anew]] of next.entries()) {
      if (anew) { const was = p; p = await play({ finished: finishedWork([]) }); p.tell(told(facts, seconds)); was.act.dispose(); }
      p.tell(told(facts, seconds)); ({ most } = watch(p)); if (i < next.length - 1) assert.equal(most, 0, `in between, as dark as ${most}`);
    }
    assert.ok(plays ? most > 0.9 : most === 0, `as dark as ${most}`);
  } finally { p.act.dispose(); }
});
test('a number alone brings no second darkness, and a clock that goes back does not hold one up', async () => {
  const counts = (needsYou, seconds) => later(one, seconds, { project: { ...one.state.project, needsYou } });
  await forget(); const p = await play({ finished: book(one) }), tell = (n, seconds, moments) => { const next = counts(n, seconds); p.tell(next, moments && needs(next.state.time)); return watch(p).most; };
  try {
    assert.ok(tell(1, 0) > 0.9, 'when it opens'); assert.equal(tell(null, 90), 0, 'nobody knows'); assert.equal(tell(1, 180), 0, 'the same number again');
    assert.equal(tell(3, 270), 0, 'a project that was not read is back in the sum, and nothing new waits'); assert.ok(tell(3, 360, true) > 0.9, 'something new waits');
    assert.ok(tell(3, -3600, true) > 0.9, 'the clock went back by more than an hour, and something new waits');
  } finally { p.act.dispose(); }
});
test('a turned phone gets dark no second time, and a darkness under way goes on in it', async () => {
  await forget(); const first = await play({ finished: book(one) }); first.tell(one); watch(first);
  const turned = await play({ tall: true, finished: book(one) }); turned.tell(later(one, 600)); first.act.dispose(); assert.equal(watch(turned).most, 0, 'ten minutes later'); turned.act.dispose();
  await forget(); const begun = await play({ finished: book(one) }); begun.tell(one); begun.run(1); const was = dark(begun); assert.ok(was > 0.9, `under way, as dark as ${was}`);
  const on = await play({ tall: true, finished: book(one) }); on.tell(one); begun.act.dispose();
  try { on.run(0.05, { step: 0.05 }); assert.ok(Math.abs(dark(on) - was) < 0.2, `${dark(on)} after ${was}`); const { last, now } = watch(on); assert.ok(last < 3.2 && now === 0, `over after ${last} more seconds`); } finally { on.act.dispose(); }
});
test('a world that nobody saw has played nothing', async () => {
  await forget(); const unseen = await play({ finished: book(one) }); unseen.tell(one); unseen.act.dispose();
  const p = await play({ finished: book(one) }); try { p.tell(one); p.tell(one); assert.ok(watch(p).most > 0.9, 'so it plays now'); } finally { p.act.dispose(); }
});
test('a darkness under way ends softly and soon when something else counts more', async () => {
  for (const [why, stop] of [['a task is chosen', (p) => { p.act.kit.chosen = one.state.tasks[0].id; }], ['a test failed', (p) => p.tell(alarm('failed'), [{ kind: 'test-failed', target: 'landing', tone: 'bad', files: [], time: one.state.time }])],
    ['nothing waits any more', (p) => p.tell(waiting(moments.usual, 0))]]) {
    await forget(); const p = await play({ finished: book(one) });
    try { p.tell(one); p.run(1.2); const was = dark(p); assert.ok(was > 0.9, why); stop(p); const { most, last, now, step } = watch(p, 3);
      assert.ok(most <= was && last > 0.3 && last < 1.4 && now === 0 && step < 0.2, `${why}: it takes ${last} seconds, with no step over ${step}`); } finally { p.act.dispose(); }
  }
});
