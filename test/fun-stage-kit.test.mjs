// The helpers of the stage on a set clock and without a browser: ways, travellers, journeys, pointing, taps, poses, pace and reduced motion.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { eye, fit, freeArea, axes, between, turnTo } from '../components/fun-worlds/stage/camera-pose.js';
import { Cast } from '../components/fun-worlds/stage/kit/cast.js';
import { glide, hash, near, smooth, spring } from '../components/fun-worlds/stage/kit/ease.js';
import { makePath, travellers } from '../components/fun-worlds/stage/kit/path.js';
import { Echo } from '../components/fun-worlds/stage/echo.js';
import { around, farFromLine, kinFirst } from '../components/fun-worlds/stage/pointing.js';
import { sameScene } from '../components/fun-worlds/stage/same-scene.js';
import { Pace } from '../components/fun-worlds/stage/stage-pace.js';
import './fixtures/fun-stage/three.mjs';

const { Kit } = await import('../components/fun-worlds/stage/kit.js'), { Rig } = await import('../components/fun-worlds/stage/camera.js');
const { Taps } = await import('../components/fun-worlds/stage/pointer.js'), THREE = await import('three');
const { day, moments } = await import('../components/fun-worlds/sample.js');
const { finishedWork } = await import('../components/fun-worlds/stage/finished.js');
const start = (await import('../components/fun-worlds/worlds/_template/index.js')).default;

const close = (a, b, by = 1e-3) => assert.ok(Math.abs(a - b) < by, `${a} is not ${b}`);

test('easing starts at 0, ends at 1 and does not depend on the number of pictures', () => {
  for (const f of [smooth, glide, spring]) { close(f(0), 0); close(f(1), 1); }
  let a = 0, b = 0; for (let i = 0; i < 60; i++) a = near(a, 1, 3, 1 / 60); for (let i = 0; i < 30; i++) b = near(b, 1, 3, 1 / 30); close(a, b, 1e-9);
  assert.equal(hash('X-1'), hash('X-1'));
});

test('a path goes through its points and equal steps are equally long', () => {
  const p = makePath([[0, 0, 0], [10, 0, 0], [10, 10, 0]]), out = {}; p.at(0, out); close(out.x, 0); p.at(1, out); close(out.y, 10);
  const steps = Array.from({ length: 11 }, (_, i) => p.at(i / 10, {})), long = steps.slice(1).map((s, i) => Math.hypot(s.x - steps[i].x, s.y - steps[i].y));
  assert.ok(Math.max(...long) / Math.min(...long) < 1.15);
  close(p.ahead(0.02, out).x, 1, 0.1); const straight = makePath([[0, 0, 0], [3, 4, 0]], { round: false }); close(straight.length, 5);
  assert.throws(() => makePath([[0, 0, 0]]));
});

test('a stream carries as many lights as it is told, evenly spread', () => {
  const at = []; travellers(4, 2.5, 0.1, (k) => at.push(k)); assert.equal(at.length, 4);
  assert.deepEqual(at.map((k) => k.toFixed(2)), ['0.25', '0.50', '0.75', '0.00']);
});

const cast = (more) => new Cast({ place: (d, out) => { out.x = d.station === 'a' ? 0 : 10; out.y = out.z = 0; }, seconds: 1, ...more }),
  task = (id, station) => ({ id, station });
test('a thing that changes its stop travels there and arrives', () => {
  const c = cast({ way: () => makePath([[0, 0, 0], [5, 5, 0], [10, 0, 0]]) }); c.sync([task('t', 'a')], true); c.sync([task('t', 'b')]); let high = 0;
  for (let i = 0; i < 90; i++) { c.frame(1 / 60); high = Math.max(high, c.get('t').at.y); }
  assert.ok(high > 4); close(c.get('t').at.x, 10); assert.equal(c.get('t').trip, null);
});
test('a thing that is gone leaves: along its last way, at once after a jump, and it can come back', () => {
  const c = cast({ exit: () => makePath([[0, 0, 0], [0, 9, 0]]) }); c.sync([task('t', 'a'), task('u', 'a')], true); c.sync([task('u', 'a')]);
  for (let i = 0; i < 30; i++) c.frame(1 / 60); assert.ok(c.get('t').at.y > 3);
  for (let i = 0; i < 60; i++) c.frame(1 / 60); assert.equal(c.get('t'), undefined); c.sync([], true); assert.equal(c.size, 0);
  const d = cast(); d.sync([task('t', 'a')], true); d.sync([]); d.frame(1 / 60); d.sync([task('t', 'a')]); for (let i = 0; i < 120; i++) d.frame(1 / 60);
  close(d.get('t').show, 1, 0.01);
});
test('reduced motion: nothing travels, and everything is where it belongs', () => {
  let right = 10; const c = cast({ still: true, place: (d, out) => { out.x = d.station === 'a' ? 0 : right; out.y = out.z = 0; } });
  c.sync([task('t', 'a')], true); c.sync([task('t', 'b'), task('new', 'b')]); assert.equal(c.get('t').trip, null);
  c.frame(1 / 60); assert.equal(c.get('t').at.x, 10); assert.ok(c.get('new'));
  right = 12; c.sync([task('t', 'b')]); c.frame(1 / 60); assert.equal(c.get('t').at.x, 12);
});

test('pointing: the small thing in front of the big one, a line, nothing out of reach', () => {
  const spots = [{ id: 'big', x: 100, y: 100, r: 80 }, { id: 'small', x: 120, y: 100, r: 8 }, { id: 'line', x: 0, y: 0, r: 2, line: [300, 0, 300, 200] }];
  assert.equal(around(spots, 121, 101, 9)[0].id, 'small'); assert.equal(around(spots, 60, 100, 9)[0].id, 'big');
  assert.equal(around(spots, 304, 90, 9)[0].id, 'line'); assert.equal(around(spots, 600, 600, 9).length, 0);
  assert.deepEqual(around(spots, 121, 101, 26).map((s) => s.id), ['small', 'big']); close(farFromLine(5, 5, [0, 0, 10, 0]), 5);
});

test('pointing: a way that runs across an agent is meant beside the agent, and across a wide station it is meant itself', () => {
  const spots = [{ id: 'station', x: 100, y: 100, r: 80 }, { id: 'agent', x: 100, y: 100, r: 10 }, { id: 'way', x: 0, y: 0, r: 3, line: [0, 100, 300, 100] }];
  assert.equal(around(spots, 100, 100, 9)[0].id, 'agent'); assert.equal(around(spots, 150, 100, 9)[0].id, 'way');
  assert.equal(around(spots, 100, 60, 9)[0].id, 'station');
});
test('after a tapped agent come the agents beside it, then other things, and ways last', () => {
  const at = { 'agent:a': 'build', 'agent:b': 'review', 'agent:c': 'build' };
  assert.deepEqual(kinFirst(['agent:a', 'way:x>y', 'task:t', 'agent:b', 'agent:c'], (id) => at[id]), ['agent:a', 'agent:c', 'agent:b', 'task:t', 'way:x>y']);
});
test('of many equal events in one breath only the first is number one', () => {
  const echo = new Echo(), nth = (moments, now) => echo.number(moments, now).map((m) => m.nth), stop = { kind: 'agent-stop', place: 'station:build' };
  assert.deepEqual(nth([stop, stop, { ...stop, place: 'station:review' }], 0), [1, 2, 1]);
  assert.deepEqual(nth([stop], 1), [3]); assert.deepEqual(nth([stop], 5), [1]); assert.equal(stop.nth, undefined, 'the page keeps its own list as it was');
});
test('a pose that must hold points sees all of them, in the middle', () => {
  const points = [[-20, 0, 0, 1], [20, 5, 0], [0, 30, -10], [5, -4, 12]], view = { tx: 0.5, ty: 0.34 }, p = fit({ az: 0.6, el: 0.3 }, points, view, 1),
    e = eye(p), { right, up, back } = axes(p), dot = (a, b) => a.reduce((n, x, i) => n + x * b[i], 0);
  const seen = points.map((q) => { const d = q.slice(0, 3).map((x, i) => x - e[i]), z = -dot(d, back);
    return [dot(d, right) / z / view.tx, dot(d, up) / z / view.ty]; }).flat(); assert.ok(seen.every((x) => Math.abs(x) <= 1.001));
    assert.ok(seen.some((x) => Math.abs(x) > 0.85));
});
test('a turn takes the short way, a flight ends where it should', () => { close(turnTo(3, -3), 3.283, 0.01); const a = { at: [0, 0, 0], az: 0, el: 0,
  dist: 10, roll: 0 }, b = { at: [5, 0, 0], az: 6, el: 1, dist: 40, roll: 0 }, e = between(a, b, 1); close(e.dist, 40); close(e.at[0], 5);
  close(Math.sin(e.az), Math.sin(6)); });
test('the free part of the page: a strip below, two parts above, a small card does not count', () => {
  assert.deepEqual(freeArea([[20, 800, 1420, 880], [20, 10, 460, 200], [890, 16, 1416, 62], [1200, 300, 1400, 500]], 1440, 900), [0, 62, 1440, 800]);
  assert.deepEqual(freeArea([[1000, 80, 1430, 780]], 1440, 900), [0, 0, 1000, 900]);
});

/** The stage's clock on a screen of so many pictures a second. late(quality): milliseconds a drawn picture holds up the next call. Answers with the times. */
function watch(hz, { seconds = 12, late = null, still = false, ask = () => ({}) } = {}) {
  const pace = new Pace(still), step = 1000 / hz, drawn = [], fine = []; let t = 1;
  for (let i = 0; t < seconds * 1000; i++) {
    const jitter = ((i * 7) % 5 - 2) * 0.12, due = pace.next(t + jitter, ask(t)); if (due) { drawn.push(t); fine.push(pace.quality); }
    t += due && late ? Math.max(1, Math.ceil(late(pace.quality) / step)) * step : step;                              // a screen waits for its next turn
  }
  return { pace, drawn, fine, in: (from, to) => drawn.filter((x) => x >= from && x < to).length };
}
const SCREENS = [60, 75, 90, 120, 144, 165, 240];

test('on every screen 30 to 60 pictures come each second, evenly and at full resolution', () => {
  for (const hz of SCREENS) {
    const w = watch(hz);
    for (let s = 1; s < 11; s++) { const n = w.in(s * 1000, s * 1000 + 1000); assert.ok(n >= 30 && n <= 60, `${n} pictures at ${hz} Hz`); }
    const gaps = w.drawn.slice(20).map((x, i, all) => x - (all[i - 1] ?? x)).slice(1); close(Math.max(...gaps), Math.min(...gaps), 1);
    assert.ok(w.fine.every((q) => q === 1), `coarser pictures at ${hz} Hz although none is late`); close(w.pace.fps, w.in(5000, 6000), 1.5);
  }
});
test('a hidden page gets no picture, and goes on when it is seen again', () => {
  for (const hz of SCREENS) {
    const w = watch(hz, { ask: (t) => ({ hidden: t > 3000 && t < 6000 }) }); assert.equal(w.in(3010, 6000), 0); assert.ok(w.in(7000, 8000) >= 30);
  }
});
const pixels = (ms) => (quality) => ms * quality ** 2;              // a graphics card that needs so long for all pixels, and less for fewer
test('pictures that come late get coarser, on slow and on fast screens', () => {
  for (const hz of SCREENS) { const w = watch(hz, { late: pixels(45), seconds: 20 }); assert.ok(w.pace.quality < 1, `still fine at ${hz} Hz`); }
});
test('coarser pictures stay where they help, also when the first step shows nothing yet', () => {
  const w = watch(60, { late: pixels(30), seconds: 20 }); assert.ok(w.pace.quality < 1); assert.equal(w.in(18000, 19000), 60);
  const slow = watch(60, { late: pixels(120), seconds: 60 }); assert.equal(slow.pace.quality, 0.54, 'late to the end, and yet quicker than at first');
});
test('a browser that gives only 30 even pictures a second is not slow: they stay at full resolution', () => {
  const w = watch(30, { seconds: 20 }); assert.equal(w.pace.quality, 1); close(w.pace.fps, 30, 1);
  const more = watch(30, { seconds: 60 }); assert.ok(more.fine.slice(600).every((q) => q === 1), 'and are not tried again and again');
});
test('reduced motion rests, but wakes when something happens or a hand moves the eye', () => {
  const rest = watch(60, { still: true }); assert.ok(rest.in(2000, 3000) < 16 && rest.in(2000, 3000) > 5);
  assert.ok(watch(60, { still: true, ask: () => ({ moving: true }) }).in(2000, 3000) > 50);
  const p = new Pace(true); let n = 0; for (let t = 1; t < 1000; t += 16.7) p.next(t); p.wake(1); for (let t = 1001; t < 2000; t += 16.7) if (p.next(t)) n++;
  assert.ok(n > 50);
});

test('two quick taps are a double tap on one thing, and two taps on two things', () => {
  const t = new Taps(); assert.equal(t.twice('agent:a', 1000), false); assert.equal(t.twice('agent:b', 1100), false);
  assert.equal(t.twice('agent:b', 1200), true);
  assert.equal(t.twice('agent:b', 1300), false, 'a third tap begins anew'); assert.equal(t.twice('agent:b', 1900), false, 'too late');
  assert.equal(t.twice(null, 2000), false); assert.equal(t.twice(null, 2050), false, 'nothing is never tapped twice');
});

const kit = (still = false) => new Kit({ scene: new THREE.Scene(), look: 'dark', still, tall: false, finished: { list: [], days: [] } });
const tick = (k, dt = 1 / 60) => k.tick(dt, { px: 500, work: 0.5, pace: 1 });
test('nothing is never marked', () => {
  const k = kit(); assert.equal(k.marked(null), false); assert.equal(k.marked(undefined), false); assert.equal(k.marked('task:A'), false);
  k.hover = 'task:A'; assert.equal(k.marked('task:A'), true); k.hover = null; k.chosen = 'task:A'; assert.equal(k.marked('task:A'), true);
});
test('reduced motion: calm motion stands still, shows that were started still run', () => {
  const k = kit(true), n = kit(); for (let i = 0; i < 60; i++) { tick(k); tick(n); } assert.equal(k.t, 0); close(k.now, 1); close(n.t, 1);
});
test('an idle eye swings round an empty scene and changes distance, until a hand or a chosen view takes over', () => {
  const home = () => ({ at: [0, 0, 0], az: 0, el: 0.3, dist: 30 }), area = { w: 800, h: 600, free: [0, 0, 800, 600] };
  const camera = new THREE.PerspectiveCamera(), rig = new Rig(), step = (seconds) => {
    for (let i = 0; i < seconds * 30; i++) rig.frame(1 / 30, camera, area);
    return camera.position.clone();
  };
  rig.use({ home, stops: () => [] });
  const first = step(1), across = step(7);
  assert.ok(Math.abs(first.x - across.x) > 5 && Math.abs(first.length() - across.length()) > 1, 'a visible arc, even with no events');
  rig.attend(); close(across.distanceTo(step(1)), 0);
  rig.turn(0, 0);
  close(across.distanceTo(step(1)), 0);
  rig.turn(70, 0);
  const turned = step(2);
  assert.ok(turned.distanceTo(across) > 4);
  close(turned.distanceTo(step(5)), 0);
  assert.equal(rig.mode, 'hand');
  for (const mode of ['follow', 'go']) {
    rig.fly(home, { mode });
    close(step(10).distanceTo(step(35)), 0);
    assert.equal(rig.mode, mode);
  }
  // The phone's fitted view can lie farther back than the zoom limit.
  rig.use({ home, limits: { dist: [2, 20] } });
  const fitted = step(6);
  rig.turn(0, 0);
  close(fitted.distanceTo(step(1)), 0);
  const view = { tx: 0.5, ty: 0.4 };
  rig.zoom(1.2, 0, 0, view);
  close(fitted.distanceTo(step(1)), 0);
  rig.zoom(0.9, 0, 0, view);
  assert.ok(Math.abs(step(1).length() - 27) < 0.001);
  rig.zoom(0.5, 0, 0, view); step(1);
  rig.zoom(3, 0, 0, view);
  assert.ok(Math.abs(step(1).length() - 20) < 0.001);
  const calm = new Rig({ calm: true });
  calm.use({ home, stops: () => [{ goal: () => ({ ...home(), az: 1 }) }] });
  for (let i = 0; i < 900; i++) calm.frame(1 / 30, camera, area);
  close(camera.position.x, 0); close(camera.position.length(), 30);
});

test('reduced motion: the eye is there at once and does not sway', () => {
  const area = { w: 800, h: 600, free: [0, 0, 800, 600] }, camera = new THREE.PerspectiveCamera(),
    home = () => ({ at: [0, 0, 0], az: 0, el: 0.4, dist: 30 });
  const rig = new Rig({ still: true }); rig.use({ home, stops: () => [{ goal: home }] }); const seen = new Set();
  const look = () => { rig.frame(1 / 60, camera, area); return camera.position.toArray().map((x) => x.toFixed(4)).join(); };
  for (let i = 0; i < 9000; i++) seen.add(look()); assert.equal(seen.size, 1, 'the eye moved although nobody asked');
  rig.fly(() => ({ at: [9, 0, 0], az: 1, el: 0.4, dist: 8 })); const first = look(); for (let i = 0; i < 200; i++) assert.equal(look(), first);
});
test('reduced motion: in the example world nothing travels or sways, and every fact is still there', () => {
  /** Plays a stretch of the sample day. Answers how often a place changed without news, and whether what is drawn still moved at the end. */
  const play = (still) => {
    const steps = day.slice(4, 24), finished = finishedWork(steps[0].finished), scene = new THREE.Scene(), about = { look: 'dark', still, tall: false, finished };
    const k = new Kit({ scene, ...about }), world = start.create({ THREE, scene, kit: k, ...about }); let travelled = 0;
    const picture = () => { tick(k); world.frame(k.dt, k.t); k.flush(); };
    const places = () => JSON.stringify(world.things().map((t) => [t.id, t.at ?? null]));
    const drawn = () => { const out = []; scene.traverse((o) => { if (o.isInstancedMesh) out.push(...o.instanceMatrix.array.slice(0, o.count * 16)); }); return out.join(); };
    for (const { state, flows, moments } of steps) {
      world.show(state, { work: state.work, flows, moments, past: state.past, fast: false, instant: state === steps[0].state }); picture(); const first = places();
      const there = new Set(world.things().map((t) => t.id)); for (const x of [...state.tasks, ...state.agents]) assert.ok(there.has(x.id), x.id);
      for (let i = 0; i < 90; i++) { picture(); if (places() !== first) travelled++; }
    }
    for (let i = 0; i < 300; i++) picture(); const last = drawn(); for (let i = 0; i < 30; i++) picture(); return { travelled, sways: drawn() !== last };
  };
  assert.deepEqual(play(true), { travelled: 0, sways: false }); const usual = play(false); assert.ok(usual.travelled > 100 && usual.sways, 'without it things do move');
});
test('in the example world an agent circles over its task, and what its label hangs on rests', () => {
  const { state, flows, finished: done } = moments.busy, finished = finishedWork(done), scene = new THREE.Scene();
  const about = { look: 'dark', still: false, tall: false, finished }, k = new Kit({ scene, ...about });
  const world = start.create({ THREE, scene, kit: k, ...about });
  world.show(state, { work: state.work, flows, moments: [], past: null, fast: false, instant: true });
  const look = () => { tick(k); world.frame(k.dt, k.t); k.flush(); return world.things().filter((t) => t.id.startsWith('agent:')).map(({ at, anchor }) =>
    ({ at: { ...at }, anchor: { ...anchor } })); };
  look(); const first = look(); for (let i = 0; i < 60; i++) look(); const last = look(); assert.equal(first.length, state.agents.length);
  assert.deepEqual(last.map((t) => t.anchor), first.map((t) => t.anchor)); assert.ok(first.every((t) => Number.isFinite(t.anchor.x)));
  assert.ok(first.some((t, i) => t.at.x !== last[i].at.x), 'the agents themselves circle');
});
test('a state a little later is the same scene, another hour is not', () => {
  const s = (time, stations, more = {}) => ({ time, past: false, project: { key: 'p' }, done: { count: 5 },
    tasks: stations.map((station, i) => ({ id: `task:X-${i}`, station })), ...more }), a = s(0, ['idea', 'build']);
  assert.ok(sameScene(a, s(6e4, ['refine', 'build']))); assert.ok(!sameScene(a, s(36e5, ['refine', 'build'])));
  assert.ok(!sameScene(a, s(6e4, ['idea', 'build'], { project: { key: 'q' } })));
});
