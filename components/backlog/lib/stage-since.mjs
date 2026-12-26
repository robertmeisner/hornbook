// DH-2879: since when a task is in its present stage: the time of the receipt that opened it, from the counted receipts
// (state.mjs, countedReceipts) alone. A pause, a handover, a heartbeat and a release of finished work open no stage. Only
// receipts after the newest return (a scope change, a release of unfinished work, a rejection or a reopening) count.
// Null when no receipt shows the start, so a reader leaves the age out rather than guess one.
const isReturn = (r) => r.type === 'scope-change' || r.type === 'reopen' || (r.type === 'release' && !r.finished) || (r.type === 'owner-decision' && r.outcome === 'reject');
const onCode = (r) => (r.type === 'recheck' || r.type === 'adjudication') && r.subject === 'code';

const newest = (test) => (list) => list.findLast(test);
const OPENED_BY = {
  READY: newest((r) => r.type === 'po-decision' && r.outcome === 'approve'),
  IMPLEMENTING: newest((r) => r.type === 'claim'),
  REVIEW: (list) => list.find((r) => r.type === 'run'),
  VERIFY: newest((r) => r.type === 'review' || onCode(r)),
  ACCEPTANCE: newest((r) => r.type === 'verify' || r.type === 'direct'),
  DONE: newest((r) => r.type === 'owner-decision' && r.outcome === 'accept'),
};

// valid: the counted receipts in ledger order; stage: the derived stage; created: the task's `created_date`, a UTC minute;
// firstWork: the receipt that ended the idea stage by the stage rule itself (state.mjs, deriveTask), if one did.
export function stageSince(valid, stage, created, firstWork) {
  if (stage === 'IDEA') return createdAt(created);
  const at = valid.findLastIndex(isReturn);
  const back = at < 0 ? null : valid[at];
  if (stage === 'REFINING') return (back ?? firstWork)?.at ?? null;
  // A task sent back to REVIEW keeps its runs, so a later run does not open that stage again.
  if (stage === 'REVIEW' && back?.returnTo === stage) return back.at ?? null;
  const opened = OPENED_BY[stage]?.(valid.slice(at + 1));
  if (opened) return opened.at ?? null;
  // The return itself put the task where it is: always at READY and IMPLEMENTING, further on only when it names the stage.
  const byReturn = back && (stage === 'READY' || stage === 'IMPLEMENTING' || back.returnTo === stage);
  return byReturn ? back.at ?? null : null;
}

// `YYYY-MM-DD` or `YYYY-MM-DD HH:MM`, both UTC, as an ISO time; null when it is neither.
function createdAt(created) {
  const m = /^(\d{4}-\d\d-\d\d)(?:[ T](\d\d:\d\d))?/.exec(String(created ?? ''));
  return m ? `${m[1]}T${m[2] ?? '00:00'}:00.000Z` : null;
}

// The pauses since the last resume, oldest first.
export const pausesOf = (valid) => valid.slice(valid.findLastIndex((r) => r.type === 'resume') + 1).filter((r) => r.type === 'checkpoint' && r.condition === 'PAUSED');

// The pause in force: when it began and why; null when the task is not paused. A second pause gives its own reason and
// leaves the start of the first one.
export function pauseOf(valid, paused) {
  if (!paused) return null;
  const pauses = pausesOf(valid);
  return pauses.length ? { at: pauses[0].at ?? null, reason: pauses.at(-1).reason ?? null } : null;
}
