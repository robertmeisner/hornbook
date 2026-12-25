// places.js: where boats lie, where agents sit and where the tasks of an opened day stand. Pure: numbers in, places out, so that every rule here can be
// tested without a browser.
import { clamp } from '../../stage/kit/ease.js';

// ----- piles -----
const holds = (c, r) => {
  let n = 0;
  for (let l = 0; l < Math.min(c, r); l++) n += (c - l) * (r - l);
  return n;
};
const SHAPES = new Map();
/**
 * How `n` boats lie in a harbour: side by side as long as there is water, then piled up like stacked paper, each layer one boat narrower.
 * Answers { size, spots: [[x, y, z], …] } around the middle of the harbour, in the order in which places are filled.
 */
export function pile(n, { cols, rows }) {
  const key = `${n}/${cols}/${rows}`;
  if (SHAPES.has(key)) return SHAPES.get(key);
  let c = Math.max(1, Math.min(cols, n)),
    r = clamp(Math.ceil(n / c), 1, rows);
  while (n > c * r && holds(c, r) < n) {
    if (c <= r * 1.6) c++;
    else r++;
  }
  const size = clamp(Math.sqrt((cols * rows) / (c * r)) * 1.05, 0.56, 1),
    spots = [];
  for (let l = 0; spots.length < n; l++)
    for (let j = 0; j < r - l && spots.length < n; j++) {
      const row = Math.min(c - l, n - spots.length);
      for (let i = 0; i < row; i++)
        spots.push([(i - (row - 1) / 2) * 1.02 * size, l * 0.4 * size, ((r - l - 1) / 2 - j) * 0.82 * size + (i % 2) * 0.07 * size]);
    }
  const out = { size, spots };
  if (SHAPES.size > 400) SHAPES.clear();
  SHAPES.set(key, out);
  return out;
}

// ----- the seats of the agents, in front of the river -----
const row = (n, gap, z, s) => Array.from({ length: n }, (_, i) => ({ x: (i - (n - 1) / 2) * gap, z, s }));
const SEATS = {
  wide: [
    row(7, 3.66, 6.15, 1.14),
    [...row(9, 2.86, 7.4, 0.8), ...row(8, 2.86, 4.75, 0.8)],
    [...row(11, 2.34, 7.75, 0.62), ...row(10, 2.34, 5.95, 0.62), ...row(9, 2.34, 4.25, 0.62)],
  ],
  tall: [
    [...row(3, 4.7, 9.1, 1.12), ...row(3, 4.7, 6.35, 1.12)],
    [...row(4, 3.5, 9.6, 0.86), ...row(4, 3.5, 7.6, 0.86), ...row(4, 3.5, 5.65, 0.86)],
    [...row(5, 2.85, 9.95, 0.68), ...row(5, 2.85, 8.43, 0.68), ...row(5, 2.85, 6.91, 0.68), ...row(5, 2.85, 5.39, 0.68)],
  ],
};
// between the river and the front edge of the book; a desk needs so much width and depth for each unit of its size
const FLOOR = { wide: { x: 12.3, z0: 4.2, z1: 7.8 }, tall: { x: 6.2, z0: 5.4, z1: 9.95 } },
  DESK = { wide: 3.7, deep: 2.25 };
/** More seats than the sets have: smaller desks in more rows, each row half a desk beside the one before it, so that all n find one. */
function smallSeats(n, { x, z0, z1 }) {
  for (let rows = 4; ; rows++) {
    const step = (z1 - z0) / (rows - 1),
      s = step / DESK.deep,
      per = Math.floor((2 * x) / (DESK.wide * s));
    if (per * rows >= n)
      return Array.from({ length: per * rows }, (_, i) => {
        const r = Math.floor(i / per);
        return { x: ((i % per) - (per - 1) / 2 + (r % 2 ? 0.25 : -0.25)) * DESK.wide * s, z: z0 + r * step, s };
      });
  }
}
/** The smallest set of seats that holds n agents, but none below the level `least`. */
export function seatsFor(n, tall, least = 0) {
  const shape = tall ? 'tall' : 'wide',
    sets = SEATS[shape];
  let i = Math.min(least, sets.length - 1);
  while (i < sets.length && sets[i].length < n) i++;
  return { level: i, seats: sets[i] ?? smallSeats(n, FLOOR[shape]) };
}
/** The seats that nobody sits in front of. */
export function frontRow(seats) {
  const z = Math.max(...seats.map((s) => s.z));
  return seats.filter((s) => s.z === z);
}
/** The free seat nearest to x, one in front rather than one behind it; undefined when all are taken. */
export function freeSeat(x, seats, taken) {
  const cost = (s) => Math.abs(s.x - x) - s.z * 0.5;
  return seats.filter((s) => !taken.has(s)).sort((a, b) => cost(a) - cost(b))[0];
}
/** A seat for each agent. Who has stopped sits in front, where nobody hides it. wants: [{ id, x, first }]. Answers a Map id → seat. */
export function seatAll(wants, seats) {
  const front = seatInOrder(
      wants.filter((w) => w.first),
      frontRow(seats),
    ),
    taken = new Set(front.values());
  return new Map([
    ...front,
    ...seatInOrder(
      wants.filter((w) => !front.has(w.id)),
      seats.filter((s) => !taken.has(s)),
    ),
  ]);
}
/** Each one near its station, never two on one seat, and from left to right in the order of the stations. Who finds no seat is not in the answer. */
function seatInOrder(wants, seats) {
  const chairs = [...seats].sort((a, b) => a.x - b.x || b.z - a.z),
    list = [...wants].sort((a, b) => a.x - b.x || (a.id < b.id ? -1 : 1)).slice(0, chairs.length);
  const n = list.length,
    m = chairs.length,
    cost = Array.from({ length: n + 1 }, () => new Float64Array(m + 1).fill(Infinity)),
    out = new Map();
  cost[0].fill(0); // cost[i][j]: the first i agents on the first j chairs, with the shortest ways
  for (let i = 1; i <= n; i++)
    for (let j = i; j <= m; j++) cost[i][j] = Math.min(cost[i][j - 1], cost[i - 1][j - 1] + (list[i - 1].x - chairs[j - 1].x) ** 2);
  for (let i = n, j = m; i > 0; j--)
    if (cost[i][j] !== cost[i][j - 1]) {
      out.set(list[i - 1].id, chairs[j - 1]);
      i--;
    }
  return out;
}

// ----- an opened day: its own spread, with one big tree for each task -----
/**
 * Where the dragon lies on such a spread: along the rear edge of the right page, beside the heading. Everything of the day lies in front of it, so it
 * hides nothing. size: of what it is beside the river; deep: how far the strip reaches that is kept free for it.
 */
export const nestOf = ({ D, tall }) => (tall ? { x: 3.75, z: -D + 1.9, size: 0.5, deep: 4.1 } : { x: 6.75, z: -D + 1.8, size: 0.62, deep: 4.1 });
/** Places on the two pages, read like a text: left page first, row by row. Answers { spots: [{ x, z }], size, cell: [width, depth], title, nest }. */
export function daySpread(n, layout) {
  const { W, D } = layout,
    nest = nestOf(layout),
    left = { x0: -W + 0.9, x1: -0.75, z0: -D + nest.deep, z1: D - 1 },
    right = { x0: 0.75, x1: W - 0.9, z0: -D + nest.deep, z1: D - 1 };
  const wide = left.x1 - left.x0;
  let cols = 1,
    rowsL,
    rowsR,
    cell;
  for (; ; cols++) {
    cell = Math.min(wide / cols, 4.2);
    const deep = cell * (cols > 5 ? 1.25 : 1.05);
    rowsL = Math.floor((left.z1 - left.z0) / deep);
    rowsR = Math.floor((right.z1 - right.z0) / deep);
    if ((rowsL + rowsR) * cols >= n || cols > 30) break;
  }
  const onLeft = Math.min(n, Math.max(rowsL * cols, 0), Math.ceil((n * 0.5) / cols) * cols),
    spots = [];
  const lay = (count, page, first) => {
    const lines = Math.max(1, Math.ceil(count / cols)),
      step = Math.min((page.z1 - page.z0) / lines, cell * 1.6);
    for (let i = 0; i < count; i++)
      spots[first + i] = { x: page.x0 + (wide * ((i % cols) + 0.5)) / cols, z: page.z0 + step * (Math.floor(i / cols) + 0.62) };
    return step;
  };
  const a = lay(onLeft, left, 0),
    b = n > onLeft ? lay(n - onLeft, right, onLeft) : a;
  return { spots, size: clamp(cell * 0.72, 0.62, 2.3), cell: [wide / cols, Math.min(a, b)], title: { x: left.x0 + 0.1, z: -D + 1.5 }, nest };
}
