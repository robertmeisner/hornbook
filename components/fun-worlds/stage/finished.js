// finished.js: the work that is done, by day. Pure.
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
