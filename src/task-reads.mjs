// Several read-only task-script commands for one hb command: one `reads` process on one ledger model (DH-1369). A
// project whose script is older than `reads`, or a reply that is not a batch, gets the same reads as separate processes.
// DH-2829: hb answers its reads in its own process where it can (readInProcess).
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { statePath } from './names.mjs';
import { startEnv } from './identity.mjs';
import { run } from './util.mjs';

const IN_PROCESS = new Set(['brief', 'findings', 'history', 'integration-check', 'list', 'next-step', 'reads', 'recheck-target', 'report', 'show', 'start', 'status']);
const KEEP_MS = 5000;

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

// The installed scripts this process looked at, by folder: { mark, module }, the module null for a script without the marker.
const loaded = new Map();
function scriptModule(script) {
  const dir = fs.realpathSync(path.dirname(script));
  const mark = folderMark(dir);
  if (!loaded.has(dir)) {
    const file = path.join(dir, path.basename(script));
    const marked = /^export const IN_PROCESS_READS = 1;\r?$/m.test(fs.readFileSync(file, 'utf8'));
    loaded.set(dir, { mark, module: marked ? createRequire(import.meta.url)(file) : null });
  }
  // A module is loaded once per process, so a script that changed since is run as a program from then on.
  const known = loaded.get(dir);
  return known.mark === mark ? known.module : null;
}

let letGo;
// The { ok, status, stdout, stderr } of a read-only command answered in this process, or null when the script has to be
// started as a program: a write, any option beyond these, an older or replaced script, or a runtime that cannot load it.
// shortcut: a command that blocks its event loop for hours keeps the backlog so long; drop it before that wait if one shows.
export function readInProcess(script, args, { cwd, env = process.env, allowFail, ...others } = {}) {
  if (!LOADS || !IN_PROCESS.has(args[0]) || Object.keys(others).length) return null;
  try {
    const module = scriptModule(script);
    if (!module) return null;
    // keepModel true, not 'reads': the backlog is kept, never the branches a write in between may have moved.
    const res = module.runSync(args, { project: env.HB_PROJECT ?? path.resolve(module.HERE, '../..'), env, cwd, keepModel: true });
    clearTimeout(letGo);
    letGo = setTimeout(() => { for (const { module } of loaded.values()) module?.dropModel(); }, KEEP_MS);
    letGo.unref();
    return { ok: res.status === 0, ...res };
  } catch { return null; } // The program then gives its own answer, or its own error.
}

// Each read's { status, stdout, stderr } (and `error` when a separate process could not start), in the order asked.
export function taskReads(project, reads, { env = process.env } = {}) {
  const script = statePath(project, 'bin/task.mjs');
  const one = (args) => {
    const { status, stdout, stderr, error } = readInProcess(script, args, { cwd: project, env }) ?? run(process.execPath, [script, ...args], { cwd: project, allowFail: true, env, ...startEnv(env) });
    return { status, stdout, stderr, ...(error && { error }) };
  };
  const batch = one(['reads', '--json', ...reads.flatMap((args) => ['--', ...args])]);
  let results = null;
  try { results = JSON.parse(batch.stdout).results; } catch { /* not a batch: an older script prints its usage */ }
  const valid = batch.status === 0 && Array.isArray(results) && results.length === reads.length && results.every((r, i) => r
    && Number.isInteger(r.status) && typeof r.stdout === 'string' && typeof r.stderr === 'string' && JSON.stringify(r.args) === JSON.stringify(reads[i]));
  return valid ? results.map(({ status, stdout, stderr }) => ({ status, stdout, stderr })) : reads.map(one);
}
