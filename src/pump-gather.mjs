// DH-2970: whether hb pump --land lands the ready tasks now or waits for one that is about to be ready, so they share one
// landing and its check. Pure: the pump gives the facts and the time, and the replay of past days gives its own.
import { landedTasks } from './metrics-landings.mjs';

// How many tasks the pump lands together at most, where neither --lane nor pump.lane says.
export const LANE = 5;

// The steps of a build before its checks and reviews begin, and the fix that sends it back; a loop's step carries its round.
const IMPLEMENTING = /^(provenance|implement(-.*)?|fix)$/;
const past = (step) => typeof step === 'string' && step !== '' && step.split(', ').every((s) => !IMPLEMENTING.test(s.replace(/-r\d+$/, '')));
const ms = (at) => Date.parse(at ?? '') || 0;

// The rows of one task list as the pump's landing reads them: the tasks at VERIFY, as `list --status VERIFY` gives them, and
// every open task. The list follows the tree of tasks, so the ledger's order is set here again.
export function landingTasks(rows) {
  const unfinished = rows.filter((t) => t.stage !== 'DONE' && t.stage !== 'CLOSED' && t.condition !== 'SUPERSEDED');
  const order = (t) => Number(t.ordinal ?? 1e9);
  return { unfinished, verifying: rows.filter((t) => t.stage === 'VERIFY' && !t.children?.length).sort((a, b) => order(a) - order(b) || (a.id < b.id ? -1 : 1)) };
}

// The tasks a run is about to make ready: a build past its implementation, or a code recheck. `may(id)` says whether this
// pump may land the task; a paused task cannot land.
export function closeTasks(runs, unfinished, may) {
  const open = new Set(unfinished.filter((t) => t.condition !== 'PAUSED').map((t) => t.id));
  return [...new Set(runs.filter((r) => r.live && r.status === 'running' && open.has(r.task)
    && ((r.workflow === 'hornbook-task' && past(r.step)) || (r.workflow === 'hornbook-recheck' && r.subject === 'code'))).map((r) => r.task))]
    .filter(may).map((id) => ({ id }));
}

// How long the check of the newest landing that measured one ran, in ms; null when none did. A landing that reused a
// build's checks has no times of its own.
export function lastCheckMs(landings) {
  const measured = landings.filter((l) => l.outcome === 'landed' && landedTasks(l).length && ms(l.result?.timing?.finishedAt) > ms(l.result?.timing?.runningAt) && ms(l.result.timing.runningAt))
    .sort((a, b) => ms(b.closed) - ms(a.closed))[0];
  return measured ? ms(measured.result.timing.finishedAt) - ms(measured.result.timing.runningAt) : null;
}

// The wait before the ready tasks land, as { tasks, for, since, until }, or null to land them now.
// ready: [{ id, at }] with the time each could land; close: [{ id, reviewed? }], with the review time of a task that lacks
// only its yes; unfinished: every open task with its dependencies; landings: the closed landing records; last: whether
// this is the pump's last cycle, which leaves nothing ready behind.
// The start comes from the records, so a pump started again goes on with the same wait.
export function gatherWait({ ready, size, close, unfinished, landings, last, now }) {
  const ids = ready.map((r) => r.id);
  if (last || !ids.length || ids.length >= size || unfinished.some((t) => (t.dependencies ?? []).some((id) => ids.includes(id)))) return null;
  const length = lastCheckMs(landings);
  if (!length) return null;
  const awaited = close.filter((c) => !('reviewed' in c) || now < ms(c.reviewed) + length);
  if (!awaited.length) return null;
  const ended = landings.filter((l) => l.outcome === 'landed' || l.result).map((l) => ms(l.closed));
  const since = Math.max(...ended, Math.min(...ready.map((r) => ms(r.at))));
  const until = Math.min(since + length, Math.max(...awaited.map((c) => ('reviewed' in c ? ms(c.reviewed) + length : Infinity))));
  return now < until ? { tasks: ids, for: awaited.map((c) => c.id), since: new Date(since).toISOString(), until: new Date(until).toISOString() } : null;
}

// The wait as the pump's log and its status lines say it.
export const waitLine = (w) => `landing waits until ${w.until.slice(0, 16).replace('T', ' ')} UTC for ${w.for.join(' ')}: ${w.tasks.join(' ')} ${w.tasks.length === 1 ? 'is' : 'are'} ready`;
