// rocket-shapes.js: the next version, and what stays of each in the sky.
import * as THREE from 'three';
import { C, SMOOTH, Shape, at, ball, box, cyl, ring, soft } from './shape.js';

const HALF = Math.PI / 2;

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
    .add(cyl(0.09, 0.09, 0.03, 12), C.candle, at(0, 1.15, 0.345, HALF - 0.14), { glow: 1 });
}
export const satellite = () =>
  new Shape()
    .add(ball(0.13, 1), C.cream)
    .add(box(0.34, 0.015, 0.15), C.cyan, at(0.32, 0, 0), { glow: 0.5 })
    .add(box(0.34, 0.015, 0.15), C.cyan, at(-0.32, 0, 0), { glow: 0.5 })
    .add(ball(0.05), C.magenta, at(0, 0.15, 0), { glow: 1 });
