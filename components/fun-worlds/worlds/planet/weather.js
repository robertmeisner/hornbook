// weather.js: what the load of this computer is as weather, in numbers and in words, and where the clouds go. Pure.
import { R, RAD, dirOf } from './places.js';

export const MOST_CLOUDS = 13;
const clamp = (x, lo = 0, hi = 1) => Math.min(hi, Math.max(lo, x));
const SKIES = [
  [0.3, 'A clear sky'],
  [1, 'A few clouds'],
  [2, 'Snow in the air'],
  [3, 'Heavy snow'],
  [Infinity, 'A snow storm'],
];
/** computer: { load, cores } of the state, or null. many: clouds; snow and dull: 0 to 1; head and text: what it means in words. */
export function weatherOf(computer) {
  const per = Number.isFinite(computer?.load) ? Math.max(0, computer.load) / Math.max(1, computer.cores || 1) : null;
  if (per === null) return { many: 2, snow: 0, dull: 0.1, head: 'The weather', text: 'How busy the computer was is not recorded' };
  return {
    many: per < 0.3 ? 1 : Math.round(clamp(1.5 + per * 3, 2, MOST_CLOUDS)),
    snow: clamp((per - 0.9) / 2),
    dull: clamp(per / 4, 0, 0.7),
    head: SKIES.find(([below]) => per < below)[1],
    text: `This computer has work for ${per.toFixed(1)} times its ${computer.cores} cores`,
  };
}
/** Cloud i at time t: { x, y, z }. They go around the planet, low in front, where they hide nobody. h1, h2: two numbers from 0 to 1 that belong to it. */
export function cloudAt(i, t, h1, h2, out = {}) {
  const a = 75 + i * 137.5 + t * (0.8 + (i % 3) * 0.22),
    far = R + 2.2 + h2 * 1.7;
  dirOf(74 + h1 * 12 + 34 * Math.cos(a * RAD), a, out);
  out.x *= far;
  out.y *= far;
  out.z *= far;
  return out;
}
/** How much room a cloud leaves for the names, 1 to 0: it melts away while it would stand before or behind one, seen from the eye. */
export function leaves(eye, cloud, names, { wide = 2.2, soft = 1 } = {}) {
  let least = 1;
  const x = cloud.x - eye.x,
    y = cloud.y - eye.y,
    z = cloud.z - eye.z,
    far = Math.hypot(x, y, z) || 1;
  for (const n of names) {
    const u = n.x - eye.x,
      v = n.y - eye.y,
      w = n.z - eye.z,
      deep = Math.hypot(u, v, w) || 1,
      c = clamp((x * u + y * v + z * w) / far / deep, -1, 1),
      apart = Math.acos(c) * far;
    least = Math.min(least, clamp((apart - wide) / soft));
  }
  return least;
}
