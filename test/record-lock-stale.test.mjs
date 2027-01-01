// DH-1538: a git lock file a killed process left beside a run's record ref (refs/hb/record/<run>) no longer blocks the
// record lock forever: withRecordLock removes one older than 60 seconds and names a younger one when it refuses, and the
// test helper clearRecordLocks fails at its deadline naming the ref and the lock file instead of looping. DH-1815: the
// helper too removes such a lock file older than 60 seconds, so one killed fixture process no longer fails later cases.
// DH-3096: withRecordLock removes one also when no ref is left to name a holder, and takes over its own unreleased lock.
// DH-3205: on Windows a holder whose number a later program has is gone too, at each place that asks.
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
import { hourAgo, playLaterProgram, withOriginalHolder } from './later-program.mjs';
import { recordLockHolder, withRecordLock } from '../src/verdict-recording.mjs';

const restoreKill = installDeadPid();
after(restoreKill);
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', windowsHide: true }).trim();
const RUN = '00000000-0000-4000-8000-000000000538';
const REF = `refs/hb/record/${RUN}`;

const PACKED = 'packed-refs.lock';
// A repository with the named git lock files of the given age, whose record ref names an ended holder on this machine
// unless ref is false; holder: what the record lock says of its holder instead.
function staleRepo(lockAgeMs, { ref = true, files = [PACKED], holder } = {}) {
  const repo = fs.mkdtempSync(path.join(TEST_TMP, 'record-lock-stale-'));
  git(repo, 'init', '-q');
  const sha = execFileSync('git', ['hash-object', '-w', '--stdin'], { cwd: repo, encoding: 'utf8', windowsHide: true, input: `${JSON.stringify({ host: os.hostname(), pid: DEAD_PID, token: 't', at: new Date().toISOString(), ...holder })}\n` }).trim();
  if (ref) git(repo, 'update-ref', REF, sha);
  const locks = files.map((f) => path.join(repo, '.git', f));
  const when = new Date(Date.now() - lockAgeMs);
  for (const f of locks) {
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, '');
    fs.utimesSync(f, when, when);
  }
  // Removing the lock and the ref lets a helper still looping from a failed case end.
  const cleanup = () => { for (const f of locks) fs.rmSync(f, { force: true }); try { git(repo, 'update-ref', '-d', REF); } catch { /* already gone */ } removeFolder(repo); };
  return { repo, locks, lock: locks[0], cleanup };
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

// DH-3205: the three questions about a holder agree: who holds the lock, whether it is taken over, and whether its holder is
// one to wait longer for.
test('a record lock whose number a later program has on Windows belongs to an ended holder everywhere', async (t) => {
  const s = staleRepo(1000, { holder: { pid: process.pid, at: hourAgo().toISOString() } });
  const take = (fn) => withRecordLock(s.repo, RUN, fn, { waitMs: 300, pollMs: 20, patient: () => true, patientMs: 1500, say: () => {} });
  try {
    assert.equal(withOriginalHolder(() => recordLockHolder(s.repo, RUN).pid), process.pid, 'the holder itself still runs');
    playLaterProgram(t);
    assert.equal(recordLockHolder(s.repo, RUN), null);
    await assert.rejects(take(() => assert.fail('ran without the lock')), /git lock file .*waited 60 seconds/, 'a young lock file is in the way, and nobody waits longer for an ended holder');
    fs.rmSync(s.lock);
    assert.equal(await take(() => 'ran'), 'ran');
  } finally { s.cleanup(); }
});

const refs = (repo) => git(repo, 'for-each-ref', '--format=%(refname)', 'refs/hb/record');
// A git killed after it removed the ref, or before it wrote it, leaves its lock files and no ref (DH-3096).
for (const files of [[`${REF}.lock`, PACKED], [PACKED]]) {
  test(`withRecordLock removes ${files.join(' and ')} older than 60 seconds when there is no ref, and says so once`, async () => {
    const s = staleRepo(120000, { ref: false, files });
    try {
      const said = [];
      let ran = false;
      await withRecordLock(s.repo, RUN, () => { ran = true; }, { waitMs: 300, pollMs: 20, say: (m) => said.push(m) });
      assert.ok(ran, 'the function ran under the lock');
      assert.deepEqual(s.locks.filter((f) => fs.existsSync(f)), [], 'the stale lock files are removed');
      assert.equal(said.length, 1, said.join('\n'));
      for (const f of s.locks) assert.ok(said[0].includes(f), said[0]);
      assert.equal(refs(s.repo), '', 'the lock is released');
    } finally { s.cleanup(); }
  });
}

test('withRecordLock refuses naming a lock file a few seconds old when there is no ref, and leaves it in place', async () => {
  const s = staleRepo(3000, { ref: false, files: [`${REF}.lock`] });
  try {
    await assert.rejects(withRecordLock(s.repo, RUN, () => assert.fail('ran without the lock'), { waitMs: 300, pollMs: 20, say: () => {} }), (err) => {
      assert.ok(err.message.includes(s.lock), err.message);
      return true;
    });
    assert.ok(fs.existsSync(s.lock), 'a young lock file is left in place');
  } finally { s.cleanup(); }
});

test('withRecordLock removes nothing beside a ref it cannot read', async () => {
  const s = staleRepo(120000, { ref: false, files: [`${REF}.lock`] });
  const broken = path.join(s.repo, '.git', REF);
  try {
    fs.writeFileSync(broken, 'not an object id\n');
    await assert.rejects(withRecordLock(s.repo, RUN, () => assert.fail('ran without the lock'), { waitMs: 300, pollMs: 20, say: () => {} }), /is being recorded by another process/);
    assert.ok(fs.existsSync(s.lock), 'the lock file is left in place');
    assert.equal(fs.readFileSync(broken, 'utf8'), 'not an object id\n');
  } finally { fs.rmSync(broken, { force: true }); s.cleanup(); }
});

test('withRecordLock takes over the lock this process could not release, for one caller at a time', async () => {
  const s = staleRepo(0, { ref: false, files: [] });
  const packed = path.join(s.repo, '.git', PACKED);
  const opts = { waitMs: 5000, pollMs: 20, say: () => {} };
  try {
    git(s.repo, 'config', 'core.packedRefsTimeout', '0'); // git's own wait for the file, a second by default
    await withRecordLock(s.repo, RUN, () => fs.writeFileSync(packed, ''), opts);
    assert.equal(refs(s.repo), REF, 'git refused the release');
    fs.rmSync(packed);
    await withRecordLock(s.repo, RUN, () => fs.writeFileSync(packed, ''), { ...opts, waitMs: 0 });
    fs.rmSync(packed);
    let inside = 0;
    const order = [];
    const caller = (name) => withRecordLock(s.repo, RUN, async () => {
      assert.equal(inside++, 0, 'two callers held the lock at once');
      order.push(name);
      await new Promise((r) => setImmediate(r));
      inside--;
    }, opts);
    await Promise.all([caller('a'), caller('b')]);
    assert.deepEqual(order.sort(), ['a', 'b']);
    assert.equal(refs(s.repo), '', 'the lock is released');
  } finally { fs.rmSync(packed, { force: true }); s.cleanup(); }
});
