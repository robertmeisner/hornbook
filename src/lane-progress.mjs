// Only the current attempt or its result supplies boundaries. A dead owner supplies no end time.
export function checkProgress(checks, record, now) {
  if (!record) return null;
  const live = checks === 'checking', stopped = checks === 'interrupted';
  const unknown = { phase: live ? 'unknown' : checks, setupMs: null, queueMs: null, executionMs: null };
  const t = record.timing;
  if (!t || ((live || stopped) && t.setupAt !== record.at)) return unknown;
  const stamp = value => {
    const ms = typeof value === 'string' ? Date.parse(value) : NaN;
    return Number.isFinite(ms) && new Date(ms).toISOString() === value ? ms : NaN;
  };
  const setup = stamp(t.setupAt), queue = stamp(t.queuedAt), run = stamp(t.runningAt);
  const end = live || stopped ? now : stamp(t.finishedAt ?? record.at);
  if (!(setup <= end) || (t.queuedAt !== undefined && !(setup <= queue && queue <= end))
    || (t.runningAt !== undefined && !(queue <= run && run <= end))) return unknown;
  const phase = !live ? checks : Number.isFinite(run) ? 'running' : Number.isFinite(queue) ? 'queued' : 'setup';
  return {
    phase,
    setupMs: Number.isFinite(queue) ? queue - setup : stopped ? null : end - setup,
    queueMs: Number.isFinite(run) ? run - queue : !stopped && Number.isFinite(queue) ? end - queue : null,
    executionMs: !stopped && Number.isFinite(run) ? end - run : null,
    ...(live && { since: t.runningAt ?? t.queuedAt ?? t.setupAt }),
  };
}

export const phaseTimes = p => [['Setup', p.setupMs], ['Queue', p.queueMs], ['Execution', p.executionMs]].filter(([, ms]) => ms !== null);
