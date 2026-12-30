// DH-1445: run-detach's cleanup waits for the run record locks an earlier case's process still holds, and a case parsing
// hb run --check output shows the child's status, stdout and stderr when stdout is not JSON.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { TEST_TMP } from './temp-root.mjs';
import { DEAD_PID } from './dead-pid.mjs';
import { clearRecordLocks, parseJsonOutput } from './run-detach-helpers.mjs';

const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', windowsHide: true }).trim();
const repo = fs.mkdtempSync(path.join(TEST_TMP, 'repo-'));
git(repo, 'init', '-q');
const RUN = '00000000-0000-4000-8000-000000000001';
const REF = `refs/hb/record/${RUN}`;
// The holder blob in the form withRecordLock in src/verdict-recording.mjs writes it.
const hold = (holder) => {
  const sha = execFileSync('git', ['hash-object', '-w', '--stdin'], { cwd: repo, encoding: 'utf8', windowsHide: true, input: `${JSON.stringify({ token: 't', at: new Date().toISOString(), ...holder })}\n` }).trim();
  git(repo, 'update-ref', REF, sha);
};
const held = () => git(repo, 'for-each-ref', '--format=%(refname)', 'refs/hb/record');

test('clearRecordLocks waits for a held record ref to be released', async () => {
  hold({ host: os.hostname(), pid: process.pid });
  let released = 0;
  setTimeout(() => { git(repo, 'update-ref', '-d', REF); released = Date.now(); }, 300);
  await clearRecordLocks(repo, { waitMs: 10000 });
  assert.ok(released > 0, 'the call resolved before the ref was deleted');
  assert.equal(held(), '');
});

test('a record ref still held at the limit fails naming the holder', async () => {
  hold({ host: os.hostname(), pid: process.pid });
  try {
    await assert.rejects(clearRecordLocks(repo, { waitMs: 200 }), (err) => {
      assert.match(err.message, new RegExp(`\\b${process.pid}\\b`));
      assert.ok(err.message.includes(os.hostname()), err.message);
      assert.ok(err.message.includes(RUN), err.message);
      return true;
    });
  } finally { git(repo, 'update-ref', '-d', REF); }
});

test('a record ref whose holder on this machine has ended is reclaimed at once', async () => {
  hold({ host: os.hostname(), pid: DEAD_PID });
  await clearRecordLocks(repo, { waitMs: 200 });
  assert.equal(held(), '');
});

test('parseJsonOutput shows status, stdout and stderr when stdout is not JSON', () => {
  assert.throws(() => parseJsonOutput({ status: 1, stdout: '', stderr: 'hb: refused' }, 'check'), (err) => {
    assert.ok(err.message.includes('status 1'), err.message);
    assert.ok(err.message.includes('hb: refused'), err.message);
    assert.ok(err.message.includes('check'), err.message);
    return true;
  });
  assert.deepEqual(parseJsonOutput({ status: 0, stdout: '{"a":1}', stderr: '' }, 'check'), { a: 1 });
});
