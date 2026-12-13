// Runs in the heavy-check supervisor while the synchronous lane host waits.
import fs from 'node:fs';
import path from 'node:path';
import { keepOutput } from './integrate.mjs';
import { LEAK_GUARD, MAX_ALONE, resultsList, soloRun, unrunnable } from './rerun-alone.mjs';

export function watchFailures({ project, run, singleTest, execution }, env, stop) {
  const results = env.HB_TEST_RESULTS, seen = new Map();
  const state = { retries: [] };
  const retryEnv = { ...env };
  delete retryEnv.HB_LANE_WATCH;
  delete retryEnv.HB_CHANGED_WHOLE_SUITE;
  function inspect() {
    const list = resultsList(results) ?? resultsList(results + '.live');
    if (!list) return;
    const failed = list.filter(x => x.status === 'failed').map(x => x.id);
    if (failed.includes(LEAK_GUARD) || failed.some(unrunnable) || failed.length > MAX_ALONE) return;
    for (const id of failed) {
      if (seen.has(id) || seen.size >= MAX_ALONE) continue;
      const result = soloRun(project, run, id, { results, singleTest, cwd: process.cwd(), execution, keepOutput, env: retryEnv });
      seen.set(id, result);
      state.retries.push([id, result]);
      if (result.listed === 'failed' && !result.timedOut && result.exitCode !== 0) {
        state.confirmed = id;
        stop();
        return;
      }
      if (!result.passed) return watcher.close();
    }
  }
  const name = path.basename(results);
  const watcher = fs.watch(path.dirname(results), (_, file) => {
    if (!file || file === name || file === name + '.live') inspect();
  });
  return { state, close: () => watcher.close() };
}
