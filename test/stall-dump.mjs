// A stalled test leaves a dump that names what it holds open and what it waits on (DH-906). A test file calls
// armStallDump(import.meta.url, { folders }) once; a case still running 120 s after it began gets a dump file, and
// another follows after each further 120 s, three at most. Docs: docs/testing.md, "Stalled supervisor tests".
// The timer lives in a worker thread of this same file, so it fires while the test's main thread is blocked.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { beforeEach } from 'node:test';
import { fileURLToPath } from 'node:url';
import { isMainThread, parentPort, workerData, Worker } from 'node:worker_threads';
import { testRoot } from './test-root.mjs';

export const QUIET_MS = 120000;
export const MAX_DUMPS = 3;
export const MAX_ENTRIES = 2000;
// A command line the dump keeps is cut to this width.
const ARGS_WIDTH = 400;
const LINUX = process.platform === 'linux';

// Where dumps go: HB_TEST_STALL_DIR, else stall-dumps under the test root (test/run-suite.mjs names the folder for a run that has results).
export const stallFolder = (env, home, facts) => (env.HB_TEST_STALL_DIR ? path.resolve(env.HB_TEST_STALL_DIR) : path.join(testRoot(env, home, facts), 'stall-dumps'));

// A recursive listing of dir, level by level: size, modification time and path, nothing below a .git folder, at most max entries.
export function listFolder(dir, max = MAX_ENTRIES) {
  const lines = [];
  const queue = [dir];
  for (let i = 0; i < queue.length; i++) {
    let names;
    try { names = fs.readdirSync(queue[i]).sort(); } catch (e) { lines.push(`(${queue[i]} not listed: ${e.code ?? e.message})`); continue; }
    for (const name of names) {
      const full = path.join(queue[i], name);
      let st;
      try { st = fs.lstatSync(full); } catch { continue; } // gone since the listing: the tests remove folders as they end
      if (lines.length >= max) return [...lines, `(more entries not listed: the listing stops at ${max})`];
      lines.push(`${st.size} ${st.mtime.toISOString()} ${full}${st.isDirectory() ? '/' : ''}`);
      if (st.isDirectory() && name !== '.git') queue.push(full);
    }
  }
  return lines;
}

// The process list as a tree, from `ps -eo pid=,ppid=,pgid=,stat=,etimes=,wchan:24=,args=`. The command line is kept for the
// test process, its descendants and any process whose command line names one of the folders (a supervisor that lost its
// parent still names the test's temp folder); every other process shows its command name only, so another run's
// message or a credential on a command line never reaches a dump. shortcut: other suites show the command name only;
// add their script path here if a cross-suite view needs it.
export function processForest(psText, pid, folders = []) {
  const procs = new Map();
  for (const line of psText.split('\n')) {
    const m = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(\d+)\s+(\S+)\s*(.*)$/.exec(line);
    if (m) procs.set(Number(m[1]), { pid: Number(m[1]), ppid: Number(m[2]), pgid: m[3], stat: m[4], age: m[5], wchan: m[6], args: m[7] });
  }
  const kids = new Map();
  for (const p of procs.values()) kids.set(p.ppid, [...(kids.get(p.ppid) ?? []), p]);
  const full = new Set([...procs.values()].filter((p) => folders.some((f) => f && p.args.includes(f))).map((p) => p.pid));
  for (const stack = [pid], own = new Set(); stack.length;) {
    const next = stack.pop();
    if (own.has(next)) continue;
    own.add(next);
    full.add(next);
    stack.push(...(kids.get(next) ?? []).map((k) => k.pid));
  }
  const lines = ['  pid  ppid  pgid stat   age(s) wchan                    command'];
  const seen = new Set();
  const walk = (p, depth) => {
    if (seen.has(p.pid)) return;
    seen.add(p.pid);
    const first = p.args.split(' ')[0];
    const shown = full.has(p.pid) ? p.args.slice(0, ARGS_WIDTH) : first.startsWith('/') ? first.slice(first.lastIndexOf('/') + 1) : first;
    lines.push(`${String(p.pid).padStart(5)} ${String(p.ppid).padStart(5)} ${p.pgid.padStart(5)} ${p.stat.padEnd(5)} ${p.age.padStart(7)} ${p.wchan.padEnd(24)} ${'  '.repeat(depth)}${shown}${p.pid === pid ? '   <- the test process' : ''}`);
    for (const k of kids.get(p.pid) ?? []) walk(k, depth + 1);
  };
  for (const p of procs.values()) if (!procs.has(p.ppid)) walk(p, 0);
  return lines.join('\n');
}

// The output of a command, or a thrown reason. It runs with the worker's environment, a copy of the test's, so PATH is the test's.
function command(file, args) {
  const r = spawnSync(file, args, { encoding: 'utf8', timeout: 15000, maxBuffer: 16 * 1024 * 1024, windowsHide: true });
  if (r.error) throw new Error(`${file} did not run: ${r.error.code === 'ETIMEDOUT' ? 'timed out after 15 s' : r.error.message}`);
  if (r.status !== 0) throw new Error(`${file} exited with status ${r.status}: ${(r.stderr || '').trim().split('\n')[0]}`);
  return r.stdout.split('\n').map((l) => l.trimEnd()).join('\n');
}

// One section of a dump: its text, or one line saying why it cannot be read.
function section(title, read) {
  let body;
  try { body = read(); } catch (e) { body = `(${e.message.split('\n')[0]})`; }
  return `== ${title} ==\n${body}\n`;
}
const linuxOnly = (read) => () => {
  if (!LINUX) throw new Error(`not recorded on ${process.platform}`);
  return read();
};

export function dumpText({ file, name, k, max, quietMs, folders }) {
  const fdDir = `/proc/${process.pid}/fd`;
  return [
    `stall dump ${k} of ${max}`,
    `time: ${new Date().toISOString()}`,
    `pid: ${process.pid}`,
    `test file: ${file}`,
    `case: ${name}`,
    `limit: ${quietMs} ms; the case has not ended for ${k * quietMs} ms or more`,
    '',
    // The listing's own directory handle is gone by the time it is read: a closed entry is left out.
    section(`open files (${fdDir}, fd -> target)`, linuxOnly(() => fs.readdirSync(fdDir).sort((a, b) => a - b).map((fd) => {
      try { return `${fd} -> ${fs.readlinkSync(`${fdDir}/${fd}`)}`; } catch { return null; }
    }).filter(Boolean).join('\n'))),
    section('unix sockets (ss -xap)', linuxOnly(() => command('ss', ['-xap']))),
    section(`process tree (ps; the command line only for the test process, its descendants and processes naming ${folders.join(', ') || 'no folder'})`,
      linuxOnly(() => processForest(command('ps', ['-eo', 'pid=,ppid=,pgid=,stat=,etimes=,wchan:24=,args=']), process.pid, folders))),
    ...folders.map((f) => section(`files under ${f} (size, modified, path; nothing below .git; at most ${MAX_ENTRIES} entries)`, () => listFolder(f).join('\n'))),
  ].join('\n');
}

// Written through a temporary name and a rename, so a reader never sees half a file. The file number n counts the dumps of the
// process and never starts again, so a later case never replaces the dumps of an earlier one; k is only "dump k of max" in the text.
function writeDump(opts) {
  fs.mkdirSync(opts.dir, { recursive: true });
  const target = path.join(opts.dir, `${path.basename(opts.file).replace(/\.[^.]+$/, '')}-${process.pid}-${opts.n}.txt`);
  fs.writeFileSync(`${target}.tmp`, dumpText(opts));
  fs.renameSync(`${target}.tmp`, target);
}

if (!isMainThread && workerData?.stallDump) {
  const opts = workerData.stallDump;
  let timer = null;
  let name = '';
  let k = 0;
  let n = 0;
  const fire = () => {
    k++;
    n++;
    // The next one is due one limit after this firing began, however long the dump takes.
    if (k < opts.max) timer = setTimeout(fire, opts.quietMs);
    try { writeDump({ ...opts, name, k, n }); } catch (e) { process.stderr.write(`stall dump not written: ${e.message}\n`); }
  };
  parentPort.on('message', (m) => {
    clearTimeout(timer);
    if (m.type === 'stop') parentPort.close();
    if (m.type === 'start') { name = m.name; k = 0; timer = setTimeout(fire, opts.quietMs); }
  });
}

// A watcher that dumps while a case has run for quietMs; start(name) begins a case (and ends the one before), end() ends it, stop() ends the watcher.
// Never throws: a watcher that cannot start does nothing.
export function stallWatch({ file, dir, folders = [], quietMs = QUIET_MS, maxDumps = MAX_DUMPS }) {
  let worker = null;
  try {
    // The worker keeps the test's PATH, so ss and ps are found as in the test; it clears NODE_OPTIONS, so the leak guard is not loaded into it.
    worker = new Worker(new URL(import.meta.url), {
      workerData: { stallDump: { file, dir, folders, quietMs, max: maxDumps } }, execArgv: [], env: { ...process.env, NODE_OPTIONS: '' },
    });
    worker.on('error', (e) => process.stderr.write(`stall watch stopped: ${e.message}\n`));
    worker.unref();
  } catch (e) { process.stderr.write(`stall watch not started: ${e.message}\n`); worker = null; }
  const send = (type, name) => { try { worker?.postMessage({ type, name }); } catch { /* the worker has ended */ } };
  return { start: (name) => send('start', name), end: () => send('end'), stop: () => send('stop') };
}

// Arms the watcher for a test file. A case counts as running until the next case starts or the process ends, so its own
// after hooks and a file that stays alive after its last case are watched too; before the first case a suite's before hook is.
export function armStallDump(fileUrl, { folders = [], quietMs, dir } = {}) {
  const watch = stallWatch({ file: fileURLToPath(fileUrl), dir: dir ?? stallFolder(process.env, os.homedir()), folders, quietMs });
  watch.start('(before the first case)');
  beforeEach((t) => watch.start(t?.name ?? '(unnamed case)'));
  return watch;
}
