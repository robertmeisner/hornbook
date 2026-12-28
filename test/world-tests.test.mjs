// DH-3022: a landing check leaves the tests of the 3D worlds out only when nothing they depend on has changed since they passed, and a
// doubt runs them. The first table asks the rule about files of this repository; the other cases use a small repository of their own.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { importersOf } from './run-suite.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { GROUPS, groupsOf, worldTests } from './world-tests.mjs';

const repo = path.resolve(import.meta.dirname, '..');
const BOTH = ['stage', 'panel'];

test('each changed file runs the groups that depend on it, and one nobody can place runs both', () => {
  const graph = importersOf(repo, { dynamic: true });
  for (const [file, groups, placed = true] of [
    ['docs/guide/checks.md', []],
    ['test/lane-changed-first.test.mjs', []],
    ['components/backlog/commands/reading.mjs', ['panel']],
    ['src/lane.mjs', ['panel']],
    ['docs/guide.md', ['panel']],
    ['test/fun-world-reef.test.mjs', ['stage']],
    ['components/fun-worlds/worlds/reef/reef.js', BOTH],
    ['components/fun-worlds/frame.html', BOTH],
    ['src/ui-assets/fun/world.css', BOTH],
    ['test/fun-stage-page.mjs', BOTH],
    ['test/ui-drawn-browser.mjs', BOTH],
    ['src/ui-assets/fun/sound-choice.mjs', BOTH], // a stage test loads it only with import()
    ['components/fun-worlds/three/build/three.core.js', BOTH],
    ['THIRD-PARTY-NOTICES.md', BOTH],
    ['test/stall-dump.mjs', BOTH], // the runner starts every test with it
    ['test/a-helper-no-file-imports.mjs', BOTH, false],
    ['a-new-folder/data.bin', BOTH, false],
  ]) {
    assert.deepEqual(groupsOf(file, graph), groups, file);
    assert.equal(fs.existsSync(path.join(repo, file)), placed, `${file}: the row names a file of this repository`);
  }
  assert.deepEqual([GROUPS.stage.length, GROUPS.panel.length], [26, 5]);
  for (const file of Object.values(GROUPS).flat()) assert.ok(fs.existsSync(path.join(repo, file)), file);
});

const dir = fs.mkdtempSync(path.join(TEST_TMP, 'world-tests-'));
const write = (name, text) => {
  fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
  fs.writeFileSync(path.join(dir, name), text);
};
const git = (...args) => {
  const r = spawnSync('git', args, { cwd: dir, encoding: 'utf8', windowsHide: true });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim();
};
const commit = (files) => {
  for (const [name, text] of Object.entries(files)) write(name, text);
  git('add', '-A');
  git('commit', '-qm', 'change');
  return git('rev-parse', 'HEAD');
};
const RECORD = path.join(dir, '.git', 'hornbook-world-tests.json');
const LOCK = (version, tag = 'v1') => `{\n  "version": "${version}",\n  "fingerprint": "f${version}",\n  "components": [\n    {\n      "tag": "${tag}",\n      "treeSha256": "t${version}"\n    }\n  ]\n}\n`;
const release = (version) => ({ 'package.json': `{\n  "version": "${version}",\n  "type": "module"\n}\n`, 'hornbook.json': `{\n  "version": "${version}",\n  "checks": {}\n}\n`, 'hornbook.lock.json': LOCK(version) });
const WORLD_TESTS = Object.values(GROUPS).flat();
const OTHERS = ['test/fun-worlds-component.test.mjs', 'test/sub/fun-world-reef.test.mjs'];
git('init', '-q');
const base = commit({
  ...release('1.0.0'), 'docs/guide/page.md': 'one\n', 'src/mod.mjs': 'export const mod = 1;\n', 'src/lazy.mjs': 'export const lazy = 1;\n',
  ...Object.fromEntries([...WORLD_TESTS, ...OTHERS].map((file) => [file, "import test from 'node:test';\ntest('t', () => {});\n"])),
  'test/fun-world-reef.test.mjs': "import test from 'node:test';\ntest('t', () => import('../src/lazy.mjs'));\n",
});

// Two stand-in browsers: the headless shell is named, the full one lies in the Playwright cache of the home.
const home = path.join(TEST_TMP, 'browser-home');
const [shell, full] = [path.join(home, 'headless_shell'), path.join(home, '.cache/ms-playwright/chromium-1', ...{ win32: ['chrome-win', 'chrome.exe'],
  darwin: ['chrome-mac', 'Chromium.app/Contents/MacOS/Chromium'] }[process.platform] ?? ['chrome-linux', 'chrome'])];
const install = () => {
  for (const file of [shell, full]) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, 'one', { mode: 0o755 });
    fs.utimesSync(file, 1000, 1000);
  }
};
install();
const env = { HB_TEST_UI_BROWSER: shell, HB_TEST_REAL_HOME: home };
const ask = (options) => worldTests({ cwd: dir, env, importersOf, ...options });

test('the groups run when something they need is new, or when the record cannot say', () => {
  ask().passed();
  const good = fs.readFileSync(RECORD, 'utf8');
  const left = () => { const { leftOut } = ask(); return BOTH.filter((name) => GROUPS[name].every((file) => leftOut.includes(file))); };
  assert.deepEqual(left(), BOTH, 'nothing has changed');
  const change = (files) => () => commit(files);
  const recorded = (edit) => () => { const all = JSON.parse(good); for (const entry of Object.values(all)) edit(entry); fs.writeFileSync(RECORD, JSON.stringify(all)); };
  for (const [what, make, leftOut] of [
    ['a guide page', change({ 'docs/guide/page.md': 'two\n' }), BOTH],
    ["the release's version lines", change(release('1.0.1')), BOTH],
    ['a program module', change({ 'src/mod.mjs': 'export const mod = 2;\n' }), ['stage']],
    ['a module a stage test loads only with import()', change({ 'src/lazy.mjs': 'export const lazy = 2;\n' }), []],
    ['another line of package.json', change({ 'package.json': '{\n  "version": "1.0.0",\n  "type": "commonjs"\n}\n' }), []],
    ['another line of hornbook.json', change({ 'hornbook.json': '{\n  "version": "1.0.1",\n  "checks": { "a": 1 }\n}\n' }), []],
    ['another line of hornbook.lock.json', change({ 'hornbook.lock.json': LOCK('1.0.1', 'v2') }), []],
    ['a file nobody can place', change({ 'data.bin': 'x' }), []],
    ['a change that is not committed', () => write('docs/guide/page.md', 'three\n'), []],
    ['no record', () => fs.rmSync(RECORD), []],
    ['an unreadable record', () => fs.writeFileSync(RECORD, '{"stage":'), []],
    ['a record that is no object', () => fs.writeFileSync(RECORD, 'null'), []],
    ['a commit that is gone', recorded((entry) => { entry.head = 'a'.repeat(40); }), []],
    ['a head that is no commit id', recorded((entry) => { entry.head = 'HEAD'; }), []],
    ['another Node', recorded((entry) => { entry.node = 'v1.0.0'; }), []],
    ['another headless shell', () => fs.writeFileSync(shell, 'updated'), []],
    ['another full browser', () => fs.writeFileSync(full, 'updated'), []],
    ['a full browser that is gone', () => fs.rmSync(full), []],
  ]) {
    try {
      make();
      assert.deepEqual(left(), leftOut, what);
    } finally {
      git('reset', '-q', '--hard', base);
      fs.writeFileSync(RECORD, good);
      install();
    }
    assert.deepEqual(left(), BOTH, `${what}: put back`);
  }
});

test('a passed landing check records only the groups it ran, and a head that moved meanwhile records nothing', () => {
  const heads = () => Object.fromEntries(Object.entries(JSON.parse(fs.readFileSync(RECORD, 'utf8'))).map(([name, entry]) => [name, entry.head]));
  try {
    fs.rmSync(RECORD, { force: true });
    ask().passed();
    const changed = commit({ 'src/mod.mjs': 'export const mod = 3;\n' });
    const run = ask();
    assert.deepEqual(run.leftOut, GROUPS.stage);
    run.passed();
    assert.deepEqual(heads(), { stage: base, panel: changed });
    commit({ 'src/mod.mjs': 'export const mod = 4;\n' });
    const moved = ask();
    commit({ 'src/mod.mjs': 'export const mod = 5;\n' });
    moved.passed();
    assert.deepEqual(heads(), { stage: base, panel: changed });
  } finally { git('reset', '-q', '--hard', base); }
});

test('only a landing check leaves the groups out: npm test, the parts of a split run and a coverage run have every file', () => {
  const sign = path.join(TEST_TMP, 'whole.txt');
  const results = path.join(TEST_TMP, 'results.json');
  const run = (args, extra = {}, status = 0) => {
    const own = { ...process.env, HB_TEST_TMP: path.join(TEST_TMP, 'runner'), HB_HEAVY_CHECKS: '0' };
    for (const name of ['NODE_TEST_CONTEXT', 'NODE_OPTIONS', 'HB_FULL_PASS_HEAD', 'HB_CHANGED_BASE', 'HB_QUICK_PASS_TREE', 'HB_CHANGED_WHOLE_SUITE', 'HB_TEST_COVERAGE']) delete own[name];
    fs.rmSync(sign, { force: true });
    const r = spawnSync(process.execPath, [path.join(repo, 'test/run-suite.mjs'), ...args], { cwd: dir, encoding: 'utf8', env: { ...own, ...env, HB_TEST_RESULTS: results, ...extra }, windowsHide: true });
    assert.equal(r.status, status, r.stdout + r.stderr);
    const files = JSON.parse(fs.readFileSync(results, 'utf8'));
    if (status) {
      assert.match(r.stdout + r.stderr, /on purpose/);
      assert.deepEqual(files.filter((x) => x.status === 'failed').map((x) => x.id), ['test/fails.test.mjs']);
    }
    return files.map((x) => x.id).sort();
  };
  const landing = { HB_CHANGED_WHOLE_SUITE: sign };
  const all = [...WORLD_TESTS, ...OTHERS].sort();
  fs.rmSync(RECORD, { force: true });
  try {
    commit({ 'test/fails.test.mjs': "import test from 'node:test';\ntest('t', () => { throw new Error('on purpose'); });\n" });
    run(['--changed'], landing, 1);
    assert.equal(fs.existsSync(RECORD), false, 'a failed run records nothing');
    git('reset', '-q', '--hard', base);
    assert.deepEqual(run(['--changed'], landing), all, 'no record yet');
    assert.equal(fs.readFileSync(sign, 'utf8'), 'the whole suite ran\n');
    commit({ 'docs/guide/page.md': 'two\n' });
    assert.deepEqual(run(['--changed'], landing), [...OTHERS].sort());
    assert.equal(fs.readFileSync(sign, 'utf8'), `left out: 31 test files of the 3D worlds, because nothing they depend on has changed since they passed at ${base.slice(0, 10)}\n`);
    assert.deepEqual(run([]), all, 'npm test');
    assert.deepEqual([...run(['--part=1/2']), ...run(['--part=2/2'])].sort(), all, 'both parts');
    const coverage = path.join(TEST_TMP, 'coverage.json');
    // Even a named run must exercise Node copying raw reports back to a covering parent.
    const raw = process.env.NODE_V8_COVERAGE || path.join(TEST_TMP, 'raw');
    assert.deepEqual(run(['--changed'], { ...landing, HB_TEST_COVERAGE: coverage, NODE_V8_COVERAGE: raw }), all, 'a coverage run');
    const summary = JSON.parse(fs.readFileSync(coverage, 'utf8'));
    assert.ok(summary.files.some((file) => file.path === 'src/lazy.mjs' && file.coveredLines > 0));
  } finally { git('reset', '-q', '--hard', base); }
});
