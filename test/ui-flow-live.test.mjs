// DH-2136: while a run is in progress its Flow chart is as compact as a finished one-round run: a later round no step of
// which has started is folded into a disclosure. Drawn in-process from the real hornbook-groom definition (three rounds,
// parallel reviewers) through buildGraph, as the run page does. No server or browser.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { renderFlow } from '../src/ui-flow.mjs';
import { buildGraph } from '../src/ui-workflows.mjs';
import { parseDefinition } from '../src/workflow-definitions.mjs';

const definition = parseDefinition(fs.readFileSync(new URL('../.archon/workflows/hornbook/hornbook-groom/hornbook-groom.yaml', import.meta.url), 'utf8'), 'hornbook-groom');
const ids = definition.nodes.map((n) => n.id);
const inRound = (r) => ids.filter((id) => id.endsWith(`-r${r}`));
// A run whose steps are in `states` (a step not named is pending); `status` is Archon's run status.
const draw = (status, states, options) => {
  const graph = buildGraph({ definition, events: [], now: 0, run: { id: 'groom', status }, record: { nodes: states } });
  for (const n of graph.nodes) if (n.state !== 'pending') n.durationMs = 1000;
  return renderFlow(graph, 'run', options);
};
const done = (...list) => Object.fromEntries(list.flat().map((id) => [id, 'completed']));
const before = ['provenance', 'load', 'baseline-check', 'split-state', 'context-pack'];
const live = () => draw('running', { ...done(before), 'draft-r1': 'running' }, { stepHref: (id) => `?step=${id}` });
// The Flow chart alone: the run has timings, so its Time chart follows it.
const flowOf = (html) => html.slice(0, html.indexOf('<div class="time-chart"'));
const shape = (html) => ({
  cols: html.match(/class="flow-chart" style="--cols:(\d+);--rows:(\d+);--track:([\d.]+)px/).slice(1).map(Number),
  lanes: [...html.matchAll(/<div class="lane" data-lane="([^"]+)" style="--rows:(\d+)/g)].map((m) => `${m[1]}:${m[2]}`),
  bars: [...html.matchAll(/class="flow-bar [^"]*" data-node="([^"]+)"/g)].map((m) => m[1]),
});

test('a live round one is as compact as a run that settled in one round', () => {
  const running = shape(flowOf(live()));
  const settled = shape(flowOf(draw('completed', { ...done(before, inRound(1), ids.filter((id) => !/-r\d+$/.test(id) && !before.includes(id))), ...Object.fromEntries([...inRound(2), ...inRound(3)].map((id) => [id, 'skipped'])) })));
  assert.deepEqual(running.cols.slice(0, 2), settled.cols.slice(0, 2), 'the same columns and rows');
  assert.deepEqual(running.lanes, settled.lanes, 'the same lanes at the same heights');
  assert.deepEqual(running.bars.sort(), settled.bars.sort(), 'the same steps drawn');
  assert.deepEqual(running.bars.filter((id) => /-r[23]$/.test(id)), [], 'no bar of a pending later round');
  const expanded = shape(flowOf(renderFlow({ ...buildGraph({ definition, events: [], now: 0, run: { id: 'groom', status: 'running' }, record: { nodes: { 'draft-r1': 'running' } } }), live: false })));
  assert.ok(expanded.cols[0] > running.cols[0] && expanded.cols[2] > running.cols[2] && expanded.cols[1] > running.cols[1], 'the full layout is wider and taller');
  assert.match(live(), /<div class="step-pair"[^>]*>[\s\S]*?<strong>draft-r1<\/strong>/, 'the running step and its model stay above the chart');
  for (const id of inRound(1)) assert.ok(running.bars.includes(id), `${id} of the running round stays drawn`);
});

test('pending later steps are listed, linked and not called skipped', () => {
  const html = live();
  const later = html.match(/<details class="flow-later">([\s\S]*?)<\/details>/)[1];
  assert.match(later, /<summary>\d+ steps in later rounds not started yet<\/summary>/);
  for (const id of [...inRound(2), ...inRound(3)]) {
    const item = later.match(new RegExp(`<a class="fl-step [^"]*" data-phone="${id}" [^>]*href="\\?step=${id}"[^>]*>([\\s\\S]*?)</a>`))?.[1];
    assert.ok(item, `${id} is a link to its card`);
    assert.match(item, /<span class="st-word">not yet<\/span>/, `${id} is not yet, not skipped`);
  }
  assert.ok(!html.includes('round-skip'), 'no skipped summary for work that may still happen');
  assert.match(later, /data-round="2"[\s\S]*data-round="3"/);
});

test('a round appears as it starts, a skipped round keeps its summary', () => {
  const two = draw('running', { ...done(before, inRound(1)), 'draft-r2': 'running' });
  assert.ok(shape(flowOf(two)).bars.includes('draft-r2'), 'round two is drawn once it starts');
  assert.ok(!/data-round="2"[^>]*><p/.test(two) && /data-round="3"/.test(two.match(/<details class="flow-later">[\s\S]*<\/details>/)[0]), 'only round three stays folded');
  const skipped = draw('running', { ...done(before, inRound(1)), ...Object.fromEntries(inRound(2).map((id) => [id, 'skipped'])), 'draft-r3': 'running' });
  assert.match(skipped, /<p class="muted round-skip" data-round="2">Round 2 skipped, not needed \(\d+ steps not drawn\)<\/p>/);
  assert.ok(!skipped.includes('flow-later'), 'nothing left to fold');
  assert.ok(!draw('completed', done(ids)).includes('flow-later'), 'a settled run folds nothing');
  assert.ok(!draw('failed', { ...done(before), 'draft-r1': 'failed' }).includes('flow-later'), 'a failed run keeps its full chart');
});

test('lines join drawn steps and the final gate stays reachable', () => {
  const chart = flowOf(live());
  const drawn = new Set(shape(chart).bars);
  const all = [...chart.matchAll(/<g class="edge" data-from="([^"]+)" data-to="([^"]+)">([\s\S]*?)<\/g>/g)];
  assert.ok(all.length > 10);
  for (const [, from, to] of all) assert.ok(drawn.has(from) && drawn.has(to), `${from} → ${to} joins two drawn steps`);
  const next = new Map();
  for (const [, from, to] of all) next.set(from, [...(next.get(from) ?? []), to]);
  const seen = new Set(['provenance']);
  for (const id of seen) for (const to of next.get(id) ?? []) seen.add(to);
  assert.ok(seen.has('final-gate'), 'the final gate is reachable from the first step');
  const gate = all.filter(([, , to]) => to === 'final-gate');
  assert.equal(gate.length, 1);
  assert.ok(gate[0][3].includes('stroke-dasharray'), 'the line into the gate is dashed: no completed path is invented');
});
