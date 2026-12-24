// DH-2746: for a changed module that more than 30 (DH-2840) test files import, the changed tier selects the importers that import a
// changed name, or a name of the same module that uses one, and every importer when names cannot settle it.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { changedNames, usesNames } from './changed-names.mjs';
import { changedSelection } from './run-suite.mjs';
import { TEST_TMP } from './temp-root.mjs';

const git = (...args) => {
  const r = spawnSync('git', args, { cwd: dir, encoding: 'utf8', windowsHide: true });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim();
};

// One repository for the file: the wide module, 31 test files that import its unrelated name and three special importers.
const dir = fs.mkdtempSync(path.join(TEST_TMP, 'wide-module-'));
const write = (name, text) => {
  fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
  fs.writeFileSync(path.join(dir, name), text);
};
const WIDE = 'src/wide.mjs';
const MODULE = `import { helper } from './helper-a.mjs';

const seed = 1;
Object.freeze([seed]);

function inner(value) {
  return helper(value) + 1;
}

export function uses(value) {
  return inner(value);
}

export const plain = 1;
export const lonely = () => 1;
`;
const PLAIN = "import { plain } from '../src/wide.mjs';\n";
const plainTests = Array.from({ length: 31 }, (_, i) => `test/plain-${String(i).padStart(3, '0')}.test.mjs`);
const special = {
  'test/reader.test.mjs': `${PLAIN}import fs from 'node:fs';\nfs.readFileSync(new URL('../src/wide.mjs', import.meta.url), 'utf8');\n`,
  'test/renamed.test.mjs': "import {\n  plain,\n  uses as renamed,\n} from '../src/wide.mjs';\n",
  'test/whole.test.mjs': "import * as wide from '../src/wide.mjs';\n",
};
const SPECIAL = Object.keys(special);
const ALL = [...plainTests, ...SPECIAL].sort();
write(WIDE, MODULE);
for (const name of ['a', 'b']) write(`src/helper-${name}.mjs`, 'export const helper = (value) => value;\n');
for (const file of plainTests) write(file, PLAIN);
for (const [file, text] of Object.entries(special)) write(file, text);

const commit = (message) => {
  git('add', '-A');
  git('-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-qm', message);
  return git('rev-parse', 'HEAD');
};
git('init', '-q');
const base = commit('base');
// Commits one edit of the wide module on top of `from`; the text to replace must be there.
const edit = (from, before, after) => {
  git('checkout', '-q', '--detach', from);
  const text = fs.readFileSync(path.join(dir, WIDE), 'utf8');
  assert.ok(text.includes(before), before);
  write(WIDE, text.replace(before, after));
  return commit('change the wide module');
};

// The runner's changed tier in the repository, without the settings the run of this file has.
const runChanged = (extra) => {
  const env = { ...process.env, HB_TEST_TMP: path.join(TEST_TMP, 'runner'), HB_HEAVY_CHECKS: '0' };
  for (const name of ['NODE_TEST_CONTEXT', 'NODE_OPTIONS', 'HB_TEST_RESULTS', 'HB_FULL_PASS_HEAD', 'HB_CHANGED_BASE', 'HB_QUICK_PASS_TREE', 'HB_CHANGED_WHOLE_SUITE', 'HB_NO_FAILED_CHECK']) delete env[name];
  const r = spawnSync(process.execPath, [path.join(import.meta.dirname, 'run-suite.mjs'), '--changed'], { cwd: dir, encoding: 'utf8', env: { ...env, ...extra }, windowsHide: true });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  return r.stdout;
};

test('a module over the limit selects the tests that import what changed', () => {
  const first = edit(base, 'helper(value) + 1', 'helper(value) + 2');
  assert.deepEqual(changedSelection(base, dir).files, SPECIAL);
  edit(first, './helper-a.mjs', './helper-b.mjs');
  assert.deepEqual(changedSelection(first, dir).files, SPECIAL);
});

test('with 31 importing files the two that use the changed name run, with 30 every one', () => {
  git('checkout', '-q', '--detach', base);
  for (const file of ['test/reader.test.mjs', 'test/whole.test.mjs', ...plainTests.slice(0, 2)]) fs.rmSync(path.join(dir, file));
  write('test/direct.test.mjs', "import { uses } from '../src/wide.mjs';\n");
  const over = commit('31 importers');
  edit(over, 'helper(value) + 1', 'helper(value) + 2');
  assert.deepEqual(changedSelection(over, dir).files, ['test/direct.test.mjs', 'test/renamed.test.mjs']);

  git('checkout', '-q', '--detach', over);
  fs.rmSync(path.join(dir, plainTests[2]));
  const at = commit('30 importers');
  edit(at, 'helper(value) + 1', 'helper(value) + 2');
  assert.deepEqual(changedSelection(at, dir).files, ['test/direct.test.mjs', ...plainTests.slice(3), 'test/renamed.test.mjs']);
});

test('the run names the narrowed module and both numbers', () => {
  edit(base, 'helper(value) + 1', 'helper(value) + 2');
  const out = runChanged({ HB_CHANGED_BASE: base });
  assert.deepEqual(out.split('\n').filter((line) => line.includes(WIDE)),
    [`--changed: ${WIDE}: 3 of the 34 test files that import it run; 31 are left to the landing, which runs the whole suite`]);

  // Nothing is selected and the quick tier passed on this tree: the line is still there, an importer the quick tier ran
  // counts as run, and the run does not say that nothing changed.
  git('checkout', '-q', '--detach', base);
  for (const file of SPECIAL) fs.rmSync(path.join(dir, file));
  write('test/scan/quick.test.mjs', "import { plain } from '../../src/wide.mjs';\n");
  const without = commit('only plain importers');
  edit(without, 'lonely = () => 1', 'lonely = () => 2');
  const idle = runChanged({ HB_CHANGED_BASE: without, HB_QUICK_PASS_TREE: git('rev-parse', 'HEAD^{tree}') });
  assert.match(idle, /src\/wide\.mjs: 1 of the 32 test files that import it run; 31 are left to the landing/);
  assert.match(idle, /no test is selected since .* and the quick tier already passed on this tree, so no test runs/);
  assert.doesNotMatch(idle, /nothing changed/);
});

// DH-2846: a chosen importer the closing check has no time for counts as left to the landing.
test('the line for the module counts only the importers that run when one does not fit the budget', () => {
  edit(base, 'helper(value) + 1', 'helper(value) + 2');
  const table = 'test/test-seconds.json';
  write(table, JSON.stringify({ [plainTests[0]]: 339, 'test/reader.test.mjs': 5, 'test/renamed.test.mjs': 6, 'test/whole.test.mjs': 50 }));
  try {
    const out = runChanged({ HB_CHANGED_BASE: base, HB_NO_FAILED_CHECK: '1' });
    assert.deepEqual(out.split('\n').filter((line) => line.includes(WIDE)),
      [`--changed: ${WIDE}: 2 of the 34 test files that import it run; 32 are left to the landing, which runs the whole suite`]);
  } finally { fs.rmSync(path.join(dir, table)); }
});

test('a change that cannot be tied to names, or a module at the limit, keeps every importer', () => {
  edit(base, 'Object.freeze([seed])', 'Object.freeze([seed, 2])');
  assert.deepEqual(changedSelection(base, dir).files, ALL, 'a changed top-level call');
  edit(base, 'const seed = 1', 'const seed = 2');
  assert.deepEqual(changedSelection(base, dir).files, ALL, 'a changed constant that a top-level call uses');

  git('checkout', '-q', '--detach', base);
  git('rm', '-q', WIDE);
  commit('delete the wide module');
  assert.deepEqual(changedSelection(base, dir).files, ALL, 'a deleted module');

  git('checkout', '-q', '--detach', base);
  for (const file of plainTests.slice(0, 4)) fs.rmSync(path.join(dir, file));
  const atLimit = commit('exactly 30 importers');
  edit(atLimit, 'helper(value) + 1', 'helper(value) + 2');
  const { files } = changedSelection(atLimit, dir);
  assert.equal(files.length, 30);
  assert.deepEqual(files, ALL.filter((file) => !plainTests.slice(0, 4).includes(file)));
});

test('the names a change touches are read from whole statements, and an unusual form is unknown', () => {
  const names = (before, after) => { const touched = changedNames(before, after); return touched && [...touched].sort(); };
  // A template literal with a line at the margin that looks like a declaration belongs to the function around it.
  const page = (word) => `export function page() {\n  return \`\nconst plain = '${word}';\n\`;\n}\nconst plain = 1;\n`;
  assert.deepEqual(names(page('a'), page('b')), ['page']);
  assert.deepEqual(names('const { a, b: [c] } = load();\n', 'const { a, b: [c] } = load(1);\n'), ['a', 'c']);
  assert.deepEqual(names('// old\nconst a = 1;\n', '/* new\ntext */\nconst a = 1;\r\n'), []);
  assert.deepEqual(names('const a = 1;\n', 'const a = 1;\nconst b = 2;\n'), ['b']);
  assert.deepEqual(names("import { a, b } from './x.mjs';\n", "import { a, c as b } from './x.mjs';\n"), ['b']);
  for (const [why, before, after] of [
    ['an export list that uses a changed name', 'const a = 1;\nexport { a as z };\n', 'const a = 2;\nexport { a as z };\n'],
    ['a default export', 'export default function a() {}\n', 'export default function a() { return 1; }\n'],
    ['constants in another order', 'const a = f();\nconst b = g();\n', 'const b = g();\nconst a = f();\n'],
    ['text that does not parse', 'const a = 1;\n', 'const a = ;\n'],
  ]) assert.equal(names(before, after), null, why);
  assert.equal(usesNames("import { /* first */ a as b } from '../src/m.mjs';\n", 'test/x.test.mjs', 'src/m.mjs', new Set(['a'])), true);
  assert.equal(usesNames("import { a as b } from '../src/m.mjs';\r\n", 'test/x.test.mjs', 'src/m.mjs', new Set(['b'])), false);
});
