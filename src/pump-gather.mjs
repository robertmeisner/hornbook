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
  // An early landing (DH-2999) that was dropped after its check starts no wait again.
  const ended = landings.filter((l) => l.outcome === 'landed' || (l.result && !l.beforeYes)).map((l) => ms(l.closed));
  const since = Math.max(...ended, Math.min(...ready.map((r) => ms(r.at))));
  const until = Math.min(since + length, Math.max(...awaited.map((c) => ('reviewed' in c ? ms(c.reviewed) + length : Infinity))));
  return now < until ? { tasks: ids, for: awaited.map((c) => c.id), since: new Date(since).toISOString(), until: new Date(until).toISOString() } : null;
}

// The wait as the pump's log and its status lines say it.
export const waitLine = (w) => `landing waits until ${w.until.slice(0, 16).replace('T', ' ')} UTC for ${w.for.join(' ')}: ${w.tasks.join(' ')} ${w.tasks.length === 1 ? 'is' : 'are'} ready`;

// ---- DH-2999: a landing prepared and checked before the coordinator's yes, under pump.landAfterYes -------------------

// The command that gives the yes to these task rows, one for each coordinator: a yes is refused whole when one named task has
// another. A row without a coordinator leaves the name to the reader.
export const yesCommand = (rows) => [...Map.groupBy(rows, (r) => r.coordinator ?? '<coordinator>')]
  .map(([who, own]) => `hb task land-yes ${own.map((r) => `${r.id}@${r.reviewedHead}`).join(' ')} --as ${who}`).join('; ');
// What stands after the command when it names more than one task; hb deliver leaves it out of the command it prints.
export const YES_TOGETHER = ' (give all of them at once, because a yes for only some can end this landing and repeat its check)';
export const yesMissing = (rows) => `only the yes is missing for ${rows.map((r) => r.id).join(' ')}: ${yesCommand(rows)}${rows.length > 1 ? YES_TOGETHER : ''}`;

// The tasks an early landing holds, [{ task, reviewedHead }], against the rows of the tasks at VERIFY: `gone` says why the
// landing cannot go on as it is, else null; `missing` holds the rows without a yes to exactly the commit it checks.
export function earlyTasks(steps, verifying) {
  const missing = [];
  for (const { task, reviewedHead } of steps) {
    const row = verifying.find((r) => r.id === task);
    const gone = !row ? `${task} is no longer at VERIFY` : row.condition === 'PAUSED' ? `${task} is paused` : row.reviewedHead !== reviewedHead ? `${task} has a new reviewed commit` : null;
    if (gone) return { gone, missing: [] };
    if (row.landYes?.commit !== reviewedHead) missing.push(row);
  }
  return { gone: steps.length ? null : 'it holds no task', missing };
}

// DH-3193: why an ordinary landing of the pump, [{ task, reviewedHead }], can no longer land, as [{ why, seen? }]: a task of it left
// VERIFY, has another reviewed commit or lost its yes (DH-3170). A paused one is no reason, and neither is a commit that one side
// does not record. `seen` names a pair of commits: the same pair again means a task list older than the landing.
export const landingOver = (steps, verifying) => steps.flatMap(({ task, reviewedHead }) => {
  const row = verifying.find((r) => r.id === task);
  if (!row) return [{ why: `${task} is no longer at VERIFY` }];
  if (!reviewedHead || !row.reviewedHead) return [];
  if (row.reviewedHead !== reviewedHead) return [{ why: `${task} has a new reviewed commit`, seen: `${task} ${reviewedHead} ${row.reviewedHead}` }];
  return takenBack(row) ? [{ why: `the yes was taken back for ${task} (${row.landYesTakenBack.reason})` }] : [];
});
// Whether the yes to the reviewed commit of this task row was taken back.
export const takenBack = (row) => !!row.reviewedHead && row.landYesTakenBack?.commit === row.reviewedHead;

// What the pump does about its early landing now: `start` one, or none; with one open, `land` it, `drop` it (why) or `keep`
// it (missing: the rows that still lack a yes). ready and wait: the agreed tasks and their short wait (gatherWait); unread:
// the reviewed tasks that lack only their yes; last: the pump's last cycle. Whether the check still counts is asked elsewhere.
export function earlyStep({ early, verifying, ready, wait, unread, last }) {
  if (!early) return { do: !ready.length && unread.length && !last ? 'start' : 'none' };
  const { gone, missing } = earlyTasks(early, verifying);
  if (gone) return { do: 'drop', why: gone };
  if (!missing.length) return { do: 'land' };
  const lacking = `${missing.map((r) => r.id).join(' ')} still ${missing.length === 1 ? 'lacks its' : 'lack their'} yes`;
  if (last) return { do: 'drop', why: `${lacking} on this pump's last cycle` };
  if (ready.length && !wait) return { do: 'drop', why: `${ready.map((r) => r.id).join(' ')} can land now and ${lacking}` };
  return { do: 'keep', missing };
}

// Why the running check of an early landing is ended, also one that a killed pump left (DH-3013): { drop, why }, with `drop` where
// the landing goes too and without it where the check starts again; null while it goes on. `moved`: its integration branch did.
export function stopReason({ step, moved, otherRelease }) {
  if (step.do === 'drop') return { drop: true, why: step.why };
  return moved ? { drop: false, why: 'the integration branch moved' } : otherRelease ? { drop: false, why: "hb's active release changed" } : null;
}

// The reviewed tasks a new early landing may hold, in the order given: those that lack only their yes, without the tasks an
// earlier one says to leave out. Until origin's branch or a reviewed commit of it changes, one that a person dropped is not
// prepared again, and a task whose merge needs an independent recheck stays out; `apart` are those of this very landing.
export function unreadTasks({ awaitingYes, verifying, landings, movedFrom, apart }) {
  const heads = new Map(verifying.map((r) => [r.id, r.reviewedHead])), out = new Set(apart);
  const same = (s) => heads.get(s.task) === s.reviewedHead;
  for (const l of landings) {
    if (!l.beforeYes || l.outcome !== 'dropped') continue;
    const held = [...(l.steps ?? []), ...(l.contained ?? [])];
    const left = l.droppedBy ? held.filter((s) => s.samePatch === false && same(s)) : held.every(same) ? [...held, ...(l.conflicts ?? [])] : [];
    if (left.length && !movedFrom(l.base, l.integration)) for (const s of left) out.add(s.task);
  }
  return awaitingYes.map((t) => t.id).filter((id) => !out.has(id));
}
