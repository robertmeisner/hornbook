import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { spawnGit } from '../components/backlog/lib/ledger.mjs';
import { run } from '../src/util.mjs';
import { TEST_TMP } from './temp-root.mjs';

test('only WSL remote Git commands skip Windows drive folders', { skip: process.platform !== 'linux' }, (t) => {
  const cwd = TEST_TMP;
  run('git', ['init', '--template=', '-q'], { cwd });
  const config = path.join(cwd, '.git/config');
  const base = fs.readFileSync(config, 'utf8') + '[gc]\n auto = 0\n[maintenance]\n auto = false\n';
  const reads = path.join(cwd, 'reads');
  fs.writeFileSync(reads, '');
  fs.writeFileSync(path.join(cwd, 'git'), `#!/bin/sh
if [ "$1" = config ]; then
  printf x >> reads
  PATH=/usr/bin exec git "$@"
fi
printf "%s %s" "$1" "$PATH"
`, { mode: 0o755 });
  const system = path.join(cwd, 'system.gitconfig');
  fs.writeFileSync(system, '[credential]\n helper = manager.exe\n');
  const env = {
    GIT_CONFIG_SYSTEM: system,
    PATH: `${TEST_TMP}:/mnt/c/Program Files:/usr/bin::/mnt/D/bin:/mnt/cache/bin`,
  };
  const filtered = `${TEST_TMP}:/usr/bin::/mnt/cache/bin`;
  let kernel = '5.15.0-microsoft-standard-WSL2';
  t.mock.method(os, 'release', () => kernel);
  const commands = ['fetch', 'push', 'ls-remote'];
  const check = (command, expected, overrides) => {
    const options = { cwd, env: { ...env, ...overrides }, encoding: 'utf8' };
    const before = fs.statSync(reads).size;
    assert.equal(spawnGit([command], options).stdout, `${command} ${expected}`);
    const between = fs.statSync(reads).size;
    assert.ok(between - before <= 1, 'spawnGit reads settings at most once');
    assert.equal(run('git', [command], options).stdout, `${command} ${expected}`);
    assert.ok(fs.statSync(reads).size - between <= 1, 'run reads settings at most once');
  };
  const original = env.PATH;
  for (const [settings, overrides] of [
    ['[core]\n sshCommand = ssh.exe'],
    ['[credential]\n helper = manager.exe'],
    ['[credential "https://github.com"]\n helper = !helper.EXE get'],
    ['', { GIT_SSH_COMMAND: 'ssh.exe' }],
    ['', { GIT_SSH: 'ssh.exe' }],
    ['', { GIT_ASKPASS: 'prompt.exe' }],
    ['', { SSH_ASKPASS: 'prompt.exe' }],
    ['[core]\n askPass = prompt.exe'],
  ]) {
    fs.writeFileSync(config, base + settings + '\n');
    for (const command of commands) check(command, original, overrides);
  }
  for (const settings of ['', '[credential "https://github.com"]\n helper = !/usr/bin/gh auth git-credential']) {
    fs.writeFileSync(config, base + settings + '\n');
    for (const command of commands) check(command, filtered);
  }
  check('status', original);
  kernel = '6.8.0-generic';
  check('fetch', original);
});
