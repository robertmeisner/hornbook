import assert from 'node:assert/strict';
import test from 'node:test';
import { calculateReport, formatReport } from '../src/runs.mjs';

const node = (name, use, input, cacheRead, includedIn = null) => ({ node: name, state: 'completed', use, input, cacheRead, nonCached: input === null ? null : input - cacheRead, output: 1, costUsd: null, includedIn });

test('cached share per workflow and step sums Archon counts, skips aggregates and counts steps without counts', () => {
  const records = new Map([
    ['t1', { workflow: 'hornbook-task', startedAt: '2026-11-11T10:00:00Z', tokens: { nodes: [node('provenance', 'none', null, null), node('implement', 'reported', 1000, 900), node('review-r1', 'reported', 200, 50)] }, bindings: { implement: { tokens: { cacheWrite: 40 } } } }],
    ['t2', { workflow: 'hornbook-task', startedAt: '2026-11-11T11:00:00Z', tokens: { nodes: [node('implement', 'reported', 3000, 2700), node('fix-r1', 'unknown', null, null)] }, bindings: { implement: { tokens: { cacheWrite: 60 } } } }],
    ['g1', { workflow: 'hornbook-groom', startedAt: '2026-11-11T12:00:00Z', tokens: { nodes: [node('refine-cycle', 'reported', 500, 100), node('refine-cycle.draft', 'reported', 500, 100, 'refine-cycle')] } }],
    ['bad', { workflow: 'hornbook-task', startedAt: '2026-11-11T13:00:00Z', tokens: { nodes: 'not a list' } }],
    ['old', { workflow: 'hornbook-task', startedAt: '2026-11-01T13:00:00Z', tokens: { nodes: [node('implement', 'reported', 9, 9)] } }],
  ]);
  const lines = [...records.keys()].map((run) => JSON.stringify({ run, verdict: 'passed' })).join('\n');
  const { caching } = calculateReport(lines, records, { days: '1', end: '2026-11-11' });
  const row = (workflow, step) => caching.find((c) => c.workflow === workflow && c.step === step);
  assert.deepEqual(caching.map((c) => `${c.workflow} ${c.step}`), ['hornbook-groom (all steps)', 'hornbook-groom refine-cycle.draft', 'hornbook-task (all steps)', 'hornbook-task fix-r1', 'hornbook-task implement', 'hornbook-task review-r1']);
  assert.deepEqual(row('hornbook-task', 'implement'), { workflow: 'hornbook-task', step: 'implement', runs: 2, steps: 2, input: 4000, cacheRead: 3600, cacheWrite: 100, writeReported: 2, unknown: 0, share: 0.9, toolCalls: { value: null, count: 0 } });
  assert.deepEqual(row('hornbook-task', '(all steps)'), { workflow: 'hornbook-task', step: '(all steps)', runs: 2, steps: 3, input: 4200, cacheRead: 3650, cacheWrite: 100, writeReported: 2, unknown: 1, share: 0.869, toolCalls: { value: null, count: 0 } });
  assert.equal(row('hornbook-task', 'fix-r1').share, null);
  assert.equal(row('hornbook-groom', 'refine-cycle.draft').input, 500);
  const text = formatReport(calculateReport(lines, records, { days: '1', end: '2026-11-11' }));
  assert.match(text, /^Workflow \| Step \| Runs \| Input \(all\) \| Cache read \| Cache write \| Cached share \| Median tool calls \| Steps without counts$/m);
  assert.match(text, /^hornbook-task \| \(all steps\) \| 2 \| 4200 \| 3650 \| 100 \(2 of 3 steps\) \| 86\.9% \| – \| 1$/m);
  assert.match(text, /^hornbook-task \| fix-r1 \| 1 \| – \| – \| – \| – \| – \| 1$/m);
  assert.match(text, /^hornbook-groom \| refine-cycle\.draft \| 1 \| 500 \| 100 \| – \| 20\.0% \| – \| 0$/m);
});

// DH-1053: the column reads the tool calls each groom step recorded, and a run without them shows a dash.
test('the Median tool calls column is the median of the counts the runs recorded', () => {
  const records = new Map([
    ['g1', { workflow: 'hornbook-groom', startedAt: '2026-11-11T12:00:00Z', tokens: { nodes: [node('draft-r1', 'reported', 100, 10)] }, stepUsage: { 'draft-r1': { toolCalls: 10 }, provenance: {} } }],
    ['g2', { workflow: 'hornbook-groom', startedAt: '2026-11-11T13:00:00Z', tokens: { nodes: [node('draft-r1', 'reported', 200, 20)] }, stepUsage: { 'draft-r1': { toolCalls: 20 }, provenance: {} } }],
  ]);
  const lines = [...records.keys()].map((run) => JSON.stringify({ run, verdict: 'passed' })).join('\n');
  const report = calculateReport(lines, records, { days: '1', end: '2026-11-11' });
  const row = (step) => report.caching.find((c) => c.step === step);
  assert.deepEqual(row('draft-r1').toolCalls, { value: 15, count: 2 });
  assert.deepEqual(row('(all steps)').toolCalls, { value: 15, count: 2 }, 'a run that records no calls counts for none');
  const text = formatReport(report);
  assert.match(text, /^hornbook-groom \| draft-r1 \| 2 \| 300 \| 30 \| – \| 10\.0% \| 15 \| 0$/m);
});
