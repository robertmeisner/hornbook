// finished.js: the work that is done, by day, and the search in it.
import { dayName, dayOf } from './words.js';

/** The finished tasks in the order in which they were done. Those without a recorded day come first and share a "day" without a date. */
export function finishedWork(source) {
  const list = [], byKey = new Map(), days = [];
  const add = (t) => {
    if (byKey.has(t.id)) return null;
    const item = { key: t.id, id: `task:${t.id}`, title: t.title ?? '', priority: t.priority ?? null, at: t.at ?? null, time: t.at ? Date.parse(t.at)
      : null,
      day: t.at ? dayOf(t.at) : null, n: list.length + 1 };
    if (days.at(-1)?.day !== item.day || !days.length) {
      days.push({ id: `day:${item.day ?? ''}`, day: item.day, name: dayName(item.day), from: list.length, count: 0, items: [] });
    }
    const day = days.at(-1);
    day.items.push(item); day.count++;
    list.push(item); byKey.set(item.key, item);
    return item;
  };
  for (const t of [...source].sort((a, b) => (a.at ?? '') < (b.at ?? '') ? -1 : (a.at ?? '') > (b.at ?? '') ? 1 : 0)) add(t);
  /** How many were done at a moment: the list is in order, so this is also where to cut it. */
  const countAt = (time) => {
    let low = 0, high = list.length;
    while (low < high) { const mid = (low + high) >> 1; if ((list[mid].time ?? -Infinity) <= time) low = mid + 1; else high = mid; }
    return low;
  };
  return { list, days, get: (key) => byKey.get(key), countAt, add };
}

const plain = (text) => text.toLowerCase();
/**
 * Tasks by number or by words, all of which must be there. "2874" and "DH-2874" find the one task first; the newest come before the older.
 * Gives [{ id, key, title, at, station }] with station 'done' for a finished one.
 */
export function search(text, { finished, tasks = [] }) {
  const words = plain(text).split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  const exact = (key) => words.length === 1 && (plain(key) === words[0] || plain(key).endsWith(`-${words[0]}`));
  const hits = [], take = (key, title, at, station) => {
    const where = plain(`${key} ${title ?? ''}`);
    if (words.every((w) => where.includes(w))) hits.push({ id: `task:${key}`, key, title: title ?? '', at, station, exact: exact(key) });
  };
  for (const t of tasks) take(t.key, t.title, null, t.station);
  for (let i = finished.list.length - 1; i >= 0; i--) take(finished.list[i].key, finished.list[i].title, finished.list[i].at, 'done');
  return hits.sort((a, b) => b.exact - a.exact);
}
