// places.js: where everything stands on the planet. Pure: no three.js, no page, no chance.
// A place is { p, a }: p degrees from the top (0 = the pole, 180 = the far end), a degrees around it (0 = towards the first sight, 90 = right).

export const R = 8; // the planet; a robot is a little more than 1 high
export const RAD = Math.PI / 180;
export const TRACK = 66,
  DECK = 0.5; // the railway: its distance from the pole, and its height over the ground
const LAP = { from: 60, sweep: 324 }; // the train leaves in front on the right, goes round the back and arrives at the garden

/** The stations of a task's life, in the order of the way. r: how large the place is; wide and deep: the ground for people at work. */
export const PLAZAS = {
  idea: { p: 53, a: -94, r: 1.1, wide: 1.8, deep: 1 },
  refine: { p: 38, a: -62, r: 1.65, wide: 3.7, deep: 2.6 },
  ready: { p: 55, a: -30, r: 1.6, wide: 2.8, deep: 1 },
  build: { p: 29.5, a: 5, r: 2, wide: 5, deep: 3.5 },
  review: { p: 40, a: 68, r: 1.6, wide: 3.7, deep: 2.5 },
  waiting: { p: 53, a: 29, r: 1.55, wide: 2.6, deep: 1 },
  accept: { p: 79, a: 34, r: 1.65, wide: 2.8, deep: 1 },
  version: { p: 8, a: 100, r: 1.15, wide: 3, deep: 3 },
};
/** Who stopped and has no work place any more sits here, in front, where nothing hides it. */
export const BENCH = { p: 56, a: -6.5, r: 1, wide: 2.2, deep: 1 };
export const HOUSE = { p: 59, a: 62 },
  GATE = { p: 77, a: 1 },
  NEEDS = { p: 58.5, a: 5.5 },
  SNOWMAN = { p: 73, a: 19.5 },
  POND = { p: 56.5, a: 8 };

/**
 * The ways, as places with a height ([p, a, h]). The names are those of the flows. Ways back run apart from the ways forward.
 * The golden way to the version goes through the air: lanterns carry finished work to the rocket.
 */
export const WAYS = {
  'idea>refine': [
    [48, -90],
    [41, -84],
    [38, -75],
  ],
  'refine>ready': [
    [43, -53],
    [49, -48],
    [54, -41],
  ],
  'idea>ready': [
    [57, -88],
    [61, -76],
    [62.5, -58],
    [59, -42],
  ],
  'ready>build': [
    [49, -22],
    [41, -19],
    [33, -8],
  ],
  'build>review': [
    [26.5, 38],
    [27.5, 53],
    [31, 67],
  ],
  'build>waiting': [
    [42.5, 8],
    [48, 11],
    [51, 16],
  ],
  'review>waiting': [
    [47, 56],
    [48.5, 50],
    [49, 43],
  ],
  'waiting>landing': [
    [52, 43],
    [57, 47],
    [65, 50],
  ],
  'landing>accept': [
    [66, 24, 0.45],
    [70, 26, 0.3],
    [73, 29],
  ],
  'accept>done': [
    [80, 23],
    [79, 14],
    [77, 4],
  ],
  'done>version': [
    [75, -8, 0.5],
    [65, -15, 1.9],
    [48, -18, 2.7],
    [27, -20, 2.9],
    [9, 60, 2.6],
  ],
  'review>build': [
    [40, 51],
    [38.5, 41],
    [36, 31],
  ],
  'build>ready': [
    [42, -2],
    [50, -10],
    [54, -20],
  ],
  'landing>waiting': [
    [65, 42, 0.3],
    [62, 40.5],
    [58.5, 40],
  ],
};
export const FLYING = new Set(['done>version']);
export const isBack = (way) =>
  way === 'review>build' || way === 'build>ready' || way === 'landing>waiting' || (way.endsWith('>ready') && !/^(idea|refine)>/.test(way));

/** The direction of a place, one long. */
export function dirOf(p, a, out = {}) {
  const s = Math.sin(p * RAD);
  out.x = s * Math.sin(a * RAD);
  out.y = Math.cos(p * RAD);
  out.z = s * Math.cos(a * RAD);
  return out;
}
/** The place under (or over) a point of the world, and how high the point lies. */
export function placeOf(v, out = {}) {
  const l = Math.hypot(v.x, v.y, v.z) || 1;
  out.p = Math.acos(Math.min(1, Math.max(-1, v.y / l))) / RAD;
  out.a = Math.atan2(v.x, v.z) / RAD;
  out.h = l - R;
  return out;
}
/** A point of the world at a place. */
export function pointAt(p, a, h = 0, out = {}) {
  dirOf(p, a, out);
  const r = R + h;
  out.x *= r;
  out.y *= r;
  out.z *= r;
  return out;
}
/** The point that lies x units to the right of a place and z units downhill from it. */
export function beside({ p, a }, x, z, h = 0, out = {}) {
  const cp = Math.cos(p * RAD),
    sp = Math.sin(p * RAD),
    ca = Math.cos(a * RAD),
    sa = Math.sin(a * RAD);
  const vx = sp * sa * R + ca * x + cp * sa * z,
    vy = cp * R - sp * z,
    vz = sp * ca * R - sa * x + cp * ca * z,
    k = (R + h) / Math.hypot(vx, vy, vz);
  out.x = vx * k;
  out.y = vy * k;
  out.z = vz * k;
  return out;
}
/** The angle between two places, in degrees. */
export function apart(p, a, b) {
  const c = Math.cos(p * RAD) * Math.cos(b.p * RAD) + Math.sin(p * RAD) * Math.sin(b.p * RAD) * Math.cos((a - b.a) * RAD);
  return Math.acos(Math.min(1, Math.max(-1, c))) / RAD;
}

const soft = (x, a, b) => {
  const k = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return k * k * (3 - 2 * k);
};
/** Hills where the forest grows; flat where people work and where the train runs. */
export function height(p, a) {
  const k = soft(p, 73, 88) * soft(apart(p, a, PLAZAS.accept), 13, 22);
  if (!k) return 0;
  const d = dirOf(p, a, H),
    n = Math.sin(d.x * 5.1 + 1.3) * Math.cos(d.z * 4.3) + 0.6 * Math.sin(d.y * 7.7 + d.x * 3.1) + 0.35 * Math.sin(d.z * 11 + d.y * 9);
  return k * n * 0.2;
}
const H = {};

// ----- who stands where on a place -----
const ROOMS = [
  [3, 1.36],
  [6, 1.12],
  [10, 0.92],
  [16, 0.76],
  [26, 0.6],
  [60, 0.42],
]; // groups, and how large they are drawn then
/**
 * The ground of a place, divided for n groups: [{ x, z, size }], the middle of the front row first. Few stand there large, many stand there small,
 * in rows, never inside each other. wider: some of the groups have several agents.
 */
export function ground({ wide, deep }, n, wider = false) {
  const [room, full] = ROOMS.find(([m]) => n <= m) ?? ROOMS.at(-1),
    size = full * (wider ? 0.8 : 1),
    ux = size * (wider ? 2.1 : 1.6),
    k = Math.min(1, (1.25 * wide) / ux);
  const across = Math.max(1, Math.round(wide / ux)),
    rows = Math.ceil(room / across),
    uz = Math.min(size * 1.3, rows > 1 ? deep / (rows - 1) : deep),
    out = [];
  for (let r = 0; r < rows; r++)
    for (let c = 0; c < across; c++) {
      const turn = c % 2 ? (c + 1) / 2 : -c / 2,
        middle = across % 2 ? 0 : -0.5;
      out.push({
        x: (turn + middle + (r % 2 ? 0.25 : -0.25) * (rows > 1 ? 1 : 0)) * ux * 0.98,
        z: ((rows - 1) / 2 - r) * uz + (rows > 1 ? 0.1 : 0.25),
        size: size * k,
      });
    }
  return out;
}

const HEX = (() => {
  // places of a honeycomb, from the middle outwards
  const out = [];
  for (let y = -9; y <= 9; y++)
    for (let x = -9; x <= 9; x++) {
      const u = x + (y & 1) / 2,
        v = y * 0.866;
      out.push([u, v, Math.hypot(u, v) + 1e-3 * Math.atan2(v, u)]);
    }
  return out.sort((a, b) => a[2] - b[2]);
})();
/** Thing i of n that wait on a round place of radius r: side by side as long as there is room, then piled up in layers. { x, z, up, size } */
export function heap(i, n, r, out = {}) {
  const floor = n <= 12 ? n : Math.max(12, Math.min(270, Math.ceil(n * 0.56))),
    reach = Math.max(0.6, HEX[Math.max(0, floor - 1)][2] + 0.45);
  const pitch = Math.min(0.72, r / reach);
  let level = 0,
    room = floor,
    j = i;
  while (j >= room && level < 6) {
    j -= room;
    room = Math.max(1, Math.ceil(room * 0.5));
    level++;
  }
  const [x, z] = HEX[j % HEX.length];
  out.x = (x + level * 0.5) * pitch;
  out.z = (z + level * 0.29) * pitch;
  out.up = level * pitch * 0.72;
  out.size = pitch / 0.72;
  return out;
}

// ----- the railway -----
/** Where on the ring the train is at a share of the landing, in degrees. */
export const trainAngle = (share) => LAP.from + LAP.sweep * share;
/** The share at which it has gone all the way round and stands where it left: past the garden and home. */
export const HOME = 360 / LAP.sweep;
/** How many lamps stand for how many test files: one each, and at most this many. */
export const MOST_LAMPS = 1600;
export const lampsFor = (files) => Math.min(files, MOST_LAMPS);

// ----- the forest: one plant for each finished task -----
const FOREST = { from: 73.5, to: 158, end: 5, full: 1400 }; // the band it fills; the newest stand at `end`, beside the gate; `full`: enough to go round
const free = (p, a) => apart(p, a, PLAZAS.accept) > 13.5 && apart(p, a, GATE) > 6 && !(p < 82 && a > 0 && a < 26);
/**
 * Places for n finished tasks and for `spare` more. The forest is a calendar that is wound around the planet: day after day from the right around the
 * back to the gate in front, where the newest are planted, so a day is a stripe from the railway down. What is finished while one watches
 * blooms along the railway. Answers { p, a: Float32Array, size, edge(count) }: edge is the share of the way around that is planted.
 */
export function forest(n, spare = 0) {
  const p = new Float32Array(n + spare),
    a = new Float32Array(n + spare),
    sweep = 360 * Math.min(1, n / FOREST.full);
  const c0 = Math.cos(FOREST.from * RAD),
    c1 = Math.cos(FOREST.to * RAD);
  let k = Math.ceil(n * 1.02) + 2,
    kept = 0,
    row = [];
  while (n && kept < n) {
    // some places are taken by the garden: try again with as many more
    kept = 0;
    row = [];
    for (let i = 0; i < k && kept < n; i++) {
      const pp = Math.acos(c0 + (c1 - c0) * ((i * 0.618034 + 0.4) % 1)) / RAD,
        aa = FOREST.end - sweep * (1 - (i + 0.5) / k);
      if (free(pp, ((aa + 540) % 360) - 180)) {
        p[kept] = pp;
        a[kept] = aa;
        row.push(i / k);
        kept++;
      }
    }
    k += Math.max(1, n - kept);
  }
  for (let j = 0; j < spare; j++) {
    p[n + j] = 70.2 + ((j * 0.618034 + 0.2) % 1) * 2.4;
    a[n + j] = 14 - j * 1.13;
  }
  const edge = (count) => (n && count < n ? 1 - (sweep / 360) * (1 - (row[count] ?? 0)) : 1);
  return { p, a, size: Math.min(1.15, Math.sqrt((FOREST.full * 1.5) / Math.max(FOREST.full, n))), edge, end: FOREST.end, bare: 1 - sweep / 360 };
}
