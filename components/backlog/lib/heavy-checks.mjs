// Heavy checks share a bounded number of slots per machine and user (DH-636). The checks gate and the host integration
// both read this file, so two copies are shipped byte-identical: components/workflows/.shared (gate.mjs) and
// components/backlog/lib (src/integrate.mjs and its check supervisor). Node built-ins only.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { assertStoreSeparate, storePath } from './names.mjs';
export const SLOT_DIR = ['locks', 'heavy-checks-v1'];
export const DEFAULT_HEAVY_CHECKS = 2;
// A waiter that cannot get a slot reports once and runs without one, so one project can never block another forever.
export const WAIT_LIMIT_MS = 30 * 60 * 1000;
export const POLL_MS = 200;
// How long a release waits for the supervised check tree to be confirmed stopped before it keeps the slot.
export const STOP_WAIT_MS = 5000;

export const storeDir = (env = process.env) => storePath(env.HB_HOME ?? os.homedir());
export const lockDirectory = (env = process.env) => path.join(storeDir(env), ...SLOT_DIR);
export const slotName = (n) => `slot-${n}.lock`;

// The one-minute host load average in the OS units; null when the platform does not report one.
export function loadAverage() {
  try {
    const value = os.loadavg()[0];
    return Number.isFinite(value) ? value : null;
  } catch {
    return null;
  }
}

// The effective limit and where it came from. HB_HEAVY_CHECKS (0 disables) overrides machine.json, whose heavyChecks
// must be a positive integer; an unusable value is reported and the next rule applies.
export function heavyCheckSettings(env = process.env) {
  const notes = [];
  const raw = env.HB_HEAVY_CHECKS;
  if (raw !== undefined && String(raw).trim() !== '') {
    const text = String(raw).trim();
    if (/^\d+$/.test(text)) return { limit: Number(text), source: 'HB_HEAVY_CHECKS', notes };
    notes.push(`HB_HEAVY_CHECKS "${text}" is not a non-negative integer; using the machine setting`);
  }
  let file, machine;
  try {
    file = path.join(storeDir(env), 'machine.json');
    machine = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    if (e.code !== 'ENOENT') notes.push(`${file ?? 'machine setting'} is unreadable (${e.message}); using ${DEFAULT_HEAVY_CHECKS}`);
  }
  if (machine && machine.heavyChecks !== undefined) {
    const value = machine.heavyChecks;
    if (Number.isInteger(value) && value > 0) return { limit: value, source: file, notes };
    notes.push(`${file}: heavyChecks must be a positive integer; using ${DEFAULT_HEAVY_CHECKS}`);
  }
  return { limit: DEFAULT_HEAVY_CHECKS, source: 'default', notes };
}

// Linux reports a process's start time in clock ticks, which tells a live process apart from a different one that
// later reused its PID. Other platforms have no such identity, so a slot held there is never reclaimed by another run.
export function processStart(pid) {
  if (process.platform !== 'linux' || !Number.isInteger(pid) || pid <= 0) return null;
  try {
    const stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
    const fields = stat.slice(stat.lastIndexOf(')') + 2).trim().split(/\s+/);
    const ticks = Number(fields[19]);
    return Number.isSafeInteger(ticks) && ticks >= 0 ? ticks : null;
  } catch {
    return null;
  }
}

export const processIdentity = (pid) => (Number.isInteger(pid) && pid > 0 ? { pid, start: processStart(pid) } : null);

const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code !== 'ESRCH'; } };

// True only when this exact process is confirmed gone. A live process with the same PID but another start time is a
// reused PID, so the recorded process is gone; a missing start time cannot prove anything.
export function identityGone(identity) {
  if (!identity || !Number.isInteger(identity.pid) || identity.pid <= 0 || !Number.isFinite(identity.start)) return false;
  if (!alive(identity.pid)) return true;
  const start = processStart(identity.pid);
  return Number.isFinite(start) && start !== identity.start;
}

// True only when no process group led by pid is left. On Windows there are no POSIX groups; the process is the tree.
export function groupGone(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  if (process.platform === 'win32') return !alive(pid);
  try { process.kill(-pid, 0); return false; } catch (e) { return e.code === 'ESRCH'; }
}

// A release of this process's own slot may confirm the end by liveness alone when the platform gave no start time; a
// slot that another contender reclaims must prove the full recorded identity is gone (identityGone above).
const ended = (identity) => {
  if (!identity || !Number.isInteger(identity.pid) || identity.pid <= 0) return false;
  return Number.isFinite(identity.start) ? identityGone(identity) : !alive(identity.pid);
};

const complete = (meta, slot) => !!meta && typeof meta === 'object' && !Array.isArray(meta) && meta.version === 1 && meta.slot === slot
  && Number.isInteger(meta.pid) && meta.pid > 0 && (meta.start === null || Number.isFinite(meta.start))
  && typeof meta.project === 'string' && meta.project !== '' && typeof meta.run === 'string' && meta.run !== '';

// What a slot file says now: free, held, reclaimable (its holder and supervisor are confirmed gone and cleanup has
// finished), or unverifiable (incomplete metadata or no identity that can prove PID reuse). Only reclaimable is taken.
function stateOf(file, slot) {
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (e) {
    return { state: e.code === 'ENOENT' ? 'free' : 'unverifiable', why: e.message };
  }
  let meta;
  try {
    meta = JSON.parse(text);
  } catch {
    return { state: 'unverifiable', why: 'incomplete metadata' };
  }
  if (!complete(meta, slot)) return { state: 'unverifiable', why: 'incomplete metadata' };
  if (meta.start === null) return alive(meta.pid) ? { state: 'held', meta } : { state: 'unverifiable', meta, why: 'no start time to distinguish PID reuse' };
  if (!identityGone({ pid: meta.pid, start: meta.start })) return { state: 'held', meta };
  const supervisor = meta.supervisor;
  if (supervisor === null || supervisor === undefined) return { state: 'reclaimable', meta };
  if (!supervisor || !Number.isInteger(supervisor.pid) || supervisor.pid <= 0 || !Number.isFinite(supervisor.start)) {
    return { state: 'unverifiable', meta, why: 'supervisor identity is unverifiable' };
  }
  // The check tree must be stopped before the slot is free again, including after its supervisor was killed.
  if (!identityGone(supervisor)) return { state: 'held', meta };
  if (!groupGone(supervisor.pid)) return { state: 'held', meta };
  return { state: 'reclaimable', meta };
}

function writeAtomic(file, meta) {
  const tmp = `${file}.${process.pid}.${Math.random().toString(16).slice(2)}.tmp`;
  try {
    fs.writeFileSync(tmp, JSON.stringify(meta, null, 2), { flag: 'wx' });
    fs.renameSync(tmp, file);
  } finally {
    try { fs.rmSync(tmp, { force: true }); } catch {}
  }
}

// Claims one stale slot at a time. The reclaim marker is created exclusively, so two contenders never both remove the
// same lock; the slot is read again under the marker, and only a lock still confirmed reclaimable is removed.
function reclaim(file, slot, log) {
  const marker = `${file}.reclaim`;
  const take = () => {
    try { fs.writeFileSync(marker, JSON.stringify({ pid: process.pid, start: processStart(process.pid), at: new Date().toISOString() }), { flag: 'wx' }); return true; }
    catch (e) { if (e.code === 'EEXIST') return false; throw e; }
  };
  if (!take()) {
    // A recoverer that died leaves its marker behind. Remove it only when that process is confirmed gone.
    try {
      const previous = JSON.parse(fs.readFileSync(marker, 'utf8'));
      const identity = previous && Number.isInteger(previous.pid) ? { pid: previous.pid, start: previous.start } : null;
      if (!identity || identity.start === null || !identityGone(identity)) return false;
      fs.rmSync(marker, { force: true });
    } catch {
      return false;
    }
    if (!take()) return false;
  }
  try {
    const state = stateOf(file, slot);
    if (state.state !== 'reclaimable') return false;
    fs.rmSync(file, { force: true });
    log(`reclaimed slot ${slot} from ${state.meta.project} (run ${state.meta.run})`);
    return true;
  } finally {
    try { fs.rmSync(marker, { force: true }); } catch {}
  }
}

function create(file, slot, me) {
  try {
    fs.writeFileSync(file, JSON.stringify({ version: 1, slot, ...me }), { flag: 'wx' });
    return true;
  } catch (e) {
    if (e.code === 'EEXIST') return false;
    throw e;
  }
}

// Finds a free slot, reclaiming stale ones. Several passes let a contender retry a slot another contender took in the
// same pass.
function scan(dir, limit, me, log) {
  for (let pass = 0; pass < 4; pass++) {
    for (let n = 1; n <= limit; n++) {
      const file = path.join(dir, slotName(n));
      if (create(file, n, me)) return { slot: n, file };
      const state = stateOf(file, n);
      if (state.state === 'reclaimable' && reclaim(file, n, log) && create(file, n, me)) return { slot: n, file };
    }
  }
  return null;
}

function holdersText(dir, limit) {
  const held = [];
  for (let n = 1; n <= limit; n++) {
    const state = stateOf(path.join(dir, slotName(n)), n);
    if (state.state === 'held' && state.meta) held.push(`${state.meta.project} (run ${state.meta.run})`);
    else if (state.state === 'unverifiable') held.push(`slot ${n} (unverifiable: ${state.why})`);
  }
  return held.length ? `held by ${held.join(', ')}` : 'another contender holds the open slot';
}

const span = (ms) => (ms >= 60000 ? `${Math.round(ms / 60000)} minutes` : `${ms} ms`);
const seconds = (ms) => (Math.round(ms / 100) / 10).toFixed(1);

const defaultLog = (text) => console.error(`heavy checks: ${text}`);

// HB_TEST_HEAVY_CHECK_WAIT_MS shortens the bounded wait in tests; production uses WAIT_LIMIT_MS.
function waitLimitOf(options, env) {
  if (Number.isFinite(options.waitLimitMs) && options.waitLimitMs >= 0) return options.waitLimitMs;
  const test = Number(env.HB_TEST_HEAVY_CHECK_WAIT_MS);
  return Number.isInteger(test) && test >= 0 ? test : WAIT_LIMIT_MS;
}

// HB_TEST_HEAVY_CHECK_STOP_WAIT_MS sets the release's wait for a stopped check tree in tests; production uses STOP_WAIT_MS.
function stopWaitOf(env) {
  const test = env.HB_TEST_HEAVY_CHECK_STOP_WAIT_MS;
  return /^\d+$/.test(test ?? '') ? Number(test) : STOP_WAIT_MS;
}

function settingsOf(options) {
  const env = options.env ?? process.env;
  const log = options.log ?? defaultLog;
  const settings = heavyCheckSettings(env);
  for (const note of settings.notes) log(note);
  return { env, log, settings, project: options.project ?? process.cwd(), waitLimitMs: waitLimitOf(options, env), stopWaitMs: stopWaitOf(env), pollMs: options.pollMs ?? POLL_MS };
}

const identityOf = (meta) => ({ pid: meta.pid, start: meta.start });

// The holder of one slot, or an idle holder when the limit is off, storage is unusable, or the wait bound ran out.
function holderFor({ slot, file, meta, waitedMs, waitLimitMs, stopWaitMs, log }) {
  let own = { ...meta };
  const stillMine = () => {
    if (!file) return null;
    let current;
    try { current = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
    if (!complete(current, slot)) return null;
    return current.pid === own.pid && current.start === own.start ? current : null;
  };
  const h = {
    slot,
    file,
    log,
    waitedMs,
    stopWaitMs,
    fallback: slot === null,
    get pid() { return own.pid; },
    get start() { return own.start; },
    // Records the supervisor's identity before the supervisor starts the check, so a killed gate leaves a slot whose
    // check tree can still be found and confirmed stopped. A check never runs under a slot that does not name its
    // supervisor: when the record cannot be written, this run's slot is removed and the check runs without one.
    supervise(identity) {
      if (!file) return true;
      const drop = (why) => {
        if (stillMine()) { try { fs.rmSync(file, { force: true }); } catch {} }
        log(`${why}; the check runs without a slot`);
        return false;
      };
      if (!Number.isInteger(identity?.pid) || identity.pid <= 0) return drop(`no check supervisor identity to record in slot ${slot}`);
      const current = stillMine();
      if (!current) { log(`slot ${slot} is no longer held by this run; its check runs without a slot`); return false; }
      own = { ...current, supervisor: { pid: identity.pid, start: identity.start } };
      try { writeAtomic(file, own); return true; }
      catch (e) { return drop(`cannot record the check supervisor in slot ${slot}: ${e.message}`); }
    },
    releaseSync() { return release(h, stillMine); },
    // The same blocking sleep as releaseSync: awaiting a timer here would let the gate's other work run mid-release.
    async release() { return h.releaseSync(); },
  };
  return h;
}

function idleHolder(waitedMs, fallback, log) {
  return {
    slot: null, file: null, waitedMs, fallback,
    supervise: () => true,
    releaseSync: () => true,
    release: async () => true,
  };
}

// True once this run's supervisor and its process group are both confirmed gone. The wait is bounded: an unconfirmed
// tree keeps the slot rather than freeing it while a check may still run.
function treeStopped(supervisor) {
  if (!supervisor) return true;
  if (!ended(supervisor)) return false;
  return groupGone(supervisor.pid);
}

const sleepSync = (ms) => { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); };

// The stop wait is timed with performance.now(), which a wall-clock correction cannot move.
function release(h, stillMine) {
  if (!h.file) return true;
  const current = stillMine();
  if (!current) {
    // A lock that is gone or now names another holder is never removed: only its own holder may release it.
    if (fs.existsSync(h.file)) h.log?.(`slot ${h.slot} is no longer held by this run; nothing was released`);
    return false;
  }
  const supervisor = current.supervisor ?? null;
  if (supervisor) {
    const deadline = performance.now() + h.stopWaitMs;
    let stopped = treeStopped(supervisor);
    while (!stopped && performance.now() < deadline) {
      sleepSync(Math.min(POLL_MS, Math.max(deadline - performance.now(), 1)));
      stopped = treeStopped(supervisor);
    }
    if (!stopped) {
      h.log?.(`slot ${h.slot} kept; the check tree of ${current.project} (run ${current.run}) is not confirmed stopped`);
      return false;
    }
  }
  if (!stillMine()) return false;
  fs.rmSync(h.file, { force: true });
  return true;
}

// The candidate's identity in the shared slot folder. A complete write, one file per slot.
function myIdentity(options) {
  return {
    pid: process.pid,
    start: processStart(process.pid),
    project: String(options.project ?? process.cwd()),
    run: String(options.run ?? 'unknown'),
    at: new Date().toISOString(),
  };
}

function openDirectory(context) {
  let dir;
  try {
    assertStoreSeparate(context.project, context.env.HB_HOME ?? os.homedir());
    dir = lockDirectory(context.env);
    fs.mkdirSync(dir, { recursive: true });
    return { dir };
  } catch (e) {
    if (!e.code || e.code === 'HB_STORE_OVERLAP') throw e;
    context.log(`cannot use coordination storage ${dir ?? context.env.HB_HOME ?? os.homedir()}: ${e.message}; running without a slot`);
    return { error: e };
  }
}

export async function acquireHeavyCheck(options = {}) {
  const context = settingsOf(options);
  const { env, log, settings, waitLimitMs, stopWaitMs, pollMs } = context;
  if (settings.limit === 0) return idleHolder(0, false, log);
  const { dir, error } = openDirectory(context);
  if (error) return idleHolder(0, true, log);
  const me = myIdentity(options);
  const started = performance.now();
  let announced = false;
  for (;;) {
    let got;
    try {
      got = scan(dir, settings.limit, me, log);
    } catch (e) {
      log(`cannot use coordination storage ${dir}: ${e.message}; running without a slot`);
      return idleHolder(Math.round(performance.now() - started), true, log);
    }
    const waited = Math.round(performance.now() - started);
    if (got) {
      if (announced) log(`slot ${got.slot} admitted after ${seconds(waited)} s`);
      return holderFor({ ...got, meta: me, waitedMs: waited, waitLimitMs, stopWaitMs, log });
    }
    if (!announced) {
      log(`waiting for a slot; ${holdersText(dir, settings.limit)}; without one after ${span(waitLimitMs)}`);
      announced = true;
    }
    if (waited >= waitLimitMs) {
      log(`still waiting after ${span(waitLimitMs)}; running without a slot`);
      return idleHolder(waited, true, log);
    }
    await new Promise((resolve) => setTimeout(resolve, Math.min(pollMs, waitLimitMs - waited)));
  }
}

export function acquireHeavyCheckSync(options = {}) {
  const context = settingsOf(options);
  const { log, settings, waitLimitMs, stopWaitMs, pollMs } = context;
  if (settings.limit === 0) return idleHolder(0, false, log);
  const { dir, error } = openDirectory(context);
  if (error) return idleHolder(0, true, log);
  const me = myIdentity(options);
  const started = performance.now();
  let announced = false;
  for (;;) {
    let got;
    try {
      got = scan(dir, settings.limit, me, log);
    } catch (e) {
      log(`cannot use coordination storage ${dir}: ${e.message}; running without a slot`);
      return idleHolder(Math.round(performance.now() - started), true, log);
    }
    const waited = Math.round(performance.now() - started);
    if (got) {
      if (announced) log(`slot ${got.slot} admitted after ${seconds(waited)} s`);
      return holderFor({ ...got, meta: me, waitedMs: waited, waitLimitMs, stopWaitMs, log });
    }
    if (!announced) {
      log(`waiting for a slot; ${holdersText(dir, settings.limit)}; without one after ${span(waitLimitMs)}`);
      announced = true;
    }
    if (waited >= waitLimitMs) {
      log(`still waiting after ${span(waitLimitMs)}; running without a slot`);
      return idleHolder(waited, true, log);
    }
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Math.min(pollMs, waitLimitMs - waited));
  }
}
