// DH-68: fixture snapshots give each test an independent copy, and every test folder lives under one root.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { git, ledgerTip, setup, snapshot, task } from './backlog-helpers.mjs';
import { TEST_TMP, testRoot } from './temp-root.mjs';

const inside = (p, root) => path.relative(root, p).split(path.sep)[0] !== '..' && !path.isAbsolute(path.relative(root, p));
const rows = (p) => task(p, ['list', '--json']).tasks.map((r) => [r.id, r.stage]);

describe('fixture snapshots', () => {
  let built;
  const copy = () => snapshot('two tasks', () => (built = setup(2)));

  test('two copies of one snapshot are independent of each other and of the snapshot', () => {
    const a = copy();
    const b = copy();
    assert.notEqual(a.root, b.root);
    const before = { ledger: ledgerTip(built.remote), main: git(built.remote, 'rev-parse', 'main') };
    fs.writeFileSync(path.join(a.project, 'more.txt'), 'more\n');
    git(a.project, 'add', 'more.txt');
    git(a.project, 'commit', '-qm', 'more');
    git(a.project, 'push', '-q', 'origin', 'main');
    task(a.project, ['new', 'Task 3'], { as: 'claude:coord' });
    assert.notEqual(git(a.remote, 'rev-parse', 'main'), before.main);
    assert.notEqual(ledgerTip(a.remote), before.ledger);
    for (const other of [b, built]) {
      assert.equal(git(other.remote, 'rev-parse', 'main'), before.main);
      assert.equal(ledgerTip(other.remote), before.ledger);
      assert.deepEqual(rows(other.project).map(([id]) => id), ['DH-1', 'DH-2']);
    }
  });

  test('each copy uses its own remote and backlog worktree, and derives the same tasks and stages', () => {
    const a = copy();
    const b = copy();
    for (const c of [a, b]) {
      assert.ok(inside(git(c.project, 'remote', 'get-url', 'origin'), c.root));
      assert.ok(inside(git(path.join(c.project, 'backlog'), 'rev-parse', '--absolute-git-dir'), c.root));
      assert.deepEqual(rows(c.project), rows(built.project));
    }
    assert.ok(inside(git(path.join(built.project, 'backlog'), 'rev-parse', '--absolute-git-dir'), built.root));
  });
});

describe('test temporary root', () => {
  test('HB_TEST_TMP sets the root; unset or empty, it is ~/.dev-harness/test-tmp', () => {
    const home = path.join('h', 'home');
    assert.equal(testRoot({ HB_TEST_TMP: 'x' }, home), path.resolve('x'));
    assert.equal(testRoot({ HB_TEST_TMP: 'rel' }, home), path.resolve('rel'));
    const abs = path.resolve('abs');
    assert.equal(testRoot({ HB_TEST_TMP: abs }, home), abs);
    assert.equal(testRoot({}, home), path.join(home, '.dev-harness', 'test-tmp'));
    assert.equal(testRoot({ HB_TEST_TMP: '' }, home), path.join(home, '.dev-harness', 'test-tmp'));
  });

  test('a relative HB_TEST_TMP is resolved and written back, so a later working folder sees the same root', () => {
    const cwd = fs.mkdtempSync(path.join(TEST_TMP, 'rel-'));
    const env = { ...process.env, HB_TEST_TMP: 'rel' };
    delete env.NODE_TEST_CONTEXT;
    const script = `const m = await import(${JSON.stringify(new URL('./temp-root.mjs', import.meta.url).href)});
process.chdir(${JSON.stringify(os.tmpdir())});
console.log('ROOT ' + JSON.stringify({ env: process.env.HB_TEST_TMP, tmp: m.TEST_TMP }));`;
    const out = execFileSync(process.execPath, ['--input-type=module', '-e', script], { cwd, env, encoding: 'utf8', windowsHide: true });
    const got = JSON.parse(out.match(/^ROOT (.*)$/m)[1]);
    assert.equal(got.env, path.join(cwd, 'rel'));
    assert.equal(path.dirname(got.tmp), got.env);
  });

  test("each test file's folder lies directly under the root", () => {
    assert.equal(path.resolve(path.dirname(TEST_TMP)), path.resolve(testRoot(process.env, os.homedir())));
  });
});
