// trees.js: the big trees of an opened day.
import { blob, cut, glue, poly } from './paper.js';

// the big trees of an opened day; white, because the colour is put on each one
const trunk = () =>
  cut(
    poly([
      [-0.06, 0],
      [0.06, 0],
      [0.045, 0.5],
      [-0.045, 0.5],
    ]),
    '#c9ab95',
    { z: -0.02, depth: 0.05 },
  );
const tiers = (w) =>
  glue(
    trunk(),
    [0, 1, 2].map((i) =>
      cut(
        poly([
          [-w * (1 - i * 0.24), 0.26 + i * 0.36],
          [w * (1 - i * 0.24), 0.26 + i * 0.36],
          [0, 0.94 + i * 0.34],
        ]),
        i % 2 ? '#efe9ff' : '#ffffff',
        { z: i * 0.05, glow: 0.06 },
      ),
    ),
  );
export const TREES = {
  pine: () => tiers(0.48),
  fir: () => tiers(0.34),
  round: () =>
    glue(
      trunk(),
      cut(
        blob([
          [0, 0.32],
          [-0.36, 0.55],
          [-0.4, 0.95],
          [0, 1.4],
          [0.4, 0.95],
          [0.36, 0.55],
        ]),
        '#ffffff',
        { glow: 0.06 },
      ),
      cut(
        blob([
          [0, 0.5],
          [-0.2, 0.62],
          [-0.22, 0.88],
          [0, 1.12],
          [0.2, 0.88],
          [0.2, 0.62],
        ]),
        '#efe9ff',
        { z: 0.05, depth: 0.03 },
      ),
    ),
};
