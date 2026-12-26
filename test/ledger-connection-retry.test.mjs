// DH-1495: a ledger fetch or push that lost its connection (or its host name) is tried again 3 times, 1, 2 and 4 s
// apart; a push is retried only after origin is read again, since it may have landed. In-process with an injected git
// spawn and sleep; every other git process runs for real against the fixture's bare remote.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import cp from 'node:child_process';
import { casWrite, setGitSpawn } from '../components/backlog/lib/ledger.mjs';
import * as refLock from '../components/backlog/lib/ref-lock.mjs';
import { fixtures, git } from './backlog-helpers.mjs';
import { ledgerPush } from './lock-race.mjs';

const plan = (n) => ({ message: `write ${n}`, changes: new Map([[`notes/${n}`, String(n)]]) });
const remoteTip = (remote) => git(remote, 'rev-parse', 'refs/heads/hb/backlog');
const real = (command, args, options) => cp.spawnSync(command, args, { ...options, windowsHide: true });
const lost = (text) => ({ status: 128, signal: null, stdout: '', stderr: `fatal: unable to access 'https://github.com/o/r.git/': ${text}\n` });
const isFetch = (command, args) => command === 'git' && args[0] === 'fetch';

// Runs fn with ledger fetch n and ledger push n (each from 1) answered by onFetch / onPush, or for real when they
// return undefined. Records the network waits; the start retries of spawnGit (25 to 200 ms) are not slept.
function seam({ onFetch = () => undefined, onPush = () => undefined }, fn) {
  const waits = [];
  let fetches = 0, pushes = 0;
  setGitSpawn({
    spawn: (command, args, options) => {
      if (isFetch(command, args)) return onFetch(++fetches, args, options) ?? real(command, args, options);
      const spec = ledgerPush(command, args);
      if (spec) return onPush(spec, ++pushes, args, options) ?? real(command, args, options);
      return real(command, args, options);
    },
    sleep: (ms) => { if (ms >= 1000) waits.push(ms); },
  });
  let result, thrown;
  try { result = fn(); } catch (e) { thrown = e; } finally { setGitSpawn(); }
  return { result, thrown, waits, fetches, pushes };
}

test('connectionLost names a lost connection, a timeout or a failed name lookup, in any case', () => {
  for (const text of ['Connection reset by peer', 'OpenSSL SSL_read: Connection reset by peer', 'Send failure: Broken pipe', 'recv failure: Connection was reset',
    'Failed to connect to github.com port 443: Connection timed out', 'Could not resolve host: github.com']) assert.ok(refLock.connectionLost(text), text);
  for (const text of ['Authentication failed', 'The requested URL returned error: 503', 'cannot lock ref', '',
    'ssh: connect to host h port 22: Operation timed out', 'Timeout, server h not responding.']) assert.ok(!refLock.connectionLost(text), text);
});

test('a ledger fetch reset once is fetched again after 1 s and the write succeeds', () => {
  const { remote, project } = fixtures.tasks(1);
  const before = remoteTip(remote);
  const { result, thrown, waits, fetches, pushes } = seam({ onFetch: (n) => (n === 1 ? lost('Connection reset by peer') : undefined) },
    () => casWrite(project, () => plan('fetched')));
  assert.equal(thrown, undefined, thrown?.message);
  assert.equal(result.commit, remoteTip(remote));
  assert.equal(git(remote, 'rev-parse', `${result.commit}^`), before);
  assert.equal(fetches, 2);
  assert.equal(pushes, 1);
  assert.deepEqual(waits, [1000]);
});

test('a push reset after it reached origin is counted as written, with no second push', () => {
  const { remote, project } = fixtures.tasks(1);
  const before = remoteTip(remote);
  let prepares = 0;
  const { result, thrown, waits, pushes } = seam({ onPush: (spec, n, args, options) => {
    if (n !== 1) return undefined;
    assert.equal(real('git', args, options).status, 0);
    return lost('Send failure: Connection reset by peer');
  } }, () => casWrite(project, () => { prepares++; return plan('landed'); }));
  assert.equal(thrown, undefined, thrown?.message);
  assert.equal(prepares, 1);
  assert.equal(pushes, 1);
  assert.deepEqual(waits, [1000]);
  assert.equal(remoteTip(remote), result.commit);
  assert.equal(git(remote, 'rev-parse', `${result.commit}^`), before);
});

test('a push reset before it reached origin is sent again once and written once', () => {
  const { remote, project } = fixtures.tasks(1);
  const before = remoteTip(remote);
  let prepares = 0;
  const { result, thrown, waits, pushes } = seam({ onPush: (spec, n) => (n === 1 ? lost('Send failure: Connection reset by peer') : undefined) },
    () => casWrite(project, () => { prepares++; return plan('again'); }));
  assert.equal(thrown, undefined, thrown?.message);
  assert.equal(prepares, 1);
  assert.equal(pushes, 2);
  assert.deepEqual(waits, [1000]);
  assert.equal(remoteTip(remote), result.commit);
  assert.equal(git(remote, 'rev-parse', `${result.commit}^`), before);
});

test('a fetch that loses its connection every time is refused after 3 retries with the message of today', () => {
  const { remote, project } = fixtures.tasks(1);
  const before = remoteTip(remote);
  const err = lost('Recv failure: Connection reset by peer').stderr.trim();
  const { thrown, waits, fetches, pushes } = seam({ onFetch: () => lost('Recv failure: Connection reset by peer') }, () => casWrite(project, () => plan('never')));
  assert.equal(thrown?.message, `cannot fetch hb/backlog from origin: ${err}`);
  assert.equal(fetches, 4);
  assert.equal(pushes, 0);
  assert.deepEqual(waits, [1000, 2000, 4000]);
  assert.equal(remoteTip(remote), before);
});

test('a push that loses its connection every time is refused after 3 retries with the message of today', () => {
  const { remote, project } = fixtures.tasks(1);
  const before = remoteTip(remote);
  const { thrown, waits, pushes } = seam({ onPush: () => lost('Could not resolve host: github.com') }, () => casWrite(project, () => plan('never')));
  assert.match(thrown?.message ?? '', /^push failed: fatal: unable to access .*Could not resolve host: github\.com$/);
  assert.ok(!thrown.contention);
  assert.equal(pushes, 4);
  assert.deepEqual(waits, [1000, 2000, 4000]);
  assert.equal(remoteTip(remote), before);
});

test('an authentication refusal or a rejected ledger line is not retried, even beside connection words', () => {
  const { remote, project } = fixtures.tasks(1);
  const before = remoteTip(remote);
  const rejected = (spec, extra = '') => ({ status: 1, signal: null, stdout: `To origin\n!\t${spec}\t[rejected] (non-fast-forward)\nDone\n`, stderr: `${extra}error: failed to push some refs to 'origin'\n` });
  const answers = [
    () => ({ status: 128, signal: null, stdout: '', stderr: 'fatal: Authentication failed for \'https://github.com/o/r.git/\'\n' }),
    () => ({ status: 128, signal: null, stdout: '', stderr: 'error: Recv failure: Connection reset by peer\nfatal: Authentication failed for \'https://github.com/o/r.git/\'\n' }),
    (spec) => rejected(spec),
    (spec) => rejected(spec, 'error: Send failure: Connection reset by peer\n'),
  ];
  for (const answer of answers) {
    const { thrown, waits, pushes } = seam({ onPush: (spec) => answer(spec) }, () => casWrite(project, () => plan('refused')));
    assert.match(thrown?.message ?? '', /^push failed: /);
    assert.equal(pushes, 1);
    assert.deepEqual(waits, []);
    assert.equal(remoteTip(remote), before);
  }
});
