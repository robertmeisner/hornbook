// sightline.js: seeing one lit window among thousands. Pure: houses are boxes { x0, x1, z0, z1, top }. The eye looks from the side where the fewest
// houses are in the way, and those that still are make room: skyline.js lets them sink for as long as somebody looks.
const STEPS = 36,
  FOOT = 0.6,
  TURNS = [0.42, -0.42, 0.2, -0.2, 0.66, -0.66, 0.98, -0.98],
  RISES = [0.36, 0.5, 0.66, 0.82];

/** How far a point is from a box that stands on the ground. */
function gap(b, x, y, z) {
  return Math.hypot(Math.max(b.x0 - x, 0, x - b.x1), Math.max(FOOT - y, 0, y - b.top), Math.max(b.z0 - z, 0, z - b.z1));
}
/** Does the line from a to b pass through the box? The ends may touch it. */
export function cuts(a, b, box) {
  let from = 0.002,
    to = 0.998;
  for (const [p, d, low, high] of [
    [a.x, b.x - a.x, box.x0, box.x1],
    [a.y, b.y - a.y, box.bottom ?? 0, box.top],
    [a.z, b.z - a.z, box.z0, box.z1],
  ]) {
    if (Math.abs(d) < 1e-9) {
      if (p <= low || p >= high) return false;
      continue;
    }
    const k = (low - p) / d,
      l = (high - p) / d;
    from = Math.max(from, Math.min(k, l));
    to = Math.min(to, Math.max(k, l));
    if (from >= to) return false;
  }
  return true;
}
/** The boxes that stand between a goal { x, y, z, r } and the eye, or so near the eye that they would fill the picture: a cone, `wide` at the eye. */
export function inTheWay(boxes, eye, goal, own, wide = 1.7) {
  const out = [],
    r = goal.r ?? 0.3;
  const low = [Math.min(eye.x, goal.x) - wide, Math.min(eye.z, goal.z) - wide],
    high = [Math.max(eye.x, goal.x) + wide, Math.max(eye.z, goal.z) + wide];
  boxes.forEach((b, i) => {
    if (own.has(i) || b.x1 < low[0] || b.x0 > high[0] || b.z1 < low[1] || b.z0 > high[1]) return;
    for (let s = 0; s <= STEPS; s++) {
      const k = s / STEPS,
        y = goal.y + (eye.y - goal.y) * k;
      if (gap(b, goal.x + (eye.x - goal.x) * k, y, goal.z + (eye.z - goal.z) * k) < r + (wide - r) * k) {
        out.push(i);
        return;
      }
    }
  });
  return out;
}
export const eyeAt = (at, az, el, dist) => ({
  x: at.x + dist * Math.cos(el) * Math.sin(az),
  y: at.y + dist * Math.sin(el),
  z: at.z + dist * Math.cos(el) * Math.cos(az),
});

/**
 * Where to look from at `at`, so that the goals around it are seen. face: the direction in which the windows look; turns: how far beside it the eye may
 * stand, the best first; fixed: boxes that cannot make way (a tree, the airship). Answers { az, el, sunk }, sunk = the houses that have to sink.
 */
export function bestView({ boxes, fixed = [], at, goals = [at], own, face, dist, turns = TURNS, rises = RISES }) {
  let best = null;
  for (const [i, turn] of turns.entries())
    for (const [j, el] of rises.entries()) {
      const wish = i * 0.22 + j * 0.45;
      if (best && wish >= best.cost) continue;
      const az = face + turn,
        eye = eyeAt(at, az, el, dist),
        sunk = new Set(goals.flatMap((g) => inTheWay(boxes, eye, g, own))),
        cost = wish + sunk.size + 50 * fixed.filter((b) => goals.some((g) => cuts(eye, g, b))).length;
      if (!best || cost < best.cost) best = { az, el, sunk, cost };
    }
  return best;
}
