// sight.js: from where a thing is seen best when the camera goes to it, and what lies behind the hill or the whale. Pure numbers.
import { hill } from './places.js';
const ENOUGH = 1.4;

/** How far the line from the eye to `at` stays away from everything in `others` ([x, y, z, radius]); less than 0: something stands in it. */
export function clearance(at, eye, others) {
  const d = eye.map((v, i) => v - at[i]), long = d[0] ** 2 + d[1] ** 2 + d[2] ** 2; let least = Infinity;
  for (const [x, y, z, r] of others) {
    const p = [x - at[0], y - at[1], z - at[2]], k = Math.min(1, Math.max(0, (p[0] * d[0] + p[1] * d[1] + p[2] * d[2]) / long));
    least = Math.min(least, Math.hypot(p[0] - d[0] * k, p[1] - d[1] * k, p[2] - d[2] * k) - r);
  }
  return least;
}

const TURNS = [0, 0.35, -0.35, 0.7, -0.7, 1.1, -1.1, 1.6, -1.6, 2.2, -2.2], LIFTS = [0, 0.25, 0.5];
/** look: { at, az, el, dist }. The same look, turned and lifted as little as possible until nothing stands before the thing. */
export function clearest(look, others) {
  let best = look, most = -Infinity;
  for (const lift of LIFTS) for (const turn of TURNS) {
    const az = look.az + turn, el = look.el + lift, c = Math.cos(el) * look.dist;
    const eye = [look.at[0] + Math.sin(az) * c, look.at[1] + Math.sin(el) * look.dist, look.at[2] + Math.cos(az) * c];
    const worth = Math.min(ENOUGH, clearance(look.at, eye, others)) - Math.abs(turn) * 0.3 - lift * 0.5;
    if (worth > most) { most = worth; best = { ...look, az, el }; }
  }
  return best;
}

const STEPS = [1.4, 3, 5, 8, 11, 14, 18, 22, 27, 32, 38], CORAL = 1.6;
/** Does the hill of the reef lie between a place and the eye? Near the place only the hill itself counts, farther away the coral on it too. */
export function behindHill(p, e, rise) {
  const l = Math.hypot(e.x - p.x, e.y - p.y, e.z - p.z);
  for (const d of STEPS) {
    if (d > l) break; const k = d / l, y = p.y + (e.y - p.y) * k, h = hill(Math.hypot(p.x + (e.x - p.x) * k, p.z + (e.z - p.z) * k)) * rise;
    if (h > 0 && y < h + (d > 5 ? CORAL : -0.5)) return true;
  }
  return false;
}
/** Does one of the balls [x, y, z, radius] stand between a place and the eye? Those the place touches do not count. */
export function blocked(p, e, balls) {
  const dx = e.x - p.x, dy = e.y - p.y, dz = e.z - p.z, long = dx * dx + dy * dy + dz * dz;
  return balls.some(([x, y, z, r]) => {
    const k = ((x - p.x) * dx + (y - p.y) * dy + (z - p.z) * dz) / long; if (k <= 0 || k >= 1 || k * k * long < r * r * 4) return false;
    return Math.hypot(p.x + dx * k - x, p.y + dy * k - y, p.z + dz * k - z) < r * 0.85;
  });
}
