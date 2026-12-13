// Runs in the heavy-check supervisor while the synchronous lane host waits.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { endTree, whenReady } from '../components/backlog/lib/process-tree.mjs';
import { keepOutput } from './integrate.mjs';
import { LEAK_GUARD, MAX_ALONE, repeatFailure, resultsList, soloAttempt, unrunnable } from './rerun-alone.mjs';

// Keep the supervisor responsive to stop signals. The retry has its own group and registry.
async function retry({ argv, options, finish }, signal, state) {
  const { env, timeout, maxBuffer } = options;
  const file = env.HB_TEST_RESULTS + '.log';
  const fd = fs.openSync(file, 'wx');
  let child, stopping, timer;
  const cancel = () => { stopping ??= endTree(child, { graceMs: 1000 }); };
  try {
    child = spawn(argv[0], argv.slice(1), { env, detached: true, stdio: ['ignore', fd, fd], windowsHide: true });
    signal.addEventListener('abort', cancel, { once: true });
    const clearReady = whenReady(env.HB_TEST_READY_FILE, () => { timer = setTimeout(cancel, timeout); });
    const status = await new Promise(resolve => {
      child.once('error', error => { fs.writeSync(fd, error.message); resolve(null); });
      child.once('exit', resolve);
    });
    clearReady();
    clearTimeout(timer);
    await stopping;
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

export function watchFailures({ project, run, singleTest, execution }, env, stop) {
  const results = env.HB_TEST_RESULTS, seen = new Set();
  const state = { retries: [] }, controller = new AbortController();
  const retryEnv = { ...env };
  delete retryEnv.HB_CHANGED_WHOLE_SUITE;
  let active, closed = false;
  function inspect() {
    if (closed || active) return;
    const list = resultsList(results) ?? resultsList(results + '.live');
    if (!list) return;
    const failed = list.filter(x => x.status === 'failed').map(x => x.id);
    if (failed.includes(LEAK_GUARD) || failed.some(unrunnable) || failed.length > MAX_ALONE) return;
    const id = failed.find(file => !seen.has(file));
    if (!id || seen.size >= MAX_ALONE) return;
    seen.add(id);
    const attempt = soloAttempt(project, run, id, { results, singleTest, cwd: process.cwd(), execution, keepOutput, env: retryEnv });
    active = retry(attempt, controller.signal, state).then(result => {
      state.retries.push([id, result]);
      if (repeatFailure(result)) state.confirmed = id;
      active = null;
      if (closed) return;
      if (state.confirmed || state.retryUnconfirmed) stop();
      else if (result.passed) inspect();
      else close();
    }).catch(error => {
      active = null;
      state.retryUnconfirmed = true;
      console.error('lane retry failed:', error.message);
      stop();
    });
  }
  const name = path.basename(results);
  const watcher = fs.watch(path.dirname(results), (_, file) => {
    if (!file || file === name || file === name + '.live') inspect();
  });
  function close(cancel = false) {
    closed = true;
    watcher.close();
    if (cancel) controller.abort();
    return active;
  }
  return { state, close, get busy() { return !!active; } };
}
