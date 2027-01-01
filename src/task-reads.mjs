// Several read-only task-script commands for one hb command: one `reads` process on one ledger model (DH-1369). A
// project whose script is older than `reads`, or a reply that is not a batch, gets the same reads as separate processes.
// DH-2829: hb answers its reads in its own process where it can (readInProcess).
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import v8 from 'node:v8';
import { pathToFileURL } from 'node:url';
import vm from 'node:vm';
import { parseTaskArgs } from '../components/backlog/lib/task-args.mjs';
import { statePath } from './names.mjs';
import { startEnv } from './identity.mjs';
import { run } from './util.mjs';

const IN_PROCESS = new Set(['brief', 'findings', 'history', 'integration-check', 'list', 'next-step', 'reads', 'recheck-target', 'report', 'show', 'start', 'status']);
const KEEP_MS = 5000;
// A full collection stops hb for a moment, so it is forced only when there is much to give back.
const LARGE_HEAP = 64 * 2 ** 20;

// Whether this runtime loads a module at once and without a warning: Node from 22.13 and from 23.5 on, never Bun.
export function loadsAtOnce(versions = process.versions, features = process.features) {
  const [major, minor] = versions.node.split('.').map(Number);
  return !versions.bun && !!features.require_module && (major > 23 || (major === 23 && minor >= 5) || (major === 22 && minor >= 13));
}
const LOADS = loadsAtOnce();

// Each file under the script's folder with its size and times: an activation changes it.
const folderMark = (dir) => fs.readdirSync(dir, { withFileTypes: true }).map((e) => {
  const file = path.join(dir, e.name);
  if (e.isDirectory()) return `${e.name}/(${folderMark(file)})`;
  const { size, mtimeMs, ctimeMs } = fs.statSync(file);
  return `${e.name} ${size} ${mtimeMs} ${ctimeMs}`;
}).join('\n');

// Whether the installed script says that it can be loaded and answer in hb's own process.
const marked = (file) => /^export const IN_PROCESS_READS = 1;\r?$/m.test(fs.readFileSync(file, 'utf8'));

// The questions a person types as hb task and hb answers itself, with the script it has just checked (DH-3186).
export function typedRead(args) {
  try {
    const opts = parseTaskArgs(args);
    return ['list', 'show', 'status'].includes(opts._[0]) || (opts._[0] === 'next' && opts.parallel !== undefined);
  } catch { return false; } // The program refuses the words itself.
}

// That script as a module, or null for one from before the marker. It is loaded with import(), which every runtime has.
export const typedScript = async (script) => (marked(script) ? import(pathToFileURL(script).href) : null);

// The installed scripts this process looked at, by folder: { mark, module }, the module null for a script without the marker.
const loaded = new Map();
function scriptModule(script) {
  const dir = fs.realpathSync(path.dirname(script));
  const mark = folderMark(dir);
  if (!loaded.has(dir)) {
    const file = path.join(dir, path.basename(script));
    loaded.set(dir, { mark, module: marked(file) ? createRequire(import.meta.url)(file) : null });
  }
  // A module is loaded once per process, so a script that changed since is run as a program from then on.
  const known = loaded.get(dir);
  return known.mark === mark ? known.module : null;
}

let letGo = null;
// Lets every kept backlog go and gives the memory of a large one back now: nothing is collected while hb is blocked, and an
// ordinary collection leaves about half of it resident. Call it before anything that blocks hb for minutes, since no timer
// can fire then; without a read since the last call it does nothing.
export function dropBacklog() {
  if (!letGo) return;
  clearTimeout(letGo);
  letGo = null;
  for (const { module } of loaded.values()) module?.dropModel();
  if (process.memoryUsage().heapUsed <= LARGE_HEAP) return;
  v8.setFlagsFromString('--expose-gc');
  vm.runInNewContext('globalThis.gc')?.({ type: 'major', execution: 'sync', flavor: 'last-resort' });
}

// The { ok, status, stdout, stderr } of a read-only command answered in this process, or null when the script has to be
// started as a program: a write, any option beyond these, an older or replaced script, or a runtime that cannot load it.
// The backlog stays for the reads that follow, fresh ones (HB_FETCH_WINDOW=0) included: each read asks for the ledger commit
// and the branches again. It goes five seconds after the last read, or when a long check starts (dropBacklog).
export function readInProcess(script, args, { cwd, env = process.env, allowFail, ...others } = {}) {
  if (!LOADS || !IN_PROCESS.has(args[0]) || Object.keys(others).length) return null;
  try {
    const module = scriptModule(script);
    if (!module) return null;
    // keepModel true, not 'reads': the backlog is kept, never the branches a write in between may have moved.
    try {
      const res = module.runSync(args, { project: env.HB_PROJECT ?? path.resolve(module.HERE, '../..'), env, cwd, keepModel: true });
      return { ok: res.status === 0, ...res };
    } finally {
      clearTimeout(letGo);
      letGo = setTimeout(dropBacklog, KEEP_MS);
      letGo.unref();
    }
  } catch { return null; } // The program then gives its own answer, or its own error.
}

// Each read's { status, stdout, stderr } (and `error` when a separate process could not start), in the order asked.
// Only include batchOnly in the shared read. A script without batch support must not reload the ledger for them.
export function taskReads(project, reads, { env = process.env, batchOnly = [] } = {}) {
  const together = [...reads, ...batchOnly];
  const script = statePath(project, 'bin/task.mjs');
  const one = (args) => {
    const { status, stdout, stderr, error } = readInProcess(script, args, { cwd: project, env }) ?? run(process.execPath, [script, ...args], { cwd: project, allowFail: true, env, ...startEnv(env) });
    return { status, stdout, stderr, ...(error && { error }) };
  };
  const batch = one(['reads', '--json', ...together.flatMap((args) => ['--', ...args])]);
  let results = null;
  try { results = JSON.parse(batch.stdout).results; } catch { /* not a batch: an older script prints its usage */ }
  const valid = batch.status === 0 && Array.isArray(results) && results.length === together.length && results.every((r, i) => r
    && Number.isInteger(r.status) && typeof r.stdout === 'string' && typeof r.stderr === 'string' && JSON.stringify(r.args) === JSON.stringify(together[i]));
  return valid ? results.map(({ status, stdout, stderr }) => ({ status, stdout, stderr })) : reads.map(one);
}
