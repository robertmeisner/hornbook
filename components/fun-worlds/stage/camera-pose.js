// camera-pose.js: where an eye stands. Pure. A pose is { at: [x, y, z], az, el, dist, roll }: it looks at `at` from the distance `dist`,
// `az` radians around it (0 = from +z, growing towards +x) and `el` above it.
import { clamp, glide, mix } from './kit/ease.js';

const TAU = Math.PI * 2;
export const pose = (p) => ({ at: [...(p.at ?? [0, 0, 0])], az: p.az ?? 0, el: p.el ?? 0.2, dist: p.dist ?? 40, roll: p.roll ?? 0 });

/** The turn from a to b that is not longer than half a circle. */
export const turnTo = (a, b) => a + ((((b - a + Math.PI) % TAU) + TAU) % TAU) - Math.PI;

/** The place of the eye. */
export function eye(p, out = []) {
  const c = Math.cos(p.el);
  out[0] = p.at[0] + p.dist * c * Math.sin(p.az); out[1] = p.at[1] + p.dist * Math.sin(p.el); out[2] = p.at[2] + p.dist * c * Math.cos(p.az);
  return out;
}

/** The three axes of the picture: to the right, up, and from the thing to the eye. */
export function axes({ az, el }) {
  const s = Math.sin(az), c = Math.cos(az), u = Math.sin(el), v = Math.cos(el);
  return { right: [c, 0, -s], up: [-s * u, v, -c * u], back: [s * v, u, c * v] };
}
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

/** Between two poses at k 0..1. A long way draws back a little in the middle, so that one sees where it goes. */
export function between(a, b, k) {
  const e = glide(k), far = Math.hypot(b.at[0] - a.at[0], b.at[1] - a.at[1], b.at[2] - a.at[2]), dist = a.dist * (b.dist / a.dist) ** e;
  return {
    at: a.at.map((x, i) => mix(x, b.at[i], e)), az: mix(a.az, turnTo(a.az, b.az), e), el: mix(a.el, b.el, e), roll: mix(a.roll, b.roll, e),
    dist: dist + Math.sin(e * Math.PI) * Math.min(far * 0.22, dist * 0.35),
  };
}

/**
 * The distance (and the middle) at which all points are in the picture. points: [[x, y, z, radius?], …];
 * view: { tx, ty } = half the free width and height at distance one. Az and el stay as they are.
 */
export function fit(start, points, { tx, ty }, room = 1.04) {
  const p = pose(start), { right, up, back } = axes(p);
  for (let turn = 0; turn < 6; turn++) {
    let l = Infinity, r = -Infinity, b = Infinity, t = -Infinity, need = 0;
    for (const q of points) {
      const d = [q[0] - p.at[0], q[1] - p.at[1], q[2] - p.at[2]], g = q[3] ?? 0, x = dot(d, right), y = dot(d, up), z = dot(d, back),
        deep = Math.max(0.1, p.dist - z);
      l = Math.min(l, (x - g) / deep); r = Math.max(r, (x + g) / deep); b = Math.min(b, (y - g) / deep); t = Math.max(t, (y + g) / deep);
      need = Math.max(need, (Math.abs(x) + g) / tx + z, (Math.abs(y) + g) / ty + z);
    }
    if (!points.length) return p;
    const sx = (l + r) / 2 * p.dist, sy = (b + t) / 2 * p.dist;      // the middle of what one sees moves into the middle of the picture
    p.at = p.at.map((v, i) => v + right[i] * sx + up[i] * sy);
    p.dist = need * room;
  }
  return p;
}

/**
 * The part of the picture that the parts of the page leave free: [left, top, right, bottom]. Small parts in a corner do not count. A card that takes the
 * lower half of a phone is taken as it is; what is higher than that hides the picture anyway, so it shrinks nothing more.
 */
export function freeArea(walls, w, h) {
  const f = [0, 0, w, h];
  for (const [l, t, r, b] of walls) {
    const wide = (r - l) / w, tall = (b - t) / h;
    if (wide > 0.42 && wide >= tall) { if ((t + b) / 2 < h / 2) f[1] = Math.max(f[1], Math.min(b, h * 0.4));
      else f[3] = Math.min(f[3], Math.max(t, h * 0.48)); }
    else if (tall > 0.55) { if ((l + r) / 2 < w / 2) f[0] = Math.max(f[0], Math.min(r, w * 0.4)); else f[2] = Math.min(f[2], Math.max(l, w * 0.6)); }
  }
  // parts that share an edge take it together: as much as the lowest of them
  for (const top of [true, false]) {
    const row = walls.filter(([l, t, r, b]) => r - l < 0.42 * w && (top ? t < h * 0.08 && b < h * 0.4 : b > h * 0.92 && t > h * 0.6));
    if (row.reduce((n, [l, , r]) => n + r - l, 0) < w * 0.5) continue;
    if (top) f[1] = Math.max(f[1], Math.min(...row.map((x) => x[3]))); else f[3] = Math.min(f[3], Math.max(...row.map((x) => x[1])));
  }
  return f;
}

/** A pose kept within the limits of a world: { el: [low, high], dist: [low, high], box: [[x, y, z], [x, y, z]] }. */
export function within(p, { el = [-1.45, 1.45], dist = [2, 500], box = null } = {}, from = null) {
  // A fitted view may start outside the hand's limits. Let it return, never jump back or move farther out.
  const bound = (x, old, lo, hi) => clamp(x, Math.min(old ?? lo, lo), Math.max(old ?? hi, hi));
  p.el = bound(p.el, from?.el, ...el); p.dist = bound(p.dist, from?.dist, ...dist);
  if (box) p.at = p.at.map((x, i) => bound(x, from?.at[i], box[0][i], box[1][i]));
  return p;
}
