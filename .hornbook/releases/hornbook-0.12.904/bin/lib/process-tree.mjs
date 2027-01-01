// Ends a process hb started, and what that process started that is still reachable from it (DH-154). Two copies of
// this file are shipped, byte-identical: components/backlog/lib (src and jev.mjs) and components/workflows/.shared (gate.mjs).
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const WINDOWS = process.platform === 'win32';
// Linux: a child started detached leads its own process group, so one signal reaches everything it started.
export const DETACHED = !WINDOWS;
export const STOP_SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP', ...(WINDOWS ? ['SIGBREAK'] : [])];

// Keep ps outside the supervisor's group so the scan never counts itself.
export function readPs(args) {
  const result = spawnSync('/bin/ps', args, {
    encoding: 'utf8', windowsHide: true, detached: true, timeout: 2000, maxBuffer: 8 * 1024 * 1024,
    env: { LC_ALL: 'C', TZ: 'UTC' },
  });
  return result.status === 0 ? result.stdout : null;
}

export function psGroupMembers() {
  const rows = readPs(['-A', '-o', 'pid=', '-o', 'pgid=', '-o', 'state=']);
  if (!rows) return null;
  const members = [];
  for (const line of rows.trim().split('\n')) {
    const [pid, group, state] = line.trim().split(/\s+/);
    if (!state || !/^\d+$/.test(pid) || !/^\d+$/.test(group)) return null;
    if (Number(group) === process.pid && Number(pid) !== process.pid && !/^[ZX]/.test(state)) members.push(Number(pid));
  }
  return members;
}

// The running processes of this computer, pid -> { parent, group, start }; null where they cannot be read (DH-2931). An
// ended process that nobody has collected is not among them. macOS tells the start to the second, Linux in clock ticks.
export function readProcesses() {
  const table = new Map();
  const add = (pid, state, parent, group, start) => { if (!/^[ZX]/.test(state)) table.set(Number(pid), { parent: Number(parent), group: Number(group), start }); };
  if (process.platform === 'linux') {
    let names;
    try { names = fs.readdirSync('/proc'); } catch { return null; }
    for (const pid of names) {
      if (!/^\d+$/.test(pid)) continue;
      try {
        const stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
        const field = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
        add(pid, field[0], field[1], field[2], field[19]);
      } catch { /* it ended while the list was read */ }
    }
  } else {
    const rows = readPs(['-A', '-o', 'pid=', '-o', 'state=', '-o', 'ppid=', '-o', 'pgid=', '-o', 'lstart=']) ?? '';
    for (const [, ...row] of rows.matchAll(/^\s*(\d+)\s+(\S+)\s+(\d+)\s+(\d+)\s+(.*\S)\s*$/gm)) add(...row);
  }
  return table.size ? table : null;
}

// Keep all seven fractional digits from .NET. Date only validates the calendar portion.
export function windowsCreation(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{7}Z$/.test(value) || value <= '1601-01-01T00:00:00.0000000Z') return false;
  const ms = value.slice(0, 23) + 'Z';
  return Number.isFinite(Date.parse(ms)) && new Date(ms).toISOString() === ms;
}

const runWindowsProbe = (shell, args, options) => spawnSync(shell, args, { ...options, windowsHide: true });
const selfCreation = new WeakMap();
export function windowsStart(pid, { systemRoot = process.env.SystemRoot, probe = runWindowsProbe, timeout = 30000 } = {}) {
  if (!Number.isInteger(pid) || pid <= 0 || pid > 0x7fffffff || !/^[A-Za-z]:[\\/]/.test(systemRoot)) return null;
  if (pid === process.pid && selfCreation.has(probe)) return selfCreation.get(probe);
  if (!(timeout >= 1)) return null;
  const cwd = path.win32.join(systemRoot, 'System32');
  const shell = path.win32.join(cwd, 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const script = `$ErrorActionPreference='Stop'; $p=[System.Diagnostics.Process]::GetProcessById(${pid}); [Console]::WriteLine(('{0} {1}' -f $p.Id,$p.StartTime.ToUniversalTime().ToString('o')))`;
  const r = probe(shell, ['-NoProfile', '-NonInteractive', '-Command', script], {
    cwd, encoding: 'utf8', windowsHide: true, timeout: Math.min(30000, Math.floor(timeout)),
  });
  if (r.error || r.signal || r.status !== 0 || r.stderr || typeof r.stdout !== 'string') return null;
  const [, id, identity] = /^(\d+) (\S+)\r?\n?$/.exec(r.stdout) ?? [];
  if (id !== String(pid) || !windowsCreation(identity)) return null;
  if (pid === process.pid) selfCreation.set(probe, identity);
  return identity;
}

// Windows gives the number of an ended program to a new one within seconds, and a process that answers a signal is then not
// the one a record names. This module's reader of start times; a test puts its own in place.
export const startTimes = { system: () => process.platform, read: (pid) => windowsStart(pid, { timeout: 10_000 }), now: () => performance.now(), kept: new Map() };
// A record's time and a start come from the same clock but are not written at the same moment.
const START_MARGIN_MS = 2000;
// A start is a start of PowerShell away, so waiting asks for it once a minute and not at every look.
const START_KEPT_MS = 60_000;

// Whether `pid` now belongs to a program that started after `since`, the time (milliseconds or text) its record was written
// (DH-3205). Only a yes proves something: a free number, a start or time that cannot be read and every other system answer no.
// What is kept is the start, never the answer, because a newer record may name the same number.
export function laterProgram(pid, since) {
  const at = typeof since === 'string' ? Date.parse(since) : since;
  if (startTimes.system() !== 'win32' || !Number.isFinite(at) || !Number.isInteger(pid) || pid <= 0) return false;
  const { kept, now } = startTimes;
  try { process.kill(pid, 0); } catch (e) { if (e.code === 'ESRCH') { kept.delete(pid); return false; } }
  const later = () => kept.get(pid)?.start > at + START_MARGIN_MS;
  if (later()) return true;
  if (!(now() - kept.get(pid)?.read < START_KEPT_MS)) kept.set(pid, { start: Date.parse(startTimes.read(pid)?.replace(/(\.\d{3})\d*Z$/, '$1Z')), read: now() });
  return later();
}

// What `root` and the process group it leads have started outside that group, such as a test server started detached.
// A process is signalled only while its number and start time are the ones an earlier read gave, so a freed number is
// never taken for it; without a list nothing is signalled. send(signal) reads the list twice and signals at once: call it
// before root's own group is signalled, because a process whose parent has ended is no longer found. `running` says
// whether root still runs; once it does not, its number counts only as that of the group it led.
export function outsideGroup(root, { running = () => true, read = readProcesses } = {}) {
  const own = new Map(); // pid -> start time, as first read
  // The groups and processes to signal: those an earlier look found and this one proves. Then it adds the new ones.
  const look = () => {
    const table = read() ?? new Map();
    const proven = (pid) => own.has(pid) && own.get(pid) === table.get(pid)?.start;
    // A group keeps its number while a member lives, also after the descendant that led it has ended.
    const led = (group) => own.has(group) && (proven(group) || !table.has(group));
    const found = new Set();
    for (const pid of own.keys()) {
      const group = table.get(pid)?.group;
      if (pid !== root && group !== root && proven(pid)) found.add(led(group) ? -group : pid);
    }
    const ours = (pid, p) => pid === root ? running()
      : (p.group === root ? running() || !table.has(root) : proven(p.group)) || proven(p.parent);
    for (let size = -1; size !== own.size;) {
      size = own.size;
      for (const [pid, p] of table) if (!own.has(pid) && ours(pid, p)) own.set(pid, p.start);
    }
    return found;
  };
  return {
    send(signal) {
      look();
      for (const target of look()) { try { process.kill(target, signal); } catch { /* it ended */ } }
    },
    left: () => look().size > 0,
  };
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const running = (child) => child.exitCode === null && child.signalCode === null;
const groupAlive = (pid) => { try { process.kill(-pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
// Polls every 100 ms for at most ms; a wait is bounded, so a process that never ends cannot hold the caller.
async function waitFor(done, ms) {
  for (let t = 0; t < ms && !done(); t += 100) await sleep(100);
}

// Ends the process a caller started (a ChildProcess) and its tree. Windows: taskkill /T /F, with no wait beyond 3 s for the
// root to go. Linux and macOS: SIGTERM to the process group, to the running process and to the proven descendants outside
// that group (outsideGroup), then SIGKILL after graceMs while anything is left. graceMs 0 sends SIGKILL before the returned
// promise exists. Never throws; a process that has already ended is left alone, and one that has ended no longer names its
// pid, so only its group, with what its members started, is signalled while that group exists. A number returns false and
// signals nothing: a freed pid can name an unrelated program, so a number cannot prove that hb started it. `read` stands in
// for readProcesses in a test.
export async function endTree(target, { graceMs = 3000, read } = {}) {
  const child = typeof target === 'object' && target !== null ? target : null;
  if (!child) return false;
  const pid = child.pid;
  if (!Number.isInteger(pid) || pid <= 0) return;
  try {
    if (WINDOWS) {
      if (!running(child)) return;
      spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true, timeout: 10000 });
      await waitFor(() => !running(child), 3000);
      return;
    }
    const outside = outsideGroup(pid, { running: () => running(child), read });
    const send = (sig) => {
      outside.send(sig);
      if (groupAlive(pid)) { try { process.kill(-pid, sig); } catch { /* the group ended */ } }
      if (running(child)) { try { process.kill(pid, sig); } catch { /* gone */ } }
    };
    const left = () => groupAlive(pid) || running(child) || outside.left();
    if (graceMs <= 0) return send('SIGKILL');
    send('SIGTERM');
    await waitFor(() => !left(), graceMs);
    if (!left()) return;
    send('SIGKILL');
    await waitFor(() => !left(), 3000);
  } catch { /* the caller's stop goes on whatever happened here */ }
}

// Calls start() once file exists, or at once when file is empty (DH-224). A test names the file its started process writes
// once it is ready, so a deadline that start() sets cannot run out while that process is still starting. After ceilingMs
// without the file, start() is called anyway. Returns a function that cancels a call still waiting.
export function whenReady(file, start, ceilingMs = 60000) {
  if (!file) { start(); return () => {}; }
  const end = performance.now() + ceilingMs;
  const poll = () => (fs.existsSync(file) || performance.now() >= end ? start() : (t = setTimeout(poll, 20)));
  let t = setTimeout(poll, 0);
  return () => clearTimeout(t);
}

// The supervisor of runTimed's test seam: it runs the command with its own stdio and exit, and at the timeout ends the
// command and then itself with SIGKILL, so runTimed sees the kill spawnSync's own timeout gives and ends the group.
// The environment of a script started with process.execPath: under Bun, whose binary runs a script only with
// BUN_BE_BUN=1 (DH-1112), with that switch; under Node the one given. shortcut: the test seam's supervisor passes the
// switch on to the command it starts, which matters only for a Bun-compiled command; strip it there if one is supervised.
export const scriptEnv = (env = process.env) => (process.versions.bun ? { ...env, BUN_BE_BUN: '1' } : env);

const SUPERVISE = `const { spawn } = require('child_process'); const fs = require('fs');
const [ready, ms, cmd, ...args] = process.argv.slice(1);
const c = spawn(cmd, args, { stdio: 'inherit', windowsHide: true });
c.on('error', () => process.exit(127));
c.on('exit', (code, signal) => (signal ? process.kill(process.pid, signal) : process.exit(code)));
const end = performance.now() + 60000;
const kill = () => { c.kill('SIGKILL'); process.kill(process.pid, 'SIGKILL'); };
const poll = () => { if (fs.existsSync(ready) || performance.now() >= end) setTimeout(kill, Number(ms)); else setTimeout(poll, 20); };
poll();`;

// spawnSync with stdout and stderr in temporary files, so no descendant can hold a pipe the call waits on. On Linux the
// process group is ended on a timeout or a kill, before the output is read, with what its members started outside it.
// shortcut: spawnSync has ended the command itself by then, so what that alone started detached is not found; use an
// asynchronous spawn with endTree where it matters. Output over maxBuffer is an ENOBUFS error, as spawnSync reports it.
// shortcut: a running child's output file is not capped while it runs, only after it ends.
export function runTimed(cmd, args, options = {}) {
  const detached = options.detached ?? DETACHED;
  const max = options.maxBuffer ?? 1024 * 1024;
  const files = ['out', 'err'].map((name) => path.join(os.tmpdir(), `hb-${name}-${process.pid}-${randomBytes(6).toString('hex')}`));
  const fds = files.map((f) => fs.openSync(f, 'w'));
  // Test seam (DH-224): with HB_TEST_READY_FILE in the call's environment, a supervisor starts the timeout once that file
  // exists. Linux only: a Windows process that ends itself is not reported as killed by a signal.
  const ready = WINDOWS || options.timeout === undefined ? '' : options.env?.HB_TEST_READY_FILE ?? '';
  const [file, argv, timeout] = ready ? [process.execPath, ['-e', SUPERVISE, ready, String(options.timeout), cmd, ...args], undefined] : [cmd, args, options.timeout];
  let res;
  try {
    try {
      res = spawnSync(file, argv, { ...options, ...(ready && { env: scriptEnv(options.env) }), timeout, stdio: [options.input === undefined ? 'ignore' : 'pipe', ...fds], killSignal: 'SIGKILL', detached, windowsHide: true });
    } finally {
      for (const fd of fds) fs.closeSync(fd);
    }
  } catch (error) {
    for (const f of files) { try { fs.rmSync(f, { force: true }); } catch { /* preserve the original error */ } }
    throw error;
  }
  if (detached && res.pid && (res.error?.code === 'ETIMEDOUT' || res.signal)) {
    outsideGroup(res.pid, { running: () => false }).send('SIGKILL');
    try { process.kill(-res.pid, 'SIGKILL'); } catch { /* no group left */ }
  }
  let error = res.error;
  const read = (f, name) => {
    if (fs.statSync(f).size <= max) return fs.readFileSync(f, 'utf8');
    error ??= Object.assign(new Error(`${name} maxBuffer length exceeded`), { code: 'ENOBUFS' });
    return '';
  };
  const stdout = read(files[0], 'stdout');
  const stderr = read(files[1], 'stderr');
  for (const f of files) { try { fs.rmSync(f, { force: true }); } catch { /* a descendant on Windows may still hold it */ } }
  // An error ends the status as spawnSync does: a timeout, a kill, an overflow or a spawn failure has none.
  return { pid: res.pid, status: error ? null : res.status, signal: res.signal, error, stdout, stderr };
}
