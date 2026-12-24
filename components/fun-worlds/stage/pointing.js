// pointing.js: which thing is meant by a point of the screen. Pure: everything is in pixels.

/** How far a point is from a line of points [x0, y0, x1, y1, …]. */
export function farFromLine(x, y, line) {
  let best = Infinity;
  for (let i = 0; i + 3 < line.length; i += 2) {
    const ax = line[i], ay = line[i + 1], dx = line[i + 2] - ax, dy = line[i + 3] - ay, l = dx * dx + dy * dy;
    const k = l ? Math.min(1, Math.max(0, ((x - ax) * dx + (y - ay) * dy) / l)) : 0;
    best = Math.min(best, Math.hypot(ax + dx * k - x, ay + dy * k - y));
  }
  return best;
}

/**
 * How badly a spot fits the pointer: smaller is better, Infinity is out of reach.
 * A small thing in front of a big one wins, because one can only mean the big one where the small one is not.
 */
export function misfit(x, y, spot, reach) {
  const far = spot.line ? farFromLine(x, y, spot.line) : Math.hypot(spot.x - x, spot.y - y), r = Math.max(2, spot.r);
  if (far - r > reach) return Infinity;
  return far <= r ? (far / r) * reach * 0.5 + Math.min(r, 400) * 0.06 : reach * 0.5 + (far - r) + (spot.line ? 3 : 0);
}

/** The things in reach of a point, the best first. spots: [{ id, x, y, r, line? }]. */
export function around(spots, x, y, reach, most = 12) {
  const found = [];
  for (const s of spots) { const m = misfit(x, y, s, reach); if (m < Infinity) found.push({ spot: s, m }); }
  return found.sort((a, b) => a.m - b.m).slice(0, most).map((f) => f.spot);
}
