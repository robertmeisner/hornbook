// DH-2305: hb metrics shows who held the check slots while builds waited, and how busy the machine was at a build check's
// start, per day, from the fields DH-2304 records in a build's timing.jsonl.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { formatMetrics, metricsReport, metricWindows, readMetricSources } from '../src/metrics.mjs';
import { TEST_TMP } from './temp-root.mjs';

const range = { since: '2026-11-01T00:00Z', until: '2026-11-03T00:00Z' };
const DAY1 = '2026-11-01T00:00:00.000Z', DAY2 = '2026-11-02T00:00:00.000Z';

// Made-up projects, each with finished build runs whose bound artifacts folder holds the timing rows the gate retained.
function fixture(name) {
  const project = path.join(TEST_TMP, `machine-load-${name}`);
  fs.rmSync(project, { recursive: true, force: true });
  fs.mkdirSync(path.join(project, '.hornbook'), { recursive: true });
  const journal = path.join(project, '.hornbook', 'runs.jsonl');
  fs.writeFileSync(journal, '');
  let n = 0;
  const run = (id, startedAt, rows) => {
    const artifacts = path.join(project, 'artifacts', String(n++));
    fs.mkdirSync(artifacts, { recursive: true });
    fs.writeFileSync(path.join(artifacts, 'run-record.json'), JSON.stringify({ run: id, workflow: 'hornbook-task', startedAt, provenance: { release: 'rel-1' } }));
    fs.writeFileSync(path.join(artifacts, 'timing.jsonl'), rows.map((r) => `${JSON.stringify({ v: 1, run: id, ...r })}\n`).join(''));
    fs.appendFileSync(journal, `${JSON.stringify({ run: id, workflow: 'hornbook-task', artifacts, verdict: 'passed' })}\n`);
  };
  return { project, run };
}
const byDay = (project) => metricsReport([{ project, sources: readMetricSources(project) }], metricWindows({ ...range, by: 'day' }), 'day');
const check = (id, extra) => ({ id, kind: 'check', phase: 'verify', tier: 'full', check: 'unit', durationMs: 1, exitCode: 0, timedOut: false, ...extra });
const held = (...pairs) => pairs.map(([kind, project]) => ({ kind, project }));
const waited = (ms, heldBy) => ({ state: 'measured', ms, ...(heldBy && { heldBy }) });
const machine = (outside, inSlots, holders = []) => ({ holders, suites: { inSlots, outside } });
const day = (rows, measureId, since) => rows.filter((r) => r.measureId === measureId && r.dimensions.since === since);

test('per day, each holder kind and project gets its waits; a wait held by two kinds adds its full wait to both and once to all', () => {
  const f = fixture('holders');
  f.run('b1', '2026-11-01T08:00:00Z', [
    check('a', { wait: waited(1000, held(['lane', 'this'])), machine: machine(0, 1) }),
    check('b', { wait: waited(500, held(['lane', 'this'], ['groom', 'other'])), machine: machine(0, 1) }),
    // A new entry admitted at once records no holders: it is no holder wait and no gap.
    check('c', { wait: waited(0), machine: machine(0, 0) }),
  ]);
  f.run('b2', '2026-11-02T08:00:00Z', [
    check('d', { wait: waited(2000, held(['build', 'other'])), machine: machine(1, 1) }),
    // Two slots held by lane checks of this project name one kind and project: counted once.
    check('e', { wait: waited(300, held(['lane', 'this'], ['lane', 'this'], ['mystery', '/home/x'])), machine: machine(1, 1) }),
  ]);
  const report = byDay(f.project);
  const rows = report.projects[0].current.rows;
  const table = (since) => day(rows, 'timing.wait.holders', since).map((r) => [r.dimensions.kind, r.dimensions.project, r.sampleSize, r.value, r.sourceCoverage]);
  assert.deepEqual(table(DAY1), [['all', 'all', 2, 1500, 'complete'], ['groom', 'other', 1, 500, 'complete'], ['lane', 'this', 2, 1500, 'complete']]);
  assert.deepEqual(table(DAY2), [['all', 'all', 2, 2300, 'complete'], ['build', 'other', 1, 2000, 'complete'], ['lane', 'this', 1, 300, 'complete'], ['unknown', 'unknown', 1, 300, 'complete']]);
  const text = formatMetrics(report);
  assert.match(text, /^Slot holders while builds waited$/m);
  assert.match(text, /^lane \| this \| 2026-11-01T00:00:00\.000Z to 2026-11-02T00:00:00\.000Z \| 2 \| 1500 \| 0$/m);
  assert.ok(!text.includes('mystery') && !text.includes('/home/x'));
});

test('per day, the machine figures are medians of measured build checks; older entries are not measured, never zero', () => {
  const f = fixture('busy');
  f.run('b1', '2026-11-01T08:00:00Z', [
    check('a', { machine: machine(2, 1, held(['lane', 'this'])) }),
    check('b', { machine: machine(4, 0) }),
    check('c', { machine: null }),
  ]);
  f.run('b2', '2026-11-02T08:00:00Z', [
    // Written before DH-2304: no machine key and a wait without holders.
    check('d', { wait: waited(900) }),
    check('e', { machine: machine(5, 2, held(['groom', 'other'], ['build', 'this'])) }),
  ]);
  const report = byDay(f.project);
  const rows = report.projects[0].current.rows;
  const figures = (since) => Object.fromEntries(day(rows, 'timing.check.busy', since).map((r) => [r.dimensions.figure, [r.value, r.sampleSize, r.eligibleCount, r.sourceCoverage]]));
  assert.deepEqual(figures(DAY1), { holders: [0.5, 2, 3, 'partial'], outside: [3, 2, 3, 'partial'], inSlots: [0.5, 2, 3, 'partial'] });
  assert.deepEqual(figures(DAY2), { holders: [2, 1, 2, 'partial'], outside: [5, 1, 2, 'partial'], inSlots: [2, 1, 2, 'partial'] });
  // The old wait is eligible but not recorded: the all row stays partial with no waits, not a quiet zero.
  const all = day(rows, 'timing.wait.holders', DAY2);
  assert.deepEqual(all.map((r) => [r.dimensions.kind, r.sampleSize, r.eligibleCount, r.sourceCoverage]), [['all', 0, 1, 'unavailable']]);
  const text = formatMetrics(report);
  assert.match(text, /^Machine at build check start$/m);
  assert.match(text, /^2026-11-02T00:00:00\.000Z to 2026-11-03T00:00:00\.000Z \| 2 \| 1 \| 2 \| 5 \| 2$/m);
});
