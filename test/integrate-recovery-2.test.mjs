// The second half of test/integrate-recovery.test.mjs, in a file of its own so both halves run side by side: a launch
// line read too early, and a task that moves between the last check and the receipt.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { check, COORD, fixture, hb, integrate, journal, journalFiles, originMain, refusal, ROOT, useArchon, verifies } from './integrate-helpers.mjs';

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
