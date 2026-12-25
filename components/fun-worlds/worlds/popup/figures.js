// figures.js: everything that stands on the page, as cut and folded paper: tools, desks, boats, birds, letters, flags, the mill.
import { ANIMALS } from './animals.js';
import { CREAM, CYAN, INK, MINT, PINK, RED, VIOLET, WHITE, blob, box, cut, folded, glue, oval, poly, amber, gold } from './paper.js';
import { TREES } from './trees.js';

const quad = (w0, w1, y0, y1, z0, z1) => [
  [-w0, y0, z0],
  [w0, y0, z0],
  [w1, y1, z1],
  [-w1, y1, z1],
];
const TICK = [
    [-0.34, 0.02],
    [-0.2, 0.16],
    [-0.06, 0],
    [0.26, 0.32],
    [0.4, 0.18],
    [-0.06, -0.28],
  ],
  small = (pts, k, x, y) => pts.map(([a, b]) => [a * k + x, b * k + y]);

/** A folded boat: the hull has the colour of the urgency, so a harbour full of them says at a glance how urgent it is. */
function boat(hull, ...more) {
  const B = [-0.74, 0.44, 0],
    S = [0.74, 0.44, 0],
    k = [-0.36, 0, 0],
    l = [0.36, 0, 0],
    f = [0, 0.2, 0.29],
    b = [0, 0.2, -0.29],
    top = [0, 0.98, 0];
  return glue(
    folded(
      [
        [k, l, S, f, B],
        [k, l, S, b, B],
      ],
      hull,
      0.12,
    ),
    folded(
      [
        [[-0.42, 0.2, 0.05], [0, 0.2, 0.09], top],
        [[-0.42, 0.2, -0.05], [0, 0.2, -0.09], top],
      ],
      WHITE,
    ),
    folded(
      [
        [[0, 0.2, 0.09], [0.42, 0.2, 0.05], top],
        [[0, 0.2, -0.09], [0.42, 0.2, -0.05], top],
      ],
      '#e4d9f6',
    ),
    folded(
      [
        [
          [-0.72, 0.4, 0.03],
          [0, 0.17, 0.285],
          [0, 0.23, 0.3],
          [-0.74, 0.46, 0.02],
        ],
        [
          [0.72, 0.4, 0.03],
          [0, 0.17, 0.285],
          [0, 0.23, 0.3],
          [0.74, 0.46, 0.02],
        ],
      ],
      WHITE,
    ),
    more,
  );
}
export const HULLS = { high: PINK, medium: '#a07bff', low: '#4fc4ff', none: '#cbbbe4' };
const flagOn = () =>
  cut(
    poly([
      [0, 0],
      [0.4, 0.11],
      [0, 0.24],
    ]),
    MINT,
    { move: [0, 0.94, 0], depth: 0.02, glow: 0.35 },
  );
const sealOn = () => [
  cut(oval(0, 0.5, 0.2, 0.2, 14), MINT, { z: 0.12, depth: 0.03, glow: 0.3 }),
  cut(poly(small(TICK, 0.4, 0, 0.5)), WHITE, { z: 0.15, depth: 0.012, glow: 0.4 }),
];

const PIECES = {
  // the tools, pinned where the paw holds them
  scissors: () =>
    glue(
      [1, -1].map((s) => [
        cut(
          poly([
            [-0.02 * s, 0.02],
            [0.1 * s, -0.8],
            [0.02 * s, -0.86],
            [-0.08 * s, 0],
          ]),
          '#e6ebf8',
          { z: 0.42, depth: 0.03 },
        ),
        cut(oval(-0.15 * s, 0.2, 0.15, 0.17, 14), VIOLET, { z: 0.42 }),
        cut(oval(-0.15 * s, 0.2, 0.075, 0.09, 10), CREAM, { z: 0.475, depth: 0.01 }),
      ]),
    ),
  lens: () =>
    glue(
      cut(
        poly([
          [-0.05, 0],
          [0.05, 0],
          [0.06, -0.42],
          [-0.06, -0.42],
        ]),
        PINK,
        { z: 0.42 },
      ),
      cut(oval(0, 0.32, 0.36, 0.36, 24), PINK, { z: 0.42 }),
      cut(oval(0, 0.32, 0.27, 0.27, 20), '#c8f1ff', { z: 0.46, depth: 0.03, glow: 0.2 }),
      cut(
        blob([
          [-0.16, 0.4],
          [-0.08, 0.52],
          [0.04, 0.54],
          [-0.06, 0.42],
        ]),
        WHITE,
        { z: 0.5, depth: 0.01, glow: 0.3 },
      ),
    ),
  needle: () =>
    glue(
      cut(
        poly([
          [-0.035, 0.42],
          [0.035, 0.42],
          [0.012, -0.7],
        ]),
        '#eef1fc',
        { z: 0.42, depth: 0.03 },
      ),
      cut(
        blob([
          [0, 0.36],
          [0.24, 0.62],
          [0.54, 0.4],
          [0.76, 0.66],
          [0.8, 0.6],
          [0.56, 0.32],
          [0.26, 0.54],
          [0.04, 0.32],
        ]),
        MINT,
        { z: 0.44, depth: 0.02 },
      ),
    ),
  stamp: () =>
    glue(
      cut(
        poly([
          [-0.09, 0.42],
          [0.09, 0.42],
          [0.08, -0.05],
          [-0.08, -0.05],
        ]),
        VIOLET,
        { z: 0.38, depth: 0.12 },
      ),
      cut(oval(0, 0.44, 0.15), VIOLET, { z: 0.36, depth: 0.16 }),
      box(0.56, 0.17, 0.3, PINK, 0, -0.12, 0.44),
      box(0.52, 0.05, 0.28, MINT, 0, -0.23, 0.44, 0.2),
    ),

  // the desk; its front is a card on which the steps of the run are stuck as tabs
  bench: () =>
    glue(
      box(2.95, 0.07, 1.0, '#f7e4c9', 0, 0.74, 0.62),
      folded(
        [
          [
            [-1.45, 0.72, 0.16],
            [-1.3, 0, 0.16],
            [-1.3, 0, 1.0],
            [-1.45, 0.72, 1.08],
          ],
          [
            [1.45, 0.72, 0.16],
            [1.3, 0, 0.16],
            [1.3, 0, 1.0],
            [1.45, 0.72, 1.08],
          ],
        ],
        '#dcc3a2',
      ),
      folded(
        [
          [
            [-1.42, 0.71, 1.1],
            [1.42, 0.71, 1.1],
            [1.42, 0.02, 1.36],
            [-1.42, 0.02, 1.36],
          ],
        ],
        WHITE,
        0.06,
      ),
      box(2.86, 0.045, 0.03, '#ffffff', 0, 0.72, 1.11),
    ),
  tab: () => box(1, 1, 0.05, '#ffffff', 0, 0.5, 0, 0.16),

  // a task on its way: a sheet, a folded sheet, a boat, a boat that may land, a boat that has landed, a bird
  note: () =>
    glue(
      folded(
        [
          [
            [-0.42, 0.05, -0.3],
            [-0.02, 0.12, -0.32],
            [0, 0.03, 0.3],
            [-0.42, 0.06, 0.28],
          ],
          [
            [-0.02, 0.12, -0.32],
            [0.42, 0.05, -0.28],
            [0.42, 0.1, 0.28],
            [0, 0.03, 0.3],
          ],
        ],
        WHITE,
        0.1,
      ),
      [-0.14, 0, 0.13].map((z) => box(0.55 - Math.abs(z), 0.012, 0.03, '#8a7bb0', 0.02, 0.105 - Math.abs(z) * 0.1, z)),
    ),
  tent: () =>
    glue(
      folded([quad(0.46, 0.46, 0, 0.6, 0.3, 0), quad(0.46, 0.46, 0, 0.6, -0.3, 0)], WHITE, 0.08),
      [0.18, 0.31, 0.44].map((y) => box(0.56 - y * 0.3, 0.03, 0.012, '#8a7bb0', -0.04, y, 0.315 - y * 0.5)),
    ),
  bird: () =>
    glue(
      folded(
        [
          [
            [-0.62, 0.2, 0],
            [0.1, 0.06, 0.1],
            [0.75, 0.42, 0],
            [0.12, 0.3, 0],
          ],
          [
            [-0.62, 0.2, 0],
            [0.1, 0.06, -0.1],
            [0.75, 0.42, 0],
            [0.12, 0.3, 0],
          ],
          [
            [0.75, 0.42, 0],
            [0.98, 0.3, 0],
            [0.7, 0.32, 0],
          ],
        ],
        WHITE,
        0.25,
      ),
      folded(
        [
          [
            [-0.2, 0.2, 0.04],
            [0.32, 0.24, 0.04],
            [-0.12, 0.62, 0.78],
          ],
          [
            [-0.2, 0.2, -0.04],
            [0.32, 0.24, -0.04],
            [-0.12, 0.62, -0.78],
          ],
        ],
        '#ffffff',
        0.3,
      ),
    ),
  letter: () =>
    glue(
      folded([quad(0.95, 0.95, 0, 1.25, 0, 0), quad(0.95, 0.95, 0, 1.25, -0.06, -0.06)], amber(), 0.42),
      folded(
        [
          [
            [-0.95, 1.25, 0.02],
            [0.95, 1.25, 0.02],
            [0, 0.5, 0.1],
          ],
        ],
        amber(1.25),
        0.46,
      ),
      folded(
        [
          [
            [-0.95, 0, 0.01],
            [0, 0.66, 0.05],
            [-0.95, 1.2, 0.01],
          ],
          [
            [0.95, 0, 0.01],
            [0, 0.66, 0.05],
            [0.95, 1.2, 0.01],
          ],
        ],
        amber(0.82),
        0.36,
      ),
      cut(oval(0, 0.56, 0.24), '#8a3d00', { z: 0.1, depth: 0.05, edge: 0 }),
      cut(
        poly([
          [-0.045, 0.72],
          [0.045, 0.72],
          [0.03, 0.53],
          [-0.03, 0.53],
        ]),
        '#ffffff',
        { z: 0.15, depth: 0.02, glow: 0.9 },
      ),
      cut(oval(0, 0.46, 0.042, 0.042, 8), '#ffffff', { z: 0.15, depth: 0.02, glow: 0.9 }),
    ),
  flag: () =>
    glue(
      box(0.07, 2.5, 0.07, '#7d1420', 0, 1.25, 0),
      cut(
        poly([
          [0, 0],
          [1.25, 0],
          [0.98, 0.37],
          [1.25, 0.74],
          [0, 0.74],
        ]),
        RED,
        { move: [0.03, 1.74, -0.02], glow: 0.6 },
      ),
      cut(
        poly([
          [0, 0],
          [0.13, 0],
          [0.1, 0.32],
          [0.03, 0.32],
        ]),
        WHITE,
        { move: [0.42, 2.02, 0.05], glow: 0.5, depth: 0.02 },
      ),
      cut(oval(0.485, 1.92, 0.07, 0.07, 8), WHITE, { z: 0.05, depth: 0.02, glow: 0.5 }),
    ),
  // a small Z cut out of paper: who sent no sign of life for long sleeps under some of them
  zed: () =>
    cut(
      poly([
        [-0.2, 0.26],
        [0.2, 0.26],
        [0.2, 0.15],
        [-0.02, -0.15],
        [0.2, -0.15],
        [0.2, -0.26],
        [-0.2, -0.26],
        [-0.2, -0.15],
        [0.02, 0.15],
        [-0.2, 0.15],
      ]),
      VIOLET,
      { depth: 0.05, glow: 0.25 },
    ),
  tick: () =>
    glue(cut(oval(0, 0, 0.62, 0.62, 22), MINT, { depth: 0.06, glow: 0.35 }), cut(poly(TICK), WHITE, { z: 0.07, depth: 0.03, glow: 0.4 })),
  mast: () =>
    glue(
      cut(
        poly([
          [-0.035, 0],
          [0.035, 0],
          [0.028, 1.98],
          [-0.028, 1.98],
        ]),
        '#e9d3b4',
        { depth: 0.07 },
      ),
      cut(oval(0, 1.98, 0.08, 0.08, 10), WHITE, { z: -0.01, depth: 0.09, glow: 0.2 }),
    ),
  pennant: () =>
    cut(
      poly([
        [0.03, 1.86],
        [0.86, 1.68],
        [0.6, 1.56],
        [0.8, 1.38],
        [0.03, 1.44],
      ]),
      '#ffffff',
      { z: 0.02, depth: 0.03, glow: 0.2 },
    ),

  mill: () =>
    glue(
      folded(
        [
          quad(0.72, 0.46, 0, 2.5, 0.72, 0.46),
          [
            [0.72, 0, 0.72],
            [0.72, 0, -0.72],
            [0.46, 2.5, -0.46],
            [0.46, 2.5, 0.46],
          ],
          [
            [-0.72, 0, -0.72],
            [-0.72, 0, 0.72],
            [-0.46, 2.5, 0.46],
            [-0.46, 2.5, -0.46],
          ],
        ],
        CREAM,
      ),
      folded(
        [
          [
            [-0.62, 2.45, 0.62],
            [0.62, 2.45, 0.62],
            [0, 3.3, 0],
          ],
          [
            [0.62, 2.45, 0.62],
            [0.62, 2.45, -0.62],
            [0, 3.3, 0],
          ],
          [
            [-0.62, 2.45, -0.62],
            [-0.62, 2.45, 0.62],
            [0, 3.3, 0],
          ],
        ],
        VIOLET,
      ),
      cut(
        poly([
          [-0.17, 0],
          [0.17, 0],
          [0.17, 0.5],
          [0, 0.66],
          [-0.17, 0.5],
        ]),
        '#6b42d8',
        { z: 0.68 },
      ),
      cut(oval(0, 1.35, 0.15), '#fff3d6', { z: 0.55, glow: 0.7 }),
    ),
  sails: () =>
    glue(
      [PINK, CYAN, VIOLET, MINT].map((c, i) => {
        const a = (i * Math.PI) / 2,
          q = (x, y, z) => [x * Math.cos(a) - y * Math.sin(a), x * Math.sin(a) + y * Math.cos(a), z];
        return folded(
          [
            [q(0, 0, 0), q(0.1, 1.55, 0), q(0.92, 1.18, 0.3)],
            [q(0, 0, 0), q(0.92, 1.18, 0.3), q(0.55, 0.28, 0.12)],
          ],
          c,
          0.08,
        );
      }),
      cut(oval(0, 0, 0.13, 0.13, 12), WHITE, { z: 0.1 }),
    ),
  star: () =>
    cut(
      poly(
        Array.from({ length: 10 }, (_, i) => [
          Math.sin((i / 5) * Math.PI) * (i % 2 ? 0.17 : 0.42),
          Math.cos((i / 5) * Math.PI) * (i % 2 ? 0.17 : 0.42),
        ]),
      ),
      gold(),
      { depth: 0.07, glow: 0.7, edge: 0.2 },
    ),
  worm: () =>
    glue(
      [0, 1, 2, 3].map((i) =>
        cut(oval(0, 0.16 + i * 0.2, 0.2 - i * 0.012, 0.15, 14), i % 2 ? '#8ff0c6' : MINT, { z: i * 0.035, depth: 0.05 }),
      ),
      cut(oval(0, 0.98, 0.27, 0.24), MINT, { z: 0.15 }),
      [-1, 1].map((s) => [
        cut(oval(s * 0.115, 1.0, 0.115, 0.115, 14), INK, { z: 0.2, depth: 0.02, edge: 0 }),
        cut(oval(s * 0.115, 1.0, 0.085, 0.085, 12), WHITE, { z: 0.22, depth: 0.02, glow: 0.4 }),
        cut(oval(s * 0.1, 0.99, 0.04, 0.05, 8), INK, { z: 0.245, depth: 0.01, edge: 0 }),
      ]),
    ),
  egg: () =>
    glue(
      cut(
        blob([
          [-0.95, 0],
          [-1.2, 0.8],
          [-0.72, 2.0],
          [0, 2.45],
          [0.72, 2.0],
          [1.2, 0.8],
          [0.95, 0],
        ]),
        '#f3e9ff',
        { z: -0.1, depth: 0.2 },
      ),
      [1.0, 1.0, 0.85, 0.62, 0.35].flatMap((wide, y) =>
        Array.from({ length: 9 }, (_, i) => (i - 4 + (y % 2) * 0.5) * 0.27)
          .filter((x) => Math.abs(x) * 0.93 < wide)
          .map((x) => {
            const b = 0.18 + y * 0.42;
            return cut(
              poly([
                [x - 0.13, b + 0.3],
                [x, b + 0.4],
                [x + 0.13, b + 0.3],
                [x, b],
              ]),
              ['#ff9ccb', '#d3a4ff', '#b18cff', '#8fb2ff', '#7fdcff'][y],
              { z: 0.12 + (y % 2) * 0.03, depth: 0.04 },
            );
          }),
      ),
    ),
  nest: () =>
    glue(
      [
        [-1.5, 0.1],
        [-0.9, -0.2],
        [0, 0.15],
        [0.9, -0.15],
        [1.5, 0.12],
      ].map(([x, t], i) =>
        cut(
          blob([
            [x - 1.0, 0],
            [x - 0.8, 0.55 + t],
            [x, 0.4],
            [x + 0.8, 0.6 - t],
            [x + 1.0, 0],
          ]),
          i % 2 ? '#e3c79f' : '#cda978',
          { z: 0.25 + (i % 2) * 0.12 },
        ),
      ),
    ),
};
/** All pieces by name: 'fox.head', 'boat.high', 'tent', … */
export function pieces() {
  const out = { ...PIECES, ...TREES };
  for (const [a, parts] of Object.entries(ANIMALS)) for (const [p, make] of Object.entries(parts)) out[`${a}.${p}`] = make;
  for (const [p, c] of Object.entries(HULLS)) {
    out[`boat.${p}`] = () => boat(c);
    out[`flagged.${p}`] = () => boat(c, flagOn());
    out[`landed.${p}`] = () => boat(c, sealOn());
  }
  return out;
}
