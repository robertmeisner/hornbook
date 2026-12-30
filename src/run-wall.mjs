// A run's working wall time (DH-1908): `completedAt - startedAt` less each recorded usage-limit pause. A pause runs
// from its `waitingSince` to the first step started at or after it (Archon resumes a little after `resumeAt`), else to
// `resumeAt`; pauses are clipped to the run and merged where they overlap. A failed-state stop (`pause: null`) is no pause.
// The recorded sleep of the computer (`sleeps`, DH-3102) is left out too, each hour once where it overlaps a pause.
// Null when either timestamp is missing or the span is not positive.
export function activeWallMs(record) {
  const start = Date.parse(record?.startedAt), end = Date.parse(record?.completedAt);
  if (!(end > start)) return null;
  const steps = (Array.isArray(record.stepTimings) ? record.stepTimings : []).map((s) => Date.parse(s?.startedAt)).filter(Number.isFinite);
  const pauses = (Array.isArray(record.quotaStops) ? record.quotaStops : []).flatMap((stop) => {
    const pause = stop?.pause;
    if (!pause || typeof pause !== 'object') return [];
    const from = Date.parse(pause.waitingSince);
    if (!Number.isFinite(from)) return [];
    const resumed = steps.filter((t) => t >= from);
    const to = resumed.length ? Math.min(...resumed) : Date.parse(pause.resumeAt);
    return to > from ? [[from, to]] : [];
  });
  return outside([start, end], [...pauses, ...sleepSpans(record.sleeps)]);
}

// The recorded sleeps as [start, end] pairs, in ms or in the unit `parse` gives.
export const sleepSpans = (sleeps, parse = (at) => { const t = Date.parse(at); return Number.isFinite(t) ? t : null; }) =>
  (Array.isArray(sleeps) ? sleeps : []).map((s) => [parse(s?.start), parse(s?.end)]).filter(([a, b]) => a !== null && b !== null && b > a);

// How much of [from, to] lies outside the spans, each moment once where spans overlap; numbers or BigInts alike.
export function outside([from, to], spans) {
  let left = to - from, reach = from;
  for (const [a, b] of [...spans].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    const start = a > reach ? a : reach, end = b < to ? b : to;
    if (end > start) { left -= end - start; reach = end; }
  }
  return left;
}
