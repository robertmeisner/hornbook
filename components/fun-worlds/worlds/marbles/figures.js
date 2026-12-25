// figures.js: the two figures of the little theatres. A maker hammers, polishes or writes; a judge weighs, looks through a glass or stamps. Both face +x
// and are turned a little to the viewer.
import { ball, box, cyl, lathe, rbox, ring } from './shapes.js';
import { PI, WHITE, arm, cap, eyes, finish, flag, head, key, shoes, stage, table } from './theatre.js';

export function makerParts(S) {
  const skin = S.paint(S.c.skin, 0.45),
    coat = S.paint(WHITE, 0.55);
  return finish([
    ...stage(S),
    ...head(S, skin),
    ...eyes(S),
    ...shoes(S.leather),
    ...cap(S),
    ...key(S),
    ...flag(S),
    ...table(S, 'benchB'),
    {
      shape: lathe(
        [
          [0, 0],
          [0.17, 0],
          [0.185, 0.06],
          [0.165, 0.2],
          [0.12, 0.34],
          [0.06, 0.4],
          [0, 0.41],
        ],
        16,
      ),
      ...coat,
      tint: 'coat',
      bone: 'body',
    },
    {
      shape: lathe(
        [
          [0.188, 0.03],
          [0.192, 0.07],
          [0.172, 0.2],
          [0.145, 0.285],
        ],
        16,
      ),
      ...S.leather,
      at: [0.006, 0, 0],
      bone: 'body',
    },
    { shape: ball(0.05, 8, 6), ...S.leather, at: [0.143, -0.062, 0.036], turn: [0.45, 0, 0], size: [0.55, 0.5, 1.05], bone: 'head' },
    { shape: ball(0.05, 8, 6), ...S.leather, at: [0.143, -0.062, -0.036], turn: [-0.45, 0, 0], size: [0.55, 0.5, 1.05], bone: 'head' },
    {
      shape: lathe(
        [
          [0, 0.2],
          [0.09, 0.185],
          [0.145, 0.12],
          [0.158, 0.05],
          [0.21, 0.035],
          [0.205, 0.02],
          [0.15, 0.02],
        ],
        16,
      ),
      ...S.paint(WHITE, 0.5),
      tint: 'hat',
      bone: 'hat',
    },
    { shape: cyl(0.16, 0.162, 0.035, 16), ...S.brass, at: [0, 0.055, 0], bone: 'hat' },
    ...arm(S, skin, 'left'),
    ...arm(S, skin, 'handA'),
    { shape: cyl(0.014, 0.016, 0.3, 6), ...S.leather, at: [0.23, 0.1, 0], bone: 'handA' },
    { shape: rbox(0.18, 0.11, 0.11, 0.02), ...S.steel, at: [0.24, 0.26, 0], bone: 'handA' },
    ...arm(S, skin, 'handB'),
    { shape: ball(0.075, 8, 6), ...S.felt, at: [0.25, -0.03, 0], size: [1, 0.6, 1.2], bone: 'handB' },
    ...arm(S, skin, 'handC'),
    { shape: cyl(0.006, 0.014, 0.12, 6), ...S.brass, at: [0.25, -0.03, 0], turn: [0, 0, -0.3], bone: 'handC' },
    { shape: ball(0.05, 8, 6), ...S.paint(S.c.cream, 0.8), at: [0.21, 0.14, 0], turn: [0, 0, 0.35], size: [0.5, 2.6, 0.9], bone: 'handC' },
    { shape: rbox(0.24, 0.1, 0.22, 0.03), ...S.leather, at: [0, 0.05, 0], bone: 'benchA' },
    {
      shape: lathe(
        [
          [0, 0],
          [0.12, 0],
          [0.06, 0.07],
          [0.06, 0.1],
          [0.12, 0.17],
          [0, 0.17],
        ],
        12,
      ),
      ...S.dull,
      at: [0, 0.1, 0],
      bone: 'benchA',
    },
    { shape: rbox(0.32, 0.06, 0.2, 0.02), ...S.steel, at: [0, 0.28, 0], bone: 'benchA' },
  ]);
}

export function judgeParts(S) {
  const skin = S.paint(S.c.skin, 0.45),
    dark = S.paint('#33265e', 0.5),
    hair = S.paint('#efe8fa', 0.8),
    coat = S.paint(WHITE, 0.55);
  const pan = (x) => [
    {
      shape: lathe(
        [
          [0, 0],
          [0.08, 0.012],
          [0.12, 0.045],
          [0.124, 0.05],
          [0.08, 0.02],
          [0, 0.01],
        ],
        14,
      ),
      ...S.brass,
      at: [x, -0.31, 0.09],
    },
    { shape: box(0.008, 0.27, 0.008), ...S.brass, at: [x + 0.055, -0.14, 0.05], turn: [-0.28, 0, 0.38] },
    { shape: box(0.008, 0.27, 0.008), ...S.brass, at: [x - 0.055, -0.14, 0.05], turn: [-0.28, 0, -0.38] },
  ];
  return finish([
    ...stage(S),
    ...head(S, skin),
    ...eyes(S),
    ...shoes(S.ink),
    ...cap(S),
    ...key(S),
    ...flag(S),
    ...table(S, 'benchB'),
    {
      shape: lathe(
        [
          [0, 0],
          [0.18, 0],
          [0.19, 0.05],
          [0.15, 0.22],
          [0.115, 0.35],
          [0.06, 0.41],
          [0, 0.42],
        ],
        16,
      ),
      ...dark,
      bone: 'body',
    },
    {
      shape: lathe(
        [
          [0, 0.05],
          [0.12, 0.05],
          [0.13, 0.2],
          [0.07, 0.36],
          [0, 0.37],
        ],
        12,
      ),
      ...coat,
      at: [0.055, 0, 0],
      tint: 'coat',
      bone: 'body',
    },
    { shape: rbox(0.03, 0.05, 0.11, 0.01), ...coat, at: [0.1, 0.39, 0], tint: 'coat', bone: 'body' },
    ...[0.06, -0.06].map((z) => ({ shape: ring(0.045, 0.009, 14, 5), ...S.brass, at: [0.155, 0.03, z], turn: [0, PI / 2, 0], bone: 'head' })),
    ...[0.13, -0.13].map((z) => ({ shape: ball(0.07, 8, 6), ...hair, at: [-0.02, -0.02, z], bone: 'head' })),
    { shape: cyl(0.135, 0.125, 0.22, 16), ...dark, at: [0, 0.14, 0], bone: 'hat' },
    { shape: cyl(0.215, 0.215, 0.018, 18), ...dark, at: [0, 0.03, 0], bone: 'hat' },
    { shape: cyl(0.132, 0.13, 0.045, 16), ...coat, at: [0, 0.065, 0], tint: 'hat', bone: 'hat' },
    ...arm(S, skin, 'left'),
    ...arm(S, skin, 'handA'),
    { shape: cyl(0.012, 0.014, 0.13, 6), ...S.leather, at: [0.24, 0.06, 0], bone: 'handA' },
    { shape: ring(0.085, 0.016, 18, 6), ...S.brass, at: [0.25, 0.2, 0], turn: [0, PI / 2 - 0.5, 0], bone: 'handA' },
    { shape: cyl(0.08, 0.08, 0.008, 14), ...S.paint('#cdeeff', 0.05, 0.6, 0, 0.25), at: [0.25, 0.2, 0], turn: [0, -0.5, PI / 2], bone: 'handA' },
    ...arm(S, skin, 'handB'),
    { shape: cyl(0.03, 0.07, 0.12, 10), ...S.wood, at: [0.24, -0.02, 0], bone: 'handB' },
    { shape: cyl(0.085, 0.085, 0.04, 12), ...S.brass, at: [0.24, -0.1, 0], bone: 'handB' },
    { shape: cyl(0.1, 0.12, 0.04, 14), ...S.brass, at: [0.19, 0.02, 0], bone: 'benchA' },
    { shape: cyl(0.02, 0.026, 0.62, 8), ...S.brass, at: [0.19, 0.33, -0.09], bone: 'benchA' },
    { shape: ball(0.035, 8, 6), ...S.brass, at: [0.19, 0.66, -0.09], bone: 'benchA' },
    ...[
      { shape: rbox(0.42, 0.028, 0.028, 0.01), ...S.brass },
      ...pan(-0.19),
      ...pan(0.19),
      { shape: cyl(0.05, 0.055, 0.09, 10), ...S.brass, at: [0.19, -0.25, 0.09] },
    ].map((p) => ({ ...p, bone: 'handC' })),
  ]);
}
