// tree-shapes.js: a task as it grows: a glowing seed, a sprout, a tree in a pot, put together tier by tier; and the plants of the forest.
import { C, Shape, at, ball, cone, cyl, ring } from './shape.js';

export function treeParts() {
  const pot = new Shape()
    .add(cyl(0.24, 0.17, 0.24, 9), '#d9d2ea', at(0, 0.12, 0))
    .add(cyl(0.27, 0.27, 0.07, 9), '#ffffff', at(0, 0.25, 0))
    .add(cyl(0.22, 0.22, 0.02, 9), C.ink, at(0, 0.285, 0));
  const trunk = new Shape().add(cyl(0.045, 0.07, 1, 6), C.wood, at(0, 0.5, 0));
  const tier = new Shape().add(cone(0.38, 0.6, 9), (x, y) => (y > 0.1 ? '#ffffff' : '#c4c9dd'), at(0, 0.3, 0));
  const tip = new Shape().add(cone(0.15, 0.24, 9), C.snow, at(0, 0.495, 0));
  const leaf = [1.2, 0.35, 0.7];
  const sprout = new Shape()
    .add(cyl(0.02, 0.03, 0.22, 5), C.mint, at(0, 0.11, 0))
    .add(ball(0.1), '#ffffff', at(0.09, 0.24, 0, 0, 0, 0.6, ...leaf))
    .add(ball(0.1), '#ffffff', at(-0.09, 0.27, 0, 0, 0, -0.6, ...leaf));
  const seed = new Shape()
    .add(ball(0.19, 2), '#fff0b8', at(0, 0.5, 0, 0, 0, 0, 0.92, 1.1, 0.92), { glow: 1, smooth: true })
    .add(cyl(0.09, 0.07, 0.14), C.metal, at(0, 0.26, 0));
  const bauble = new Shape().add(ball(0.075, 1), '#ffffff', null, { glow: 1, smooth: true });
  const bow = new Shape()
    .add(ring(0.33, 0.035, 14), '#ff6db3', at(0, 0.62, 0, Math.PI / 2), { smooth: true })
    .add(ball(0.09, 1), '#ff6db3', at(-0.09, 0.64, 0.33, 0, 0, 0.5, 1.3, 0.8, 0.6))
    .add(ball(0.09, 1), '#ff6db3', at(0.09, 0.64, 0.33, 0, 0, -0.5, 1.3, 0.8, 0.6))
    .add(ball(0.05, 1), C.cream, at(0, 0.64, 0.37));
  return { pot, trunk, tier, tip, sprout, seed, bauble, bow };
}

/** The plants of the forest: few corners, because thousands of them stand there. */
export function forestParts() {
  const tree = new Shape().add(cyl(0.035, 0.05, 0.2, 4, true), C.woodDark, at(0, 0.08, 0));
  for (const [r, h, y, open] of [
    [0.26, 0.36, 0.32, false],
    [0.2, 0.32, 0.53, true],
    [0.13, 0.26, 0.72, true],
  ]) {
    tree.add(cone(r, h, 6, open), (x, yy) => (yy > 0 ? '#ffffff' : '#94a3bd'), at(0, y, 0, 0, y * 3, 0));
  }
  tree.add(cone(0.085, 0.17, 6, true), '#ffffff', at(0, 0.782, 0, 0, 2.16, 0), { glow: 0.35 });
  const flower = new Shape().add(cyl(0.012, 0.018, 0.3, 4, true), '#4fc7a0', at(0, 0.15, 0));
  for (let i = 0; i < 5; i++) {
    const w = i * 1.2566;
    flower.add(
      ball(0.075, 0),
      '#ffffff',
      at(Math.sin(w) * 0.09, 0.32, Math.cos(w) * 0.09, 0.35 * Math.cos(w), 0, -0.35 * Math.sin(w), 1.1, 0.4, 1.1),
      { glow: 0.6 },
    );
  }
  flower.add(ball(0.05, 0), C.candle, at(0, 0.345, 0), { glow: 1 });
  return { tree, flower };
}
