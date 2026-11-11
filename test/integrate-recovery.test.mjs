// Interruptions, the lock and races around the update (fixture evidence only). hb is killed inside its locked
// section through HB_TEST_INTEGRATE_CRASH, before or after the push; recovery runs in this process.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { git } from './backlog-helpers.mjs';
import { check, COORD, fixture, hb, integrate, journal, journalDir, journalFiles, moveTaskIn, originMain, otherClone, refusal, useArchon, verifies } from './integrate-helpers.mjs';
import { cli, killed, lockFile } from './integrate-recovery-helpers.mjs';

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

test('a candidate another clone published requires explicit reconciliation', async () => {
  const p = fixture();
  const { run, j } = killed(p, 'before-push');
  const other = otherClone(p);
  git(other, 'fetch', '-q', p.project, `refs/hb/integrate/${run}`);
  git(other, 'push', '-q', 'origin', `${j.candidate}:refs/heads/main`);
  assert.equal(await refusal(check(p, run)), 'ambiguous-update');
  assert.equal(await refusal(check(p, run, 'claude:other', { reconcile: true })), 'wrong-actor');
  assert.equal((await check(p, run, COORD, { reconcile: true })).recorded.reconciled, true);
  assert.equal(originMain(p), j.candidate);
  assert.equal(verifies(p).length, 1);
});

test('a fact another clone changes inside the fetch window is seen by the finish, not reused from the launch read', async () => {
  const p = fixture();
  useArchon(p);
  process.env.FAKE_CHECK_FAIL = '1';
  assert.equal(await refusal(integrate(p)), 'check-failed');
  delete process.env.FAKE_CHECK_FAIL;
  const run = journalFiles(p)[0].replace('.json', '');
  const before = originMain(p);
  // This clone fetched a moment ago, so a read that reuses that fetch would still see DH-1 as it was at launch.
  assert.equal(moveTaskIn(otherClone(p)).status, 0);
  assert.equal(await refusal(check(p, run)), 'task-changed');
  assert.equal(originMain(p), before);
  assert.equal(verifies(p).length, 0);
});

test('two hb run --check finishes started together: one updates and records once; the other refuses and leaves the journal alone', async () => {
  const p = fixture();
  useArchon(p);
  process.env.FAKE_CHECK_FAIL = '1';
  assert.equal(await refusal(integrate(p)), 'check-failed');
  delete process.env.FAKE_CHECK_FAIL;
  const run = journalFiles(p)[0].replace('.json', '');
  const [a, b] = await Promise.all([cli(p, ['run', '--check', run, '--as', COORD]), cli(p, ['run', '--check', run, '--as', COORD])]);
  // Each finish either holds the lock and refuses (lock-held), or runs after the other and re-verifies without a new receipt.
  assert.ok(a.status === 0 || b.status === 0, `${a.stderr}\n${b.stderr}`);
  for (const r of [a, b].filter((x) => x.status !== 0)) assert.match(r.stderr, /\[lock-held\]/);
  assert.equal(journal(p, run).phase, 'done');
  assert.equal(verifies(p).length, 1);
  assert.equal(originMain(p), journal(p, run).candidate);
});

test('a launch killed before Archon named its run blocks the next launch, and the refusal says how to clear it', async () => {
  const p = fixture();
  useArchon(p);
  fs.mkdirSync(journalDir(p), { recursive: true });
  fs.writeFileSync(path.join(journalDir(p), 'stuck.json'), JSON.stringify({ v: 1, launch: 'stuck', run: null, task: 'DH-1', phase: 'launching', actor: COORD, base: 'hb/integrate-base/stuck' }));
  const err = await integrate(p).catch((e) => e);
  assert.equal(err.code, 'run-unfinished');
  assert.match(err.message, /recover-launch stuck --as claude:coord/);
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
  // The refused run is still open, so a second launch is refused until it is finished or closed.
  assert.equal(await refusal(integrate(p)), 'run-unfinished');
  const r = await check(p, first);
  assert.equal(r.recorded.status, 'ACCEPTANCE');
  assert.equal(originMain(p), journal(p, first).candidate);
  assert.equal(verifies(p).length, 1);
  assert.equal(st.checksRun(), 2);
});

test('a candidate another process in this clone pushed after the intent is not this run\'s push, though this clone\'s reflog shows it', async () => {
  const p = fixture();
  const { run, j } = killed(p, 'before-push');
  // The same clone, a second process: git writes "update by push" to refs/remotes/origin/main, which a reflog check would accept.
  git(p.project, 'push', '-q', 'origin', `${j.candidate}:refs/heads/main`);
  assert.match(git(p.project, 'reflog', 'show', '--format=%gs', 'refs/remotes/origin/main'), /update by push/);
  assert.equal(await refusal(check(p, run)), 'ambiguous-update');
  assert.equal((await check(p, run, COORD, { reconcile: true })).recorded.reconciled, true);
  assert.equal(journal(p, run).pushProof, null);
  assert.equal(originMain(p), j.candidate);
  assert.equal(verifies(p).length, 1);
});
