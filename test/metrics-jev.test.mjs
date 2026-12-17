// DH-2314: hb metrics counts each run's Jev advice requests and questions, per model cohort and never pooled.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { buildMapping, retainRelease } from './metrics-cohort-fixture.mjs';
import { TEST_TMP } from './temp-root.mjs';

const CLI = path.resolve(import.meta.dirname, '../bin/hb.mjs');
const write = (file, text) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); };
const key = (model, work, review) => `hornbook-task.fix=${model} ${work}; hornbook-task.implement=${model} ${work}; hornbook-task.review=${model} ${review}`;
const FRONTIER = key('claude/claude-opus-5-5', 'high', 'max'), LIGHT = key('claude/claude-haiku-5-5', 'medium', 'medium');

test('quality.jev_advice is reported once per cohort with that run\'s counts', () => {
  const project = fs.mkdtempSync(path.join(TEST_TMP, 'metrics-jev-'));
  const state = path.join(project, '.hornbook');
  write(path.join(state, 'active.json'), JSON.stringify({ release: 'rel-frontier', history: [] }));
  retainRelease(state, 'rel-frontier', { 'hornbook-task': buildMapping('claude', 'claude-opus-5-5') });
  retainRelease(state, 'rel-light', { 'hornbook-task': buildMapping('claude', 'claude-haiku-5-5', { work: 'medium', review: 'medium' }) });
  const journal = [];
  const run = (id, startedAt, release, requests) => {
    const artifacts = path.join(project, 'artifacts', id);
    write(path.join(artifacts, 'run-record.json'), JSON.stringify({
      run: id, workflow: 'hornbook-task', startedAt, completedAt: new Date(Date.parse(startedAt) + 60000).toISOString(), nodes: { 'review-r1': 'completed' }, provenance: { release },
    }));
    write(path.join(artifacts, 'jev-advice/requests.jsonl'), requests.map((r) => `${JSON.stringify(r)}\n`).join(''));
    journal.push(JSON.stringify({ run: id, workflow: 'hornbook-task', artifacts, verdict: 'passed' }));
  };
  run('f1', '2026-11-16T08:00:00Z', 'rel-frontier', [
    { step: 'implement', kind: 'criteria', called: true, questions: 4, answers: [], model: 'jev-1' },
    { step: 'review', kind: 'finding', called: true, questions: 1, answers: [], model: 'jev-1' },
  ]);
  run('l1', '2026-11-17T08:00:00Z', 'rel-light', [
    { step: 'implement', kind: 'criteria', called: false, cause: 'Jev launcher is not configured', questions: 0, answers: [], model: null },
  ]);
  write(path.join(state, 'runs.jsonl'), `${journal.join('\n')}\n`);
  const res = spawnSync(process.execPath, [CLI, 'metrics', '--since', '2026-11-15', '--until', '2026-11-22', '--json'], { cwd: project, encoding: 'utf8', windowsHide: true });
  assert.equal(res.status, 0, res.stderr);
  const report = JSON.parse(res.stdout).projects[0];
  const rows = report.current.rows.filter((r) => r.measureId === 'quality.jev_advice');
  // One row per cohort and none without a cohort: nothing is pooled.
  assert.deepEqual(rows.map((r) => r.cohort).sort(), [FRONTIER, LIGHT].sort());
  const of = (cohort) => rows.find((r) => r.cohort === cohort);
  assert.deepEqual([FRONTIER, LIGHT].map((c) => [of(c).value, of(c).notCalled, of(c).questions, of(c).sampleSize]), [[2, 0, 5, 1], [0, 1, 0, 1]]);
});
