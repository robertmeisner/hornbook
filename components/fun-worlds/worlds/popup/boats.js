// boats.js: the folded boats of the open tasks, with the flag of a finished build and the seal of a landed one.
import { MINT, PINK, WHITE, cut, folded, glue, oval, poly } from './paper.js';
import { TICK, small } from './shapes.js';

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
/** The boats by name: 'boat.high', 'flagged.low', 'landed.none', … */
export const BOATS = Object.fromEntries(
  Object.entries(HULLS).flatMap(([p, c]) => [
    [`boat.${p}`, () => boat(c)],
    [`flagged.${p}`, () => boat(c, flagOn())],
    [`landed.${p}`, () => boat(c, sealOn())],
  ]),
);
