// slots.js: where the other projects stand. Each keeps its place while others come and go. Pure numbers.

export const MOST = 12; // so many projects have a place of their own; those beyond stand together

/** Place number i, counted from 0; number MOST is that of the rest. o: `others` of the plan. */
export function slotAt(o, i) {
  if (o.across) {
    // on a phone: rows on steps in front of the bench, each from the middle outwards
    const row = Math.floor(i / o.across),
      k = i % o.across,
      side = k % 2 ? -1 : 1;
    return { x: o.x + side * (Math.floor(k / 2) + 0.5) * o.step, y: o.y - row * o.down, z: o.z + row * o.front };
  }
  // on a wide page: at the right end of the bench, then at the left end, where they stand on shelves one above the other
  if (i < o.right.length) return { x: o.right[i], y: o.y, z: o.z };
  const k = i - o.right.length;
  return { x: o.left[k % o.left.length], y: o.y + Math.floor(k / o.left.length) * o.rise, z: o.z };
}

/**
 * Who has which place. keys: the projects now; before: a Map key -> number until now.
 * Whoever is new takes the first free one; whoever finds none is not in the answer.
 */
export function slotsOf(keys, before) {
  const out = new Map(keys.filter((k) => before.has(k)).map((k) => [k, before.get(k)])),
    taken = new Set(out.values());
  let i = 0;
  for (const k of keys) {
    if (out.has(k)) continue;
    while (taken.has(i)) i++;
    if (i >= MOST) break;
    taken.add(i);
    out.set(k, i);
  }
  return out;
}
