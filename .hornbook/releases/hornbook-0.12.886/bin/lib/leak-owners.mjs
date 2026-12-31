// What a failed check's results list proves: the leak attribution of the suite's process-leak guard (DH-1000, DH-1810), which
// names the test files a failed guard entry blames, and whether the list can stand for the whole failure (DH-2676).
// Shipped byte-identical in components/backlog/lib/ (hb lane check and the integrate host check) and components/workflows/.shared/
// (the build's checks gate), so the lane and the build keep one rule. Node built-ins only.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { stripVTControlCharacters } from 'node:util';

export const LEAK_GUARD = 'test/process-leaks.mjs';

// An id that is absolute, climbs out of the checkout or reads as an option is never run as a test argument.
export const unrunnable = (id) => path.isAbsolute(id) || /^\.\.(?:[\\/]|$)/.test(path.normalize(id)) || id.startsWith('-');

export function realpathOrNull(file) {
  try { return fs.realpathSync.native(file); } catch { return null; }
}

export function directLeakOwners(summary, cwd, results) {
  const root = realpathOrNull(cwd);
  const listed = new Set(results.map(({ id }) => id));
  const owners = new Set();
  const rejected = new Set();
  let complete = true;
  // The spec reporter names the guard's hook before its error. A standalone message is not hook evidence.
  const hooks = /^test at test[\\/]process-leaks\.mjs:\d+:\d+(?=\r?$)(?:\r?\n✖ [^\r\n]+\r?\n([^\r\n]*))?/gm;
  for (const [, error] of summary.matchAll(hooks)) {
    const owner = error?.match(/^  Error: leaked child process from (.+) \(pid \d+(?:, \d+)*\)$/)?.[1];
    const absolute = owner && path.resolve(cwd, owner);
    let id = absolute && path.relative(cwd, absolute);
    if (absolute && root && id && unrunnable(id)) id = path.relative(root, absolute);
    id = id?.split(path.sep).join('/');
    const target = root && id?.endsWith('.test.mjs') && !unrunnable(id) && listed.has(id)
      && realpathOrNull(path.resolve(root, id));
    const relative = target && path.relative(root, target);
    if (!relative || relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) {
      if (listed.has(id)) rejected.add(id);
      complete = false;
      continue;
    }
    owners.add(id);
  }
  return { owners: [...owners], rejected, complete: complete && owners.size > 0 };
}

// The owners of a failed guard entry, read from the check's whole log in `cwd` against its results list. `descendant` is true when
// the log reports an after-suite descendant leak, which names no test; otherwise the answer is directLeakOwners' over the outer
// failure summary, which the outer spec reporter writes after forwarding nested test output.
export function leakOwners(log, cwd, results) {
  const plain = stripVTControlCharacters(log ?? '');
  const summaries = plain.split(/^✖ failing tests:\r?$/m);
  const summary = summaries.length > 1 ? summaries.at(-1) : '';
  if (/^leaked Node process from /m.test(summary || plain)) return { descendant: true, owners: [], rejected: new Set(), complete: false };
  return { descendant: false, ...directLeakOwners(summary, cwd, results) };
}

// The plan a check command may write beside its results list: the names of the tests it means to run.
export const planOf = (results) => `${results}.expected`;

// Whether an exit code says that a signal ended the command: 128 and the number of a signal this system has (DH-3148).
export const killedBy = (exitCode) => Object.values(os.constants.signals).includes(exitCode - 128);

// Why the failed entries of a failed check's results `list` (null when it has none) cannot be the whole reason for the failure,
// as { killed, reason }; null when they can. Such a check never counts as passed, whatever its failed files do alone (DH-2676).
export function partialFailure(exitCode, results, list) {
  if (killedBy(exitCode)) return { killed: true, reason: `the check was killed (exit code ${exitCode}), so its results list may lack failures` };
  if (exitCode >= 128) return { killed: false, reason: `the check ended with exit code ${exitCode}, so its results list may lack failures` };
  if (!list) return null;
  let plan;
  try { plan = JSON.parse(fs.readFileSync(planOf(results), 'utf8')); } catch (e) { if (e.code === 'ENOENT') return null; }
  if (!Array.isArray(plan) || !plan.length || plan.some((id) => typeof id !== 'string' || !id.trim()) || new Set(plan).size !== plan.length) {
    return { killed: false, reason: `the check's plan ${path.basename(planOf(results))} is not a nonempty JSON array of unique names` };
  }
  const listed = new Set(list.map((x) => x.id)), missing = plan.filter((id) => !listed.has(id));
  if (!missing.length) return null;
  const names = missing.slice(0, 5).map((id) => id.replace(/\r?\n/g, '\\n')).join(', ');
  return { killed: false, reason: `${missing.length} planned test${missing.length === 1 ? ' has' : 's have'} no result: ${names}${missing.length > 5 ? ` and ${missing.length - 5} more` : ''}` };
}
