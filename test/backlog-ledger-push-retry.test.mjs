import { test } from 'node:test';
import assert from 'node:assert/strict';
import cp from 'node:child_process';
import { casWrite, setGitSpawn } from '../components/backlog/lib/ledger.mjs';
import { fixtures, git, run } from './backlog-helpers.mjs';
import { ledgerPush } from './lock-race.mjs';

const plan = (n) => ({ message: `write ${n}`, changes: new Map([[`notes/${n}`, String(n)]]) });
const remoteTip = (remote) => git(remote, 'rev-parse', 'refs/heads/hb/backlog');
const real = (command, args, options) => cp.spawnSync(command, args, { ...options, windowsHide: true });
const internal = (spec) => ({ status: 1, signal: null, stdout: `To origin\n!\t${spec}\t[remote rejected] (Internal Server Error)\nDone\n`,
  stderr: 'remote: Internal Server Error\nerror: failed to push some refs to \'origin\'\n' });

// Runs fn with ledger push n (from 1) answered by answer(spec, n, args, options), or for real when it returns undefined.
// Records the server-error waits; the start retries of spawnGit (25 to 200 ms) are kept apart and not slept.
function seam(answer, fn) {
  const waits = [];
  let pushes = 0;
  setGitSpawn({
    spawn: (command, args, options) => {
      const spec = ledgerPush(command, args);
      if (!spec) return real(command, args, options);
      pushes++;
      return answer(spec, pushes, args, options) ?? real(command, args, options);
    },
    sleep: (ms) => { if (ms >= 1000) waits.push(ms); },
  });
  try { return { result: fn(), waits, pushes }; } finally { setGitSpawn(); }
}

test('server error once: pushed again and written once', () => {
  const { remote, project } = fixtures.tasks(1);
  const before = remoteTip(remote);
  let prepares = 0;
  const { result, waits, pushes } = seam((spec, n) => (n === 1 ? internal(spec) : undefined),
    () => casWrite(project, () => { prepares++; return plan('once'); }));
  assert.equal(result.commit, remoteTip(remote));
  assert.equal(git(remote, 'rev-parse', `${result.commit}^`), before);
  assert.equal(prepares, 1);
  assert.equal(pushes, 2);
  assert.deepEqual(waits, [1000]);
  assert.equal(result.serverFaultPush, 2);
});

test('server error every time: refused after 4 attempts', () => {
  const { remote, project } = fixtures.tasks(1);
  const before = remoteTip(remote);
  const answer = () => ({ status: 1, signal: null, stdout: '', stderr: 'error: RPC failed; HTTP 503 curl 22 The requested URL returned error: 503\n' });
  let thrown;
  const { waits, pushes } = seam(answer, () => {
    try { casWrite(project, () => plan('never')); } catch (e) { thrown = e; }
  });
  assert.ok(thrown?.message.startsWith('push failed after 4 attempts:'), thrown?.message);
  assert.ok(!thrown.contention);
  assert.equal(pushes, 4);
  assert.deepEqual(waits, [1000, 2000, 4000]);
  assert.equal(remoteTip(remote), before);
});

test('server error after the push landed: counted as written', () => {
  const { remote, project } = fixtures.tasks(1);
  const before = remoteTip(remote);
  let prepares = 0;
  const { result, waits, pushes } = seam((spec, n, args, options) => {
    if (n !== 1) return undefined;
    assert.equal(real('git', args, options).status, 0);
    return internal(spec);
  }, () => casWrite(project, () => { prepares++; return plan('landed'); }));
  assert.equal(prepares, 1);
  assert.equal(pushes, 1);
  assert.deepEqual(waits, [1000]);
  assert.equal(remoteTip(remote), result.commit);
  assert.equal(git(remote, 'rev-parse', `${result.commit}^`), before);
});

test('rejected or unauthorised push: refused after one push', () => {
  const { remote, project } = fixtures.tasks(1);
  const before = remoteTip(remote);
  const answers = [
    (spec) => ({ status: 1, signal: null, stdout: `To origin\n!\t${spec}\t[rejected] (non-fast-forward)\nDone\n`, stderr: 'error: failed to push some refs to \'origin\'\n' }),
    () => ({ status: 128, signal: null, stdout: '', stderr: 'fatal: Authentication failed for \'https://github.com/o/r.git/\'\n' }),
    () => ({ status: 128, signal: null, stdout: '', stderr: 'remote: Permission to o/r.git denied to u.\nfatal: unable to access \'https://github.com/o/r.git/\': The requested URL returned error: 403\n' }),
  ];
  for (const answer of answers) {
    let thrown;
    const { waits, pushes } = seam(answer, () => {
      try { casWrite(project, () => plan('refused')); } catch (e) { thrown = e; }
    });
    assert.match(thrown?.message ?? '', /^push failed: /);
    assert.equal(pushes, 1);
    assert.deepEqual(waits, []);
    assert.equal(remoteTip(remote), before);
  }
});

test('hb task new notes a write that needed a server-error retry', () => {
  const { remote, project } = fixtures.tasks(1);
  const { result: r } = seam((spec, n) => (n === 1 ? internal(spec) : undefined),
    () => run(project, ['new', 'Retried task'], { as: 'claude:coord' }));
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stderr, /^note: the ledger push answered a server error; written on attempt 2$/m);
  assert.match(git(remote, 'show', 'refs/heads/hb/backlog:tasks/dh-2 - Retried-task.md'), /Retried task/);
});
