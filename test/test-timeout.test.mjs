// DH-169: every test has a per-test limit, and a test that never settles fails while the rest of its file runs; the dead
// owner DEAD_PID is answered by the test, not by the operating system.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import path from 'node:path';
import nodeTest from 'node:test';
import { fileURLToPath } from 'node:url';
import { gone } from '../src/archon.mjs';
import { DEAD_PID, installDeadPid } from './dead-pid.mjs';
import { suiteArgs } from './run-suite.mjs';

// This file tests Node's own test runner (node --test), whose output Bun's test runner does not give: under Bun the file
// is one skipped case naming that reason, and its cases do not register (DH-1910).
const UNDER_BUN = process.versions.bun ? "under Bun: this file tests Node's test runner (node --test), which Bun's runner does not replace" : '';
if (UNDER_BUN) nodeTest(UNDER_BUN, { skip: UNDER_BUN }, () => {});
const test = UNDER_BUN ? () => {} : nodeTest;

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const LIMIT = '--test-timeout=1800000';
// The hung fixture's run ends in about a second; a run still going at this point is ended, with every process it started.
const RUN_MS = 60000;
// A child's own run count and test options must not leak into the fixture's run.
const env = { ...process.env };
delete env.NODE_TEST_CONTEXT;
delete env.NODE_OPTIONS;

// Runs node --test on the hung fixture, whose hung test has its own 500 ms limit; the run's --test-timeout, which Node 20 and
// 22 also apply to the whole file, is set so far above it that only the test's limit fires. On Windows the runner's tree is ended by taskkill /T, elsewhere its process group.
function runHung() {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ['--test', '--test-timeout=30000', '--test-reporter=tap', 'test/fixtures/hung-test.mjs'],
      { cwd: root, env, windowsHide: true, detached: process.platform !== 'win32' });
    let out = '';
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { out += d; });
    const timer = setTimeout(() => {
      try {
        if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, timeout: 10000 });
        else process.kill(-child.pid, 'SIGKILL');
      } catch {}
      resolve({ timedOut: true, out });
    }, RUN_MS);
    child.on('close', (status, signal) => { clearTimeout(timer); resolve({ timedOut: false, status, signal, out }); });
  });
}

test('suiteArgs: every build gets the per-test limit right after --test', () => {
  assert.deepEqual(suiteArgs({ cores: 20, active: 1 }), ['--test', LIMIT, 'test/**/*.test.mjs']);
  assert.deepEqual(suiteArgs({ cores: 20, active: 4 }), ['--test', LIMIT, '--test-concurrency=5', 'test/**/*.test.mjs']);
  assert.deepEqual(suiteArgs({ cores: 20, active: 1, timeoutMs: 500 }), ['--test', '--test-timeout=500', 'test/**/*.test.mjs']);
});

test('a test that never settles fails at its limit, and the next test in its file still runs', async () => {
  const r = await runHung();
  assert.equal(r.timedOut, false, `the run was still going after ${RUN_MS} ms and was ended: ${r.out}`);
  assert.equal(r.signal, null);
  assert.notEqual(r.status, 0);
  assert.match(r.out, /^not ok 1 - never settles$/m);
  assert.match(r.out, /test timed out after 500ms/);
  assert.match(r.out, /^ok 2 - passes after the timed-out test$/m);
});

test('dead-pid: with the helper in effect gone(DEAD_PID) is decided by the test; a direct call reaches the real process.kill', () => {
  const real = process.kill;
  const calls = [];
  // A stand-in for the operating system that reports every pid alive, so only the simulation can make DEAD_PID gone.
  process.kill = (pid) => {
    calls.push(pid);
    if (pid === DEAD_PID) throw Object.assign(new Error('real EPERM'), { code: 'EPERM' });
    return true;
  };
  const restore = installDeadPid();
  try {
    assert.equal(gone(DEAD_PID), true);
    assert.equal(gone(process.pid), false);
    assert.equal(process.kill(process.pid, 0), true);
    assert.throws(() => process.kill(DEAD_PID, 0), (e) => e.code === 'EPERM' && e.simulated !== true);
    assert.deepEqual(calls, [process.pid, process.pid, DEAD_PID], 'gone(DEAD_PID) never reached the real call');
  } finally {
    restore();
    process.kill = real;
  }
});

test('dead-pid: over the real process.kill, gone(DEAD_PID) is true, a direct call is the OS error, and this process is still found', () => {
  const restore = installDeadPid();
  try {
    assert.equal(gone(DEAD_PID), true);
    // The real call answers for DEAD_PID: its error is the OS's, so it is not marked simulated.
    assert.throws(() => process.kill(DEAD_PID, 0), (e) => e.code === 'ESRCH' && e.simulated !== true);
    assert.equal(gone(process.pid), false);
    assert.equal(process.kill(process.pid, 0), true);
  } finally {
    restore();
  }
});
