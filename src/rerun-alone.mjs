// The solo rerun of a failed check's test files (DH-1000), shared by hb lane check and the hornbook-integrate host check
// (DH-1397): each failed file runs once alone through the release's singleTest, and the check counts as passed when every
// one passes alone. It imports nothing from integrate.mjs; the caller passes keepOutput, which keeps each rerun's output.
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import { runTimed } from '../components/backlog/lib/process-tree.mjs';
import { readJson, sha256 } from './util.mjs';

// The results list a check writes to HB_TEST_RESULTS, in the format the build gate reads: unique {id, status} entries; null when it is not one.
export function resultsList(file) {
  try {
    const list = readJson(file);
    const ok = Array.isArray(list) && list.every((x) => x && typeof x === 'object' && !Array.isArray(x) && Object.keys(x).sort().join() === 'id,status' && typeof x.id === 'string' && x.id.trim() && ['passed', 'failed'].includes(x.status));
    return ok && new Set(list.map((x) => x.id)).size === list.length ? list : null;
  } catch { return null; }
}
// An id that is absolute, climbs out of the checkout or reads as an option is never run as a test argument.
export const unrunnable = (id) => path.isAbsolute(id) || /^\.\.(?:[\\/]|$)/.test(path.normalize(id)) || id.startsWith('-');
export const loadSensitiveOf = (records) => (records ?? []).flatMap((c) => (c.loadSensitive ?? []).map((x) => x.id));
export const loadSensitiveLine = (ids) => `load-sensitive: ${ids.join(' ')} failed in the whole suite and passed alone; each is a flaky test to fix with a task of its own`;
export const MAX_ALONE = 20;
export const LEAK_GUARD = 'test/process-leaks.mjs';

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

// One test file run alone through singleTest in `cwd`, with its own results file beside `results` and the check's time
// limit; keepOutput keeps its output. Shared by rerunAlone and the integrate host check's rerun at the target (DH-1420).
export function soloRun(project, run, id, { results, singleTest, cwd, execution, keepOutput, env = process.env }) {
  const ms = Math.max(1, Math.min(0x7fffffff, Math.ceil(execution.limitSeconds * 1000)));
  const own = path.join(path.dirname(results), `results-${randomBytes(8).toString('hex')}.json`), argv = singleTest.map((x) => (x === '{test}' ? id : x));
  const t = performance.now();
  let res;
  try { res = runTimed(argv[0], argv.slice(1), { cwd, env: { ...env, HB_TEST_RESULTS: own }, timeout: ms, maxBuffer: 1 << 28 }); } catch (e) { res = { status: null, stdout: '', stderr: String(e.message) }; }
  const durationMs = Math.round(performance.now() - t), bytes = Buffer.from(`${res.stdout}${res.stderr}`), { output } = keepOutput(project, run, bytes);
  const passed = res.status === 0 && resultsList(own)?.find((x) => x.id === id)?.status === 'passed';
  return { passed, timedOut: res.status === null, durationMs, output, outputSha256: sha256(bytes) };
}

// Each selected file runs alone through singleTest in the check's worktree, with its own results file and the check's
// time limit; keepOutput(project, run, bytes) keeps its output. Recovery requires every selected file to pass and every
// guard hook failure to have a usable owner.
export function rerunAlone(project, run, record, { results, singleTest, cwd, execution, notes, log, keepOutput, env = process.env }) {
  if (!singleTest) return record;
  const list = resultsList(results);
  if (!list) return record;
  let failed = list.filter((x) => x.status === 'failed').map((x) => x.id);
  let complete = true;
  if (failed.includes(LEAK_GUARD)) {
    const plain = stripVTControlCharacters(log);
    // The outer spec reporter writes its failure summary after forwarding nested test output.
    const summaries = plain.split(/^✖ failing tests:\r?$/m);
    const summary = summaries.length > 1 ? summaries.at(-1) : '';
    if (/^leaked Node process from /m.test(summary || plain)) {
      notes.push('  an after-suite descendant leak keeps this check failed');
      return record;
    }
    const attribution = directLeakOwners(summary, cwd, list);
    complete = attribution.complete;
    if (!complete) notes.push('  direct-child leak attribution is incomplete; this check stays failed');
    failed = [...new Set(failed.flatMap((id) => id === LEAK_GUARD ? attribution.owners : [id]))]
      .filter((id) => !attribution.rejected.has(id));
  }
  if (!failed.length || failed.length > MAX_ALONE || failed.some(unrunnable)) return record;
  const loadSensitive = [], reruns = [];
  for (const id of failed) {
    const { passed, timedOut, durationMs, output, outputSha256 } = soloRun(project, run, id, { results, singleTest, cwd, execution, keepOutput, env });
    notes.push(`  ${id}: ${passed ? 'passed' : 'failed'} alone in ${Math.round(durationMs / 1000)} s; output ${output}`);
    // DH-1167: each actual rerun keeps its time and outcome, also when recovery fails; the verdict never reads it.
    reruns.push({ id: randomBytes(16).toString('hex'), durationMs, outcome: passed ? 'passed' : timedOut ? 'timed-out' : 'failed' });
    // DH-1420: failedAlone names the file, so the integrate host check can run it once more at the target.
    if (!passed) return { ...record, reruns, failedAlone: id };
    loadSensitive.push({ id, durationMs, output, outputSha256 });
  }
  return complete ? { ...record, exitCode: 0, suiteExitCode: record.exitCode, loadSensitive, reruns } : { ...record, reruns };
}
