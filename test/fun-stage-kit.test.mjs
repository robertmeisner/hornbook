// The pure helpers: ways, travellers, journeys, pointing, poses and the clock of the stage.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { eye, fit, freeArea, axes, between, turnTo } from '../components/fun-worlds/stage/camera-pose.js';
import { Cast } from '../components/fun-worlds/stage/kit/cast.js';
import { glide, hash, near, smooth, spring } from '../components/fun-worlds/stage/kit/ease.js';
import { makePath, travellers } from '../components/fun-worlds/stage/kit/path.js';
import { around, farFromLine } from '../components/fun-worlds/stage/pointing.js';
import { sameScene } from '../components/fun-worlds/stage/same-scene.js';
import { Pace } from '../components/fun-worlds/stage/stage-pace.js';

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
test('reduced motion: nothing travels', () => { const c = cast({ still: true }); c.sync([task('t', 'a')], true); c.sync([task('t', 'b')]);
  assert.equal(c.get('t').trip, null); });

test('pointing: the small thing in front of the big one, a line, nothing out of reach', () => {
  const spots = [{ id: 'big', x: 100, y: 100, r: 80 }, { id: 'small', x: 120, y: 100, r: 8 }, { id: 'line', x: 0, y: 0, r: 2, line: [300, 0, 300, 200] }];
  assert.equal(around(spots, 121, 101, 9)[0].id, 'small'); assert.equal(around(spots, 60, 100, 9)[0].id, 'big');
  assert.equal(around(spots, 304, 90, 9)[0].id, 'line'); assert.equal(around(spots, 600, 600, 9).length, 0);
  assert.deepEqual(around(spots, 121, 101, 26).map((s) => s.id), ['small', 'big']); close(farFromLine(5, 5, [0, 0, 10, 0]), 5);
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

test('a slow computer gets coarser pictures, a fast one keeps the fine ones', () => {
  const run = (gap) => { const p = new Pace(); for (let t = 1; t < 12000; t += gap) p.next(t); return p; }; assert.equal(run(16.7).quality, 1);
  assert.ok(run(40).quality < 1); assert.ok(run(16.7).fps > 55);
});
test('reduced motion rests, but wakes when something happens', () => {
  const p = new Pace(true), count = (from, to) => { let n = 0; for (let t = from; t < to; t += 16.7) if (p.next(t)) n++; return n; }; count(1, 200);
  const calm = count(200, 1200); p.wake(1); const awake = count(1200, 2200); assert.ok(calm < 16 && awake > 50);
});
test('a state a little later is the same scene, another hour is not', () => {
  const s = (time, stations, more = {}) => ({ time, past: false, project: { key: 'p' }, done: { count: 5 },
    tasks: stations.map((station, i) => ({ id: `task:X-${i}`, station })), ...more }), a = s(0, ['idea', 'build']);
  assert.ok(sameScene(a, s(6e4, ['refine', 'build']))); assert.ok(!sameScene(a, s(36e5, ['refine', 'build'])));
  assert.ok(!sameScene(a, s(6e4, ['idea', 'build'], { project: { key: 'q' } })));
});
