// DH-1749: the Tasks page's Find. The tasks whose id or title holds every word of `text`, in any case: an exact id
// returns that task alone; otherwise the tasks whose id holds the whole text come first, then the title matches, each in
// input order. The caller caps the list it shows and counts the rest from the length.
export function findTasks(tasks, text) {
  const words = String(text ?? '').toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  const whole = words.join(' ');
  const id = (t) => String(t.id ?? '').toLowerCase();
  const exact = tasks.find((t) => id(t) === whole);
  if (exact) return [exact];
  const matched = tasks.filter((t) => { const hay = `${id(t)} ${String(t.title ?? '').toLowerCase()}`; return words.every((w) => hay.includes(w)); });
  const byId = matched.filter((t) => id(t).includes(whole));
  return [...byId, ...matched.filter((t) => !byId.includes(t))];
}
