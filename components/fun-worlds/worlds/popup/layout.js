// layout.js: the two shapes of the pop-up book, for a wide page and for a phone. Pure: numbers only. The open book lies flat: x to the right, z towards
// the reader, y up from the paper; the fold of the book is x = 0. One river runs through the spread, from the first idea to what waits for a last yes;
// behind it rise the hills with one tree for each finished task, and over them hangs the balloon of the version.
// river: its middle line; wide: half its width; mast: how high the flag of a harbour is and how far behind its boats; at: the harbour of
// each station with room for so many boats side by side (cols) and behind each other (rows); names: on a phone, on which side of its flag the name
// of a station has the most room
const WIDE = {
  tall: false,
  W: 13.4,
  D: 9,
  wide: 1.25,
  river: [
    [-13.1, 1.7],
    [-11, 1.5],
    [-6.4, 1.75],
    [-1, 1.5],
    [4, 1.7],
    [8.4, 1.45],
    [11.2, 0.75],
    [11.9, -0.9],
    [10.2, -2.35],
    [6, -2.75],
    [0, -2.6],
    [-5, -2.75],
    [-9.4, -2.5],
    [-11.4, -2.6],
  ],
  at: {
    idea: { x: -11.1, z: 1.55, cols: 2, rows: 2 },
    refine: { x: -7.4, z: 1.7, cols: 3, rows: 2 },
    ready: { x: -3, z: 1.55, cols: 4, rows: 2 },
    build: { x: 1.6, z: 1.55, cols: 3, rows: 2 },
    review: { x: 5.3, z: 1.6, cols: 3, rows: 2 },
    waiting: { x: 9.2, z: 1.35, cols: 3, rows: 2 },
    landing: { x: 1.4, z: -2.7, cols: 4, rows: 2 },
    accept: { x: -9.5, z: -2.45, cols: 3, rows: 2 },
  },
  boat: 0.84,
  mast: { high: 1.95, back: 1.37 },
  hills: { front: -4.9, step: 0.68, sheets: 6, ranks: 4, base: [0.7, 1.45, 2.25, 3.1, 3.95, 4.8] },
  mill: { x: -11.9, z: -4.55, s: 0.92 },
  balloon: { x: 9.9, y: 7.6, z: -6.9 },
  wheel: { z: -8.7, r: 8 },
  tail: [-7, 2.55, -3.2],
  neck: [9.4, 3.4, -2.6],
  wood: [-6.6, 4.5, -7.2],
  letters: { z: 10.9, gap: 2.7 },
};
const TALL = {
  tall: true,
  W: 7.4,
  D: 11,
  wide: 1.2,
  river: [
    [-7.1, 3.75],
    [-5, 3.6],
    [0, 3.75],
    [4, 3.6],
    [6.1, 2.6],
    [6.1, 1.0],
    [4, 0.15],
    [0, 0.3],
    [-4, 0.15],
    [-6.1, -0.9],
    [-6, -2.6],
    [-3.8, -3.6],
    [0.6, -3.7],
    [3.6, -3.1],
    [5.2, -2.5],
  ],
  at: {
    // nearer to the bank behind them than the middle of the river, so that each flag stands at its boats
    idea: { x: -5.1, z: 3.2, cols: 2, rows: 2 },
    refine: { x: -1.6, z: 3.3, cols: 3, rows: 2 },
    ready: { x: 3.3, z: 3.2, cols: 4, rows: 2 },
    build: { x: 3.9, z: -0.15, cols: 3, rows: 2 },
    review: { x: -0.2, z: -0.05, cols: 3, rows: 2 },
    waiting: { x: -4.3, z: -0.2, cols: 3, rows: 2 },
    landing: { x: -0.6, z: -3.7, cols: 3, rows: 2 },
    accept: { x: 5, z: -2.5, cols: 2, rows: 3 },
  },
  boat: 0.8,
  mast: { high: 1.4, back: 0.92 },
  names: { idea: 'left', refine: 'below', ready: 'left', build: 'left', review: 'below', waiting: 'left', accept: 'above' },
  hills: { front: -6.6, step: 0.54, sheets: 8, ranks: 4, base: [0.6, 1.25, 1.9, 2.6, 3.3, 4.05, 4.8, 5.6] },
  mill: { x: -5.9, z: -6.2, s: 0.86 },
  balloon: { x: 4.9, y: 8.3, z: -8.4 },
  wheel: { z: -10.7, r: 6 },
  tail: [-6, 4.6, -5.2],
  neck: [5.4, 4.2, -4.2],
  wood: [-3.4, 5, -9.2],
  letters: { z: 12.7, gap: 2.5 },
};
export const layoutOf = (tall) => (tall ? TALL : WIDE);
/**
 * Where the small book of project i lies on the table, for any i: on a wide page beside the big book and then in rows before it, on a phone before it,
 * two and one in turn. [x, z] of its middle; no two are nearer to each other than one book is wide.
 */
export function shelfPlace(i, { tall }) {
  if (tall) {
    const n = i % 3;
    return [n === 2 ? 0 : n ? 4.7 : -4.7, 15.4 + Math.floor(i / 3) * 6.4 + (n === 2 ? 3.2 : 0)];
  }
  if (i < 6) return [i % 2 ? 18.6 : -18.6, [3.2, -4.2, 10][i >> 1]];
  const n = (i - 6) % 7;
  return [(n % 2 ? 1 : -1) * Math.ceil(n / 2) * 6.2 || 0, 17 + Math.floor((i - 6) / 7) * 6.4];
}
export const HARBOURS = ['idea', 'refine', 'ready', 'build', 'review', 'waiting', 'landing', 'accept'];
