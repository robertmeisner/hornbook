// The leak attribution of the suite's process-leak guard (DH-1000, DH-1810): which test files a failed guard entry blames.
// Shipped byte-identical in components/backlog/lib/ (hb lane check and the integrate host check) and components/workflows/.shared/
// (the build's checks gate), so the lane and the build keep one rule. Node built-ins only.
import fs from 'node:fs';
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
