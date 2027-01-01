// Records a run and its verdict: the run journal, the record lock, the receipt on the backlog and hb run --check.
import { appendJournal } from './run-journal-append.mjs';
import { AsyncLocalStorage } from 'node:async_hooks';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { commonDir } from '../components/backlog/lib/cache.mjs';
import { canonical, parseTask, taskVersion } from '../components/backlog/lib/format.mjs';
import { oneLine } from '../components/backlog/lib/jev.mjs';
import { isFastLaneStop, stopCause } from './runs.mjs';
import { releasePath } from './project.mjs';
import { afterRun, failedRetrospective, recordSteps, underRecordLock } from './retrospect.mjs';
import { fileSuggestions } from './suggestions.mjs';
import { noteTaskRecord } from './task-record.mjs';
import { preserveDeliverables } from './deliverables.mjs';
import { interruptedOf } from './run-interrupted.mjs';
import { INTEGRATE, Refusal, askRecordedHome, closeIntegrate, finishIntegrate, forgottenAnswer } from './integrate.mjs';
import { exists, git, readJson, run, writeJsonAtomic } from './util.mjs';
import { boundHome } from './archon-home.mjs';
import { STATE_DIRS, statePath, currentWorkflow } from './names.mjs';
import { ACTIVE, taskIdInRun } from './task-launch.mjs';
import { withProgress } from './progress.mjs';
import { boundaryExec, safeBoundaryFile } from './step-boundary.mjs';
import { checkProposal as checkRecheckProposal, freshnessProblems } from '../components/backlog/lib/recheck.mjs';
import { TRYOUT } from './tryout.mjs';
import { confirmTryout } from './tryout-confirm.mjs';
import { withRunHome } from './run-listings.mjs';
import { GRILLS, ROUND, hash32, jsonOrNull, readReview, roundGrills, roundProblems, runArtifacts, verifyRun } from './run-verify.mjs';
import { STATUS_READ_MS, archonJson, forgottenRun, gone, goneAnswer, ownerGone, recordedGone, recordedHome } from './archon.mjs';
import { ADJUDICATE, CONFLICT, RECHECK, actorOf, confirmAdjudication, confirmRecheck, inspectProposal, inspectedReceipt, nodeActor, readDir } from './run-proposal.mjs';
import { recoverSourceIntent } from './run-resume.mjs';
import { leadingTaskId, managedBuildBranch, protectedSelection } from './run-prepare.mjs';
import { ancestor, deliver, filer, ledgerTip, routeChange, runRoute, taskScript } from './task-branch.mjs';
import { OPERATOR_STOP_WORKFLOWS, checkOperatorStop, observeQuotaStopLocked, operatorStopResult, operatorStops, quotaCustodyRefusal, recordInterrupted } from './run-stops.mjs';

export const RUNS = (project) => statePath(project, 'runs.jsonl');
// The runs whose verdict this process wrote down: a landing that is then refused has one too (DH-2910).
export const recordedHere = new Set();
export function appendRunsLine(project, line) {
  appendJournal(RUNS(project), line);
  if (settledRunLine(line)) recordedHere.add(line.run);
  shareSpendLine(project, line);
}
// Intent and identity must survive a crash in the order in which they were observed.
export function writeDeliveryLine(project, line) {
  appendJournal(RUNS(project), line, true);
  shareSpendLine(project, line);
}

// What a run's spend counts as, in the Git folder every checkout of the project shares, so the others count the run the same
// way and the lines outlive the checkout that wrote them. Null for a project that is not the top of a checkout.
function sharedSpendFile(project) {
  const common = commonDir(project);
  return common && path.join(common, 'hb/run-spend.jsonl');
}
function shareSpendLine(project, { run, billing, deepseek, verdict, usd, tokens }) {
  if (typeof run !== 'string' || !run || (typeof billing !== 'string' && deepseek !== true)) return;
  const file = sharedSpendFile(project);
  if (!file) return;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    appendJournal(file, { run, billing, deepseek, verdict, usd, tokens });
  } catch { /* The other checkouts then count the run as charged; the run itself goes on. */ }
}

// The delivery launch a managed run started with, from the state folder's runs.jsonl: the last line that names it.
export function deliveryLaunchOf(project, runId, workflow = 'hornbook-task') {
  const file = RUNS(project);
  if (!exists(file)) return null;
  let found = null;
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    try { const row = JSON.parse(line); if (row.run === runId && currentWorkflow(row.workflow) === workflow && row.deliveryLaunch) found = row.deliveryLaunch; } catch { /* a partial journal line */ }
  }
  return found;
}

// The release anchor facts of a hornbook-conflict run (DH-1701): the integration ref its launch proof names and the head it
// delivered, its run branch tip or its worktree HEAD. A head still at the baseline delivered nothing, so only the ancestry of
// the recorded integration head is checked then. Any other run, or one without the proof, gets none and keeps its baseline.
export function conflictAnchor(project, runId, detail) {
  if (currentWorkflow(detail?.workflow_name) !== CONFLICT) return {};
  const proof = deliveryLaunchOf(project, runId, CONFLICT);
  if (typeof proof?.integration !== 'string' || !proof.integration) return {};
  const tip = (cwd, spec) => { const r = cwd ? git(cwd, 'rev-parse', '--verify', '--quiet', `${spec}^{commit}`) : { ok: false }; return r.ok ? r.stdout.trim() : null; };
  const head = (typeof proof.branch === 'string' && tip(project, `refs/heads/${proof.branch}`))
    || (typeof detail?.working_path === 'string' && exists(detail.working_path) && tip(detail.working_path, 'HEAD')) || null;
  const baseline = detail?.checkout_baseline?.commit ?? null;
  return { integrationRef: runRoute(project).ref(proof.integration), ...(head && head !== baseline && { head }) };
}

// The provider profile a run's host launch line records, from the first journal line that names one: a resume appends
// lines of its own, and the original launch decides. Null when the run recorded none.
export function profileOf(project, runId) {
  const file = RUNS(project);
  for (const line of exists(file) ? fs.readFileSync(file, 'utf8').split('\n') : []) {
    try {
      const row = JSON.parse(line);
      if (row?.run === runId && row.profile && typeof row.profile === 'object' && typeof row.profile.id === 'string') return row.profile;
    } catch { /* a blank or partial line */ }
  }
  return null;
}

// What a stopped run needs before a quota handoff may hold or continue it (DH-1173): a managed task workflow launched with a
// provider profile, bound to a task, not protected or integration, and for a build with its host launch proof. `eligible`
// false leaves the run its ordinary recovery. Shared by the custody claim and the handoff, so they cannot disagree.
export const HANDOFF_WORKFLOWS = ['hornbook-task', 'hornbook-groom', 'hornbook-adjudicate', 'hornbook-recheck', TRYOUT];
export function handoffBase(project, runId, detail) {
  const workflow = currentWorkflow(detail?.workflow_name);
  const proof = deliveryLaunchOf(project, runId);
  const protectedRun = /--hb-protected-recheck/.test(detail?.user_message ?? '') || workflow === 'hornbook-integrate';
  const profile = profileOf(project, runId)?.id ?? null;
  const task = proof?.task ?? taskIdInRun(detail?.user_message);
  return { workflow, proof, protectedRun, profile, task, eligible: HANDOFF_WORKFLOWS.includes(workflow) && !protectedRun && !!profile && !!task && (workflow !== 'hornbook-task' || !!proof) };
}

// The Claude config folder a run recorded at launch, from the first journal line that names one: a resume appends lines of
// its own, and the original launch decides. Null for a run of a release that does not apply, or recorded before this existed.
export function claudeConfigOf(project, runId) {
  const file = RUNS(project);
  for (const line of exists(file) ? fs.readFileSync(file, 'utf8').split('\n') : []) {
    try {
      const c = JSON.parse(line);
      if (c?.run === runId && typeof c.claudeConfig?.dir === 'string' && typeof c.claudeConfig.source === 'string') return { dir: c.claudeConfig.dir, source: c.claudeConfig.source };
    } catch { /* a blank or partial line */ }
  }
  return null;
}

// The last stop reason the state folder's runs.jsonl holds for a run, so hb run --check decides as hb run did.
export function recordedStop(project, runId) {
  let found = null;
  const text = exists(RUNS(project)) ? fs.readFileSync(RUNS(project), 'utf8') : '';
  for (const line of text.split('\n')) {
    try {
      const r = JSON.parse(line);
      if (r?.run === runId && typeof r.stopped === 'string') found = r.stopped;
    } catch { /* a blank or partial line */ }
  }
  return found;
}

// One journal line that settles its run for the brief: a verdict, unless it was paused, with a time, or a complete
// retirement (run, retired: true, a nonblank reason and actor, and a time). Anything less leaves the run to record.
export function settledRunLine(row) {
  if (!row || typeof row.run !== 'string' || !row.run) return null;
  if (typeof row.verdict === 'string' && row.verdict !== 'paused' && row.at != null) return { verdict: row.verdict };
  if (row.retired === true && typeof row.reason === 'string' && row.reason.trim() && typeof row.by === 'string' && row.by.trim() && row.retiredAt != null) return { verdict: 'retired', reason: row.reason, by: row.by };
  return null;
}

// Every well-formed journal line, in the order it was written.
export const journalLines = (project) => jsonLines(RUNS(project));
function jsonLines(file) {
  if (!exists(file)) return [];
  return fs.readFileSync(file, 'utf8').split('\n').flatMap((line) => {
    try { const r = JSON.parse(line); return r && typeof r === 'object' && !Array.isArray(r) ? [r] : []; } catch { return []; }
  });
}

// This checkout's journal, then the lines all checkouts share. A shared file that cannot be read adds nothing.
function spendLines(project) {
  const own = journalLines(project);
  const file = sharedSpendFile(project);
  try { return file ? [...own, ...jsonLines(file)] : own; } catch { return own; }
}

// The charge mode each run's launch recorded; a line that says charged wins, else the last one. A run with none (started
// from hb ui or the Archon command line) is absent here and counts as charged, the conservative default.
export function runBillings(project, lines = spendLines(project)) {
  const billings = new Map();
  for (const row of lines) if (typeof row?.run === 'string' && typeof row.billing === 'string' && billings.get(row.run) !== 'charged') billings.set(row.run, row.billing);
  return billings;
}
export const billingFor = (project, runId) => runBillings(project).get(runId) ?? 'charged';

// The route each run's launch and verdict lines recorded: `deepseek` for a run hb launched as a DeepSeek run, else null.
// A run may name the marker on any of its lines, so a plain later line does not erase it.
export function runModes(project) {
  const modes = new Map();
  for (const row of spendLines(project)) {
    if (typeof row?.run !== 'string' || !row.run) continue;
    if (row.deepseek === true || !modes.has(row.run)) modes.set(row.run, row.deepseek === true ? 'deepseek' : null);
  }
  return modes;
}

// The priced USD and tokens each finished DeepSeek run's verdict line recorded; a running DeepSeek run has no entry. A
// `paused` line is not final, so a paused DeepSeek run is still running and read from Archon until a final line prices it.
export function deepseekSpend(project) {
  const spent = new Map();
  for (const r of spendLines(project)) {
    if (typeof r.run === 'string' && r.run && r.deepseek === true && typeof r.verdict === 'string' && r.verdict !== 'paused'
      && Number.isFinite(r.usd) && r.usd >= 0) spent.set(r.run, { usd: r.usd, tokens: Number.isFinite(r.tokens) ? r.tokens : 0 });
  }
  return spent;
}

// The day and the cost page's route reader: a DeepSeek run's recorded price from the run log, `{ running: true }` for a
// DeepSeek run that has not finished, and null for every other run.
export function deepseekReader(project) {
  const modes = runModes(project);
  const spent = deepseekSpend(project);
  return (id) => (modes.get(id) === 'deepseek' ? spent.get(id) ?? { running: true } : null);
}

// The spend the harness recorded for each run a spend limit stopped, as a Map from run id: the last journal line of a run
// with a non-empty `stopped` and a `usd` above 0. The journal's `usd` is 0 both when nothing was metered and when nothing was spent.
export function stoppedSpend(project) {
  const spent = new Map();
  for (const r of journalLines(project)) {
    if (typeof r.run === 'string' && r.run && typeof r.stopped === 'string' && r.stopped.trim() && Number.isFinite(r.usd) && r.usd > 0) spent.set(r.run, r.usd);
  }
  return spent;
}

export const RECOVERY_MODES = ['resume', 'adopt'];
const attemptNumber = (value) => (Number.isSafeInteger(value) && value > 0 ? value : 0);

// The highest continuation attempt ever recorded for a run, failed launches included, so an attempt number is never
// reused. Legacy runs have none and are attempt zero.
export function lastAttemptOf(project, runId) {
  let last = 0;
  for (const row of journalLines(project)) {
    if (row.run === runId && RECOVERY_MODES.includes(row.recovery)) last = Math.max(last, attemptNumber(row.attempt));
  }
  return last;
}

// The new run an adoption started from this source, or null. Only a started adoption counts: a failed adopt launch
// started nothing, and a resume continues the same run id, so neither makes the source adopted. The supervisor's launch
// line stands in when the confirmation was lost with its recovering process, because Archon already named the new run.
export function adoptionOf(project, runId) {
  const rows = journalLines(project);
  let adoptedAs = null;
  let launched = null;
  for (const row of rows) {
    if (row.run === runId && row.recovery === 'adopt' && row.state === 'started' && row.continuedBy) adoptedAs = row.continuedBy;
    if (row.run && row.deliveryLaunch?.continuation?.mode === 'adopt' && row.deliveryLaunch.continuation.sourceRun === runId) launched = row.run;
  }
  return adoptedAs ?? launched;
}

// The latest attempt a run recorded, even when that attempt failed: a check after a failed continuation records the run
// under that attempt, so a later success is a new receipt and the failed attempt keeps its own.
export function latestAttemptOf(project, runId) {
  let latest = null;
  for (const row of journalLines(project)) {
    if (row.run !== runId || !RECOVERY_MODES.includes(row.recovery) || !attemptNumber(row.attempt)) continue;
    if (!latest || attemptNumber(row.attempt) >= attemptNumber(latest.attempt)) latest = row;
  }
  return latest;
}

// One record lock per run. The git ref refs/hb/record/<run> holds a blob with the holder's host, pid, token and time. It
// is created only when absent and deleted only while it still holds the caller's blob, so every change is a compare-and-
// swap on the exact blob read. A holder on this machine whose process is gone is reclaimed that way, and so is a lock this
// process could not release; any other live, other-host or unreadable holder is never removed. A caller that waits longer
// than waitMs refuses, having recorded nothing; a live local holder the caller's patient(holder) accepts is waited for up
// to patientMs instead, and waitMs starts again there.
const recordRef = (runId) => `refs/hb/record/${runId}`;
const NO_REF = '0'.repeat(40);
// The locks this call chain holds, so a check that must re-read status under a lock can call the one recording path without
// waiting on itself. Each key is the resolved project and the run id. The marker follows the async call chain, not the
// process: two recoveries of one run started together in one process are rivals and wait for each other, while a nested
// call made by the holder passes straight through.
const recordLockScope = new AsyncLocalStorage();
const lockKey = (project, runId) => `${path.resolve(project)}\0${runId}`;
const holdsRecordLock = (key) => recordLockScope.getStore()?.has(key) ?? false;
const underRecordScope = (key, fn) => recordLockScope.run(new Set([...(recordLockScope.getStore() ?? []), key]), fn);
function holderOf(project, sha) {
  const r = git(project, 'cat-file', '-p', sha);
  try { return r.ok ? JSON.parse(r.stdout) : null; } catch { return null; }
}
// The git lock files that stop a change of the ref, found by path in the common git directory rather than in git's message.
const STALE_LOCK_MS = 60000;
function refLockFiles(project, ref) {
  const common = git(project, 'rev-parse', '--git-common-dir');
  if (!common.ok) return [];
  const dir = path.resolve(project, common.stdout.trim());
  return [path.join(dir, `${ref}.lock`), path.join(dir, 'packed-refs.lock')].filter((f) => fs.existsSync(f));
}
// A process killed while it changed the ref can leave git's lock file behind; a live git holds one for milliseconds.
// Removes the files past that age, says so on one line, and returns the files found and whether one was removed.
function clearStaleLockFiles(project, runId, by, say) {
  const inWay = refLockFiles(project, recordRef(runId));
  const removed = inWay.filter((f) => { try { if (Date.now() - fs.statSync(f).mtimeMs <= STALE_LOCK_MS) return false; fs.rmSync(f); return true; } catch { return false; } });
  if (removed.length) say(`hb: removed the stale git lock file ${removed.join(' and ')} left by ${by} on run ${runId}'s record lock`);
  return { inWay, removed: removed.length > 0 };
}
const endedHolder = (holder) => holder?.host === os.hostname() && recordedGone(holder.pid, holder.at);
// The blobs of locks whose release git refused: this process is done with them, so its next call takes them over.
const unreleased = new Set();
// Who holds a run's record lock, read only (DH-2232): { host, pid }, both null when the holder is unreadable, or null when
// the lock is free or its holder on this machine has gone, as withRecordLock judges a holder.
export function recordLockHolder(project, runId, { unknown = null } = {}) {
  const held = git(project, 'rev-parse', '-q', '--verify', recordRef(runId));
  if (!held.ok) return held.status === 1 ? null : unknown;
  const holder = holderOf(project, held.stdout.trim());
  if (endedHolder(holder)) return null;
  return { host: holder?.host ?? null, pid: holder?.pid ?? null };
}
// The longer wait a caller may grant a holder it names as patient: hb run --wait grants it to the run's own supervisor.
const PATIENT_MS = 30 * 60000;
export async function withRecordLock(project, runId, fn, { waitMs = 60000, patient = null, patientMs = PATIENT_MS, pollMs = 250, say = (m) => console.error(m) } = {}) {
  const key = lockKey(project, runId);
  if (holdsRecordLock(key)) return fn();
  // A folder that is not a git repository has no backlog ledger to record into, so there is no record to lock.
  if (!git(project, 'rev-parse', '--git-dir').ok) return underRecordScope(key, fn);
  const ref = recordRef(runId);
  const mine = run('git', ['hash-object', '-w', '--stdin'], { cwd: project, input: `${JSON.stringify({ host: os.hostname(), pid: process.pid, token: randomBytes(8).toString('hex'), at: new Date().toISOString() })}\n` }).stdout.trim();
  const start = Date.now();
  // waitMs counts from the last look that saw the patient holder: it may free the lock between the two git calls of a look.
  let from = start;
  let said = false;
  for (;;) {
    if (git(project, 'update-ref', ref, mine, NO_REF).ok) break;
    const read = git(project, 'rev-parse', '-q', '--verify', ref);
    const held = read.stdout.trim();
    const holder = held ? holderOf(project, held) : null;
    const own = unreleased.has(held);
    if (own && git(project, 'update-ref', ref, mine, held).ok) { unreleased.delete(held); break; }
    const ended = endedHolder(holder);
    if (ended && git(project, 'update-ref', '-d', ref, held).ok) continue;
    // Without a ref nobody holds the lock. Git also exits 1 for a broken ref, but warns: that lock is unreadable, not free.
    const free = read.status === 1 && !read.stderr.trim();
    let inWay = [];
    if (ended || own || free) {
      const left = clearStaleLockFiles(project, runId, ended ? `ended process ${holder.pid}` : 'an ended process', say);
      if (left.removed) continue;
      inWay = left.inWay;
    }
    const who = `${holder ? `process ${holder.pid} on ${holder.host}` : 'another process'}${inWay.length ? `, git lock file ${inWay.join(' and ')} in the way` : ''}`;
    // Only a live holder on this machine that the caller names is waited for past waitMs.
    const longer = holder?.host === os.hostname() && !ended && Boolean(patient?.(holder));
    if (longer) from = Date.now();
    if (longer ? from - start >= patientMs : Date.now() - from >= waitMs) throw new Error(`run ${runId} is being recorded by ${who}; waited ${longer ? '30 minutes for the run\'s own supervisor' : '60 seconds'}; nothing recorded`);
    if (!said) { say(`hb: waiting for the record lock of run ${runId}, held by ${who}`); said = true; }
    await new Promise((r) => setTimeout(r, pollMs));
  }
  try { return await underRecordScope(key, () => underRecordLock(runId, fn)); } finally {
    const release = () => git(project, 'update-ref', '-d', ref, mine).ok;
    if (!release() && !(clearStaleLockFiles(project, runId, 'an ended process', say).removed && release())) unreleased.add(mine);
  }
}

// Writes the run's step rows under the record lock; the error, if any, is returned for the retrospective to report.
const stepRows = (project, record) => { try { recordSteps(project, record); return null; } catch (err) { return err; } };

// A run whose record is final: suggestions are collected only then, never for a paused, cancelled or running run.
export const finalRun = (record) => record.status === 'completed' || record.status === 'failed';

// The one path that verifies a finished run and records its receipts, for hb run, --check and --wait. It runs under the
// run's record lock, so concurrent calls record once: the second one verifies and writes a batch that adds nothing.
export async function verifyAndRecord(project, runId, workflow, opts = {}) {
  const pieces = await recordPieces(project, runId, workflow, opts);
  return finishRecord(project, pieces, opts.filingExec);
}

// The recording pass alone: verify, write the receipts and collect suggestions under the run's record lock. The
// retrospective is not part of it, so a caller that takes the lock around a status read can release it before the
// retrospective's filing call, which may take minutes. A caller's timing object gets the milliseconds of the verification,
// the receipts and the filing (DH-1791).
async function recordPieces(project, runId, workflow, { actor, trustedId, message, records = true, digest, setAside, lock, filingExec, recovery, reverify = false, detail, timing, keepAnswer = false } = {}) {
  const kind = currentWorkflow(workflow);
  // Suggestions share the record lock so concurrent checks cannot file or note the same item twice.
  return withRecordLock(project, runId, async () => {
    const deferred = {};
    // A verified quota stop is recorded before the verdict is read, so the run record the verdict writes carries it. A
    // failure to observe never changes the run's verdict or receipts.
    await observeQuotaStopLocked(project, runId, { read: recovery ? (_project, args, timeout) => recovery.read(args, timeout) : archonJson, detail }).catch((e) => { if (e.recoveryBinding) throw e; });
    const record = lap(timing, 'verify', () => verifyRun(project, runId, workflow, { actor, recovery, recordStops: true, deferVerdict: deferred }));
    // The verdict line goes down once the receipts are in: a recording killed before then leaves the run unrecorded, so
    // the next check or pump finishes it. A repeated plain check adds no second line for the same verdict, because the
    // line already describes that completion; --reverify records the fresh verification again.
    const writeVerdict = () => {
      const row = deferred.row;
      if (!row) return;
      const earlier = journalLines(project).filter((r) => r?.run === row.run && (Number(r.attempt) || 0) === (Number(row.attempt) || 0) && r.verdict === row.verdict
        // A run can pause again in the same attempt: another wait is another pause.
        && r.waitingSince === row.waitingSince);
      if (earlier.length && !reverify && !deferred.unfinishedBefore) return;
      // The reason written first for the attempt stays, as in its receipt.
      const why = earlier.find((r) => r.stopCause)?.stopCause;
      if (why) row.stopCause = why;
      appendRunsLine(project, row);
      return row;
    };
    if (record.operatorStop) { writeVerdict(); return { result: record, record, retro: false }; }
    // Without a digest a tryout is recorded as any other run is; the digest is the coordinator's confirmation of its list.
    if (kind === ADJUDICATE || kind === RECHECK || (kind === TRYOUT && digest !== undefined)) {
      writeVerdict();
      if (digest === undefined) {
        const proposal = inspectProposal(record);
        const adjudicated = kind === ADJUDICATE && proposal ? inspectedReceipt(project, record, proposal) : null;
        return { result: { ...record, recorded: null, proposal, ...(adjudicated && { adjudicated }) }, record, retro: false };
      }
      const recorded = lap(timing, 'receipt', () => {
        const detail = archonJson(project, ['workflow', 'get', runId], STATUS_READ_MS);
        if (kind === TRYOUT) {
          ledgerTip(project, runRoute(project));
          return confirmTryout(project, record, { id: leadingTaskId(detail.user_message), actor, digest, setAside, task: (args) => taskScript(project, args), reviewer: nodeActor(record, 'refute') });
        }
        return kind === ADJUDICATE ? confirmAdjudication(project, record, detail, actor, digest) : confirmRecheck(project, record, detail, actor, digest);
      });
      return { result: { ...record, recorded }, record, retro: true, stepsError: lap(timing, 'filing', () => stepRows(project, record)),
        suggestions: finalRun(record) ? lap(timing, 'filing', () => fileSuggestions(project, record, { runTask: filer(project, filingExec) })) : null };
    }
    // A passed record is read as it stands only once its delivery and receipts are recorded; an unfinished one is marked, so
    // the plain check that the delivery refusal names still retries it.
    const unfinished = (why) => { if (record.artifacts && exists(record.artifacts)) writeJsonAtomic(path.join(record.artifacts, 'run-record.json'), { ...record, unfinished: why }); };
    let recorded = null;
    recovery?.verify();
    // An outstanding quota custody hold defers settlement before any checkout, index or ref write: the run is reported with
    // its evidence and the hold, and its delivery stays pending (DH-1173).
    const custody = !records || record.status === 'paused' ? null : lap(timing, 'receipt', () => quotaCustodyRefusal(project, runId, { settlement: true }));
    if (custody) recorded = { held: custody, custody: true, delivery: { outcome: 'pending', reason: custody } };
    else try { recorded = !records || record.status === 'paused' ? null : lap(timing, 'receipt', () => recordRun(project, record, actor, trustedId, message, recovery)); } catch (e) { if (e.recoveryBinding) throw e; unfinished('receipts not recorded'); throw e; }
    // A held run is not settled: its verdict line waits for the recording that preserves its work.
    const appended = custody ? null : writeVerdict();
    if (recorded?.delivery?.outcome === 'refused' || recorded?.refused) unfinished('delivery or receipts refused');
    recovery?.verify();
    const stepsError = lap(timing, 'filing', () => stepRows(project, record));
    recovery?.verify();
    const filed = {
      suggestions: finalRun(record) ? lap(timing, 'filing', () => fileSuggestions(project, record, { runTask: filer(project, filingExec) })) : null,
      taskRecord: finalRun(record) ? lap(timing, 'filing', () => noteTaskRecord(record, { runTask: filer(project, filingExec) })) : null,
      deliverables: finalRun(record) ? preserveDeliverables(record, { project }) : null };
    // Last, so an answer in the record means that everything above was done.
    if (keepAnswer && appended && !stepsError && leftToSupervisor(project, record, { recorded, ...filed })) {
      try { writeJsonAtomic(path.join(record.artifacts, 'run-record.json'), { ...record, answer: { recorded, ...filed } }); }
      catch { /* a wait then checks the run in full */ }
    }
    return { appended, result: { ...record, recorded }, record, retro: true, stepsError, ...filed };
  }, lock);
}

// Whether a recording settled everything and the supervisor that made it goes on to clean up after the run: the
// conditions recordDetached (src/detach.mjs) sets for that. Only then may a wait show the answer and clean up nothing.
function leftToSupervisor(project, record, { recorded, suggestions, taskRecord, deliverables }) {
  return record.status === 'completed' && record.verdict === 'passed' && record.outcome !== 'refusal-repaired' && !!record.workingPath
    && !recorded?.held && !recorded?.refused && (!recorded?.delivery || ['unchanged', 'pushed'].includes(recorded.delivery.outcome))
    && (currentWorkflow(record.workflow) !== 'hornbook-groom' || !!recorded?.proposalApplied)
    && !suggestions?.error && !suggestions?.failed && !taskRecord?.error && deliverables?.status !== 'incomplete'
    && record.continuation?.mode !== 'adopt' && !launchLine(project, row => row.run === record.run && row.recovery === 'adopt');
}

// The answer the run's supervisor kept for this very end of the run (DH-2795), or null: another end, a newer attempt, an
// unfinished record or a missing verdict line leaves the wait to check the run in full. Every full check drops the answer.
function supervisorAnswer(project, runId, detail) {
  const { answer, ...record } = readJson(path.join(runArtifacts(detail, runId), 'run-record.json'), null) ?? {};
  const attempt = lastAttemptOf(project, runId);
  const sameEnd = (row, at) => row?.run === runId && row.verdict === 'passed' && (Number(row.attempt) || 0) === attempt && at === detail.completed_at;
  return answer && !record.unfinished && detail.status === 'completed' && detail.completed_at && sameEnd(record, record.completedAt)
    && journalLines(project).some((row) => sameEnd(row, row?.at)) ? { ...record, ...answer, retrospective: null, leftToSupervisor: true } : null;
}

// The retrospective runs after release, including for confirmed adjudications but not inspections. A step row that could
// not be written is the retrospective's failure; the verdict and receipts above stand. Suggestions follow the same rule:
// only a final run is read, and their failure never changes the verdict.
function finishRecord(project, { result, record, retro, stepsError, suggestions, taskRecord, deliverables }, filingExec, recovery, timing) {
  recovery?.verify();
  return retro ? {
    ...result,
    retrospective: stepsError ? failedRetrospective(stepsError) : lap(timing, 'filing', () => afterRun(project, { record, runTask: filer(project, filingExec) })),
    suggestions,
    taskRecord,
    deliverables,
  } : result;
}

// The CLI can exit before the run's final status is written; wait briefly for a settled status.
export async function settle(project, runId, ms = 60000) {
  const end = Date.now() + ms;
  for (;;) {
    const { status } = archonJson(project, ['workflow', 'get', runId], STATUS_READ_MS);
    if (!ACTIVE.includes(status) || Date.now() > end) return status;
    await new Promise((r) => setTimeout(r, 2000));
  }
}

// Re-checks a settled run; a running run is reported without recording anything. The status is re-read under the run's
// record lock, the lock recovery also takes: a check cannot record a run while a continuation is starting, and a
// continuation cannot start under a check that is recording. The retrospective runs after the lock is released, so its
// filing call never holds up a recovery.
export async function checkRun(project, runId, actor, options = {}) {
  // A run is settled through the engine home that owns it (DH-1152); a protected recheck records no Archon run.
  if (options?.recovery || protectedLaunchOf(project, runId)) return withProgress(() => checkRunBody(project, runId, actor, options));
  if (!boundHome()) askRecordedHome(project, runId);
  return withProgress(() => withRunHome(project, runId, () => checkRunBody(project, runId, actor, options)));
}

// A retained host may be unable to enforce a newer write guard. Recognize the same read-only result before handing off.
export function storedRunVerdict(detail, runId, { reverify, digest, reconcile, close } = {}) {
  if (reverify || digest !== undefined || reconcile || close || ACTIVE.includes(detail.status) ||
      [INTEGRATE, ADJUDICATE, RECHECK].includes(currentWorkflow(detail.workflow_name))) return null;
  const stored = readJson(path.join(runArtifacts(detail, runId), 'run-record.json'), null);
  return stored?.verdict === 'passed' && !stored.unfinished && stored.run === runId && stored.workingPath && !exists(stored.workingPath)
    ? { ...stored, recorded: null, readOnly: true } : null;
}

async function checkRunBody(project, runId, actor, { digest, setAside, reconcile, close, reverify, lock, filingExec, recovery, timing, onVerdict, waited } = {}) {
  const protectedRun = protectedLaunchOf(project, runId);
  if (protectedRun) {
    if (recovery || reconcile || close) throw new Error('protected rechecks cannot use recovery, reconciliation or closing');
    return withRecordLock(project, runId, () => checkProtectedRun(project, runId, protectedRun, actor, digest), lock);
  }
  const query = recovery ? (_project, args, timeout) => recovery.read(args, timeout) : archonJson;
  recovery?.verify();
  const settled = await withRecordLock(project, runId, async () => {
    // The detail a wait polled is still this run's end: a continuation journals its attempt under this lock first.
    const kept = waited && supervisorAnswer(project, runId, waited);
    if (kept) return { result: kept };
    let detail;
    try { detail = query(project, ['workflow', 'get', runId], STATUS_READ_MS); }
    catch (e) {
      if (recovery) throw e;
      const hold = operatorStops(project).get(runId);
      if (hold && !hold.operatorStopResolution) return { result: operatorStopResult(project, hold, actor) };
      if (close && !reconcile) return { result: await closeIntegrate(project, runId, actor) };
      if (forgottenRun(project, runId).forgotten) throw new Error(forgottenAnswer(project, runId, actor));
      if (boundHome()) throw e;
      // No home answered the run (DH-2185): say so, name the home its launch recorded, and keep Archon's own words.
      const recorded = recordedHome(project, runId);
      throw new Error(`run ${runId} is in no Archon home in use${recorded ? `; its launch recorded the Archon home ${recorded}` : ''}: ${e.message}`);
    }
    if (recovery && (detail.id !== runId || detail.workflow_name !== (recovery.workflow ?? 'hornbook-task') || detail.status !== (recovery.status ?? 'failed'))) throw new Error('historical run changed before recording');
    if (reconcile && currentWorkflow(detail.workflow_name) !== INTEGRATE) throw new Error(`--reconcile applies only to ${INTEGRATE} runs; ${runId} is ${detail.workflow_name}`);
    if (close && currentWorkflow(detail.workflow_name) !== INTEGRATE) throw new Error(`--close applies only to ${INTEGRATE} runs; ${runId} is ${detail.workflow_name}`);
    if (close && reconcile) throw new Error('--close and --reconcile are different recoveries; give one');
    if (setAside && currentWorkflow(detail.workflow_name) !== TRYOUT) throw new Error(`--set-aside applies only to ${TRYOUT} runs; ${runId} is ${detail.workflow_name}`);
    if (digest !== undefined && ![ADJUDICATE, RECHECK, TRYOUT].includes(currentWorkflow(detail.workflow_name))) {
      if (currentWorkflow(detail.workflow_name) === INTEGRATE) throw new Refusal('digest-refused', `--digest confirms only ${ADJUDICATE}, ${RECHECK} or ${TRYOUT} runs; ${runId} is ${INTEGRATE}; nothing finished`);
      throw new Error(`--digest confirms only ${ADJUDICATE}, ${RECHECK} or ${TRYOUT} runs; ${runId} is ${detail.workflow_name}`);
    }
    if (close) return { result: await closeIntegrate(project, runId, actor) };
    const operator = await checkOperatorStop(project, runId, actor, { read: query, detail, lock, recovery });
    if (operator) return { result: operator };
    // An ownerless source run that a later run adopted is history: its continuation is checked, not recorded again.
    const continuedAs = currentWorkflow(detail.workflow_name) === 'hornbook-task' ? adoptionOf(project, runId) : null;
    // Only the workflows whose stops the harness records keep their interrupted runs apart; a landing or review run keeps
    // its own recovery. A run hb's spend guard stopped keeps that stop, and an adopted one is continued (DH-1201).
    const interrupted = OPERATOR_STOP_WORKFLOWS.includes(currentWorkflow(detail.workflow_name)) ? interruptedOf(detail) : null;
    if (interrupted && !continuedAs && !recordedStop(project, runId)) return { result: recordInterrupted(project, runId, detail, actor, interrupted) };
    if (ACTIVE.includes(detail.status)) {
      const claudeConfig = claudeConfigOf(project, runId);
      // A run whose process is gone keeps verdict running (the pump and hb deliver branch on it) with the mark and answer.
      const dead = detail.status === 'running' && ownerGone(detail);
      return { result: { run: runId, status: detail.status, workflow: detail.workflow_name, verdict: 'running', problems: [], recorded: null, ...(claudeConfig && { claudeConfig }),
        ...(dead && { ownerGone: true, message: goneAnswer(runId, detail.workflow_name, actor ?? '<you>') }) } };
    }
    if (continuedAs) {
      return { result: { run: runId, status: detail.status, workflow: detail.workflow_name, verdict: 'continued', continuedBy: continuedAs,
        problems: [], recorded: null,
        message: `hb: run ${runId} was adopted by run ${continuedAs}; check that run with: hb run --check ${continuedAs} --as ${actor}` } };
    }
    if (currentWorkflow(detail.workflow_name) === INTEGRATE) return { result: await finishIntegrate(project, runId, actor, { reconcile }) };
    // Show the stored verdict for a recorded pass whose worktree is gone, without verifying or recording it again.
    // --reverify verifies it again; an unfinished record (delivery refused, receipts not recorded) is checked as before.
    if (!reverify && digest === undefined && !reconcile && currentWorkflow(detail.workflow_name) !== ADJUDICATE && currentWorkflow(detail.workflow_name) !== RECHECK) {
      const verbose = query(project, ['workflow', 'get', runId, '--verbose'], STATUS_READ_MS);
      const stored = storedRunVerdict({ ...detail, transcript_path: verbose.transcript_path }, runId);
      if (stored) {
        // A pending or changed build record can still be noted; an already noted text adds no line.
        return { result: { ...stored, taskRecord: finalRun(stored) ? lap(timing, 'filing', () => noteTaskRecord(stored, { runTask: filer(project, filingExec) })) : null,
          deliverables: finalRun(stored) ? preserveDeliverables(stored, { project }) : null } };
      }
    }
    // The task to deliver comes from Archon's record of the run message hb built, not from a file inside the run.
    const trustedId = currentWorkflow(detail.workflow_name) === CONFLICT ? leadingTaskId(detail.user_message)
      : String(detail.user_message ?? '').trim().match(/^Backlog task (\S+) /)?.[1] ?? null;
    return { pieces: await recordPieces(project, runId, detail.workflow_name, { actor, trustedId, message: detail.user_message, digest, setAside, lock, filingExec, recovery, reverify, detail, timing,
      // Only a run's supervisor asks for the verdict line it wrote, and only it cleans up after the recording.
      keepAnswer: !!onVerdict }) };
  }, lock);
  if (settled.pieces?.appended) onVerdict?.(settled.pieces.appended);
  return settled.pieces ? finishRecord(project, settled.pieces, filingExec, recovery, timing) : settled.result;
}

// A later naming of the same detached launch supersedes the guess, even for lookups by run ID.
export function effectiveLaunches(lines) {
  const last = new Map();
  for (const row of lines) if (row?.launch && row.run) last.set(row.launch, row);
  return lines.filter(row => !row?.launch || !row.run || last.get(row.launch) === row);
}

export function launchLine(project, match) {
  const file = RUNS(project);
  if (!exists(file)) return null;
  const launches = [];
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    try { const row = JSON.parse(line); if (row?.launch) launches.push(row); } catch { /* a blank or partial line */ }
  }
  return effectiveLaunches(launches).findLast(match) ?? null;
}

export const protectedLaunchOf = (project, run) => launchLine(project, (row) => row.run === run && row.stepBoundary);

export function protectedControl(launch, run) {
  const dir = launch.stepBoundary;
  const control = readJson(path.join(dir, 'launch.json'));
  const named = readJson(path.join(dir, 'run.json'));
  if (control.dir !== dir || control.root !== path.join(dir, 'root') || named.run !== run ||
      control.workflow !== RECHECK || !['codex', 'claude'].includes(control.provider) || (control.route ?? 'codex') !== control.provider ||
      control.selection.ledger !== launch.ledger) {
    throw new Error('protected recheck host launch evidence does not match the requested run');
  }
  return { ...control, ...named, outcome: readJson(path.join(dir, 'outcome.json'), null) };
}

function checkProtectedRun(project, run, launch, actor, digest) {
  const boundary = protectedControl(launch, run);
  const { selection, root, state, dir, outcome, release } = boundary;
  const result = { run, workflow: RECHECK, status: 'running', verdict: 'running', stepBoundary: true, release,
    problems: [], gates: {}, recorded: null, tokens: { total: 0, run: 0 } };
  if (!outcome) {
    if (gone(boundary.supervisorPid)) throw new Error('protected recheck supervisor ended without a trusted terminal record');
    if (digest !== undefined) throw new Error('a protected recheck can be confirmed only after it completes');
    return result;
  }
  if (outcome.status === 'cancelled') {
    return { ...result, status: 'cancelled', verdict: 'cancelled', exitCode: 1,
      problems: outcome.authErased ? [] : ['staged sign-in cleanup failed'],
      message: `hb: protected run ${run} cancelled${outcome.authErased ? '' : '; staged sign-in cleanup failed'}` };
  }
  try {
    if (outcome.stopped) throw new Error(`spend limit: ${outcome.stopped}`);
    if (outcome.rejected) throw new Error(outcome.rejected);
    if (outcome.code !== 0 || !outcome.authErased) throw new Error('the supervised protected recheck failed or did not finish cleanly');
    result.tokens = outcome.tokens;
    result.spend = outcome.spend;
    result.status = outcome.workflowStatus === 'completed' ? 'completed' : 'failed';
    const gates = ['provenance', 'load', 'review', 'save-proposal', 'final-gate'];
    if (result.status !== 'completed' || outcome.reviewer?.provider !== boundary.provider || outcome.reviewer.model !== boundary.model ||
        !gates.every((id) => outcome.gates?.[id] === 'completed')) {
      throw new Error('protected workflow did not complete its pinned gates');
    }
    const git = (...args) => boundaryExec(root, ['/usr/bin/env', 'GIT_OBJECT_DIRECTORY=/work/.git/objects',
      'GIT_ALTERNATE_OBJECT_DIRECTORIES=', '/usr/bin/git', ...args], 30000, state);
    const clean = git('status', '--porcelain', '--untracked-files=all');
    const head = git('rev-parse', 'HEAD');
    if (clean.status !== 0 || clean.stdout || head.status !== 0 || head.stdout.trim() !== boundary.baseline) {
      throw new Error('protected review checkout changed or could not be verified');
    }
    const identities = [];
    const file = (name) => safeBoundaryFile(root, [...boundary.artifacts, name], 1024 * 1024, identities);
    const json = (name) => {
      const bytes = file(name);
      try { return JSON.parse(bytes); } catch { throw new Error(`protected artifact ${name} is not JSON`); }
    };
    const context = json('provenance.json');
    const loaded = json('selection.json');
    if (context.run !== run || context.release !== release || context.lockFingerprint !== boundary.lockFingerprint || context.workflow !== RECHECK ||
        context.baseline !== boundary.baseline || context.task !== boundary.message || JSON.stringify(loaded) !== JSON.stringify(selection)) {
      throw new Error('protected artifact provenance or selection differs from trusted launch evidence');
    }
    const bytes = file('proposal.json');
    const proposal = checkRecheckProposal(bytes, { run, task: selection.id, subject: 'code', head: selection.head, selection });
    if (proposal.problems.length) throw new Error(`protected proposal refused: ${proposal.problems.join('; ')}`);
    const script = path.join(releasePath(project, release), 'bin/task.mjs');
    const snapshot = { digest: proposal.digest, identities, gates, run, checkout: boundary.baseline };
    const recordFile = path.join(dir, 'inspection.json');
    const artifacts = path.join(dir, 'snapshot');
    const saved = path.join(artifacts, 'proposal.json');
    if (digest !== undefined) {
      const inspected = readJson(recordFile, null);
      if (digest !== proposal.digest || JSON.stringify(inspected) !== JSON.stringify(snapshot)) {
        throw new Error('protected proposal was not inspected or its artifacts changed; inspect it again');
      }
    } else {
      const current = protectedSelection(project, selection.id, selection.head, selection.covered?.receipt, script);
      const stale = freshnessProblems(selection, current);
      if (current.condition === 'PAUSED' || stale.length) throw new Error(`stale protected recheck: ${stale.join('; ') || 'task is paused'}`);
    }
    fs.mkdirSync(artifacts, { recursive: true, mode: 0o700 });
    fs.writeFileSync(saved, bytes);
    writeJsonAtomic(path.join(artifacts, 'selection.json'), selection);
    writeJsonAtomic(recordFile, snapshot);
    Object.assign(result, { verdict: 'passed', artifacts, gates: Object.fromEntries(gates.map((id) => [id, 'completed'])),
      provenance: { provider: boundary.provider, requestedModel: boundary.model } });
    if (digest !== undefined) result.recorded = confirmRecheck(project, result, { user_message: `${selection.id} code ${selection.head}` }, actor, digest, script);
    else result.proposal = { file: saved, bytes, digest: proposal.digest };
    return result;
  } catch (error) {
    return { ...result, status: result.status === 'running' ? 'failed' : result.status,
      verdict: 'blocked', problems: [error.message], recorded: null };
  }
}

// Every delivery launch line of a runs.jsonl for a task, oldest first: the run ids and branches a resumed delivery may
// recognise without another launch. A run recorded twice is one attempt, so a stop that writes the line again cannot
// make a single attempt look ambiguous.
export function deliveryLinesOf(lines, task) {
  const found = [];
  const seen = new Set();
  const intents = new Map();
  for (const r of effectiveLaunches(lines)) {
    if (!r || currentWorkflow(r.workflow) !== 'hornbook-task' || r.deliveryLaunch?.task !== task) continue;
    const branch = r.deliveryLaunch.branch;
    if (!r.run) intents.set(branch, r);
    else {
      intents.delete(branch);
      if (!seen.has(r.run)) { seen.add(r.run); found.push(r); }
    }
  }
  return [...found, ...intents.values()];
}

export function deliveryLines(project, task) {
  const file = RUNS(project);
  const lines = exists(file) ? fs.readFileSync(file, 'utf8').split('\n').flatMap((l) => {
    try { return [JSON.parse(l)]; } catch { return []; }
  }) : [];
  return deliveryLinesOf(lines, task);
}

// Every record of a groomed task's identity must agree before its proposal is applied. Returns the refusal, or null.
export function groomIdentity(record, artifacts, id) {
  const target = String(id ?? '').trim();
  const line = String(record.outputs?.load ?? '').match(/^([A-Za-z][A-Za-z0-9]*-\d+) version ([0-9a-f]{12}) at ledger ([0-9a-f]{12})\s*$/m);
  const task = jsonOrNull(path.join(artifacts, 'task.json'));
  const provenance = jsonOrNull(path.join(artifacts, 'provenance.json'));
  let proposal = null;
  try { proposal = parseTask(fs.readFileSync(path.join(artifacts, 'proposal.md'), 'utf8')); } catch { /* reported below */ }
  const absent = [
    ...(target ? [] : ['the message names no task']),
    ...(line ? [] : ['the load node printed no task line']),
    ...(task ? [] : ['task.json is missing or unreadable']),
    ...(provenance ? [] : ['provenance.json is missing or unreadable']),
    ...(proposal ? [] : ['proposal.md is missing or is not a task file']),
  ];
  if (absent.length) return `cannot apply the groomed proposal: ${absent.join('; ')}`;
  const first = (text) => String(text ?? '').trim().replace(/^Backlog task /, '').split(/\s+/)[0];
  const named = [['the load line', line[1]], ['provenance.json', first(provenance.task)], ['task.json', task.id], ['proposal.md', proposal.meta.id]];
  const wrong = named.filter(([, v]) => v !== target).map(([what, v]) => `${what} names ${v || 'none'}`);
  if (wrong.length) return `cannot apply the groomed proposal for ${target}: ${wrong.join(', ')}`;
  if (typeof task.version !== 'string' || !task.version.startsWith(line[2])) return `cannot apply the groomed proposal for ${target}: task.json's version ${task.version} does not begin with the load line's ${line[2]}`;
  return null;
}

// One batch of receipts from a finished run's artifacts. Pure, so it can be tested without Archon.
// PO decisions are never taken from a run: Archon cannot tell who approved, and adjudication comes first.
// The run-message line by which hb admitted a groom of a claimed task, followed by the actor who passed --claimed.
export const CLAIMED_LINE = 'Claimed groom:';
const batchTask = (workflow, message) => currentWorkflow(workflow) === 'hornbook-task'
  ? String(message ?? '').match(/^Backlog task (\S+)(?:\s|$)/)?.[1] ?? null
  : currentWorkflow(workflow) === 'hornbook-groom' ? leadingTaskId(message) : null;

// The owner questions of the settling round (rounds/<n>/questions.json, written by the gate) as Open Questions lines. The
// proposal's own bytes and hash stay as the round recorded them: the lines go only into the content the ledger saves, and
// Open Questions are not part of the task version. A line already there is not added again.
export const questionLine = ({ id, text }) => `- [ ] material: ${String(text).replace(/^\s*material:\s*/i, '').replace(/\s*\r?\n\s*/g, ' ').trim()} (${id})`;
export function withQuestions(content, questions) {
  const have = new Set(parseTask(content.replace(/\r\n/g, '\n')).sections.questions.split('\n').map((l) => l.trim()));
  const lines = [...new Set(questions.map(questionLine))].filter((l) => !have.has(l));
  if (!lines.length) return content;
  const end = '<!-- SECTION:HB_QUESTIONS:END -->';
  const at = content.indexOf(end);
  if (at >= 0) return `${content.slice(0, at)}${/\n$/.test(content.slice(0, at)) ? '' : '\n'}${lines.join('\n')}\n${content.slice(at)}`;
  const section = `## Open Questions\n<!-- SECTION:HB_QUESTIONS:BEGIN -->\n${lines.join('\n')}\n${end}\n\n`;
  const notes = content.indexOf('## Implementation Notes');
  return notes >= 0 ? `${content.slice(0, notes)}${section}${content.slice(notes)}` : `${content.replace(/\n*$/, '\n\n')}${section.trimEnd()}\n`;
}

// What a run receipt says of the build's start and, for one that did not pass, why it stopped: one fixed word, never a text
// from the run. Not named `cause`: an interrupted run's record and journal line keep Archon's own text under that name.
function stopFields(record) {
  const why = stopCause(record, record.verdict);
  const started = Date.parse(record.startedAt);
  return { ...(Number.isFinite(started) && { startedAt: new Date(started).toISOString() }), ...(why && { stopCause: why }),
    ...(isFastLaneStop(record, record.verdict) && { fastLaneStop: true }), ...(record.checksNotApplicable?.state === 'not-applicable' && { checksNotApplicable: true }) };
}

export function buildBatch(record, { actor, artifacts, status, head, tree, delivery, id = String(record.provenance.task ?? '').match(/^Backlog task (\S+)/)?.[1] ?? String(record.provenance.task ?? '').trim().split(/\s+/)[0] }) {
  const provenance = record.provenance;
  if (!id) return { id: null, batch: null };
  const batch = { message: `Record ${record.workflow} run ${record.run.slice(0, 8)} for ${id}`, receipts: [], snapshots: [] };
  const attempt = Number.isSafeInteger(record.attempt) && record.attempt > 0 ? record.attempt : 0;
  const base = { task: id, run: record.run, ...(attempt > 0 && { attempt }) };
  if (currentWorkflow(record.workflow) === 'hornbook-task') {
    batch.receipts.push({ ...base, type: 'run', node: 'run', actor: actorOf(actor, record.run), role: 'coordinator',
      release: provenance.release, checkout_baseline: record.baseline, head, tree, verdict: record.verdict,
      claimant: status.claim?.actor.id ?? null, implementers: ['implement', 'fix'].map((n) => `archon:${record.run}:${n}`).concat(Object.keys(record.nodes ?? {}).filter((n) => /^fix-r\d+$/.test(n)).map((n) => `archon:${record.run}:${n}`)),
      ...(attempt > 0 && record.continuation?.originalActor && { originalActor: record.continuation.originalActor }),
      ...(attempt > 0 && record.continuation?.mode && { recovery: record.continuation.mode }),
      ...(delivery ? { delivery } : {}), tokens: record.tokens,
      ...(readJson(path.join(artifacts, 'task-context.json'), null)?.interpretations?.length ? { interpretations: readJson(path.join(artifacts, 'task-context.json')).interpretations } : {}),
      ...(record.spend && { spend: { usd: record.spend.usd, tokens: record.spend.tokens } }), stopped: record.stopped ?? null, ...stopFields(record) });
    if (record.problems?.some((p) => p.startsWith('review mismatch:') || p.startsWith('review unconfirmed:'))) return { id, batch };
    const reviews = readDir(path.join(artifacts, 'reviews')).map((f) => readJson(path.join(artifacts, 'reviews', f)));
    // In attempt 1 or later the reviewer's attempt-less reference to its own earlier round means this attempt's round (DH-1630).
    const own = new Set(reviews.map((r) => `run:${record.run}:review-r${r.n}`));
    const mapped = (c) => {
      const [ref, ...finding] = typeof c?.receipt === 'string' ? c.receipt.split('#') : [];
      return attempt > 0 && own.has(ref) ? { ...c, receipt: [`run:${record.run}@${attempt}:${ref.slice(`run:${record.run}:`.length)}`, ...finding].join('#') } : c;
    };
    // DH-2864: what reaches the ledger of the reviewer's answers: each well-formed one, its place as one clean line.
    const answers = (list) => (Array.isArray(list) ? list : []).filter((c) => Number.isInteger(c?.criterion) && ['met', 'not met', 'cannot tell from here'].includes(c.answer))
      .map((c) => ({ criterion: c.criterion, answer: c.answer, place: oneLine(c.place) }));
    reviews.forEach((r, i) => {
      // Only a passing run proves both session independence and deferred checks for the repair.
      if (i > 0 && status.fastLane?.selected && r.verdict === 'approve' && record.verdict !== 'passed') return;
      const common = { ...base, node: `review-r${r.n}`, actor: nodeActor(record, `review-r${r.n}`), role: 'reviewer', head: r.head, tree: r.tree, verdict: r.verdict, findings: r.findings, ...(r.policy === 'defects-only-v1' && { policy: r.policy, advice: r.advice }), ...(r.criteria !== undefined && { criteria: answers(r.criteria) }), ...(r.coverage !== undefined && { coverage: Array.isArray(r.coverage) ? r.coverage.map(mapped) : r.coverage }) };
      // Keep new blockers, but a reviewer sharing a builder's session cannot resolve earlier ones.
      if (i > 0 && status.fastLane?.selected && record.problems?.some((p) => p.startsWith('session mismatch:')) && Array.isArray(common.coverage)) {
        common.coverage = common.coverage.filter((c) => c?.result !== 'resolved');
      }
      batch.receipts.push(i === 0 ? { ...common, type: 'review', base: status.batchBaseline } : { ...common, type: 'recheck', subject: 'code' });
    });
    return { id, batch };
  }
  if (currentWorkflow(record.workflow) !== 'hornbook-groom') return { id, batch: null };
  // Every validated round is evidence: its draft, then each reviewer's first Grill and subsequent rechecks.
  const nodes = Object.entries(record.nodes ?? {}).map(([nodeId, state]) => ({ nodeId, state, outputPreview: record.outputs?.[nodeId] }));
  const problems = roundProblems(nodes, artifacts, record.status);
  const bad = new Set(problems.map((p) => String(p.round)));
  const rounds = readDir(path.join(artifacts, 'rounds')).filter((n) => ROUND.test(n));
  const reviewed = new Set();
  for (const n of rounds.sort((a, b) => Number(a) - Number(b)).filter((r) => !bad.has(r))) {
    const dir = path.join(artifacts, 'rounds', n);
    const round = readJson(path.join(dir, 'round.json'));
    batch.snapshots.push(fs.readFileSync(path.join(dir, 'proposal.md'), 'utf8'));
    batch.receipts.push({ ...base, type: 'draft', node: `draft-r${n}`, actor: nodeActor(record, `draft-r${n}`), role: 'drafter', taskVersion: round.version });
    for (const reviewer of roundGrills(record.nodes?.[`grill-route-r${n}`] === 'completed' && record.outputs?.[`grill-route-r${n}`])) {
      const g = readJson(path.join(dir, `${reviewer}.json`), null);
      if (!g) continue;
      const common = { ...base, node: `${reviewer}-r${n}`, actor: nodeActor(record, `${reviewer}-r${n}`, record.nodes?.[`${reviewer}-fresh-r${n}`] === 'completed' ? `${reviewer}-fresh-r${n}` : undefined), role: 'reviewer', taskVersion: g.version, findings: g.findings, ...(g.observations !== undefined && { observations: g.observations }), ...(g.rechecked !== undefined && { rechecked: g.rechecked }), ...(g.sections !== undefined && { sections: g.sections }), round: Number(n) };
      batch.receipts.push(!reviewed.has(reviewer) ? { ...common, type: 'grill' } : { ...common, type: 'recheck', subject: 'task' });
      reviewed.add(reviewer);
    }
  }
  // Only a settled or exhausted run whose rounds all match replaces the task, and its identity must be confirmed first;
  // it must not have changed since the run loaded it. The run's own problem list blocks the proposal as well: a release
  // verification, surface, session, binding, spend or reused-check problem stops it with or without the round limit, and a
  // limit run's only expected problem is the failed final-gate.
  const exhausted = record.outcome === 'limit-reached';
  let questions = [];
  const recordProblems = record.problems ?? [];
  const applicationProblems = exhausted ? recordProblems.filter((p) => p !== 'gate final-gate is failed') : recordProblems;
  if ((record.status === 'completed' || exhausted) && rounds.length && !problems.length && !applicationProblems.length) {
    const refusal = groomIdentity(record, artifacts, id);
    if (refusal) return { id, batch: null, refusal };
    const task = readJson(path.join(artifacts, 'task.json'));
    const content = fs.readFileSync(path.join(artifacts, 'proposal.md'), 'utf8');
    const last = rounds.at(-1);
    const dir = path.join(artifacts, 'rounds', last);
    const synthesisFile = path.join(dir, 'synthesis.json');
    const synthesis = jsonOrNull(synthesisFile);
    const printed = String(record.outputs?.[`save-synthesis-r${last}`] ?? '').match(new RegExp(`^save-synthesis round ${last} sha256 ([0-9a-f]{32})$`, 'm'));
    const evidence = jsonOrNull(path.join(dir, 'questions.json'));
    const expected = Array.isArray(synthesis?.findings) ? synthesis.findings.filter((f) => f?.kind === 'question').map(({ id, text }) => ({ id, text })) : null;
    const legacy = !Object.hasOwn(record.nodes ?? {}, 'resume-route-r2') && !exists(path.join(dir, 'questions.json')) && expected?.length === 0 && GRILLS.every((g) => {
      const findings = jsonOrNull(path.join(dir, `${g}.json`))?.findings;
      return Array.isArray(findings) && findings.every((f) => f && typeof f === 'object' && (f.kind === undefined || f.kind === 'defect'));
    });
    if (!printed || !synthesis || !exists(synthesisFile) || hash32(synthesisFile) !== printed[1] || !Array.isArray(expected) || expected.some((q) => typeof q.id !== 'string' || !q.id.trim() || typeof q.text !== 'string' || !q.text.trim()) || (!legacy && (evidence?.round !== Number(last) || JSON.stringify(evidence.questions) !== JSON.stringify(expected)))) {
      return { id, batch: null, refusal: `round ${last}'s question evidence is missing, invalid or does not match its saved synthesis` };
    }
    questions = expected;
    batch.proposal = { task: id, expectVersion: task.version, content: withQuestions(content, questions), loaded: task.raw, run: record.run };
    if (exhausted) {
      // The final synthesis's findings join the receipts so every material one, SIZE included, is adjudicated at READY;
      // the earlier findings it repeats with their `ref` stay open on their own receipts, so they are not copied;
      // the one-line note keeps the task's own content and where the findings are.
      const last = rounds[rounds.length - 1];
      const synthesis = readJson(path.join(artifacts, 'rounds', last, 'synthesis.json'), null);
      if (synthesis && Array.isArray(synthesis.findings)) batch.receipts.push({ ...base, type: 'recheck', subject: 'task', node: `save-synthesis-r${last}`,
        actor: nodeActor(record, `save-synthesis-r${last}`), role: 'reviewer', taskVersion: synthesis.version, findings: synthesis.findings.filter((f) => !f?.ref), round: Number(last) });
      const version = taskVersion(parseTask(content));
      batch.note = { run: record.run, text: `${record.run}: the task is unsettled: the grooming reached its round limit of ${record.limit ?? last} rounds; final version ${version.slice(0, 12)}; findings and history: hb task history` };
    }
  }
  return { id, batch, questions };
}

// A run that ends without passing can leave edits uncommitted in its worktree, and the next run starts from a fresh one
// (DH-656). They are committed on the run branch as a checkpoint whose subject starts with CHECKPOINT, so the task branch
// carries them to the next run and nobody reads them as finished work: the commits gate does not count a checkpoint as
// the task's own work. Only a managed run's own worktree is touched, on its hb/hornbook-task-<n> branch; backlog/ and the
// harness's folders are left out, because a run may not change them, and a run that changed a harness surface is not
// committed at all. A checkpoint is delivered to origin, so it holds only what the task's claim covers: every change
// (added, changed, deleted, or either side of a move) inside the task's declared paths and outside backlog/, the state folder
// and .archon/. Every other change stays uncommitted in the worktree, unstaged when the run had staged it. The commit
// message names the first twenty of them and counts the rest, because Git gets it as one argument, whose size is limited;
// it is pushed with the branch and so never names the worktree's folder, a path in someone's home. Returns null when
// nothing is uncommitted, { commit, files } after a checkpoint (with path and left when changes stayed behind), or
// { path, files, reason } when no commit was made: the work is still in that folder.
export const CHECKPOINT = 'hb checkpoint:';

// Whether a claim's paths entry, as written, names a file (a relative path with `/`): the root `.` covers everything, a
// folder covers what is under it, a plain path equals itself, and an entry with `*` is a pattern on the whole path whose
// `*` never crosses a `/`. Unlike the overlap check, nothing widens to the folder holding a pattern.
export function declares(entry, file) {
  const raw = String(entry).replace(/\\/g, '/');
  if (/^\.\/?$/.test(raw)) return true;
  const e = raw.replace(/^\.\//, '');
  if (!e) return false;
  if (e.includes('*')) return new RegExp(`^${e.split('*').map((s) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('[^/]*')}$`).test(file);
  const dir = e.replace(/\/+$/, '');
  return file === dir || file.startsWith(`${dir}/`);
}
export function checkpointWork(wt, runId, branch, { problems = [], paths = [] } = {}) {
  if (!wt || !exists(wt) || !managedBuildBranch(branch) || git(wt, 'branch', '--show-current').stdout.trim() !== branch) return null;
  const KEPT_OUT = ['backlog', ...STATE_DIRS, '.archon'];
  const inside = (file) => !KEPT_OUT.some((d) => file.startsWith(`${d}/`)) && paths.some((entry) => declares(entry, file));
  // -z: names come whole and unquoted. --no-renames: a move is its deletion and its addition, each judged by its own path.
  const names = (res) => res.stdout.split('\0').filter(Boolean);
  const literal = (list) => list.map((f) => `:(literal)${f}`);
  const status = git(wt, 'status', '--porcelain', '-z', '--no-renames', '--untracked-files=all');
  const rows = status.ok ? names(status) : [];
  const changed = rows.map((l) => l.slice(3));
  if (!changed.length) return null;
  const files = changed.filter(inside);
  const other = changed.filter((f) => !inside(f));
  // A change already staged with nothing more in the worktree (a staged deletion matches no path) needs no add.
  const toAdd = rows.filter((l) => l[1] !== ' ' && inside(l.slice(3))).map((l) => l.slice(3));
  const left = (reason) => ({ path: wt, files: changed.slice(0, 20), reason: `uncommitted work was not committed: ${reason}` });
  if (!files.length) return left('only changes outside the task\'s paths are there');
  if (problems.some((p) => p.startsWith('surface changed in run'))) return left('the run changed a harness surface');
  const failed = (step, res) => { git(wt, 'reset', '-q'); return left((res.stderr.trim() || `${step} exited ${res.status}`).slice(-300)); };
  const added = toAdd.length ? git(wt, 'add', '-A', '--', ...literal(toAdd)) : status;
  if (!added.ok) return failed('git add', added);
  // Whatever else is staged, by the run or by the move of a file, stays out; when it cannot be unstaged nothing is committed.
  const staged = git(wt, 'diff', '--cached', '--name-only', '-z', '--no-renames');
  if (!staged.ok) return failed('git diff --cached', staged);
  const out = names(staged).filter((f) => !inside(f));
  const unstaged = out.length ? git(wt, 'reset', '-q', '--', ...literal(out)) : staged;
  if (!unstaged.ok) return failed('git reset', unstaged);
  if (git(wt, 'diff', '--cached', '--quiet').ok) return other.length ? left('only changes outside the task\'s paths are there') : null;
  const leftNote = other.length ? `\n\nLeft out of this commit and still uncommitted only in the run's worktree, on branch ${branch} (outside the task's paths, or in backlog/, ${STATE_DIRS.join('/, ')}/ or .archon/):\n${other.slice(0, 20).map((f) => `- ${f}`).join('\n')}${other.length > 20 ? `\nand ${other.length - 20} more` : ''}\n\nOn the computer where the run ran, \`git worktree list\` shows that worktree's folder.` : '';
  const committed = git(wt, 'commit', '-q', '-m', `${CHECKPOINT} uncommitted work of run ${runId}\n\nThe run ended without passing and left these edits uncommitted. They are unfinished and unreviewed; the next run continues from them.${leftNote}`);
  if (!committed.ok) return failed('git commit', committed);
  return { commit: git(wt, 'rev-parse', 'HEAD').stdout.trim(), files: files.slice(0, 20), ...(other.length && { path: wt, left: other.slice(0, 20) }) };
}

// A passed hornbook-conflict run hands its merge to hb/task/<id> as a build's delivery does: fast-forward only, on the run's
// route, while the task is claimed, and only with the host launch proof `hb run` recorded for this task and run branch on
// that route. A failed run delivers nothing and its conflict-handoff.json says why (DH-1360). A delivered run that left
// conflict-build.json carries `build`: the failed check and the build command (DH-1789), and is recorded on the task once,
// as a repair-owed receipt, so the task waits for that build (DH-3149).
const CONFLICT_BRANCH = /^hb\/hornbook-conflict-\d+$/;
export function conflictDelivery(project, record, trustedId, actor) {
  if (!trustedId) return { skipped: `${CONFLICT} run names no task; nothing delivered` };
  if (record.verdict !== 'passed') return { task: trustedId, skipped: `${CONFLICT} did not pass; nothing delivered${record.artifacts ? ` (see ${path.join(record.artifacts, 'conflict-handoff.json')})` : ''}` };
  const provenanceId = leadingTaskId(record.provenance?.task);
  const runBranch = record.provenance?.branch;
  const proof = deliveryLaunchOf(project, record.run, CONFLICT);
  const route = runRoute(project);
  let cause = !record.provenance ? 'run has no provenance' : !runBranch ? 'provenance names no run branch' : !CONFLICT_BRANCH.test(runBranch) ? `run branch ${runBranch} is not a ${CONFLICT} run branch`
    : !proof || proof.task !== trustedId || proof.branch !== runBranch ? 'missing or mismatched host launch proof' : routeChange(route, proof);
  const resolved = cause ? null : git(project, 'rev-parse', '--verify', `refs/heads/${runBranch}^{commit}`);
  if (!cause && !resolved.ok) cause = 'run branch is missing';
  const head = cause ? null : resolved.stdout.trim();
  const status = cause ? {} : taskScript(project, ['status', trustedId, '--json']);
  const delivery = deliver(project, trustedId, provenanceId, status, head, runBranch, record.run, cause, route);
  let failed = null;
  // An unreadable file still names a build: the merge it describes was delivered.
  if (delivery.outcome !== 'refused' && record.artifacts) try { failed = readJson(path.join(record.artifacts, 'conflict-build.json'), null); } catch { failed = {}; }
  const build = failed && { check: failed.check?.name ?? null, next: `hb run hornbook-task --task ${trustedId} --as ${status.claim?.actor?.id ?? '<claimant>'}` };
  if (!build) return { task: trustedId, delivery };
  const tests = Array.isArray(failed.tests) ? failed.tests : [];
  const file = path.join(record.artifacts, 'receipts-batch.json');
  writeJsonAtomic(file, { message: `Record run ${record.run}: the repaired merge of ${trustedId} still fails a check`, receipts: [{ task: trustedId, run: record.run, type: 'repair-owed', node: 'run',
    actor: actorOf(actor, record.run), role: 'coordinator', head, ...(build.check && { check: build.check }), ...(tests.length && { tests }) }] });
  try { taskScript(project, ['record-batch', '--file', file, '--as', actor, '--json']); }
  catch (e) { return { task: trustedId, refused: `${e.message}; the merge was delivered and still fails ${build.check ? `the check ${build.check}` : 'a check'}, so do not land it: build it with ${build.next}. If this project's active hb release does not know this record, upgrade it (hb upgrade), then record the run again: hb run --check ${record.run} --as ${actor}`, delivery, build }; }
  return { task: trustedId, delivery, build };
}

// trustedId is the task named by hb's own run message; only delivery depends on it.
function recordRun(project, record, actor, trustedId, message, recovery) {
  if (!actor) throw new Error('name the recording actor with --as');
  if (!['completed', 'failed', 'cancelled'].includes(record.status)) return { skipped: `run is ${record.status}; recorded nothing` };
  if (!record.artifacts || !record.provenance) {
    if (currentWorkflow(record.workflow) === 'hornbook-task' && (trustedId || record.verdict === 'passed')) return { task: trustedId, delivery: deliver(project, trustedId, trustedId, {}, null, null, record.run, 'run has no artifacts or provenance') };
    return { skipped: 'run has no artifacts' };
  }
  if (currentWorkflow(record.workflow) === CONFLICT) return conflictDelivery(project, record, trustedId, actor);
  const namedId = batchTask(record.workflow, message);
  if (!namedId) {
    if (currentWorkflow(record.workflow) === 'hornbook-task' && record.verdict === 'passed') return { delivery: deliver(project, null, null, {}, null, record.provenance.branch, record.run) };
    return { skipped: `${record.workflow} records no backlog receipts` };
  }
  const id = namedId;
  const status = taskScript(project, ['status', id, '--json']);
  const route = runRoute(project);
  const provenanceId = String(record.provenance.task ?? '').match(/^Backlog task (\S+)/)?.[1] ?? String(record.provenance.task ?? '').trim().split(/\s+/)[0];
  const wt = record.workingPath;
  const reviews = readDir(path.join(record.artifacts, 'reviews'));
  let head = wt && exists(wt) ? git(wt, 'rev-parse', 'HEAD').stdout.trim() : null;
  let tree = head ? git(wt, 'rev-parse', `${head}^{tree}`).stdout.trim() : null;
  if (!head && reviews.length) ({ head, tree } = readReview(path.join(record.artifacts, 'reviews', reviews.at(-1))) ?? {});
  let delivery, checkpoint, earlierText;
  if (currentWorkflow(record.workflow) === 'hornbook-task' && (trustedId || record.verdict === 'passed')) {
    const runBranch = record.provenance.branch;
    let proof = null;
    for (const line of (exists(RUNS(project)) ? fs.readFileSync(RUNS(project), 'utf8').split('\n') : [])) {
      try { const row = JSON.parse(line); if (row.run === record.run && row.workflow === record.workflow && row.deliveryLaunch) proof = row.deliveryLaunch; } catch { /* partial journal line */ }
    }
    if (!proof && recoverSourceIntent(project, record, actor, message, status, recovery ? (limit) => recovery.read(['workflow', 'runs', '--limit', String(limit)]) : undefined, recovery?.verify)) {
      proof = deliveryLines(project, trustedId).find((r) => r.run === record.run)?.deliveryLaunch ?? null;
    }
    // A launch bound to another route than the one this project resolves now is neither delivered nor recorded. A run
    // with no launch proof (unmanaged) keeps its existing refusal of delivery.
    const changed = proof && routeChange(route, proof);
    if (changed) return { task: id, refused: `${changed}; nothing was delivered or recorded. Restore the workflow remote the run was launched on, then check it again: hb run --check ${record.run} --as <actor>` };
    // A build that started before its task was corrected and claimed again judged the earlier text (DH-2660). A version
    // that differs in paths or roles alone is still the same text.
    if (proof?.version && proof.claimReceipt && status.claim && proof.version !== status.version && proof.claimReceipt !== status.claim.receipt
      && !(taskScript(project, ['show', id, '--json']).continuesFrom ?? []).some((v) => proof.version.startsWith(v))) earlierText = proof.version;
    // Before the run head is read, so the delivered head holds the checkpoint.
    recovery?.verify();
    if (trustedId && record.verdict !== 'passed') checkpoint = checkpointWork(wt, record.run, runBranch, { problems: record.problems, paths: status.claim?.paths ?? [] });
    let cause = !runBranch ? 'provenance names no run branch' : !proof || proof.task !== trustedId || proof.branch !== runBranch || !managedBuildBranch(runBranch, record.workflow) ? 'missing or mismatched host launch proof' : null;
    const resolved = cause ? null : git(project, 'rev-parse', '--verify', `refs/heads/${runBranch}^{commit}`);
    if (!cause && !resolved.ok) cause = 'run branch is missing';
    head = cause ? null : resolved.stdout.trim();
    tree = head ? git(project, 'rev-parse', `${head}^{tree}`).stdout.trim() : null;
    recovery?.verify();
    delivery = deliver(project, trustedId, provenanceId, status, head, runBranch, record.run, cause, route);
    if (delivery.outcome === 'refused') { head = null; tree = null; }
  }
  const { batch, refusal, questions = [] } = buildBatch(record, { actor, artifacts: record.artifacts, status, head, tree, delivery, id });
  if (refusal) return { task: id, refused: refusal, ...(checkpoint && { checkpoint }) };
  if (!batch) return { skipped: `${record.workflow} records no backlog receipts` };
  // Who hb admitted to groom a claimed task, from the run's own message; the task script checks it against the claim.
  const claimedBy = String(message ?? '').match(new RegExp(`^${CLAIMED_LINE} (\\S+)$`, 'm'))?.[1];
  if (batch.proposal && claimedBy) batch.proposal.claimedBy = claimedBy;
  const deferred = [];
  if (delivery) batch.receipts = batch.receipts.filter((receipt) => {
    if (receipt.type === 'run') return true;
    if (earlierText) {
      deferred.push(`review ${receipt.node} judged an earlier text of ${id} (version ${earlierText.slice(0, 12)}, now ${status.version.slice(0, 12)}), which was corrected and claimed again, so it does not count`);
      return false;
    }
    if (delivery.outcome !== 'refused' && receipt.head && ancestor(project, receipt.head, delivery.to) === true) return true;
    deferred.push(`review ${receipt.node} head ${receipt.head ?? '(missing)'} is not contained in the delivered task branch`);
    return false;
  });
  // A later observer reads an existing run receipt instead of submitting it under a different actor.
  // Delivery and usage are fresh observations; preserve the first receipt when immutable run evidence agrees.
  const runReceipt = batch.receipts.find((r) => r.type === 'run' && r.node === 'run');
  if (runReceipt) {
    const history = taskScript(project, ['history', '--task', id, '--json']);
    let prior;
    for (const entry of history.history.filter((r) => r.type === 'run').reverse()) {
      const stored = git(project, 'show', `${history.ledger}:${entry.receipt}`);
      if (!stored.ok) throw new Error(`cannot read recorded run receipt ${entry.receipt}`);
      const candidate = JSON.parse(stored.stdout);
      // A receipt without an attempt is attempt zero, the legacy identity.
      if (candidate.run === runReceipt.run && (candidate.attempt ?? 0) === (runReceipt.attempt ?? 0) && candidate.node === runReceipt.node) { prior = candidate; break; }
    }
    if (prior) {
      const retry = ['pushed', 'unchanged'].includes(runReceipt.delivery?.outcome)
        && (prior.delivery?.outcome === 'refused' || (!prior.delivery && prior.verdict !== 'passed'));
      const fields = ['release', 'checkout_baseline', 'head', 'tree', 'verdict', 'claimant', 'implementers', 'stopped', 'originalActor', 'recovery'];
      const same = fields.every((k) => prior[k] === undefined || runReceipt[k] === undefined
        || canonical(prior[k]) === canonical(runReceipt[k]));
      if (same && !retry) batch.receipts = batch.receipts.filter((r) => r !== runReceipt);
      // The start and the reason written first stay (DH-2863): a later look can find the worktree gone, and the ledger
      // refuses a receipt that differs from the earlier one.
      if (prior.startedAt) runReceipt.startedAt = prior.startedAt;
      if (prior.stopCause && runReceipt.verdict !== 'passed') {
        runReceipt.stopCause = prior.stopCause;
        if (prior.fastLaneStop) runReceipt.fastLaneStop = true; else delete runReceipt.fastLaneStop;
      }
    }
  }
  const file = path.join(record.artifacts, 'receipts-batch.json');
  recovery?.verify();
  writeJsonAtomic(file, batch);
  recovery?.verify();
  // A refusal writes nothing; it is reported with the run's own verdict and cause instead of disappearing in an error.
  let written;
  try { written = taskScript(project, ['record-batch', '--file', file, '--as', actor, '--json']); }
  catch (e) { return { task: id, refused: e.message, delivery, ...(checkpoint && { checkpoint }) }; }
  return { task: id, receipts: batch.receipts.length, proposalApplied: !!batch.proposal, ...(written.droppedCoverage?.length && { droppedCoverage: written.droppedCoverage }), ...(questions.length && { questions: questions.map(questionLine) }), status: taskScript(project, ['status', id, '--json']).stage, delivery, deferred, unchanged: !!written.unchanged, ...(checkpoint && { checkpoint }), ...(written.groomedWhileClaimed && { groomedWhileClaimed: written.groomedWhileClaimed }) };
}

// DH-1503, DH-1791: the stderr line `hb run --check` prints under HB_CHECK_TIMING=1, from the milliseconds of its phases
// and of the parts of recording (verify, receipt, filing) and of the cost record (task sizes); a phase the check did not
// reach is 0. Without the variable there is no line.
export const checkTimingLine = ({ record = 0, verify = 0, receipt = 0, filing = 0, costRecord = 0, taskSizes = 0, retire = 0 }, env = process.env) => {
  if (env.HB_CHECK_TIMING !== '1') return null;
  const ms = (n) => `${Math.round(n)} ms`;
  return `check timing: record ${ms(record)} (verify ${ms(verify)}, receipt ${ms(receipt)}, filing ${ms(filing)}), cost record ${ms(costRecord)} (task sizes ${ms(taskSizes)}), retire ${ms(retire)}`;
};

// Adds the milliseconds fn takes to timing[phase] when the caller keeps a timing object (DH-1791).
export function lap(timing, phase, fn) {
  if (!timing) return fn();
  const start = performance.now();
  try { return fn(); } finally { timing[phase] = (timing[phase] ?? 0) + performance.now() - start; }
}
