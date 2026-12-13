import test from 'node:test';
import assert from 'node:assert/strict';
import { buildGraph } from '../src/ui-workflows.mjs';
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
