// scenery.js: what stands around: tents, masts, the mill, a star, and the egg in its nest.
import { CREAM, CYAN, INK, MINT, PINK, VIOLET, WHITE, blob, box, cut, folded, glue, oval, poly, gold } from './paper.js';
import { quad } from './shapes.js';

export const SCENERY = {
  tent: () =>
    glue(
      folded([quad(0.46, 0.46, 0, 0.6, 0.3, 0), quad(0.46, 0.46, 0, 0.6, -0.3, 0)], WHITE, 0.08),
      [0.18, 0.31, 0.44].map((y) => box(0.56 - y * 0.3, 0.03, 0.012, '#8a7bb0', -0.04, y, 0.315 - y * 0.5)),
    ),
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
