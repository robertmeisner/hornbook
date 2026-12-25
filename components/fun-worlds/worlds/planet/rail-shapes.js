// rail-shapes.js: the viaduct around the planet, and the engine and the wagons of the train.
import { DECK, R, RAD, TRACK } from './places.js';
import { C, SMOOTH, Shape, at, ball, box, cone, cyl, soft, stand } from './shape.js';

const HALF = Math.PI / 2,
  PIECES = 150;

/** One piece of the viaduct: a wall with a deck, rails and a snowy edge; every third stands on a pillar. */
function piece(stone, pillar) {
  const long = ((2 * Math.PI * (R + DECK) * Math.sin(TRACK * RAD)) / PIECES) * 1.03,
    k = new Shape().add(box(long, 0.14, 0.78), stone, at(0, -0.075)).add(box(0.07, 0.03, 0.46), C.woodDark, at(0, 0.01));
  for (const z of [-0.15, 0.15]) k.add(box(long, 0.035, 0.03), C.metal, at(0, 0.045, z));
  for (const z of [-0.36, 0.36]) k.add(box(long, 0.05, 0.06), C.snow, at(0, 0.01, z));
  if (pillar) k.add(box(0.2, 0.6, 0.62), C.stoneDark, at(0, -0.4)).add(box(0.34, 0.12, 0.7), C.stone, at(0, -0.18));
  return k;
}
export function railway() {
  const k = new Shape(),
    kinds = [true, false].map((pillar) => ['#7a6eb0', '#6f63a4'].map((stone) => piece(stone, pillar)));
  for (let i = 0; i < PIECES; i++) k.join(kinds[i % 3 ? 1 : 0][i % 2], stand(TRACK, (i * 360) / PIECES, DECK));
  return k.build();
}

/** The train looks along +x. White parts take a colour when it is drawn. */
export function trainParts() {
  const lie = (x, y, z = 0) => at(x, y, z, 0, 0, HALF),
    S = SMOOTH;
  const engine = new Shape()
    .add(soft(0.92, 0.12, 0.36, 0.04), C.ink, at(0, 0.14, 0), S)
    .add(cyl(0.155, 0.155, 0.56, 12), '#ffffff', lie(0.14, 0.33), S)
    .add(cyl(0.165, 0.165, 0.05, 12), C.candle, lie(0.32, 0.33))
    .add(cyl(0.165, 0.165, 0.05, 12), C.candle, lie(0.04, 0.33))
    .add(cyl(0.13, 0.16, 0.05, 12), C.ink, at(0.44, 0.33, 0, 0, 0, -HALF))
    .add(soft(0.32, 0.44, 0.38, 0.05), C.violet, at(-0.28, 0.42, 0), S)
    .add(soft(0.42, 0.07, 0.46, 0.03), C.snow, at(-0.28, 0.67, 0), S)
    .add(box(0.2, 0.15, 0.4), C.candle, at(-0.28, 0.5, 0), { glow: 1 })
    .add(cyl(0.075, 0.05, 0.2), C.ink, at(0.3, 0.55, 0))
    .add(cyl(0.09, 0.075, 0.05), C.candle, at(0.3, 0.66, 0))
    .add(ball(0.06), C.candle, at(0.05, 0.5, 0))
    .add(ball(0.065), C.cream, at(0.47, 0.36, 0), { glow: 1 })
    .add(cone(0.2, 0.2, 4), C.metal, at(0.5, 0.13, 0, 0, 0, -1.1, 0.8, 1, 0.9));
  const wagon = new Shape()
    .add(soft(0.76, 0.1, 0.4, 0.03), C.violet, at(0, 0.17, 0), S)
    .add(box(0.78, 0.03, 0.42), C.cream, at(0, 0.225, 0))
    .add(box(0.3, 0.04, 0.05), C.ink, at(-0.48, 0.15, 0));
  const wheels = new Shape();
  for (const x of [-0.24, 0.24])
    for (const z of [-0.17, 0.17])
      wheels.add(cyl(0.085, 0.085, 0.04, 10), C.ink, at(x, 0.09, z, HALF)).add(cyl(0.035, 0.035, 0.05, 6), C.candle, at(x, 0.09, z, HALF));
  return { engine, wagon, wheels };
}
