import test from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import { TEST_TMP } from './temp-root.mjs';
import { stepRecords } from '../src/run-verify.mjs';
import assert from 'node:assert/strict';
import { buildGraph, readActive, readJournal } from '../src/ui-workflows.mjs';
import { renderFlow } from '../src/ui-flow.mjs';

test('mixed run keeps requests, resolutions, assignments and reports separate across restarts', () => {
  const definition = { nodes: ['unknown', 'work', 'skip', 'script', 'wait'].map(id => ({
    id, kind: ['script', 'wait'].includes(id) ? id : 'agent', model: 'guess', effort: 'low',
  })) };
  const events = [{ step_name: 'skip', event_type: 'node_skipped' }];
  const record = { bindings: { work: { requestedModel: 'alias', resolvedModel: 'actual', effort: 'high' } },
    steps: { work: { model: 'alias', effort: 'medium' } } };
  const draw = () => renderFlow(buildGraph({ definition, events, run: { status: 'running' }, record, now: 1000 }));
  const html = draw();
  assert.doesNotMatch(html, /guess/);
  assert.match(html, /model unknown, effort unknown/);
  assert.match(html, /actual, requested alias, assigned high, reported medium/);
  for (const id of ['skip', 'script', 'wait']) assert.doesNotMatch(html.split('data-phone="' + id + '"')[1].split('</div>')[0], /class="model"/);
  events.push({ step_name: 'work', event_type: 'node_started', data: { binding: { model: { requested: '<new>' } } } });
  assert.match(draw(), /requested &lt;new&gt;, effort unknown/);
  assert.doesNotMatch(draw(), /actual|alias|assigned high/);
});

test('a later attempt with the same request cannot inherit a resolution or effort', () => {
  const record = { run: 'one', attempt: 2, stepTimings: [{ node: 'work', attempt: 'old' }],
    bindings: { work: { requestedModel: 'alias', resolvedModel: 'stale', effort: 'low' } } };
  for (const [id, attempt, node] of [['one', 2, 'new'], ['one', 3, 'old'], ['other', 2, 'old']]) {
    const events = [{ step_name: 'work', event_type: 'node_started', data: { attempt: { id: node }, binding: { model: { requested: 'alias' } } } }];
    const graph = buildGraph({ events, record, run: { id, attempt, status: 'running' }, now: 1000 });
    assert.equal(graph.nodes[0].label, 'requested alias, effort unknown');
  }
});

test('a partial completion keeps only the current start binding', () => {
  const events = [
    { event_type: 'node_started', step_name: 'work', data: { binding: { model: { requested: 'old' }, effort: 'low' } } },
    { event_type: 'node_started', step_name: 'work', data: { binding: { model: { requested: 'new' }, effort: 'high' } } },
    { event_type: 'node_completed', step_name: 'work', data: { binding: { model: { resolved: { value: 'actual' } } } } },
  ];
  const graph = buildGraph({ events, run: { status: 'completed' }, now: 1000 });
  assert.equal(graph.nodes[0].label, 'actual, requested new, assigned high');
});

test('step records retain the request even without a bindings table', () => {
  const steps = stepRecords([{ nodeId: 'work', state: 'completed', execution: { binding: { provider: 'claude', model: { requested: 'opus' } } } }]);
  const graph = buildGraph({ record: { steps, nodes: { work: 'completed' } }, now: 1000 });
  assert.equal(graph.nodes[0].label, 'requested opus, effort unknown');
});

test('missing completion resolution leaves the provider resolution intact', () => {
  for (const resolved of [{ source: 'unavailable' }, {}, { value: ' ' }]) {
    const events = [
      { event_type: 'node_started', step_name: 'work', data: { binding: { model: { requested: 'opus', resolved: { value: 'opus-v2' } }, effort: 'low' } } },
      { event_type: 'node_completed', step_name: 'work', data: { binding: { model: { resolved } } } },
    ];
    assert.equal(buildGraph({ events, run: { status: 'completed' }, now: 1000 }).nodes[0].label, 'opus-v2, requested opus, assigned low');
  }
});

test('a list-only resume uses its current attempt even when Archon omits the attempt', async () => {
  const dir = path.join(TEST_TMP, 'project');
  const id = 'build-run-1', workflow = 'hornbook-task';
  const artifacts = path.join(process.env.ARCHON_HOME, 'artifacts', 'runs', id);
  fs.mkdirSync(artifacts, { recursive: true });
  fs.mkdirSync(path.join(dir, '.hornbook'), { recursive: true });
  fs.writeFileSync(path.join(dir, '.hornbook', 'runs.jsonl'), [
    { run: id, workflow, verdict: 'blocked', attempt: 1, artifacts },
    { run: id, workflow, launch: 'second', recovery: 'resume', attempt: 2 },
  ].map(row => JSON.stringify(row)).join('\n'));
  const run = { id, workflow_name: workflow, status: 'running', active_nodes: ['review'], transcript_path: path.join(process.env.ARCHON_HOME, 'logs', id + '.jsonl') };
  const ctx = { now: 1000, ownRuns: async () => ({ runs: [run] }) };
  for (const attempt of [2, 1]) {
    fs.writeFileSync(path.join(artifacts, 'run-record.json'), JSON.stringify({ run: id, workflow, attempt,
      bindings: { review: { requestedModel: 'opus', resolvedModel: 'model-' + attempt, effort: 'low' } } }));
    const { active } = await readActive({ dir }, ctx, readJournal(dir));
    assert.equal(active[0].liveStep, attempt === 2 ? 'review · model-2, requested opus, assigned low' : 'review');
  }
});
