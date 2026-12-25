// heaps.js: how marbles lie together, each at a place of its own: in a tray, in the bowl of ideas and in the wagon of a landing. Pure numbers.

export const MARBLE = 0.2; // radius of an open task
const STEP = MARBLE * 2.06; // distance of two marbles that touch

/** Where n marbles lie in a tray with a sloping floor: the front row first, then the rows behind, then on top of them. Too many make all of them smaller. */
export function heap(bin, n) {
  const wide = bin.x1 - bin.x0 - 0.1,
    high = (bin.high ?? 1.2) + 0.12;
  for (let s = 1; ; s *= 0.94) {
    const d = STEP * s,
      columns = Math.max(1, Math.floor(wide / d + 0.02)),
      deep = Math.max(1, Math.round(bin.deep / s));
    const less = columns > 1 ? 1 : 0,
      even = columns * deep,
      two = even + (columns - less) * deep; // every second layer lies in the gaps of the one below
    const layers = Math.max(1, Math.floor((high - (deep - 1) * d * 0.42) / (d * 0.86)));
    if (Math.floor(layers / 2) * two + (layers % 2) * even < n && s > 0.2) continue;
    return {
      r: MARBLE * s,
      layers: Math.floor(n / two) * 2 + (n % two > even ? 2 : n % two > 0 ? 1 : 0),
      at(i, out) {
        const pair = Math.floor(i / two),
          odd = i - pair * two >= even ? 1 : 0,
          layer = pair * 2 + odd,
          j = i - pair * two - odd * even;
        const row = Math.floor(j / (columns - odd * less)),
          c = j - row * (columns - odd * less);
        out.x = bin.x1 - 0.05 - d * (0.5 + c + odd * 0.5);
        out.y = bin.y + 0.06 + MARBLE * s + layer * d * 0.86 + row * d * 0.42;
        out.z = bin.z - row * d * 0.92 - odd * d * 0.12;
        return out;
      },
    };
  }
}

/** The places of balls of radius r that lie close together in a round bowl of radius R, from below; measured from its middle. */
function inside(R, r) {
  const out = [],
    d = r * 2.02,
    up = d * 0.8165,
    n = Math.ceil((R / d) * 1.2) + 1;
  for (let layer = 0, y = r - R; y <= R - r; layer++, y += up) {
    const shift = layer % 2;
    for (let row = -n; row <= n; row++)
      for (let column = -n; column <= n; column++) {
        const x = d * (column + (Math.abs(row) % 2) * 0.5 + shift * 0.5),
          z = d * (row * 0.866 + shift * 0.2887);
        if (Math.hypot(x, y, z) <= R - r) out.push([x, y, z]);
      }
  }
  return out;
}
/** Where n ideas lie in their bowl: { r, places }. Too many make all of them smaller. */
export function bowlful(bowl, n) {
  const R = bowl.r * 0.97;
  for (let r = Math.min(MARBLE, R * 0.42); ; r *= 0.95) {
    const places = inside(R, r);
    if (places.length >= n) return { r, places: places.slice(0, n).map(([x, y, z]) => ({ x: bowl.x + x, y: bowl.y + y, z: bowl.z + z })) };
  }
}

/** Tasks at a work shelf on which nobody works wait on the rail in front of it, in the middle of their part. wide: how much room the rail has. */
export function queue({ x, y, z, wide }, n) {
  const half = Math.min(wide, n * STEP + 0.12) / 2;
  return heap({ x0: x - half, x1: x + half, y, z, deep: 1, high: 0.9 }, n);
}

/**
 * The wagon for n tasks of a landing: side by side, a full marble apart, so that each can be counted and pointed at; from seven on in a second row
 * that stands behind and above the first. half: half its length; at(i, out): the place of task i, measured from the middle of its floor.
 */
export function wagonOf(n, tall) {
  const rows = n <= 6 ? 1 : n <= 16 ? 2 : 3,
    across = Math.max(3, Math.ceil(n / rows)),
    r = Math.min(MARBLE * (tall ? 0.85 : 1), (tall ? 3.2 : 7) / (across * 2.16)),
    step = r * 2.16;
  return {
    rows,
    r,
    step,
    half: (across * step + 0.16) / 2,
    at(i, out) {
      const row = Math.floor(i / across),
        here = Math.min(across, n - row * across);
      out.x = (i - row * across - (here - 1) / 2) * step;
      out.y = 0.06 + r + row * step;
      out.z = r * 1.2 * ((rows - 1) / 2 - row);
      out.r = r;
      return out;
    },
  };
}
