import assert from 'node:assert/strict';
import cp, { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
import test from 'node:test';
import { formatMetrics, metricsReport, metricWindows, readMetricSources } from '../src/metrics.mjs';
import { accounting } from '../src/costs.mjs';
import { costMeasures } from '../src/metrics-costs.mjs';
import { TEST_TMP } from './temp-root.mjs';

const CLI = path.resolve('bin/hb.mjs');
const range = { since: '2026-11-01T12:00Z', until: '2026-11-04T12:00Z' };
const write = (file, value) => fs.writeFileSync(file, JSON.stringify(value));
function fixture(name, layout = '.hornbook') {
  const project = path.join(TEST_TMP, name);
  const state = path.join(project, layout);
  fs.mkdirSync(state, { recursive: true });
  const journal = path.join(state, 'runs.jsonl');
  fs.writeFileSync(journal, '');
  const append = (row) => fs.appendFileSync(journal, `${JSON.stringify(row)}\n`);
  let n = 0;
  function run(id, startedAt, record = {}, journalRow = {}, workflow = 'hornbook-task') {
    const artifacts = path.join(project, 'artifacts', String(n++));
    fs.mkdirSync(artifacts, { recursive: true });
    write(path.join(artifacts, 'run-record.json'), { run: id, workflow, startedAt, ...record });
    append({ run: id, workflow, artifacts, verdict: 'passed', ...journalRow });
  }
  return { project, append, run };
}
const report = (project, by) => metricsReport([{ project, sources: readMetricSources(project) }], metricWindows({ ...range, by }), by);
const pick = (window, measureId, fields = ['value', 'sampleSize', 'eligibleCount']) =>
  window.rows.filter((r) => r.measureId === measureId).map((r) => [r.dimensions, ...fields.map((f) => r[f])]);
const node = (id, fields = {}) => ({ node: id, state: 'completed', use: 'reported', input: null, cacheRead: null, nonCached: null,
  output: null, costUsd: null, includedIn: null, ...fields });
const totals = (input, costUsd = null) => ({ tokens: { run: { input, cacheRead: 0, output: 1, costUsd } } });

// A ledger branch with the given receipts at origin's tracking ref, as a fetch leaves it.
function ledger(project, receipts) {
  const source = `${project}-ledger`;
  for (const [file, value] of Object.entries(receipts)) {
    fs.mkdirSync(path.dirname(path.join(source, file)), { recursive: true });
    write(path.join(source, file), value);
  }
  const env = { ...process.env, GIT_INDEX_FILE: `${project}-index`, GIT_AUTHOR_NAME: 'Fixture', GIT_AUTHOR_EMAIL: 'fixture@example.invalid',
    GIT_COMMITTER_NAME: 'Fixture', GIT_COMMITTER_EMAIL: 'fixture@example.invalid' };
  const git = (...args) => {
    const result = spawnSync('git', args, { cwd: project, encoding: 'utf8', env, windowsHide: true });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
  git('init', '-q');
  git('--work-tree', source, 'add', '-A');
  git('update-ref', 'refs/remotes/origin/hb/backlog', git('commit-tree', git('write-tree'), '-m', 'ledger'));
}
// The kept ledger replay (DH-1925), the metrics run reads (DH-1924) and the folders their saves create are the read's only allowed writes.
const kept = [path.join('.git', 'hb'), path.join('.git', 'hb', 'cache'), path.join('.git', 'hb', 'cache', 'history-replay-1.json'), path.join('.git', 'hb', 'cache', 'metrics-runs-1.json')];
const snapshot = (dir) => fs.readdirSync(dir, { recursive: true, withFileTypes: true }).map((e) => {
  const file = path.join(e.parentPath, e.name);
  return [path.relative(dir, file), e.isFile() ? fs.readFileSync(file).toString('hex') : null];
}).filter(([rel]) => !kept.includes(rel)).sort();

test('metrics validates receipt folders without listing the ledger again', () => {
  const f = fixture('receipt-folders');
  f.run('misplaced', range.since, totals(10));
  ledger(f.project, { 'receipts/APP-1/run.json': { type: 'run', task: 'APP-2', run: 'misplaced' } });
  const commands = [];
  const original = cp.spawnSync;
  cp.spawnSync = function spawnSync(command, args, options) {
    if (command === 'git') commands.push(args);
    return original.call(this, command, args, options);
  };
  syncBuiltinESMExports();
  try {
    const { runs, coverage } = readMetricSources(f.project);
    assert.deepEqual(coverage.receipts, { status: 'readable', invalid: 1 });
    assert.equal(runs[0].usage.task, null);
    assert.ok(commands.some(args => args[0] === 'log' && args.includes('--raw')));
    assert.deepEqual(commands.filter(args =>
      (args[0] === 'ls-tree' && args.includes('-r') && args.includes(coverage.ledger.tip)) ||
      (args[0] === 'log' && args.includes('--diff-filter=A') && args.includes('receipts'))), []);
  } finally {
    cp.spawnSync = original;
    syncBuiltinESMExports();
  }
});

test('task fixture groups input by task and UTC day, scoped per project, with missing and conflicting links unattributed', () => {
  const a = fixture('project-a');
  a.append({ run: 'launch-linked', workflow: 'hornbook-task', task: 'APP-1' });
  a.run('launch-linked', '2026-11-02T07:00:00Z', totals(100), { verdict: 'blocked' });
  a.run('launch-linked', '2026-11-02T07:00:00Z', totals(100));
  a.run('receipt-only', '2026-10-30T09:00:00Z', totals(40));
  a.run('no-link', '2026-11-01T13:00:00Z', totals(5));
  a.append({ run: 'conflict', workflow: 'hornbook-task', deliveryLaunch: { task: 'APP-1' } });
  a.run('conflict', '2026-11-02T09:00:00Z', { ...totals(6), provenance: { task: 'Backlog task APP-2 (version 1)' } });
  ledger(a.project, {
    'receipts/APP-1/run.json': { type: 'run', task: 'APP-1', run: 'receipt-only' },
    'receipts/APP-1/review.json': { type: 'review', task: 'APP-1', run: 'receipt-only' },
    'receipts/APP-9/run.json': { type: 'run', task: 'APP-9', run: 'b-run' },
  });
  const b = fixture('project-b', '.harness');
  b.run('b-run', '2026-11-03T10:00:00Z', { ...totals(60), provenance: { task: 'APP-1' } });
  const before = snapshot(a.project);
  const cli = (...args) => spawnSync(process.execPath, [CLI, 'metrics', '--since', range.since, '--until', range.until, '--by', 'day',
    '--project', a.project, '--project', b.project, ...args], { cwd: a.project, encoding: 'utf8', windowsHide: true });
  const json = cli('--json');
  assert.equal(json.status, 0, json.stderr);
  const [pa, pb] = JSON.parse(json.stdout).projects;
  assert.deepEqual(snapshot(a.project), before);
  assert.deepEqual(pa.coverage.receipts, { status: 'readable', invalid: 0 });
  const day = (date, next) => ({ since: date === '2026-11-01' ? '2026-11-01T12:00:00.000Z' : `${date}T00:00:00.000Z`, until: `${next}T00:00:00.000Z` });
  assert.deepEqual(pick(pa.current, 'task.input'), [
    [{}, 111, 3, 3], [{ task: 'APP-1' }, 100, 1, 1], [{ task: null }, 11, 2, 2],
    [day('2026-11-01', '2026-11-02'), 5, 1, 1], [{ task: null, ...day('2026-11-01', '2026-11-02') }, 5, 1, 1],
    [day('2026-11-02', '2026-11-03'), 106, 2, 2], [{ task: 'APP-1', ...day('2026-11-02', '2026-11-03') }, 100, 1, 1],
    [{ task: null, ...day('2026-11-02', '2026-11-03') }, 6, 1, 1],
  ]);
  assert.deepEqual(pick(pa.previous, 'task.input'), [
    [{}, 40, 1, 1], [{ task: 'APP-1' }, 40, 1, 1],
    [day('2026-10-30', '2026-10-31'), 40, 1, 1], [{ task: 'APP-1', ...day('2026-10-30', '2026-10-31') }, 40, 1, 1],
  ]);
  assert.deepEqual(pb.coverage.receipts, { status: 'missing', invalid: 0 });
  assert.deepEqual(pick(pb.current, 'task.input'), [
    [{}, 60, 1, 1], [{ task: 'APP-1' }, 60, 1, 1],
    [day('2026-11-03', '2026-11-04'), 60, 1, 1], [{ task: 'APP-1', ...day('2026-11-03', '2026-11-04') }, 60, 1, 1],
  ]);
  const text = cli();
  assert.equal(text.status, 0, text.stderr);
  assert.match(text.stdout, /^task\.input \| Task \| APP-1 \| 100 \| 1 \| 1 \| complete \| – \| –$/m);
  assert.match(text.stdout, /^task\.input \| Task, UTC bucket \| unattributed, 2026-11-02T00:00:00\.000Z to 2026-11-03T00:00:00\.000Z \| 6 \| 1 \| 1 \| complete \| – \| –$/m);
  assert.match(text.stdout, /^Input tokens by task \(task\.input\) \| .* \| Unit tokens \|/m);
  assert.deepEqual(snapshot(a.project), before);
});

const loopNodes = [
  node('refine', { input: 120, cacheRead: 20, nonCached: 100, output: 9, costUsd: 0.5 }),
  node('refine', { input: 120, cacheRead: 20, nonCached: 100, output: 9, costUsd: 0.5 }),
  node('refine.draft', { input: 70, cacheRead: 10, nonCached: 60, output: 4, costUsd: 0.25, includedIn: 'refine' }),
  node('priced', { use: 'unknown', costUsd: 0.25 }),
  node('bash', { use: 'none' }),
];

test('loop fixture accounts outermost steps per field and shows runs without a node inventory as unknown coverage', () => {
  const f = fixture('loop');
  f.run('loop', '2026-11-02T00:00:00Z', { tokens: { run: {}, nodes: loopNodes } }, {}, 'harness-groom');
  const step = (fields) => ({ workflow: 'hornbook-groom', ...fields });
  const expected = { input: [120, null], cacheRead: [20, null], nonCached: [100, null], output: [9, null], usd: [0.5, 0.25] };
  let { current } = report(f.project).projects[0];
  for (const [field, [loop, priced]] of Object.entries(expected)) {
    assert.deepEqual(pick(current, `step.${field}`).slice(1), [
      [step({ node: 'priced' }), priced, priced === null ? 0 : 1, 1], [step({ node: 'refine' }), loop, 1, 1],
    ], field);
  }
  // AC 5: one run of the same workflow has no node inventory.
  f.run('no-inventory', '2026-11-02T01:00:00Z', totals(7), {}, 'hornbook-groom');
  const result = JSON.parse(JSON.stringify(report(f.project)));
  current = result.projects[0].current;
  const cover = ['value', 'sampleSize', 'eligibleCount', 'unavailableInventories'];
  assert.deepEqual(pick(current, 'step.input', cover), [
    [{}, 120, 1, null, 1], [step({ node: 'priced' }), null, 0, null, 1], [step({ node: 'refine' }), 120, 1, null, 1],
  ]);
  assert.deepEqual(pick(current, 'model.usd', cover), [[{}, 0.75, 2, null, 1], [{ provider: null, model: null, effort: null }, 0.75, 2, null, 1]]);
  const text = formatMetrics(result);
  assert.match(text, /^step\.input \| Step \| hornbook-groom refine \| 120 \| 1 \| unknown \| partial \| – \| 1$/m);
  assert.match(text, /^model\.usd \| Model \| unattributed \| 0\.75 \| 2 \| unknown \| partial \| – \| 1$/m);
  f.run('malformed', '2026-11-02T02:00:00Z', { tokens: { nodes: [{ node: 'x' }] } }, {}, 'hornbook-groom');
  assert.equal(report(f.project).projects[0].current.rows.find((r) => r.measureId === 'step.input').unavailableInventories, 2);
});

test('bindings fixture attributes outermost nodes to provider, requested model and effort, else unattributed', () => {
  const f = fixture('bindings');
  const bind = (provider, requestedModel, effort) => ({ provider, requestedModel, resolvedModel: null, effort });
  f.run('bindings', '2026-11-02T00:00:00Z', {
    tokens: { nodes: [
      node('draft', { input: 30, cacheRead: 0, output: 1 }), node('review', { input: 40, cacheRead: 5, output: 2 }),
      node('check', { input: 10, cacheRead: 0, output: 3 }),
      node('loop', { input: 120, cacheRead: 0, output: 4, costUsd: 0.5 }),
      node('loop.step', { input: 50, cacheRead: 0, output: 1, costUsd: 0.2, includedIn: 'loop' }),
    ] },
    bindings: { draft: bind('claude', 'opus', 'high'), review: bind('claude', 'opus', 'medium'), check: bind('codex', 'gpt', 'high'),
      loop: bind('claude', null, 'high'), 'loop.step': bind('claude', 'opus', 'high') },
  });
  const { current } = report(f.project).projects[0];
  const claude = (effort) => ({ provider: 'claude', model: 'opus', effort });
  const unattributed = { provider: null, model: null, effort: null };
  assert.deepEqual(pick(current, 'model.input').slice(1), [
    [claude('high'), 30, 1, 1], [claude('medium'), 40, 1, 1], [{ provider: 'codex', model: 'gpt', effort: 'high' }, 10, 1, 1], [unattributed, 120, 1, 1],
  ]);
  for (const field of ['cacheRead', 'nonCached', 'output']) assert.ok(pick(current, `model.${field}`).slice(1).every(([, , samples, eligible]) => samples === 1 && eligible === 1), field);
  assert.deepEqual(pick(current, 'model.usd').slice(1).map(([dims, value, samples, eligible]) => [dims.provider, value, samples, eligible]),
    [['claude', null, 0, 1], ['claude', null, 0, 1], ['codex', null, 0, 1], [null, 0.5, 1, 1]]);
});

test('USD rows are rounded to six decimals, without the binary noise a double sum carries', () => {
  const f = fixture('usd-noise');
  // Two provider totals already carrying double noise: the reported rows must be stable, comparable numbers.
  f.run('noisy', '2026-11-02T00:00:00Z', { ...totals(1, 8.566896100000001), provenance: { task: 'APP-5' } });
  f.run('noisier', '2026-11-02T01:00:00Z', { ...totals(1, 50.13932600000001), provenance: { task: 'APP-6' } });
  const result = report(f.project);
  const { current } = result.projects[0];
  assert.deepEqual(pick(current, 'task.usd').map(([dims, value]) => [dims.task, value]), [
    [undefined, 58.706222], ['APP-5', 8.566896], ['APP-6', 50.139326],
  ]);
  assert.match(formatMetrics(result), /^task\.usd \| Task \| APP-6 \| 50\.139326 \| 1 \| 1 \| complete \| 0 \| –$/m);
  assert.doesNotMatch(JSON.stringify(result), /\d\.\d{7,}0*[1-9]/);
});

// DH-1223: a run record that accounting priced for DeepSeek reaches the task, step and model USD views as its table price.
test('a DeepSeek record gives the task, step and model views its priced USD, and the measure names the table price', () => {
  const f = fixture('deepseek-priced');
  const detail = { metadata: { total_tokens_in: 2_000_000, total_cache_read_tokens: 1_000_000, total_tokens_out: 1_000_000, total_cost_usd: 54.39 },
    nodes: [{ nodeId: 'review', state: 'completed', startedAt: '2026-11-02T02:00:00.000Z', durationMs: 1000,
      execution: { node: { id: 'review', kind: 'agent' }, binding: { provider: 'claude', model: { requested: 'deepseek-flash' } },
        spend: { tokens: { source: 'provider', value: { input: 2_000_000, cacheRead: 1_000_000, output: 1_000_000 } }, costUsd: { source: 'provider', value: 54.39 } } } }] };
  const tokens = accounting(detail);
  f.run('priced', '2026-11-02T02:00:00Z', { provenance: { task: 'APP-7' }, tokens, costUsd: tokens.run.costUsd, cliEstimateUsd: tokens.run.cliEstimateUsd,
    bindings: { review: { provider: 'claude', requestedModel: 'deepseek-flash', effort: 'high' } } });
  const { current } = report(f.project).projects[0];
  const only = (measureId) => pick(current, measureId).map(([dims, value, samples]) => [dims, value, samples]);
  assert.deepEqual(only('task.usd'), [[{}, 1.506, 1], [{ task: 'APP-7' }, 1.506, 1]]);
  assert.deepEqual(only('step.usd'), [[{}, 1.506, 1], [{ workflow: 'hornbook-task', node: 'review' }, 1.506, 1]]);
  assert.deepEqual(only('model.usd'), [[{}, 1.506, 1], [{ provider: 'claude', model: 'deepseek-flash', effort: 'high' }, 1.506, 1]]);
  assert.match(costMeasures['task.usd'].definition, /DeepSeek.*table price/);
});

// DH-1277: a resumed step filled from its transcript makes the step sum complete where Archon's run total is token-unknown.
test('a run Archon marks token-unknown takes its complete step sum, USD only when that sum has a number', () => {
  const f = fixture('unknown-total');
  const total = (input, costUsd) => ({ input, cacheRead: 10, nonCached: input - 10, output: 5, costUsd, steps: { reported: 1, unknown: 0 } });
  const unknownRun = (costUsd) => ({ input: null, cacheRead: null, output: null, costUsd, unknown: true });
  // The resumed node was filled from its transcript, so the complete sum stands for the run's tokens and USD.
  f.run('sum', '2026-11-02T00:00:00Z', {
    provenance: { task: 'APP-8' },
    tokens: { run: unknownRun(99), total: total(50, 2.5), nodes: [node('implement', { input: 50, cacheRead: 10, nonCached: 40, output: 5, costUsd: 2.5, via: 'transcript' })] },
    costUsd: 99,
  });
  // A complete sum with no USD keeps Archon's run USD.
  f.run('no-usd', '2026-11-02T01:00:00Z', {
    provenance: { task: 'APP-9' },
    tokens: { run: unknownRun(7), total: total(60, null), nodes: [node('implement', { input: 60, cacheRead: 10, nonCached: 50, output: 5 })] },
    costUsd: 7,
  });
  // A run without the unknown flag keeps Archon's own figures, even when its step sum differs.
  f.run('known', '2026-11-02T02:00:00Z', {
    provenance: { task: 'APP-10' },
    tokens: { run: { input: 7, cacheRead: 0, output: 2, costUsd: 3 }, total: total(999, 9), nodes: [node('implement', { input: 999, cacheRead: 10, nonCached: 989, output: 5 })] },
    costUsd: 3,
  });
  const { current } = report(f.project).projects[0];
  const byTask = (measure) => pick(current, measure).slice(1).map(([dims, value]) => [dims.task, value]);
  assert.deepEqual(byTask('task.input'), [['APP-8', 50], ['APP-9', 60], ['APP-10', 7]]);
  assert.deepEqual(byTask('task.output'), [['APP-8', 5], ['APP-9', 5], ['APP-10', 2]]);
  assert.deepEqual(byTask('task.usd'), [['APP-8', 2.5], ['APP-9', 7], ['APP-10', 3]]);
});

test('stopped-spend fixture adds a deduplicated outermost lower bound as a partial USD sample', () => {
  const f = fixture('stopped');
  const task = { provenance: { task: 'APP-4' } };
  f.run('legacy-total', '2026-11-02T00:00:00Z', { ...task, costUsd: 0.25 });
  f.run('zero-total', '2026-11-02T01:00:00Z', { ...task, stopped: 'spend limit', tokens: { run: { costUsd: 0 }, nodes: [node('a', { costUsd: 0.4 })] } });
  f.run('stopped', '2026-11-02T02:00:00Z', { ...task, stopped: 'spend limit', tokens: { run: { costUsd: null }, nodes: [
    node('loop', { use: 'unknown', costUsd: 0.5 }), node('loop.x', { use: 'unknown', costUsd: 0.25, includedIn: 'loop' }),
  ] } });
  f.run('stopped-legacy', '2026-11-02T03:00:00Z', { ...task, stopped: 'spend limit' }, { usd: 0.4, stopped: 'spend limit' });
  const { current } = report(f.project).projects[0];
  assert.deepEqual(pick(current, 'task.usd', ['value', 'sampleSize', 'eligibleCount', 'partialSamples', 'sourceCoverage']), [
    [{}, 0.75, 3, 4, 1, 'partial'], [{ task: 'APP-4' }, 0.75, 3, 4, 1, 'partial'],
  ]);
});
