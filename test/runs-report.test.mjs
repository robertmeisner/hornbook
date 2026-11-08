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
    const run = (...args) => spawnSync(process.execPath, [cli, '--project', dir, 'runs', 'report', '--end', '2026-11-07', ...args], { encoding: 'utf8', env: { ...process.env, PATH: '' } });
    const result = run('--json'); assert.equal(result.status, 0, result.stderr);
    const data = JSON.parse(result.stdout); assert.equal(data.notReported, 1); assert.equal(data.unreadableLines, 1);
    const task = data.rows.find(r => r.workflow === 'harness-task'); assert.equal(task.runs, 2); assert.equal(task.passedFirstTime, 1); assert.equal(task.rounds.value, 1.5); assert.equal(task.input.value, 20);
    assert.equal(data.steps.filter(s => s.step === 'write').length, 2); assert.ok(data.steps.some(s => s.step === 'no binding recorded'));
    assert.match(run().stdout, /no binding recorded/); assert.equal(fs.readFileSync(path.join(dir, '.harness/runs.jsonl'), 'utf8'), before);
    assert.equal(run('--days', '0').status, 1); assert.equal(run('--end', 'bad').status, 1);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
