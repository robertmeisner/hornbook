// places.js: where one thing stands among many of its kind, so that no two share a place however many there are. Pure: numbers only.
import { deckAt } from './map.js';

/**
 * Cells for n things in an area, as large as they can be but not larger than `most`: { at(i) → [x, z], size }. The first ones lie in front.
 * long: how much deeper than wide a cell is.
 */
export function cells(n, [x0, z0, x1, z1], most, long = 1) {
  const w = x1 - x0, d = (z1 - z0) / long; let size = most;
  while (Math.floor(w / size + 1e-6) * Math.floor(d / size + 1e-6) < n) size *= 0.96;
  const across = Math.max(1, Math.floor(w / size + 1e-6)), deep = Math.max(1, Math.floor(d / size + 1e-6)), stepX = w / across, stepZ = (d * long) / deep;
  return { size, room: across * deep, at: (i) => [x0 + stepX * ((i % across) + 0.5), z1 - stepZ * (Math.floor(i / across) + 0.5)] };
}

/** How many plots a station keeps ready, so that houses do not move whenever one comes or goes. */
export const roomFor = (n) => [6, 10, 15, 24, 40, 80].find((r) => r >= n) ?? n;

/**
 * Rooms in the yard stand side by side first and then on top of each other, so that a pile looks like a pile: [x, y, z, size].
 * A big pile has smaller rooms.
 */
export function stack(i, n, [x0, z0, x1, z1]) {
  const size = n > 72 ? 0.7 : n > 32 ? 0.84 : 1, across = Math.floor((x1 - x0) / (2.05 * size)), deep = Math.floor((z1 - z0) / (1.45 * size)),
    floor = across * deep, k = i % floor;
  return [x0 + ((x1 - x0) * ((k % across) + 0.5)) / across, Math.floor(i / floor) * 0.97 * size,
    z0 + ((z1 - z0) * (Math.floor(k / across) + 0.5)) / deep, size];
}

/** Where one of the agents without a task waits: in rows of five beside the airship. */
export const idleAt = ([x, y, z], i) => [x - (i % 5) * 2.6, y - Math.floor(i / 5) * 2.4, z];

const GAP = 0.075; // of the bridge, from one pair of trucks to the next
/**
 * The place of number i of a convoy of n whose head has come `share` of the way over the bridge: [x, y, z, size]. Two trucks drive side by side. The
 * head stands far enough on the bridge for all that follow; a very long convoy drives closer together, with smaller trucks.
 */
export function onBridge(plan, share, i, n = i + 1) {
  const [a, b] = plan.bridge, dx = b[0] - a[0], dz = b[1] - a[1], l = Math.hypot(dx, dz), rows = Math.ceil(n / 2),
    gap = Math.min(GAP, 0.88 / Math.max(1, rows - 1)), head = Math.max(0.1 + 0.82 * share, 0.04 + (rows - 1) * gap),
    u = head - Math.floor(i / 2) * gap, side = (i % 2 ? 0.62 : -0.62) / l;
  return [a[0] + dx * u - dz * side, deckAt(u) + 0.12, a[1] + dz * u + dx * side, gap / GAP];
}

/** Boats lie in rows off the quay, the first ones next to it: [x, z, size]. Many boats are smaller, so that all of them lie in the picture. */
export function berth(i, [x0, z0, x1, z1], tall, n = i + 1) {
  const room = [5, 8, 14, 21, 32, 45, 60].find((r) => r >= n) ?? n;
  if (tall) { const c = cells(room, [x0, z0, x1, z1], 2.3, 1.2), [x, z] = c.at(room > c.room ? 0 : i); return [x, z0 + z1 - z, c.size / 2.3]; }
  const c = cells(room, [z0, -x1, z1, -x0], 2.1, 1.38), [z, x] = c.at(i); return [x0 + x1 + x, z, c.size / 2.1];
}

/** The lowest free number for each key; who has one keeps it while others come and go. slots: a Map, key → number, changed in place. */
export function keep(slots, keys) {
  const here = new Set(keys), taken = new Set(); let next = 0;
  for (const [key, n] of slots) if (here.has(key)) taken.add(n); else slots.delete(key);
  for (const key of keys) if (!slots.has(key)) { while (taken.has(next)) next++; slots.set(key, next); taken.add(next); }
  return slots;
}
