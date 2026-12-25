// coral.js: heads of coral: a skeleton, and a place on it for every polyp. One polyp is one finished task. Pure apart from the geometry it answers with.
import { dice } from '../../stage/kit/ease.js';
import { Clay, GOLDEN, TAU, add, bend, sub, unit } from './clay.js';

const { PI, abs, acos, ceil, cos, max, min, sin, sqrt } = Math;

// Each form kneads its skeleton into the clay and answers with `n` spots: [place, direction], from the middle outwards.
const FORMS = {
  branch: (c, n, s, r, turn) => arms(c, n, s, r, turn, false),
  fan: (c, n, s, r, turn) => arms(c, n, s, r, turn, true),
  dome(c, n, s, r, turn) {
    const flat = 0.78, spots = [];
    c.sheet(9, 20, (u, v) => {
      const a = u * 1.62, b = v * TAU, w = s * (1 + 0.05 * sin(b * 5 + u * 9 + turn)), d = [sin(a) * cos(b), cos(a), sin(a) * sin(b)];
      return [[d[0] * w, d[1] * w * flat, d[2] * w], unit([d[0], d[1] / flat, d[2]])];
    });
    for (let k = 0; k < n; k++) {
      const y = 1 - (k + 0.5) / n * 0.92, q = sqrt(1 - y * y), a = k * GOLDEN + turn, d = [q * cos(a), y, q * sin(a)];
      spots.push([[d[0] * s * 1.02, d[1] * s * flat * 1.02, d[2] * s * 1.02], unit([d[0], d[1] / flat, d[2]])]);
    }
    return spots;
  },
  tubes(c, n, s, r, turn) {
    const per = 7, m = max(5, ceil(n / per)), spots = [];
    for (let k = 0; k < m; k++) {
      const q = s * 0.92 * sqrt((k + 0.3) / m), a = k * GOLDEN + turn, tall = s * (1.5 - 0.95 * q / s) * (0.75 + r() * 0.4), w = 0.17 + 0.05 * s;
      const foot = [cos(a) * q, 0, sin(a) * q], rim = [foot[0] * 1.25, tall, foot[2] * 1.25];
      c.tube(bend(foot, [foot[0], tall * 0.5, foot[2]], rim, 4), [0.8, 0.7, 0.8, 0.95, 1.2].map((x) => x * w), 8);
      for (let j = 0; j < per && spots.length < n; j++) {
        const g = j / min(per, n) * TAU; spots.push([[rim[0] + cos(g) * w * 1.2, tall, rim[2] + sin(g) * w * 1.2], unit([cos(g) * 0.8, 1, sin(g) * 0.8])]);
      }
    }
    return spots;
  },
  table(c, n, s, r, turn) {
    const h = s * 0.62, spots = [], edge = (a, u) => u * s * 1.28 * (1 + 0.07 * sin(a * 4 + turn) * u);
    c.tube([[0, 0, 0], [0, h * 0.5, 0], [0, h * 0.92, 0]], [0.36 * s, 0.18 * s, 0.34 * s], 9);
    c.sheet(6, 24, (u, v) => { const a = v * TAU, w = edge(a, u);
      return [[w * cos(a), h + 0.16 * u * u - 0.02, w * sin(a)], unit([-0.25 * u * cos(a), 1, -0.25 * u * sin(a)])]; });
    c.sheet(3, 24, (u, v) => { const a = v * TAU, w = edge(a, u);
      return [[w * cos(a), h + 0.16 * u * u - 0.15 * (1 - u * 0.7), w * sin(a)], [0.3 * cos(a), -1, 0.3 * sin(a)]]; });
    for (let k = 0; k < n; k++) {
      const q = sqrt((k + 0.5) / n), a = k * GOLDEN + turn;
      spots.push([[q * s * 1.2 * cos(a), h + 0.16 * q * q + 0.03, q * s * 1.2 * sin(a)], unit([(r() - 0.5) * 0.4, 1, (r() - 0.5) * 0.4])]);
    }
    return spots;
  },
};
/** Arms with twigs: all around, or side by side as a fan. Bare arms fill out a quiet day; only finished tasks carry a polyp. */
function arms(c, n, s, r, turn, fan) {
  const per = 5, m = max(fan ? 7 : 6, ceil(n / per)), spots = [], thick = 0.8 + s * 0.25;
  for (let k = 0; k < m; k++) {
    const f = (k + 0.5) / m, tilt = fan ? (f - 0.5) * 2.5 : acos(1 - 0.82 * f), a = fan ? turn : k * GOLDEN + turn;
    const long = s * (fan ? 1.5 - abs(f - 0.5) * 0.9 : 1.3 - 0.45 * f) * (0.85 + r() * 0.3), d = [sin(tilt) * cos(a), cos(tilt), sin(tilt) * sin(a)];
    const tip = d.map((v) => v * long), path = bend([d[0] * 0.1, 0, d[2] * 0.1], [tip[0] * 0.62, tip[1] * 0.3, tip[2] * 0.62], tip, 5);
    c.tube(path, [0.17, 0.13, 0.11, 0.09, 0.07, 0.05].map((v) => v * thick), 5); if (spots.length < n) spots.push([tip, unit(sub(tip, path[4]))]);
    for (let j = 0; j < per - 1 && spots.length < n; j++) {
      const from = path[2 + (j % 3)], way = j % 2 ? 1 : -1;
      const side = fan ? unit([cos(a) * way, 0.9, sin(a) * way]) : unit(add(d, [r() - 0.5, r() * 0.7, r() - 0.5], 1.7));
      const l = s * (0.22 + r() * 0.2), end = add(from, side, l);
      c.tube([from, add(add(from, side, l * 0.55), [0, 0.03, 0]), end], [0.07, 0.055, 0.04], 4); spots.push([end, side]);
    }
  }
  return spots;
}

/**
 * heads (planReef of places.js) → { geometry, polyps: [{ at, dir, head }] }, the polyps in the order of the finished tasks.
 * aHead: middle of its head. aGrow: number of its first task, how many tasks, height 0..1, age 0..1.
 */
export function corals(heads, { origin = [0, 0, 0], scale = 1 } = {}) {
  const c = new Clay(7), polyps = [];
  for (const h of heads) {
    const chance = dice(h.seed), from = c.size, middle = [origin[0] + h.x * scale, origin[1] + h.y * scale - 0.12, origin[2] + h.z * scale];
    const spots = FORMS[h.form](c, h.count, h.size, chance, chance() * TAU), tall = h.size * 1.5;
    for (let k = from; k < c.size; k++) {
      const up = min(1, max(0, c.places[k * 3 + 1] / tall)); for (let j = 0; j < 3; j++) c.places[k * 3 + j] = c.places[k * 3 + j] * scale + middle[j];
      [...middle, h.first, h.count, up, h.age].forEach((v, j) => { c.own[k * 7 + j] = v; });
    }
    for (const [p, dir] of spots) polyps.push({ at: add(middle, p, scale), dir, head: h, middle });
  }
  return { geometry: c.geometry({ aHead: 3, aGrow: 4 }), polyps };
}

/** One polyp: seven soft petals around an eye of light. aPetal: 0 middle, 1 tip. */
export function polyp() {
  const c = new Clay(1);
  for (let k = 0; k < 7; k++) {
    const a = k / 7 * TAU, wing = (b) => c.corner([cos(b) * 0.55, 0.28, sin(b) * 0.55], unit([-cos(b), 1, -sin(b)]), [0.55]);
    const eye = c.corner([0, 0.1, 0], [0, 1, 0], [0]), l = wing(a - PI / 7), r = wing(a + PI / 7),
      tip = c.corner([cos(a) * 1.15, 0.62, sin(a) * 1.15], unit([-cos(a), 1.4, -sin(a)]), [1]);
    c.index.push(eye, r, l, l, r, tip);
  }
  return c.geometry({ aPetal: 1 });
}
