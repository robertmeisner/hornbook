// DH-2395: Git's automatic maintenance left .git/objects/maintenance.lock in a test repository and a before-and-after
// comparison of its files failed. The isolated global Git config (run-suite.mjs) turns maintenance and gc off.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';

test('a repository a test creates has automatic maintenance and gc off', () => {
  const repo = fs.mkdtempSync(path.join(TEST_TMP, 'repo-'));
  execFileSync('git', ['init', '-q', repo], { windowsHide: true });
  const get = (key) => spawnSync('git', ['config', '--get', key], { cwd: repo, encoding: 'utf8', windowsHide: true }).stdout.trim();
  assert.equal(get('maintenance.auto'), 'false');
  assert.equal(get('gc.auto'), '0');
});
