// DH-2982: which limits one read from a remote gets, and that a person's own settings stay.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { connectionLost, fetchFailure, noAnswer } from '../components/backlog/lib/ref-lock.mjs';
import { limitedEnv, watchedGit } from '../components/backlog/lib/silent-remote.mjs';
import { TEST_TMP } from './temp-root.mjs';

const hasSsh = spawnSync('ssh', ['-V'], { windowsHide: true }).status === 0;
// What ssh would use for one connection: the command git would run, asked with ssh's own -G.
function used(command, config, env = {}) {
  const file = path.join(TEST_TMP, 'ssh-config');
  fs.writeFileSync(file, config);
  const made = limitedEnv({ GIT_SSH_COMMAND: `${command} -F '${file.replaceAll('\\', '/')}'`, ...env }, []);
  assert.equal(made.GIT_SSH_VARIANT, 'ssh');
  const res = spawnSync('git', ['-c', `alias.x=!${made.GIT_SSH_COMMAND}`, 'x', '-G', 'example.invalid'], { cwd: TEST_TMP, encoding: 'utf8', windowsHide: true });
  assert.equal(res.status, 0, res.stderr);
  const value = (key) => new RegExp(`^${key} (\\S+)`, 'm').exec(res.stdout)?.[1];
  return [value('connecttimeout'), value('serveraliveinterval'), value('serveralivecountmax'), value('batchmode')];
}

test("ssh gets hb's limits, and the person's own from the command or the ssh configuration win", { skip: !hasSsh && 'this computer has no ssh' }, () => {
  assert.deepEqual(used('ssh', ''), ['12', '4', '3', 'no']);
  assert.deepEqual(used('ssh', 'Host *\n  ConnectTimeout 40\n'), ['40', '4', '3', 'no']);
  assert.deepEqual(used('ssh -o ConnectTimeout=50', 'ServerAliveInterval 20\nServerAliveCountMax 9\n'), ['50', '20', '9', 'no']);
  assert.deepEqual(used('ssh', '', { GIT_HTTP_LOW_SPEED_TIME: '30', HB_NO_QUESTIONS: '1' }), ['30', '10', '3', 'yes']);
});

test('another ssh program stays as it is, and the ssh command of the environment comes first', () => {
  assert.equal(limitedEnv({ GIT_SSH: 'plink.exe' }, []).GIT_SSH_COMMAND, undefined);
  assert.equal(limitedEnv({}, [['core.sshcommand', 'plink -batch']]).GIT_SSH_COMMAND, undefined);
  assert.equal(limitedEnv({}, [['ssh.variant', 'simple']]).GIT_SSH_COMMAND, undefined);
  assert.match(limitedEnv({}, [['core.sshcommand', 'ssh -i key']]).GIT_SSH_COMMAND, / ssh -i key "\$@"/);
  assert.match(limitedEnv({ GIT_SSH_COMMAND: '"C:/Program Files/OpenSSH/ssh.exe" -4' }, [['core.sshcommand', 'other']]).GIT_SSH_COMMAND, / "C:\/Program Files\/OpenSSH\/ssh\.exe" -4 "\$@"/);
});

test('a server that took the request gets far more time, and a limit in the Git settings replaces it', () => {
  const limits = (env, entries) => watchedGit(['fetch', 'https://example.invalid/r.git'], env, entries).args.slice(1, 3);
  assert.deepEqual(limits({}, []), ['12', '60']);
  assert.deepEqual(limits({ GIT_HTTP_LOW_SPEED_TIME: '30' }, []), ['30', '150']);
  assert.deepEqual(limits({}, [['http.lowspeedtime', '600']]), ['12', '0']);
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
  const taken = 'fatal: the remote does not answer: it took the request and sent nothing for 60 seconds';
  assert.ok(noAnswer(taken) && !connectionLost(taken), 'such a server is not asked again at once');
  assert.match(fetchFailure('hb/backlog', 'Connection reset by peer'), /: Connection reset by peer$/);
});
