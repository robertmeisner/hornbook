// theatre.js: the little theatre of an agent, and what both figures have in common: head, eyes, shoes, arms, the key in the back, the night cap, the
// red flag of one that stopped, and the small table.
import { ball, box, cyl, lathe, rbox, ring, slab } from './shapes.js';

/** The bones of both figures; those of the hands and of the bench differ. */
export const BONES = {
  stage: 0,
  body: 1,
  head: 2,
  eyes: 3,
  hat: 4,
  cap: 5,
  left: 6,
  key: 7,
  flag: 8,
  handA: 9,
  handB: 10,
  handC: 11,
  benchA: 12,
  benchB: 13,
};
export const BONE_COUNT = 14,
  TINTS = { coat: 1, wall: 2, hat: 3, sleeve: 4, box: 5 };
export const PI = Math.PI,
  WHITE = '#ffffff';

/** How far an arm of the sunburst reaches at angle a: to the edge of the arch. */
const ray = (a) => {
  const x = Math.cos(a),
    y = Math.sin(a);
  let r = 1.3;
  while (Math.abs(x * r) > 0.5 || (0.42 + y * r > 0.81 && Math.hypot(x * r, y * r - 0.39) > 0.5)) r *= 0.97;
  return [x * r, 0.42 + y * r];
};

/** The stage itself: box, floor, arch with its sunburst, and the plate over it. */
export function stage(S) {
  const arch = slab(
      (s) => {
        s.moveTo(-0.55, 0);
        s.lineTo(-0.55, 0.81);
        s.absarc(0, 0.81, 0.55, PI, 0, true);
        s.lineTo(0.55, 0);
        s.closePath();
      },
      0.02,
      12,
    ),
    up = 0.67,
    z = -0.42;
  const parts = [
    { shape: rbox(1.34, 0.62, 1.04, 0.05), ...S.wood, at: [0, 0.31, 0], tint: 'box' },
    { shape: rbox(1.38, 0.05, 1.08, 0.02), ...S.brass, at: [0, 0.03, 0] },
    { shape: rbox(1.38, 0.04, 1.08, 0.015), ...S.brass, at: [0, 0.62, 0] },
    { shape: box(1.18, 0.32, 0.02), ...S.enamel, at: [0, 0.29, 0.525] },
    { shape: cyl(0.5, 0.52, 0.05, 24), ...S.deep, at: [0, 0.65, 0.02] },
    { shape: arch, ...S.paint('#5e5e5e', 0.4), at: [0, up, z], tint: 'wall' },
  ];
  for (let i = 0; i < 9; i++) {
    const a = ((i * 2 + 0.5) / 18) * PI,
      b = ((i * 2 + 1.5) / 18) * PI;
    parts.push({
      shape: slab(
        (s) => {
          s.moveTo(0, 0.42);
          s.lineTo(...ray(a));
          s.lineTo(...ray((a + b) / 2));
          s.lineTo(...ray(b));
          s.closePath();
        },
        0.006,
        1,
      ),
      ...S.paint(WHITE, 0.4),
      at: [0, up, z + 0.02],
      tint: 'wall',
    });
  }
  const rim = [
    [-0.55, 0],
    [-0.55, 0.42],
  ];
  for (let i = 0; i <= 12; i++) {
    const a = PI - (i / 12) * PI;
    rim.push([Math.cos(a) * 0.55, 0.81 + Math.sin(a) * 0.55]);
  }
  rim.push([0.55, 0.42], [0.55, 0]);
  for (let i = 1; i < rim.length; i++) {
    const [x, y] = rim[i],
      [a, b] = rim[i - 1];
    parts.push({
      shape: box(Math.hypot(x - a, y - b) + 0.02, 0.05, 0.09),
      ...S.brass,
      at: [(x + a) / 2, up + (y + b) / 2, z + 0.02],
      turn: [0, 0, Math.atan2(y - b, x - a)],
    });
  }
  parts.push(
    { shape: rbox(1.02, 0.25, 0.03, 0.012), ...S.enamel, at: [0, up + 1.15, z + 0.1] },
    { shape: box(1.07, 0.3, 0.02), ...S.brass, at: [0, up + 1.15, z + 0.085] },
    { shape: cyl(0.05, 0.06, 0.05, 10), ...S.brass, at: [0, up + 1.4, z + 0.02] },
  );
  return parts.map((p) => ({ ...p, bone: 'stage' }));
}

export const head = (S, skin) =>
  [
    { shape: ball(0.165, 16, 12), ...skin },
    { shape: ball(0.032, 8, 6), ...S.paint('#ff9d8a', 0.5), at: [0.165, -0.015, 0] },
    { shape: ball(0.03, 6, 5), ...S.paint('#ffa79a', 0.7), at: [0.128, -0.045, 0.085], turn: [0, -0.55, 0], size: [0.4, 0.8, 1] },
  ].map((p) => ({ ...p, bone: 'head' }));
export const eyes = (S) => [0.056, -0.056].map((z) => ({ shape: ball(0.022, 8, 6), ...S.ink, at: [0.15, 0, z], bone: 'eyes' }));
export const shoes = (stuff) => [0.08, -0.08].map((z) => ({ shape: ball(0.05, 8, 6), ...stuff, at: [0.1, 0.02, z], size: [1.5, 0.7, 1], bone: 'body' }));
/** A night cap, from ten to six and on the days around Christmas. */
export const cap = (S) => {
  const wool = S.paint(S.c.cream, 0.95),
    cloth = S.paint(WHITE, 0.6),
    out = [
      {
        shape: lathe(
          [
            [0.172, -0.01],
            [0.168, 0.05],
            [0.13, 0.13],
            [0, 0.205],
          ],
          16,
        ),
        ...cloth,
        tint: 'hat',
      },
      { shape: ring(0.166, 0.034, 18, 6), ...wool, at: [0, 0.01, 0], turn: [PI / 2, 0, 0] },
      { shape: ball(0.048, 8, 6), ...wool, at: [-0.225, 0, 0.1] },
    ];
  for (let i = 0; i < 4; i++) {
    const k = i / 3;
    out.push({ shape: ball(0.085 - k * 0.045, 8, 6), ...cloth, at: [-0.05 - k * 0.15, 0.15 - k * k * 0.13, 0.03 + k * 0.05], tint: 'hat' });
  }
  return out.map((p) => ({ ...p, bone: 'cap' }));
};
export const arm = (S, skin, bone) => [
  { shape: cyl(0.043, 0.035, 0.2, 8), ...S.paint(WHITE, 0.55), at: [0.1, 0, 0], turn: [0, 0, PI / 2], tint: 'sleeve', bone },
  { shape: ball(0.045, 8, 6), ...S.paint(WHITE, 0.55), tint: 'sleeve', bone },
  { shape: ball(0.043, 8, 6), ...skin, at: [0.215, 0, 0], bone },
];
export const key = (S) =>
  [
    { shape: cyl(0.018, 0.018, 0.1, 6), ...S.brass, at: [-0.04, 0, 0], turn: [0, 0, PI / 2] },
    { shape: ring(0.055, 0.017, 12, 5), ...S.brass, at: [-0.11, 0.055, 0], turn: [0, PI / 2, 0] },
    { shape: ring(0.055, 0.017, 12, 5), ...S.brass, at: [-0.11, -0.055, 0], turn: [0, PI / 2, 0] },
  ].map((p) => ({ ...p, bone: 'key' }));
/** The red flag of an agent that stopped. */
export const flag = (S) =>
  [
    { shape: cyl(0.018, 0.018, 1.5, 6), ...S.brass, at: [0, 0.75, 0] },
    { shape: rbox(0.4, 0.33, 0.03, 0.012), ...S.paint('#ff2c44', 0.45, 0, 0, 0.9), at: [0.2, 1.3, 0] },
    { shape: box(0.06, 0.15, 0.02), ...S.paint(WHITE, 0.5, 0, 0, 0.8), at: [0.2, 1.34, 0.014] },
    { shape: box(0.06, 0.05, 0.02), ...S.paint(WHITE, 0.5, 0, 0, 0.8), at: [0.2, 1.215, 0.014] },
  ].map((p) => ({ ...p, bone: 'flag' }));
/** A small round table with a felt top: for polishing, writing and stamping. */
export const table = (S, bone) =>
  [
    {
      shape: lathe(
        [
          [0, 0],
          [0.13, 0],
          [0.13, 0.03],
          [0.035, 0.07],
          [0.03, 0.2],
          [0.17, 0.26],
          [0.18, 0.29],
          [0, 0.29],
        ],
        16,
      ),
      ...S.wood,
    },
    {
      shape: lathe(
        [
          [0, 0.3],
          [0.15, 0.33],
          [0.17, 0.3],
          [0.17, 0.28],
        ],
        16,
      ),
      ...S.felt,
    },
    { shape: ring(0.175, 0.012, 18, 5), ...S.brass, at: [0, 0.285, 0], turn: [PI / 2, 0, 0] },
  ].map((p) => ({ ...p, bone }));

/** The names of bones and tints become the numbers the shader reads. */
export const finish = (parts) => parts.map(({ bone, tint, own, ...p }) => ({ ...p, own: { ...own, aBone: [BONES[bone], tint ? TINTS[tint] : 0] } }));
