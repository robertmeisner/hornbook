// DH-1560: the newest recorded check setup and its doctor line. Only a run's top-level check-setup.json is read, never a
// post-fix round's, and its lfs field is the LFS content in the worktree after setup, never a download size.
import path from 'node:path';
import { readJson } from './util.mjs';

// From runs.jsonl lines (oldest first), the newest run whose artifacts hold a readable check-setup.json, else null.
export function lastCheckSetup(lines) {
  for (const line of [...lines].reverse()) {
    if (typeof line?.artifacts !== 'string') continue;
    let record;
    try { record = readJson(path.join(line.artifacts, 'check-setup.json'), null); } catch { continue; }
    if (!record || typeof record !== 'object') continue;
    const { durationMs, exitCode, timedOut, lfs } = record;
    return { run: line.run, workflow: line.workflow, durationMs, exitCode, timedOut, lfs };
  }
  return null;
}

// Decimal units with one decimal; null below 1000 bytes.
const size = (bytes) => {
  for (const [unit, n] of [['GB', 1e9], ['MB', 1e6], ['kB', 1e3]]) if (bytes >= n) return `${(bytes / n).toFixed(1)} ${unit}`;
  return null;
};

export function checkSetupLine(setup) {
  if (!setup) return 'lfs check setup: unknown; no recorded run has a check setup record';
  const head = `lfs check setup: run ${setup.run} (${setup.workflow})`;
  const s = Number.isFinite(setup.durationMs) ? `${Math.round(setup.durationMs / 1000)} s` : 'an unknown time';
  if (setup.timedOut) return `${head} timed out after ${s}; LFS content in its worktree unknown`;
  if (setup.exitCode !== 0) return `${head} failed (exit ${setup.exitCode}) after ${s}; LFS content in its worktree unknown`;
  const bytes = setup.lfs?.bytes;
  if (!Number.isFinite(bytes)) return `${head} took ${s}; LFS content in its worktree unknown (not recorded)`;
  const shown = size(bytes);
  return `${head} took ${s}; ${bytes} bytes${shown ? ` (${shown})` : ''} of LFS content in its worktree`;
}
