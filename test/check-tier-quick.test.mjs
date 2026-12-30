// DH-824: the quick check tier (QUICK, npm run test:quick), the HB_TEST_RESULTS list and the checkTiers of hornbook.json.
// DH-931 and DH-1070: --changed runs the quick tier, changed test files, direct importers of changed source modules and affected text readers since HB_FULL_PASS_HEAD.
// DH-969: and, when no whole-suite pass is proven, since HB_CHANGED_BASE, the claim baseline the gate checked.
// DH-1204: and the tests that import a changed src/, bin/ or components/ module.
// DH-1239: only the tests that import it directly, and the two-thirds cap counts the whole union including the quick tier.
// DH-1455: --changed writes HB_CHANGED_WHOLE_SUITE when it runs the whole suite, as ranWholeSuite decides.
// DH-1782: a set HB_CHANGED_WHOLE_SUITE (only a lane check sets it) makes --changed run the whole suite and write that file.
// DH-1784: every *.test.mjs file directly in test/scan/ joins the quick tier, and so the changed tier, with no list entry.
// DH-2846: the time budget of --changed has its cases in test/changed-tier-budget.test.mjs.
// The runner cases run the wrapper in a folder of their own, never on this repository's tests.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import nodeTest from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { loadManifest, validate } from '../src/manifest.mjs';
import { QUICK, REFUSAL, argumentProblem, changedTests, quickFiles, ranWholeSuite, resultsReporters } from './run-suite.mjs';
import { copyRunnerImports } from './runner-copy.mjs';
import { TEST_TMP } from './temp-root.mjs';

// This file tests Node's own test runner (node --test), whose output Bun's test runner does not give: under Bun the file
// is one skipped case naming that reason, and its cases do not register (DH-1910).
const UNDER_BUN = process.versions.bun ? "under Bun: this file tests Node's test runner (node --test), which Bun's runner does not replace" : '';
if (UNDER_BUN) nodeTest(UNDER_BUN, { skip: UNDER_BUN }, () => {});
const test = UNDER_BUN ? () => {} : nodeTest;

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.dirname(here);
const WRAPPER = path.join(here, 'run-suite.mjs');
const FILE_TIMES = pathToFileURL(path.join(repo, 'components/workflows/.shared/file-times.mjs')).href;
const read = (f) => JSON.parse(fs.readFileSync(path.join(repo, f), 'utf8'));
// Any file of the quick list.
const QUICK_ONLY = QUICK.at(-1);

test('QUICK holds only existing, distinct test files', () => {
  assert.equal(new Set(QUICK).size, QUICK.length);
  for (const f of QUICK) assert.ok(/^test\/[^/]+\.test\.mjs$/.test(f) && fs.statSync(path.join(repo, f), { throwIfNoEntry: false })?.isFile(), `${f} is not an existing test file`);
});

// DH-1819: the two fast size-limit tests that broke or nearly broke lanes on 2026-12-10 stop a lane in its quick tier.
test('QUICK names the size-limit tests a lane meets first', () => {
  for (const f of ['test/workflow-about-shipped.test.mjs', 'test/dh-776-node-policy.test.mjs']) assert.ok(QUICK.includes(f), f);
});

// DH-1976: the project-wide rules that sent tasks back from landing after DH-1850 stop a build in its quick tier.
test('QUICK names the project-wide rules a build breaks', () => {
  const rules = ['guide-index', 'ui-shared-parts', 'ui-theme', 'ui-view-styles'].map((name) => `test/${name}.test.mjs`);
  assert.deepEqual(rules.filter((f) => !QUICK.includes(f)), []);
});

test('hornbook.json sets the check tiers, package.json the quick and changed scripts, and validate accepts them', () => {
  const m = read('hornbook.json');
  assert.deepEqual(m.checkTiers, {
    reportOnly: { directory: 'docs/investigations', checks: { guide: 'npm test -- test/guide-links.test.mjs', bun: 'npm test -- test/bun-files.test.mjs' } },
    quick: { test: 'npm run test:quick' }, full: { test: 'npm test' }, afterFix: { test: 'npm run test:changed' }, singleTest: ['npm', 'test', '--', '{test}'] });
  // The file extends hb:default, so validate sees the resolved manifest, as a build does.
  const manifest = loadManifest(repo, { offline: true });
  assert.doesNotThrow(() => validate(manifest));
  const { directory, checks } = m.checkTiers.reportOnly;
  for (const reportOnly of [null, { directory }, { directory, checks: {} }, { directory, checks: { guide: ' ' } },
    ...['', '/docs', '../docs', 'docs/**', 'docs//reports'].map(directory => ({ directory, checks }))]) {
    assert.throws(() => validate({ ...manifest, checkTiers: { ...m.checkTiers, reportOnly } }), /reportOnly/);
  }
  assert.equal(read('package.json').scripts['test:quick'], 'node test/run-suite.mjs --quick');
  assert.equal(read('package.json').scripts['test:changed'], 'node test/run-suite.mjs --changed');
});

test('resultsReporters: none without HB_TEST_RESULTS; spec is added only when NODE_OPTIONS names no reporter', () => {
  assert.deepEqual(resultsReporters({}), []);
  const plain = resultsReporters({ HB_TEST_RESULTS: 'r.json' });
  assert.ok(plain[0] === '--test-reporter=spec' && plain.some((a) => a.endsWith('/test-results-reporter.mjs')));
  assert.equal(plain.at(-1), '--test-reporter-destination=' + path.resolve('r.json'), 'the results file is the reporter destination');
  const own = resultsReporters({ HB_TEST_RESULTS: 'r.json', NODE_OPTIONS: `--test-reporter=${FILE_TIMES}` });
  assert.equal(own.length, 2);
  assert.ok(own[0].endsWith('/test-results-reporter.mjs'));
});

const body = (ok) => `import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport fs from 'node:fs';\n\ntest('case', () => { fs.appendFileSync('ran.txt', process.argv[1].split(/[\\\\/]/).pop() + '\\n'); fs.appendFileSync('seen.txt', String(process.env.HB_TEST_RESULTS) + '\\n'); });\ntest('second', () => assert.equal(1, ${ok ? 1 : 2}));\n`;

// A working folder with the given test files (name: passes), and the wrapper run in it with the given environment and arguments.
function fixture(files) {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'tier-'));
  for (const [name, ok] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), body(ok));
  }
  return dir;
}
function run(dir, extra, ...args) {
  const env = { ...process.env, HB_TEST_TMP: path.join(dir, 'root'), ...extra };
  delete env.NODE_TEST_CONTEXT;
  delete env.HB_TEST_RESULTS;
  delete env.NODE_OPTIONS;
  // The gate sets these for the run that runs this file; a case names its own base or quick pass through `extra`, or none.
  delete env.HB_FULL_PASS_HEAD;
  delete env.HB_CHANGED_BASE;
  delete env.HB_QUICK_PASS_TREE;
  delete env.HB_NO_FAILED_CHECK;
  delete env.HB_CHANGED_WHOLE_SUITE;
  // A fixture run is not a heavy check: outside npm test (a plain node --test) it would otherwise wait for a slot of this
  // machine's heavy-check limit (DH-1241) behind real builds' checks.
  env.HB_HEAVY_CHECKS = '0';
  Object.assign(env, extra);
  const r = spawnSync(process.execPath, [WRAPPER, ...args], { cwd: dir, encoding: 'utf8', env, windowsHide: true });
  let ran = [];
  try { ran = fs.readFileSync(path.join(dir, 'ran.txt'), 'utf8').trim().split('\n').sort(); } catch {}
  return { status: r.status, out: r.stdout + r.stderr, ran };
}

test('--quick runs only the QUICK files', () => {
  const dir = fixture({ [QUICK[0]]: true, 'test/not-quick.test.mjs': true });
  const r = run(dir, {}, '--quick');
  assert.equal(r.status, 0, r.out);
  assert.deepEqual(r.ran, [path.basename(QUICK[0])]);
});

test('--quick runs every test file in test/scan/ that QUICK does not name', () => {
  // A file in a subfolder of test/scan/ is not one of them.
  const dir = fixture({ [QUICK[0]]: true, 'test/scan/extra.test.mjs': true, 'test/scan/sub/deep.test.mjs': false });
  const r = run(dir, {}, '--quick');
  assert.equal(r.status, 0, r.out);
  assert.deepEqual(r.ran, [path.basename(QUICK[0]), 'extra.test.mjs'].sort());
});

test('--quick never writes HB_CHANGED_WHOLE_SUITE, so a lane runs its changed and full tiers (DH-2341)', () => {
  const dir = fixture({ [QUICK[0]]: true, 'test/not-quick.test.mjs': true });
  const whole = path.join(dir, 'whole-suite');
  const r = run(dir, { HB_CHANGED_WHOLE_SUITE: whole }, '--quick');
  assert.equal(r.status, 0, r.out);
  assert.deepEqual(r.ran, [path.basename(QUICK[0])]);
  assert.equal(fs.existsSync(whole), false);
});

test('the quick tier takes test/scan/state-folder-literal.test.mjs from the folder, not from QUICK', () => {
  const file = 'test/scan/state-folder-literal.test.mjs';
  assert.ok(quickFiles(repo).includes(file));
  assert.ok(!QUICK.includes(file) && !QUICK.includes('test/state-folder-literal.test.mjs'));
});

// A git folder like fixture(): the base commit holds the first files, the next commit changes some and adds others.
const git = (dir, ...args) => { const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: dir, encoding: 'utf8', windowsHide: true }); assert.equal(r.status, 0, r.stderr); return r.stdout.trim(); };
function changedFixture() {
  // The two unrelated passing files keep the union (quick tier plus the changed files) under two thirds of the suite.
  const dir = fixture({ [QUICK_ONLY]: true, 'test/a.test.mjs': true, 'test/b.test.mjs': false, 'test/unrelated.test.mjs': true, 'test/unrelated2.test.mjs': true });
  git(dir, 'init', '-q');
  git(dir, 'add', '-A'); git(dir, 'commit', '-qm', 'base');
  const base = git(dir, 'rev-parse', 'HEAD');
  const write = (name, ok) => { fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true }); fs.writeFileSync(path.join(dir, name), body(ok)); };
  // a is changed and c is new (both pass); the others changed too but are not files the whole suite runs, or were deleted; b is untouched and fails if run.
  write('test/a.test.mjs', true); fs.appendFileSync(path.join(dir, 'test/a.test.mjs'), '// changed\n');
  write('test/sub/c.test.mjs', true); write('test/.hidden/h.test.mjs', false); write('test/helper.mjs', false);
  write('fixtures/shop-api/regression.test.mjs', false); write('test/gone.test.mjs', true);
  git(dir, 'add', '-A'); git(dir, 'commit', '-qm', 'change');
  git(dir, 'rm', '-q', 'test/gone.test.mjs'); git(dir, 'commit', '-qm', 'delete');
  return { dir, base };
}

test('--changed runs the quick tier and the test files changed since HB_FULL_PASS_HEAD in one run that writes the results (DH-931)', () => {
  const { dir, base } = changedFixture();
  assert.deepEqual(changedTests(base, dir), ['test/a.test.mjs', 'test/sub/c.test.mjs']);
  const results = path.join(dir, 'results.json');
  const r = run(dir, { HB_FULL_PASS_HEAD: base, HB_TEST_RESULTS: results }, '--changed');
  assert.equal(r.status, 0, r.out);
  assert.deepEqual(r.ran, ['a.test.mjs', 'c.test.mjs', path.basename(QUICK_ONLY)].sort());
  assert.deepEqual(JSON.parse(fs.readFileSync(results, 'utf8')).map((x) => [x.id, x.status]).sort(), [['test/a.test.mjs', 'passed'], ['test/sub/c.test.mjs', 'passed'], [QUICK_ONLY, 'passed']].sort());
  assert.match(r.out, /--changed: the quick tier plus 2 selected test file\(s\) \(changed test files, direct importers of changed source modules and affected text readers\) since /);
  // No change since that head: the quick tier alone.
  fs.rmSync(path.join(dir, 'ran.txt'));
  const none = run(dir, { HB_FULL_PASS_HEAD: git(dir, 'rev-parse', 'HEAD') }, '--changed');
  assert.equal(none.status, 0, none.out);
  assert.deepEqual(none.ran, [path.basename(QUICK_ONLY)]);
});

test('--changed runs the whole suite when HB_FULL_PASS_HEAD is unset or not a commit (DH-931)', () => {
  const { dir } = changedFixture();
  assert.equal(changedTests(undefined, dir), null);
  assert.equal(changedTests('0'.repeat(40), dir), null);
  for (const extra of [{}, { HB_FULL_PASS_HEAD: '' }, { HB_FULL_PASS_HEAD: 'not-a-commit' }, { HB_FULL_PASS_HEAD: '0'.repeat(40) }]) {
    fs.rmSync(path.join(dir, 'ran.txt'), { force: true });
    const r = run(dir, extra, '--changed');
    // The whole suite runs b.test.mjs, which fails, and no file outside its pattern (a hidden folder, or outside test/).
    assert.equal(r.status, 1, r.out);
    assert.deepEqual(r.ran, ['a.test.mjs', 'b.test.mjs', 'c.test.mjs', 'unrelated.test.mjs', 'unrelated2.test.mjs', path.basename(QUICK_ONLY)].sort());
    assert.match(r.out, /--changed: HB_FULL_PASS_HEAD and HB_CHANGED_BASE are unset, not a commit or have no readable diff, so the whole suite runs/);
  }
  // The claim baseline is a base too, and an unusable one runs the whole suite as well, never just the quick tier (DH-969).
  for (const extra of [{ HB_CHANGED_BASE: 'not-a-commit' }, { HB_CHANGED_BASE: '0'.repeat(40) }, { HB_CHANGED_BASE: '' }]) {
    fs.rmSync(path.join(dir, 'ran.txt'), { force: true });
    const r = run(dir, extra, '--changed');
    assert.equal(r.status, 1, r.out);
    assert.deepEqual(r.ran, ['a.test.mjs', 'b.test.mjs', 'c.test.mjs', 'unrelated.test.mjs', 'unrelated2.test.mjs', path.basename(QUICK_ONLY)].sort());
  }
});

test('--changed runs every test file in test/scan/ with the quick tier', () => {
  const dir = fixture({ [QUICK_ONLY]: true, 'test/scan/extra.test.mjs': true, 'test/unrelated.test.mjs': true, 'test/unrelated2.test.mjs': true, 'test/unrelated3.test.mjs': true });
  git(dir, 'init', '-q');
  git(dir, 'add', '-A'); git(dir, 'commit', '-qm', 'base');
  const base = git(dir, 'rev-parse', 'HEAD');
  for (const file of ['test/unrelated.test.mjs', 'test/scan/extra.test.mjs']) fs.appendFileSync(path.join(dir, file), '// changed\n');
  git(dir, 'add', '-A'); git(dir, 'commit', '-qm', 'change');
  const r = run(dir, { HB_FULL_PASS_HEAD: base }, '--changed');
  assert.equal(r.status, 0, r.out);
  assert.deepEqual(r.ran, ['extra.test.mjs', 'unrelated.test.mjs', path.basename(QUICK_ONLY)].sort());
  // A proven quick pass on this tree drops the scan files with the rest of the quick tier, a changed one too.
  fs.rmSync(path.join(dir, 'ran.txt'));
  const skipped = run(dir, { HB_FULL_PASS_HEAD: base, HB_QUICK_PASS_TREE: git(dir, 'rev-parse', 'HEAD^{tree}') }, '--changed');
  assert.equal(skipped.status, 0, skipped.out);
  assert.deepEqual(skipped.ran, ['unrelated.test.mjs']);
});

// A lane check asks the changed tier for the whole suite, so the lane does not run the suite a second time (DH-1782).
test('--changed runs the whole suite and writes HB_CHANGED_WHOLE_SUITE when a lane check sets it, even with a usable base (DH-1782)', () => {
  const { dir, base } = changedFixture();
  const whole = path.join(dir, 'whole-suite');
  const r = run(dir, { HB_FULL_PASS_HEAD: base, HB_CHANGED_WHOLE_SUITE: whole, HB_QUICK_PASS_TREE: git(dir, 'rev-parse', 'HEAD^{tree}') }, '--changed');
  // The whole suite runs b.test.mjs, which fails, not only the quick tier and the two changed files.
  assert.equal(r.status, 1, r.out);
  assert.deepEqual(r.ran, ['a.test.mjs', 'b.test.mjs', 'c.test.mjs', 'unrelated.test.mjs', 'unrelated2.test.mjs', path.basename(QUICK_ONLY)].sort());
  assert.equal(fs.existsSync(whole), true, 'the whole suite ran, so the lane is told (DH-1455)');
  assert.match(r.out, /--changed: HB_CHANGED_WHOLE_SUITE is set \(a lane check\), so the whole suite runs/);
  assert.doesNotMatch(r.out, /selected test file/);
});

// The claim baseline covers the work of an earlier run and of every fix round: each commit since it adds its changed test files.
test('--changed starts from HB_CHANGED_BASE, the claim baseline, across every commit since it; a proven whole-suite pass in HB_FULL_PASS_HEAD takes its place (DH-969)', () => {
  const { dir, base } = changedFixture();
  const write = (name) => { fs.writeFileSync(path.join(dir, name), body(true)); git(dir, 'add', '-A'); git(dir, 'commit', '-qm', name); };
  const pass = git(dir, 'rev-parse', 'HEAD');
  write('test/fix1.test.mjs');
  write('test/fix2.test.mjs');
  const ranOf = (extra) => { fs.rmSync(path.join(dir, 'ran.txt'), { force: true }); const r = run(dir, extra, '--changed'); assert.equal(r.status, 0, r.out); return r; };
  const since = ranOf({ HB_CHANGED_BASE: base });
  assert.deepEqual(since.ran, ['a.test.mjs', 'c.test.mjs', 'fix1.test.mjs', 'fix2.test.mjs', path.basename(QUICK_ONLY)].sort());
  assert.match(since.out, new RegExp(`--changed: the quick tier plus 4 selected test file\\(s\\) \\(changed test files, direct importers of changed source modules and affected text readers\\) since ${base}`));
  // The later whole-suite pass is the base, and the claim baseline beside it is not read.
  const later = ranOf({ HB_CHANGED_BASE: base, HB_FULL_PASS_HEAD: pass });
  assert.deepEqual(later.ran, ['fix1.test.mjs', 'fix2.test.mjs', path.basename(QUICK_ONLY)].sort());
  assert.match(later.out, new RegExp(`since ${pass}`));
});

// A git folder with the given raw files: the first commit holds them all, and commit() records the next change.
function rawFixture(files) {
  const dir = fixture({});
  const write = (name, text) => {
    const dest = path.join(dir, name);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, text);
  };
  for (const [name, text] of Object.entries(files)) write(name, text);
  git(dir, 'init', '-q');
  git(dir, 'add', '-A');
  git(dir, 'commit', '-qm', 'base');
  return { dir, write, commit: (message) => { git(dir, 'add', '-A'); git(dir, 'commit', '-qm', message); return git(dir, 'rev-parse', 'HEAD'); } };
}
// A test file that imports the given module, so it records its run as body() does.
const importerBody = (spec) => `import ${JSON.stringify(spec)};\n` + body(true);

// DH-1204, DH-1239: a changed source module selects only the test files that import it directly, including a module bin/
// or components/ holds and a module the change deletes. A test that reaches it only through another module is not selected.
test('--changed selects only the tests that import a changed source module directly', () => {
  const { dir, write, commit } = rawFixture({
    'src/direct.mjs': 'export const direct = 1;\n',
    'src/mid.mjs': "import './direct.mjs';\nexport const mid = 2;\n",
    'test/imports.test.mjs': importerBody('../src/direct.mjs'),
    'test/transitive.test.mjs': importerBody('../src/mid.mjs'),
    'test/other.test.mjs': body(true),
  });
  const base = git(dir, 'rev-parse', 'HEAD');
  write('src/direct.mjs', 'export const direct = 3;\n');
  commit('change src/direct.mjs');
  assert.deepEqual(changedTests(base, dir), ['test/imports.test.mjs']);
  // src/mid.mjs itself selects its direct importer, and not the test that reaches it only through src/direct.mjs.
  const beforeMid = git(dir, 'rev-parse', 'HEAD');
  write('src/mid.mjs', "import './direct.mjs';\nexport const mid = 4;\n");
  commit('change src/mid.mjs');
  assert.deepEqual(changedTests(beforeMid, dir), ['test/transitive.test.mjs']);
  // A deleted module still selects the tests that import it directly.
  const beforeDelete = git(dir, 'rev-parse', 'HEAD');
  git(dir, 'rm', '-q', 'src/direct.mjs');
  commit('delete src/direct.mjs');
  assert.deepEqual(changedTests(beforeDelete, dir), ['test/imports.test.mjs']);
  // bin/ and components/ modules are roots too.
  write('components/part.mjs', 'export const part = 1;\n');
  write('bin/entry.mjs', 'export const entry = 1;\n');
  write('test/comp.test.mjs', importerBody('../components/part.mjs'));
  write('test/bin.test.mjs', importerBody('../bin/entry.mjs'));
  const prefixes = commit('add bin/ and components/ modules');
  write('components/part.mjs', 'export const part = 2;\n');
  write('bin/entry.mjs', 'export const entry = 2;\n');
  commit('change bin/ and components/ modules');
  assert.deepEqual(changedTests(prefixes, dir), ['test/bin.test.mjs', 'test/comp.test.mjs']);
});

// DH-1204, DH-1239: the import graph never turns the tier into the whole suite by accident: past two thirds, the whole
// suite runs. The cap counts the union the tier would run, so its message names that whole selection.
test('--changed runs the whole suite when the tests the changed modules reach are more than two thirds of it', () => {
  const { dir, write, commit } = rawFixture({
    'src/core.mjs': 'export const core = 1;\n',
    'test/a.test.mjs': importerBody('../src/core.mjs'),
    'test/b.test.mjs': importerBody('../src/core.mjs'),
    'test/c.test.mjs': importerBody('../src/core.mjs'),
    'test/other.test.mjs': body(true),
  });
  const base = git(dir, 'rev-parse', 'HEAD');
  write('src/core.mjs', 'export const core = 2;\n');
  commit('change src/core.mjs');
  assert.deepEqual(changedTests(base, dir), ['test/a.test.mjs', 'test/b.test.mjs', 'test/c.test.mjs']);
  const r = run(dir, { HB_FULL_PASS_HEAD: base }, '--changed');
  assert.equal(r.status, 0, r.out);
  assert.deepEqual(r.ran, ['a.test.mjs', 'b.test.mjs', 'c.test.mjs', 'other.test.mjs']);
  assert.match(r.out, /--changed: the whole selection is 3 of 4 test files, more than two thirds of the suite, so the whole suite runs since /);
});

// DH-1239: the two-thirds cap counts every file --changed would run once: the quick tier, the mapped readers and the
// changed and importer tests. Exactly two thirds keeps the union; past it the whole suite runs and the message says so.
test('ranWholeSuite: an unusable base or a capped selection runs the whole suite, a selection under the cap does not (DH-1455)', () => {
  assert.equal(ranWholeSuite(null), true);
  assert.equal(ranWholeSuite({ capped: true }), true);
  assert.equal(ranWholeSuite({ capped: false }), false);
});

test('--changed caps the whole union of quick files, readers and selected tests', () => {
  const capped = rawFixture({
    'src/core.mjs': 'export const core = 1;\n',
    [QUICK_ONLY]: body(true),
    'test/a.test.mjs': importerBody('../src/core.mjs'),
    'test/b.test.mjs': body(true),
    'test/guide-links.test.mjs': body(true),
    'test/o1.test.mjs': body(true),
    'docs/designs/DH-2-backlog.md': 'An input\n',
  });
  const cappedBase = git(capped.dir, 'rev-parse', 'HEAD');
  capped.write('src/core.mjs', 'export const core = 2;\n');
  capped.write('test/b.test.mjs', body(true) + '// changed\n');
  capped.write('docs/designs/DH-2-backlog.md', 'A changed input\n');
  capped.commit('change an input, a test and a reader input');
  // The quick file, the reader and the two selected tests are 4 of the 5 test files: more than two thirds.
  const whole = run(capped.dir, { HB_FULL_PASS_HEAD: cappedBase }, '--changed');
  assert.equal(whole.status, 0, whole.out);
  assert.deepEqual(whole.ran, ['a.test.mjs', 'b.test.mjs', 'guide-links.test.mjs', 'o1.test.mjs', path.basename(QUICK_ONLY)].sort());
  assert.match(whole.out, /--changed: the whole selection is 4 of 5 test files, more than two thirds of the suite, so the whole suite runs since /);

  const exact = rawFixture({
    'src/core.mjs': 'export const core = 1;\n',
    [QUICK_ONLY]: body(true),
    'test/a.test.mjs': importerBody('../src/core.mjs'),
    'test/b.test.mjs': body(true),
    'test/guide-links.test.mjs': body(true),
    'test/o1.test.mjs': body(true),
    'test/o2.test.mjs': body(true),
    'docs/designs/DH-2-backlog.md': 'An input\n',
  });
  const exactBase = git(exact.dir, 'rev-parse', 'HEAD');
  exact.write('src/core.mjs', 'export const core = 2;\n');
  exact.write('test/b.test.mjs', body(true) + '// changed\n');
  exact.write('docs/designs/DH-2-backlog.md', 'A changed input\n');
  exact.commit('change an input, a test and a reader input');
  // The same 4 files are exactly two thirds of the 6 test files, so only the union runs.
  const union = run(exact.dir, { HB_FULL_PASS_HEAD: exactBase }, '--changed');
  assert.equal(union.status, 0, union.out);
  assert.deepEqual(union.ran, ['a.test.mjs', 'b.test.mjs', 'guide-links.test.mjs', path.basename(QUICK_ONLY)].sort());
  assert.match(union.out, /--changed: the quick tier plus 3 selected test file\(s\)/);
});

// DH-1239: the stop check's quick tier already ran on this tree, so the changed tier does not run those files again.
test('--changed omits quick files that already passed on this tree', () => {
  const { dir, base } = changedFixture();
  const tree = git(dir, 'rev-parse', 'HEAD^{tree}');
  const ranWith = (extra) => {
    fs.rmSync(path.join(dir, 'ran.txt'), { force: true });
    const r = run(dir, { HB_CHANGED_BASE: base, ...extra }, '--changed');
    assert.equal(r.status, 0, r.out);
    return r;
  };
  const skipped = ranWith({ HB_QUICK_PASS_TREE: tree });
  assert.deepEqual(skipped.ran, ['a.test.mjs', 'c.test.mjs']);
  assert.match(skipped.out, /--changed: the quick tier already passed on this tree, so it is not run again; 2 selected test file\(s\)/);
  assert.doesNotMatch(skipped.out, /the quick tier plus/);
  for (const extra of [{}, { HB_QUICK_PASS_TREE: '0'.repeat(40) }]) {
    const r = ranWith(extra);
    assert.deepEqual(r.ran, ['a.test.mjs', 'c.test.mjs', path.basename(QUICK_ONLY)].sort());
    assert.match(r.out, /--changed: the quick tier plus 2 selected test file\(s\)/);
  }
  // Nothing changed since the base and the quick tier already passed: no file runs, and the whole-suite pattern does not stand in.
  const unchanged = { HB_CHANGED_BASE: git(dir, 'rev-parse', 'HEAD'), HB_QUICK_PASS_TREE: tree };
  const results = path.join(dir, 'results.json');
  const idle = ranWith(unchanged);
  assert.equal(fs.existsSync(results), false);
  assert.deepEqual(idle.ran, []);
  assert.match(idle.out, /--changed: nothing changed since .* and the quick tier already passed on this tree, so no test runs/);
  assert.deepEqual(ranWith({ ...unchanged, HB_TEST_RESULTS: results }).ran, []);
  assert.ok(fs.existsSync(results), 'the idle changed tier must write its results file');
  assert.deepEqual(JSON.parse(fs.readFileSync(results, 'utf8')), []);

  // DH-2838: whatever selects a quick file that passed on this tree, here its own change and a changed text, it does not run again.
  const text = 'docs/designs/DH-2-backlog.md';
  const commit = () => { git(dir, 'add', '-A'); git(dir, 'commit', '-qm', 'change'); return git(dir, 'rev-parse', 'HEAD'); };
  const edit = (...files) => { for (const file of files) fs.appendFileSync(path.join(dir, file), '// changed\n'); return commit(); };
  fs.writeFileSync(path.join(dir, 'test/guide-links.test.mjs'), body(true));
  fs.mkdirSync(path.dirname(path.join(dir, text)), { recursive: true });
  fs.writeFileSync(path.join(dir, text), 'An input\n');
  const before = commit();
  edit(QUICK_ONLY, text);
  assert.deepEqual(changedTests(before, dir), ['test/guide-links.test.mjs', QUICK_ONLY].sort());
  const passed = ranWith({ HB_CHANGED_BASE: before, HB_QUICK_PASS_TREE: git(dir, 'rev-parse', 'HEAD^{tree}') });
  assert.deepEqual(passed.ran, []);
  assert.match(passed.out, new RegExp(`--changed: the selected tests since ${before} already passed with the quick tier on this tree, so no test runs`));
  assert.doesNotMatch(passed.out, /nothing changed/);
  // Nor does it count towards the two-thirds limit: 3 of the 7 test files are left to run, 5 with the two quick ones.
  edit('test/a.test.mjs', 'test/sub/c.test.mjs', 'test/unrelated.test.mjs');
  assert.deepEqual(ranWith({ HB_CHANGED_BASE: before, HB_QUICK_PASS_TREE: git(dir, 'rev-parse', 'HEAD^{tree}') }).ran,
    ['a.test.mjs', 'c.test.mjs', 'unrelated.test.mjs']);
});

const missedReaders = [
  ['docs/guide/maintainers.md', 'scan/document-texts', '\nFormerly harness-task.\n',
    'active source and documentation use the current workflow names', /docs\/guide\/maintainers\.md/],
  ['bin/hb.mjs', 'command-help', ['Only the coordinator or PO of every task may land', 'Any actor may land'],
    'hb help <command> prints the usage and one example', /Only the coordinator or PO of every task may land/],
  ['components/delivery/skills/hb-delivery/coordinator-playbook.md', 'scan/backlog-texts', ['**baseline:**', '**baseline**'],
    'the docs define the fields|the guide and the hb-delivery backlog section define each field', /hb-delivery defines baseline with an example/],
];

let readersFixture;
for (const [input, reader, edit, pattern, diagnostic] of missedReaders) {
  test(`--changed reports the unchanged ${reader} reader failing on ${input} (DH-1070)`, () => {
    if (!readersFixture) {
      readersFixture = fixture({ [QUICK_ONLY]: true });
      copyRunnerImports(readersFixture);
      for (const file of ['src', 'bin', 'components', 'docs', 'package.json', 'README.md',
        ...['backlog-helpers', 'release-fixture', 'guide-text', 'path-tools', 'remove-folder', 'temp-root', 'test-root', 'run-suite', 'process-leaks', 'stand-in-binary',
          ...missedReaders.map(([, name]) => `${name}.test`)].map((name) => `test/${name}.mjs`)]) {
        fs.cpSync(path.join(repo, file), path.join(readersFixture, file), { recursive: true });
      }
      git(readersFixture, 'init', '-q');
      git(readersFixture, 'add', '-A');
      git(readersFixture, 'commit', '-qm', 'unchanged reader fixtures');
    }
    const dir = readersFixture;
    const base = git(dir, 'rev-parse', 'HEAD');
    const file = path.join(dir, input);
    const original = fs.readFileSync(file, 'utf8');
    const broken = Array.isArray(edit) ? original.replace(...edit) : original + edit;
    assert.notEqual(broken, original, input);
    fs.writeFileSync(file, broken);
    git(dir, 'commit', '-qm', `break ${input}`, '--', input);
    const results = path.join(dir, 'results.json');
    try {
      // Run the original assertion from each original reader, with a quick fixture as a passing control.
      const r = run(dir, { HB_CHANGED_BASE: base, HB_TEST_RESULTS: results,
        NODE_OPTIONS: `--test-name-pattern=${JSON.stringify(`^case$|${pattern}`)}` }, '--changed');
      const id = `test/${reader}.test.mjs`;
      const report = JSON.parse(fs.readFileSync(results, 'utf8'));
      assert.deepEqual(report.find((entry) => entry.id === id), { id, status: 'failed' }, r.out);
      assert.equal(r.status, 1, r.out);
      assert.match(r.out, diagnostic);
    } finally {
      fs.writeFileSync(file, original);
      git(dir, 'commit', '-qm', `restore ${input}`, '--', input);
    }
  });
}

test('--changed selects the exact union for adds, deletes and both sides of a rename (DH-1070)', () => {
  const readers = ['guide-text', 'guide-links', 'backlog-ready-rechecks', 'backlog-run', 'next-step', 'dh-965-personal-instructions',
    'dh-1029-security-md', 'hornbook-workflow-names'];
  const dir = fixture({ [QUICK_ONLY]: true, ...Object.fromEntries(readers.map((name) => [`test/${name}.test.mjs`, true])),
    // Four unrelated passing files keep the selected union (the quick tier plus the readers) under two thirds of the suite.
    ...Object.fromEntries([1, 2, 3, 4].map((n) => [`test/filler${n}.test.mjs`, true])),
    'test/unrelated.test.mjs': false, 'test/sub/.hidden.test.mjs': false });
  const write = (name, data) => {
    const file = path.join(dir, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, data);
  };
  const commit = (message) => {
    git(dir, 'add', '-A');
    git(dir, 'commit', '-qm', message);
    return git(dir, 'rev-parse', 'HEAD');
  };
  git(dir, 'init', '-q');
  write('docs/capabilities.md', 'A renamed input\n');
  write('components/backlog/task.mjs', '// A deleted input\n');
  const base = commit('base');
  write('docs/guide/maintainers.md', 'An earlier input edit\n');
  const pass = commit('earlier input');
  write('components/delivery/skills/hb-delivery/coordinator-playbook.md', 'An added input\n');
  git(dir, 'rm', '-q', 'components/backlog/task.mjs');
  git(dir, 'mv', 'docs/capabilities.md', 'SECURITY.md');
  write('test/hornbook-workflow-names.test.mjs', body(true) + '// Also changed\n');
  write('test/sub/.hidden.test.mjs', body(false) + '// Still hidden\n');
  write('fixtures/shop-api/other.test.mjs', body(false));
  write('unrelated.txt', 'An unmapped input\n');
  commit('add, delete and rename inputs');
  const check = (env, expected) => {
    fs.rmSync(path.join(dir, 'ran.txt'), { force: true });
    const r = run(dir, { HB_CHANGED_BASE: base, ...env }, '--changed');
    assert.equal(r.status, 0, r.out);
    assert.deepEqual(r.ran, [path.basename(QUICK_ONLY), ...expected.map((name) => `${name}.test.mjs`)].sort(), r.out);
  };
  check({}, readers);
  check({ HB_FULL_PASS_HEAD: pass }, readers.slice(1));
});

test('--changed selects each reviewed reader from its input alone (DH-1070)', () => {
  const cases = [
    ['components/workflows/hornbook-task/hornbook-task.yaml', 'check-tiers implement-complete run-suggestions ui-flow ui-flow-dense'],
    ['components/workflows/hornbook-groom/hornbook-groom.yaml', 'check-tiers groom-baseline groom-facts hb-archon ui-flow ui-flow-live'],
    ['components/policy/policy.md', 'dh-776-node-policy'],
    ...['bin/hb', 'bin/hb-main', 'bin/hb-project', 'bin/hb-gates', 'src/help-text', 'src/agent-session']
      .map(file => [`${file}.mjs`, `command-help dh-455-cli-identity hb-help-light${file.startsWith('bin/') ? ' store' : ''}`]),
    ['src/identity.mjs', 'hb-help-light'],
    ['src/dashboard-status.mjs', 'hb-help-light'],
    ['test/fixtures/hb-help-light.json', 'hb-help-light'],
    ['docs/guide/runs.md', 'step-cap'],
    ['AGENTS.md', 'groom-facts'],
    ['docs/coordinator-rules.md', 'dh-837-integration-main groom-split-state hb-coordinator'],
    ['docs/designs/DH-2-backlog.md', 'guide-links', 'delete'],
    ['docs/guide/draft.txt', 'guide-links'],
    // DH-2796: tests that left the quick list and start their program by path, or load it through a helper.
    ['components/backlog/task.mjs', 'backlog-manifest'],
    ['components/backlog/lib/groom.mjs', 'backlog-overlap'],
    ['components/workflows/.shared/gate.mjs', 'gate-leak-owner'],
    ['components/delivery/skills/hb-delivery/coordinator-playbook.md', 'outdated'],
    ['src/ui-workflows-failed.mjs', 'ui-run-header'],
    ['src/runs.mjs', 'runs-report'],
    ['src/build.mjs', 'dh-31-apply'],
    ['src/util.mjs', 'isolation npm-test-script'],
    ['test/run-suite.mjs', 'changed-tier-send-backs'],
    ['test/fixtures/first-look/agent.mjs', 'first-look'],
    ['test/test-seconds.json', 'changed-tier-budget'],
  ];
  const readers = new Set(cases.flatMap(([, names]) => names.split(' ')));
  const dir = fixture(Object.fromEntries([...readers].map((name) => [`test/${name}.test.mjs`, true])));
  const write = (file, text) => {
    const dest = path.join(dir, file);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, text);
  };
  git(dir, 'init', '-q');
  write('docs/designs/DH-2-backlog.md', 'Linked from the guide\n');
  git(dir, 'add', '-A');
  git(dir, 'commit', '-qm', 'base');
  const missing = [];
  for (const [file, names, action] of cases) {
    const base = git(dir, 'rev-parse', 'HEAD');
    if (action === 'delete') git(dir, 'rm', '-q', '--', file);
    else {
      write(file, 'Changed input\n');
      git(dir, 'add', '--', file);
    }
    git(dir, 'commit', '-qm', file);
    const selected = changedTests(base, dir);
    for (const name of names.split(' ')) {
      if (!selected.includes(`test/${name}.test.mjs`)) missing.push([file, name]);
    }
  }
  assert.deepEqual(missing, []);
});

// What a model step is told the gate runs after it: the check actually performed, its bases and quick-skip, and where the
// whole suite is still owed.
test('the refusal for a model step names the afterFix tier, its bases and where the whole suite is owed (DH-969, DH-1239)', () => {
  assert.match(REFUSAL, /afterFix tier \(npm run test:changed\) the quick tier \(unless its pass is proven on this tree\) plus changed test files, direct importers of changed source modules and affected text readers \(until such a check of the run has failed, only the closest of them and the cheapest others, and it names what it leaves to the landing\), using the run's last proven whole-suite head, else its last passing changed-tier head, else the newest merged integration commit, else the claim baseline, and the whole suite when the whole selection is more than two thirds of it, which landing runs again on the integrated result/);
  assert.doesNotMatch(REFUSAL, /runs the whole suite once after your step/);
});

test('--changed takes no other argument, like --quick (DH-931)', () => {
  assert.equal(argumentProblem(['--changed']), null);
  for (const args of [['--changed', 'test/a.test.mjs'], ['test/a.test.mjs', '--changed'], ['--changed', '--watch'], ['--changed', '--quick'], ['--quick', '--changed']]) {
    assert.match(argumentProblem(args), /^npm test did not run: --(changed runs the quick tier plus changed test files, direct importers of changed source modules and affected text readers|quick runs the quick tier) alone and takes no other argument\./, args.join(' '));
  }
});

test('HB_TEST_RESULTS: one {id, status} per test file, also with the file-times reporter on NODE_OPTIONS; none without it', () => {
  const dir = fixture({ 'test/a.test.mjs': true, 'test/sub/b.test.mjs': false });
  const results = path.join(dir, 'results.json');
  // DH-997: the durations file beside it; the fixture's tests are fast, so only its being a JSON array is checked, not its rows.
  const durations = path.join(dir, 'results-durations.json');
  const expected = [{ id: 'test/a.test.mjs', status: 'passed' }, { id: 'test/sub/b.test.mjs', status: 'failed' }];
  const sorted = () => JSON.parse(fs.readFileSync(results, 'utf8')).sort((x, y) => x.id.localeCompare(y.id));

  const plain = run(dir, { HB_TEST_RESULTS: results });
  assert.equal(plain.status, 1, plain.out);
  assert.deepEqual(sorted(), expected);
  assert.ok(Array.isArray(JSON.parse(fs.readFileSync(durations, 'utf8'))), 'the durations file is a JSON array beside the results');
  assert.match(plain.out, /✔ case/, 'the spec report is still printed');
  fs.rmSync(results);
  fs.rmSync(durations);

  const flags = `--test-reporter=spec --test-reporter-destination=stdout --test-reporter=${FILE_TIMES} --test-reporter-destination=stdout`;
  const timed = run(dir, { HB_TEST_RESULTS: results, NODE_OPTIONS: flags });
  assert.equal(timed.status, 1, timed.out);
  assert.deepEqual(sorted(), expected);
  assert.ok(Array.isArray(JSON.parse(fs.readFileSync(durations, 'utf8'))), 'and with the file-times reporter on NODE_OPTIONS');
  assert.match(timed.out, /# hb-test-file \d+ test\/a\.test\.mjs/);
  assert.equal(timed.out.match(/✔ case/g).length, 2, 'the spec report is printed once per file, not twice');
  fs.rmSync(results);
  fs.rmSync(durations);

  // A nested run inside a test must not write the results file: the variable is not passed on to the test files.
  assert.deepEqual(fs.readFileSync(path.join(dir, 'seen.txt'), 'utf8').trim().split('\n'), Array(4).fill('undefined'));

  // Without HB_TEST_RESULTS a named run writes no durations file, and a whole-suite run writes one under the test root (DH-997).
  const folder = path.join(dir, 'root', 'test-durations');
  const named = run(dir, {}, 'test/a.test.mjs');
  assert.equal(named.status, 0, named.out);
  assert.equal(fs.existsSync(folder), false);
  const none = run(dir, {});
  assert.equal(none.status, 1, none.out);
  assert.equal(fs.existsSync(results), false);
  assert.equal(fs.existsSync(durations), false);
  const [written, ...more] = fs.readdirSync(folder);
  assert.deepEqual(more, [], 'one file for one run');
  assert.match(written, /^\d{8}T\d{9}Z-\d+\.json$/);
  assert.ok(Array.isArray(JSON.parse(fs.readFileSync(path.join(folder, written), 'utf8'))));
});

test('a copy of the runner without the reporter file runs without results and does not fail', () => {
  const dir = fixture({ 'test/a.test.mjs': true });
  copyRunnerImports(dir);
  for (const f of ['run-suite', 'test-root', 'process-leaks']) fs.copyFileSync(path.join(here, `${f}.mjs`), path.join(dir, 'test', `${f}.mjs`));
  const results = path.join(dir, 'results.json');
  const r = spawnSync(process.execPath, [path.join(dir, 'test/run-suite.mjs')], { cwd: dir, encoding: 'utf8', windowsHide: true,
    env: { ...process.env, HB_TEST_TMP: path.join(dir, 'root'), HB_TEST_RESULTS: results, NODE_TEST_CONTEXT: undefined, NODE_OPTIONS: undefined } });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.doesNotMatch(r.stdout + r.stderr, /ERR_MODULE_NOT_FOUND/);
  assert.match(r.stdout, /# pass 2|ℹ pass 2/);
  assert.equal(fs.existsSync(results), false);
});

// DH-997: the results reporter is there and the durations reporter is not, so the results are written and no durations file is.
test('a copy of the runner without the durations reporter file runs and writes its results, and no durations file', () => {
  const dir = fixture({ 'test/a.test.mjs': true });
  copyRunnerImports(dir);
  for (const f of ['run-suite', 'test-root', 'process-leaks', 'test-results-reporter']) fs.copyFileSync(path.join(here, `${f}.mjs`), path.join(dir, 'test', `${f}.mjs`));
  const results = path.join(dir, 'results.json');
  const copy = (HB_TEST_RESULTS) => spawnSync(process.execPath, [path.join(dir, 'test/run-suite.mjs')], { cwd: dir, encoding: 'utf8', windowsHide: true,
    env: { ...process.env, HB_TEST_TMP: path.join(dir, 'root'), HB_TEST_RESULTS, NODE_TEST_CONTEXT: undefined, NODE_OPTIONS: undefined } });
  const withResults = copy(results);
  assert.equal(withResults.status, 0, withResults.stdout + withResults.stderr);
  assert.doesNotMatch(withResults.stdout + withResults.stderr, /ERR_MODULE_NOT_FOUND/);
  assert.deepEqual(JSON.parse(fs.readFileSync(results, 'utf8')), [{ id: 'test/a.test.mjs', status: 'passed' }]);
  assert.deepEqual(fs.readdirSync(dir).filter((n) => n.endsWith('-durations.json')), []);
  // A whole-suite run without HB_TEST_RESULTS has only the durations destination, which it must not make a folder for.
  const without = copy(undefined);
  assert.equal(without.status, 0, without.stdout + without.stderr);
  assert.match(without.stdout, /# pass 2|ℹ pass 2/);
  assert.equal(fs.existsSync(path.join(dir, 'root', 'test-durations')), false);
});
