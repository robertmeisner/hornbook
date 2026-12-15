// DH-2175: the rule tests that most owner send-backs failed (DH-2170) run in the build's own checks. Four fast ones join the
// quick tier, and the changed tier selects a test that names a scripts/<name>.mjs file when that script, or a src/, bin/ or
// components/ module the script imports directly, changes: such a test runs the script as a process and imports none of it.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { changedSelection, QUICK } from './run-suite.mjs';
import { TEST_TMP } from './temp-root.mjs';

const git = (cwd, ...args) => {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', windowsHide: true });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim();
};

// One repository for the file: a script importing a components module, a test that runs the script by path, an unrelated
// source module with its own test, and two padding tests that keep the selection under the two-thirds cap.
const dir = fs.mkdtempSync(path.join(TEST_TMP, 'send-backs-'));
const write = (name, text) => {
  fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
  fs.writeFileSync(path.join(dir, name), text);
};
write('components/lib/store.mjs', 'export const store = 1;\n');
write('scripts/sync.mjs', "import { store } from '../components/lib/store.mjs';\nconsole.log(store);\n");
write('test/sync.test.mjs', "import path from 'node:path';\nconst SCRIPT = path.resolve(import.meta.dirname, '../scripts/sync.mjs');\n");
write('src/other.mjs', 'export const other = 1;\n');
write('test/other.test.mjs', "import { other } from '../src/other.mjs';\n");
write('test/pad-a.test.mjs', '\n');
write('test/pad-b.test.mjs', '\n');
git(dir, 'init', '-q');
git(dir, 'add', '-A');
git(dir, '-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-qm', 'base');
const base = git(dir, 'rev-parse', 'HEAD');

// Each case commits one change on top of the base and returns the changed tier's selection against it.
const changeOnly = (name, text) => {
  git(dir, 'checkout', '-q', '--detach', base);
  write(name, text);
  git(dir, '-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-qam', `change ${name}`);
  return changedSelection(base, dir);
};

test('a change to a module a script imports selects the test that runs the script', () => {
  const selection = changeOnly('components/lib/store.mjs', 'export const store = 2;\n');
  assert.deepEqual(selection.files, ['test/sync.test.mjs']);
  assert.equal(selection.capped, false);
});

test('a change to the script itself selects the test that runs it', () => {
  const selection = changeOnly('scripts/sync.mjs', "import { store } from '../components/lib/store.mjs';\nconsole.log(store, 2);\n");
  assert.deepEqual(selection.files, ['test/sync.test.mjs']);
});

test('a change to a module no script imports leaves the script test out', () => {
  const selection = changeOnly('src/other.mjs', 'export const other = 2;\n');
  assert.deepEqual(selection.files, ['test/other.test.mjs']);
});

test('the quick tier runs the four fast send-back tests', () => {
  for (const name of ['backlog-overlap', 'ui-run-header', 'ui-own-runs', 'dh-1432-central-files']) {
    assert.ok(QUICK.includes(`test/${name}.test.mjs`), name);
  }
});
