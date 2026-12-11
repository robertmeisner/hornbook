// A run's working wall time (DH-1908): `completedAt - startedAt` less each recorded usage-limit pause. A pause runs
// from its `waitingSince` to the first step started at or after it (Archon resumes a little after `resumeAt`), else to
// `resumeAt`; pauses are clipped to the run and merged where they overlap. A failed-state stop (`pause: null`) is no pause.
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
    const [a, b] = [Math.max(from, start), Math.min(to, end)];
    return b > a ? [[a, b]] : [];
  }).sort((x, y) => x[0] - y[0]);
  let paused = 0, reach = start;
  for (const [a, b] of pauses) {
    if (b > reach) paused += b - Math.max(a, reach);
    reach = Math.max(reach, b);
  }
  return end - start - paused;
}
