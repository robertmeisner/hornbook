// lines.js: the lines along which the dragon lies: awake and asleep, beside the river and on the page of a day. Pure.
/** The line of the body from the head to the tail while it is awake. */
export const REST = {
  wide: [
    [6.6, 4.7, -1.2],
    [8.1, 5.1, -1.9],
    [9.8, 4.6, -2.7],
    [10.7, 3.1, -3.2],
    [9.9, 1.7, -3.4],
    [8.2, 1.15, -3.2],
    [6.6, 2.0, -2.9],
    [5.1, 3.2, -3.0],
    [3.5, 2.8, -3.3],
    [2.1, 1.35, -3.2],
    [0.5, 1.0, -2.8],
    [-1.0, 1.9, -2.7],
    [-2.4, 2.85, -3.0],
    [-3.9, 2.4, -3.2],
    [-4.9, 1.25, -3.1],
    [-6.0, 1.3, -2.9],
    [-7.0, 2.5, -3.2],
  ],
  tall: [
    [1.9, 5.4, -2.6],
    [3.2, 6.0, -3.2],
    [4.9, 5.6, -4.0],
    [5.9, 4.2, -4.5],
    [5.3, 2.6, -4.7],
    [3.7, 1.4, -4.5],
    [2.0, 1.8, -4.3],
    [0.9, 3.2, -4.4],
    [-0.7, 3.4, -4.6],
    [-1.9, 1.9, -4.5],
    [-3.3, 1.0, -4.1],
    [-4.9, 1.6, -4.0],
    [-5.8, 3.0, -4.4],
    [-6.2, 4.6, -5.1],
  ],
};
/** Asleep it lies curled up like a rope, its nose on its tail. */
export function curled(tall) {
  const z = tall ? -4.3 : -3.1,
    out = [[-2.3, 1.75, z + 1.25]];
  for (let i = 0; i <= 26; i++) {
    const k = i / 26,
      a = 2.3 + k * 11.2,
      rx = 1.5 + k * (tall ? 3.2 : 4.4),
      rz = 0.75 + k * 1.1;
    out.push([Math.cos(a) * rx + 0.4, 2.45 - k * 1.7 + (i ? 0 : 0.1), z + Math.sin(a) * rz]);
  }
  return out;
}
/** Where the riders sit, from the head (0) to the tail (1): on the tops of its curves. */
export const RIDERS = {
  wide: [0.6, 0.83, 0.69, 0.92, 0.55, 0.78, 0.64, 0.88, 0.74, 0.97],
  tall: [0.67, 0.87, 0.53, 0.95, 0.75, 0.83, 0.49, 0.71, 0.91, 0.79],
};

/** The part of the back that riders share when there are more of them than tops: from behind the neck to the tail. */
export const BACK = { from: 0.49, share: 0.48 };
/** Where rider i of n sits. */
export function seatOf(i, n, tall) {
  const seats = RIDERS[tall ? 'tall' : 'wide'];
  return n <= seats.length ? seats[i] : BACK.from + (BACK.share * (i + 0.5)) / n;
}

/** n points at equal distances on a soft curve through the given ones: x, y, z, x, y, z, … Answers { at, long }. */
export function lineThrough(points, n) {
  const fine = [],
    p = (i) => points[Math.min(points.length - 1, Math.max(0, i))];
  for (let i = 0; i < points.length - 1; i++) {
    const before = i ? p(i - 1) : over(p(1), p(0)),
      after = i < points.length - 2 ? p(i + 2) : over(p(i), p(i + 1));
    for (let j = 0; j < 24; j++) fine.push(between(before, p(i), p(i + 1), after, j / 24));
  }
  fine.push(points.at(-1));
  const far = [0];
  for (let i = 1; i < fine.length; i++) far.push(far[i - 1] + dist(fine[i - 1], fine[i]));
  const long = far.at(-1),
    at = new Float32Array(n * 3);
  for (let i = 0, j = 0; i < n; i++) {
    const s = (i / (n - 1)) * long;
    while (j < fine.length - 2 && far[j + 1] < s) j++;
    const k = Math.min(1, (s - far[j]) / (far[j + 1] - far[j]));
    for (let c = 0; c < 3; c++) at[i * 3 + c] = fine[j][c] + (fine[j + 1][c] - fine[j][c]) * k;
  }
  return { at, long };
}
const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]),
  over = (a, b) => b.map((x, i) => 2 * x - a[i]);
/** Between b and c on the curve through a, b, c and d, centripetal: it makes no loops where the points stand close. */
function between(a, b, c, d, k) {
  const t0 = Math.sqrt(dist(a, b)) || 1,
    t1 = Math.sqrt(dist(b, c)) || 1,
    t2 = Math.sqrt(dist(c, d)) || 1;
  return b.map((x, i) => {
    const m = ((x - a[i]) / t0 - (c[i] - a[i]) / (t0 + t1) + (c[i] - x) / t1) * t1,
      o = ((c[i] - x) / t1 - (d[i] - x) / (t1 + t2) + (d[i] - c[i]) / t2) * t1;
    return x + k * (m + k * (3 * (c[i] - x) - 2 * m - o + k * (2 * (x - c[i]) + m + o)));
  });
}

/** The same line with a point after each `step`: { at, long, marks }. marks: places on it as numbers of a point (also between two), answered as lengths. */
export function evenly(line, step, marks = []) {
  const at = [],
    far = [0];
  let next = 0;
  for (let i = 3; i < line.length; i += 3) {
    const d = Math.hypot(line[i] - line[i - 3], line[i + 1] - line[i - 2], line[i + 2] - line[i - 1]),
      was = far.at(-1);
    for (; d > 0 && next <= was + d; next += step) {
      const k = (next - was) / d;
      for (let c = 0; c < 3; c++) at.push(line[i - 3 + c] + (line[i + c] - line[i - 3 + c]) * k);
    }
    far.push(was + d);
  }
  const lengthAt = (m) => {
    const i = Math.min(far.length - 2, Math.floor(m));
    return far[i] + (far[i + 1] - far[i]) * (m - i);
  };
  return { at, long: far.at(-1), marks: marks.map(lengthAt) };
}
/** Makes a line soft where `much` of the number of a point is above 0: each time every point goes a little to the middle of its neighbours. */
export function soften(line, times, much) {
  const count = line.length / 3,
    part = Array.from({ length: count }, (_, i) => much(i) / 2);
  for (let turn = 0; turn < times; turn++)
    for (let c = 0; c < 3; c++)
      for (let i = 1, last = line[c]; i < count - 1; i++) {
        const j = i * 3 + c,
          here = line[j];
        if (part[i] > 0) line[j] = here + ((last + line[j + 3]) / 2 - here) * part[i];
        last = here;
      }
  return line;
}

/** The middle of the place beside the river: what moves to another place is turned and made smaller around it. */
const HOME = { wide: [1.85, -2.3], tall: [0.1, -3.4] };
/** The same line at another place: nest = { x, z, size }, or null for the place beside the river. */
export function placed(line, nest, tall) {
  if (!nest) return line;
  const [x0, z0] = HOME[tall ? 'tall' : 'wide'];
  return line.map((v, i) => (i % 3 === 0 ? nest.x + (v - x0) * nest.size : i % 3 === 1 ? v * nest.size : nest.z + (v - z0) * nest.size));
}
