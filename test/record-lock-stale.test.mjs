// DH-1538: a git lock file a killed process left beside a run's record ref (refs/hb/record/<run>) no longer blocks the
// record lock forever: withRecordLock removes one older than 60 seconds and names a younger one when it refuses, and the
// test helper clearRecordLocks fails at its deadline naming the ref and the lock file instead of looping. DH-1815: the
// helper too removes such a lock file older than 60 seconds, so one killed fixture process no longer fails later cases.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { removeFolder } from './remove-folder.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { DEAD_PID, installDeadPid } from './dead-pid.mjs';
import { clearRecordLocks, gitStarts, untilGone } from './run-detach-helpers.mjs';
import { withRecordLock } from '../src/archon.mjs';

const restoreKill = installDeadPid();
after(restoreKill);
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', windowsHide: true }).trim();
const RUN = '00000000-0000-4000-8000-000000000538';
const REF = `refs/hb/record/${RUN}`;

// A repository whose record ref names an ended holder on this machine, with a packed-refs.lock of the given age.
function staleRepo(lockAgeMs) {
  const repo = fs.mkdtempSync(path.join(TEST_TMP, 'record-lock-stale-'));
  git(repo, 'init', '-q');
  const sha = execFileSync('git', ['hash-object', '-w', '--stdin'], { cwd: repo, encoding: 'utf8', windowsHide: true, input: `${JSON.stringify({ host: os.hostname(), pid: DEAD_PID, token: 't', at: new Date().toISOString() })}\n` }).trim();
  git(repo, 'update-ref', REF, sha);
  const lock = path.join(repo, '.git', 'packed-refs.lock');
  fs.writeFileSync(lock, '');
  const when = new Date(Date.now() - lockAgeMs);
  fs.utimesSync(lock, when, when);
  // Removing the lock and the ref lets a helper still looping from a failed case end.
  const cleanup = () => { fs.rmSync(lock, { force: true }); try { git(repo, 'update-ref', '-d', REF); } catch { /* already gone */ } removeFolder(repo); };
  return { repo, lock, cleanup };
}

const guard = (promise, ms) => {
  let timer;
  return Promise.race([promise, new Promise((resolve, reject) => { timer = setTimeout(() => reject(new Error(`did not return within ${ms} ms`)), ms); })]).finally(() => clearTimeout(timer));
};

test('clearRecordLocks removes a lock file older than 60 seconds an ended holder left, deletes the ref and returns', async () => {
  const s = staleRepo(120000);
  try {
    await guard(clearRecordLocks(s.repo, { waitMs: 2000 }), 10000);
    assert.equal(fs.existsSync(s.lock), false, 'the stale lock file is removed');
    assert.equal(git(s.repo, 'for-each-ref', '--format=%(refname)', 'refs/hb/record'), '', 'the ref is deleted');
  } finally { s.cleanup(); }
});

test('clearRecordLocks fails at its deadline naming the ref and a lock file younger than 60 seconds, and leaves it', async () => {
  const s = staleRepo(10000);
  try {
    await assert.rejects(guard(clearRecordLocks(s.repo, { waitMs: 2000 }), 10000), (err) => {
      assert.ok(err.message.includes(REF), err.message);
      assert.ok(err.message.includes('packed-refs.lock'), err.message);
      return true;
    });
    assert.ok(fs.existsSync(s.lock), 'a young lock file is left in place');
  } finally { s.cleanup(); }
});

// DH-2336: a younger lock file only goes stale with time, so the helper waits for that with one timer and starts no git
// process meanwhile. A fake clock moves by each wait the helper asks for, so the 60 seconds pass at once.
test('clearRecordLocks starts no git process while a lock file younger than 60 seconds ages', async () => {
  const s = staleRepo(59000);
  try {
    let clock = Date.now();
    const staleAt = fs.statSync(s.lock).mtimeMs + 60000, base = gitStarts(), waits = [];
    const wait = async (ms) => { waits.push({ at: clock, starts: gitStarts() - base }); clock += ms; };
    await guard(clearRecordLocks(s.repo, { waitMs: 120000, now: () => clock, wait }), 10000);
    assert.equal(fs.existsSync(s.lock), false, 'the lock file is removed once it is 60 seconds old');
    assert.equal(git(s.repo, 'for-each-ref', '--format=%(refname)', 'refs/hb/record'), '', 'the ref is deleted');
    const young = waits.filter((w) => w.at < staleAt), round = young[0]?.starts;
    assert.equal(young.length, 1, `one wait while the lock file is young, not one per poll: ${young.length} waits, ${gitStarts() - base} git starts`);
    assert.ok(round > 0 && gitStarts() - base <= 2 * round + 1, `one round of git reads before the wait and one after: ${round} before, ${gitStarts() - base} in all`);
  } finally { s.cleanup(); }
});

// DH-2336: a git process holds packed-refs.lock only briefly, so its removal ends that wait at once, not 50 seconds later.
test('clearRecordLocks goes on as soon as a younger lock file is gone, without waiting for it to age', async () => {
  const s = staleRepo(10000);
  try {
    const waits = [];
    // The lock goes after the watch on it is set up, as a git process ending meanwhile would remove it.
    const wait = (ms, files) => { waits.push(ms); const waiting = untilGone(ms, files); if (files.length) fs.rmSync(s.lock); return waiting; };
    await guard(clearRecordLocks(s.repo, { waitMs: 120000, wait }), 10000);
    assert.ok(waits[0] > 40000, `the wait was for the lock file to age: ${waits.join(', ')} ms`);
    assert.equal(git(s.repo, 'for-each-ref', '--format=%(refname)', 'refs/hb/record'), '', 'the ref is deleted');
  } finally { s.cleanup(); }
});

test('withRecordLock removes a lock file older than 60 seconds, says so once, takes the lock and runs', async () => {
  const s = staleRepo(120000);
  try {
    const said = [];
    let ran = false;
    await withRecordLock(s.repo, RUN, () => { ran = true; }, { waitMs: 5000, pollMs: 20, say: (m) => said.push(m) });
    assert.ok(ran, 'the function ran under the lock');
    assert.equal(fs.existsSync(s.lock), false, 'the stale lock file is removed');
    assert.equal(said.length, 1, said.join('\n'));
    assert.ok(said[0].includes(s.lock), said[0]);
    assert.equal(git(s.repo, 'for-each-ref', '--format=%(refname)', 'refs/hb/record'), '', 'the lock is released');
  } finally { s.cleanup(); }
});

test('withRecordLock refuses naming a lock file younger than 60 seconds and leaves it in place', async () => {
  const s = staleRepo(1000);
  try {
    let ran = false;
    await assert.rejects(withRecordLock(s.repo, RUN, () => { ran = true; }, { waitMs: 300, pollMs: 20, say: () => {} }), (err) => {
      assert.ok(err.message.includes(s.lock), err.message);
      return true;
    });
    assert.equal(ran, false);
    assert.ok(fs.existsSync(s.lock), 'a young lock file is left in place');
  } finally { s.cleanup(); }
});
