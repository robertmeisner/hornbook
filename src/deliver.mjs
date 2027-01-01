import { readRunJournal } from '../components/backlog/lib/run-journal.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { markedCheck } from '../components/backlog/lib/after-landing-wait.mjs';
import { commonDir } from '../components/backlog/lib/cache.mjs';
import { BRANCH as LEDGER_BRANCH, fetchRouteBranches, routeBranches, staleRefs, tip } from '../components/backlog/lib/ledger.mjs';
import { checkProposal } from '../components/backlog/lib/adjudicate.mjs';
import { repairDue } from '../components/backlog/lib/state.mjs';
import { groomVersion, refineCommand, refinementLeft } from '../components/backlog/lib/groom.mjs';
import { LANE_QUESTION } from '../components/backlog/lib/next-step.mjs';
import { failedStep, nothingToContinue, stoppedContinuation, unjudgedBuild } from '../components/backlog/lib/continuation.mjs';
import { codexRefresh } from '../components/backlog/lib/codex-refresh.mjs';
import { ACTIVE, archonJson, STATUS_READ_MS } from './archon.mjs';
import { waitRun } from './run-wait.mjs';
import { resolveTaskLaunch, runWorkflow } from './run-start.mjs';
import { buildCount, buildQuotaStop, checkProfileSelection, unsavedSetup, workflowSignInStop } from './run-prepare.mjs';
import { runRoute, taskScript } from './task-branch.mjs';
import { checkOperatorStop, isOperatorStop, operatorStops, quotaCustodyRefusal } from './run-stops.mjs';
import { checkRun, deliveryLines, journalLines, RECOVERY_MODES, settledRunLine, writeDeliveryLine } from './verdict-recording.mjs';
import { runArtifactsOf } from './run-verify.mjs';
import { runsReader } from './run-listings.mjs';
import { leftovers } from './clean.mjs';
import { launchDetached, recoverRun } from './detach.mjs';
import { launchFailureOf } from './launch-failure.mjs';
import { handoffRun } from './quota-handoff.mjs';
import { ON_BRANCH } from './limits.mjs';
import { journals, recoverCommand, recoverLaunch, REFUSALS, singleTestOf } from './integrate.mjs';
import { laneCheck, laneLand, lanePrep, laneStatus } from './lane.mjs';
import { readActive, shellArg } from './project.mjs';
import { packetResults } from './packet-commands.mjs';
import { acceptanceFiles, reviewAnswers } from './acceptance-checks.mjs';
import { acquireExclusive } from './launch-reservations.mjs';
import { acquireDeliveryLock, acquireWaiting, deferredLaunch, inventoryRefusal, lockRecord, lockProcess, matchingTaskRun, taskIdInRun, taskLaunchInventory } from './task-launch.mjs';
import { isFastLaneStop } from './runs.mjs';
import { tryoutHint } from './tryout.mjs';
import { buildCheckSays } from './check-fault.mjs';
import { git, readJson } from './util.mjs';
import { showState, stateRel, currentWorkflow } from './names.mjs';

// How long a launch that holds the project-wide lock until Archon names its run waits for the name (DH-938): five minutes,
// about nine times the 34 s window seen in a real log. Not a setting; resumed runs and integration launches pass none.
const NAMING_MS = 300000;
const ENDED = ['completed', 'failed', 'cancelled'];
// A wait a signal ended leaves its run going (waitRun); a run checkRun settled as stopped from outside has interrupted: true.
const goingOn = (r) => r?.verdict === 'running' || (r?.verdict === 'interrupted' && r.interrupted !== true);

// The launcher of hb deliver (DH-1354): a groom, weighing or build starts under the detached supervisor hb run uses, so
// ending hb deliver ends only this wait and a later hb deliver or hb run --wait waits on the same run. The supervisor
// checks and records the task's launch attempt itself; the call already holds the project lock (reserved). The model-free
// integration stays in process, recovered by its own journal.
export async function supervisedLaunch(project, workflow, message, opts = {}, { detach = launchDetached, wait = waitRun, say = (line) => console.error(line) } = {}) {
  if (workflow === 'hornbook-integrate') return runWorkflow(project, workflow, message, opts);
  const { onNamed, guardedTaskLaunch, ...rest } = opts;
  const d = await detach(project, workflow, message, { ...rest, reserved: true });
  if (d.error) throw d.deferred ? deferredLaunch(d.error) : new Error(d.error);
  if (d.noWork) return d.noWork;
  const { run } = d.started;
  onNamed?.(run);
  say(`hb: run ${run} keeps going if this command ends; wait for it again with hb deliver ${opts.task} --as ${opts.actor} or hb run --wait ${run} --as ${opts.actor}`);
  return wait(project, run, opts.actor);
}

const spendStopped = (entry) => typeof entry?.stopped === 'string' && entry.stopped;

function conflictingSpendStops(receipts, rows, record) {
  const stops = new Map();
  const conflicts = (attempt, stopped) => {
    if (stopped === undefined) return false;
    if (stops.has(attempt) && stops.get(attempt) !== stopped) return true;
    stops.set(attempt, stopped);
    return false;
  };
  let recoveryAttempt = 0;
  for (const row of rows) {
    if (RECOVERY_MODES.includes(row.recovery) && Number.isSafeInteger(row.attempt)) {
      recoveryAttempt = Math.max(recoveryAttempt, row.attempt);
    }
    // The live spend watcher writes its stop without an attempt number after the recovery journal marks the attempt.
    const liveStop = spendStopped(row) && !row.verdict && !row.artifacts;
    if (conflicts(row.attempt ?? (liveStop ? recoveryAttempt : 0), row.stopped)) return true;
  }
  return [...receipts, record].some((row) => conflicts(row?.attempt ?? 0, row?.stopped));
}

function prooflessCoordinatorStop({ artifacts, run, record, journaled, id, version, decisions }) {
  const saved = readJson(path.join(artifacts, 'implement-stop.json'), null);
  const diagnostic = readJson(path.join(artifacts, 'implement-diagnostic.json'), null);
  const answers = Array.isArray(decisions) ? decisions.filter((d) => d?.taskVersion === version && d.run === run
    && typeof d.question === 'string' && d.question.trim()
    && (typeof d.answer === 'string' && d.answer.trim() || typeof d.done === 'string' && d.done.trim())) : [];
  const fastLaneFailure = diagnostic?.checks === 'failed' && diagnostic.coordinatorItems === undefined
    && typeof diagnostic.message === 'string' && diagnostic.message.startsWith('fast lane check failed;');
  if (!saved && !answers.length && (diagnostic?.blocked !== true || fastLaneFailure)) return null;
  const blocked = (reason) => ({ action: 'blocked', run, reason, nextAction: `hb task show ${id}` });
  const savedItems = saved?.coordinatorItems ?? [];
  // Match the legacy diagnostic format accepted by hb task interpret.
  const diagnosticItems = diagnostic?.blocked !== true ? [] : Array.isArray(diagnostic.coordinatorItems) ? diagnostic.coordinatorItems
    : typeof diagnostic.message === 'string' ? diagnostic.message.match(/coordinator:.*?(?=; (?:coordinator|run|verify):|$)/gs) ?? [] : [];
  const questions = Array.isArray(savedItems) && Array.isArray(diagnosticItems) ? [...savedItems, ...diagnosticItems] : [];
  const context = readJson(path.join(artifacts, 'task-context.json'), null);
  if (!journaled || !diagnostic || !record || !ENDED.includes(record.status) || !Number.isFinite(Date.parse(record.completedAt))
      || context?.id !== id || context.version !== version
      || record.provenance?.criteriaSnapshot?.id !== id || record.provenance.criteriaSnapshot.version !== version.slice(0, 12)
      || !questions.length || questions.some((q) => typeof q !== 'string' || !q.trim()) || !Array.isArray(decisions))
    return blocked(`source run ${run} has a saved coordinator stop; inspect and restore its task and stop evidence before retrying`);
  const open = [...new Set(questions)].filter((question) => !answers.some((d) => d.question === question));
  if (open.length) return blocked(`unanswered coordinator items: ${open.join('; ')}; the PO records each exact decision with hb task interpret ${id} --run ${run}`);
  return blocked(`source run ${run} has an answered coordinator stop; restore its launch proof and inspect the existing recovery before retrying`);
}

const taskRole = (show, role, actor) => show.roles
  ? show.roles[role]?.actors?.includes(actor) === true
  : role === 'coordinator' ? [show.meta.coordinator, ...(show.coordinators ?? [])].includes(actor) : show.meta[role] === actor;
const receiptAt = (project, ledger, file) => {
  const res = git(project, 'show', `${ledger}:${file}`);
  if (!res.ok) throw new Error(`cannot read receipt ${file}`);
  return JSON.parse(res.stdout);
};

// The proposal of a passed weighing run as hb run --check reads it, with the digest a confirmation must name; null when the
// run did not pass or its proposal is unreadable.
const proposalOf = (res) => {
  if (res?.verdict !== 'passed' || !res.proposal?.bytes) return null;
  try {
    const p = JSON.parse(res.proposal.bytes.toString('utf8'));
    return Array.isArray(p?.findings) ? { ...p, digest: res.proposal.digest } : null;
  } catch { return null; }
};

// How many child drafts the last round of a groom run left under rounds/<last>/split/; none when they cannot be read.
const splitDrafts = (artifacts) => {
  try {
    const rounds = fs.readdirSync(path.join(artifacts, 'rounds')).filter((n) => /^[1-9]\d*$/.test(n)).map(Number).sort((a, b) => a - b);
    return rounds.length ? fs.readdirSync(path.join(artifacts, 'rounds', String(rounds.at(-1)), 'split')).filter((f) => /^[1-9]\d*\.md$/.test(f)).length : 0;
  } catch { return 0; }
};

// The workflows whose fresh runs an explicit --profile selects; integration is model-free and takes none (DH-1171).
const PROFILED_WORKFLOWS = ['hornbook-groom', 'hornbook-adjudicate', 'hornbook-task'];

// hb deliver's ref refresh. The task script's ledger fetch must see the old tip to audit rewrites, so the ledger is left
// out. A private workflow route fetches only the branches hb reads from its verified remote into its own tracking refs
// (DH-1075, DH-2250).
export function refreshWorkflowRefs(p) {
  const route = runRoute(p);
  if (!route.key) return git(p, 'fetch', '-q', 'origin', '+refs/heads/*:refs/remotes/origin/*', `^refs/heads/${LEDGER_BRANCH}`);
  staleRefs(p);
  const r = fetchRouteBranches(p, route, route.prefix, routeBranches(p, route, tip(p, route)), { leaveOut: LEDGER_BRANCH });
  return { ok: r.ok, stderr: r.err };
}

// One task through the real workflows: groom a task nobody holds until it needs the PO's approval, claim a READY task nobody holds,
// implement and review, integrate and verify, then either resume a known attempt of this delivery or start the next one. It never
// repeats an unrecorded attempt, guesses an identity, approves READY or decides acceptance.
export async function deliver(project, id, actor, {
  profile, overrideQuota, checkProfile = (requested) => checkProfileSelection(project, PROFILED_WORKFLOWS, requested),
  task = taskScript, runs = runsReader, launch = supervisedLaunch, readJournals = journals,
  resume = waitRun, recover = recoverLaunch, readReceipt = receiptAt, deliveryRuns = deliveryLines, journal = journalLines, active = readActive,
  continuation = stoppedContinuation, continueRun = recoverRun, handoff = handoffRun, quotaHeld = quotaCustodyRefusal,
  admission, digest, confirm = checkRun, recordAdmission = writeDeliveryLine, sayAdmission = (entry) => console.error(`hb: admission ${JSON.stringify(entry)}`),
  refreshRefs = refreshWorkflowRefs,
  sayLock = (line) => console.error(line), saySource = (line) => console.error(line),
  now = () => new Date().toISOString(), beforeTakeover = null, countLeftovers = leftovers, readLockProcess = lockProcess,
  // A host launch proof is written before Archon names its run, and the binding lands in runs.jsonl seconds later
  // (DH-1020); run evidence waits this window out. Not settings; the tests pass a zero or one-poll window.
  bindingMs = NAMING_MS, bindingPollMs = 2000,
  // How long a delivery waits for another task's launch to give the project lock back: the naming bound (DH-938, DH-1419).
  launchWaitMs = NAMING_MS, pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  // DH-1408: runs one allowed criterion command for the packet; the default is the bounded host supervisor.
  acceptanceRunner,
  // hb deliver --batch (DH-1409): a task that reaches VERIFY is reported built, and its integration is left to the lane.
  buildOnly = false,
} = {}) {
  if (!id || !/^[a-z]+:\S+$/.test(actor ?? '')) throw new Error('deliver needs a task id and --as <host>:<name>');
  const common = commonDir(project);
  if (!common) throw new Error('cannot identify the project Git common directory; nothing launched');
  const lock = path.join(common, 'hb', 'delivery.lock');
  fs.mkdirSync(path.dirname(lock), { recursive: true });
  const record = lockRecord(lock, id, actor, readLockProcess);
  if (record.blocked) return record.blocked;
  const { current, body: lockBody, release } = record;
  // Two locks (DH-693). The task's own lock is held for the whole delivery, so one task is never delivered twice at
  // once. The project-wide lock is held only for the steps that cannot run side by side (reading the state, admission,
  // integration into the shared target) and, for a new build, until its run is visible in the inventory; it is released while the
  // build runs in its own worktree. A landing keeps it only until its integration run is named (DH-1289); the landing lock
  // then keeps a second landing out, whose pinned target would move under it, while builds and grooms launch.
  const taskLock = path.join(common, 'hb', `delivery-${id.replace(/[^\w.-]/g, '_')}.lock`);
  const landingLock = path.join(common, 'hb', 'delivery-landing.lock');
  const own = acquireDeliveryLock(taskLock, id, actor, lockBody, { current, readProcess: readLockProcess });
  if (own.blocked) return own.blocked;
  // Said here and without a "continuing delivery" claim: the project lock below may still refuse.
  if (own.tookOver) sayLock(`hb: took over the delivery lock of task ${id} from process ${own.tookOver.pid} on host ${own.tookOver.host} for task ${own.tookOver.task ?? 'unknown'} (started ${own.tookOver.started ?? 'unknown'})`);
  let acquired = null;
  // The task's lock is given back whenever the project-wide lock is not taken, also when taking it throws.
  const projectLock = () => acquireWaiting(probeBudget => acquireExclusive(project, lock, id, actor, record, { readProcess: readLockProcess, beforeTakeover, probeBudget }), { waitMs: launchWaitMs, pause });
  try { acquired = await projectLock(); } finally { if (!acquired || acquired.blocked) release(taskLock); }
  if (acquired.blocked) return acquired.blocked;
  const tookOver = (prior) => sayLock(`hb: took over the delivery lock from process ${prior.pid} on host ${prior.host} for task ${prior.task ?? 'unknown'} (started ${prior.started ?? 'unknown'}); continuing delivery`);
  // A build runs without the project-wide lock once the launch is visible in Archon's inventory (onNamed).
  // Under admission auto the call goes on from the build into the integration, so relock() takes the lock again for it
  // (and for the admission before it); otherwise the call ends by asking for an admission.
  let unlocked = false;
  const building = () => { unlocked = true; release(lock); };
  const relock = async () => {
    if (!unlocked) return null;
    const again = await projectLock();
    if (again.blocked) return again.blocked;
    unlocked = false;
    if (again.tookOver) tookOver(again.tookOver);
    return null;
  };
  if (acquired.tookOver) tookOver(acquired.tookOver);
  try {
    const read = (opts) => {
      const pair = () => ({ show: task(project, ['show', id, '--json'], opts), status: task(project, ['status', id, '--json'], opts) });
      let { show, status } = pair();
      // Another write to the shared ledger moves only its commit: read once more before refusing (DH-1287).
      if (show.ledger !== status.ledger && show.version === status.version) ({ show, status } = pair());
      if (show.ledger !== status.ledger || show.version !== status.version) throw new Error(`${id} changed while reading it; inspect its status`);
      return { show, status };
    };
    let staleHistory = '';
    // Every stop names a command, so the CLI's last line is actionable for a person and for a script.
    const stop = (reason, state, extra = {}) => ({
      outcome: 'blocked', task: id, reason: staleHistory ? `${reason}; ${staleHistory}` : reason, status: state.status,
      nextAction: `run hb task status ${id} --json, fix what it reports, then run hb deliver ${id} --as ${actor} again`,
      ...extra,
    });
    const signInFirst = (message, command, state) => stop(message, state, { nextAction: `run ${command}, then run hb deliver ${id} --as ${actor} again` });
    // An explicit --profile is checked against the active release before every claim and fresh AI launch of this call; the
    // launcher repeats the check, and existing runs keep the profile they started with (DH-1171).
    const profiled = profile === undefined ? {} : { profile };
    if (overrideQuota) profiled.overrideQuota = true;
    // The same for a setup that was never pushed and a program that says it is signed out (DH-3065).
    const launchRefusal = (workflow, state) => {
      if (profile !== undefined) try { checkProfile(profile); } catch (e) { return stop(`${e.message}; nothing claimed or launched`, state); }
      const setup = unsavedSetup(project, id);
      if (setup) return stop(setup.line, state, { nextAction: `${setup.step}, then run hb deliver ${id} --as ${actor} again` });
      const signIn = workflowSignInStop(project, workflow, profile);
      return signIn && signInFirst(signIn.message, signIn.command, state);
    };
    // Injected delivery adapters supply their own launch evidence. The CLI uses the real launcher.
    const guarded = launch === supervisedLaunch;
    const freshInventory = () => taskLaunchInventory(project, id, runs);
    const listing = () => {
      if (guarded) return taskLaunchInventory(project, id, runs, { scopedOnly: true }).filter((row) => !row.attributionUnknown);
      for (let limit = 1000; limit <= 100000; limit *= 10) {
        const res = runs(project, ['workflow', 'runs', '--limit', String(limit)]);
        if (!Array.isArray(res?.runs) || res.scopeFallback === true || !Number.isInteger(res.total) || res.total < res.runs.length)
          throw new Error(inventoryRefusal(res, id));
        if (res.runs.length === res.total) return res.runs;
        if (res.runs.length < limit) break;
      }
      throw new Error('incomplete Archon run inventory; nothing launched');
    };
    const history = (of = id, opts) => {
      const res = task(project, ['history', '--task', of, '--json'], opts);
      if (!Array.isArray(res?.history) || !res.ledger) throw new Error(`cannot read the history of ${of}; nothing launched`);
      return res;
    };
    const receipt = (ledger, row) => {
      const value = readReceipt(project, ledger, row.receipt);
      if (!value || typeof value !== 'object') throw new Error(`cannot read receipt ${row.receipt}; inspect the ledger before another launch`);
      return { ...value, receipt: row.receipt };
    };
    const live = (workflow, message) => listing().filter((r) => [...ACTIVE, 'paused'].includes(r.status) && currentWorkflow(r.workflow_name) === workflow && message(String(r.user_message ?? '')));
    // A resumed attempt reports a refusal instead of throwing, so delivery can name the exact recovery.
    const resumeRun = async (runId, what) => {
      try {
        return await resume(project, runId, actor);
      } catch (e) {
        return { run: runId, verdict: 'unavailable', code: e.code, message: `${what} ${runId} cannot be resumed: ${e.message}` };
      }
    };
    const openIntegrations = () => readJournals(project).filter(({ j }) => j.task === id && j.phase !== 'done' && !(j.phase === 'refused' && REFUSALS[j.refusal?.code] === 'final'));
    // A build launch writes its host launch proof before Archon names the run, and the binding lands in runs.jsonl seconds
    // later (DH-1020). The run evidence is read only after an unbound proof has had its window, so a launch still being
    // named is not reported as an unbound one; after the window the stop is exactly the one it was.
    const readProofs = () => deliveryRuns(project, id).filter((r) => !r.workflow || currentWorkflow(r.workflow) === 'hornbook-task');
    let bindingsSettled = false;
    const settleBindings = async () => {
      if (bindingsSettled) return;
      bindingsSettled = true;
      const unbound = () => readProofs().some((r) => !r.run);
      let waited = 0;
      while (unbound() && waited < bindingMs) {
        const step = Math.max(1, Math.min(bindingPollMs, bindingMs - waited));
        await pause(step);
        waited += step;
      }
    };
    const exactBuild = (r) => currentWorkflow(r.workflow_name) === 'hornbook-task'
      && String(r.user_message ?? '').startsWith(`Backlog task ${id} `);
    const operatorRefusal = (source) => source?.operatorStop && stop(source.reason, state, { source, runs: [source.run], nextAction: source.nextAction });
    const abandoned = new Set();
    // Starts Archon failed at launch, before the first step wrote provenance: judged as if they had not happened (DH-2646).
    const unstarted = new Set();
    const ignored = (run) => abandoned.has(run) || unstarted.has(run);
    let sourceInventory;
    const inspectOperatorStops = async () => {
      const inspect = async (run) => {
        let detail;
        const result = await checkOperatorStop(project, run, actor, { read: (...args) => (detail = runs(...args)), task: id });
        if (result?.operatorStopResolution === 'abandoned') abandoned.add(run);
        if (!result && detail?.id === run && exactBuild(detail) && launchFailureOf(detail)) {
          const artifacts = runArtifactsOf(detail, run);
          if (!artifacts || !fs.existsSync(path.join(artifacts, 'provenance.json'))) unstarted.add(run);
        }
        return operatorRefusal(result);
      };
      const known = [...operatorStops(project).values()].filter((row) => row.task === id && currentWorkflow(row.workflow) === 'hornbook-task');
      for (const row of known) {
        if (row.operatorStopResolution === 'abandoned') abandoned.add(row.run);
        if (row.operatorStopResolution) continue;
        const held = await inspect(row.run);
        if (held) return held;
      }
      try { sourceInventory = listing(); } catch { /* The normal source/admission read reports an unavailable inventory. */ }
      const counts = new Map();
      const failed = new Set();
      for (const { id: run, status } of sourceInventory ?? []) {
        counts.set(run, (counts.get(run) ?? 0) + 1);
        if (status === 'failed') failed.add(run);
      }
      const checked = new Set(known.filter((row) => !row.operatorStopResolution).map((row) => row.run));
      for (const { run } of readProofs()) {
        if (!run || abandoned.has(run) || checked.has(run) || (counts.has(run) && !failed.has(run))) continue;
        const held = await inspect(run);
        if (held) return held;
        checked.add(run);
      }
      for (const row of sourceInventory ?? []) {
        if (!exactBuild(row) || (row.metadata ? !isOperatorStop(row) && !launchFailureOf(row) : row.status !== 'failed')) continue;
        if (counts.get(row.id) !== 1 || checked.has(row.id)) continue;
        const held = await inspect(row.id);
        if (held) return held;
      }
      return null;
    };
    let evidence;
    const readSourceEvidence = (proofs) => {
      const all = sourceInventory ?? listing();
      const matching = all.filter((row) => !ignored(row.id) && exactBuild(row));
      const others = new Set(all.filter((r) => currentWorkflow(r.workflow_name) !== 'hornbook-task').map((r) => r.id));
      const h = history();
      const proven = new Set(proofs.map((r) => r.run));
      const receipts = h.history.filter((r) => r.type === 'run').map((r) => receipt(h.ledger, r)).filter((r) => !others.has(r.run) && !ignored(r.run));
      const entries = [...new Map(receipts.map((r) => [r.run, r])).values()];
      let current = null;
      try { current = active(project)?.release ?? null; } catch { /* no readable active release */ }
      const stale = new Map(), stopped = new Map(), spendStops = new Set();
      const seen = new Set(), duplicates = new Set();
      for (const { id: run } of all) {
        if (seen.has(run)) duplicates.add(run);
        else seen.add(run);
      }
      let localRows;
      // Archon's checkout and scoped inventory corroborate provenance written by the build itself.
      if (typeof current === 'string' && current) for (const row of matching) {
        const run = row.id;
        if (typeof run !== 'string' || !/^[\w-]+$/.test(run) || proven.has(run) || !ENDED.includes(row.status) || duplicates.has(run)) continue;
        try {
          const detail = runs(project, ['workflow', 'get', run, '--verbose'], STATUS_READ_MS);
          if (detail?.id !== run || detail.status !== row.status || !exactBuild(detail)
              || detail.workflow_name !== row.workflow_name || (row.project_id && row.project_id !== detail.project_id)) continue;
          const artifacts = runArtifactsOf(detail, run), baseline = detail.checkout_baseline?.commit;
          if (!artifacts || !/^[0-9a-f]{7,64}$/.test(baseline ?? '')) continue;
          const provenance = readJson(path.join(artifacts, 'provenance.json'));
          const release = provenance?.release;
          const identifiesBuild = (p) => p?.run === run && p.workflow === detail.workflow_name && p.baseline === baseline
            && String(p.task ?? '').startsWith(`Backlog task ${id} `)
            && (p.criteriaSnapshot === undefined || p.criteriaSnapshot?.id === id);
          if (!identifiesBuild(provenance) || typeof release !== 'string' || !release) continue;
          const sameRelease = release === current;
          const entry = entries.find((r) => r.run === run);
          if (sameRelease && !spendStopped(entry)) continue;
          const ledger = showState((spec) => git(project, 'show', spec), baseline, 'ledger.json');
          if (!ledger.ok || JSON.parse(ledger.stdout)?.release !== release) continue;
          const runReceipts = receipts.filter((r) => r.run === run);
          if (runReceipts.some((r) => r.release !== release || (r.task && r.task !== id)
              || (r.checkout_baseline && r.checkout_baseline !== baseline))) continue;
          localRows ??= journal(project);
          const rows = localRows.filter((r) => r.run === run);
          if (rows.some((r) => r.deliveryLaunch || (r.release && r.release !== release)
              || (r.artifacts && path.resolve(r.artifacts) !== artifacts))) continue;
          const record = readJson(path.join(artifacts, 'run-record.json'), null);
          if (record && (record.run !== run || !identifiesBuild(record.provenance) || record.provenance.release !== release
              || record.provenance.criteriaSnapshot?.version !== provenance.criteriaSnapshot?.version
              || (record.workflow && record.workflow !== detail.workflow_name) || (record.baseline && record.baseline !== baseline))) continue;
          if (conflictingSpendStops(runReceipts, rows, record)) continue;
          const coordinator = prooflessCoordinatorStop({ artifacts, run, record, id,
            journaled: rows.some((r) => r.artifacts && currentWorkflow(r.workflow) === 'hornbook-task'),
            version: state.show.version, decisions: state.show.interpretations ?? [] });
          if (coordinator) stopped.set(run, coordinator);
          else if (!sameRelease) stale.set(run, { action: 'stale', artifacts, release });
          else spendStops.add(run);
        } catch { /* Unreadable or conflicting evidence leaves the original recovery in place. */ }
      }
      return { all, matching, entries, current, stale, stopped, spendStops };
    };
    const sourceEvidence = () => {
      let proofs = readProofs().filter((r) => !ignored(r.run));
      if (!evidence && !proofs.some((r) => !r.run)) {
        evidence = readSourceEvidence(proofs);
        // An intent or binding can land during the Archon lookup or between continuation and recovery.
        proofs = readProofs().filter((r) => !ignored(r.run));
      }
      const pending = proofs.filter((r) => !r.run);
      const proven = new Set(proofs.map((r) => r.run).filter(Boolean));
      if (evidence) {
        const { stale, stopped, spendStops } = evidence;
        for (const run of proven) {
          stale.delete(run);
          stopped.delete(run);
          spendStops.delete(run);
        }
        staleHistory = stale.size ? `stale source history: ${[...stale].map(([run, { release }]) => `${run} started on release ${release}`).join(', ')}` : '';
      }
      return pending.length ? { pending } : { ...evidence, proofs, proven };
    };
    const pendingAttempt = (pending) => ({ unknown: pending.map((r) => `unbound launch ${r.deliveryLaunch?.branch ?? '(unknown branch)'}`) });
    const sourceAttempt = (classify = false) => {
      const { pending, all, matching, entries, proofs, proven, current, stale, stopped, spendStops } = sourceEvidence();
      if (pending) return pendingAttempt(pending);
      if (stopped.size) return { coordinator: stopped.values().next().value };
      // A receipt is only a resolution if the host proof exists and delivery did not refuse it.
      const recorded = new Set(entries.filter((r) => proven.has(r.run) && ['pushed', 'unchanged'].includes(r.delivery?.outcome)).map((r) => r.run));
      const unresolved = entries.filter((r) => r.run && !recorded.has(r.run)).map((r) => r.run);
      const unknown = [...new Set([...unresolved, ...matching.filter((r) => !proven.has(r.id)).map((r) => r.id ?? '(unknown run id)')])].filter((run) => !stale.has(run));
      // A run stopped before its implement step wrote anything leaves nothing to resume; a new build starts in its place (DH-1718).
      const lines = proofs.some((r) => !recorded.has(r.run)) ? journal(project) : [];
      const candidates = [...new Set(proofs.filter((r) => !recorded.has(r.run) && !nothingToContinue(lines, r.run)).map((r) => r.run))];
      const unsettled = unknown.length ? [...new Set([...unknown, ...candidates])] : candidates;
      if (classify && unsettled.length) {
        const going = new Set(all.filter((r) => [...ACTIVE, 'paused'].includes(r.status)).map((r) => r.id));
        const why = (run) => {
          if (going.has(run)) return null;
          const entry = entries.find((r) => r.run === run), proof = proofs.find((r) => r.run === run);
          if (entry?.release && proof?.release && entry.release !== proof.release) return null;
          if (spendStopped(entry) && (proof || spendStops.has(run))) return `it was spend-stopped (${entry.stopped})`;
          if (!proof) return null;
          const release = entry?.release ?? proof?.release;
          return current && typeof release === 'string' && release !== current ? `it started on release ${release}, but the active release is ${current}` : null;
        };
        const reasons = unsettled.map((run) => ({ run, why: why(run) }));
        if (reasons.every((r) => r.why)) return { startOver: `source run ${reasons.map(({ run, why }) => `${run}: ${why}`).join('; ')}` };
      }
      if (unknown.length) return { unknown: [...new Set([...unknown, ...proofs.filter((r) => !recorded.has(r.run)).map((r) => r.run)])] };
      if (candidates.length > 1) return { ambiguous: candidates };
      if (candidates.length) return { run: candidates[0] };
      return stale.size ? { startOver: 'only stale source attempts remain' } : null;
    };
    // An attempt delivery cannot attribute is never followed by a new run: the existing evidence decides the recovery.
    const attemptRefusal = (attempt) => {
      if (attempt?.coordinator) return continuationRefusal(attempt.coordinator);
      if (attempt?.unknown) return stop(`unresolved source attempt ${attempt.unknown.join(', ')}; inspect ${stateRel(project, 'runs.jsonl')}, ${stateRel(project, 'last-run-*.log')} and hb ui for the actual run. If an actual run ID is found, run hb run --check <actual-run-id> --as ${actor}; mismatched or missing evidence remains blocked. If no run ID can be established, keep the task paused and ask the coordinator to inspect the original host and Archon records before any retry`, state, { runs: attempt.unknown });
      if (attempt?.ambiguous) return stop(`more than one source run could belong to ${id}: ${attempt.ambiguous.join(', ')}; finish each with hb run --check <run-id> --as ${actor}, then run hb deliver ${id} again`, state, { runs: attempt.ambiguous });
      return null;
    };
    // The recovery of each launch that has no run, for a refusal that names unfinished integrations.
    const unbound = (open) => open.filter(({ j }) => !j.run).map(({ j }) => `; recover launch ${j.launch} with ${recoverCommand(j)}`).join('');
    const integrationRefusal = (open) => (open.length
      ? stop(`unfinished integration: ${open.map(({ j }) => j.run ?? j.launch).join(', ')}; inspect its journal and use the existing recovery commands${unbound(open)}`, state)
      : null);
    const continuationRefusal = ({ reason, run, nextAction }) => stop(reason, state, { nextAction, runs: run ? [run] : [] });
    const startOverCommand = `hb run hornbook-task --task ${id} --as ${actor}`;
    const startOver = (what) => stop(`${what}; delivery does not resume or repeat it. Start over with ${startOverCommand}: ${ON_BRANCH}`, state, { nextAction: startOverCommand });
    const resumeSource = (run) => {
      if (staleHistory) saySource(`hb: ${staleHistory}; waiting for source run ${run}`);
      return resumeRun(run, 'source run');
    };

    const currentActive = (inventory = listing()) => {
      if (inventory.some((r) => typeof r?.id !== 'string' || !r.id || ![...ACTIVE, 'paused', 'completed', 'failed', 'cancelled'].includes(r.status) || typeof r.workflow_name !== 'string' || !r.workflow_name))
        throw new Error('cannot establish the current active-run inventory; inspect Archon before admission');
      return inventory.filter((r) => !r.attributionUnknown && [...ACTIVE, 'paused'].includes(r.status))
        .map((r) => ({ id: r.id, workflow: r.workflow_name, status: r.status }));
    };
    // The worktrees and run branches that ended runs left behind, shown before a new run is admitted: a project may
    // limit them, and hb clean removes what is safe. A count that cannot be read is left out and blocks nothing.
    const left = () => { try { const n = countLeftovers(project); return n && { leftovers: n }; } catch { return null; } };
    // The effective ledger setting, carried by status --json with the limit it compares against.
    const auto = (state) => !state.status.admissionError && state.status.admission === 'auto';
    // One typed admission covers one launch: the first new launch of the call. The integration that follows a build
    // under auto takes no build place and is never admitted by the build's typed text.
    let typed = typeof admission === 'string' ? admission.trim() : '';
    const admit = (workflow, state, inventory) => {
      let activeRuns, count;
      // parallel.max bounds the builds, as in hb run. Nothing else bounds the grooms and weighings started here, so those count every run.
      const counted = ['hornbook-groom', 'hornbook-adjudicate'].includes(workflow) ? 'runs' : 'builds';
      try {
        inventory ??= listing();
        activeRuns = currentActive(inventory);
        count = counted === 'runs' ? activeRuns.length : buildCount(inventory.filter((r) => !r.attributionUnknown));
      } catch (e) { return stop(e.message, state); }
      let basis = typed;
      let limit = '';
      if (!basis && auto(state)) {
        const max = state.status.parallelMax;
        // The landing lock lets one landing run at a time and its checks queue as heavy checks, so parallel.max does not bound it.
        if (workflow === 'hornbook-integrate') basis = `automatic (admission auto): a landing takes no build place; active builds ${count}, parallel.max ${max ?? 'unreadable'}`;
        else if (Number.isInteger(max) && count < max) basis = `automatic (admission auto): active ${counted} ${count}, fewer than parallel.max ${max}`;
        else limit = `; admission auto does not admit it: ${count} ${counted} are active and parallel.max is ${max ?? 'unreadable'}`;
      }
      if (!basis) return stop(`new ${workflow} launch needs --admission with the applicable instruction and coordinator's capacity decision; inspect activeRuns and confirm the instruction before retrying${state.status.admissionError ? `; admission error: ${state.status.admissionError}` : ''}${limit}`, state, { activeRuns, ...left() });
      const entry = { admission: { task: id, actor, workflow, basis, activeRuns, ...left(), at: now() } };
      sayAdmission(entry.admission);
      recordAdmission(project, entry);
      typed = '';
      return null;
    };

    // The weighing of open findings (DH-893). At the start of a call, the coordinator's findings stop reads the task's weighing
    // run, or launches one (a call that does this launches nothing else), and returns its proposal with the one command that
    // confirms it; that writes nothing to the ledger. With a digest it confirms that proposal instead and returns null.
    const weighNext = () => `hb deliver ${id} --as ${actor}${auto(state) ? '' : ' --admission "<instruction and current capacity decision>"'}`;
    // Compare against the same origin-backed selection and validation used by confirmation, not the fetch cache.
    // A ledger commit that moved under the same task version (another task's write, a lesson) runs the whole refresh once
    // more (`again`), and the second one compares strictly (DH-1287).
    const freshness = (res, subject, again = true) => {
      const fetched = refreshRefs(project);
      if (!fetched?.ok) throw new Error(`cannot fetch the workflow route's refs: ${fetched?.stderr?.trim() || fetched?.error?.message || 'fetch failed'}`);
      const opts = { env: { ...process.env, HB_FETCH_WINDOW: '0' } };
      state = read(opts);
      const open = state.status.open;
      if (!open || !Array.isArray(open.task) || !Array.isArray(open.code)) throw new Error('open findings are unreadable');
      const selected = open.code.length ? 'code' : open.task.length ? 'task' : null;
      const unclaimed = ['IDEA', 'REFINING'].includes(state.status.stage) && !state.status.claim;
      const eligible = state.status.condition !== 'PAUSED' && !state.status.children?.length && selected === subject
        && (unclaimed || (['IMPLEMENTING', 'REVIEW', 'VERIFY'].includes(state.status.stage) && state.status.claim?.actor?.id === actor))
        && taskRole(state.show, 'coordinator', actor);
      if (!eligible) return { eligible: false, matches: false };
      const selection = task(project, ['findings', id, '--subject', subject, '--json'], opts);
      if (again && selection?.ledger !== state.show.ledger && selection?.taskVersion === state.show.version) return freshness(res, subject, false);
      if (selection?.id !== id || selection.subject !== subject || selection.ledger !== state.show.ledger || selection.taskVersion !== state.show.version || !Array.isArray(selection.findings) || !selection.findings.length)
        throw new Error('the current adjudication selection is unreadable or changed while reading it');
      const h = history(id, opts);
      if (again && h.ledger !== state.show.ledger) return freshness(res, subject, false);
      if (h.ledger !== state.show.ledger) throw new Error('the ledger changed while reading adjudications');
      const confirmed = h.history.filter((row) => row.type === 'adjudication').some((row) => receipt(h.ledger, row).run === res.run);
      const p = checkProposal(res.proposal.bytes, { run: res.run, task: id, subject, taskVersion: state.show.version, selection: selection.findings });
      return { eligible: true, matches: !confirmed && p.problems.length === 0 };
    };
    const weigh = async (subject) => {
      const message = `${id} ${subject}`;
      let mine;
      try {
        mine = listing().filter((r) => currentWorkflow(r.workflow_name) === 'hornbook-adjudicate' && String(r.user_message ?? '').split('\n', 1)[0].trim() === message)
          .sort((a, b) => (Date.parse(b.started_at) || 0) - (Date.parse(a.started_at) || 0));
      } catch (e) { return stop(`cannot read the weighing runs of ${id}: ${e.message}; nothing launched`, state); }
      const ended = mine.find((r) => r.status === 'completed');
      if (digest !== undefined) {
        if (!ended) return stop(`no weighing run of ${id} (${subject}) has ended, so there is nothing to confirm; run hb deliver ${id} --as ${actor} without --digest`, state);
        try {
          if (!(await confirm(project, ended.id, actor, { digest }))?.recorded?.receipt) throw new Error(`confirming run ${ended.id} recorded nothing`);
        } catch (e) { return stop(e.message, state, { run: ended.id }); }
        return null;
      }
      let res = null;
      const going = mine.find((r) => [...ACTIVE, 'paused'].includes(r.status));
      if (going) {
        // Never launched beside a live weighing: wait for it, with the project-wide lock given back as a build does.
        building();
        res = await resumeRun(going.id, 'weighing run');
      } else {
        if (ended) {
          // A confirmed proposal is never reused; an unconfirmed one must still cover the current selection.
          let seen;
          try {
            const h = history();
            const adjudicated = new Set(h.history.filter((r) => r.type === 'adjudication').map((r) => receipt(h.ledger, r).run));
            seen = adjudicated.has(ended.id) ? null : await resumeRun(ended.id, 'weighing run');
          } catch (e) { return stop(`cannot read the weighing of ${id}: ${e.message}; nothing launched`, state); }
          if (proposalOf(seen)) {
            let fresh;
            try { fresh = freshness(seen, subject); } catch (e) { return stop(`cannot refresh the adjudication selection: ${e.message}; nothing launched`, state); }
            if (!fresh.eligible) return stop(`the adjudication subject or eligibility changed; nothing launched; run hb deliver ${id} --as ${actor} again`, state);
            if (fresh.matches) res = seen;
          }
        }
        if (!res) {
          const refused = launchRefusal('hornbook-adjudicate', state);
          if (refused) return refused;
          const denied = admit('hornbook-adjudicate', state);
          if (denied) return denied;
          res = await launch(project, 'hornbook-adjudicate', '', { task: id, actor, subject, onNamed: building, namingMs: NAMING_MS, ...profiled });
        }
      }
      state = read();
      const p = proposalOf(res);
      if (!p) {
        if (res?.verdict === 'no-work') return stop(res.message, state);
        const run = res?.run ?? '(not named)';
        return stop(`weighing run ${run} ${res?.verdict === 'passed' ? 'left no readable proposal' : goingOn(res) ? `is still ${res.status ?? 'running'}; wait for it with hb run --wait ${run} --as ${actor}` : `did not pass (${res?.verdict ?? 'no verdict'})`}${res?.problems?.length ? `: ${res.problems.join('; ')}` : res?.message ? `: ${res.message}` : ''}; read it, fix the cause, then run hb deliver ${id} --as ${actor} again`,
          state, res?.run ? { run: res.run, nextAction: `hb run --check ${res.run} --as ${actor}` } : {});
      }
      let fresh;
      try { fresh = freshness(res, subject); } catch (e) { return stop(`cannot refresh the adjudication selection: ${e.message}; nothing recorded`, state, { run: res.run }); }
      if (!fresh.eligible) return stop(`the adjudication subject or eligibility changed while weighing; nothing recorded; run hb deliver ${id} --as ${actor} again`, state, { run: res.run });
      if (p.taskVersion !== state.show.version) return stop(`the proposal of weighing run ${res.run} weighed an older version of ${id}; nothing recorded; run ${weighNext()} to weigh the findings again`, state, { run: res.run, nextAction: weighNext() });
      if (!fresh.matches) return stop(`the adjudication selection or confirmation changed while weighing run ${res.run}; nothing recorded; run ${weighNext()} to weigh the findings again`, state, { run: res.run, nextAction: weighNext() });
      const command = `hb deliver ${id} --as ${actor} --digest ${p.digest}`;
      return { outcome: 'confirmation-required', task: id, run: res.run, subject: p.subject ?? subject, status: state.status,
        proposal: { digest: p.digest, findings: p.findings.map((f) => ({ receipt: f.receipt, finding: f.finding, severity: f.severity, disposition: f.disposition, reason: f.reason })) },
        command, nextAction: `Read each proposed disposition and its reason; if you agree, confirm exactly this proposal with ${command}` };
    };

    // An unclaimed task at IDEA or REFINING may need a groom, a fast-lane decision or the PO's approval.
    // Wait for and record an unfinished groom, then weigh open findings and check whether only PO approval is missing.
    // At the point of a new groom, delivery can propose the fast lane. A call that waited for or launched a groom
    // ends at its result (afterGroom).
    const hasOpen = (st) => (st.status.open?.task?.length ?? 0) + (st.status.open?.code?.length ?? 0) > 0;
    const resumedFindings = (res) => {
      if (!['completed', 'failed', 'cancelled'].includes(res?.status) || res.recorded?.task !== id || !Number.isInteger(res.recorded?.receipts)
        || res.recorded?.refused || !['pushed', 'unchanged'].includes(res.recorded?.delivery?.outcome) || !state.status.open?.code?.length) return null;
      if (!taskRole(state.show, 'coordinator', actor)) {
        const coordinator = state.show.roles?.coordinator?.holder ?? state.show.meta.coordinator ?? '<coordinator>';
        return stop(`findings need coordinator adjudication; the coordinator must weigh them`, state, { source: res, nextAction: `hb run hornbook-adjudicate --task ${id} --subject code --as ${coordinator}` });
      }
      const next = auto(state) ? `hb deliver ${id} --as ${actor}` : weighNext();
      return stop(`findings need coordinator adjudication; the weighing starts at the start of the next call: ${next}${auto(state) ? ' (admission auto applies its capacity check)' : ''}`, state, { source: res, nextAction: next });
    };
    const failure = (res) => { const failed = failedStep(res); return failed && `: ${failed}`; };
    // What closes a fast lane: its gate's check stop, running out of tries (an answered pause leaves one), the step that saves
    // a review, and a check red in the last gate. The step tells them apart, because the record keeps only a part of a long error.
    const laneEnded = (res) => isFastLaneStop(res, res.verdict)
      || /^(?:implement failed: .* exceeded max iterations|implement-continue-check failed|save-review-r\d+ failed|final-gate failed: check )/.test(failedStep(res));
    // The source run of this call, once it reached VERIFY: under admission auto the call goes on into the integration.
    let source = null;
    const sourceStop = () => {
      const refresh = codexRefresh(source);
      if (refresh) source = refresh.source;
      if (source.operatorStop) return operatorRefusal(source);
      // A run held for another account after a usage limit refuses hb run --resume; its hold names the handoff.
      if (source.recorded?.custody) return stop(source.recorded.held, state, { source, nextAction: `hb run --handoff ${source.run} --as ${actor}` });
      if (refresh && source.status === 'failed' && !source.stopped && !source.providerRefusal && !source.providerCredits) {
        return stop(refresh.reason, state, { source, nextAction: refresh.nextAction });
      }
      const unjudged = unjudgedBuild(source);
      if (!unjudged) return null;
      const nextAction = `hb run --resume ${source.run} --as ${actor}`;
      return stop(`source run ${source.run} finished its build, but ${unjudged}. Fix that, then run ${nextAction}: it goes on with this run and does not build again`, state, { source, nextAction });
    };
    const notReady = (st) => st.status.gates?.find((g) => g.into === 'READY')?.reasons ?? [];
    const onlyApproval = (st) => notReady(st).length === 1 && notReady(st)[0] === 'no PO approval for the current version';
    // This task's groom runs, newest first, with the verdict and artifacts of the ones hb recorded (a retirement counts as recorded).
    const groomRuns = () => {
      const done = new Map();
      for (const row of journal(project)) { const settled = settledRunLine(row); if (settled) done.set(row.run, { verdict: settled.verdict, artifacts: row.artifacts ?? null }); }
      return listing().filter((r) => currentWorkflow(r.workflow_name) === 'hornbook-groom' && taskIdInRun(r.user_message) === id)
        .sort((a, b) => (Date.parse(b.started_at) || 0) - (Date.parse(a.started_at) || 0)).map((r) => ({ id: r.id, status: r.status, ...done.get(r.id) }));
    };
    // The draft receipt of the current version; its run is the recorded groom that produced that version.
    const draftReceipt = () => {
      const h = history();
      return h.history.filter((r) => r.type === 'draft').map((r) => receipt(h.ledger, r)).filter((r) => r.taskVersion === state.show.version).at(-1) ?? null;
    };
    const leftOf = (draft, failed) => refinementLeft({ draft, declined: state.status.declined, regrill: state.status.regrill, sentBack: state.status.sentBack, failed });
    const splitStop = (run, artifacts) => (splitDrafts(artifacts) > 0
      ? stop(`groom run ${run} split ${id} into child drafts that are not tasks yet; create them from the run's drafts, then groom each child`, state, { run, nextAction: `hb task split ${id} --run ${run} --as ${actor}` })
      : null);
    const fullRoute = `To take the full route, run hb task fast-lane ${shellArg(id)} --full --as ${shellArg(actor)}, then hb deliver ${shellArg(id)} --as ${shellArg(actor)}.`;
    // What PO approval needs from the person: the text that would be approved and the command that approves it. Delivery
    // approves nothing and records no goal fit; under goalFit required the coordinator's goal-fit command comes first. In
    // the fast lane this is the last text before the build is paid for, so it asks the lane's question.
    const approval = () => {
      const { sections = {}, meta = {}, roles } = state.show;
      const as = (role) => roles?.[role]?.holder || meta[role] || `<${role}>`;
      const command = `hb task ready ${id} --channel "<your decision and where>" --as ${as('po')}`;
      const inLane = state.status.fastLane?.selected === true;
      const fit = state.status.goalFit === 'required' && state.status.goalFitRecorded !== true ? `hb task goal-fit ${id} yes|partly|no "<reason>" --as ${as('coordinator')}` : null;
      return { outcome: 'approval-required', task: id, version: state.show.version, status: state.status,
        sections: { description: sections.description ?? '', scope: sections.scope ?? '', excluded: sections.excluded ?? '', acceptance: sections.acceptance ?? '' },
        command, ...(fit && { goalFitCommand: fit }),
        nextAction: `${inLane ? `This task skips its refinement; ${LANE_QUESTION}. ` : ''}${fit ? `The coordinator records the goal fit first, because an approval is refused without it: ${fit}. Then ` : ''}Read the sections of version ${state.show.version.slice(0, 12)}; if you approve exactly them, the product owner records the approval with: ${command}${inLane ? `. ${fullRoute}` : ''}` };
    };
    const refineAgain = refineCommand(shellArg(id), shellArg(actor));
    const afterGroom = (res) => {
      state = read();
      const run = res?.run;
      const check = run ? `hb run --check ${run} --as ${actor}` : `hb task status ${id} --json`;
      const blocked = (why) => stop(`groom run ${run ?? '(not named)'} ${why}`, state, { ...(run && { run }), nextAction: check });
      // Whether the text itself now asks for another refinement: open findings are weighed first, and a draft the run saved may wait for something else.
      const again = () => {
        if (hasOpen(state) || state.status.groomHold) return false;
        try { return leftOf(draftReceipt(), true) === 'again'; } catch { return false; /* unread receipts say nothing about the text */ }
      };
      // A run at its round limit is recorded blocked, so it is told apart first.
      if (res?.outcome === 'limit-reached') return blocked(`left ${id} unsettled: it reached its round limit${res.limit ? ` of ${res.limit} rounds` : ''}; read it with ${check}`);
      if (res?.verdict !== 'passed') return blocked(`${goingOn(res) ? `is still ${res.status ?? 'running'}; wait for it with hb run --wait ${run} --as ${actor}` : `did not pass (${res?.verdict ?? 'no verdict'})`}${res?.problems?.length ? `: ${res.problems.join('; ')}` : res?.message ? `: ${res.message}` : ''}; read it with ${check}; delivery starts no second groom for this version of ${id}${['failed', 'blocked', 'unsettled'].includes(res?.verdict) && again() ? `: once the cause is fixed, refine it again with ${refineAgain}` : ''}`);
      // A stored passed verdict (readOnly) is a run the pump already recorded, possibly after retiring its worktree: the
      // ledger state below, not the re-read, says whether its proposal was applied (DH-1020).
      if (res.recorded?.refused || (!res.recorded?.proposalApplied && !res.readOnly)) return blocked(`applied no proposal${res.recorded?.refused ? ` (${res.recorded.refused})` : ''}; read it with ${check}`);
      const split = splitStop(run, res.artifacts);
      if (split) return split;
      if (hasOpen(state)) return stop(`findings need coordinator adjudication; the weighing starts at the start of the next call: ${weighNext()}`, state, { run, nextAction: weighNext() });
      return onlyApproval(state) ? approval() : stop(`${id} is not READY after groom run ${run}: ${notReady(state).join('; ')}`, state, { run });
    };
    // The unfinished groom of the task, if any: waited for and recorded, and never another launched beside it.
    const inFlight = async (rows) => {
      const run = rows.find((r) => [...ACTIVE, 'paused'].includes(r.status)) ?? rows.find((r) => ['completed', 'failed'].includes(r.status) && !r.verdict);
      if (!run) return null;
      if (digest !== undefined) return stop(`groom run ${run.id} of ${id} is not recorded yet, so there is no weighing to confirm; run hb deliver ${id} --as ${actor} without --digest to record it`, state);
      building();
      return afterGroom(await resumeRun(run.id, 'groom run'));
    };
    const refine = async (rows) => {
      let draft;
      try { draft = draftReceipt(); } catch (e) { return stop(`cannot read the draft receipts of ${id}: ${e.message}; nothing launched`, state); }
      const made = draft?.run, by = made && rows.find((r) => r.id === made);
      if (onlyApproval(state)) return (by && splitStop(made, by.artifacts)) || approval();
      // A recorded groom that failed or was blocked on this very version: another groom could repeat it, so a person starts it.
      const failed = !made && rows.find((r) => r.verdict && !['passed', 'retired'].includes(r.verdict) && groomVersion(r.artifacts) === state.show.version);
      const left = leftOf(draft, failed);
      const hold = state.status.groomHold;
      if (left && !(left === 'again' && hold)) {
        // A refined version the PO sent back, or one that waits for something a groom does not settle: the READY gate's own reasons stop the call.
        const why = made ? `${id} is not READY: ${notReady(state).join('; ') || 'the gate names no reason'} (its current version came from groom run ${made})`
          : `groom run ${failed.id} of this version of ${id} was recorded ${failed.verdict}; delivery starts no second groom for an unchanged version: read the run with hb run --check ${failed.id} --as ${actor}, then edit the task or refine this text again`;
        return stop(why, state, { run: made ?? failed.id, ...(left === 'again' && { nextAction: refineAgain }) });
      }
      // The pump grooms REFINING tasks in its own cycle, and may have started this one after the rows above were read. A
      // groom it started is adopted here, immediately before this call would fire, never launched beside it (DH-1020):
      // two grooms of one version make the second one's record-batch refuse.
      let adopted;
      try { adopted = await inFlight(groomRuns()); } catch (e) { return stop(`cannot read the groom runs of ${id}: ${e.message}; nothing launched`, state); }
      if (adopted) return adopted;
      // A groom hold (DH-1627) stops before the fast lane, which can record a selection, and before any groom.
      if (hold) return stop(`${id} is held from grooming (${hold.reason}); ${left ? 'it is refined again' : 'delivery starts its groom'} once hb task groom-hold ${shellArg(id)} --clear --reason <why> --as ${shellArg(actor)} is recorded; nothing launched`, state);
      const proposal = state.status.fastLaneProposal;
      if (proposal?.eligible) {
        if (proposal.auto === true) {
          try {
            task(project, ['fast-lane', id, '--attest', 'signs', '--as', actor]);
            state = read();
          } catch (e) { return stop(e.message, state); }
          return onlyApproval(state) ? approval() : stop(`${id} is not READY: ${notReady(state).join('; ') || 'the gate names no reason'}`, state);
        }
        return { outcome: 'fast-lane-proposed', task: id, version: state.show.version, status: state.status, reasons: proposal.reasons, command: proposal.command,
          nextAction: `Inspect each criterion; ${LANE_QUESTION}. If none does, confirm with ${proposal.command}. ${fullRoute}` };
      }
      // A groom now would find the code a declared dependency adds missing (DH-1307); a hand-started groom is never held.
      const waits = state.status.dependencyWaits ?? [];
      if (waits.length) return stop(`${id} waits (${waits.join(', ')}); delivery starts its groom once each dependency has landed (ACCEPTANCE or DONE) or is overridden with hb task override ${shellArg(id)} --dependency <id> --reason <why> --as ${shellArg(actor)}; nothing launched`, state);
      const refused = launchRefusal('hornbook-groom', state);
      if (refused) return refused;
      const fresh = await launchRows('hornbook-groom');
      if (fresh.stop) return fresh.stop;
      if (fresh.resumed) return fresh.resumed;
      const denied = admit('hornbook-groom', state, fresh.inventory);
      if (denied) return denied;
      return afterGroom(await launch(project, 'hornbook-groom', '', launchOptions(fresh)));
    };

    let state = read();
    if (['READY', 'IMPLEMENTING', 'REVIEW'].includes(state.status.stage)) {
      try { readRunJournal(project); } catch (error) { return stop(error.message, state); }
    }
    if (state.status.condition === 'PAUSED') return stop('task is paused', state);
    if (state.status.children?.length) return stop('parent task: deliver its children separately', state);
    const launchOptions = (rows) => ({ task: id, actor, onNamed: building, namingMs: NAMING_MS,
      ...(guarded && { guardedTaskLaunch: { rows: rows.inventory, inventory: freshInventory } }), ...profiled });
    const launchRows = async (workflow) => {
      if (!guarded) return {};
      try {
        const result = resolveTaskLaunch(project, id, actor, freshInventory, { adopt: true });
        if (result.pending) return { stop: stop(result.pending, state) };
        const conflict = matchingTaskRun(result.rows, id, actor);
        if (conflict) {
          const row = result.rows.find((row) => row.id === conflict.run);
          const resumed = workflow === 'hornbook-groom' && currentWorkflow(row.workflow_name) === workflow && await inFlight([row]);
          return resumed ? { resumed } : { stop: stop(conflict.reason, state, { run: conflict.run, nextAction: `hb run --check ${conflict.run} --as ${actor}` }) };
        }
        return { inventory: result.rows };
      } catch (e) { return { stop: stop(e.message, state) }; }
    };
    let recoveredLaunch;
    if (guarded && ['IDEA', 'REFINING', 'READY', 'IMPLEMENTING', 'REVIEW'].includes(state.status.stage)) {
      const adopt = state.status.claim?.actor?.id === actor && (taskRole(state.show, 'coordinator', actor) || taskRole(state.show, 'po', actor));
      try { recoveredLaunch = resolveTaskLaunch(project, id, actor, freshInventory, { adopt, onlyPending: true }); }
      catch (e) { return stop(e.message, state); }
      if (recoveredLaunch.pending) return stop(recoveredLaunch.pending, state);
    }
    // An unclaimed READY task is claimed here by its coordinator or PO, through the claim command with all its own checks, and
    // the call goes on with the new claim. The claim is no launch: the build below is the call's one launch under one admission.
    // A refused claim launches nothing and gives the claim's own text; any other actor keeps the refusal below.
    if (state.status.stage === 'READY' && !state.status.claim && actor !== 'pool:agents' && (taskRole(state.show, 'coordinator', actor) || taskRole(state.show, 'po', actor))) {
      const refused = launchRefusal('hornbook-task', state);
      if (refused) return refused;
      try {
        const warning = buildQuotaStop(project, profile);
        if (warning && !overrideQuota) return stop(warning, state);
        if (warning) console.error(warning);
      } catch (e) { return stop(e.message, state); }
      await settleBindings();
      try { readRunJournal(project, id); } catch (error) { return stop(error.message, state); }
      try { task(project, ['claim', id, '--as', actor]); } catch (e) { return stop(`cannot claim ${id} for ${actor}: ${e.message}`, state); }
      state = read();
    }
    // An unclaimed IDEA or REFINING task is the coordinator's or PO's to groom here; every other task is held by its claimant.
    const unready = ['IDEA', 'REFINING'].includes(state.status.stage) && !state.status.claim && actor !== 'pool:agents' && (taskRole(state.show, 'coordinator', actor) || taskRole(state.show, 'po', actor));
    let rows = [];
    if (unready) {
      try {
        rows = groomRuns();
        const row = recoveredLaunch?.row;
        if (row && currentWorkflow(row.workflow_name) === 'hornbook-groom' && !rows.some((r) => r.id === row.id)) rows.unshift(row);
      } catch (e) { return stop(`cannot read the groom runs of ${id}: ${e.message}; nothing launched`, state); }
      const waited = await inFlight(rows);
      if (waited) return waited;
    } else {
      if (state.status.claim?.actor?.id !== actor) return stop('actor does not hold the task claim', state);
      if (actor === 'pool:agents' || !(taskRole(state.show, 'coordinator', actor) || taskRole(state.show, 'po', actor))) return stop('actor is not the task coordinator or PO', state);
      if (['IMPLEMENTING', 'REVIEW', 'VERIFY'].includes(state.status.stage)) {
        await settleBindings();
        if (state.status.stage !== 'VERIFY') {
          try { readRunJournal(project, id); } catch (error) { return stop(error.message, state); }
        }
        const held = await inspectOperatorStops();
        if (held) return held;
      }
    }
    let confirmed = false;
    if (hasOpen(state)) {
      const subject = state.status.open.code?.length ? 'code' : 'task';
      // A stage after VERIFY, or an actor that is not the coordinator or a delegate it recorded, weighs nothing here.
      if (!(unready || ['IMPLEMENTING', 'REVIEW', 'VERIFY'].includes(state.status.stage)) || !taskRole(state.show, 'coordinator', actor)) return stop(`findings need coordinator adjudication; run hb run hornbook-adjudicate --task ${id} --subject ${subject} --as ${actor}`, state);
      const weighing = await weigh(subject);
      if (weighing) return weighing;
      state = read();
      confirmed = true;
      if (hasOpen(state)) return stop(`the confirmed weighing leaves findings open (a deferred finding stays open); this call weighs nothing again; run ${weighNext()} to weigh them again`, state, { nextAction: weighNext() });
    }
    if (digest !== undefined && !confirmed) return stop(`--digest confirms the weighing of open findings, and ${id} has none open; nothing confirmed; run hb deliver ${id} --as ${actor} without --digest`, state);
    if (unready) return await refine(rows);
    if (state.status.stage === 'DONE') return { outcome: 'complete', task: id, reason: `task ${id} is already complete`, status: state.status };
    if (['IMPLEMENTING', 'REVIEW'].includes(state.status.stage)) {
      const continued = continuation(project, { id, version: state.show.version, claim: state.status.claim, decisions: state.show.interpretations ?? [], skip: unstarted,
        stage: state.status.stage, taskHead: state.status.inputs?.taskBranch,
        inspectProofless: (row) => {
          try {
            const { stopped, stale } = sourceEvidence();
            const known = stale?.get(row.run);
            return stopped?.get(row.run) ?? (known?.artifacts === path.resolve(row.artifacts) ? known : undefined);
          } catch { return undefined; }
        } });
      if (continued && !abandoned.has(continued.run)) {
        if (continued.action !== 'resume') {
          try {
            if (continued.action === 'fresh') {
              const unfinished = integrationRefusal(openIntegrations());
              if (unfinished) return unfinished;
            }
            const { pending } = sourceEvidence();
            if (pending && continued.run) return attemptRefusal(pendingAttempt(pending));
          } catch (e) {
            if (continued.action === 'fresh') return stop(`cannot establish continuation evidence: ${e.message}; inspect the existing run before any retry`, state);
          }
          return continuationRefusal(continued);
        }
        let unfinished, attempt;
        try { unfinished = integrationRefusal(openIntegrations()); attempt = sourceAttempt(); }
        catch (e) { return stop(`cannot establish continuation evidence: ${e.message}; inspect the existing run before any retry`, state); }
        if (unfinished) return unfinished;
        const refused = attemptRefusal(attempt);
        if (refused) return refused;
        if (attempt?.run && attempt.run !== continued.run) return stop(`unsettled source run ${attempt.run} differs from answered coordinator run ${continued.run}; resolve both before continuation`, state,
          { runs: [attempt.run, continued.run], nextAction: `hb run --check ${attempt.run} --as ${actor}; hb run --check ${continued.run} --as ${actor}` });
        // A source that ended on a verified usage-limit stop and is held in hb custody is continued on the next allowed profile
        // instead (DH-1173). This call's one admission covers that one launch: with none left nothing is started.
        if (quotaHeld(project, continued.run)) {
          const rows = await launchRows('hornbook-task');
          if (rows.stop) return rows.stop;
          const denied = admit('hornbook-task', state, rows.inventory);
          if (denied) return denied;
          building();
          let out;
          try { out = await handoff(project, continued.run, { actor }); } catch (e) { return stop(`source run ${continued.run} stopped on a usage limit and its handoff failed: ${e.message}`, state, { nextAction: `hb run --handoff ${continued.run} --as ${actor}` }); }
          return stop(out.state === 'started'
            ? `source run ${continued.run} stopped on a usage limit and continues as run ${out.successor}; finish it with hb run --wait ${out.successor} --as ${actor}, then run hb deliver ${id} --as ${actor} again`
            : `source run ${continued.run} stopped on a usage limit and was not continued: ${out.reason}; nothing was started`, state, { runs: [continued.run, ...(out.successor ? [out.successor] : [])], nextAction: out.successor ? `hb run --wait ${out.successor} --as ${actor}` : `hb run --handoff ${continued.run} --as ${actor}` });
        }
        building();
        if (staleHistory) saySource(`hb: ${staleHistory}; continuing source run ${continued.run}`);
        try {
          const launched = await continueRun(project, { mode: 'resume', runId: continued.run, actor });
          if (launched?.error) return stop(launched.error, state, { nextAction: `hb run --check ${continued.run} --as ${actor}` });
        } catch (e) {
          if (e.signIn) return signInFirst(e.message, e.signIn, state);
          return stop(`source run ${continued.run} cannot continue: ${e.message}`, state, { nextAction: `hb run --check ${continued.run} --as ${actor}` });
        }
        source = await resumeRun(continued.run, 'source run');
        state = read();
        const ended = sourceStop() ?? resumedFindings(source);
        if (ended) return ended;
        if (source.verdict === 'passed' && ['pushed', 'unchanged'].includes(source.recorded?.delivery?.outcome) && state.status.stage === 'VERIFY') {
          if (!auto(state) && !buildOnly) return { outcome: 'admission-required', task: id, source, status: state.status,
            nextAction: `Assess current capacity, then continue with hb deliver ${id} --as ${actor} --admission "<instruction and current capacity decision>"` };
        } else return stop(`continued source run ${continued.run} ${goingOn(source) ? `is still ${source.status ?? 'running'}` : `did not reach VERIFY${source.message ? `: ${source.message}` : ''}${failure(source)}`}; inspect its existing evidence before retrying`, state,
          { source, nextAction: `hb run --${goingOn(source) ? 'wait' : 'check'} ${continued.run} --as ${actor}` });
      }
    }
    // A claimed REVIEW task with no independent review has one safe next step: review the committed batch through the
    // workflow. Existing recovery evidence keeps precedence; with none, the build below starts as for an IMPLEMENTING task (DH-1547).
    // A task whose only VERIFY gap is repair evidence for accepted findings takes the same path: the build repairs them (DH-1705),
    // also when the claim itself moved the branch to a head no review covers and nothing was built since (DH-3115).
    // So does a task whose only VERIFY gap is a head no review covers, as a hornbook-conflict repair leaves it (DH-1706).
    if (state.status.stage === 'REVIEW') {
      // The derived VERIFY reason names the missing batch review; any other REVIEW reason keeps its own refusal.
      const verifyReasons = state.status.gates?.find((g) => g.into === 'VERIFY')?.reasons ?? [];
      const lacksBatchReview = verifyReasons.some((r) => r.startsWith('no review covering the batch'));
      const headUncovered = verifyReasons.length > 0 && verifyReasons.every((r) => /^task branch head \S+ is not covered by a review or recheck$/.test(r));
      if (!lacksBatchReview && !headUncovered && !repairDue(state.status)) return stop('task needs a different action before delivery', state);
      let attempt;
      try {
        const unfinished = integrationRefusal(openIntegrations());
        if (unfinished) return unfinished;
        attempt = sourceAttempt(true);
      } catch (e) {
        return stop(`cannot establish the review recovery for ${id}: ${e.message}; inspect ${stateRel(project, 'runs.jsonl')}, ${stateRel(project, 'integration')}/ and hb ui before another run`, state);
      }
      const refused = attemptRefusal(attempt);
      if (refused) return refused;
      if (attempt?.startOver) return startOver(attempt.startOver);
      if (attempt) {
        building();
        const before = { stage: state.status.stage, version: state.show.version };
        source = await resumeSource(attempt.run);
        state = read();
        const ended = sourceStop() ?? resumedFindings(source);
        if (ended) return ended;
        if (!goingOn(source) && state.status.stage === before.stage && state.show.version === before.version)
          return startOver(`resumed source run ${source.run} changed nothing${source.message ? ` (${source.message})` : ''}${failure(source)}`);
        if (goingOn(source)) return stop(`source run ${source.run} is still ${source.status ?? 'running'}; finish it with hb run --wait ${source.run} --as ${actor}, then run hb deliver ${id} --as ${actor} again`, state, { source });
        if (source.verdict === 'passed' && ['pushed', 'unchanged'].includes(source.recorded?.delivery?.outcome)) {
          if (!((auto(state) || buildOnly) && state.status.stage === 'VERIFY')) return stop(`source run ${source.run} is recorded; run hb deliver ${id} --as ${actor} again to continue`, state, { source });
        } else return stop(`resumed source run ${source.run} did not produce a reviewed task ready for integration${source.message ? ` (${source.message})` : ''}${failure(source)}; read its evidence, fix the cause, then run hb deliver ${id} again`, state, { source });
      }
    }
    // A REVIEW stage left here has no source attempt: a resumed one has reached VERIFY or stopped above.
    if (!['IMPLEMENTING', 'REVIEW', 'VERIFY', 'ACCEPTANCE'].includes(state.status.stage)) return stop('task needs a different action before delivery', state);
    // An integration journal belongs to the batch the reviewed head came from; until it is finished or refused for good,
    // no source run starts beside it.
    const early = state.status.stage === 'IMPLEMENTING' ? openIntegrations() : [];
    const unfinished = integrationRefusal(early);
    if (unfinished) return unfinished;
    if (['IMPLEMENTING', 'REVIEW'].includes(state.status.stage)) {
      const attempt = state.status.stage === 'REVIEW' ? null : sourceAttempt();
      const refused = attemptRefusal(attempt);
      if (refused) return refused;
      if (attempt?.startOver) return startOver(attempt.startOver);
      if (attempt) {
        building();
        source = await resumeSource(attempt.run);
      } else {
        const refused = launchRefusal('hornbook-task', state);
        if (refused) return refused;
        const rows = await launchRows('hornbook-task');
        if (rows.stop) return rows.stop;
        const denied = admit('hornbook-task', state, rows.inventory);
        if (denied) return denied;
        source = await launch(project, 'hornbook-task', '', launchOptions(rows));
      }
      state = read();
      const ended = sourceStop();
      if (ended) return ended;
      if (source.verdict === 'passed' && ['pushed', 'unchanged'].includes(source.recorded?.delivery?.outcome) && state.status.open?.code?.length) return stop(`findings need coordinator adjudication; the weighing starts at the start of the next call: ${weighNext()}`, state, { source, nextAction: weighNext() });
      if (source.verdict !== 'passed' || !['pushed', 'unchanged'].includes(source.recorded?.delivery?.outcome) || state.status.stage !== 'VERIFY') {
        const over = state.status.fastLane?.selected && !goingOn(source) && source.verdict !== 'passed' && laneEnded(source);
        // Only the gate's check stop, which it names in a problem line, can have a cause outside the change (DH-2739).
        const red = over && isFastLaneStop({ problems: source.problems }, source.verdict);
        const cause = red ? buildCheckSays(source.artifacts) : over ? '' : failure(source);
        const why = goingOn(source)
          ? `source run ${source.run} is still ${source.status ?? 'running'}; finish it with hb run --wait ${source.run} --as ${actor}`
          : attempt
            ? `resumed source run ${source.run} did not produce a reviewed task ready for integration${source.message ? ` (${source.message})` : ''}${cause}${red ? '' : `; read its evidence, fix the cause, then run hb deliver ${id} again`}`
            : `source run did not produce a reviewed task ready for integration${cause}`;
        const recovery = over
          ? `; use hb task fast-lane ${id} --full --as <coordinator-or-po>, then hb deliver ${id} --as ${actor} for repair, independent re-review and fresh checks` : '';
        // A resume checks the same commit again, so it helps only against a fault of the computer; a fault the project had
        // before needs a new start from the repaired branch (DH-2875).
        const main = state.show.liveIntegration || state.show.meta?.integration || 'main';
        const repeat = red
          ? `; when this computer caused it, fix that and run hb run --resume ${source.run} --as ${actor} instead: it runs the checks again and does not build again`
            + `; when the project had the fault before this change, repair it on ${main}, then run hb task refresh ${id} --drift --as ${actor} and hb run hornbook-task --task ${id} --as ${actor} instead: that builds anew on the repaired ${main}` : '';
        return stop(why + recovery + repeat, state, { source });
      }
    }
    if (state.status.condition === 'PAUSED') return stop('task is paused', state, { source });
    if (state.status.claim?.actor?.id !== actor || !(taskRole(state.show, 'coordinator', actor) || taskRole(state.show, 'po', actor))) return stop('claim or integration authority changed', state, { source });
    if ((state.status.open?.task?.length ?? 0) || (state.status.open?.code?.length ?? 0)) return stop(`material findings need coordinator adjudication; the weighing starts at the start of the next call: ${weighNext()}`, state, { source, nextAction: weighNext() });
    // An accepted finding of a dropped lane candidate is owed repair evidence the VERIFY gate does not see; integrating
    // now would land the reviewed head without it, so name the repair run and launch nothing (DH-883).
    if (state.status.stage === 'VERIFY' && state.status.open?.owed?.length) {
      const command = `hb run hornbook-task --task ${id} --as ${actor}`;
      return stop(`accepted findings need independent repair evidence: ${state.status.open.owed.map((e) => `${e.receipt}#${e.finding}`).join(', ')}; repair them and get an independent review with ${command}; if the repair is not code, run hb run hornbook-adjudicate --task ${id} --subject code --as ${actor}`, state, { source, nextAction: command });
    }
    if (state.status.stage === 'VERIFY' && state.status.fastLane && !state.status.fastLane.eligible) {
      const reason = state.status.fastLane.reason ?? 'diff attestation missing or stale';
      // A support-cap overage is attested with a reason, as a missing attestation is attested (DH-1534).
      const over = state.status.fastLane.attestable === true;
      if (over || reason === 'diff attestation missing or stale') return { outcome: 'attestation-required', task: id, source, status: state.status, reason,
        nextAction: `Inspect the diff and follow the attestation instructions from hb task fast-lane-diff ${id}${over ? ', passing the overage with --reason "<why>"' : ''}; then run hb deliver ${id} --as ${actor} again. If ineligible or uncertain, use hb task fast-lane ${id} --full --as <coordinator-or-po>, then hb deliver ${id} --as ${actor} for the full route.` };
      return stop(`${reason}; use hb task fast-lane ${id} --full --as <coordinator-or-po>, then hb deliver ${id} --as ${actor} for the full route`, state, { source });
    }
    // Said before the landing starts, so a tryout can run beside it; an unfinished landing is past that.
    const hint = openIntegrations().length ? null : tryoutHint(project, { status: state.status, show: { id, ...state.show }, journal: () => journal(project), ref: (branch) => runRoute(project).ref(branch), actor });
    if (hint) saySource(hint);
    // Built: after the findings, owed-repair and attestation stops, before the integration's admission. A task already at
    // ACCEPTANCE is integrated, so a batch never takes it.
    if (buildOnly) return state.status.stage === 'VERIFY' ? { outcome: 'built', task: id, source, status: state.status }
      : stop(`${id} is already integrated (${state.status.stage}); a batch lands only tasks at VERIFY`, state, { source });
    if (source && !auto(state)) {
      let activeRuns;
      try { activeRuns = currentActive(); } catch (e) { return stop(e.message, state, { source }); }
      return { outcome: 'admission-required', task: id, source, status: state.status, activeRuns, ...left(),
        nextAction: `Assess the current active runs, applicable instruction and capacity yourself, then continue with hb deliver ${id} --as ${actor} --admission "<instruction and current capacity decision>". Use existing authority; ask the owner only if authority is missing.` };
    }
    // Admission auto: the integration follows the build in this call, under the project-wide lock taken again; a held lock
    // launches nothing, and the rerun finds the task at VERIFY.
    const held = await relock();
    if (held) return { ...held, source };
    let integration = null;
    if (state.status.stage !== 'ACCEPTANCE') {
    const landing = acquireDeliveryLock(landingLock, id, actor, lockBody, { current, readProcess: readLockProcess, beforeTakeover });
    if (landing.blocked) return { ...landing.blocked, source };
    if (landing.tookOver) tookOver(landing.tookOver);
    const open = openIntegrations();
    if (open.length > 1) return stop(`more than one unfinished integration for ${id}: ${open.map(({ j }) => j.run ?? j.launch).join(', ')}; read each journal under ${stateRel(project, 'integration')}/ and finish one with hb run --check <run-id> --as ${actor}${unbound(open)}`, state, { source });
    let j = open[0]?.j;
    if (j && !j.run) {
      let recovered;
      try {
        recovered = recover(project, j.launch, actor, (limit) => runs(project, ['workflow', 'runs', '--limit', String(limit)]));
      } catch (e) {
        // Too young to be judged: a recovery now is refused for the same reason, so waiting is the one next step (DH-2852).
        if (e.retryAt) return stop(`cannot bind the launch of ${id}: ${e.message}`, state, { source, nextAction: `after ${e.retryAt}, run hb deliver ${id} --as ${actor} again` });
        return stop(`cannot bind the launch of ${id}: ${e.message}; inspect ${stateRel(project, `integration/${j.launch}.json`)}, then run ${recoverCommand(j)}`, state, { source });
      }
      // A launch closed as never started leaves nothing to resume: the task lands as any new landing does.
      if (!recovered.run) saySource(`hb: ${recovered.message}; starting a fresh landing of ${id}`);
      j = recovered.run && { ...j, run: recovered.run };
    }
    if (j) {
      building();
      integration = await resumeRun(j.run, 'integration');
      state = read();
      if (integration.code === 'target-moved') {
        // DH-2875: the branch moved under this landing, as a repair moves it, so the attempt is over and the task lands as
        // any new landing does. Once: a branch that moves again ends the call.
        saySource(`hb: ${j.integration ?? 'the integration branch'} moved since landing ${j.run} started, so that landing is over; starting a fresh landing of ${id}`);
        const taken = await relock();
        if (taken) return { ...taken, source };
        state = read();
        j = null;
      } else if (integration.verdict !== 'passed' || integration.recorded?.status !== 'ACCEPTANCE' || state.status.stage !== 'ACCEPTANCE') {
        const why = goingOn(integration)
          ? `integration ${j.run} is still ${integration.status ?? 'running'}; finish it with hb run --wait ${j.run} --as ${actor}`
          : `integration ${j.run} did not reach acceptance${integration.message ? `: ${integration.message}` : ''}; read its journal and evidence under ${stateRel(project, 'integration')}/ and use the recovery it names`;
        return stop(why, state, { source, integration });
      }
    }
    if (!j) {
      const active = live('hornbook-integrate', (m) => m.split(' ')[0] === id);
      if (active.length) return stop(`integration run ${active.map((r) => r.id).join(', ')} is running without a readable journal; finish it with hb run --check <run-id> --as ${actor} before another launch`, state, { source });
      const denied = admit('hornbook-integrate', state);
      if (denied) return { ...denied, source };
      integration = await launch(project, 'hornbook-integrate', '', { task: id, actor, onNamed: building });
      state = read();
      if (integration.verdict !== 'passed' || integration.recorded?.status !== 'ACCEPTANCE' || state.status.stage !== 'ACCEPTANCE') return stop('host integration did not reach acceptance', state, { source, integration });
    }

    }

    // DH-1348: the test files the criteria name and one command each; the build ran the quick and changed tiers and the lane
    // the whole suite, so acceptance runs only these files.
    const acceptanceChecks = (criteria, release, integrated) => {
      const argv = release ? singleTestOf(project, release) : null;
      return {
        ...acceptanceFiles(project, { criteria, singleTest: argv, integrated }),
        // DH-1408: each criterion's allowed command, run now on the integrated head; a result changes no stage.
        results: (() => {
          try { return packetResults(project, { criteria, release, integrated, singleTest: argv, runner: acceptanceRunner }); } catch (e) { return [{ criterion: null, command: null, status: 'not run', reason: `the packet run failed: ${e.message}`, exitCode: null, timedOut: false, output: '' }]; }
        })(),
      };
    };
    // DH-1406: criteria and Definition of Done lines marked after-landing: are checks only a person can do after the merge;
    // the packet lists them as open checks, not blockers.
    const openChecks = (...sections) => sections.flatMap((s) => (Array.isArray(s) ? s.map((c) => c?.text ?? '') : String(s ?? '').split('\n')))
      .map((t) => t.trim()).filter((t) => markedCheck(t) !== null);
    // The concrete packet the acting owner or delegate assesses. It names the evidence a bound decision must match.
    const packet = () => {
      const h = history();
      const globals = history('*');
      const show = state.show;
      const rows = h.history;
      // The packet names the verify the ledger itself counts: a receipt the derivation ignored is not evidence.
      const ignored = new Set((state.status.ignored ?? []).map((r) => r.receipt));
      const verifies = rows.filter((r) => r.type === 'verify' && !ignored.has(r.receipt)).map((r) => receipt(h.ledger, r));
      const verify = verifies.filter((v) => v.integrated === integration?.recorded?.candidate && (!integration?.run || v.run === integration.run)).at(-1) ?? verifies.at(-1) ?? null;
      if (!verify) throw new Error(`${id} is at ACCEPTANCE but its verify receipt cannot be read; run hb task status ${id} before deciding`);
      const reviewed = rows.filter((r) => (r.type === 'review' || r.type === 'recheck') && !ignored.has(r.receipt)).map((r) => receipt(h.ledger, r))
        .filter((r) => r.type === 'review' || r.subject === 'code');
      const reviews = reviewed.map((r) => ({ receipt: r.receipt, type: r.type, actor: r.actor?.id ?? null, at: r.at ?? null, base: r.base ?? null, head: r.head ?? null, findings: (r.findings ?? []).map((f) => ({ severity: f.severity ?? null, text: f.text ?? null })) }));
      const delegations = [...rows, ...globals.history].filter((r) => r.type === 'delegation' && !ignored.has(r.receipt)).map((r) => receipt(h.ledger, r));
      // The owner in force (hb task show's owner: the field, else the owner default); an empty field is no owner.
      const owner = show.owner || show.meta.owner || null;
      const delegation = delegations.filter((d) => d.role === 'owner' && d.delegate === actor && (d.scope === '*' || d.scope === id) && d.actor?.kind === 'human' && d.actor?.id === owner).at(-1) ?? null;
      const canDecide = !!owner && (show.roles ? taskRole(show, 'owner', actor) : actor === owner || !!delegation);
      const authorityReceipt = show.roles?.owner?.via?.[actor] ?? delegation?.receipt ?? null;
      const version = show.version;
      const command = `hb task accept ${id} --expect-version ${version} --expect-verify ${verify.receipt} --expect-integrated ${verify.integrated} --channel "<your decision>" --as ${actor}`;
      const release = (() => { try { return readActive(project).release ?? null; } catch { return null; } })();
      // DH-1541: the test files can take minutes, so they run without the project-wide lock (launches and activations go
      // on); the task's own lock stays held until the call ends.
      building();
      const checks = acceptanceChecks(show.sections?.acceptance, release, verify.integrated);
      return {
        task: { id, title: show.meta.title ?? null, version, stage: state.status.stage, owner },
        release,
        reviewedHead: verify.reviewedHead ?? null,
        integration: { branch: verify.integration ?? null, integrated: verify.integrated ?? null, range: verify.range ?? null },
        verify: { receipt: verify.receipt, run: verify.run ?? null, checks: (verify.checks ?? []).map((c) => ({ name: c.name ?? null, exitCode: c.exitCode ?? null })) },
        reviews,
        reviewAnswers: reviewAnswers(show.sections?.acceptance, reviewed),
        findings: { task: state.status.open?.task ?? [], code: state.status.open?.code ?? [] },
        criteria: show.sections?.acceptance ?? '',
        acceptanceChecks: checks,
        openChecks: openChecks(show.sections?.acceptance, show.sections?.dod),
        interpretations: (() => {
          const review = rows.filter((r) => (r.type === 'review' || r.type === 'recheck') && !ignored.has(r.receipt)).map((r) => receipt(h.ledger, r)).filter((r) => (r.type === 'review' || r.subject === 'code') && r.head === verify.reviewedHead).at(-1);
          const source = rows.filter((r) => r.type === 'run' && !ignored.has(r.receipt)).map((r) => receipt(h.ledger, r)).find((r) => r.run === review?.run);
          return source?.interpretations ?? [];
        })(),
        authority: { owner, delegate: authorityReceipt, canDecide },
        limitations: [
          `the decision binds task version ${version} and verify receipt ${verify.receipt} at ${verify.integrated ?? 'the integrated head'}; a later verify or task version needs a new decision`,
          ...(canDecide ? [] : [`${actor} is not the owner (${owner ?? 'unset'}) or a current owner delegate, so the decision stays with the owner`]),
        ],
        command: canDecide ? command : null,
        nextAction: canDecide
          ? `Read the packet, assess the integrated result yourself (run only the test files in packet.acceptanceChecks, never the whole suite), then record your own bound decision with: ${command}`
          : `${actor} cannot decide ${id}; the owner (${owner ?? 'unset'}) or a delegate it recorded must assess the packet and record the decision.`,
      };
    };
    const result = packet();
    return { outcome: 'acceptance-required', task: id, source, integration, status: state.status, taskDetails: state.show, packet: result, nextAction: result.nextAction };
  } finally {
    release(lock);
    release(landingLock);
    release(taskLock);
  }
}

// hb deliver --batch (DH-1409): builds each task to VERIFY one after another, then lands the built ones through one lane
// (prep, check, land), so the whole suite runs once for the batch. A task whose build stops is left out and named with
// its own next step. A recheck owed, a task prep left out, a failed check or a refused lane command stops the batch at
// that step: the lane stays and the result names the lane command to run next. It starts no recheck and never touches a
// lane it did not start.
export async function deliverBatch(project, ids, actor, {
  deliverOne = deliver, lane = { status: laneStatus, prep: lanePrep, check: laneCheck, land: laneLand }, ...opts
} = {}) {
  if (!Array.isArray(ids) || ids.length < 2) throw new Error('hb deliver --batch needs two or more task ids');
  const blocked = (reason, nextAction, extra) => ({ outcome: 'blocked', reason, nextAction, ...extra });
  let open;
  try { open = await lane.status(project); } catch (e) { return blocked(`the lane cannot be read: ${e.message}; nothing was built`, 'hb lane status'); }
  if (open?.lane) return blocked(`lane ${open.lane} (${(open.steps ?? []).map((s) => s.task).join(' ') || 'no task'}) already exists and a batch never extends or lands a lane it did not start; nothing was built`, 'hb lane status', { lane: open.lane });
  const built = [], left = [];
  for (const id of ids) {
    let r;
    try { r = await deliverOne(project, id, actor, { ...opts, buildOnly: true }); }
    catch (e) { r = { outcome: 'blocked', reason: e.message, nextAction: `hb deliver ${id} --as ${actor}` }; }
    if (r?.outcome === 'built') built.push(id);
    else left.push({ task: id, outcome: r?.outcome ?? null, reason: r?.reason ?? r?.outcome ?? 'no result', nextAction: r?.nextAction ?? null });
  }
  if (!built.length) return blocked('no task reached VERIFY; nothing was landed', 'hb deliver <task> --as <actor> for each left task, after its own next step', { built, left });
  // After a lane step stops, its next step as hb lane status words it.
  const next = async () => { try { return (await lane.status(project))?.next ?? 'hb lane status'; } catch { return 'hb lane status'; } };
  const step = async (name, fn) => {
    try { return { r: await fn() }; } catch (e) { return { stop: blocked(`hb lane ${name} of ${built.join(' ')} was refused: ${e.message}`, await next(), { built, left }) }; }
  };
  const prep = await step('prep', () => lane.prep(project, built));
  if (prep.stop) return prep.stop;
  const at = { lane: prep.r.lane, built, left };
  const missing = prep.r.missing ?? [];
  if (missing.length) return blocked(`lane ${at.lane} left out ${missing.join(' ')}: ${(prep.r.lines ?? []).filter((l) => missing.some((t) => l.startsWith(`${t}: `))).join('; ') || 'hb lane prep gave no reason'}; nothing was checked or landed`,
    (prep.r.steps ?? []).length || (prep.r.contained ?? []).length ? `hb lane status; to land the joined tasks, hb lane check, then hb lane land --as ${actor}` : await next(), at);
  const owed = (prep.r.steps ?? []).filter((s) => s.samePatch === false).map((s) => s.task);
  if (owed.length) return blocked(`lane ${at.lane}: the merge of ${owed.join(' ')} differs from the reviewed patch and needs an independent recheck; nothing was checked or landed`,
    `hb lane recheck --as ${actor} beside hb lane check, then hb lane land --as ${actor}`, at);
  const check = await step('check', () => lane.check(project));
  if (check.stop) return { ...check.stop, ...at };
  if (check.r?.ok !== true) return blocked(`the checks of lane ${at.lane} failed; nothing was landed`, await next(), { ...at, lines: check.r?.lines ?? [] });
  const land = await step('land', () => lane.land(project, { actor }));
  if (land.stop) return { ...land.stop, ...at };
  if (land.r?.ok !== true) return blocked(`hb lane land of lane ${at.lane} was refused`, await next(), { ...at, lines: land.r?.lines ?? [] });
  return { outcome: 'landed', lane: at.lane, landed: land.r.tasks ?? built, left, lines: land.r.lines ?? [] };
}
