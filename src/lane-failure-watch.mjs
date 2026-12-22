// Runs in the heavy-check supervisor while the synchronous lane host waits.
import fs from 'node:fs';
import path from 'node:path';
import { keepOutput } from './integrate.mjs';
import { LEAK_GUARD, MAX_ALONE, repeatFailure, resultsList, soloAttempt, soloRunAsync, unrunnable } from './rerun-alone.mjs';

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
    active = soloRunAsync(attempt, controller.signal, state).then(result => {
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
