// DH-1424: the lane chart of a run's steps (src/ui-flow.mjs), rendered in-process from step models shaped as buildGraph
// returns them. No server, console or browser.
import assert from 'node:assert/strict';
import test from 'node:test';
import { FLOW_STYLE, renderFlow } from '../src/ui-flow.mjs';

const MIN = 60_000;
// One step of the model; its round comes from a `-r<N>` suffix, as buildGraph reads it.
const step = (id, deps = [], x = {}) => ({
  id, deps, state: 'completed', hot: false, reason: null, round: /-r(\d+)$/.test(id) ? Number(id.match(/-r(\d+)$/)[1]) : null,
  kind: 'agent', gate: false, bookkeeping: false, pass: null, max: null, durationMs: MIN, cost: null, model: null, lane: null, ...x,
});
const bars = (html) => [...html.matchAll(/<(?:a|div) class="flow-bar [^"]*" data-node="([^"]+)" data-state="[^"]*" data-lane="([^"]+)"/g)].map((m) => ({ id: m[1], lane: m[2] }));
const barOf = (html, id) => html.slice(html.lastIndexOf('<', html.indexOf(`data-node="${id}"`))).split(/<\/(?:a|div)>/)[0];
const varOf = (bar, name) => Number(bar.match(new RegExp(`--${name}:([\\d.]+)%`))?.[1]);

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
  const html = renderFlow(groom(), 'run');
  const lanes = [...html.matchAll(/<div class="lane" data-lane="([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(lanes, ['Gates', 'Prepare', 'Drafter', 'Structure reviewer', 'Risk reviewer', 'Synthesizer'], 'one lane per name, in first-appearance order');
  const drawn = bars(html);
  assert.deepEqual(drawn.map((b) => b.id).sort(), groom().nodes.map((n) => n.id).sort(), 'one bar per step');
  for (const n of groom().nodes) {
    const lane = drawn.find((b) => b.id === n.id).lane;
    assert.equal(lane, n.bookkeeping ? 'Gates' : n.lane, `${n.id} is marked with its lane`);
    const section = html.slice(html.indexOf(`<div class="lane" data-lane="${lane}"`)).split('<div class="lane" ')[1];
    assert.ok(section.includes(`data-node="${n.id}"`), `${n.id} sits in its lane`);
  }
  const edges = [...html.matchAll(/<g class="edge" data-from="([^"]+)" data-to="([^"]+)">/g)].map((m) => `${m[1]}>${m[2]}`);
  const want = groom().nodes.flatMap((n) => n.deps.map((d) => `${d}>${n.id}`));
  assert.deepEqual(edges.sort(), want.sort(), 'one connector per dependency edge');
  const fx = (id) => varOf(barOf(html, id), 'fx');
  assert.equal(fx('structure-r1'), fx('risk-r1'), 'the parallel reviewers share a Flow position');
  assert.ok(fx('write-r1') < fx('risk-r1') && fx('risk-r1') < fx('merge-r1'), 'Flow places bars by dependency level');
  assert.equal(renderFlow({ nodes: [step('a'), step('b', ['a'])] }, 'run').match(/data-lane="([^"]+)"/)[1], 'Steps', 'a step with no lane is in Steps');
});

test('flow and time', () => {
  const nodes = [
    step('prepare', [], { durationMs: MIN }),
    step('build', ['prepare'], { kind: 'exec', gate: true, durationMs: 8 * MIN }),
    step('note', ['prepare'], { durationMs: null, state: 'pending' }),
    step('finish', ['build'], { durationMs: MIN }),
  ];
  const html = renderFlow({ nodes }, 'run');
  assert.ok(!html.includes('<script'), 'the switch needs no script');
  assert.match(html, /<input type="radio" class="flow-mode fm-flow"[^>]* checked><label[^>]*>Flow<\/label><input type="radio" class="flow-mode fm-time"[^>]*><label[^>]*>Time<\/label>/, 'a Flow and Time radio switch');
  for (const n of nodes) {
    const bar = barOf(html, n.id);
    for (const v of ['fx', 'fw', 'tx', 'tw']) assert.ok(Number.isFinite(varOf(bar, v)), `${n.id} has its --${v} position`);
  }
  // Time: build starts at prepare's end; wall time 10 minutes, so build is 80 percent of it and drawn shorter.
  const build = barOf(html, 'build');
  assert.match(build, /data-compressed/, 'the one step over half the wall time is compressed');
  assert.match(build, /class="axis-break"/, 'with an axis-break mark');
  assert.match(build, /<span class="dur">8m 00s<\/span>/, 'and its real duration as its label');
  assert.ok(varOf(build, 'tw') < 80, 'its Time width is shorter than its share of the wall time');
  assert.ok(varOf(barOf(html, 'finish'), 'tx') >= varOf(build, 'tx') + varOf(build, 'tw') - 0.01, 'a step starts at the end of the step it waited for');
  assert.match(barOf(html, 'note'), /data-duration="none"/, 'a step with no duration is marked');
  assert.equal(varOf(barOf(html, 'note'), 'tw'), 1.5, 'and is a minimum-width bar');
  assert.equal(varOf(barOf(html, 'note'), 'tx'), varOf(build, 'tx'), 'at its start, the end of its dependency');
  assert.ok(!barOf(html, 'finish').includes('data-compressed'), 'other steps are not compressed');
  assert.match(html, /wall time 10m 00s/, 'the wall time is the latest end in the schedule');
  const even = renderFlow({ nodes: [step('a'), step('b', ['a'])] }, 'run');
  assert.ok(!even.includes('data-compressed') && !even.includes('axis-break'), 'no step over half the wall time, no break');
});

// A cycle with limit 3 that settled in round 2: round 3's steps were skipped and its check completed.
const cycle = () => ({
  nodes: [step('start'), ...[1, 2, 3].flatMap((r) => [
    step(`work-r${r}`, [r === 1 ? 'start' : `refine-cycle-check-r${r - 1}`], r === 3 ? { state: 'skipped', durationMs: null } : {}),
    step(`refine-cycle-check-r${r}`, [`work-r${r}`], { kind: 'exec', bookkeeping: true }),
  ])],
});

test('rounds', () => {
  const chips = new Map([[1, { text: '1 blocker', state: 'blocked' }], [2, { text: 'approved', state: 'passed' }]]);
  const html = renderFlow(cycle(), 'run', { chips });
  const bands = [...html.matchAll(/<div class="band pos w" data-round="(\d+)"[^>]*><span class="band-label">([\s\S]*?)<\/span><\/div>/g)];
  assert.deepEqual(bands.map((m) => m[1]), ['1', '2'], 'a band for each round that ran, none for round 3');
  assert.match(bands[0][2], /^Round 1 <span class="chip round-chip v-blocked">1 blocker<\/span>$/);
  assert.match(bands[1][2], /^Round 2 <span class="chip round-chip v-passed">approved<\/span>$/);
  const brackets = [...html.matchAll(/<div class="cycle pos w" data-cycle="[^"]*"[^>]*>([^<]*)<\/div>/g)].map((m) => m[1]);
  assert.deepEqual(brackets, ['refine-cycle · limit 3 · settled in round 2'], 'one bracket naming the cycle, its limit and the round it settled in');
  const skipped = [...html.matchAll(/<p class="muted round-skip" data-round="(\d+)">([^<]*)<\/p>/g)];
  assert.deepEqual(skipped.map((m) => [m[1], m[2]]), [['3', 'Round 3 skipped, not needed']], 'one line says round 3 was not needed');
  const plain = renderFlow({ nodes: [step('a'), step('fix-r1', ['a']), step('fix-r2', ['fix-r1'])] }, 'run');
  assert.match(plain, /data-cycle="rounds"[^>]*>rounds · limit 2 · settled in round 2</, 'with no round check the cycle is `rounds`');
  assert.ok(!html.includes('<details class="round'), 'no old round groups');
});

test('diamonds and theme', () => {
  const html = renderFlow(cycle(), 'run');
  const books = cycle().nodes.filter((n) => n.bookkeeping).map((n) => n.id);
  for (const id of books) {
    assert.match(barOf(html, id), /^<div class="flow-bar pos w st-completed diamond" [^>]*data-lane="Gates"/, `${id} is a diamond in Gates`);
  }
  assert.deepEqual(bars(html).map((b) => b.id).sort(), cycle().nodes.map((n) => n.id).sort(), 'no step is hidden');
  assert.ok(!html.includes('Show all steps'));
  // The style uses the shell's tokens only: no colour literal outside a var(--...) reference.
  const bare = FLOW_STYLE.replace(/var\(--[\w-]+\)/g, '');
  assert.deepEqual(bare.match(/#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/g), null, 'no colour literal');
  assert.match(FLOW_STYLE, /var\(--accent\)/, 'and it does use the tokens');
  const linked = renderFlow(cycle(), 'run', { consoleUrl: 'http://127.0.0.1:9/', runId: 'run-1' });
  assert.match(barOf(linked, 'work-r1'), /^<a [^>]*href="http:\/\/127\.0\.0\.1:9\/console\/r\/run-1\?node=work-r1" target="_blank" rel="noopener noreferrer"/, 'a step links its transcript when the console is known');
  assert.match(renderFlow(cycle(), 'definition'), /<div class="flow definition">/, 'the definition mode marks the chart for dashed steps');
});
