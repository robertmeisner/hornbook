// village-shapes.js: everything of the village that stands still, as one shape. The windows of a house shine as much as its station is at work:
// `house` names the station (see HOUSES), house 0 always shines.
import * as THREE from 'three';
import { DECK, HOUSE, PLAZAS, POND, R, RAD, TRACK, beside } from './places.js';
import { C, SMOOTH, Shape, at, ball, box, cone, cyl, ring, soft, stand } from './shape.js';

export const HOUSES = { idea: 1, refine: 2, ready: 3, build: 4, review: 5, waiting: 6, landing: 7, accept: 8, version: 9 };
const HALF = Math.PI / 2,
  lit = (key, glow = 1) => ({ glow, house: HOUSES[key] ?? 0 });

/** Lamp posts beside the ways: [p, a, the station whose work lights them]. */
export const LAMPS = [
  [55, -78, 'idea'],
  [36, -84, 'refine'],
  [49, -58, 'refine'],
  [62, -44, 'ready'],
  [45, -16, 'ready'],
  [19, 45, 'build'],
  [41, 34, 'build'],
  [33, 87, 'review'],
  [52, 70, 'review'],
  [50, 57, 'waiting'],
  [59, 79, 'landing'],
  [76, 53, 'accept'],
  [83, 14, 'accept'],
  [74, 12, 'accept'],
];

function mill() {
  // building: a saw mill with a warm window and a chimney
  const k = new Shape(),
    on = lit('build');
  k.add(soft(1.5, 0.8, 1, 0.05), '#e56fb0', at(0, 0.4, 0), SMOOTH)
    .add(box(1.56, 0.1, 1.06), C.woodDark, at(0, 0.05, 0))
    .add(box(0.44, 0.56, 0.06), C.ink, at(-0.36, 0.3, 0.5))
    .add(box(0.36, 0.48, 0.04), C.warm, at(-0.36, 0.27, 0.53), on)
    .add(box(0.36, 0.26, 0.05), C.warm, at(0.34, 0.45, 0.5), on)
    .add(box(0.03, 0.28, 0.07), C.cream, at(0.34, 0.45, 0.51))
    .add(box(0.38, 0.03, 0.07), C.cream, at(0.34, 0.45, 0.51));
  for (const x of [-0.5, 0, 0.5]) k.add(cyl(0.33, 0.33, 1.12, 3), C.snow, at(x, 0.92, 0, HALF, 0.52, 0, 0.88, 1, 1));
  return k.add(cyl(0.1, 0.12, 0.6, 7), C.stoneDark, at(0.55, 1.25, -0.25)).add(cyl(0.13, 0.13, 0.07, 7), C.snow, at(0.55, 1.56, -0.25));
}
function logs() {
  const k = new Shape();
  for (const [x, y] of [
    [0, 0.1],
    [0.21, 0.1],
    [0.42, 0.1],
    [0.1, 0.28],
    [0.31, 0.28],
    [0.21, 0.46],
  ]) {
    k.add(cyl(0.1, 0.1, 0.8), C.wood, at(x, y, 0, HALF)).add(cyl(0.075, 0.075, 0.82), C.cream, at(x, y, 0, HALF));
  }
  return k;
}
function school() {
  // refining: a school house
  const k = new Shape()
      .add(soft(1.15, 0.85, 1, 0.05), '#cbb8ff', at(0, 0.42, 0), SMOOTH)
      .add(cone(0.98, 0.7, 4), C.snow, at(0, 1.18, 0, 0, Math.PI / 4))
      .add(box(0.3, 0.5, 0.05), '#5a3fb0', at(0, 0.27, 0.5)),
    on = lit('refine');
  for (const x of [-0.36, 0.36]) k.add(box(0.22, 0.28, 0.05), C.warm, at(x, 0.48, 0.5), on);
  for (const x of [-0.57, 0.57]) k.add(box(0.05, 0.28, 0.5), C.warm, at(x, 0.48, 0), on);
  return k
    .add(soft(0.3, 0.4, 0.3, 0.03), C.cream, at(0, 1.62, 0), SMOOTH)
    .add(cone(0.28, 0.3, 4), '#5a3fb0', at(0, 1.95, 0, 0, Math.PI / 4))
    .add(ball(0.08), C.warm, at(0, 1.62, 0.14), lit('refine', 0.7));
}
function hornbook() {
  // the paddle from which children learned their letters
  const k = new Shape()
    .add(soft(0.62, 0.8, 0.08, 0.035), C.wood, at(0, 1.1, 0), SMOOTH)
    .add(soft(0.14, 0.46, 0.07, 0.03), C.wood, at(0, 0.5, 0), SMOOTH)
    .add(cyl(0.05, 0.05, 0.5, 6), C.woodDark, at(0, 0.2, -0.02))
    .add(box(0.48, 0.64, 0.03), C.cream, at(0, 1.12, 0.045));
  for (let r = 0; r < 4; r++)
    for (let c = 0; c < 5; c++) {
      k.add(
        box(0.05, 0.07, 0.02),
        [C.magenta, C.violet, C.cyan][(r + c) % 3],
        at(-0.17 + c * 0.085, 1.34 - r * 0.14, 0.06, 0, 0, (r * c) % 2 ? 0.5 : 0),
      );
    }
  return k;
}
function glass() {
  // review: a magnifying glass as tall as a house
  return new Shape()
    .add(ring(0.95, 0.11, 34), C.cream, at(0, 1.75, 0), SMOOTH)
    .add(ring(0.95, 0.055, 34), C.cyan, at(0, 1.75, 0.1), { smooth: true, ...lit('review') })
    .add(cyl(0.12, 0.17, 0.8, 10), C.violet, at(0, 0.42, 0), SMOOTH)
    .add(cyl(0.45, 0.54, 0.12, 12), C.stoneDark, at(0, 0.06, 0))
    .add(ring(0.96, 0.085, 14, 1.5), C.snow, at(0, 1.82, 0, 0, 0, 0.82), SMOOTH);
}
function nursery() {
  // ideas: a small glass house in which seeds are kept warm
  const k = new Shape()
    .add(cyl(0.72, 0.76, 0.2, 10), C.stone, at(0, 0.1, 0))
    .add(new THREE.SphereGeometry(0.64, 14, 6, 0, 6.3, 0, HALF), '#b9ecff', at(0, 0.2, 0), { smooth: true, ...lit('idea', 0.75) });
  for (let i = 0; i < 4; i++) k.add(ring(0.655, 0.022, 14, Math.PI), C.cream, at(0, 0.2, 0, 0, (i * Math.PI) / 4), SMOOTH);
  return k.add(ball(0.09, 1), C.warm, at(0, 0.88, 0), lit('idea'));
}
/** The landing: the platform beside the railway, and the station house with its clock tower that stands on it. */
function platform() {
  const k = new Shape().add(box(2.5, 0.42, 0.62), C.stone, at(0, 0.2, 0));
  for (const x of [-1.15, 1.15]) k.add(cyl(0.03, 0.03, 0.75, 6), C.ink, at(x, 0.75, 0.2)).add(ball(0.1), C.warm, at(x, 1.17, 0.2), lit('landing'));
  return k;
}
function stationHouse() {
  const k = new Shape()
    .add(soft(1.5, 0.75, 0.55, 0.04), '#ffc3e0', at(0, 0.78, -0.05), SMOOTH)
    .add(box(1.8, 0.09, 0.95), C.snow, at(0, 1.2, 0));
  for (const x of [-0.5, 0, 0.5]) k.add(box(0.26, 0.34, 0.6), C.warm, at(x, 0.75, -0.04), lit('landing'));
  return k.add(soft(0.42, 1.2, 0.42, 0.04), C.cream, at(0, 1.6, -0.02), SMOOTH).add(cone(0.4, 0.45, 4), C.magenta, at(0, 2.42, -0.02, 0, Math.PI / 4));
}
function pad() {
  // versions: the place from which the rocket goes up
  const k = new Shape()
    .add(cyl(0.95, 1.08, 0.16, 18), C.stoneDark, at(0, 0.08, 0))
    .add(cyl(0.72, 0.72, 0.03, 18), C.amber, at(0, 0.17, 0), lit('version', 0.5))
    .add(cyl(0.6, 0.6, 0.04, 18), C.ink, at(0, 0.175, 0));
  for (let i = 0; i < 11; i++) k.add(box(0.05, 0.05, 0.5), C.metal, at(-0.82, 0.3 + i * 0.25, 0, 0.8 * (i % 2 ? 1 : -1)));
  for (const z of [-0.18, 0.18]) k.add(box(0.06, 2.9, 0.06), C.metal, at(-0.82, 1.55, z));
  return k.add(box(0.46, 0.06, 0.16), C.metal, at(-0.6, 2.05, 0)).add(ball(0.08), C.magenta, at(-0.82, 3.05, 0), lit('version'));
}
/** The board of the gate looks up to the first sight. */
export const BOARD = [0, 1.18, 0, -0.62];
export function gate() {
  // done: the garden gate to the forest; its board carries the number
  const k = new Shape();
  for (const x of [-0.86, 0.86])
    k.add(cyl(0.07, 0.09, 1.05, 7), C.wood, at(x, 0.5, -0.12)).add(ball(0.13, 1), C.mint, at(x * 1.22, 1.05, 0), { glow: 1 });
  return k.add(soft(2.05, 0.62, 0.1, 0.04), '#3a2c78', at(...BOARD), SMOOTH).add(box(2, 0.06, 0.16), C.snow, at(0, 1.44, -0.24, BOARD[3]));
}
export function snowman() {
  const k = new Shape();
  for (const [r, y] of [
    [0.26, 0.2],
    [0.18, 0.52],
    [0.13, 0.77],
  ])
    k.add(ball(r, 2), C.snow, at(0, y, 0), SMOOTH);
  for (const x of [-0.045, 0.045]) k.add(ball(0.02, 0), C.ink, at(x, 0.81, 0.12));
  return k.add(cone(0.03, 0.16, 6), C.amber, at(0, 0.77, 0.18, HALF));
}
export const snowmanHat = () =>
  new Shape().add(cyl(0.1, 0.1, 0.14, 9), C.violet, at(0, 0.07, 0)).add(cyl(0.16, 0.16, 0.02, 9), C.violet, at(0, 0, 0));
const fence = (n) => {
  const k = new Shape();
  for (let i = 0; i < n; i++) k.add(box(0.07, 0.34, 0.04), C.cream, at((i - (n - 1) / 2) * 0.16, 0.17, 0));
  return k.add(box(n * 0.16, 0.04, 0.03), C.cream, at(0, 0.12, 0)).add(box(n * 0.16, 0.04, 0.03), C.cream, at(0, 0.24, 0));
};

export const lampPost = () =>
  new Shape()
    .add(cyl(0.025, 0.04, 0.8, 6), C.ink, at(0, 0.4, 0))
    .add(ball(0.1), '#ffffff', at(0, 0.86, 0), { glow: 1 })
    .add(cone(0.13, 0.08, 7), C.snow, at(0, 0.97, 0));
/** A frozen pond between the ways, with the tracks of skates. */
function pond(k) {
  const lay = (shape, colour, h, glow = 0) => {
      const g = shape.toNonIndexed(),
        p = g.attributes.position,
        q = {};
      for (let i = 0; i < p.count; i++) {
        beside(POND, p.getX(i) * 1.05, -p.getY(i) * 0.75, h, q);
        p.setXYZ(i, q.x, q.y, q.z);
      }
      k.add(g, colour, null, { glow });
    };
  lay(new THREE.RingGeometry(0, 0.94, 36, 4), C.snow, 0.035);
  lay(new THREE.RingGeometry(0, 0.85, 36, 4), '#9fd3f5', 0.05, 0.25);
  for (const [x, y, r, w] of [
    [0.1, 0.1, 0.5, 0.4],
    [-0.25, -0.1, 0.42, 3.4],
    [0.3, -0.25, 0.3, 1.9],
  ])
    lay(new THREE.RingGeometry(r, r + 0.022, 20, 1, w, 2.6).translate(x, y, 0), '#e8f7ff', 0.062, 0.5);
}

/** Where the houses stand: [p, a, yaw, size, how far it leans back, and to the side]. The roof of each is the place of the station's name. */
export const STANDS = {
  idea: [44, -104, 50, 1.15],
  refine: [25, -80, 44, 1.12],
  build: [16.5, -40, 26, 1.12],
  review: [27, 88, -72, 1.05, 0.2, 0.42],
};

export function village() {
  const k = new Shape(),
    put = (shape, p, a, yaw = 0, size = 1, h = 0) => k.join(shape, stand(p, a, h, yaw, size)),
    house = (shape, key) => {
      const [p, a, yaw, size, lean = 0, side = 0] = STANDS[key];
      k.join(shape, stand(p, a, 0, yaw, size).multiply(at(0, 0, 0, -lean, 0, side)));
    };
  house(nursery(), 'idea');
  house(school(), 'refine');
  house(mill(), 'build');
  house(glass(), 'review');
  put(platform(), HOUSE.p, HOUSE.a);
  // on the shoulder of the planet the tower would lie on its side in the first sight: the house leans towards the village and turns to the front
  k.join(stationHouse(), stand(HOUSE.p, HOUSE.a, 0.04, 0, 1).multiply(at(0, 0, -0.05, -0.5)).multiply(at(0, 0, 0, 0, -0.55)));
  put(logs(), 22, -63, 40);
  put(hornbook(), 29, -44, 26);
  put(pad(), PLAZAS.version.p, PLAZAS.version.a, -PLAZAS.version.a);
  const books = new Shape();
  [
    [C.magenta, 0],
    [C.cyan, 0.25],
    [C.amber, -0.2],
    [C.violet, 0.1],
  ].forEach(([c, r], i) =>
    books.add(box(0.42, 0.1, 0.3), c, at(0, 0.05 + i * 0.1, 0, 0, r)).add(box(0.4, 0.06, 0.31), C.cream, at(0, 0.05 + i * 0.1, 0.01, 0, r)),
  );
  put(books, 30, -92, 30, 1.1);
  const { ready, accept } = PLAZAS;
  for (const [z, turn, n] of [
    [ready, 150, 6],
    [ready, 205, 6],
    [accept, 60, 6],
    [accept, 115, 6],
    [accept, 0, 7],
  ]) {
    const w = turn * RAD,
      far = (z.r + 0.16) / R / RAD;
    put(fence(n), z.p + Math.cos(w) * far, z.a + (Math.sin(w) * far) / Math.sin((z.p + Math.cos(w) * far) * RAD), turn);
  }
  pond(k);
  return k.build();
}

/** The viaduct: a wall with a deck, rails, and a snowy edge. */
export function railway() {
  const k = new Shape(),
    n = 150,
    arc = ((2 * Math.PI * (R + DECK) * Math.sin(TRACK * RAD)) / n) * 1.03,
    M = new THREE.Matrix4();
  for (let i = 0; i < n; i++) {
    const m = stand(TRACK, (i * 360) / n, DECK),
      put = (shape, colour, y, z = 0) =>
        k.add(
          shape,
          colour,
          M.copy(m)
            .multiply(at(0, y, z))
            .clone(),
        );
    put(box(arc, 0.14, 0.78), i % 2 ? '#6f63a4' : '#7a6eb0', -0.075);
    put(box(0.07, 0.03, 0.46), C.woodDark, 0.01);
    for (const z of [-0.15, 0.15]) put(box(arc, 0.035, 0.03), C.metal, 0.045, z);
    for (const z of [-0.36, 0.36]) put(box(arc, 0.05, 0.06), C.snow, 0.01, z);
    if (i % 3 === 0) {
      put(box(0.2, 0.6, 0.62), C.stoneDark, -0.4);
      put(box(0.34, 0.12, 0.7), C.stone, -0.18);
    }
  }
  return k.build();
}

/** The train looks along +x. White parts take a colour when it is drawn. */
export function trainParts() {
  const lie = (x, y, z = 0) => at(x, y, z, 0, 0, HALF),
    S = SMOOTH;
  const engine = new Shape()
    .add(soft(0.92, 0.12, 0.36, 0.04), C.ink, at(0, 0.14, 0), S)
    .add(cyl(0.155, 0.155, 0.56, 12), '#ffffff', lie(0.14, 0.33), S)
    .add(cyl(0.165, 0.165, 0.05, 12), C.warm, lie(0.32, 0.33))
    .add(cyl(0.165, 0.165, 0.05, 12), C.warm, lie(0.04, 0.33))
    .add(cyl(0.13, 0.16, 0.05, 12), C.ink, at(0.44, 0.33, 0, 0, 0, -HALF))
    .add(soft(0.32, 0.44, 0.38, 0.05), C.violet, at(-0.28, 0.42, 0), S)
    .add(soft(0.42, 0.07, 0.46, 0.03), C.snow, at(-0.28, 0.67, 0), S)
    .add(box(0.2, 0.15, 0.4), C.warm, at(-0.28, 0.5, 0), { glow: 1 })
    .add(cyl(0.075, 0.05, 0.2), C.ink, at(0.3, 0.55, 0))
    .add(cyl(0.09, 0.075, 0.05), C.warm, at(0.3, 0.66, 0))
    .add(ball(0.06), C.warm, at(0.05, 0.5, 0))
    .add(ball(0.065), C.cream, at(0.47, 0.36, 0), { glow: 1 })
    .add(cone(0.2, 0.2, 4), C.metal, at(0.5, 0.13, 0, 0, 0, -1.1, 0.8, 1, 0.9));
  const wagon = new Shape()
    .add(soft(0.76, 0.1, 0.4, 0.03), C.violet, at(0, 0.17, 0), S)
    .add(box(0.78, 0.03, 0.42), C.warm, at(0, 0.225, 0))
    .add(box(0.3, 0.04, 0.05), C.ink, at(-0.48, 0.15, 0));
  const wheels = new Shape();
  for (const x of [-0.24, 0.24])
    for (const z of [-0.17, 0.17])
      wheels.add(cyl(0.085, 0.085, 0.04, 10), C.ink, at(x, 0.09, z, HALF)).add(cyl(0.035, 0.035, 0.05, 6), C.warm, at(x, 0.09, z, HALF));
  return { engine, wagon, wheels };
}
export function rocket() {
  const k = new Shape(),
    line = [
      [0, 0],
      [0.24, 0],
      [0.33, 0.35],
      [0.36, 0.8],
      [0.3, 1.3],
      [0.18, 1.7],
      [0, 2],
    ].map(([x, y]) => new THREE.Vector2(x, y));
  k.add(new THREE.LatheGeometry(line, 16), (x, y) => (y > 1.29 ? C.magenta : y < 0.01 ? C.ink : C.cream), at(0, 0.32, 0), SMOOTH)
    .add(ring(0.335, 0.035, 16), C.violet, at(0, 0.75, 0, HALF), SMOOTH)
    .add(cyl(0.17, 0.24, 0.16, 10), C.stoneDark, at(0, 0.27, 0));
  for (let i = 0; i < 3; i++) {
    const w = i * 2.0944 + 0.52;
    k.add(soft(0.07, 0.62, 0.34, 0.03), C.magenta, at(Math.sin(w) * 0.42, 0.4, Math.cos(w) * 0.42, 0.18, w, 0), SMOOTH);
  }
  return k
    .add(ring(0.1, 0.028, 12), C.violet, at(0, 1.15, 0.35, -0.14), SMOOTH)
    .add(cyl(0.09, 0.09, 0.03, 12), C.warm, at(0, 1.15, 0.345, HALF - 0.14), { glow: 1 });
}
export const satellite = () =>
  new Shape()
    .add(ball(0.13, 1), C.cream)
    .add(box(0.34, 0.015, 0.15), C.cyan, at(0.32, 0, 0), { glow: 0.5 })
    .add(box(0.34, 0.015, 0.15), C.cyan, at(-0.32, 0, 0), { glow: 0.5 })
    .add(ball(0.05), C.amber, at(0, 0.15, 0), { glow: 1 });
