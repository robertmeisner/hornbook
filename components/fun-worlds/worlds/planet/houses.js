// houses.js: the houses of the stations. The windows of a house shine as much as its station is at work: `house` names the station (see HOUSES in
// stands.js), house 0 always shines.
import * as THREE from 'three';
import { C, SMOOTH, Shape, at, ball, box, cone, cyl, ring, soft } from './shape.js';
import { HOUSES } from './stands.js';

const HALF = Math.PI / 2,
  lit = (key, glow = 1) => ({ glow, house: HOUSES[key] ?? 0 });

export function mill() {
  // building: a saw mill with a warm window and a chimney
  const k = new Shape(),
    on = lit('build');
  k.add(soft(1.5, 0.8, 1, 0.05), '#e56fb0', at(0, 0.4, 0), SMOOTH)
    .add(box(1.56, 0.1, 1.06), C.woodDark, at(0, 0.05, 0))
    .add(box(0.44, 0.56, 0.06), C.ink, at(-0.36, 0.3, 0.5))
    .add(box(0.36, 0.48, 0.04), C.candle, at(-0.36, 0.27, 0.53), on)
    .add(box(0.36, 0.26, 0.05), C.candle, at(0.34, 0.45, 0.5), on)
    .add(box(0.03, 0.28, 0.07), C.cream, at(0.34, 0.45, 0.51))
    .add(box(0.38, 0.03, 0.07), C.cream, at(0.34, 0.45, 0.51));
  for (const x of [-0.5, 0, 0.5]) k.add(cyl(0.33, 0.33, 1.12, 3), C.snow, at(x, 0.92, 0, HALF, 0.52, 0, 0.88, 1, 1));
  return k.add(cyl(0.1, 0.12, 0.6, 7), C.stoneDark, at(0.55, 1.25, -0.25)).add(cyl(0.13, 0.13, 0.07, 7), C.snow, at(0.55, 1.56, -0.25));
}
export function logs() {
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
export function school() {
  // refining: a school house
  const k = new Shape()
      .add(soft(1.15, 0.85, 1, 0.05), '#cbb8ff', at(0, 0.42, 0), SMOOTH)
      .add(cone(0.98, 0.7, 4), C.snow, at(0, 1.18, 0, 0, Math.PI / 4))
      .add(box(0.3, 0.5, 0.05), '#5a3fb0', at(0, 0.27, 0.5)),
    on = lit('refine');
  for (const x of [-0.36, 0.36]) k.add(box(0.22, 0.28, 0.05), C.candle, at(x, 0.48, 0.5), on);
  for (const x of [-0.57, 0.57]) k.add(box(0.05, 0.28, 0.5), C.candle, at(x, 0.48, 0), on);
  return k
    .add(soft(0.3, 0.4, 0.3, 0.03), C.cream, at(0, 1.62, 0), SMOOTH)
    .add(cone(0.28, 0.3, 4), '#5a3fb0', at(0, 1.95, 0, 0, Math.PI / 4))
    .add(ball(0.08), C.candle, at(0, 1.62, 0.14), lit('refine', 0.7));
}
export function hornbook() {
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
export function glass() {
  // review: a magnifying glass as tall as a house
  return new Shape()
    .add(ring(0.95, 0.11, 34), C.cream, at(0, 1.75, 0), SMOOTH)
    .add(ring(0.95, 0.055, 34), C.cyan, at(0, 1.75, 0.1), { smooth: true, ...lit('review') })
    .add(cyl(0.12, 0.17, 0.8, 10), C.violet, at(0, 0.42, 0), SMOOTH)
    .add(cyl(0.45, 0.54, 0.12, 12), C.stoneDark, at(0, 0.06, 0))
    .add(ring(0.96, 0.085, 14, 1.5), C.snow, at(0, 1.82, 0, 0, 0, 0.82), SMOOTH);
}
export function nursery() {
  // ideas: a small glass house in which seeds are kept warm
  const k = new Shape()
    .add(cyl(0.72, 0.76, 0.2, 10), C.stone, at(0, 0.1, 0))
    .add(new THREE.SphereGeometry(0.64, 14, 6, 0, 6.3, 0, HALF), '#b9ecff', at(0, 0.2, 0), { smooth: true, ...lit('idea', 0.75) });
  for (let i = 0; i < 4; i++) k.add(ring(0.655, 0.022, 14, Math.PI), C.cream, at(0, 0.2, 0, 0, (i * Math.PI) / 4), SMOOTH);
  return k.add(ball(0.09, 1), C.candle, at(0, 0.88, 0), lit('idea'));
}
/** The landing: the platform beside the railway, and the station house with its clock tower that stands on it. */
export function platform() {
  const k = new Shape().add(box(2.5, 0.42, 0.62), C.stone, at(0, 0.2, 0));
  for (const x of [-1.15, 1.15]) k.add(cyl(0.03, 0.03, 0.75, 6), C.ink, at(x, 0.75, 0.2)).add(ball(0.1), C.candle, at(x, 1.17, 0.2), lit('landing'));
  return k;
}
export function stationHouse() {
  const k = new Shape()
    .add(soft(1.5, 0.75, 0.55, 0.04), '#ffc3e0', at(0, 0.78, -0.05), SMOOTH)
    .add(box(1.8, 0.09, 0.95), C.snow, at(0, 1.2, 0));
  for (const x of [-0.5, 0, 0.5]) k.add(box(0.26, 0.34, 0.6), C.candle, at(x, 0.75, -0.04), lit('landing'));
  return k.add(soft(0.42, 1.2, 0.42, 0.04), C.cream, at(0, 1.6, -0.02), SMOOTH).add(cone(0.4, 0.45, 4), C.magenta, at(0, 2.42, -0.02, 0, Math.PI / 4));
}
export function pad() {
  // versions: the place from which the rocket goes up
  const k = new Shape()
    .add(cyl(0.95, 1.08, 0.16, 18), C.stoneDark, at(0, 0.08, 0))
    .add(cyl(0.72, 0.72, 0.03, 18), C.cyan, at(0, 0.17, 0), lit('version', 0.5))
    .add(cyl(0.6, 0.6, 0.04, 18), C.ink, at(0, 0.175, 0));
  for (let i = 0; i < 11; i++) k.add(box(0.05, 0.05, 0.5), C.metal, at(-0.82, 0.3 + i * 0.25, 0, 0.8 * (i % 2 ? 1 : -1)));
  for (const z of [-0.18, 0.18]) k.add(box(0.06, 2.9, 0.06), C.metal, at(-0.82, 1.55, z));
  return k.add(box(0.46, 0.06, 0.16), C.metal, at(-0.6, 2.05, 0)).add(ball(0.08), C.magenta, at(-0.82, 3.05, 0), lit('version'));
}
export function books() {
  const k = new Shape();
  [
    [C.magenta, 0],
    [C.cyan, 0.25],
    [C.mint, -0.2],
    [C.violet, 0.1],
  ].forEach(([c, r], i) =>
    k.add(box(0.42, 0.1, 0.3), c, at(0, 0.05 + i * 0.1, 0, 0, r)).add(box(0.4, 0.06, 0.31), C.cream, at(0, 0.05 + i * 0.1, 0.01, 0, r)),
  );
  return k;
}
