// Runs in the heavy-check supervisor while the synchronous lane host waits.
import { keepOutput } from './integrate.mjs';
import { LEAK_GUARD, MAX_ALONE, MAX_BROKEN, repeatFailure, resultsList, soloAttempt, soloRunAsync, unrunnable } from './rerun-alone.mjs';

export function watchFailures({ project, run, singleTest, execution }, env, stop) {
  const results = env.HB_TEST_RESULTS, seen = new Set();
  const state = { retries: [] }, controller = new AbortController();
  const retryEnv = { ...env };
  delete retryEnv.HB_CHANGED_WHOLE_SUITE;
  let active, closed = false, broken = 0; // DH-3151: the runs alone that did not pass, also those that name no file
  function inspect() {
    if (closed || active) return;
    const list = resultsList(results) ?? resultsList(results + '.live');
    if (!list) return;
    const failed = list.filter(x => x.status === 'failed').map(x => x.id);
    // DH-3142: a check with this many broken files is hopeless; its state says what it left out.
    if (broken >= MAX_BROKEN || (state.confirmed && failed.length > MAX_ALONE)) {
      state.limit = { finished: list.length, left: failed.filter(id => id !== LEAK_GUARD && !seen.has(id)).length };
      return stop();
    }
    if (failed.includes(LEAK_GUARD) || failed.some(unrunnable) || failed.length > MAX_ALONE) return;
    const id = failed.find(file => !seen.has(file));
    if (!id || seen.size >= MAX_ALONE) return;
    seen.add(id);
    const attempt = soloAttempt(project, run, id, { results, singleTest, cwd: process.cwd(), execution, keepOutput, env: retryEnv });
    active = soloRunAsync(attempt, controller.signal, state).then(result => {
      state.retries.push([id, result]);
      if (repeatFailure(result)) state.confirmed ??= id;
      if (!result.passed) broken++;
      active = null;
      if (closed) return;
      if (state.retryUnconfirmed) stop();
      else if (result.timedOut || result.notStarted) close();
      else inspect();
    }).catch(error => {
      active = null;
      state.retryUnconfirmed = true;
      console.error('lane retry failed:', error.message);
      stop();
    });
  }
  // A timer, because other programs can hold every file watcher of the user. Each list is complete, so a late look misses nothing.
  const look = setInterval(inspect, 250);
  function close(cancel = false) {
    closed = true;
    clearInterval(look);
    if (cancel) controller.abort();
    return active;
  }
  return { state, close, get busy() { return !!active; } };
}
