// words.js: how the page says numbers, times and days. Pure; the only place that decides on a form.

export const number = (n) => Math.round(n).toLocaleString('en-GB');
export const plural = (n, one, many = `${one}s`) => `${number(n)} ${n === 1 ? one : many}`;
export const clamp = (x, low = 0, high = 1) => Math.min(high, Math.max(low, x));

/** A steady number from 0 to 1 for a text: the same thing always looks the same. */
export function hash(text) {
  let h = 2166136261;
  for (const c of String(text)) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  h = Math.imul(h ^ (h >>> 15), 2246822507);
  return ((h ^ (h >>> 13)) >>> 0) / 4294967296;
}

/** A length of time as a person says it; an unknown one is said to be unknown. */
export function duration(minutes) {
  if (!Number.isFinite(minutes)) return 'an unknown time';
  const m = Math.max(0, Math.round(minutes));
  if (m < 1) return 'less than a minute';
  if (m < 60) return plural(m, 'minute');
  const hours = Math.floor(m / 60), rest = m % 60;
  if (hours >= 48) return plural(Math.round(m / 1440), 'day');
  return rest ? `${plural(hours, 'hour')} ${plural(rest, 'minute')}` : plural(hours, 'hour');
}

const two = (n) => String(n).padStart(2, '0');
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

/** The day of a moment in the time of this computer, as 2026-12-24. */
export function dayOf(at) {
  const d = new Date(at);
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
}
export function clockOf(at) {
  const d = new Date(at);
  return `${two(d.getHours())}:${two(d.getMinutes())}`;
}
/** "Thursday 24 December"; the days without a record have a name too. */
export function dayName(day) {
  if (!day) return 'Before days were recorded';
  const [year, month, date] = day.split('-').map(Number);
  return `${WEEKDAYS[new Date(year, month - 1, date, 12).getDay()]} ${date} ${MONTHS[month - 1]}`;
}
