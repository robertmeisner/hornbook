import { operatorCli, toolVersion } from './archon-cli.mjs';
import { acquireExclusive, reserveStart } from './launch-reservations.mjs';
import { builderRoot, compareVersions, startEnv } from './identity.mjs';
import { spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { commonDir } from '../components/backlog/lib/cache.mjs';
import { laterProgram } from '../components/backlog/lib/process-tree.mjs';
import { currentWorkflow } from './names.mjs';
import { processStart, windowsCreation, windowsStart } from './retrospect.mjs';
import { ownerKnownSince } from './run-owner-note.mjs';
import { sha256, writeJsonAtomic } from './util.mjs';

export const ACTIVE = ['running', 'pending', 'queued'];
export const RUN_ID = /(?:logs[\\/]|hb archon run )([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:\.jsonl|\r?\n)/;

// Only ESRCH proves absence. EPERM indicates a live process on Unix, but leaves ownership uncertain on Windows.
const liveness = (pid, platform) => {
  try { process.kill(pid, 0); return 'live'; } catch (e) {
    if (e.code === 'ESRCH') return 'dead';
    return e.code === 'EPERM' && platform !== 'win32' ? 'live' : 'unknown';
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
const macIdentity = value => typeof value === 'string' && /^darwin:[1-9]\d*$/.test(value);
const readPs = (command, args) => spawnSync(command, args, {
  encoding: 'utf8', timeout: 30_000, env: { ...process.env, LC_ALL: 'C', TZ: 'UTC' }, windowsHide: true,
});
// A supervisor log has no exact Windows identity to compare. Its reader asks laterProgram
// for the cached start time after checking liveness. Locks still take the full identity path.
export const supervisorProcess = (pid, options = {}) => {
  const platform = options.platform ?? process.platform;
  if (platform !== 'win32' || !Number.isSafeInteger(pid) || pid <= 0) return lockProcess(pid, options);
  return { platform, state: liveness(pid, platform) };
};

export const lockProcess = (pid, { platform = process.platform, ps = readPs, details = false, ...options } = {}) => {
  if (!Number.isSafeInteger(pid) || pid <= 0) return { platform, state: 'unknown' };
  const info = { platform, state: liveness(pid, platform) };
  if (platform !== 'linux') {
    if (info.state !== 'live') return info;
    if (platform === 'win32') {
      const identity = windowsStart(pid, options);
      if (identity) return { ...info, identity };
      // The holder may have exited between the first PID check and the creation-time lookup.
      return { platform, state: liveness(pid, platform) === 'dead' ? 'dead' : 'unknown' };
    }
    const result = ps('ps', ['-p', String(pid), '-o', 'state=', '-o', 'lstart=']);
    const row = result.status === 0 && result.stdout.trim().match(/^([A-Z])\S*\s+([A-Z][a-z]{2} [A-Z][a-z]{2} +\d{1,2} \d\d:\d\d:\d\d \d{4})$/);
    if (!row) return { platform, state: liveness(pid) === 'dead' ? 'dead' : 'unknown' };
    if (row[1] === 'Z') return { platform, state: 'dead' };
    const startedAt = Date.parse(row[2] + ' UTC');
    if (!Number.isFinite(startedAt)) return { platform, state: 'unknown' };
    return { ...info, startedAt, identity: platform === 'darwin' ? `darwin:${startedAt}` : row[2] };
  }
  const identity = processStart(pid);
  if (details && info.state === 'live') {
    try {
      const stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
      const fields = stat.slice(stat.lastIndexOf(')') + 1).trim().split(/\s+/);
      info.status = fields[0];
      const boot = Number(fs.readFileSync('/proc/stat', 'utf8').match(/^btime (\d+)$/m)?.[1]);
      const ticks = Number(fields[19]);
      if (boot > 0 && Number.isSafeInteger(ticks)) info.startedAt = boot * 1000 + ticks * 10;
    } catch { /* missing details cannot prove a launch ended */ }
  }
  // Another process's own namespace links need ptrace access (another user, not dumpable), so they are never required:
  // once the record and this reader share boot and namespaces, this reader's /proc view of that PID is proof enough.
  if (pid !== process.pid) return { ...info, identity };
  if (!ownView()) return { ...info, identity: null, pidNamespace: null, timeNamespace: null };
  return { ...info, identity, pidNamespace: ownLink('pid'), timeNamespace: ownLink('time') };
};
const windowsProcess = (info, pid) => info.platform === 'win32' && pid <= 0x7fffffff
  && (!Object.hasOwn(info, 'pid') || info.pid === pid)
  && !Object.hasOwn(info, 'pidNamespace') && !Object.hasOwn(info, 'timeNamespace')
  && (!Object.hasOwn(info, 'identityVersion') || info.identityVersion === LOCK_IDENTITY_VERSION);
const windowsProof = (info, pid) => windowsProcess(info, pid) && windowsCreation(info.identity);

const inspectLock = (lock, id, actor, why, marker = null) => ({
  outcome: 'blocked', task: id,
  reason: `${why}; preserve ${lock} and any takeover marker`,
  nextAction: `inspect ${marker ? `${marker} and ` : ''}${lock} and hb task status ${id} --json; preserve the lock and any takeover marker; ask the project coordinator to verify ownership and recovery before retrying hb deliver ${id} --as ${actor}`,
});

// A taker claims a marker and rechecks the exact bytes before renaming. Only proven replacement/absence reaches that
// existing path; partial new-format proof never falls back to the weaker legacy same-host ESRCH assumption.
export function acquireDeliveryLock(lock, id, actor, body, { current, readProcess, beforeTakeover = null, probeBudget }) {
  const manual = (why) => inspectLock(lock, id, actor, why);
  const unreadable = () => path.basename(lock) === 'delivery.lock' ? {
    outcome: 'blocked', task: id,
    reason: `the shared delivery lock ${lock} is unreadable, so its holder is unknown (requested task ${id})`,
    nextAction: 'preserve the lock and any takeover marker. Ask the coordinator to check all sharing checkouts, hosts and containers and preview with hb recover delivery-lock --as <actor>. Only retry after resolution.',
  } : manual(`the delivery lock ${lock} is unreadable`);
  let pending = null;
  let releasedOwnerRefusal;
  for (let attempt = 0; attempt < 6; attempt++) {
    try {
      const temp = lock + '.' + randomUUID();
      fs.writeFileSync(temp, body, { flag: 'wx' });
      // A recovery scans for these temporary files after publishing its marker.
      try {
        if (fs.lstatSync(path.join(path.dirname(lock), 'delivery.lock.recovery'), { throwIfNoEntry: false }))
          return { blocked: manual('delivery lock recovery in progress') };
        fs.linkSync(temp, lock);
      } finally { fs.unlinkSync(temp); }
      return { tookOver: pending };
    } catch (e) { if (e.code !== 'EEXIST') throw e; }
    // A competing publisher won the retry. Do not probe or take over its record.
    if (releasedOwnerRefusal) return { blocked: releasedOwnerRefusal };
    pending = null;
    let raw;
    try { raw = fs.readFileSync(lock, 'utf8'); } catch (e) {
      if (e.code === 'ENOENT') continue;
      return { blocked: unreadable() };
    }
    if (/^\s*pid\s+\d+\s*$/.test(raw)) return { blocked: manual(`the delivery lock ${lock} records no host name (the older format), so this process cannot check its holder`) };
    let held;
    try { held = JSON.parse(raw); } catch { return { blocked: unreadable() }; }
    if (held?.host !== os.hostname()) return { blocked: manual(held?.host
      ? `the delivery lock ${lock} belongs to host ${held.host} (process ${held.pid ?? 'unknown'}, task ${held.task ?? 'unknown'}), which this process cannot check`
      : `the delivery lock ${lock} records no host name (the older format), so this process cannot check its holder`) };
    if (!Number.isInteger(held.pid) || held.pid <= 0) return { blocked: manual(`the delivery lock ${lock} records no readable process id`) };
    const legacy = !['platform', 'identityVersion', 'identity', 'pidNamespace', 'timeNamespace'].some((key) => Object.hasOwn(held, key));
    const win = current.platform === 'win32';
    if (win && (held.pid > 0x7fffffff || !legacy && (held.identityVersion !== LOCK_IDENTITY_VERSION || !windowsProof(held, held.pid))))
      return { blocked: manual('missing or invalid Windows process identity') };
    if (!win && Object.hasOwn(held, 'platform') && held.platform !== current.platform)
      return { blocked: manual('the delivery lock belongs to another platform') };
    const mac = current.platform === 'darwin' && held.identityVersion === LOCK_IDENTITY_VERSION && macIdentity(held.identity)
      && !Object.hasOwn(held, 'pidNamespace') && !Object.hasOwn(held, 'timeNamespace');
    if (!legacy && !mac && !win && (current.platform !== 'linux' || held.identityVersion !== LOCK_IDENTITY_VERSION || !linuxIdentity(held.identity) || !pidNamespace(held.pidNamespace) || !timeNamespace(held.timeNamespace))) return { blocked: manual(`the delivery lock ${lock} has missing or invalid Linux identity, PID namespace or time namespace proof`) };
    if (!legacy && !mac && !win && !sameNamespace(held, current)) return { blocked: manual(`the delivery lock ${lock} was written in another boot, PID namespace or time namespace (a reboot, WSL shutdown, container restart, another container or a process started with its own time namespace), which this process cannot check`) };
    let live;
    try { live = win && probeBudget ? readProcess(held.pid, { timeout: probeBudget() }) : readProcess(held.pid); } catch { live = null; }
    const unknown = !live || !['live', 'dead'].includes(live.state);
    if (unknown || (win && (!windowsProcess(live, held.pid)
      || (live.state === 'dead' ? Object.hasOwn(live, 'identity') : !windowsCreation(live.identity))
      || (held.pid === process.pid && live.identity !== current.identity)))) {
      const refusal = manual(unknown
        ? `cannot determine whether delivery process ${held.pid} on ${held.host} still exists`
        : `cannot verify the Windows identity of delivery process ${held.pid}`);
      if (!win) return { blocked: refusal };
      try {
        if (fs.lstatSync(lock, { throwIfNoEntry: false })) return { blocked: refusal };
      } catch { return { blocked: refusal }; }
      releasedOwnerRefusal = refusal;
      continue;
    }
    if (live.state === 'live') {
      if (mac && (live.platform !== 'darwin' || !macIdentity(live.identity))) return { blocked: manual(`cannot verify the macOS identity of delivery process ${held.pid}`) };
      if (!legacy && !mac && !win && (live.platform !== 'linux' || !linuxIdentity(live.identity) || bootOf(live.identity) !== bootOf(current.identity))) return { blocked: manual(`cannot verify the Linux identity of delivery process ${held.pid}`) };
      const status = `hb task status ${/^[A-Za-z][A-Za-z0-9]*-\d+(?:\.\d+)*$/.test(held.task ?? '') ? held.task : id} --json`;
      const run = knownAttemptRun(path.dirname(lock), held.task);
      const prefix = `delivery lock held by process ${held.pid} on ${held.host} for task ${held.task ?? 'unknown'}; `;
      const inspect = `inspect it with ${run ? checkRunLine(run, actor) : status}`;
      if (legacy) return { blocked: manual(prefix + inspect) };
      // The pump and hb run read the prefix up to the `;`; only a proven live launch is named as one (DH-1453).
      const reason = prefix + (live.identity === held.identity && held.kind === 'launch' ? `the holder is a launch of that task, not a delivery; ${inspect}` : inspect);
      // A matching identity is the delivery itself, still running: wait for it rather than escalate.
      // A launch of another task holds the lock only until Archon names its run (DH-938), so hb deliver may wait for it (DH-1419).
      const unchanged = win ? () => {
        try { return fs.readFileSync(lock, 'utf8') === raw; } catch { return false; }
      } : undefined;
      if (live.identity === held.identity && ['register', 'admission', 'activation'].includes(held.kind))
        return { busy: held.kind, unchanged, holder: held.task, blocked: { outcome: 'blocked', task: id, reason, nextAction: 'Retry after the holder finishes.' } };
      if (live.identity === held.identity && held.kind === 'launch' && held.task !== id) return { busy: 'launch', unchanged, project: held.project, log: held.log, blocked: { outcome: 'blocked', task: id, reason, nextAction: `a launch of task ${held.task ?? 'unknown'} is being admitted or named; wait for Archon to name its run, or inspect it with ${status}; then run hb deliver ${id} --as ${actor} again` } };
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
        if (e.code !== 'ENOENT') return { blocked: unreadable() };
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

export function lockRecord(lock, task, actor, readProcess = lockProcess, kind = null, project = null, log = null) {
  let current;
  try { current = readProcess(process.pid); } catch { current = null; }
  if (!current || typeof current.platform !== 'string' || current.state !== 'live' || current.platform === 'darwin' && !macIdentity(current.identity)
    || current.platform === 'win32' && !windowsProof(current, process.pid)
    || current.platform === 'linux' && (!linuxIdentity(current.identity) || !pidNamespace(current.pidNamespace) || !timeNamespace(current.timeNamespace)))
    return { blocked: inspectLock(lock, task, actor, 'this delivery cannot establish its own process identity and namespaces') };
  const body = JSON.stringify({ host: os.hostname(), pid: process.pid, started: new Date(Date.now() - process.uptime() * 1000).toISOString(), task, token: randomUUID(), ...(kind ? { kind } : {}), ...(project && { project, log }),
    ...(current.platform === 'win32' ? { platform: 'win32', identityVersion: LOCK_IDENTITY_VERSION, identity: current.identity } : {}),
    ...(current.platform === 'darwin' ? { identityVersion: LOCK_IDENTITY_VERSION, identity: current.identity } : {}),
    ...(current.platform === 'linux' ? { identityVersion: LOCK_IDENTITY_VERSION, identity: current.identity, pidNamespace: current.pidNamespace, timeNamespace: current.timeNamespace } : {}) });
  const release = (file) => {
    try {
      if (fs.readFileSync(file, 'utf8') === body) fs.unlinkSync(file);
    } catch (e) {
      if (e.code !== 'ENOENT') throw e;
    }
  };
  return { current, body, release };
}

const taskPattern = /^[A-Za-z][A-Za-z0-9]*-\d+$/;
export function taskIdInRun(message) {
  const words = String(message ?? '').trim().split(/\s+/);
  const id = words[0] === 'Backlog' && words[1] === 'task' ? words[2] : words[0];
  return taskPattern.test(id ?? '') ? id : null;
}

const taskWorkflow = (workflow) => ['hornbook-task', 'hornbook-groom'].includes(currentWorkflow(workflow));
export function launchTaskId(workflow, task, message) {
  if (!taskWorkflow(workflow)) return null;
  return task ?? (currentWorkflow(workflow) === 'hornbook-groom' ? taskIdInRun(message) : null);
}

export function repositoryOf(dir) {
  if (typeof dir !== 'string' || !path.isAbsolute(dir)) return null;
  const common = commonDir(dir);
  if (!common) return null;
  try {
    const real = fs.realpathSync(common);
    return process.platform === 'win32' ? real.toLowerCase() : real;
  } catch { return null; }
}

const active = (row) => [...ACTIVE, 'paused'].includes(row.status);
const ended = (row) => ['completed', 'failed', 'cancelled'].includes(row.status);
const checkRunLine = (run, actor) => `hb run --check ${run} --as ${actor ?? '<you>'}`;
export const deferredLaunch = (reason) => Object.assign(new Error(reason), { launchDeferred: true });

// Repeats acquire while another task's launch holds the lock, up to waitMs, and returns the last result.
export async function acquireWaiting(acquire, { waitMs, pollMs = 2000, pause, now = performance.now.bind(performance) }) {
  const began = now();
  let waited = 0;
  const remaining = () => Math.floor(waitMs - Math.max(waited, now() - began));
  let result = acquire(remaining);
  while (result.busy === 'launch') {
    const delay = Math.min(pollMs, remaining());
    if (delay <= 0) break;
    await pause(delay);
    waited += delay;
    // At expiry only the same reservation can retain its verified refusal without a fresh probe.
    if (remaining() <= 0 && result.unchanged?.()) break;
    result = acquire(remaining);
  }
  return result;
}

export function takeTaskLaunchLock(project, id, actor, kind = null, options) {
  const common = commonDir(project);
  if (!common) throw new Error('cannot identify the project Git common directory; nothing launched');
  const lock = path.join(common, 'hb', 'delivery.lock');
  fs.mkdirSync(path.dirname(lock), { recursive: true });
  const read = options?.remainingMs && process.platform === 'win32'
    ? pid => lockProcess(pid, { timeout: options.remainingMs() }) : lockProcess;
  const record = lockRecord(lock, id, actor, read, kind);
  if (record.blocked) throw deferredLaunch(record.blocked.reason);
  if (kind === 'launch') return reserveStart(project, path.dirname(lock), id, actor, record);
  const acquired = acquireExclusive(project, lock, id, actor, record, options);
  if (acquired.blocked) throw Object.assign(deferredLaunch(acquired.blocked.reason), acquired.busy ? { busy: acquired.busy } : {});
  return () => record.release(lock);
}

const syncPause = (ms) => { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); };

// Activation shares the project launch reservation with every task launch and quota handoff (DH-1173): it holds it from
// before its run scan through the switch of the active release and the cleanup of its pending state, so a launch that
// revalidated the active release never starts on a release that is being replaced. A folder with no Git common directory has
// no launch to exclude. A live launch of a task whose run is not named yet holds it only until Archon names that run (DH-938),
// so activation waits for it, polling about once a second for at most waitMs in all (DH-1800). Any other holder (another
// activation, a quota successor, a delivery, a lock it cannot check) and a launch held past waitMs refuse the activation
// before anything is written, with the phrase the pump's release retry matches (DH-1541).
export function takeActivationLock(project, actor = 'activation', { waitMs = 300000, pollMs = 1000, pause = syncPause, say = console.error, read } = {}) {
  if (!commonDir(project)) return () => {};
  let waited = 0;
  const began = performance.now();
  const remainingMs = () => Math.floor(waitMs - Math.max(waited, performance.now() - began));
  const waitForLaunch = message => {
    const remaining = remainingMs();
    if (remaining <= 0) return false;
    if (!waited) {
      const [, pid = 'unknown', task = 'unknown'] = /process (\d+) on .*? for task ([^;\s]+)/.exec(message) ?? [];
      say(`activation: waiting up to ${Math.round(waitMs / 1000)} s for the launch of task ${task} (process ${pid}) to be named`);
    }
    const delay = Math.min(pollMs, remaining);
    pause(delay);
    waited += delay;
    return true;
  };
  for (;;) {
    try { return takeTaskLaunchLock(project, 'activation', actor, 'activation', { waitForLaunch, read, remainingMs }); } catch (e) {
      if (!e.launchDeferred) throw e;
      if (e.busy !== 'launch' || !waitForLaunch(e.message)) throw new Error(`activation refused, nothing written: a task launch or another activation holds the project launch reservation (${e.message}); ${waited ? `waited ${Math.round(waited / 1000)} s; ` : ''}retry when it ends`);
    }
  }
}

// The run that makes a new engine know the project. Any first run does; the self-test fits every task and runs no model.
export const REGISTER_FIX = 'Archon does not list this project yet; any first run registers it, and the self-test uses no AI model: hb run hornbook-selftest --as <you>';

// The scoped read supplies attribution when the run's original checkout has gone. The all-projects read covers
// registrations made from linked worktrees with a different Archon project ID.
// An unregistered project gets a fallback run list; with a task id the refusal names the run that registers it (DH-1326).
// A merged list refused over an older home brings its own reason, which no first run would fix (DH-2584).
export const INVENTORY_REFUSAL = 'cannot establish complete Archon run inventory; nothing launched';
export const inventoryRefusal = (res, id) => res?.refused ? `${INVENTORY_REFUSAL}; ${res.refused}` : `${INVENTORY_REFUSAL}${res?.scopeFallback === true && id ? `; ${REGISTER_FIX}` : ''}`;

export function taskLaunchInventory(project, id, read, { scopedOnly = false } = {}) {
  const own = repositoryOf(path.resolve(project));
  if (!own) throw new Error('cannot verify repository identity for Archon run inventory; nothing launched');
  const list = (all) => {
    let res;
    // A failed or incomplete listing is read whole once more before the refusal: one slow read under load (DH-2205).
    for (let pass = 0; pass < 2; pass++) {
      for (let limit = 1000; limit <= 100000; limit *= 10) {
        res = undefined;
        try { res = read(project, ['workflow', 'runs', ...(all ? ['--all'] : []), '--limit', String(limit)]); } catch { /* refuse below */ }
        if (res?.refused || !Array.isArray(res?.runs) || !Number.isSafeInteger(res.total) || res.total < res.runs.length) break;
        if (res.runs.length === res.total && new Set(res.runs.map((row) => row?.id)).size === res.total) return res;
        if (res.runs.length < limit) break;
      }
    }
    throw new Error(inventoryRefusal(res, id));
  };
  const scoped = list(false);
  const rows = new Map(scoped.runs.map((row) => [row?.id, row]));
  if (!scopedOnly) for (const row of list(true).runs) rows.set(row?.id, row);
  const localIds = new Set(scoped.scopeFallback === true ? [] : scoped.runs.map((row) => row?.id));
  const repositories = new Map();
  const repository = (dir) => {
    if (!repositories.has(dir)) repositories.set(dir, repositoryOf(dir));
    return repositories.get(dir);
  };
  const out = [];
  for (const row of rows.values()) {
    if (typeof row?.id !== 'string' || !row.id || typeof row.workflow_name !== 'string' || (!active(row) && !ended(row)))
      throw new Error('cannot establish complete Archon run inventory: invalid run row; nothing launched');
    const origins = [row.metadata?.workflow_source?.origin, row.working_path].map(repository).filter(Boolean);
    const ours = origins.includes(own), foreign = origins.some((repo) => repo !== own);
    if (foreign && !ours) continue;
    const target = taskIdInRun(row.user_message);
    const possible = active(row) && (id === null || (taskWorkflow(row.workflow_name) && (target === id || typeof row.user_message !== 'string')));
    const uncertain = foreign || (!ours && !localIds.has(row.id));
    if (possible && (uncertain || (id !== null && typeof row.user_message !== 'string'))) out.push({ ...row, attributionUnknown: true, possibleConflict: true });
    else if (!uncertain) out.push(row);
    // The exact pending attempt can establish ownership of even a terminal row with no repository path.
    else if (!foreign && !scopedOnly) out.push({ ...row, attributionUnknown: true });
  }
  return out;
}

function staleRun(row) {
  const owner = row.metadata?.execution_owner;
  return row.status === 'running' && owner?.host === os.hostname() && validPid(owner.pid)
    && (liveness(owner.pid) === 'dead' || laterProgram(owner.pid, ownerKnownSince(row.id, owner.pid)));
}

export function matchingTaskRun(rows, id, actor) {
  const uncertain = rows.find((row) => row.possibleConflict && !staleRun(row));
  if (uncertain) throw deferredLaunch(`cannot attribute potentially conflicting run ${uncertain.id} for ${id}; inspect it with ${checkRunLine(uncertain.id, actor)}`);
  const match = rows.find((row) => !row.attributionUnknown && taskWorkflow(row.workflow_name) && taskIdInRun(row.user_message) === id && active(row) && !staleRun(row));
  return match && { run: match.id, reason: `${id} already has run ${match.id} (${match.workflow_name}, ${match.status}); inspect it with ${checkRunLine(match.id, actor)}` };
}

const validPid = (pid) => Number.isSafeInteger(pid) && pid > 0;
const attemptFile = (dir, task) => path.join(dir, `launch-${task.replace(/[^\w.-]/g, '_')}.json`);
const projectAttempt = (project, task) => attemptFile(path.join(fs.realpathSync(commonDir(project)), 'hb'), task);
const readAttempt = (file) => {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return undefined;
  }
};
export function printedRun(log) {
  try { return fs.readFileSync(log, 'utf8').match(RUN_ID)?.[1] ?? null; } catch { return null; }
}
export function pendingAttempt(dir, task, log) {
  const saved = readAttempt(attemptFile(dir, task));
  if (saved?.task === task && saved.log === log) return saved;
}

export function knownAttemptRun(dir, task) {
  if (typeof task !== 'string') return null;
  try { return printedRun(readAttempt(attemptFile(dir, task))?.log); } catch { return null; }
}

const ownerOf = (pid, archon = false) => {
  const self = lockProcess(process.pid);
  return { host: os.hostname(), pid, archon, platform: process.platform, identity: (pid === process.pid ? self : lockProcess(pid)).identity,
    pidNamespace: self.pidNamespace, timeNamespace: self.timeNamespace };
};

function registrationState(owner) {
  if (!validPid(owner?.pid) || owner.host !== os.hostname() || owner.platform !== process.platform) return 'unknown';
  if (process.platform === 'linux') {
    const self = lockProcess(process.pid);
    if (!linuxIdentity(owner.identity) || !linuxIdentity(self.identity) || !pidNamespace(self.pidNamespace) || !timeNamespace(self.timeNamespace) || !sameNamespace(owner, self)) return 'unknown';
  }
  const holder = lockProcess(owner.pid, { details: true });
  if (holder.state === 'dead') return 'gone';
  if (holder.state !== 'live' || !owner.identity || !holder.identity) return 'unknown';
  if (process.platform === 'darwin' && !macIdentity(owner.identity)) return 'unknown';
  if (process.platform === 'win32' && !windowsCreation(owner.identity)) return 'unknown';
  if (holder.identity !== owner.identity) return 'gone';
  if (process.platform !== 'linux') return 'live';
  if (!holder.status) return 'unknown';
  return ['Z', 'X'].includes(holder.status) ? 'gone' : 'live';
}

export function beginTaskAttempt(project, task, workflow, message, rows, log, deliveryLaunch) {
  const file = projectAttempt(project, task);
  const attempt = { file, launch: randomUUID(), task, workflow, project: path.resolve(project), log: path.resolve(log), messageHash: sha256(message.trim()),
    before: rows.filter((row) => currentWorkflow(row.workflow_name) === currentWorkflow(workflow) && taskIdInRun(row.user_message) === task).map((row) => row.id),
    owner: ownerOf(process.pid), ...(deliveryLaunch && { deliveryLaunch }) };
  writeJsonAtomic(file, attempt);
  return attempt;
}

export function handoffTaskAttempt(attempt, pid, archon = false) {
  const owner = ownerOf(pid, archon);
  if (!owner.identity && process.platform === 'linux') throw new Error(`cannot verify the launch process ${pid}`);
  writeJsonAtomic(attempt.file, { ...attempt, owner });
}

// POSIX starts go through a /bin/sh gate that says on fd 3 that it runs and waits there for "start" before exec, so the
// program keeps the PID hb recorded and the niceness hb gave the gate. Losing the spawning process before the start closes
// the pipe without authorizing the exec. Windows has no exec handoff and no lowering.
const GATE = 'echo ready >&3; IFS= read -r ready <&3 && [ "$ready" = start ] || exit 1; exec 3<&-; exec "$@"';
// A program that cannot run starts directly, so Node reports the start failure as before instead of the gate's exit 127.
const runnable = (bin, env) => (bin.includes('/') ? [bin] : ((env ?? process.env).PATH ?? '').split(path.delimiter).filter(Boolean).map((dir) => path.join(dir, bin)))
  .some((file) => { try { fs.accessSync(file, fs.constants.X_OK); return fs.statSync(file).isFile(); } catch { return false; } });
export function spawnGated(bin, args, { stdio = 'pipe', ...opts } = {}) {
  if (process.platform === 'win32' || !runnable(bin, opts.env)) return spawn(bin, args, { ...opts, stdio, windowsHide: true });
  const io = typeof stdio === 'string' ? [stdio, stdio, stdio] : stdio;
  const child = spawn('/bin/sh', ['-c', GATE, 'hb-launch', bin, ...args], { ...opts, stdio: [...io.slice(0, 3), 'pipe'], windowsHide: true });
  child.stdio[3]?.on('error', () => {});
  child.ownSession = opts.detached === true;
  return child;
}

// Workflow runs give way to hb's own checks (DH-2354): the gated child runs 10 niceness steps below hb, at most 19, before
// its program's own code runs. Lowering only ever lowers; a child that is gone or refuses still starts at hb's priority.
// Linux with session groups weighs whole sessions, so a child in a session of its own gets the niceness as session value too
// (DH-2852); 'r+' never makes the file where the kernel has none.
// macOS can lose a priority set while the shell is still being started (DH-2973), so it is set again once the shell says it
// runs, or after half a second without that word.
export function startLowered(child) {
  const gate = child.stdio[3];
  if (process.platform === 'win32' || !validPid(child.pid)) return void gate?.end('start\n');
  const nice = Math.min(os.getPriority() + 10, 19);
  try {
    os.setPriority(child.pid, nice);
    if (child.ownSession) fs.writeFileSync(path.join(process.env.HB_TEST_PROC_ROOT || '/proc', String(child.pid), 'autogroup'), String(nice), { flag: 'r+' });
  } catch { /* starts at hb's own priority, or without a session value */ }
  if (!gate) return;
  const start = () => {
    clearTimeout(limit);
    gate.off('data', start);
    try { os.setPriority(child.pid, nice); } catch { /* keeps the priority it has */ }
    gate.end('start\n');
  };
  const limit = setTimeout(start, 500);
  gate.on('data', start);
}

// Windows has no exec handoff, so a crash in its spawn/identity window leaves explicit uncertainty until the exact run can
// be established.
export function spawnTaskArchon(attempt, bin, args, { cwd, env, detached, engine }) {
  // The installed binary identifies the engine of the checkout this launch registers.
  const version = toolVersion(bin);
  // workflowArgs reads the message from the last place, or from the first when --adopt <id> ends the line.
  if (args[0] === 'workflow' && args[1] === 'run')
    args = args.toSpliced(args.at(-2) === '--adopt' ? -2 : 3, 0, '--config', path.join(builderRoot, 'src/step-run-config.yaml'));
  if (operatorCli(version) && args[0] === 'workflow' && ['run', 'resume'].includes(args[1])) {
    args = [path.join(builderRoot, 'src/archon-follow.mjs'), bin, version, ...args];
    bin = process.execPath;
    env = startEnv(env).env ?? env;
  }
  // From 0.19 a held checkout queues by default. Keep the immediate refusal for every ordinary start.
  if (args[0] === 'workflow' && args[1] === 'run' && compareVersions(engine, '0.19.0') >= 0) args = [...args, '--no-wait'];
  if (attempt && process.platform === 'win32') writeJsonAtomic(attempt.file, { ...attempt, owner: ownerOf(process.pid), handoff: true });
  const child = spawnGated(bin, args, { cwd, env, detached, stdio: ['ignore', 'pipe', 'pipe'] });
  if (attempt) {
    try { handoffTaskAttempt(attempt, child.pid ?? process.pid, !!child.pid); }
    catch (error) {
      child.stdio[3]?.end();
      // Preserve the unresolved evidence and surface the failure through the caller's normal child error path.
      child.once('spawn', () => child.emit('error', error));
      return child;
    }
  }
  startLowered(child);
  return child;
}

function ownedByAttempt(saved, row) {
  return saved.owner?.archon && row.metadata?.execution_owner?.host === saved.owner.host &&
    row.metadata.execution_owner.pid === saved.owner.pid;
}

function sameAttemptMessage(saved, row) {
  return !saved.before.includes(row.id) && row.workflow_name === saved.workflow &&
    typeof row.user_message === 'string' && sha256(row.user_message.trim()) === saved.messageHash;
}

export function listedBuild(slot, row) {
  const saved = slot.attempt;
  const run = slot.run;
  if (run) return run === row.id;
  return saved && ownedByAttempt(saved, row) && sameAttemptMessage(saved, row);
}

// A no-start read is ordered after the owner check. Recheck the attempt bytes after reading Archon so a handoff
// from a launcher to a supervisor or to Archon cannot pass unnoticed.
export function inspectTaskLaunch(project, task, actor, inventory, { named, settle, onlyPending = false } = {}) {
  const file = projectAttempt(project, task);
  let saved;
  try { saved = readAttempt(file); } catch { throw deferredLaunch(`unreadable task launch attempt for ${task} at ${file}`); }
  if (saved === undefined) return { rows: onlyPending ? [] : inventory() };
  if (saved?.task !== task || saved.file !== file || !saved.launch || !taskWorkflow(saved.workflow) ||
      !Array.isArray(saved.before) || !/^[0-9a-f]{64}$/.test(saved.messageHash ?? '') ||
      typeof saved.log !== 'string' || !path.isAbsolute(saved.log))
    throw deferredLaunch(`invalid task launch attempt for ${task} at ${file}`);
  const advice = run => {
    const hint = run ? ` as run ${run}; inspect it with ${checkRunLine(run, actor)}`
      : saved.owner?.pid ? ` (process ${saved.owner.pid} on ${saved.owner.host})` : '';
    return `launch attempt for ${task} may still register${hint}; inspect ${file}; preserve the attempt, verify the run against ${saved.log} and the complete inventory, then retry hb deliver after reconciliation`;
  };
  const registration = saved.handoff ? 'unknown' : registrationState(saved.owner);
  let rows;
  try { rows = inventory(); } catch (error) { throw deferredLaunch(`${advice(printedRun(saved.log) ?? named)}; ${error.message}`); }
  // The child may have printed while the inventory was being read. A list hint never overrides its log.
  const printed = printedRun(saved.log);
  const run = printed ?? named;
  const pending = advice(run);
  const sameMessage = (row) => sameAttemptMessage(saved, row);
  const candidates = rows.filter(row => row.id === run || (!saved.before.includes(row.id) && ownedByAttempt(saved, row)));
  const matching = rows.filter(sameMessage);
  const target = matching[0];
  // Only a verified print can disambiguate a reused PID. Missing message evidence is not a mismatch.
  const matched = matching.length === 1 && (run ? target.id === run : ownedByAttempt(saved, target)) &&
    candidates.every(row => row === target || (printed && ended(row) &&
      (row.workflow_name !== saved.workflow || typeof row.user_message === 'string')));
  // Archon can end a run before any process claims it (DH-2646). Only a listing with metadata shows that nothing did.
  const unclaimed = !run && matching.length === 1 && ended(target) && !target.attributionUnknown
    && target.metadata && !target.metadata.execution_owner;
  const noStart = registration === 'gone' && candidates.length === 0 && (!matching.length || unclaimed) && !rows.some(row => row.possibleConflict && !staleRun(row));
  if ((matched || noStart) && JSON.stringify(readAttempt(file)) === JSON.stringify(saved)) {
    const row = matching[0] ?? null;
    settle?.(saved, row);
    fs.unlinkSync(file);
    return { rows, row, settled: true };
  }
  return { rows, pending, liveOwner: registration === 'live' ? saved.owner : null };
}
