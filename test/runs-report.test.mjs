import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';

const cli = path.resolve('bin/hb.mjs');
test('reports latest verdicts, missing values, rounds and bindings without writing', () => {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'runs-report-'));
  try {
    fs.mkdirSync(path.join(dir, '.harness'));
    const index = [];
    for (const [id, workflow, nodes, verdict, model] of [['a', 'harness-task', { 'review-r1': 'completed' }, 'passed', 'one'], ['b', 'harness-task', { 'review-r1': 'completed', 'review-r2': 'completed' }, 'passed', 'two'], ['c', 'harness-groom', { 'draft-r3': 'completed' }, 'blocked', null]]) {
      const artifacts = path.join(dir, id); fs.mkdirSync(artifacts);
      fs.writeFileSync(path.join(artifacts, 'run-record.json'), JSON.stringify({ workflow, nodes, startedAt: '2026-11-07T00:00:00Z', completedAt: '2026-11-07T00:01:00Z', ...(model && { bindings: { 'write-r1': { provider: 'p', requestedModel: model, effort: 'high' } }, tokens: { run: { input: 10, cacheRead: 4, output: 2 } }, costUsd: 1 }) }));
      index.push(JSON.stringify({ run: id, artifacts, workflow, verdict }));
    }
    index.push(JSON.stringify({ run: 'a', artifacts: path.join(dir, 'a'), workflow: 'harness-task', verdict: 'passed' }), JSON.stringify({ run: 'missing', verdict: 'paused' }), '{broken');
    fs.writeFileSync(path.join(dir, '.harness/runs.jsonl'), index.join('\n'));
    const before = fs.readFileSync(path.join(dir, '.harness/runs.jsonl'), 'utf8');
    const run = (...args) => spawnSync(process.execPath, [cli, '--project', dir, 'runs', 'report', '--end', '2026-11-07', ...args], { encoding: 'utf8', env: { ...process.env, PATH: '' }, windowsHide: true });
    const result = run('--json'); assert.equal(result.status, 0, result.stderr);
    const data = JSON.parse(result.stdout); assert.equal(data.notReported, 1); assert.equal(data.unreadableLines, 1);
    const task = data.rows.find(r => r.workflow === 'harness-task'); assert.equal(task.runs, 2); assert.equal(task.passedFirstTime, 1); assert.equal(task.rounds.value, 1.5); assert.equal(task.input.value, 20);
    assert.equal(data.steps.filter(s => s.step === 'write').length, 2); assert.ok(data.steps.some(s => s.step === 'no binding recorded'));
    assert.match(run().stdout, /no binding recorded/); assert.equal(fs.readFileSync(path.join(dir, '.harness/runs.jsonl'), 'utf8'), before);
    const badDays = run('--days', '0'); assert.equal(badDays.status, 1); assert.match(badDays.stderr, /0/);
    const badEnd = run('--end', 'bad'); assert.equal(badEnd.status, 1); assert.match(badEnd.stderr, /bad/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('UTC windows, coverage, first-time rules and malformed records', async () => {
  const { calculateReport, formatReport } = await import('../src/runs.mjs');
  const records = new Map(); const lines = [];
  const add = (id, workflow, day, verdict, extra = {}) => {
    lines.push(JSON.stringify({ run: id, workflow, verdict }));
    records.set(id, { workflow, startedAt: `${day}T23:59:00Z`, ...extra });
  };
  add('a', 'harness-task', '2026-11-05', 'blocked', { nodes: { 'review-r1': 'completed' } });
  lines.push(JSON.stringify({ run: 'a', workflow: 'harness-task', verdict: 'passed' }), JSON.stringify({ run: 'a', stopped: 'later non-verdict line' }));
  add('b', 'harness-task', '2026-11-05', 'passed', { completedAt: '2026-11-06T00:01:00Z', nodes: { 'review-r1': 'completed', 'review-r2': 'completed', 'review-r3': 'skipped' }, tokens: { run: { input: 100, cacheRead: 25, output: 10 } }, costUsd: 1.25, bindings: { 'write-r1': { provider: 'p', requestedModel: 'm', effort: 'high' }, 'write-r2': { provider: 'p', requestedModel: 'm', effort: 'high' } } });
  add('c', 'harness-task', '2026-11-05', 'paused');
  add('d', 'harness-task', '2026-11-05', 'passed');
  add('e', 'harness-groom', '2026-11-06', 'passed', { nodes: { 'draft-r1': 'completed', 'draft-r3': 'completed', 'draft-r4': 'failed' } });
  add('f', 'harness-groom', '2026-11-06', 'passed', { nodes: { 'draft-r1': 'completed' } });
  add('g', 'other', '2026-11-07', 'passed');
  add('outside', 'other', '2026-11-04', 'passed');
  lines.push(JSON.stringify({ run: 'missing', workflow: 'other', verdict: 'blocked' }), '{bad');
  const out = calculateReport(lines.join('\n'), records, { days: '3', now: new Date('2026-11-07T12:00:00Z') });
  assert.equal(out.first, '2026-11-05'); assert.equal(out.last, '2026-11-07');
  assert.equal(out.notReported, 1); assert.equal(out.unreadableLines, 1);
  const task = out.rows.find(r => r.workflow === 'harness-task');
  assert.equal(task.runs, 4); assert.equal(task.passed, 3); assert.equal(task.passedFirstTime, 1);
  assert.deepEqual(task.wallMs, { value: 120000, count: 1 }); assert.deepEqual(task.rounds, { value: 1.5, count: 2 });
  assert.deepEqual(task.usd, { value: 1.25, count: 1 }); assert.deepEqual(task.input, { value: 100, count: 1 });
  assert.deepEqual(task.cached, { value: 25, count: 1 }); assert.deepEqual(task.nonCached, { value: 75, count: 1 }); assert.deepEqual(task.output, { value: 10, count: 1 });
  const groom = out.rows.find(r => r.workflow === 'harness-groom'); assert.equal(groom.passedFirstTime, 1); assert.equal(groom.rounds.value, 2);
  const other = out.rows.find(r => r.workflow === 'other'); assert.equal(other.passedFirstTime, 1); assert.equal(other.rounds.value, null); assert.equal(other.usd.value, null);
  assert.equal(out.steps.find(s => s.step === 'write').runs, 1); assert.equal(out.steps.find(s => s.workflow === 'harness-task' && s.step === 'no binding recorded').runs, 3);
  const text = formatReport(out); assert.match(text, /120000 \(1 of 4 runs\)/); assert.match(text, /1\.25 \(1 of 4 runs\)/); assert.match(text, /–/);
  for (const days of ['0', '-1', '1.5', 'abc', '9007199254740992']) assert.throws(() => calculateReport('', new Map(), { days }), new RegExp(days.replace('.', '\\.')));
  for (const end of ['2026-02-30', 'bad']) assert.throws(() => calculateReport('', new Map(), { end }), new RegExp(end));
});

test('missing and corrupt records do not change project files or require Archon', async () => {
  const { report, formatReport } = await import('../src/runs.mjs');
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'empty-'));
  assert.equal(report(dir, { end: '2026-11-07' }).missing, true);
  assert.match(formatReport(report(dir, { end: '2026-11-07' })), /runs.jsonl missing/);
  const empty = spawnSync(process.execPath, [cli, '--project', dir, 'runs', 'report', '--end', '2026-11-07'], { encoding: 'utf8', windowsHide: true });
  assert.equal(empty.status, 0); assert.match(empty.stdout, /runs.jsonl missing/);
  fs.mkdirSync(path.join(dir, '.harness')); fs.mkdirSync(path.join(dir, 'broken'));
  fs.writeFileSync(path.join(dir, 'broken', 'run-record.json'), '{');
  fs.writeFileSync(path.join(dir, '.harness', 'runs.jsonl'), JSON.stringify({ run: 'x', verdict: 'passed', artifacts: path.join(dir, 'broken') }));
  const snapshot = () => fs.readdirSync(dir, { recursive: true, withFileTypes: true }).map(e => { const p = path.join(e.parentPath, e.name); return [path.relative(dir, p), e.isFile() ? fs.readFileSync(p, 'utf8') : null]; }).sort();
  const before = snapshot();
  const expected = report(dir, { end: '2026-11-07' }); assert.equal(expected.notReported, 1);
  const cliResult = spawnSync(process.execPath, [cli, '--project', dir, 'runs', 'report', '--end', '2026-11-07', '--json'], { encoding: 'utf8', env: { ...process.env, PATH: '' }, windowsHide: true });
  assert.equal(cliResult.status, 0, cliResult.stderr); assert.deepEqual(JSON.parse(cliResult.stdout), expected); assert.deepEqual(snapshot(), before);
});
