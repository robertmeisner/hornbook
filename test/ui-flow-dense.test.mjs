// DH-1584: the run chart of the dense, round-expanded hornbook-task workflow (the tracked installed copy, read-only), drawn
// in-process from step models as buildGraph returns them, with durations unrecorded and recorded. No server or browser.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { FLOW_STYLE, renderFlow } from '../src/ui-flow.mjs';
import { buildGraph } from '../src/ui-workflows.mjs';
import { parseDefinition } from '../src/workflow-definitions.mjs';

const definition = parseDefinition(fs.readFileSync(new URL('../.archon/workflows/hornbook/hornbook-task/hornbook-task.yaml', import.meta.url), 'utf8'), 'hornbook-task');
// Every step completed, `verify` and `final-gate` recorded as gates, no step timing recorded.
const graph = buildGraph({
  definition, events: [], run: { id: 'dense', status: 'completed' }, now: 0,
  record: { nodes: Object.fromEntries(definition.nodes.map((n) => [n.id, 'completed'])), gates: { verify: 'completed', 'final-gate': 'completed' } },
});
const timed = { nodes: graph.nodes.map((n, i) => ({ ...n, durationMs: (i + 1) * 1000 })) };
const SELECTED = 'review-r2';
const drawn = graph.nodes.filter((n) => !n.bookkeeping).map((n) => n.id);
const pxOf = (s, name) => Number(s.match(new RegExp(`--${name}:([\\d.]+)px`))?.[1]);
const ids = (html, attr) => [...html.matchAll(new RegExp(`class="${attr === 'data-node' ? 'flow' : 'time'}-bar [^"]*" ${attr}="([^"]+)"`, 'g'))].map((m) => m[1]);

test('dense flow', () => {
  assert.ok(graph.nodes.length >= 28 && graph.nodes.some((n) => n.round === 3), `the expanded definition with its review rounds (${graph.nodes.length} steps)`);
  assert.ok(graph.nodes.every((n) => n.durationMs === null), 'no step recorded a duration');
  const html = renderFlow(graph, 'run', { stepHref: (id) => `?step=${id}`, current: SELECTED });
  const strips = [...html.matchAll(/class="flow-chart" style="([^"]*)"/g)].map((m) => pxOf(m[1], 'track'));
  assert.ok(strips.length > 1, `drawn as more than one strip (${strips.length})`);
  for (const track of strips) assert.ok(track + 120 <= 1080, `a strip is ${track + 120} px wide with its lane label`);
  assert.deepEqual(ids(html, 'data-node').sort(), drawn.slice().sort(), "every drawn step's flow-bar once across the strips");
  const marked = [...html.matchAll(/class="flow-bar [^"]*" data-node="([^"]+)"[^>]*aria-current="step"/g)].map((m) => m[1]);
  assert.deepEqual(marked, [SELECTED], 'the selected step is marked');
});

test('dense time', () => {
  const none = renderFlow(graph, 'run');
  assert.ok(!none.includes('class="flow-mode fm-time"'), 'no Time radio without timing evidence');
  const lines = [...none.matchAll(/Time unavailable: ([^<]*)</g)].map((m) => m[1]);
  assert.deepEqual(lines, [`${drawn.length} of ${drawn.length} finished steps recorded no duration`], 'one line says why');
  assert.ok(!none.includes('class="time-chart"'), 'and no Time chart');
  const html = renderFlow(timed, 'run', { current: SELECTED });
  assert.match(html, /<input type="radio" class="flow-mode fm-flow"[^>]* checked><label[^>]*>Flow<\/label><input type="radio" class="flow-mode fm-time"[^>]*><label[^>]*>Time<\/label>/, 'the Flow and Time switch');
  assert.ok(!html.includes('Time unavailable'));
  const time = html.slice(html.indexOf('<div class="time-chart"'));
  assert.ok(html.includes('<div class="time-chart"') && !time.includes('class="flow-chart"'), 'one Time chart, after the Flow strips');
  const bars = [...time.matchAll(/<(?:a|div) class="time-bar [^"]*" data-time-node="[^"]+"[^>]*>/g)].map((m) => m[0]);
  assert.equal(bars.length, drawn.length, 'one Time bar per drawn step');
  for (const bar of bars) assert.ok(/--tx:[\d.]+%/.test(bar) && /--tw:[\d.]+%/.test(bar) && !bar.includes('aria-current'), bar);
  assert.deepEqual(ids(html, 'data-node').sort(), drawn.slice().sort(), 'the Flow bar stays the one flow-bar per step');
});

// The owner's 2026-12-05 browser look at 30ad38b85: overlapping cycle captions at 1440 px, and at 390 px a missing
// final-gate and a hidden Time unavailable line.
const boxOf = (s) => [Number(s.match(/--fx:([\d.]+)%/)[1]), Number(s.match(/--fw:([\d.]+)%/)[1])];
test('dense cycles', () => {
  const html = renderFlow(graph, 'run');
  for (const strip of html.split('class="flow-chart"').slice(1)) {
    const boxes = [...strip.matchAll(/<div class="cycle pos w" data-cycle="[^"]+" style="([^"]*)"/g)].map((m) => boxOf(m[1]));
    for (const [i, [x, w]] of boxes.entries()) for (const [y, v] of boxes.slice(i + 1)) assert.ok(x + w <= y || y + v <= x, 'no two cycle captions of a strip overlap');
  }
  assert.deepEqual([...new Set([...html.matchAll(/data-cycle="([^"]+)"/g)].map((m) => m[1]))], ['review-cycle'], 'only the review cycle is a cycle; fix-check-rN checks a round');
});

test('dense phone', () => {
  const html = renderFlow(graph, 'run');
  const phone = html.slice(html.indexOf('<ol class="flow-list">'), html.indexOf('</ol>'));
  assert.deepEqual([...phone.matchAll(/data-phone="([^"]+)"/g)].map((m) => m[1]).sort(), drawn.slice().sort(), 'every drawn step, final-gate included, is in the phone list');
});

test('dense phone time line', () => {
  const narrow = FLOW_STYLE.slice(FLOW_STYLE.indexOf('@media (max-width:760px){'));
  const hidden = [...narrow.matchAll(/([^{}]+)\{display:none\}/g)].flatMap((m) => m[1].split(',').map((s) => s.trim()));
  assert.ok(hidden.length && !hidden.some((s) => /(^|[\s~>+])\.time-off\b/.test(s)), `the Time unavailable line shows on a phone (hidden there: ${hidden})`);
});
