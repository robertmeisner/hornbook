// DH-1917: journal rows hb writes itself (a delivery admission, a pump's deferred launch, an interrupted verdict) are known rows.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { countWindow, readMetricSources } from '../src/metrics.mjs';

const start = '2026-11-01T12:00:00.000Z';
const ns = (iso) => BigInt(Date.parse(iso)) * 1_000_000n;
const window = [ns('2026-11-01T00:00:00.000Z'), ns('2026-11-02T00:00:00.000Z')];

function fixture(name, rows) {
  const project = path.join(TEST_TMP, name);
  const state = path.join(project, '.hornbook');
  fs.mkdirSync(state, { recursive: true });
  fs.writeFileSync(path.join(state, 'active.json'), JSON.stringify({ release: 'new', history: [] }));
  const artifacts = path.join(project, 'run-done');
  fs.mkdirSync(artifacts);
  fs.writeFileSync(path.join(artifacts, 'run-record.json'), JSON.stringify({ run: 'done', workflow: 'hornbook-task', startedAt: start, completedAt: '2026-11-01T12:30:00.000Z' }));
  const finished = { run: 'done', workflow: 'hornbook-task', artifacts, verdict: 'passed', at: '2026-11-01T12:30:00.000Z' };
  fs.writeFileSync(path.join(state, 'runs.jsonl'), [finished, ...rows].map(row => `${JSON.stringify(row)}\n`).join(''));
  return project;
}

test('admission, deferred-launch and interrupted rows count as valid, so reliability coverage stays complete', () => {
  const project = fixture('own-rows', [
    { admission: { task: 'DH-1', actor: 'claude:c', workflow: 'hornbook-task', basis: 'automatic', activeRuns: [], at: start } },
    { workflow: 'hornbook-task', task: 'DH-2', deferred: 'the launch was deferred', actor: 'claude:c', at: start, receipt: 'r1' },
    { run: 'stopped', workflow: 'hornbook-task', verdict: 'interrupted', cause: 'signal', by: 'claude:c', at: start },
  ]);
  const sources = readMetricSources(project);
  assert.equal(sources.coverage.journal.invalid, 0);
  assert.deepEqual(sources.runs.map(({ run, verdict }) => [run, verdict]), [['done', 'passed']]);
  const timeLost = countWindow(sources, window).rows.find(row => row.measureId === 'reliability.timeLost');
  assert.equal(timeLost.sourceCoverage, 'complete');
});

test('an unrecognised row still counts as invalid', () => {
  const project = fixture('unknown-row', [{ something: 'else' }]);
  assert.equal(readMetricSources(project).coverage.journal.invalid, 1);
});
