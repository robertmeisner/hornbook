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

// A check's name as its line shows it: the quick and changed tiers are named, as one name can stand in several tiers.
export const checkTitle = (name, tier) => `${{ afterFix: 'changed tier ', quick: 'quick tier ' }[tier] ?? ''}${name}`;

// DH-2690: a running check's commands so far, each with its line. An ended one keeps the line and facts the check gave it;
// the running one has its time so far, beside its time in the newest landing that ran the same check of the same tier
// itself (a `sourceRun` record is a build's run). `closed` answers the closed lanes and is asked for a running one only.
export function checkCommands(commands, closed, now) {
  return commands.map(({ at, line, ...c }) => {
    if (line !== undefined) return { ...c, line };
    const times = closed().filter((l) => l?.outcome === 'landed' && typeof l.closed === 'string').sort((a, b) => (a.closed < b.closed ? 1 : -1))
      .flatMap((l) => l.result?.records ?? []).filter((r) => r.name === c.name && r.timing?.tier === c.tier && !r.sourceRun);
    const elapsedMs = Math.max(0, now - Date.parse(at)), lastMs = times[0]?.durationMs, s = (ms) => `${Math.round(ms / 1000)} s`;
    return { ...c, elapsedMs, ...(lastMs !== undefined && { lastMs }), line: `${checkTitle(c.name, c.tier)}: running for ${s(elapsedMs)}${lastMs === undefined ? '' : `; ${s(lastMs)} in the last landing`}` };
  });
}
