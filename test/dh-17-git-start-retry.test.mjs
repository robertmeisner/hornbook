// DH-17: a git process the computer refused to start is tried again; a start that keeps failing stops with a clear
// message instead of reading as a git answer. The spawn and the sleep are injected: nothing here exhausts real
// resources or sleeps for real.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test, { afterEach } from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { dirtyFiles, git, setGitSpawn, spawnGit } from '../components/backlog/lib/ledger.mjs';

const repo = fs.mkdtempSync(path.join(TEST_TMP, 'dh17-'));
assert.equal(spawnSync('git', ['init', '-q'], { cwd: repo, windowsHide: true }).status, 0);
const startError = (code, syscall = 'spawnSync git') => ({ error: Object.assign(new Error(`${syscall} ${code}`), { code, syscall }), status: null, signal: null, stdout: null, stderr: null });

// A spawn that answers the queued results first and then starts git for real; it counts attempts and records sleeps.
function seam(...queued) {
  const seen = { attempts: 0, sleeps: [] };
  setGitSpawn({
    spawn: (cmd, args, options) => { seen.attempts += 1; return queued.length ? queued.shift() : spawnSync(cmd, args, { ...options, windowsHide: true }); },
    sleep: (ms) => seen.sleeps.push(ms),
  });
  return seen;
}
afterEach(() => setGitSpawn());

test('a refused start is tried again and the call returns its normal result', () => {
  for (const code of ['EAGAIN', 'ENOMEM']) {
    const seen = seam(startError(code));
    assert.equal(git(repo, ['rev-parse', '--is-inside-work-tree']).out, 'true');
    assert.deepEqual(seen, { attempts: 2, sleeps: [25] });
  }
  const seen = seam(startError('EAGAIN'));
  assert.deepEqual(dirtyFiles(repo), []);
  assert.equal(seen.attempts, 2);
});

test('a start that stays refused makes five attempts and then says git could not run, also for a caller that allows failures', () => {
  for (const allowFail of [false, true]) {
    const seen = seam(...Array.from({ length: 5 }, () => startError('EAGAIN')));
    assert.throws(() => git(repo, ['merge-base', '--is-ancestor', 'a', 'b'], { allowFail }), /^Error: git merge-base --is-ancestor a b: Git could not run \(EAGAIN: /);
    assert.deepEqual(seen, { attempts: 5, sleeps: [25, 50, 100, 200] });
  }
});

test('another start error is not retried: it throws with its code, or goes back to a caller that allows failures', () => {
  let seen = seam(startError('ENOENT'));
  assert.throws(() => git(repo, ['status']), /Git could not run \(ENOENT: /);
  assert.deepEqual(seen, { attempts: 1, sleeps: [] });
  seen = seam(startError('ENOENT'));
  assert.equal(git(repo, ['status'], { allowFail: true }).ok, false);
  assert.deepEqual(seen, { attempts: 1, sleeps: [] });
  // An error that is not a failed start (the output buffer ran over) is named as not completed.
  seam({ ...startError('ENOBUFS'), status: 0 });
  assert.throws(() => spawnGit(['log'], { cwd: repo }), /Git did not complete \(ENOBUFS: /);
  seam(startError('ENOENT'));
  assert.throws(() => dirtyFiles(repo), /git status .*Git could not run \(ENOENT: /);
});

test('a process that started is never run again, and an exit with nothing printed names how it ended', () => {
  let seen = seam({ status: 3, signal: null, stdout: '', stderr: '' });
  assert.throws(() => git(repo, ['status']), /^Error: git status: Git printed nothing; exit status 3$/);
  assert.deepEqual(seen, { attempts: 1, sleeps: [] });
  seen = seam({ status: null, signal: 'SIGKILL', stdout: '', stderr: '' });
  assert.throws(() => dirtyFiles(repo), /Git printed nothing; it was ended by signal SIGKILL$/);
  assert.equal(seen.attempts, 1);
  seen = seam({ status: 1, signal: null, stdout: '', stderr: '' });
  assert.deepEqual(git(repo, ['merge-base', '--is-ancestor', 'a', 'b'], { allowFail: true }), { ok: false, status: 1, out: '', err: '' });
  assert.equal(seen.attempts, 1);
});
