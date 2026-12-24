// Which checks a lane gets, short, full or none because a build's are reused (DH-2738), and the first reason, in words a
// coordinator can act on (DH-2615). hb lane prep forecasts it, hb lane check decides it, and hb lane status shows the
// saved decision. The checks themselves are chosen here exactly as src/lane-report-proof.mjs proves them.
import { reportDecision } from './lane-report-proof.mjs';

const short = (sha) => String(sha ?? 'none').slice(0, 12);
// A file name or an error is quoted where it would break the one line.
const inline = (text) => (/[\x00-\x1f\x7f]/.test(text) ? JSON.stringify(text) : text);
const base = (lane, why) => `the starting commit ${short(lane.base)} has no usable full pass: ${why}`;

const REASONS = {
  'no-route': () => 'the active release has no short route',
  'tip-unread': () => 'the integration branch cannot be read',
  'tip-moved': (lane) => `the integration branch is no longer at the lane's start ${short(lane.base)}`,
  broken: () => 'an earlier short pass of this lane no longer holds',
  unproven: () => 'an earlier short check of this lane stopped because its quick pass could not be proven',
  'setup-failed': () => 'an earlier short check of this lane stopped at its setup',
  unreadable: () => "the lane's changes cannot be read",
  'no-change': () => 'the lane changes no file',
  outside: (lane, file) => `${inline(file)} is not a new report`,
  deleted: (lane, file) => `${inline(file)} is deleted, not a new report`,
  edited: (lane, file) => `${inline(file)} is an existing report, not a new one`,
  mode: (lane, file) => `${inline(file)} is executable or not a regular file`,
  nested: (lane, file) => `${inline(file)} is in a subfolder of the reports folder`,
  name: (lane, file) => `${inline(file)} is not named like a report (<name>.md)`,
  unlisted: (lane, file) => `${inline(file)} is neither a listed document nor a new report`,
  'edit-nested': (lane, file) => `${inline(file)} is in a subfolder of a listed folder`,
  'edit-new': (lane, file) => `${inline(file)} is new, not an edit of a listed document`,
  'edit-deleted': (lane, file) => `${inline(file)} is deleted, not an edited document`,
  'edit-mode': (lane, file) => `${inline(file)} is or was executable or not a regular file`,
  'edit-name': (lane, file) => `${inline(file)} is not named like a document (<name>.md)`,
  'agent-file': (lane, file) => `${inline(file)} has a usual name for agent instructions`,
  'agent-folder': (lane, file, folder) => `${inline(file)} is below a folder named ${folder}, a usual place for agent instructions`,
  chain: () => "the lane's commits do not follow from its starting commit",
  'no-lane': (lane) => base(lane, 'no landed lane pushed it (a release activation, for example)'),
  'many-lanes': (lane) => base(lane, 'more than one landed lane is recorded as pushing it'),
  'short-base': (lane, id) => base(lane, `${id} landed it on a short pass itself`),
  release: (lane, id) => base(lane, `${id} checked it under another release`),
  policy: (lane, id) => base(lane, `${id} checked it under another check policy`),
  evidence: (lane, id) => base(lane, `the saved evidence of ${id} is incomplete or no longer matches`),
  error: (lane, message) => `deciding failed: ${inline(String(message))}`,
  proven: (lane, { directory, edits }, id) => `every change is ${[edits && 'an edit of a listed document', directory && `a new report in ${directory}`]
    .filter(Boolean).join(' or ')} and ${id} passed the full checks on the starting commit ${short(lane.base)}`,
};

// The earlier short result of this lane that sends it to the full checks, or null. A failed reader is run again.
function earlier(result) {
  if (!result?.reportBase) return null;
  const records = Array.isArray(result.records) ? result.records : null;
  if (records?.some((c) => c?.exitCode !== 0)) return null;
  // A short check that ended well ends with a report command, so one ending with a quick command was stopped there.
  return [!records ? 'broken' : !records.length ? 'setup-failed' : records.at(-1).timing?.tier === 'quick' ? 'unproven' : 'broken'];
}

// Decides the checks of `candidate`: `report` is the proof the short route runs on, null for the full checks, and
// `selection` the decision to save. `tip` is the integration tip the caller read, null when it could not be read.
export function selectChecks(project, lane, { candidate, release, tiers, tip, closed }) {
  const first = !tiers?.reportOnly ? ['no-route'] : !tip ? ['tip-unread'] : tip !== lane.base ? ['tip-moved'] : earlier(lane.result);
  const { proof, why } = first ? { proof: null, why: first } : reportDecision(project, lane, candidate, release, closed);
  const [code, ...detail] = why;
  return { report: proof, selection: { checks: proof ? 'short' : 'full', reason: REASONS[code](lane, ...detail), head: candidate, release } };
}

// The saved decision for the lane head or the commit its check ran on, open or closed; null when none was saved for it.
export function selectionOf(lane) {
  const s = lane.selection;
  return s && [lane.steps.at(-1)?.merge ?? lane.base, lane.checking?.head, lane.result?.head].includes(s.head) ? s : null;
}

// The decision to save when the lane stands on the passed checks of its one task's reviewed build (DH-2738).
export const reusedSelection = ({ sourceRun, sourceHead }, head, release) => ({
  checks: 'reused', reason: `the passed checks of build ${sourceRun} at ${short(sourceHead)} are used, because the lane holds exactly its reviewed files`, head, release,
});

export const selectionLine = (s) => (s?.checks === 'reused' ? `no check ran: ${s.reason}`
  : `checks to run: ${s ? `${s.checks}, because ${s.reason}` : 'not decided, because no decision was saved for this lane head'}`);

// The line hb lane status adds: none for a lane that holds no task, nor where the stored lines of the last check on the same
// head already hold it and no check runs.
export function selectionLines(lane, running = false) {
  const s = selectionOf(lane), line = selectionLine(s), r = lane.result;
  if (!r && !lane.steps?.length && !lane.contained?.length) return [];
  return !running && s && r?.head === s.head && r.lines?.includes(line) ? [] : [line];
}
