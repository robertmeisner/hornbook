// DH-1839: a run's step graph keeps one shape from its first second to its end: gates from the definition, skipped steps
// as marks, lane names in view, one lane order and colour in both charts, and Time marking the open step. In-process.
import assert from 'node:assert/strict';
import test from 'node:test';
import { FLOW_STYLE, renderFlow, renderStepPanel, renderTimeBlock } from '../src/ui-flow.mjs';
import { buildGraph } from '../src/ui-workflows.mjs';
import { parseDefinition } from '../src/workflow-definitions.mjs';

const MIN = 60_000;
const step = (id, deps = [], x = {}) => ({
  id, deps, state: 'completed', hot: false, reason: null, round: /-r(\d+)$/.test(id) ? Number(id.match(/-r(\d+)$/)[1]) : null,
  kind: 'agent', gate: false, bookkeeping: false, pass: null, max: null, durationMs: MIN, cost: null, model: null, lane: null, ...x,
});
const barOf = (html, id, attr = 'data-node') => html.slice(html.lastIndexOf('<', html.indexOf(`${attr}="${id}"`))).split(/<\/(?:a|div)>/)[0];
const flowOf = (html) => html.slice(0, html.indexOf('<div class="time-chart"'));
const timeOf = (html) => html.slice(html.indexOf('<div class="time-chart"'));
// Each lane of a chart (or the time block's lane list) with its hue, in order.
const hues = (html, tag) => [...html.matchAll(new RegExp(`<${tag} data-lane="([^"]+)" style="[^"]*--lane:var\\(--(chroma-\\d)\\)`, 'g'))].map((m) => [m[1], m[2]]);

test('a gate from the definition is a gate while the run is live', () => {
  const definition = parseDefinition(['name: shape', 'nodes:', '  - id: provenance # hb:gate', '    bash: echo ok', '  - id: work', '    depends_on: [provenance]', '    prompt: do it', ''].join('\n'), 'shape');
  const graph = buildGraph({ definition, events: [], run: { id: 'live', status: 'running' }, record: null, now: 0 });
  const bar = barOf(renderFlow(graph, 'run'), 'provenance');
  assert.ok(!/class="flow-bar [^"]*\bmark\b/.test(bar), `provenance is a bar, not a mark: ${bar}`);
  assert.match(bar, /<span class="gate" title="gate"><svg class="shield"/, 'with the gate shield');
  assert.deepEqual(definition.nodes.map((n) => [n.id, n.gate]), [['provenance', true], ['work', false]], 'the definition reads the marker');
});

test('a skipped step is a small mark', () => {
  const nodes = [step('a-r1'), step('b-r1', ['a-r1'], { state: 'skipped', reason: 'its condition was false', durationMs: null }), step('c-r1', ['b-r1'])];
  const html = renderFlow({ nodes }, 'run');
  const mark = barOf(flowOf(html), 'b-r1');
  assert.match(mark.split('>')[0], /class="flow-bar [^"]*\bmark\b/, 'the skipped AI step is a mark');
  assert.ok(!mark.includes('class="name"'), 'with no name');
  assert.match(mark, /title="b-r1, skipped · [^"]*its condition was false/, 'its name, state and reason on hover');
  assert.ok(timeOf(html).length && !timeOf(html).includes('data-time-node="b-r1"'), 'Time draws no bar for it');
});

test('lane names stay in view', () => {
  const rule = FLOW_STYLE.match(/(?:^|[}\n])\.lane-name\{([^}]*)\}/)?.[1] ?? '';
  assert.match(rule, /position:sticky/);
  assert.match(rule, /(^|;)left:0(;|$)/);
});

test('one lane order and colour', () => {
  const nodes = [step('a0', [], { kind: 'exec', bookkeeping: true, lane: 'A' }), step('b1', ['a0'], { lane: 'B' }), step('a1', ['b1'], { lane: 'A' })];
  const html = renderFlow({ nodes }, 'run');
  const names = (part) => [...part.matchAll(/<div class="lane" data-lane="([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(names(timeOf(html)), names(flowOf(html)), 'Time lists its lanes in Flow\'s order');
  const flow = hues(flowOf(html), 'div class="lane"');
  assert.deepEqual(flow, [['A', 'chroma-1'], ['B', 'chroma-2']], 'Flow takes the run\'s step order');
  assert.deepEqual(hues(timeOf(html), 'div class="lane"'), flow, 'Time follows it, each lane in its colour');
  // A lane with no time is left out of the time block, and the lanes after it keep their colour.
  const first = [step('z', [], { lane: 'Z', durationMs: null, state: 'pending' }), ...nodes];
  const chart = hues(flowOf(renderFlow({ nodes: first }, 'run')), 'div class="lane"');
  assert.deepEqual(chart, [['Z', 'chroma-1'], ['A', 'chroma-2'], ['B', 'chroma-3']]);
  assert.deepEqual(hues(renderTimeBlock({ nodes: first }), 'li'), chart.slice(1), 'the time block\'s lanes keep their chart colour');
});

test('Time marks the open step', () => {
  const graph = { nodes: [step('a'), step('b', ['a'])] };
  const html = renderFlow(graph, 'run', { stepHref: (id) => `#card-${id}`, current: 'b' });
  assert.match(barOf(timeOf(html), 'b', 'data-time-node'), /aria-current="step"/, 'from a ?step= address');
  assert.ok(!barOf(timeOf(html), 'a', 'data-time-node').includes('aria-current'), 'and only that step');
  assert.match(renderStepPanel(graph), /:is\([^)]*\.time-bar\[data-time-node="b"\][^)]*\)/, 'and from a #card- click');
});
