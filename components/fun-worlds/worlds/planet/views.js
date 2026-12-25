// views.js: where the eye stands for each thing, and what the planet hides from it. Pure: poses as the stage wants them, no three.js.
import { DECK, GATE, NEEDS, PLAZAS, R, RAD, TRACK, dirOf, placeOf, pointAt } from './places.js';

const SIGHT = (R - 0.12) ** 2,
  RIM = (R + DECK) * Math.sin(TRACK * RAD),
  clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));

/** Is a point behind the planet for the eye, or so far round its edge that from below one sees nothing of it but its height? */
export function hidden(eye, point) {
  const x = point.x - eye.x,
    y = point.y - eye.y,
    z = point.z - eye.z,
    far = Math.hypot(x, y, z),
    eyes = eye.x * eye.x + eye.y * eye.y + eye.z * eye.z,
    edge = -(x * point.x + y * point.y + z * point.z) / far / Math.hypot(point.x, point.y, point.z);
  if (eye.y < 0 && eyes > 324 && edge < 0.2) return true;
  const along = -(x * eye.x + y * eye.y + z * eye.z) / far,
    near = eyes - along * along;
  if (along <= 0 || near >= SIGHT) return false;
  return far > along - Math.sqrt(SIGHT - near) + 0.1;
}
/** Is a train there behind the planet, or so little over its far side that robots and houses stand before it? */
export function trainHidden(eye, point) {
  const { x, y, z } = point,
    far = Math.hypot(x - eye.x, y - eye.y, z - eye.z),
    past = (x * (x - eye.x) + y * (y - eye.y) + z * (z - eye.z)) / far; // how far beyond the edge of the planet
  return hidden(eye, point) || (past > 1.5 && x * x + y * y + z * z - past * past < (R + 0.9) ** 2);
}
/** The first sight: on a wide page the whole planet; on a phone the whole width of the railway with a train on it and all of the front down to the gate,
 * more from above, so that the yards are deep. */
const homeView = (tall) =>
  tall
    ? {
        az: 0,
        el: 0.72,
        holds: [
          [-RIM, 3.4, 0, 0.95],
          [RIM, 3.4, 0, 0.95],
          [0, 10.8, 0, 0.3],
          [0, -3, 5, 0.3],
        ],
        room: 1.02,
      }
    : {
        az: 0,
        el: 0.53,
        holds: [
          [0, -0.2, 0, 8.4],
          [0, 11.6, 0, 0.3],
        ],
        room: 1,
      };
/**
 * The eye stands downhill from a place and looks up at it, so whoever is there stands upright, with the sky behind. below: degrees off the plumb line.
 */
function before({ p, a }, h, dist, tall, below = 62) {
  const { x, y, z } = pointAt(p, a, h),
    turn = p < 50 && a > 40 ? 0.4 : 0.9; // the station house stands before the right side of the village: there one looks past it from the middle
  return { at: [x, y, z], az: a * turn * RAD, el: clamp(90 - p - below, -75, 60) * RAD, dist: tall ? dist * 1.25 : dist };
}
/**
 * The view of a thing. where(id): its point, or null; day(id): { a, wide } of the stripe of a day, or null. Null: the stage finds a view by itself.
 */
export function viewOf(id, { tall, where, day }) {
  if (id === null) return homeView(tall);
  if (id === 'station:version') {
    const { x, y, z } = pointAt(PLAZAS.version.p, PLAZAS.version.a, 1);
    return { at: [x, y, z], az: 0, el: 0.42, dist: 17 };
  }
  if (id === 'station:done') return before(GATE, 0.6, 12, tall);
  if (id === 'done') return { az: -0.45, el: -0.3, holds: [[0, 0, 0, 8.4]] };
  if (id === 'needs') return before(NEEDS, 1, 11, tall);
  if (id.startsWith('day:')) {
    const d = day(id);
    if (!d) return null;
    const { x, y, z } = dirOf(100, d.a);
    return { at: [x * 5, y * 5, z * 5], az: d.a * RAD, el: -0.62, dist: (tall ? 30 : 22) + Math.min(9, d.wide * 0.25) };
  }
  const yard = id.startsWith('station:') && PLAZAS[id.slice(8)];
  if (yard) return before(yard, 0.5, 9 + yard.r * 2.2, tall);
  const point = where(id),
    q = point && placeOf(point);
  if (!q) return null;
  if (id === 'landing' || id === 'station:landing') return before({ p: q.p, a: q.a - 6 }, 0.8, 12, tall, 56);
  const [h, dist] = id.startsWith('agent:') ? [0.55, 8] : q.p > TRACK + 3 && q.h < 1 ? [0.3, 8] : [0.55, 9];
  return before(q, h, dist, tall);
}
/** The eye stands over the ground: a pose that would be inside goes back until it is out. */
export function overGround(pose) {
  for (let i = 0; i < 24; i++) {
    const c = Math.cos(pose.el) * pose.dist,
      x = pose.at[0] + c * Math.sin(pose.az),
      y = pose.at[1] + Math.sin(pose.el) * pose.dist,
      z = pose.at[2] + c * Math.cos(pose.az);
    if (Math.hypot(x, y, z) > R + 1.6) return;
    pose.dist += 0.5;
  }
}
