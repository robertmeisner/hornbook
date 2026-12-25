// shapes.js: outlines that more than one of the paper figures use.

export const quad = (w0, w1, y0, y1, z0, z1) => [
  [-w0, y0, z0],
  [w0, y0, z0],
  [w1, y1, z1],
  [-w1, y1, z1],
];
export const TICK = [
    [-0.34, 0.02],
    [-0.2, 0.16],
    [-0.06, 0],
    [0.26, 0.32],
    [0.4, 0.18],
    [-0.06, -0.28],
  ];
export const small = (pts, k, x, y) => pts.map(([a, b]) => [a * k + x, b * k + y]);
