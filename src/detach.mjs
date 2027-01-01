// hb run --detach: starts a run under a supervisor process that outlives the command, confirms the run and prints its id.
// The supervisor starts outside the launcher's process tree, runs `archon workflow run`, appends one launch line to the
// state folder's runs.jsonl once Archon names the run, writes a heartbeat and a spend-check line to its log while the run
// goes, and enforces the spend limits. When the run ends it records the result through the verified check, with the
// launch's actor when one was given; the verdict line is written only once the receipts are in, so a run whose supervisor
// died partway is still unrecorded and a later hb run --check or hb pump finishes it.
import { operatorCli } from './archon-cli.mjs';
import { spawn } from 'node:child_process';
import { createHmac, randomBytes } from 'node:crypto';
import net from 'node:net';
import { localSocket } from './local-socket.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ACTIVE, activeRelease, archonBin, archonEnv, archonJson, archonTry, gone, goneAnswer, ownerGone, RUN_ID, runHomeFor, STATUS_READ_MS } from './archon.mjs';
import { pausedAnswer, statusAsker } from './run-wait.mjs';
import { checkSpend, liveLimits } from './run-costs.mjs';
import { dropOwnerNote, noteRunOwner } from './run-owner-note.mjs';
import { ABANDON_EFFECT, appendAdvice, cancelRun, cleanupResult, clearOldPausedRun, heldCheckout, heldMessage, leftoversIn, leftStopping, stillStopping, taskOf, unconfirmedCleanup } from './run-cancel.mjs';
import { endedHold } from './ended-hold.mjs';
import { giveUpInstead, prepareRecovery, TERMINAL_RUN } from './run-resume.mjs';
import { resolveTaskLaunch } from './run-start.mjs';
import { otherEngineTaskRows, checkBuildCapacity, continuedSignInStop, prepareRun } from './run-prepare.mjs';
import { prepareMessage, removeMessageFile, removeTempDir, restoreMessageFile, runMessageRoute } from './run-preflight.mjs';
import { projectSleeps, quotaWatcher } from './run-stops.mjs';
import { sleepWatch } from './run-sleep.mjs';
import { appendRunsLine, checkRun, claudeConfigOf, journalLines, lastAttemptOf, launchLine, recordedHere, withRecordLock, writeDeliveryLine } from './verdict-recording.mjs';
import { runArtifacts, runArtifactsOf } from './run-verify.mjs';
import { forgetSavedListing } from './run-listings.mjs';
import { withArchonHome } from './archon-home.mjs';
import { cleanFinished } from './clean-finished.mjs';
import { retireRun } from './clean.mjs';
import { TRYOUT } from './tryout.mjs';
import { INTEGRATE, bindLaunch, settleLaunch } from './integrate.mjs';
import { DETACHED, endTree } from '../components/backlog/lib/process-tree.mjs';
import { currentWorkflow, statePath } from './names.mjs';
import { lockBaseView, restoreBaseView } from './archon-gitconfig.mjs';
import { processStart } from './retrospect.mjs';
import { withProgress } from './progress.mjs';
import { memoryTmpFor } from './run-memory-tmp.mjs';
import { runSpend, spendStop } from './limits.mjs';
import { accounting } from './costs.mjs';
import { interruptedOf } from './run-interrupted.mjs';
import { boundaryCommand, boundaryExec, boundaryRunEnv, boundaryStartArgs, boundaryStatus, boundaryArtifactParts, finishBoundary, startBoundary } from './step-boundary.mjs';
import { KEY_VAR, startKeyHelper } from './step-boundary-claude.mjs';
import { builderRoot, compiled, startEnv } from './identity.mjs';
import { isMain, markTempOwner } from './util.mjs';

import { admitBuild } from './launch-reservations.mjs';
import { beginTaskAttempt, deferredLaunch, handoffTaskAttempt, launchTaskId, matchingTaskRun, printedRun as idInLog, spawnTaskArchon, takeTaskLaunchLock, taskLaunchInventory } from './task-launch.mjs';

const HERE = compiled ? path.join(builderRoot, 'src/detach.mjs') : fileURLToPath(import.meta.url);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
// How long a launch may take to be confirmed. It only guesses how fast Archon names a run: on a busy machine Archon's own
// store has waited over 40 seconds, so the limit is generous; a supervisor that exits ends the wait at once (DH-695).
const CONFIRM_MS = 300000;
const proof = (token, challenge, status) => createHmac('sha256', token).update(`${challenge}:${status}`).digest('hex');
// The mark that the cancel itself stopped the run has a proof of its own, so the status-only proof above stays exactly as
// an older caller checks it (DH-2165).
const cancelProof = (token, challenge, status) => createHmac('sha256', token).update(`${challenge}:${status}:stopped-by-cancel`).digest('hex');

// When no supervisor answers, a run Archon shows as running whose process is gone gets the way on
// (DH-1969, DH-2801); a paused run keeps the reason and gains its ways out (DH-2185); any other run, or one that cannot be read,
// keeps the reason. A paused hornbook-task run of an older task version is cleared instead when nothing in it can be lost
// (DH-2315): the answer is then the cancel outcome, not an Error; when hb does not clear it, the reason says why.
function noSupervisor(project, run, actor, reason) {
  try {
    const found = runHomeFor(project, run);
    const detail = found ? withArchonHome(found, () => archonJson(project, ['workflow', 'get', run], STATUS_READ_MS)) : archonJson(project, ['workflow', 'get', run], STATUS_READ_MS);
    if (detail?.status === 'running' && ownerGone(detail)) return new Error(goneAnswer(run, detail.workflow_name, actor));
    if (detail?.status === 'paused') {
      if (currentWorkflow(detail.workflow_name) === 'hornbook-task') {
        const cleared = clearOldPausedRun(project, run, { task: taskOf(detail), actor });
        if (!cleared.refused) return { run, status: cleared.archonStatus, cleanup: 'unknown', retired: cleared, text: `run ${run} started on an older version of its task, so hb handed its commits to the task branch and abandoned it (${cleared.reason})` };
        reason = `${reason}; hb did not clear it: ${cleared.refused}`;
      }
      return new Error(pausedAnswer(project, run, detail, found, actor, reason));
    }
  } catch { /* the reason alone */ }
  return new Error(reason);
}
// Nobody listens on the supervisor's socket of a run started here (DH-2790): a paused build or groom is given up as its
// supervisor would do it, in the home that holds it and under its record lock, so a resume, an answer or a check that
// holds the run ends first and the status is read again after it. A run whose supervisor ended with a cancel Archon refused,
// as it does for a run just being started, is asked for again (DH-2857), and so is a run hb left while Archon was still
// stopping it, which may have no launch line (DH-3135). Any other run gets noSupervisor's answer.
async function giveUpUnwatched(project, run, launch, actor, reason) {
  const answer = () => noSupervisor(project, run, actor, reason);
  let found, bin, env;
  try {
    found = runHomeFor(project, run);
    bin = found?.bin ?? archonBin(project);
    env = found ? { ...archonEnv(found.version), ARCHON_HOME: found.home } : archonEnv();
  } catch { return answer(); }
  const left = leftStopping(project, run);
  const cancelled = left || journalLines(project).some((r) => r.run === run && r.cancelLaunch === launch);
  const read = () => archonTry(bin, project, ['workflow', 'get', run, '--json'], STATUS_READ_MS, env);
  // Archon was still stopping it when an earlier cancel gave up waiting, and it has ended since (DH-3135).
  const { status: now } = (cancelled && read()) || {};
  if (TERMINAL_RUN.includes(now)) return cancelOutcome(run, now, cleanupResult(bin, project, run, env, STATUS_READ_MS));
  const ours = () => {
    const detail = read();
    if (cancelled && ACTIVE.includes(detail?.status) && !ownerGone(detail)) return detail;
    return detail?.status === 'paused' && (left || ['hornbook-task', 'hornbook-groom'].includes(currentWorkflow(detail.workflow_name))) ? detail : null;
  };
  const before = ours();
  if (!before) return answer();
  return withRecordLock(project, run, async () => {
    const detail = ours();
    if (detail?.status !== before.status) return noSupervisor(project, run, actor, `${reason}; run ${run} is no longer ${before.status}, so hb left it alone`);
    // A build of an older task version is retired as well, so that route goes first, but not while Archon still stops the run.
    const cleared = detail.status === 'paused' && !left ? answer() : null;
    if (cleared && !(cleared instanceof Error)) return cleared;
    const { status, text, starting, stopping } = cancelRun(bin, project, run, env, STATUS_READ_MS, { explicit: true });
    if (status === 'paused' && !stopping) return new Error(`${pausedAnswer(project, run, detail, found, actor, `${reason}; hb did not give the run up`)} ${text.replace(ABANDON_EFFECT, '')}`.trim());
    if ((status === 'cancelled' || stopping) && !cancelled) appendRunsLine(project, { run, cancelLaunch: launch, cancelledBy: actor && actor !== '<you>' ? actor : 'name not supplied', at: new Date().toISOString() });
    return cancelOutcome(run, status, cleanupResult(bin, project, run, env, STATUS_READ_MS), text, false, starting, stopping);
  });
}
const unsupervised = (answer) => { if (answer instanceof Error) throw answer; return answer; };

// A live connection, rather than a PID, identifies the supervisor even if an old PID has been reused. A run continued by
// a later recovery has more than one launch line; the latest is the supervisor that is watching it now.
export async function cancelDetached(project, run, { actor = '<you>' } = {}) {
  // hb run --retire settles a run Archon reports pending with no owner, which no supervisor will ever answer (DH-1707).
  const retire = `; a run Archon reports pending with no owner is settled with hb run --retire ${run} --as <you> --reason "<why>"`;
  let lines;
  try { lines = fs.readFileSync(statePath(project, 'runs.jsonl'), 'utf8').split('\n').map((line) => { try { return JSON.parse(line); } catch { return null; } }).filter((line) => line?.launch && line.run === run); }
  catch { return unsupervised(noSupervisor(project, run, actor, `no launch journal for this run${retire}`)); }
  const line = lines.at(-1);
  if (!line && leftStopping(project, run)) return unsupervised(await giveUpUnwatched(project, run, null, actor, 'supervisor ownership is missing'));
  if (!line || line.host !== os.hostname() || !/^[a-f0-9]{24}$/.test(line.token)) return unsupervised(noSupervisor(project, run, actor, `supervisor ownership is missing, ambiguous or remote${retire}`));
  const { token } = line;
  const at = localSocket(token, { probe: true });
  if (!at) return unsupervised(await giveUpUnwatched(project, run, line.launch, actor, 'cannot confirm supervisor cancellation: no listener'));
  const challenge = randomBytes(24).toString('hex');
  return new Promise((resolve, reject) => {
    const socket = net.createConnection(at);
    let response = '';
    const timer = setTimeout(() => socket.destroy(new Error('supervisor acknowledgement timed out')), 120000);
    socket.on('connect', () => socket.write(JSON.stringify({ run, challenge, actor }) + '\n'));
    socket.on('data', (data) => { response += data; if (response.length > 65536) socket.destroy(new Error('invalid supervisor acknowledgement')); });
    socket.on('error', (err) => {
      clearTimeout(timer);
      // Only a socket nobody listens on shows that the supervisor has ended; one that is slow to answer may still act.
      const ended = ['ECONNREFUSED', 'ENOENT'].includes(err.code);
      const answer = (reason) => (ended ? giveUpUnwatched(project, run, line.launch, actor, reason) : noSupervisor(project, run, actor, reason));
      Promise.resolve(answer(`cannot confirm supervisor cancellation: ${err.message}`)).then(unsupervised).then(resolve, reject);
    });
    socket.on('end', () => {
      clearTimeout(timer);
      try {
        const result = JSON.parse(response);
        if (result.proof !== proof(token, challenge, result.status)) throw new Error('cancellation was not confirmed');
        const stopped = result.stoppedByCancel === true;
        if (stopped && result.cancelProof !== cancelProof(token, challenge, result.status)) throw new Error('cancellation was not confirmed');
        // The text, like the cleanup line, is the supervisor's own words: kept only as a string of a bounded size.
        resolve(cancelOutcome(run, result.status, /^process cleanup (?:(?:confirmed|incomplete): |unconfirmed; to look for leftovers run: )[\s\S]*$/.test(result.cleanup) ? result.cleanup : undefined,
          typeof result.text === 'string' && result.text.length <= 4000 ? result.text : undefined, stopped, result.starting === true, result.stopping === true));
      } catch (err) { reject(err.ended ? err : new Error(`cannot confirm supervisor cancellation: ${err.message}`)); }
    });
  });
}
// What a proven supervisor answer means (DH-660). Only `cancelled` is a confirmed cancellation. `failed` or `completed`
// is a run that had ended under another name; the command still fails, because nothing here confirms the process
// cleanup, but its message says what is true (the `ended` mark keeps it from being worded as an unconfirmed
// cancellation). A run Archon still reports active, or no status at all, is the unconfirmed case; the supervisor's advice
// text (what it saved, what is left, what abandon does, DH-934) follows its message, and an empty text adds nothing. A
// confirmed cancellation carries the delivery note of the commits its run branch held, when the supervisor gave one.
// A proven `stopped` mark on a `failed` answer is the cancel's own stop mid-step (DH-2165): it says so, and still fails.
// `starting` is a run Archon had not begun when the cancel gave up asking (DH-2857); `stopping` is one it was still
// stopping when the cancel gave up waiting (DH-3135).
export function cancelOutcome(run, status, result, text, stopped = false, starting = false, stopping = false) {
  const cleanup = result ?? unconfirmedCleanup();
  if (status === 'cancelled') return { run, status, cleanup: result ?? 'unknown', ...(text ? { text } : {}) };
  if (stopped && status === 'failed') {
    throw Object.assign(new Error(`the cancel stopped run ${run}: Archon reports it failed, not cancelled; ${cleanup}`), { ended: true });
  }
  if (status === 'failed' || status === 'completed') {
    throw Object.assign(new Error(`the run had already ended as ${status}: Archon reports run ${run} ${status}, not cancelled; ${cleanup}`), { ended: true });
  }
  if (stopping) throw Object.assign(new Error(text || stillStopping(run)), { ended: true });
  if (starting) throw Object.assign(new Error(`run ${run} is still being started, so nothing was changed; the same command works in a moment`), { ended: true });
  throw new Error(appendAdvice(`Archon reports ${status ?? 'no status'}; ${cleanup}; check run ${run}`, text));
}
// The verdicts that settle one try of a run in runs.jsonl.
const RECORDED = ['passed', 'blocked', 'cancelled', 'continued'];
// The timing of the supervisor and the confirmation; the tests shorten them.
const TIMING = { confirmMs: CONFIRM_MS, pollMs: 250, heartbeatMs: 30000, spendMs: 15000, readMs: 60000 };

// Whether a status read names the task the launch asked for: the message begins with the task id, or with "Backlog task".
function namesTask(detail, task) {
  if (task === undefined) return true;
  const words = String(detail.user_message ?? '').trim().split(/\s+/);
  return (words[0] === 'Backlog' && words[1] === 'task' ? words[2] : words[0]) === task;
}

// The supervisor's own pid, from the line it writes as soon as it starts; null before that line.
function supervisorPidIn(log) {
  try { return Number(fs.readFileSync(log, 'utf8').match(/supervisor-pid (\d+)/)?.[1]) || null; } catch { return null; }
}

// What the follower wrote last about a start, a resume or an adoption Archon did not take: the whole refusal line, only
// for exit code 2, or the reason of another failure, led by a colon to follow hb's own words.
function launchAnswer(engine, log) {
  let refused = null, reason = '';
  if (operatorCli(engine)) try {
    const text = fs.readFileSync(log, 'utf8');
    const line = text.match(/^Archon (?:refused|failed): .+$/gm)?.at(-1) ?? '';
    if (line.startsWith('Archon failed')) reason = line.slice('Archon failed'.length);
    else if (/^archon exited 2$/m.test(text)) refused = line || null;
  } catch { /* no log, no words */ }
  return { refused, reason };
}

// Whether the supervisor has written the line that Archon exited. The supervisor may stay alive after that to record
// the ended run, so a launcher or recovery that needs Archon's end reads this instead of the supervisor's liveness.
const archonExitedIn = (log) => {
  try { return /^archon exited /m.test(fs.readFileSync(log, 'utf8')); } catch { return false; }
};

// Starts the supervisor outside this launcher's process tree. On POSIX a short-lived stager reads the spec, starts the
// supervisor detached with its own session and process group, and exits, so the supervisor is reparented and a kill of the
// launcher's tree (a parent walk, its shell or a queue) never reaches it. It waits for the supervisor to take the launch
// attempt over before it exits, so the attempt never names the stager's dead pid while Archon starts. The stager runs
// without NODE_OPTIONS, which some setups use to preload code that would end it; the supervisor gets that value back.
// Windows keeps the direct spawn: it has no reparenting, and its job object already keeps the child detached.
const STAGER = `const { spawn } = require('node:child_process');
let spec = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (d) => { spec += d; });
process.stdin.on('error', () => process.exit(1));
process.stdin.on('end', () => {
  const env = { ...process.env };
  const options = env.HB_STAGE_NODE_OPTIONS;
  delete env.HB_STAGE_NODE_OPTIONS;
  if (options) env.NODE_OPTIONS = options; else delete env.NODE_OPTIONS;
  const child = spawn(process.execPath, [process.argv[1], '--supervise'], { stdio: ['pipe', 'inherit', 'inherit', 'ipc'], detached: true, windowsHide: true, env });
  child.stdin.on('error', () => {});
  child.on('message', () => process.exit(0));
  child.on('exit', () => process.exit(0));
  child.stdin.end(spec);
});`;
function startSupervisor(project, given, log) {
  // The supervisor records the run's result, so it keeps the route key of the pump that started it (DH-2616).
  const env = { ...given, ...(process.env.HB_PUMP_ROUTE && { HB_PUMP_ROUTE: process.env.HB_PUMP_ROUTE }) };
  const fd = fs.openSync(log, 'a');
  try {
    if (process.platform === 'win32') return spawn(process.execPath, [HERE, '--supervise'], { cwd: project, env, ...startEnv(env), detached: true, windowsHide: true, stdio: ['pipe', fd, fd] });
    const stager = { ...env, HB_STAGE_NODE_OPTIONS: env.NODE_OPTIONS ?? '' };
    delete stager.NODE_OPTIONS;
    return spawn(process.execPath, ['-e', STAGER, HERE], { cwd: project, env: stager, ...startEnv(stager), detached: true, windowsHide: true, stdio: ['pipe', fd, fd] });
  } finally { fs.closeSync(fd); }
}


// Starts the supervisor with the spec on its stdin and waits for the run to be confirmed, without retrying. Returns
// { noWork } when nothing launches, { error } with one reason when the launch is not confirmed, or { started } with the
// run's id. The spawn environment carries the provider token; the spec does not.
export async function launchDetached(project, workflow, message, opts = {}) {
  const id = launchTaskId(workflow, opts.task, message);
  if (!id) return startDetached(project, workflow, message, opts);
  const inventory = (timeout = () => undefined, keep) => taskLaunchInventory(project, id, (dir, args) => {
    const answer = archonJson(dir, args, timeout());
    keep?.set(JSON.stringify(args), answer);
    return answer;
  });
  let release, place, result;
  // DH-2315: the paused hornbook-task runs of this task this launch cleared, and whether a refused start was retried.
  const retired = opts.retired ?? [];
  try {
    // A handoff already holds the project launch reservation (DH-1173); it is the one this launch runs under.
    release = opts.reserved === true ? () => {} : takeTaskLaunchLock(project, id, opts.actor, 'launch');
    await opts.revalidate?.();
    const guard = { id, inventory, reserveRefresh: release.reserveRefresh,
      revalidateSource: !!opts.revalidate, release: () => { place?.(); release(); } };
    const check = pending => {
      // The run lists this check reads, by arguments: the preparation that follows reuses them (DH-1493). Reads after
      // naming go through `inventory` itself and are always fresh.
      guard.listings = new Map();
      const state = resolveTaskLaunch(project, id, opts.actor, () => inventory(undefined, guard.listings));
      if (state.pending) throw deferredLaunch(state.pending);
      const active = opts.reserved ? null : activeRelease(project);
      guard.rows = active ? state.rows.concat(otherEngineTaskRows(project, id, active)) : state.rows;
      const conflict = matchingTaskRun(guard.rows, id, opts.actor);
      const holder = conflict && guard.rows.find((row) => row.id === conflict.run);
      // A paused build of this task holds its checkout: hb clears it when it started on an older task version and nothing
      // in it can be lost, and otherwise names it in a failure that is not deferred (DH-2315).
      if (holder?.status === 'paused' && currentWorkflow(holder.workflow_name) === 'hornbook-task' && currentWorkflow(workflow) === 'hornbook-task') {
        const cleared = clearOldPausedRun(project, holder.id, { task: id, actor: opts.actor });
        if (cleared.refused || retired.some((line) => line.run === holder.id)) throw heldCheckoutError(heldMessage(holder.id, holder.status, id, opts.actor, cleared.refused ?? 'it was cleared and is still listed paused'));
        retired.push(cleared);
        return check(pending);
      }
      if (conflict) throw deferredLaunch(conflict.reason);
      if (pending) {
        checkBuildCapacity(project, id, active, guard, pending);
        guard.capacityChecked = true;
      }
    };
    guard.check = () => {
      if (!opts.reserved && currentWorkflow(workflow) === 'hornbook-task') place = admitBuild(project, id, opts.actor, check, guard.log);
      else check();
    };
    result = await startDetached(project, workflow, message, opts, guard);
  } catch (error) {
    if (error.launchDeferred) return { error: error.message, deferred: true };
    if (error.heldCheckout) return { error: error.message };
    throw error;
  } finally { place?.(); release?.(); }
  // Archon refused the start for a run it named and hb cleared that run: the start is made once more, from the beginning,
  // so the fresh run is prepared from the task branch that now holds the delivered commits.
  if (result?.clearedHolder) {
    retired.push(result.clearedHolder);
    if (opts.heldRetry) return { error: heldMessage(result.clearedHolder.run, 'paused', id, opts.actor, 'it was cleared, and Archon refused the fresh start again') };
    return launchDetached(project, workflow, message, { ...opts, heldRetry: true, retired });
  }
  if (result?.started && retired.length) result.started.retired = retired.map((line) => ({ run: line.run, reason: line.reason }));
  return result;
}
const heldCheckoutError = (message) => Object.assign(new Error(message), { heldCheckout: true });

async function startDetached(project, workflow, message, opts, guardedTaskLaunch) {
  const timing = { ...TIMING, ...opts.timing };
  // Where the launch's time goes, printed with `started` (DH-1493): before the supervisor starts, until Archon names the
  // run, and until the named run is confirmed.
  const began = performance.now();
  const launch = `${Date.now()}-${process.pid}-${randomBytes(4).toString('hex')}`;
  const log = statePath(project, `last-run-${launch}.log`);
  if (guardedTaskLaunch) guardedTaskLaunch.log = log;
  // The preparation's named steps and their times (DH-1611), on the launch's monotonic clock.
  let prepareSteps = [];
  const prep = withProgress(() => prepareRun(project, workflow, message, { ...opts, launchId: launch, guardedTaskLaunch }),
    { now: () => Math.round(performance.now()), onSteps: (steps) => { prepareSteps = steps; } });
  if (prep.noWork) return { noWork: prep.noWork };
  const token = randomBytes(12).toString('hex');
  const spec = {
    // The task the launch was given goes into the run's launch line, so hb's records say which task a run works on.
    launch, token, host: os.hostname(), project, bin: prep.bin, engine: prep.engine, workflow, task: opts.task, actor: opts.actor,
    ...(prep.boundary ? { boundary: prep.boundary } : { args: [...prep.where, prep.message] }),
    limits: prep.limits, dayBefore: prep.dayBefore, ledgerBefore: prep.ledgerBefore, deliveryLaunch: prep.deliveryLaunch, claudeConfig: prep.claudeConfig, sessions: prep.sessions, billing: prep.billing, quotaDomain: prep.quotaDomain ?? null, ...(opts.quotaSource && { quotaSource: opts.quotaSource }),
    // The profile selection is non-secret evidence: id, variant digest, source digest and account references only.
    ...(prep.profile && { profile: prep.profile }),
    ...(prep.deepseek && { deepseek: true }), log, timing,
    // The supervisor owns the run message folder and the per-run workflow source once it starts: it removes the source
    // when it exits, and the message folder once the run is over.
    ...(prep.messageFile && { messageDir: prep.messageFile.dir }),
    ...(prep.workflowSourceDir && { workflowSourceDir: prep.workflowSourceDir }),
    // The private route's Git view goes to the Archon child only; the supervisor's own queries never see it.
    ...(prep.view && { view: prep.view }),
  };
  // Host evidence written before the supervisor or Archon starts, bound to this launch id by a key of its own: a `launch`
  // key would match the launch-line lookup before Archon names the run and leave its `run` undefined. The supervisor's
  // launch line repeats the profile with `launch` and the run id, so the two correlate (DH-1170).
  if (prep.profile || opts.quotaSource) writeDeliveryLine(project, { launchPending: launch, workflow, ...(prep.profile && { profile: prep.profile }), ...(opts.quotaSource && { quotaSource: opts.quotaSource }), at: new Date().toISOString() });
  let child;
  let attempt;
  try {
    if (guardedTaskLaunch) attempt = beginTaskAttempt(project, guardedTaskLaunch.id, workflow, prep.message, guardedTaskLaunch.rows, log, prep.deliveryLaunch);
    const fd = fs.openSync(log, 'a');
    try {
      const prepared = prepareSteps.reduce((sum, { ms }) => sum + ms, 0);
      fs.writeSync(fd, `prepare ${prepared} ms: ${prepareSteps.map(({ step, ms }) => `${step} ${ms} ms`).join(', ')}\n`);
      if (prep.boundary) fs.writeSync(fd, 'protected launch\n');
      // The supervisor's own queries keep the person's GIT_CONFIG_GLOBAL; only its run child gets the harness (runEnvOf).
      child = startSupervisor(project, prep.boundary ? prep.supervisorEnv ?? {} : { ...prep.env, HB_RUN_GIT_CONFIG_GLOBAL: prep.gitConfig }, log);
    } finally { fs.closeSync(fd); }
  } catch (e) {
    removeMessageFile(prep.messageFile?.dir);
    removeTempDir(prep.workflowSourceDir);
    restoreBaseView(project, prep.view, null, true);
    if (prep.boundary) finishBoundary(prep.boundary, { code: 1, status: null });
    throw e;
  }
  let exited = null;
  const spawned = performance.now();
  // The deadline bounds every wait and read: none starts after it, and none runs past it.
  const deadline = spawned + timing.confirmMs;
  // Until the supervisor writes its pid line it has taken neither folder; a supervisor that never started, or exited
  // before that line, leaves them to this launcher. A stager that exits cleanly may still have a supervisor starting, so
  // the folders are kept until the confirmation deadline.
  const removeUnowned = () => {
    if (supervisorPidIn(log)) return;
    removeMessageFile(prep.messageFile?.dir);
    removeTempDir(prep.workflowSourceDir);
    restoreBaseView(project, prep.view, null, true);
    if (prep.boundary) finishBoundary(prep.boundary, { code: 1, status: null });
  };
  // The intermediate this launcher spawned may exit at once; only the supervisor's pid line shows its own liveness.
  const supervisorState = () => {
    if (archonExitedIn(log)) return 'exited';
    const pid = supervisorPidIn(log);
    if (pid) return gone(pid) ? 'exited' : 'live';
    // A stager that could not run the supervisor reports the same reason the direct spawn's exit did.
    if (exited?.error || (exited?.code !== 0 && exited?.signal === null)) return 'exited';
    // A clean stager exit may still precede the supervisor's pid line on a loaded machine: wait the whole confirmation.
    if (exited && performance.now() >= deadline) return 'failed';
    return 'starting';
  };
  child.on('exit', (code, signal) => { exited = { code, signal }; });
  child.on('error', (e) => { exited = { error: e.message }; removeUnowned(); });
  child.stdin.on('error', () => {});
  if (attempt && child.pid) {
    try {
      handoffTaskAttempt(attempt, child.pid);
      spec.attempt = attempt;
    } catch (error) {
      child.stdin.end();
      await new Promise((resolve) => child.once('close', resolve));
      return { error: error.message, deferred: true };
    }
  }
  child.stdin.end(JSON.stringify(spec));
  // The pipe must not keep this command alive once the run is confirmed. Bun's pipe has no unref; it closes once written.
  child.stdin.unref?.();
  child.unref();
  let visibility;
  const confirmVisibility = (named) => {
    if (!attempt || visibility?.settled) return;
    const timeout = () => {
      const remaining = Math.floor(Math.min(timing.readMs, deadline - performance.now()));
      if (remaining < 1) throw new Error('launch confirmation expired');
      return remaining;
    };
    try { visibility = resolveTaskLaunch(project, guardedTaskLaunch.id, opts.actor, () => guardedTaskLaunch.inventory(timeout), { named }); }
    catch { return; } // Retain the attempt for the next lock holder.
    if (visibility.settled) guardedTaskLaunch.release();
  };
  const fail = (reason, id = idInLog(log)) => {
    removeUnowned();
    return {
      error: `${reason}; the run may have started; log: ${log}${id ? `; once it is confirmed, wait for it with: hb run --wait ${id} --as ${opts.actor ?? '<you>'}` : ''}${prep.launch ? `; recover the integration launch with: hb run --recover-launch ${prep.launch.launch} --as ${opts.actor ?? '<you>'}` : ''}`,
      supervisorPid: supervisorPidIn(log), ...(attempt && { deferred: !visibility?.settled || !!visibility.row }),
    };
  };
  let line;
  for (;;) {
    line = launchLine(project, (r) => r.launch === launch);
    if (line) break;
    const state = supervisorState();
    if (state === 'exited') {
      // A line read taken just before the supervisor's append, followed by an exit observation, is not a failed launch:
      // the supervisor names the run from its own log before it writes the exit line, so read the record once more.
      line = launchLine(project, (r) => r.launch === launch);
      if (line) break;
      confirmVisibility();
      // Archon refused the start because a run holds the checkout (DH-2315). Once the attempt is settled with no run, hb
      // clears that run when it may, and the start is made again; otherwise the failure names it and is not deferred.
      const held = guardedTaskLaunch && currentWorkflow(workflow) === 'hornbook-task' && visibility?.settled && !visibility.row
        ? heldCheckout(fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : '', guardedTaskLaunch.rows) : null;
      if (held) {
        removeUnowned();
        if (TERMINAL_RUN.includes(held.status)) {
          let at;
          try { at = runHomeFor(project, held.run); } catch { /* the engine that refused the start holds the run */ }
          at ??= { bin: prep.bin, home: prep.plain?.ARCHON_HOME };
          return { error: endedHold(held, `${opts.task}'s checkout`, at.bin, at.home), supervisorPid: supervisorPidIn(log) };
        }
        const cleared = clearOldPausedRun(project, held.run, { task: opts.task, actor: opts.actor });
        if (!cleared.refused) return { clearedHolder: cleared };
        return { error: heldMessage(held.run, held.status, opts.task, opts.actor, cleared.refused), supervisorPid: supervisorPidIn(log) };
      }
      const { refused, reason } = launchAnswer(prep.engine, log);
      if (refused) {
        if (prep.launch) {
          try { settleLaunch(project, prep.launch, null, 0, true); }
          catch (error) { if (error.code !== 'no-run') return fail(refused + '. ' + error.message); }
        }
        return { error: refused, supervisorPid: supervisorPidIn(log) };
      }
      return fail(`Archon exited before naming a run${reason}`);
    }
    if (state === 'failed' || performance.now() >= deadline) {
      // A line appended after this loop's read but before the deadline names the run: read the record once more.
      line = launchLine(project, (r) => r.launch === launch);
      if (line) break;
      if (state === 'failed') { confirmVisibility(); return fail('the supervisor did not start'); }
      return fail('no confirmation within 5 minutes');
    }
    await sleep(Math.min(timing.pollMs, Math.max(0, deadline - performance.now())));
  }
  const named = performance.now();
  const corrected = () => {
    if (!line.listGuess) return false;
    const latest = launchLine(project, r => r.launch === launch);
    if (!latest || latest.run === line.run) return false;
    line = latest;
    return true;
  };
  for (;;) {
    corrected();
    const remaining = deadline - performance.now();
    const timeout = Math.floor(Math.min(timing.readMs, remaining));
    if (timeout < 1) return fail(`no confirmation within 5 minutes: run ${line.run} was named but its status was not read in time`, line.run);
    // A status read of a guess may be superseded. Defer settlement until it comes back.
    const status = () => {
      const ms = Math.floor(Math.min(timing.readMs, deadline - performance.now()));
      if (ms < 1) return null;
      return prep.boundary ? boundaryStatus(prep.boundary, line.run) : archonTry(prep.bin, project, ['workflow', 'get', line.run, '--json'], ms, prep.plain);
    };
    const provisional = line.listGuess && status();
    if (corrected()) continue;
    if (attempt && !visibility?.settled && (!line.listGuess || provisional)) {
      confirmVisibility(line.run);
      if (corrected()) continue;
      if (!visibility?.row) {
        if (visibility?.settled) return fail('Archon exited without a matching run', line.run);
        await sleep(Math.min(1000, Math.max(0, deadline - performance.now())));
        continue;
      }
    }
    const detail = line.listGuess ? provisional : status();
    if (detail) {
      if (detail.workflow_name !== workflow) return fail(`the run named is a different workflow (${detail.workflow_name}, not ${workflow})`, line.run);
      if (prep.launch && detail.user_message !== prep.message) return fail('the integration run does not carry the pinned launch message', line.run);
      if (!namesTask(detail, opts.task)) return fail(`the run named does not carry task ${opts.task}`, line.run);
      // Archon may name a run before it has cut the workspace from the base branch, so the branch stays (DH-2711).
      if (prep.launch) bindLaunch(project, prep.launch, line.run);
      const ms = (from, to) => Math.max(0, Math.round(to - from));
      const confirmed = performance.now();
      return { started: { run: line.run, workflow, status: detail.status, launch, log, ...(prep.boundary && { stepBoundary: true }),
        wait: `hb run --wait ${line.run} --as ${opts.actor ?? '<you>'}`,
        timing: { prepareMs: ms(began, spawned), nameMs: ms(spawned, named), confirmMs: ms(named, confirmed), prepareSteps } }, supervisorPid: supervisorPidIn(log) };
    }
    await sleep(Math.min(1000, Math.max(0, deadline - performance.now())));
  }
}

// Records the run's last try, the original one included, when it has no verdict yet: its supervisor may still be waiting
// for this recovery's lock, and a recording after the next try got its number would be filed under that number. The whole
// check, with the follow-ups it files, runs while the lock is held, so other commands on this run wait for it. A resume
// Archon refused never touched the run and stays unrecorded, as its supervisor leaves it. A failure never stops the recovery.
async function recordLastTry(project, runId, actor) {
  const attempt = lastAttemptOf(project, runId);
  const rows = journalLines(project).filter((row) => row.run === runId && (Number(row.attempt) || 0) === attempt);
  if (rows.some((row) => RECORDED.includes(row.verdict) || (row.state === 'failed' && row.error?.startsWith('Archon refused:')))) return;
  let why;
  try { const { recorded } = await checkRun(project, runId, actor); why = recorded?.refused ?? recorded?.held; }
  catch (e) { why = String(e?.message ?? e); }
  if (why) console.error(`hb: the last try of run ${runId} could not be recorded, and the recovery goes on: ${why.replace(/\s+/g, ' ').trim()}`);
}

// Continues an eligible hornbook-task run: --resume re-executes the same Archon run, --adopt starts a new run from its
// ownerless terminal one. Eligibility is read once to refuse fast, then again under the run's record lock, where the
// attempt is allocated and recorded and the launch is confirmed: a check cannot record the run while it is being
// continued, and two recoveries of one run cannot both start. The worktree, its uncommitted files and the original
// release, claim and provenance stay exactly as the launch recorded them.
export async function recoverRun(project, { mode, runId, actor, timing: overrides = {} } = {}) {
  const first = prepareRecovery(project, { mode, runId, actor });
  // Before the lock, so a missing sign-in records nothing and uses up no try; hb deliver reads the command (DH-3086).
  const signIn = continuedSignInStop(project, first);
  if (signIn) throw Object.assign(new Error(signIn.message), { signIn: signIn.command });
  const timing = { ...TIMING, ...overrides };
  let locked = false;
  return withRecordLock(project, runId, async () => {
    locked = true;
    await recordLastTry(project, runId, actor);
    const prep = prepareRecovery(project, { mode, runId, actor });
    // What a restart or a kill left of a cut-off run may still write in its worktree (DH-2801).
    const left = prep.before.goneOwner ? leftoversIn(project, prep.workingPath) : null;
    if (left?.length) throw new Error(`run ${runId} is not resumed: its process is gone, but ${left.length} process(es) still have ${prep.workingPath} as their working folder (pid ${left.join(', ')}); hb ended none of them; end them and resume again, or ${giveUpInstead(runId, actor)}; nothing launched`);
    // DH-1524: the resumed run's home may keep its marks, so its saved listing must not answer for it later.
    if (mode === 'resume') forgetSavedListing(project);
    const workflow = prep.detail.workflow_name;
    if (prep.claudeLine) console.error(prep.claudeLine);
    const attempt = lastAttemptOf(project, runId) + 1;
    const row = {
      run: runId, workflow, recovery: mode, attempt, actor, originalActor: prep.originalActor,
      state: 'starting', pid: process.pid, at: new Date().toISOString(),
    };
    appendRunsLine(project, row);
    try {
      const result = await launchRecovery(project, prep, { attempt, row, timing });
      // A launch that was not confirmed stays a recorded, failed attempt: the next recovery allocates a new attempt, and
      // a check of the run records under this one instead of overwriting it.
      if (result?.error) appendRunsLine(project, { ...row, state: 'failed', error: result.error, at: new Date().toISOString() });
      return result;
    } catch (error) {
      appendRunsLine(project, { ...row, state: 'failed', error: String(error?.message ?? error), at: new Date().toISOString() });
      throw error;
    }
  }).catch((error) => {
    if (!locked && first.before.goneOwner) error.message += `; run ${runId} is not resumed: its process is gone; resume it again when that recording has ended, or ${giveUpInstead(runId, actor)}`;
    throw error;
  });
}

// Runs one continuation under a supervisor, then confirms Archon took it: the same run left its terminal state for
// --resume, or the adopted run carries this message and worktree for --adopt. An unconfirmed launch is reported with the
// log and the route that reads the run again; nothing is declared abandoned and no worktree is touched.
async function launchRecovery(project, prep, { attempt, row, timing }) {
  const workflow = prep.detail.workflow_name;
  const adopt = prep.mode === 'adopt';
  const startedAt = Date.now();
  const launch = `${startedAt}-${process.pid}-${randomBytes(4).toString('hex')}`;
  const token = randomBytes(12).toString('hex');
  const log = statePath(project, `last-run-${launch}.log`);
  const continuation = { mode: prep.mode, attempt, actor: prep.actor, originalActor: prep.originalActor, ...(adopt && { sourceRun: prep.runId }) };
  // A file-route continuation needs its message file while the new Archon process goes: --adopt gets a fresh pointer to
  // the rebuilt full message, --resume reads the pointer the source run recorded. The supervisor removes the folder once
  // the run is over; a start that never takes ownership leaves the folder to this launcher.
  const fileRoute = runMessageRoute(project, workflow) === 'file';
  let messageFile = null;
  let argvMessage = prep.message;
  // The workflow an adoption starts from when a profile or the card's effort changes it; the supervisor removes the folder.
  let source = null;
  try {
    if (fileRoute) {
      if (adopt) { messageFile = prepareMessage(prep.messageText); argvMessage = messageFile.text; }
      else messageFile = restoreMessageFile(prep.message, prep.messageText);
    }
    source = prep.writeSource?.() ?? null;
  } catch (error) { removeMessageFile(messageFile?.dir); throw error; }
  const profile = source && prep.profile ? { ...prep.profile, source: source.source } : prep.profile;
  const spec = {
    launch, token, host: os.hostname(), project, bin: prep.bin, engine: prep.engine, workflow, actor: prep.actor,
    // --resume works the same run id, so the supervisor learns it up front; --adopt names a new run and the supervisor
    // reads its id from Archon's output.
    argv: adopt ? ['workflow', 'run', workflow, argvMessage, ...(source ? ['--workflow-source', source.dir] : []), '--adopt', prep.runId] : ['workflow', 'resume', prep.runId],
    expectedRun: adopt ? null : prep.runId,
    limits: prep.limits, dayBefore: prep.dayBefore, ledgerBefore: prep.ledgerBefore, billing: prep.billing, ...(prep.deepseek && { deepseek: true }), sessions: prep.sessions,
    // A resumed run's spend check reads the folder its original launch recorded, else the default; an adopted run uses this launch's.
    spendConfig: prep.mode === 'resume' ? claudeConfigOf(project, prep.runId) : prep.claudeConfig,
    deliveryLaunch: adopt ? prep.adoptProof : null, continuation, log, timing, ...(profile && { profile }),
    // An adopted run is a new run and records its folder; a resumed one keeps the line of its original launch.
    ...(adopt && prep.claudeConfig && { claudeConfig: prep.claudeConfig }),
    ...(messageFile && { messageDir: messageFile.dir }), ...(source && { workflowSourceDir: source.dir }),
  };
  let child;
  try {
    const fd = fs.openSync(log, 'a');
    try {
      // A continued run gets what a new run gets: the read-only backlog, HB_CLI and hb on PATH (envForRun).
      // A resumed run learns its attempt from HB_RESUME_ATTEMPT: its implement gate judges a coordinator stop again only then.
      const env = { ...(prep.envForRun ?? prep.env), HB_RUN_GIT_CONFIG_GLOBAL: prep.gitConfig, ...(!adopt && { HB_RESUME_ATTEMPT: String(attempt) }) };
      child = startSupervisor(project, env, log);
    } finally { fs.closeSync(fd); }
  } catch (e) {
    removeMessageFile(messageFile?.dir);
    removeTempDir(source?.dir);
    throw e;
  }
  let exited = null;
  const deadline = performance.now() + timing.confirmMs;
  const removeUnowned = () => {
    if (supervisorPidIn(log)) return;
    removeMessageFile(messageFile?.dir);
    removeTempDir(source?.dir);
  };
  const supervisorState = () => {
    if (archonExitedIn(log)) return 'exited';
    const pid = supervisorPidIn(log);
    if (pid) return gone(pid) ? 'exited' : 'live';
    // A stager that could not run the supervisor reports the same reason the direct spawn's exit did.
    if (exited?.error || (exited?.code !== 0 && exited?.signal === null)) return 'exited';
    // A clean stager exit may still precede the supervisor's pid line on a loaded machine: wait the whole confirmation.
    if (exited && performance.now() >= deadline) return 'failed';
    return 'starting';
  };
  // The intermediate this launcher spawned may exit at once; only the supervisor's pid line shows its own liveness.
  child.on('exit', (code, signal) => { exited = { code, signal }; });
  child.on('error', (e) => { exited = { error: e.message }; removeUnowned(); });
  child.stdin.on('error', () => {});
  child.stdin.end(JSON.stringify(spec));
  child.stdin.unref?.();
  child.unref();
  const remaining = (cap) => Math.max(1, Math.floor(Math.min(cap, deadline - performance.now())));
  const fail = (reason, id = adopt ? launchLine(project, (r) => r.launch === launch)?.run ?? null : prep.runId) => {
    removeUnowned();
    return {
      error: `${reason}; the worktree and its uncommitted files are kept; read the run again with: hb run --check ${id ?? prep.runId} --as ${prep.actor}${prep.before.goneOwner ? `; ${giveUpInstead(prep.runId, prep.actor)}` : ''}`,
      run: id, mode: prep.mode, attempt, log, supervisorPid: supervisorPidIn(log),
    };
  };
  // Another supervisor may have exited before it named an adopted run; the run itself is not live yet.
  const endedNow = () => {
    if (!exited) return null;
    return exited.error ? `error: ${exited.error}` : `code ${exited.code ?? 'none'}, signal ${exited.signal ?? 'none'}`;
  };
  if (adopt) {
    for (;;) {
      let line = launchLine(project, (r) => r.launch === launch);
      const state = supervisorState();
      // A line read taken just before the supervisor's append, followed by an exit observation, is not a failed adoption.
      if (!line?.run && state === 'exited') line = launchLine(project, (r) => r.launch === launch);
      if (line?.run) {
        const detail = archonTry(prep.bin, project, ['workflow', 'get', line.run, '--json'], remaining(timing.readMs), prep.plain);
        if (detail) {
          if (detail.workflow_name !== workflow) return fail(`the adopted run named ${detail.workflow_name}, not ${workflow}`, line.run);
          if (String(detail.user_message ?? '') !== argvMessage) return fail('the adopted run does not carry the original run message', line.run);
          if (detail.working_path && detail.working_path !== prep.workingPath) return fail(`the adopted run works at ${detail.working_path}, not the original worktree ${prep.workingPath}`, line.run);
        }
        // Archon names a pending run before it sets its folder, so a run without one is read again.
        if (detail?.working_path) {
          const at = new Date().toISOString();
          appendRunsLine(project, { ...row, state: 'started', continuedBy: line.run, at });
          appendRunsLine(project, { run: line.run, workflow, recovery: 'adopt', attempt, state: 'started', billing: prep.billing, ...(prep.deepseek && { deepseek: true }), ...(profile && { profile }), actor: prep.actor, originalActor: prep.originalActor, sourceRun: prep.runId, at });
          return { started: { run: line.run, workflow, status: detail.status, mode: 'adopt', attempt, sourceRun: prep.runId, launch, log, actor: prep.actor, originalActor: prep.originalActor, wait: `hb run --wait ${line.run} --as ${prep.actor}` }, supervisorPid: supervisorPidIn(log) };
        }
      }
      if (state === 'exited') {
        const { refused, reason } = launchAnswer(prep.engine, log);
        return fail(refused ?? `the adoption was not confirmed: Archon exited (${endedNow()})${reason}`);
      }
      if (state === 'failed') return fail('the supervisor did not start');
      if (performance.now() >= deadline) return fail('no adopted run was confirmed within 5 minutes');
      await sleep(Math.min(timing.pollMs, Math.max(0, deadline - performance.now())));
    }
  }
  // Archon moves a resumed run off its terminal state before it re-executes; an attempt that fails again at once still
  // changes a time or a node, so a refusal that changes nothing is never taken for a start. A run that pauses again on the
  // same usage limit changes only the id of its pause.
  const resumed = (detail) => !!detail && (detail.status !== prep.before.status || (detail.completed_at ?? null) !== prep.before.completedAt
    || (detail.started_at ?? null) !== prep.before.startedAt || (detail.metadata?.wait?.pauseId ?? null) !== prep.before.pauseId
    || (detail.nodes ?? []).map((n) => `${n.nodeId}:${n.state}`).join(',') !== prep.before.nodes);
  // A cut-off run goes from running to running, so its new live owner is the sign (DH-2801). Another process may have taken
  // it a moment earlier, so nothing counts before Archon took this resume: from 0.20 on its follower then names the run,
  // and an older Archon works in the resuming process itself.
  const takenOver = (detail, state) => {
    if (!prep.before.goneOwner) return resumed(detail);
    const follows = operatorCli(prep.engine);
    if (follows ? idInLog(log) !== prep.runId : state === 'starting') return false;
    const owner = detail?.metadata?.execution_owner;
    return resumed(detail) || ((follows || state === 'live') && owner?.host === os.hostname() && owner.pid !== prep.before.goneOwner && !gone(owner.pid));
  };
  for (;;) {
    const readStatus = () => archonTry(prep.bin, project, ['workflow', 'get', prep.runId, '--verbose', '--json'], remaining(timing.readMs), prep.plain);
    let detail = readStatus();
    const state = supervisorState();
    // A status read taken before Archon writes the resumed state returns the old snapshot while the exit is already
    // observed; read the run's status once more before reporting the start as refused.
    if (!takenOver(detail, state) && state === 'exited') detail = readStatus();
    if (takenOver(detail, state)) {
      dropOwnerNote(prep.runId, startedAt);
      // The recovered supervisor replaces the original one as the run's watcher; its line is what --cancel connects to.
      appendRunsLine(project, { launch, run: prep.runId, workflow, host: os.hostname(), token, log, ledger: prep.ledgerBefore, recovery: 'resume', attempt, billing: prep.billing, ...(prep.deepseek && { deepseek: true }), ...(prep.profile && { profile: prep.profile }), actor: prep.actor, originalActor: prep.originalActor, at: new Date().toISOString() });
      appendRunsLine(project, { ...row, state: 'started', at: new Date().toISOString() });
      return { started: { run: prep.runId, workflow, status: detail.status, mode: 'resume', attempt, launch, log, actor: prep.actor, originalActor: prep.originalActor, wait: `hb run --wait ${prep.runId} --as ${prep.actor}` }, supervisorPid: supervisorPidIn(log) };
    }
    if (state === 'exited') {
      const { refused, reason } = launchAnswer(prep.engine, log);
      return fail(refused ? `${refused}${prep.before.goneOwner ? `; Archon did not accept the resume of run ${prep.runId}, so nothing was started` : ''}` : `the resume of run ${prep.runId} was not accepted: Archon exited (${endedNow()})${reason}`);
    }
    if (state === 'failed') return fail('the supervisor did not start');
    if (performance.now() >= deadline) return fail(`run ${prep.runId} did not report a resumed state within 5 minutes; it may still be starting`);
    await sleep(Math.min(timing.pollMs, Math.max(0, deadline - performance.now())));
  }
}

// The Archon reads in flight; the supervisor ends them when it exits (DH-154).
const reads = new Set();
// An Archon read that does not block the supervisor, so its heartbeats go on while a read is slow. At its timeout its tree is
// ended and its output let go, so a descendant that keeps the output open does not hold the read. Null when it cannot start
// or fails, or its output is not JSON; it never throws or rejects. `failed` is told the reason of a start that failed.
function readAsync(bin, args, env, timeout, failed = () => {}) {
  return new Promise((resolve) => {
    let text = '';
    let timer;
    let c;
    // Without memory for one more process the start throws; without a free file handle it returns a process that has no
    // output and reports the error a moment later.
    try { c = spawn(bin, args, { env, stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true, detached: DETACHED }); }
    catch (e) { failed(e); return resolve(null); }
    const done = (value) => { clearTimeout(timer); reads.delete(c); resolve(value); };
    c.on('error', (e) => { failed(e); done(null); });
    if (!c.stdout) return;
    reads.add(c);
    timer = setTimeout(() => { c.stdout.destroy(); endTree(c, { graceMs: 0 }); done(null); }, timeout);
    c.stdout.on('data', (d) => { text += d; });
    c.on('close', (code) => {
      try { done(code === 0 ? JSON.parse(text) : null); } catch { done(null); }
    });
  });
}

// Name retained structured evidence without reading or copying its contents, node previews or provider errors.
function failureEvidence(detail, runId) {
  if (typeof detail.transcript_path !== 'string' || !path.isAbsolute(detail.transcript_path)) return null;
  const artifacts = runArtifacts(detail, runId);
  for (const name of ['failure-source.json', 'checks-blocked.json', 'implement-diagnostic.json', 'checks.json']) {
    const file = path.join(artifacts, name);
    try { if (file.length <= 500 && fs.lstatSync(file).isFile()) return file; } catch { /* evidence not retained */ }
  }
  return null;
}

// The environment of the run child: GIT_CONFIG_GLOBAL is the harness the launch named, and the helper name is dropped,
// as is the pump's route key, which only the supervisor needs.
export function runEnvOf(env) {
  const { HB_RUN_GIT_CONFIG_GLOBAL: gitConfig, HB_PUMP_ROUTE: _pumpRoute, ...rest } = env;
  return gitConfig ? { ...rest, GIT_CONFIG_GLOBAL: gitConfig } : rest;
}

const readStdin = () => new Promise((resolve, reject) => {
  let text = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (d) => { text += d; });
  process.stdin.on('end', () => resolve(text));
  process.stdin.on('error', reject);
});

// Archon 0.19 lists host, pid and optional uid. OS process starts are dates on Windows and macOS,
// but Linux boot ticks are not comparable with a run timestamp.
export function freshRunStart(start, launchedAt, ownerStart) {
  if (typeof start !== 'string') return false;
  const time = Date.parse(start);
  if (!Number.isFinite(time) || time < launchedAt || time < ownerStart) return false;
  return new Date(time).toISOString() === start.replace(/(T\d\d:\d\d:\d\d)Z$/, '$1.000Z');
}

async function recordDetached(project, runId, actor, attempt, detail, out) {
  const say = line => out(`hb: run ${runId} ${line}\n`);
  const skip = reason => say(`retirement skipped: ${reason}`);
  // Another checker may win between the journal lookup and the record lock.
  let appended, result;
  try {
    result = await checkRun(project, runId, actor, { onVerdict: row => { appended = row; } });
  } catch (e) {
    const why = String(e?.message ?? e).replace(/\s+/g, ' ').trim();
    return out(`hb: recording run ${runId} was refused: ${why}; run hb run --check ${runId} --as ${actor} to verify and record the result\n`);
  }
  const { recorded, workingPath } = result;
  if (result.proposal || currentWorkflow(result.workflow) === TRYOUT || (currentWorkflow(result.workflow) === 'hornbook-groom' && !recorded?.proposalApplied)) return skip('proposal not applied');
  if (recorded?.held || recorded?.refused || (recorded?.delivery && !['unchanged', 'pushed'].includes(recorded.delivery.outcome))) {
    return skip('receipts or delivery unsettled');
  }
  if (!appended || appended.run !== runId || (appended.attempt ?? 0) !== attempt || result.run !== runId) return skip('no new verdict for this attempt');
  if (detail.status !== 'completed' || result.status !== 'completed' || result.verdict !== 'passed' || result.outcome === 'refusal-repaired') {
    return skip(result.outcome ?? `${detail.status} / ${result.verdict}`);
  }
  if (!workingPath || workingPath !== detail.working_path || (detail.id && detail.id !== runId)) return skip('missing or mismatched checkout');
  try {
    // A resume can still share the checkout with the failed source of an earlier adoption.
    if (result.continuation?.mode === 'adopt' || launchLine(project, row => row.run === runId && row.recovery === 'adopt')) {
      return skip('adopted checkout shared with the source run');
    }
    const lines = retireRun(project, runId, workingPath, { beforeRemove({ remove }) {
      if (remove.some(item => (item.branch ?? item.name).startsWith('hb/task/'))) throw new Error('keeping task branch');
    } });
    if (!lines.length) return skip('no registered checkout to retire');
    for (const line of lines) say(line);
  } catch (e) { say(`worktree retirement failed: ${String(e?.message ?? e).split('\n')[0]}`); }
}

// The supervisor: runs the workflow, names it in the launch line, keeps its log alive, enforces the spend limits and, once
// Archon exits, records the ended run through the verified check. Its log is also where a wait reads its heartbeats and
// diagnostics.
export async function supervise() {
  const spec = JSON.parse(await readStdin());
  const { project, bin, token, launch, workflow, task, args, argv, expectedRun, continuation, log, limits, dayBefore, ledgerBefore, deliveryLaunch, claudeConfig, spendConfig, sessions, billing, quotaDomain, deepseek, profile, quotaSource, messageDir, workflowSourceDir, timing, boundary, view, attempt, actor } = spec;
  // The detached launcher created the run message folder and the per-run workflow source and hands them to this supervisor.
  // The source goes on every exit path the supervisor itself takes. The message folder goes only when no run needs it any
  // more: a later step reads it, and a run can go on after this supervisor or its own child has ended (DH-3140). What
  // stays is hb clean's.
  let needed = false;
  if (messageDir) process.on('exit', () => { if (!needed) removeMessageFile(messageDir); });
  if (workflowSourceDir) process.on('exit', () => removeTempDir(workflowSourceDir));
  if (view) process.on('exit', () => restoreBaseView(project, view, null, true));
  // DH-1731: a fresh launch (no recovery argv, not a protected recheck) gives Archon a temp folder in memory, which goes
  // by the same rule; a resume or adopt keeps today's temp folder. Its owner record names this supervisor until a look
  // shows the process that works on the run, so that the sweep of a later launch leaves it while that process lives.
  // shortcut: a run whose process no look has shown loses it at the next launch after this supervisor ended.
  const memory = boundary || argv ? null : memoryTmpFor(project);
  if (memory) process.on('exit', () => { if (!needed) removeTempDir(memory.dir); });
  let owner = process.pid;
  const noteOwner = (detail) => {
    const { host, pid } = detail?.metadata?.execution_owner ?? {};
    if (!memory || host !== os.hostname() || !Number.isInteger(pid) || pid <= 0 || pid === owner) return;
    try { markTempOwner(memory.dir, pid); owner = pid; } catch { /* the next look tries again */ }
  };
  const out = (text) => fs.writeSync(1, text);
  // The channel to the stager is this supervisor's own and must not reach the run child.
  delete process.env.NODE_CHANNEL_FD;
  const env = runEnvOf(process.env);
  delete process.env.HB_RUN_GIT_CONFIG_GLOBAL;
  // The run child and its steps keep the read-only backlog; the supervisor's own recording of the ended run writes to it.
  delete process.env.HB_READONLY;
  const plain = boundary ? null : archonEnv();
  // A resume works a run id that is known before Archon starts, so it writes no new launch line; a recovery of either mode
  // still names its mode and attempt on any line it writes.
  let runId = expectedRun ?? null;
  // The id Archon printed; runId follows once the launch line is written. `accepted`: Archon holds the start without a run.
  let candidateId = null;
  let accepted = false;
  let listGuess = false;
  let limited = null;
  let ending = null;
  let finishing = false;
  let carry = '';
  const clients = [];
  const server = net.createServer((socket) => {
    let input = '';
    socket.setTimeout(5000, () => socket.destroy());
    socket.on('error', () => {});
    socket.on('data', (chunk) => {
      input += chunk;
      if (input.length > 4096) return socket.destroy();
      if (!input.includes('\n')) return;
      try {
        const request = JSON.parse(input);
        if (finishing || child.exitCode !== null || child.signalCode !== null || !runId || request.run !== runId || !/^[a-f0-9]{48}$/.test(request.challenge)) return socket.destroy();
        socket.removeAllListeners('data');
        socket.setTimeout(0);
        // A concurrent --wait or --check can record the interruption before this supervisor does.
        if (!ending && !boundary) {
          const by = typeof request.actor === 'string' && request.actor !== '<you>' && request.actor.trim();
          appendRunsLine(project, { run: runId, cancelLaunch: launch, cancelledBy: by || 'name not supplied', at: new Date().toISOString() });
        }
        clients.push({ socket, challenge: request.challenge });
        ending ??= end();
      } catch { socket.destroy(); }
    });
  });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(localSocket(token, { bind: true }), resolve); });
  const beat = () => {
    out(`heartbeat ${token} ${new Date().toISOString()}\n`);
    if (view?.lock && !view.restored) restoreBaseView(project, view, args?.[1]);
  };
  out(`supervisor-pid ${process.pid}\n`);
  beat();
  // The launcher handed the attempt to the stager that started this supervisor; take it over before Archon starts so the
  // attempt names a live process even if the launcher and the stager are gone (a stopped queue). The stager waits for
  // this message before it exits, so the attempt never names its dead pid with no handoff.
  if (attempt) { try { handoffTaskAttempt(attempt, process.pid); } catch { /* spawnTaskArchon hands it to Archon below */ } }
  try { process.send?.('owned', () => {}); } catch { /* the stager is already gone */ }
  const sleepWatcher = sleepWatch({ append: (row) => appendRunsLine(project, row), attempt: Number(continuation?.attempt) || 0, say: (m) => out(`${m}\n`) });
  if (runId) sleepWatcher.named(runId);
  const beatTimer = setInterval(() => { beat(); sleepWatcher.look(); }, timing.heartbeatMs);
  // A Claude protected run takes its dedicated key from this supervisor's environment, once, into the helper that adds it
  // to the client's requests. The key reaches no file, argument or run environment (DH-2135).
  let helper;
  if (boundary?.provider === 'claude') {
    const key = process.env[KEY_VAR];
    delete process.env[KEY_VAR];
    try { helper = await startKeyHelper({ dir: boundary.dir, key }); }
    catch (e) {
      out(`hb: cannot start the protected key helper: ${e.message}\narchon exited 1\n`);
      finishBoundary(boundary, { code: 1, status: null });
      process.exit(1);
    }
  }
  const command = boundary ? boundaryCommand(boundary.root, boundaryStartArgs(boundary.message), boundary.state,
    helper && boundaryRunEnv('claude', helper.env))
    : { bin, args: argv ?? ['workflow', 'run', workflow, ...args], env: { ...env, ...view?.env, ...memory?.env } };
  if (view) lockBaseView(project, view);
  const launchedAt = Date.now();
  const child = spawnTaskArchon(attempt, command.bin, command.args, { cwd: project, env: command.env, engine: spec.engine, detached: DETACHED });
  needed = !boundary && child.pid !== undefined;
  const end = () => {
    if (!boundary) return endTree(child);
    // unshare relays its death to namespace PID 1, whose death ends every member.
    child.kill('SIGKILL');
    return new Promise((resolve) => child.once('exit', resolve));
  };
  // A key the provider rejects fails the run: nothing is retried or sent to another account or provider.
  let keyRejected;
  helper?.rejected.then(() => {
    keyRejected = 'the provider rejected the dedicated Anthropic key; the protected run was ended';
    out(`hb: ${keyRejected}\n`);
    ending ??= end();
  });
  const namingTimer = boundary && setTimeout(() => {
    if (runId || child.exitCode !== null || child.signalCode !== null) return;
    out('hb: protected run identity could not be verified; ending its PID namespace\n');
    ending ??= end();
  }, timing.confirmMs);
  // The run's launch line, written once its id is known by whichever route finds it, so the folder it carries is recorded
  // for a run found from the run list as for one Archon names.
  const nameRun = (id, guessed = false) => {
    if (boundary) {
      let detail;
      try { detail = boundaryStatus(boundary, id); } catch { return; }
      if (!detail || detail.user_message !== boundary.message || detail.working_path !== '/work') return;
      const parts = boundaryArtifactParts(detail, id);
      if (!parts) return;
      startBoundary(boundary, id, parts);
    }
    if (id === runId) { listGuess = guessed; return; }
    if (view) restoreBaseView(project, view, args?.[1]);
    // DH-1693: the Archon home the run runs under, so hb ui reads its runs from there too; a protected run's is its own.
    appendRunsLine(project, { launch, run: id, ...(guessed && { listGuess: true }), workflow, host: os.hostname(), token, log, ledger: ledgerBefore, ...(!boundary && command.env.ARCHON_HOME && { archonHome: command.env.ARCHON_HOME }), ...(billing && { billing }), ...(quotaDomain !== undefined && { quotaDomain }), ...(deepseek && { deepseek: true }),
      ...(task && { task }), ...(deliveryLaunch && { deliveryLaunch }), ...(claudeConfig && { claudeConfig }), ...(profile && { profile }), ...(quotaSource && { quotaSource }),
      ...(boundary && { stepBoundary: boundary.dir }),
      ...(continuation && { recovery: continuation.mode, attempt: continuation.attempt, actor: continuation.actor, originalActor: continuation.originalActor, ...(continuation.sourceRun && { sourceRun: continuation.sourceRun }) }),
      ...sleepWatcher.begun(id), at: new Date().toISOString() });
    // Only now, so that the next look names the run again when the line could not be written.
    runId = id;
    listGuess = guessed;
    if (boundary) out(`protected run ${id}\n`);
  };
  const onData = (d) => {
    // A write that fails here, to the log or the run journal, ends nothing: the next look names the run (findRun).
    if (!boundary) try { out(d); } catch { /* the log cannot be written now */ }
    if ((runId && !listGuess) || candidateId) return;
    const seen = carry + d.toString();
    carry = seen.slice(-120);
    accepted ||= /^hb archon pending$/m.test(seen);
    const id = seen.match(boundary ? /^Started workflow run ([0-9a-f-]{36})$/m : RUN_ID)?.[1];
    if (id) {
      candidateId = id;
      try { nameRun(id); } catch (e) { if (boundary) throw e; looked(false, e); }
    }
  };
  // Why the look that goes on could not start its program; null while it could.
  let cause = null;
  const noteCause = (e) => { cause = e; };
  // When Archon prints no id, the run is the one its list shows owned by this Archon process (as in the foreground run).
  const findRun = async () => {
    if (candidateId && (candidateId !== runId || listGuess)) return nameRun(candidateId);
    if (runId || boundary) return;
    const runs = (await readAsync(bin, ['workflow', 'runs', '--json'], plain, timing.readMs, noteCause))?.runs;
    if (runId || !Array.isArray(runs) || !child.pid) return;
    let ownerStart;
    const mine = runs.filter(row => {
      const owner = row?.metadata?.execution_owner;
      if (owner?.host !== os.hostname() || owner.pid !== child.pid) return false;
      if (argv) return true; // Recovery keeps its existing identity rules.
      if (!row.id || typeof row.id !== 'string' || row.workflow_name !== workflow || !ACTIVE.includes(row.status)) return false;
      if (process.platform !== 'linux') ownerStart ??= Date.parse(processStart(child.pid));
      return freshRunStart(row.started_at, launchedAt, ownerStart);
    });
    if (mine.length === 1) nameRun(mine[0].id, !argv);
  };
  child.stdout.on('data', onData);
  child.stderr.on('data', onData);
  // A look that fails, for whatever reason, ends nothing: the next one asks again. It writes no spend line, so the wait
  // sees the limit as not enforced, and the log names the first failed look and the first that works again.
  let reading = false;
  let failing = false;
  const looked = (ok, why) => {
    const id = runId ?? (boundary ? null : candidateId);
    if (!id || ending || finishing || failing === !ok) return;
    const text = String(why?.code ?? why?.message ?? why ?? 'Archon gave no usable answer').replace(/\s+/g, ' ').trim().slice(0, 200);
    try {
      out(ok ? `hb: looks at run ${id} work again\n`
        : `hb: looks at run ${id} fail (${text}); its limits are not enforced until one works; hb goes on asking\n`);
      failing = !ok;
    } catch { /* the log cannot be written now; the next look says it */ }
  };
  // The supervisor reads Archon with the launch's own binary and home, a protected boundary run never through this route.
  const quota = boundary ? null : quotaWatcher(project, { read: (_project, args, timeout) => {
    const answer = archonTry(bin, project, [...args, '--json'], timeout, plain);
    if (!answer) throw new Error('Archon did not answer');
    return answer;
  }, say: (m) => out(`${m}\n`) });
  const ask = statusAsker();
  const spendTimer = setInterval(async () => {
    if (limited || reading) return;
    reading = true;
    cause = null;
    try {
      await findRun();
      if (!runId) return;
      const checking = runId;
      const detail = boundary ? boundaryStatus(boundary, checking, '--verbose')
        : await ask(checking, () => readAsync(bin, ['workflow', 'get', checking, '--verbose', '--json'], plain, timing.readMs, noteCause));
      if (checking !== runId) return;
      if (!detail) return looked(false, cause);
      noteOwner(detail);
      noteRunOwner(checking, detail);
      quota?.watch(runId, detail, { failed: false });
      const stop = ACTIVE.includes(detail.status)
        ? checkSpend(project, { runId, workflow, detail, limits, dayBefore, billing, sessions, claudeConfig: spendConfig ?? claudeConfig }) : null;
      out(`spend ${token} ${new Date().toISOString()}\n`);
      looked(true);
      if (!stop) return;
      out(`hb: stopped: ${stop}\n`);
      ending ??= end();
      limited = stop;
    } catch (e) { looked(false, e); } finally { reading = false; }
  }, timing.spendMs);
  const finish = async (code) => {
    if (finishing) return;
    finishing = true;
    // A launcher or recovery that observes the exit line reads the launch line again; name the run from this supervisor's
    // own log first, so a start whose output this process missed is never reported as Archon exiting before naming a run.
    if (!runId || listGuess) {
      const named = idInLog(log);
      candidateId ??= named;
      if (named) { try { nameRun(named); } catch { /* the launcher still has the log and the run list */ } }
    }
    sleepWatcher.look();
    // The launcher or recovery may wait on Archon's end; it never has to wait for the recording that follows.
    out(`archon exited ${code ?? 'none'}\n`);
    clearTimeout(namingTimer);
    clearInterval(beatTimer);
    clearInterval(spendTimer);
    for (const c of reads) endTree(c, { graceMs: 0 });
    // Archon that refused a start or a continuation, or ended before it accepted one, left no run that needs the folders.
    if ((runId ?? candidateId) ? argv && code === 2 : code === 2 || !accepted) needed = false;
    // A refused resume leaves the previous attempt untouched, including its verdict.
    if (!boundary && operatorCli(spec.engine) && code === 2 && !ending) {
      server.close();
      process.exit(2);
    }
    // The run is cancelled once the Archon process tree has ended, so Archon never sees a live process of this run's.
    await ending;
    let status = null;
    let text = '';
    let starting, stopping;
    let cleanup;
    if (boundary) {
      if ((limited || clients.length) && runId) {
        boundaryExec(boundary.root, ['/tools/archon', 'workflow', 'cancel', '--run', runId, '--json'], timing.readMs, boundary.state);
        status = boundaryStatus(boundary, runId)?.status ?? null;
        if (ACTIVE.includes(status)) {
          boundaryExec(boundary.root, ['/tools/archon', 'workflow', 'abandon', '--run', runId, '--json'], timing.readMs, boundary.state);
          status = boundaryStatus(boundary, runId)?.status ?? null;
        }
        cleanup = 'process cleanup confirmed: the run PID namespace ended';
      }
      const detail = runId && boundaryStatus(boundary, runId, '--verbose');
      // Codex descendants cannot write Archon's state. Bind its terminal facts before releasing the supervisor.
      const bound = detail?.user_message === boundary.message && detail.working_path === '/work' &&
        ['completed', 'failed', 'cancelled'].includes(detail.status) ? detail : null;
      const stopped = limited ?? (bound && spendStop({ workflow, detail: bound, limits: liveLimits(project, runId, limits), dayBefore, billing, final: true }));
      const binding = bound?.nodes?.find((node) => node.nodeId === 'review')?.execution?.binding;
      const authErased = finishBoundary(boundary, { code, status, stopped, ...(keyRejected && { rejected: keyRejected }), spend: bound ? runSpend(bound, billing) : null, tokens: accounting(bound),
        workflowStatus: bound?.status, reviewer: { provider: binding?.provider, model: binding?.model?.requested },
        gates: Object.fromEntries((bound?.nodes ?? []).map(({ nodeId, state }) => [nodeId, state])),
      });
      if (!authErased && cleanup) cleanup += '; staged sign-in cleanup failed';
    } else if ((limited || clients.length) && runId) {
      try {
        ({ status, text, starting, stopping } = cancelRun(bin, project, runId, plain, timing.readMs, { explicit: clients.length > 0 }));
        if (status !== null) cleanup = cleanupResult(bin, project, runId, plain, timing.readMs);
      } catch (e) { out(`hb: ending run ${runId} is not confirmed: ${String(e?.message ?? e).split('\n')[0]}\n`); }
    }
    if (limited) out(`${appendAdvice(`hb: spend stop requested for run ${runId}; Archon reports it ${status ?? 'without a status'}; ${cleanup ?? unconfirmedCleanup()}`, text)}\n`);
    // The status the recording below reads; the diagnostic uses it too.
    const detail = !boundary && runId ? await readAsync(bin, ['workflow', 'get', runId, '--verbose', '--json'], plain, timing.readMs) : null;
    if (detail?.status && !ACTIVE.includes(detail.status)) sleepWatcher.end();
    noteOwner(detail);
    // A paused run goes on once it is answered. Without an answer nothing is known, so what the run may need stays.
    const last = detail?.status ?? status;
    if (last && ![...ACTIVE, 'paused'].includes(last)) needed = false;
    // No continuation uses the temp folder in memory, so at a pause it goes once the run's process has ended.
    if (last === 'paused' && ownerGone(detail)) removeTempDir(memory?.dir);
    // A cancel request is taken only while Archon runs, so a run that then ends `process_terminated` was stopped by it.
    const stoppedByCancel = !boundary && clients.length > 0 && status === 'failed' && interruptedOf(detail) !== null;
    if (!boundary && !limited && !clients.length && runId) {
      const check = `hb run --check ${runId} --as <you> to verify and record the result`;
      if (detail?.status === 'failed') {
        const file = failureEvidence(detail, runId);
        out(`hb: run ${runId} failed; ${file ? `structured failure evidence: ${JSON.stringify(file)}` : 'structured failure evidence unavailable'}; run ${check}\n`);
      } else if (!detail?.status) {
        out(`hb: final status and failure evidence unavailable for run ${runId}; run ${check}\n`);
      }
    }
    // A pause the loop saw, or a failed end the loop never saw, is recorded before the run's own recording below; either
    // way a quota stop is kept apart from the verdict, which this does not write.
    if (quota && runId) {
      quota.watch(runId, detail);
      await quota.done();
    }
    server.close();
    // Answer a cancel caller before a recording that may take minutes.
    await Promise.race([
      Promise.all(clients.map(({ socket, challenge }) => new Promise((resolve) => socket.end(JSON.stringify({ status, cleanup, text, starting, stopping, proof: proof(token, challenge, status),
        ...(stoppedByCancel && { stoppedByCancel, cancelProof: cancelProof(token, challenge, status) }) }), resolve)))),
      new Promise((resolve) => setTimeout(resolve, 2000)),
    ]);
    // A run Archon reports ended records its own result through the verified check, with the launch's actor when given.
    // The record lock makes a concurrent wait or check harmless; an already recorded run changes nothing. A refusal stays
    // in the log for the coordinator. An integration is never recorded here: finishing it pushes the candidate to the
    // integration branch, which stays the coordinator's explicit `hb run --check`.
    if (!boundary && runId && actor && currentWorkflow(detail?.workflow_name) !== INTEGRATE &&
        ['completed', 'failed', 'cancelled'].includes(detail?.status)) {
      if (recordedVerdict()) out(`hb: run ${runId} retirement skipped: verdict already recorded\n`);
      else {
        await recordDetached(project, runId, actor, currentAttempt, detail, out);
        if (recordedHere.has(runId)) cleanFinished(project, runId, { print: (line) => out(`hb: ${line}\n`) });
      }
    }
    const artifacts = !boundary && runArtifactsOf(detail, runId);
    if (artifacts) {
      try { await projectSleeps(project, runId, artifacts); }
      catch (e) { out(`hb: the sleep of the computer during run ${runId} is not added to its record: ${String(e?.message ?? e).split('\n')[0]}\n`); }
    }
    process.exit(code ?? 1);
  };
  // Whether a terminal verdict line for this run and this attempt is already in runs.jsonl: recording it again would
  // change nothing. A paused line records no receipt, so a run that pauses, is checked and is then answered must record
  // again when it ends. A resumed run keeps its id, so an earlier attempt's verdict must not stand in for this one.
  const currentAttempt = Number(continuation?.attempt) || 0;
  const recordedVerdict = () => {
    try {
      return fs.readFileSync(statePath(project, 'runs.jsonl'), 'utf8').split('\n').some((line) => {
        try {
          const row = JSON.parse(line);
          return row.run === runId && (Number(row.attempt) || 0) === currentAttempt && RECORDED.includes(row.verdict);
        } catch { return false; }
      });
    } catch { return false; }
  };
  child.on('error', (e) => { out(`hb: cannot start Archon: ${e.message}\n`); finish(1); });
  child.on(boundary || operatorCli(spec.engine) ? 'close' : 'exit', (code) => setTimeout(async () => { await findRun().catch(() => {}); finish(code); }, 200));
}

if (!compiled && process.argv[2] === '--supervise' && isMain(import.meta.url)) {
  supervise();
}
