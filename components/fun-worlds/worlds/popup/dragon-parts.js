// dragon-parts.js: what the dragon is made of: head, jaw, eyes, fins, tail and one scale. In its pieces x is forward.
import * as THREE from 'three';
import { CREAM, CYAN, INK, PINK, VIOLET, WHITE, blob, cut, glue, oval, poly } from './paper.js';

/** One scale: a small folded leaf with a crease. */
export function scaleShape() {
  const e = 0.07,
    q = [
      [-0.5, 0, 0],
      [0.5, 0, 0],
      [0.56, 0.5, 0],
      [0, 1, e * 0.4],
      [-0.56, 0.5, 0],
      [0, 0, e],
      [0, 0.55, e * 1.6],
    ],
    g = new THREE.BufferGeometry(),
    pos = [];
  for (const t of [
    [0, 5, 6],
    [0, 6, 4],
    [4, 6, 3],
    [5, 1, 2],
    [5, 2, 6],
    [6, 2, 3],
  ])
    for (const i of t) pos.push(...q[i]);
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.computeVertexNormals();
  g.setAttribute('color', new THREE.Float32BufferAttribute(new Float32Array(pos.length).fill(1), 3));
  return g;
}

const sides = (outline, colour, z, o = {}) => [1, -1].map((s) => cut(outline, colour, { ...o, z: s > 0 ? z : -z - (o.depth ?? 0.05) }));
const turned = (pts, a) => pts.map(([x, y]) => [x * Math.cos(a) - y * Math.sin(a), x * Math.sin(a) + y * Math.cos(a)]);
const eyes = (make) => () => glue([-1, 1].map((s) => make(s * 0.62, s, { turn: [0, s < 0 ? Math.PI : 0, 0] })));
const FUR = '#ff62ac',
  FUR_DARK = '#d63d8b';

function head() {
  const mane = [
    [CYAN, 0],
    [VIOLET, 0.12],
    ['#ff8fc6', -0.12],
    ['#6f88ff', 0.24],
    [CYAN, -0.24],
  ].map(([c, z], i) => {
    const p = Array.from({ length: 8 }, (_, j) => {
      const a = 1.9 + (j / 7) * 2.3,
        r = j % 2 ? 0.55 : 1.25 + 0.2 * Math.sin(i * 2 + j);
      return [-0.25 + Math.cos(a) * r, 0.5 + Math.sin(a) * r];
    });
    return cut(poly([[0, 0.9], ...p, [0, 0]]), c, { z: z - 0.02, depth: 0.04, glow: 0.16 });
  });
  const horns = [1, -1].map((s) => [
    // they lean away from the head, and back, so that they cover little of what lies behind
    cut(
      blob([
        [0.12, 0],
        [-0.1, 0.42],
        [-0.62, 0.8],
        [-1.25, 0.92],
        [-0.64, 0.95],
        [-0.46, 1.14],
        [-0.36, 0.84],
        [0.04, 0.6],
        [0.34, 0.1],
      ]),
      '#fff3dc',
      { turn: [s * 0.35, 0, 0], move: [-0.12, 0.92, s * 0.26], glow: 0.18 },
    ),
    cut(
      blob([
        [0, 0],
        [-0.5, 0.36],
        [-1.0, 0.3],
        [-0.55, 0.02],
        [-0.1, -0.16],
      ]),
      VIOLET,
      { turn: [s * 0.5, s * -0.45, 0], move: [-0.4, 0.62, s * 0.34], glow: 0.15 },
    ),
    cut(
      blob([
        [0, 0],
        [0.7, 0.34],
        [1.3, 0.1],
        [1.75, 0.55],
        [1.84, 0.52],
        [1.36, -0.04],
        [0.7, 0.2],
        [0.02, -0.08],
      ]),
      CYAN,
      { turn: [0, s * -0.55, 0], move: [1.5, 0.42, s * 0.3], depth: 0.03, glow: 0.3 },
    ),
  ]);
  const teeth = [0, 1, 2, 3, 4].map((i) =>
    sides(
      poly([
        [0.72 + i * 0.2, 0.14],
        [0.86 + i * 0.2, 0.14],
        [0.79 + i * 0.2, -0.12],
      ]),
      WHITE,
      0.26,
      { depth: 0.03, glow: 0.15 },
    ),
  );
  return glue(
    sides(
      blob([
        [-0.6, 0.0],
        [-0.62, 0.62],
        [-0.2, 1.08],
        [0.5, 1.02],
        [1.0, 0.66],
        [1.5, 0.74],
        [1.82, 0.56],
        [1.78, 0.2],
        [1.2, 0.08],
        [0.4, 0.04],
      ]),
      FUR,
      0.24,
      { glow: 0.16, depth: 0.1 },
    ),
    cut(
      blob([
        [-0.5, 0.3],
        [-0.2, 0.98],
        [0.5, 0.94],
        [1.0, 0.58],
        [1.5, 0.66],
        [1.72, 0.5],
        [1.68, 0.18],
        [0.4, 0.08],
      ]),
      FUR_DARK,
      { z: -0.25, depth: 0.5, edge: 0.1, glow: 0.1 },
    ),
    sides(
      blob([
        [1.2, 0.5],
        [1.46, 0.86],
        [1.8, 0.76],
        [1.88, 0.46],
        [1.6, 0.36],
      ]),
      '#ff9acb',
      0.3,
      { glow: 0.15 },
    ),
    sides(oval(1.66, 0.6, 0.09), INK, 0.36, { depth: 0.02, edge: 0 }),
    sides(
      blob([
        [-0.5, 0.1],
        [-0.3, 0.5],
        [0.2, 0.42],
        [0.42, 0.12],
        [0, -0.06],
      ]),
      CREAM,
      0.34,
    ),
    teeth,
    horns,
    mane,
  );
}

export const DRAGON_PIECES = {
  'dragon.head': head,
  'dragon.jaw': () =>
    glue(
      [-0.3, 0.24].map((z) =>
        cut(
          blob([
            [-0.35, 0.05],
            [0.4, 0.06],
            [1.15, 0.12],
            [1.5, 0.02],
            [1.32, -0.22],
            [0.6, -0.32],
            [-0.2, -0.3],
          ]),
          '#b155f2',
          { z, glow: 0.16 },
        ),
      ),
      cut(
        blob([
          [-0.1, -0.06],
          [0.7, 0.02],
          [1.3, -0.02],
          [0.6, -0.2],
        ]),
        CREAM,
        { z: -0.2, depth: 0.4 },
      ),
      cut(
        blob([
          [0.1, 0.1],
          [0.8, 0.16],
          [1.3, 0.34],
          [1.36, 0.24],
          [0.8, 0.02],
          [0.1, 0],
        ]),
        '#ff9acb',
        { z: -0.06, depth: 0.12, glow: 0.2 },
      ),
      [-0.2, 0.05].map((x, i) =>
        cut(
          blob(
            [
              [-0.1, -0.2],
              [-0.2, -0.7],
              [-0.5, -1.0],
              [-0.12, -0.86],
              [0.12, -0.3],
            ].map(([a, b]) => [a + x, b]),
          ),
          i ? CYAN : '#9fe5ff',
          { z: -0.1 + i * 0.12, glow: 0.15 },
        ),
      ),
    ),
  'dragon.awake': eyes((x, s, put) => [
    cut(oval(x, 0.64, 0.31, 0.3, 22), WHITE, { ...put, z: 0.43, depth: 0.04, glow: 0.45 }),
    cut(oval(x + s * 0.06, 0.62, 0.2, 0.22, 16), INK, { ...put, z: 0.47, depth: 0.03, edge: 0 }),
    cut(oval(x + s * 0.12, 0.71, 0.075, 0.075, 10), WHITE, { ...put, z: 0.5, depth: 0.01, glow: 0.8 }),
    cut(oval(x + s * 0.05, 0.22, 0.2, 0.13), '#ffb1d6', { ...put, z: 0.43, depth: 0.03, glow: 0.2 }),
  ]),
  // the lid hangs over half of the eye: it was woken and would rather sleep
  'dragon.half': eyes((x, s, put) => [
    cut(oval(x, 0.6, 0.3, 0.25, 22), WHITE, { ...put, z: 0.42, depth: 0.04, glow: 0.35 }),
    cut(oval(x + s * 0.06, 0.52, 0.17, 0.15, 16), INK, { ...put, z: 0.46, depth: 0.03, edge: 0 }),
    cut(
      blob([
        [x - 0.36, 0.6],
        [x, 0.55],
        [x + 0.36, 0.6],
        [x + 0.3, 0.86],
        [x, 0.98],
        [x - 0.3, 0.86],
      ]),
      '#ff8fc6',
      { ...put, z: 0.49, depth: 0.04, glow: 0.18 },
    ),
    cut(oval(x + s * 0.05, 0.22, 0.2, 0.13), '#ffb1d6', { ...put, z: 0.43, depth: 0.03, glow: 0.2 }),
  ]),
  'dragon.shut': eyes((x, s, put) =>
    cut(
      blob([
        [x - 0.3, 0.66],
        [x, 0.5],
        [x + 0.3, 0.66],
        [x + 0.26, 0.72],
        [x, 0.59],
        [x - 0.26, 0.72],
      ]),
      INK,
      { ...put, z: 0.44, depth: 0.03, edge: 0 },
    ),
  ),
  puff: () =>
    cut(
      blob([
        [-0.52, -0.1],
        [-0.56, 0.2],
        [-0.28, 0.32],
        [-0.12, 0.56],
        [0.2, 0.5],
        [0.34, 0.28],
        [0.58, 0.16],
        [0.5, -0.12],
        [0.1, -0.2],
        [-0.2, -0.2],
      ]),
      WHITE,
      { z: -0.03, depth: 0.06, glow: 0.12 },
    ),
  'dragon.fin': () =>
    cut(
      poly([
        [0.26, 0],
        [-0.28, 0],
        [-0.42, 0.62],
        [-0.08, 0.36],
      ]),
      PINK,
      { z: -0.025, glow: 0.22 },
    ),
  'dragon.tail': () =>
    glue(
      [
        [-0.55, CYAN],
        [-0.25, VIOLET],
        [0.1, PINK],
        [0.42, VIOLET],
      ].map(([a, c], i) =>
        cut(
          blob(
            turned(
              [
                [0.1, 0],
                [-0.7, 0.24],
                [-1.7, 0.1],
                [-0.8, -0.2],
              ],
              a,
            ),
          ),
          c,
          { z: (i - 1.5) * 0.07, glow: 0.18 },
        ),
      ),
    ),
};
