// DH-1285: the hb ui page's reads of a project's task script. Each read runs the project's verified script with
// HB_PROJECT set to the selected checkout (never inherited) and returns its JSON answer. The page keeps one read per
// project and argument list in memory until it stops, so a view answers from memory once its reads are done; a failed
// read is dropped, so the next request tries again.
import { spawn, spawnSync } from 'node:child_process';
import { STATE_DIRS, statePath } from './names.mjs';
import { verify } from './project.mjs';

const lastLine = (text) => String(text ?? '').trim().split('\n').at(-1) ?? '';

// The page runs each project's installed task script after verifying it against the active release, as bin/hb.mjs does.
const inStateScripts = (p) => STATE_DIRS.some((d) => p.includes(`${d}/bin/`) || p.includes(`${d}/rules/`));

export function verifyScript(project) {
  const drift = verify(project.dir).filter(inStateScripts);
  if (drift.length) throw new Error(`its task script differs from the active release: ${drift.join('; ')}`);
}

const call = (project, args) => [process.execPath, [statePath(project.dir, 'bin/task.mjs'), ...args, '--json'], {
  cwd: project.dir, env: { ...process.env, HB_PROJECT: project.dir, HB_ACTOR: '', HB_SESSION: '' },
}];
const failed = (args, stdout, stderr, code) => new Error(lastLine(stderr || stdout) || `${args[0]} exited ${code}`);

// One read-only task command in a child process, so a slow read never stops the page from answering others. An aborted
// read settles only once its process has exited, so a stopped page leaves no read running.
export function runScript(project, args, { signal } = {}) {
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

// The same command, waited for: the start-time `report` read, which picks the page's pinned revision, and the Connections
// view (DH-1234), which still reads on request, use it.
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
      read = Promise.resolve().then(() => { verifyScript(project); return run(project, args, { signal }); });
      reads.set(key(args), read);
      read.catch(() => { if (reads.get(key(args)) === read) reads.delete(key(args)); });
    }
    return read;
  };
}

// Waits for every read in `list` and returns the synchronous reader a view takes: it answers those argument lists from
// memory, a failed read throws its own error, and any other argument list throws an error naming the missed read.
export async function fromMemory(project, read, list) {
  const done = new Map(await Promise.all(list.map((args) => read(project, args).then((value) => [key(args), { value }], (error) => [key(args), { error }]))));
  return (args) => {
    const got = done.get(key(args));
    if (!got) throw new Error(`hb ui: ${args.join(' ')} was not read before its view`);
    if (got.error) throw got.error;
    return got.value;
  };
}
