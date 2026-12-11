// The second half of test/integrate-recovery.test.mjs, in a file of its own so both halves run side by side: a run
// whose worktree is gone, a journal or a task moved by hand, a rejected push, and closing an integration.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { git } from './backlog-helpers.mjs';
import { closeIntegrate } from '../src/integrate.mjs';
import { statePath } from '../src/names.mjs';
import { check, COORD, fixture, hb, integrate, journal, journalDir, journalFiles, originMain, refusal, ROOT, useArchon, verifies } from './integrate-helpers.mjs';
import { killed, worktreeOf } from './integrate-recovery-helpers.mjs';

// The launcher's first launch-line read after the supervisor has recorded the line is answered with the content it saw
// before (a stale read, marked in the file named by HB_STALE_MARKER), and each read of the supervisor's log after it waits
// for its exit line. Together they reproduce the race in which the line is written as the launcher reads, and the start is
// reported as Archon exiting before naming a run. Nothing waits before the supervisor has started: the launcher's
// synchronous read stops its event loop, and the supervisor's stager gets the end of its input only when that loop runs
// (measured, DH-1251), so a wait that began before the supervisor's first log line could only end at its 60 s limit.
const STALE_LAUNCH = `const fs = require('node:fs');
const read = fs.readFileSync;
const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
if (!process.argv.includes('--supervise') && !/[\\\\/]tools[\\\\/]archon[\\\\/]/.test(process.execPath)) {
  let stalled = false;
  let seen = null;
  fs.readFileSync = function (file, ...args) {
    const name = String(file);
    const value = read.call(this, file, ...args);
    if (!stalled && /runs\\.jsonl$/.test(name) && (new Error().stack ?? '').includes('launchLine') && (new Error().stack ?? '').includes('startDetached')) {
      if (seen !== null && String(value) !== seen) {
        stalled = true;
        fs.writeFileSync(process.env.HB_STALE_MARKER, JSON.stringify({ answered: seen, actual: String(value) }));
        return seen;
      }
      seen = String(value);
      return value;
    }
    if (stalled && /last-run-.*\\.log$/.test(name) && !String(value).includes('archon exited')) {
      for (let end = Date.now() + 60000; Date.now() < end;) {
        const now = read.call(this, file, ...args);
        if (String(now).includes('archon exited')) return now;
        pause(10);
      }
    }
    return value;
  };
}`;

test('a launch line the supervisor records as Archon exits is not reported as a failed launch', { skip: process.versions.bun && 'under Bun: the case patches hb\'s own file reads through a NODE_OPTIONS preload, which Bun does not read (DH-1912)' }, () => {
  const p = fixture();
  useArchon(p);
  // A state folder has a run journal before a launch; the launcher's first launch-line read sees it empty, and the
  // supervisor's append lands while that read is being answered.
  fs.writeFileSync(path.join(p.project, '.harness/runs.jsonl'), '');
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'hb-stale-launch-'));
  const preload = path.join(dir, 'stale-launch.cjs');
  fs.writeFileSync(preload, STALE_LAUNCH);
  const marker = path.join(dir, 'stale-read.json');
  const r = hb(p, ['run', 'hornbook-integrate', '--task', 'DH-1', '--as', COORD], {
    HB_STALE_MARKER: marker,
    NODE_OPTIONS: [process.env.NODE_OPTIONS, `--require=${JSON.stringify(preload)}`].filter(Boolean).join(' '),
  });
  assert.equal(r.status, 0, r.stderr);
  // The launcher's read was answered with the empty journal while the supervisor's launch line was already recorded.
  const stale = JSON.parse(fs.readFileSync(marker, 'utf8'));
  assert.equal(stale.answered, '');
  assert.match(stale.actual, /"launch"/);
  const started = JSON.parse(r.stdout);
  assert.match(started.run, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
  assert.equal(started.workflow, 'hornbook-integrate');
  assert.equal(journal(p, started.run).run, started.run, 'the integration journal names the confirmed run');
});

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
  assert.equal(journal(p, run).intent, null);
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

// DH-1344: a journal an earlier coordinator launched is closed before its intent by the task's coordinator or PO as the
// ledger names them, which the upgrade advice prints; anyone else, or anyone when the ledger cannot be read, is refused.
test('a pre-intent journal of another launch actor is closed by the ledger\'s coordinator; a stranger and an unreadable ledger are refused', async () => {
  const p = fixture();
  useArchon(p);
  process.env.FAKE_CHECK_FAIL = '1';
  try { assert.equal(await refusal(integrate(p)), 'check-failed'); }
  finally { delete process.env.FAKE_CHECK_FAIL; }
  const run = journalFiles(p)[0].replace('.json', '');
  const file = path.join(journalDir(p), `${run}.json`);
  fs.writeFileSync(file, `${JSON.stringify({ ...journal(p, run), actor: 'claude:old-coord' }, null, 2)}\n`);
  const saved = fs.readFileSync(file, 'utf8');
  const before = originMain(p);
  const close = (actor) => refusal(Promise.resolve().then(() => closeIntegrate(p.project, run, actor)));
  assert.equal(await close('claude:other'), 'wrong-actor');
  // The task script stands in for a ledger that cannot be read; the real one goes back afterwards.
  const script = statePath(p.project, 'bin/task.mjs');
  fs.renameSync(script, `${script}.real`);
  fs.writeFileSync(script, "console.error('origin cannot be reached'); process.exit(1);\n");
  try { assert.equal(await close(COORD), 'ledger-unreadable'); }
  finally { fs.rmSync(script); fs.renameSync(`${script}.real`, script); }
  assert.equal(fs.readFileSync(file, 'utf8'), saved, 'a refused close leaves the journal as it was');
  assert.equal(closeIntegrate(p.project, run, COORD).closedAt, 'checked');
  assert.deepEqual([journal(p, run).refusal.code, journal(p, run).refusal.kind, journal(p, run).actor], ['closed', 'final', 'claude:old-coord']);
  assert.match(journal(p, run).refusal.message, /^closed by claude:coord at checked;/);
  assert.equal(originMain(p), before);
  assert.equal(verifies(p).length, 0);
});
