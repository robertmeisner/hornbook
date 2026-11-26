// The second half of test/integrate-recovery.test.mjs, in a file of its own so both halves run side by side: a run
// whose worktree is gone, a journal or a task moved by hand, a rejected push, and closing an integration.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { git } from './backlog-helpers.mjs';
import { closeIntegrate } from '../src/integrate.mjs';
import { check, COORD, fixture, hb, integrate, journal, journalDir, journalFiles, originMain, refusal, ROOT, useArchon, verifies } from './integrate-helpers.mjs';
import { killed, worktreeOf } from './integrate-recovery-helpers.mjs';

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
  // While this journal is open no new launch starts, so the candidate on origin cannot be updated again.
  assert.equal(await refusal(integrate(p)), 'run-unfinished');
  assert.equal(await refusal(check(p, run)), 'task-changed');
  assert.equal(journal(p, run).refusal.kind, 'final');
  assert.equal(verifies(p).length, 0);
  // A new launch merges the moved reviewed head over the earlier candidate.
  await integrate(p);
  assert.notEqual(originMain(p), j.candidate);
  assert.equal(verifies(p).length, 1);
});

test('a push the origin rejects before the update is retried by hb run --check, once the origin accepts it', async () => {
  const p = fixture();
  useArchon(p);
  const hook = path.join(p.remote, 'hooks', 'pre-receive');
  fs.writeFileSync(hook, '#!/bin/sh\nexit 1\n', { mode: 0o755 });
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

// --close ends an integration that has not reached its update intent, so the task can be launched again. It is the launch
// actor's call, once Archon shows the run has ended, and it changes nothing outside the journal.
test('a refused integration before its intent is closed by its launch actor only, and then the task can be launched again', async () => {
  const p = fixture();
  useArchon(p);
  process.env.FAKE_CHECK_FAIL = '1';
  assert.equal(await refusal(integrate(p)), 'check-failed');
  delete process.env.FAKE_CHECK_FAIL;
  const run = journalFiles(p)[0].replace('.json', '');
  const before = originMain(p);
  assert.equal(await refusal(integrate(p)), 'run-unfinished');
  assert.equal(await refusal(Promise.resolve().then(() => closeIntegrate(p.project, run, 'claude:other'))), 'wrong-actor');
  assert.equal(journal(p, run).refusal.code, 'check-failed');
  const closed = hb(p, ['run', '--check', run, '--as', COORD, '--close']);
  assert.equal(closed.status, 0, closed.stderr);
  assert.match(closed.stdout, /checked/);
  assert.deepEqual([journal(p, run).phase, journal(p, run).refusal.code, journal(p, run).refusal.kind, journal(p, run).refusal.from], ['refused', 'closed', 'final', 'checked']);
  assert.equal(await refusal(Promise.resolve().then(() => closeIntegrate(p.project, run, COORD))), 'already-finished');
  assert.equal(originMain(p), before);
  assert.equal(verifies(p).length, 0);
  // Both flags are one recovery each; --close goes with --check.
  assert.match(hb(p, ['run', '--check', run, '--as', COORD, '--close', '--reconcile']).stderr, /--close and --reconcile are different recoveries/);
  assert.match(hb(p, ['run', 'hornbook-integrate', '--task', 'DH-1', '--as', COORD, '--close']).stderr, /--close goes with --check/);
  const r = await integrate(p);
  assert.equal(r.recorded.status, 'ACCEPTANCE');
  assert.equal(originMain(p), journal(p, r.run).candidate);
  assert.equal(verifies(p).length, 1);
});

test('a route refusal keeps a checked integration eligible for local closing', async () => {
  const p = fixture();
  useArchon(p);
  process.env.FAKE_CHECK_FAIL = '1';
  try { assert.equal(await refusal(integrate(p)), 'check-failed'); }
  finally { delete process.env.FAKE_CHECK_FAIL; }
  const run = journalFiles(p)[0].replace('.json', '');
  const before = originMain(p);
  fs.writeFileSync(path.join(p.project, 'harness.json'), '{ invalid');
  await assert.rejects(check(p, run), /workflowRemote routing refused.*invalid JSON/);
  assert.equal(originMain(p), before);
  assert.equal(journal(p, run).intent, undefined);
  assert.equal(closeIntegrate(p.project, run, COORD).closedAt, 'checked');
  assert.equal(verifies(p).length, 0);
});

test('an integration past its update intent cannot be closed; a run still going cannot be closed either', async () => {
  const p = fixture();
  const { run, j } = killed(p, 'before-push');
  const saved = journal(p, run);
  assert.equal(await refusal(Promise.resolve().then(() => closeIntegrate(p.project, run, COORD))), 'close-refused');
  assert.deepEqual(journal(p, run), saved);
  assert.equal(originMain(p), j.target);
  assert.equal(verifies(p).length, 0);
  assert.equal(j.intent.from, j.target);

  const q = fixture();
  const st = useArchon(q);
  process.env.FAKE_CHECK_FAIL = '1';
  assert.equal(await refusal(integrate(q)), 'check-failed');
  delete process.env.FAKE_CHECK_FAIL;
  const open = journalFiles(q)[0].replace('.json', '');
  const dbFile = path.join(st.state, 'db.json');
  const db = JSON.parse(fs.readFileSync(dbFile, 'utf8'));
  db.details[open].status = 'running';
  fs.writeFileSync(`${dbFile}.${process.pid}.tmp`, JSON.stringify(db)); fs.renameSync(`${dbFile}.${process.pid}.tmp`, dbFile);
  assert.equal(await refusal(Promise.resolve().then(() => closeIntegrate(q.project, open, COORD))), 'run-active');
  const closed = hb(q, ['run', '--check', open, '--as', COORD, '--close']);
  assert.notEqual(closed.status, 0);
  assert.match(closed.stderr, /run-active/);
  assert.equal(journal(q, open).phase, 'refused');
  assert.equal(journal(q, open).refusal.code, 'check-failed');
});
