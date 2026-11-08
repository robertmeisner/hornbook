import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { TEST_TMP } from './temp-root.mjs';

const gate = path.resolve(process.env.HB_TEST_GATE ?? 'components/workflows/.shared/gate.mjs');
const repo = path.join(TEST_TMP, 'repo');
const artifacts = path.join(TEST_TMP, 'artifacts');
fs.mkdirSync(repo);
fs.mkdirSync(artifacts);
const git = (...args) => {
  const r = spawnSync('git', args, { cwd: repo, encoding: 'utf8', windowsHide: true });
  assert.equal(r.status, 0, r.stderr);
};
git('init', '-q');
git('config', 'user.name', 'Test');
git('config', 'user.email', 'test@example.invalid');
git('commit', '--allow-empty', '-qm', 'initial');
const run = (...args) => spawnSync(process.execPath, [gate, 'implement-complete', artifacts, ...args], { cwd: repo, encoding: 'utf8', windowsHide: true });
const report = (complete, remaining) => fs.writeFileSync(path.join(artifacts, 'implement-status.json'), JSON.stringify({ complete, remaining }));
const clear = () => fs.rmSync(path.join(artifacts, 'implement-diagnostic.json'), { force: true });
const commit = () => git('commit', '--allow-empty', '-qm', 'progress');

test('coordinator stops immediately and lists every item, coordinator first', () => {
  clear();
  report(false, ['run: tests', 'coordinator: scope', 'verify: Windows']);
  const result = run();
  assert.equal(result.status, 0);
  assert.equal(result.stdout.trim(), 'coordinator-owned work stops retries; coordinator: scope; run: tests; verify: Windows');
  assert.match(run('final', '7').stderr, /coordinator-owned work stops retries; coordinator: scope; run: tests; verify: Windows/);
});

test('unfinished tries require both a new commit and fewer items', () => {
  clear();
  report(false, ['run: one', 'run: two']);
  assert.equal(run().status, 1);
  commit();
  report(false, ['run: one']);
  assert.equal(run().status, 1);
  report(false, ['run: one']);
  assert.match(run().stdout, /no new commit since the preceding try; run: one/);
  assert.match(run('final', '7').stderr, /no new commit/);
  clear();
  report(false, ['run: one']);
  assert.equal(run().status, 1);
  commit();
  report(false, ['run: one']);
  assert.match(run().stdout, /remaining item count did not strictly decrease; run: one/);
});

test('invalid and contradictory fresh reports never pass the final gate', () => {
  for (const value of ['{', JSON.stringify({ complete: true, remaining: ['run: work'] }), JSON.stringify({ complete: false, remaining: ['run: '] })]) {
    clear();
    fs.writeFileSync(path.join(artifacts, 'implement-status.json'), value);
    assert.equal(run().status, 1);
    assert.match(run('final', '7').stderr, /implement incomplete after 7 tries/);
    assert.equal(fs.existsSync(path.join(artifacts, 'implement-status.json')), false);
  }
});
