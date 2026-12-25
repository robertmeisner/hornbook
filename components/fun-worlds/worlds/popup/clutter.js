// clutter.js: what lies around the book: a pencil and scraps of paper.
import { TAU, clamp } from '../../stage/kit/ease.js';
import { INK, cut, glue, oval, poly } from './paper.js';

export function clutter({ W, D, tall }, d) {
  const pencil = glue(
    cut(
      poly([
        [0, -0.16],
        [5.2, -0.16],
        [5.2, 0.16],
        [0, 0.16],
      ]),
      '#ff7dbd',
      { depth: 0.3, edge: 0 },
    ),
    cut(
      poly([
        [5.2, -0.16],
        [5.95, 0],
        [5.2, 0.16],
      ]),
      '#ffe0b8',
      { z: 0.02, depth: 0.26, edge: 0 },
    ),
    cut(
      poly([
        [5.75, -0.045],
        [5.98, 0],
        [5.75, 0.045],
      ]),
      INK,
      { depth: 0.32, edge: 0 },
    ),
    cut(
      poly([
        [-0.5, -0.16],
        [0, -0.16],
        [0, 0.16],
        [-0.5, 0.16],
      ]),
      '#8b5cff',
      { depth: 0.3, edge: 0 },
    ),
  );

  pencil
    .rotateX(-Math.PI / 2)
    .rotateY(1.9)
    .translate(W + 1.5, 0, tall ? 9 : 5.4);
  const scraps = Array.from({ length: 30 }, (_, i) => {
    const a = d() * TAU,
      r = 1.06 + d() * 0.32,
      s = 0.14 + d() * 0.3;
    return cut(
      i % 2
        ? poly([
            [0, 0],
            [s, s * 0.3],
            [s * 0.4, s],
          ])
        : oval(0, 0, s * 0.42, s * 0.42, 10),
      ['#ff7dbd', '#8b5cff', '#36c9ff', '#fff3e2', '#7cf0c4'][i % 5],
      { depth: 0.02 },
    )
      .rotateX(-Math.PI / 2)
      .rotateY(d() * 6)
      .translate(clamp(Math.cos(a) * 1.5, -1, 1) * W * r, 0.01, clamp(Math.sin(a) * 1.5, -1, 1) * D * r);
  });
  return glue(pencil, scraps);
}
