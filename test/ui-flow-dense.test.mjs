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
// DH-1793: Flow and the phone list draw every step; Time leaves the bookkeeping steps out.
const every = graph.nodes.map((n) => n.id);
const drawn = graph.nodes.filter((n) => !n.bookkeeping).map((n) => n.id);
const pxOf = (s, name) => Number(s.match(new RegExp(`--${name}:([\\d.]+)px`))?.[1]);
const ids = (html, attr) => [...html.matchAll(new RegExp(`class="${attr === 'data-node' ? 'flow' : 'time'}-bar [^"]*" ${attr}="([^"]+)"`, 'g'))].map((m) => m[1]);

test('dense flow', () => {
  assert.ok(graph.nodes.length >= 28 && graph.nodes.some((n) => n.round === 3), `the expanded definition with its review rounds (${graph.nodes.length} steps)`);
  assert.ok(graph.nodes.every((n) => n.durationMs === null), 'no step recorded a duration');
  const html = renderFlow(graph, 'run', { stepHref: (id) => `?step=${id}`, current: SELECTED });
  const tracks = [...html.matchAll(/class="flow-chart" style="([^"]*)"/g)].map((m) => pxOf(m[1], 'track'));
  assert.equal(tracks.length, 1, 'drawn as one chart');
  assert.ok(tracks[0] + 120 > 1098, `wider than its 1,098 px box (${tracks[0] + 120} px), so it scrolls sideways`);
  assert.match(html, /<div class="flow-scroll"><div class="flow-chart"/, 'inside its scroll box');
  assert.deepEqual(ids(html, 'data-node').sort(), every.slice().sort(), "every step's flow-bar once");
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
  assert.ok(html.includes('<div class="time-chart"') && !time.includes('class="flow-chart"'), 'one Time chart, after the Flow chart');
  const bars = [...time.matchAll(/<(?:a|div) class="time-bar [^"]*" data-time-node="[^"]+"[^>]*>/g)].map((m) => m[0]);
  assert.equal(bars.length, drawn.length, 'one Time bar per drawn step');
  for (const bar of bars) assert.ok(/--tx:[\d.]+%/.test(bar) && /--tw:[\d.]+%/.test(bar), bar);
  // DH-1839: Time marks the selected step too.
  assert.deepEqual(bars.filter((b) => b.includes('aria-current="step"')).map((b) => b.match(/data-time-node="([^"]+)"/)[1]), [SELECTED], 'the selected step is marked');
  assert.deepEqual(ids(html, 'data-node').sort(), every.slice().sort(), 'the Flow bar stays the one flow-bar per step');
});

// DH-1795: a running run, implement at 41 s and every later step not started: the waiting steps follow in flow order
// and implement leaves them room. DH-1839: the gate `provenance` is drawn in Time now; at 0 s implement stays the only
// step with a time.
test('dense time waiting', () => {
  const before = new Set(['provenance']);
  const running = { nodes: graph.nodes.map((n) => (before.has(n.id) ? { ...n, durationMs: 0 }
    : n.id === 'implement' ? { ...n, state: 'running', durationMs: 41_000 } : { ...n, state: 'pending', durationMs: null })) };
  const html = renderFlow(running, 'run');
  const time = html.slice(html.indexOf('<div class="time-chart"'));
  assert.ok(html.includes('<div class="time-chart"'), 'the run offers Time');
  const track = pxOf(time.match(/class="time-chart" style="([^"]*)"/)[1], 'track');
  const box = new Map([...time.matchAll(/class="time-bar [^"]*" data-time-node="([^"]+)"[^>]*style="([^"]*)"/g)]
    .map((m) => [m[1], { x: Number(m[2].match(/--tx:([\d.]+)%/)[1]), w: Number(m[2].match(/--tw:([\d.]+)%/)[1]) }]));
  assert.equal(box.size, drawn.length, 'one Time bar per drawn step');
  const links = [...time.matchAll(/data-time-from="([^"]+)" data-time-to="([^"]+)"/g)].map((m) => [m[1], m[2]]);
  assert.ok(links.length >= drawn.length, `a line for each wait (${links.length})`);
  for (const [a, b] of links) {
    const end = box.get(a).x + box.get(a).w;
    assert.ok(box.get(b).x >= end - 0.02, `${b} starts at ${box.get(b).x}%, after ${a} ends at ${end}%`);
  }
  const after = box.get('implement-continue').x + box.get('implement-continue').w;
  assert.ok(box.get('review-r1').x >= after - 0.02, `review-r1 starts at ${box.get('review-r1').x}%, after implement-continue ends at ${after}%`);
  const wide = (box.get('implement').w * track) / 100;
  assert.ok(wide <= 480.5, `implement's bar is ${wide} px, at most half the 960 px box`);
});

// The owner's 2026-12-05 browser look at 30ad38b85: overlapping cycle captions at 1440 px, and at 390 px a missing
// final-gate and a hidden Time unavailable line.
const boxOf = (s) => [Number(s.match(/--fx:([\d.]+)%/)[1]), Number(s.match(/--fw:([\d.]+)%/)[1])];
test('dense cycles', () => {
  const html = renderFlow(graph, 'run');
  for (const flow of html.split('class="flow-chart"').slice(1)) {
    const boxes = [...flow.matchAll(/<div class="cycle pos w" data-cycle="[^"]+" style="([^"]*)"/g)].map((m) => boxOf(m[1]));
    for (const [i, [x, w]] of boxes.entries()) for (const [y, v] of boxes.slice(i + 1)) assert.ok(x + w <= y || y + v <= x, 'no two cycle captions overlap');
  }
  assert.deepEqual([...new Set([...html.matchAll(/data-cycle="([^"]+)"/g)].map((m) => m[1]))], ['review-cycle'], 'only the review cycle is a cycle; fix-check-rN checks a round');
});

test('dense phone', () => {
  const html = renderFlow(graph, 'run');
  const phone = html.slice(html.indexOf('<ol class="flow-list">'), html.indexOf('</ol>'));
  assert.deepEqual([...phone.matchAll(/data-phone="([^"]+)"/g)].map((m) => m[1]).sort(), every.slice().sort(), 'every step, final-gate included, is in the phone list');
});

test('dense phone time line', () => {
  const narrow = FLOW_STYLE.slice(FLOW_STYLE.indexOf('@media (max-width:760px){'));
  const hidden = [...narrow.matchAll(/([^{}]+)\{display:none\}/g)].flatMap((m) => m[1].split(',').map((s) => s.trim()));
  assert.ok(hidden.length && !hidden.some((s) => /(^|[\s~>+])\.time-off\b/.test(s)), `the Time unavailable line shows on a phone (hidden there: ${hidden})`);
});

// DH-1793: the Flow is one chart with every dependency drawn, its bookkeeping steps marks in narrow columns.
const edgesOf = (html) => new Set([...html.matchAll(/<g class="edge" data-from="([^"]+)" data-to="([^"]+)">/g)].map((m) => `${m[1]}>${m[2]}`));
test('one piece', () => {
  const html = renderFlow(graph, 'run');
  assert.equal([...html.matchAll(/class="flow-chart"/g)].length, 1, 'one Flow chart');
  assert.ok(!html.includes('continued below'), "no 'continued below' line");
  const edges = edgesOf(html);
  for (const link of ['implement-continue>implement-continue-check', 'implement-continue-check>implement-result', 'implement-result>verify']) assert.ok(edges.has(link), `a line for ${link}`);
  assert.deepEqual([...edges].sort(), graph.nodes.flatMap((n) => n.deps.map((d) => `${d}>${n.id}`)).sort(), 'a line for every dependency');
});

test('narrow bookkeeping columns', () => {
  const html = renderFlow(graph, 'run');
  const flow = html.slice(0, html.indexOf('<ol class="flow-list">'));
  const marks = [...flow.matchAll(/<(?:a|div) class="flow-bar ([^"]*)" data-node="([^"]+)"[^>]*? data-level="(\d+)"[^>]*? style="([^"]*)"/g)]
    .map((m) => ({ mark: /\bmark\b/.test(m[1]), id: m[2], level: Number(m[3]), fx: Number(m[4].match(/--fx:([\d.]+)%/)[1]) }));
  assert.equal(marks.length, graph.nodes.length, 'every step is in the chart');
  const start = new Map(marks.map((b) => [b.level, b.fx]));
  const width = (l) => (start.get(l + 1) ?? 100) - start.get(l);
  const quiet = [...start.keys()].filter((l) => marks.filter((b) => b.level === l).every((b) => b.mark));
  const wide = width(marks.find((b) => b.id === 'implement').level);
  assert.ok(quiet.length >= 10, `columns of bookkeeping marks only (${quiet.length})`);
  for (const l of quiet) assert.ok(width(l) < wide / 2, `column ${l} is ${width(l)}% wide, implement's ${wide}%`);
});
