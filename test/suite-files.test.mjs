// DH-364: npm test -- <files> runs only the files it names, and the whole suite and its parts run every file once.
// Each case runs the wrapper in a folder of its own, never on this repository's tests.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import nodeTest from 'node:test';
import { fileURLToPath } from 'node:url';
import { ciJobs } from './ci-jobs.mjs';
import { argumentProblem, suiteArgs } from './run-suite.mjs';
import { TEST_TMP } from './temp-root.mjs';

// This file tests Node's own test runner (node --test), whose output Bun's test runner does not give: under Bun the file
// is one skipped case naming that reason, and its cases do not register (DH-1910).
const UNDER_BUN = process.versions.bun ? "under Bun: this file tests Node's test runner (node --test), which Bun's runner does not replace" : '';
if (UNDER_BUN) nodeTest(UNDER_BUN, { skip: UNDER_BUN }, () => {});
const test = UNDER_BUN ? () => {} : nodeTest;

test('a file literally named like an extended glob is refused as a pattern, also when it exists', () => {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'extglob-'));
  const file = path.join(dir, '!(none).test.mjs');
  fs.writeFileSync(file, '');
  assert.match(argumentProblem([file]) ?? '', /not a pattern, a folder or another file\. A path holding .* is taken for a pattern: name the file by a path without them, relative to the repository\./);
  // The same characters in a folder part: refused too, with the same reason.
  const nested = path.join(dir, 'Program Files (x86)', 'a.test.mjs');
  fs.mkdirSync(path.dirname(nested));
  fs.writeFileSync(nested, '');
  assert.match(argumentProblem([nested]) ?? '', /"Program Files \(x86\)", is taken for a pattern/);
});

const WRAPPER = path.join(path.dirname(fileURLToPath(import.meta.url)), 'run-suite.mjs');
const body = (ok) => `import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport fs from 'node:fs';\n\ntest('case', () => { fs.appendFileSync('ran.txt', process.argv[1].split(/[\\\\/]/).pop() + '\\n'); assert.equal(1, ${ok ? 1 : 2}); });\n`;

// A working folder with the given files under it, each a test that records its own name in ran.txt and passes or fails.
function fixture(files) {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'files-'));
  for (const [name, ok] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), body(ok));
  }
  return dir;
}

// Runs the wrapper with a test root of its own and no inherited test context (docs/testing.md, Nested test runs).
function run(dir, ...args) {
  const env = { ...process.env, HB_TEST_TMP: path.join(dir, 'root') };
  delete env.NODE_TEST_CONTEXT;
  delete env.NODE_OPTIONS;
  delete env.HB_TEST_RESULTS;
  const r = spawnSync(process.execPath, [WRAPPER, ...args], { cwd: dir, encoding: 'utf8', env, windowsHide: true });
  let ran = [];
  try { ran = fs.readFileSync(path.join(dir, 'ran.txt'), 'utf8').trim().split('\n').sort(); } catch {}
  return { status: r.status, out: r.stdout + r.stderr, ran };
}

test('suiteArgs: named files take the place of the pattern', () => {
  assert.deepEqual(suiteArgs({ cores: 20, limit: 4, files: ['test/a.test.mjs', 'test/b.test.mjs'] }), ['--test', '--test-timeout=1800000', '--test-concurrency=5', 'test/a.test.mjs', 'test/b.test.mjs']);
});

test('a run that names a file runs only that file; with no name it runs each file once', () => {
  // windows-hidden once ran before the other files and stopped the suite when it failed (DH-2838).
  const dir = fixture({ 'test/a.test.mjs': true, 'test/b.test.mjs': true, 'test/windows-hidden.test.mjs': false });
  const one = run(dir, 'test/a.test.mjs');
  assert.equal(one.status, 0, one.out);
  assert.deepEqual(one.ran, ['a.test.mjs']);
  fs.rmSync(path.join(dir, 'ran.txt'));
  const all = run(dir);
  assert.equal(all.status, 1, all.out);
  assert.deepEqual(all.ran, ['a.test.mjs', 'b.test.mjs', 'windows-hidden.test.mjs']);
});

test('a named run is existing test files only: a pattern, a folder, another file, a missing file and an option are each refused', () => {
  // [a].test.mjs exists under that very name, so only the rule against pattern characters refuses it.
  const dir = fixture({ 'test/a.test.mjs': true, 'test/helper.mjs': true, 'test/[a].test.mjs': true });
  const at = (name) => path.join(dir, name);
  assert.equal(argumentProblem([]), null);
  assert.equal(argumentProblem([at('test/a.test.mjs')]), null);
  const refused = [[at('test/**/*.test.mjs')], [at('test/[a].test.mjs')], [at('test')], ['.'], [at('test/helper.mjs')], [at('test/typo.test.mjs')], ['']];
  for (const args of refused) {
    const problem = argumentProblem([at('test/a.test.mjs'), ...args]);
    assert.ok(problem?.startsWith(`npm test did not run: ${args[0]}: each argument must be an existing file whose name ends in .test.mjs`), `${args[0]}: ${problem}`);
    assert.ok(problem.endsWith('npm test -- test/<file>.test.mjs'));
  }
  // An option is refused whole, so its value is never taken for a file.
  for (const args of [['--test-only'], ['--test-name-pattern', 'foo'], [at('test/a.test.mjs'), '--watch']]) {
    assert.match(argumentProblem(args), /^npm test takes test files only: --[a-z-]+ is an option.* npm test -- test\/<file>\.test\.mjs$/);
  }
});

test('a refused argument stops the run with exit 2 and the reason, and no test runs', () => {
  const dir = fixture({ 'test/a.test.mjs': true });
  for (const [args, reason] of [[['test/a.test.mjs', 'test/typo.test.mjs'], /npm test did not run: test\/typo\.test\.mjs: /], [['test'], /npm test did not run: test: /], [['--test-name-pattern', 'foo'], /npm test takes test files only: --test-name-pattern /]]) {
    const r = run(dir, ...args);
    assert.equal(r.status, 2, r.out);
    assert.match(r.out, reason);
    assert.deepEqual(r.ran, []);
  }
});

test('--quick runs the quick tier alone: with a file or another option it is refused and no test runs (DH-824)', () => {
  const dir = fixture({ 'test/a.test.mjs': true });
  for (const args of [['--quick', 'test/a.test.mjs'], ['test/a.test.mjs', '--quick'], ['--quick', '--watch']]) {
    assert.match(argumentProblem(args), /^npm test did not run: --quick runs the quick tier alone and takes no other argument\./);
    const r = run(dir, ...args);
    assert.equal(r.status, 2, r.out);
    assert.deepEqual(r.ran, []);
  }
  assert.equal(argumentProblem(['--quick']), null);
});

test('the parts of a suite run every test file once between them, and a part that does not exist is refused', () => {
  const names = ['a', 'b', 'c', 'd', 'e', 'workflows-doc'].map((n) => `${n}.test.mjs`);
  const dir = fixture(Object.fromEntries(names.map((n) => [`test/${n}`, true])));
  const ran = [];
  for (const part of ['1/3', '2/3', '3/3']) {
    const r = run(dir, `--part=${part}`);
    assert.equal(r.status, 0, r.out);
    assert.ok(r.ran.length > 0, `part ${part} ran no file`);
    ran.push(...r.ran);
    fs.rmSync(path.join(dir, 'ran.txt'));
  }
  assert.deepEqual(ran.sort(), names);
  for (const args of [['--part=0/3'], ['--part=4/3'], ['--part=1'], ['--part=1/3', 'test/a.test.mjs']]) {
    const r = run(dir, ...args);
    assert.equal(r.status, 2, r.out);
    assert.match(r.out, /npm test did not run: --part=<i>\/<n> /);
    assert.deepEqual(r.ran, []);
  }
  for (const args of [['--part'], ['--part', '1/3'], ['--part=01/3'], ['--part=1/3', '--part=2/3'], ['--quick', '--part=1/3']]) assert.ok(argumentProblem(args), args.join(' '));
});

test('the parts that ci.yml gives each system run every test file exactly once there', () => {
  const list = ciJobs()?.full ?? assert.fail('ci.yml has no list of jobs per system');
  // More files than any system has parts, so no part is empty.
  const names = Array.from({ length: 13 }, (_, i) => `f${String(i).padStart(2, '0')}.test.mjs`);
  const dir = fixture(Object.fromEntries(names.map((n) => [`test/${n}`, true])));
  const ranBy = new Map();
  for (const part of new Set(list.map((job) => job.part))) {
    const r = run(dir, `--part=${part}`);
    assert.equal(r.status, 0, r.out);
    ranBy.set(part, r.ran);
    fs.rmSync(path.join(dir, 'ran.txt'));
  }
  for (const os of ['windows-latest', 'macos-latest', 'ubuntu-latest']) {
    assert.deepEqual(list.filter((job) => job.os === os).flatMap((job) => ranBy.get(job.part)).sort(), names, os);
  }
});
