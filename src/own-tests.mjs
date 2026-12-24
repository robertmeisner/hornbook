// The lane's own test files side by side (DH-2558). hb lane check is synchronous, so a helper process,
// src/own-tests-run.mjs, starts the files and waits for them.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { heavyCheckSettings } from '../components/backlog/lib/heavy-checks.mjs';
import { landingWorkers } from '../components/backlog/lib/landing-workers.mjs';
import { DETACHED, runTimed } from '../components/backlog/lib/process-tree.mjs';
import { builderRoot, startEnv } from './identity.mjs';
import { readJson } from './util.mjs';

const HELPER = path.join(builderRoot, 'src/own-tests-run.mjs');

// A file's verdict: only its own entry in its results list says passed or failed; null is a file with no result.
export const ownVerdict = (r) => (!r || r.timedOut ? 'unknown' : r.listed ?? 'unknown');

// How many of `files` test files run at once under a worker budget, and the workers each is told; without a budget (null)
// four run at once and none is told a number.
export function ownTestShare(budget, files) {
  const together = Math.min(4, budget ?? 4, files);
  return { together, workers: budget === null ? null : Math.floor(budget / together) };
}

// Runs every file, then each failed one again alone, in order, until one fails again. first and again hold soloRun's
// results by the file's index (null: no result); unconfirmed says whose processes may still run, or is null. `held` says
// whether the check holds a slot, whose worker budget is then shared as heavy-check-run.mjs gives it to one check.
export function ownTestsTogether(project, run, files, { dir, held, env, ...settings }) {
  const budget = held ? landingWorkers({ cores: os.availableParallelism(), limit: heavyCheckSettings(env, project).limit }) : null;
  const { together, workers } = ownTestShare(budget, files.length);
  const job = path.join(dir, 'own-tests.json'), report = path.join(dir, 'own-tests-report.json');
  fs.writeFileSync(job, JSON.stringify({ project, run, files, together, workers, budget, settings, report }));
  // HB_LANE_WATCH asks the project's runner to end what its tests detached when it is stopped, as under the lane's watch.
  const helperEnv = { ...env, ...(DETACHED && { HB_LANE_WATCH: '1' }) };
  const t = performance.now();
  const res = runTimed(process.execPath, [HELPER, job, String(process.pid)], { cwd: dir, env: helperEnv, ...startEnv(helperEnv) });
  const done = { together, durationMs: Math.round(performance.now() - t) };
  const said = readJson(report, null);
  // A helper that ended without its report cannot say that its test processes ended.
  if (!said) return { ...done, first: [], again: [], unconfirmed: `the helper that runs them ended without a report (${res.stderr.trim().split('\n').pop() || res.signal || `exit ${res.status}`})` };
  const left = files.filter((_, i) => said.first[i]?.unconfirmed || said.again[i]?.unconfirmed);
  return { ...done, ...said, unconfirmed: left.length ? `the end of the processes ${left.join(' ')} started is unconfirmed` : null };
}
