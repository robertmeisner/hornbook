// animal-parts.js: what the paper animals share: eyes, the lids that sink over them, and spikes.
import { INK, WHITE, box, cut, glue, mirror, oval, poly } from './paper.js';

export const eye = (x, y, r = 0.085, z = 0.2) => [
  cut(oval(x, y, r, r * 1.25, 12), INK, { z, depth: 0.03, edge: 0 }),
  cut(oval(x + r * 0.3, y + r * 0.45, r * 0.32, r * 0.32, 8), WHITE, { z: z + 0.03, depth: 0.01, glow: 0.5 }),
];
const SLEEPY = 1.55; // how much bigger than the eye its lid is
/** The lids over a pair of eyes: `half` hangs over the upper half, `shut` covers the whole eye and leaves a line. */
export const lids = (eyes, r, colour, z) => ({
  half: () =>
    glue(
      eyes.map(([x, y]) => {
        const w = r * SLEEPY,
          arch = Array.from({ length: 9 }, (_, i) => [x + Math.cos((i / 8) * Math.PI) * w, y + Math.sin((i / 8) * Math.PI) * w * 1.15]);
        return [cut(poly(arch), colour, { z, depth: 0.02 }), box(w * 2.1, r * 0.3, 0.03, INK, x, y, z + 0.015)];
      }),
    ),
  shut: () =>
    glue(
      eyes.map(([x, y]) => {
        const w = r * SLEEPY,
          low = [-1, -0.5, 0, 0.5, 1].map((k) => [x + k * w, y - (1 - k * k) * r * 0.7]);
        return [
          cut(oval(x, y, w, w * 1.1, 14), colour, { z, depth: 0.02 }),
          cut(poly([...low, ...low.map(([a, b]) => [a, b + r * 0.42]).reverse()]), INK, { z: z + 0.02, depth: 0.02, edge: 0 }),
        ];
      }),
    ),
});
export const both = (pts) => [pts, mirror(pts)];
export const spikes = (n, from, span, inner, outer, y) =>
  poly(
    Array.from({ length: n }, (_, i) => {
      const a = Math.PI * (from - (i / (n - 1)) * span),
        r = i % 2 ? inner : outer;
      return [Math.cos(a) * r, y + Math.sin(a) * r];
    }),
  );
