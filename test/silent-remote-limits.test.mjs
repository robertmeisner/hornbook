// DH-2982: which limits one read from a remote gets, and that a person's own settings stay.
import assert from 'node:assert/strict';
import test from 'node:test';
import { fetchFailure, noAnswer } from '../components/backlog/lib/ref-lock.mjs';
import { limitedEnv, watchedGit } from '../components/backlog/lib/silent-remote.mjs';

const OPTIONS = '-o ConnectTimeout=12 -o ServerAliveInterval=4 -o ServerAliveCountMax=3';

test('a read gets the limits of git and ssh, on top of the ssh command the person uses', () => {
  const plain = limitedEnv({}, []);
  assert.deepEqual(plain, { GIT_HTTP_LOW_SPEED_LIMIT: '1', GIT_HTTP_LOW_SPEED_TIME: '12', GIT_SSH_COMMAND: `ssh ${OPTIONS}` });
  assert.equal(limitedEnv({}, [['core.sshcommand', 'ssh -i key']]).GIT_SSH_COMMAND, `ssh -i key ${OPTIONS}`);
  assert.equal(limitedEnv({ GIT_SSH_COMMAND: '"C:/Program Files/OpenSSH/ssh.exe" -4' }, [['core.sshcommand', 'other']]).GIT_SSH_COMMAND, `"C:/Program Files/OpenSSH/ssh.exe" -4 ${OPTIONS}`);
});

test('another ssh program and a person\'s own limits stay as they are', () => {
  assert.equal(limitedEnv({ GIT_SSH: 'plink.exe' }, []).GIT_SSH_COMMAND, undefined);
  assert.equal(limitedEnv({}, [['core.sshcommand', 'plink -batch']]).GIT_SSH_COMMAND, undefined);
  assert.equal(limitedEnv({}, [['ssh.variant', 'simple']]).GIT_SSH_COMMAND, undefined);
  assert.equal(limitedEnv({}, [['http.lowspeedtime', '60']]).GIT_HTTP_LOW_SPEED_TIME, undefined);
  assert.equal(limitedEnv({}, [['http.https://example.invalid/.lowspeedlimit', '9']]).GIT_HTTP_LOW_SPEED_LIMIT, undefined);
  assert.equal(limitedEnv({ GIT_HTTP_LOW_SPEED_TIME: '60' }, []).GIT_HTTP_LOW_SPEED_TIME, '60');
});

test('only a read that can go over HTTP is watched, and never one whose curl trace the person asked for', () => {
  const watched = (args, env, entries) => watchedGit(args, env, entries).command !== 'git';
  const over = [['remote.origin.url', 'https://example.invalid/r.git']];
  assert.ok(watched(['fetch', 'origin'], {}, over));
  assert.ok(watched(['fetch', 'https://example.invalid/r.git'], {}, []));
  assert.ok(watched(['fetch', 'alias'], { GIT_TRACE_CURL: '0' }, [['url.https://example.invalid/r.git.insteadof', 'alias:']]));
  assert.ok(!watched(['fetch', 'origin'], {}, [['remote.origin.url', '/srv/r.git']]));
  assert.ok(!watched(['fetch', 'origin'], { GIT_TRACE_CURL: '1' }, over));
});

test('the messages of git, ssh and the watch say that the remote does not answer; a reset keeps its own words', () => {
  for (const text of [
    "fatal: unable to access 'x': Operation too slow. Less than 1 bytes/sec transferred the last 12 seconds",
    'ssh: connect to host example.invalid port 22: Connection timed out', 'Timeout, server example.invalid not responding.',
  ]) {
    assert.ok(noAnswer(text), text);
    assert.equal(fetchFailure('hb/backlog', text), 'cannot fetch hb/backlog from origin: the remote does not answer; run the command again once it does');
  }
  assert.match(fetchFailure('hb/backlog', 'Connection reset by peer'), /: Connection reset by peer$/);
});
