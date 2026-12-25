// hills.js: how high the hills are, and where on them each finished task has its tree. Pure.
import { clamp, mix } from '../../stage/kit/ease.js';
import { steady } from './chance.js';

/** How high a sheet of the hills is at x. */
export function ridge(sheet, x, { W, hills }) {
  const t = clamp(x / W, -1, 1),
    base = hills.base[sheet] ?? hills.base.at(-1) + 0.5;
  return base * (0.62 + 0.38 * Math.cos(t * 1.9)) * (1 + 0.13 * Math.sin(x * 0.42 + sheet * 1.7) + 0.05 * Math.sin(x * 1.15 + sheet * 2.3));
}
const EDGE = 0.55,
  GUTTER = 0.16;
/**
 * One place for each finished task, the first one at the back, the newest in front, day beside day along the rows. room: for how many;
 * days: how many were finished before each day, so that a small clearing parts one day from the next.
 * Answers { at: Float32Array x y z of the foot of each tree, size }.
 */
export function forest(room, layout, days = []) {
  const { W, hills, mill } = layout,
    ranks = hills.sheets * hills.ranks,
    long = 2 * (W - EDGE),
    clearing = Math.max(1, Math.round(room / 1100)),
    cap = Math.max(1, room + days.length * clearing);
  const gap = Math.min(0.8, (long * ranks) / cap),
    used = Math.min(ranks, Math.ceil((cap * gap) / long)),
    per = Math.ceil(cap / used),
    at = new Float32Array(per * used * 3);
  for (let n = 0, day = 0; n < per * used; n++) {
    while (days[day] <= n) day++;
    const i = Math.min(per * used - 1, n + day * clearing),
      back = used - 1 - Math.floor(i / per),
      sheet = Math.floor(back / hills.ranks),
      rank = back % hills.ranks,
      turn = back % 2 ? 1 : -1;
    const seed = steady(`t${n}`),
      seed2 = steady(`u${n}`);
    let x = turn * (-long / 2 + (((i % per) + 0.5 + (seed - 0.5) * 1.1) * long) / per);
    if (Math.abs(x) < GUTTER) x = GUTTER * (x < 0 ? -1 : 1);
    const k = (rank + 0.05 + seed2 * 0.9) / hills.ranks,
      low = ridge(sheet, x, layout),
      high = ridge(sheet + 1, x, layout);
    if (sheet < 2 && Math.abs(x - mill.x) < 1 * mill.s) x += (x < mill.x ? -1.4 : 1.4) * mill.s * (Math.abs(mill.x - 1.4) < W ? 1 : -1);
    at[n * 3] = clamp(x, -W + 0.3, W - 0.3);
    at[n * 3 + 1] = mix(low, high, k * 0.86) - 0.04;
    at[n * 3 + 2] = hills.front - (sheet + k) * hills.step - 0.05;
  }
  return { at, size: clamp((gap / 0.24) ** 0.6, 0.72, 2.1) };
}
