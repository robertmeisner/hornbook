// bends.js: how a line of points bends: a curl that opens, neighbours that become alike and keep their distance.
import { mix, smooth } from '../../stage/kit/ease.js';

const HOLDS = 16,
  REACH = 5, // so many points before and after each one say how tightly the body bends there: in the air they stay apart …
  APART = 0.65, // … by this part of the body between them
  RING = 6.6, // so far around goes the ring to which a curl opens …
  GROWS = 0.35, // … so much wider is it at the tail …
  SKEW = 2.3; // … and so far is it turned

/**
 * A curl opened to one wide ring, along which the body leaves: a curl is too tight to fly along. The middle stays, and the nose leaves it to the left.
 */
export function opened(P, long, much) {
  const n = P.length / 3,
    out = Float32Array.from(P);
  let x = 0,
    z = 0;
  for (let i = 0; i < n * 3; i += 3) {
    x += P[i] / n;
    z += P[i + 2] / n;
  }
  const wide = long / RING / (1 + GROWS / 2);
  let a = 2.3 + SKEW;
  for (let i = 0; i < n; i++) {
    const k = i / (n - 1),
      r = wide * (1 + GROWS * k);
    out[i * 3] = mix(P[i * 3], x + Math.cos(a) * r, much);
    out[i * 3 + 2] = mix(P[i * 3 + 2], z + Math.sin(a) * r, much);
    a += long / (n - 1) / r;
  }
  return out;
}
/** Between the leaf and the middle of the body, as long as the leaf does not lie. */
export const roomOver = (share, room) => room * smooth(share, 0, 0.05) * (1 - smooth(share, 0.95, 1));
/** The higher of both, without an edge; nothing changes where nothing is below. */
export function above(y, floor) {
  if (floor <= 0) return y;
  const soft = 0.8 * Math.min(1, floor / 3),
    k = (floor - y) / soft;
  return k > 24 ? floor : k < -24 ? y : y + soft * Math.log1p(Math.exp(k));
}
/** Neighbours along the body get alike: `size` numbers for each of its points, made soft. */
export function even(list, times, size) {
  for (let turn = 0; turn < times; turn++)
    for (let c = 0; c < size; c++)
      for (let i = c, last = list[c]; i < list.length; i += size) {
        const here = list[i];
        list[i] = (last + here * 2 + (i + size < list.length ? list[i + size] : here)) / 4;
        last = here;
      }
}
/** Two neighbours that are too near or too far each give way by half: a paper body is neither stretched nor crumpled, and in the air it does not fold. */
export function hold(P, gap, air) {
  const wide = gap * REACH * 2 * APART;
  for (let turn = 0; turn < HOLDS; turn++) {
    for (let i = REACH; i < air.length - REACH; i++) {
      const a = (i - REACH) * 3,
        b = (i + REACH) * 3,
        far = Math.hypot(P[b] - P[a], P[b + 1] - P[a + 1], P[b + 2] - P[a + 2]);
      if (far < wide) apart(P, a, b, (0.12 * air[i] * (far - wide)) / Math.max(far, wide * 0.1));
    }
    for (let i = 3; i < P.length; i += 3) {
      const far = Math.hypot(P[i] - P[i - 3], P[i + 1] - P[i - 2], P[i + 2] - P[i - 1]);
      apart(P, i - 3, i, 0.5 - gap / 2 / Math.max(far, gap * 0.05));
    }
  }
}
/** Two points come nearer to each other by twice this part of their distance, or, below 0, go apart. */
function apart(P, a, b, k) {
  for (let c = 0; c < 3; c++) {
    const d = (P[b + c] - P[a + c]) * k;
    P[a + c] += d;
    P[b + c] -= d;
  }
}
