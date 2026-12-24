// path.js: ways through a world. Pure: points are plain { x, y, z } or [x, y, z]; the answers are written into what the caller hands in.

const xyz = (p) => (Array.isArray(p) ? p : [p.x, p.y, p.z]);

/**
 * A way through the given points, measured so that equal steps are equally long.
 * `round`: a soft curve through the points (default) or straight pieces. `per`: pieces between two points.
 */
export function makePath(points, { round = true, per = 14 } = {}) {
  const p = points.map(xyz), n = p.length;
  if (n < 2) throw new Error('a path needs two points');
  const row = [];
  for (let i = 0; i < n - 1; i++) {
    const a = p[Math.max(0, i - 1)], b = p[i], c = p[i + 1], d = p[Math.min(n - 1, i + 2)];
    for (let j = 0; j < (round ? per : 1); j++) {
      const t = j / per;
      row.push(round ? [0, 1, 2].map((q) => curve(a[q], b[q], c[q], d[q], t)) : b);
    }
  }
  row.push(p[n - 1]);
  const count = row.length, places = new Float32Array(count * 3), far = new Float32Array(count);
  row.forEach((q, i) => {
    places.set(q, i * 3);
    if (i) far[i] = far[i - 1] + Math.hypot(q[0] - row[i - 1][0], q[1] - row[i - 1][1], q[2] - row[i - 1][2]);
  });
  return new Path(places, far, count);
}

/** Catmull-Rom with half tension: passes through b and c. */
function curve(a, b, c, d, t) {
  return b + 0.5 * t * (c - a + t * (2 * a - 5 * b + 4 * c - d + t * (3 * (b - c) + d - a)));
}

export class Path {
  constructor(places, far, count) { this.places = places; this.far = far; this.count = count; this.length = far[count - 1]; }

  /** The piece in which the share k (0..1) of the way lies, and how far into it. */
  #piece(k) {
    const goal = Math.min(1, Math.max(0, k)) * this.length;
    let lo = 0, hi = this.count - 1;
    while (hi - lo > 1) { const m = (lo + hi) >> 1; if (this.far[m] <= goal) lo = m; else hi = m; }
    return [lo, (goal - this.far[lo]) / (this.far[hi] - this.far[lo] || 1)];
  }

  /** The place at share k of the way, written into `out` (anything with x, y, z). */
  at(k, out) {
    const [i, f] = this.#piece(k), p = this.places, a = i * 3;
    out.x = p[a] + (p[a + 3] - p[a]) * f; out.y = p[a + 1] + (p[a + 4] - p[a + 1]) * f; out.z = p[a + 2] + (p[a + 5] - p[a + 2]) * f;
    return out;
  }

  /** The direction of travel at share k, one long. */
  ahead(k, out) {
    const [i] = this.#piece(k), p = this.places, a = i * 3, x = p[a + 3] - p[a], y = p[a + 4] - p[a + 1], z = p[a + 5] - p[a + 2],
      l = Math.hypot(x, y, z) || 1;
    out.x = x / l; out.y = y / l; out.z = z / l;
    return out;
  }
}

/**
 * Where the things of a stream are right now: `n` of them, evenly spread, going round and round. Calls each(k, i) with the share of the way.
 * `speed`: shares of the way per second. A stream that carries what went along it in the last hour is honest as long as n is that number.
 */
export function travellers(n, t, speed, each) {
  const run = t * speed;
  for (let i = 0; i < n; i++) { const k = (i / n + run) % 1; each(k < 0 ? k + 1 : k, i); }
}
