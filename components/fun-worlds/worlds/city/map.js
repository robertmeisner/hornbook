// map.js: the ways through the city as points in space. Pure: numbers only. The water lies at 0 and the land at LAND.
export const LAND = 0.6;

export const middle = ([x0, z0, x1, z1]) => [(x0 + x1) / 2, (z0 + z1) / 2];
/** The height of the bridge's road over the water at share u of its length. */
export const deckAt = (u) => LAND + 1.5 * Math.sin(Math.PI * Math.min(1, Math.max(0, u)));

/** The usual ways. tower: the top of today's tower; ship: where versions wait. */
export function waysOf(plan, { tower, ship }) {
  const out = {}, [a, b] = plan.bridge, long = (b[0] - a[0]) ** 2 + (b[1] - a[1]) ** 2;
  const lift = ([x, z]) => [x, deckAt(((x - a[0]) * (b[0] - a[0]) + (z - a[1]) * (b[1] - a[1])) / long) + 0.08, z];
  const over = (p, q, n) => Array.from({ length: n + 1 }, (_, i) => lift([p[0] + ((q[0] - p[0]) * i) / n, p[1] + ((q[1] - p[1]) * i) / n]));
  for (const [name, points] of Object.entries(plan.ways)) {
    if (name === 'landing>accept') out[name] = [...over(points[0], points[1], 10), [points[2][0], LAND + 0.08, points[2][1]]];
    else if (name === 'waiting>landing' || name === 'landing>waiting') out[name] = points.map(lift);
    else out[name] = points.map(([x, z], i) => [x, name.startsWith('idea') && i === 0 ? 0.25 : LAND + 0.08, z]);
  }
  const [x0, z0, x1] = plan.areas.accept, x = Math.min(x1 - 1, Math.max(x0, tower[0] + 2.4)), y = LAND + 0.08;
  out['accept>done'] = [[x, y, z0 + 1.4], [x, y, z0 + 0.4], [tower[0], y, tower[2]]];
  out['done>version'] = [
    [tower[0], tower[1], tower[2] - 1.4],
    [(tower[0] + ship[0]) / 2, Math.max(tower[1], ship[1]) * 0.86, (tower[2] + ship[2]) / 2],
    [ship[0], ship[1] - 1.6, ship[2]],
  ];
  return out;
}

/** Where a way that nobody expected begins or ends. */
function standing(plan, { tower, ship }, key) {
  if (key === 'done') return tower;
  if (key === 'version') return ship;
  if (key === 'landing') { const [x, z] = middle([...plan.bridge[0], ...plan.bridge[1]]); return [x, deckAt(0.5), z]; }
  const [x, z] = middle(plan.areas[key] ?? plan.shore); return [x, LAND, z];
}
/** A way that is not among the usual ones, for example from Landing back to Ready: lanterns fly it in a high arch, because no road leads there. */
export function archOf(plan, ends, name) {
  const [from, to] = name.split('>').map((key) => standing(plan, ends, key)), far = Math.hypot(to[0] - from[0], to[2] - from[2]);
  return [from, [(from[0] + to[0]) / 2, Math.max(from[1], to[1]) + 3 + far * 0.14, (from[2] + to[2]) / 2], to];
}
