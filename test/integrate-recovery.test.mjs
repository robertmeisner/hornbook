// Interruptions, the lock and races around the update (fixture evidence only). hb is killed inside its locked
// section through HB_TEST_INTEGRATE_CRASH, before or after the push; recovery runs in this process.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { git } from './backlog-helpers.mjs';
import { check, COORD, fixture, hb, integrate, journal, journalDir, journalFiles, originMain, refusal, ROOT, useArchon, verifies } from './integrate-helpers.mjs';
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

// The run's worktree path, as the stand-in Archon recorded it.
const worktreeOf = (run) => JSON.parse(fs.readFileSync(path.join(process.env.FAKE_ARCHON_STATE, 'db.json'), 'utf8')).details[run].working_path;

test('after the run\'s worktree is removed, reconcile still records, from the host evidence and the pinned candidate', async () => {
  const p = fixture();
  const { run, j } = killed(p, 'after-push');
  git(p.project, 'worktree', 'remove', '--force', worktreeOf(run));
  const r = await check(p, run, COORD, { reconcile: true });
  assert.equal(r.recorded.status, 'ACCEPTANCE');
  const [v] = verifies(p);
  assert.deepEqual([v.reconciled, v.integrated], [true, j.candidate]);
});

test('without a worktree, a pinned candidate that the host evidence does not back, or no evidence, is refused', async () => {
  const forged = fixture();
  const a = killed(forged, 'after-push');
  git(forged.project, 'worktree', 'remove', '--force', worktreeOf(a.run));
  fs.writeFileSync(path.join(journalDir(forged), `${a.run}.json`), JSON.stringify({ ...a.j, candidate: a.j.reviewedHead }, null, 2));
  assert.equal(await refusal(check(forged, a.run, COORD, { reconcile: true })), 'evidence-missing');
  assert.equal(verifies(forged).length, 0);

  const lost = fixture();
  const b = killed(lost, 'after-push');
  git(lost.project, 'worktree', 'remove', '--force', worktreeOf(b.run));
  fs.rmSync(path.join(journalDir(lost), 'evidence', `${b.run}.json`));
  assert.equal(await refusal(check(lost, b.run, COORD, { reconcile: true })), 'evidence-missing');
  assert.equal(originMain(lost), b.j.candidate);
  assert.equal(verifies(lost).length, 0);
});

test('a journal moved past its intent by hand, without this run\'s push proof, is ambiguous and writes no receipt', async () => {
  const p = fixture();
  const { run } = killed(p, 'before-push');
  const file = path.join(journalDir(p), `${run}.json`);
  fs.writeFileSync(file, JSON.stringify({ ...journal(p, run), phase: 'pushed' }, null, 2));
  const before = originMain(p);
  assert.equal(await refusal(check(p, run)), 'ambiguous-update');
  assert.equal(originMain(p), before);
  assert.equal(verifies(p).length, 0);
});

test('a task fact that moves after the last check refuses the receipt, not the update; the next check refuses for good', async () => {
  const p = fixture();
  useArchon(p);
  // The hook records a new code recheck on DH-1 at exactly the step before the receipt is written.
  const hookCmd = `node "${path.join(ROOT, 'test/fixtures/integrate/move-task.mjs').replaceAll(path.sep, '/')}" "${p.project.replaceAll(path.sep, '/')}"`;
  process.env.HB_TEST_INTEGRATE_HOOK_BEFORE_RECORD = hookCmd;
  try {
    assert.equal(await refusal(integrate(p)), 'receipt-refused');
  } finally {
    delete process.env.HB_TEST_INTEGRATE_HOOK_BEFORE_RECORD;
  }
  const run = journalFiles(p)[0].replace('.json', '');
  const j = journal(p, run);
  assert.deepEqual([j.phase, j.refusal.kind, j.refusal.from, j.candidate === originMain(p)], ['refused', 'hold', 'updated', true]);
  assert.equal(verifies(p).length, 0);
  assert.equal(await refusal(check(p, run)), 'task-changed');
  assert.equal(journal(p, run).refusal.kind, 'final');
  assert.equal(verifies(p).length, 0);
});

test('a push the origin rejects before the update is retried by hb run --check, once the origin accepts it', async () => {
  const p = fixture();
  useArchon(p);
  const hook = path.join(p.remote, 'hooks', 'pre-receive');
  fs.writeFileSync(hook, '#!/bin/sh\nexit 1\n');
  const before = originMain(p);
  assert.equal(await refusal(integrate(p)), 'push-failed');
  const run = journalFiles(p)[0].replace('.json', '');
  assert.deepEqual([journal(p, run).phase, journal(p, run).refusal.kind, journal(p, run).refusal.from], ['refused', 'retry', 'intent']);
  assert.equal(originMain(p), before);
  fs.rmSync(hook);
  const r = await check(p, run);
  assert.equal(r.recorded.status, 'ACCEPTANCE');
  assert.equal(originMain(p), journal(p, run).candidate);
  assert.equal(verifies(p).length, 1);
});

test('a finished run whose candidate has left the target is not-contained, and a reconcile with no window is refused', async () => {
  const p = fixture();
  const r = await integrate(p);
  const before = originMain(p);
  git(p.project, 'push', '-q', '--force', 'origin', `${r.recorded.candidate}~1:refs/heads/main`);
  assert.equal(await refusal(check(p, r.run)), 'not-contained');
  assert.equal(journal(p, r.run).refusal.kind, 'hold');
  assert.equal(verifies(p).length, 1);
  assert.notEqual(originMain(p), before);
  // A run that was never ambiguous has no window to reconcile.
  const q = fixture();
  const done = await integrate(q);
  assert.equal(await refusal(check(q, done.run, COORD, { reconcile: true })), 'no-reconcile-window');
  assert.equal(journal(q, done.run).phase, 'done');
});
