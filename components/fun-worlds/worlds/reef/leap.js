// leap.js: the numbers of the great leap. When a landing is through, the whale breaks through the surface, its lights run off and curl into pearls,
// one for each landed task; the pearls sink to where they wait for their acceptance, and later each sinks to its place on the coral.
// Pure: places, times and counts, so they can be tested without a browser. Times are seconds of the story, `rate` of them pass in one second.
import { TAU, clamp, mix, smooth } from '../../stage/kit/ease.js';

export const BREAKS = 2, SHEDS = 2.1, RUNS = 0.95, FORMS = [3.5, 4.7], SINKS = 4.9, DOOR = 4.6, OVER = 12;
export const rateOf = (fast) => (fast ? 9 : 1);                    // in the replay the same story takes little more than a second
export const FALL = 5, SETTLE = 4.4;                                // how long a pearl sinks to where it waits, and from there to the coral
export const MOST = 32;                                               // so many streams of light can be told apart; more pearls than that share them

// The middle of the whale in the leap: [time, x, y, z, pitch, yaw, roll] in degrees. Pitch 180 looks to the left, 90 up, 0 to the right. It gathers
// under the light, rises, stands out of the water beside the golden door and falls over to the right. From there it only glides: down, away from the eye
// behind the reef, and round to the left, where it slowly rises into its sleep. Yaw -90 looks away from the eye; roll 180 keeps the back up on that way.
const WIDE = [[0, 8.2, 15, -5.5, 178, 11, 0], [0.6, 9.2, 13, -6.4, 163, 6, 0], [1.3, 7, 12.3, -7.8, 135, 0, 0], [2, 3.7, 14.4, -8.8, 121, 0, 0],
  [2.8, 1.6, 27.1, -9, 111, -18, 12], [3.4, 2.6, 30.1, -9.5, 65, -44, 44], [3.85, 4.1, 28.7, -10, 12, -54, 80],
  [4.5, 6.7, 22.2, -11.5, -31, -42, 133], [5, 8.3, 16.8, -12, -41, -32, 155],
  [5.9, 10.4, 11.2, -14, -20, -46, 160], [7.2, 12.6, 9.4, -18, -28, -85, 180], [8.8, 13, 10, -20, -42, -132, 180], [10.4, 12.8, 11.8, -17, -58, -168, 180],
  [12, 12.5, 13, -14, -69, -190, 180]];
const TALL = [[0, 0.8, 35.8, -4, 178, 11, 0], [0.6, 1.8, 33.2, -5, 162, 6, 0], [1.3, 2.4, 31.8, -6, 134, 0, 0], [2, 2.2, 34.6, -7, 115, 0, 0],
  [2.8, 0.3, 43.8, -7.5, 102, -24, 12], [3.4, 0, 46, -8, 65, -50, 44], [3.85, 0.4, 45, -8.8, 12, -64, 80],
  [4.5, 1.3, 40.2, -10, -31, -59, 133], [5, 1.5, 35.6, -11, -41, -55, 155],
  [5.9, 0, 30.8, -13.4, -20, -80, 165], [7.2, -3.4, 30, -16, -32, -112, 180], [8.8, -7, 30.8, -16, -46, -146, 180], [10.4, -9, 32.2, -14.4, -58, -172, 180],
  [12, -9.4, 33, -13, -69, -190, 180]];
export const leapOf = (tall) => (tall ? TALL : WIDE);
const NAMES = ['time', 'x', 'y', 'z', 'pitch', 'yaw', 'roll'];

/** Where the whale is and how it lies at a time of the leap, on a soft line through the keys. */
export function leapAt(keys, time, out) {
  const last = keys.length - 1, t = clamp(time, keys[0][0], keys[last][0]); let i = 0; while (i < last - 1 && t > keys[i + 1][0]) i++;
  const a = keys[i], b = keys[i + 1], h = b[0] - a[0], k = (t - a[0]) / h, before = keys[i - 1] ?? a, after = keys[i + 2] ?? b;
  for (let c = 1; c < NAMES.length; c++) {
    const m = i ? (b[c] - before[c]) / (b[0] - before[0]) * h : 0, n = i < last - 1 ? (after[c] - a[c]) / (after[0] - a[0]) * h : 0, d = b[c] - a[c];
    out[NAMES[c]] = a[c] + k * (m + k * (3 * d - 2 * m - n + k * (m + n - 2 * d)));
  }
  return out;
}

/** Where the lights curl together: exactly n places in the clear water beside the back of the whale, in rows that hang from the light. */
export function curls(n, tall) {
  const across = tall ? (n > 6 ? 4 : 3) : Math.max(3, Math.ceil(Math.sqrt(n * 1.6))), step = (tall ? 2.1 : 2.3) / Math.max(1, across / 5), out = [];
  for (let i = 0; i < n; i++) {
    const row = Math.floor(i / across), inRow = Math.min(across, n - row * across), x = (i % across) - (inRow - 1) / 2;
    const down = row * step * (tall ? 0.62 : 0.9) + Math.abs(x) * 0.22, z = (i % 2) * 0.7 - row * 0.3;
    out.push(tall ? [6 + x * step * 0.7, 40.3 - down, z] : [12.4 + x * step, 21.4 - down, 0.4 + z]);
  }
  return out;
}
/** The same places, dealt out anew, so that the one with the highest home gets the highest place: then all sink about as far. homes: their heights. */
export function fitting(places, homes) {
  const high = (heights) => heights.map((y, i) => [y, i]).sort((a, b) => b[0] - a[0] || a[1] - b[1]).map(([, i]) => i), to = high(homes), out = [];
  high(places.map((p) => p[1])).forEach((from, k) => { out[to[k]] = places[from]; }); return out;
}
/** When pearl i of n lets go: one after the other, but however many there are, the last one does not wait long. */
export const leaves = (i, n) => SINKS + (n > 1 ? i / (n - 1) * Math.min(1.7, 0.2 * (n - 1)) : 0);

/** What hangs under the whale keeps its place in `from`, which moves softly towards `to`; `at` is only told, for somebody else pulls at it too. */
export function clinging(from, to, at, dt) { const k = 1 - Math.exp(-6 * dt); for (const c of ['x', 'y', 'z']) at[c] = from[c] += (to[c] - from[c]) * k; }

/** A coin in water: from one place down to another, swaying less and less. k: 0..1 */
export function sinking(k, from, to, seed, out) {
  const s = smooth(k), calm = Math.sin(Math.min(1, k * 4) * Math.PI / 2) * (1 - k) ** 0.8, a = k * TAU * 2.4 + seed * TAU;
  const wide = 0.95 * calm, fall = 1 - (1 - k) ** 1.5;
  out.x = mix(from.x, to.x, s) + Math.sin(a) * wide; out.z = mix(from.z, to.z, s) + Math.cos(a * 0.8) * wide * 0.5;
  out.y = mix(from.y, to.y, fall) + Math.abs(Math.cos(a)) * 0.3 * calm; return out;
}
const AHEAD = { x: 0, y: 0, z: 1 };
/** From where it waited to its place on the coral: down in front of the reef in one long swaying line, and onto its place from above and from the side
 *  of the eye, so that no coral hides the last of it. eye: the direction from the place to the eye, of length 1. */
export function settling(k, from, to, seed, out, eye = AHEAD) {
  const s = smooth(k, 0, 0.92), calm = Math.sin(Math.min(1, k * 4) * Math.PI / 2) * (1 - smooth(k, 0.6, 0.97)), a = k * TAU * 2.6 + seed * TAU;
  const front = 6.5 * smooth(k, 0, 0.55) * (1 - smooth(k, 0.8, 1));
  out.x = mix(from.x, to.x, s) + Math.sin(a) * 0.9 * calm + eye.x * front; out.z = mix(from.z, to.z, s) + Math.cos(a * 0.8) * 0.4 * calm + eye.z * front;
  out.y = mix(from.y, to.y, k ** 1.15) + (1 - k) * k * 5 * smooth(k, 0.3, 0.8) + Math.abs(Math.cos(a)) * 0.35 * calm + eye.y * front; return out;
}

/**
 * What became of the landing `was`, now that `state` is told: null while it goes on (a newer one may stand before it),
 * else { landed, dropped }: the numbers of the tasks it brought in (they wait for their acceptance or are among the finished ones already), or that it
 * was given up. A task that is gone without being finished was closed. book: the finished work of the stage.
 */
export function outcome(was, state, book) {
  if (!was || was.key === state.landing?.key) return null; const open = new Map(state.tasks.map((t) => [t.key, t.station]));
  if (was.tasks.some((key) => open.get(key) === 'landing')) return null;
  const landed = was.tasks.filter((key) => (open.has(key) ? open.get(key) === 'accept' : book.get(key))); return { landed, dropped: !landed.length };
}
