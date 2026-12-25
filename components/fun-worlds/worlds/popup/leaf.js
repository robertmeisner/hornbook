// leaf.js: the leaf of the book that turns: where it is at each moment. Pure. The book draws it by these numbers, and the dragon keeps above
// them. Seen from the front, the leaf is one bent line from the fold (x = 0) to its edge; it is the same over the whole depth of the page.
import { clamp } from '../../stage/kit/ease.js';

/** So many pieces has the bending leaf, and one point more. */
export const PIECES = 24;
const SLOPE = 1.5,
  NEAR = 0.3; // over its edge the leaf counts as if a tent hung down from it: so nobody flies right beside it

/**
 * How far the leaf is at the second s: 0 on the side that it leaves, 1 on the other one. It begins to move at `rise` and lies at `flat`.
 * begin, speed: a leaf that was under way when it was turned back goes on from there, at first even with its old speed.
 */
export function leafShare({ rise, flat, begin = 0, speed = 0 }, s) {
  const long = flat - rise,
    k = clamp((s - rise) / long);
  return clamp(begin + (1 - begin) * k * k * (3 - 2 * k) + speed * long * k * (1 - k) ** 2);
}
/**
 * The points of the leaf into out, three numbers each: x, y and the angle there. back: it goes from the left to the right.
 * lag: it hangs behind its own edge while it moves, 1 towards the left, -1 towards the right.
 */
export function leafLine(share, back, lag, W, out) {
  const a = Math.PI * (back ? 1 - share : share);
  let x = 0,
    y = 0;
  for (let i = 0; i <= PIECES; i++) {
    const r = i / PIECES,
      b = a - lag * Math.sin(a) * (r - 0.15) * 0.95;
    if (i) {
      x += (Math.cos(b) * W) / PIECES;
      y += (Math.sin(b) * W) / PIECES;
    }
    out[i * 3] = x;
    out[i * 3 + 1] = y;
    out[i * 3 + 2] = b;
  }
  return out;
}
/** How high the leaf stands over x; beside its edge it falls off like a tent. */
export function leafTop(line, x) {
  let top = 0;
  for (let i = 0; i < line.length; i += 3) top = Math.max(top, line[i + 1] - SLOPE * Math.max(0, Math.abs(line[i] - x) - NEAR));
  return top;
}
