// whale-shape.js: the whale, 10 long, head towards +x. u runs from the nose (0) to the tail (1), a around the body from the back (0).
import { BufferAttribute, BufferGeometry } from 'three';
import { dice } from '../../stage/kit/ease.js';
import { Clay, TAU, add, cross, sub, unit } from './clay.js';

const { abs, cos, max, min, pow, sin, sqrt } = Math;
const AT = [0, 0.02, 0.06, 0.13, 0.22, 0.34, 0.46, 0.58, 0.7, 0.81, 0.91, 1];
const BACK = [0.02, 0.2, 0.34, 0.5, 0.68, 0.84, 0.9, 0.82, 0.62, 0.42, 0.28, 0.17];
const BELLY = [0.04, 0.38, 0.66, 0.92, 1.1, 1.1, 0.92, 0.7, 0.48, 0.32, 0.22, 0.14];
const SIDE = [0.03, 0.36, 0.62, 0.86, 1.04, 1.1, 1.02, 0.84, 0.58, 0.34, 0.18, 0.09];

/** A soft line through the measures of the body (cubic Hermite). */
function measure(table, u) {
  const last = AT.length - 1; let k = 0; while (k < last - 1 && u > AT[k + 1]) k++;
  const slope = (j) => (j <= 0 ? (table[1] - table[0]) / (AT[1] - AT[0]) * 0.6
    : j >= last ? (table[j] - table[j - 1]) / (AT[j] - AT[j - 1]) : (table[j + 1] - table[j - 1]) / (AT[j + 1] - AT[j - 1]));
  const h = AT[k + 1] - AT[k], t = (u - AT[k]) / h, t2 = t * t, t3 = t2 * t;
  return max(0.01, (2 * t3 - 3 * t2 + 1) * table[k] + (t3 - 2 * t2 + t) * h * slope(k) + (3 * t2 - 2 * t3) * table[k + 1] + (t3 - t2) * h * slope(k + 1));
}
/** A place on the skin. */
export function skin(u, a) {
  const c = cos(a), s = sin(a), y = c > 0 ? measure(BACK, u) * c : measure(BELLY, u) * c * (0.94 + 0.06 * abs(c));
  return [5 - u * 10, y + 0.1 * sin(u * Math.PI), measure(SIDE, u) * s * (1 - 0.1 * max(0, c))];
}
function outward(u, a) {
  const e = 0.004, n = unit(cross(sub(skin(min(1, u + e), a), skin(max(0, u - e), a)), sub(skin(u, a + 0.01), skin(u, a - 0.01))));
  return n[1] * cos(a) + n[2] * sin(a) < 0 ? n.map((v) => -v) : n;
}

const FIN = 1, EYE = 2;                                             // aBody.z: 0 is skin
/** A fin or a fluke: a thin blade from its root outwards. wide(t), sweep(t): its width and how far it leans back at t; u: where it sits; flap: -1, 0, 1. */
function blade(clay, { root, out, back, length, wide, sweep, thick, u, flap = 0 }) {
  const n = unit(cross(out, back));
  for (const side of [1, -1]) {
    clay.sheet(12, 5, (t, v) => {
      const lens = thick * (1 - t * 0.8) * sqrt(max(0, 1 - pow(abs(v - 0.4) / 0.6, 2))) * side;
      const p = add(add(root, out, t * length), back, (v - 0.32) * wide(t) + sweep(t));
      return [add(p, n, lens), unit(add([n[0] * side, n[1] * side, n[2] * side], back, (v - 0.4) * 0.5)), [u, 0.5 + v * 0.5, FIN, t * flap]];
    });
  }
}
/** aBody: u, a, part, flap. */
export function whaleBody() {
  const c = new Clay(4);
  c.sheet(72, 32, (u, v) => [skin(u, v * TAU), outward(max(0.004, u), v * TAU), [u, v * TAU, 0, 0]]);
  for (const z of [1, -1]) {
    blade(c, { root: [2.2, -0.42, 0.86 * z], out: unit([-0.28, -0.42, 0.9 * z]), back: unit([-1, 0.05, -0.2 * z]), length: 3.1,
      wide: (t) => 0.86 * (1 - 0.72 * t * t) * (t > 0.92 ? 1 - (t - 0.92) * 9 : 1), sweep: (t) => 0.85 * t * t, thick: 0.1, u: 0.28, flap: z });
    blade(c, { root: [-4.8, 0.02, 0.03 * z], out: unit([-0.12, 0.24, z]), back: [-1, 0, 0], length: 1.75,
      wide: (t) => 1.05 * (1 - t) ** 0.62 + 0.03, sweep: (t) => 0.95 * t ** 1.5 - 0.12, thick: 0.09, u: 0.985 });
    const [x, y, side] = skin(0.19, z * 1.93); c.ball([x, y, side * 0.985], 0.095, 8, 12, [0.19, 0, EYE, 0]);
  }
  blade(c, { root: [-1.55, 0.78, 0], out: unit([-0.55, 1, 0]), back: [-1, -0.25, 0], length: 0.55, wide: (t) => 0.8 * (1 - t) + 0.06,
    sweep: (t) => 0.3 * t, thick: 0.06, u: 0.66 });
  return c.geometry({ aBody: 4 });
}

/** How far along the body the light number i of n sits; the lights fill up from the nose to the tail. */
export const lightAlong = (i, n) => 0.035 + 0.93 * pow((i + 0.5) / n, 0.94);
/** One small light for each test file, in lines along the body. aLight: u, number, chance. */
export function whaleLights(n) {
  const rows = max(5, Math.round(sqrt(n / 2.1)) | 1), chance = dice(1127), g = new BufferGeometry();
  const place = new Float32Array(n * 3), normal = new Float32Array(n * 3), light = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    const a = ((i % rows) + 0.5 + (Math.floor(i / rows) % 2) * 0.5) / rows * TAU + (chance() - 0.5) * 0.05, u = lightAlong(i, n) + (chance() - 0.5) * 0.006;
    const out = outward(u, a); place.set(add(skin(u, a), out, 0.02), i * 3); normal.set(out, i * 3); light.set([u, i, chance()], i * 3);
  }
  for (const [name, a] of [['position', place], ['normal', normal], ['aLight', light]]) g.setAttribute(name, new BufferAttribute(a, 3));
  return g;
}
