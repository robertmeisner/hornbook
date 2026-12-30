// DH-1285: the hb ui page's reads of a project's task script. Each read runs the project's verified script with
// HB_PROJECT set to the selected checkout (never inherited) and returns its JSON answer. The page keeps one read per
// project and argument list in memory until it stops or reads a newer ledger revision (DH-1399), so a view answers from memory once its reads are done; a failed
// read is dropped, so the next request tries again. DH-1324: the reads go to one long-lived worker per project
// (src/ui-reader-worker.mjs), so the ledger model of the pinned revision is built once.
import { fork as forkProcess, spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { STATE_DIRS, statePath } from './names.mjs';
import { verify } from './project.mjs';

const lastLine = (text) => String(text ?? '').trim().split('\n').at(-1) ?? '';

// The page runs each project's installed task script after verifying it against the active release, as bin/hb.mjs does.
const inStateScripts = (p) => STATE_DIRS.some((d) => p.includes(`${d}/bin/`) || p.includes(`${d}/rules/`));

export function verifyScript(project) {
  if (project.remote) return; // read by hb's own script, never by one of the project
  const drift = verify(project.dir).filter(inStateScripts);
  if (drift.length) throw new Error(`its task script differs from the active release: ${drift.join('; ')}`);
}

// DH-3071: a project opened by its address brings no script that runs here: this hb's own reads its store, takes each
// stage from the card, as the store holds no code (HB_RECORDED), and Git downloads nothing on its own there.
const OWN_SCRIPT = fileURLToPath(new URL('../components/backlog/task.mjs', import.meta.url));
const STORE = { HB_RECORDED: '1', GIT_NO_LAZY_FETCH: '1' };
export const call = (project, args) => [process.execPath, [project.remote ? OWN_SCRIPT : statePath(project.dir, 'bin/task.mjs'), ...args, '--json'], {
  cwd: project.dir, env: { ...process.env, HB_PROJECT: project.dir, HB_ACTOR: '', HB_SESSION: '', ...(project.remote && STORE) },
}];
const failed = (args, stdout, stderr, code) => new Error(lastLine(stderr || stdout) || `${args[0]} exited ${code}`);

// One read-only task command in a child process of its own: the Setup view's `start` and `brief`, which the worker does not run.
export function spawnScript(project, args, { signal } = {}) {
  const [file, argv, options] = call(project, args);
  return new Promise((resolve, reject) => {
    let stdout = '';
    let stderr = '';
    let failure = null;
    const child = spawn(file, argv, { ...options, signal, windowsHide: true });
    child.stdout.setEncoding('utf8').on('data', (d) => { stdout += d; });
    child.stderr.setEncoding('utf8').on('data', (d) => { stderr += d; });
    child.once('error', (e) => { failure = e; if (!child.pid) reject(e); });
    child.once('close', (code) => {
      if (failure) return reject(failure);
      if (code !== 0) return reject(failed(args, stdout, stderr, code));
      try { resolve(JSON.parse(stdout)); } catch (e) { reject(e); }
    });
  });
}

const WORKER = new URL('./ui-reader-worker.mjs', import.meta.url);

// Starts the project's worker. `signal` (the page's stop) ends it; when it exits, every read it holds fails and the next
// read starts a new one.
function startWorker(project, fork, signal) {
  const [, [script], { cwd, env }] = call(project, []);
  const options = { cwd, env, execArgv: [], stdio: ['ignore', 'ignore', 'inherit', 'ipc'] };
  const child = fork ? fork(WORKER, [script], options) : forkProcess(WORKER, [script], { ...options, windowsHide: true });
  const { promise: exited, resolve } = Promise.withResolvers();
  const worker = { child, exited, pending: new Map(), next: 0, dead: false, retired: false };
  const readers = project.readers ??= new Set();
  readers.add(worker);
  const stop = () => child.kill();
  const finish = () => {
    readers.delete(worker);
    signal?.removeEventListener('abort', stop);
    resolve();
  };
  const settle = (error) => {
    worker.dead = true;
    for (const [, { reject }] of worker.pending) reject(error);
    worker.pending.clear();
  };
  child.on('message', ({ id, stdout, error }) => {
    const read = worker.pending.get(id);
    if (!read) return;
    worker.pending.delete(id);
    if (worker.retired && !worker.pending.size) child.kill();
    if (error !== undefined) return read.reject(new Error(error));
    try { read.resolve(JSON.parse(stdout)); } catch (e) { read.reject(e); }
  });
  child.once('error', (e) => {
    settle(e);
    if (child.pid) stop();
    else finish(); // A failed spawn has no exit event.
  });
  child.once('exit', (code, sig) => {
    finish();
    settle(new Error(`the hb ui reader ended (${sig ?? `exit ${code}`})`));
  });
  signal?.addEventListener('abort', stop, { once: true });
  return worker;
}

// One page read, answered by the project's worker so a slow read never stops the page from answering others; reads are
// answered one after another. An aborted read settles only once the worker has exited, so a stopped page leaves no read
// running. `fork` replaces child_process.fork; a test passes a counting one.
export function runScript(project, args, { signal, fork } = {}) {
  if (signal?.aborted) return Promise.reject(signal.reason);
  let { worker } = project;
  if (!worker || worker.dead) worker = project.worker = startWorker(project, fork, signal);
  return new Promise((resolve, reject) => {
    const id = worker.next++;
    worker.pending.set(id, { resolve, reject });
    worker.child.send({ id, args }, (e) => { if (e && worker.pending.delete(id)) reject(e); });
  });
}

// DH-1567: a ledger refresh reads through a second worker, so the page's reads of its pinned revision never queue behind
// the newer revision's report and model build. aside(project, over): a copy of the project, with `over` applied, whose
// reads go to that worker; adoptAside(project): the page has moved to the newer revision, so that worker becomes the
// page's and the old one ends once it has answered every read it holds.
export function aside(project, over = {}) {
  // Both copies track every live reader, including those still exiting after adoption.
  project.readers ??= new Set();
  return Object.defineProperty({ ...project, ...over }, 'worker', { get: () => project.aside, set: (worker) => { project.aside = worker; } });
}

export function adoptAside(project) {
  const old = project.worker;
  project.worker = project.aside ?? null;
  project.aside = null;
  if (old !== project.worker) retire(old);
}
function retire(worker) {
  if (!worker || worker.dead) return;
  worker.retired = true;
  if (!worker.pending.size) worker.child.kill();
}

// DH-3116: ends that second worker, so the next read through aside() starts a new one.
export function dropAside(project) {
  retire(project.aside);
  project.aside = null;
}

// Ends each project's workers and waits for them to exit, so a stopped page leaves no reader running.
export function endReaders(projects) {
  const workers = projects.flatMap(({ readers }) => [...(readers ?? [])]);
  return Promise.all(workers.map(({ child, exited }) => {
    child.kill();
    return exited;
  }));
}

// The same command, waited for: the start-time `report` read, which picks the page's pinned revision, uses it.
export function readSync(project, args) {
  const [file, argv, options] = call(project, args);
  const res = spawnSync(file, argv, { ...options, encoding: 'utf8', maxBuffer: 1 << 28, windowsHide: true });
  if (res.status !== 0) throw failed(args, res.stdout, res.stderr, res.status);
  return JSON.parse(res.stdout);
}

const key = (args) => args.join('\0');

// The page's reader `(project, args) -> promise`: the script check runs before each read starts, `run` (a test passes a
// counting one) makes the read, and one promise per project and argument list is kept; a rejected one is dropped.
export function pageReader(run = runScript, signal) {
  return (project, args) => {
    const reads = (project.reads ??= new Map());
    let read = reads.get(key(args));
    if (!read) {
      // Started at once, so a read sent before the page's synchronous start report runs beside it (DH-1324).
      read = (async () => { verifyScript(project); return run(project, args, { signal }); })();
      reads.set(key(args), read);
      read.catch(() => { if (reads.get(key(args)) === read) reads.delete(key(args)); });
    }
    return read;
  };
}

// DH-1399: drops the kept reads whose argument list names `ledger`, the revision a refreshed project left.
export function dropReads(project, ledger) {
  for (const args of project.reads?.keys() ?? []) if (args.split('\0').includes(ledger)) project.reads.delete(args);
}

// Waits for every read in `list` and returns the synchronous reader a view takes: it answers those argument lists from
// memory, a failed read throws its own error, and any other argument list throws an error naming the missed read.
// DH-1567: the reads in `optional` start with the others but are waited for at most `waitMs` once those have answered,
// so a slow worker start delays them no more than it delays the rest; one still running then answers undefined and goes
// on in the page's reader, so a later request answers from it.
export async function fromMemory(project, read, list, { optional = [], waitMs = 0 } = {}) {
  const settle = (args) => read(project, args).then((value) => ({ value }), (error) => ({ error }));
  const needed = list.map(settle);
  const later = optional.map(settle);
  const answers = await Promise.all(needed);
  let timer;
  const late = new Promise((resolve) => { timer = setTimeout(resolve, waitMs, { pending: true }); });
  answers.push(...await Promise.all(later.map((answer) => Promise.race([answer, late]))));
  clearTimeout(timer);
  const done = new Map([...list, ...optional].map((args, i) => [key(args), answers[i]]));
  return (args) => {
    const got = done.get(key(args));
    if (!got) throw new Error(`hb ui: ${args.join(' ')} was not read before its view`);
    if (got.pending) return undefined;
    if (got.error) throw got.error;
    return got.value;
  };
}
