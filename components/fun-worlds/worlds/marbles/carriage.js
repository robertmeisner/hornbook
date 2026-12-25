// carriage.js: what carries the drum and what rides on it: the wooden bed, the bearings, the comb, the rails above, and the wagon of a landing.
import { box, cyl, rbox } from './shapes.js';

/** D: `drum` of the plan; wagonY: how high the wagon rides; k: its size. comb: how it is tilted and where it lies. */
export function cradleParts(S, D, wagonY, k) {
  const { x0, x1, y, z, r } = D,
    long = x1 - x0,
    middle = (x0 + x1) / 2,
    tilt = 0.62,
    cy = y - Math.sin(tilt) * (r + 0.95),
    cz = z + Math.cos(tilt) * (r + 0.95),
    flat = [0, 0, Math.PI / 2];
  const parts = [
    { shape: rbox(long + 0.9, 0.34, r * 2 + 0.3, 0.07), ...S.wood, at: [middle, 0.17, z] },
    { shape: rbox(long + 0.94, 0.05, r * 2 + 0.34, 0.02), ...S.brass, at: [middle, 0.34, z] },
    { shape: rbox(long + 0.1, 0.16, 0.24, 0.04), ...S.steel, at: [middle, cy - 0.02, cz + 0.02], turn: [tilt, 0, 0] },
    { shape: rbox(long + 0.2, cy, 0.14, 0.03), ...S.wood, at: [middle, cy / 2 - 0.04, cz + 0.16] },
  ];
  for (const x of [x0 - 0.22, x1 + 0.22])
    parts.push(
      { shape: rbox(0.16, y, 0.6, 0.05), ...S.wood, at: [x, y / 2, z] },
      { shape: cyl(0.3, 0.3, 0.24, 22), ...S.brass, at: [x, y, z], turn: flat },
      { shape: cyl(0.12, 0.12, 0.34, 14), ...S.deep, at: [x, y, z], turn: flat },
      { shape: rbox(0.1, wagonY - y, 0.12, 0.03), ...S.brass, at: [x, (wagonY + y) / 2 - 0.1, z - 0.5] },
      { shape: rbox(0.1, 0.09, 1.1, 0.03), ...S.brass, at: [x, wagonY - 0.14, z] },
    );
  for (const s of [0.46, -0.46])
    parts.push({ shape: cyl(0.032, 0.032, long + 0.5, 8), ...S.brass, at: [middle, wagonY - 0.07, z + s * k], turn: flat });
  return { parts, comb: { tilt, y: cy, z: cz } };
}

/** The wagon is as long as its load of n marbles; behind the first row stands a step for each further one. */
export function wagonParts(S, load, n, k) {
  const long = load.half * 2,
    deep = 1.16 * k,
    P = {},
    parts = [
      { shape: rbox(long, 0.07, deep, 0.03), ...S.wood },
      { shape: box(long + 0.04, 0.12, 0.05), ...S.brass, at: [0, 0.05, deep / 2] },
      { shape: box(long + 0.04, 0.12 + (load.rows - 1) * load.step, 0.05), ...S.brass, at: [0, 0.05 + ((load.rows - 1) * load.step) / 2, -deep / 2] },
    ];
  for (const x of [load.half, -load.half]) parts.push({ shape: box(0.05, 0.12, deep + 0.04), ...S.brass, at: [x, 0.05, 0] });
  for (let i = 1; i < load.rows; i++) {
    load.at(i * Math.ceil(n / load.rows), P);
    const back = P.z + load.r;
    parts.push({ shape: box(long, 0.05, back + deep / 2), ...S.wood, at: [0, P.y - load.r - 0.02, (back - deep / 2) / 2] });
  }
  for (const x of [-0.7, 0.7])
    for (const z of [0.46 * k, -0.46 * k])
      parts.push({ shape: cyl(0.1 * k, 0.1 * k, 0.05, 14), ...S.deep, at: [x * load.half, -0.03, z], turn: [Math.PI / 2, 0, 0] });
  return parts;
}

export function toothShape(kit, S, wide) {
  const t = box(wide, 0.022, 0.9);
  t.translate(0, 0, -0.45);
  return kit.own(kit.melt([{ shape: t, ...S.steel }]));
}
