// DH-2328: once a UTC day one landing check records how much of each hb module the tests ran, and hb brief shows it.
// The day marker uses an injected clock, the runner's choice is the pure coverageRun, the reporter gets a recorded
// test:coverage event, and the brief reads a saved summary in a disposable project: no test starts a whole suite.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { TEST_TMP } from './temp-root.mjs';
import { makeProject } from './backlog-helpers.mjs';
import { diskRoot } from './test-root.mjs';
import * as suite from './run-suite.mjs';
import testCoverage from './test-coverage-reporter.mjs';
import { coverageEnv } from '../src/test-coverage.mjs';
import { brief, briefText } from '../src/brief.mjs';
import { statePath } from '../src/names.mjs';
import { laneCheck, lanePrep } from '../src/lane.mjs';
import { fixture } from './lane-fixture.mjs';

process.env.HB_FETCH_WINDOW = '0';
const archon = { runs: () => ({ runs: [] }), get: () => ({}) };

test('only the first call of a UTC day asks for coverage, and the next day asks again', () => {
  const project = fs.mkdtempSync(path.join(TEST_TMP, 'cov-day-'));
  const latest = path.join(statePath(project, 'integration', 'coverage'), 'latest.json');
  const day = Date.parse('2026-12-17T00:00:01Z');
  assert.deepEqual(coverageEnv(project, { now: day }), { HB_TEST_COVERAGE: latest });
  assert.deepEqual(coverageEnv(project, { now: day + 20 * 3600e3 }), {});
  assert.deepEqual(coverageEnv(project, { now: Date.parse('2026-12-18T00:00:00Z') }), { HB_TEST_COVERAGE: latest });
  // The earlier day's marker is gone, so the folder holds one marker.
  assert.deepEqual(fs.readdirSync(path.dirname(latest)), ['started-2026-12-18']);
});

test('the runner collects coverage only for a whole-suite run that asks for it, on the disk root', () => {
  const home = path.join(TEST_TMP, 'home');
  const env = { HB_TEST_COVERAGE: path.join(TEST_TMP, 'cov', 'latest.json') };
  const run = suite.coverageRun({ env, files: [], home });
  const reporter = pathToFileURL(path.join(import.meta.dirname, 'test-coverage-reporter.mjs')).href;
  assert.deepEqual(run.args, ['--experimental-test-coverage', '--test-coverage-include=src/**', '--test-coverage-include=components/**',
    `--test-reporter=${reporter}`, `--test-reporter-destination=${env.HB_TEST_COVERAGE}.pending`]);
  assert.equal(run.pending, `${env.HB_TEST_COVERAGE}.pending`);
  assert.equal(run.root, diskRoot(home));
  assert.equal(suite.coverageRun({ env, files: ['test/a.test.mjs'], home }), null);
  assert.equal(suite.coverageRun({ env: {}, files: [], home }), null);
});

// A test:coverage event as Node 24 sends it (recorded from a real run; the per-line arrays are trimmed, the reporter reads only counts).
const file = (rel, lines, coveredLines, branches, coveredBranches) => ({
  path: path.join('/w', rel), totalLineCount: lines, totalBranchCount: branches, totalFunctionCount: 1,
  coveredLineCount: coveredLines, coveredBranchCount: coveredBranches, coveredFunctionCount: 1,
  coveredLinePercent: (100 * coveredLines) / lines, coveredBranchPercent: (100 * coveredBranches) / branches, coveredFunctionPercent: 100,
  functions: [], branches: [], lines: [],
});
const EVENT = {
  type: 'test:coverage',
  data: {
    nesting: 0,
    summary: {
      workingDirectory: '/w',
      files: [file('src/a.mjs', 100, 90, 10, 9), file('src/b.mjs', 50, 10, 4, 1), file('components/c/lib/c.mjs', 40, 20, 8, 2)],
      totals: { totalLineCount: 190, totalBranchCount: 22, totalFunctionCount: 3, coveredLineCount: 120, coveredBranchCount: 12, coveredFunctionCount: 3, coveredLinePercent: 63.2, coveredBranchPercent: 54.5, coveredFunctionPercent: 100 },
    },
  },
};

test('a coverage result becomes a summary, least covered module first', async () => {
  const out = [];
  const events = [{ type: 'test:pass', data: { name: 'x', nesting: 0 } }, EVENT];
  for await (const chunk of testCoverage((async function* () { yield* events; })())) out.push(chunk);
  assert.equal(out.length, 1);
  const summary = JSON.parse(out[0]);
  assert.ok(!Number.isNaN(Date.parse(summary.at)), summary.at);
  assert.deepEqual(summary.totals, { lines: 190, coveredLines: 120, branches: 22, coveredBranches: 12 });
  assert.deepEqual(summary.files, [
    { path: 'src/b.mjs', lines: 50, coveredLines: 10, branches: 4, coveredBranches: 1 },
    { path: 'components/c/lib/c.mjs', lines: 40, coveredLines: 20, branches: 8, coveredBranches: 2 },
    { path: 'src/a.mjs', lines: 100, coveredLines: 90, branches: 10, coveredBranches: 9 },
  ]);
});

test('hb brief shows a test coverage section only when a summary is saved', () => {
  const { project } = makeProject();
  const without = brief(project, { fetch: false, archon });
  assert.equal(without.coverage, undefined);
  assert.doesNotMatch(briefText(without), /^test coverage$/m);
  const latest = statePath(project, 'integration', 'coverage', 'latest.json');
  fs.mkdirSync(path.dirname(latest), { recursive: true });
  const files = Array.from({ length: 7 }, (_, i) => ({ path: `src/m${i}.mjs`, lines: 10, coveredLines: i, branches: 4, coveredBranches: 1 }));
  fs.writeFileSync(latest, JSON.stringify({ at: '2026-12-17T03:04:05.000Z', totals: { lines: 1000, coveredLines: 712, branches: 400, coveredBranches: 256 }, files }));
  const result = brief(project, { fetch: false, archon });
  assert.equal(result.coverage.modules, 7);
  const text = briefText(result);
  const at = text.split('\n').indexOf('test coverage');
  assert.ok(at >= 0, text);
  assert.deepEqual(text.split('\n').slice(at + 1, at + 8), [
    '  2026-12-17: lines 71.2%, branches 64.0% of 7 modules',
    '  least covered: src/m0.mjs lines 0.0%, branches 25.0%',
    '  least covered: src/m1.mjs lines 10.0%, branches 25.0%',
    '  least covered: src/m2.mjs lines 20.0%, branches 25.0%',
    '  least covered: src/m3.mjs lines 30.0%, branches 25.0%',
    '  least covered: src/m4.mjs lines 40.0%, branches 25.0%',
    `  summary: ${path.relative(project, latest)}`,
  ]);
});

// The owner's rejection of 2026-12-18: the day's request went to a command that wrote no summary, the marker stayed and no
// later landing check that day asked again. A landing check whose afterFix command never collected (a run of named changed
// files) gives the day back; one whose coverage run collected keeps it spent, whether it passed or failed. Fixture evidence:
// the afterFix command is a script that runs the runner's own coverageRun, coverageStart and coverageSettle, so it leaves
// what test/run-suite.mjs leaves, with the reporter's summary written by hand and no suite started.
const runner = pathToFileURL(path.join(import.meta.dirname, 'run-suite.mjs')).href;
test('a landing check whose afterFix command never collected gives the day back; a collecting run keeps it, passed or failed', () => {
  process.env.HB_HEAVY_CHECKS = '0';
  for (const mode of ['named', 'failed', 'passed']) {
    const p = fixture();
    const rel = path.join(p.project, '.harness/releases/test');
    fs.writeFileSync(path.join(rel, 'afterfix.mjs'), `import fs from 'node:fs';
import { coverageRun, coverageSettle, coverageStart } from ${JSON.stringify(runner)};
fs.appendFileSync(${JSON.stringify(path.join(p.root, 'asked.log'))}, (process.env.HB_TEST_COVERAGE || '-') + '\\n');
const coverage = coverageRun({ env: process.env, files: ${JSON.stringify(mode === 'named' ? ['test/a.test.mjs'] : [])}, home: ${JSON.stringify(p.root)} });
if (coverage) {
  coverageStart(coverage);
  ${mode === 'passed' ? "fs.writeFileSync(coverage.pending, JSON.stringify({ at: 'x', totals: {}, files: [] }));" : ''}
  coverageSettle(coverage, process.env.HB_TEST_COVERAGE, ${mode !== 'failed'});
}
process.exit(${mode === 'failed' ? 1 : 0});
`);
    const shared = path.join(rel, 'archon/hornbook/.shared');
    const full = JSON.parse(fs.readFileSync(path.join(shared, 'checks.json'), 'utf8'));
    const node = `"${process.execPath.replaceAll('\\', '/')}" "${path.join(rel, 'afterfix.mjs').replaceAll('\\', '/')}"`;
    fs.writeFileSync(path.join(shared, 'check-tiers.json'), JSON.stringify({ full, afterFix: { test: node } }));
    const prep = lanePrep(p.project, ['DH-1', 'DH-2']);
    assert.equal(prep.ok, true, prep.lines.join('\n'));
    const checked = laneCheck(p.project);
    assert.equal(checked.ok, mode !== 'failed', checked.lines.join('\n'));
    const latest = path.resolve(statePath(p.project, 'integration', 'coverage', 'latest.json'));
    // The afterFix command was the one asked, and only a passed collecting run published a summary.
    assert.deepEqual(fs.readFileSync(path.join(p.root, 'asked.log'), 'utf8').trim().split('\n'), [latest], mode);
    assert.equal(fs.existsSync(latest), mode === 'passed', mode);
    assert.deepEqual(coverageEnv(p.project), mode === 'named' ? { HB_TEST_COVERAGE: latest } : {}, mode);
  }
});

// The owner's rejection of 2026-12-19, cause 1: the first landing check of the day collected, but Node reported "Could not
// report code coverage. Error: EACCES" and the reporter got no test:coverage event. test/dh-249-delegation.test.mjs starts a
// process with a scrubbed environment and umask 0o777; Node copies NODE_V8_COVERAGE into every child anyway, so that process
// wrote a raw coverage file of mode 000 into the run's node-coverage-* folder. The runner keeps such files readable.
test('a raw coverage file a process with a narrowed umask writes is made readable for the report', { skip: process.platform === 'win32' }, async () => {
  const tmp = fs.mkdtempSync(path.join(TEST_TMP, 'iso-tmp-'));
  let fixed;
  const made = new Promise((resolve) => { fixed = resolve; });
  const stop = suite.keepCoverageReadable?.(tmp, fixed) ?? (() => {});
  try {
    // As Node's test runner does after the watch starts: its coverage folder under TMPDIR, then a child writing into it.
    const dir = fs.mkdtempSync(path.join(tmp, 'node-coverage-'));
    const r = spawnSync(process.execPath, ['-e', 'process.umask(0o777)'], { env: { PATH: process.env.PATH, NODE_V8_COVERAGE: dir }, encoding: 'utf8', windowsHide: true });
    assert.equal(r.status, 0, r.stderr);
    const written = fs.readdirSync(dir);
    assert.equal(written.length, 1, written.join());
    let timer;
    const file = await Promise.race([made, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`no readable fix of ${written[0]} within 30 s`)), 30000); })]);
    clearTimeout(timer);
    assert.equal(file, path.join(dir, written[0]));
    assert.ok(JSON.parse(fs.readFileSync(file, 'utf8')).result);
  } finally { stop(); }
});

// Cause 2: that run's suite exited 1 for two files that then passed alone, so the lane check passed but the runner kept its
// summary pending. A check the lane's reruns turn into a pass publishes the pending summary of its coverage run.
test('a coverage run whose failed files pass alone publishes its summary when the lane check passes', () => {
  process.env.HB_HEAVY_CHECKS = '0';
  const p = fixture();
  const rel = path.join(p.project, '.harness/releases/test');
  fs.writeFileSync(path.join(rel, 'afterfix.mjs'), `import fs from 'node:fs';
import { coverageRun, coverageSettle, coverageStart } from ${JSON.stringify(runner)};
const coverage = coverageRun({ env: process.env, files: [], home: ${JSON.stringify(p.root)} });
coverageStart(coverage);
fs.writeFileSync(coverage.pending, JSON.stringify({ at: 'x', totals: {}, files: [] }));
coverageSettle(coverage, process.env.HB_TEST_COVERAGE, false);
fs.writeFileSync(process.env.HB_TEST_RESULTS, JSON.stringify([{ id: 'test/busy.test.mjs', status: 'failed' }]));
process.exit(1);
`);
  fs.writeFileSync(path.join(rel, 'alone.cjs'), `require('fs').writeFileSync(process.env.HB_TEST_RESULTS, JSON.stringify([{ id: process.argv[2], status: 'passed' }]));\n`);
  const shared = path.join(rel, 'archon/hornbook/.shared');
  const full = JSON.parse(fs.readFileSync(path.join(shared, 'checks.json'), 'utf8'));
  const node = `"${process.execPath.replaceAll('\\', '/')}" "${path.join(rel, 'afterfix.mjs').replaceAll('\\', '/')}"`;
  fs.writeFileSync(path.join(shared, 'check-tiers.json'), JSON.stringify({ full, afterFix: { test: node }, singleTest: [process.execPath, path.join(rel, 'alone.cjs'), '{test}'] }));
  const proc = path.join(p.root, 'empty-proc');
  fs.mkdirSync(proc, { recursive: true });
  process.env.HB_TEST_PROC_ROOT = proc;
  const prep = lanePrep(p.project, ['DH-1', 'DH-2']);
  assert.equal(prep.ok, true, prep.lines.join('\n'));
  const checked = laneCheck(p.project);
  assert.equal(checked.ok, true, checked.lines.join('\n'));
  const latest = path.resolve(statePath(p.project, 'integration', 'coverage', 'latest.json'));
  assert.deepEqual(JSON.parse(fs.readFileSync(latest, 'utf8')), { at: 'x', totals: {}, files: [] });
  assert.equal(fs.existsSync(`${latest}.pending`), false);
  assert.deepEqual(coverageEnv(p.project), {});
});

test('an interrupted child coverage write preserves other modules and a real test failure', () => {
  const cwd = fs.mkdtempSync(path.join(TEST_TMP, 'coverage-'));
  fs.mkdirSync(path.join(cwd, 'src'));
  fs.writeFileSync(path.join(cwd, 'src/valid.mjs'), 'export const value = 1;');
  // DH-2328: a child whose umask leaves its raw coverage file readable by nobody, as test/dh-249-delegation.test.mjs starts. Windows has no such modes.
  fs.writeFileSync(path.join(cwd, 'src/unreadable.mjs'), 'process.umask(0o777);');
  fs.writeFileSync(path.join(cwd, 'probe.test.mjs'), `
    import test from 'node:test';
    import { spawnSync } from 'node:child_process';
    import assert from 'node:assert/strict';
    test('probe', () => {
      const valid = spawnSync(process.execPath, ['src/valid.mjs'], { windowsHide: true });
      assert.equal(valid.status, 0, String(valid.stderr));
      if (process.platform !== 'win32') {
        const unreadable = spawnSync(process.execPath, ['src/unreadable.mjs'], { env: { PATH: process.env.PATH }, windowsHide: true });
        assert.equal(unreadable.status, 0, String(unreadable.stderr));
      }
      const stopped = spawnSync(process.execPath, ['-e', \`
        const file = require('node:path').join(process.env.NODE_V8_COVERAGE, 'coverage-' + process.pid + '-1700000000000-0.json');
        require('node:fs').writeFileSync(file, '');
        process.kill(process.pid, 'SIGKILL');
      \`], { windowsHide: true });
      assert.notEqual(stopped.status, 0);
      assert.fail('intentional probe failure');
    });
  `);
  const env = { ...process.env, TMPDIR: cwd, HB_TEST_PROCESS_REGISTRY: cwd,
    NODE_OPTIONS: '--import=' + new URL('./process-leaks.mjs', import.meta.url).href,
    HB_TEST_COVERAGE: path.join(cwd, 'latest.json') };
  delete env.NODE_TEST_CONTEXT;
  const run = suite.coverageRun({ env, files: [], home: cwd });
  delete env.HB_TEST_COVERAGE;
  const result = spawnSync(process.execPath, ['--test', ...suite.resultsReporters(env, null, run.args), 'probe.test.mjs'],
    { cwd, env, windowsHide: true, encoding: 'utf8' });
  const log = result.stdout + result.stderr;
  assert.equal(result.status, 1, log);
  assert.match(log, /intentional probe failure/);
  const summary = fs.readFileSync(run.pending, 'utf8');
  assert.ok(summary, log);
  const measured = process.platform === 'win32' ? ['src/valid.mjs'] : ['src/unreadable.mjs', 'src/valid.mjs'];
  assert.deepEqual(JSON.parse(summary).files.map(f => f.path).sort(), measured, log);
});

test('a completed collection without a coverage event still spends the day', () => {
  const home = fs.mkdtempSync(path.join(TEST_TMP, 'coverage-empty-'));
  const env = { HB_TEST_COVERAGE: path.join(home, 'latest.json') };
  const run = suite.coverageRun({ env, files: [], home });
  suite.coverageStart(run);
  suite.coverageSettle(run, env.HB_TEST_COVERAGE, true);
  assert.equal(fs.existsSync(env.HB_TEST_COVERAGE), false);
  assert.equal(fs.existsSync(run.pending), true, 'the lane needs the pending marker');
});

test('the reporter counts overlapping and complementary line hits once per module', async () => {
  const instance = (hits, branches) => ({
    ...file('src/shared.mjs', 4, 2, 3, branches),
    lines: [1, 2, 3, 4].map(line => ({ line, count: Number(hits.includes(line)) })),
  });
  const files = [instance([1, 2], 2), instance([2, 3], 1), file('src/gap.mjs', 2, 1, 1, 0)];
  const totals = file('', 10, 5, 7, 3);
  const [chunk] = await Array.fromAsync(testCoverage([{ type: 'test:coverage', data: { summary: { workingDirectory: '/w', files, totals } } }]));
  const result = JSON.parse(chunk);
  assert.deepEqual(result.files, [
    { path: 'src/gap.mjs', lines: 2, coveredLines: 1, branches: 1, coveredBranches: 0 },
    { path: 'src/shared.mjs', lines: 4, coveredLines: 3, branches: 3, coveredBranches: 2 },
  ]);
  assert.deepEqual(result.totals, { lines: 6, coveredLines: 4, branches: 4, coveredBranches: 2 });
});

test('brief recomputes totals and five distinct gaps without rewriting an older summary', () => {
  const { project } = makeProject();
  const latest = coverageEnv(project, { now: 0 }).HB_TEST_COVERAGE;
  const gaps = Array.from({ length: 5 }, (_, i) => ({ path: `src/gap${i}.mjs`, lines: 10, coveredLines: i + 1, branches: 2, coveredBranches: 1 }));
  const partial = { path: 'src/shared.mjs', lines: 10, coveredLines: 0, branches: 2, coveredBranches: 1 };
  const files = [partial, partial, ...gaps, { ...partial, coveredLines: 9, coveredBranches: 0 }];
  const saved = JSON.stringify({ at: '2026-12-20', totals: { lines: 80, coveredLines: 24, branches: 16, coveredBranches: 7 }, files });
  fs.writeFileSync(latest, saved);
  const result = brief(project, { fetch: false, archon });
  assert.equal(result.coverage.modules, 6);
  assert.deepEqual(result.coverage.least, gaps);
  assert.deepEqual(result.coverage.totals, { lines: 60, coveredLines: 24, branches: 12, coveredBranches: 6 });
  assert.match(briefText(result), /lines 40.0%, branches 50.0% of 6 modules/);
  assert.equal(fs.readFileSync(latest, 'utf8'), saved);
});
