// Heavy checks share a bounded number of slots per machine and user (DH-636). The checks gate and the host integration
// both read this file, so two copies are shipped byte-identical: components/workflows/.shared (gate.mjs) and
// components/backlog/lib (src/integrate.mjs and its check supervisor). Node built-ins only.
import { laterProgram, readPs } from './process-tree.mjs';
import fs from 'node:fs';
import { randomBytes } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { assertStoreSeparate, manifestPath, storePath } from './names.mjs';
export const SLOT_DIR = ['locks', 'heavy-checks-v1'];
export const DEFAULT_HEAVY_CHECKS = 2;
export const CUSTODY_ENV = 'HB_HEAVY_CUSTODY';
// A named job below a gate retains the gate's marker. Its own marker identifies just the pool job.
export const POOL_CUSTODY_ENV = 'HB_POOL_CUSTODY';
const hasCustody = (environment, token) => environment.split('\0').some((item) => item === `${CUSTODY_ENV}=${token}` || item === `${POOL_CUSTODY_ENV}=${token}`);
// Names a check or suite that already runs under a held slot, so its own test command never takes a second slot.
export const ADMITTED_ENV = 'HB_HEAVY_ADMITTED';
// The worker budget of a check under a held slot (DH-1644): its share of the cores, so its test command sizes its workers by
// it and the admitted checks together do not oversubscribe the host. Never set for a check without a slot.
export const WORKERS_ENV = 'HB_HEAVY_WORKERS';
// The check that holds the only taken slot gets the larger of its equal share and three fifths of the cores (DH-1990): most
// checks run alone, and the equal share left the processor mostly idle. `taken` counts the slots in the lock folder
// when the check starts; a folder that cannot be read gives the equal share.
export const heavyWorkers = ({ cores, limit, dir, taken = takenSlots(dir) }) => {
  if (!(limit > 0)) return null;
  const share = Math.max(1, Math.floor(cores / limit));
  return taken === 1 ? Math.max(share, Math.floor(cores * 0.6)) : share;
};
// A waiter that cannot get a slot reports again at each interval and keeps waiting while live holders occupy the slots.
export const WAIT_LIMIT_MS = 30 * 60 * 1000;
export const POLL_MS = 200;
// How long a release waits for the supervised check tree to be confirmed stopped before it keeps the slot.
export const STOP_WAIT_MS = 5000;

export const storeDir = (env = process.env) => storePath(env.HB_HOME ?? os.homedir());
export const lockDirectory = (env = process.env) => path.join(storeDir(env), ...SLOT_DIR);
// The small places for a run of a few named tests (DH-2808, DH-2867), as the environment to take one under: one for every four
// processor threads, in a slot folder of their own, so waiting, release and taking back a killed run's place are the slots' code.
export const smallPlaces = (env = process.env, cores = os.availableParallelism()) => ({ ...env, HB_HOME: path.join(storeDir(env), 'named-tests'), HB_HEAVY_CHECKS: String(Math.max(1, Math.floor(cores / 4))) });
export const slotName = (n) => `slot-${n}.lock`;
// The number of slot files in the lock folder whose owner has not ended; null when the folder cannot be read.
export function takenSlots(dir = lockDirectory()) {
  try { return fs.readdirSync(dir).filter((name) => /^slot-\d+\.lock$/.test(name) && !ownerEnded(path.join(dir, name))).length; } catch { return null; }
}
// A killed check leaves its file until another check needs that very slot (DH-2695). A file that cannot be read counts.
function ownerEnded(file) {
  try {
    const { pid, start, supervisor } = JSON.parse(fs.readFileSync(file, 'utf8'));
    return identityGone({ pid, start }) && (supervisor == null || identityGone(supervisor));
  } catch { return false; }
}

// The one-minute host load average in the OS units; null when the platform does not report one.
export function loadAverage() {
  try {
    const value = os.loadavg()[0];
    return Number.isFinite(value) ? value : null;
  } catch {
    return null;
  }
}

// The effective limit and where it came from. HB_HEAVY_CHECKS (0 disables) overrides the project's hornbook.json
// (DH-1670), which overrides machine.json; both files' heavyChecks must be a positive integer. An unusable value is
// reported and the next rule applies. Other projects scan only up to their own limit, so their checks never take a slot
// above it.
export function heavyCheckSettings(env = process.env, project) {
  const notes = [];
  const raw = env.HB_HEAVY_CHECKS;
  if (raw !== undefined && String(raw).trim() !== '') {
    const text = String(raw).trim();
    if (/^\d+$/.test(text)) return { limit: Number(text), source: 'HB_HEAVY_CHECKS', notes };
    notes.push(`HB_HEAVY_CHECKS "${text}" is not a non-negative integer; using the ${project ? 'project' : 'machine'} setting`);
  }
  if (project) {
    const file = manifestPath(project);
    let value;
    try { value = JSON.parse(fs.readFileSync(file, 'utf8')).heavyChecks; }
    catch (e) { if (e.code !== 'ENOENT') notes.push(`${file} is unreadable (${e.message}); using the machine setting`); }
    if (Number.isInteger(value) && value > 0) return { limit: value, source: file, notes };
    if (value !== undefined) notes.push(`${file}: heavyChecks must be a positive integer; using the machine setting`);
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

// The fields of a Linux process's stat record after its name, which may hold spaces and brackets.
const statOf = (pid) => { const stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8'); return stat.slice(stat.lastIndexOf(')') + 2).split(' '); };

// Linux gives ticks since boot. macOS lstart resolves seconds, so same-second PID reuse keeps the slot.
const macPs = process.platform === 'darwin' ? readPs : null;
export function processStart(pid, ps = macPs) {
  if (!Number.isInteger(pid) || pid <= 0) return null;
  if (ps) {
    const line = ps(['-p', String(pid), '-o', 'state=', '-o', 'lstart=']);
    const match = line?.trim().match(/^([A-Z]\S*)\s+([A-Z][a-z]{2} [A-Z][a-z]{2} +\d{1,2} \d\d:\d\d:\d\d \d{4})$/);
    if (!match || /^[ZX]/.test(match[1])) return null;
    const start = Date.parse(match[2] + ' UTC');
    return Number.isFinite(start) ? start : null;
  }
  if (process.platform !== 'linux') return null;
  try {
    const ticks = Number(statOf(pid)[19]);
    return Number.isSafeInteger(ticks) && ticks >= 0 ? ticks : null;
  } catch {
    return null;
  }
}

export const processIdentity = (pid) => (Number.isInteger(pid) && pid > 0 ? { pid, start: processStart(pid) } : null);

// Signal 0 also reaches an ended process that nobody has collected, as after a kill in a container without an init process;
// on Linux its state tells (DH-2695). One whose state cannot be read counts as running.
const hasEnded = (state) => state === 'Z' || state === 'X';
export function uncollected(pid) {
  if (process.platform !== 'linux') return false;
  try { return hasEnded(statOf(pid)[0]); } catch { return false; }
}

const alive = (pid) => { try { process.kill(pid, 0); } catch (e) { if (e.code === 'ESRCH') return false; } return !uncollected(pid); };

// True only when this exact process is confirmed gone. A live process with the same PID but another start time is a
// reused PID, so the recorded process is gone; a missing start time cannot prove anything.
export function identityGone(identity) {
  if (!identity || !Number.isInteger(identity.pid) || identity.pid <= 0 || !Number.isFinite(identity.start)) return false;
  if (!alive(identity.pid)) return true;
  const start = processStart(identity.pid);
  return Number.isFinite(start) && start !== identity.start;
}

// True only when no process group led by pid is left, or only ended members of it. On Windows there are no POSIX groups;
// the process is the tree, and `since`, the time of its record, tells it from a later program with its number.
export function groupGone(pid, since) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  if (process.platform === 'win32') return ended({ pid }, since);
  try { process.kill(-pid, 0); } catch (e) { return e.code === 'ESRCH'; }
  return process.platform === 'linux' && allEnded(pid);
}

// True when /proc shows members of the group and all of them have ended. The list is read again until it names no new
// process, since a member may have started another one before it ended.
function allEnded(group) {
  const read = new Set();
  let found = false;
  for (let pass = 0; pass < MAX_PASSES; pass++) {
    let names;
    try { names = fs.readdirSync('/proc').filter((name) => /^\d+$/.test(name) && !read.has(name)); } catch { return false; }
    if (!names.length) return found;
    for (const name of names) {
      read.add(name);
      let state, member;
      try { [state, , member] = statOf(name); }
      catch (e) { if (e.code === 'ENOENT' || e.code === 'ESRCH') continue; return false; }
      if (Number(member) !== group) continue;
      if (!hasEnded(state)) return false;
      found = true;
    }
  }
  return false;
}

// Whether a recorded process has ended, also when the platform gave no start time: then its number is free, or on Windows a
// program has it that started after `since`, the time of the record (DH-3205).
const ended = (identity, since) => {
  if (!identity || !Number.isInteger(identity.pid) || identity.pid <= 0) return false;
  return Number.isFinite(identity.start) ? identityGone(identity) : !alive(identity.pid) || laterProgram(identity.pid, since);
};
// A slot file holds the time its holder came; its supervisor was written into it later, so the file's own time counts for it.
const writtenAt = (file) => { try { return fs.statSync(file).mtimeMs; } catch { return null; } };

const complete = (meta, slot) => !!meta && typeof meta === 'object' && !Array.isArray(meta) && (meta.version === 1 || (meta.version === 2 && typeof meta.custody === 'string' && /^[a-f0-9]{32}$/.test(meta.custody))) && meta.slot === slot
  && Number.isInteger(meta.pid) && meta.pid > 0 && (meta.start === null || Number.isFinite(meta.start))
  && typeof meta.project === 'string' && meta.project !== '' && typeof meta.run === 'string' && meta.run !== '';

// Cache only counted identities; a full scan is needed again before declaring custody settled.
const custodyCache = new Map();
// A full scan lists the processes again after a pass that lost one or first met an ended, uncollected one, since either
// may have started another after the list was read. Each pass reads only the processes not read yet, so the scan settles
// under heavy process churn; one that does not proves nothing. Two clean scans, 100 ms apart, are still needed.
// shortcut: 30 passes per scan (2 to 10 measured at load 50 to 77), upgrade if scans reach it under real churn.
const MAX_PASSES = 30;
function custodyState(token, env) {
  const root = env.HB_TEST_PROC_ROOT || '/proc';
  const key = `${root}:${token}`;
  const previous = custodyCache.get(key);
  if (previous && performance.now() - previous.at < 100) return previous;
  return scanCustody(root, key, token, previous);
}

function scanCustody(root, key, token, previous) {
  const full = !previous?.live?.length;
  const read = new Set(), processes = new Map();
  let incomplete, found = false, passes = 0;
  do {
    incomplete = false;
    let names;
    // Read newer PIDs first to reduce lost processes during process churn.
    try { names = fs.readdirSync(root).filter((name) => /^\d+$/.test(name) && !read.has(name)).sort((a, b) => Number(b) - Number(a)); }
    catch { const result = { at: performance.now(), settled: false, live: [], why: 'process list unreadable' }; custodyCache.set(key, result); return result; }
    for (const name of full ? names : previous.live.map(({ pid }) => String(pid))) {
      const pid = Number(name);
      let matches = false, unreadable = false, empty = false;
      try {
        const environment = fs.readFileSync(path.join(root, name, 'environ')).toString();
        empty = environment.length === 0;
        matches = hasCustody(environment, token);
      } catch (e) {
        if (e.code === 'ENOENT') { incomplete = true; continue; }
        // Newer kernels answer ESRCH for a process without memory of its own (a kernel thread, an uncollected process) where
        // older ones gave an empty text (DH-2695); its stat below tells it from one that vanished.
        if (e.code === 'ESRCH') empty = true; else unreadable = true;
      }
      if (!matches && !unreadable && !empty) { read.add(name); continue; }
      let fields;
      try {
        const stat = fs.readFileSync(path.join(root, name, 'stat'), 'utf8');
        fields = stat.slice(stat.lastIndexOf(')') + 2).trim().split(/\s+/);
        if (fields.length < 20 || !Number.isSafeInteger(Number(fields[19])) || !Number.isInteger(Number(fields[1]))) throw new Error('invalid stat');
      } catch (e) {
        if (e.code === 'ENOENT' || e.code === 'ESRCH') { incomplete = true; continue; }
        const result = { at: performance.now(), settled: false, live: [], why: 'process identity unreadable' }; custodyCache.set(key, result); return result;
      }
      read.add(name);
      const start = Number(fields[19]);
      // An ended process cannot fork again; what it started before is in the next list.
      if (fields[0] === 'Z' || fields[0] === 'X') { incomplete = true; continue; }
      if (!matches && !unreadable) continue;
      if (!full && !previous.live.some((p) => p.pid === pid && p.start === start)) continue;
      found ||= matches;
      processes.set(pid, { pid, start, parent: Number(fields[1]), matches, unreadable });
    }
  } while (full && incomplete && !found && ++passes < MAX_PASSES);
  const counted = new Set([...processes.values()].filter((p) => p.matches).map((p) => p.pid));
  let changed;
  do {
    changed = false;
    for (const p of processes.values()) if (p.unreadable && !counted.has(p.pid) && counted.has(p.parent)) { counted.add(p.pid); changed = true; }
  } while (changed);
  const live = [...counted].sort((a, b) => a - b).map((pid) => ({ pid, start: processes.get(pid).start }));
  // If the last known process went away, first take a full scan, not a clean cached scan.
  if (!full && !live.length) return scanCustody(root, key, token, { at: -Infinity, live: [] });
  const finished = performance.now();
  const cleanAt = full && !live.length ? (previous?.cleanAt ?? (incomplete ? null : finished)) : null;
  const result = { at: finished, live, cleanAt, settled: !incomplete && cleanAt !== null && finished - cleanAt >= 100, ...(!live.length && incomplete ? { why: 'process list changed during scan' } : {}) };
  custodyCache.set(key, result);
  return result;
}

// What a slot file says now: free, held, reclaimable (its holder and supervisor are confirmed gone and cleanup has
// finished; without a start time see withoutStart), or unverifiable (incomplete metadata or no identity that can prove PID
// reuse). Only reclaimable is taken.
function stateOf(file, slot, env) {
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
  if (!(meta.version === 2 && meta.released === true)) {
    if (meta.start === null) return ended(identityOf(meta), meta.at) ? withoutStart(file, meta) : { state: 'held', meta };
    if (!identityGone({ pid: meta.pid, start: meta.start })) return { state: 'held', meta };
  }
  const supervisor = meta.supervisor;
  if ((supervisor === null || supervisor === undefined) && meta.version === 1) return { state: 'reclaimable', meta };
  if (supervisor != null && (!Number.isInteger(supervisor.pid) || supervisor.pid <= 0 || !Number.isFinite(supervisor.start))) {
    return { state: 'unverifiable', meta, why: 'supervisor identity is unverifiable' };
  }
  // The check tree must be stopped before the slot is free again, including after its supervisor was killed.
  const custody = meta.version === 2 ? custodyState(meta.custody, env) : null;
  if (custody?.why) return { state: 'unverifiable', meta, why: custody.why };
  const live = custody?.live.map((p) => p.pid);
  if ((supervisor && (!identityGone(supervisor) || !groupGone(supervisor.pid))) || (custody && !custody.settled)) return { state: 'held', meta, live, text };
  return { state: 'reclaimable', meta };
}

// A slot without a start time whose holder is gone. Windows records none, and a check there can outlive its killed gate
// unseen, so the slot is taken back only once its file is as old as a waiter waits before it starts beside it (DH-2695).
// The file's time is when the slot was taken; `at` is when the holder arrived in the line. Only a reader on Windows knows
// whether a Windows process still runs. A test command whose recorded command has ended too gives its place back at once
// (DH-2867): what it may have left running is one test too many at most, and an agent's shell often ends such a command.
function withoutStart(file, meta) {
  const { supervisor } = meta;
  if (process.platform === 'win32' && meta.version === 1 && (supervisor == null || ended({ pid: supervisor.pid }, writtenAt(file)))) {
    if (supervisor != null && meta.kind === 'test-command') return { state: 'reclaimable', meta };
    try { if (Date.now() - fs.statSync(file).mtimeMs >= WAIT_LIMIT_MS) return { state: 'reclaimable', meta }; }
    catch (e) { if (e.code === 'ENOENT') return { state: 'free' }; }
  }
  return { state: 'unverifiable', meta, why: 'no start time to distinguish PID reuse' };
}

const sleepSync = (ms) => { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); };

// Windows refuses a file that another process is removing or has open, for a few milliseconds (12 ms at most measured), so
// one step on a slot's or waiter's own file is tried again for up to two seconds (DH-2803). Other systems mean a refusal.
const REFUSALS = new Set(['EPERM', 'EACCES', 'EBUSY']);
export function retryRefused(step) {
  const deadline = performance.now() + 2000;
  for (;;) {
    try { return step(); }
    catch (e) { if (process.platform !== 'win32' || !REFUSALS.has(e.code) || performance.now() >= deadline) throw e; }
    sleepSync(10);
  }
}
const remove = (file) => retryRefused(() => fs.rmSync(file, { force: true }));

export function writeAtomic(file, meta) {
  const tmp = `${file}.${process.pid}.${Math.random().toString(16).slice(2)}.tmp`;
  try {
    fs.writeFileSync(tmp, JSON.stringify(meta, null, 2), { flag: 'wx' });
    retryRefused(() => fs.renameSync(tmp, file));
  } finally {
    try { remove(tmp); } catch {}
  }
}

// Version-2 guards are separate from the legacy reclaim marker, which old readers can remove after a stale read.
export function withSlotGuard(file, action) {
  return withGuard(`${file}.custody-reclaim`, action);
}

// A marker that cannot be parsed was left by a writer that died mid-write (older releases create it empty before
// writing); past this grace it is abandoned, while a younger one may still be filled by a live writer.
export const MARKER_GRACE_MS = 5000;

function withGuard(marker, action, depth = 0) {
  // The marker is written whole: a temporary file is linked into place, so it never exists empty (DH-2208).
  const take = () => {
    const tmp = `${marker}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`;
    try {
      fs.writeFileSync(tmp, JSON.stringify({ pid: process.pid, start: processStart(process.pid), at: new Date().toISOString() }), { flag: 'wx' });
      retryRefused(() => fs.linkSync(tmp, marker));
      return true;
    } catch (e) { if (e.code === 'EEXIST') return false; throw e; }
    finally { try { remove(tmp); } catch {} }
  };
  if (!take()) {
    // shortcut: 16 nested abandoned recovery guards are left for diagnosis, upgrade if this limit is reached.
    if (depth >= 16) return false;
    const recovered = withGuard(`${marker}.reclaim`, () => {
      try {
        let previous = null;
        try { previous = JSON.parse(fs.readFileSync(marker, 'utf8')); } catch (e) { if (e.code) throw e; }
        if (!previous || typeof previous !== 'object') {
          if (Date.now() - fs.statSync(marker).mtimeMs < MARKER_GRACE_MS) return false;
          remove(marker);
          return take();
        }
        // A guard on Windows holds no start time, so there its own time tells that it was left behind.
        if (!(process.platform === 'win32' ? ended(previous, previous.at) : identityGone(previous))) return false;
        remove(marker);
        return take();
      } catch {
        return false;
      }
    }, depth + 1);
    if (!recovered) return false;
  }
  try { return action(); }
  finally { try { remove(marker); } catch {} }
}

// The slot is read again under the marker; only a lock still confirmed reclaimable is removed.
function reclaim(file, slot, log, env, version) {
  const marker = `${file}.${version === 2 ? 'custody-reclaim' : 'reclaim'}`;
  return withGuard(marker, () => {
    const state = stateOf(file, slot, env);
    if (state.state !== 'reclaimable' || state.meta.version !== version) return false;
    remove(file);
    if (state.meta.version === 2) custodyCache.delete(`${env.HB_TEST_PROC_ROOT || '/proc'}:${state.meta.custody}`);
    log(`reclaimed slot ${slot} from ${state.meta.project} (run ${state.meta.run})`);
    return true;
  });
}

// DH-2999: a pump that has just ended its own check with every process of it gives that run's place back, once the recorded
// holder and supervisor are gone. Without a start time (Windows) the place would otherwise stay taken until withoutStart
// allows it; a place with start times is taken back by the next check as always.
export function giveBackStopped(run, env = process.env) {
  const dir = lockDirectory(env), deadline = performance.now() + stopWaitOf(env);
  let names;
  try { names = fs.readdirSync(dir).filter((name) => /^slot-\d+\.lock$/.test(name)); } catch { return; }
  for (const name of names) {
    const file = path.join(dir, name), slot = Number(name.slice(5, -5));
    const mine = () => {
      try {
        const meta = JSON.parse(retryRefused(() => fs.readFileSync(file, 'utf8')));
        return complete(meta, slot) && meta.version === 1 && meta.start === null && meta.run === run ? meta : null;
      } catch { return null; }
    };
    const over = (meta) => ended(identityOf(meta), meta.at) && (meta.supervisor == null || ended(meta.supervisor, writtenAt(file)));
    let meta = mine();
    while (meta && !over(meta) && performance.now() < deadline) { sleepSync(POLL_MS); meta = mine(); }
    if (!meta || !over(meta)) continue;
    // A place that cannot be removed now waits as any killed check's does.
    try { withGuard(`${file}.reclaim`, () => { const now = mine(); if (now && over(now)) remove(file); }); } catch {}
  }
}

function create(file, slot, me) {
  try {
    retryRefused(() => fs.writeFileSync(file, JSON.stringify({ version: me.custody ? 2 : 1, slot, ...me }), { flag: 'wx' }));
    return true;
  } catch (e) {
    if (e.code === 'EEXIST') return false;
    throw e;
  }
}

// Waiters are admitted in arrival order (DH-1484): each records its arrival in the slot folder and tries the slots only
// when no live earlier waiter is left. Builders before this rule write no record and still take any free slot. A waiter
// records the top slot it may take as its limit (DH-1673) and, while earlier waiters wait, may take a free slot above
// every earlier waiter's limit.
// A long check (not `short`) leaves the top slot for short checks once the limit is 2 or more (DH-1667), so a quick check
// never waits behind whole suites; a long waiter records limit-1, so a short waiter behind it may take the top slot.
const topSlot = (limit, short) => (short || limit < 2 ? limit : limit - 1);
const keptFor = (limit, top) => (top < limit ? `; slot ${limit} is kept for short checks` : '');
// DH-2346: landing checks (an hb lane check, an integration host check) together hold at most one long slot fewer than
// there are, so builds keep a long slot while a landing runs; below a limit of 3 the single long slot stays theirs.
const LANDING = new Set(['lane', 'landing']);
const landingCap = (limit, kind, short) => (LANDING.has(kind) && !short && topSlot(limit, false) >= 2 ? topSlot(limit, false) - 1 : null);
const ARRIVAL = /^wait-(\d+)-\d+-[0-9a-f]+\.json$/;

// The cause of DH-1755: the wall clock can repeat a millisecond or step back between two arrivals (a loaded host's clock is
// corrected in steps), and a tie fell to the random suffix, so a later waiter could sort ahead. Each arrival is therefore
// placed after every recorded one.
function arrive(dir, me, limit, cap) {
  let at = Date.now();
  for (const name of fs.readdirSync(dir)) { const match = ARRIVAL.exec(name); if (match) at = Math.max(at, Number(match[1]) + 1); }
  const file = path.join(dir, `wait-${at}-${me.pid}-${randomBytes(6).toString('hex')}.json`);
  writeAtomic(file, { pid: me.pid, start: me.start, project: me.project, run: me.run, at, limit, ...(cap && { kind: me.kind, cap }) });
  return file;
}

// The number of live waiters that arrived before this one, by arrival time and then file name, and the highest limit
// among them; a record without a limit counts as the machine limit. A record whose process is confirmed gone leaves
// the line and is removed; an unreadable or incomplete record cannot hold it. A landing held back by its cap does not
// hold back a waiter that is not a landing; later landings keep their place behind it (DH-2346).
function aheadOf(dir, mine, env, landing) {
  const name = path.basename(mine);
  const at = Number(ARRIVAL.exec(name)[1]);
  let ahead = 0, above = 0, machine, landings;
  for (const other of fs.readdirSync(dir)) {
    const match = ARRIVAL.exec(other);
    if (!match || Number(match[1]) > at || (Number(match[1]) === at && other >= name)) continue;
    const file = path.join(dir, other);
    let record;
    try { record = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { continue; }
    if (!Number.isInteger(record?.pid) || record.pid <= 0) continue;
    if (ended(record, record.at)) { try { fs.rmSync(file, { force: true }); } catch {} continue; }
    if (!landing && Number.isInteger(record.cap) && record.cap > 0 && (landings ??= landingsHeld(dir, env)).size >= record.cap) continue;
    ahead++;
    above = Math.max(above, Number.isInteger(record.limit) && record.limit > 0 ? record.limit : (machine ??= heavyCheckSettings({ ...env, HB_HEAVY_CHECKS: '' }).limit));
  }
  return { ahead, above };
}

// A held record is a landing by its kind; a record with no kind (releases before DH-2304) is one when its run is an
// `hb lane check`, named `lane-<time>-<hex>` (DH-2363).
const isLanding = (meta) => (meta && 'kind' in meta ? LANDING.has(meta.kind) : typeof meta?.run === 'string' && meta.run.startsWith('lane-'));

// The slots held by landing checks machine-wide: slot number to its state.
function landingsHeld(dir, env) {
  const held = new Map();
  for (const file of fs.readdirSync(dir)) {
    const n = Number(/^slot-(\d+)\.lock$/.exec(file)?.[1]);
    if (!n) continue;
    const state = stateOf(path.join(dir, file), n, env);
    if (state.state === 'held' && isLanding(state.meta)) held.set(n, state);
  }
  return held;
}

// One admission pass: the place in line, then a free slot unless the landing cap holds this waiter back; a held-back
// landing names the long slot it leaves to builds, and ends proven leftovers in the slots that hold it back (DH-3163).
function admit(dir, mine, me, top, cap, context) {
  const line = aheadOf(dir, mine, context.env, LANDING.has(me.kind));
  const landings = cap ? landingsHeld(dir, context.env) : null;
  const capped = landings?.size >= cap, { pending } = context;
  // A slot is watched only while it holds this waiter back without a break; after one its grace starts anew.
  for (const n of pending.keys()) if (capped !== context.capped || (capped && !landings.has(n))) pending.delete(n);
  context.capped = capped;
  if (capped) {
    if (process.platform === 'linux') for (const [n, state] of landings) cleanOrphans(path.join(dir, slotName(n)), n, state, context, 0);
    let n = 1;
    while (n < top && landings.has(n)) n++;
    return { ahead: line.ahead, capped: `; slot ${n} is kept for build checks while another landing check runs` };
  }
  return { ahead: line.ahead, capped: '', got: scan(dir, top, me, context, line.ahead ? line.above + 1 : 1) };
}

// The place a run's check waits for (DH-2857): { since, holders: [{ run, project }] } from the live waiter that arrived first
// and the held slots it may take, or null when none waits or the folder cannot be read. It only reads the files.
export function waitOf(run, env = process.env) {
  const dir = lockDirectory(env);
  try {
    let first = null;
    const names = fs.readdirSync(dir);
    for (const name of names.filter((n) => ARRIVAL.test(n))) {
      let record;
      try { record = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8')); } catch { continue; }
      if (record?.run === run && Number.isInteger(record.pid) && !ended(record, record.at) && !(first?.at <= record.at)) first = record;
    }
    if (!first) return null;
    const holders = [];
    for (const n of names.map((name) => Number(/^slot-(\d+)\.lock$/.exec(name)?.[1])).filter((n) => n && !(n > first.limit)).sort((a, b) => a - b)) {
      const { state, meta } = stateOf(path.join(dir, slotName(n)), n, env);
      if (state === 'held') holders.push({ run: meta.run, project: path.basename(typeof meta.checkout === 'string' && meta.checkout ? meta.checkout : meta.project) });
    }
    return { since: new Date(first.at).toISOString(), holders };
  } catch { return null; }
}

const place = (ahead) => (ahead ? `; ${ahead} waiter${ahead === 1 ? '' : 's'} ahead in line` : '');

// A released slot can still have a live holder. Cleanup needs proof of both deaths.
const gone = (owner) => Number.isSafeInteger(owner?.start) && owner.start >= 0
  && Number.isInteger(owner.pid) && owner.pid > 0 && owner.pid <= 0x7fffffff && identityGone(owner);

function finishWait(mine, { reports, log }) {
  if (mine) try { remove(mine); } catch {}
  for (const { run, targets } of reports.values()) {
    const stopped = [], signalled = [];
    for (const target of targets.values()) (gone(target) ? stopped : signalled).push(target.pid);
    const result = [];
    if (stopped.length) result.push(`stopped pid ${stopped.join(', ')}`);
    if (signalled.length) result.push(`signalled pid ${signalled.join(', ')}`);
    log(`cleanup for run ${run} ${result.join('; ')}`);
  }
}

function cleanOrphans(file, slot, state, { pending, reports, env }, pass) {
  const { meta, live, text } = state;
  if (!live?.length || !gone(meta) || !gone(meta.supervisor)) return pending.delete(slot);
  let entry = pending.get(slot);
  if (entry?.text !== text) {
    entry = { text, since: performance.now(), terms: new Map() };
    pending.set(slot, entry);
  }
  if (pass > 0) return; // Check eligibility on every pass, enumerate helpers once per poll.
  const grace = /^\d+$/.test(env.HB_TEST_ORPHAN_GRACE_MS ?? '') ? Number(env.HB_TEST_ORPHAN_GRACE_MS) : 10000;
  if (performance.now() - entry.since < grace) return;
  // The custody cache follows known PIDs and can miss helpers born during the grace period.
  const root = env.HB_TEST_PROC_ROOT || '/proc';
  const helpers = scanCustody(root, `${root}:${meta.custody}`, meta.custody).live;
  if (!helpers.length) return pending.delete(slot);
  for (const { pid, start } of helpers) {
    if (!Number.isInteger(pid) || pid <= 0 || pid > 0x7fffffff) continue;
    const sent = entry.terms.get(pid);
    const escalate = sent?.start === start;
    if (escalate && performance.now() - sent.at < 5000) continue;
    try {
      const valid = withSlotGuard(file, () => {
        if (fs.readFileSync(file, 'utf8') !== text || !gone(meta) || !gone(meta.supervisor)) return false;
        try {
          if (processStart(pid) !== start) return true;
          const environment = fs.readFileSync(`/proc/${pid}/environ`).toString();
          if (!hasCustody(environment, meta.custody) || processStart(pid) !== start) return true;
          process.kill(pid, escalate ? 'SIGKILL' : 'SIGTERM');
          if (!reports.has(text)) reports.set(text, { run: meta.run, targets: new Map() });
          reports.get(text).targets.set(pid, { pid, start });
          entry.terms.set(pid, { start, at: escalate ? Infinity : performance.now() });
        } catch { /* An unreadable or unsignalled process stays subject to ordinary custody. */ }
        return true;
      });
      if (!valid) return pending.delete(slot);
    } catch { return pending.delete(slot); }
  }
}

// Finds a free slot, reclaiming stale ones. Several passes let a contender retry a slot another contender took in the
// same pass.
function scan(dir, limit, me, context, from = 1) {
  const { log, env, pending } = context;
  for (const slot of pending.keys()) if (slot < from) pending.delete(slot);
  for (let pass = 0; pass < 4; pass++) {
    for (let n = from; n <= limit; n++) {
      const file = path.join(dir, slotName(n));
      if (create(file, n, me)) return { slot: n, file };
      const state = stateOf(file, n, env);
      if (process.platform === 'linux') cleanOrphans(file, n, state, context, pass);
      if (state.state === 'reclaimable' && reclaim(file, n, log, env, state.meta.version) && create(file, n, me)) return { slot: n, file };
    }
  }
  return null;
}

// The occupied slots as report text, whether one of them cannot be proven free or held (unverifiable), and who holds
// them as run records may name them (DH-2304): the holder's kind and whether it works in this project's checkout.
function holdersOf(dir, limit, env, checkout) {
  const held = [], heldBy = [];
  let unverifiable = false;
  for (let n = 1; n <= limit; n++) {
    const state = stateOf(path.join(dir, slotName(n)), n, env);
    if (state.state === 'held' && state.meta) {
      held.push(`${state.meta.project} (run ${state.meta.run}${state.live?.length ? `; custody held by pid ${state.live.join(', ')}` : ''})`);
      heldBy.push(holderOf(state.meta, checkout));
    } else if (state.state === 'unverifiable') { unverifiable = true; held.push(`slot ${n} (unverifiable: ${state.why})`); }
  }
  return { text: held.length ? `held by ${held.join(', ')}` : 'another contender holds the open slot', unverifiable, heldBy };
}

// A marker from a release before DH-2304 names no kind. Only `this`, `other` or `unknown` leaves this module, never a path.
const KINDS = new Set(['build', 'groom', 'rerun', 'conflict', 'lane', 'landing', 'acceptance', 'test-command']);
const holderOf = (meta, checkout) => ({
  kind: KINDS.has(meta.kind) ? meta.kind : 'unknown',
  project: typeof meta.checkout !== 'string' || typeof checkout !== 'string' ? 'unknown' : meta.checkout === checkout ? 'this' : 'other',
});

// The project's main checkout, read from its `.git` without a git process: a folder is the project itself, a `gitdir:` file
// (a worktree) points at a folder whose `commondir` names the main `.git`. Anything else, a submodule's file included, is null.
export function checkoutOf(project) {
  const real = (p) => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } };
  try {
    const dotGit = path.join(project, '.git');
    if (fs.statSync(dotGit).isDirectory()) return real(project);
    const gitdir = /^gitdir:\s*(.+?)\s*$/m.exec(fs.readFileSync(dotGit, 'utf8'))?.[1];
    if (!gitdir) return null;
    const own = path.resolve(project, gitdir);
    const common = fs.readFileSync(path.join(own, 'commondir'), 'utf8').trim();
    return common ? real(path.dirname(path.resolve(own, common))) : null;
  } catch { return null; }
}

const span = (ms) => (ms >= 60000 ? `${Math.round(ms / 60000)} minutes` : `${ms} ms`);
const seconds = (ms) => (Math.round(ms / 100) / 10).toFixed(1);

const defaultLog = (text) => console.error(`heavy checks: ${text}`);

// HB_TEST_HEAVY_CHECK_WAIT_MS shortens the report interval in tests; production uses WAIT_LIMIT_MS.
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
  const settings = heavyCheckSettings(env, options.project);
  for (const note of settings.notes) log(note);
  return { env, log, settings, pending: new Map(), reports: new Map(), project: options.project ?? process.cwd(), waitLimitMs: waitLimitOf(options, env), stopWaitMs: stopWaitOf(env), pollMs: options.pollMs ?? POLL_MS };
}

const identityOf = (meta) => ({ pid: meta.pid, start: meta.start });

// The holder of one slot, or an idle holder when the limit is off, storage is unusable, or a slot cannot be verified.
function holderFor({ slot, file, meta, waitedMs, waitLimitMs, stopWaitMs, log, env, heldBy }) {
  let own = { ...meta };
  let abandoned = false;
  const stillMine = () => {
    if (!file) return null;
    let current;
    try { current = JSON.parse(retryRefused(() => fs.readFileSync(file, 'utf8'))); } catch { return null; }
    if (!complete(current, slot)) return null;
    return current.pid === own.pid && current.start === own.start && current.custody === own.custody ? current : null;
  };
  const h = {
    slot,
    file,
    log,
    waitedMs,
    stopWaitMs,
    fallback: slot === null,
    ...(heldBy && { heldBy }),
    get pid() { return own.pid; },
    get start() { return own.start; },
    get custody() { return own.custody ?? null; },
    env,
    // Records the supervisor's identity before the supervisor starts the check, so a killed gate leaves a slot whose
    // check tree can still be found and confirmed stopped. On failure the check runs without custody, and an
    // unremovable slot is left untouched for a later contender.
    supervise(identity, required = false) {
      if (!file) return true;
      const drop = (why) => {
        if (required) { log(`${why}. Stopping the named command with its slot held`); return false; }
        if (stillMine()) { try { remove(file); } catch {} }
        abandoned = fs.existsSync(file);
        log(`${why}${abandoned ? '; the slot was kept' : ''}; the check runs without a slot`);
        return false;
      };
      if (!Number.isInteger(identity?.pid) || identity.pid <= 0) return drop(`no check supervisor identity to record in slot ${slot}`);
      const current = stillMine();
      if (!current) { log(`slot ${slot} is no longer held by this run; its check runs without a slot`); return false; }
      own = { ...current, supervisor: { pid: identity.pid, start: identity.start } };
      try { writeAtomic(file, own); return true; }
      catch (e) { return drop(`cannot record the check supervisor in slot ${slot}: ${e.message}`); }
    },
    releaseSync() { return abandoned ? false : release(h, stillMine); },
    // The same blocking sleep as releaseSync: awaiting a timer here would let the gate's other work run mid-release.
    async release() { return h.releaseSync(); },
  };
  return h;
}

function idleHolder(waitedMs, fallback, log, heldBy) {
  return {
    slot: null, file: null, custody: null, waitedMs, fallback, ...(heldBy && { heldBy }),
    supervise: () => true,
    releaseSync: () => true,
    release: async () => true,
  };
}

// True once this run's supervisor and its process group are both confirmed gone. The wait is bounded: an unconfirmed
// tree keeps the slot rather than freeing it while a check may still run.
function treeStopped(supervisor, current, { file, env }) {
  if (supervisor && (!ended(supervisor, writtenAt(file)) || !groupGone(supervisor.pid, writtenAt(file)))) return false;
  return current.version !== 2 || custodyState(current.custody, env).settled;
}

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
  if (supervisor || current.version === 2) {
    const deadline = performance.now() + h.stopWaitMs;
    let stopped = treeStopped(supervisor, current, h);
    while (!stopped && performance.now() < deadline) {
      sleepSync(Math.min(POLL_MS, Math.max(deadline - performance.now(), 1)));
      stopped = treeStopped(supervisor, current, h);
    }
    if (!stopped) {
      let live = [], why = '';
      if (current.version === 2) {
        const custody = custodyState(current.custody, h.env);
        live = custody.live.map((p) => p.pid);
        why = custody.why ? `; ${custody.why}` : '';
        try { if (stillMine()) writeAtomic(h.file, { ...current, released: true }); }
        catch (e) { h.log?.(`slot ${h.slot} could not be marked released: ${e.message}`); }
      }
      h.log?.(`slot ${h.slot} kept; the check tree of ${current.project} (run ${current.run}) is not confirmed stopped${live.length ? `; live: pid ${live.join(', ')}` : ''}${why}`);
      return false;
    }
  }
  if (!stillMine()) return false;
  remove(h.file);
  if (current.version === 2) custodyCache.delete(`${h.env.HB_TEST_PROC_ROOT || '/proc'}:${current.custody}`);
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
    short: options.short === true,
    // DH-2304: what kind of work holds the slot and the main checkout it works in; older readers ignore both.
    kind: String(options.kind ?? 'unknown'),
    checkout: checkoutOf(String(options.project ?? process.cwd())),
    ...(process.platform === 'linux' ? { custody: randomBytes(16).toString('hex') } : {}),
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

// Named commands need both places at once. Keep the two orphan watches across polls. Never join
// the machine queue while a pool is full, or keep a pool slot while a check holding the machine needs it.
export function poolAttempt({ project, env, dir, limit, inherited }) {
  const options = { project, env, run: `slot-${process.pid}`, kind: 'test-command' };
  const shared = settingsOf(options), pool = { ...shared, pending: new Map(), reports: new Map() };
  const me = myIdentity(options);
  const machine = inherited ? 0 : topSlot(shared.settings.limit, false);
  const groups = [{ context: pool, dir, top: limit }];
  if (machine) groups.push({ context: shared, dir: lockDirectory(env), top: machine });
  return () => {
    me.at = new Date().toISOString();
    const held = [];
    let admitted = false;
    try {
      for (const { context, dir, top } of groups) {
        let mine;
        try {
          mine = arrive(dir, me, top, null);
          const { got } = admit(dir, mine, me, top, null, context);
          if (!got) {
            const holders = [];
            for (let n = 1; n <= top; n++) {
              const state = stateOf(path.join(dir, slotName(n)), n, env);
              const { meta, live } = state;
              // Windows cannot compare start ticks. A known child still occupies the place after its wrapper dies.
              const child = meta?.supervisor?.pid;
              const supervising = process.platform === 'win32' && child && !groupGone(child, writtenAt(path.join(dir, slotName(n))));
              if (state.state === 'unverifiable' && !supervising) return { busy: 'uncertain', holders: [] };
              if (meta) holders.push({ pid: live?.[0] ?? child ?? meta.pid, at: meta.at });
            }
            return { busy: context === pool ? 'pool' : 'machine', holders };
          }
          held.push(got);
        } finally { finishWait(mine, context); }
      }
      const places = held.map((got) => holderFor({ ...got, meta: me, env, log: shared.log, stopWaitMs: shared.stopWaitMs }));
      admitted = true;
      return { places, machine: machine ? shared.settings.limit : 0 };
    } finally {
      // No program has started and this process is still the live holder of every provisional lock.
      if (!admitted) for (const got of held) remove(got.file);
    }
  };
}

export async function acquireHeavyCheck(options = {}) {
  const context = settingsOf(options);
  const { env, log, settings, waitLimitMs, stopWaitMs, pollMs } = context;
  if (settings.limit === 0) return idleHolder(0, false, log);
  const { dir, error } = openDirectory(context);
  if (error) return idleHolder(0, true, log);
  const me = myIdentity(options);
  const started = performance.now();
  let announced = false, nextReport = waitLimitMs, mine = null, heldBy;
  const top = topSlot(settings.limit, options.short === true), kept = keptFor(settings.limit, top);
  const cap = landingCap(settings.limit, me.kind, options.short === true);
  try {
    for (;;) {
      let got, ahead, capped;
      try {
        mine ??= arrive(dir, me, top, cap);
        // Only slots above every earlier waiter's limit are open while that waiter waits (DH-1673).
        ({ got, ahead, capped } = admit(dir, mine, me, top, cap, context));
      } catch (e) {
        log(`cannot use coordination storage ${dir}: ${e.message}; running without a slot`);
        return idleHolder(Math.round(performance.now() - started), true, log);
      }
      const waited = Math.round(performance.now() - started);
      if (got) {
        if (announced) log(`slot ${got.slot} admitted after ${seconds(waited)} s`);
        return holderFor({ ...got, meta: me, waitedMs: waited, waitLimitMs, stopWaitMs, log, env: context.env, heldBy });
      }
      if (!announced) {
        // The holders the first blocked pass found are what this wait remembers (DH-2304).
        const holders = holdersOf(dir, settings.limit, context.env, me.checkout);
        heldBy = holders.heldBy;
        log(`waiting for a slot; ${holders.text}; waiting until a slot is free${place(ahead)}${kept}${capped}`);
        announced = true;
      }
      if (waited >= nextReport) {
        const holders = holdersOf(dir, settings.limit, context.env);
        // A live holder ends with its check; a slot that cannot be proven free or held would block every build forever.
        if (holders.unverifiable) {
          log(`still waiting after ${span(nextReport)}; ${holders.text}; running without a slot`);
          return idleHolder(waited, true, log, heldBy);
        }
        log(`still waiting after ${span(nextReport)}; ${holders.text}; waiting until a slot is free${place(ahead)}${kept}${capped}`);
        nextReport += Math.max(waitLimitMs, pollMs);
      }
      await new Promise((resolve) => setTimeout(resolve, Math.min(pollMs, nextReport - waited)));
    }
  } finally { finishWait(mine, context); }
}

export function acquireHeavyCheckSync(options = {}) {
  const context = settingsOf(options);
  const { log, settings, waitLimitMs, stopWaitMs, pollMs } = context;
  if (settings.limit === 0) return idleHolder(0, false, log);
  const { dir, error } = openDirectory(context);
  if (error) return idleHolder(0, true, log);
  const me = myIdentity(options);
  const started = performance.now();
  let announced = false, nextReport = waitLimitMs, mine = null, heldBy;
  const top = topSlot(settings.limit, options.short === true), kept = keptFor(settings.limit, top);
  const cap = landingCap(settings.limit, me.kind, options.short === true);
  try {
    for (;;) {
      let got, ahead, capped;
      try {
        mine ??= arrive(dir, me, top, cap);
        // Only slots above every earlier waiter's limit are open while that waiter waits (DH-1673).
        ({ got, ahead, capped } = admit(dir, mine, me, top, cap, context));
      } catch (e) {
        log(`cannot use coordination storage ${dir}: ${e.message}; running without a slot`);
        return idleHolder(Math.round(performance.now() - started), true, log);
      }
      const waited = Math.round(performance.now() - started);
      if (got) {
        if (announced) log(`slot ${got.slot} admitted after ${seconds(waited)} s`);
        return holderFor({ ...got, meta: me, waitedMs: waited, waitLimitMs, stopWaitMs, log, env: context.env, heldBy });
      }
      if (!announced) {
        // The holders the first blocked pass found are what this wait remembers (DH-2304).
        const holders = holdersOf(dir, settings.limit, context.env, me.checkout);
        heldBy = holders.heldBy;
        log(`waiting for a slot; ${holders.text}; waiting until a slot is free${place(ahead)}${kept}${capped}`);
        announced = true;
      }
      if (waited >= nextReport) {
        const holders = holdersOf(dir, settings.limit, context.env);
        // A live holder ends with its check; a slot that cannot be proven free or held would block every build forever.
        if (holders.unverifiable) {
          log(`still waiting after ${span(nextReport)}; ${holders.text}; running without a slot`);
          return idleHolder(waited, true, log, heldBy);
        }
        log(`still waiting after ${span(nextReport)}; ${holders.text}; waiting until a slot is free${place(ahead)}${kept}${capped}`);
        nextReport += Math.max(waitLimitMs, pollMs);
      }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Math.min(pollMs, nextReport - waited));
    }
  } finally { finishWait(mine, context); }
}

// A test runner by its command line (DH-2304): Node's --test, bun test, pytest, go test, cargo test, jest or vitest. `hb slot`
// in front of one is not a run itself (DH-2867): it may still wait, and the command it starts is a process of its own.
const SLOT_COMMAND = /(^|[\s/\\])hb(\.mjs)? slot /;
const RUNNER_TOOLS = /^(pytest|py\.test|jest|vitest)(\.[cm]?js)?$/;
function isTestRunner(args) {
  if (SLOT_COMMAND.test(args.join(' '))) return false;
  const tool = path.basename(args[0] ?? '').replace(/\.exe$/i, '');
  if (/^node(js)?$/.test(tool) && args.includes('--test')) return true;
  if (['bun', 'go', 'cargo'].includes(tool) && args[1] === 'test') return true;
  return args.some((a, i) => RUNNER_TOOLS.test(path.basename(a)) || (a === '-m' && args[i + 1] === 'pytest'));
}

// What else ran when a build check was admitted (DH-2304): the other held slots, as { kind, project }, and the test runs on
// the machine, once per process tree, split by whether they run under a held slot. A process that vanished or whose command
// line cannot be read is skipped; one whose environment cannot be read counts as outside a slot. null only when the
// process list cannot be read. It names no path, command line or environment value.
export function machineSnapshot({ env = process.env, project = process.cwd(), pid = process.pid, ps = macPs,
  environment = (id) => ps(['eww', '-p', String(id), '-o', 'command=']) } = {}) {
  const parents = new Map(), runners = new Map();
  if (ps && !env.HB_TEST_PROC_ROOT) {
    const rows = ps(['-A', '-ww', '-o', 'pid=', '-o', 'ppid=', '-o', 'command=']);
    if (!rows) return null;
    for (const row of rows.trim().split('\n')) {
      const [id, parent, ...args] = row.trim().split(/\s+/);
      if (!/^\d+$/.test(id)) continue;
      parents.set(Number(id), Number(parent));
      if (isTestRunner(args)) runners.set(Number(id), environment(Number(id))?.split(/\s+/).includes(`${ADMITTED_ENV}=1`) ?? false);
    }
  } else {
    if (process.platform !== 'linux' && !env.HB_TEST_PROC_ROOT) return null;
    const root = env.HB_TEST_PROC_ROOT || '/proc';
    let names;
    try { names = fs.readdirSync(root).filter((name) => /^\d+$/.test(name)); } catch { return null; }
    for (const name of names) {
      let args;
      try { args = fs.readFileSync(path.join(root, name, 'cmdline')).toString().split('\0').filter(Boolean); } catch { continue; }
      try {
        const stat = fs.readFileSync(path.join(root, name, 'stat'), 'utf8');
        parents.set(Number(name), Number(stat.slice(stat.lastIndexOf(')') + 2).trim().split(/\s+/)[1]));
      } catch { /* no parent known: it starts its own tree */ }
      if (!isTestRunner(args)) continue;
      let inSlot = false;
      try { inSlot = fs.readFileSync(path.join(root, name, 'environ')).toString().split('\0').includes(`${ADMITTED_ENV}=1`); } catch {}
      runners.set(Number(name), inSlot);
    }
  }
  // This process's own ancestors are not other runs; a runner under another runner belongs to that runner's tree.
  const mine = new Set();
  for (let p = pid; Number.isInteger(p) && p > 0 && !mine.has(p); p = parents.get(p)) mine.add(p);
  const underRunner = (p) => { for (let q = parents.get(p), seen = 0; Number.isInteger(q) && q > 0 && seen < 4096; q = parents.get(q), seen++) if (runners.has(q)) return true; return false; };
  const suites = { inSlots: 0, outside: 0 };
  for (const [p, inSlot] of runners) if (!mine.has(p) && !underRunner(p)) suites[inSlot ? 'inSlots' : 'outside']++;
  const holders = [];
  const checkout = checkoutOf(project);
  try {
    const dir = lockDirectory(env);
    for (const file of fs.readdirSync(dir)) {
      const n = Number(/^slot-(\d+)\.lock$/.exec(file)?.[1]);
      if (!n) continue;
      const state = stateOf(path.join(dir, file), n, env);
      if (state.state === 'held' && state.meta && state.meta.pid !== pid) holders.push(holderOf(state.meta, checkout));
    }
  } catch { /* no slot folder: no holders */ }
  return { holders, suites };
}
