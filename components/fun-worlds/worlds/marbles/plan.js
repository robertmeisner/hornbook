// plan.js: where everything stands. Pure numbers, no three.js: the machine in two shapes (wide, and tall for a phone), as high as the work needs it.
// One unit is about a hand; the bench top is y = 0 and +z comes towards the viewer.

import { rangeOf } from './crew.js';
import { waysOf } from './ways.js';

const WIDE = {
  fov: 34,
  base: 5.0,
  columns: 7,
  cut: 3,
  gap: 0.75,
  pitch: 2.15,
  k: 1.3,
  rise: 3.15,
  mostRows: 3,
  shelf: { x0: -10.6, x1: 5.0, depth: 1.75, thick: 0.4 },
  top: { x0: -7.2, x1: 5.7 },
  bowl: { x: -6.35, r: 0.72 },
  refineBin: { x0: -5.45, x1: -4.35, deep: 2, high: 0.85 },
  refineStages: { x0: -4.25, x1: 1.75, pitch: 2.0 },
  readyBin: { x0: 1.95, x1: 5.55, deep: 3, high: 1.55 },
  right: { x: 6.2, r: 0.55 },
  left: { x: -11.05, r: 0.5 },
  waitingBin: { x0: -10.95, x1: -8.75, y: 2.95, z: 1.2, deep: 2, high: 0.85 },
  drum: { x0: -8.1, x1: -0.2, y: 1.95, z: 1.25, r: 1.2 },
  out: { x: 1.15, r: 0.7, turns: 2 },
  acceptBin: { x0: 2.35, x1: 5.85, y: 0.42, z: 1.55, deep: 2, high: 0.8 },
  lift: { x: 7.45, z: 1.15, y1: 9.1 },
  column: { x: 9.75, z: 0, r: 1.4, y: 0.55, h: 7.7 },
  clock: { x: 3.95, z: -0.75, y: 2.72, r: 0.86 },
  gauge: { x: -9.7, z: 1.75, y: 1.25, r: 0.52 },
  tray: { x: 1.3, z: 3.6 },
  cat: { x: -10.75, z: 3.3 },
  others: { right: [11.7, 9.35, 7, 4.65], left: [-13.1, -15.4], y: 0, z: 3.75, rise: 1.75 },
  bench: { z0: -4.2, z1: 4.75 },
};
const TALL = {
  fov: 34,
  base: 5.25,
  columns: 4,
  cut: 2,
  gap: 0.2,
  own: true,
  pitch: 1.24,
  k: 0.86,
  rise: 2.26,
  mostRows: 4,
  shelf: { x0: -3.6, x1: 1.4, depth: 1.35, thick: 0.42 },
  top: { x0: -4.0, x1: 1.55 },
  bowl: { x: -3.4, r: 0.5 },
  refineBin: { x0: -2.85, x1: -2.1, deep: 2, high: 0.75 },
  refineStages: { x0: -2.05, x1: -0.1, pitch: 1.2 },
  readyBin: { x0: 0.0, x1: 1.5, deep: 3, high: 1.6 },
  right: { x: 1.85, r: 0.32 },
  left: { x: -3.85, r: 0.34 },
  waitingBin: { x0: -3.95, x1: -2.1, y: 3.75, z: 0.75, deep: 2, high: 0.6 },
  drum: { x0: -3.35, x1: 0.35, y: 1.6, z: 1.35, r: 0.98 },
  out: { x: 0.98, r: 0.4, turns: 2 },
  acceptBin: { x0: 0.1, x1: 1.75, y: 0.3, z: 3.3, deep: 3, high: 0.6 },
  lift: { x: 2.05, z: 1.2, y1: 10.2 },
  column: { x: 3.45, z: 0, r: 0.95, y: 0.45, h: 9.0 },
  clock: null,
  gauge: null,
  tray: { x: -1.55, z: 3.5 },
  cat: { x: -3.55, z: 3.3 },
  others: { x: 0.025, across: 6, step: 1.75, y: -2.4, z: 5.75, down: 1.6, front: 1.75 },
  bench: { z0: -3.4, z1: 5.0 },
};
export const shapeOf = (tall) => (tall ? TALL : WIDE);

/** The machine for a layout of crew.js: { rows, columns, after, cut, own }. */
export function planOf(tall, layout) {
  const s = shapeOf(tall),
    { rows, columns, after, cut } = layout,
    borders = [...new Set([after, cut])].filter((c) => c > 0 && c < columns), // before these columns a new part begins
    wide = s.shelf.x1 - s.shelf.x0 - 0.1,
    pitch = Math.min(s.pitch, (wide - s.gap * borders.length) / columns),
    k = Math.min(s.k, pitch / 1.42),
    x0 = (s.shelf.x0 + s.shelf.x1 - columns * pitch - s.gap * borders.length) / 2;
  const front = (i) => -0.5 - 0.28 * i,
    yOf = (i) => s.base + s.rise * i,
    levels = rows + (layout.own ? 1 : 0);
  const shelves = Array.from({ length: levels }, (_, i) => ({ ...s.shelf, y: yOf(i), z1: front(i), z0: front(i) - s.shelf.depth }));
  const top = { ...s.shelf, ...s.top, y: yOf(levels), z1: front(levels), z0: front(levels) - s.shelf.depth };
  const plan = { ...s, ...layout, tall, pitch, k, shelves, top, own: layout.own ? shelves[rows] : null, wagonY: s.drum.y + s.drum.r + (tall ? 0.36 : 0.42) };
  const inTop = (b) => ({ ...b, y: top.y, z: top.z1 - 0.2 });
  plan.bins = { refine: inTop(s.refineBin), ready: inTop(s.readyBin), waiting: s.waitingBin, accept: s.acceptBin };
  plan.bowl = { ...s.bowl, y: top.y + s.bowl.r + 0.62, z: top.z1 - 0.75 };
  plan.xOf = (column) => x0 + (column + 0.5) * pitch + s.gap * borders.filter((c) => c <= column).length;
  plan.posts = borders.map((c, i) => x0 + c * pitch + s.gap * (i + 0.5));
  // each part of the shelves: its middle, how wide it is, and whether it has a column at all
  plan.parts = Object.fromEntries(
    ['after', 'review', 'build'].map((part) => {
      const [from, to] = rangeOf(part, layout),
        known = to > from;
      const at = part === 'build' ? columns - 1 : from, // without a column of its own: beside the border where it would be
        [a, b] = known ? [from, to - 1] : [at, at];
      return [part, { x: (plan.xOf(a) + plan.xOf(b)) / 2, wide: (b - a + 1) * pitch, known }];
    }),
  );
  plan.mids = { refine: (s.refineStages.x0 + s.refineStages.x1) / 2, build: plan.parts.build.x, review: plan.parts.review.x };
  plan.height = top.y + (tall ? 2.0 : 2.95);
  plan.crown = { x: s.column.x, y: s.column.y + s.column.h + (tall ? 1.05 : 1.35), z: s.column.z };
  plan.ways = waysOf(plan);
  return plan;
}
