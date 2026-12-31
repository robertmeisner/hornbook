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
// DH-3148: a run alone failed when its own list says so, whatever its exit code; one that hb ended gives no answer.
export const repeatFailure = result => result.listed === 'failed' && !result.timedOut;
export const soloLine = (id, { passed, timedOut, notStarted, durationMs, output }) =>
  `${id}: ${notStarted ? 'could not start' : timedOut ? 'ended by hb' : passed ? 'passed alone' : 'failed alone'} ${notStarted ? 'alone' : `${timedOut ? 'after' : 'in'} ${Math.round(durationMs / 1000)} s`}; output ${output}`;
export const MAX_ALONE = 20;
// DH-3142: a failed check runs its failed files alone until this many did not pass there either. In nearly every failed landing
// check fewer files fail than that, so it leaves out only what a check with one broken helper would list.
export const MAX_BROKEN = 5;
// The files of a record or a lane's result that failed in the check and again alone, { files: [{ file, output }], limit,
// searched }: `limit` is what a check that stopped at the limit left out ({ finished, left }, without `finished` when it
// had ended by itself) and `searched` the file the guilty task was searched for. `files` is empty when every run alone up to the
// limit crashed (DH-3151). An older record names one file; null when none.
export function brokenOf(r) {
  if (r?.broken) return r.broken;
  const file = r?.failedAlone ?? r?.failedTest?.file;
  return file ? { files: [{ file, ...(r.failedOutput && { output: r.failedOutput }) }] } : null;
}
export const limitLine = ({ finished, left }) => {
  if (finished === undefined) return `${left} failed test file${left === 1 ? '' : 's'} did not run again alone`;
  return `the check ended early: ${finished} test files had finished, ${left ? `${left} failed one${left === 1 ? '' : 's'} did not run again alone` : 'and every failed one ran again alone'}`;
};
export const searchedLine = ({ files, searched }) => searched && files.length > 1 ? `the guilty task was searched for ${searched} only; the other files are not shown to be its fault` : null;
export const brokenLines = (broken) => !broken ? [] : [
  ...broken.files.map(({ file, output }) => `failed test file: ${file}${output ? ` (output ${output})` : ''}`),
  broken.limit && limitLine(broken.limit), searchedLine(broken),
].filter(Boolean);
// The leak attribution lives in the module the build gate ships too (DH-1810), so the lane and the build keep one rule.
export { directLeakOwners, LEAK_GUARD, realpathOrNull, unrunnable } from '../components/backlog/lib/leak-owners.mjs';

// One test file run alone through singleTest in `cwd`, with its own results file beside `results` and the check's time
// limit; keepOutput keeps its output. Shared by rerunAlone and the integrate host check's rerun at the target (DH-1420).
// DH-3148: `timedOut` says that hb ended the run and `notStarted` that it never began; a run without an exit code that is
// neither crashed.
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
    return { passed, listed, exitCode: res.status, timedOut: !!res.timedOut, ...(res.notStarted && { notStarted: true }), durationMs, output, outputSha256: sha256(bytes) };
  }
  return { argv, options, finish };
}

export function soloRun(project, run, id, settings) {
  const { argv, options, finish } = soloAttempt(project, run, id, settings);
  const t = performance.now();
  let res;
  try { res = runTimed(argv[0], argv.slice(1), options); } catch (error) { res = { status: null, stdout: '', stderr: '', error }; }
  const { error } = res;
  // The supervisor of a run with a ready file ends itself with the run, so its signal and the time tell hb's end from a crash.
  const timedOut = error ? error.code === 'ETIMEDOUT' : !!options.env.HB_TEST_READY_FILE && res.signal === 'SIGKILL' && performance.now() - t >= options.timeout;
  const notStarted = !!error && !timedOut && error.code !== 'ENOBUFS';
  return finish({ ...res, timedOut, notStarted, ...(notStarted && { stderr: `${res.stderr}${error.message}` }) });
}

// soloRun for a process that must stay responsive to stop signals: one soloAttempt in its own process group, ended at its
// time limit or when signal aborts, graceMs after the first request. endGroup also ends what the run left in its group. A
// group that is not known to have ended sets state.retryUnconfirmed.
export async function soloRunAsync({ argv, options, finish }, signal, state, { graceMs = 1000, endGroup = false } = {}) {
  const { cwd, env, timeout, maxBuffer } = options;
  const file = env.HB_TEST_RESULTS + '.log';
  const fd = fs.openSync(file, 'wx');
  let child, stopping, timer, notStarted = false;
  const cancel = () => { stopping ??= endTree(child, { graceMs }); };
  try {
    child = spawn(argv[0], argv.slice(1), { cwd, env, detached: DETACHED, stdio: ['ignore', fd, fd], windowsHide: true });
    signal.addEventListener('abort', cancel, { once: true });
    const clearReady = whenReady(env.HB_TEST_READY_FILE, () => { timer = setTimeout(cancel, timeout); });
    const status = await new Promise(resolve => {
      child.once('error', error => { notStarted = true; fs.writeSync(fd, error.message); resolve(null); });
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
    return finish({ status: stopping || overflow ? null : status, timedOut: !!stopping, notStarted, stdout: overflow ? '' : fs.readFileSync(file, 'utf8'), stderr: '' });
  } finally {
    signal.removeEventListener('abort', cancel);
    fs.closeSync(fd);
    fs.unlinkSync(file);
  }
}

// Each selected file runs alone through singleTest in the check's worktree, with its own results file and the check's
// time limit, until MAX_BROKEN of them did not pass there either; keepOutput(project, run, bytes) keeps its output. Recovery requires every selected file to pass, every
// guard hook failure to have a usable owner and a results list that stands for the whole failure (partialFailure).
export function rerunAlone(project, run, record, { results, singleTest, cwd, execution, notes, log, keepOutput, env = process.env, progress }) {
  if (!singleTest) return record;
  const early = new Map(progress?.retries);
  const reruns = [];
  function observe(id, result) {
    const { passed, timedOut, durationMs } = result;
    notes.push(`  ${soloLine(id, result)}`);
    reruns.push({ id: randomBytes(16).toString('hex'), durationMs, outcome: passed ? 'passed' : timedOut ? 'timed-out' : 'failed' });
  }
  for (const [id, result] of early) observe(id, result);
  if (early.size) record = { ...record, reruns };
  // DH-1420: failedAlone names the first file that failed again alone, and DH-2977: failedOutput is where that run's output
  // lies, which says why it failed. DH-3142: `broken` holds them all.
  const files = [...new Set([progress?.confirmed, ...[...early].filter(([, x]) => repeatFailure(x)).map(([id]) => id)])]
    .filter(Boolean).map((file) => ({ file, output: early.get(file)?.output }));
  // DH-3151: a run alone that crashed names no file but counts towards the limit, which is said also when no file is named.
  let broken = [...early.values()].filter((x) => !x.passed).length;
  const named = (limit) => (files.length ? { ...record, failedAlone: files[0].file, failedOutput: files[0].output, broken: { files, ...(limit && { limit }) } }
    : limit && broken >= MAX_BROKEN ? { ...record, broken: { files, limit } } : record);
  // DH-2693: the other failed files of a check that hb ended, or whose processes may still be there, do not run alone.
  if (record.timedOut || progress?.interrupted || progress?.cleanupConfirmed === false || progress?.limit) return named(progress?.limit);
  const list = resultsList(results), partial = partialFailure(record.exitCode, results, list);
  if (partial) notes.push(`  ${partial.reason}; this check stays failed`);
  if (partial?.killed || !list) return named();
  let failed = list.filter((x) => x.status === 'failed').map((x) => x.id);
  // DH-3148: a file whose early run did not pass counts to the end, also when the final list leaves it out.
  let complete = !partial && !files.length && [...early.values()].every((x) => x.passed);
  if (failed.includes(LEAK_GUARD)) {
    const attribution = leakOwners(log, cwd, list);
    if (attribution.descendant) {
      notes.push('  an after-suite descendant leak keeps this check failed');
      return named();
    }
    complete &&= attribution.complete;
    if (!attribution.complete) notes.push('  direct-child leak attribution is incomplete; this check stays failed');
    failed = [...new Set(failed.flatMap((id) => id === LEAK_GUARD ? attribution.owners : [id]))]
      .filter((id) => !attribution.rejected.has(id));
  }
  const done = new Set(early.keys());
  const rest = () => { const left = failed.filter((id) => !done.has(id)).length; return left ? { left } : undefined; };
  if (!failed.length || failed.some(unrunnable) || new Set([...done, ...failed]).size > MAX_ALONE) return named(rest());
  const loadSensitive = [];
  for (const id of failed) {
    if (broken >= MAX_BROKEN) break;
    const result = early.get(id) ?? soloRun(project, run, id, { results, singleTest, cwd, execution, keepOutput, env });
    if (!early.has(id)) observe(id, result);
    done.add(id);
    const { passed, durationMs, output, outputSha256 } = result;
    if (passed) { loadSensitive.push({ id, durationMs, output, outputSha256 }); continue; }
    complete = false;
    if (!early.has(id)) broken++;
    // An inconclusive lane retry cannot identify a breaking merge, and a run that hb ended or that never began shows no fault.
    const unclear = result.timedOut || result.notStarted;
    if ((progress ? repeatFailure(result) : !unclear) && !files.some((x) => x.file === id)) files.push({ file: id, output });
    // The next file could take the whole time limit again, or not start either.
    if (unclear) { record = { ...record, unclear: soloLine(id, result) }; break; }
  }
  record = { ...record, reruns };
  return complete ? { ...record, exitCode: 0, suiteExitCode: record.suiteExitCode ?? record.exitCode, loadSensitive } : named(rest());
}
