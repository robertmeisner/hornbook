// The programs one first look starts (git, ffmpeg, the task's command, the agent) and their end. Every one of them gets the
// look's own temporary folder in its environment and most work inside the look's folder, so whatever they left running can
// still be found by that folder's name.
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { DETACHED, endTree, readPs } from './process-tree.mjs';

const WINDOWS = process.platform === 'win32';
const DRAIN_MS = 500;

// Keeps the first `first` and the last `last` characters of a program's output and names what it left out between them.
function collector(first, last) {
  let head = '', tail = '', cut = 0;
  return {
    add(text) {
      const room = first - head.length;
      head += text.slice(0, room);
      const all = tail + text.slice(Math.max(room, 0));
      tail = all.slice(-last);
      cut += all.length - tail.length;
    },
    text: () => (cut ? `${head}\n[${cut} characters left out here]\n${tail}` : head + tail),
    cut: () => cut,
  };
}

// The same for what a terminal shows: of a line that writes over itself only what stands after its last carriage return.
// shortcut: a line without an end that is longer than both limits together is taken as it is; hold more of it if one is seen.
function terminal(first, last) {
  const out = collector(first, last);
  let open = '';
  const shown = (line) => { const end = line.replace(/\r{1,9}$/, ''); return end.slice(end.lastIndexOf('\r') + 1); };
  return {
    add(text) {
      const lines = (open + text).split('\n');
      open = lines.pop();
      for (const line of lines) out.add(`${shown(line)}\n`);
      // What a later carriage return wrote over is gone; one at the end may still belong to the end of the line.
      open = open.slice(open.slice(0, -9).lastIndexOf('\r') + 1);
      if (open.length > first + last) { out.add(open); open = ''; }
    },
    text() { out.add(shown(open)); open = ''; return out.text(); },
    cut: out.cut,
  };
}

// Runs a command line in the shell with one and the same output for both of its own, as a terminal does. Two pipes, each read
// when it has something, would mix up the order.
const ONE_OUTPUT = `require('node:child_process').spawn(process.argv[1], { shell: true, stdio: ['ignore', 1, 1], windowsHide: true })
  .on('exit', (code, signal) => { process.exitCode = code ?? 1; if (signal) process.kill(process.pid, signal); })`;

// Starts programs for the look whose folder is `root`. start() resolves with { code, signal, error, stdout, stderr, cut } once
// the program has ended and its output was read; a process it left behind cannot hold that answer back. With `inTerminal`, `cmd`
// is a command line, and stdout is what a terminal shows of it.
export function programs(root) {
  const children = new Set();
  let stopped = false;
  function start(cmd, args, { first = 32 * 1024 * 1024, last = 1024, input, onOutput = () => {}, onError = () => {}, inTerminal = false, ...options } = {}) {
    if (stopped) return Promise.reject(new Error('the first look has ended'));
    const startedAt = Date.now();
    if (inTerminal) [cmd, args] = [process.execPath, ['-e', ONE_OUTPUT, '--', cmd]];
    const child = spawn(cmd, args, { ...options, detached: DETACHED, windowsHide: true, stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'] });
    const entry = { child, startedAt };
    children.add(entry);
    const out = (inTerminal ? terminal : collector)(first, last), err = collector(4000, 4000);
    child.stdout.setEncoding('utf8').on('data', (d) => { out.add(d); onOutput(d); });
    child.stderr.setEncoding('utf8').on('data', (d) => { err.add(d); onError(d); });
    if (input !== undefined) { child.stdin.on('error', () => {}); child.stdin.end(input); }
    return new Promise((resolve) => {
      let drain;
      const done = (end) => { clearTimeout(drain); resolve({ ...end, stdout: out.text(), stderr: err.text(), cut: out.cut() }); };
      child.once('error', (error) => done({ code: null, signal: null, error }));
      child.once('exit', (code, signal) => { drain = setTimeout(() => done({ code, signal }), DRAIN_MS); });
      child.once('close', (code, signal) => done({ code, signal }));
    });
  }
  // Ends every program still running and everything any of them left behind. Nothing starts after it.
  async function end() {
    stopped = true;
    // Windows forgets nothing about a parent that ended, but its tree can only be read while that number is not used again.
    const orphans = WINDOWS && children.size ? windowsDescendants(windowsProcesses(), [...children].map(({ child, startedAt }) => ({ pid: child.pid, since: startedAt }))) : [];
    await Promise.all([...children].map(({ child }) => endTree(child, { graceMs: 1000 })));
    for (const pid of orphans) spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true, timeout: 10000 });
    // A new process may start while the list is read, so it is read until it is empty; five times is a bound, not a wait.
    for (let i = 0; i < 5; i++) {
      const left = processesNaming(root);
      if (!left.length) break;
      for (const pid of left) { try { process.kill(pid, 'SIGKILL'); } catch { /* it ended */ } }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    for (const { child } of children) for (const pipe of child.stdio) pipe?.destroy();
  }
  return { start, end };
}

// The processes of this account that hold `text`, the look's folder, in their environment or command line, or on Linux work
// inside it. It finds a server the command started detached, whose parent has ended, also one that was given an empty
// environment. Empty on Windows, which keeps the parent's number instead.
// shortcut: a process without the folder in its environment is not found when it also left the folder, and on macOS not at
// all; read the working folders there with lsof if one is seen.
export function processesNaming(text) {
  if (WINDOWS) return [];
  if (process.platform === 'linux') {
    return fs.readdirSync('/proc').filter((name) => /^\d+$/.test(name) && Number(name) !== process.pid).map(Number).filter((pid) => {
      // An ended process that nobody has collected holds nothing of these.
      try { if (fs.readlinkSync(`/proc/${pid}/cwd`).startsWith(text)) return true; } catch { /* it ended, or belongs to another account */ }
      return ['environ', 'cmdline'].some((name) => { try { return fs.readFileSync(`/proc/${pid}/${name}`, 'utf8').includes(text); } catch { return false; } });
    });
  }
  return (readPs(['-A', '-E', '-ww', '-o', 'pid=', '-o', 'command=']) ?? '').split('\n').filter((line) => line.includes(text))
    .map((line) => Number.parseInt(line, 10)).filter((pid) => pid > 0 && pid !== process.pid);
}

function windowsProcesses() {
  const list = 'Get-CimInstance Win32_Process | Where-Object CreationDate | ForEach-Object { "{0} {1} {2}" -f $_.ProcessId, $_.ParentProcessId, ([DateTimeOffset]$_.CreationDate).ToUnixTimeMilliseconds() }';
  const { stdout } = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', list], { encoding: 'utf8', windowsHide: true, timeout: 10000 });
  return (stdout ?? '').split('\n').map((line) => line.trim().split(' ').map(Number)).filter((row) => row.length === 3 && row.every(Number.isFinite))
    .map(([pid, parent, created]) => ({ pid, parent, created }));
}

// What the `roots` ({ pid, since }) started, from a list of processes ({ pid, parent, created }): a child is younger than its
// parent, so a process whose parent's number was used before is not taken for one.
// shortcut: a process whose parent and grandparent have both ended is not found; upgrade with a job object if one is seen.
export function windowsDescendants(table, roots) {
  const found = new Map();
  const add = (parent, since) => {
    for (const p of table) if (p.parent === parent && p.pid !== parent && p.created >= since && !found.has(p.pid)) { found.set(p.pid, p); add(p.pid, p.created); }
  };
  for (const { pid, since } of roots) if (pid) add(pid, since);
  return [...found.keys()];
}
