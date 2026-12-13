import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { spawnGit } from '../components/backlog/lib/ledger.mjs';
import { run } from '../src/util.mjs';
import { TEST_TMP } from './temp-root.mjs';

test('only WSL remote Git commands skip Windows drive folders', { skip: process.platform !== 'linux' }, (t) => {
  fs.writeFileSync(path.join(TEST_TMP, 'git'), '#!/bin/sh\nprintf "%s %s" "$1" "$PATH"\n', { mode: 0o755 });
  const env = { PATH: `${TEST_TMP}:/mnt/c/Program Files:/usr/bin::/mnt/D/bin:/mnt/cache/bin` };
  const filtered = `${TEST_TMP}:/usr/bin::/mnt/cache/bin`;
  let kernel = '5.15.0-microsoft-standard-WSL2';
  t.mock.method(os, 'release', () => kernel);
  const check = (command, expected) => {
    const options = { env, encoding: 'utf8' };
    assert.equal(spawnGit([command], options).stdout, `${command} ${expected}`);
    assert.equal(run('git', [command], options).stdout, `${command} ${expected}`);
  };
  const original = env.PATH;
  for (const command of ['fetch', 'push', 'ls-remote']) check(command, filtered);
  check('status', original);
  kernel = '6.8.0-generic';
  check('fetch', original);
});
