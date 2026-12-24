// DH-2175: the changed tier selects a test that names a scripts/<name>.mjs file when that script, or a src/, bin/ or
// components/ module the script imports directly, changes: such a test runs the script as a process and imports none of it.
// DH-2813: a changed module that no test imports selects the test of its name, the tests that name its path and the tests of
// the modules that import it, one step and no further.
// DH-2796: the first check stage holds only checks of texts and source, so its named list may only get shorter.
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
// No test imports these four: far <- part <- whole <- through.test, a hook a test starts by path, and behind <- hub <- 101 tests.
write('src/far.mjs', 'export const far = 1;\n');
write('src/part.mjs', "import { far } from './far.mjs';\nexport const part = far;\n");
write('src/whole.mjs', "import { part } from './part.mjs';\nexport const whole = part;\n");
write('test/part.test.mjs', '\n');
write('test/through.test.mjs', "import { whole } from '../src/whole.mjs';\n");
write('components/core/hooks/greet.mjs', 'console.log(1);\n');
write('test/starts.test.mjs', "const HOOK = 'components/core/hooks/greet.mjs';\n");
write('src/behind.mjs', 'export const behind = 1;\n');
write('src/hub.mjs', "import { behind } from './behind.mjs';\nexport const hub = behind;\n");
for (let i = 0; i < 101; i++) write(`test/hub-${i}.test.mjs`, "import { hub } from '../src/hub.mjs';\n");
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

test('a module that no test imports selects the test of its name and the tests of what imports it', () => {
  const files = (name, text) => changeOnly(name, text).files;
  assert.deepEqual({
    part: files('src/part.mjs', "import { far } from './far.mjs';\nexport const part = far + 1;\n"),
    started: files('components/core/hooks/greet.mjs', 'console.log(2);\n'),
    twoStepsAway: files('src/far.mjs', 'export const far = 2;\n'),
    behindWide: files('src/behind.mjs', 'export const behind = 2;\n'),
  }, {
    part: ['test/part.test.mjs', 'test/through.test.mjs'],
    started: ['test/starts.test.mjs'],
    twoStepsAway: [],
    behindWide: [],
  });
});

// DH-2796: 31 is the four scans and the 27 names left in the list. Lower it with every name taken out; never raise it.
const QUICK_LIMIT = 31;

// The test/ files a test file loads, itself included: a program can also be started by a shared helper.
const loaded = (file, seen = new Set()) => {
  if (seen.has(file)) return seen;
  seen.add(file);
  for (const [, to] of fs.readFileSync(file, 'utf8').matchAll(/(?:from|import)\s*\(?\s*['"](\.[^'"]+)['"]/g)) {
    const next = path.resolve(path.dirname(file), to);
    if (next.startsWith(import.meta.dirname + path.sep)) loaded(next, seen);
  }
  return seen;
};

test('the quick list only shrinks, and a file of test/scan/ starts no program', () => {
  assert.ok(QUICK.length <= QUICK_LIMIT, `${QUICK.length} files in QUICK, over ${QUICK_LIMIT}`);
  const scan = path.join(import.meta.dirname, 'scan');
  const files = fs.readdirSync(scan).filter((name) => name.endsWith('.test.mjs'));
  assert.ok(files.length > 0, 'test/scan/ holds test files');
  const starts = files.filter((name) => [...loaded(path.join(scan, name))].some((f) => fs.readFileSync(f, 'utf8').includes('child_process')));
  assert.deepEqual(starts, []);
});
