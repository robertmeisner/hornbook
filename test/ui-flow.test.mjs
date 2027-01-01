// DH-1424: the lane chart of a run's steps (src/ui-flow.mjs), rendered in-process from step models shaped as buildGraph
// returns them. No server, console or browser.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { escapeHtml as esc } from '../src/ui-components.mjs';
import { CHAR_WIDTH, FLOW_STYLE, renderFlow, renderPlan, renderStepCard, renderTimeBlock } from '../src/ui-flow.mjs';
import { buildGraph } from '../src/ui-workflows.mjs';
import { shippedPlan } from './shipped-plan.mjs';

const MIN = 60_000;
// One step of the model; its round comes from a `-r<N>` suffix, as buildGraph reads it.
const step = (id, deps = [], x = {}) => ({
  id, deps, state: 'completed', hot: false, reason: null, round: /-r(\d+)$/.test(id) ? Number(id.match(/-r(\d+)$/)[1]) : null,
  kind: 'agent', gate: false, bookkeeping: false, pass: null, max: null, durationMs: MIN, cost: null, model: null, lane: null, ...x,
});
const bars = (html) => [...html.matchAll(/<(?:a|div) class="flow-bar [^"]*" data-node="([^"]+)" data-state="[^"]*" data-lane="([^"]+)"/g)].map((m) => ({ id: m[1], lane: m[2] }));
const barOf = (html, id) => html.slice(html.lastIndexOf('<', html.indexOf(`data-node="${id}"`))).split(/<\/(?:a|div)>/)[0];
const varOf = (bar, name) => Number(bar.match(new RegExp(`--${name}:([\\d.]+)%`))?.[1]);
const pxOf = (s, name) => Number(s.match(new RegExp(`--${name}:([\\d.]+)px`))?.[1]);
const trackOf = (html, box = 'flow') => pxOf(html.match(new RegExp(`class="${box}-chart" style="([^"]*)"`))[1], 'track');
// A run's Flow chart comes before its Time chart, when it has one.
const flowOf = (html) => (html.includes('<div class="time-chart"') ? html.slice(0, html.indexOf('<div class="time-chart"')) : html);

const timeBarOf = (html, id) => html.slice(html.lastIndexOf('<', html.indexOf(`data-time-node="${id}"`))).split(/<\/(?:a|div)>/)[0];
const timeEdgeEnd = (html, from, to) => Number(html.match(new RegExp(`data-time-from="${from}" data-time-to="${to}">[\\s\\S]*?class="e-time" d="[^"]*V([\\d.]+)H`))?.[1]);
const timeOf = (html) => html.slice(Math.max(0, html.indexOf('<div class="time-chart"')));

// A groom-shaped run: prepare, a drafter, two reviewers in parallel lanes, a synthesizer, a gate check.
const groom = () => ({
  nodes: [
    step('provenance', [], { kind: 'exec', bookkeeping: true, lane: 'Prepare' }),
    step('load', ['provenance'], { kind: 'exec', lane: 'Prepare', gate: true }),
    step('write-r1', ['load'], { lane: 'Drafter' }),
    step('structure-r1', ['write-r1'], { lane: 'Structure reviewer' }),
    step('risk-r1', ['write-r1'], { lane: 'Risk reviewer' }),
    step('merge-r1', ['structure-r1', 'risk-r1'], { lane: 'Synthesizer' }),
    step('loop-check-r1', ['merge-r1'], { kind: 'exec', bookkeeping: true, lane: 'Checks and gates' }),
  ],
});

test('lanes', () => {
  const html = flowOf(renderFlow(groom(), 'run'));
  const lanes = [...html.matchAll(/<div class="lane" data-lane="([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(lanes, ['Prepare', 'Drafter', 'Structure reviewer', 'Risk reviewer', 'Synthesizer', 'Checks and gates'], 'one lane per name, in first-appearance order, a bookkeeping step in its own lane (DH-1767)');
  const shown = groom().nodes;
  const lane = (n) => n.lane;
  const drawn = bars(html);
  assert.deepEqual(drawn.map((b) => b.id).sort(), shown.map((n) => n.id).sort(), 'one bar or mark per step');
  for (const n of shown) {
    assert.equal(drawn.find((b) => b.id === n.id).lane, lane(n), `${n.id} is marked with its lane`);
    const section = html.slice(html.indexOf(`<div class="lane" data-lane="${lane(n)}"`)).split('<div class="lane" ')[1];
    assert.ok(section.includes(`data-node="${n.id}"`), `${n.id} sits in its lane`);
  }
  const edges = [...html.matchAll(/<g class="edge" data-from="([^"]+)" data-to="([^"]+)">/g)].map((m) => `${m[1]}>${m[2]}`);
  const want = shown.flatMap((n) => n.deps.filter((d) => shown.some((x) => x.id === d)).map((d) => `${d}>${n.id}`));
  assert.deepEqual(edges.sort(), want.sort(), 'one connector per dependency edge between drawn steps');
  const fx = (id) => varOf(barOf(html, id), 'fx');
  assert.equal(fx('structure-r1'), fx('risk-r1'), 'the parallel reviewers share a Flow position');
  assert.ok(fx('write-r1') < fx('risk-r1') && fx('risk-r1') < fx('merge-r1'), 'Flow places bars by dependency level');
  assert.equal(renderFlow({ nodes: [step('a'), step('b', ['a'])] }, 'run').match(/data-lane="([^"]+)"/)[1], 'Steps', 'a step with no lane is in Steps');
});

// DH-1793: a bookkeeping step is a small mark at its level in its own lane (DH-1767), named in its hover text, and an item at
// its level in the phone list; no disclosure lists them.
test('bookkeeping in place', () => {
  const html = renderFlow(groom(), 'run', { stepHref: (id) => `?step=${id}` });
  const chart = html.slice(0, html.indexOf('<ol class="flow-list">'));
  const phone = html.match(/<ol class="flow-list">([\s\S]*?)<\/ol>/)[1];
  for (const [id, level] of [['provenance', 0], ['loop-check-r1', 5]]) {
    assert.ok(chart.includes(`data-node="${id}"`), `${id} is in the Flow chart`);
    const mark = barOf(chart, id);
    assert.match(mark.split('>')[0], /class="flow-bar [^"]*\bmark\b/, `${id} is a mark`);
    assert.match(mark, new RegExp(`data-lane="${groom().nodes.find((n) => n.id === id).lane}"`), `${id} sits in its own lane`);
    assert.match(mark, new RegExp(`data-level="${level}"`), `${id} sits at its level ${level}`);
    assert.ok(!mark.includes('class="name"'), `${id}'s mark shows no name`);
    assert.match(mark, /class="sign-icon sign-done"/, `${id}'s mark shows its state by its sign`);
    assert.match(mark, new RegExp(`title="${id}, done`), `${id}'s hover text names it and its state in words (DH-1794)`);
    const at = phone.match(new RegExp(`<li class="fl-level[^"]*" data-level="${level}">((?:(?!</li>)[\\s\\S])*)</li>`))?.[1] ?? '';
    assert.ok(at.includes(`data-phone="${id}"`), `${id} is an item at level ${level} of the phone list`);
  }
  assert.ok(!html.includes('flow-folded') && !/bookkeeping steps?</.test(html), 'no bookkeeping disclosure');
  assert.match(barOf(html, 'provenance'), /^<a [^>]* aria-label="provenance, done" href="\?step=provenance"/, 'a mark opens its card and is named for a screen reader');
  const chosen = renderFlow(groom(), 'run', { stepHref: (id) => `?step=${id}`, current: 'provenance' });
  assert.match(barOf(chosen, 'provenance'), /aria-current="step"/, 'a selected bookkeeping step is marked');
  assert.ok(!timeOf(html).includes('data-time-node="provenance"'), 'the Time chart still leaves it out');
});

test('flow and time', () => {
  const nodes = [
    step('prepare', [], { durationMs: MIN }),
    step('build', ['prepare'], { kind: 'exec', gate: true, durationMs: 8 * MIN }),
    step('note', ['prepare'], { durationMs: null, state: 'pending' }),
    step('finish', ['build'], { durationMs: MIN }),
  ];
  const html = renderFlow({ nodes }, 'run');
  // DH-2386: the one script lights lines on pointing or tapping; the Flow and Time switch needs none.
  assert.ok(!html.replace(/<script id="flow-lit">[\s\S]*?<\/script>/, '').includes('<script'), 'the switch needs no script');
  assert.match(html, /<input type="radio" class="flow-mode fm-flow"[^>]* checked><label[^>]*>Flow<\/label><input type="radio" class="flow-mode fm-time"[^>]*><label[^>]*>Time<\/label>/, 'a Flow and Time radio switch');
  const time = timeOf(html);
  for (const n of nodes) {
    for (const v of ['fx', 'fw']) assert.ok(Number.isFinite(varOf(barOf(html, n.id), v)), `${n.id} has its --${v} position`);
    for (const v of ['tx', 'tw']) assert.ok(Number.isFinite(varOf(timeBarOf(time, n.id), v)), `${n.id} has its --${v} position on its Time bar`);
    assert.ok(!/--tx:/.test(barOf(html, n.id)), `${n.id}'s Flow bar has Flow positions only`);
  }
  // Time: build starts at prepare's end; wall time 10 minutes, so build is 80 percent of it and drawn shorter.
  const build = timeBarOf(time, 'build');
  assert.match(build, /data-compressed/, 'the one step over half the wall time is compressed');
  assert.match(build, /class="axis-break"/, 'with an axis-break mark');
  assert.ok(!barOf(html, 'build').includes('axis-break'), 'which Flow does not draw');
  assert.match(build, /<span class="dur">8 min 00 s<\/span>/, 'and its real duration as its label');
  assert.ok(varOf(build, 'tw') < 80, 'its Time width is shorter than its share of the wall time');
  assert.ok(varOf(timeBarOf(time, 'finish'), 'tx') >= varOf(build, 'tx') + varOf(build, 'tw') - 0.01, 'a step starts at the end of the step it waited for');
  assert.match(timeBarOf(time, 'note'), /data-duration="none"/, 'a step with no duration is marked');
  assert.ok(varOf(timeBarOf(time, 'note'), 'tw') >= (pxOf(timeBarOf(time, 'note'), 'min') * 100) / trackOf(html, 'time'), 'and is as wide as its name needs');
  assert.equal(varOf(timeBarOf(time, 'note'), 'tx'), varOf(build, 'tx'), 'at its start, the end of its dependency');
  assert.ok(!timeBarOf(time, 'finish').includes('data-compressed'), 'other steps are not compressed');
  assert.match(html, /wall time 10 min 00 s/i, 'the wall time is the latest end in the schedule');
  const even = renderFlow({ nodes: [step('a'), step('b', ['a'])] }, 'run');
  assert.ok(!even.includes('data-compressed') && !even.includes('axis-break'), 'no step over half the wall time, no break');
});

// DH-1795: the Time bars share one scale; the one long step is shortened to at least twice the longest other step, never
// past its own time.
test('time to scale', () => {
  const chain = renderFlow({ nodes: [
    step('implement', [], { durationMs: 13.5 * MIN }), step('review', ['implement'], { durationMs: 4 * MIN }), step('fix', ['review'], { durationMs: 2 * MIN }),
  ] }, 'run');
  const tw = (html, id) => varOf(timeBarOf(timeOf(html), id), 'tw');
  assert.ok(Math.abs(tw(chain, 'review') - 2 * tw(chain, 'fix')) <= 1, `review (${tw(chain, 'review')}%) is twice fix (${tw(chain, 'fix')}%)`);
  const implement = timeBarOf(timeOf(chain), 'implement');
  assert.match(implement, /class="axis-break"[^>]*>≈</, 'the long step carries the ≈ mark');
  assert.match(implement, /<span class="dur">13 min 30 s<\/span>/, 'and its real time');
  assert.ok(tw(chain, 'implement') >= 2 * tw(chain, 'review') - 0.01, `implement (${tw(chain, 'implement')}%) is at least twice review (${tw(chain, 'review')}%)`);
  const close = renderFlow({ nodes: [step('ten', [], { durationMs: 10 * MIN }), step('nine', ['ten'], { durationMs: 9 * MIN })] }, 'run');
  assert.ok(tw(close, 'ten') <= (tw(close, 'nine') * 10) / 9 + 0.01, `the 10m bar (${tw(close, 'ten')}%) is never longer than it ran beside the 9m bar (${tw(close, 'nine')}%)`);
});

// A cycle with limit 3 that settled in round 2: round 3's steps were skipped and its check completed.
const cycle = () => ({
  nodes: [step('start'), ...[1, 2, 3].flatMap((r) => [
    step(`work-r${r}`, [r === 1 ? 'start' : `refine-cycle-check-r${r - 1}`], r === 3 ? { state: 'skipped', durationMs: null } : {}),
    step(`refine-cycle-check-r${r}`, [`work-r${r}`], { kind: 'exec', bookkeeping: true }),
  ])],
});

test('Flow and Time name the running review round until it settles', () => {
  for (const active of [1, 2]) {
    const graph = cycle();
    for (const n of graph.nodes) {
      if (n.round < active) continue;
      n.state = n.round === active && n.kind === 'agent' ? 'running' : 'pending';
      if (n.state === 'pending') n.durationMs = null;
    }
    const html = renderFlow(graph, 'run');
    for (const attr of ['data-cycle', 'data-time-cycle']) {
      const heading = html.match(new RegExp(`${attr}="refine-cycle"[^>]*>([^<]*)<`))?.[1];
      assert.equal(heading, `refine-cycle · limit 3 · round ${active} running`, attr);
    }
  }
});

test('rounds', () => {
  const chips = new Map([[1, { text: '1 blocker', state: 'blocked' }], [2, { text: 'approved', state: 'passed' }]]);
  const html = renderFlow(cycle(), 'run', { chips });
  const bands = [...html.matchAll(/<div class="band pos w" data-round="(\d+)"[^>]*><span class="band-label">([\s\S]*?)<\/span><\/div>/g)];
  assert.deepEqual(bands.map((m) => m[1]), ['1', '2'], 'a band for each round that ran, none for round 3');
  assert.match(bands[0][2], /^Round 1 <span class="sign sign-failed"><span class="sign-icon" aria-hidden="true">✕<\/span>1 blocker<\/span>$/);
  assert.match(bands[1][2], /^Round 2 <span class="sign sign-done"><span class="sign-icon" aria-hidden="true">✓<\/span>approved<\/span>$/);
  const brackets = [...html.matchAll(/<div class="cycle pos w" data-cycle="[^"]*"[^>]*>([^<]*)<\/div>/g)].map((m) => m[1]);
  assert.deepEqual(brackets, ['refine-cycle · limit 3 · settled in round 2'], 'one bracket naming the cycle, its limit and the round it settled in');
  const skipped = [...html.matchAll(/<p class="muted round-skip" data-round="(\d+)">([^<]*)<\/p>/g)];
  assert.deepEqual(skipped.map((m) => [m[1], m[2]]), [['3', 'Round 3 skipped, not needed (2 steps not drawn)']], 'one line says round 3 was not needed');
  const plain = renderFlow({ nodes: [step('a'), step('fix-r1', ['a']), step('fix-r2', ['fix-r1'])] }, 'run');
  assert.match(plain, /data-cycle="rounds"[^>]*>rounds · limit 2 · settled in round 2</, 'with no round check the cycle is `rounds`');
  assert.ok(!html.includes('<details class="round'), 'no old round groups');
});

test('marks and theme', () => {
  const html = flowOf(renderFlow(cycle(), 'run'));
  // DH-1793: a run's round checks are bookkeeping, so they are marks in place; the bands and the bracket span them too.
  const books = cycle().nodes.filter((n) => n.bookkeeping && n.round < 3).map((n) => n.id);
  for (const id of books) assert.match(barOf(html, id).split('>')[0], /\bmark\b/, `${id} is a mark`);
  assert.deepEqual(bars(html).map((b) => b.id).sort(), cycle().nodes.filter((n) => n.round !== 3).map((n) => n.id).sort(), 'the not-needed round 3 is not drawn');
  const box = (re) => html.match(re)?.slice(1).map(Number);
  const [w1x, c1] = [varOf(barOf(html, 'work-r1'), 'fx'), barOf(html, 'refine-cycle-check-r1')];
  const [bx, bw] = box(/data-round="1" style="--fx:([\d.]+)%;--fw:([\d.]+)%"/);
  assert.ok(bx === w1x && Math.abs(bx + bw - varOf(c1, 'fx') - varOf(c1, 'fw')) < 0.02, 'round 1\'s band spans its step and its check');
  const c2 = barOf(html, 'refine-cycle-check-r2');
  const [cx, cw] = box(/data-cycle="refine-cycle" style="--fx:([\d.]+)%;--fw:([\d.]+)%"/);
  assert.ok(cx === w1x && Math.abs(cx + cw - varOf(c2, 'fx') - varOf(c2, 'fw')) < 0.02, 'the bracket spans the drawn steps of the rounds that ran');
  assert.ok(!html.includes('Show all steps'));
  // The style uses the shell's tokens only: no colour literal outside a var(--...) reference.
  const bare = FLOW_STYLE.replace(/var\(--[\w-]+\)/g, '');
  assert.deepEqual(bare.match(/#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/g), null, 'no colour literal');
  assert.match(FLOW_STYLE, /var\(--accent\)/, 'and it does use the tokens');
  const linked = renderFlow(cycle(), 'run', { consoleUrl: 'http://127.0.0.1:9/', runId: 'run-1' });
  assert.match(barOf(linked, 'work-r1'), /^<a [^>]*href="http:\/\/127\.0\.0\.1:9\/console\/r\/run-1\?node=work-r1" target="_blank" rel="noopener noreferrer"/, 'a step links its transcript when the console is known');
});

// DH-1457: rows packed per mode, not-needed rounds folded, names never cut.
const rowOf = (bar, mode) => Number(bar.match(new RegExp(`--r${mode}:(\\d+)`))?.[1]);
const edgeEnd = (html, from, to, mode) => Number(html.match(new RegExp(`data-from="${from}" data-to="${to}">[\\s\\S]*?class="e-${mode}" d="[^"]*V([\\d.]+)H`))?.[1]);

test('packed rows', () => {
  const nodes = [
    step('x', [], { lane: 'Other' }),
    step('long', ['x'], { lane: 'Pack' }),
    step('p', ['x'], { lane: 'Pack', durationMs: 1000 }),
    step('q', ['p'], { lane: 'Pack', durationMs: 1000 }),
    step('r', ['p'], { lane: 'Pack', durationMs: 1000 }), // DH-1795: beside q, as a Time bar never overlaps one it waits for
  ];
  const html = renderFlow({ nodes }, 'run');
  const flow = html.slice(0, html.indexOf('<div class="time-chart"')), time = timeOf(html);
  assert.match(flow, /<div class="lane" data-lane="Pack" style="--rows:2;/, 'in Flow the lane is as tall as its Flow rows');
  const ids = ['long', 'p', 'q', 'r'];
  assert.equal(Math.max(...ids.map((id) => rowOf(barOf(flow, id), 'f'))), 1, 'Flow packs the lane into two rows');
  const rows = Math.max(...ids.map((id) => rowOf(timeBarOf(time, id), 't'))) + 1;
  assert.ok(rows > 2, `Time packs it into more rows (${rows})`);
  assert.match(time, new RegExp(`<div class="lane" data-lane="Pack" style="--rows:${rows};`), 'in Time the lane is as tall as its Time rows');
  // The Pack lane sits under Other's one row: an edge ends on the row of its own mode.
  assert.equal(edgeEnd(flow, 'p', 'q', 'flow'), 1 + rowOf(barOf(flow, 'q'), 'f') + 0.5, 'a Flow edge uses the Flow row');
  assert.equal(timeEdgeEnd(time, 'p', 'q'), 1 + rowOf(timeBarOf(time, 'q'), 't') + 0.5, 'a Time edge uses the Time row');
});

test('not-needed round', () => {
  // A groom-shaped run with limit 3 that settled in round 1: rounds 2 and 3 skipped but for their completed checks.
  const settled = { nodes: [
    step('provenance', [], { kind: 'exec', bookkeeping: true }),
    ...[1, 2, 3].flatMap((r) => {
      const skip = r > 1 ? { state: 'skipped', durationMs: null } : {};
      return [
        step(`draft-r${r}`, [r === 1 ? 'provenance' : `refine-cycle-check-r${r - 1}`], skip),
        step(`grill-r${r}`, [`draft-r${r}`], skip),
        step(`refine-cycle-check-r${r}`, [`grill-r${r}`], { kind: 'exec', bookkeeping: true }),
      ];
    }),
    step('final-gate', ['refine-cycle-check-r3'], { kind: 'exec', gate: true }),
  ] };
  const html = renderFlow(settled, 'run');
  assert.deepEqual(bars(html).map((b) => b.id).filter((id) => /-r[23]$/.test(id)), [], 'no bar for a round-2 or round-3 step');
  const skipped = [...html.matchAll(/<p class="muted round-skip" data-round="(\d+)">([^<]*)<\/p>/g)].map((m) => [m[1], m[2]]);
  assert.deepEqual(skipped, [['2', 'Round 2 skipped, not needed (3 steps not drawn)'], ['3', 'Round 3 skipped, not needed (3 steps not drawn)']]);
  const into = [...html.matchAll(/<g class="edge" data-from="([^"]+)" data-to="final-gate">/g)].map((m) => m[1]);
  assert.deepEqual(into, ['refine-cycle-check-r1'], "the edge into the final gate runs from the last drawn round-1 step, its check's mark");
  assert.match(html, /refine-cycle · limit 3 · settled in round 1</, 'the bracket still counts every round');
  const one = renderFlow({ nodes: [step('a'), step('fix-r1', ['a']), step('fix-r2', ['fix-r1'], { state: 'skipped', durationMs: null })] }, 'run');
  assert.match(one, />Round 2 skipped, not needed \(1 step not drawn\)</, 'one step is `1 step`');
});

test('names in full', () => {
  const odd = { nodes: [step('a'), step('a-step-with-a-rather-long-name-and-no-duration', ['a'], { durationMs: null }), step('z', ['a'], { durationMs: 30 * MIN })] };
  const charts = [renderFlow(groom(), 'run'), renderFlow(cycle(), 'run'), renderFlow(odd, 'run')];
  assert.deepEqual(charts.map((html) => html.includes('<div class="time-chart"')), [true, true, false], 'odd recorded no duration for a finished step, so it has no Time chart');
  for (const html of charts) {
    // Flow widths against the Flow chart's track, Time widths against the Time chart's.
    for (const flow of flowOf(html).split('<div class="flow-chart"').slice(1).map((x) => `<div class="flow-chart"${x}`)) {
      const track = trackOf(flow);
      for (const { id } of bars(flow)) {
        const bar = barOf(flow, id), min = pxOf(bar, 'min');
        // DH-1793: a bookkeeping step's mark shows no name.
        if (!/\bmark\b/.test(bar.split('>')[0])) assert.ok(min >= id.length * CHAR_WIDTH, `${id}: --min ${min} holds its name`);
        assert.ok((varOf(bar, 'fw') * track) / 100 >= min, `${id}: its Flow width is at least --min`);
      }
    }
    if (!html.includes('<div class="time-chart"')) continue;
    const time = timeOf(html), track = trackOf(html, 'time');
    for (const [, id] of time.matchAll(/data-time-node="([^"]+)"/g)) {
      const bar = timeBarOf(time, id);
      assert.ok((varOf(bar, 'tw') * track) / 100 >= pxOf(bar, 'min'), `${id}: its Time width is at least --min`);
    }
  }
  assert.ok(!FLOW_STYLE.includes('text-overflow:ellipsis'), 'no name is cut with an ellipsis');
});

// DH-1425: the step card, the run header, the time block and the phone list.
const text = (html) => html.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
const listed = (html, key) => [...(html.match(new RegExp(`data-list="${key}">([\\s\\S]*?)</ul>`))?.[1] ?? '').matchAll(/<li>(?:<a [^>]*>)?([^<]+)/g)].map((m) => m[1]);

test('step card', () => {
  const g = groom();
  Object.assign(g.nodes.find((n) => n.id === 'risk-r1'), {
    about: 'Reads the plan for risks.', model: 'opus', effort: 'high', startedAt: Date.parse('2026-12-01T10:03:00Z'),
    durationMs: 90_000, cost: 0.25, tokens: { input: 1200, output: 340, cacheRead: 900 },
  });
  const html = renderStepCard(g, 'risk-r1', { consoleUrl: 'http://127.0.0.1:9/', runId: 'run-1', detail: { steps: new Set(['risk-r1']) }, stepHref: (id) => `?step=${id}` });
  const t = text(html);
  for (const want of ['Reads the plan for risks.', 'opus, effort high', '2026-12-01 10:03:00 UTC', '1 min 30 s', '$0.25']) assert.ok(t.includes(want), `the card shows ${want}`);
  assert.ok(html.includes('<span title="1,540 tokens">1.5k</span> (<span title="1,200 tokens">1.2k</span> in, <span title="340 tokens">340</span> out)'), 'the tokens read short, each exact count on hover');
  assert.deepEqual(listed(html, 'waited'), ['write-r1'], 'the steps it waited for');
  assert.deepEqual(listed(html, 'beside'), ['structure-r1'], 'the steps of its Flow level');
  assert.deepEqual(listed(html, 'led'), ['merge-r1'], 'the steps that waited for it');
  assert.ok(html.includes('<a href="?step=write-r1">write-r1</a>'), 'a listed step opens its own card');
  assert.match(html, /href="http:\/\/127\.0\.0\.1:9\/console\/r\/run-1\?node=risk-r1" target="_blank"/, 'the transcript link');
  assert.ok(html.includes('href="#step-risk-r1"'), 'the link to the step on the run detail');
  // DH-1794: the State fact says the state in words.
  const states = groom();
  Object.assign(states.nodes.find((n) => n.id === 'risk-r1'), { state: 'running' });
  Object.assign(states.nodes.find((n) => n.id === 'merge-r1'), { state: 'pending' });
  const stateOf = (card) => text(card.match(/<dt>State<\/dt><dd>([\s\S]*?)<\/dd>/)?.[1] ?? '');
  assert.equal(stateOf(renderStepCard(states, 'risk-r1')), 'running now', 'a running step says running now');
  assert.equal(stateOf(renderStepCard(states, 'merge-r1')), 'not yet', 'a pending step says not yet');
  const plain = text(renderStepCard(groom(), 'load'));
  assert.ok(plain.includes('load: no description'), 'a step with no description shows its id and no description');
  assert.match(plain, /Runner ?automatic check/, 'a script step is an automatic check');
  assert.match(renderStepCard(groom(), 'nope'), /No step named nope/, 'an unknown step is named');
});

// DH-1794: each step says its state in words on its Flow bar and its phone item; a mark (a bookkeeping or, DH-1839, a
// skipped step) in its hover text.
test('states in words', () => {
  const words = { completed: 'done', running: 'running now', waiting: 'waiting', failed: 'failed', stopped: 'stopped', skipped: 'skipped', pending: 'not yet' };
  const ids = Object.keys(words).map((_, i) => `s${i + 1}`);
  const nodes = [...Object.keys(words).map((state, i) => step(ids[i], i ? [ids[i - 1]] : [], { state })),
    step('tidy', [ids.at(-1)], { kind: 'exec', bookkeeping: true, state: 'pending', durationMs: null })];
  const html = renderFlow({ nodes }, 'run');
  const phone = html.match(/<ol class="flow-list">([\s\S]*?)<\/ol>/)[1];
  const phoneOf = (id) => phone.slice(phone.lastIndexOf('<', phone.indexOf(`data-phone="${id}"`))).split(/<\/(?:a|div)>/)[0];
  Object.values(words).forEach((word, i) => {
    if (word !== 'skipped') assert.match(text(barOf(flowOf(html), ids[i])), new RegExp(`\\b${word}\\b`), `${ids[i]}'s Flow bar says ${word}`);
    assert.match(text(phoneOf(ids[i])), new RegExp(`\\b${word}\\b`), `${ids[i]}'s phone item says ${word}`);
  });
  for (const [id, word] of [['tidy', 'not yet'], ['s6', 'skipped']]) {
    const mark = barOf(flowOf(html), id);
    assert.match(mark, new RegExp(`class="flow-bar [^"]*\\bmark\\b[^>]*title="${id}, ${word}`), `${id} is a mark carrying its word in its hover text`);
    assert.ok(!text(mark).includes(word), 'and shows only its sign');
    assert.match(text(phoneOf(id)), new RegExp(`\\b${word}\\b`), `${id}'s phone item says its word`);
  }
  assert.match(html, /<span class="sign-icon sign-running" title="running now">/, "an icon's hover text is its word");
});

// Settled in round 2 (round 3 not needed), two steps side by side in each round.
const settledRun = () => ({ nodes: [
  step('prep', [], { kind: 'exec', durationMs: MIN }),
  step('left-r1', ['prep'], { durationMs: 10 * MIN, cost: 1 }),
  step('right-r1', ['prep'], { durationMs: 10 * MIN, cost: 0.5 }),
  step('left-r2', ['left-r1', 'right-r1'], { durationMs: 5 * MIN, cost: 0.25 }),
  step('right-r2', ['left-r1', 'right-r1'], { durationMs: 5 * MIN, cost: 0.25 }),
  step('left-r3', ['left-r2', 'right-r2'], { state: 'skipped', durationMs: null }),
] });

// DH-1838: the run header's figures that show nowhere else, model time and time saved, lead the time block.
test('time figures', () => {
  const t = text(renderTimeBlock(settledRun(), { wallMs: 21 * MIN }));
  const at = ['Model time 30 min 00 s', 'Time saved 10 min 00 s'].map((s) => t.indexOf(s));
  assert.ok(at[0] > 0 && at[1] > at[0], `model time, then time saved: ${t}`);
  assert.ok(!/Wall time|Cost|settled/.test(t), 'the wall time, cost and state are the header card\'s');
  assert.ok(text(renderTimeBlock(settledRun())).includes('Time saved 15 min 00 s'), 'with no wallMs the chart wall time counts');
  assert.ok(!text(renderTimeBlock(settledRun(), { wallMs: 40 * MIN })).includes('Time saved'), 'no time saved when the steps took no longer than the wall time');
});

test('time block', () => {
  const nodes = [
    step('prep', [], { lane: 'Prepare', durationMs: MIN }),
    step('write', ['prep'], { lane: 'Writer', durationMs: 3 * MIN }),
    step('check-a', ['write'], { lane: 'Check', durationMs: 9 * MIN }),
    step('check-b', ['write'], { lane: 'Check', durationMs: 8 * MIN }),
    step('note', ['check-a'], { lane: 'Writer', durationMs: null }),
  ];
  const html = renderTimeBlock({ nodes });
  assert.match(html, /Where the time went/);
  const lanes = [...html.matchAll(/<li data-lane="([^"]+)"[^>]*>[\s\S]*?<span class="lt-time">([^<]+)<\/span>/g)].map((m) => [m[1], m[2]]);
  assert.deepEqual(lanes, [['Prepare', '1 min 00 s'], ['Writer', '3 min 00 s'], ['Check', '17 min 00 s']], 'time per lane');
  const lead = [...html.matchAll(/<p class="time-lead">([^<]*)<\/p>/g)].map((m) => m[1]);
  assert.equal(lead.length, 1, 'one line names the lane');
  assert.match(lead[0], /^Check took 81% /);
});

// DH-2897: a finished step's box holds its name, time and result; what model a step still to run gets is news.
test('the box of a finished step leaves out its model, which stands under Steps; a planned or running step names it', () => {
  const model = 'gpt-6.3-astra, high';
  const states = ['completed', 'failed', 'stopped', 'running', 'pending', 'waiting'];
  const html = renderFlow({ nodes: states.map((state, i) => step(state, i ? [states[i - 1]] : [], { state, label: model, durationMs: i < 3 ? MIN : null })) }, 'run');
  const item = (id) => html.slice(html.indexOf(`data-phone="${id}"`)).split(/<\/(?:a|div)>/)[0];
  for (const state of states) {
    const done = ['completed', 'failed', 'stopped'].includes(state);
    assert.equal(item(state).includes('class="model"'), !done, `phone item, ${state}`);
    if (state !== 'running') assert.equal(barOf(html, state).includes('class="model"'), !done, `box, ${state}`);
    if (done) assert.match(barOf(html, state), new RegExp(`class="name">${state}<[\\s\\S]*class="dur">1 min 00 s<`), 'its name and time stay');
  }
});

test('phone', () => {
  const html = renderFlow(groom(), 'run');
  const list = html.match(/<ol class="flow-list">([\s\S]*?)<\/ol>/)?.[1];
  assert.ok(list, 'an ordered list of the steps');
  const levels = [...list.matchAll(/<li class="fl-level([^"]*)"[^>]*>([\s\S]*?)<\/li>/g)];
  const pair = levels.find((m) => m[2].includes('data-phone="structure-r1"'));
  assert.ok(pair && pair[2].includes('data-phone="risk-r1"') && pair[1].includes('fl-bracket'), 'the two parallel steps sit under one bracket');
  assert.equal(levels.filter((m) => m[1].includes('fl-bracket')).length, 1, 'only that level is bracketed');
  assert.ok(!list.includes('fl-gates'), 'a run counts no gates line');
  assert.match(list, /class="fl-step kind-script sign-done fl-quiet" data-phone="provenance"/, 'a bookkeeping step is a small item of its own (DH-1793)');
  assert.match(FLOW_STYLE, /(^|[}\n])\.flow-list\{display:none/, 'the list is hidden on a wide screen');
  const phone = FLOW_STYLE.slice(FLOW_STYLE.indexOf('@media (max-width:760px){'));
  assert.ok(phone.length > 30, 'a phone rule');
  assert.match(phone, /\.flow-scroll[^{]*\{display:none\}/, 'the phone hides the chart');
  assert.match(phone, /\.flow-list\{display:block\}/, 'and shows the list');
});

// DH-1793: a long run's Flow is one chart, wider than its box, which scrolls sideways; with no step timing it offers no Time.
test('long run', () => {
  const ids = Array.from({ length: 28 }, (_, i) => `step-${String(i + 1).padStart(2, '0')}-review`);
  const run = renderFlow({ nodes: ids.map((id, i) => step(id, i ? [ids[i - 1]] : [], { state: 'pending', durationMs: null, model: 'claude-opus-5-5', effort: 'xhigh' })) }, 'run');
  assert.equal([...run.matchAll(/class="flow-chart"/g)].length, 1, 'a run of that chain is drawn as one Flow chart');
  assert.ok(trackOf(run) + 120 > 1098 && !run.includes('continued below'), `wider than its 1,098 px box (${trackOf(run) + 120} px), not cut`);
  assert.match(FLOW_STYLE, /(^|[}\n])\.flow-scroll\{overflow-x:auto/, 'its box scrolls sideways');
  assert.ok(!run.includes('fm-time'), 'with no Time radio, since no step ran');
});

// DH-1688: a plan page is one top-to-bottom column of step cards, the repeating steps framed under their cycle.
// A plan's graph as the definition page builds it: the shipped definition read by buildGraph, each step with its model
// and effort.
const planOf = (name) => {
  const definition = shippedPlan(name);
  const byId = new Map(definition.nodes.map((n) => [n.id, n]));
  const graph = buildGraph({ definition, events: [], run: null, record: null, now: 0 });
  return { definition, html: renderPlan({ nodes: graph.nodes.map((n) => ({ ...n, model: byId.get(n.id).model, effort: byId.get(n.id).effort })) }) };
};
const cards = (html) => [...html.matchAll(/<div class="pf-card ([^"]*)" data-node="([^"]+)" data-lane="([^"]+)"[^>]*>([\s\S]*?)<\/div>/g)].map((m) => ({ cls: m[1], id: m[2], lane: m[3], body: m[4] }));
const cardOf = (html, id) => cards(html).find((c) => c.id === id);
// A frame from its opening <li> to its own closing tag.
const frameOf = (html, name) => {
  const at = html.indexOf(`<li class="pf-frame" data-cycle="${name}"`);
  if (at < 0) return null;
  const re = /<li\b|<\/li>/g;
  re.lastIndex = at;
  for (let depth = 0, m; (m = re.exec(html));) if (!(depth += m[0] === '</li>' ? -1 : 1)) return html.slice(at, re.lastIndex);
  return null;
};
const labelOf = (frame) => frame.match(/^<li [^>]*><span class="label">([^<]*)<\/span>/)?.[1];
// A round step is one card under its name without `-r<N>`; a wait on an earlier round is the cycle repeating, no order.
const base = (id) => id.replace(/-r\d+$/, '');
const roundOf = (id) => Number(id.match(/-r(\d+)$/)?.[1] ?? 0);

test('plan order', () => {
  const { definition, html } = planOf('hornbook-task');
  const list = cards(html);
  assert.deepEqual(list.map((c) => c.id), ['provenance', 'implement', 'implement-decision', 'implement-decision-wait', 'implement-continue',
    'implement-continue-check', 'implement-result', 'verify', 'review-head', 'first-look', 'review', 'save-review', 'fix', 'fix-check', 'review-cycle-check',
    'review-cycle', 'final-gate'], 'one card per step, a round step once, in the order the steps run');
  const first = new Map();
  for (const n of definition.nodes) if (!first.has(base(n.id))) first.set(base(n.id), n);
  for (const c of list) {
    const n = first.get(c.id);
    assert.ok(n.lane && n.about, `${c.id} has a lane and a description in the definition`);
    assert.equal(c.lane, n.lane, `${c.id} is marked with its lane`);
    assert.ok(c.body.includes(`<span class="pf-lane">${esc(n.lane)}</span>`), `${c.id} shows its lane word`);
    assert.ok(c.body.includes(`<p class="pf-about">${esc(n.about)}</p>`), `${c.id} shows its hb:about text`);
    assert.ok(c.body.includes(`<span class="pf-name">${esc(c.id)}</span>`), `${c.id} shows its name`);
  }
  assert.ok(!html.includes('continued below'), 'one flow, no break');
  assert.ok(!html.includes('flow-chart') && !html.includes('flow-edges'), 'no lane chart and no lines drawn over the steps');
  // Every shipped plan lists each step after the steps it waits for.
  for (const name of ['hornbook-task', 'hornbook-groom']) {
    const plan = planOf(name);
    const at = new Map(cards(plan.html).map((c, i) => [c.id, i]));
    assert.equal(at.size, new Set(plan.definition.nodes.map((n) => base(n.id))).size, `${name}: one card per step name`);
    for (const n of plan.definition.nodes) {
      for (const d of n.depends_on) {
        if (roundOf(d) && roundOf(d) < roundOf(n.id)) continue;
        if (base(d) !== base(n.id)) assert.ok(at.get(base(d)) < at.get(base(n.id)), `${name}: ${base(d)} comes before ${base(n.id)}`);
      }
    }
  }
});

test('plan words: no shipped description of a workflow or a step holds a command\'s word for a stage', () => {
  const held = [];
  for (const name of fs.readdirSync(new URL('../components/workflows/', import.meta.url)).filter((n) => n.startsWith('hornbook-'))) {
    const plan = shippedPlan(name);
    assert.ok(plan.about, `${name} has a description`);
    for (const { id = name, about } of [{ about: plan.about }, ...plan.nodes]) {
      const word = about?.match(/\b(?:READY|VERIFY|ACCEPTANCE|REFINING|IMPLEMENTING|DONE)\b/)?.[0];
      if (word) held.push(`${name}, ${id}: ${word}`);
    }
  }
  assert.deepEqual(held, [], 'the workflow pages show these texts');
});

test('plan cycles', () => {
  const { html } = planOf('hornbook-task');
  assert.equal(html.match(/class="pf-frame"/g)?.length, 2, 'one frame per cycle');
  const review = frameOf(html, 'review-cycle'), fix = frameOf(html, 'fix');
  assert.ok(review && fix && review.includes(fix), 'the fix cycle is framed inside the review cycle');
  assert.match(labelOf(review), /^review-cycle\b.*up to 3\b/, 'the review cycle has its own label naming its limit');
  assert.match(labelOf(fix), /^fix\b.*up to 3\b/, 'and so has the fix cycle');
  assert.equal(review.match(/class="label"/g).length, 2, 'two label elements, never one over the other');
  assert.deepEqual(cards(fix).map((c) => c.id), ['fix', 'fix-check']);
  assert.deepEqual(cards(review).map((c) => c.id), ['review-head', 'first-look', 'review', 'save-review', 'fix', 'fix-check', 'review-cycle-check']);
  // A plain round with no round check is one `rounds` frame; a step only later rounds hold runs only in some cases.
  const plain = renderPlan({ nodes: [step('a'), step('fix-r1', ['a']), step('fix-r2', ['fix-r1']), step('resume-r2', ['fix-r2'], { kind: 'exec' }), step('z', ['resume-r2'])] });
  assert.match(labelOf(frameOf(plain, 'rounds')), /^rounds\b.*up to 2\b/);
  assert.deepEqual(cards(plain).map((c) => c.id), ['a', 'fix', 'resume', 'z']);
  assert.match(cardOf(plain, 'resume').body, /<span class="pf-if" title="runs from round 2 on">only in some cases<\/span>/);
  assert.ok(!renderPlan({ nodes: [step('a'), step('b', ['a'])] }).includes('pf-frame'), 'no round, no frame');
});

test('plan cards', () => {
  const { definition, html } = planOf('hornbook-task');
  const fix = definition.nodes.find((n) => n.id === 'fix-r1'), review = definition.nodes.find((n) => n.id === 'review-r1');
  assert.ok(fix.when && !review.when);
  assert.ok(cardOf(html, 'fix').body.includes(`<span class="pf-if" title="${esc(`runs only if: ${fix.when}`)}">only in some cases</span>`), 'a conditional step says so, its condition on hover');
  assert.ok(!cardOf(html, 'review').body.includes('pf-if'), 'an unconditional step does not');
  const ai = cardOf(html, 'review'), auto = cardOf(html, 'review-head');
  assert.match(ai.cls, /\bkind-ai\b/);
  assert.ok(ai.body.includes(`AI step: ${esc(review.model)}, effort ${esc(review.effort)}`), 'an AI step names its model and effort');
  assert.match(auto.cls, /\bkind-script\b/);
  assert.ok(auto.body.includes('automatic check') && !auto.body.includes('AI step'), 'a script step is an automatic check');
  // DH-3182: a script that starts an agent says so, on the plan and on the step's card of a run of the same workflow.
  const look = cardOf(html, 'first-look'), runnerOf = (id) => text(/<dt>Runner<\/dt><dd>([\s\S]*?)<\/dd>/.exec(renderStepCard(buildGraph({ record: null, definition }), id))?.[1] ?? '');
  assert.ok(look.body.includes('an AI agent, started by a script') && !look.body.includes('automatic check'), `the first look is an agent's work: ${look.body}`);
  assert.deepEqual(['first-look-r1', 'review-head-r1'].map(runnerOf), ['an AI agent, started by a script', 'automatic check'], 'and a run says the same of both');
  const rule = (sel) => [...FLOW_STYLE.matchAll(/([^{}]+)\{([^}]*)\}/g)].filter((m) => m[1].split(',').map((s) => s.trim()).includes(sel)).map((m) => m[2]).join(';');
  // DH-1767: a kind's face is one rule for a plan card and a run's bar and item.
  const kind = (k) => [...FLOW_STYLE.matchAll(/([^{}]+)\{([^}]*)\}/g)].filter((m) => m[1].trim().endsWith(`.fl-step).${k}`)).map((m) => m[2]).join(';');
  assert.ok(kind('kind-ai') && kind('kind-script') && kind('kind-ai') !== kind('kind-script'), 'automatic checks look different from AI steps');
  assert.ok(!/fm-time|flow-mode|>Time</.test(html), 'a plan offers no Time view');
  assert.match(rule('.pf-card'), /overflow-wrap:anywhere/, 'a card wraps its words, so a phone needs no sideways scroll');
  // Steps of one level sit side by side in one row.
  const beside = renderPlan({ nodes: [step('a'), step('b', ['a']), step('c', ['a']), step('d', ['b', 'c'])] });
  const rows = [...beside.matchAll(/<li class="pf-row( pf-beside)?">([\s\S]*?)<\/li>/g)].map((m) => [Boolean(m[1]), cards(m[2]).map((c) => c.id)]);
  assert.deepEqual(rows, [[false, ['a']], [true, ['b', 'c']], [false, ['d']]]);
  assert.equal(renderPlan({ nodes: [] }), '', 'no step, no plan');
});

test('active pair stays outside both scroll boxes and model length leaves Time geometry alone', () => {
  const draw = model => renderFlow({ nodes: [step('long'), step('short', ['long'], { state: 'running', durationMs: 1, model })] });
  const name = 'astra'.repeat(40);
  const html = draw(name);
  assert.match(html.split('class="flow-scroll"')[0], new RegExp('short.*' + name));
  assert.ok(!barOf(html, 'short').replace(/<[^>]*>/g, '').includes(name));
  for (const key of ['tx', 'tw']) assert.equal(varOf(timeBarOf(html, 'short'), key), varOf(timeBarOf(draw('a'), 'short'), key));
});

const reviewRun = () => [
  step('verify', [], { lane: 'Check' }),
  ...[1, 2, 3].flatMap(r => [
    step(`review-r${r}`, r === 1 ? ['verify'] : [`fix-r${r - 1}`, 'verify'], { lane: 'Review', model: 'astra' }),
    step(`fix-r${r}`, [`review-r${r}`], { lane: 'Fix', state: r === 3 ? 'pending' : 'completed' }),
  ]),
  step('final-gate', ['fix-r1', 'fix-r2', 'fix-r3'], { lane: 'Finish', state: 'pending' }),
];

for (const mode of ['flow', 'time']) test(`${mode} routes three review rounds clear of bars and other branches`, () => {
  const nodes = reviewRun();
  const html = renderFlow({ nodes });
  const chart = mode === 'flow' ? flowOf(html) : timeOf(html);
  const unit = trackOf(chart, mode) / 100;
  const boxes = nodes.map(n => {
    const bar = mode === 'flow' ? barOf(chart, n.id) : timeBarOf(chart, n.id);
    const left = varOf(bar, mode[0] + 'x') * unit;
    return { left, right: left + varOf(bar, mode[0] + 'w') * unit, y: ['Check', 'Review', 'Fix', 'Finish'].indexOf(n.lane) + 0.5, id: n.id };
  });
  const paths = [...chart.matchAll(/<g class="edge" [^>]*from="([^"]+)" [^>]*to="([^"]+)"><path [^>]*? d="([^"]+)"([^>]*)/g)];
  assert.deepEqual(paths.map(([, a, b]) => [a, b]), nodes.flatMap(n => n.deps.map(d => [d, n.id])));
  const segments = [];
  for (const [, from, to, path] of paths) {
    const [, start, row] = path.match(/^M([\d.]+) ([\d.]+)/);
    let x = start * unit, y = +row;
    for (const [, axis, value] of path.matchAll(/([HV])([\d.]+)/g)) {
      const horizontal = axis === 'H';
      const next = horizontal ? value * unit : +value;
      const at = horizontal ? y : x;
      const [lo, hi] = [horizontal ? x : y, next].sort((a, b) => a - b);
      for (const box of boxes) {
        if ([from, to].includes(box.id)) continue;
        const hit = horizontal ? Math.abs(at - box.y) < 0.3 && hi > box.left && lo < box.right
          : at > box.left && at < box.right && lo < box.y + 0.3 && hi > box.y - 0.3;
        assert.ok(!hit, `${from} to ${to} crosses ${box.id}`);
      }
      for (const s of segments) if (s.axis === axis && s.at === at) {
        assert.ok(Math.min(hi, s.hi) - Math.max(lo, s.lo) <= (horizontal ? 14 : 0.1), `${from} to ${to} shares a track with ${s.link}`);
      }
      segments.push({ axis, at, lo, hi, link: from + ' to ' + to });
      if (horizontal) x = next;
      else y = next;
    }
    const target = boxes.find(b => b.id === to);
    assert.ok(Math.abs(target.left - x) < 1 && y === target.y);
  }
  assert.equal(new Set(paths.filter(([, a]) => a === 'verify').map(m => m[4].match(/var\(--chroma-\d\)/)?.[0])).size, 3);
  for (const [, a, b, , style] of paths) assert.equal(style.includes('stroke-dasharray'), ['fix-r3', 'final-gate'].includes(b), a + ' to ' + b);
});

test('unreached sources stay dashed through folded steps and reached joins', () => {
  for (const state of ['skipped', 'pending', 'completed']) {
    const nodes = [step('start'), step('check', ['start'], { state, bookkeeping: true }), step('join', ['check'])];
    const html = renderFlow({ nodes });
    for (const [chart, count] of [[flowOf(html), 2], [timeOf(html), 1]]) {
      const paths = [...chart.matchAll(/<path class="e-(?:time|flow)"[^>]+/g)];
      assert.equal(paths.length, count);
      for (const [path] of paths) assert.equal(path.includes('stroke-dasharray'), state !== 'completed', path);
    }
    assert.match(timeOf(html), /data-time-from="start" data-time-to="join"/);
  }
});

function runningGroom() {
  const definition = shippedPlan('hornbook-groom');
  const graph = buildGraph({ definition, events: [], now: 0, run: { id: 'groom', status: 'running' },
    record: { nodes: { provenance: 'completed', load: 'completed', 'baseline-check': 'completed', 'split-state': 'completed',
      'context-pack': 'completed', 'draft-r1': 'running' }, gates: { provenance: 'completed', 'baseline-check': 'completed', 'split-state': 'completed' } } });
  for (const n of graph.nodes) if (n.state !== 'pending') n.durationMs = 1000;
  // DH-2136: the full layout, later rounds drawn, which a live run folds (test/ui-flow-live.test.mjs); this routes its lines.
  return renderFlow({ ...graph, live: false });
}

const grooming = runningGroom();
for (const mode of ['flow', 'time']) {
  const chart = mode === 'flow' ? flowOf(grooming) : timeOf(grooming);
  const paths = [...chart.matchAll(/<g class="edge" [^>]*from="([^"]+)" [^>]*to="([^"]+)"><path [^>]*? d="([^"]+)"([^>]*)/g)];
  test(`${mode} separates long groom branches while draft-r1 runs`, () => {
    const unit = trackOf(chart, mode) / 100;
    const tracks = [], columns = [];
    const height = pxOf(chart, 'row');
    assert.ok(paths.some(([, , to]) => to === 'integrity'));
    for (const [, from, to, path] of paths) {
      let [, x, y] = path.match(/^M([\d.]+) ([\d.]+)/);
      for (const [, axis, value] of path.matchAll(/([HV])([\d.]+)/g)) {
        if (axis === 'V') {
          const lo = Math.min(y, value), hi = Math.max(y, value);
          for (const s of columns) if (s.x === x && s.from !== from && s.to !== to) {
            const shared = (Math.min(hi, s.hi) - Math.max(lo, s.lo)) * height;
            assert.ok(shared < 17, `${from} → ${to} shares ${shared}px vertically with ${s.from} → ${s.to}`);
          }
          columns.push({ x, lo, hi, from, to });
          y = value;
          continue;
        }
        const lo = Math.min(x, value), hi = Math.max(x, value);
        for (const s of tracks) if (s.y === y) {
          const shared = (Math.min(hi, s.hi) - Math.max(lo, s.lo)) * unit;
          assert.ok(shared < 17, `${from} → ${to} shares ${shared}px with ${s.link}`);
        }
        tracks.push({ y, lo, hi, link: from + ' → ' + to });
        x = value;
      }
    }
  });
  test(`${mode} distinguishes incoming groom branches even from busy forks`, () => {
    const join = paths.filter(([, , to]) => to === 'grill-risk-fresh-r2');
    assert.equal(join.length, mode === 'flow' ? 3 : 2);
    assert.equal(new Set(join.map(m => m[4].match(/--chroma-\d/)[0])).size, join.length);
  });
}

// DH-2878: a run stopped inside its review, whose two reviewers worked side by side.
const cutOff = () => ({ nodes: [
  step('implement', [], { lane: 'Builder', durationMs: 30 * MIN, startedAt: 0 }),
  step('review-r1', ['implement'], { lane: 'Reviewer', durationMs: 20 * MIN, startedAt: 30 * MIN }),
  step('second-review-r1', ['implement'], { lane: 'Reviewer', durationMs: 10 * MIN, startedAt: 30 * MIN }),
  step('review-r2', ['review-r1', 'second-review-r1'], { lane: 'Reviewer', state: 'stopped', durationMs: null, startedAt: null }),
] });

test('the time of a run stopped inside its review counts the time no step recorded and names the step at work', () => {
  const html = renderTimeBlock(cutOff(), { wallMs: 100 * MIN, stopped: true });
  assert.match(html, /<p class="time-lead">No step recorded 50 min 00 s of the run's 1 h 40 min; review-r2 was at work when it stopped\.<\/p>/, html);
  const shares = [...html.matchAll(/<li data-lane="([^"]+)"[\s\S]*?<span class="lt-time">([^<]*)<\/span><span class="lt-share">([^<]*)<\/span>/g)].map((m) => m.slice(1));
  assert.deepEqual(shares, [['Builder', '30 min 00 s', '27%'], ['Reviewer', '30 min 00 s', '27%'], ['No step recorded', '50 min 00 s', '45%']], 'the shares count that time; the steps side by side count once in it');
});

test('a run record gives the time block its step starts, so a builder no longer took the whole of a run cut off in its review', () => {
  const at = (min) => new Date(Date.parse('2026-12-01T10:00:00Z') + min * MIN).toISOString();
  const graph = buildGraph({ definition: { nodes: ['implement', 'review-r1'].map((id) => ({ id })) }, events: [], run: { status: 'cancelled' },
    record: { nodes: { implement: 'completed', 'review-r1': 'running' }, stepTimings: [{ node: 'implement', attempt: 1, state: 'completed', durationMs: 20 * MIN, startedAt: at(0) }, { node: 'implement', attempt: 2, state: 'completed', durationMs: 10 * MIN, startedAt: at(20) }] } });
  const html = renderTimeBlock(graph, { wallMs: 60 * MIN, stopped: true });
  assert.match(html, /No step recorded 30 min 00 s of the run's 1 h 00 min; review-r1 was at work when it stopped\./, html);
  assert.ok(!html.includes('100%'), html);
});

test('a review still running when the run was stopped is drawn as stopped, not settled', () => {
  const nodes = cutOff().nodes;
  const html = renderFlow({ nodes }, 'run');
  assert.match(html, /rounds · limit 2 · stopped in round 2/);
  assert.ok(!html.includes('settled in round'), html);
});
