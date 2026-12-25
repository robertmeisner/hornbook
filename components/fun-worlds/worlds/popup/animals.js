// animals.js: the agents as paper animals. An animal is a puppet: its tail, body, head and arm turn around a pin.
import { CREAM, INK, WHITE, blob, box, cut, glue, mirror, oval, poly } from './paper.js';

const eye = (x, y, r = 0.085, z = 0.2) => [
  cut(oval(x, y, r, r * 1.25, 12), INK, { z, depth: 0.03, edge: 0 }),
  cut(oval(x + r * 0.3, y + r * 0.45, r * 0.32, r * 0.32, 8), WHITE, { z: z + 0.03, depth: 0.01, glow: 0.5 }),
];
const SLEEPY = 1.55; // how much bigger than the eye its lid is
/** The lids over a pair of eyes: `half` hangs over the upper half, `shut` covers the whole eye and leaves a line. */
const lids = (eyes, r, colour, z) => ({
  half: () =>
    glue(
      eyes.map(([x, y]) => {
        const w = r * SLEEPY,
          arch = Array.from({ length: 9 }, (_, i) => [x + Math.cos((i / 8) * Math.PI) * w, y + Math.sin((i / 8) * Math.PI) * w * 1.15]);
        return [cut(poly(arch), colour, { z, depth: 0.02 }), box(w * 2.1, r * 0.3, 0.03, INK, x, y, z + 0.015)];
      }),
    ),
  shut: () =>
    glue(
      eyes.map(([x, y]) => {
        const w = r * SLEEPY,
          low = [-1, -0.5, 0, 0.5, 1].map((k) => [x + k * w, y - (1 - k * k) * r * 0.7]);
        return [
          cut(oval(x, y, w, w * 1.1, 14), colour, { z, depth: 0.02 }),
          cut(poly([...low, ...low.map(([a, b]) => [a, b + r * 0.42]).reverse()]), INK, { z: z + 0.02, depth: 0.02, edge: 0 }),
        ];
      }),
    ),
});
const both = (pts) => [pts, mirror(pts)];

/** Where the parts of a puppet are pinned, and how much its tail sways. */
export const PINS = {
  fox: { tail: [0.42, 0.3], head: [0, 1.12], arm: [0.5, 0.86], sway: 1 },
  owl: { tail: [0, 0], head: [0, 1.2], arm: [0.56, 0.95], sway: 0.2 },
  heron: { tail: [-0.35, 0.75], head: [-0.05, 1.3], arm: [0.4, 0.8], sway: 0.35 },
  hedgehog: { tail: [0, 0], head: [0, 0.62], arm: [0.55, 0.66], sway: 0.2 },
  snail: { tail: [0, 0], head: [0.5, 0.55], arm: [0.5, 0.5], sway: 0.1 },
};
/** Who does which work: the animal is the trade, the tool is the step. */
export function trade({ workflow, kind }) {
  if (workflow === 'conflict' || kind === 'merge') return { animal: 'hedgehog', tool: 'needle' };
  if (workflow === 'selftest') return { animal: 'snail', tool: 'stamp' };
  if (kind === 'review' || kind === 'question') return { animal: 'owl', tool: 'lens' };
  if (workflow === 'groom') return { animal: 'heron', tool: kind === 'check' ? 'stamp' : 'nib' };
  return { animal: 'fox', tool: { repair: 'needle', check: 'stamp' }[kind] ?? 'scissors' };
}

// Three foxes, because a busy hour has many of them: the same trade in three coats.
const COATS = { fox: ['#ff7dbd', '#d9509a'], fox1: ['#45cdbb', '#2a9a90'], fox2: ['#dca0ff', '#a566dc'] };
const plum = '#9a72ff',
  plumDark = '#6b42d8',
  sea = '#45cfff',
  seaDark = '#1d98d4',
  night = '#6d7bf0',
  nightDark = '#4551bd';
const spikes = (n, from, span, inner, outer, y) =>
  poly(
    Array.from({ length: n }, (_, i) => {
      const a = Math.PI * (from - (i / (n - 1)) * span),
        r = i % 2 ? inner : outer;
      return [Math.cos(a) * r, y + Math.sin(a) * r];
    }),
  );

const fox = ([fur, dark]) => ({
  ...lids(
    [
      [-0.32, 0.5],
      [0.32, 0.5],
    ],
    0.12,
    dark,
    0.29,
  ),
  tail: () =>
    glue(
      cut(
        blob([
          [0, 0],
          [0.55, -0.12],
          [1.05, 0.15],
          [1.28, 0.75],
          [1.12, 1.35],
          [0.86, 1.62],
          [0.78, 1.05],
          [0.5, 0.62],
          [0.05, 0.42],
        ]),
        dark,
        { z: -0.16 },
      ),
      cut(
        blob([
          [1.26, 0.9],
          [1.12, 1.38],
          [0.86, 1.64],
          [0.79, 1.12],
          [0.98, 1.2],
          [1.06, 0.98],
        ]),
        CREAM,
        { z: -0.1 },
      ),
    ),
  body: () =>
    glue(
      cut(
        blob([
          [-0.62, 0],
          [-0.66, 0.5],
          [-0.42, 1.08],
          [0, 1.25],
          [0.42, 1.08],
          [0.66, 0.5],
          [0.62, 0],
        ]),
        fur,
      ),
      cut(
        blob([
          [-0.3, 0.05],
          [-0.34, 0.6],
          [0, 1.08],
          [0.34, 0.6],
          [0.3, 0.05],
        ]),
        CREAM,
        { z: 0.06 },
      ),
      cut(
        blob([
          [-0.66, 0.92],
          [-0.8, 0.6],
          [-0.62, 0.3],
          [-0.4, 0.42],
          [-0.42, 0.8],
        ]),
        dark,
        { z: 0.1 },
      ),
    ),
  head: () =>
    glue(
      cut(
        poly([
          [-0.74, 1.16],
          [-0.3, 0.84],
          [0, 0.9],
          [0.3, 0.84],
          [0.74, 1.16],
          [0.84, 0.44],
          [0.46, 0.08],
          [0, -0.2],
          [-0.46, 0.08],
          [-0.84, 0.44],
        ]),
        fur,
        { z: 0.12 },
      ),
      both([
        [-0.66, 1.0],
        [-0.42, 0.84],
        [-0.7, 0.62],
      ]).map((p) => cut(poly(p), dark, { z: 0.18 })),
      both([
        [-0.82, 0.42],
        [-0.34, 0.42],
        [-0.04, 0.02],
        [0, -0.18],
        [-0.46, 0.08],
      ]).map((p) => cut(poly(p), CREAM, { z: 0.18 })),
      eye(-0.32, 0.5, 0.085, 0.24),
      eye(0.32, 0.5, 0.085, 0.24),
      cut(oval(0, -0.1, 0.12, 0.09), INK, { z: 0.24, edge: 0 }),
    ),
  arm: () =>
    cut(
      blob([
        [-0.12, 0.08],
        [0.18, 0.16],
        [0.52, -0.05],
        [0.56, -0.24],
        [0.36, -0.28],
        [0, -0.14],
      ]),
      dark,
      { z: 0.34 },
    ),
});
/** Every animal by its parts, its lids included; each fox has a coat of its own. */
export const ANIMALS = {
  ...Object.fromEntries(Object.entries(COATS).map(([k, c]) => [k, fox(c)])),
  owl: {
    ...lids(
      [
        [-0.35, 0.3],
        [0.35, 0.3],
      ],
      0.17,
      '#b79bff',
      0.31,
    ),
    tail: () =>
      glue(
        both([
          [-0.5, 0.05],
          [-0.95, 0.35],
          [-0.98, 0.9],
          [-0.62, 1.2],
          [-0.4, 0.7],
        ]).map((p) => cut(blob(p), plumDark, { z: -0.08 })),
      ),
    body: () =>
      glue(
        cut(
          blob([
            [-0.6, 0],
            [-0.78, 0.55],
            [-0.56, 1.15],
            [0, 1.35],
            [0.56, 1.15],
            [0.78, 0.55],
            [0.6, 0],
          ]),
          plum,
        ),
        cut(
          blob([
            [-0.42, 0.02],
            [-0.5, 0.55],
            [0, 1.1],
            [0.5, 0.55],
            [0.42, 0.02],
          ]),
          CREAM,
          { z: 0.06 },
        ),
        [
          [-0.22, 0.62],
          [0, 0.62],
          [0.22, 0.62],
          [-0.11, 0.8],
          [0.11, 0.8],
        ].map(([x, y]) =>
          cut(
            poly([
              [x - 0.09, y],
              [x, y - 0.1],
              [x + 0.09, y],
              [x, y - 0.04],
            ]),
            plum,
            { z: 0.12, depth: 0.02 },
          ),
        ),
      ),
    head: () =>
      glue(
        cut(
          blob([
            [-0.78, 0.98],
            [-0.42, 0.72],
            [0, 0.78],
            [0.42, 0.72],
            [0.78, 0.98],
            [0.82, 0.4],
            [0.5, -0.08],
            [0, -0.18],
            [-0.5, -0.08],
            [-0.82, 0.4],
          ]),
          plum,
          { z: 0.12 },
        ),
        [-1, 1].map((s) => [
          cut(oval(s * 0.36, 0.3, 0.36), CREAM, { z: 0.18 }),
          cut(oval(s * 0.36, 0.3, 0.235), '#d5c4ff', { z: 0.23, depth: 0.03 }),
          eye(s * 0.34, 0.3, 0.13, 0.26),
        ]),
        cut(
          poly([
            [-0.1, 0.18],
            [0.1, 0.18],
            [0, -0.1],
          ]),
          '#ffc9a0',
          { z: 0.26 },
        ),
      ),
    arm: () =>
      cut(
        blob([
          [-0.1, 0.16],
          [0.24, 0.1],
          [0.5, -0.12],
          [0.46, -0.3],
          [0.2, -0.24],
          [-0.06, -0.16],
        ]),
        plumDark,
        { z: 0.34 },
      ),
  },
  heron: {
    ...lids([[0.14, 0.38]], 0.11, seaDark, 0.23),
    tail: () =>
      cut(
        poly([
          [0, 0.3],
          [-0.95, 0.52],
          [-0.72, 0.26],
          [-1.0, 0.18],
          [-0.68, 0.02],
          [-0.86, -0.16],
          [0, -0.2],
        ]),
        seaDark,
        { z: -0.06 },
      ),
    body: () =>
      glue(
        cut(
          blob([
            [-0.72, 0.62],
            [-0.5, 0.15],
            [0.05, 0],
            [0.5, 0.2],
            [0.6, 0.62],
            [0.24, 1.0],
            [-0.3, 1.02],
          ]),
          sea,
        ),
        cut(
          blob([
            [-0.6, 0.62],
            [-0.3, 0.3],
            [0.2, 0.34],
            [0.12, 0.7],
            [-0.26, 0.86],
          ]),
          seaDark,
          { z: 0.06 },
        ),
        cut(
          blob([
            [-0.12, 0.8],
            [0.2, 0.9],
            [0.18, 1.3],
            [0.02, 1.62],
            [-0.24, 1.5],
            [-0.12, 1.2],
          ]),
          sea,
          { z: 0.03 },
        ),
      ),
    head: () =>
      glue(
        cut(
          blob([
            [-0.34, 0.28],
            [-0.1, 0.62],
            [0.28, 0.6],
            [0.5, 0.34],
            [0.3, 0.08],
            [-0.06, 0.02],
          ]),
          sea,
          { z: 0.12 },
        ),
        cut(
          poly([
            [-0.2, 0.5],
            [-0.78, 0.82],
            [-0.52, 0.52],
            [-0.86, 0.46],
            [-0.3, 0.3],
          ]),
          INK,
          { z: 0.08, edge: 0.2 },
        ),
        cut(
          poly([
            [0.24, 0.5],
            [0.62, 0.36],
            [1.36, -0.72],
            [0.36, 0.06],
          ]),
          '#f6e7c4',
          { z: 0.18, edge: 0.3 },
        ), // the beak is the nib of a fountain pen
        cut(
          poly([
            [0.66, 0.1],
            [1.36, -0.72],
            [0.62, 0.02],
          ]),
          INK,
          { z: 0.24, depth: 0.01, edge: 0 },
        ),
        eye(0.14, 0.38, 0.075, 0.18),
      ),
    arm: () =>
      cut(
        blob([
          [-0.6, 0.1],
          [-0.1, 0.14],
          [0.16, 0],
          [0, -0.2],
          [-0.5, -0.16],
        ]),
        seaDark,
        { z: 0.3 },
      ),
  },
  hedgehog: {
    ...lids(
      [
        [-0.22, 0.26],
        [0.22, 0.26],
      ],
      0.1,
      '#f2d9c2',
      0.25,
    ),
    tail: () => cut(spikes(27, 1.08, 1.16, 1.02, 1.36, 0.42), nightDark, { z: -0.1 }),
    body: () =>
      glue(
        cut(spikes(23, 1.1, 1.2, 0.84, 1.08, 0.4), night),
        cut(
          blob([
            [-0.5, 0],
            [-0.52, 0.4],
            [0, 0.7],
            [0.52, 0.4],
            [0.5, 0],
          ]),
          CREAM,
          { z: 0.06 },
        ),
      ),
    head: () =>
      glue(
        cut(
          blob([
            [-0.56, 0.36],
            [-0.3, 0.66],
            [0, 0.5],
            [0.3, 0.66],
            [0.56, 0.36],
            [0.36, -0.06],
            [0, -0.2],
            [-0.36, -0.06],
          ]),
          CREAM,
          { z: 0.14 },
        ),
        eye(-0.22, 0.26, 0.07),
        eye(0.22, 0.26, 0.07),
        cut(oval(0, 0, 0.12, 0.1), INK, { z: 0.22, edge: 0 }),
      ),
    arm: () =>
      cut(
        blob([
          [-0.1, 0.08],
          [0.2, 0.08],
          [0.44, -0.1],
          [0.3, -0.24],
          [-0.04, -0.12],
        ]),
        '#f2d9c2',
        { z: 0.34 },
      ),
  },
  snail: {
    ...lids([[0.12, 0.3]], 0.1, '#f2d9c2', 0.21),
    tail: () =>
      cut(
        blob([
          [-0.95, 0],
          [-0.4, 0.3],
          [0.5, 0.2],
          [0.95, 0],
          [0.5, -0.05],
          [-0.4, -0.05],
        ]),
        CREAM,
        { z: -0.04 },
      ),
    body: () =>
      glue(
        [
          [0.85, '#b79bff'],
          [0.62, plum],
          [0.4, '#d9c8ff'],
          [0.2, plum],
        ].map(([r, c], i) => cut(oval(-0.15 + i * 0.03, 0.85 - i * 0.02, r, r, 24), c, { z: i * 0.06 })),
      ),
    head: () =>
      glue(
        cut(
          blob([
            [-0.1, -0.4],
            [0.2, -0.3],
            [0.36, 0.3],
            [0.24, 0.62],
            [-0.02, 0.5],
            [-0.08, 0],
          ]),
          CREAM,
          { z: 0.1 },
        ),
        cut(
          poly([
            [0.02, 0.5],
            [-0.1, 0.95],
            [-0.04, 0.96],
            [0.1, 0.55],
          ]),
          CREAM,
          { z: 0.1 },
        ),
        cut(
          poly([
            [0.2, 0.55],
            [0.36, 0.95],
            [0.42, 0.93],
            [0.28, 0.5],
          ]),
          CREAM,
          { z: 0.1 },
        ),
        eye(0.12, 0.3, 0.07, 0.16),
      ),
    arm: () =>
      cut(
        blob([
          [-0.1, 0.08],
          [0.2, 0.08],
          [0.4, -0.1],
          [0.3, -0.2],
          [-0.04, -0.1],
        ]),
        CREAM,
        { z: 0.3 },
      ),
  },
};
