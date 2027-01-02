// hb brief: the current state of a project and the next steps, read only, for a session taking over the work.
// The backlog part comes from the release's own task script; this module adds release, Archon, git and cost facts.
import { runStep } from './run-step.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { activeRelease, archonBin, archonEnv, checksNotApplicable, ownerGone, goneNext, runHomeFor } from './archon.mjs';
import { placeText } from './run-wait.mjs';
import { todaySpend } from './run-costs.mjs';
import { neverStarted, NEVER_STARTED_MS, taskOf } from './run-cancel.mjs';
import { workflowSteps } from './run-effort.mjs';
import { operatorStopResult, operatorStops } from './run-stops.mjs';
import { journalLines, recordLockHolder, settledRunLine } from './verdict-recording.mjs';
import { decisionItems, decisionWaitOf, runArtifacts, runArtifactsOf } from './run-verify.mjs';
import { mergedListings, mergeListings, startRunsListing } from './run-listings.mjs';
import { waitOf } from '../components/backlog/lib/heavy-checks.mjs';
import { comparisonLine, releaseComparison, routeOf } from './release-target.mjs';
import { setupStep } from './setup-saved.mjs';
import { fetchLedger } from '../components/backlog/lib/ledger.mjs';
import { noAnswer } from '../components/backlog/lib/ref-lock.mjs';
import { originRoute } from '../components/backlog/lib/remotes.mjs';
import { noHarnessProject, NO_HARNESS_LINE, NO_HARNESS_TEXT } from '../components/backlog/lib/no-harness.mjs';
import { readActive, releasePath, verify } from './project.mjs';
import { parseNodes } from './models.mjs';
import { manifestName, manifestPath, showState, statePath, workflowFile, currentWorkflow } from './names.mjs';
import { exists, git, readJson, run, writeJsonAtomic } from './util.mjs';
import { STOP_CAUSES } from './runs.mjs';
import { withMergeRefusal } from './merge-refusal.mjs';
import { startEnv } from './identity.mjs';
import { laneState, laneWaiting } from './lane.mjs';
import { uiStateText } from './dashboard-status.mjs';
import { spendLine } from './limits.mjs';
import { commonDir } from '../components/backlog/lib/cache.mjs';
import { DEFAULT, NAMES, RECORDING, unsettledLines } from '../components/backlog/lib/next-step.mjs';
import { launchFacts } from './launch-admission.mjs';
import { launchStop } from './quota-admission.mjs';
import { pacingOf, quotaLine, quotaRecovery, quotaWarnings, readQuota } from './quota.mjs';
import { parseQuestions } from '../components/backlog/lib/goals.mjs';
import { profileLines, profileStatus } from './profile-status.mjs';
import { REGISTER_FIX } from './task-launch.mjs';
import { taskReads } from './task-reads.mjs';
import { parkSuffix, readParks } from './run-park.mjs';
import { appWorktrees, recentFirst, updateCommand } from './app-worktrees.mjs';
import { flowLines, flowPart, HISTORY } from './flow-pace.mjs';
import { LAND_NOW, landPump, movesLines, nextMoves, pluginRefusal, privatePump, privatePumpLine, pumpFirst, pumpUp } from './brief-moves.mjs';
import { economyStartWords } from './pump-economy.mjs';
import { waitLine, yesCommand } from './pump-gather.mjs';
import { overheadLine } from './landing-overhead.mjs';
import { primaryOf } from './changes.mjs';
import { loweredClause } from './pump-priority.mjs';
import { issuesLines, issuesPart } from './brief-issues.mjs';
import { coverageLines, coveragePart } from './test-coverage.mjs';
import { agentSession, liveSessionLines, liveSessions } from './session.mjs';
import { RETRO, retroOverdue, waitingLines, waitingReports } from './retro-due.mjs';
import { pumpQueue, pumpRequests } from './pump-requests.mjs';
export { noHarnessProject, NO_HARNESS_LINE, NO_HARNESS_TEXT };

const firstLine = (message) => String(message ?? 'unknown error').split('\n')[0];

// The backlog script's error: the first line of its error output that is no notice it prints while it works, or ''.
const NOTICE = /^(?:note: |hb: removed |task: still reading )/;
export const errorLine = (stderr) => String(stderr ?? '').split(/\r?\n/).find((line) => line.trim() && !NOTICE.test(line)) ?? '';

// One part never hides the rest: a part that cannot be read says why.
const part = (read) => {
  try { return read(); } catch (e) { return { unavailable: firstLine(e.message) }; }
};

// --- backlog ---

function backlogScript(project) {
  const script = statePath(project, 'bin/task.mjs');
  if (!exists(script)) throw new Error('no backlog in this project');
  return script;
}

// What hb start says too when the project's release is older than the start screen (its task script prints usage).
export const NO_START = 'the active release has no start screen; build and activate a release with this builder (hb upgrade --bump patch)';

// One read's answer: its JSON, or why it has none.
function taskAnswer(args, res) {
  const usage = res.status !== 0 && String(res.stdout).startsWith('usage: task.mjs');
  if (usage && args[0] === 'start') throw new Error(NO_START);
  if (usage && (args[0] === 'goals' || args[0] === 'optimise')) return null; // a task script older than goal questions or the log
  if (res.status !== 0) throw new Error(errorLine(res.stderr) || `the backlog script exited ${res.status}`);
  try { return JSON.parse(res.stdout); } catch { throw new Error('the backlog script printed no JSON'); }
}

function taskJson(project, args, env) {
  return taskAnswer(args, run(process.execPath, [backlogScript(project), ...args], { cwd: project, allowFail: true, ...(env && { env }), ...startEnv(env) }));
}

// The task-script reads of one brief, made together in one process when the first is needed (DH-1369): a reader that
// answers each as taskJson does. A read not in the list is its own process.
function batchReader(project, reads, env, batchOnly = []) {
  const together = [...reads, ...batchOnly];
  let results = null;
  return (args) => {
    const i = together.findIndex((r) => r.join('\0') === args.join('\0'));
    if (i < 0) return taskJson(project, args, env);
    backlogScript(project);
    results ??= taskReads(project, reads, { env, batchOnly });
    return results[i] ? taskAnswer(args, results[i]) : null;
  };
}

const briefRead = (fetch, now) => ['brief', '--json', '--now', now, ...(fetch ? [] : ['--no-fetch'])];
const LIST = ['list', '--json', '--no-fetch'];
const LIST_ALL = ['list', '--all', '--json', '--no-fetch'];

// The backlog part, exactly as the task script prints it.
export function backlogOf(project, { fetch, now, read = (args) => taskJson(project, args) }) {
  const data = read(briefRead(fetch, now));
  if (!data || typeof data !== 'object') throw new Error('the backlog script printed no brief');
  return data;
}

// Every task's row, read once: the stages for the snapshot (the counts of the backlog part cannot tell which task
// moved) and the goal-fit count.
const tasksOf = (read) => read(LIST).tasks ?? [];

// The project's pump settings as the pump reads them: from the primary checkout, where it runs, whatever a linked worktree's
// own manifest says (DH-3136). A manifest that cannot be read gives { unavailable }.
const pumpSettingsOf = (project) => part(() => readJson(manifestPath(primaryOf(project) ?? project), null)?.pump);
// The open lane of one checkout for pumpFirst, or null; its next step, as hb lane status prints it, is read only when asked for.
const openLane = (dir, next) => part(() => {
  const { lane, steps, contained, preparedBy } = laneState(dir);
  return lane ? { id: lane, tasks: [...steps, ...contained].map((s) => s.task), byPump: preparedBy === 'pump', next: () => next(dir) } : null;
});
// What pumpFirst rests on beside the pump's state, read alike for hb brief and hb start (DH-3147). An unreadable
// pump.landAfterYes is null, since the pump then lands nothing. The pump lands from the main checkout and sees only the
// lane there. Its requests are unfiltered: one the brief shows elsewhere holds its task as well. `verifying` gives the rows of
// the tasks at VERIFY, read only where a yes that was taken back changes the line; unread, none has lost one.
export function pumpFacts(project, { settings = pumpSettingsOf(project), verifying = () => part(() => taskJson(project, ['list', '--status', 'VERIFY', '--json', '--no-fetch'])).tasks ?? [], next = (dir) => laneWaiting(dir, []).lane?.next } = {}) {
  const main = primaryOf(project) ?? project;
  return { yes: settings?.unavailable ? null : settings?.landAfterYes, size: settings?.lane, manifest: manifestName(main),
    requests: pumpRequests(project), verifying, lanes: { own: openLane(project, next), main: openLane(main, next) } };
}

// The tasks that wait for their coordinator's yes before the pump may land them (pump.landAfterYes, DH-2970).
const landYesOf = (setting, tasks) => (setting === true && Array.isArray(tasks) ? tasks : [])
  .filter((t) => t.stage === 'VERIFY' && t.condition !== 'PAUSED' && t.reviewedHead && t.landYes === null)
  .map((t) => ({ id: t.id, title: t.title, commit: t.reviewedHead, coordinator: t.coordinator ?? null }));

// One command for each coordinator, as a yes is refused whole when one named task has another.
function landYesRows(waiting) {
  return [...Map.groupBy(waiting, (t) => t.coordinator).values()].flatMap((tasks) => [...tasks.map((t) => `  ${t.id} ${t.title}`),
    `    once you have read ${tasks.length > 1 ? 'them' : 'it'}: ${yesCommand(tasks.map((t) => ({ ...t, reviewedHead: t.commit })))}`]);
}

// The ids of DONE and CLOSED tasks, from list --all (a plain list leaves CLOSED out).
const finishedIds = (taskRead) => new Set((taskRead(LIST_ALL).tasks ?? [])
  .filter((t) => t.stage === 'DONE' || t.stage === 'CLOSED').map((t) => t.id));

// The same, or null when the read fails.
const finishedTasks = (taskRead) => {
  const read = part(() => finishedIds(taskRead));
  return read.unavailable ? null : read;
};

// What hb watch reads of the backlog, in one read. It throws when either part fails: without the finished tasks every old
// run would look new and wake the coordinator.
export function watchBacklog(project, { fetch, now }) {
  const read = batchReader(project, [briefRead(fetch, now), LIST_ALL]);
  return { backlog: backlogOf(project, { fetch, now, read }), finished: finishedIds(read) };
}

// --- release ---

function releaseOf(project, route = originRoute) {
  const id = readActive(project).release;
  if (!id) throw new Error('no active harness in this project');
  let drift;
  try { drift = verify(project).length; } catch (e) { drift = { unavailable: firstLine(e.message) }; }
  return { ...releaseComparison(project, id, route), setup: setupStep(project, route), drift, bases: part(() => basesOf(project, id)) };
}

// The git bases the active release was built on, from the bases.json the build writes from the lock whenever it pins one:
// an installed release folder without the file pins none, and a release not installed here cannot say.
function basesOf(project, id) {
  const dir = releasePath(project, id);
  if (!exists(dir)) throw new Error(`release ${id} is not installed here; run hb apply`);
  let text;
  try { text = fs.readFileSync(path.join(dir, 'bases.json'), 'utf8'); }
  catch (e) { if (e.code === 'ENOENT') return []; throw e; }
  const bases = JSON.parse(text);
  if (!bases || typeof bases !== 'object' || Array.isArray(bases)) throw new Error('bases.json is not an object');
  return Object.entries(bases).map(([ref, pin]) => ({ id: ref, version: pin?.version ?? 'unknown' }));
}

function implementGuidance(project) {
  const id = readActive(project).release;
  if (!id) throw new Error('no active release');
  const dir = releasePath(project, id);
  const release = readJson(path.join(dir, 'release.json'));
  const file = workflowFile(dir, 'hornbook-task');
  const name = path.basename(file, '.yaml');
  const workflow = fs.readFileSync(file, 'utf8');
  const parsed = parseNodes(workflow);
  const node = parsed.nodes.find((n) => n.id === 'implement');
  if (!node) throw new Error('implement node missing');
  const scalar = (line) => {
    if (line === undefined) return undefined;
    const match = line.match(/:\s*(?:"([A-Za-z0-9._-]+)"|'([A-Za-z0-9._-]+)'|([A-Za-z0-9._-]+))\s*(?:#.*)?$/);
    if (!match) throw new Error('implement configuration unreadable');
    return match[1] ?? match[2] ?? match[3];
  };
  const rootValue = (key) => scalar(parsed.lines.find((line) => line.startsWith(`${key}:`)));
  const ownValue = (key) => {
    const entry = node.keys.find((k) => k.name === key && !k.claudeOnly);
    return scalar(entry && parsed.lines[entry.line]);
  };
  const mapped = release.archon?.models?.[name]?.implement;
  const pick = Object.fromEntries(['provider', 'model', 'effort'].map((key) => [key, mapped ? mapped[key] : ownValue(key) ?? rootValue(key)]));
  if (Object.values(pick).some((v) => typeof v !== 'string' || !v || v.includes('{{'))) throw new Error('implement configuration unreadable');
  const reference = readJson(path.join(dir, 'model-guidance.json'));
  if (!Array.isArray(reference.entries)) throw new Error('guidance reference unreadable');
  const guidance = reference.entries.find((e) => e.step === `${name}.implement` && ['provider', 'model', 'effort'].every((k) => e[k] === pick[k]));
  return guidance ? { configuration: pick, guidance } : { configuration: pick, unavailable: 'no guidance for this configuration' };
}

// --- Archon runs ---

export function runList(client) {
  return runRows(client.runs());
}

function runRows(raw) {
  // An older home hb could not decide about: the reason names the home and what to do (DH-2584).
  if (raw?.refused) throw new Error(raw.refused);
  // Archon answers for another scope when the folder is not one of its projects; the brief names the fix once.
  if (raw && raw.scopeFallback === true) throw Object.assign(new Error("Archon's run list fell back to another scope"), { unregistered: true });
  const rows = Array.isArray(raw) ? raw : raw?.runs;
  if (!Array.isArray(rows)) throw new Error("Archon's run list is unreadable");
  return rows;
}

export function elapsed(start, now) {
  const [a, b] = [Date.parse(start), Date.parse(now)];
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  const m = Math.floor((Math.max(0, b - a) + 30000) / 60000);
  return m < 60 ? `${m}m` : `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m`;
}

// A hornbook-task run paused at its decision wait: every coordinator item and the next command. The check records the
// paused run's artifacts, which `hb task interpret` reads before the coordinator answers the wait; the brief writes
// nothing itself, so a coordinator who saw the pause here runs that check first.
function decisionOf(r, client) {
  if (currentWorkflow(r.workflow_name) !== 'hornbook-task' || r.status !== 'paused') return {};
  let detail = r;
  if (client?.get) { try { detail = { ...r, ...client.get(r.id) }; } catch { /* the row alone */ } }
  const wait = decisionWaitOf(detail);
  if (!wait) return {};
  const artifacts = runArtifactsOf(detail, r.id);
  return { decision: true, items: artifacts ? decisionItems(artifacts) : [], next: `hb run --check ${r.id} --as <you>`, since: wait.waitingSince ?? null };
}

// A paused run of a DONE or CLOSED task (`finished`, null when unread) owes no decision, and a pending run that never
// started (DH-1707) will not run: each is stale and is retired. A running run whose process is gone is stale too, and
// hb run --resume goes on with a build (DH-2801) and hb run --wait saves its commits (DH-1969), unless a live process holds its record lock (`recording(runId)`, DH-2257):
// then hb is recording it and no command is owed. A failed read of the lock keeps the stale line. `why` says which.
const retireNext = (r) => `hb run --retire ${r.id} --as <you> --reason "<why>"`;
const holderOf = (recording, id) => { try { return recording?.(id) ?? null; } catch { return null; } };
const GONE = 'its process is gone';
const goneOf = (r, recording) => {
  const holder = holderOf(recording, r.id);
  return holder ? { recording: holder } : { stale: true, why: GONE, next: goneNext(r.id, r.workflow_name) };
};
const staleRunOf = (r, finished, now, recording) => (r.status === 'running' && ownerGone(r)
  ? goneOf(r, recording)
  : r.status === 'paused' && finished?.has(taskOf(r))
  ? { stale: true, why: 'its task is DONE or CLOSED', next: retireNext(r) }
  : neverStarted(r, now ?? Date.now())
    ? { stale: true, why: `pending with no owner and no step for over ${NEVER_STARTED_MS / 60000} minutes, so it never started`, next: retireNext(r) }
    : null);

export const activeRow = (r, now, client, finished = null, recording = null) => ({
  id: String(r.id).slice(0, 8), workflow: r.workflow_name ?? null, task: taskOf(r), status: r.status,
  currentStep: runStep(r), elapsed: elapsed(r.started_at, now),
  ...(staleRunOf(r, finished, now, recording) ?? decisionOf(r, client)),
});

// The place a check of a running run waits for, only while it waits, so any other row reads as before.
const waitsOf = (r) => {
  const waits = r.status === 'running' ? waitOf(r.id) : null;
  return waits && { waits };
};

const runMapOf = (listing) => Object.fromEntries(listing.map((r) => [r.id, {
  status: r.status, startedAt: r.started_at ?? null, completedAt: r.completed_at ?? null,
}]));

// The runs.jsonl entries that settle their run: a verdict, and not a paused one, with a time, or a complete
// retirement. Map run -> the last such line, as settledRunLine reads it.
function checkedRuns(project) {
  const file = statePath(project, 'runs.jsonl');
  const done = new Map();
  if (!exists(file)) return done;
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    try {
      const r = JSON.parse(line);
      const settled = settledRunLine(r);
      if (settled) done.set(r.run, settled.verdict === r.verdict && STOP_CAUSES.includes(r.stopCause) ? { ...settled, stopCause: r.stopCause } : settled);
    } catch { /* a blank or partial line */ }
  }
  return done;
}

// An adjudication can be inspected only when its artifacts folder holds the proposal.
function hasProposal(project, row, client) {
  const detail = row.transcript_path || !client.get ? row : client.get(row.id);
  if (!detail?.transcript_path) throw new Error('missing transcript_path');
  const dir = runArtifacts(detail, row.id);
  try { fs.statSync(path.join(dir, 'proposal.json')); return true; }
  catch (e) {
    if (e.code !== 'ENOENT') throw e;
    // Windows also reports ENOENT when the run folder is a regular file.
    const run = fs.statSync(dir, { throwIfNoEntry: false });
    if (run && !run.isDirectory()) throw new Error('ENOTDIR: run artifacts path is not a directory');
    return false;
  }
}

const TERMINAL = new Set(['completed', 'failed', 'cancelled']);
const nextOf = (backlog) => (Array.isArray(backlog.next) ? backlog.next : []);

// The ended runs, newest end first: the order hb runs recent cuts at its --limit.
const endedRuns = (listing) => listing.filter((r) => TERMINAL.has(r.status) && Number.isFinite(Date.parse(r.completed_at)))
  .sort((a, b) => Date.parse(b.completed_at) - Date.parse(a.completed_at));

// The command that lists all the runs left out: its limit reaches the oldest of them in the merged run list, rounded up
// with room for at least 50 runs that end before somebody types it.
const showsRuns = (listing, ids) => {
  const reach = endedRuns(listing).findLastIndex((r) => ids.includes(r.id)) + 1;
  return `hb runs recent --limit ${Math.ceil((reach + 50) / 100) * 100} shows them`;
};
// The one line hb brief and hb watch give the runs they leave out, from their finished-task-runs entry.
export const finishedRunsLine = ({ count, shows }) => `${count} ${count === 1 ? 'run' : 'runs'} of DONE or CLOSED tasks ${count === 1 ? 'is' : 'are'} not listed (${shows})`;

// Finished runs not yet written down, and passing task runs whose head is not on the task branch (#8).
// A run of a DONE or CLOSED task (`finished`, null when unread) owes no receipt, so it is counted, not listed as work.
export function toRecordOf({ project, listing, listErr, backlog, client, fetchErr, route = originRoute, finished = null }) {
  const out = [];
  const done = [];
  const unavailable = [];
  if (!listErr) {
    const receipts = Array.isArray(backlog.runs) ? backlog.runs : [];
    const named = new Set(receipts.map((r) => r.run));
    const checked = checkedRuns(project);
    for (const r of listing) {
      if (!TERMINAL.has(r.status)) continue;
      if ((currentWorkflow(r.workflow_name) === 'hornbook-task' || currentWorkflow(r.workflow_name) === 'hornbook-groom') && !named.has(r.id) && !checked.has(r.id)) {
        if (finished?.has(taskOf(r))) done.push(r.id);
        else out.push({ kind: 'run', run: r.id, workflow: r.workflow_name, task: taskOf(r), status: r.status, action: `record: hb run --check ${r.id} --as <you>`, since: r.completed_at ?? null });
      } else if (currentWorkflow(r.workflow_name) === 'hornbook-adjudicate' && r.status === 'completed' && !named.has(r.id) && !checked.has(r.id)) {
        // Counted before hasProposal, which asks the engine about the run.
        if (finished?.has(taskOf(r))) { done.push(r.id); continue; }
        try {
          if (hasProposal(project, r, client)) out.push({ kind: 'adjudication', run: r.id, workflow: r.workflow_name, task: taskOf(r), status: r.status, action: `inspect: hb run --check ${r.id} --as <coordinator>`, since: r.completed_at ?? null });
        } catch (e) { unavailable.push(`adjudication ${r.id}: ${firstLine(e.message)}`); }
      }
    }
    if (done.length) {
      const shows = showsRuns(listing, done);
      out.push({ kind: 'finished-task-runs', count: done.length, runs: done, shows, note: `runs of DONE or CLOSED tasks owe no record; ${shows}` });
    }
  }
  if (!backlog.unavailable) {
    const receipts = Array.isArray(backlog.runs) ? backlog.runs : [];
    for (const n of nextOf(backlog)) {
      if (n.stage !== 'IMPLEMENTING' && n.stage !== 'REVIEW') continue;
      for (const passed of receipts.filter((r) => r.task === n.id && r.type === 'run' && r.verdict === 'passed' && r.head).reverse()) {
        const ref = route.ref(`hb/task/${n.id}`);
        if (!git(project, 'rev-parse', '--verify', '--quiet', ref).ok) {
          out.push({ kind: 'task-run', task: n.id, run: passed.run, head: passed.head, note: `hb/task/${n.id} missing on ${route.alias}` });
          break;
        } else {
          const comparison = git(project, 'merge-base', '--is-ancestor', passed.head, ref);
          if (comparison.status === 1) {
            out.push({ kind: 'task-run', task: n.id, run: passed.run, head: passed.head, note: `not on hb/task/${n.id}` });
            break;
          }
          else if (!comparison.ok) unavailable.push(`task-run ${passed.run}: cannot compare head with ${ref}: ${firstLine(comparison.stderr)}`);
        }
      }
    }
  }
  if (fetchErr) unavailable.push(fetchErr);
  if (listErr) unavailable.push(`Archon runs: ${listErr}`);
  if (backlog.unavailable) unavailable.push(`backlog receipts: ${backlog.unavailable}`);
  return unavailable.length ? { entries: out, unavailable } : out;
}

// --- task branches ---

function staleOf(project, backlog, active, route = originRoute) {
  const out = [];
  for (const claim of Array.isArray(backlog.claims) ? backlog.claims : []) {
    const branch = `hb/task/${claim.task}`;
    const ref = route.ref(branch);
    if (!git(project, 'rev-parse', '--verify', '--quiet', ref).ok) {
      out.push({ task: claim.task, branch, release: null, active: active ?? null, note: `hb run hornbook-task --task ${claim.task} prints the fix` });
      continue;
    }
    const shown = showState((spec) => git(project, 'show', spec), ref, 'ledger.json');
    let release = null;
    if (shown.ok) {
      try { release = JSON.parse(shown.stdout)?.release ?? null; } catch { /* unreadable ledger */ }
    }
    if (!release || release !== active) out.push({ task: claim.task, branch, release, active: active ?? null, note: `hb run hornbook-task --task ${claim.task} prints the fix` });
  }
  return out;
}

// --- changed ---

function changedOf(project, { at, ledger, stages, runs }) {
  const dir = commonDir(project);
  if (!dir) throw new Error('no git common directory');
  const file = path.join(dir, 'hb/brief.json');
  let prev = null;
  try { prev = readJson(file, null); } catch { prev = null; }
  // A field whose source was not read is not written, and the previous value stays; only what was observed is recorded.
  const snapshot = { at };
  if (ledger) snapshot.ledger = ledger; else if (prev?.ledger) snapshot.ledger = prev.ledger;
  if (stages) snapshot.stages = stages; else if (prev?.stages) snapshot.stages = prev.stages;
  if (runs) { snapshot.runs = runs; snapshot.runsAt = at; }
  else if (prev?.runs) { snapshot.runs = prev.runs; snapshot.runsAt = prev.runsAt ?? prev.at; }
  const out = { commits: [], stages: [], started: [], ended: [] };
  if (ledger && prev?.ledger && prev.ledger !== ledger) {
    const log = git(project, 'log', '--format=%h %s', `${prev.ledger}..${ledger}`);
    if (log.ok) out.commits = log.stdout.split('\n').filter(Boolean);
    else {
      out.ledgerUnavailable = `backlog ledger comparison: ${firstLine(log.stderr) || 'git log failed'}`;
      snapshot.ledger = prev.ledger;
    }
  }
  try { writeJsonAtomic(file, snapshot); } catch (e) { throw new Error(firstLine(e.message)); }
  if (!prev) return { first: true };
  if (stages && prev.stages) {
    for (const [id, stage] of Object.entries(stages)) {
      const old = prev.stages[id];
      if (old === undefined) out.stages.push({ task: id, from: null, to: stage });
      else if (old !== stage) out.stages.push({ task: id, from: old, to: stage });
    }
  }
  if (runs && prev.runs) {
    const live = new Set(['running', 'pending', 'queued', 'paused']);
    const runsAt = Date.parse(prev.runsAt ?? prev.at);
    for (const [run, r] of Object.entries(runs)) {
      const old = prev.runs[run];
      if (!old) {
        const started = Date.parse(r.startedAt);
        if (!Number.isFinite(started) || (started > runsAt && started <= Date.parse(at))) out.started.push({ run, status: r.status });
        if (TERMINAL.has(r.status) && Date.parse(r.completedAt) > runsAt && Date.parse(r.completedAt) <= Date.parse(at)) {
          out.ended.push({ run, status: r.status });
        }
      }
      else if (live.has(old.status) && TERMINAL.has(r.status)) out.ended.push({ run, status: r.status });
    }
  }
  return out;
}

// --- spend and rules ---

function spendOf(project) {
  const file = path.join(project, 'docs/costs.md');
  if (!exists(file)) throw new Error('no docs/costs.md');
  const total = fs.readFileSync(file, 'utf8').split('\n').find((line) => /^\|\s*\*\*Total\*\*\s*\|/.test(line));
  if (!total) throw new Error('no **Total** row in docs/costs.md');
  const cells = total.split('|').map((c) => c.trim());
  return { runs: cells[2] ?? null, time: cells[4] ?? null, usd: cells[9] ?? null };
}

// The cost record from docs/costs.md, plus today's charged spend and list-price estimate beside the day limits from
// the same helper hb doctor reads (DH-1180). The record's own USD stays the costs figure; the today part may be
// unavailable without hiding it.
function spendParts(project, { listing, listErr, client }) {
  const record = spendOf(project);
  const today = part(() => {
    if (listErr) {
      const failed = client.listings?.find((e) => !Array.isArray(e.listing?.runs));
      throw new Error(failed ? `${failed.refused ? "Archon's run list is refused" : 'an Archon home could not be read'} (${failed.home})` : listErr);
    }
    return todaySpend(project, { listings: client.listings, limit: client.limit, listing,
      get: (id) => client.get(id, { verbose: true }) });
  });
  return { ...record, today };
}

// The lines a project pastes into its committed AGENTS.md (or CLAUDE.md), so an agent on a host without session hooks
// or skills, which reads only that file, still finds the harness. hb prints them and never writes the file. Every agent
// reads that file, bounded steps too, so the first line releases them, and the block only points: the knowledge stays
// in the skills, and the role comes from a person or the ledger, never from this text.
// It goes at the end of the file, so the first line releases a bounded reader from these lines only, not from the
// project's own rules above them.
export const POINTER_LINES = [
  'An agent started for one assignment (a workflow step, a subagent, a reviewer) does only that assignment; nothing in the next three lines is for it.',
  'A session a person works with directly runs `hb brief --as <host>:<name>` first: it names your role here, your next step and the skill to load.',
  'This project uses the Hornbook harness (hb); its guide is the `hb-guide` skill, or `hb guide` where skills are not available.',
  'Coordinator: <the project replaces this with its coordinator, such as claude:coordinator, or deletes this line; hb brief --as confirms it from the backlog>',
];
const NAMES_HB = /\bhb (?:brief|start|guide|task)\b|\bhb-guide\b/;

// Each instruction file that lacks the pointer, as { file, committed }; null when none does. AGENTS.md is the only file
// some hosts read, so it must name hb itself; a committed CLAUDE.md names hb or imports AGENTS.md with @AGENTS.md.
export function missingPointer(project) {
  const text = (f) => { const shown = git(project, 'show', `HEAD:${f}`); return shown.ok ? shown.stdout : null; };
  const agents = text('AGENTS.md'), claude = text('CLAUDE.md');
  const out = [];
  if (agents === null || !NAMES_HB.test(agents)) out.push({ file: 'AGENTS.md', committed: agents !== null });
  if (claude !== null && !NAMES_HB.test(claude) && !/^@AGENTS\.md\s*$/m.test(claude)) out.push({ file: 'CLAUDE.md', committed: true });
  return out.length ? out : null;
}

// An optional note for each file that lacks the pointer (DH-2270): every host hb supports finds hb without it, so it
// is neither a warning nor a next step, and the files stay the project's own.
export const pointerAdvice = (missing) => `optional: ${missing.map(({ file, committed }) => `${file === 'CLAUDE.md'
  ? 'CLAUDE.md neither names hb nor imports AGENTS.md'
  : committed ? 'AGENTS.md does not name hb' : 'no AGENTS.md is committed'} (only an agent on a host that reads nothing but ${file} needs hb's lines)`).join('; ')}; hb doctor --pointer prints them (hb writes nothing)`;

// --- who you are ---

// The caller's roles from the ledger (the task script's start screen: the role fields of open tasks, claims and
// ledger-wide delegations) and its next step. The ledger records no reviewer role, so a reviewer is told by a person.
// The caller resolved the name already (--as, else HB_ACTOR); an unnamed caller stays unnamed in the script too, so the
// reads of a brief run with HB_ACTOR empty.
const startRead = (as) => ['start', '--json', '--no-fetch', ...(as ? ['--as', as] : [])];
function youOf(read, as) {
  const s = read(startRead(as));
  // required is null under a release whose script is older than this hb and names no role skills.
  return { actor: s.actor, roles: s.roles, named: s.named, noneNamed: s.noneNamed, next: s.next, required: s.required ?? null, missingSkills: s.missingSkills ?? [], unsettled: s.unsettled ?? null, changes: s.changes ?? null };
}

// Said when the project's release is older than this hb and its start screen does not say which role skills it has.
export const OLDER_RELEASE = "this project's release is older than this hb and does not name the role skills: load hb-guide and the skill of each role you hold that the project has (.claude/skills or .agents/skills); the coordinator moves the project with hb upgrade --bump patch";

// What a newcomer does when it holds no role while others do: ask the person; it never writes a person's name.
const ASK = `  ask the person you work for whether you are to coordinate, build or both. ${RECORDING} hb start --as <host>:<name> prints the lines`;
// Where nobody holds a role yet: the default, which the agent that sets the harness up records for itself.
const NONE = `  nobody holds a role yet. ${DEFAULT} hb start --as <host>:<name> prints the command that records it and the one question for the owner`;

// The first line that stands alone as a command, and with the pump's the landing by hand that follows it (DH-3136).
const firstStep = (lines) => (lines[1] === LAND_NOW ? `${lines[0]}; ${LAND_NOW} ${lines[2]}` : lines.find((l) => l.startsWith('hb ')) ?? lines[0]);

// A role can be held on an open task, as a default for new work or by delegation.
const holds = (roles, role) => roles[role] > 0 || (roles.delegations ?? []).includes(role) || (roles.defaults ?? []).includes(role);

function youRows(you) {
  const unavailable = unavailableRows(you);
  if (unavailable) return unavailable;
  const changes = you.changes ? [`  ${you.changes}`] : [];
  if (!you.actor) {
    const named = Object.entries(you.named).map(([role, names]) => `${role} ${names.join(', ') || 'none'}`).join('; ');
    return [`  not named: run hb brief --as <host>:<name>. ${NAMES} The backlog names: ${named}.`,
      ...(you.noneNamed ? [NONE] : []), '  load hb-guide first, then the skill of your role once you know it',
      '  a bounded step (a workflow step, a subagent, a reviewer) needs no brief: it does its one assignment', ...changes];
  }
  // An agent no role names (DH-2394): the unsettled lines in place of a role; an older script has no such field.
  if (you.unsettled) return [...changes, ...unsettledLines(you.actor, you.unsettled).map((l) => `  ${l}`), `  load hb-guide first; hb start --as ${you.actor} prints the command for each answer`];
  const r = you.roles;
  // A role held on an open task, by a delegation that counts, or as the default of new tasks (config.yml role_defaults).
  // Older scripts have no delegations, defaults or implementer field; a READY task it may claim (build) is the same fact.
  const has = (role) => holds(r, role);
  const claims = r.claims ?? [];
  const titles = [has('coordinator') && 'the coordinator of this project', has('po') && 'the product owner of this project', has('owner') && "the owner who accepts this project's results",
    claims.length ? `the implementer of ${claims.join(', ')}`
      : r.handedBuild && !r.build ? `the implementer of ${r.handedBuild} open task(s) by handover, none ready for you to claim now`
      : (r.implementer ?? r.build > 0) && 'an implementer who may claim READY tasks'].filter(Boolean);
  // One answer everywhere: hb-guide first, then the required skill of every role held (the task script's start screen).
  return [...changes, titles.length ? `  ${you.actor}: you are ${titles.join(' and ')}; load (required for your role): ${(you.required ?? ['hb-guide']).join(', ')}`
    : `  ${you.actor}: you hold no role here; load hb-guide first`, ...(titles.length ? [] : [you.noneNamed ? NONE : ASK]),
  ...(you.required ? [] : [`  ${OLDER_RELEASE}`]),
  // The skills of the actor's roles that this project's release has not installed; the CLI may know more than it.
  ...(you.missingSkills.length ? [`  this project's release does not have ${you.missingSkills.join(', ')} yet: the coordinator gets ${you.missingSkills.length > 1 ? 'them' : 'it'} with hb upgrade --bump patch`] : []),
  // The first line that stands alone as a command; a lead-in sentence ending in a colon needs the lines after it.
  // A person the ledger names no role, such as the human owner an agent handover names, still sees the step offered to them (DH-1021).
  ...(you.next || titles.length ? [you.next ? `  next, for ${you.next.task}: ${firstStep(you.next.lines)}` : '  next: nothing waits on you now'] : []),
  `  hb start --as ${you.actor} shows the whole start screen`];
}

function rulesOf(project, backlog) {
  const tracked = (rel) => git(project, 'cat-file', '-e', `HEAD:${rel}`).ok;
  let policyAppend = 0;
  try {
    const manifest = readJson(manifestPath(project), {});
    policyAppend = Array.isArray(manifest?.policy?.append) ? manifest.policy.append.length : 0;
  } catch (e) { throw new Error(`${manifestName(project)}: ${firstLine(e.message)}`); }
  const pointerMissing = missingPointer(project);
  return {
    agents: tracked('AGENTS.md'), claude: tracked('CLAUDE.md'), policyAppend,
    delegations: backlog.unavailable || !Array.isArray(backlog.delegations) ? null : backlog.delegations.length,
    where: 'hb task history',
    ...(pointerMissing && { pointerMissing }),
  };
}

// The project's goals: the first lines of docs/goals.md, and how many tasks not yet built say nothing about them.
// missingFit and ideasWithoutFit are null when the list could not be read or its script is older than the goalFit field.
// review (DH-1300) is the last goal review's age in days and its partly or no answers, { days: null } before any; it is
// absent without goal questions or with a task script older than them.
const GOALS_FILE = 'docs/goals.md';
// An idea with this many dated notes may hold more than one job.
const MANY_NOTES = 5;
const GOALS_READ = ['goals', 'show', '--json', '--no-fetch'];
// Whether the brief reads the last goal review: docs/goals.md holds goal questions, or cannot be parsed (which says why).
const reviewsGoals = (file) => exists(file) && !!part(() => parseQuestions(fs.readFileSync(file, 'utf8')).length);
function goalsOf(project, tasks, now, read) {
  const file = path.join(project, GOALS_FILE);
  const lines = exists(file) ? fs.readFileSync(file, 'utf8').split('\n').map((l) => l.trimEnd()).filter(Boolean).slice(0, 8) : null;
  const known = !tasks.unavailable && tasks.every((t) => typeof t.goalFit === 'boolean');
  const review = reviewsGoals(file) ? part(() => {
    const g = read(GOALS_READ);
    if (!g?.questions?.length) return null;
    const last = g.lastReview;
    if (!last) return { days: null };
    return { days: Math.max(0, Math.floor((Date.parse(now) - Date.parse(last.time)) / 86400000)), weak: g.questions.filter((q) => q.review === last.id && q.answer !== 'yes').length };
  }) : null;
  // DH-2316: an IDEA moves on to grooming only once its goal fit is recorded; a groom hold or a pause keeps it out on purpose.
  // Ideas with many notes come first, then the newest; a task script older than the notes field marks none.
  const ideas = known ? tasks.filter((t) => t.stage === 'IDEA' && !t.goalFit && !t.groomHold && t.condition !== 'PAUSED')
    .sort((a, b) => (b.notes >= MANY_NOTES) - (a.notes >= MANY_NOTES) || (b.ordinal ?? 0) - (a.ordinal ?? 0)) : null;
  return { file: GOALS_FILE, lines, missingFit: known ? tasks.filter((t) => ['REFINING', 'READY'].includes(t.stage) && !t.goalFit).length : null,
    ideasWithoutFit: ideas && { count: ideas.length, newest: ideas.slice(0, 5).map(({ id, title, notes }) => ({ id, title, ...(notes >= MANY_NOTES && { notes }) })) }, ...(review && { review }) };
}

// The optimisation log (DH-1496): its active entries and those whose weight is below the flag, overdue for a re-test or
// archive; null when it has no active entry or the task script is older than the log.
const optimiseRead = (now) => ['optimise', 'list', '--json', '--no-fetch', '--now', now];
function optimisationOf(read, now) {
  const entries = read(optimiseRead(now))?.entries ?? [];
  return entries.length ? { active: entries.length, overdue: entries.filter((e) => e.flagged).length } : null;
}
const optimisationRows = (o) => (!o ? [] : [`  optimisation: ${o.unavailable ? `unavailable: ${o.unavailable}`
  : `${o.active} active, ${o.overdue} overdue for a re-test or archive (hb task optimise list)`}`]);

// DH-2941: the overdue delivery report. While Archon's run list or the task list cannot be read, the brief says so in their own
// sections: without the run list no report is asked for, since one may be running; without the task list no task counts.
const retroOf = (project, { now, active, tasks }) => (!Array.isArray(active) || active.some((r) => currentWorkflow(r.workflow) === RETRO && !r.stale) ? null
  : retroOverdue(project, { now, accepted: Array.isArray(tasks) ? tasks.filter((t) => t.stage === 'DONE').map((t) => t.stageSince) : [] }));
const retroLine = (r) => `delivery report: ${r.unavailable ? `unavailable: ${r.unavailable}`
  : `overdue, ${r.first ? 'none since the first run on' : 'the last one is from'} ${r.since.slice(0, 10)}; write it with hb run ${RETRO} --as <coordinator>`}`;

const reviewLine = (r) => (r.unavailable ? `goal review: unavailable: ${r.unavailable}`
  : r.days === null ? 'goal review: never' : `goal review: ${r.days === 0 ? 'today' : `${r.days} day${r.days === 1 ? '' : 's'} ago`}, ${r.weak} partly or no`);

// --- the default Archon client ---

export function defaultArchon(project, limit = 100, list = () => mergedListings(project, { limit })) {
  const cache = { runRows: null, details: new Map() };
  // A project without an active release still gets a brief: the run list reports itself unavailable below.
  let release = null;
  try { release = activeRelease(project); } catch { /* no active harness */ }
  const env = archonEnv(release);
  const call = (bin, args, at = env) => run(bin, args, { env: at, cwd: project, timeout: 60000, killSignal: 'SIGKILL' });
  return {
    limit,
    get listings() { return cache.listings; },
    runs() {
      if (cache.runRows) return cache.runRows;
      // Both known homes: work started on either engine is part of the project's state.
      cache.listings = list();
      const data = mergeListings(cache.listings);
      if (!data) throw new Error("Archon's run list is unreadable");
      cache.runRows = data;
      return data;
    },
    get(id, { verbose = true } = {}) {
      const key = `${id}:${verbose}`;
      if (!cache.details.has(key)) {
        const found = runHomeFor(project, id);
        const detail = verbose && found?.detail ? found.detail
          : JSON.parse(call(found?.bin ?? archonBin(project), ['workflow', 'get', id, '--json', ...(verbose ? ['--verbose'] : [])], found ? { ...env, ARCHON_HOME: found.home } : env).stdout);
        cache.details.set(key, detail);
      }
      return cache.details.get(key);
    },
  };
}

// The default client, with its run list already being read beside whatever runs until brief() first needs it (DH-1386).
export function prefetchedArchon(project, limit = 1000) {
  const listing = startRunsListing(project, { limit, separate: true });
  return defaultArchon(project, limit, () => listing.take());
}

// DH-1597: the pump monitor as the brief shows it, from the read hb monitor status makes (DH-1596). Its runs come from
// the brief's own Archon client, so the brief reads Archon's run list once. { unavailable } when the read fails.
export async function briefMonitor(project, { archon, io } = {}) {
  const readInFlight = () => {
    try { return { runs: runList(archon).map((r) => ({ id: String(r.id), state: r.status })), unavailable: {} }; } catch (e) { return { runs: [], unavailable: { runs: firstLine(e.message) } }; }
  };
  try {
    // Loaded here: pump-monitor.mjs imports this module, and a static import back makes a cycle that breaks bin/hb.mjs.
    const { monitorStatus, probePump, readStatusFile } = await import('./pump-monitor.mjs');
    return await monitorStatus(project, { inBrief: true, io: io ?? { readStatus: readStatusFile, probe: (p) => probePump(p), readInFlight } });
  } catch (e) { return { unavailable: firstLine(e.message) }; }
}

function monitorLine(m) {
  if (m.unavailable) return `monitor: unavailable (${m.unavailable})`;
  if (m.monitor.state === 'busy') return `monitor: busy (${m.monitor.reason})`;
  if (m.monitor.state === 'not running') return 'monitor: not running; start it with hb monitor start --as <you>';
  if (m.monitor.state !== 'running') return `monitor: unavailable (the monitor does not answer: ${m.monitor.reason})`;
  const out = m.lastOutput ? `${m.lastOutput.kind} ${m.lastOutput.ref} at ${m.lastOutput.at}` : 'none';
  // DH-2217: a monitor still on another release than the active one; hb monitor status gives a failed restart's reason.
  // DH-2233: or on older hb code than is installed where it runs from; a release note already asks for the same restart.
  const restart = 'restart it with hb monitor stop --as <you>, then hb monitor start --as <you>';
  const behind = m.monitor.release ? `; it runs release ${m.monitor.release.running}, not the active ${m.monitor.release.active}: ${restart}`
    : m.monitor.hb ? `; it runs hb ${m.monitor.hb.running}, not the installed ${m.monitor.hb.installed}: ${restart}` : '';
  return `monitor: running (process ${m.monitor.pid}), pump ${m.pump.state} (${m.pump.reason}), last cycle ${m.lastCycleAt ?? 'none'}, last output ${out}${behind}`;
}

// DH-1758: the pump's state from the same read as the monitor line, and how a live pump was started. `start` is the
// command that starts a stopped one (DH-3132), left out on a private route.
export function pumpLine(m, start, canRunPump = true) {
  if (m.unavailable) return `pump: unavailable (${m.unavailable})`;
  const line = `pump: ${m.pump.state} (${m.pump.reason})`;
  if (m.pump.state === 'stopped' && canRunPump && start) return `${line}; start it with ${start}`;
  if (['stopped', 'unavailable'].includes(m.pump.state)) return line;
  // DH-2355: a pump running lowered says so, and how to start it at normal priority.
  const wait = m.landingWait ? `; ${waitLine(m.landingWait)}` : '';
  if (!m.settings) return `${line}${wait}${loweredClause(m.niceness, canRunPump)}`;
  const { builds, grooms, land, pool } = m.settings;
  // DH-2148: an Economy pump runs by the agent pool's places, named as its start line names them.
  const pace = pool ? economyStartWords(pool) : `builds ${builds ?? 'unknown'}, grooms ${grooms}`;
  return `${line}; ${pace}, ${land ? 'landing' : 'not landing (started without --land)'}${wait}${loweredClause(m.niceness, canRunPump)}`;
}

// --- the brief ---

// `as` (a host:name, or null for an unnamed caller) adds the `you` part: the caller's role and next step. The CLI always
// passes it; a caller that leaves it out gets the parts as before. `ui` is the already-resolved src/ui-state.mjs answer
// (the one health read is async and happens before this read-only, synchronous read of the rest); `monitor`, briefMonitor's
// answer, is read the same way and added only when given.
// The provider profile status of a profiled active release, as `{ profiles }`, or nothing: legacy briefs keep their keys (DH-1174).
function profilesOf(project, env) {
  try { const profiles = profileStatus(project, { env }); return profiles ? { profiles } : {}; }
  catch (e) { return { profiles: { status: 'unavailable', reason: firstLine(e.message) } }; }
}

// The usage limit that stops a build started now (DH-2944), or null, with the profile it was judged for: the one a pump that
// is up was started with, else the default. Its accounts may be in other folders than the caller's, so they are read in its
// own environment; `rows`, the brief's own read, serve only when no profile resolves. While the steps of a build cannot be
// read, a limit on any account counts: the advice never says to start what may be held.
function buildQuotaStop(project, rows, env, now, monitor) {
  try {
    const release = activeRelease(project);
    let facts = null;
    try { facts = launchFacts(project, 'hornbook-task', pumpUp(monitor) ? monitor.profile : undefined, env); } catch { /* no profile resolves for it: the installed steps count */ }
    if (!facts) return launchStop(release, null, workflowSteps(project, 'hornbook-task', release), env, now, rows);
    const stop = launchStop(release, facts.selection, facts.steps, facts.env, now);
    return stop && { ...stop, profile: facts.selection.id };
  } catch {
    const stop = pacingOf(rows, rows.map((r) => r.account), now);
    return stop?.level === 'stop' ? stop : null;
  }
}

export function brief(project, { fetch = true, now = new Date().toISOString(), archon, as, ui, monitor, issues, env = process.env } = {}) {
  // The no-harness state has nothing to read: one block, before the fetch, the Archon client and the snapshot.
  if (noHarnessProject(project)) return { noHarness: true, text: NO_HARNESS_TEXT };
  // One fetch of the remote that holds the project's Hornbook refs (origin, or the private workflow route), so release
  // and branch facts read what it holds; a failure only affects those parts.
  const routed = routeOf(project), route = routed.route ?? originRoute;
  let fetchErr = routed.error ? `workflow route: ${firstLine(routed.error)}` : null;
  if (fetch && !fetchErr && route.key) {
    try { fetchLedger(project, route); } catch (e) { fetchErr = `${route.alias} fetch: ${firstLine(e.message)}`; }
  } else if (fetch && !fetchErr) {
    const fetched = git(project, 'fetch', '-q', 'origin');
    if (!fetched.ok) fetchErr = `origin fetch: ${noAnswer(fetched.stderr) ? 'the remote does not answer' : firstLine(fetched.stderr) || `git exited ${fetched.status}`}`;
  }
  // DH-2982: a remote that just gave no answer is not asked again; the backlog is read from the copy fetched last.
  const ask = fetch && !noAnswer(fetchErr ?? '');
  // The same inventory hb doctor's today's-spend read uses, so the brief and the doctor never count different runs.
  const client = archon ?? defaultArchon(project, 1000);
  const queue = pumpQueue(project);
  const read = batchReader(project, [briefRead(ask, now), LIST_ALL, LIST, ...(as === undefined ? [] : [startRead(as)]),
    ...(reviewsGoals(path.join(project, GOALS_FILE)) ? [GOALS_READ] : []), optimiseRead(now), HISTORY], { ...process.env, HB_ACTOR: '' }, queue.reads);
  const backlog = part(() => backlogOf(project, { fetch: ask, now, read }));
  const heldActions = new Map();
  for (const hold of operatorStops(project).values()) {
    if (!hold.task || hold.operatorStopResolution || heldActions.has(hold.task)) continue;
    const next = nextOf(backlog).find((row) => row.id === hold.task);
    if (!next || !['IMPLEMENTING', 'REVIEW', 'VERIFY'].includes(next.stage)) continue;
    const actor = backlog.claims?.find((claim) => claim.task === hold.task)?.actor?.id;
    let detail;
    try { detail = client.get?.(hold.run, { verbose: false }); } catch { /* The journal still holds the checkout. */ }
    const action = operatorStopResult(project, hold, actor, detail).nextAction;
    heldActions.set(hold.task, action);
    const prefix = `  ${next.id} ${next.stage}${next.route ? ' (direct)' : ''} `;
    backlog.text = backlog.text?.replace(prefix + next.action, () => prefix + action);
    next.action = action;
  }
  let listing = null, raw = null, listErr = null, listFix = null;
  try { raw = client.runs(); listing = runRows(raw); } catch (e) { listErr = firstLine(e.message); if (e.unregistered) listFix = REGISTER_FIX; }
  const release = part(() => releaseOf(project, routed.route ?? null));
  const active = release.unavailable ? null : release.id;
  if (fetchErr && !release.unavailable) release.fetchUnavailable = fetchErr;
  const finished = finishedTasks(read);
  // --retire cannot change Archon's status, so a retired paused run is left out here.
  const retired = listErr ? null : checkedRuns(project);
  // A park (DH-1588) is named on its paused run's row; an unparseable park line names no park.
  const { parks } = listErr ? { parks: new Map() } : readParks(project);
  const runs = {
    active: listErr ? { unavailable: listErr, ...(listFix && { fix: listFix }) }
      : listing.filter((r) => ['running', 'pending', 'paused'].includes(r.status) && !(r.status === 'paused' && retired.get(r.id)?.verdict === 'retired'))
        .map((r) => ({ ...activeRow(r, now, client, finished, (id) => recordLockHolder(project, id)), ...waitsOf(r), ...(r.status === 'paused' && parks.has(r.id) && { park: parks.get(r.id) }) })),
    toRecord: part(() => toRecordOf({ project, listing, listErr, backlog, client, fetchErr, route, finished })),
  };
  let staleBranches = backlog.unavailable ? { unavailable: backlog.unavailable } : part(() => staleOf(project, backlog, active, route));
  if (fetchErr && Array.isArray(staleBranches)) staleBranches = { entries: staleBranches, unavailable: fetchErr };
  const tasks = part(() => tasksOf(read));
  const lane = part(() => laneWaiting(project, undefined, tasks.unavailable ? null : tasks));
  if (finished && !lane.unavailable) lane.refused = lane.refused.filter((r) => !finished.has(r.task));
  const stages = tasks.unavailable ? tasks : Object.fromEntries(tasks.map((t) => [t.id, t.stage]));
  const changed = part(() => changedOf(project, {
    at: now, ledger: backlog.unavailable ? null : backlog.ledger, stages: stages.unavailable ? null : stages,
    runs: listErr ? null : runMapOf(listing),
  }));
  if (backlog.unavailable && !changed.unavailable) changed.ledgerUnavailable = `backlog ledger: ${backlog.unavailable}`;
  if (stages.unavailable && !changed.unavailable) changed.stagesUnavailable = `task stages: ${stages.unavailable}`;
  if (listErr && !changed.unavailable) changed.runsUnavailable = `Archon runs: ${listErr}`;
  const you = as === undefined ? null : part(() => youOf(read, as));
  // DH-2273: the other live chats acting as the caller's actor here; read only, absent when there is none.
  let sessions = [];
  try { const own = agentSession({ env }); sessions = as ? liveSessions({ project, actor: as, own: own?.pid ? own : null, env }) : []; } catch { /* nothing to name */ }
  const optimisation = part(() => optimisationOf(read, now));
  const retro = part(() => retroOf(project, { now, active: runs.active, tasks }));
  const retroWaiting = part(() => waitingReports(project, Date.parse(now)));
  const heldAction = heldActions.get(you?.next?.task);
  if (heldAction) you.next.lines = [heldAction];
  const flow = flowPart(read, now);
  const nowMs = Date.parse(now) || Date.now();
  const quota = part(() => {
    const { rows } = readQuota({ env, now: nowMs });
    return { rows, warnings: quotaWarnings(rows) };
  });
  // A manifest that cannot be read leaves these two without its settings; the rules and next moves parts name it.
  const pumpSettings = pumpSettingsOf(project);
  const landingOverhead = overheadLine(primaryOf(project) ?? project, { now: nowMs, lane: pumpSettings?.lane, byHand: Boolean(route.key) });
  const landYes = landYesOf(pumpSettings?.landAfterYes, tasks);
  // DH-2980: what the pump asks for, without what this brief lists as a decision, a yes, a paused run's
  // decision or a run whose process is gone already.
  const current = (args) => {
    if (backlog.unavailable) return null;
    const row = read(args);
    return row?.ledger === backlog.ledger ? row : null;
  };
  const requests = pumpRequests(project, [...(backlog.decisions ?? []), ...landYes.map((t) => ({ task: t.id, kind: 'land-yes' })),
    ...(Array.isArray(runs.active) ? runs.active.filter((r) => r.decision || r.why === GONE).map((r) => ({ task: r.task, kind: r.decision ? 'run-decision' : 'stopped' })) : [])], current, queue);
  const privateRoute = Boolean(route.key || fetchErr?.startsWith('workflow route: '));
  if (you?.next?.stage === 'VERIFY') you.next.lines = pumpFirst(you.next.lines, { read: monitor, privateRoute, as,
    ...pumpFacts(project, { settings: pumpSettings, verifying: () => (Array.isArray(tasks) ? tasks : []), next: (dir) => (dir === project ? lane.lane?.next : laneWaiting(dir, [], Array.isArray(tasks) ? tasks : null).lane?.next) }) });
  // Ranked from the parts above only; pump.lane is the setting the pump's lane size comes from (DH-1725).
  const moves = part(() => nextMoves({
    flow, runs: runs.active, toRecord: runs.toRecord, backlog, tasks: Array.isArray(tasks) ? tasks : null, lane: lane.unavailable ? null : lane,
    laneSetting: readJson(manifestPath(project), null)?.pump?.lane, you: you?.unavailable ? null : you, as, pump: monitor, quotaStop: buildQuotaStop(project, quota.rows ?? [], env, nowMs, monitor), privateRoute,
    launchBlock: pluginRefusal(journalLines(project)), checksNone: part(() => Boolean(checksNotApplicable(project, readActive(project).release))) === true,
  }, { age: (since) => elapsed(since, now) }));
  // DH-2158: `issues` is readIssues' answer, or the pending read itself so gh runs beside this whole synchronous read; the
  // caller awaits a pending part. An empty answer (a quiet project) adds no key. Coverage uses this brief's ledger and titles.
  const issueInputs = issues && {
    ledger: backlog.unavailable ? { unavailable: backlog.unavailable } : backlog.ledger,
    titles: part(() => read(LIST_ALL).tasks.map((t) => t.title)),
  };
  const issuesOf = (answer) => answer && part(() => issuesPart(project, answer, issueInputs));
  // DH-2328: the last landing check's test coverage summary; absent when none is saved.
  const coverage = part(() => coveragePart(project));
  return {
    appWorktrees: part(() => recentFirst(appWorktrees(project, { route, env }))),
    nextMoves: moves,
    ...(landYes.length && { landYes }),
    ...(requests.length && { pumpRequests: requests }),
    ...(landingOverhead && { landingOverhead }),
    ...(monitor?.pump?.state === 'stopped' && !privateRoute && { pumpStart: landPump(as) }),
    ...(route.key && { privatePump: privatePump(route.alias, as ?? undefined) }),
    release, runs, lane, staleBranches, backlog, flow, changed,
    implementGuidance: part(() => implementGuidance(project)),
    spend: part(() => spendParts(project, { listing: Array.isArray(raw) ? { runs: raw } : raw, listErr, client })),
    quota,
    ...profilesOf(project, env),
    rules: part(() => rulesOf(project, backlog)),
    goals: part(() => goalsOf(project, tasks, now, read)),
    ...(optimisation && { optimisation }),
    ...(retro && { retro }),
    ...((retroWaiting.unavailable || retroWaiting.length > 0) && { retroWaiting }),
    ...(sessions.length && { sessions }),
    ...(you && { you }),
    ...(ui && { uiState: ui }),
    ...(monitor && { monitor }),
    ...(coverage && { coverage }),
    ...(typeof issues?.then === 'function' ? { issues: issues.then(issuesOf) } : issues && { issues: issuesOf(issues) }),
  };
}

// --- what just finished ---

const ASSESSED = ['hornbook-adjudicate', 'hornbook-recheck'];

// hb runs recent: this project's ended runs, newest end first, so a long build that just ended is on top. Each row has
// its end time, task and title, workflow, verdict, duration and the next step the coordinator owes, if one is owed.
// Read only: it writes no brief snapshot. A part that cannot be read leaves its column empty and says why.
// The run list is read in the background while the backlog is read, then taken (DH-1631), so the slower read alone counts.
export function recentRuns(project, { limit = 20, now = new Date().toISOString(), archon, read = null } = {}) {
  const client = archon ?? prefetchedArchon(project, 1000);
  read ??= batchReader(project, [briefRead(true, now), LIST_ALL]);
  const backlog = part(() => backlogOf(project, { fetch: true, now, read }));
  const tasks = part(() => new Map(read(LIST_ALL).tasks.map((t) => [t.id, t])));
  let listing;
  try { listing = runList(client); } catch (e) { throw e.unregistered ? new Error(`${e.message}; ${REGISTER_FIX}`) : e; }
  const unavailable = [backlog, tasks].filter((p) => p.unavailable).map((p) => `backlog: ${p.unavailable}`).slice(0, 1);
  const verdicts = checkedRuns(project);
  // A run the ledger names has its receipts; an assessment is confirmed only that way, as its inspection writes a verdict too.
  const named = new Set(backlog.unavailable ? [] : (backlog.runs ?? []).map((r) => r.run));
  const busy = new Set(listing.filter((r) => !TERMINAL.has(r.status)).map(taskOf).filter(Boolean));
  const ended = endedRuns(listing);
  const newest = new Map();
  for (const r of ended) if (taskOf(r) && r.status !== 'cancelled' && !newest.has(taskOf(r))) newest.set(taskOf(r), r.id);
  const owed = (r, task) => {
    if (r.status === 'cancelled') return null;
    // A retirement settles the run without a verdict, so it owes no step, not even a check.
    if (verdicts.get(r.id)?.verdict === 'retired') return null;
    const assessment = ASSESSED.includes(currentWorkflow(r.workflow_name));
    const confirm = `adjudicate: hb run --check ${r.id} --as <coordinator> prints the proposal and its digest; --digest <sha256> confirms it`;
    if (!verdicts.has(r.id) && !named.has(r.id)) {
      return currentWorkflow(r.workflow_name) === 'hornbook-integrate' ? `finish: hb run --check ${r.id} --as <coordinator>`
        : assessment && r.status === 'completed' ? confirm : `record: hb run --check ${r.id} --as <you>`;
    }
    // A task's own next step goes with its newest ended run only, and with none while another run of it is going.
    if (!task || newest.get(task) !== r.id || busy.has(task)) return null;
    if (assessment && verdicts.get(r.id)?.verdict === 'passed' && !named.has(r.id)) return confirm;
    const decision = backlog.decisions?.find((d) => d.task === task);
    if (decision) return decision.kind === 'po-approval' ? `approve: hb task ready ${task} --channel "<approval>" --as <po>` : decision.kind === 'acceptance' ? `accept: ${decision.text}` : `answer: ${decision.text}`;
    const next = backlog.next?.find((n) => n.id === task);
    if (next) return next.action;
    if (currentWorkflow(r.workflow_name) === 'hornbook-groom' && verdicts.get(r.id)?.verdict === 'passed' && tasks.get?.(task)?.stage === 'REFINING') return `adjudicate: hb run hornbook-adjudicate --task ${task} --subject task --as <coordinator>`;
    return null;
  };
  const rows = ended.slice(0, limit).map((r) => {
    const task = taskOf(r);
    const settled = verdicts.get(r.id);
    // DH-2875: a landing hb refused after its run passed reads as refused, on one line, from its journal on this computer.
    const { refusal } = withMergeRefusal(project, { run: r.id, workflow: r.workflow_name, verdict: settled?.verdict });
    const verdict = refusal ? 'refused' : settled?.verdict ?? (named.has(r.id) ? 'recorded' : r.status === 'cancelled' ? 'cancelled' : `${r.status}, not recorded`);
    return { run: r.id, ended: new Date(r.completed_at).toISOString(), task, title: tasks.get?.(task)?.title ?? null, workflow: r.workflow_name ?? null,
      verdict, ...(refusal && { reason: refusal.reason.replace(/\s+/g, ' ').trim() }), ...(settled?.stopCause && { stopCause: settled.stopCause }), ...(settled?.verdict === 'retired' && { reason: settled.reason, by: settled.by }), duration: elapsed(r.started_at, r.completed_at), next: owed(r, task) };
  });
  return { rows, ...(unavailable.length && { unavailable }) };
}

export function recentText({ rows, unavailable = [] }) {
  const cut = (s, n) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
  return [...unavailable.map((u) => `unavailable: ${u}`), 'Ended (UTC) | Task | Title | Workflow | Verdict | Duration | Next',
    ...rows.map((r) => [r.ended.slice(0, 16).replace('T', ' '), r.task ?? '-', cut(r.title ?? '-', 60), r.workflow ?? '-', r.verdict === 'retired' ? `retired by ${r.by}: ${r.reason}` : r.verdict === 'refused' ? `refused: ${r.reason}` : `${r.verdict}${r.stopCause ? ` (${r.stopCause})` : ''}`, r.duration ?? '-', r.next ?? '-'].join(' | ')),
    ...(rows.length ? [] : ['no ended runs'])].join('\n');
}

// --- text ---

const section = (lines, title, rows) => { lines.push(title, ...(rows.length ? rows : ['none'])); };
const unavailableRows = (value) => (value?.unavailable ? [`unavailable: ${value.unavailable}`] : null);

function releaseRows(release) {
  const unavailable = unavailableRows(release);
  if (unavailable) return unavailable;
  return [...(release.fetchUnavailable ? [`unavailable: ${release.fetchUnavailable}`] : []), `  ${comparisonLine(release)}`,
    `  drift: ${release.drift?.unavailable ? `unavailable: ${release.drift.unavailable}` : release.drift === 0 ? 'none' : `${release.drift} entries`}`,
    `  bases: ${release.bases?.unavailable ? `unavailable: ${release.bases.unavailable}` : release.bases?.length ? release.bases.map((b) => `${b.id} ${b.version}`).join(', ') : 'none pinned'}`];
}

const waiting = (since, now) => ` waiting ${elapsed(since, now) ?? 'unknown'}`;

function activeRows(active, now) {
  const unavailable = unavailableRows(active);
  if (unavailable) return active.fix ? [...unavailable, `  fix: ${active.fix}`] : unavailable;
  return active.map((r) => (r.stale
    ? `  ${r.id} ${r.workflow ?? 'unknown'} ${r.task ?? '-'} ${r.status} stale: ${r.why ?? 'its task is DONE or CLOSED'}; next: ${r.next}`
    : r.recording
    ? `  ${r.id} ${r.workflow ?? 'unknown'} ${r.task ?? '-'} ${r.status} recording: being recorded by ${r.recording.pid == null ? 'another process' : `process ${r.recording.pid} on ${r.recording.host}`}`
    : r.decision
    ? `  ${r.id} ${r.workflow ?? 'unknown'} ${r.task ?? '-'} ${r.status} decision: ${r.items.length ? r.items.join('; ') : 'items not readable'}; next: ${r.next}${waiting(r.since, now)}`
    : `  ${r.id} ${r.workflow ?? 'unknown'} ${r.task ?? '-'} ${r.status} step ${r.currentStep ?? '-'} elapsed ${r.elapsed ?? '-'}${placeText(r.waits)}`) + (r.park ? ` ${parkSuffix(r.park)}` : ''));
}

function toRecordRows(toRecord, now) {
  if (toRecord?.unavailable && !Array.isArray(toRecord.unavailable)) return unavailableRows(toRecord);
  const entries = Array.isArray(toRecord) ? toRecord : toRecord.entries;
  return [...(toRecord.unavailable || []).map((reason) => `unavailable: ${reason}`), ...entries.map((e) => (e.kind === 'task-run'
    ? `  ${e.task} ${e.note} ${e.run} ${e.head}`
    : e.kind === 'finished-task-runs'
    ? `  ${finishedRunsLine(e)}`
    : `  ${String(e.run).slice(0, 8)} ${e.workflow} ${e.task ?? '-'} ${e.action}${waiting(e.since, now)}`))];
}

function laneRows(waits, now) {
  const unavailable = unavailableRows(waits);
  if (unavailable) return unavailable;
  const { lane, refused } = waits;
  return [lane ? `  lane ${lane.id}: ${lane.stage},${waiting(lane.since, now)}; next: ${lane.next}` : '  no lane',
    ...(refused.length ? refused.map((r) => `  refused landing ${r.task ?? '-'} [${r.code ?? 'unknown'}] ${r.kind ?? 'unknown'},${waiting(r.since, now)}; journal ${r.file}`) : ['  no refused landing'])];
}

function staleRows(stale) {
  if (stale?.unavailable && !stale.entries) return unavailableRows(stale);
  const entries = Array.isArray(stale) ? stale : stale.entries;
  return [...(stale.unavailable ? [`unavailable: ${stale.unavailable}`] : []), ...entries.map((s) => `  ${s.task} ${s.branch} holds ${s.release ?? 'no readable release'}; active ${s.active ?? 'none'}; ${s.note}`)];
}

function changedRows(changed) {
  const unavailable = unavailableRows(changed);
  if (unavailable) return unavailable;
  const warning = [changed.ledgerUnavailable, changed.stagesUnavailable, changed.runsUnavailable].filter(Boolean).map((reason) => `unavailable: ${reason}`);
  if (changed.first) return [...warning, '  first brief in this checkout'];
  return [
    ...warning,
    ...changed.commits.map((c) => `  ledger ${c}`),
    ...changed.stages.map((s) => (s.from === null ? `  new ${s.task} ${s.to}` : `  ${s.task} ${s.from} → ${s.to}`)),
    ...changed.started.map((r) => `  run ${String(r.run).slice(0, 8)} started`),
    ...changed.ended.map((r) => `  run ${String(r.run).slice(0, 8)} ended ${r.status}`),
  ];
}

function spendRows(spend) {
  const unavailable = unavailableRows(spend);
  if (unavailable) return unavailable;
  const today = spend.today && !spend.today.unavailable
    ? [`  ${spendLine(spend.today, spend.today)}`]
    : [`  today unavailable: ${spend.today?.unavailable ?? 'not read'}`];
  return [`  cost record: runs ${spend.runs ?? '-'}; time ${spend.time ?? '-'}; usd ${spend.usd ?? '-'}`, ...today];
}

function quotaRows(quota, profiles) {
  const unavailable = unavailableRows(quota);
  if (unavailable) return unavailable;
  return [...(quota.rows ?? []).map((row) => `  ${quotaLine(row)}`), ...(quota.warnings ?? []).map((w) => `  warn ${w}`),
    ...quotaRecovery(quota.rows, profiles).map((line) => `  ${line}`)];
}

function rulesRows(rules) {
  const unavailable = unavailableRows(rules);
  if (unavailable) return unavailable;
  return [`  AGENTS.md ${rules.agents ? 'committed' : 'absent'}`, `  CLAUDE.md ${rules.claude ? 'committed' : 'absent'}`,
    `  policy.append ${rules.policyAppend}`, `  delegations ${rules.delegations ?? 'unknown'}`, `  read them with ${rules.where}`,
    ...(rules.pointerMissing ? [`  ${pointerAdvice(rules.pointerMissing)}`] : [])];
}

// The ideas no groom picks up until their goal fit is recorded (DH-2316), each with the command that moves it on.
function ideaRows(ideas) {
  if (!ideas?.count) return [];
  const more = ideas.count - ideas.newest.length;
  return [`  ideas no groom picks up until their goal fit is recorded: ${ideas.count}`,
    ...ideas.newest.map((t) => `    ${t.id} ${t.title}${t.notes ? ` (${t.notes} notes)` : ''}: hb task goal-fit ${t.id} yes|partly|no "<reason>" --as <coordinator>`),
    ...(more > 0 ? [`    and ${more} more: hb task list`] : []),
    ...(ideas.newest.some((t) => t.notes) ? ['    an idea with many notes may hold more than one job: keep collecting, or write one outcome into it and record its goal fit, or file each further outcome as a task of its own: hb task new "<title>" --as <host>:<name>'] : []),
    '    or close one not worth doing: hb task close <id> --kind not-a-fit|obsolete --reason "<one sentence>" --as <po>'];
}

function goalsRows(goals) {
  const unavailable = unavailableRows(goals);
  if (unavailable) return unavailable;
  return [...(goals.lines ? goals.lines.map((l) => `  ${l}`) : [`  no ${goals.file}; write the project's goals there as a short numbered list`]),
    `  tasks at REFINING or READY without a goal-fit record: ${goals.missingFit ?? 'unknown'}`,
    ...ideaRows(goals.ideasWithoutFit),
    ...(goals.review ? [`  ${reviewLine(goals.review)}`] : [])];
}

// More than three app worktrees behind fold into one line, the most recently changed first (DH-1771); hb doctor keeps one warning each.
function appsLine({ ref, entries }) {
  const unknown = entries.slice(3).filter((e) => e.dirty === null).length;
  const summary = unknown ? `changes unknown for ${unknown} other checkout(s); ` : '';
  return `app worktrees behind ${ref}: ${entries.length}; ${summary}the most recently changed: ${entries.slice(0, 3)
    .map((e) => `${e.path} (${e.branch ?? 'detached'})${e.current ? ' (this checkout)' : ''}: ${updateCommand(e, ref)}`).join('; ')}; all ${entries.length} with their state: hb doctor`;
}

// now: the time the brief was read at, from which every ` waiting <age>` is counted.
export function briefText(result, now = new Date().toISOString()) {
  if (result.noHarness) return result.text;
  const lines = [];
  const apps = result.appWorktrees;
  if (apps?.entries?.length > 3) lines.push(appsLine(apps));
  else if (apps?.unavailable || apps?.entries?.length) section(lines, `app worktrees behind ${apps.ref ?? 'the default branch'}`, unavailableRows(apps) ?? apps.entries.map((e) => `  ${e.line}`));
  if (result.sessions?.length) section(lines, 'sessions', liveSessionLines(result.sessions).map((l) => `  ${l}`));
  if (result.you) section(lines, 'you', youRows(result.you));
  // Keep the project-wide data. A named reader who cannot operate the pump still sees its status.
  const reader = result.you?.actor && result.you.roles;
  const canRunPump = !reader || holds(reader, 'coordinator') || holds(reader, 'po');
  const moves = !canRunPump && Array.isArray(result.nextMoves)
    ? result.nextMoves.filter((m) => !m.command?.startsWith('hb pump ')) : result.nextMoves;
  if (moves && !(reader && moves.length === 0)) lines.push(...movesLines(moves));
  if (result.uiState) section(lines, 'ui', [uiStateText(result.uiState)]);
  if (result.monitor) lines.push(monitorLine(result.monitor), pumpLine(result.monitor, result.pumpStart, canRunPump));
  if (result.landingOverhead) lines.push(result.landingOverhead);
  if (result.privatePump) lines.push(canRunPump ? privatePumpLine(result.privatePump)
    : `pump on the private route ${result.privatePump.route}: the coordinator handles builds, refinement and landing`);
  if (result.retro) lines.push(retroLine(result.retro));
  if (result.retroWaiting) lines.push(...waitingLines(result.retroWaiting));
  section(lines, 'release', releaseRows(result.release));
  section(lines, 'implement guidance', result.implementGuidance.unavailable ? unavailableRows(result.implementGuidance) : [`  ${result.implementGuidance.configuration.provider}/${result.implementGuidance.configuration.model} ${result.implementGuidance.configuration.effort}: ${result.implementGuidance.guidance.observation} Recommendation: ${result.implementGuidance.guidance.recommendation} Evidence: ${result.implementGuidance.guidance.evidence}`]);
  section(lines, 'runs in progress', activeRows(result.runs.active, now));
  section(lines, 'runs to record', toRecordRows(result.runs.toRecord, now));
  if (result.lane) section(lines, 'lane:', laneRows(result.lane, now));
  if (result.landYes) section(lines, 'reviewed tasks the pump lands after a yes', landYesRows(result.landYes));
  if (result.pumpRequests) section(lines, 'open requests of the pump', result.pumpRequests.map((r) => `  ${r.tasks.join(' ')}: ${r.result}${waiting(r.since, now)}`));
  section(lines, 'task branches on another release', staleRows(result.staleBranches));
  if (result.backlog?.unavailable) lines.push(`unavailable: ${result.backlog.unavailable}`);
  else lines.push(result.backlog?.text ?? 'unavailable: the backlog part is missing');
  if (result.issues) section(lines, 'issues', issuesLines(result.issues, (since) => elapsed(since, now)));
  if (result.flow) section(lines, 'flow', unavailableRows(result.flow) ?? flowLines(result.flow).map((l) => `  ${l}`));
  section(lines, 'changed', changedRows(result.changed));
  section(lines, 'spend', spendRows(result.spend));
  if (result.quota) section(lines, 'quota', quotaRows(result.quota, result.profiles));
  if (result.profiles) section(lines, 'profiles', profileLines(result.profiles).map((l) => (l.startsWith(' ') ? l : `  ${l}`)));
  if (result.coverage) section(lines, 'test coverage', unavailableRows(result.coverage) ?? coverageLines(result.coverage));
  section(lines, 'rules', rulesRows(result.rules));
  section(lines, 'goals', [...goalsRows(result.goals), ...optimisationRows(result.optimisation)]);
  return lines.join('\n');
}
