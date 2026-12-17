// DH-2328: once a UTC day one landing check records how much of each hb module the tests ran, and hb brief shows it.
// The day marker uses an injected clock, the runner's choice is the pure coverageRun, the reporter gets a recorded
// test:coverage event, and the brief reads a saved summary in a disposable project: no test starts a whole suite.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { TEST_TMP } from './temp-root.mjs';
import { makeProject } from './backlog-helpers.mjs';
import { diskRoot } from './test-root.mjs';
import { coverageRun } from './run-suite.mjs';
import testCoverage from './test-coverage-reporter.mjs';
import { coverageEnv } from '../src/test-coverage.mjs';
import { brief, briefText } from '../src/brief.mjs';
import { statePath } from '../src/names.mjs';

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
  const run = coverageRun({ env, files: [], home });
  const reporter = pathToFileURL(path.join(import.meta.dirname, 'test-coverage-reporter.mjs')).href;
  assert.deepEqual(run.args, ['--experimental-test-coverage', '--test-coverage-include=src/**', '--test-coverage-include=components/**',
    `--test-reporter=${reporter}`, `--test-reporter-destination=${env.HB_TEST_COVERAGE}.pending`]);
  assert.equal(run.pending, `${env.HB_TEST_COVERAGE}.pending`);
  assert.equal(run.root, diskRoot(home));
  assert.equal(coverageRun({ env, files: ['test/a.test.mjs'], home }), null);
  assert.equal(coverageRun({ env: {}, files: [], home }), null);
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
