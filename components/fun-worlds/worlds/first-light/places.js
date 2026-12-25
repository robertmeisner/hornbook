// places.js: where everything stands in First Light. Pure: numbers in, places out.
//
// The one idea: work comes in as white light, passes the lenses of the stations, lands in the prism and leaves it as stars.
// Every star is a finished task; there is no star for decoration.
import { TAU, clamp, hash } from '../../stage/kit/ease.js';

const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = (a) => { const l = Math.hypot(...a) || 1; return a.map((x) => x / l); };
const plus = (a, b, k = 1) => a.map((x, i) => x + b[i] * k);

export const RING = { inner: 12.6, rows: 7, step: 0.74 };           // the ring of test files around the prism
export const CROWN = [0, 11, 0];                                    // the small star of the versions, over the tip of the prism
const ENTRY = [-4.1, 0.9, 0];                                       // where the light meets the prism

/** The landing as one line for the pointer: round the ring, up to the prism and round that, so that all of it can be pointed at. */
export function landingLine() {
  const r = RING.inner + RING.step * (RING.rows - 1) / 2, down = -Math.PI / 2;
  const ring = Array.from({ length: 33 }, (_, i) => [Math.cos(down + i / 32 * TAU) * r, Math.sin(down + i / 32 * TAU) * r, -0.6]);
  return [...ring, [0, -3, 0], [-4, -2.4, 0], [0, 4.6, 0], [4, -2.4, 0], [0, -3, 0]];
}

// ----- the light: six lenses on one straight line into the prism, with the most room where the longest pile stands before the widest ring -----
export const LENSES = ['idea', 'refine', 'ready', 'build', 'review', 'waiting'];
const frameOf = (n) => { const u = norm(cross([0, 1, 0], n)); return { u, v: cross(n, u) }; };
/** dir: where the light comes from; u, v: across it; face: the plane of the lenses, turned a little to the viewer, so that a pile can be read as a flower. */
const line = (dir, at) => { const d = norm(dir); return { dir: d, ...frameOf(d), at, face: frameOf(norm(plus(d, [0.03, 0.06, 1], 0.42))) }; };
const LINES = { wide: line([-0.88, -0.28, 0.38], [51, 45, 38.6, 26.6, 19.8, 14.2]), tall: line([-0.31, -0.82, 0.42], [49, 43, 36, 24.6, 18.4, 13.2]) };
/** From where a phone looks at first: turned a little, so that the way runs across more of the page. */
export const TALL_AZ = 0.1;
export const lightOf = (tall) => (tall ? LINES.tall : LINES.wide);
/** A place on the light, d away from the prism. */
export const onLight = (d, light) => plus(ENTRY, light.dir, d);
export const lensAt = (key, light) => onLight(light.at[LENSES.indexOf(key)], light);

const RIM = 2.2, ROUND = 12, GOLDEN = 2.399963;                      // a lens; so many tasks sit on its rim, more of them make a pile
/**
 * Where the tasks of one lens sit. cells: how wide each of them is. Few are set on the rim like stones on a ring; many are a pile that grows
 * around the lens like the seeds of a sunflower, so that each one can still be told apart. Answers { seats: [{ a, r }], rim, reach }.
 */
export function seats(cells) {
  const n = cells.length, sum = cells.reduce((a, b) => a + b, 0);
  if (n <= ROUND) {
    const rim = Math.max(RIM, sum / TAU); let run = -cells[0] / 2;
    return { seats: cells.map((c) => { const a = Math.PI / 2 - (run + c / 2) / sum * TAU; run += c; return { a, r: rim }; }), rim,
      reach: rim + (n ? Math.max(...cells) / 2 : 0) };
  }
  let area = (RIM + 0.3) ** 2;
  const all = cells.map((c, i) => { const r = Math.sqrt(area + c * c * 0.16); area += c * c * 0.32; return { a: i * GOLDEN, r }; });
  return { seats: all, rim: RIM, reach: Math.sqrt(area) };
}
/** The place of a seat, turned a little. */
export const onLens = ({ a, r }, turn, light, centre) => { const c = Math.cos(a + turn) * r, s = Math.sin(a + turn) * r, { u, v } = light.face;
  return centre.map((x, i) => x + u[i] * c + v[i] * s); };

// ----- the arm of finished work: a spectrum that winds away from the prism, the newest work nearest to it -----
const TILT = 0.62, TURN = Math.PI * 3.25, BAND = { high: 0.55, medium: -0.12, low: -0.72 }, FROM = 0.085;
const bandOf = (priority) => BAND[priority] ?? null;          // the prism sorts by urgency

/** s: 0 at the prism, 1 at the first day; v: -1..1 across; h: off its plane. */
export function onArm(s, v = 0, h = 0) {
  const a = TURN * s, t = a - Math.PI / 2, r = 13.2 + 5.6 * a ** 1.06, w = 0.5 + 8.6 * clamp(s * 5.5) ** 0.72 + s * 5;
  const x = 4.2 + (r + v * w) * Math.cos(t) * 1.12, y = 13.9 + (r + v * w) * Math.sin(t), lean = clamp(s * 7);
  return [x, (y - 0.7) * (1 - lean * (1 - Math.cos(TILT))) + h * Math.sin(TILT) * lean, -(y - 0.7) * Math.sin(TILT) * lean + h - 62 * s ** 1.2];
}
/**
 * A task that landed and waits to be accepted: on the first light behind the prism, in the lane of its urgency; a full lane goes on above itself.
 * What nobody rated stands lower and in the gaps between the others.
 */
export function atExit(n, priority, breath) {
  const band = bandOf(priority), up = breath + Math.floor(n / 7) * 2.1, s = 0.048 + (n % 7) * 0.0135;
  return band === null ? onArm(s + 0.0067, 0.26, 0.1 + up) : onArm(s, band * 1.1, 2.2 + up);
}
/** Where the name of these tasks hangs on a phone: under the ring, for beside it a phone has no room. */
export const EXIT_NAME = [17, -10.2, 0];
/** The ring of a landing and the prism as circles that names keep off. */
export const ringBody = () => [[0, 0, 0, 5.4], ...Array.from({ length: 18 }, (_, i) => {
  const r = RING.inner + RING.step * (RING.rows - 1) / 2, a = i / 18 * TAU; return [Math.cos(a) * r, Math.sin(a) * r, -0.6, 2.4]; })];

/**
 * The stars. list: finished.list; count: how many tasks are done, which can be more than are listed: those are stars without a name.
 * Answers { stars: [{ s, v, at, size, milestone }], days: [{ from, count, s, w }], reach }.
 */
export function arm(list, count = list.length) {
  const n = Math.min(20000, Math.max(list.length, count)), days = [];
  for (let i = 0; i < n; i++) { const day = list[i]?.day ?? null; if (!days.length || days.at(-1).day !== day) days.push({ day, from: i, count: 0 });
    days.at(-1).count++; }
  const reach = clamp(0.16 + n / 1400, 0, 1), wide = days.map((d) => 0.9 + d.count ** 0.62), sum = wide.reduce((a, b) => a + b, 0) || 1, stars = [];
  let s = FROM;
  for (let d = days.length - 1; d >= 0; d--) {
    const day = days[d], w = wide[d] / sum * (1 - FROM) * reach; day.s = s; day.w = w;
    for (let k = 0; k < day.count; k++) {
      const i = day.from + k, c = hash(`${i}c`), along = s + w * (0.07 + 0.78 * (1 - (k + 0.5) / day.count) + 0.08 * (c - 0.5));
      stars[i] = star(i, along, list[i]?.priority);
    }
    s += w;
  }
  return { stars, days, reach: s };
}
function star(i, s, priority) {
  const a = hash(`${i}a`), b = hash(`${i}b`), c = hash(`${i}c`), off = Math.sqrt(-2 * Math.log(a + 1e-6)) * Math.cos(TAU * b), band = bandOf(priority);
  const v = clamp(band === null ? (b * 2 - 1) * 1.05 : band + off * 0.2, -1.25, 1.25);
  return { s, v, at: onArm(s, v, (a - 0.5) * (1.6 + 5 * s)), size: 0.7 + 0.65 * c ** 3, plain: band === null, milestone: (i + 1) % 500 === 0 };
}
/** A task that is finished while one watches: its star stands in front of all others. */
export const freshStar = (i, priority) => star(i, 0.066 + 0.02 * hash(`${i}s`), priority);

// ----- the ways between the stations -----
const EXIT = onArm(0.06, 0, 1.6), HEART = [0, 0.6, 0], ORDER = [...LENSES, 'landing', 'accept', 'done', 'version'];
const STOP = { landing: HEART, accept: EXIT, done: onArm(0.2, 0, 0), version: CROWN };
/** Does a way lead back to work that was thought to be over? */
export const goesBack = (from, to) => ORDER.indexOf(to) < ORDER.indexOf(from);
/** Points of the way from one station to another: the next one lies on the light itself, a leap goes over it, and a way back under it. */
export function wayPoints(from, to, light) {
  const way = `${from}>${to}`, a = LENSES.indexOf(from), b = LENSES.indexOf(to);
  if (way === 'accept>done') return [EXIT, onArm(0.09, 0.1, 1), onArm(0.13, 0, 0.5), onArm(0.19, -0.05, 0), onArm(0.27, -0.2, 0), onArm(0.36, 0, 0)];
  if (way === 'done>version') return [onArm(0.08, -0.9, 0.5), plus(onArm(0.03, -0.9, 3), [0, 5, 2]),
    plus(CROWN, [5, -1.9, 1.5]), plus(CROWN, [1.4, -0.3, 0.3])];
  if (way === 'landing>accept') return [HEART, onArm(0.012, 0, 0.8), EXIT];
  const placeOf = (key, i) => (i < 0 ? STOP[key] ?? HEART : onLight(light.at[i], light)), start = placeOf(from, a), end = placeOf(to, b);
  if (way === 'waiting>landing') return [start, ENTRY, HEART];
  if (a >= 0 && b === a + 1) return [start, end];
  const side = goesBack(from, to) ? -1 : 1, high = 2.6 + 0.75 * (a < 0 || b < 0 ? 5 : Math.min(Math.abs(a - b), 5));
  return [start, ...[0.22, 0.5, 0.78].map((k) => { const m = start.map((x, i) => x + (end[i] - x) * k);
    return plus(plus(m, light.v, side * high * Math.sin(k * Math.PI)), light.u, side * 1.1); }), end];
}
export const WAYS = ['idea>refine', 'refine>ready', 'idea>ready', 'ready>build', 'build>review', 'review>waiting', 'build>waiting', 'waiting>landing',
  'landing>accept', 'accept>done', 'done>version',
  'review>build', 'build>ready', 'waiting>ready', 'landing>waiting', 'landing>ready', 'waiting>accept', 'ready>landing'];

/** What waits for the person stands in front, near the lower edge. */
export const needsAt = (i, tall) => (tall ? [4.5 + i * 3.7, -22.5 - (i % 2) * 1.2, 10] : [9 + i * 4.2, -14.6 - (i % 2) * 1.2, 11 - i * 1.4]);
/**
 * The other projects are small prisms far away in the same sky. A place comes from its number alone, so it stays while other projects come and go: the
 * golden angle sets each new one into the widest gap that is left, and each stands a little farther away than the one before.
 */
export function farAt(slot, tall) {
  const a = (118 + slot * 222.4922) / 180 * Math.PI, [x, y, rx, ry] = tall ? [-6, -14, 42, 84] : [0, -18, 106, 50];
  return [x + Math.cos(a) * rx, y + Math.sin(a) * ry, -150 - slot * 8];
}
export const FAR_SIZE = 0.55;
/** So many of them have a place each; what is more stands together at the place after the last. */
export const FAR_MOST = 12;
