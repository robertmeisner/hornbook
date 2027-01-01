// Shared by the integrate-recovery test files: the lock file, hb beside other processes, and a run killed inside its locked section.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { git } from './backlog-helpers.mjs';
import { DEAD_PID } from './dead-pid.mjs';
import { COORD, hb, journal, ROOT, useArchon } from './integrate-helpers.mjs';
import { sha256 } from '../src/util.mjs';

export const lockFile = (p) => path.join(p.project, '.harness/integration/locks', `${sha256(`${git(p.project, 'remote', 'get-url', 'origin')}\0main`)}.lock`);

// hb in a child process that runs alongside others: its exit status and stderr, without blocking the test's event loop.
export const cli = (p, args) => new Promise((resolve) => {
  const child = spawn(process.execPath, [path.join(ROOT, 'bin/hb.mjs'), ...args, '--project', p.project], { env: process.env, windowsHide: true });
  let stderr = '';
  child.stderr.on('data', (d) => { stderr += d; });
  child.on('close', (status) => resolve({ status, stderr }));
});

// Puts the number no process has into the lock a killed hb left: another program can take the killed one's number.
export function ownerGone(lock) {
  const left = JSON.parse(fs.readFileSync(lock, 'utf8'));
  fs.writeFileSync(lock, JSON.stringify({ ...left, pid: DEAD_PID }));
}

// hb run in a child process, killed at `point`; returns the run, its journal and the stand-in Archon.
export function killed(p, point) {
  const st = useArchon(p);
  const launch = hb(p, ['run', 'hornbook-integrate', '--task', 'DH-1', '--as', COORD]);
  assert.equal(launch.status, 0, launch.stderr);
  const run = JSON.parse(launch.stdout).run;
  const r = hb(p, ['run', '--check', run, '--as', COORD], { HB_TEST_INTEGRATE_CRASH: point });
  assert.notEqual(r.status, 0, r.stderr);
  const j = journal(p, run);
  assert.equal(j.phase, 'intent');
  assert.equal(j.pushProof, null);
  assert.ok(fs.existsSync(lockFile(p)), 'the killed process left its lock');
  ownerGone(lockFile(p));
  return { run, j, st };
}

// The run's worktree path, as the stand-in Archon recorded it.
export const worktreeOf = (run) => JSON.parse(fs.readFileSync(path.join(process.env.FAKE_ARCHON_STATE, 'db.json'), 'utf8')).details[run].working_path;
