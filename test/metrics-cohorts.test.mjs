import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { hashFile, sha256 } from '../src/util.mjs';
import { validate } from '../src/manifest.mjs';
import { compareReport, parseChange } from '../src/metrics-compare.mjs';
import { rewriteEffort } from '../src/run-effort.mjs';
import { cohortWindow, formatView, parseView, readCohorts, viewReport } from '../src/metrics-cohorts.mjs';
import { formatMetrics, metricsReport, metricWindows, readMetricActivations, readMetricSources } from '../src/metrics.mjs';
import { modelClassOf } from '../src/model-classes.mjs';
import { modelSets, parseModels, readModelSet } from '../src/models.mjs';
import { workflowFile } from '../src/names.mjs';
import { binding, buildMapping, retainRelease, stubLedger } from './metrics-cohort-fixture.mjs';
import { TEST_TMP } from './temp-root.mjs';

const CLI = path.resolve('bin/hb.mjs');
const NOW = Date.parse('2026-11-30T00:00:00Z');
const ns = (value) => BigInt(Date.parse(value)) * 1000000n;
const write = (file, value) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(value)); };
const OPUS = 'claude/claude-opus-5-5', HAIKU = 'claude/claude-haiku-5-5';
// The cohort key of a release that maps hornbook-task's build steps to one model: the one name text and JSON share.
const key = (model, work, review) => `hornbook-task.fix=${model} ${work}; hornbook-task.implement=${model} ${work}; hornbook-task.review=${model} ${review}`;
const FRONTIER = key(OPUS, 'high', 'max'), LIGHT = key(HAIKU, 'medium', 'medium');

function fixture(name, { releases = true, manifest = null } = {}) {
  const project = path.join(TEST_TMP, name);
  const state = path.join(project, '.hornbook');
  fs.mkdirSync(state, { recursive: true });
  write(path.join(state, 'active.json'), { release: 'rel-frontier', history: [] });
  const journal = path.join(state, 'runs.jsonl');
  fs.writeFileSync(journal, '');
  if (manifest) write(path.join(project, 'hornbook.json'), manifest);
  if (releases) {
    retainRelease(state, 'rel-frontier', { 'hornbook-task': buildMapping('claude', 'claude-opus-5-5') });
    retainRelease(state, 'rel-light', { 'hornbook-task': buildMapping('claude', 'claude-haiku-5-5', { work: 'medium', review: 'medium' }) });
  }
  let n = 0;
  // One finished run; `nodes` are its completed workflow nodes and `task` its backlog task.
  function run(id, startedAt, { release = 'rel-frontier', workflow = 'hornbook-task', nodes = { 'review-r1': 'completed' }, task, record = {}, verdict = 'passed' } = {}) {
    const artifacts = path.join(project, 'artifacts', String(n++));
    write(path.join(artifacts, 'run-record.json'), {
      run: id, workflow, startedAt, completedAt: new Date(Date.parse(startedAt) + 60000).toISOString(), nodes,
      provenance: { ...(release && { release }), ...(task && { task: `Backlog task ${task} title` }) }, ...record,
    });
    fs.appendFileSync(journal, `${JSON.stringify({ run: id, workflow, artifacts, verdict })}\n`);
    return artifacts;
  }
  return { project, state, run };
}
const sourcesOf = (project) => readMetricSources(project, readMetricActivations(project));
const withLedger = (project, sources, ledger) => ({ ...sources, ledger, cohorts: readCohorts(project, { runs: sources.runs, launches: sources.launches, ledger }) });
const range = { since: '2026-11-15', until: '2026-11-22' };
const report = (project, ledger, by) => {
  let sources = sourcesOf(project);
  if (ledger) sources = withLedger(project, sources, ledger);
  return metricsReport([{ project, sources }], metricWindows(range), by).projects[0];
};
const invoke = (project, args) => spawnSync(process.execPath, [CLI, 'metrics', ...args], { cwd: project, encoding: 'utf8', windowsHide: true });
const succeeds = (result) => { assert.equal(result.status, 0, result.stderr); return result; };
const rowsOf = (window, id, cohort) => window.rows.filter((r) => r.measureId === id && r.cohort === cohort);
const total = (window, id, cohort) => rowsOf(window, id, cohort).find((r) => !Object.keys(r.dimensions).length);

// One line for each model of a set that has no class in the program's list, saying where to add it (DH-2654).
const unclassed = (name, { entries }) => [...new Set(entries.map((e) => e.model))].filter((model) => modelClassOf(model) === 'unknown')
  .map((model) => `${model}, named by the model set ${name}, has no class: add it to SHIPPED_CLASSES in src/model-classes.mjs`);

test('every model a shipped set names has a class in the one list', () => {
  assert.deepEqual(modelSets().flatMap((name) => unclassed(name, readModelSet(name))), []);
  const made = parseModels('default: codex/gpt-6.3-astra\nhornbook-task.review: codex/gpt-9-nova high\n', 'made-up');
  assert.deepEqual(unclassed('made-up', made),
    ['gpt-9-nova, named by the model set made-up, has no class: add it to SHIPPED_CLASSES in src/model-classes.mjs']);
});

test('model classes: one example of each class, and a project modelClasses wins', () => {
  for (const [model, cls] of [['opus', 'frontier'], ['claude-opus-5-6', 'frontier'], ['sonnet', 'mid'], ['haiku', 'light']]) assert.equal(modelClassOf(model), cls, model);
  assert.equal(modelClassOf('google/gemini-4-neon'), 'frontier');
  assert.equal(modelClassOf('toString'), 'unknown');
  assert.equal(modelClassOf('some-new-model'), 'unknown');

  // A project's own table takes precedence and shows in the report's cohort list.
  const f = fixture('classes', { releases: false, manifest: { modelClasses: { 'gpt-6.1-terra': 'mid', 'some-new-model': 'light' } } });
  retainRelease(f.state, 'rel-terra', { 'hornbook-task': buildMapping('codex', 'gpt-6.1-terra') });
  f.run('t1', '2026-11-16T08:00:00Z', { release: 'rel-terra' });
  const result = succeeds(invoke(f.project, [...['--since', '2026-11-15', '--until', '2026-11-22'], '--json']));
  const cohorts = JSON.parse(result.stdout).projects[0].cohorts;
  assert.deepEqual(cohorts.map((c) => [...new Set(c.steps.map((s) => s.class))]), [['mid']]);
  assert.deepEqual(cohorts[0].steps.map((s) => [s.step, s.provider, s.model, s.effort]),
    [['fix', 'codex', 'gpt-6.1-terra', 'high'], ['implement', 'codex', 'gpt-6.1-terra', 'high'], ['review', 'codex', 'gpt-6.1-terra', 'max']]);
});

test('run cohorts: a run takes the cohort its starting release maps for its workflow, whatever step it stopped at', () => {
  const f = fixture('run-cohorts');
  f.run('stopped', '2026-11-16T08:00:00Z', { nodes: { implement: 'completed' }, verdict: 'blocked' });
  f.run('reviewed', '2026-11-16T09:00:00Z');
  f.run('light', '2026-11-16T10:00:00Z', { release: 'rel-light' });
  const sources = sourcesOf(f.project);
  const cohort = (id) => sources.runs.find((r) => r.run === id).cohort;
  assert.equal(cohort('stopped'), FRONTIER);
  assert.equal(cohort('reviewed'), cohort('stopped'));
  assert.equal(cohort('light'), LIGHT);
  const steps = (id) => sources.cohorts.entries.get(cohort(id)).steps;
  assert.deepEqual(steps('reviewed'), [
    { step: 'fix', provider: 'claude', model: 'claude-opus-5-5', class: 'frontier', effort: 'high' },
    { step: 'implement', provider: 'claude', model: 'claude-opus-5-5', class: 'frontier', effort: 'high' },
    { step: 'review', provider: 'claude', model: 'claude-opus-5-5', class: 'frontier', effort: 'max' },
  ]);
  assert.deepEqual(steps('light').map((s) => [s.class, s.effort]), [['light', 'medium'], ['light', 'medium'], ['light', 'medium']]);

  // A legacy release names the workflow harness-task; a step with no effort takes the release's archon.effort.
  retainRelease(f.state, 'rel-legacy', { 'harness-task': { implement: binding('claude', 'claude-sonnet-5-5', null) } }, { effort: 'low' });
  f.run('legacy', '2026-11-16T11:00:00Z', { release: 'rel-legacy', workflow: 'harness-task' });
  const legacy = sourcesOf(f.project);
  assert.deepEqual(legacy.cohorts.entries.get(legacy.runs.find((r) => r.run === 'legacy').cohort).steps,
    [{ step: 'implement', provider: 'claude', model: 'claude-sonnet-5-5', class: 'mid', effort: 'low' }]);
});

test('run cohorts: unattributed, unretained, unreadable, unmapped and contradicted runs are unknown; integrate has none', () => {
  const f = fixture('run-unknown');
  fs.mkdirSync(path.join(f.state, 'releases', 'rel-broken'), { recursive: true });
  fs.writeFileSync(path.join(f.state, 'releases', 'rel-broken', 'release.json'), '{not json');
  retainRelease(f.state, 'rel-nomap', { 'hornbook-groom': { draft: binding('claude', 'claude-opus-5-5', 'high') } });
  retainRelease(f.state, 'rel-integrate', { 'hornbook-integrate': {} });
  f.run('ok', '2026-11-16T08:00:00Z');
  f.run('no-release', '2026-11-16T08:10:00Z', { release: null });
  f.run('gone', '2026-11-16T08:20:00Z', { release: 'rel-gone' });
  f.run('broken', '2026-11-16T08:30:00Z', { release: 'rel-broken' });
  f.run('unmapped', '2026-11-16T08:40:00Z', { release: 'rel-nomap' });
  f.run('contradicted', '2026-11-16T08:50:00Z', { record: { bindings: { 'implement': { provider: 'codex', requestedModel: 'gpt-6.2-sol', effort: 'high' } } } });
  f.run('matching', '2026-11-16T08:55:00Z', { record: { bindings: { 'implement': { provider: 'claude', requestedModel: 'claude-opus-5-5', effort: 'high' } } } });
  f.run('integrate', '2026-11-16T09:00:00Z', { release: 'rel-integrate', workflow: 'hornbook-integrate', nodes: {} });
  const sources = sourcesOf(f.project);
  const cohort = (id) => sources.runs.find((r) => r.run === id).cohort;
  assert.deepEqual(['ok', 'matching'].map(cohort), [FRONTIER, FRONTIER]);
  for (const id of ['no-release', 'gone', 'broken', 'unmapped', 'contradicted']) assert.equal(cohort(id), 'unknown', id);
  assert.equal(cohort('integrate'), 'none');
  const window = report(f.project).current;
  assert.equal(total(window, 'runs.count', 'unknown').value, 5);
  assert.equal(total(window, 'runs.count', 'none').value, 1);
  assert.equal(total(window, 'runs.count', FRONTIER).value, 2);
});

test('run cohorts: a task takes the cohort of its builds, mixed when they differ and none without a build', () => {
  const f = fixture('task-cohorts');
  f.run('a1', '2026-11-16T08:00:00Z', { task: 'APP-1' });
  f.run('a2', '2026-11-16T09:00:00Z', { task: 'APP-1' });
  f.run('b1', '2026-11-16T10:00:00Z', { task: 'APP-2' });
  f.run('b2', '2026-11-16T11:00:00Z', { task: 'APP-2', release: 'rel-light' });
  const ledger = stubLedger([{ id: 'APP-1', criteria: 1, doneAt: ns('2026-11-17') }, { id: 'APP-3', criteria: 1, doneAt: ns('2026-11-18') }]);
  const { cohorts } = withLedger(f.project, sourcesOf(f.project), ledger);
  assert.deepEqual(['APP-1', 'APP-2', 'APP-3'].map((id) => cohorts.taskCohort(id)), [FRONTIER, 'mixed', 'none']);
});

test('two cohorts: ordinary rows are computed per cohort, never pooled, and task rows name their size', () => {
  const f = fixture('two-cohorts');
  f.run('f1', '2026-11-16T08:00:00Z', { task: 'APP-1' });
  f.run('f2', '2026-11-17T08:00:00Z', { task: 'APP-1', nodes: { 'review-r1': 'completed', 'review-r2': 'completed' } });
  f.run('l1', '2026-11-18T08:00:00Z', { task: 'APP-2', release: 'rel-light' });
  const ledger = stubLedger([{ id: 'APP-1', criteria: 1, doneAt: ns('2026-11-19') }, { id: 'APP-2', criteria: 9, doneAt: ns('2026-11-20') }]);
  const p = report(f.project, ledger);
  const w = p.current;
  assert.equal(p.cohorts.length, 2);
  assert.deepEqual(p.cohorts.map((c) => c.key).sort(), [FRONTIER, LIGHT].sort());
  // No run measure has a row without a cohort, so nothing is pooled: each cohort has its own total.
  assert.deepEqual(w.rows.filter((r) => r.measureId === 'runs.count' && r.cohort === undefined), []);
  assert.deepEqual([total(w, 'runs.count', FRONTIER), total(w, 'runs.count', LIGHT)].map((r) => [r.value, r.sampleSize]), [[2, 2], [1, 1]]);
  assert.deepEqual([total(w, 'quality.first_pass_builds', FRONTIER), total(w, 'quality.first_pass_builds', LIGHT)].map((r) => r.value), [0.5, 1]);
  // Task rows are split by the cohort of their builds and the size class of their text.
  const throughput = w.rows.filter((r) => r.measureId === 'flow.throughput' && !Object.keys(r.dimensions).length);
  assert.deepEqual(throughput.map((r) => [r.cohort, r.size, r.value]).sort(), [[FRONTIER, 'S', 1], [LIGHT, 'M', 1]].sort());
  for (const row of w.rows.filter((r) => r.measureId.startsWith('flow.'))) assert.ok(['S', 'M', 'L', 'XL', 'unknown'].includes(row.size), `${row.measureId} names its size`);
  assert.deepEqual(p.cohortChange, { onlyCurrent: [FRONTIER, LIGHT].sort(), onlyPrevious: [] });

  // The text report has one heading per cohort and the same totals as the JSON.
  const text = formatMetrics({ ...metricsReport([{ project: f.project, sources: withLedger(f.project, sourcesOf(f.project), ledger) }], metricWindows(range)) }).split('\n');
  const current = text.slice(text.findIndex((l) => l.startsWith('current [')), text.findIndex((l) => l.startsWith('previous [')));
  const headings = current.filter((l) => l.startsWith('Cohort '));
  assert.deepEqual(headings.map((l) => l.replace(/^Cohort /, '').replace(/; classes .*$/, '')).filter((l) => l !== 'none').sort(), [FRONTIER, LIGHT].sort());
  const section = (heading) => { const at = current.findIndex((l) => l.startsWith(`Cohort ${heading}`)); return current.slice(at + 1, current.findIndex((l, i) => i > at && l.startsWith('Cohort '))); };
  assert.ok(section(FRONTIER).includes('runs.count | Total | all runs | 2 | 2 | 2 | complete'));
  assert.ok(section(LIGHT).includes('runs.count | Total | all runs | 1 | 1 | 1 | complete'));
  assert.ok(current.some((l) => l.startsWith('flow.throughput | Total, Size | all tasks, S | 1')));
  assert.ok(text.some((l) => l.startsWith('Cohort change | only in current: ')));
});

test('cohort change: a difference exists only within one known cohort, the rest is marked as a cohort change', () => {
  const f = fixture('cohort-change');
  f.run('b1', '2026-11-08T00:00:00Z');
  f.run('b2', '2026-11-14T12:00:00Z');
  f.run('a1', '2026-11-16T08:00:00Z');
  for (const [i, day] of ['17', '18', '19'].entries()) f.run(`l${i}`, `2026-11-${day}T08:00:00Z`, { release: 'rel-light' });
  const activation = readMetricActivations(f.project);
  const [p] = compareReport([{ project: f.project, activation }], parseChange('date:2026-11-15'), undefined, NOW).projects;
  const row = (cohort) => p.comparisons.find((c) => c.measureId === 'runs.count' && c.cohort === cohort && !Object.keys(c.dimensions).length);
  assert.deepEqual([row(FRONTIER).before.value, row(FRONTIER).after.value, row(FRONTIER).difference], [2, 1, -1]);
  assert.equal(row(LIGHT).difference, null);
  assert.equal(row(LIGHT).before, null);
  assert.match(row(LIGHT).reason, /cohort change/);
  assert.deepEqual(p.comparisons.filter((c) => c.measureId === 'runs.count' && c.cohort === undefined), []);
  assert.deepEqual(p.cohortChange, { onlyCurrent: [LIGHT], onlyPrevious: [] });
  // The ordinary report of the same two windows lists the light cohort as seen only in the current window.
  assert.deepEqual(report(f.project).cohortChange, { onlyCurrent: [LIGHT], onlyPrevious: [] });
});

test('views: the three named views set cohorts side by side, labelled as cross-cohort comparisons', () => {
  const f = fixture('views', { releases: false });
  const releases = {
    'rel-a': buildMapping('claude', 'claude-opus-5-5', { work: 'high', review: 'high' }),
    'rel-b': buildMapping('claude', 'claude-opus-5-5', { work: 'high', review: 'max' }),
    'rel-c': buildMapping('codex', 'gpt-6.2-sol', { work: 'high', review: 'max' }),
    'rel-d': buildMapping('claude', 'claude-haiku-5-5', { work: 'medium', review: 'medium' }),
  };
  for (const [id, mapping] of Object.entries(releases)) retainRelease(f.state, id, { 'hornbook-task': mapping });
  f.run('a1', '2026-11-02T08:00:00Z', { release: 'rel-a', task: 'APP-1' });
  f.run('a2', '2026-11-03T08:00:00Z', { release: 'rel-a', task: 'APP-2', nodes: { 'review-r1': 'completed', 'review-r2': 'completed' } });
  f.run('b1', '2026-11-04T08:00:00Z', { release: 'rel-b', task: 'APP-3' });
  f.run('c1', '2026-11-04T09:00:00Z', { release: 'rel-c', task: 'APP-4' });
  f.run('d1', '2026-11-05T08:00:00Z', { release: 'rel-d', task: 'APP-5' });
  f.run('d2', '2026-11-05T09:00:00Z', { release: 'rel-d', task: 'APP-5' });
  f.run('u1', '2026-11-05T10:00:00Z', { release: null });
  const window = ['--since', '2026-11-01', '--until', '2026-11-08'];
  const view = (...args) => JSON.parse(succeeds(invoke(f.project, [...args, ...window, '--json'])).stdout);
  const columns = (r) => r.projects[0].columns.map((c) => [c.column, c.runs]);
  const metrics = ['firstPass', 'reviewRounds', 'blockerFindings', 'rework', 'wallMs'];
  const check = (r) => {
    assert.equal(r.crossCohort, true);
    for (const c of r.projects[0].columns) {
      for (const m of metrics) assert.ok(Number.isInteger(c[m].sampleSize), `${c.column} ${m} has a sample size`);
      for (const m of ['step', 'run']) assert.ok(Number.isInteger(c.usd[m].sampleSize) && Number.isInteger(c.tokens[m].output.sampleSize));
    }
  };

  const effort = view('--view', 'effort-ladder', '--step', 'hornbook-task.review', '--model', OPUS);
  check(effort);
  assert.deepEqual(columns(effort), [['effort high', 2], ['effort max', 1]]);
  assert.deepEqual(effort.projects[0].excluded, { unknownRuns: 1, outsideRuns: 3, unknownTasks: 0, mixedTasks: 0 });
  const high = effort.projects[0].columns[0];
  assert.deepEqual([high.firstPass.value, high.firstPass.sampleSize, high.reviewRounds.value, high.reviewRounds.sampleSize], [0.5, 2, 1.5, 2]);
  assert.deepEqual(high.tasks, ['APP-1', 'APP-2']);
  assert.deepEqual(high.cohorts, [key(OPUS, 'high', 'high')]);

  const cls = view('--view', 'class-ladder', '--step', 'hornbook-task.implement');
  check(cls);
  assert.deepEqual(columns(cls), [['class frontier', 4], ['class light', 2]]);
  assert.equal(cls.projects[0].columns[1].tasks.length, 1);

  const provider = view('--view', 'provider', '--step', 'hornbook-task.review', '--class', 'frontier');
  check(provider);
  assert.deepEqual(columns(provider), [[`${OPUS} high`, 2], [`${OPUS} max`, 1], ['codex/gpt-6.2-sol max', 1]]);
  assert.equal(provider.projects[0].excluded.outsideRuns, 2, 'the light runs are outside the frontier class');

  // The text report is headed as a cross-cohort comparison and has one line per column.
  const text = succeeds(invoke(f.project, ['--view', 'class-ladder', '--step', 'hornbook-task.implement', ...window])).stdout.split('\n');
  assert.match(text[0], /^Cross-cohort comparison \| class ladder of hornbook-task\.implement/);
  assert.ok(text.some((l) => l.startsWith('class frontier | ') && l.includes('(n=')));
  assert.ok(text.some((l) => l.startsWith('class light | ')));
});

test('views: a task whose runs fall in different columns is left out and counted', () => {
  const f = fixture('views-mixed');
  f.run('a1', '2026-11-02T08:00:00Z', { task: 'APP-1' });
  f.run('a2', '2026-11-03T08:00:00Z', { task: 'APP-1', release: 'rel-light' });
  f.run('a3', '2026-11-03T09:00:00Z', { task: 'APP-2' });
  const result = JSON.parse(succeeds(invoke(f.project, ['--view', 'class-ladder', '--step', 'hornbook-task.implement', '--since', '2026-11-01', '--until', '2026-11-08', '--json'])).stdout);
  const [p] = result.projects;
  assert.equal(p.excluded.mixedTasks, 1);
  assert.deepEqual(p.columns.map((c) => [c.column, c.tasks]), [['class frontier', ['APP-2']], ['class light', []]]);
});

test('refusals: a bad modelClasses entry and impossible flag combinations are refused with the reason', () => {
  const bad = fixture('bad-classes', { manifest: { modelClasses: { 'gpt-6.1-terra': 'huge' } } });
  bad.run('r1', '2026-11-16T08:00:00Z');
  const result = invoke(bad.project, ['--since', '2026-11-15', '--until', '2026-11-22']);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /modelClasses\.gpt-6\.1-terra/);
  assert.throws(() => validate({ name: 'x', version: '1.0.0', components: {}, modelClasses: { 'gpt-6.1-terra': 'huge' } }), /modelClasses\.gpt-6\.1-terra/);
  assert.throws(() => validate({ name: 'x', version: '1.0.0', components: {}, modelClasses: ['frontier'] }), /modelClasses must be an object/);
  validate({ name: 'x', version: '1.0.0', components: {}, modelClasses: { 'gpt-6.1-terra': 'mid' } });

  const f = fixture('refusals');
  const step = ['--step', 'hornbook-task.review'];
  for (const [args, error] of [
    [['--view', 'effort-ladder', ...step, '--model', OPUS, '--by', 'day'], /--by and --change cannot be combined with --view/],
    [['--view', 'effort-ladder', ...step, '--model', OPUS, '--change', 'date:2026-11-15'], /cannot be combined with --view/],
    [[...step], /--step needs --view/],
    [['--model', OPUS], /--model needs --view/],
    [['--class', 'frontier'], /--class needs --view/],
    [['--view', 'effort-ladder', ...step], /needs --model/],
    [['--view', 'effort-ladder', '--model', OPUS], /needs --step/],
    [['--view', 'effort-ladder', ...step, '--model', OPUS, '--class', 'frontier'], /does not take --class/],
    [['--view', 'class-ladder', ...step, '--model', OPUS], /does not take --model/],
    [['--view', 'provider', ...step], /needs --class/],
    [['--view', 'provider', ...step, '--class', 'huge'], /--class must be/],
    [['--view', 'provider', ...step, '--class', 'mid', '--model', OPUS], /does not take --model/],
    [['--view', 'sideways', ...step], /--view must be/],
    [['--view', 'class-ladder', '--step', 'review'], /--step must be/],
    [['--view', 'effort-ladder', ...step, '--model', 'opus'], /--model must be/],
  ]) {
    const refused = invoke(f.project, args);
    assert.notEqual(refused.status, 0, args.join(' '));
    assert.equal(refused.stdout, '', args.join(' '));
    assert.match(refused.stderr, error, args.join(' '));
  }
});

test('DH-1428 reviewer findings: each row takes the cohort of its receipt\'s run, and a receipt with no run is unknown', () => {
  const f = fixture('reviewer-cohorts', { releases: false });
  retainRelease(f.state, 'rel-a', { 'hornbook-groom': { 'grill-structure': binding('claude', 'claude-opus-5-5', 'high') } });
  retainRelease(f.state, 'rel-b', { 'hornbook-groom': { 'grill-structure': binding('codex', 'gpt-6.2-sol', 'high') } });
  const groom = { workflow: 'hornbook-groom', nodes: { 'grill-structure-r1': 'completed' } };
  f.run('groom-a', '2026-11-16T08:00:00Z', { ...groom, release: 'rel-a' });
  f.run('groom-b', '2026-11-17T08:00:00Z', { ...groom, release: 'rel-b' });
  const ledger = stubLedger([{ id: 'APP-1', criteria: 1, doneAt: ns('2026-11-20') }]);
  const actor = { id: 'codex:review', kind: 'agent', host: 'codex', session: 's', model: 'm' };
  const grill = (file, at, extra) => ({ file, task: 'APP-1', type: 'grill', at, actor, role: 'coordinator', harness: 'h', taskVersion: 'v1',
    findings: [{ id: 'F1', severity: 'blocker', text: 't' }, { id: 'F2', severity: 'nit', text: 't' }], ...extra });
  ledger.tipModel.receipts.set('APP-1', [
    grill('receipts/APP-1/a.json', '2026-11-16T09:00:00Z', { run: 'groom-a', node: 'grill-structure-r1' }),
    grill('receipts/APP-1/b.json', '2026-11-17T09:00:00Z', { run: 'groom-b', node: 'grill-structure-r2' }),
    grill('receipts/APP-1/c.json', '2026-11-17T10:00:00Z', {}),
  ]);
  const sources = withLedger(f.project, sourcesOf(f.project), ledger);
  const window = cohortWindow(sources, [ns('2026-11-15'), ns('2026-11-22')]);
  const rows = window.rows.filter((r) => r.measureId === 'quality.reviewer_findings');
  const cohortOf = (run) => sources.cohorts.ofRun(run);
  assert.notEqual(cohortOf('groom-a'), cohortOf('groom-b'));
  assert.deepEqual(rows.map((r) => [r.cohort, r.dimensions.reviewer, r.eligibleCount]).sort(),
    [[cohortOf('groom-a'), 'grill-structure', 1], [cohortOf('groom-b'), 'grill-structure', 1], ['unknown', 'unknown', 1]].sort());
});

test('profiled builds and launches use verified historical variants across both windows', (t) => {
  const f = fixture('profiled');
  const release = 'rel-frontier', workflow = 'hornbook-task';
  const dir = path.join(f.state, 'releases', release);
  const file = path.join(dir, 'release.json');
  const defaults = JSON.parse(fs.readFileSync(file));
  const profiles = [];
  function retain(id, steps) {
    const folder = path.join(dir, 'provider-profiles', id);
    fs.mkdirSync(folder, { recursive: true });
    const yaml = path.join(folder, workflow + '.yaml');
    fs.writeFileSync(yaml, 'nodes:\n' + Object.entries(steps).map(([name, b]) =>
      `  - id: ${name}\n    provider: ${b.provider}\n    model: ${b.model}\n    effort: ${b.effort}\n    prompt: café\n`).join(''));
    const variant = hashFile(yaml);
    profiles.push({ id, variants: { [workflow]: variant }, models: { [workflow]: steps } });
    return { id, workflow, variant, source: sha256(fs.readFileSync(yaml, 'utf8')) };
  }
  const profile = retain('codex-builds', buildMapping('codex', 'gpt-6.3-astra', { work: 'low', review: 'high' }));
  const claude = retain('personal', defaults.archon.models[workflow]);
  const providerProfiles = { runtime: 'profile-selection', profiles };
  write(file, { ...defaults, providerProfiles });
  const roster = path.join(dir, 'provider-profiles.json');
  write(roster, providerProfiles);
  const now = '2026-11-16T08:00:00Z';
  const launch = (run, selection = profile) => fs.appendFileSync(path.join(f.state, 'runs.jsonl'), JSON.stringify({ run, launch: true, at: now, workflow, release, profile: selection }) + '\n');
  launch('pending');
  launch('no-proof', null);
  f.run('no-proof-build', now);
  const text = fs.readFileSync(path.join(dir, 'provider-profiles', profile.id, workflow + '.yaml'), 'utf8');
  const override = { ...profile, source: sha256(text.replaceAll('effort: low', 'effort: medium')) };
  launch('changed', override);
  launch('changed-build', override);
  f.run('changed-build', now, { verdict: 'blocked', record: { profile: { ...profile, source: undefined } } });
  f.run('changed-record', now, { record: { profile: override } });
  launch('host');
  f.run('host', now);
  f.run('previous', '2026-11-10T08:00:00Z', { task: 'DH-2', record: { profile } });
  f.run('new', now, { record: { provenance: { release, profile, task: 'Backlog task DH-1 title' },
    bindings: { implement: { provider: 'codex', requestedModel: 'gpt-6.3-astra', effort: 'low' } } } });
  f.run('other', now, { record: { profile: claude } });
  f.run('bad', now, { record: { profile: { ...profile, variant: claude.variant } } });
  f.run('missing', now, { record: { profile: { id: profile.id } } });
  f.run('binding', now, { record: { profile, bindings: { 'review-r1': { effort: 'low' } } } });
  launch('conflict');
  f.run('conflict', now, { record: { profile: claude } });
  const read = fs.readFileSync;
  let reads = 0;
  t.mock.method(fs, 'readFileSync', (name, ...args) => {
    if (name === roster) reads++;
    return read(name, ...args);
  });
  const sources = sourcesOf(f.project);
  const astra = key('codex/gpt-6.3-astra', 'low', 'high');
  assert.equal(sources.cohorts.ofRun('new'), astra);
  assert.equal(sources.cohorts.ofRun('pending'), astra);
  assert.equal(sources.cohorts.taskCohort('DH-1'), astra);
  assert.equal(reads, 1);
  assert.deepEqual(['no-proof', 'no-proof-build', 'changed', 'changed-build', 'changed-record']
    .map(id => sources.cohorts.ofRun(id)), Array(5).fill('unknown'));
  const { current, previous } = metricsReport([{ project: f.project, sources }], metricWindows(range)).projects[0];
  assert.equal(total(previous, 'runs.count', astra).value, 1);
  assert.equal(total(current, 'runs.count', astra).value, 2);
  assert.equal(total(current, 'runs.count', FRONTIER).value, 1);
  assert.equal(total(current, 'runs.count', 'unknown').value, 7);
  const ledger = stubLedger([{ id: 'DH-2', criteria: 1, doneAt: ns('2026-11-17') }]);
  const completed = cohortWindow({ ...sources, ledger }, metricWindows(range).current);
  assert.equal(total(completed, 'flow.throughput', astra).value, 1);
  write(roster, {});
  assert.equal(sourcesOf(f.project).cohorts.ofRun('previous'), 'unknown');
});

test('DH-2885 a workflow file no run selected is checked against its bytes but not parsed, so it costs no other run its cohort', () => {
  const f = fixture('unused-profile');
  const release = 'rel-frontier', workflow = 'hornbook-task', now = '2026-11-16T08:00:00Z';
  const dir = path.join(f.state, 'releases', release);
  const file = path.join(dir, 'release.json');
  const yamlOf = (id) => path.join(dir, 'provider-profiles', id, `${workflow}.yaml`);
  const mappings = { astra: buildMapping('codex', 'gpt-6.3-astra', { work: 'low', review: 'high' }), opus: buildMapping('claude', 'claude-opus-5-5'), unused: buildMapping('claude', 'claude-haiku-5-5') };
  const profiles = Object.entries(mappings).map(([id, steps]) => {
    fs.mkdirSync(path.dirname(yamlOf(id)), { recursive: true });
    fs.writeFileSync(yamlOf(id), 'nodes:\n' + Object.entries(steps).map(([name, b]) => `  - id: ${name}\n    provider: ${b.provider}\n    model: ${b.model}\n    effort: ${b.effort}\n    prompt: x\n`).join(''));
    // The unused profile's recorded models are not those of its file.
    return { id, variants: { [workflow]: hashFile(yamlOf(id)) }, models: { [workflow]: id === 'unused' ? mappings.astra : steps } };
  });
  const providerProfiles = { runtime: 'profile-selection', profiles };
  write(file, { ...JSON.parse(fs.readFileSync(file)), providerProfiles });
  write(path.join(dir, 'provider-profiles.json'), providerProfiles);
  for (const { id, variants } of profiles.slice(0, 2)) f.run(id, now, { record: { profile: { id, workflow, variant: variants[workflow] } } });
  const cohorts = () => { const s = sourcesOf(f.project); return ['astra', 'opus'].map((id) => s.cohorts.ofRun(id)); };
  assert.deepEqual(cohorts(), [key('codex/gpt-6.3-astra', 'low', 'high'), FRONTIER]);
  fs.appendFileSync(yamlOf('unused'), '# changed\n');
  assert.deepEqual(cohorts(), ['unknown', 'unknown'], 'a file whose bytes changed makes the release\'s profiles unverifiable');
});

// --- DH-2925: a run whose changed effort is proven, the cost of a finished task, and one size class -------------------

const WORKFLOW = 'hornbook-task', DAY2 = '2026-11-16T08:00:00Z';
// A built workflow: implement is a loop step, so it takes the workflow's own effort, as `top` names it.
const builtText = (steps, top) => `${top ? `effort: ${top}\n` : ''}nodes:\n${Object.entries(steps).map(([name, b]) => `  - id: ${name === 'implement' ? name : `${name}-r1`}
    provider: ${b.provider}
    model: ${b.model}
${name === 'implement' && top ? '    loop:\n      prompt: x\n      max_iterations: 3\n' : `    effort: ${b.effort}\n    prompt: x\n`}`).join('')}`;
// Retains a release whose one profile, `work`, has the given compiled text; returns that text and the selection a launch records.
function profiled(f, release, steps, top) {
  retainRelease(f.state, release, { [WORKFLOW]: steps });
  const dir = path.join(f.state, 'releases', release), yaml = path.join(dir, 'provider-profiles', 'work', `${WORKFLOW}.yaml`);
  const text = builtText(steps, top);
  fs.mkdirSync(path.dirname(yaml), { recursive: true });
  fs.writeFileSync(yaml, text);
  const providerProfiles = { runtime: 'profile-selection', profiles: [{ id: 'work', variants: { [WORKFLOW]: hashFile(yaml) }, models: { [WORKFLOW]: steps } }] };
  write(path.join(dir, 'release.json'), { ...JSON.parse(fs.readFileSync(path.join(dir, 'release.json'))), providerProfiles });
  write(path.join(dir, 'provider-profiles.json'), providerProfiles);
  return { text, select: (launched) => ({ id: 'work', workflow: WORKFLOW, variant: hashFile(yaml), source: sha256(launched) }) };
}
const levels = (work, review) => ({ 'implement': { effort: work }, 'review-r1': { effort: review } });

test('DH-2925 a run whose changed effort the launched text proves counts under the setup it really had', () => {
  const f = fixture('proven-effort', { releases: false });
  const { text, select } = profiled(f, 'rel-p', buildMapping('claude', 'claude-opus-5-5', { work: 'high', review: 'high' }), 'high');
  const lowered = rewriteEffort(text, { from: 'high', to: 'medium' });
  f.run('unchanged', DAY2, { release: 'rel-p', record: { profile: select(text), bindings: levels('high', 'high') } });
  f.run('lowered', DAY2, { release: 'rel-p', record: { profile: select(lowered), bindings: levels('medium', 'high') } });
  f.run('other-text', DAY2, { release: 'rel-p', record: { profile: select(`${lowered}# edited\n`), bindings: levels('medium', 'high') } });
  f.run('other-level', DAY2, { release: 'rel-p', record: { profile: select(lowered), bindings: levels('high', 'high') } });
  const { cohorts } = sourcesOf(f.project);
  assert.deepEqual(['unchanged', 'lowered', 'other-text', 'other-level'].map(cohorts.ofRun),
    [key(OPUS, 'high', 'high'), key(OPUS, 'medium', 'high'), 'unknown', 'unknown']);
});

test('DH-2925 a retained text with only step levels is proof when every recorded step level equals it', () => {
  const f = fixture('step-levels', { releases: false });
  const { select } = profiled(f, 'rel-s', buildMapping('codex', 'gpt-6.3-astra', { work: 'low', review: 'high' }));
  const record = (bindings) => ({ release: 'rel-s', record: { profile: select('another text'), ...(bindings && { bindings }) } });
  f.run('equal', DAY2, record(levels('low', 'high')));
  f.run('different', DAY2, record(levels('medium', 'high')));
  f.run('not-recorded', DAY2, record());
  const { cohorts } = sourcesOf(f.project);
  assert.deepEqual(['equal', 'different', 'not-recorded'].map(cohorts.ofRun), [key('codex/gpt-6.3-astra', 'low', 'high'), 'unknown', 'unknown']);
});

test('DH-2925 a run without a profile counts under its changed effort when its steps recorded the same levels', () => {
  const f = fixture('no-profile-effort', { releases: false });
  const steps = buildMapping('claude', 'claude-opus-5-5', { work: 'high', review: 'high' });
  retainRelease(f.state, 'rel-n', { [WORKFLOW]: steps }, { effort: 'high' });
  const yaml = workflowFile(path.join(f.state, 'releases', 'rel-n'), WORKFLOW);
  fs.mkdirSync(path.dirname(yaml), { recursive: true });
  fs.writeFileSync(yaml, builtText(steps, 'high'));
  const run = (id, effort, effortSource, bindings) => f.run(id, DAY2, { release: 'rel-n', record: { ...(bindings && { bindings }),
    provenance: { release: 'rel-n', effort, effortSource, releaseEffort: 'high' } } });
  run('economy', 'medium', 'economy', levels('medium', 'high'));
  run('card', 'max', 'task APP-1', levels('max', 'max'));
  run('project', 'high', 'manifest', levels('high', 'high'));
  run('disagrees', 'medium', 'economy', levels('high', 'high'));
  run('no-levels', 'medium', 'economy');
  const { cohorts } = sourcesOf(f.project);
  assert.deepEqual(['economy', 'card', 'project', 'disagrees', 'no-levels'].map(cohorts.ofRun),
    [key(OPUS, 'medium', 'high'), key(OPUS, 'max', 'max'), key(OPUS, 'high', 'high'), 'unknown', 'unknown']);
});

test('DH-2925 a view puts two levels side by side with the tokens and minutes of a finished task, for one size class', () => {
  const f = fixture('per-task', { releases: false });
  const { text, select } = profiled(f, 'rel-p', buildMapping('claude', 'claude-opus-5-5', { work: 'high', review: 'high' }), 'high');
  const lowered = rewriteEffort(text, { from: 'high', to: 'medium' });
  let hour = 0;
  // Each build takes one minute; `input` is its input tokens, null for a build whose record holds none.
  const build = (task, launched, input, verdict = 'passed') => f.run(`${task}-${hour}`, `2026-11-16T${String(hour++).padStart(2, '0')}:00:00Z`, { task, release: 'rel-p', verdict,
    record: { profile: select(launched), bindings: launched === text ? levels('high', 'high') : levels('medium', 'high'), ...(input && { tokens: { run: { input, cacheRead: 10, output: 5 } } }) } });
  build('APP-1', text, 100, 'blocked');
  build('APP-1', text, 200);
  build('APP-2', text, 500);
  build('APP-3', lowered, 60);
  build('APP-4', lowered, 900, 'blocked');
  build('APP-5', lowered, 40);
  build('APP-5', text, 40);
  build('APP-6', text, null);
  build('APP-7', text, 7000);
  build('APP-8', `${text}# edited\n`, 1);
  const ledger = stubLedger(Array.from({ length: 8 }, (_, i) => ({ id: `APP-${i + 1}`, criteria: i === 6 ? 9 : 1, doneAt: ns('2026-11-17') })));
  const sources = withLedger(f.project, sourcesOf(f.project), ledger);
  const view = (size) => viewReport([{ project: f.project, sources }], metricWindows(range),
    parseView({ view: 'provider', step: 'hornbook-task.implement', class: 'frontier', ...(size && { size }) }));
  const small = view('S'), [p] = small.projects;
  const tokens = (input, cacheRead, output, sampleSize) => ({ input: { value: input, sampleSize }, cacheRead: { value: cacheRead, sampleSize }, output: { value: output, sampleSize } });
  assert.deepEqual(p.columns.map((c) => [c.column, c.runs, c.perTask]), [
    // APP-1 needed two builds and both count; APP-6 has no token figure, so only its minute counts.
    [`${OPUS} high`, 5, { tasks: 3, tokens: tokens(400, 15, 7.5, 2), minutes: { value: 4 / 3, sampleSize: 3 } }],
    // APP-4 is not finished, and APP-5 was built at both levels.
    [`${OPUS} medium`, 3, { tasks: 1, tokens: tokens(60, 10, 5, 1), minutes: { value: 1, sampleSize: 1 } }],
  ]);
  assert.deepEqual(p.excluded, { unknownRuns: 1, outsideRuns: 0, unknownTasks: 1, mixedTasks: 1, otherSizeRuns: 1 });
  const lines = formatView(small).split('\n');
  assert.match(lines[0], /provider view within class frontier of hornbook-task\.implement, tasks of size S only \|/);
  assert.ok(lines.some((l) => l.startsWith('Left out | ') && l.includes('1 mixed tasks') && l.endsWith('1 runs of tasks of another or unknown size')));
  assert.ok(lines.some((l) => l.startsWith('Column | ') && l.endsWith('Finished tasks | Tokens per finished task | Active minutes per finished task')));
  assert.ok(lines.some((l) => l.startsWith(`${OPUS} high | `) && l.endsWith(' | 3 | input 400 (n=2), cacheRead 15 (n=2), output 7.5 (n=2) | 1.3 (n=3)')));
  // Without --size the large task joins its column and nothing is left out for its size.
  const [every] = view().projects;
  assert.deepEqual([every.columns[0].runs, every.columns[0].perTask.tasks, Object.keys(every.excluded)],
    [6, 4, ['unknownRuns', 'outsideRuns', 'unknownTasks', 'mixedTasks']]);
});

test('DH-2925 --size takes S, M, L or XL, and only with --view', () => {
  const f = fixture('size-option');
  const args = ['--view', 'class-ladder', '--step', 'hornbook-task.implement'];
  assert.equal(JSON.parse(succeeds(invoke(f.project, [...args, '--size', 'M', '--json'])).stdout).size, 'M');
  for (const [bad, error] of [[[...args, '--size', 'small'], /--size must be S, M, L, XL/], [['--size', 'S'], /--size needs --view/]]) {
    const refused = invoke(f.project, bad);
    assert.notEqual(refused.status, 0);
    assert.match(refused.stderr, error);
  }
  const elsewhere = spawnSync(process.execPath, [CLI, 'runs', '--size', 'S'], { cwd: f.project, encoding: 'utf8', windowsHide: true });
  assert.notEqual(elsewhere.status, 0);
  assert.match(elsewhere.stderr, /unknown option '--size'/i);
});
