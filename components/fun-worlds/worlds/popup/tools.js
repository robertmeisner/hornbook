// tools.js: the tools the paws hold, pinned where the paw is, and the desk with its tabs.
import { CREAM, MINT, PINK, VIOLET, WHITE, blob, box, cut, folded, glue, oval, poly } from './paper.js';

export const TOOLS = {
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
};
