// DH-2904: the living pop-up book without a browser. First the parts that only calculate: where everything stands, how the dragon flies over a page
// that turns, and how one leaf takes the place of another. Then the world itself, made in Node (fun-world-popup-facts.mjs): it holds every name and
// every number of the facts, and none that the facts do not hold.
import assert from 'node:assert/strict';
import test from 'node:test';
import { day, moments } from '../components/fun-worlds/sample.js';
import { Flight } from '../components/fun-worlds/worlds/popup/flight.js';
import { PIECES, leafLine, leafShare, leafTop } from '../components/fun-worlds/worlds/popup/leaf.js';
import { REST, curled, lineThrough, placed } from '../components/fun-worlds/worlds/popup/lines.js';
import { forest } from '../components/fun-worlds/worlds/popup/hills.js';
import { HARBOURS, layoutOf } from '../components/fun-worlds/worlds/popup/layout.js';
import { daySpread, freeSeat, frontRow, nestOf, pile, seatAll, seatsFor } from '../components/fun-worlds/worlds/popup/places.js';
import { WAYS, mast, sail, wayPoints } from '../components/fun-worlds/worlds/popup/ways.js';
import { RISES, foldOf, noted, turnTo } from '../components/fun-worlds/worlds/popup/turn.js';
import { forget, nearest, open, run, sameAsFacts, sceneOf, tell, twice } from './fun-world-popup-facts.mjs';
const { Pen } = await import('../components/fun-worlds/worlds/popup/pen.js'); // it needs `three`, which the line above makes known

// ----- the same facts as the words of the page -----
const SCENES = Object.fromEntries(Object.entries(moments).map(([key, m]) => [key, sceneOf(m)])), SIZES = [['wide', false], ['phone', true]];
const things = (act, start) => act.live.things().filter((t) => t.id.startsWith(start)), at = (t) => t.at ?? t.anchor;

for (const [size, tall] of SIZES) {
  test(`every sample moment is shown as the facts tell it, ${size}`, () => {
    for (const [key, scene] of Object.entries(SCENES)) { const act = open(scene, { tall }); sameAsFacts(act, scene, `${size}, ${key}`); act.dispose(); }
  });

  test(`every step of the sample day is shown as the facts tell it, ${size}`, () => {
    const steps = day.map(sceneOf), last = steps.at(-1), act = open({ ...steps[0], finished: last.finished }, { tall });
    steps.forEach((scene, i) => {
      if (i) { tell(act, scene, day[i].moments, true); run(act, 0.4, scene.state.work, 2.6); }
      for (const t of scene.state.tasks) assert.ok(act.live.things().some((x) => x.id === t.id), `${size}, step ${i}: ${t.id}`);
      tell(act, scene); run(act, 0.05, scene.state.work); sameAsFacts(act, scene, `${size}, step ${i}`);
    });
    act.dispose();
  });
}

test('in reduced motion nothing changes its place over ten pictures', () => {
  for (const [size, tall] of SIZES) for (const key of ['busy', 'failed']) {
    const act = open(SCENES[key], { tall, still: true });
    const places = () => act.live.things().map((t) => [t.id, ...[at(t), t.anchor, ...(t.along ?? [])].filter(Boolean).flatMap((p) => [p.x, p.y, p.z])].join());
    const before = places(); for (let i = 0; i < 10; i++) { run(act, 0.05); assert.deepEqual(places(), before, `${size}, ${key}, picture ${i + 1}`); }
    act.dispose();
  }
});

test('a day or one task that is lit up is marked, and nothing else', () => {
  const scene = SCENES.usual, { list, days } = scene.finished;
  for (const [, tall] of SIZES) for (const ids of [days.at(-1).items.map((t) => t.id), [list[7].id]]) {
    const act = open(scene, { tall }); act.live.finished(ids); run(act, 4);
    const lit = act.live.forest.lamps.attribute.array;
    assert.deepEqual(list.filter((t, i) => lit[i] > 0.5).map((t) => t.id).sort(), [...ids].sort());
    act.dispose();
  }
});

test('DH-2952: a day that is opened and left again turns one page each, and each is heard once; a leaf that turns back is no new one', () => {
  const scene = SCENES.usual, day = scene.finished.days.at(-1).items.map((t) => t.id);
  for (const [size, tall] of SIZES) {
    const act = open(scene, { tall }), heard = []; act.kit.sound = (name) => heard.push(name); run(act, 8); assert.deepEqual(heard, [], size);
    act.live.finished(day); run(act, 8); assert.deepEqual(heard, ['page'], `${size}: the day is opened`);
    act.live.finished(null); run(act, 8); assert.deepEqual(heard, ['page', 'page'], `${size}: and left again`);
    act.live.finished(day); while (!(act.live.book.share > 0.2)) run(act, 0.05); act.live.finished(null); run(act, 8);
    assert.deepEqual(heard, ['page', 'page', 'page'], `${size}: it turns back in the air`); act.dispose();
  }
  const still = open(scene, { still: true }), heard = []; still.kit.sound = (name) => heard.push(name); still.live.finished(day); run(still, 4); assert.deepEqual(heard, [], 'without motion no page turns'); still.dispose();
});

test('in reduced motion the dragon does not fly: it lies at its place at once', () => {
  const scene = SCENES.usual, { days } = scene.finished;
  for (const [size, tall] of SIZES) {
    const act = open(scene, { tall, still: true }), { dragon } = act.live, open_ = days.at(-1).items.map((t) => t.id);
    for (const [ids, place] of [[open_, 'day'], [null, 'now']]) {
      act.live.finished(ids); run(act, 0.05);
      assert.equal(dragon.aloft, false, `${size}: it does not fly to ${place}`);
      const { at: line } = dragon.lines[place].awake; assert.ok(line.every((v, i) => Math.abs(v - dragon.base[i]) < 1e-3), `${size}: it lies at ${place}`);
    }
    act.dispose();
  }
});

// ----- a place of its own for everything, however much there is -----
// Two things are far enough apart when neither covers the middle of the other: an animal and a small book stand on the desk beside each other, so they
// need the sum of what they are drawn as. A pile lets one boat stand in the one below it, as paper boats do: there it is the height of a hull, which is
// half of that sum. Riders sit one behind the other on the back, shoulder to shoulder: half of it too.
const beside = (a, b) => a.size + b.size, stacked = (a, b) => beside(a, b) / 2;

test('two agents, two open tasks and two other projects never share a place, with twice as much work too', () => {
  for (const [size, tall] of SIZES) for (const [name, scene] of [['busy', SCENES.busy], ['twice', sceneOf({ ...twice(moments.busy) })], ['pile', SCENES.pile]]) {
    const act = open(scene, { tall });
    for (const [kind, need] of [['agent:', beside], ['task:', stacked], ['project:', beside]]) {
      const { share, a, b } = nearest(things(act, kind).map((t) => ({ id: t.id, at: t.at, size: t.size })), need);
      assert.ok(share >= 1, `${size}, ${name}: ${a} and ${b} stand at ${share?.toFixed(2)} of the room they need`);
    }
    sameAsFacts(act, scene, `${size}, ${name}`); act.dispose();
  }
});

test('another project keeps its place while others come and go, and a new one finds a free one', () => {
  const { state } = SCENES.quiet, project = (i) => ({ ...state.others[0], key: `p${i}`, name: `Project ${i}` }), twelve = Array.from({ length: 12 }, (_, i) => project(i));
  for (const [size, tall] of SIZES) {
    const act = open({ ...SCENES.quiet, state: { ...state, others: twelve } }, { tall });
    const where = () => new Map(things(act, 'project:').map((t) => [t.id, t.at.clone()])), show = (others) => { tell(act, { ...SCENES.quiet, state: { ...state, others } }); run(act, 0.05); };
    const before = where(); assert.equal(before.size, 12, size);
    const rest = twelve.filter((p) => p.key !== 'p3'); show(rest);
    for (const [id, place] of where()) assert.ok(place.equals(before.get(id)), `${size}: ${id} stays where it stood`);
    show([project(99), ...rest]); const after = where();
    assert.equal(after.size, 12); assert.equal(new Set([...after.values()].map((p) => `${p.x}/${p.z}`)).size, 12, `${size}: no two at one place`);
    for (const p of rest) assert.ok(after.get(`project:${p.key}`).equals(before.get(`project:${p.key}`)), `${size}: ${p.key} still stands there`);
    act.dispose();
  }
});

test('the covers of the other projects are neither red nor amber: those two mean something', () => {
  const { state } = SCENES.quiet, others = Array.from({ length: 12 }, (_, i) => ({ ...state.others[0], key: `p${i}` })), act = open({ ...SCENES.quiet, state: { ...state, others } });
  const covers = new Set(act.paper().filter(([kind, colour]) => kind === 'tab' && colour).map(([, colour]) => colour)); assert.ok(covers.size > 3);
  for (const cover of covers) {
    const [r, g, b] = [0, 2, 4].map((i) => parseInt(cover.slice(i, i + 2), 16)), pale = Math.max(r, g, b) - Math.min(r, g, b) < 50;
    assert.ok(pale || r < Math.max(g, b) || b > g + 30, `#${cover}`);
  }
  act.dispose();
});

test('at the foot of a page the name of the project and the alphabet keep clear of each other, however long the name is', () => {
  const sample = 'Quillcrust bakery'; assert.equal(moments.usual.state.project.name, sample, 'the name that the pictures of this book show');
  for (const name of ['Bread', sample, 'The bakery round the corner of the old market']) for (const tall of [false, true]) {
    const said = [], g = { setTransform() {}, measureText: (t) => ({ width: t.length * 0.55 * parseFloat(g.font.match(/[\d.]+(?=px)/)[0]) }),
      fillText(t, x) { const { width } = g.measureText(t), left = x - width * { left: 0, center: 0.5, right: 1 }[g.textAlign]; if (t) said.push([t, left, left + width]); } };
    const layout = layoutOf(tall), pen = new Pen({ width: 2048, getContext: () => g }, layout); pen.footer(name, '', tall);
    assert.equal(said.length, tall ? 1 : 28, 'the name, and on a wide page the alphabet');
    if (name === sample) assert.ok(said.some(([t]) => t === name), `${name} can be read whole`);
    said.sort((a, b) => a[1] - b[1]).forEach(([t, left], i) => assert.ok(left > (i ? said[i - 1][2] : 0), `${name}: ${t} stands on ${said[i - 1]?.[0]}`));
    assert.ok(said.at(tall ? 0 : 14)[2] < pen.x(0), `${name}: the left half stays on its page`);
  }
});

// ----- what nobody wrote down -----
test('facts that are not on record are not drawn as if they were known', () => {
  const { state, flows, finished } = moments.usual, unknown = { ...forget(state), done: { ...state.done, today: null } }, scene = sceneOf({ state: unknown, flows, finished });
  assert.equal(unknown.agents[0].life, null); assert.equal(unknown.landing.tests, null);
  for (const [size, tall] of SIZES) {
    const act = open(scene, { tall }); run(act, 1); sameAsFacts(act, scene, size);
    const kinds = new Set(act.paper().map(([kind]) => kind)), guess = [...kinds].filter((k) => /\.(high|medium|low|half|shut)$|^(zed|letter|balloon)/.test(k) && !k.startsWith('dragon'));
    assert.deepEqual(guess, [], `${size}: no urgency, no sleep, no letter and no version is drawn that nobody knows`);
    for (const t of act.live.things()) if (t.words) assert.doesNotMatch(`${t.words.head} ${t.words.text}`, /null|undefined|NaN/, `${size}: ${t.id}`);
    assert.match(act.live.things().find((t) => t.id === 'extra:mill').words.text, /not on record/);
    act.dispose();
  }
});

/** What the picture says of the last hour, and whether strings are only pencilled. */
function hourOf(scene, tall) {
  const act = open(scene, { tall }), told = act.live.things().find((t) => t.id === 'extra:hour')?.words ?? null; run(act, 1); // by then birds are on their way
  const dashed = act.live.strings.tones.some((t) => t.w < 0), strings = act.live.strings.tones.some((t) => t.w !== 0), birds = act.paper().filter(([kind]) => kind === 'bird').length;
  act.dispose(); return { told, dashed, strings, birds };
}

test('an hour in which no task moved is told as a calm one, and its strings hang there as ever', () => {
  for (const [, tall] of SIZES) {
    const { told, ...picture } = hourOf({ ...SCENES.usual, flows: [] }, tall);
    assert.deepEqual(picture, { dashed: false, strings: true, birds: 0 });
    assert.match(told.head, /^No task moved in the last hour$/); assert.doesNotMatch(told.text, /not known|only from/);
  }
});

test('an hour that is on record only in part looks like one, with and without a move in it', () => {
  const since = SCENES.usual.state.time - 20 * 6e4;
  for (const [, tall] of SIZES) {
    const whole = hourOf(SCENES.usual, tall); assert.equal(whole.told, null); assert.equal(whole.dashed, false); assert.ok(whole.birds > 0);
    for (const flows of [SCENES.usual.flows, []]) {
      const { told, dashed, birds } = hourOf({ ...SCENES.usual, flows, since }, tall);
      assert.match(told.head, /not known/); assert.match(told.text, /\b\d\d:\d\d\b/); assert.equal(dashed, true); assert.equal(birds > 0, flows.length > 0);
    }
  }
});

test('a landing with many failed test files shows each of them', () => {
  const { state } = SCENES.failed, failed = Array.from({ length: 60 }, (_, i) => `file-${i}.test`), landing = { ...state.landing, failed, tests: { done: 150, total: 240, failed } };
  const scene = { ...SCENES.failed, state: { ...state, landing } }, act = open(scene); sameAsFacts(act, scene, '60 failed'); act.dispose();
});

test('a desk that is folded down for the one behind it is not named and cannot be pointed at', () => {
  const act = open(SCENES.failed, { tall: true }); run(act, 2);
  const { kit, live } = act, crew = live.things().filter((t) => t.id.startsWith('agent:')), stop = crew.find((t) => t.id === SCENES.failed.state.agents.find((a) => a.stopped).id);
  const behind = crew.find((t) => t !== stop && Math.abs(t.at.x - stop.at.x) < 1 && t.at.z < stop.at.z);
  assert.ok(behind, 'somebody sits behind who has stopped'); assert.equal(stop.hidden, false);
  kit.chosen = behind.id; run(act, 2); live.things(); assert.deepEqual([stop.hidden, behind.hidden], [true, false]);
  kit.chosen = null; run(act, 2); live.things(); assert.equal(stop.hidden, false); act.dispose();
});

test('an agent that ends gets a green tick, one that had stopped folds away without it', () => {
  const act = open(sceneOf(day[25])), ticks = () => act.paper().filter(([kind]) => kind === 'tick').length;
  assert.ok(day[25].state.agents.find((a) => a.id === 'agent:d4').stopped);
  tell(act, day[26], day[26].moments); run(act, 0.6); assert.equal(ticks(), 0, 'stopped');
  tell(act, day[31]); run(act, 3); tell(act, day[32], day[32].moments); run(act, 0.6); assert.equal(ticks(), 1, 'finished'); act.dispose();
});

test('the name of an agent hangs where nobody else sits, or it is not there', () => {
  for (const [size, tall] of SIZES) {
    const act = open(SCENES.busy, { tall }), crew = act.live.things().filter((t) => t.id.startsWith('agent:')); let named = 0;
    for (const a of crew) {
      const row = crew.filter((b) => b !== a && Math.abs(b.at.z - a.at.z) < 0.1);
      if (a.label === false) continue;
      named++;
      if (a.side === 'below') assert.ok(!crew.some((b) => b.at.z > a.at.z + 0.1 && Math.abs(b.at.x - a.at.x) < a.size), `${size}: before ${a.id}`);
      else assert.ok(row.every((b) => (a.side === 'left' ? b.at.x > a.at.x : b.at.x < a.at.x)), `${size}: ${a.side} of ${a.id}`);
    }
    assert.ok(named > 5 && named < crew.length, `${size}: ${named} of ${crew.length}`); act.dispose();
  }
});

test('the red flag of a failed test belongs to the landing: whoever points at it means the landing', () => {
  for (const [size, tall] of SIZES) {
    const act = open(SCENES.failed, { tall }); run(act, 2); const { live } = act, landing = live.things().find((t) => t.id === 'landing'), { wound } = live.dragon;
    assert.ok(landing.along.some((p) => Math.hypot(p.x - wound.x, p.z - wound.z) < 0.1 && p.y > wound.y + 1), size); act.dispose();
    const well = open(SCENES.busy, { tall }); assert.ok(!well.live.things().find((t) => t.id === 'landing').along.includes(well.live.flag), size); well.dispose();
  }
});

// ----- the places on the spread -----
const SHAPES = [false, true];
const agents = (n) => Array.from({ length: n }, (_, i) => ({ id: `agent:${i}`, x: i % 3 }));

test('every agent gets a desk of its own', () => {
  for (const tall of SHAPES)
    for (const n of [1, 3, 8, 14, 20]) {
      const { seats } = seatsFor(n, tall, 0);
      const taken = seatAll(agents(n), seats);
      assert.equal(taken.size, n, `${n} agents, tall ${tall}`);
      assert.equal(new Set([...taken.values()].map((s) => `${s.x}/${s.z}`)).size, n);
    }
});

test('who has stopped sits in the front row, as many as it holds', () => {
  for (const n of [4, 8, 14]) {
    const { seats } = seatsFor(n, true);
    const front = frontRow(seats);
    const taken = seatAll(
      agents(n).map((a, i) => ({ ...a, first: i < 2 })),
      seats,
    );
    assert.ok(front.includes(taken.get('agent:0')) && front.includes(taken.get('agent:1')));
    assert.equal(new Set(taken.values()).size, n);
  }
  const { seats } = seatsFor(6, true);
  const all = seatAll(
    agents(6).map((a) => ({ ...a, first: true })),
    seats,
  );
  assert.equal(all.size, 6, 'more stopped agents than places in front: the others still get a desk');
});

test('a newcomer gets a free seat near its station and moves nobody', () => {
  const { seats } = seatsFor(6, true);
  const taken = new Set([freeSeat(0, seats, new Set())]);
  assert.ok([...taken].every((s) => s.x === 0 && frontRow(seats).includes(s)));
  const next = freeSeat(0, seats, taken);
  assert.ok(next && !taken.has(next));
  assert.equal(freeSeat(0, seats, new Set(seats)), undefined);
});

test('a pile shows each of its tasks and stays at its harbour', () => {
  for (const n of [0, 1, 7, 100, 300]) {
    const { spots, size } = pile(n, { cols: 4, rows: 2 });
    assert.equal(spots.length, n);
    assert.equal(new Set(spots.map(String)).size, n);
    assert.ok(size > 0.2 && size <= 1);
  }
});

test('every finished task has a tree on the book, the newest in front of the oldest', () => {
  for (const tall of SHAPES) {
    const layout = layoutOf(tall);
    const { at } = forest(2500, layout);
    assert.ok(at.length >= 7500);
    for (let i = 0; i < at.length; i++) assert.ok(Number.isFinite(at[i]));
    for (let i = 0; i < 7500; i += 3) assert.ok(Math.abs(at[i]) <= layout.W);
    assert.ok(at[2 + 3 * 2499] > at[2]);
  }
});

test('an opened day has room for every task, on the pages', () => {
  for (const tall of SHAPES)
    for (const n of [1, 17, 59, 196]) {
      const { W, D } = layoutOf(tall);
      const { spots, size } = daySpread(n, layoutOf(tall));
      assert.equal(spots.length, n);
      assert.ok(size > 0.3);
      for (const { x, z } of spots) assert.ok(Math.abs(x) < W && Math.abs(z) < D);
    }
});

test('every way has points, every harbour a mast', () => {
  for (const tall of SHAPES) {
    const layout = layoutOf(tall);
    for (const way of WAYS) for (const point of wayPoints(way, layout)) assert.ok(point.every(Number.isFinite), way);
    for (const key of HARBOURS.filter((k) => k !== 'landing')) assert.ok(mast(key, layout).every(Number.isFinite), key);
    assert.ok(sail('ready', 'waiting', layout).length > 1);
  }
});

// ----- the flight over a page that turns -----
const N = 150,
  STEP = 1 / 60,
  TURN = { rise: 0.89, flat: 2.2 },
  THICK = { wide: 0.78, tall: 0.72 };
const shape = (tall) => (tall ? 'tall' : 'wide');
const cases = [false, true].flatMap((tall) => [false, true].map((asleep) => ({ tall, asleep, name: `${shape(tall)}, ${asleep ? 'asleep' : 'awake'}` })));

/** The line on which it lies, on the page of a day or beside the river. */
function bed({ tall, asleep }, day) {
  const { at, long } = lineThrough(asleep ? curled(tall) : REST[shape(tall)], N),
    nest = day ? nestOf(layoutOf(tall)) : null;
  return { at: placed(at, nest, tall), long: long * (nest?.size ?? 1) };
}
/** One flight: where it stands after each picture. change(film): what happens to it meanwhile. */
function film(given, { toDay = true, leaf = { ...TURN, back: toDay }, proud = false, change } = {}) {
  const layout = layoutOf(given.tall),
    flight = new Flight(N, layout, THICK[shape(given.tall)]),
    from = bed(given, !toDay),
    to = bed(given, toDay),
    P = Float32Array.from(from.at),
    line = new Float32Array((PIECES + 1) * 3),
    out = { flight, layout, P, from, to, turn: leaf, s: 0, pictures: [] };
  flight.begin({ P, long: from.long, to: to.at, toLong: to.long, leaf, asleep: given.asleep, proud, curled: given.asleep ? 1 : 0 });
  while (flight.on) {
    assert.ok(out.pictures.length < 1200, 'it lands some time');
    change?.(out);
    out.s += STEP;
    const share = out.turn ? leafShare(out.turn, out.s) : 0,
      moves = share > 0 && share < 1;
    if (moves) leafLine(share, out.turn.back, out.turn.back ? -1 : 1, layout.W, line);
    flight.go(STEP, P, out.s, moves ? line : null, share);
    out.pictures.push({ s: out.s, share, P: P.slice(), air: flight.clear, line: moves ? line.slice() : null });
  }
  return out;
}
const fastest = (a, b) => {
  let most = 0;
  for (let i = 0; i < N * 3; i += 3) most = Math.max(most, Math.hypot(a[i] - b[i], a[i + 1] - b[i + 1], a[i + 2] - b[i + 2]) / STEP);
  return most;
};
/** The least room between the leaf and the skin of the dragon. */
const overLeaf = ({ P, line }, thick) => Math.min(...Array.from({ length: N }, (_, i) => P[i * 3 + 1] - thick - leafTop(line, P[i * 3])));

test('where it lies on a day it stands before no tree, no number and no heading, however many tasks there are', () => {
  for (const given of cases)
    for (const n of [1, 12, 59, 200, 400]) {
      const layout = layoutOf(given.tall),
        { W, tall } = layout,
        { spots, size, cell, title, nest } = daySpread(n, layout),
        { at } = bed(given, true),
        r = THICK[shape(tall)] * nest.size * 1.25; // with its fins
      const words = Array.from({ length: 24 }, (_, i) => [title.x + ((W - 1.8) * i) / 23, 0]).flatMap(([x]) => [
        [x, 0, title.z - 0.75],
        [x, 0, title.z + 0.95],
      ]);
      const things = spots.flatMap(({ x, z }) => [
        ...[0, size * 0.6, size * 1.2].map((y) => [x, y, z]), // the tree …
        ...[-0.5, 0.5].map((side) => [x + side * cell[0], 0, z + 0.6]), // … and its number
      ]);
      for (const far of tall ? [60, 70] : [40, 54])
        for (const [x, y, z] of [...things, ...words]) {
          const eye = [0, far * Math.sin(0.8), far * Math.cos(0.8)],
            d = [x - eye[0], y - eye[1], z - eye[2]],
            long = d[0] ** 2 + d[1] ** 2 + d[2] ** 2;
          for (let i = 0; i < N * 3; i += 3) {
            const p = [at[i] - eye[0], at[i + 1] - eye[1], at[i + 2] - eye[2]],
              k = Math.min(1, (p[0] * d[0] + p[1] * d[1] + p[2] * d[2]) / long),
              away = Math.hypot(p[0] - d[0] * k, p[1] - d[1] * k, p[2] - d[2] * k);
            assert.ok(away > r, `${given.name}, ${n} tasks: ${[x, y, z].map((v) => v.toFixed(1))} is ${away.toFixed(2)} from point ${i / 3}`);
          }
        }
      for (let i = 0; i < N * 3; i += 3) assert.ok(at[i] > 0 && at[i] < W, 'it lies on the right page');
    }
});

test('it begins and ends exactly at the two places, and lies down only when the leaf lies', () => {
  for (const given of cases)
    for (const toDay of [true, false]) {
      const { pictures, from, to, flight } = film(given, { toDay });
      assert.ok(fastest(pictures[0].P, from.at) < 2, `${given.name}: it starts softly from where it lies`);
      assert.deepEqual(pictures.at(-1).P, to.at);
      assert.ok(fastest(pictures.at(-1).P, pictures.at(-2).P) < 2, `${given.name}: it comes to rest softly`);
      assert.ok(flight.lies > TURN.flat);
      assert.ok(pictures.find((p) => p.share > 0).air > 0.4, `${given.name}: it is in the air when the leaf begins to move`);
      assert.ok(flight.ends < 6, 'a flight over a page is short');
    }
});

test('it is above the leaf at every moment of the turn', () => {
  for (const given of cases)
    for (const toDay of [true, false])
      for (const p of film(given, { toDay }).pictures)
        if (p.line) assert.ok(overLeaf(p, THICK[shape(given.tall)]) > 0.2, `${given.name}, ${toDay ? 'to a day' : 'back'}, ${p.s.toFixed(2)} s`);
});

test('its body is neither stretched nor torn', () => {
  for (const given of cases)
    for (const toDay of [true, false]) {
      const { pictures, from, to } = film(given, { toDay });
      for (const { P, s } of pictures)
        for (let i = 3; i < N * 3; i += 3) {
          const gap = Math.hypot(P[i] - P[i - 3], P[i + 1] - P[i - 2], P[i + 2] - P[i - 1]);
          assert.ok(gap < (Math.max(from.long, to.long) / (N - 1)) * 1.9, `${given.name}: ${gap.toFixed(2)} at ${i / 3}, ${s.toFixed(2)} s`);
        }
    }
});

test('in the air it bends and does not fold', () => {
  const REACH = 5;
  for (const given of cases)
    for (const how of [{ toDay: true }, { toDay: false }, { toDay: false, leaf: null, proud: true }]) {
      const { pictures, from, to, flight } = film(given, how),
        gap = Math.min(from.long, to.long) / (N - 1);
      for (const { P, s } of pictures)
        if (s > 0.7 && s < flight.lies - 0.8)
          for (let a = 0, b = REACH * 6; b < N * 3; a += 3, b += 3) {
            const far = Math.hypot(P[b] - P[a], P[b + 1] - P[a + 1], P[b + 2] - P[a + 2]);
            assert.ok(far > gap * REACH * 2 * 0.4, `${given.name}, ${JSON.stringify(how)}: folded at point ${a / 3 + REACH}, ${s.toFixed(2)} s`);
          }
    }
});

test('who slept has opened its curl when the leaf rises: no part of it lies back on itself', () => {
  const REACH = 20;
  for (const given of cases.filter((c) => c.asleep))
    for (const toDay of [true, false]) {
      const { pictures, flight } = film(given, { toDay });
      for (const { P, s } of pictures.filter((p) => p.s > 0.9 && p.s < 1.2)) {
        const gap = (flight.long0 + (flight.long1 - flight.long0) * 0.2) / (N - 1);
        for (let a = 0, b = REACH * 3; b < N * 3; a += 3, b += 3) {
          const far = Math.hypot(P[b] - P[a], P[b + 1] - P[a + 1], P[b + 2] - P[a + 2]);
          assert.ok(far > gap * REACH * 0.45, `${given.name}, ${toDay ? 'to a day' : 'back'}: folded behind point ${a / 3}, ${s.toFixed(2)} s`);
        }
      }
    }
});

test('who slept turns its head in a wide curve, and its tail is gone from the first trees soon after the leaf lies', () => {
  const REACH = 24;
  for (const given of cases.filter((c) => c.asleep))
    for (const toDay of [true, false]) {
      const { pictures, flight, layout } = film(given, { toDay }),
        { spots, size } = daySpread(59, layout),
        rear = Math.min(...spots.map(({ z }) => z)),
        first = spots.filter(({ z }) => z < rear + 0.4),
        far = given.tall ? 65 : 47,
        eye = [0, far * Math.sin(0.8), far * Math.cos(0.8)];
      for (const { P, s } of pictures) {
        const gap = (flight.long0 + (flight.long1 - flight.long0) * Math.min(1, s / 4)) / (N - 1);
        if (s > 0.7 && s < flight.lies - 0.8)
          for (let a = 0, b = REACH * 3; b < N * 3; a += 3, b += 3) {
            const away = Math.hypot(P[b] - P[a], P[b + 1] - P[a + 1], P[b + 2] - P[a + 2]);
            assert.ok(away > gap * REACH * 0.3, `${given.name}, ${toDay ? 'to a day' : 'back'}: a tight turn behind point ${a / 3}, ${s.toFixed(2)} s`);
          }
        if (!toDay || s < TURN.flat + 0.6) continue;
        for (const { x, z } of first) {
          const d = [x - eye[0], size * 0.6 - eye[1], z - eye[2]],
            long = d[0] ** 2 + d[1] ** 2 + d[2] ** 2;
          for (let i = 0; i < N * 3; i += 3) {
            const p = [P[i] - eye[0], P[i + 1] - eye[1], P[i + 2] - eye[2]],
              k = Math.min(1, (p[0] * d[0] + p[1] * d[1] + p[2] * d[2]) / long);
            const away = Math.hypot(p[0] - d[0] * k, p[1] - d[1] * k, p[2] - d[2] * k);
            assert.ok(away > THICK[shape(given.tall)] * 0.5, `${given.name}: point ${i / 3} is before a tree, ${s.toFixed(2)} s`);
          }
        }
      }
    }
});

test('a turn that comes while it flies goes on from where it is, and it lands where the last one leads', () => {
  for (const given of cases)
    for (let when = 0.3; when < 4.4; when += 0.4) {
      let done = false;
      const home = bed(given, false);
      const { pictures } = film(given, {
        change(f) {
          if (done || f.s < when) return;
          done = true;
          const rise = 0.39 + 0.5 * (1 - f.flight.clear);
          f.turn = { rise: f.s + rise, flat: f.s + rise + 1.31, back: false };
          const long = f.flight.long0 + (f.flight.long1 - f.flight.long0) * f.flight.grown;
          f.flight.begin({ P: f.P, long, to: home.at, toLong: home.long, leaf: { rise, flat: rise + 1.31, back: false }, asleep: given.asleep, wave: f.s });
        },
      });
      assert.deepEqual(pictures.at(-1).P, home.at);
      for (let i = 1; i < pictures.length; i++) {
        const speed = fastest(pictures[i].P, pictures[i - 1].P);
        assert.ok(speed < 80, `${given.name}, turned back after ${when.toFixed(1)} s: ${speed.toFixed(0)} at ${pictures[i].s.toFixed(2)} s`);
      }
    }
});

test('a round of honour is clearly longer than a flight over a page', () => {
  for (const given of cases) {
    const honour = film(given, { toDay: false, leaf: null, proud: true }),
      page = film(given, { toDay: false });
    assert.ok(honour.s > page.s * 1.5, `${given.name}: ${honour.s.toFixed(1)} s and ${page.s.toFixed(1)} s`);
  }
});

test('the leaf goes from one side to the other without a jump', () => {
  for (const back of [true, false]) {
    const line = leafLine(0, back, 0, 10, new Float32Array((PIECES + 1) * 3));
    assert.ok(Math.abs(line[PIECES * 3] - (back ? -10 : 10)) < 1e-3 && Math.abs(line[PIECES * 3 + 1]) < 1e-3);
  }
  assert.equal(leafShare(TURN, 0), 0);
  assert.equal(leafShare(TURN, 9), 1);
  for (let s = 0; s < 3; s += STEP) assert.ok(leafShare(TURN, s + STEP) - leafShare(TURN, s) < 0.03);
});

// ----- a turn of the book -----
const W = 13.4,
  AT = [-13, -8, -4, -0.01, 0.01, 4, 8, 13],
  SPREADS = ['now', 'day', 'next'];

/** The book after each picture. wishes: [second, spread, back]; look(s, up, turn) with up(x, on), how far things stand. */
function play(wishes, look, open = 'now') {
  let turn = null,
    then = null;
  const todo = [...wishes],
    end = wishes.at(-1)[0] + 6,
    up = (x, on) => (turn ? foldOf(turn, x, on, W) : on === open ? 1 : 0),
    start = (to, back) => {
      ({ turn, then } = turnTo(to, { old: turn, open, back, wait: 0.5, stands: (on) => noted((x) => up(x, on), W) }));
      open = to;
    };
  for (let s = 0; s < end; s += STEP) {
    if (turn) {
      turn.s += STEP;
      if (turn.s >= turn.flat && then) start(then.to, then.back);
      else if (turn.s >= turn.flat + RISES) turn = null;
    }
    while (todo.length && todo[0][0] <= s) {
      const [, to, back] = todo.shift();
      if (to !== open) start(to, back);
    }
    look(s, up, turn);
  }
  return open;
}
/** Every picture of it is looked at: no jump, and nothing stands through something else. */
function calm(wishes, open) {
  const was = new Map(),
    name = JSON.stringify(wishes);
  const last = play(
    wishes,
    (s, up) => {
      for (const x of AT) {
        const now = SPREADS.map((on) => up(x, on)),
          before = was.get(x) ?? now,
          second = [...now].sort((a, b) => b - a)[1];
        now.forEach((v, i) => {
          const way = `from ${before[i].toFixed(2)} to ${v.toFixed(2)}, ${s.toFixed(2)} s`;
          assert.ok(Math.abs(v - before[i]) < 0.16, `${name}: ${SPREADS[i]} at ${x} jumps ${way}`);
        });
        assert.ok(second < 0.12, `${name}: two spreads at ${x}, ${now.map((v) => v.toFixed(2))}, ${s.toFixed(2)} s`);
        was.set(x, now);
      }
    },
    open,
  );
  for (const x of AT) assert.equal(was.get(x)[SPREADS.indexOf(last)], 1, `${name}: at last everything stands`);
}

test('a day is opened and closed again', () => calm([[0, 'day', true], [6, 'now', false]]));

test('a turn is taken back, whenever it is', () => {
  for (let when = 0.05; when < 3.6; when += 0.05) {
    calm([[0, 'day', true], [when, 'now', false]]);
    calm([[0, 'now', false], [when, 'day', true]], 'day');
  }
});

test('a turn that has not moved the leaf is taken back without a sight of the other spread', () => {
  for (let when = 0.05; when < 0.85; when += 0.1)
    play([[0, 'day', true], [when, 'now', false]], (s, up) => {
      for (const x of AT) {
        assert.ok(up(x, 'day') < 0.01, `the day at ${x}, ${s.toFixed(2)} s`);
        assert.ok(up(x, 'now') < 1.12, `higher than it springs up, at ${x}, ${s.toFixed(2)} s`);
      }
    });
});

test('it is taken back twice, and a third spread comes', () => {
  for (let one = 0.2; one < 2.6; one += 0.2)
    for (let two = 0.1; two < 2.6; two += 0.2) {
      calm([[0, 'day', true], [one, 'now', false], [one + two, 'day', true]]);
      calm([[0, 'day', true], [one, 'next', true], [one + two, 'now', false]]);
      calm([[0, 'now', false], [one, 'next', true], [one + two, 'day', false]], 'day');
    }
});

test('another day instead of a leaf that has not moved: one leaf turns, from the page that lies open', () => {
  const turns = new Set();
  play([[0, 'now', false], [0.5, 'next', true]], (s, up, turn) => turn && leafShare(turn, turn.s) > 0 && turns.add(`${turn.from}>${turn.to}`), 'day');
  assert.deepEqual([...turns], ['day>next']);
});

test('a third day chosen while a leaf is in the air waits for it: what the leaf carries stays as it was printed', () => {
  const { days } = SCENES.usual.finished, [a, b, c] = days.slice(-3).map((d) => d.items.map((t) => t.id));
  for (const from of [null, a]) {
    const act = open(SCENES.usual), { book } = act.live; run(act, 6);
    if (from) { act.live.finished(from); run(act, 7); }
    act.live.finished(b); for (let i = 0; i < 200 && !(book.share > 0.3 && book.share < 1); i++) run(act, 0.05);
    const { to } = book.turn, key = book.sheets[to].key; assert.ok(book.share < 0.7, 'the leaf is in the air');
    act.live.finished(c); assert.equal(book.sheets[to].key, key, 'the print of the leaf in the air');
    run(act, 8); assert.equal(book.sheets[book.open].key, days.at(-1).id); assert.equal(book.turn, null);
    act.dispose();
  }
});
