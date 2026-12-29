// DH-364: npm test -- <files> runs only the files it names, and the whole suite and its parts run every file once.
// Each case runs the wrapper in a folder of its own, never on this repository's tests.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import nodeTest from 'node:test';
import { fileURLToPath } from 'node:url';
import { ciJobs } from './ci-jobs.mjs';
import { argumentProblem, busyShare, filePatterns, partFiles, suiteArgs } from './run-suite.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { readSeconds } from './test-seconds.mjs';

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

test('the real test files are dealt by their times: each into exactly one of 12, five or three parts, and no part gets much more than another (DH-3090)', () => {
  const cwd = path.join(import.meta.dirname, '..');
  // What node --test finds with the pattern of the whole suite, so a file the runner's own list misses shows here.
  const found = (patterns) => fs.globSync(patterns, { cwd }).map((f) => f.replaceAll('\\', '/')).sort();
  const real = found('test/**/*.test.mjs');
  const table = readSeconds(cwd);
  const deal = (files, seconds, n) => Array.from({ length: n }, (_, i) => partFiles(files, seconds, `${i + 1}/${n}`));
  for (const n of [12, 5, 3]) {
    const parts = deal(real, table, n);
    const loads = parts.map((files) => files.reduce((sum, f) => sum + (table[f] ?? 1), 0));
    const mean = loads.reduce((a, b) => a + b) / n;
    assert.ok(Math.max(...loads) <= mean * 1.1, `${n} parts: ${loads.map(Math.round).join(', ')} s`);
    const added = [...real, 'test/brand-new.test.mjs'].sort();
    for (const [what, files, seconds] of [['the table', real, table], ['an empty table', real, {}], ['no readable table', real, null],
      ['a line for a file that is gone', real, { ...table, 'test/gone.test.mjs': 500 }], ['a new file without a time', added, table]]) {
      assert.deepEqual(deal(files, seconds, n).flat().sort(), files, `${what}, ${n} parts`);
    }
    // Every computer lists its folder itself, in whatever order its disk gives.
    assert.deepEqual(deal(real.toReversed(), table, n), parts);
  }
  // What Node is given finds exactly the files of the part. Windows takes 32,767 characters, and the other arguments need some.
  for (const n of [12, 5, 3, 2]) for (const files of deal(real, table, n)) {
    const patterns = filePatterns(files);
    assert.deepEqual(found(patterns), files.toSorted());
    assert.ok(patterns.join(' ').length < 28000, `${n} parts: ${patterns.join(' ').length} characters`);
  }
});

test('busyShare: the part of the processor time between two readings that was not idle; unknown without a reading (DH-3090)', () => {
  const cpu = (user, sys, idle) => ({ times: { user, nice: 0, sys, idle, irq: 0 } });
  assert.equal(busyShare([cpu(100, 100, 100), cpu(0, 0, 0)], [cpu(152, 120, 128), cpu(0, 0, 100)]), 0.36);
  assert.equal(busyShare([], []), null);
});

test('the parts of a suite run every test file once between them, and a part that does not exist or holds no file is refused', () => {
  const names = ['a', 'b', 'c', 'd', 'e', 'workflows-doc'].map((n) => `${n}.test.mjs`);
  const dir = fixture(Object.fromEntries(names.map((n) => [`test/${n}`, true])));
  // Dealt by the times of the project's own table; a file without one counts as a second.
  fs.writeFileSync(path.join(dir, 'test/test-seconds.json'), JSON.stringify({ 'test/e.test.mjs': 100, 'test/c.test.mjs': 50, 'test/a.test.mjs': 10 }));
  for (const [part, ran] of [['1/3', ['e.test.mjs']], ['2/3', ['c.test.mjs']], ['3/3', ['a.test.mjs', 'b.test.mjs', 'd.test.mjs', 'workflows-doc.test.mjs']], ['1/1', names]]) {
    const r = run(dir, `--part=${part}`);
    assert.equal(r.status, 0, r.out);
    assert.deepEqual(r.ran, ran, `part ${part}`);
    assert.match(r.out, /^# hb-test-cpu \{"busy":(?:0|1|0\.\d+)\}\r?$/m);
    fs.rmSync(path.join(dir, 'ran.txt'));
  }
  const empty = run(dir, '--part=7/7');
  assert.equal(empty.status, 2, empty.out);
  assert.match(empty.out, /npm test did not run: no test file is left for part 7\/7/);
  assert.deepEqual(empty.ran, []);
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
