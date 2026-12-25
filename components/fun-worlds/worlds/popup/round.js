// round.js: the way of a flight on the map of the book: arcs and straight pieces that go through gates, as a bird would fly them. Pure.
// On the map x goes to the right and z towards the reader; a direction is an angle from x towards z, so a round to the left, back, to the right
// and to the front again is one of growing angles: 1, clockwise. The other sense is -1.
const TAU = Math.PI * 2,
  part = (a) => {
    const k = ((a % TAU) + TAU) % TAU;
    return k > TAU - 1e-6 ? 0 : k;
  };

/** From gate a to gate b, each { x, z, dir }: an arc of the radius ra, a straight piece and an arc of the radius rb; null when there is none. */
function link(a, b, sa, sb, ra, rb) {
  const ax = a.x - sa * ra * Math.sin(a.dir),
    az = a.z + sa * ra * Math.cos(a.dir),
    bx = b.x - sb * rb * Math.sin(b.dir),
    bz = b.z + sb * rb * Math.cos(b.dir),
    far = Math.hypot(bx - ax, bz - az),
    k = sb * rb - sa * ra;
  if (far < Math.abs(k)) return null;
  const dir = far < 1e-6 ? a.dir : Math.atan2(bz - az, bx - ax) - Math.asin(k / far),
    first = part(sa * (dir - a.dir)),
    last = part(sb * (b.dir - dir)),
    line = Math.sqrt(Math.max(0, far * far - k * k));
  return { a, sa, ra, ax, az, bx, bz, sb, rb, dir, first, line, last, long: ra * first + line + rb * last, turned: first + last };
}
/** Points along such a piece, one after each `step`, into out: x, z, x, z, … */
function draw(l, step, out) {
  for (let s = step / 2; s < l.long; s += step) {
    const inFirst = s < l.ra * l.first,
      rest = s - l.ra * l.first,
      inLine = !inFirst && rest < l.line,
      turned = inFirst ? l.a.dir + (l.sa * s) / l.ra : inLine ? l.dir : l.dir + (l.sb * (rest - l.line)) / l.rb;
    if (inFirst) out.push(l.ax + l.sa * l.ra * Math.sin(turned), l.az - l.sa * l.ra * Math.cos(turned));
    else if (inLine) {
      out.push(l.ax + l.sa * l.ra * Math.sin(l.dir) + rest * Math.cos(l.dir), l.az - l.sa * l.ra * Math.cos(l.dir) + rest * Math.sin(l.dir));
    } else out.push(l.bx + l.sb * l.rb * Math.sin(turned), l.bz - l.sb * l.rb * Math.cos(turned));
  }
}
const SENSES = [
  [1, 1],
  [-1, 1],
  [1, -1],
  [-1, -1],
];
/** Through all the gates one after another; between two of them the shortest way that turns as little as it can. */
function route(gates, radius) {
  const links = [];
  for (let i = 1; i < gates.length; i++) {
    const all = SENSES.map(([sa, sb]) => link(gates[i - 1], gates[i], sa, sb, radius, radius)).filter(Boolean);
    if (!all.length) return null;
    links.push(all.reduce((x, y) => (y.long + y.turned * 2 < x.long + x.turned * 2 ? y : x)));
  }
  return { links, long: links.reduce((n, l) => n + l.long, 0), turned: links.reduce((n, l) => n + l.turned, 0) };
}
/**
 * The way from one place to the next: { points: [x, z, …], long, gate: how far the first gate is }.
 * choices: lists of gates, any of them will do; radii: how wide the arcs may be; wish: how long the way should be; room: [x0, x1, z0, z1], in the picture.
 */
export function wayOn(from, to, { choices, radii, wish, room: [x0, x1, z0, z1], step }) {
  let best = null;
  for (const gates of choices)
    for (const radius of radii) {
      const r = route([from, ...gates, to], radius);
      if (!r) continue;
      const points = [];
      let out = 0;
      for (const l of r.links) draw(l, step, points);
      for (let i = 0; i < points.length; i += 2) {
        out += Math.max(0, x0 - points[i], points[i] - x1) + Math.max(0, z0 - points[i + 1], points[i + 1] - z1);
      }
      const cost = (Math.abs(r.long - wish) / wish) * 4 + out * step * 0.5 + r.turned * 0.25 - (radius / radii.at(-1)) * 0.6;
      if (!best || cost < best.cost) best = { cost, points, long: r.long, gate: gates.length ? r.links[0].long : 0, radius, gates };
    }
  return best;
}
