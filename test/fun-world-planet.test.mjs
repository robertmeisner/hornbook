// The little winter planet without a browser: everything the facts name is on it, at every sample moment and in every step of the sample day, and nothing
// they do not hold; every finished task has a place of its own; the landing can always be found; and what only calculates keeps its promises.
// How it looks, and whether a pointer finds what calls for a person, is in test/fun-world-planet-drawn.test.mjs.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { after, describe, test } from 'node:test';
import './fixtures/fun-stage/three.mjs';
import { saysWhatItLeavesOut } from './fun-world-crowd.mjs';
import { day, moments } from '../components/fun-worlds/sample.js';
import { eye, fit } from '../components/fun-worlds/stage/camera-pose.js';
import { finishedWork } from '../components/fun-worlds/stage/finished.js';
import { labelWords } from '../components/fun-worlds/stage/label-words.js';
import { readAbout, sizeOfJpeg } from '../components/fun-worlds/tools/world-text.mjs';
import {
  BENCH, FLYING, GATE, MOST_LAMPS, NEEDS, PLAZAS, RAD, R, WAYS, apart, forest, ground, heap, isBack, lampsFor, placeOf, pointAt, trainAngle,
} from '../components/fun-worlds/worlds/planet/places.js';
import { Seats } from '../components/fun-worlds/worlds/planet/seats.js';
import { engineAt, houseAt } from '../components/fun-worlds/worlds/planet/stands.js';
import { trainHidden } from '../components/fun-worlds/worlds/planet/views.js';
import { leaves, weatherOf } from '../components/fun-worlds/worlds/planet/weather.js';

const FOLDER = new URL('../components/fun-worlds/worlds/planet/', import.meta.url);

// ----- the planet on a stage without a picture: a page that can only make a canvas, and a renderer that draws nothing -----
const quiet = (own) => new Proxy(own, { get: (t, k) => (k in t ? t[k] : () => undefined) });
const canvas = () => { const c = { width: 300, height: 150, style: {} }, pen = quiet({ canvas: c, measureText: (t) => ({ width: t.length * 12 }) });
  return Object.assign(c, { getContext: () => pen }); };
globalThis.document = { createElement: canvas };
const { Act } = await import('../components/fun-worlds/stage/act.js'), { default: planet } = await import(new URL('index.js', FOLDER).href);
const SAMPLES = Object.entries(moments), SHAPES = [['a wide page', false], ['a phone', true]], made = [];
after(() => { for (const act of made) act.dispose(); });

/** The planet with one project on it, seen from its first view. */
function onStage(finished, { tall = false, still = false } = {}) {
  const renderer = quiet({ shadowMap: {}, info: { memory: {}, render: {} }, renderLists: { dispose() {} } });
  const act = new Act({ ...planet, id: 'planet' }, renderer, { look: 'dark', still, tall, finished: finishedWork(finished) }); made.push(act);
  act.size({ w: tall ? 390 : 1440, h: tall ? 844 : 900, ratio: 1, quality: 1 });
  const ty = Math.tan(act.fov * RAD / 2), first = act.live.view(null);
  act.camera.position.fromArray(eye(fit(first, first.holds, { tx: ty * (tall ? 0.46 : 1.6), ty }, first.room)));
  return act;
}
/** Tells it a moment; `told` is what happened on the way there, and nothing for a jump. */
const tell = (act, { state, flows }, told = [], fast = false) => act.tell({ state, flows, since: null, moments: told, fast, instant: !told.length });
const run = (act, { state }, pictures = 4, pace = 1) => { for (let i = 0; i < pictures; i++) act.frame(0.05, { px: 1300, work: state.work, pace }); };
const at = (sample, shape) => { const act = onStage(sample.finished, shape); tell(act, sample); run(act, sample); return act; };
const idsOf = (act) => act.live.things().map((t) => t.id), far = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);

/** What must be named, and what may be named besides: a way that nobody took, and the surprises of the world. */
function compare(act, { state }, when) {
  const ids = idsOf(act), names = (list) => list.map((x) => x.id), stations = names(state.stations);
  const must = [
    // the train may speak for the station while a landing is under way
    ...stations.filter((id) => id !== 'station:landing' || !state.landing), ...names(state.tasks), ...names(state.agents),
    ...state.others.map((p) => `project:${p.key}`), ...(state.landing ? ['landing'] : []), ...(state.project.needsYou ? ['needs'] : []),
  ];
  assert.deepEqual(must.filter((id) => !ids.includes(id)), [], `${when}: left out`);
  assert.deepEqual(ids.filter((id) => !must.includes(id) && !stations.includes(id) && !/^(?:extra|way|version):/.test(id)), [], `${when}: made up`);
  assert.equal(new Set(ids).size, ids.length, `${when}: a name stands for one thing`);
}

describe('everything the facts name is on the planet, and nothing else', () => {
  for (const [name, tall] of SHAPES) {
    test(`at every sample moment on ${name}`, () => { for (const [key, sample] of SAMPLES) compare(at(sample, { tall }), sample, key); });

    test(`in every step of the sample day on ${name}, while it is watched and in the replay`, () => {
      for (const fast of [false, true]) {
        const act = onStage(moments.usual.finished, { tall }); tell(act, day[0]);
        day.forEach((step, i) => { tell(act, step, i ? step.moments : [], fast); run(act, step, 6, fast ? 2.6 : 1); compare(act, step, `step ${i}`); });
      }
    });
  }

  test('with more projects on this computer than the sky has chosen places for, each floats in a place of its own', () => {
    const { state } = moments.usual, others = Array.from({ length: 12 }, (_, i) => ({ ...state.others[i % state.others.length], key: `p${i}` }));
    for (const [name, tall] of SHAPES) {
      const sample = { ...moments.usual, state: { ...state, others } }, act = at(sample, { tall }); compare(act, sample, name);
      const spots = act.live.things().filter((t) => t.id.startsWith('project:')).map((t) => t.at);
      for (const [i, a] of spots.entries()) for (const b of spots.slice(i + 1)) assert.ok(far(a, b) > 2, `${name}: two projects float in one place`);
    }
  });

  test('the number of a way is said to be that of the last hour', () => {
    const { state, flows, finished } = moments.busy, ways = at(moments.busy).live.things().filter((t) => t.id.startsWith('way:'));
    for (const { id } of flows) assert.ok(ways.some((w) => w.id === id), `${id} has no road`);
    // the stage writes the label: a road that brought words of its own would hide it
    for (const way of ways) assert.deepEqual([way.words, labelWords(way.id, { state, flows, finished: finishedWork(finished) }).text], [undefined, 'in the last hour']);
  });
});

describe('the finished work', () => {
  test('gives each listed task a place of its own', () => {
    for (const [key, sample] of SAMPLES) {
      const { places, count } = at(sample).live.finishedAt(), own = new Set(); assert.equal(count, sample.state.done.listed, key);
      for (let i = 0; i < count; i++) own.add([0, 1, 2].map((k) => places[i * 3 + k].toFixed(3)).join());
      assert.equal(own.size, count, `${key}: two tasks share a place`); assert.ok(![...own].join().includes('NaN'), key);
    }
  });

  test('lights exactly the tasks of a day, or the one that is meant', () => {
    const act = at(moments.usual), { list, days } = act.book, lit = () => [...act.live.forest.lamps.attribute.array].flatMap((on, i) => (on ? [i] : []));
    const listed = days.filter((d) => d.day); assert.ok(listed.length > 1, 'the sample has several days');
    for (const { day: date, name } of listed) {
      act.live.finished(list.filter((t) => t.day === date).map((t) => t.id));
      assert.deepEqual(lit().map((i) => list[i]?.day), list.filter((t) => t.day === date).map(() => date), name);
      assert.ok(idsOf(act).includes(`day:${date}`), `the stripe of ${name} has its name`);
    }
    const one = list[3]; act.live.finished([one.id]); assert.deepEqual(lit().map((i) => list[i]?.id), [one.id]);
    const tree = act.live.tree ?? act.live.forest.tree; assert.equal(tree.geometry.attributes.aLit, act.live.forest.lamps.attribute, 'the trees read these lamps');
    act.live.finished(null); assert.equal(act.kit.marked('landing'), false); assert.ok(!idsOf(act).some((id) => id.startsWith('day:')), 'and nothing keeps the name');
  });
});

describe('the landing', () => {
  /** The usual moment with its train at a share of the way. */
  const landingAt = (share) => {
    const { state } = moments.usual, total = 240, done = Math.round(total * share);
    return { ...moments.usual, state: { ...state, landing: { ...state.landing, share: done / total, tests: { ...state.landing.tests, total, done } } } };
  };
  for (const [name, tall] of SHAPES) {
    test(`can be found wherever the train is on ${name}: at the train, or at the station house while the planet or the village hides it`, () => {
      const act = onStage(moments.usual.finished, { tall }), { live } = act, spoke = { train: 0, house: 0 };
      for (let i = 0; i <= 24; i++) {
        const sample = landingAt(i / 24), engine = engineAt(trainAngle(i / 24)); tell(act, sample); run(act, sample, 2);
        const thing = live.things().find((t) => t.id === 'landing'), away = trainHidden(act.camera.position, engine);
        assert.ok(!thing.hidden && !live.hides(thing.at) && !live.hides(thing.anchor), `${i} of 24: the landing is out of sight`);
        assert.ok(far(thing.at, away ? houseAt() : engine) < 0.01, `${i} of 24: it answers at the wrong place`);
        assert.ok(far(thing.at, thing.anchor) < 5.5, `${i} of 24: its name hangs ${far(thing.at, thing.anchor).toFixed(1)} away from it`); spoke[away ? 'house' : 'train']++;
      }
      assert.ok(spoke.train > 5 && spoke.house > 5, `the way leads through sight and behind the planet: ${JSON.stringify(spoke)}`);
    });
  }
});

describe('the train', () => {
  const { state } = moments.usual, TOTAL = 240;
  /** The usual moment with a landing that is so far; `null`: its numbers are not known. */
  const landing = (done, key = 'one') => ({ ...moments.usual, state: { ...state, landing: {
    ...state.landing, key, share: done === null ? null : done / TOTAL, tests: done === null ? null : { ...state.landing.tests, total: TOTAL, done } } } });
  const nothing = { ...moments.usual, state: { ...state, landing: null } }, ended = (kind) => [{ kind, target: 'landing', tasks: [] }];
  /** A hundred pictures a second. In each the engine may drive, but not leap; answers how many lamps are lit after the first one. */
  const watch = (act, sample, seconds, told, when) => {
    const { train } = act.live, last = train.at.clone(); let lit = null; tell(act, sample, told);
    for (let i = 0; i < seconds * 100; i++) {
      act.frame(0.01, { px: 1300, work: sample.state.work, pace: 1 }); lit ??= train.uniforms.uLit.value;
      assert.ok(far(train.at, last) < 1, `${when}, picture ${i}: the train leaps ${far(train.at, last).toFixed(1)}`); last.copy(train.at);
    }
    return lit;
  };
  const started = (sample) => { const act = onStage(moments.usual.finished); tell(act, sample); run(act, sample, 2); return act; }, on = [{ kind: 'landing', target: 'landing', nth: 1 }];

  for (const [kind, done] of [['landed', TOTAL], ['landed', 200], ['dropped', 144]]) {
    test(`drives on from where it is when a landing is ${kind} at ${done} of ${TOTAL} tests, and its lamps stay lit`, () => {
      const act = started(landing(done)); watch(act, landing(done), 20, on, 'on the way');
      assert.ok(watch(act, nothing, 6, ended(kind), kind) > done - 5, 'lamps of tests that passed went dark'); assert.equal(act.live.train.driving, false, 'it comes home');
    });
  }
  test('does not leap when the numbers of the tests come late or never, and lights no lamp without them', () => {
    const act = started(nothing); assert.equal(watch(act, landing(null), 40, on, 'without numbers'), 0);
    assert.ok(watch(act, landing(24), 6, on, 'the numbers come') <= 24, 'more lamps than tests that passed'); watch(act, landing(null), 6, on, 'the numbers go');
    assert.equal(watch(act, nothing, 6, ended('dropped'), 'it ends without numbers'), 0);
  });
  test('does not leap when the next landing begins before it is home', () => {
    for (const kind of ['landed', 'dropped']) {
      const act = started(landing(180)); watch(act, nothing, 0.5, ended(kind), kind); assert.ok(act.live.train.driving);
      assert.equal(watch(act, landing(0, 'two'), 6, on, `the next one after ${kind}`), 0);
    }
  });
});

describe('the name of the robot somebody chose', () => {
  test('hangs before its feet from near, where it cannot lie on the face, and stays with the robot from afar', () => {
    const act = onStage(moments.failed.finished), { live, camera } = act, { id } = moments.failed.state.agents.find((a) => a.stopped); tell(act, moments.failed);
    const nameOf = () => { run(act, moments.failed, 2); return live.things().find((t) => t.id === id); };
    act.kit.chosen = id; assert.equal(nameOf().anchor, undefined, 'from afar');
    camera.position.setLength(15); const { anchor, at: robot } = nameOf(); assert.ok(placeOf(anchor).p > placeOf(robot).p + 2, 'in front of it');
    assert.ok(placeOf(anchor).h < 0.2, 'on the ground'); act.kit.chosen = null; assert.equal(nameOf().anchor, undefined, 'and not when nobody chose it');
  });
});

describe('with reduced motion', () => {
  test('everything keeps its place over ten pictures, while the same facts are named', () => {
    for (const [key, sample] of SAMPLES) {
      const act = at(sample, { still: true }), places = () => JSON.stringify(act.live.things().map(({ id, at: p, along }) => [id, p ?? along]));
      run(act, sample, 40); const before = places(); assert.deepEqual(idsOf(act).sort(), idsOf(at(sample)).sort(), key);
      for (let i = 0; i < 10; i++) { run(act, sample, 1); assert.equal(places(), before, `${key}: something travels`); }
    }
  });
});

test('the world says who it is: a name, a sentence and a small picture for the choice', () => {
  const said = new URL('world.json', FOLDER), { name, about, wrong } = readAbout(fs.existsSync(said) ? fs.readFileSync(said) : null);
  assert.deepEqual(wrong, [], 'Fun mode offers the world'); assert.equal(name, 'Little winter planet'); assert.match(about, /^[A-Z].{20,89}\.$/);
  const thumb = fs.readFileSync(new URL('thumb.jpg', FOLDER)); assert.deepEqual(sizeOfJpeg(thumb), [320, 200]);
  assert.ok(thumb.length <= 25 * 1024, `the small picture has ${thumb.length} bytes`);
});

// ----- what only calculates -----
describe('the ground of the planet', () => {
  test('groups of agents on one place do not stand inside each other', () => {
    for (const n of [1, 3, 5, 9, 14, 20]) for (const wider of [false, true]) {
      const spots = ground(PLAZAS.build, n, wider), here = spots.slice(0, n); assert.ok(spots.length >= n, `${n} groups need ${n} spots`);
      for (const [i, a] of here.entries()) for (const b of here.slice(i + 1)) {
        assert.ok(Math.hypot(a.x - b.x, a.z - b.z) > 0.55 * a.size, `${n} groups are too close`);
      }
    }
  });

  test('what waits stays on its place, however much it is', () => {
    for (const n of [1, 12, 40, 100, 180, 400]) for (let i = 0; i < n; i++) {
      const q = heap(i, n, 1.6); assert.ok(Math.hypot(q.x, q.z) <= 1.9, `thing ${i} of ${n} lies beside its place`);
    }
  });

  test('every finished task has a place of its own outside the garden', () => {
    for (const n of [0, 1, 30, 2251, 6000]) {
      const f = forest(n, 50); assert.equal(f.p.length, n + 50); assert.equal(f.edge(n), 1);
      for (let i = 0; i < n; i++) assert.ok(f.p[i] > 73 && apart(f.p[i], f.a[i], PLAZAS.accept) > 13 && apart(f.p[i], f.a[i], GATE) > 5);
    }
  });

  test('a point finds its place again', () => {
    const q = placeOf(pointAt(41, -73, 0.6)); assert.ok(Math.abs(q.p - 41) < 1e-6 && Math.abs(q.a + 73) < 1e-6 && Math.abs(q.h - 0.6) < 1e-6);
  });

  test('a way begins and ends beside the stations it names', () => {
    const stations = { ...PLAZAS, done: { ...GATE, r: 1.2 } };
    for (const [name, points] of Object.entries(WAYS)) {
      const [from, to] = name.split('>');
      for (const [key, [p, a]] of [[from, points[0]], [to, points.at(-1)]]) {
        const z = stations[key]; if (z) assert.ok(apart(p, a, z) * RAD * R < z.r + 1.1, `${name} misses ${key}`);
      }
    }
    assert.ok(isBack('review>build') && isBack('waiting>ready') && !isBack('refine>ready') && !isBack('build>review')); assert.ok([...FLYING].every((w) => WAYS[w]));
  });

  test('one lamp for each test file, up to a limit', () => { assert.equal(lampsFor(12), 12); assert.equal(lampsFor(99999), MOST_LAMPS); });

  test('whoever stopped and whoever calls for the person never stand in a yard of work', () => {
    for (const [name, spot] of Object.entries({ BENCH, NEEDS })) for (const [key, z] of Object.entries(PLAZAS)) {
      assert.ok(apart(spot.p, spot.a, z) * RAD * R > z.r, `${name} stands in ${key}`);
    }
    assert.ok(apart(BENCH.p, BENCH.a, NEEDS) * RAD * R > 1, 'the two stand in each other');
  });
});

describe('who stands where', () => {
  const agent = (id, more) => ({ id, station: 'build', task: id, stopped: null, ...more });

  test('nobody moves over because somebody else comes or goes', () => {
    const seats = new Seats(false), here = () => seats.homes.get('b').point, crew = ['a', 'b', 'c'].map((id) => agent(id)); seats.sync(crew);
    const old = here(); seats.sync(crew.slice(1)); assert.deepEqual(here(), old, 'one left'); seats.sync([...crew.slice(1), agent('d')]);
    assert.deepEqual(here(), old, 'one came'); assert.ok(far(seats.homes.get('d').point, old) > 0.5, 'and the new one stands beside');
  });

  test('who stopped sits on the bench once its task lies in a pile again, and stays at its work place until then', () => {
    const seats = new Seats(false); seats.sync([agent('a', { stopped: 'x', station: 'ready' }), agent('b', { stopped: 'x' })]);
    assert.deepEqual([seats.homes.get('a').zone, seats.homes.get('b').zone], ['stopped', 'build']);
  });
});

describe('the weather', () => {
  test('gets worse with the load of the computer, and says so when it is not recorded', () => {
    const skies = [0, 0.5, 1.5, 2.5, 5].map((n) => weatherOf({ load: n * 8, cores: 8 })); assert.equal(new Set(skies.map((s) => s.head)).size, 5);
    for (const [i, s] of skies.entries()) if (i) assert.ok(s.many >= skies[i - 1].many && s.snow >= skies[i - 1].snow);
    for (const nothing of [null, { load: null, cores: 8 }]) assert.match(weatherOf(nothing).text, /not recorded/);
  });

  test('a cloud melts away before a name and stays where nothing is written', () => {
    const from = { x: 0, y: 0, z: 30 }, name = { x: 2, y: 1, z: 6 }; assert.equal(leaves(from, { x: 2, y: 1, z: 8 }, [name]), 0);
    assert.equal(leaves(from, { x: -9, y: 1, z: 8 }, [name]), 1);
  });
});
test('with more open tasks than it draws a sign says how many are not drawn, and with fewer there is none', () => saysWhatItLeavesOut(planet, { most: 420 }));
