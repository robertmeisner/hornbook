// models.js: the small things of the city, each melted into one shape: rooms, trucks, boats, cranes, helicopters, drawing lamps, the airship, the lighthouse.
// A part marked `tint` takes the colour of its instance, a part with `glow` shines. Everything drives and flies along +x and stands on y = 0.

// The colour 'gold' is the gold of the kit, the light of finished work and of homes: the shader mixes it (shade.js), so that it follows the look.
const GOLD = 2;

/** Makes parts for kit.melt out of a few basic shapes. */
export class Parts {
  constructor(kit) {
    const { THREE } = kit,
      own = (g) => kit.own(g);
    this.kit = kit;
    this.shapes = {
      box: own(new THREE.BoxGeometry(1, 1, 1)),
      tube: own(new THREE.CylinderGeometry(0.5, 0.5, 1, 14)),
      cone: own(new THREE.ConeGeometry(0.5, 1, 14)),
      ball: own(new THREE.SphereGeometry(0.5, 18, 12)),
      dome: own(new THREE.SphereGeometry(0.5, 16, 8, 0, 6.2832, 0, 1.5708)),
      gable: own(gable(THREE)),
      pyramid: own(new THREE.ConeGeometry(0.7072, 1, 4, 1).rotateY(Math.PI / 4)),
    };
  }
  /**
   * at: the middle of its foot. For the houses of the city: from = the finished task with which it appears, base = the height it grows from,
   * house = the number under which it can sink (skyline.js), 0 for all that never does.
   */
  make(shape, at, size, colour, { glow = 0, tint = 0, turn, from = -1, base = 0, house = 0, middle = false } = {}) {
    const lift = middle || shape === 'dome' ? 0 : size[1] / 2, gold = colour === 'gold';
    return { shape: this.shapes[shape], keep: true, at: [at[0], at[1] + lift, at[2]], size, turn, colour: gold ? '#fff' : colour,
      own: { aSkin: [glow + (gold ? GOLD : 0), tint], aFrom: [from, base, house] } };
  }
  melt(parts) {
    return this.kit.own(this.kit.melt(parts));
  }
}

/** A gabled roof, one wide, one high, one deep, its ridge along x. */
function gable(THREE) {
  const s = new THREE.Shape(
      [
        [-0.5, -0.5],
        [0.5, -0.5],
        [0, 0.5],
      ].map(([x, y]) => new THREE.Vector2(x, y)),
    ),
    g = new THREE.ExtrudeGeometry(s, { depth: 1, bevelEnabled: false }).translate(0, 0, -0.5).rotateY(Math.PI / 2);
  return g;
}

const DARK = '#2c2350',
  STEEL = '#6f63b0',
  PALE = '#d9d0ff',
  WARM = 'gold';
export function models(parts) {
  const p = (...a) => parts.make(...a),
    made = {},
    add = (name, list) => {
      made[name] = parts.melt(list);
    };
  // a room: what a task is on its way, until it is built into a tower
  add('room', [
    p('box', [0, 0, 0], [1.6, 0.86, 1], '#fff', { tint: 1 }),
    p('box', [0, 0.86, 0], [1.72, 0.09, 1.12], PALE),
    ...[-0.4, 0.4].flatMap((x) => [0.505, -0.505].map((z) => p('box', [x, 0.26, z], [0.44, 0.42, 0.03], WARM, { glow: 1 }))),
    ...[0.81, -0.81].map((x) => p('box', [x, 0.26, 0], [0.03, 0.42, 0.5], WARM, { glow: 1 })),
  ]);
  add('truck', [
    p('box', [-0.1, 0.24, 0], [2, 0.14, 1.06], STEEL),
    p('box', [1.24, 0.2, 0], [0.62, 0.84, 1], PALE),
    p('box', [1.42, 0.62, 0], [0.3, 0.3, 0.86], '#8fe3ff', { glow: 0.7 }),
    ...[0.32, -0.32].map((z) => p('box', [1.56, 0.3, z], [0.05, 0.14, 0.2], '#fff6df', { glow: 1 })),
    ...[0.4, -0.4].map((z) => p('box', [-1.1, 0.26, z], [0.05, 0.1, 0.18], '#b69cff', { glow: 1 })),
    ...[-0.7, 0, 1.15].flatMap((x) =>
      [0.44, -0.44].map((z) => p('tube', [x, 0.2, z], [0.42, 0.16, 0.42], DARK, { turn: [Math.PI / 2, 0, 0], middle: true })),
    ),
  ]);
  add('car', [
    p('box', [0, 0.08, 0], [0.92, 0.2, 0.44], '#fff', { tint: 1, glow: 0.7 }),
    p('box', [-0.06, 0.28, 0], [0.5, 0.16, 0.38], '#2c2350', { glow: 0.2 }),
    p('box', [0.46, 0.14, 0], [0.04, 0.08, 0.36], '#fff8e8', { glow: 1 }),
    p('box', [-0.46, 0.14, 0], [0.04, 0.08, 0.36], '#b69cff', { glow: 1 }),
  ]);
  add('boat', [
    p('box', [-0.1, -0.12, 0], [2.3, 0.42, 1.2], '#7a5cc8'),
    p('cone', [1.28, 0.09, 0], [0.42, 0.62, 1.18], '#7a5cc8', { turn: [0, 0, -Math.PI / 2], middle: true }),
    p('box', [-0.1, 0.3, 0], [2.4, 0.06, 1.3], PALE),
    p('tube', [-1.05, 0.3, 0], [0.07, 1.7, 0.07], STEEL),
    p('ball', [-1.05, 2, 0], [0.3, 0.34, 0.3], '#fff', { glow: 1, tint: 1 }),
  ]);
  cranes(add, p);
  fliers(add, p);
  // a big drawing lamp that bends over the plan: foot with the lower arm, and the upper arm with its head, which nods about its elbow
  add('lampFoot', [
    p('tube', [0, 0, 0], [1.05, 0.16, 1.05], '#fff', { tint: 0.8 }),
    p('tube', [0, 0.1, 0], [0.13, 2.1, 0.13], PALE),
    p('ball', [0, 2.2, 0], [0.26, 0.26, 0.26], STEEL),
  ]);
  add('lampHead', [
    p('tube', [0.72, 0.16, 0], [0.12, 1.56, 0.12], PALE, { turn: [0, 0, -1.32], middle: true }),
    p('ball', [1.5, 0.3, 0], [0.42, 0.42, 0.42], '#fff', { tint: 1 }),
    p('cone', [1.62, 0.02, 0], [1.16, 0.74, 1.16], '#fff', { tint: 1, turn: [0, 0, 0.26], middle: true }),
    p('tube', [1.7, -0.36, 0], [0.86, 0.06, 0.86], WARM, { glow: 1, turn: [0, 0, 0.26], middle: true }),
    p('ball', [1.86, 0.2, 0.26], [0.13, 0.13, 0.13], DARK),
    p('ball', [1.86, 0.2, -0.26], [0.13, 0.13, 0.13], DARK),
  ]);
  add('sheet', [
    p('box', [0, 0, 0], [1, 0.1, 1], '#4a63d8', { tint: 0.35, glow: 0.4 }),
    ...[-0.25, 0, 0.25].flatMap((k) => [
      p('box', [k, 0.1, 0], [0.012, 0.012, 0.94], '#a9c4ff', { glow: 0.55 }),
      p('box', [0, 0.1, k], [0.94, 0.012, 0.012], '#a9c4ff', { glow: 0.55 }),
    ]),
  ]);
  // its rim shines while somebody works there
  add('plot', [p('box', [0, 0, 0], [1, 0.1, 1], '#fff', { tint: 1, glow: 1 }), p('box', [0, 0.05, 0], [0.92, 0.07, 0.92], '#3b2f6a')]);
  return made;
}

function cranes(add, p) {
  const rungs = Array.from({ length: 8 }, (_, i) => p('box', [0, i / 8 + 0.03, 0], [0.36, 0.018, 0.36], '#fff', { tint: 1 }));
  add('mast', [
    ...[
      [0.15, 0.15],
      [-0.15, 0.15],
      [0.15, -0.15],
      [-0.15, -0.15],
    ].map(([x, z]) => p('box', [x, 0, z], [0.07, 1, 0.07], '#fff', { tint: 1, glow: 0.28 })),
    ...rungs,
  ]);
  // the cab looks along the arm with two round eyes
  add('arm', [
    p('box', [0, 0, 0], [0.62, 0.62, 0.6], '#fff', { tint: 1, glow: 0.28 }),
    p('box', [0, 0.62, 0], [0.7, 0.08, 0.68], DARK),
    ...[0.15, -0.15].flatMap((z) => [
      p('ball', [0.31, 0.34, z], [0.1, 0.26, 0.26], '#fffbe9', { glow: 1, middle: true }),
      p('ball', [0.36, 0.33, z], [0.05, 0.12, 0.12], '#120b24', { middle: true }),
    ]),
    p('box', [1.95, 0.72, 0], [3.7, 0.1, 0.22], '#fff', { tint: 1, glow: 0.28 }),
    p('box', [1.5, 1.0, 0], [2.7, 0.05, 0.05], '#fff', { tint: 1, glow: 0.28, turn: [0, 0, -0.13] }),
    p('box', [0, 0.7, 0], [0.12, 0.7, 0.12], '#fff', { tint: 1, glow: 0.28 }),
    p('box', [-0.95, 0.72, 0], [1.5, 0.1, 0.22], '#fff', { tint: 1, glow: 0.28 }),
    p('box', [-1.5, 0.36, 0], [0.5, 0.42, 0.42], DARK),
    p('ball', [3.8, 0.84, 0], [0.13, 0.13, 0.13], PALE, { glow: 1 }),
  ]);
}

function fliers(add, p) {
  add('copter', [
    p('ball', [0.1, 0, 0], [1.3, 0.96, 0.96], '#fff', { tint: 1, middle: true }),
    p('ball', [0.42, 0.04, 0], [0.86, 0.72, 0.8], '#d8f4ff', { glow: 0.85, middle: true }),
    p('box', [-1.02, 0.06, 0], [1.3, 0.16, 0.16], '#fff', { tint: 1 }),
    p('box', [-1.6, 0.1, 0], [0.26, 0.6, 0.07], '#fff', { tint: 1 }),
    p('tube', [0, 0.42, 0], [0.1, 0.24, 0.1], STEEL),
    ...[0.4, -0.4].flatMap((z) => [p('box', [0.05, -0.66, z], [1.25, 0.06, 0.07], PALE), p('box', [0.3, -0.62, z * 0.85], [0.05, 0.3, 0.05], PALE)]),
    p('ball', [0.2, -0.5, 0], [0.3, 0.2, 0.3], WARM, { glow: 1, middle: true }),
  ]);
  add('rotor', [p('box', [0, 0, 0], [2.5, 0.03, 0.13], PALE, { middle: true }), p('box', [0, 0, 0], [0.13, 0.03, 2.5], PALE, { middle: true })]);
}

/** The airship that carries the version, about ten long. */
export function airship(parts) {
  const p = (...a) => parts.make(...a),
    rings = [-3.55, 3.55].map((x) => p('tube', [x, 0, 0], [2.18, 0.14, 2.18], 'gold', { turn: [0, 0, Math.PI / 2], middle: true, glow: 0.55 }));
  return parts.melt([
    p('ball', [0, 0, 0], [10, 3, 3], '#8b5cff', { middle: true }),
    ...rings,
    p('box', [0, -2, 0], [2.6, 0.62, 0.9], PALE),
    p('box', [0, -1.8, 0], [2.64, 0.24, 0.94], WARM, { glow: 1 }),
    ...[0, 1, 2, 3].map((i) => p('box', [-4.3, 0, 0], [1.5, 2.9, 0.12], i % 2 ? '#c07bff' : '#9a5fe0', { turn: [(i * Math.PI) / 4, 0, 0], middle: true })),
    p('ball', [5, 0, 0], [0.3, 0.3, 0.3], '#fff4d8', { glow: 1, middle: true }),
  ]);
}

/** The lighthouse on its rock. Its lamp is lit by the world, only when something waits for a person. */
export function lighthouse(parts, [x, z]) {
  const p = (dx, y, dz, ...a) => parts.make(a[0], [x + dx, y, z + dz], ...a.slice(1)),
    stripes = Array.from({ length: 5 }, (_, i) => p(0, 0.9 + i * 1.02, 0, 'tube', [1.7 - i * 0.16, 1.03, 1.7 - i * 0.16], i % 2 ? '#8b5cff' : '#efe8ff'));
  return [
    p(0, -0.6, 0, 'ball', [6, 2.2, 5], '#5d5288', { middle: true }),
    p(1.6, -0.4, 0.9, 'ball', [3.4, 1.4, 2.8], '#4d4378', { middle: true }),
    p(0, 0.3, 0, 'tube', [2.3, 0.7, 2.3], '#7a6cb8'),
    ...stripes,
    p(0, 6, 0, 'tube', [1.5, 0.12, 1.5], DARK),
    p(0, 6.86, 0, 'cone', [1.4, 0.8, 1.4], '#8b5cff'),
    p(1.9, 0.2, 0.6, 'box', [1.3, 0.8, 1], '#efe8ff'),
    p(1.9, 1, 0.6, 'gable', [1.3, 0.5, 1.2], '#8b5cff'),
  ];
}
