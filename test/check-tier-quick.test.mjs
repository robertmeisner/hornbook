// DH-824: the quick check tier (QUICK, npm run test:quick), the HB_TEST_RESULTS list and the checkTiers of harness.json.
// The runner cases run the wrapper in a folder of their own, never on this repository's tests.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { loadManifest, validate } from '../src/manifest.mjs';
import { QUICK, SCANS, resultsReporters } from './run-suite.mjs';
import { TEST_TMP } from './temp-root.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.dirname(here);
const WRAPPER = path.join(here, 'run-suite.mjs');
const FILE_TIMES = pathToFileURL(path.join(repo, 'components/workflows/.shared/file-times.mjs')).href;
const read = (f) => JSON.parse(fs.readFileSync(path.join(repo, f), 'utf8'));

test('QUICK holds the scans and only existing, distinct test files', () => {
  for (const scan of SCANS) assert.ok(QUICK.includes(scan), scan);
  assert.equal(new Set(QUICK).size, QUICK.length);
  for (const f of QUICK) assert.ok(/^test\/[^/]+\.test\.mjs$/.test(f) && fs.statSync(path.join(repo, f), { throwIfNoEntry: false })?.isFile(), `${f} is not an existing test file`);
});

test('harness.json sets the check tiers, package.json the quick script, and validate accepts them', () => {
  const m = read('harness.json');
  assert.deepEqual(m.checkTiers, { quick: { test: 'npm run test:quick' }, full: { test: 'npm test' }, singleTest: ['npm', 'test', '--', '{test}'] });
  // The file extends hb:default, so validate sees the resolved manifest, as a build does.
  assert.doesNotThrow(() => validate(loadManifest(repo, { offline: true })));
  assert.equal(read('package.json').scripts['test:quick'], 'node test/run-suite.mjs --quick');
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

test('HB_TEST_RESULTS: one {id, status} per test file, also with the file-times reporter on NODE_OPTIONS; none without it', () => {
  const dir = fixture({ 'test/a.test.mjs': true, 'test/sub/b.test.mjs': false });
  const results = path.join(dir, 'results.json');
  const expected = [{ id: 'test/a.test.mjs', status: 'passed' }, { id: 'test/sub/b.test.mjs', status: 'failed' }];
  const sorted = () => JSON.parse(fs.readFileSync(results, 'utf8')).sort((x, y) => x.id.localeCompare(y.id));

  const plain = run(dir, { HB_TEST_RESULTS: results });
  assert.equal(plain.status, 1, plain.out);
  assert.deepEqual(sorted(), expected);
  assert.match(plain.out, /✔ case/, 'the spec report is still printed');
  fs.rmSync(results);

  const flags = `--test-reporter=spec --test-reporter-destination=stdout --test-reporter=${FILE_TIMES} --test-reporter-destination=stdout`;
  const timed = run(dir, { HB_TEST_RESULTS: results, NODE_OPTIONS: flags });
  assert.equal(timed.status, 1, timed.out);
  assert.deepEqual(sorted(), expected);
  assert.match(timed.out, /# hb-test-file \d+ test\/a\.test\.mjs/);
  assert.equal(timed.out.match(/✔ case/g).length, 2, 'the spec report is printed once per file, not twice');
  fs.rmSync(results);

  // A nested run inside a test must not write the results file: the variable is not passed on to the test files.
  assert.deepEqual(fs.readFileSync(path.join(dir, 'seen.txt'), 'utf8').trim().split('\n'), Array(4).fill('undefined'));

  const none = run(dir, {});
  assert.equal(none.status, 1, none.out);
  assert.equal(fs.existsSync(results), false);
});

test('a copy of the runner without the reporter file runs without results and does not fail', () => {
  const dir = fixture({ 'test/a.test.mjs': true });
  fs.mkdirSync(path.join(dir, 'src'));
  fs.copyFileSync(path.join(repo, 'src/util.mjs'), path.join(dir, 'src/util.mjs'));
  const lib = path.join(dir, 'components/backlog/lib');
  fs.mkdirSync(lib, { recursive: true });
  fs.copyFileSync(path.join(repo, 'components/backlog/lib/process-tree.mjs'), path.join(lib, 'process-tree.mjs'));
  for (const f of ['run-suite', 'test-root', 'process-leaks']) fs.copyFileSync(path.join(here, `${f}.mjs`), path.join(dir, 'test', `${f}.mjs`));
  const results = path.join(dir, 'results.json');
  const r = spawnSync(process.execPath, [path.join(dir, 'test/run-suite.mjs')], { cwd: dir, encoding: 'utf8', windowsHide: true,
    env: { ...process.env, HB_TEST_TMP: path.join(dir, 'root'), HB_TEST_RESULTS: results, NODE_TEST_CONTEXT: undefined, NODE_OPTIONS: undefined } });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.doesNotMatch(r.stdout + r.stderr, /ERR_MODULE_NOT_FOUND/);
  assert.match(r.stdout, /# pass 2|ℹ pass 2/);
  assert.equal(fs.existsSync(results), false);
});

test('a whole-suite failing quick scan stops before other tests and leaves results unavailable', () => {
  const dir = fixture({ [SCANS[0]]: false, 'test/not-scan.test.mjs': true });
  const results = path.join(dir, 'results.json');
  const r = run(dir, { HB_TEST_RESULTS: results });
  assert.equal(r.status, 1, r.out);
  assert.match(r.out, /npm test stopped: a quick scan of the source failed/);
  assert.deepEqual(r.ran, [path.basename(SCANS[0])], 'the remaining suite did not run');
  assert.equal(fs.existsSync(results), false, 'an early scan has no per-file baseline evidence');
});
