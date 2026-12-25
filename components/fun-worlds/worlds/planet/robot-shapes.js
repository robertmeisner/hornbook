// robot-shapes.js: the parts of a robot and what it holds. White parts take the colour of the kind of work.
import * as THREE from 'three';
import { C, SMOOTH, Shape, at, ball, box, cone, cyl, ring, soft } from './shape.js';

const HALF = Math.PI / 2,
  SHINE = { glow: 1, smooth: true };

export function robotParts() {
  const body = new Shape().add(soft(0.44, 0.42, 0.36, 0.13), '#ffffff', at(0, 0.21, 0), SMOOTH);
  const plate = new Shape()
    .add(soft(0.24, 0.17, 0.05, 0.02), C.cream, at(0, 0.22, 0.17), SMOOTH)
    .add(cyl(0.025, 0.025, 0.02), C.ink, at(-0.05, 0.25, 0.2, HALF))
    .add(cyl(0.025, 0.025, 0.02), C.ink, at(0.05, 0.25, 0.2, HALF))
    .add(box(0.13, 0.02, 0.02), C.ink, at(0, 0.18, 0.195))
    .add(ring(0.17, 0.055, 14), C.cream, at(0, 0.43, 0, HALF), SMOOTH)
    .add(soft(0.1, 0.24, 0.05, 0.02), C.cream, at(0.11, 0.32, 0.17, -0.1, 0, 0.12), SMOOTH);
  const head = new Shape()
    .add(soft(0.6, 0.45, 0.46, 0.16), C.cream, at(0, 0.23, 0), SMOOTH)
    .add(soft(0.47, 0.27, 0.06, 0.028), C.ink, at(0, 0.215, 0.215), SMOOTH);
  const cap = new Shape()
    .add(cyl(0.085, 0.085, 0.68, 10), '#ffffff', at(0, 0.22, 0, 0, 0, HALF))
    .add(new THREE.SphereGeometry(0.27, 12, 6, 0, 6.3, 0, 1.5), '#ffffff', at(0, 0.36, -0.02, -0.12, 0, 0, 1, 0.95, 0.88), SMOOTH)
    .add(ring(0.245, 0.055, 16), C.cream, at(0, 0.385, -0.02, HALF - 0.12, 0, 0, 1, 0.88, 1), SMOOTH)
    .add(ball(0.09), C.cream, at(0, 0.66, -0.06));
  const arm = new Shape()
    .add(new THREE.CapsuleGeometry(0.06, 0.2, 2, 7), C.metal, at(0, -0.12, 0), SMOOTH)
    .add(ball(0.095), '#ffffff', at(0, -0.28, 0), SMOOTH);
  const leg = new Shape()
    .add(cyl(0.065, 0.065, 0.18), C.metal, at(0, -0.08, 0))
    .add(soft(0.17, 0.1, 0.24, 0.045), '#ffffff', at(0, -0.17, 0.03), SMOOTH);
  const eye = new Shape().add(new THREE.CapsuleGeometry(0.042, 0.05, 3, 8), '#ffffff', null, SHINE);
  return { body, plate, head, cap, arm, leg, eye };
}

export function toolParts() {
  const saw = new Shape()
    .add(box(0.5, 0.13, 0.02), C.metal, at(0, 0, 0.36, 0, HALF))
    .add(soft(0.05, 0.17, 0.15, 0.02), C.magenta, at(0, 0, 0.07), SMOOTH);
  for (let i = 0; i < 8; i++) saw.add(cone(0.03, 0.05, 3), C.metal, at(0, -0.08, 0.15 + i * 0.06, Math.PI));
  const loupe = new Shape().add(ring(0.21, 0.035, 22), C.ink, at(0, 0.4, 0), SMOOTH).add(cyl(0.035, 0.045, 0.26), C.magenta, at(0, 0.06, 0));
  for (const turn of [0, Math.PI]) loupe.add(new THREE.CircleGeometry(0.19, 20), '#bfefff', at(0, 0.4, 0, 0, turn), { glow: 0.35 });
  const wrench = new Shape().add(box(0.07, 0.36, 0.04), C.metal, at(0, 0.14, 0)).add(ring(0.09, 0.035, 10, 4.6), C.metal, at(0, 0.4, 0, 0, 0, -0.75));
  const pencil = new Shape()
    .add(cyl(0.04, 0.04, 0.36, 6), C.candle, at(0, 0.1, 0))
    .add(cone(0.04, 0.1, 6), C.cream, at(0, 0.33, 0))
    .add(cyl(0.042, 0.042, 0.06, 6), C.magenta, at(0, -0.1, 0));
  const list = new Shape()
    .add(soft(0.32, 0.42, 0.04, 0.02), C.wood, at(0, 0.1, 0), SMOOTH)
    .add(box(0.26, 0.34, 0.02), C.cream, at(0, 0.09, 0.02))
    .add(box(0.12, 0.05, 0.05), C.metal, at(0, 0.3, 0.02));
  for (let i = 0; i < 3; i++)
    list.add(box(0.12, 0.02, 0.01), C.violet, at(0.03, 0.17 - i * 0.08, 0.035)).add(box(0.03, 0.03, 0.01), C.cyan, at(-0.08, 0.17 - i * 0.08, 0.035));
  const sign = new Shape()
    .add(cyl(0.03, 0.03, 0.9, 6), C.woodDark, at(0, 0.35, 0))
    .add(soft(0.62, 0.46, 0.06, 0.03), C.sign, at(0, 0.95, 0), { smooth: true, glow: 0.75 })
    .add(soft(0.07, 0.2, 0.03, 0.01), C.ink, at(0, 1, 0.035))
    .add(ball(0.04), C.ink, at(0, 0.83, 0.035));
  return { saw, loupe, wrench, pencil, list, sign };
}

/** What stands beside a robot: a saw horse, a drawing board, a plaster on a tree. */
export function benchParts() {
  const easel = new Shape()
    .add(box(0.05, 1.05, 0.05), C.wood, at(-0.3, 0.5, 0, 0, 0, -0.08))
    .add(box(0.05, 1.05, 0.05), C.wood, at(0.3, 0.5, 0, 0, 0, 0.08))
    .add(box(0.05, 1, 0.05), C.woodDark, at(0, 0.48, -0.2, 0.35))
    .add(box(0.86, 0.68, 0.05), '#4b3a8f', at(0, 0.72, 0.03))
    .add(box(0.92, 0.05, 0.1), C.wood, at(0, 0.37, 0.05));
  const line = (w, h, x, y, r = 0) => easel.add(box(w, h, 0.012), '#cfe9ff', at(x, y, 0.06, 0, 0, r), { glow: 0.6 });
  for (const [y, w] of [
    [0.6, 0.34],
    [0.72, 0.26],
    [0.84, 0.18],
  ]) {
    // the plan on the board is a drawn tree
    line(w, 0.016, -0.12, y);
    line(w * 0.62, 0.016, -0.12 - w / 4, y + 0.055, 0.75);
    line(w * 0.62, 0.016, -0.12 + w / 4, y + 0.055, -0.75);
  }
  for (const [w, h, x, y] of [
    [0.016, 0.12, -0.12, 0.53],
    [0.22, 0.014, 0.26, 0.9],
    [0.22, 0.014, 0.26, 0.84],
    [0.15, 0.014, 0.23, 0.78],
    [0.2, 0.014, 0.25, 0.62],
    [0.12, 0.014, 0.21, 0.56],
  ])
    line(w, h, x, y);
  const plaster = new Shape()
    .add(box(0.3, 0.09, 0.03), C.cream, at(0, 0, 0, 0, 0, 0.7))
    .add(box(0.3, 0.09, 0.034), C.cream, at(0, 0, 0, 0, 0, -0.7))
    .add(box(0.09, 0.09, 0.045), '#ffc7dd', at(0, 0, 0, 0, 0, 0.7));
  const horse = new Shape()
    .add(box(0.5, 0.05, 0.12), C.wood, at(0, 0.34, 0))
    .add(cyl(0.07, 0.07, 0.75, 7), C.wood, at(0.06, 0.43, 0, 0, 0, HALF))
    .add(cyl(0.055, 0.055, 0.76, 7), C.cream, at(0.06, 0.43, 0, 0, 0, HALF));
  for (const x of [-0.2, 0.2]) for (const z of [-1, 1]) horse.add(box(0.05, 0.38, 0.05), C.woodDark, at(x, 0.17, z * 0.08, z * 0.3));
  return { easel, plaster, horse };
}
