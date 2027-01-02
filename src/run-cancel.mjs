// Cancels a run, retires one that never started or lost its process, and cleans up what it leaves behind.
import { runSelector, toolVersion } from './archon-cli.mjs';
import { runStep } from './run-step.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runRows } from '../components/backlog/lib/groom.mjs';
import { surfaceDrift } from './project.mjs';
import { exists, git, readJson } from './util.mjs';
import { homeCommand } from './engine-command.mjs';
import { currentWorkflow } from './names.mjs';
import { ACTIVE, taskIdInRun } from './task-launch.mjs';
import { adviceOf, lossOf, unsavedFiles } from './unsaved-files.mjs';
import { withRunHome } from './run-listings.mjs';
import { runArtifacts, runArtifactsOf } from './run-verify.mjs';
import { appendRunsLine, checkpointWork, conflictAnchor, deliveryLaunchOf, journalLines, settledRunLine, withRecordLock } from './verdict-recording.mjs';
import { recordInterrupted } from './run-stops.mjs';
import { pushRunHead, runRoute, taskScript } from './task-branch.mjs';
import { managedBuildBranch } from './run-prepare.mjs';
import { TERMINAL_RUN } from './run-resume.mjs';
import { STATUS_READ_MS, activeRelease, archonBin, archonEnv, archonJson, archonTry, ownerGone, resumeFirst, runHomeFor, runRelease, waitCommand } from './archon.mjs';
import { pauseMs } from './run-costs.mjs';

// The task a run works on: the id after "Backlog task" in its message, else its first word when that has the task-id
// form (taskIdInRun, as launch reads it), else null, so a run with no task such as a retrospective names none.
export function taskOf(run) {
  const named = String(run.user_message ?? '').match(/Backlog task (\S+)/);
  return named ? named[1] : taskIdInRun(run.user_message);
}

// Retire a settled run whose recorded artifacts are gone, so the brief stops asking for a check that cannot work. The
// journal line says only what is true: no verdict, no run record, no invented outcome. A readable provenance.json means
// the run can still be checked, so the call refuses toward hb run --check instead, unless that check cannot verify the
// run's release (runRelease, as checkRun reads it); the line's reason then quotes why. A paused run whose task is DONE or
// CLOSED is retired too, without the Archon read: its supervisor may be gone, and nothing is left to decide (DH-1532).
// A pending run with no execution owner and no current step, started over NEVER_STARTED_MS ago, never started: a pump
// stopped right after asking Archon for it (DH-1707). The limit is well above the 5-minute launch confirmation in
// src/detach.mjs, so a launch still being confirmed is never taken for one.
export const NEVER_STARTED_MS = 30 * 60 * 1000;
export function neverStarted(r, now = Date.now()) {
  const at = Date.parse(r?.started_at);
  return r?.status === 'pending' && !r.metadata?.execution_owner && !runStep(r)
    && Number.isFinite(at) && new Date(now).getTime() - at > NEVER_STARTED_MS;
}

// A pending run that never started is abandoned in Archon through the home that owns it, and retired only once Archon
// reads it back settled; an unreadable or still active status records nothing. A working folder that holds uncommitted
// files or ignored files at risk (unsavedFiles), or that cannot be read, refuses before the abandon, which would delete
// them (ABANDON_EFFECT).
function retirePending(project, run, id, by, why, now) {
  let found;
  try { found = runHomeFor(project, id); } catch (e) { throw new Error(`run ${id} cannot be read from Archon (${e.message}); nothing abandoned, nothing recorded`); }
  const bin = found?.bin ?? archonBin(project);
  const env = found?.home ? { ...archonEnv(found.version ?? undefined), ARCHON_HOME: found.home } : archonEnv(activeRelease(project));
  const detail = found?.detail ?? archonTry(bin, project, ['workflow', 'get', id, '--verbose', '--json'], STATUS_READ_MS, env);
  if (!detail || typeof detail !== 'object') throw new Error(`run ${id} cannot be read from Archon; nothing abandoned, nothing recorded`);
  if (!neverStarted(detail, now)) throw new Error(`run ${id} is ${detail.status ?? 'unknown'} in Archon and has an owner, a current step or a start under ${NEVER_STARTED_MS / 60000} minutes ago, so it may still start; nothing abandoned, nothing recorded`);
  const wt = typeof detail.working_path === 'string' ? detail.working_path : '';
  if (wt && fs.statSync(wt, { throwIfNoEntry: false })) {
    const loss = lossOf(unsavedFiles(project, wt, { timeout: STATUS_READ_MS }));
    if (loss) throw new Error(`run ${id}'s working folder ${wt} ${loss}; copy out what you need first; nothing abandoned, nothing recorded`);
  }
  const stop = archonTry(bin, project, ['workflow', 'abandon', id], STATUS_READ_MS, env);
  if (stop?.refused) throw new Error(stop.refused);
  const status = archonTry(bin, project, ['workflow', 'get', id, '--json'], STATUS_READ_MS, env)?.status ?? null;
  if (!TERMINAL_RUN.includes(status)) throw new Error(`run ${id} was asked to abandon, but Archon reports it ${status ?? 'unreadably'}, not settled; nothing recorded; run hb run --retire again once Archon reports it cancelled`);
  const line = { run: id, workflow: run.workflow_name ?? run.workflow ?? detail.workflow_name ?? null, retired: true, reason: why, by, retiredAt: new Date().toISOString(), archonStatus: status };
  appendRunsLine(project, line);
  return line;
}

// DH-2315: a paused hornbook-task run of an older version of `task` holds the checkout a fresh build needs, and after a
// scope change it can never resume (continuation.mjs). Its run branch's commits go to hb/task/<task> first (pushRunHead,
// as cancel delivers them); it is abandoned in its own Archon home, read back settled and retired, only when then no
// uncommitted file, no ignored file at risk (unsavedFiles) and no commit hb/task/<task> lacks is left. Returns the
// retirement line, or { refused: <why> } with nothing abandoned. A run of another task or workflow, not paused, of the
// current version or a --no-worktree run is refused.
export const SUPERSEDED = 'superseded: the task version changed';
export function clearOldPausedRun(project, id, { task, actor } = {}) {
  const refuse = (why) => ({ refused: why });
  const by = String(actor ?? '').trim();
  if (!by || by === '<you>') return refuse('no actor was named to record the retirement');
  let found;
  try { found = runHomeFor(project, id); } catch (e) { return refuse(`run ${id} cannot be read from Archon (${e.message})`); }
  const bin = found?.bin ?? archonBin(project);
  const env = found?.home ? { ...archonEnv(found.version ?? undefined), ARCHON_HOME: found.home } : archonEnv(activeRelease(project));
  const detail = archonTry(bin, project, ['workflow', 'get', id, '--verbose', '--json'], STATUS_READ_MS, env);
  if (!detail || typeof detail !== 'object') return refuse(`run ${id} cannot be read from Archon`);
  if (detail.status !== 'paused' || currentWorkflow(detail.workflow_name) !== 'hornbook-task') return refuse(`run ${id} is a ${detail.status ?? 'unknown'} ${detail.workflow_name ?? 'unknown'} run, not a paused hornbook-task run`);
  const named = taskOf(detail);
  if (!task || named !== task) return refuse(`run ${id} works on ${named ?? 'no task'}, not ${task ?? 'a named task'}`);
  const wt = typeof detail.working_path === 'string' ? detail.working_path : '';
  if (!wt || !exists(wt)) return refuse(`run ${id} has no worktree to read`);
  const dirs = ['--git-dir', '--git-common-dir'].map((flag) => git(wt, 'rev-parse', '--path-format=absolute', flag));
  if (!dirs.every((r) => r.ok)) return refuse(`run ${id}'s worktree ${wt} cannot be read with git`);
  if (dirs[0].stdout.trim() === dirs[1].stdout.trim() || fs.realpathSync(wt) === fs.realpathSync(project)) return refuse(`run ${id} works in ${wt}, not a linked run worktree (a --no-worktree run)`);
  let status;
  try { status = taskScript(project, ['status', task, '--no-fetch', '--json']); } catch (e) { return refuse(`task ${task} cannot be read (${String(e.message).split('\n')[0]})`); }
  const proof = deliveryLaunchOf(project, id);
  if (!proof?.version || !status?.version || proof.version === status.version) return refuse(`run ${id} is not shown to have started on an older version of ${task}`);
  const branch = git(wt, 'branch', '--show-current').stdout.trim();
  const head = git(wt, 'rev-parse', 'HEAD').stdout.trim();
  if (!branch || !head) return refuse(`run ${id}'s worktree ${wt} has no readable branch or head`);
  let route;
  try { route = runRoute(project); } catch (e) { return refuse(`the workflow route cannot be read (${e.message})`); }
  const pushed = pushRunHead(project, { id: task, head, runBranch: branch, status, route, proof });
  if (pushed.outcome === 'refused') return refuse(`its commits were not delivered to hb/task/${task}: ${pushed.reason}`);
  const loss = lossOf(unsavedFiles(project, wt, { timeout: STATUS_READ_MS }));
  if (loss) return refuse(`run ${id}'s worktree ${wt} ${loss}`);
  const left = git(project, 'rev-list', head, '--not', route.ref(`hb/task/${task}`));
  if (!left.ok || left.stdout.trim()) return refuse(left.ok ? `run ${id}'s branch ${branch} keeps commits hb/task/${task} lacks` : `run ${id}'s branch ${branch} cannot be compared with hb/task/${task}`);
  const stop = archonTry(bin, project, ['workflow', 'abandon', id], STATUS_READ_MS, env);
  if (stop?.refused) return refuse(stop.refused);
  const after = archonTry(bin, project, ['workflow', 'get', id, '--json'], STATUS_READ_MS, env)?.status ?? null;
  if (!TERMINAL_RUN.includes(after)) return refuse(`run ${id} was asked to abandon, but Archon reports it ${after ?? 'unreadably'}, not settled`);
  const line = { run: id, workflow: detail.workflow_name, retired: true, reason: SUPERSEDED, by, retiredAt: new Date().toISOString(), archonStatus: after };
  appendRunsLine(project, line);
  return { ...line, ...(pushed.outcome === 'pushed' && { delivered: pushed.commits }) };
}

// The run Archon names in its refusal of a start on a checkout another run holds (Archon 0.19.0, a start with --no-wait),
// or null: { run, status }. Archon may print a short id; a single listed row it begins resolves it.
const HOLD = /(?:Workflow already active on this path \(([a-z]+)\): \S+, run|This checkout is held by run) ([0-9a-f][0-9a-f-]{7,})/;
export function heldCheckout(text, rows = []) {
  const m = String(text ?? '').match(HOLD);
  if (!m) return null;
  const found = rows.filter((r) => typeof r?.id === 'string' && r.id.startsWith(m[2]));
  const row = found.length === 1 ? found[0] : null;
  return { run: row?.id ?? m[2], status: m[1] ?? row?.status ?? 'holding' };
}
// A fresh start a held checkout stopped (DH-2315): the holding run, its status and the command that clears it lead, so
// the pump's 300-character need line keeps them, and the reason hb did not clear it follows.
export const heldMessage = (run, status, task, actor, why) =>
  `${run} (${status}) holds the checkout ${task} needs, so no fresh run started; clear it with hb run --cancel ${run} --as ${actor ?? '<you>'}, then start again; hb did not clear it: ${why}`;

// Why a settled run's working folder cannot be retired away (DH-2163), or null: a linked run worktree holding uncommitted or
// untracked files, or commits no branch other than the one it has checked out (local or remote-tracking) contains, or one
// git cannot read. A missing folder holds nothing; a main checkout (a --no-worktree run) holds the person's work, not the run's.
function unsavedWork(project, id, wt) {
  if (!wt || !exists(wt)) return null;
  const save = 'commit them to another branch, push them, or copy them out, then run hb run --retire again; nothing recorded';
  const unreadable = `run ${id}'s working folder ${wt} cannot be read with git, so work kept only there is unknown; ${save}`;
  const dirs = ['--git-dir', '--git-common-dir'].map((flag) => git(wt, 'rev-parse', '--path-format=absolute', flag));
  if (!dirs.every((r) => r.ok)) return unreadable;
  const [own, common] = dirs.map((r) => r.stdout.trim());
  if (own === common || fs.realpathSync(wt) === fs.realpathSync(project)) return null;
  const dirty = git(wt, 'status', '--porcelain', '-z', '--no-renames', '--untracked-files=all');
  if (!dirty.ok) return unreadable;
  const files = dirty.stdout.split('\0').filter(Boolean).map((l) => l.slice(3));
  if (files.length) return `run ${id}'s working folder ${wt} holds ${files.length} uncommitted file${files.length === 1 ? '' : 's'} (${files.slice(0, 20).join(', ')}${files.length > 20 ? ', …' : ''}); ${save}`;
  const branch = git(wt, 'branch', '--show-current');
  if (!branch.ok) return unreadable;
  const name = branch.stdout.trim();
  const ahead = git(wt, 'rev-list', '--count', 'HEAD', '--not', ...(name ? [`--exclude=${name}`] : []), '--branches', '--remotes');
  if (!ahead.ok) return unreadable;
  const count = Number(ahead.stdout.trim());
  if (count) return `run ${id}'s working folder ${wt} holds ${count} commit${count === 1 ? '' : 's'} on ${name ? `branch ${name}` : 'a detached HEAD'} that no other branch contains; ${save}`;
  return null;
}

export function retireSettledRun(project, { runId, actor, reason, runs, now = Date.now(), stageOf = (task) => taskScript(project, ['show', task, '--json']).derived?.stage } = {}) {
  const id = String(runId ?? '');
  const by = String(actor ?? '').trim();
  const why = String(reason ?? '').trim();
  if (!by) throw new Error('--retire needs --as <host>:<name>: the actor deciding the retirement; nothing recorded');
  if (!why) throw new Error('--retire needs --reason "<why>": the reason the result cannot be inspected; nothing recorded');
  const run = (Array.isArray(runs) ? runs : []).find((r) => r.id === id);
  if (!run) throw new Error(`run ${id || '(none)'} is not one of this project's runs; nothing recorded`);
  const paused = run.status === 'paused';
  const pending = neverStarted(run, now);
  if (!TERMINAL_RUN.includes(run.status) && !paused && !pending) throw new Error(`run ${id} is ${run.status}, not settled; only a completed, failed or cancelled run, a paused run of a DONE or CLOSED task, or a pending run that never started (no execution owner, no current step, started over ${NEVER_STARTED_MS / 60000} minutes ago) can be retired; nothing recorded`);
  // A settled run retired only by an older hb, without archonStatus, is retired once more to record it (DH-2163),
  // but only while that old retirement is the last line naming the run (DH-2164).
  const mine = journalLines(project).filter((row) => row.run === id);
  const oldRetirement = (row) => settledRunLine(row)?.verdict === 'retired' && row.archonStatus === undefined;
  const again = TERMINAL_RUN.includes(run.status) && mine.length > 0 && oldRetirement(mine.at(-1));
  // A finished run that runRows reads as started again after its last end is judged only from that last start (DH-2168).
  // Read without retirement lines, which runRows counts as an end (DH-2315): the loop below judges them itself.
  const open = (rows) => { const st = runRows(rows.filter((row) => row.retired !== true)).runs.get(id); return Boolean(st?.started && !st.ended); };
  let from = 0;
  if (TERMINAL_RUN.includes(run.status) && open(mine)) for (from = mine.length; from > 0 && open(mine.slice(0, from)); from--);
  for (const row of mine.slice(from)) {
    const settled = settledRunLine(row);
    if (!settled || (again && oldRetirement(row))) continue;
    throw new Error(settled.verdict === 'retired'
      ? `run ${id} is already retired; nothing recorded`
      : `run ${id} is already recorded with verdict ${settled.verdict}; nothing recorded`);
  }
  if (pending) return retirePending(project, run, id, by, why, now);
  if (paused) {
    // listRuns rows (what hb run --retire passes) carry the task as `task`; raw Archon rows only in user_message.
    const task = typeof run.task === 'string' && run.task ? run.task : taskOf(run);
    let stage = null;
    if (task) {
      try { stage = stageOf(task); } catch (e) { throw new Error(`run ${id} is paused and its task ${task} cannot be read (${String(e.message).split('\n')[0]}); nothing recorded`); }
    }
    if (stage !== 'DONE' && stage !== 'CLOSED') throw new Error(`run ${id} is paused, not settled: its task ${task ?? '(none)'} is ${stage ?? 'unknown'}, and only a paused run of a DONE or CLOSED task can be retired; nothing recorded`);
    const line = { run: id, workflow: run.workflow_name ?? run.workflow ?? null, retired: true, reason: why, by, retiredAt: new Date().toISOString() };
    appendRunsLine(project, line);
    return line;
  }
  let detail;
  try { detail = withRunHome(project, id, () => archonJson(project, ['workflow', 'get', id, '--verbose'], STATUS_READ_MS)); }
  catch (e) { throw new Error(`run ${id} cannot be read from Archon (${e.message}); nothing recorded`); }
  if (!TERMINAL_RUN.includes(detail?.status)) throw new Error(`run ${id} is ${detail?.status ?? 'unreadable'} in Archon, not completed, failed or cancelled; nothing recorded`);
  if (!detail.transcript_path) throw new Error(`run ${id} has no transcript_path, so its artifacts cannot be located; nothing recorded`);
  const unsaved = unsavedWork(project, id, typeof detail.working_path === 'string' ? detail.working_path : '');
  if (unsaved) throw new Error(unsaved);
  const artifacts = runArtifacts(detail, id);
  const provenance = (() => { try { return readJson(path.join(artifacts, 'provenance.json'), null); } catch { return null; } })();
  let problems = [];
  if (provenance && typeof provenance === 'object' && !Array.isArray(provenance)) {
    const checked = runRelease(project, provenance, detail.checkout_baseline?.commit ?? null, conflictAnchor(project, id, detail));
    if (checked.release) throw new Error(`run ${id} has a readable provenance.json at ${artifacts}; its result can be checked: hb run --check ${id} --as ${by}; nothing recorded`);
    if (checked.incomplete) throw new Error(`run ${id} cannot be retired: ${checked.problems.join('; ')}; nothing recorded`);
    problems = checked.problems;
  }
  const line = { run: id, workflow: run.workflow ?? detail.workflow_name ?? null, retired: true, reason: problems.length ? `${why} (hb run --check cannot verify its release: ${problems.join('; ')})` : why, by, retiredAt: new Date().toISOString(), archonStatus: detail.status };
  appendRunsLine(project, line);
  return line;
}

// Archon's `workflow abandon` removes the run's worktree with its uncommitted files and keeps only the branch (DH-934).
// Every message that gives the command says so; each reader of such a message appends the advice text after it.
export const ABANDON_EFFECT = 'Archon\'s workflow abandon removes the run\'s worktree with any uncommitted files and keeps its branch.';
const ADVICE_LIMIT = 4000;
export const appendAdvice = (message, text) => (text ? `${message}. ${text}` : message);

// The command that releases a stale run, naming its owning home when that is not the effective base, so a run in another
// engine's home is abandoned there and not in the legacy store (DH-1152).
export function releaseCommand(bin, id, env, platform) {
  return `${homeCommand(bin, env?.ARCHON_HOME, platform)} workflow abandon ${runSelector(toolVersion(bin), id).join(' ')}`;
}

// The text of abandonAdvice: the lead sentences, what a look into the worktree found (unsavedFiles), then ABANDON_EFFECT.
const adviceText = (lead, look, wt) => adviceOf(lead, look, wt, ABANDON_EFFECT, ADVICE_LIMIT);

// The commits an advice names: the first 20, each cut to 120 characters, then a count of the rest. Bounded so the advice
// stays inside its 4000-character limit even with the delivery reason beside it.
const COMMITS_SHOWN = 20;
const COMMIT_WIDTH = 120;
const listCommits = (commits) => commits.slice(0, COMMITS_SHOWN)
  .map((c) => (c.length > COMMIT_WIDTH ? `${c.slice(0, COMMIT_WIDTH - 1)}…` : c)).join(', ')
  + (commits.length > COMMITS_SHOWN ? `, and ${commits.length - COMMITS_SHOWN} more` : '');

// Before hb cancels or abandons a managed task run, deliver the commits its run branch holds that hb/task/<task> lacks,
// with the failed-run delivery's launch-proof, claim and fast-forward rules. The branch comes from the worktree, else
// from the run's provenance, so a gone worktree is covered too. Never throws. Returns { note, delivery, unsafe }: note is
// the advice sentence (what was delivered or why not), delivery is that sentence for a cancel answer, and unsafe is true
// when a commit stays undelivered or a branch or route cannot be read. status is the task's parsed status when already
// read; undefined reads it here, bounded by timeout. claimUnknown marks a claim read that failed.
function deliverBeforeAbandon(project, id, detail, task, status, timeout, claimUnknown = false) {
  if (!task) return { note: '', delivery: '', unsafe: false };
  const taskBranch = `hb/task/${task}`;
  let route;
  try { route = runRoute(project); } catch (e) {
    return { note: `hb could not read the workflow route, so it could not deliver the run branch's commits to ${taskBranch}: ${String(e.message).slice(0, 300)}.`, delivery: '', unsafe: true };
  }
  let provenance = null;
  const artifacts = runArtifactsOf(detail, id);
  if (artifacts) try { provenance = readJson(path.join(artifacts, 'provenance.json'), null); } catch { /* no readable provenance */ }
  const wt = typeof detail.working_path === 'string' ? detail.working_path : '';
  const branch = (wt && exists(wt) ? git(wt, 'branch', '--show-current').stdout.trim() : '') || (typeof provenance?.branch === 'string' ? provenance.branch : '');
  if (!branch || !managedBuildBranch(branch, 'hornbook-task')) return { note: '', delivery: '', unsafe: false };
  const head = (wt && exists(wt) ? git(wt, 'rev-parse', 'HEAD').stdout.trim() : '')
    || git(project, 'rev-parse', '--verify', `refs/heads/${branch}^{commit}`).stdout.trim();
  if (!head) return { note: `hb could not read the run branch ${branch}, so it cannot tell which commits ${taskBranch} lacks.`, delivery: '', unsafe: true };
  let claim = status;
  let unknown = claimUnknown;
  if (claim === undefined) {
    try { claim = taskScript(project, ['status', task, '--no-fetch', '--json'], { timeout }); } catch { claim = null; unknown = true; }
  }
  const namedTask = String(provenance?.task ?? '').match(/^(?:Backlog task )?([A-Za-z][A-Za-z0-9]*-\d+)\b/)?.[1] ?? null;
  let pushed;
  try { pushed = pushRunHead(project, { id: task, head, runBranch: branch, status: claim, route, proof: deliveryLaunchOf(project, id), namedTask, claimUnknown: unknown }); }
  catch (e) {
    const note = `hb could not deliver the run branch ${branch}'s commits to ${taskBranch}: ${String(e.message).slice(0, 300)}.`;
    return { note, delivery: note, unsafe: true };
  }
  if (pushed.outcome === 'unchanged') return { note: '', delivery: '', unsafe: false };
  if (pushed.outcome === 'pushed') {
    const note = pushed.commits.length
      ? `hb delivered the run branch's commits to ${taskBranch}: ${listCommits(pushed.commits)}.`
      : `hb delivered the run branch's commits to ${taskBranch}.`;
    return { note, delivery: note, unsafe: false };
  }
  const reason = String(pushed.reason).slice(0, 600).replace(/[.;]\s*$/, '');
  // With no task-branch tip to diff from, name the run branch's head so the work is still identified (DH-1187).
  const headLine = pushed.commits.length ? '' : (() => {
    const line = git(project, 'log', '-1', '--format=%h %s', head).stdout.trim();
    return line ? ` Run branch ${branch} is at ${line}.` : '';
  })();
  const lacks = pushed.commits.length ? ` ${taskBranch} lacks: ${listCommits(pushed.commits)}.` : headLine;
  const note = `hb could not deliver the run branch's commits to ${taskBranch}: ${reason}.${lacks}`;
  return { note, delivery: note, unsafe: true };
}

// For a run Archon reports active, before hb names or runs `workflow abandon` on it: the commits its run branch holds
// that the task branch lacks are delivered, what a hornbook-task builder left uncommitted inside the task's claimed paths
// becomes a checkpoint on the run's own branch. Then, for a run of every workflow, a fresh look into its worktree lists what
// stays unsaved: the uncommitted files and the ignored files that cannot be made again, with sizes (unsavedFiles). Never
// throws. safe is true only when nothing is undelivered and the worktree is gone, or was read whole and holds no such file;
// a run, claim, status or folder that cannot be read, or one above entryLimit, is unsafe. Another workflow's worktree is
// never checkpointed, and its run in the project's own folder is always safe, because no abandon removes that folder.
export function abandonAdvice(bin, project, id, env, timeout, { entryLimit } = {}) {
  const lead = [];
  let wt = '';
  let delivery = '';
  try {
    const detail = archonTry(bin, project, ['workflow', 'get', id, '--verbose', '--json'], timeout, env);
    if (!detail || typeof detail !== 'object') return { safe: false, text: adviceText([`hb could not read run ${id} from Archon, so it cannot tell whether its worktree holds uncommitted files.`], null, wt), delivery };
    wt = typeof detail.working_path === 'string' ? detail.working_path : '';
    const build = currentWorkflow(detail.workflow_name) === 'hornbook-task';
    const task = build && String(detail.user_message ?? '').trim().match(/^Backlog task (\S+) /)?.[1];
    const hasWt = !!wt && !!fs.statSync(wt, { throwIfNoEntry: false });
    let safe = true;
    let status = null;
    let paths = null;
    let claimUnknown = false;
    if (task) {
      try { status = taskScript(project, ['status', task, '--no-fetch', '--json'], { timeout }); paths = status.claim?.paths ?? []; } catch (e) {
        safe = false;
        claimUnknown = true;
        lead.push(`hb could not read task ${task}'s claim (${String(e.message).slice(0, 300)}), so it saved nothing.`);
      }
      if (paths && hasWt) {
        let drift = false;
        try { drift = surfaceDrift(wt).length > 0; } catch { drift = true; }
        const branch = git(wt, 'branch', '--show-current').stdout.trim();
        const made = checkpointWork(wt, id, branch, { problems: drift ? ['surface changed in run: a generated harness file changed or cannot be read'] : [], paths });
        if (made?.commit) lead.push(`hb committed the run's uncommitted work as ${made.commit} on branch ${branch}.`);
        else if (made?.reason) lead.push(`hb made no checkpoint; ${made.reason}.`);
      }
    }
    // A cancel answers with the delivery note alone; the abandon advice carries it after the checkpoint sentence.
    const shipped = deliverBeforeAbandon(project, id, detail, task, status, timeout, claimUnknown);
    if (shipped.note) lead.push(shipped.note);
    delivery = shipped.delivery;
    if (shipped.unsafe) safe = false;
    if (!hasWt) return { safe, text: adviceText(lead, null, wt), delivery };
    const look = unsavedFiles(project, wt, { timeout, limit: entryLimit });
    if (!build && look.own) return { safe, text: adviceText(lead, null, wt), delivery };
    if (look.files.length && build && !task) lead.push('The run\'s message names no task, so hb could not tell which files its claim covers and saved nothing.');
    return { safe: safe && look.safe, text: adviceText(lead, look, wt), delivery };
  } catch (e) {
    return { safe: false, text: adviceText([`hb could not check run ${id}: ${String(e.message).slice(0, 300)}.`], null, wt), delivery };
  }
}

// DH-3019: what giving up a cut-off run would lose, said by this hb where the kept copy of an older release answers, which
// names no ignored file and uncommitted ones only for a build. before is a look ahead of that copy's work, checked one
// after its --check, which commits nothing: in both a build's files may still be saved. It only reads. '' for a run that
// is not cut off or loses nothing. Never throws. The text does not begin with `hb: `, because hb pump and hb lane read the
// last such line as the older copy's reason.
export function cutOffLoss(project, id, { before = false, checked = false } = {}) {
  let wt = '';
  try {
    let found;
    // Read twice: the owner may have finished between the state read and the process check.
    for (let reads = 0; reads < 2; reads += 1) {
      found = runHomeFor(project, id);
      if (!found) throw new Error('Archon did not answer about it');
      if (found.detail.status !== 'running' || !ownerGone(found.detail)) return '';
    }
    const { working_path: folder, workflow_name: workflow, metadata, user_message: message } = found.detail;
    wt = typeof folder === 'string' ? folder : '';
    if (!wt || !fs.statSync(wt, { throwIfNoEntry: false })) return '';
    const look = unsavedFiles(project, wt, { timeout: STATUS_READ_MS });
    if (look.own || look.safe) return '';
    const command = before
      ? `release it with: ${releaseCommand(found.bin, id, { ...archonEnv(found.version), ARCHON_HOME: found.home })}`
      : `give it up with the command ${waitCommand(id)} prints`;
    const build = currentWorkflow(workflow) === 'hornbook-task' && /^\s*Backlog task \S+ /.test(message ?? '');
    const saver = before ? 'The older hb that goes on from here' : checked && 'hb run --wait';
    const lead = saver && build ? [`${saver} may still save files inside the task's claimed paths.`] : [];
    return appendAdvice(`files at risk: run ${id} (${workflow}) is marked running but its owner, process ${metadata.execution_owner.pid} on this machine, has gone; ${resumeFirst(id, workflow)}${command}`, adviceText(lead, look, wt));
  } catch (e) {
    return `files at risk: hb could not tell what giving up run ${id} would lose: ${String(e.message).replace(/\s+/g, ' ').slice(0, 300)}. Look into its worktree${wt && ` ${wt}`} yourself before you give it up.`;
  }
}

// The command for a process that is not a child of Archon: cancel, then abandon a run still active, when abandonAdvice
// says that loses nothing, no uncommitted file and no ignored one, whatever the workflow. The run is read and its run
// branch's commits delivered before the cancel, so a cancel that succeeds still keeps the finished work; a delivery
// that fails never blocks or fails the cancel. Archon 0.13.2 refuses both for a foreground run whose own process still
// lives. Returns { status, text }: the status Archon then reports, or null, the advice text while the run is still
// active and only the delivery note once it is cancelled.
// Archon 0.20 answers not_stopped while an ended process is still listed, so that cancel is asked once more. Its
// no_owner_answered leads to the abandon only when the run's owner was on this machine and is gone (DH-2699). A run it is
// still starting is asked for again for START_CANCEL_MS on a person's cancel; one that has not begun then gives `starting`.
const START_CANCEL_MS = 30000;
export const stillStopping = (id) => `Archon is still stopping run ${id}; hb left the run and its folder alone; give hb run --cancel ${id} again in a moment`;
// Whether hb left this run while Archon was still stopping it, and nobody started it again since. The repeated command then
// asks Archon itself: the supervisor or the foreground command that asked first has ended by then.
export const leftStopping = (project, id) => journalLines(project).findLast((r) => r.run === id && (r.launch || r.leftStopping))?.leftStopping === true;
export function cancelRun(bin, project, id, env, timeout, { explicit = false, wait = pauseMs } = {}) {
  let note = '';
  try {
    const before = archonTry(bin, project, ['workflow', 'get', id, '--json'], timeout, env);
    const task = String(before?.user_message ?? '').trim().match(/^Backlog task (\S+)/)?.[1];
    const managed = before && task && currentWorkflow(before.workflow_name) === 'hornbook-task';
    // The provenance fallback needs the artifacts folder only a verbose read names; read it only when the worktree
    // cannot give the run branch.
    const detail = managed && !(typeof before.working_path === 'string' && exists(before.working_path))
      ? archonTry(bin, project, ['workflow', 'get', id, '--verbose', '--json'], timeout, env) ?? before
      : before;
    if (managed) note = deliverBeforeAbandon(project, id, detail, task, undefined, timeout).delivery;
  } catch { /* a cancel never waits on the delivery */ }
  const ask = () => archonTry(bin, project, ['workflow', 'cancel', id], timeout, env);
  let cancel = ask();
  const until = performance.now() + START_CANCEL_MS;
  while (explicit && cancel?.code === 'starting' && performance.now() < until) {
    wait(2000);
    cancel = ask() ?? cancel;
  }
  if (cancel?.code === 'not_stopped') {
    wait(2000);
    // A second ask without an answer leaves the first refusal standing.
    cancel = ask() ?? cancel;
  }
  const read = () => archonTry(bin, project, ['workflow', 'get', id, '--json'], timeout, env)?.status ?? null;
  let status = read();
  // Without an answer to a repeated command the run Archon was still stopping stays as it is, but only while something can
  // still be stopping it: its status cannot be read, or its recorded process is not known to be gone (DH-3159).
  if (!cancel && !TERMINAL_RUN.includes(status) && leftStopping(project, id)) {
    const seen = archonTry(bin, project, ['workflow', 'get', id, '--verbose', '--json'], timeout, env);
    if (!seen?.status || (seen.metadata?.execution_owner && !ownerGone(seen))) return { status, text: appendAdvice(stillStopping(id), note), stopping: true };
    status = seen.status;
  }
  // Archon 0.21 may still be stopping the run in a process that carries another run too. Until it has ended, hb neither
  // saves its worktree nor abandons it (DH-3135).
  if (cancel?.runs?.some((run) => run.runId === id && run.stop === 'stopping')) {
    while (!TERMINAL_RUN.includes(status) && performance.now() < until) {
      wait(2000);
      status = read() ?? status;
    }
    if (!TERMINAL_RUN.includes(status)) {
      try { if (!leftStopping(project, id)) appendRunsLine(project, { run: id, leftStopping: true, at: new Date().toISOString() }); } catch { /* the answer below is true all the same */ }
      return { status, text: appendAdvice(stillStopping(id), note), stopping: true };
    }
  }
  const ownerless = cancel?.code === 'no_owner_answered' && ACTIVE.includes(status)
    && ownerGone(archonTry(bin, project, ['workflow', 'get', id, '--verbose', '--json'], timeout, env));
  // Archon 0.20 refuses to cancel a paused run and points to abandon, so a person's cancel goes on to it.
  if (cancel?.refused && !ownerless && !(explicit && status === 'paused')) return { status, text: appendAdvice(cancel.refused, note), ...(cancel.code === 'starting' && { starting: true }) };
  let text = '';
  const unresolved = (state) => ACTIVE.includes(state) || (explicit && state === 'paused');
  if (unresolved(status)) {
    const advice = abandonAdvice(bin, project, id, env, timeout);
    text = advice.text;
    if (advice.delivery) note = advice.delivery;
    if (advice.safe) {
      const stop = archonTry(bin, project, ['workflow', 'abandon', id], timeout, env);
      if (stop?.refused) return { status, text: appendAdvice(stop.refused, text) };
      status = read();
    }
  }
  return { status, text: unresolved(status) ? text : note };
}

// hb pump's release of a stale run (DH-1972): in the run's own engine home, abandonAdvice saves its work first, and
// only when that answers safe, so no uncommitted or ignored file would be lost, is the run abandoned; once Archon reads
// it back settled, the run journal gets its interrupted line, so the pump sees the build or groom as stopped from
// outside. A run no longer stale is left alone. Never throws.
// The whole release runs under the run's record lock and reads the run first under it (DH-2439): a run that ended on its own
// while the pump looked at it, or while it waited for its supervisor's lock, is neither saved, abandoned nor recorded over.
// Answers { released, text }, with ended: true for such a run; text is the advice text, which names the undelivered commits or unsaved files.
export async function releaseStaleRun(project, runId, actor, { timeout = STATUS_READ_MS } = {}) {
  try {
    const found = runHomeFor(project, runId, { timeout });
    const bin = found?.bin ?? archonBin(project);
    const env = found ? { ...archonEnv(found.version), ARCHON_HOME: found.home } : archonEnv();
    const get = () => archonTry(bin, project, ['workflow', 'get', runId, '--verbose', '--json'], timeout, env);
    return await withRecordLock(project, runId, async () => {
      const first = get();
      if (TERMINAL_RUN.includes(first?.status)) return { released: false, ended: true, text: `run ${runId} ended on its own (Archon shows it ${first.status}) while this pump looked at it, so hb released nothing.` };
      if (!ACTIVE.includes(first?.status)) return { released: false, text: `Archon reports run ${runId} as ${first?.status ?? 'unreadable'}, so hb released nothing.` };
      // The pump read its list at the start of the cycle; a run resumed by hand since then has a live owner again.
      if (!ownerGone(first)) return { released: false, text: `run ${runId} is no longer shown with a gone owner process on this machine, so hb released nothing.` };
      const advice = abandonAdvice(bin, project, runId, env, timeout);
      if (!advice.safe) return { released: false, text: advice.text };
      const stop = archonTry(bin, project, ['workflow', 'abandon', runId], timeout, env);
      if (stop?.refused) return { released: false, text: stop.refused };
      const detail = get();
      if (!TERMINAL_RUN.includes(detail?.status)) return { released: false, text: `hb asked Archon to abandon run ${runId}, but Archon reports it ${detail?.status ?? 'unreadably'}, not settled, so nothing was recorded. ${advice.text}` };
      recordInterrupted(project, runId, detail, actor, { cause: 'its owner process on this machine is gone' });
      return { released: true, text: advice.text };
    });
  } catch (e) {
    return { released: false, text: `hb could not release run ${runId}: ${String(e.message).slice(0, 300)}.` };
  }
}

// The numbers of the processes that have the run's folder as their working folder; null when hb cannot tell.
export function leftoversIn(project, dir) {
  if (typeof dir !== 'string' || !dir || process.platform !== 'linux' || path.resolve(dir) === path.resolve(project)) return null;
  let root, names;
  try { root = fs.realpathSync(dir); names = fs.readdirSync('/proc').filter((n) => /^\d+$/.test(n) && Number(n) !== process.pid); } catch { return null; }
  return names.filter((n) => { try { const c = fs.readlinkSync(`/proc/${n}/cwd`); return c === root || c.startsWith(root + path.sep); } catch { return false; } });
}

// hb's own read-only check, after a stop, for processes left in the run's working folder (Linux: /proc): the result a stop
// prints instead of "process cleanup unconfirmed" when it can say. It ends nothing. A run that works in the project folder
// itself is not checked, because every shell open there would count.
export function cleanupResult(bin, project, id, env, timeout) {
  const dir = archonTry(bin, project, ['workflow', 'get', id, '--json'], timeout, env)?.working_path;
  const left = leftoversIn(project, dir);
  if (!left) return unconfirmedCleanup(typeof dir === 'string' && dir ? dir : undefined);
  return left.length ? `process cleanup incomplete: ${left.length} process(es) still have ${dir} as their working folder (pid ${left.join(', ')}); hb ended none of them`
    : `process cleanup confirmed: no process hb can read has ${dir} as its working folder`;
}

// The one command a person runs to look for leftovers when hb's own check cannot say: the processes whose working folder is
// the run's folder (lsof, when available and the folder is known), else the process list. Returned as an argv so the line and test use the
// same words. shortcut: a Windows process list names no working folder, upgrade when hb reads them there.
export function leftoverCommand(dir, platform = process.platform) {
  if (platform === 'win32') return ['tasklist', '/v'];
  const hasLsof = (process.env.PATH ?? '').split(path.delimiter).some((entry) => {
    try { const file = path.join(entry || '.', 'lsof'); fs.accessSync(file, fs.constants.X_OK); return fs.statSync(file).isFile(); } catch { return false; }
  });
  return dir && hasLsof ? ['lsof', '-a', '-d', 'cwd', '+D', dir] : ['ps', '-eo', 'pid,ppid,etime,args'];
}

// The line every stop path prints when the check could not run: still unconfirmed, and how to check by hand.
export function unconfirmedCleanup(dir, platform = process.platform) {
  const word = (a) => platform === 'win32' ? a : (/^[a-zA-Z0-9_.,/+:-]+$/.test(a) ? a : `'${a.replaceAll("'", "'\\''")}'`);
  return `process cleanup unconfirmed; to look for leftovers run: ${leftoverCommand(dir, platform).map(word).join(' ')}`;
}
