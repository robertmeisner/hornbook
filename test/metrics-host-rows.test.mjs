// DH-1931: the checks of a run with no model work (a self-test) and the lane and integration host checks share cohort
// `none`, so the window reports their suite, wait and rerun times once, from all of them together.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { metricsReport, metricWindows, readMetricActivations, readMetricSources } from '../src/metrics.mjs';
import { retainRelease } from './metrics-cohort-fixture.mjs';
import { TEST_TMP } from './temp-root.mjs';

const write = (file, value) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(value)); };
const hex = (n) => n.toString(16).padStart(32, '0');
const sorted = (o) => JSON.stringify(Object.fromEntries(Object.entries(o).sort(([a], [b]) => a.localeCompare(b))));

// A self-test run whose release maps no model step, with one full-tier `test` execution, and three lane host checks.
function window() {
  const project = path.join(TEST_TMP, 'host-rows');
  const state = path.join(project, '.hornbook');
  write(path.join(state, 'active.json'), { release: 'rel-selftest', history: [] });
  retainRelease(state, 'rel-selftest', { 'hornbook-selftest': {} });
  const artifacts = path.join(project, 'artifacts', '0');
  write(path.join(artifacts, 'run-record.json'), { run: 'selftest', workflow: 'hornbook-selftest', startedAt: '2026-12-06T08:00:00Z',
    completedAt: '2026-12-06T09:00:00Z', nodes: {}, provenance: { release: 'rel-selftest' } });
  fs.writeFileSync(path.join(artifacts, 'timing.jsonl'), `${JSON.stringify({ v: 1, run: 'selftest', id: 'e1', kind: 'check', phase: 'required-check',
    tier: 'full', check: 'test', durationMs: 1800000, exitCode: 0, timedOut: false, wait: { state: 'measured', ms: 5 } })}\n`);
  fs.writeFileSync(path.join(state, 'runs.jsonl'), `${JSON.stringify({ run: 'selftest', workflow: 'hornbook-selftest', artifacts, verdict: 'passed' })}\n`);
  [600000, 700000, 800000].forEach((durationMs, i) => {
    const timing = { id: hex(i + 1), at: `2026-12-0${7 + i}T10:00:00Z`, source: 'lane', release: 'rel-selftest', tier: 'full' };
    write(path.join(state, 'integration', 'host-checks', `lane-${i}`, `${hex(i + 1000)}.json`), { name: 'test', exitCode: 0, durationMs, timing });
  });
  const sources = readMetricSources(project, readMetricActivations(project));
  assert.equal(sources.runs.find((r) => r.run === 'selftest').cohort, 'none', 'the self-test run has no model work');
  return metricsReport([{ project, sources }], metricWindows({ since: '2026-12-05', until: '2026-12-12' })).projects[0].current;
}
const w = window();
const fullTest = (d) => sorted(d) === sorted({ tier: 'full', check: 'test' });

test('one whole-suite run with no model work beside lane checks gives one suite time, the median of all of them', () => {
  const rows = w.rows.filter((r) => r.measureId === 'timing.suite.ms' && r.cohort === 'none' && fullTest(r.dimensions));
  assert.deepEqual(rows.map((r) => [r.sampleSize, r.value]), [[4, 750000]]);
});

test('no measure appears twice for the same cohort, size and dimensions', () => {
  const seen = new Map();
  for (const r of w.rows) {
    const key = JSON.stringify([r.measureId, r.cohort, r.size, sorted(r.dimensions)]);
    seen.set(key, (seen.get(key) ?? 0) + 1);
  }
  assert.deepEqual([...seen].filter(([, n]) => n > 1), []);
  const waits = w.rows.filter((r) => r.measureId === 'timing.wait.ms' && r.cohort === 'none' && sorted(r.dimensions) === sorted({ source: 'build' }));
  assert.deepEqual(waits.map((r) => [r.eligibleCount, r.value]), [[1, 5]]);
});

test('the check-time detail lists the whole-suite time once and the self-test run once', () => {
  const suite = w.timing.suite.filter((s) => s.cohort === 'none' && s.tier === 'full' && s.check === 'test');
  assert.deepEqual(suite.map((s) => [s.samples, s.sources]), [[4, { build: 1, lane: 3, integration: 0 }]]);
  assert.equal(w.timing.builds.filter((b) => b.run === 'selftest').length, 1);
  assert.equal(w.timing.gaps.build, 0);
});
