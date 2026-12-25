// hedgehog.js: the hedgehog sews together what does not fit, the snail tries things out.
import { eye, lids, spikes } from './animal-parts.js';
import { CREAM, INK, blob, cut, glue, oval, poly } from './paper.js';

const plum = '#9a72ff',
  night = '#6d7bf0',
  nightDark = '#4551bd';
export const hedgehog = {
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
};
export const snail = {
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
};
