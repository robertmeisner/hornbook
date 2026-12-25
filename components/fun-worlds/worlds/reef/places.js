// places.js: where everything stands in the water. Pure numbers, so it can be tested without a browser and never depends on the drawing.
//
// The one idea: work rises with the current from the dark floor on the left, passes the eddies of the stations, is carried by the whale
// through the landing up to the light, sinks from there as a pearl and hangs over the reef until it is accepted, sinks onto it as coral, and leaves the
// water as a version.
import { TAU, clamp, hash } from '../../stage/kit/ease.js';

// ----- two arrangements: a wide page and a phone held upright -----
export const WIDE = {
  surface: 24.5,
  centres: { idea: [-26, 3.6, 5], refine: [-24, 10.6, 0], ready: [-19.6, 17.6, -5], build: [-13.4, 8.4, 4], review: [-9.6, 17.2, 0], waiting: [-6.4, 11, 3],
    accept: [17.4, 10.4, 0], done: [1, 9.2, 0], version: [0.4, 23.8, -6] },
  room: { idea: 3, refine: 3.6, ready: 4.2, build: 6.6, review: 4.8, waiting: 3, accept: 3.6 },
  sides: { idea: 'below', refine: 'below', ready: 'above', build: 'below', review: 'above', waiting: 'above', accept: 'above' },
  whale: { size: 2.5, awake: [8.2, 15, -5.5], asleep: [12.5, 13, -14] },
  first: [-19.5, 5, 7],
  needs: (i) => [10 + i * 2.5, 2.6 + (i % 2) * 0.8, 12.4 - i * 0.6],
  clam: [-14.6, 0.75, 8.6],
  foot: [0.5, 1.4, 12.5], hour: [-17, 12.6, 6],                   // the name of the reef, and what is not known of the last hour
};
export const TALL = {
  surface: 42,
  // a zigzag: ideas, ready and review on the left, refining, building and waiting on the right, each with free water and its name beside it
  centres: { idea: [-7.4, 11, 6], refine: [6.4, 13.8, 4], ready: [-6.9, 18.6, 0], build: [5.6, 20, 3], review: [-6.6, 26.8, 1], waiting: [6.8, 25.5, 2],
    accept: [7, 30.4, -1], done: [1, 9.2, 0], version: [-4.6, 41, -5] },
  room: { idea: 2.2, refine: 2.8, ready: 3.4, build: 4.2, review: 3.2, waiting: 2.2, accept: 2.8 },
  sides: { idea: 'above', refine: 'left', ready: 'right', build: 'left', review: 'right', waiting: 'below', accept: 'above' },
  whale: { size: 1.72, awake: [0.8, 35.8, -4], asleep: [-9.4, 33, -13] },
  first: [-2.4, 6.4, 9],
  needs: (i) => [-5.6 + i * 3.3, 3.4 + (i % 2) * 0.8, 15],
  clam: [6.8, 0.75, 13.6], foot: [0.5, 1.4, 12.5], hour: [0, 22.6, 6], edge: 8.8,   // edge: so far to the right the page reaches
  // the whale is as wide as the page here, so what comes to it rises straight to its belly; the long way down keeps to the edge
  own: { 'waiting>landing': [[6.8, 25.5, 2], [1.4, 29, 3.4], [-1.6, 33.6, 0.5]], 'landing>waiting': [[-1, 33.2, 1], [2.6, 29.6, 5], [7.4, 26, 4]],
    'build>waiting': [[5.6, 20, 3], [9.8, 23.4, 3], [6.8, 25.5, 2]],
    'accept>done': [[7, 30.4, -1], [11.4, 28, 0], [11.2, 17, -3], [7, 10.6, -1], [1, 9.2, 0]] },
};
export const arrangement = (tall) => (tall ? TALL : WIDE);

// ----- the ways: how far the middle of each bends away from the straight line -----
const BENDS = {
  'idea>refine': [-1.6, 0, 1], 'refine>ready': [-1.4, 0.8, 0], 'idea>ready': [3.4, -0.6, 2], 'ready>build': [-0.6, -1.8, 2], 'build>review': [-2.4, 0.8, 1],
  'review>waiting': [1.8, 0.9, 1], 'build>waiting': [0, -2, 1.5], 'review>build': [2.4, -0.4, 2.4], 'build>ready': [0.8, 2.4, -1],
  'waiting>ready': [0, -6, 3], 'accept>ready': [0, 5, -8], 'landing>ready': [0, 7, -8],
};
export const WAYS = [...Object.keys(BENDS), 'waiting>landing', 'landing>accept', 'landing>waiting', 'accept>done', 'done>version'];
const PLAIN = [0, 1.6, 2.4];                                         // how a way bends that nobody expected
/** The points of a way from one station to another. */
export function wayPoints(way, { centres: c, whale, surface, own }) {
  if (own?.[way]) return own[way];
  const [from, to] = way.split('>'), [x, y, z] = whale.awake, s = whale.size;
  if (way === 'waiting>landing') return [c.waiting, [x - s * 5.7, y - s * 1.2, z + 4.5], [x - s * 4.2, y - s * 1.2, z + 3]];
  if (way === 'landing>waiting') return [[x - s * 2.6, y - s * 1.6, z + 4], [x - s * 4, y - s * 2.7, z + 6],
    [c.waiting[0] + 1, c.waiting[1] - 1.4, c.waiting[2] + 1]];
  // up to the light with the whale, and from there it sinks
  if (way === 'landing>accept') return [[x + s, y + s * 0.8, z + 3.5], [x + s * 2, surface - 2.8, 0], [c.accept[0] - s * 0.5, surface - 4.4, 0.5], c.accept];
  if (way === 'accept>done') return [c.accept, [c.accept[0] - 2, c.accept[1] - 2.6, 4.4], [c.accept[0] - 8, c.done[1] - 0.8, 6.4], c.done];
  if (way === 'done>version') return [c.done, [c.done[0] - 1.6, (c.done[1] + surface) / 2, whale.asleep[2] + 4], c.version];
  const end = (key) => (key === 'landing' ? whale.awake : c[key]), a = end(from), b = end(to), bow = BENDS[way] ?? PLAIN;
  const middle = a.map((v, i) => (v + b[i]) / 2 + bow[i]); middle[1] = Math.min(middle[1], surface - 1); return [a, middle, b];
}
/** Work that has to be done again swims back. */
export const isBack = (way) => ['review>build', 'build>ready', 'waiting>ready', 'accept>ready', 'landing>ready', 'landing>waiting'].includes(way);

// ----- the tasks in the eddy of their station -----
const SIZE = { idea: 0.52, refine: 0.62, ready: 0.72, build: 0.92, review: 0.92, waiting: 0.8, landing: 0.66, accept: 0.86 };
const URGENT = { high: 1.18, low: 0.86 };
export const sizeOf = (task) => (SIZE[task.station] ?? 0.7) * (URGENT[task.priority] ?? 1);

/**
 * tasks of one station, boats: Map key → number of agents at it, room: how far the eddy may reach.
 * Answers { spots: Map id → { x, y, z, size }, reach, low, high }, places around the middle of the station: what waits lies inside, close
 * together, so that a pile
 * looks like a pile; what is worked on stands outside, with water around it for its boats.
 */
export function eddy(tasks, boats, room) {
  const list = [...tasks].sort((a, b) => (boats.get(a.key) ?? 0) - (boats.get(b.key) ?? 0) || (a.id < b.id ? -1 : 1)), spots = new Map();
  const crowd = 1 / (1 + Math.max(0, list.length - 10) / 62), area = list.map((t) => { const n = boats.get(t.key) ?? 0; return n ? 3.4 + 2 * Math.min(n, 4)
    : 1.35; });
  const all = area.reduce((a, b) => a + b, 0), step = Math.min(1, room / Math.sqrt(all || 1)); let used = 0, reach = 1.1, low = -0.6, high = 0.6;
  list.forEach((t, i) => {
    const r = list.length === 1 ? 0 : Math.sqrt(used + area[i] / 2) * step, a = i * 2.39996 + hash(list[0].id) * TAU,
      deep = i * Math.SQRT2 % 1; used += area[i];
    const size = sizeOf(t) * Math.max(0.5, crowd);
    const y = Math.sin(a) * r * 0.78; spots.set(t.id, { x: Math.cos(a) * r * 1.12, y, z: (deep - 0.5) * (1.2 + r * 0.9), size });
    reach = Math.max(reach, r + size); low = Math.min(low, y - size * 1.7); high = Math.max(high, y + size);
  });
  return { spots, reach, low, high };
}

// ----- room for each: two eddies can reach into each other, and so can the boats of two tasks -----
/**
 * How far two things of a kind stand apart at least, as a share of the sum of their sizes. A task: its bell is 0.92 of the 1.1 its size counts, so from
 * 0.84 on two bells do not touch; a pearl counts 0.6 of that. An agent: its size is the width of its hull, so from 0.5 on two boats that
 * lie side by side do not touch. Another project counts with all its reef.
 */
export const LEAST = { task: 0.84, agent: 0.5, project: 0.9 };
export const TASK = 1.1, BOAT = 1.24;                                // the size of a thing beside the scale in which it is drawn
export const boatScale = (crowd, tall) => (tall ? 0.86 : 1.08) * (crowd > 9 ? 0.86 : 1);
/** Boat number n of a task, from the task: side 1 is right, -1 left; the second one stands opposite, and from the third on they stack upwards. */
export function berth(n, side, size, tall, sway = 0) {
  const s = side * (n % 2 ? -1 : 1), reach = (1.75 + size) * (tall ? 0.78 : 0.95), row = Math.floor(n / 2),
    w = (s > 0 ? 0 : Math.PI) + s * (0.42 + row * 0.2 + sway);
  return [Math.cos(w) * reach, 0.35 + row * 1.45, Math.sin(w) * reach];
}
/**
 * list: [{ at: [x, y, z], bodies: [[x, y, z, radius], …] }], a task with its boats, each body as seen from `at`. Moves `at` until no body of one lies in a
 * body of another, or `rounds` are over. edge: no body may reach farther to the right than this.
 */
export function roomy(list, edge = Infinity, rounds = 40) {
  const wide = list.map(({ bodies }) => Math.max(...bodies.map(([x, y, z, r]) => Math.hypot(x, y, z) + r)));
  for (let moved = true; moved && rounds--;) {
    moved = false; for (const { at, bodies } of list) for (const [x, , , r] of bodies) at[0] = Math.min(at[0], edge - x - r);
    for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) {
      const p = list[i].at, q = list[j].at, far = wide[i] + wide[j];
      if (Math.abs(p[0] - q[0]) > far || Math.abs(p[1] - q[1]) > far || Math.abs(p[2] - q[2]) > far) continue;
      for (const a of list[i].bodies) for (const b of list[j].bodies) {
        const x = p[0] + a[0] - q[0] - b[0], y = p[1] + a[1] - q[1] - b[1], z = p[2] + a[2] - q[2] - b[2], d = Math.hypot(x, y, z), need = a[3] + b[3];
        if (d >= need) continue; const k = (need * 1.02 - d) / 2 / (d || 1), push = d ? [x * k, y * k, z * k] : [need / 2, 0, 0];
        moved = true; push.forEach((v, c) => { p[c] += v; q[c] -= v; });
      }
    }
  }
}

// ----- the pearls: each keeps its seat for as long as it waits -----
const TIERS = [10, 16, 26, 42, 68, 110, 180, 300, 500, 1e4];
/**
 * ids: what waits there now, before: the last answer, or null after a jump. Answers { seat: Map id → number, room: for how many }: who stays keeps the
 * seat, who comes takes the first free one. The gaps are closed only when most seats are empty and nothing falls any more.
 */
export function seated(ids, before = null, falling = false) {
  const here = new Set(ids), old = before && !(before.room > TIERS[0] && ids.length * 4 < before.room && !falling) ? before : null, seat = new Map();
  if (old) for (const [id, n] of old.seat) if (here.has(id)) seat.set(id, n);
  const taken = new Set(seat.values()); let free = 0;
  for (const id of [...ids].sort()) if (!seat.has(id)) { while (taken.has(free)) free++; taken.add(free); seat.set(id, free); }
  return { seat, room: Math.max(old?.room ?? 0, TIERS.find((n) => n > Math.max(-1, ...seat.values()))) };
}
/** Where the pearls hang: like `eddy`, but a place depends on nothing but its seat. One with a boat stands outside, on its own side. */
export function hanging(tasks, seats, boats, room) {
  const spots = new Map(), step = Math.min(1, room / Math.sqrt(seats.room * 1.35)), crowd = 1 / (1 + Math.max(0, seats.room - 10) / 62);
  let edge = 0, reach = 1.1, low = -0.6, high = 0.6;
  const wide = (n) => Math.sqrt((n + 0.5) * 1.35) * step; for (const t of tasks) if (!boats.get(t.key)) edge = Math.max(edge, wide(seats.seat.get(t.id)));
  for (const t of tasks) {
    const n = seats.seat.get(t.id), r = boats.get(t.key) ? edge + 1.7 : wide(n), a = n * 2.39996 + 2.2, size = sizeOf(t) * Math.max(0.5, crowd);
    const y = Math.sin(a) * r * 0.78; spots.set(t.id, { x: Math.cos(a) * r * 1.12, y, z: (hash(`${t.id}z`) - 0.5) * (1.2 + r * 0.9), size });
    reach = Math.max(reach, r + size); low = Math.min(low, y - size * 1.7); high = Math.max(high, y + size);
  }
  return { spots, reach, low, high };
}
export const RIDER = 0.66;                                           // how big they are
/**
 * The tasks of the landing swim in a row under a whale of this size: place number i of n, along its body (1 = head, -1 = tail) and down in its own measure.
 * Where one row is too short for them all, they swim in two or three.
 */
export function rider(i, n, whale) {
  const long = Math.min(0.7, 0.3 * n), one = 2.04 * LEAST.task * TASK * RIDER / whale, rows = n > 1 ? Math.min(3, Math.ceil(one * (n - 1) / (long * 5))) : 1;
  return { along: 0.18 - (n > 1 ? i / (n - 1) : 0.4) * long, down: 1.5 + (rows > 1 ? (i % rows) * one : (i % 2) * 0.3) };
}

// ----- the floor -----
export const REEF = { radius: 13.5, height: 7.2 };
/** A young project stands on a low mound. */
export const mound = (heads) => (heads < 12 ? 0.22 + 0.78 * heads / 12 : 1);
export const hill = (r) => REEF.height * Math.max(0, 1 - (r / (REEF.radius + 1.5)) ** 1.7);
export function floor(x, z, rise = 1) {
  const r = Math.hypot(x, z), waves = Math.sin(x * 0.31 + 2) * Math.cos(z * 0.27) * 0.55 + Math.sin(x * 0.9) * Math.sin(z * 0.8 + x * 0.3) * 0.22;
  return hill(r) * rise + waves * Math.min(1, r / 14) + Math.max(0, r - 40) * 0.06;
}

// ----- the reef: one coral head for each day of finished work, on a spiral from the foot of the hill (the first day) to its top (the last) -----
const FORMS = ['branch', 'dome', 'fan', 'tubes', 'table', 'branch'];
export const TALLNESS = { branch: 1.32, dome: 0.8, fan: 1.42, tubes: 1.15, table: 0.72 };
const NAMELESS = 40, BUD = 60, BUDS = 5;
const headSize = (count) => 0.95 + 0.165 * Math.sqrt(count);

/**
 * days: finished.days; count: how many tasks are done, which can be more than are listed: those stand in heads without a day.
 * Answers { heads: [{ id, first, count, x, y, z, size, age, form, seed }], total }; behind the heads of today come buds, heads that wait for the
 * work that is finished while one watches: they sprout around the newest one. They are not drawn before their first task.
 */
export function planReef(days, count = 0) {
  const groups = days.map((d) => ({ id: d.id, first: d.from, count: d.count })); let next = groups.reduce((n, g) => n + g.count, 0);
  if (!next || count - next > BUD * BUDS / 2) for (; next < count; next += NAMELESS) groups.push({ id: null, first: next,
    count: Math.min(NAMELESS, count - next) });
  const n = groups.length, sizes = groups.map((g) => headSize(g.count)), area = sizes.reduce((s, v) => s + v * v, 0) || 1, heads = [];
  if (groups.length) next = groups.at(-1).first + groups.at(-1).count;
  let used = 0, angle = 0.6;
  groups.forEach((g, i) => {
    const t = (used + sizes[i] ** 2 / 2) / area, wide = (n < 4 ? i * 2.2 : REEF.radius * Math.sqrt(1 - t)) * (n < 12 ? 0.35 + 0.65 * n / 12 : 1);
    used += sizes[i] ** 2; if (i) angle += Math.min(2.4, (sizes[i] + sizes[i - 1]) * 1.12 / Math.max(0.8, wide));
    heads.push(head(g, sizes[i], angle, wide, n > 1 ? i / (n - 1) : 1, mound(n)));
  });
  for (let k = 0; k < BUDS; k++) {
    const turn = Math.PI / 2 + (k % 2 ? -1 : 1) * Math.ceil(k / 2) * 0.8, near = !n && !k ? 0 : 3.2, last = heads[n - 1] ?? { x: 0, z: 0 };
    const x = last.x + Math.cos(turn) * near, z = last.z + Math.sin(turn) * near, bud = { id: null, first: next + k * BUD, count: BUD };
    heads.push({ ...head(bud, headSize(BUD), Math.atan2(z, x), Math.hypot(x, z), 1, mound(n)), bud: true });
  }
  return { heads, total: next + BUD * BUDS, top: heads[Math.max(0, n - 1)] };
}
function head({ id, first, count }, size, angle, wide, age, rise) {
  const name = id ?? `nameless ${first}`, x = Math.cos(angle) * wide, z = Math.sin(angle) * wide;
  return { id, first, count, x, y: hill(wide) * rise, z, size, age, form: FORMS[Math.floor(hash(`${name} form`) * FORMS.length)],
    seed: Math.floor(hash(name) * 4e9) };
}
/** How far a head is unfolded when `share` of its tasks are done: it opens from its middle. */
export const unfolded = (share) => 0.02 + 0.98 * clamp(share) ** 0.4;

// ----- the other projects: small reefs far out on the same floor -----
export const FAR_SIZE = 0.6, FAR_SEATS = 12;                          // so many stand alone; what is more than that stands together as one group
/**
 * Seat number n of another project, as [x, z]: row behind row, each spread over what the first view sees at that depth. In the front row there are two,
 * clear of the stations in front of them. Number FAR_SEATS is the place of the group.
 */
export function farSeat(n, tall) {
  if (n >= FAR_SEATS) return tall ? [0, -92] : [-7, -58];
  const front = n < 2, many = tall ? 3 : 4, row = front ? 0 : 1 + Math.floor((n - 2) / many), i = (n - 2) % many;
  const share = front ? (tall ? [-0.5, 0.2] : [-0.86, 0.6])[n] : tall ? [0.75, 0, -0.75][i] + (row % 2) * 0.2 : [0.12, 0.8, -0.85, -0.35][i];
  const z = tall ? -36 - 12 * row : -24 - 17 * row; return [share * (tall ? 0.215 * (46 - z) : 0.6 * (49 - z)), z];
}
/** Who has a seat keeps it while others come and go. `before`: the last answer. Answers { seats: Map key → number, rest: the keys without a seat }. */
export function farSeats(keys, before = null) {
  const alone = new Map([...before?.seats ?? []].filter(([key]) => keys.includes(key))), { seat } = seated(keys, { seat: alone, room: 0 }, true);
  const all = [...seat]; return { seats: new Map(all.filter(([, n]) => n < FAR_SEATS)), rest: all.filter(([, n]) => n >= FAR_SEATS).map(([key]) => key) };
}
