// The solo rerun of a failed check's test files (DH-1000), shared by hb lane check and the hornbook-integrate host check
// (DH-1397): each failed file runs once alone through the release's singleTest, and the check counts as passed when every
// one passes alone. It imports nothing from integrate.mjs; the caller passes keepOutput, which keeps each rerun's output.
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DETACHED, endTree, runTimed, whenReady } from '../components/backlog/lib/process-tree.mjs';
import { LEAK_GUARD, leakOwners, partialFailure, unrunnable } from '../components/backlog/lib/leak-owners.mjs';
import { readJson, sha256 } from './util.mjs';

// The results list a check writes to HB_TEST_RESULTS, in the format the build gate reads: unique {id, status} entries; null when it is not one.
export function resultsList(file) {
  try {
    const list = readJson(file);
    const ok = Array.isArray(list) && list.every((x) => x && typeof x === 'object' && !Array.isArray(x) && Object.keys(x).sort().join() === 'id,status' && typeof x.id === 'string' && x.id.trim() && ['passed', 'failed'].includes(x.status));
    return ok && new Set(list.map((x) => x.id)).size === list.length ? list : null;
  } catch { return null; }
}
export const loadSensitiveOf = (records) => (records ?? []).flatMap((c) => (c.loadSensitive ?? []).map((x) => x.id));
export const loadSensitiveLine = (ids) => `load-sensitive: ${ids.join(' ')} failed in the whole suite and passed alone; each is a flaky test to fix with a task of its own`;
export const repeatFailure = result => result.listed === 'failed' && !result.timedOut && result.exitCode !== 0;
export const MAX_ALONE = 20;
// The leak attribution lives in the module the build gate ships too (DH-1810), so the lane and the build keep one rule.
export { directLeakOwners, LEAK_GUARD, realpathOrNull, unrunnable } from '../components/backlog/lib/leak-owners.mjs';

// One test file run alone through singleTest in `cwd`, with its own results file beside `results` and the check's time
// limit; keepOutput keeps its output. Shared by rerunAlone and the integrate host check's rerun at the target (DH-1420).
export function soloAttempt(project, run, id, { results, singleTest, cwd, execution, keepOutput, env = process.env }) {
  const ms = Math.max(1, Math.min(0x7fffffff, Math.ceil(execution.limitSeconds * 1000)));
  const own = path.join(path.dirname(results), `results-${randomBytes(8).toString('hex')}.json`), argv = singleTest.map((x) => (x === '{test}' ? id : x));
  const t = performance.now();
  const options = { cwd, env: { ...env, HB_TEST_RESULTS: own }, timeout: ms, maxBuffer: 1 << 28 };
  delete options.env.HB_QUICK_PASS_TREE;
  function finish(res) {
    const durationMs = Math.round(performance.now() - t), bytes = Buffer.from(`${res.stdout}${res.stderr}`), { output } = keepOutput(project, run, bytes);
    // listed: the file's own entry in its results list, 'passed' or 'failed', or null when it has none.
    const listed = resultsList(own)?.find((x) => x.id === id)?.status ?? null, passed = res.status === 0 && listed === 'passed';
    return { passed, listed, exitCode: res.status, timedOut: res.status === null, durationMs, output, outputSha256: sha256(bytes) };
  }
  return { argv, options, finish };
}

export function soloRun(project, run, id, settings) {
  const { argv, options, finish } = soloAttempt(project, run, id, settings);
  let res;
  try { res = runTimed(argv[0], argv.slice(1), options); } catch (e) { res = { status: null, stdout: '', stderr: String(e.message) }; }
  return finish(res);
}

// soloRun for a process that must stay responsive to stop signals: one soloAttempt in its own process group, ended at its
// time limit or when signal aborts, graceMs after the first request. endGroup also ends what the run left in its group. A
// group that is not known to have ended sets state.retryUnconfirmed.
export async function soloRunAsync({ argv, options, finish }, signal, state, { graceMs = 1000, endGroup = false } = {}) {
  const { cwd, env, timeout, maxBuffer } = options;
  const file = env.HB_TEST_RESULTS + '.log';
  const fd = fs.openSync(file, 'wx');
  let child, stopping, timer;
  const cancel = () => { stopping ??= endTree(child, { graceMs }); };
  try {
    child = spawn(argv[0], argv.slice(1), { cwd, env, detached: DETACHED, stdio: ['ignore', fd, fd], windowsHide: true });
    signal.addEventListener('abort', cancel, { once: true });
    const clearReady = whenReady(env.HB_TEST_READY_FILE, () => { timer = setTimeout(cancel, timeout); });
    const status = await new Promise(resolve => {
      child.once('error', error => { fs.writeSync(fd, error.message); resolve(null); });
      child.once('exit', resolve);
    });
    clearReady();
    clearTimeout(timer);
    await stopping;
    if (endGroup) await endTree(child, { graceMs });
    if (child.pid) {
      try { process.kill(-child.pid, 0); state.retryUnconfirmed = true; }
      catch (error) { if (error.code !== 'ESRCH') state.retryUnconfirmed = true; }
    }
    if (fs.existsSync(env.HB_TEST_RESULTS + '.running')) state.retryUnconfirmed = true;
    const overflow = fs.fstatSync(fd).size > maxBuffer;
    return finish({ status: stopping || overflow ? null : status, stdout: overflow ? '' : fs.readFileSync(file, 'utf8'), stderr: '' });
  } finally {
    signal.removeEventListener('abort', cancel);
    fs.closeSync(fd);
    fs.unlinkSync(file);
  }
}

// Each selected file runs alone through singleTest in the check's worktree, with its own results file and the check's
// time limit; keepOutput(project, run, bytes) keeps its output. Recovery requires every selected file to pass, every
// guard hook failure to have a usable owner and a results list that stands for the whole failure (partialFailure).
export function rerunAlone(project, run, record, { results, singleTest, cwd, execution, notes, log, keepOutput, env = process.env, progress }) {
  if (!singleTest) return record;
  const early = new Map(progress?.retries);
  const reruns = [];
  function observe(id, { passed, timedOut, durationMs, output }) {
    notes.push(`  ${id}: ${passed ? 'passed' : 'failed'} alone in ${Math.round(durationMs / 1000)} s; output ${output}`);
    reruns.push({ id: randomBytes(16).toString('hex'), durationMs, outcome: passed ? 'passed' : timedOut ? 'timed-out' : 'failed' });
  }
  for (const [id, result] of early) observe(id, result);
  if (early.size) record = { ...record, reruns };
  // DH-2693: the failed files of a check ended at its limit are not why it failed, so none runs alone or is named.
  if (record.timedOut) return record;
  if (progress?.interrupted || progress?.cleanupConfirmed === false) return record;
  if (progress?.confirmed) return { ...record, failedAlone: progress.confirmed, failedOutput: early.get(progress.confirmed)?.output };
  const list = resultsList(results), partial = partialFailure(record.exitCode, results, list);
  if (partial) notes.push(`  ${partial.reason}; this check stays failed`);
  if (partial?.killed || !list) return record;
  let failed = list.filter((x) => x.status === 'failed').map((x) => x.id);
  let complete = !partial;
  if (failed.includes(LEAK_GUARD)) {
    const attribution = leakOwners(log, cwd, list);
    if (attribution.descendant) {
      notes.push('  an after-suite descendant leak keeps this check failed');
      return record;
    }
    complete &&= attribution.complete;
    if (!attribution.complete) notes.push('  direct-child leak attribution is incomplete; this check stays failed');
    failed = [...new Set(failed.flatMap((id) => id === LEAK_GUARD ? attribution.owners : [id]))]
      .filter((id) => !attribution.rejected.has(id));
  }
  if (!failed.length || failed.length > MAX_ALONE || failed.some(unrunnable)) return record;
  if (new Set([...early.keys(), ...failed]).size > MAX_ALONE) return record;
  const loadSensitive = [];
  for (const id of failed) {
    const result = early.get(id) ?? soloRun(project, run, id, { results, singleTest, cwd, execution, keepOutput, env });
    if (!early.has(id)) observe(id, result);
    const { passed, durationMs, output, outputSha256 } = result;
    // An inconclusive lane retry cannot identify a breaking merge.
    if (progress && !passed && !repeatFailure(result)) return { ...record, reruns };
    // DH-1420: failedAlone names the file, so the integrate host check can run it once more at the target.
    // DH-2977: failedOutput is where that run's output lies, which says why it failed.
    if (!passed) return { ...record, reruns, failedAlone: id, failedOutput: output };
    loadSensitive.push({ id, durationMs, output, outputSha256 });
  }
  return complete ? { ...record, exitCode: 0, suiteExitCode: record.exitCode, loadSensitive, reruns } : { ...record, reruns };
}
