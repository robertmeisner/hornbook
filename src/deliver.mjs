import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { commonDir } from '../components/backlog/lib/cache.mjs';
import { git as routeGit } from '../components/backlog/lib/ledger.mjs';
import { checkProposal } from '../components/backlog/lib/adjudicate.mjs';
import { stoppedContinuation } from '../components/backlog/lib/continuation.mjs';
import { ACTIVE, archonJson, checkOperatorStop, checkRun, deliveryLines, isOperatorStop, journalLines, operatorStops, RECOVERY_MODES, runArtifactsOf, runRoute, runWorkflow, runsReader, settledRunLine, STATUS_READ_MS, taskScript, waitRun, writeDeliveryLine } from './archon.mjs';
import { leftovers } from './clean.mjs';
import { recoverRun } from './detach.mjs';
import { ON_BRANCH } from './limits.mjs';
import { journals, recoverLaunch, REFUSALS } from './integrate.mjs';
import { readActive, shellArg } from './project.mjs';
import { processStart } from './retrospect.mjs';
import { git, readJson } from './util.mjs';
import { showState, stateRel, currentWorkflow } from './names.mjs';

// How long a launch that holds the project-wide lock until Archon names its run waits for the name (DH-938): five minutes,
// about nine times the 34 s window seen in a real log. Not a setting; resumed runs and integration launches pass none.
const NAMING_MS = 300000;
const ENDED = ['completed', 'failed', 'cancelled'];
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

// The version a groom run loaded, from its artifacts' task.json; null when it cannot be read.
const groomVersion = (artifacts) => {
  try { return JSON.parse(fs.readFileSync(path.join(artifacts, 'task.json'), 'utf8')).version ?? null; } catch { return null; }
};
// How many child drafts the last round of a groom run left under rounds/<last>/split/; none when they cannot be read.
const splitDrafts = (artifacts) => {
  try {
    const rounds = fs.readdirSync(path.join(artifacts, 'rounds')).filter((n) => /^[1-9]\d*$/.test(n)).map(Number).sort((a, b) => a - b);
    return rounds.length ? fs.readdirSync(path.join(artifacts, 'rounds', String(rounds.at(-1)), 'split')).filter((f) => /^[1-9]\d*\.md$/.test(f)).length : 0;
  } catch { return 0; }
};

// True only when this process cannot check the holder. A valid pid is live on success or EPERM and gone on ESRCH;
// any other answer stays a refusal, so an unknown holder is never removed.
const liveness = (pid) => {
  try { process.kill(pid, 0); return 'live'; } catch (e) {
    if (e.code === 'ESRCH') return 'dead';
    return e.code === 'EPERM' ? 'live' : 'unknown';
  }
};

const linuxIdentity = (value) => typeof value === 'string' && /^linux:[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}:(?:0|[1-9]\d*)$/.test(value);
const pidNamespace = (value) => typeof value === 'string' && /^pid:\[[1-9]\d*\]$/.test(value);
// Start ticks are counted in the reader's time namespace, so they only compare within one. A kernel without time
// namespaces has no boot-time offset to compare and records `none`.
const timeNamespace = (value) => typeof value === 'string' && /^(?:time:\[[1-9]\d*\]|none)$/.test(value);
// Version 2 holds the time namespace in its proof. The builds 0.12.162 to 0.12.168 accept only version 1, so they refuse
// these records; a version 1 record is never proof here, whoever wrote it.
const LOCK_IDENTITY_VERSION = 2;
const bootOf = (identity) => identity.split(':')[1];
// Namespace inode labels can be reused after a reboot; the boot and every namespace must match.
const sameNamespace = (a, b) => a.pidNamespace === b.pidNamespace && a.timeNamespace === b.timeNamespace && bootOf(a.identity) === bootOf(b.identity);
const ownLink = (name) => { try { return fs.readlinkSync(`/proc/self/ns/${name}`); } catch (e) { return name === 'time' && e.code === 'ENOENT' ? 'none' : null; } };
// A /proc mounted from an outer PID namespace lists this process once per namespace and numbers every other process in that
// outer namespace, so a PID from this namespace could name another process. Exactly this process's own PID proves /proc is
// this namespace's own view, even when an outer namespace gives it the same number.
const ownView = () => {
  try {
    const ids = fs.readFileSync('/proc/self/status', 'utf8').match(/^NStgid:[ \t]*(.*)$/m)?.[1].trim().split(/\s+/);
    return ids?.length === 1 && ids[0] === String(process.pid);
  } catch { return false; }
};
const lockProcess = (pid) => {
  const info = { platform: process.platform, state: liveness(pid) };
  if (process.platform !== 'linux') return info;
  const identity = processStart(pid);
  // Another process's own namespace links need ptrace access (another user, not dumpable), so they are never required:
  // once the record and this reader share boot and namespaces, this reader's /proc view of that PID is proof enough.
  if (pid !== process.pid) return { ...info, identity };
  if (!ownView()) return { ...info, identity: null, pidNamespace: null, timeNamespace: null };
  return { ...info, identity, pidNamespace: ownLink('pid'), timeNamespace: ownLink('time') };
};
const inspectLock = (lock, id, actor, why, marker = null) => ({
  outcome: 'blocked', task: id,
  reason: `${why}; preserve ${lock} and any takeover marker`,
  nextAction: `inspect ${marker ? `${marker} and ` : ''}${lock} and hb task status ${id} --json; preserve the lock and any takeover marker; ask the project coordinator to verify ownership and recovery before retrying hb deliver ${id} --as ${actor}`,
});

// A taker claims a marker and rechecks the exact bytes before renaming. Only proven replacement/absence reaches that
// existing path; partial new-format proof never falls back to the weaker legacy same-host ESRCH assumption.
function acquireDeliveryLock(lock, id, actor, body, { current, readProcess, beforeTakeover = null }) {
  const manual = (why) => inspectLock(lock, id, actor, why);
  let pending = null;
  for (let attempt = 0; attempt < 6; attempt++) {
    try { fs.writeFileSync(lock, body, { flag: 'wx' }); return { tookOver: pending }; } catch (e) { if (e.code !== 'EEXIST') throw e; }
    pending = null;
    let raw;
    try { raw = fs.readFileSync(lock, 'utf8'); } catch (e) {
      if (e.code === 'ENOENT') continue;
      return { blocked: manual(`the delivery lock ${lock} is unreadable`) };
    }
    if (/^\s*pid\s+\d+\s*$/.test(raw)) return { blocked: manual(`the delivery lock ${lock} records no host name (the older format), so this process cannot check its holder`) };
    let held;
    try { held = JSON.parse(raw); } catch { return { blocked: manual(`the delivery lock ${lock} is unreadable`) }; }
    if (held?.host !== os.hostname()) return { blocked: manual(held?.host
      ? `the delivery lock ${lock} belongs to host ${held.host} (process ${held.pid ?? 'unknown'}, task ${held.task ?? 'unknown'}), which this process cannot check`
      : `the delivery lock ${lock} records no host name (the older format), so this process cannot check its holder`) };
    if (!Number.isInteger(held.pid) || held.pid <= 0) return { blocked: manual(`the delivery lock ${lock} records no readable process id`) };
    const legacy = !['identityVersion', 'identity', 'pidNamespace', 'timeNamespace'].some((key) => Object.hasOwn(held, key));
    if (!legacy && (current.platform !== 'linux' || held.identityVersion !== LOCK_IDENTITY_VERSION || !linuxIdentity(held.identity) || !pidNamespace(held.pidNamespace) || !timeNamespace(held.timeNamespace))) return { blocked: manual(`the delivery lock ${lock} has missing or invalid Linux identity, PID namespace or time namespace proof`) };
    if (!legacy && !sameNamespace(held, current)) return { blocked: manual(`the delivery lock ${lock} was written in another boot, PID namespace or time namespace (a reboot, WSL shutdown, container restart, another container or a process started with its own time namespace), which this process cannot check`) };
    let live;
    try { live = readProcess(held.pid); } catch { live = null; }
    if (!live || !['live', 'dead'].includes(live.state)) return { blocked: manual(`cannot determine whether delivery process ${held.pid} on ${held.host} still exists`) };
    if (live.state === 'live') {
      if (!legacy && (live.platform !== 'linux' || !linuxIdentity(live.identity) || bootOf(live.identity) !== bootOf(current.identity))) return { blocked: manual(`cannot verify the Linux identity of delivery process ${held.pid}`) };
      const status = `hb task status ${/^[A-Za-z][A-Za-z0-9]*-\d+(?:\.\d+)*$/.test(held.task ?? '') ? held.task : id} --json`;
      const reason = `delivery lock held by process ${held.pid} on ${held.host} for task ${held.task ?? 'unknown'}; inspect it with ${status}`;
      if (legacy) return { blocked: manual(reason) };
      // A matching identity is the delivery itself, still running: wait for it rather than escalate.
      if (live.identity === held.identity) return { blocked: { outcome: 'blocked', task: id, reason, nextAction: `wait for that delivery to finish, or inspect it with ${status}; then run hb deliver ${id} --as ${actor} again` } };
    }
    // The holder is gone, but another delivery may finish its own takeover before this process renames it. The claim lets
    // only one taker rename this holder, and the re-read below guards the bytes that are actually renamed.
    beforeTakeover?.();
    const claim = `${lock}.${held.pid}.takeover`;
    try { fs.writeFileSync(claim, JSON.stringify({ pid: process.pid, task: id }), { flag: 'wx' }); } catch (e) {
      if (e.code !== 'EEXIST') return { blocked: manual(`a takeover claim for the stale delivery lock ${lock} could not be created (${e.code ?? e.message})`) };
      let claimant = null;
      try { claimant = JSON.parse(fs.readFileSync(claim, 'utf8')); } catch { /* an unreadable claim is named by its path */ }
      return { blocked: inspectLock(lock, id, actor, `another delivery${claimant?.pid ? ` (process ${claimant.pid})` : ''} is taking over the stale delivery lock ${lock} for task ${held.task ?? 'unknown'}; wait for it to finish`, claim) };
    }
    try {
      let now = null;
      try { now = fs.readFileSync(lock, 'utf8'); } catch (e) {
        if (e.code !== 'ENOENT') return { blocked: manual(`the delivery lock ${lock} is unreadable`) };
      }
      if (now !== raw) continue;
      const stale = `${lock}.${process.pid}.stale`;
      try { fs.renameSync(lock, stale); } catch (e) {
        if (e.code === 'ENOENT') continue;
        return { blocked: manual(`the stale delivery lock ${lock} from process ${held.pid} could not be taken over (${e.code ?? e.message})`) };
      }
      try { fs.rmSync(stale, { force: true }); } catch { /* a leftover stale file blocks nothing */ }
      pending = held;
    } finally {
      try { fs.rmSync(claim, { force: true }); } catch { /* a leftover claim blocks only later takeovers, which say so */ }
    }
  }
  return { blocked: manual(`the delivery lock ${lock} kept changing while it was being acquired`) };
}

// One task through the real workflows: groom a task nobody holds until it needs the PO's approval, claim a READY task nobody holds,
// implement and review, integrate and verify, then either resume a known attempt of this delivery or start the next one. It never
// repeats an unrecorded attempt, guesses an identity, approves READY or decides acceptance.
export async function deliver(project, id, actor, {
  task = taskScript, runs = runsReader, launch = runWorkflow, readJournals = journals,
  resume = waitRun, recover = recoverLaunch, readReceipt = receiptAt, deliveryRuns = deliveryLines, journal = journalLines, active = readActive,
  continuation = stoppedContinuation, continueRun = recoverRun,
  admission, digest, confirm = checkRun, recordAdmission = writeDeliveryLine, sayAdmission = (entry) => console.error(`hb: admission ${JSON.stringify(entry)}`),
  // The task script's ledger fetch must see the old tip to audit rewrites. A private workflow route fetches from its
  // verified remote into its own tracking refs (DH-1075).
  refreshRefs = (p) => {
    const route = runRoute(p);
    if (!route.key) return git(p, 'fetch', '-q', 'origin', '+refs/heads/*:refs/remotes/origin/*', '^refs/heads/hb/backlog');
    const r = route.run(routeGit, p, ['fetch', '-q'], [`+refs/heads/*:${route.ref('*')}`, '^refs/heads/hb/backlog']);
    return { ok: r.ok, stderr: r.err };
  },
  sayLock = (line) => console.error(line), saySource = (line) => console.error(line),
  now = () => new Date().toISOString(), beforeTakeover = null, countLeftovers = leftovers, readLockProcess = lockProcess,
  // A host launch proof is written before Archon names its run, and the binding lands in runs.jsonl seconds later
  // (DH-1020); run evidence waits this window out. Not settings; the tests pass a zero or one-poll window.
  bindingMs = NAMING_MS, bindingPollMs = 2000, pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
} = {}) {
  if (!id || !/^[a-z]+:\S+$/.test(actor ?? '')) throw new Error('deliver needs a task id and --as <host>:<name>');
  const common = commonDir(project);
  if (!common) throw new Error('cannot identify the project Git common directory; nothing launched');
  const lock = path.join(common, 'hb', 'delivery.lock');
  fs.mkdirSync(path.dirname(lock), { recursive: true });
  let current;
  try { current = readLockProcess(process.pid); } catch { current = null; }
  if (!current || typeof current.platform !== 'string' || current.state !== 'live' || current.platform === 'linux' && (!linuxIdentity(current.identity) || !pidNamespace(current.pidNamespace) || !timeNamespace(current.timeNamespace))) return inspectLock(lock, id, actor, 'this delivery cannot establish its own process identity and namespaces');
  const lockBody = JSON.stringify({ host: os.hostname(), pid: process.pid, started: new Date(Date.now() - process.uptime() * 1000).toISOString(), task: id,
    ...(current.platform === 'linux' ? { identityVersion: LOCK_IDENTITY_VERSION, identity: current.identity, pidNamespace: current.pidNamespace, timeNamespace: current.timeNamespace } : {}) });
  // Release only the lock this process wrote; a lock another delivery installed meanwhile is left alone.
  const release = (file) => {
    try {
      if (fs.readFileSync(file, 'utf8') === lockBody) fs.unlinkSync(file);
    } catch (e) {
      if (e.code !== 'ENOENT') throw e;
    }
  };
  // Two locks (DH-693). The task's own lock is held for the whole delivery, so one task is never delivered twice at
  // once. The project-wide lock is held only for the steps that cannot run side by side (reading the state, admission,
  // integration into the shared target) and, for a new build, until Archon has named its run; it is released while the
  // build runs in its own worktree.
  const taskLock = path.join(common, 'hb', `delivery-${id.replace(/[^\w.-]/g, '_')}.lock`);
  const own = acquireDeliveryLock(taskLock, id, actor, lockBody, { current, readProcess: readLockProcess });
  if (own.blocked) return own.blocked;
  // Said here and without a "continuing delivery" claim: the project lock below may still refuse.
  if (own.tookOver) sayLock(`hb: took over the delivery lock of task ${id} from process ${own.tookOver.pid} on host ${own.tookOver.host} for task ${own.tookOver.task ?? 'unknown'} (started ${own.tookOver.started ?? 'unknown'})`);
  let acquired = null;
  // The task's lock is given back whenever the project-wide lock is not taken, also when taking it throws.
  try { acquired = acquireDeliveryLock(lock, id, actor, lockBody, { current, readProcess: readLockProcess, beforeTakeover }); } finally { if (!acquired || acquired.blocked) release(taskLock); }
  if (acquired.blocked) return acquired.blocked;
  const tookOver = (prior) => sayLock(`hb: took over the delivery lock from process ${prior.pid} on host ${prior.host} for task ${prior.task ?? 'unknown'} (started ${prior.started ?? 'unknown'}); continuing delivery`);
  // A build runs without the project-wide lock, which a new build's launch gives back when Archon names its run (onNamed).
  // Under admission auto the call goes on from the build into the integration, so relock() takes the lock again for it
  // (and for the admission before it); otherwise the call ends by asking for an admission.
  let unlocked = false;
  const building = () => { unlocked = true; release(lock); };
  const relock = () => {
    if (!unlocked) return null;
    const again = acquireDeliveryLock(lock, id, actor, lockBody, { current, readProcess: readLockProcess, beforeTakeover });
    if (again.blocked) return again.blocked;
    unlocked = false;
    if (again.tookOver) tookOver(again.tookOver);
    return null;
  };
  if (acquired.tookOver) tookOver(acquired.tookOver);
  try {
    const read = (opts) => {
      const show = task(project, ['show', id, '--json'], opts);
      const status = task(project, ['status', id, '--json'], opts);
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
    const listing = () => {
      for (let limit = 1000; limit <= 100000; limit *= 10) {
        const res = runs(project, ['workflow', 'runs', '--limit', String(limit)]);
        if (!Array.isArray(res?.runs) || res.scopeFallback === true || !Number.isInteger(res.total) || res.total < res.runs.length)
          throw new Error('cannot establish complete Archon run inventory; nothing launched');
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
        return { run: runId, verdict: 'unavailable', message: `${what} ${runId} cannot be resumed: ${e.message}` };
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
    let sourceInventory;
    const inspectOperatorStops = async () => {
      const inspect = async (run) => {
        const result = await checkOperatorStop(project, run, actor, { read: runs, task: id });
        if (result?.operatorStopResolution === 'abandoned') abandoned.add(run);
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
        if (!exactBuild(row) || (row.metadata ? !isOperatorStop(row) : row.status !== 'failed')) continue;
        if (counts.get(row.id) !== 1 || checked.has(row.id)) continue;
        const held = await inspect(row.id);
        if (held) return held;
      }
      return null;
    };
    let evidence;
    const readSourceEvidence = (proofs) => {
      const all = sourceInventory ?? listing();
      const matching = all.filter((row) => !abandoned.has(row.id) && exactBuild(row));
      const others = new Set(all.filter((r) => currentWorkflow(r.workflow_name) !== 'hornbook-task').map((r) => r.id));
      const h = history();
      const proven = new Set(proofs.map((r) => r.run));
      const receipts = h.history.filter((r) => r.type === 'run').map((r) => receipt(h.ledger, r)).filter((r) => !others.has(r.run) && !abandoned.has(r.run));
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
      let proofs = readProofs().filter((r) => !abandoned.has(r.run));
      if (!evidence && !proofs.some((r) => !r.run)) {
        evidence = readSourceEvidence(proofs);
        // An intent or binding can land during the Archon lookup or between continuation and recovery.
        proofs = readProofs().filter((r) => !abandoned.has(r.run));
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
      const candidates = [...new Set(proofs.filter((r) => !recorded.has(r.run)).map((r) => r.run))];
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
    const integrationRefusal = (open) => (open.length
      ? stop(`unfinished integration: ${open.map(({ j }) => j.run ?? j.launch).join(', ')}; inspect its journal and use the existing recovery commands`, state)
      : null);
    const continuationRefusal = ({ reason, run, nextAction }) => stop(reason, state, { nextAction, runs: run ? [run] : [] });
    const startOverCommand = `hb run hornbook-task --task ${id} --as ${actor}`;
    const startOver = (what) => stop(`${what}; delivery does not resume or repeat it. Start over with ${startOverCommand}: ${ON_BRANCH}`, state, { nextAction: startOverCommand });
    const resumeSource = (run) => {
      if (staleHistory) saySource(`hb: ${staleHistory}; waiting for source run ${run}`);
      return resumeRun(run, 'source run');
    };

    const currentActive = () => {
      const inventory = listing();
      if (inventory.some((r) => typeof r?.id !== 'string' || !r.id || ![...ACTIVE, 'paused', 'completed', 'failed', 'cancelled'].includes(r.status) || typeof r.workflow_name !== 'string' || !r.workflow_name))
        throw new Error('cannot establish the current active-run inventory; inspect Archon before admission');
      return inventory.filter((r) => [...ACTIVE, 'paused'].includes(r.status))
        .map((r) => ({ id: r.id, workflow: r.workflow_name, status: r.status }));
    };
    // The worktrees and run branches that ended runs left behind, shown before a new run is admitted: a project may
    // limit them, and hb clean removes what is safe. A count that cannot be read is left out and blocks nothing.
    const left = () => { try { const n = countLeftovers(project); return n && { leftovers: n }; } catch { return null; } };
    // The effective ledger setting, carried by status --json with the limit it compares against.
    const auto = (state) => !state.status.admissionError && state.status.admission === 'auto';
    // One typed admission covers one launch: the first new launch of the call. The integration that follows a build
    // under auto is admitted by the count, never by the build's typed text.
    let typed = typeof admission === 'string' ? admission.trim() : '';
    const admit = (workflow, state) => {
      let activeRuns;
      try { activeRuns = currentActive(); } catch (e) { return stop(e.message, state); }
      let basis = typed;
      let limit = '';
      if (!basis && auto(state)) {
        const max = state.status.parallelMax;
        if (Number.isInteger(max) && activeRuns.length < max) basis = `automatic (admission auto): active runs ${activeRuns.length}, fewer than parallel.max ${max}`;
        else limit = `; admission auto does not admit it: ${activeRuns.length} runs are active and parallel.max is ${max ?? 'unreadable'}`;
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
    const freshness = (res, subject) => {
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
      if (selection?.id !== id || selection.subject !== subject || selection.ledger !== state.show.ledger || selection.taskVersion !== state.show.version || !Array.isArray(selection.findings) || !selection.findings.length)
        throw new Error('the current adjudication selection is unreadable or changed while reading it');
      const h = history(id, opts);
      if (h.ledger !== state.show.ledger) throw new Error('the ledger changed while reading adjudications');
      const confirmed = h.history.filter((row) => row.type === 'adjudication').some((row) => receipt(h.ledger, row).run === res.run);
      const p = checkProposal(res.proposal.bytes, { run: res.run, task: id, subject, taskVersion: state.show.version, selection: selection.findings });
      return { eligible: true, matches: !confirmed && p.problems.length === 0 };
    };
    const weigh = async (subject) => {
      const message = `${id} ${subject}`;
      let mine;
      try {
        mine = listing().filter((r) => currentWorkflow(r.workflow_name) === 'hornbook-adjudicate' && String(r.user_message ?? '').trim() === message)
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
          const denied = admit('hornbook-adjudicate', state);
          if (denied) return denied;
          res = await launch(project, 'hornbook-adjudicate', '', { task: id, actor, subject, onNamed: building, namingMs: NAMING_MS });
        }
      }
      state = read();
      const p = proposalOf(res);
      if (!p) {
        if (res?.verdict === 'no-work') return stop(res.message, state);
        const run = res?.run ?? '(not named)';
        return stop(`weighing run ${run} ${res?.verdict === 'passed' ? 'left no readable proposal' : `did not pass (${res?.verdict ?? 'no verdict'})`}${res?.problems?.length ? `: ${res.problems.join('; ')}` : res?.message ? `: ${res.message}` : ''}; read it, fix the cause, then run hb deliver ${id} --as ${actor} again`,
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
    const notReady = (st) => st.status.gates?.find((g) => g.into === 'READY')?.reasons ?? [];
    const onlyApproval = (st) => notReady(st).length === 1 && notReady(st)[0] === 'no PO approval for the current version';
    // This task's groom runs, newest first, with the verdict and artifacts of the ones hb recorded (a retirement counts as recorded).
    const groomRuns = () => {
      const done = new Map();
      for (const row of journal(project)) { const settled = settledRunLine(row); if (settled) done.set(row.run, { verdict: settled.verdict, artifacts: row.artifacts ?? null }); }
      return listing().filter((r) => currentWorkflow(r.workflow_name) === 'hornbook-groom' && String(r.user_message ?? '').trim().split(/\s/, 1)[0] === id)
        .sort((a, b) => (Date.parse(b.started_at) || 0) - (Date.parse(a.started_at) || 0)).map((r) => ({ id: r.id, status: r.status, ...done.get(r.id) }));
    };
    // The recorded groom run that produced the current version: its draft receipt names that version.
    const producedBy = () => {
      const h = history();
      return h.history.filter((r) => r.type === 'draft').map((r) => receipt(h.ledger, r)).filter((r) => r.taskVersion === state.show.version).at(-1)?.run ?? null;
    };
    const splitStop = (run, artifacts) => (splitDrafts(artifacts) > 0
      ? stop(`groom run ${run} split ${id} into child drafts that are not tasks yet; create them from the run's drafts, then groom each child`, state, { run, nextAction: `hb task split ${id} --run ${run} --as ${actor}` })
      : null);
    // What PO approval needs from the person: the text that would be approved and the command that approves it. Delivery
    // approves nothing and records no goal fit; under goalFit required the coordinator's goal-fit command comes first.
    const approval = () => {
      const { sections = {}, meta = {}, roles } = state.show;
      const as = (role) => roles?.[role]?.holder || meta[role] || `<${role}>`;
      const command = `hb task ready ${id} --channel "<your words and where>" --as ${as('po')}`;
      const fit = state.status.goalFit === 'required' && state.status.goalFitRecorded !== true ? `hb task goal-fit ${id} yes|partly|no "<reason>" --as ${as('coordinator')}` : null;
      return { outcome: 'approval-required', task: id, version: state.show.version, status: state.status,
        sections: { description: sections.description ?? '', scope: sections.scope ?? '', excluded: sections.excluded ?? '', acceptance: sections.acceptance ?? '' },
        command, ...(fit && { goalFitCommand: fit }),
        nextAction: `${fit ? `The coordinator records the goal fit first, because hb task ready refuses without it: ${fit}. Then ` : ''}Read the sections of version ${state.show.version.slice(0, 12)}; if you approve exactly them, the product owner records the approval with: ${command}` };
    };
    const afterGroom = (res) => {
      state = read();
      const run = res?.run;
      const check = run ? `hb run --check ${run} --as ${actor}` : `hb task status ${id} --json`;
      const blocked = (why) => stop(`groom run ${run ?? '(not named)'} ${why}`, state, { ...(run && { run }), nextAction: check });
      if (res?.verdict !== 'passed') return blocked(`${res?.verdict === 'running' ? 'is still running' : `did not pass (${res?.verdict ?? 'no verdict'})`}${res?.problems?.length ? `: ${res.problems.join('; ')}` : res?.message ? `: ${res.message}` : ''}; read it with ${check}; delivery starts no second groom for this version of ${id}`);
      if (res.outcome === 'limit-reached') return blocked(`left ${id} unsettled: it reached its round limit${res.limit ? ` of ${res.limit} rounds` : ''}; read it with ${check}`);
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
      let made;
      try { made = producedBy(); } catch (e) { return stop(`cannot read the draft receipts of ${id}: ${e.message}; nothing launched`, state); }
      const by = made && rows.find((r) => r.id === made);
      if (onlyApproval(state)) return (by && splitStop(made, by.artifacts)) || approval();
      // The version came from a recorded groom: the groom cannot say more, so the READY gate's own reasons stop the call.
      if (made) return stop(`${id} is not READY: ${notReady(state).join('; ') || 'the gate names no reason'} (its current version came from groom run ${made})`, state, { run: made });
      // A recorded groom that failed or was blocked on this very version: another groom would repeat it.
      const failed = rows.find((r) => r.verdict && !['passed', 'retired'].includes(r.verdict) && groomVersion(r.artifacts) === state.show.version);
      if (failed) return stop(`groom run ${failed.id} of this version of ${id} was recorded ${failed.verdict}; delivery starts no second groom for an unchanged version: read the run with hb run --check ${failed.id} --as ${actor}, then edit the task or start the groom by hand`, state, { run: failed.id, nextAction: `hb run --check ${failed.id} --as ${actor}` });
      // The pump grooms REFINING tasks in its own cycle, and may have started this one after the rows above were read. A
      // groom it started is adopted here, immediately before this call would fire, never launched beside it (DH-1020):
      // two grooms of one version make the second one's record-batch refuse.
      let adopted;
      try { adopted = await inFlight(groomRuns()); } catch (e) { return stop(`cannot read the groom runs of ${id}: ${e.message}; nothing launched`, state); }
      if (adopted) return adopted;
      const proposal = state.status.fastLaneProposal;
      if (proposal?.eligible) {
        if (proposal.auto === true) {
          try {
            task(project, ['fast-lane', id, '--attest', 'signs', '--as', actor]);
            state = read();
          } catch (e) { return stop(e.message, state); }
          return onlyApproval(state) ? approval() : stop(`${id} is not READY: ${notReady(state).join('; ') || 'the gate names no reason'}`, state);
        }
        const taskArg = shellArg(id), as = shellArg(actor);
        return { outcome: 'fast-lane-proposed', task: id, version: state.show.version, status: state.status, reasons: proposal.reasons, command: proposal.command,
          nextAction: `Inspect each criterion, then confirm with ${proposal.command}. To decline, run hb task fast-lane ${taskArg} --full --as ${as}, then hb deliver ${taskArg} --as ${as}.` };
      }
      const denied = admit('hornbook-groom', state);
      if (denied) return denied;
      // The lock stays held through the launch until Archon names the run, so another delivery's count sees it.
      return afterGroom(await launch(project, 'hornbook-groom', '', { task: id, actor, onNamed: building, namingMs: NAMING_MS }));
    };

    let state = read();
    // The source run of this call, once it reached VERIFY: under admission auto the call goes on into the integration.
    let source = null;
    if (state.status.condition === 'PAUSED') return stop('task is paused', state);
    if (state.status.children?.length) return stop('parent task: deliver its children separately', state);
    // An unclaimed READY task is claimed here by its coordinator or PO, through the claim command with all its own checks, and
    // the call goes on with the new claim. The claim is no launch: the build below is the call's one launch under one admission.
    // A refused claim launches nothing and gives the claim's own text; any other actor keeps the refusal below.
    if (state.status.stage === 'READY' && !state.status.claim && actor !== 'pool:agents' && (taskRole(state.show, 'coordinator', actor) || taskRole(state.show, 'po', actor))) {
      try { task(project, ['claim', id, '--as', actor]); } catch (e) { return stop(`cannot claim ${id} for ${actor}: ${e.message}`, state); }
      state = read();
    }
    // An unclaimed IDEA or REFINING task is the coordinator's or PO's to groom here; every other task is held by its claimant.
    const unready = ['IDEA', 'REFINING'].includes(state.status.stage) && !state.status.claim && actor !== 'pool:agents' && (taskRole(state.show, 'coordinator', actor) || taskRole(state.show, 'po', actor));
    let rows = [];
    if (unready) {
      try { rows = groomRuns(); } catch (e) { return stop(`cannot read the groom runs of ${id}: ${e.message}; nothing launched`, state); }
      const waited = await inFlight(rows);
      if (waited) return waited;
    } else {
      if (state.status.claim?.actor?.id !== actor) return stop('actor does not hold the task claim', state);
      if (actor === 'pool:agents' || !(taskRole(state.show, 'coordinator', actor) || taskRole(state.show, 'po', actor))) return stop('actor is not the task coordinator or PO', state);
      if (['IMPLEMENTING', 'REVIEW', 'VERIFY'].includes(state.status.stage)) {
        await settleBindings();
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
    if (unready) return refine(rows);
    if (state.status.stage === 'DONE') return { outcome: 'complete', task: id, reason: `task ${id} is already complete`, status: state.status };
    if (['IMPLEMENTING', 'REVIEW'].includes(state.status.stage)) {
      const continued = continuation(project, { id, version: state.show.version, claim: state.status.claim, decisions: state.show.interpretations ?? [],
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
        building();
        if (staleHistory) saySource(`hb: ${staleHistory}; continuing source run ${continued.run}`);
        try {
          const launched = await continueRun(project, { mode: 'resume', runId: continued.run, actor });
          if (launched?.error) return stop(launched.error, state, { nextAction: `hb run --check ${continued.run} --as ${actor}` });
        } catch (e) {
          return stop(`source run ${continued.run} cannot continue: ${e.message}`, state, { nextAction: `hb run --check ${continued.run} --as ${actor}` });
        }
        source = await resumeRun(continued.run, 'source run');
        state = read();
        if (source.operatorStop) return operatorRefusal(source);
        const findings = resumedFindings(source);
        if (findings) return findings;
        if (source.verdict === 'passed' && ['pushed', 'unchanged'].includes(source.recorded?.delivery?.outcome) && state.status.stage === 'VERIFY') {
          if (!auto(state)) return { outcome: 'admission-required', task: id, source, status: state.status,
            nextAction: `Assess current capacity, then continue with hb deliver ${id} --as ${actor} --admission "<instruction and current capacity decision>"` };
        } else return stop(`continued source run ${continued.run} ${source.verdict === 'running' ? `is still ${source.status}` : `did not reach VERIFY${source.message ? `: ${source.message}` : ''}`}; inspect its existing evidence before retrying`, state,
          { source, nextAction: `hb run --${source.verdict === 'running' ? 'wait' : 'check'} ${continued.run} --as ${actor}` });
      }
    }
    // A claimed REVIEW task with no independent review has one safe next step: review the committed batch through the
    // workflow. Existing recovery evidence keeps precedence, and delivery itself launches nothing.
    if (state.status.stage === 'REVIEW') {
      // The derived VERIFY reason names the missing batch review; any other REVIEW reason keeps its own refusal.
      const lacksBatchReview = (state.status.gates?.find((g) => g.into === 'VERIFY')?.reasons ?? [])
        .some((r) => r.startsWith('no review covering the batch'));
      if (!lacksBatchReview) return stop('task needs a different action before delivery', state);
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
        if (source.operatorStop) return operatorRefusal(source);
        const findings = resumedFindings(source);
        if (findings) return findings;
        if (source.verdict !== 'running' && state.status.stage === before.stage && state.show.version === before.version)
          return startOver(`resumed source run ${source.run} changed nothing${source.message ? ` (${source.message})` : ''}`);
        if (source.verdict === 'running') return stop(`source run ${source.run} is still ${source.status}; finish it with hb run --wait ${source.run} --as ${actor}, then run hb deliver ${id} --as ${actor} again`, state, { source });
        if (source.verdict === 'passed' && ['pushed', 'unchanged'].includes(source.recorded?.delivery?.outcome)) {
          if (!(auto(state) && state.status.stage === 'VERIFY')) return stop(`source run ${source.run} is recorded; run hb deliver ${id} --as ${actor} again to continue`, state, { source });
        } else return stop(`resumed source run ${source.run} did not produce a reviewed task ready for integration${source.message ? ` (${source.message})` : ''}; read its evidence, fix the cause, then run hb deliver ${id} again`, state, { source });
      }
      if (!attempt) return stop(`the batch from ${state.status.batchBaseline ?? 'its baseline'} has no independent review; run ${startOverCommand} to review the committed work through the workflow`, state, { nextAction: startOverCommand });
    }
    if (!['IMPLEMENTING', 'VERIFY', 'ACCEPTANCE'].includes(state.status.stage)) return stop('task needs a different action before delivery', state);
    // An integration journal belongs to the batch the reviewed head came from; until it is finished or refused for good,
    // no source run starts beside it.
    const early = state.status.stage === 'IMPLEMENTING' ? openIntegrations() : [];
    const unfinished = integrationRefusal(early);
    if (unfinished) return unfinished;
    if (state.status.stage === 'IMPLEMENTING') {
      const attempt = sourceAttempt();
      const refused = attemptRefusal(attempt);
      if (refused) return refused;
      if (attempt?.startOver) return startOver(attempt.startOver);
      if (attempt) {
        building();
        source = await resumeSource(attempt.run);
      } else {
        const denied = admit('hornbook-task', state);
        if (denied) return denied;
        // The lock stays held through the launch until Archon names the run, so another delivery's count sees it.
        source = await launch(project, 'hornbook-task', '', { task: id, actor, onNamed: building, namingMs: NAMING_MS });
      }
      state = read();
      if (source.operatorStop) return operatorRefusal(source);
      if (source.verdict === 'passed' && ['pushed', 'unchanged'].includes(source.recorded?.delivery?.outcome) && state.status.open?.code?.length) return stop(`findings need coordinator adjudication; the weighing starts at the start of the next call: ${weighNext()}`, state, { source, nextAction: weighNext() });
      if (source.verdict !== 'passed' || !['pushed', 'unchanged'].includes(source.recorded?.delivery?.outcome) || state.status.stage !== 'VERIFY') {
        const why = source.verdict === 'running'
          ? `source run ${source.run} is still ${source.status}; finish it with hb run --wait ${source.run} --as ${actor}`
          : attempt
            ? `resumed source run ${source.run} did not produce a reviewed task ready for integration${source.message ? ` (${source.message})` : ''}; read its evidence, fix the cause, then run hb deliver ${id} again`
            : 'source run did not produce a reviewed task ready for integration';
        const recovery = state.status.fastLane?.selected && source.verdict !== 'running' && source.verdict !== 'passed'
          ? `; use hb task fast-lane ${id} --full --as <coordinator-or-po>, then hb deliver ${id} --as ${actor} for repair, independent re-review and fresh checks` : '';
        return stop(why + recovery, state, { source });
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
      if (reason === 'diff attestation missing or stale') return { outcome: 'attestation-required', task: id, source, status: state.status, reason,
        nextAction: `Inspect the diff and follow the attestation instructions from hb task fast-lane-diff ${id}; then run hb deliver ${id} --as ${actor} again. If ineligible or uncertain, use hb task fast-lane ${id} --full --as <coordinator-or-po>, then hb deliver ${id} --as ${actor} for the full route.` };
      return stop(`${reason}; use hb task fast-lane ${id} --full --as <coordinator-or-po>, then hb deliver ${id} --as ${actor} for the full route`, state, { source });
    }
    if (source && !auto(state)) {
      let activeRuns;
      try { activeRuns = currentActive(); } catch (e) { return stop(e.message, state, { source }); }
      return { outcome: 'admission-required', task: id, source, status: state.status, activeRuns, ...left(),
        nextAction: `Assess the current active runs, applicable instruction and capacity yourself, then continue with hb deliver ${id} --as ${actor} --admission "<instruction and current capacity decision>". Use existing authority; ask the owner only if authority is missing.` };
    }
    // Admission auto: the integration follows the build in this call, under the project-wide lock taken again; a held lock
    // launches nothing, and the rerun finds the task at VERIFY.
    const held = relock();
    if (held) return { ...held, source };
    let integration = null;
    if (state.status.stage !== 'ACCEPTANCE') {
    const open = openIntegrations();
    if (open.length > 1) return stop(`more than one unfinished integration for ${id}: ${open.map(({ j }) => j.run ?? j.launch).join(', ')}; read each journal under ${stateRel(project, 'integration')}/ and finish one with hb run --check <run-id> --as ${actor}`, state, { source });
    if (open.length === 1) {
      let { j } = open[0];
      if (!j.run) {
        let recovered;
        try {
          recovered = recover(project, j.launch, actor, () => ({ runs: listing() }));
        } catch (e) {
          return stop(`cannot bind the launch of ${id}: ${e.message}; inspect ${stateRel(project, `integration/${j.launch}.json`)}, then run hb run --recover-launch ${j.launch} --as ${actor}`, state, { source });
        }
        j = { ...j, run: recovered.run };
      }
      integration = await resumeRun(j.run, 'integration');
      state = read();
      if (integration.verdict !== 'passed' || integration.recorded?.status !== 'ACCEPTANCE' || state.status.stage !== 'ACCEPTANCE') {
        const why = integration.verdict === 'running'
          ? `integration ${j.run} is still ${integration.status}; finish it with hb run --wait ${j.run} --as ${actor}`
          : `integration ${j.run} did not reach acceptance${integration.message ? `: ${integration.message}` : ''}; read its journal and evidence under ${stateRel(project, 'integration')}/ and use the recovery it names`;
        return stop(why, state, { source, integration });
      }
    } else {
      const active = live('hornbook-integrate', (m) => m.split(' ')[0] === id);
      if (active.length) return stop(`integration run ${active.map((r) => r.id).join(', ')} is running without a readable journal; finish it with hb run --check <run-id> --as ${actor} before another launch`, state, { source });
      const denied = admit('hornbook-integrate', state);
      if (denied) return { ...denied, source };
      integration = await launch(project, 'hornbook-integrate', '', { task: id, actor });
      state = read();
      if (integration.verdict !== 'passed' || integration.recorded?.status !== 'ACCEPTANCE' || state.status.stage !== 'ACCEPTANCE') return stop('host integration did not reach acceptance', state, { source, integration });
    }

    }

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
      const reviews = rows.filter((r) => (r.type === 'review' || r.type === 'recheck') && !ignored.has(r.receipt)).map((r) => receipt(h.ledger, r))
        .filter((r) => r.type === 'review' || r.subject === 'code')
        .map((r) => ({ receipt: r.receipt, type: r.type, actor: r.actor?.id ?? null, at: r.at ?? null, base: r.base ?? null, head: r.head ?? null, findings: (r.findings ?? []).map((f) => ({ severity: f.severity ?? null, text: f.text ?? null })) }));
      const delegations = [...rows, ...globals.history].filter((r) => r.type === 'delegation' && !ignored.has(r.receipt)).map((r) => receipt(h.ledger, r));
      // The owner in force (hb task show's owner: the field, else the owner default); an empty field is no owner.
      const owner = show.owner || show.meta.owner || null;
      const delegation = delegations.filter((d) => d.role === 'owner' && d.delegate === actor && (d.scope === '*' || d.scope === id) && d.actor?.kind === 'human' && d.actor?.id === owner).at(-1) ?? null;
      const canDecide = !!owner && (show.roles ? taskRole(show, 'owner', actor) : actor === owner || !!delegation);
      const authorityReceipt = show.roles?.owner?.via?.[actor] ?? delegation?.receipt ?? null;
      const version = show.version;
      const command = `hb task accept ${id} --expect-version ${version} --expect-verify ${verify.receipt} --expect-integrated ${verify.integrated} --channel "<your decision>" --as ${actor}`;
      return {
        task: { id, title: show.meta.title ?? null, version, stage: state.status.stage, owner },
        release: (() => { try { return readActive(project).release ?? null; } catch { return null; } })(),
        reviewedHead: verify.reviewedHead ?? null,
        integration: { branch: verify.integration ?? null, integrated: verify.integrated ?? null, range: verify.range ?? null },
        verify: { receipt: verify.receipt, run: verify.run ?? null, checks: (verify.checks ?? []).map((c) => ({ name: c.name ?? null, exitCode: c.exitCode ?? null })) },
        reviews,
        findings: { task: state.status.open?.task ?? [], code: state.status.open?.code ?? [] },
        criteria: show.sections?.acceptance ?? '',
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
          ? `Read the packet, assess the integrated result yourself, then record your own bound decision with: ${command}`
          : `${actor} cannot decide ${id}; the owner (${owner ?? 'unset'}) or a delegate it recorded must assess the packet and record the decision.`,
      };
    };
    const result = packet();
    return { outcome: 'acceptance-required', task: id, source, integration, status: state.status, taskDetails: state.show, packet: result, nextAction: result.nextAction };
  } finally {
    release(lock);
    release(taskLock);
  }
}
