// cabinet.js: what stands still, as parts for kit.melt: the furniture on the bench, and the shelves with their rails, which are built anew when the
// machine grows by a row.
import * as THREE from 'three';
import { ball, box, cyl, lathe, rbox, ring, wire } from './shapes.js';

const PI = Math.PI;

/** Two wires under the marbles and a tie now and then; a chain with cups where a marble is lifted. */
function railParts(S, path, back) {
  const metal = back ? S.deep : S.wire,
    out = [],
    p = {},
    d = {},
    n = Math.floor(path.length / 0.75);
  for (const side of [0.115, -0.115]) out.push({ shape: wire(path, 0.046, { side, drop: -0.012, step: 0.24 }), ...metal });
  for (let i = 1; i < n; i++) {
    path.at(i / n, p);
    path.ahead(i / n, d);
    out.push({ shape: box(0.27, 0.022, 0.045), ...S.deep, at: [p.x, p.y - 0.015, p.z], turn: [0, Math.atan2(d.x, d.z), 0] });
  }
  return out;
}

/** A tray of glass and brass for a heap of marbles, with a floor that slopes to the front. */
function binParts(S, b) {
  const { high } = b,
    w = b.x1 - b.x0,
    x = (b.x0 + b.x1) / 2,
    deep = (b.deep - 1) * 0.32 + 0.42,
    z = b.z + 0.21 - deep / 2,
    back = z - deep / 2,
    front = z + deep / 2;
  const solid = [{ shape: rbox(w + 0.08, 0.06, deep + 0.06, 0.02), ...S.wood, at: [x, b.y + 0.01, z], turn: [0.32 * (b.deep > 1 ? 1 : 0), 0, 0] }],
    glass = [];
  for (const X of [b.x0, b.x1])
    for (const Z of [back, front])
      solid.push(
        { shape: cyl(0.022, 0.022, high + 0.12, 6), ...S.brass, at: [X, b.y + high / 2, Z] },
        { shape: ball(0.04, 8, 6), ...S.brass, at: [X, b.y + high + 0.08, Z] },
      );
  for (const Z of [back, front]) solid.push({ shape: box(w, 0.03, 0.03), ...S.brass, at: [x, b.y + high, Z] });
  for (const X of [b.x0, b.x1]) {
    solid.push({ shape: box(0.03, 0.03, deep), ...S.brass, at: [X, b.y + high, z] });
    glass.push({ shape: box(0.015, high, deep), at: [X, b.y + high / 2, z] });
  }
  glass.push({ shape: box(w, high, 0.015), at: [x, b.y + high / 2, front] });
  return { solid, glass };
}

/** The shelves from the bottom to the top, with everything that belongs to them. low: the first shelf, which never moves; high: all above it. */
export function shelfParts(S, plan, paths) {
  const { shelves, top, bowl, bins, right, left, rows, posts, tall } = plan,
    low = [],
    high = [],
    glass = [],
    all = [...shelves, top],
    u = tall ? 0.7 : 1;
  all.forEach((d, i) => {
    const w = d.x1 - d.x0,
      x = (d.x0 + d.x1) / 2,
      z = (d.z0 + d.z1) / 2,
      to = i ? high : low;
    to.push(
      { shape: rbox(w, d.thick, d.z1 - d.z0, 0.05), ...S.wood, at: [x, d.y - d.thick / 2, z] },
      { shape: box(w + 0.04, 0.045, 0.05), ...S.brass, at: [x, d.y - 0.015, d.z1 + 0.005] },
      { shape: box(w + 0.04, 0.035, 0.05), ...S.brass, at: [x, d.y - d.thick + 0.02, d.z1 + 0.005] },
    );
  });
  const first = shelves[0],
    last = shelves.at(-1),
    behind = top.z0 + 0.12;
  for (const [x, up] of [
    [first.x0 + 0.25, tall ? top.y : last.y - 0.1],
    [first.x1 - 0.25, top.y],
  ]) {
    // two posts carry it all; they stand behind the highest shelf, so that they cross no plate
    low.push(
      { shape: cyl(0.07, 0.08, first.y, 12), ...S.brass, at: [x, first.y / 2, behind] },
      { shape: cyl(0.16, 0.18, 0.12, 14), ...S.deep, at: [x, 0.06, behind] },
    );
    if (up > first.y) high.push({ shape: cyl(0.07, 0.07, up - first.y, 12), ...S.brass, at: [x, (up + first.y) / 2, behind] });
    for (const d of all.slice(1))
      if (d.y <= up + 0.2) high.push({ shape: ball(0.11, 10, 8), ...S.brass, at: [x, d.y - d.thick - 0.08, behind] });
  }
  // a slender column between two parts of a work shelf: here ends the review, there begins the building
  const thin = tall ? 0.028 : 0.045;
  for (const x of posts)
    for (let i = 0; i < rows; i++) {
      const d = all[i],
        next = all[i + 1],
        roof = next.y - next.thick,
        z = next.z1 - 0.12;
      high.push(
        { shape: cyl(thin, thin, roof - d.y, 10), ...S.brass, at: [x, (roof + d.y) / 2, z] },
        { shape: cyl(thin * 1.3, thin * 2.6, 0.14, 12), ...S.deep, at: [x, d.y + 0.07, z] },
        { shape: cyl(thin * 2.6, thin * 1.3, 0.14, 12), ...S.deep, at: [x, roof - 0.07, z] },
        { shape: ball(thin * 2.1, 10, 8), ...S.brass, at: [x, (roof + d.y) / 2, z] },
      );
    }
  for (const [name, w] of Object.entries(plan.ways))
    if (w.rail) {
      const lowRail = ['build>review', 'review>build', 'review>waiting'].includes(name),
        floor = ['landing>accept', 'landing>waiting'].includes(name);
      if (!floor) (lowRail ? low : high).push(...railParts(S, paths[name], w.back));
    }
  // a pole in the middle of each spiral, and an arm to every rail that goes round it
  const pole = (x, z, a, b, to) =>
    to.push({ shape: cyl(0.05, 0.05, b - a, 10), ...S.brass, at: [x, (a + b) / 2, z] }, { shape: ball(0.09, 10, 8), ...S.brass, at: [x, b, z] });
  const lipL = first.z1 + 0.3 * u,
    lipT = top.z1 + 0.3 * u;
  pole(right.x, (lipT + lipL) / 2 + 0.1, first.y - 0.2, top.y + 0.3, high);
  pole(left.x, lipL + left.r, bins.waiting.y + 0.1, first.y + 0.35, low);
  // the bowl of ideas and the glass trays of the top shelf
  high.push(
    { shape: cyl(bowl.r * 0.4, bowl.r * 0.5, 0.08, 20), ...S.brass, at: [bowl.x, top.y + 0.04, bowl.z] },
    { shape: cyl(0.05, 0.05, bowl.y - bowl.r - top.y, 8), ...S.brass, at: [bowl.x, (bowl.y - bowl.r + top.y) / 2, bowl.z] },
    { shape: ring(bowl.r, 0.035, 32), ...S.brass, at: [bowl.x, bowl.y, bowl.z], turn: [PI / 2, 0, 0] },
    { shape: ring(bowl.r * 0.35, 0.03, 20), ...S.brass, at: [bowl.x, bowl.y - bowl.r * 0.93, bowl.z], turn: [PI / 2, 0, 0] },
  );
  glass.push({ shape: new THREE.SphereGeometry(bowl.r, 28, 12, 0, PI * 2, PI / 2, PI / 2), at: [bowl.x, bowl.y, bowl.z] });
  for (const b of [bins.refine, bins.ready]) {
    const made = binParts(S, b);
    high.push(...made.solid);
    glass.push(...made.glass);
  }
  return { low, high, glass };
}

/** Everything that stands on the bench and never changes. */
export function floorParts(S, plan, paths) {
  const { bins, lift: F, column: K, drum: D, tray, gauge, tall } = plan,
    W = bins.waiting,
    A = bins.accept,
    solid = [],
    glass = [];
  for (const name of ['landing>accept', 'landing>waiting']) if (plan.ways[name].rail) solid.push(...railParts(S, paths[name], plan.ways[name].back));
  const w = binParts(S, W),
    a = binParts(S, A);
  solid.push(...w.solid, ...a.solid);
  glass.push(...w.glass, ...a.glass);
  solid.push({ shape: rbox(W.x1 - W.x0 + 0.1, 0.36, 0.07, 0.03), ...S.wood, at: [(W.x0 + W.x1) / 2, W.y - 0.2, W.z + 0.24] });
  if (!tall)
    for (const x of [W.x0 + 0.1, W.x1 - 0.1])
      solid.push(
        { shape: cyl(0.05, 0.06, W.y, 10), ...S.brass, at: [x, W.y / 2, W.z - 0.1] },
        { shape: cyl(0.14, 0.17, 0.08, 14), ...S.deep, at: [x, 0.04, W.z - 0.1] },
      );
  else
    for (const x of [W.x0 + 0.05, W.x1 - 0.05])
      solid.push({ shape: cyl(0.02, 0.02, plan.base - W.y, 6), ...S.brass, at: [x, (plan.base + W.y) / 2, W.z - 0.62 - 0.3] });
  solid.push(
    { shape: rbox(A.x1 - A.x0 + 0.3, 0.36, 1.1, 0.04), ...S.wood, at: [(A.x0 + A.x1) / 2, 0.18, A.z - 0.1] },
    { shape: rbox(A.x1 - A.x0, A.y, 0.5, 0.04), ...S.wood, at: [(A.x0 + A.x1) / 2, A.y / 2, A.z - 0.1] },
  );
  const O = plan.out;
  solid.push(
    { shape: cyl(0.05, 0.05, plan.wagonY + 0.2, 10), ...S.brass, at: [O.x, plan.wagonY / 2 + 0.1, D.z + O.r] },
    { shape: ball(0.09, 10, 8), ...S.brass, at: [O.x, plan.wagonY + 0.2, D.z + O.r] },
    { shape: cyl(0.2, 0.24, 0.1, 16), ...S.deep, at: [O.x, 0.05, D.z + O.r] },
  );
  // the lift: guide rods, foot and head; its screw turns and is not here
  const high = F.y1 + 0.35;
  for (const t of [0.9, PI - 0.9, -PI / 2])
    solid.push({
      shape: cyl(0.028, 0.028, high, 6),
      ...S.brass,
      at: [F.x + Math.cos(t) * 0.3, high / 2, F.z - 0.2 + Math.sin(t) * 0.3 * (t < 0 ? 1 : 0.35)],
    });
  solid.push(
    { shape: cyl(0.42, 0.48, 0.16, 22), ...S.wood, at: [F.x, 0.08, F.z - 0.12] },
    { shape: cyl(0.44, 0.44, 0.04, 22), ...S.brass, at: [F.x, 0.18, F.z - 0.12] },
    { shape: cyl(0.36, 0.4, 0.09, 20), ...S.brass, at: [F.x, high, F.z - 0.14] },
    { shape: ball(0.11, 12, 8), ...S.brass, at: [F.x, high + 0.14, F.z - 0.14] },
  );
  // the glass column, its foot, its rings, the chute into it, and the little roof on three posts under which the bell hangs
  solid.push(
    { shape: cyl(K.r + 0.14, K.r + 0.26, K.y, 32), ...S.wood, at: [K.x, K.y / 2, K.z] },
    { shape: cyl(K.r + 0.1, K.r + 0.1, 0.08, 32), ...S.brass, at: [K.x, K.y, K.z] },
    { shape: cyl(K.r * 0.72, K.r * 0.72, K.h - 0.1, 28), ...S.paint(S.c.core, 0.3, 0.3), at: [K.x, K.y + K.h / 2, K.z] },
    {
      shape: lathe(
        [
          [0, 0.12],
          [K.r * 0.72, 0],
        ],
        28,
      ),
      ...S.brass,
      at: [K.x, K.y + K.h - 0.05, K.z],
    },
  );
  for (const k of [0.34, 0.67, 1])
    solid.push({ shape: ring(K.r + 0.02, k === 1 ? 0.05 : 0.022, 40), ...S.brass, at: [K.x, K.y + K.h * k, K.z], turn: [PI / 2, 0, 0] });
  const roof = plan.crown.y + (tall ? 0.45 : 0.62),
    h = roof - K.y - K.h;
  for (const t of [0.5, 2.6, 4.7])
    solid.push({ shape: cyl(0.035, 0.04, h, 8), ...S.brass, at: [K.x + Math.cos(t) * K.r * 0.8, K.y + K.h + h / 2, K.z + Math.sin(t) * K.r * 0.8] });
  solid.push(
    {
      shape: lathe(
        [
          [0, 0.62],
          [0.05, 0.6],
          [0.12, 0.44],
          [K.r * 0.55, 0.2],
          [K.r * 1.02, 0],
          [K.r * 1.0, -0.06],
          [0, -0.04],
        ],
        28,
      ),
      ...S.paint(S.c.barrel, 0.28, 0.5),
      at: [K.x, roof, K.z],
    },
    { shape: ring(K.r * 1.0, 0.035, 32), ...S.brass, at: [K.x, roof, K.z], turn: [PI / 2, 0, 0] },
    { shape: ball(0.09, 10, 8), ...S.brass, at: [K.x, roof + 0.66, K.z] },
    { shape: rbox(tall ? 1.45 : 1.6, 0.38, 0.07, 0.03), ...S.wood, at: [K.x, plan.crown.y + (tall ? 0.55 : 0.71), K.z + K.r + 0.01] },
  );
  solid.push({ shape: rbox(K.r * 2.0, tall ? 0.46 : 0.56, 0.08, 0.03), ...S.wood, at: [K.x, K.y + K.h + (tall ? 0.3 : 0.38), K.z + K.r + 0.02] });
  glass.push({ shape: cyl(K.r, K.r, K.h, 40, true), at: [K.x, K.y + K.h / 2, K.z] });
  // the tray at the front: what waits for the person is handed over here
  const y = tray,
    tw = tall ? 1.5 : 2.0;
  solid.push(
    { shape: rbox(tw, 0.1, 0.78, 0.04), ...S.wood, at: [y.x, 0.05, y.z] },
    { shape: box(tw - 0.14, 0.03, 0.62), ...S.felt, at: [y.x, 0.105, y.z] },
  );
  for (const z of [-0.36, 0.36]) solid.push({ shape: box(tw, 0.14, 0.05), ...S.brass, at: [y.x, 0.13, y.z + z] });
  for (const x of [-tw / 2, tw / 2]) solid.push({ shape: box(0.05, 0.14, 0.77), ...S.brass, at: [y.x + x, 0.13, y.z] });
  if (gauge) solid.push(...gaugeParts(S, gauge));
  if (plan.clock) solid.push(...clockParts(S, plan.clock));
  return { solid, glass };
}

/** How busy the computer is: a dial like that of a steam engine. */
function gaugeParts(S, { x, y, z, r }) {
  const out = [
    { shape: cyl(r, r * 1.02, 0.16, 32), ...S.brass, at: [x, y, z], turn: [PI / 2, 0, 0] },
    { shape: cyl(r * 0.86, r * 0.86, 0.02, 32), ...S.enamel, at: [x, y, z + 0.085], turn: [PI / 2, 0, 0] },
    { shape: cyl(0.07, 0.1, y, 10), ...S.brass, at: [x, y / 2, z - 0.05] },
    { shape: cyl(0.28, 0.32, 0.08, 20), ...S.deep, at: [x, 0.04, z - 0.05] },
  ];
  for (let i = 0; i <= 10; i++) {
    const a = PI * 0.75 - (i / 10) * PI * 1.5;
    out.push({ shape: box(0.02, 0.09, 0.01), ...S.ink, at: [x + Math.sin(-a) * r * 0.68, y + Math.cos(a) * r * 0.68, z + 0.1], turn: [0, 0, a] });
  }
  return out;
}
/** A clock with a door for the bird that calls when a landing is through. */
function clockParts(S, { x, y, z, r }) {
  const w = r * 2.35,
    out = [
      { shape: rbox(w, y + r + 0.35, 0.8, 0.06), ...S.wood, at: [x, (y + r + 0.35) / 2, z] },
      { shape: rbox(w + 0.2, 0.12, 0.95, 0.04), ...S.brass, at: [x, 0.09, z] },
      { shape: rbox(w * 0.78, 0.13, 1.05, 0.04), ...S.brass, at: [x - w * 0.31, y + r + 0.62, z], turn: [0, 0, 0.62] },
      { shape: rbox(w * 0.78, 0.13, 1.05, 0.04), ...S.brass, at: [x + w * 0.31, y + r + 0.62, z], turn: [0, 0, -0.62] },
      { shape: cyl(r, r, 0.05, 36), ...S.enamel, at: [x, y, z + 0.41], turn: [PI / 2, 0, 0] },
      { shape: ring(r, 0.055, 36), ...S.brass, at: [x, y, z + 0.43] },
      { shape: cyl(0.06, 0.06, 0.07, 10), ...S.brass, at: [x, y, z + 0.5], turn: [PI / 2, 0, 0] },
    ];
  for (let i = 0; i < 12; i++) {
    const a = (i / 12) * PI * 2;
    out.push({
      shape: box(i % 3 ? 0.025 : 0.05, i % 3 ? 0.09 : 0.16, 0.012),
      ...S.ink,
      at: [x + Math.sin(a) * r * 0.8, y + Math.cos(a) * r * 0.8, z + 0.44],
      turn: [0, 0, -a],
    });
  }
  return out;
}
