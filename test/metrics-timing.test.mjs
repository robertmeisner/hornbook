import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { formatMetrics, metricsReport, metricWindows, readMetricSources } from '../src/metrics.mjs';
import { stepTimings } from '../src/run-verify.mjs';
import { TEST_TMP } from './temp-root.mjs';

const CLI = path.resolve('bin/hb.mjs');
const range = { since: '2026-11-01T12:00Z', until: '2026-11-04T12:00Z' };
const write = (file, value) => fs.writeFileSync(file, JSON.stringify(value));
const hex = (n) => n.toString(16).padStart(32, '0');

function fixture(name) {
  const project = path.join(TEST_TMP, name);
  const state = path.join(project, '.hornbook');
  fs.mkdirSync(state, { recursive: true });
  const journal = path.join(state, 'runs.jsonl');
  fs.writeFileSync(journal, '');
  let n = 0;
  // One finished run with its bound artifacts folder; `rows` are the timing.jsonl observations the gate retained.
  function run(id, startedAt, { record = {}, rows = null, checks = null, workflow = 'hornbook-task', release = 'rel-1' } = {}) {
    const artifacts = path.join(project, 'artifacts', String(n++));
    fs.mkdirSync(artifacts, { recursive: true });
    write(path.join(artifacts, 'run-record.json'), { run: id, workflow, startedAt, provenance: { release }, ...record });
    if (rows) fs.writeFileSync(path.join(artifacts, 'timing.jsonl'), rows.map((r) => `${JSON.stringify({ v: 1, run: id, ...r })}\n`).join(''));
    if (checks) write(path.join(artifacts, 'checks.json'), checks);
    fs.appendFileSync(journal, `${JSON.stringify({ run: id, workflow, artifacts, verdict: 'passed' })}\n`);
    return artifacts;
  }
  // A host check record as lane and integration checks keep it.
  function host(runId, n, { at, source = 'lane', tier = 'full', name = 'unit', durationMs, release = 'rel-1', wait, reruns, results, rows }) {
    const folder = path.join(state, 'integration', 'host-checks', runId);
    fs.mkdirSync(folder, { recursive: true });
    const timing = { id: hex(n), at, source, release, tier, ...(wait && { wait }), ...(results && { results: `results-${results}.json` }) };
    write(path.join(folder, `${hex(n + 1000)}.json`), { name, exitCode: 0, durationMs, timing, ...(reruns && { reruns }) });
    if (results) {
      write(path.join(folder, `results-${results}.json`), rows.map((id) => ({ id, status: 'pass' })));
    }
    return folder;
  }
  return { project, run, host, state };
}
const window = (project, by) => metricsReport([{ project, sources: readMetricSources(project) }], metricWindows({ ...range, by }), by).projects[0].current;
const check = (id, extra) => ({ id, kind: 'check', phase: 'verify', tier: 'full', check: 'unit', durationMs: 1, exitCode: 0, timedOut: false, ...extra });
const rows = (w, measureId) => w.rows.filter((r) => r.measureId === measureId);

test('suite fixture takes the median of actual full executions and leaves copied and owed results out', () => {
  const f = fixture('suite');
  f.run('build-1', '2026-11-02T08:00:00Z', {
    rows: [check('e1', { phase: 'verify', durationMs: 4000 }), check('e2', { phase: 'post-fix', tier: 'afterFix', owesSuite: true, durationMs: 3000 })],
    // The final gate copied e1 rather than running again: a copy is no second execution.
    checks: [{ name: 'unit', step: 'final-gate', reused: true, executionId: 'e1', durationMs: 4000 }],
  });
  f.host('lane-run', 1, { at: '2026-11-02T09:00:00Z', durationMs: 6000 });
  const w = window(f.project);
  // Build checks belong to the run's cohort (an unretained release here); lane and integration checks run no model.
  const suite = (tier, cohort) => w.timing.suite.find((s) => s.tier === tier && s.check === 'unit' && s.cohort === cohort);
  const [full, lane] = [suite('full', 'unknown'), suite('full', 'none')];
  assert.deepEqual([full.samples, full.medianMs, full.minMs, full.maxMs, full.sources], [1, 4000, 4000, 4000, { build: 1, lane: 0, integration: 0 }]);
  assert.deepEqual([lane.samples, lane.medianMs, lane.sources], [1, 6000, { build: 0, lane: 1, integration: 0 }]);
  const owed = suite('afterFix', 'unknown');
  assert.deepEqual([owed.samples, owed.medianMs], [1, 3000]);
  const row = (cohort) => rows(w, 'timing.suite.ms').find((r) => r.dimensions.tier === 'full' && r.cohort === cohort);
  assert.deepEqual([row('unknown').value, row('unknown').sampleSize, row('unknown').sourceCoverage], [4000, 1, 'complete']);
  assert.deepEqual([row('none').value, row('none').sampleSize], [6000, 1]);
});

test('build fixture shows phases and the share of the run wall time, partial without a wall time', () => {
  const f = fixture('build');
  f.run('build-1', '2026-11-02T08:00:00Z', {
    record: { completedAt: '2026-11-02T08:00:10Z' },
    rows: [check('q1', { phase: 'stop-quick', tier: 'quick', durationMs: 1000 }), check('v1', { phase: 'verify', durationMs: 2000 })],
  });
  f.run('build-2', '2026-11-02T09:00:00Z', { rows: [check('v2', { phase: 'verify', durationMs: 500 })] });
  const w = window(f.project);
  const [b1, b2] = ['build-1', 'build-2'].map((id) => w.timing.builds.find((b) => b.run === id));
  assert.deepEqual([b1.wallMs, b1.checkMs, b1.sharePercent, b1.coverage, b1.phases], [10000, 3000, 30, 'complete', { 'stop-quick': 1000, verify: 2000 }]);
  assert.deepEqual([b2.wallMs, b2.sharePercent, b2.coverage], [null, null, 'partial']);
  const share = rows(w, 'timing.build.share')[0];
  assert.deepEqual([share.value, share.sampleSize, share.eligibleCount, share.sourceCoverage], [30, 1, 2, 'partial']);
  assert.deepEqual(w.timing.phases.map((p) => [p.phase, p.totalMs]).sort(), [['stop-quick', 1000], ['verify', 2500]]);
});

test('file fixture ranks files with their trend, a partial sidecar subtotal and an untimed status-only file', () => {
  const f = fixture('files');
  f.run('day-1', '2026-11-01T13:00:00Z', { rows: [check('f1', { files: { 'test/a.test.mjs': 2000 } })] });
  f.run('day-2', '2026-11-02T13:00:00Z', { rows: [check('f2', { files: { 'test/a.test.mjs': 3000 } })] });
  f.host('lane-run', 1, { at: '2026-11-02T14:00:00Z', durationMs: 5000, results: 'a'.repeat(16), rows: ['test/b.test.mjs', 'test/c.test.mjs'] });
  const sidecar = path.join(f.state, 'integration', 'host-checks', 'lane-run', `results-${'a'.repeat(16)}-durations.json`);
  write(sidecar, [{ file: 'test/b.test.mjs', nesting: 0, durationMs: 1200 }, { file: 'test/b.test.mjs', nesting: 1, durationMs: 900 }]);
  const w = window(f.project, 'day');
  const file = (name, source) => w.timing.files.find((x) => x.file === name && x.source === source);
  const a = file('test/a.test.mjs', 'reporter');
  assert.deepEqual([a.medianMs, a.samples, a.partial], [2500, 2, false]);
  assert.deepEqual(a.trend.map((t) => t.medianMs), [2000, 3000]);
  const b = file('test/b.test.mjs', 'sidecar-subtotal');
  assert.deepEqual([b.medianMs, b.partial], [1200, true]);
  const c = file('test/c.test.mjs', 'status-only');
  assert.deepEqual([c.medianMs, c.timedSamples, c.samples], [null, 0, 1]);
});

test('admission fixture counts a measured wait only where one was measured, by source', () => {
  const f = fixture('admission');
  f.run('build-1', '2026-11-02T08:00:00Z', { rows: [
    check('w1', { wait: { state: 'measured', ms: 700 } }),
    check('w2', { phase: 'final-gate', wait: { state: 'unmeasured', ms: null } }),
    check('w3', { phase: 'stop-quick', tier: 'quick' }),
  ] });
  f.host('lane-run', 1, { at: '2026-11-02T09:00:00Z', durationMs: 10, wait: { state: 'measured', ms: 300 } });
  const w = window(f.project);
  const wait = (source) => w.timing.waits.find((x) => x.source === source && !x.dimensions.since && x.cohort === (source === 'build' ? 'unknown' : 'none'));
  assert.deepEqual([wait('build').eligible, wait('build').measured, wait('build').totalMs], [2, 1, 700]);
  assert.deepEqual([wait('lane').eligible, wait('lane').measured, wait('lane').totalMs], [1, 1, 300]);
  const row = rows(w, 'timing.wait.ms').find((r) => r.dimensions.source === 'build' && r.cohort === 'unknown');
  assert.deepEqual([row.value, row.sampleSize, row.eligibleCount, row.sourceCoverage], [700, 1, 2, 'partial']);
  // The lane's measured wait is reported in its row, under the no-model cohort.
  const lane = rows(w, 'timing.wait.ms').find((r) => r.dimensions.source === 'lane' && !r.dimensions.since);
  assert.deepEqual([lane.cohort, lane.value, lane.sampleSize, lane.eligibleCount, lane.sourceCoverage], ['none', 300, 1, 1, 'complete']);
});

test('a window with only a lane check lists its wait source once', () => {
  const f = fixture('lane-only');
  f.host('lane-run', 1, { at: '2026-11-02T09:00:00Z', durationMs: 10, wait: { state: 'measured', ms: 300 } });
  const w = window(f.project);
  assert.equal(w.timing.waits.filter((x) => x.source === 'lane' && !x.dimensions.since).length, 1);
  assert.equal(rows(w, 'timing.wait.ms').find((r) => r.dimensions.source === 'lane' && !r.dimensions.since).value, 300);
});

test('rerun fixture totals each actual named rerun once, the failed solo included', () => {
  const f = fixture('reruns');
  f.run('build-1', '2026-11-02T08:00:00Z', { rows: [
    { id: 'r1', kind: 'rerun', source: 'head', outcome: 'passed', durationMs: 400 },
    { id: 'r2', kind: 'rerun', source: 'baseline', outcome: 'failed', durationMs: 500 },
  ] });
  f.host('lane-run', 1, { at: '2026-11-02T09:00:00Z', durationMs: 10, reruns: [{ id: hex(77), outcome: 'failed', durationMs: 600 }] });
  const w = window(f.project);
  const total = w.timing.reruns.filter((r) => !r.dimensions.since);
  assert.deepEqual([total.reduce((n, r) => n + r.count, 0), total.reduce((n, r) => n + r.totalMs, 0)], [3, 1500]);
  assert.deepEqual(total.map((r) => [r.source, r.outcome, r.totalMs]).sort(), [['baseline', 'failed', 500], ['head', 'passed', 400], ['lane', 'failed', 600]]);
});

test('step fixture gives a step its median, range, share and the usage matched to it, with unknown coverage', () => {
  const f = fixture('steps');
  // The steps come from the settlement's own output, not from a hand-written list.
  const nodes = (ms) => [{ nodeId: 'review-r1', state: 'completed', durationMs: ms, startedAt: '2026-11-02T08:00:00Z', execution: { attempt: { id: 'a1' } } }];
  const withUsage = { tokens: { nodes: [{ node: 'review-r1', state: 'completed', use: 'reported', input: 100, cacheRead: 10, nonCached: 90, output: 5, costUsd: 0.02, includedIn: null }] } };
  [[2000, withUsage], [4000, {}], [9000, {}]].forEach(([ms, extra], i) => f.run(`s${i}`, `2026-11-02T0${i + 1}:00:00Z`, {
    record: { completedAt: `2026-11-02T0${i + 1}:01:00Z`, stepTimings: stepTimings(nodes(ms), undefined), ...extra },
  }));
  const w = window(f.project);
  const step = w.timing.steps.find((s) => s.node === 'review-r1' && !s.dimensions.since);
  assert.deepEqual([step.samples, step.medianMs, step.minMs, step.maxMs], [3, 4000, 2000, 9000]);
  assert.equal(step.shareSamples, 3);
  assert.deepEqual([step.usage.input, step.usage.usd], [{ value: 100, known: 1, eligible: 3 }, { value: 0.02, known: 1, eligible: 3 }]);
  const row = rows(w, 'timing.step.ms')[0];
  assert.deepEqual([row.dimensions.node, row.value, row.sampleSize], ['review-r1', 4000, 3]);
});

test('missing, legacy and invalid evidence stay gaps and never become time', () => {
  const f = fixture('gaps');
  // No timing file and a legacy checks.json whose entry carries no time.
  f.run('old', '2026-11-02T08:00:00Z', { checks: [{ name: 'unit', step: 'final-gate' }] });
  f.run('bad', '2026-11-02T09:00:00Z', { rows: [check('x', { durationMs: -5 })] });
  // A host record written before the timing field existed has no day, release or tier.
  const folder = path.join(f.state, 'integration', 'host-checks', 'old-run');
  fs.mkdirSync(folder, { recursive: true });
  write(path.join(folder, `${hex(1)}.json`), { name: 'unit', exitCode: 0, durationMs: 9999 });
  const w = window(f.project);
  assert.deepEqual([w.timing.suite, w.timing.builds], [[], []]);
  assert.ok(w.timing.gaps.build >= 2);
  assert.equal(w.timing.gaps.host, 1);
});

test('hb metrics prints the same timing as the JSON, for the selected project only, without writing', () => {
  const a = fixture('agree-a'), b = fixture('agree-b');
  a.run('a1', '2026-11-02T08:00:00Z', { record: { completedAt: '2026-11-02T08:00:10Z' }, rows: [check('v1', { durationMs: 4000, files: { 'test/a.test.mjs': 2000 } })] });
  b.run('b1', '2026-11-02T08:00:00Z', { rows: [check('v9', { check: 'other', durationMs: 123 })] });
  const before = JSON.stringify(fs.readdirSync(a.state, { recursive: true }).sort());
  const cli = (...args) => spawnSync(process.execPath, [CLI, 'metrics', '--since', range.since, '--until', range.until, '--project', a.project, ...args], { cwd: a.project, encoding: 'utf8', windowsHide: true });
  const json = cli('--json'), text = cli();
  assert.equal(json.status, 0, json.stderr);
  assert.equal(text.status, 0, text.stderr);
  const grouped = cli('--json', '--by', 'day');
  assert.equal(grouped.status, 0, grouped.stderr);
  assert.ok(JSON.parse(grouped.stdout).projects[0].current.timing.files[0].trend.length);
  const timing = JSON.parse(json.stdout).projects[0].current.timing;
  assert.deepEqual(timing.suite.map((s) => s.check), ['unit']);
  assert.ok(!text.stdout.includes('other'));
  for (const needle of ['Check execution time', 'unit', '4000', 'test/a.test.mjs', '2000', 'Build check time', '40']) assert.ok(text.stdout.includes(needle), needle);
  assert.equal(JSON.stringify(fs.readdirSync(a.state, { recursive: true }).sort()), before);
  const direct = formatMetrics(metricsReport([{ project: a.project, sources: readMetricSources(a.project) }], metricWindows(range)));
  assert.ok(direct.includes('timing.suite.ms'));
});

// DH-1908: hb metrics counts only the working time of a run that waited for a usage limit to reset.
test('a build that waited for a usage limit to reset reports its working time', () => {
  const f = fixture('quota-wait');
  f.run('quota-1', '2026-11-07T00:00:00Z', { record: {
    completedAt: '2026-11-10T00:02:00Z',
    quotaStops: [{ state: 'paused', pause: { waitingSince: '2026-11-07T00:05:00Z', resumeAt: '2026-11-09T23:59:00Z' } }],
    stepTimings: [{ node: 'review-r1', startedAt: '2026-11-10T00:00:00Z', durationMs: 120000, state: 'completed' }],
  } });
  assert.equal(readMetricSources(f.project).runs.find((r) => r.run === 'quota-1').wallMs, 420000);
});

// DH-3102: a step of 578 minutes in which the computer slept for 536, in a run of 605.
test('a step leaves out the time in which the computer slept, so its share of the run stays within the run', () => {
  const f = fixture('step-sleep');
  const record = { completedAt: '2026-11-02T21:35:00Z', stepTimings: [{ node: 'implement', startedAt: '2026-11-02T11:40:00Z', durationMs: 34680000, state: 'completed' }] };
  const step = () => window(f.project).timing.steps.find((s) => s.node === 'implement' && !s.dimensions.since);
  f.run('unknown', '2026-11-02T11:30:00Z', { record });
  assert.equal(step().medianMs, 34680000);
  const g = fixture('step-slept');
  g.run('slept', '2026-11-02T11:30:00Z', { record: { ...record, sleeps: [{ start: '2026-11-02T11:58:00Z', end: '2026-11-02T20:54:00Z' }] } });
  const w = window(g.project);
  assert.equal(rows(w, 'timing.step.ms')[0].value, 2520000);
  const { medianSharePercent } = w.timing.steps.find((s) => s.node === 'implement' && !s.dimensions.since);
  assert.ok(medianSharePercent <= 100, `${medianSharePercent} percent of the run`);
});
