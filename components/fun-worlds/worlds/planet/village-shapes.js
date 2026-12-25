// village-shapes.js: everything of the village that stands still, as one shape, and the few things in it that move: the gate, the snowman, the lamp posts.
import * as THREE from 'three';
import { books, glass, hornbook, logs, mill, nursery, pad, platform, school, stationHouse } from './houses.js';
import { HOUSE, PLAZAS, POND, R, RAD, beside } from './places.js';
import { C, SMOOTH, Shape, at, ball, box, cone, cyl, soft, stand } from './shape.js';
import { STANDS } from './stands.js';

const HALF = Math.PI / 2;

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
  return k.add(cone(0.03, 0.16, 6), C.magenta, at(0, 0.77, 0.18, HALF));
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
  put(books(), 30, -92, 30, 1.1);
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
