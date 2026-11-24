// DH-358: a `git status` that fails prints nothing, and the gate must not read that as a clean worktree. The index is
// damaged so that status fails while rev-parse still answers, and the integration merge step is asked to start.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';

const GATE = path.resolve(import.meta.dirname, '../components/workflows/.shared/gate.mjs');

test('a failing git status counts as not clean', () => {
  const repo = fs.mkdtempSync(path.join(TEST_TMP, 'dh358-'));
  const git = (...args) => {
    const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args], { cwd: repo, encoding: 'utf8', windowsHide: true });
    assert.equal(r.status, 0, `${args.join(' ')}: ${r.stderr}`);
    return r.stdout.trim();
  };
  git('init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(repo, 'a.txt'), 'a\n');
  git('add', 'a.txt');
  git('commit', '-q', '-m', 'one');
  const target = git('rev-parse', 'HEAD');
  const message = `T-1 target=${target} reviewed=${'1'.repeat(40)} launch=l-1 actor=claude:c`;
  const gate = () => spawnSync(process.execPath, [GATE, 'integrate-merge', message], { cwd: repo, encoding: 'utf8', windowsHide: true });
  // With a sound index the step gets past the cleanliness check (and stops later, at the unknown reviewed commit).
  assert.doesNotMatch(gate().stderr, /not clean/);
  fs.writeFileSync(path.join(repo, '.git/index'), 'not an index');
  assert.notEqual(spawnSync('git', ['status', '--porcelain'], { cwd: repo, windowsHide: true }).status, 0, 'git status fails on the damaged index');
  const r = gate();
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /the worktree is not clean/);
});
