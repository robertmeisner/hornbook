// calendar.js: the finished work as a city: a street for each week, a tower for each day, a window for each task. Pure: numbers only.
// Work from before the last weeks, and work without a recorded day, stands in the low houses of the old town behind.
const DAY = 864e5,
  PITCH = [3.95, 4.0],
  WEEKS = 8,
  FLOOR = 0.62,
  HIGHEST = 12.4,
  SPARE = 90;
export { FLOOR, PITCH };

const number = (day) => Math.round(Date.parse(`${day}T00:00:00Z`) / DAY);
/** Monday is 0. */
const weekday = (n) => (((n + 3) % 7) + 7) % 7;

/** Windows on the front and on the right side of a house: how many beside each other, how high each storey is. */
function facade(count, wide = false) {
  let [front, side] = wide ? [5, 4] : count <= 12 ? [3, 2] : count <= 40 ? [3, 3] : count <= 84 ? [4, 3] : count <= 130 ? [4, 4] : [5, 4],
    unit = 1;
  const most = wide ? 3.2 : HIGHEST;
  while (Math.ceil(count / (front + side)) * FLOOR * unit > most) {
    // a very big day gets smaller windows, not a tower without end
    unit *= 0.9;
    front = Math.floor((5 * 0.62) / (0.62 * unit));
    side = Math.floor((4 * 0.62) / (0.62 * unit));
  }
  return { front, side, unit };
}

/** The setback of a storey: towers grow slimmer towards the sky. */
const slim = (floor, floors) => (floors > 7 && floor >= Math.floor(floors * 0.62) ? 0.84 : 1);

/**
 * days: finishedWork(…).days; count: how many are finished, listed or not; today: 'YYYY-MM-DD' of the newest state.
 * Answers { houses, parks, places, sides, rows }. A house: { day, from, count, room, x, z, floors, roof, tint, … }, x and z from the corner of the city.
 */
export function calendar(days, count, today) {
  const dated = days.filter((d) => d.day),
    listed = days.reduce((n, d) => n + d.count, 0),
    last = number(today ?? dated.at(-1)?.day ?? '2026-01-01'),
    monday = last - weekday(last),
    first = dated.length ? number(dated[0].day) : last;
  const weeks = Math.min(WEEKS, Math.max(3, Math.floor((monday - (first - weekday(first))) / 7) + 1)),
    begin = monday - (weeks - 1) * 7;
  const houses = [],
    free = new Set(Array.from({ length: weeks * 7 }, (_, i) => i)),
    old = [];
  for (const d of days) {
    if (!d.day || number(d.day) < begin) {
      old.push(d);
      continue;
    }
    const n = number(d.day),
      row = (monday - (n - weekday(n))) / 7,
      column = weekday(n);
    free.delete(row * 7 + column);
    houses.push({ day: d.id, from: d.from, count: d.count, column, row, roof: column, tint: row, now: n === last });
  }
  // today's tower is there before its first window, with room for what is still to come
  let current = houses.find((h) => h.now);
  if (!current) {
    const column = weekday(last);
    free.delete(column);
    current = { day: null, from: listed, count: 0, column, row: 0, roof: column, tint: 0, now: true };
    houses.push(current);
  }
  if (listed) current.count += count - listed;
  current.room = current.count + SPARE;
  // the old town: up to fourteen houses, each with the days that belong together
  const before = (listed ? 0 : count) + old.reduce((n, d) => n + d.count, 0),
    many = Math.min(14, Math.ceil(before / 17));
  for (let i = 0; i < many; i++) {
    const from = Math.round((before * i) / many),
      to = Math.round((before * (i + 1)) / many);
    houses.push({ day: null, from, count: to - from, column: i % 7, row: weeks + Math.floor(i / 7), roof: 7, tint: 7, old: true });
  }
  if (!listed) current.from = before;
  const total = Math.max(...houses.map((h) => h.from + (h.room ?? h.count))),
    places = new Float32Array(total * 3).fill(NaN),
    sides = new Float32Array(total);
  for (const h of houses) build(h, places, sides);
  return {
    houses,
    current,
    parks: [...free].map((i) => ({ x: (i % 7) * PITCH[0], z: -Math.floor(i / 7) * PITCH[1] })),
    places,
    sides,
    rows: weeks + Math.ceil(many / 7),
    total,
  };
}

function build(h, places, sides) {
  h.room ??= h.count;
  Object.assign(h, facade(h.now ? Math.max(24, h.room - SPARE * 0.7) : h.count, h.old));
  h.x = h.column * PITCH[0];
  h.z = -h.row * PITCH[1];
  h.high = FLOOR * h.unit;
  h.step = 0.62 * h.unit;
  const each = h.front + h.side;
  h.wide = h.front * h.step + 0.3;
  h.deep = h.side * h.step + 0.3;
  h.each = each;
  h.floors = Math.ceil(h.room / each);
  h.done = Math.ceil(h.count / each);
  h.slim = (f) => (h.old ? 1 : slim(f, h.now ? h.done : h.floors));
  for (let i = 0; i < h.room; i++) {
    const floor = Math.floor(i / each),
      k = i % each,
      s = h.slim(floor),
      y = (floor + 0.55) * h.high + 0.35,
      front = k < h.front,
      n = h.from + i;
    const across = front ? (k - (h.front - 1) / 2) * h.step * s : -(k - h.front - (h.side - 1) / 2) * h.step * s;
    places[n * 3] = h.x + (front ? across : (h.wide / 2) * s + 0.02);
    places[n * 3 + 1] = y;
    places[n * 3 + 2] = h.z + (front ? (h.deep / 2) * s + 0.02 : across);
    sides[n] = front ? 0 : 1;
  }
}

/** The place of the window of finished task number n, or null when it has none. */
export function windowAt({ places }, n, out) {
  const i = (n - 1) * 3;
  if (Number.isNaN(places[i]) || places[i] === undefined) return null;
  out.x = places[i];
  out.y = places[i + 1];
  out.z = places[i + 2];
  return out;
}
/** The house in which finished task number n has its window. */
export const houseOf = ({ houses }, n) => houses.find((h) => n > h.from && n <= h.from + h.room) ?? null;

/** How full the moon is on a day: 0 new, 0.5 full, 1 new again. */
export const moonAge = (time) => {
  const k = ((time - Date.UTC(2000, 0, 6, 18, 14)) / DAY / 29.530588) % 1;
  return k < 0 ? k + 1 : k;
};
export function moonName(age) {
  const names = ['New moon', 'Waxing crescent', 'First quarter', 'Waxing moon', 'Full moon', 'Waning moon', 'Last quarter', 'Waning crescent'];
  return names[Math.round(age * 8) % 8];
}
