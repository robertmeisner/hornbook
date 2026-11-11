// Interruptions, the lock and races around the update (fixture evidence only). hb is killed inside its locked
// section through HB_TEST_INTEGRATE_CRASH, before or after the push; recovery runs in this process.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { git } from './backlog-helpers.mjs';
import { closeIntegrate } from '../src/integrate.mjs';
import { check, COORD, fixture, hb, integrate, journal, journalDir, journalFiles, moveTaskIn, originMain, otherClone, refusal, ROOT, useArchon, verifies } from './integrate-helpers.mjs';
import { sha256 } from '../src/util.mjs';

const lockFile = (p) => path.join(p.project, '.harness/integration/locks', `${sha256(`${git(p.project, 'remote', 'get-url', 'origin')}\0main`)}.lock`);

// hb in a child process that runs alongside others: its exit status and stderr, without blocking the test's event loop.
const cli = (p, args) => new Promise((resolve) => {
  const child = spawn(process.execPath, [path.join(ROOT, 'bin/hb.mjs'), ...args, '--project', p.project], { env: process.env, windowsHide: true });
  let stderr = '';
  child.stderr.on('data', (d) => { stderr += d; });
  child.on('close', (status) => resolve({ status, stderr }));
});

// hb run in a child process, killed at `point`; returns the run and its journal.
function killed(p, point) {
  useArchon(p);
  const launch = hb(p, ['run', 'harness-integrate', '--task', 'DH-1', '--as', COORD]);
  assert.equal(launch.status, 0, launch.stderr);
  const run = JSON.parse(launch.stdout).run;
  const r = hb(p, ['run', '--check', run, '--as', COORD], { HB_TEST_INTEGRATE_CRASH: point });
  assert.notEqual(r.status, 0, r.stderr);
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
  assert.match(hb(p, ['run', 'harness-integrate', '--task', 'DH-1', '--as', COORD, '--close']).stderr, /--close goes with --check/);
  const r = await integrate(p);
  assert.equal(r.recorded.status, 'ACCEPTANCE');
  assert.equal(originMain(p), journal(p, r.run).candidate);
  assert.equal(verifies(p).length, 1);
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

test('a ledger-only lease race retries after revalidating the task and gates', async () => {
  const p = fixture();
  useArchon(p);
  const other = otherClone(p);
  git(other, 'fetch', '-q', 'origin', 'refs/heads/hb/backlog:refs/remotes/origin/hb/backlog');
  const base = git(other, 'rev-parse', 'refs/remotes/origin/hb/backlog');
  const moved = git(other, 'commit-tree', `${base}^{tree}`, '-p', base, '-m', 'concurrent ledger write');
  const hook = path.join(p.project, '.git/hooks/pre-push');
  const marker = path.join(p.root, 'race-fired');
  fs.writeFileSync(hook, `#!/bin/sh\nif [ ! -f '${marker}' ]; then\n  touch '${marker}'\n  git -C '${other}' push -q origin '${moved}:refs/heads/hb/backlog'\nfi\n`, { mode: 0o755 });
  const result = await integrate(p);
  assert.equal(result.recorded.status, 'ACCEPTANCE');
  assert.ok(fs.existsSync(marker));
  assert.equal(originMain(p), journal(p, result.run).candidate);
  assert.equal(verifies(p).length, 1);
});

test('a ledger race that changes the task stops before a second integration push', async () => {
  const p = fixture();
  useArchon(p);
  const other = otherClone(p);
  const hook = path.join(p.project, '.git/hooks/pre-push');
  const marker = path.join(p.root, 'attempts');
  const mover = path.join(ROOT, 'test/fixtures/integrate/move-task.mjs');
  fs.writeFileSync(hook, `#!/bin/sh\necho attempt >> '${marker}'\nnode '${mover}' '${other}'\n`, { mode: 0o755 });
  const before = originMain(p);
  assert.equal(await refusal(integrate(p)), 'task-changed');
  assert.equal(fs.readFileSync(marker, 'utf8').trim().split('\n').length, 1);
  assert.equal(originMain(p), before);
  assert.equal(verifies(p).length, 0);
});
