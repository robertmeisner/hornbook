// same-scene.js: is a new state the one before, only a little later? Pure. Then things move on; otherwise the page jumped to another time.
export function sameScene(a, b) {
  if (a.project.key !== b.project.key || a.past !== b.past || Math.abs(a.done.count - b.done.count) > 3 || Math.abs((b.time ?? 0) - (a.time ?? 0)) > 15
    * 60e3) return false;
  const where = new Map(a.tasks.map((t) => [t.id, t.station])); let moved = 0;
  for (const t of b.tasks) if (where.get(t.id) !== t.station) moved++;
  return moved <= 6;
}
