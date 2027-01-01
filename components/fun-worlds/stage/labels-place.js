// labels-place.js: where labels stand. Pure: rectangles in pixels as [left, top, right, bottom], no page, no three.js.
//
// The rules, in this order: a label never covers a part of the page, another label or the edge; what must be seen comes
// first and stands farther away rather than nowhere; then the more important one stays;
// one that stands well is left alone; a new place is near its thing, off other things and off other labels' lines.
// The chosen gem of a world is stricter than other things: no label but its own stands on it, also not one that stood there before it came.

export const touches = (a, b, gap = 0) => a[0] < b[2] + gap && a[2] > b[0] - gap && a[1] < b[3] + gap && a[3] > b[1] - gap;

/** Does the line from (x0, y0) to (x1, y1) pass through a rectangle? */
export function crosses(x0, y0, x1, y1, b) {
  let a = 0, z = 1;
  const dx = x1 - x0, dy = y1 - y0;
  for (const [p, q] of [[-dx, x0 - b[0]], [dx, b[2] - x0], [-dy, y0 - b[1]], [dy, b[3] - y0]]) {
    if (p === 0) { if (q < 0) return false; continue; }
    const k = q / p;
    if (p < 0) a = Math.max(a, k); else z = Math.min(z, k);
    if (a > z) return false;
  }
  return true;
}

/** The point of a rectangle where its line begins: the middle of the side that looks at the thing, or its corner. */
export function doorOf(box, x, y) {
  const inset = Math.min(10, (box[2] - box[0]) / 2);
  return [Math.min(box[2] - inset, Math.max(box[0] + inset, x)), y < box[1] ? box[1] : y > box[3] ? box[3] : Math.min(box[3], Math.max(box[1], y))];
}

// Directions a label may stand in, as (x, y) of the unit circle, and a name for a wish.
const SIDES = [
  ['right', 1, 0], ['left', -1, 0], ['above', 0, -1], ['below', 0, 1], ['', 0.8, -0.8], ['', -0.8, -0.8], ['', 0.8, 0.8], ['', -0.8, 0.8],
  ['', 0.95, -0.4], ['', -0.95, -0.4], ['', 0.95, 0.4], ['', -0.95, 0.4],
];
const RINGS = [0, 20, 46, 78, 116, 160];                            // pixels away from the thing

/** The box of a label of size w × h that stands on one side of a thing with radius r. */
function boxOn(it, sx, sy, off) {
  const d = it.r + 7 + off, cx = it.x + sx * d + Math.sign(Math.round(sx * 2)) * it.w / 2, cy = it.y + sy * d + Math.sign(Math.round(sy * 2)) * it.h / 2;
  return [cx - it.w / 2, cy - it.h / 2, cx + it.w / 2, cy + it.h / 2];
}

const AIR = 6;                                                      // pixels between a new place and all that stands
const inside = (b, f) => b[0] >= f[0] && b[1] >= f[1] && b[2] <= f[2] && b[3] <= f[3];

/** Is a label that already stands somewhere still allowed to stand there? */
export const stands = (box, taken, frame, gap = 2) => inside(box, frame) && !taken.some((t) => touches(box, t, gap));

const covers = (box, [x, y, r], gap = 0) => {
  const dx = Math.max(box[0] - x, 0, x - box[2]), dy = Math.max(box[1] - y, 0, y - box[3]);
  return dx * dx + dy * dy < (r + gap) ** 2;
};
/** The chosen gem, for every label but its own: that one follows the gem on its way and may touch it. With air for a new place, so that none comes back
 * to where it has to go again. */
const CHOSEN = 'extra:chosen';
const onChosen = (it, box, things, gap = 0) => !it.chosen && things.some((t) => t[3] === CHOSEN && covers(box, t, gap));

/** The place right beside its thing on the side a label wishes for, when it is free now; else null. With less air than a new place has, two labels
 * could push each other away again and again. box: where it stands now. When the own label of the chosen gem lies on it because the eye came near, a thing
 * wider than the gem, such as the landing, is a background: else it would hold the label there. */
export function wishedPlace(it, { taken, things, frame }) {
  const side = SIDES.find(([name]) => name && name === it.side); if (!side) return null;
  const box = boxOn(it, side[1], side[2], 0),
    gem = it.chosen && it.box && things.find((t) => t[3] === CHOSEN && covers(it.box, t)), near = gem ? things.filter((t) => t[2] <= gem[2]) : things;
  return stands(box, taken, frame, AIR) && !near.some((t) => t[3] !== it.id && covers(box, t)) && !onChosen(it, box, things, AIR) ? box : null;
}

/**
 * A free place for one label, or null. it: { x, y, r, w, h, side?, reach? }; taken: rectangles nobody may touch;
 * things: circles [x, y, r] that had better stay visible; lines: [x0, y0, x1, y1] of labels that already stand.
 */
function findPlace(it, { taken, things = [], lines = [], frame, gap = AIR, reach = 160 }) {
  let best = null, least = Infinity;
  const middle = (frame[0] + frame[2]) / 2;
  for (const ring of RINGS) {
    if (ring > reach || ring > least) break;                       // farther places can only cost more
    for (const [name, sx, sy] of SIDES) {
      const box = boxOn(it, sx, sy, ring);
      if (!inside(box, frame) || taken.some((t) => touches(box, t, gap)) || onChosen(it, box, things, gap)) continue;
      let cost = ring + (name === it.side ? -24 : name ? 0 : 3) + (sx * (it.x - middle) < 0 ? 5 : 0);   // rather outwards than over the middle
      for (const t of things) if (covers(box, t)) cost += 26 + Math.min(30, t[2] * 0.5);
      const [ex, ey] = doorOf(box, it.x, it.y);
      if (ring) for (const t of taken) if (crosses(it.x, it.y, ex, ey, t)) cost += 60;
      for (const l of lines) if (crosses(l[0], l[1], l[2], l[3], box)) cost += 40;
      if (cost < least) { least = cost; best = box; }
    }
  }
  return best;
}

/** For a label that must be seen when nothing near its thing is free: the nearest free place of the whole window, or null. */
function anyPlace(it, { taken, things, frame, gap = AIR, step = 12 }) {
  let best = null, least = Infinity;
  for (let y = frame[1]; y + it.h <= frame[3]; y += step) for (let x = frame[0]; x + it.w <= frame[2]; x += step) {
    const box = [x, y, x + it.w, y + it.h], [ex, ey] = doorOf(box, it.x, it.y), far = Math.hypot(ex - it.x, ey - it.y);
    if (far < least && !taken.some((t) => touches(box, t, gap)) && !onChosen(it, box, things, gap)) { least = far; best = box; }
  }
  return best;
}

/**
 * All labels at once. labels: [{ id, x, y, r, w, h, rank, must?, side?, box? }], `box` = where it stands now, if it stands.
 * Answers a Map id → box; who is not in it has no room now. `most`: how many may stand together.
 */
export function placeAll(labels, { walls, frame, things = [], most = 24, reach = 160 }) {
  const out = new Map(), taken = [...walls], lines = [];
  const order = [...labels].sort((a, b) => (b.must ? 1 : 0) - (a.must ? 1 : 0) || b.rank - a.rank || (a.id < b.id ? -1 : 1));
  for (const it of order) {
    if (out.size >= most && !it.must) continue;
    const old = it.box && stands(it.box, taken, frame) && !onChosen(it, it.box, things) ? it.box : null;
    // things that belong to the label itself are no reason to go away from it
    const others = old ? null : things.filter((t) => t[3] !== it.id);
    const box = old ?? findPlace(it, { taken, things: others, lines, frame, reach }) ?? (it.must ? anyPlace(it, { taken, things, frame }) : null);
    if (!box) continue;
    out.set(it.id, box); taken.push(box);
    const [ex, ey] = doorOf(box, it.x, it.y);
    if (Math.hypot(ex - it.x, ey - it.y) > it.r + 12) lines.push([it.x, it.y, ex, ey]);
  }
  return out;
}
