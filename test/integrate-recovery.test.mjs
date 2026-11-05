// Interruptions, the lock and races around the update (fixture evidence only). hb is killed inside its locked
// section through HB_TEST_INTEGRATE_CRASH, before or after the push; recovery runs in this process.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { git } from './backlog-helpers.mjs';
import { check, COORD, fixture, hb, integrate, journal, journalFiles, originMain, refusal, useArchon, verifies } from './integrate-helpers.mjs';
import { sha256 } from '../src/util.mjs';

const lockFile = (p) => path.join(p.project, '.harness/integration/locks', `${sha256(`${git(p.project, 'remote', 'get-url', 'origin')}\0main`)}.lock`);

// hb run in a child process, killed at `point`; returns the run and its journal.
function killed(p, point) {
  useArchon(p);
  const r = hb(p, ['run', 'harness-integrate', '--task', 'DH-1', '--as', COORD], { HB_TEST_INTEGRATE_CRASH: point });
  assert.notEqual(r.status, 0, r.stderr);
  const run = journalFiles(p)[0].replace('.json', '');
  const j = journal(p, run);
  assert.equal(j.phase, 'intent');
  assert.equal(j.pushProof, null);
  assert.ok(fs.existsSync(lockFile(p)), 'the killed process left its lock');
  return { run, j };
}

test('killed before the push: hb run --check takes over the dead lock, pushes and records once', async () => {
  const p = fixture();
  const before = originMain(p);
  const { run, j } = killed(p, 'before-push');
  assert.equal(originMain(p), before);
  const r = await check(p, run);
  assert.equal(r.recorded.status, 'ACCEPTANCE');
  assert.equal(originMain(p), j.candidate);
  assert.equal(fs.existsSync(lockFile(p)), false);
  assert.equal(verifies(p).length, 1);
});

test('killed after the push: equality alone records nothing; --reconcile by the launch actor finishes it once', async () => {
  const p = fixture();
  const { run, j } = killed(p, 'after-push');
  assert.equal(originMain(p), j.candidate);
  assert.equal(await refusal(check(p, run)), 'ambiguous-update');
  assert.deepEqual([journal(p, run).refusal.kind, journal(p, run).refusal.from], ['hold', 'intent']);
  assert.equal(verifies(p).length, 0);
  assert.equal(await refusal(check(p, run, 'claude:other', { reconcile: true })), 'wrong-actor');
  const r = await check(p, run, COORD, { reconcile: true });
  assert.equal(r.recorded.status, 'ACCEPTANCE');
  assert.equal(r.recorded.reconciled, true);
  const [v] = verifies(p);
  assert.deepEqual([v.reconciled, v.integrated], [true, j.candidate]);
  assert.equal(await refusal(check(p, run, COORD, { reconcile: true })), 'reconciled-already');
  assert.equal((await check(p, run)).recorded.status, 'ACCEPTANCE');
  assert.equal(verifies(p).length, 1);
});

test('a candidate someone else published after the intent is ambiguous, not proof', async () => {
  const p = fixture();
  const { run, j } = killed(p, 'before-push');
  git(p.project, 'push', '-q', 'origin', `${j.candidate}:refs/heads/main`);
  assert.equal(await refusal(check(p, run)), 'ambiguous-update');
  assert.equal(verifies(p).length, 0);
});

test('a held lock refuses without touching the journal; a second run that updates first moves the first one\'s target', async () => {
  const p = fixture();
  const st = useArchon(p);
  process.env.FAKE_CHECK_FAIL = '1';
  assert.equal(await refusal(integrate(p)), 'check-failed');
  delete process.env.FAKE_CHECK_FAIL;
  const first = journalFiles(p)[0].replace('.json', '');
  const saved = journal(p, first);
  fs.mkdirSync(path.dirname(lockFile(p)), { recursive: true });
  fs.writeFileSync(lockFile(p), JSON.stringify({ pid: process.pid, host: os.hostname(), at: 'now' }));
  assert.equal(await refusal(check(p, first)), 'lock-held');
  assert.deepEqual(journal(p, first), saved);
  fs.rmSync(lockFile(p));
  // A run refused before its intent does not block a new launch; that one updates main first.
  const second = await integrate(p);
  assert.equal(second.recorded.status, 'ACCEPTANCE');
  assert.equal(await refusal(check(p, first)), 'target-moved');
  assert.equal(originMain(p), journal(p, second.run).candidate);
  assert.equal(verifies(p).length, 1);
  assert.equal(st.checksRun(), 3);
});
