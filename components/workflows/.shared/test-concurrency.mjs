// DH-143: how many test processes one build may run, when several builds share the cores. Node built-ins only.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

// null: no cap, Node's default. Otherwise the cores shared out among the active builds, and never below 2.
export function testConcurrency({ cores, active }) {
  return active <= 1 ? null : Math.max(2, Math.floor(cores / active));
}

// HB_ACTIVE_BUILDS, when non-empty, is the count. Otherwise it is the tasks in flight on origin/hb/backlog as this
// checkout holds it: the read fetches nothing and writes no file or ref. A checkout with no ledger counts as 1.
export function activeBuilds(env, cwd) {
  const override = env.HB_ACTIVE_BUILDS;
  if (override) {
    if (!/^[1-9]\d*$/.test(override)) throw new Error(`HB_ACTIVE_BUILDS must be a positive whole number, not "${override}"`);
    return Number(override);
  }
  const script = path.join(cwd, '.harness/bin/task.mjs');
  if (!fs.existsSync(script)) return 1;
  if (spawnSync('git', ['rev-parse', '--verify', '--quiet', 'origin/hb/backlog^{commit}'], { cwd, encoding: 'utf8', windowsHide: true }).status !== 0) return 1;
  // HB_ACTOR is cleared so a malformed actor in the caller's environment cannot break a read that needs no actor.
  const res = spawnSync(process.execPath, [script, 'next', '--parallel', '1', '--json', '--ref', 'origin/hb/backlog'], { cwd, encoding: 'utf8', env: { ...env, HB_ACTOR: '' }, windowsHide: true });
  if (res.status !== 0) throw new Error(`cannot count the tasks in flight: ${res.stderr.trim()}`);
  const { inFlight } = JSON.parse(res.stdout);
  return Math.max(1, inFlight.length);
}
