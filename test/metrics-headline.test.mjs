// DH-1264: the `headline` and `releases` members of `hb metrics --json` that the hb ui Metrics dashboard reads: per cohort
// and window the median build wall time per UTC day, the median lead time over all size classes and the median USD per
// task; per project the release activations inside the two windows. A fixture project and a stub ledger; no network.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { readCohorts } from '../src/metrics-cohorts.mjs';
import { metricsReport, metricWindows, readMetricActivations, readMetricSources } from '../src/metrics.mjs';
import { buildMapping, retainRelease, stubLedger } from './metrics-cohort-fixture.mjs';
import { TEST_TMP } from './temp-root.mjs';

const CLI = path.resolve('bin/hb.mjs');
const HOUR = 3600000;
const ns = (value) => BigInt(Date.parse(value)) * 1000000n;
const write = (file, value) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(value)); };
const key = (model, work, review) => `hornbook-task.fix=${model} ${work}; hornbook-task.implement=${model} ${work}; hornbook-task.review=${model} ${review}`;
const FRONTIER = key('claude/claude-opus-5-5', 'high', 'max'), LIGHT = key('claude/claude-haiku-5-5', 'medium', 'medium');
const RANGE = ['--since', '2026-11-15', '--until', '2026-11-22'];

// Build runs on three UTC days of the current window (two on two of them), one in the previous window, one of another
// cohort, and two activations inside the windows beside one before them.
function fixture() {
  const project = path.join(TEST_TMP, 'headline');
  const state = path.join(project, '.hornbook');
  write(path.join(state, 'active.json'), { release: 'rel-light', history: [
    { release: 'rel-old', at: '2026-10-01T00:00:00Z' }, { release: 'rel-light', at: '2026-11-18T06:00:00Z' }, { release: 'rel-frontier', at: '2026-11-09T12:00:00Z' },
  ] });
  retainRelease(state, 'rel-frontier', { 'hornbook-task': buildMapping('claude', 'claude-opus-5-5') });
  retainRelease(state, 'rel-light', { 'hornbook-task': buildMapping('claude', 'claude-haiku-5-5', { work: 'medium', review: 'medium' }) });
  const journal = path.join(state, 'runs.jsonl');
  fs.writeFileSync(journal, '');
  [
    ['f1', '2026-11-16T08:00:00Z', 60, 'APP-1', 2], ['f2', '2026-11-16T10:00:00Z', 180, 'APP-1', 4], ['f3', '2026-11-17T08:00:00Z', 300, 'APP-2', 3],
    ['f4', '2026-11-19T08:00:00Z', 600, 'APP-3', 10], ['f5', '2026-11-19T20:00:00Z', 200, 'APP-6', 1], ['p1', '2026-11-10T08:00:00Z', 120, 'APP-5', 5],
    ['l1', '2026-11-17T09:00:00Z', 999, 'APP-4', 50, 'rel-light'],
  ].forEach(([run, startedAt, seconds, task, costUsd, release = 'rel-frontier'], n) => {
    const artifacts = path.join(project, 'artifacts', String(n));
    write(path.join(artifacts, 'run-record.json'), { run, workflow: 'hornbook-task', startedAt, completedAt: new Date(Date.parse(startedAt) + seconds * 1000).toISOString(),
      nodes: { 'review-r1': 'completed' }, costUsd, provenance: { release, task: `Backlog task ${task} title` } });
    fs.appendFileSync(journal, `${JSON.stringify({ run, workflow: 'hornbook-task', artifacts, verdict: 'passed' })}\n`);
  });
  return project;
}

const project = fixture();

test('headline: per-day build medians, one lead time over both size classes, USD per task and the releases of both windows', () => {
  let sources = readMetricSources(project, readMetricActivations(project));
  // APP-1 and APP-3 are size S (one criterion), APP-2 and APP-6 size M; their lead times differ so each median is distinct.
  const ledger = stubLedger([
    { id: 'APP-1', criteria: 1, doneAt: ns('2026-11-20') }, { id: 'APP-2', criteria: 9, doneAt: ns('2026-11-20') },
    { id: 'APP-3', criteria: 1, doneAt: ns('2026-11-20') }, { id: 'APP-6', criteria: 9, doneAt: ns('2026-11-21') }, { id: 'APP-4', criteria: 1, doneAt: ns('2026-11-20') },
  ]);
  const lead = { 'APP-1': 1, 'APP-2': 2, 'APP-3': 6, 'APP-6': 10, 'APP-4': 100 };
  for (const c of ledger.completions) c.leadMs = lead[c.task] * HOUR;
  sources = { ...sources, ledger, cohorts: readCohorts(project, { runs: sources.runs, launches: sources.launches, ledger }) };
  const p = metricsReport([{ project, sources }], metricWindows({ since: RANGE[1], until: RANGE[3] })).projects[0];

  const day = (d, value, sampleSize) => ({ day: d, value, sampleSize });
  const front = p.current.headline[FRONTIER];
  assert.deepEqual(front.buildDays, [
    day('2026-11-15', null, 0), day('2026-11-16', 120000, 2), day('2026-11-17', 300000, 1), day('2026-11-18', null, 0),
    day('2026-11-19', 400000, 2), day('2026-11-20', null, 0), day('2026-11-21', null, 0),
  ], 'one entry per UTC day of the window with the median wall time of that day\'s builds');
  assert.equal(p.current.headline[LIGHT].buildDays[2].value, 999000, 'another cohort keeps its own day value');
  assert.deepEqual(p.previous.headline[FRONTIER].buildDays.map((d) => [d.day, d.value]), [
    ['2026-11-08', null], ['2026-11-09', null], ['2026-11-10', 120000], ['2026-11-11', null], ['2026-11-12', null], ['2026-11-13', null], ['2026-11-14', null],
  ]);

  // Over S (1 h, 6 h) and M (2 h, 10 h) together the median is 4 h, which neither size row gives.
  assert.deepEqual(front.leadTime, { value: 4 * HOUR, sampleSize: 4, eligibleCount: 4, sourceCoverage: 'complete' });
  const sized = p.current.rows.filter((r) => r.measureId === 'flow.lead_time' && r.cohort === FRONTIER && !Object.keys(r.dimensions).length && r.value !== null);
  assert.deepEqual(sized.map((r) => [r.size, r.value]).sort(), [['M', 6 * HOUR], ['S', 3.5 * HOUR]]);
  assert.equal(p.current.headline[LIGHT].leadTime.value, 100 * HOUR, 'no task of another cohort is pooled in');

  // USD per task: APP-1 2 + 4, APP-2 3, APP-3 10, APP-6 1, so the median of 1, 3, 6 and 10.
  assert.deepEqual(front.usdPerTask, { value: 4.5, sampleSize: 4, eligibleCount: 4, partialSamples: 0, sourceCoverage: 'complete' });
  assert.equal(p.previous.headline[FRONTIER].usdPerTask.value, 5);

  assert.deepEqual(p.releases, [{ release: 'rel-frontier', at: '2026-11-09T12:00:00.000Z' }, { release: 'rel-light', at: '2026-11-18T06:00:00.000Z' }],
    'the two activations inside the windows, oldest first; the one before them is left out');
});

test('hb metrics --json prints the headline and releases members', () => {
  const result = spawnSync(process.execPath, [CLI, 'metrics', ...RANGE, '--json'], { cwd: project, encoding: 'utf8', windowsHide: true });
  assert.equal(result.status, 0, result.stderr);
  const p = JSON.parse(result.stdout).projects[0];
  assert.deepEqual(p.current.headline[FRONTIER].buildDays.map((d) => d.value), [null, 120000, 300000, null, 400000, null, null]);
  assert.deepEqual(p.releases.map((r) => r.release), ['rel-frontier', 'rel-light']);
  assert.ok(p.current.headline[FRONTIER].leadTime, 'the lead time is reported even where the ledger cannot be read');
});
