// words.js: how the stage says numbers and days. Pure; the only place that decides on a form.

export const number = (n) => Math.round(n).toLocaleString('en-GB');

const two = (n) => String(n).padStart(2, '0');
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

/** The day of a moment in the time of this computer, as 2026-12-24. */
export function dayOf(at) {
  const d = new Date(at);
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
}
/** "Thursday 24 December"; the days without a record have a name too. */
export function dayName(day) {
  if (!day) return 'Before days were recorded';
  const [year, month, date] = day.split('-').map(Number);
  return `${WEEKDAYS[new Date(year, month - 1, date, 12).getDay()]} ${date} ${MONTHS[month - 1]}`;
}
