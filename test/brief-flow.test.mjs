// DH-1757: hb brief's flow part, how fast work starts and lands. The counts run on in-memory receipt rows with an
// injected time; only the wiring test builds a small real ledger, as test/dh-51-brief.test.mjs does.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { flowFacts, flowLines, flowPart } from '../src/flow-pace.mjs';
import { brief, briefText } from '../src/brief.mjs';
import { makeReady, setup, snapshot, task } from './backlog-helpers.mjs';

process.env.HB_FETCH_WINDOW = '0';

const NOW = '2026-12-09T12:00:00.000Z';
const HOUR = 3600 * 1000;
const at = (hoursAgo) => new Date(Date.parse(NOW) - hoursAgo * HOUR).toISOString();

// Per window (newest first), `started` first claims and `landed` first verify receipts, each of a task of its own.
function rows(started, landed) {
  const out = [];
  let n = 0;
  for (const [w, count] of started.entries()) for (let i = 0; i < count; i++) out.push({ task: `S-${n++}`, type: 'claim', at: at(w * 24 + 1) });
  for (const [w, count] of landed.entries()) for (let i = 0; i < count; i++) out.push({ task: `L-${n++}`, type: 'verify', at: at(w * 24 + 2) });
  return out;
}
const stages = (counts) => Object.entries(counts).flatMap(([stage, count]) => Array.from({ length: count }, (_, i) => ({ id: `${stage}-${i}`, stage })));
const OPEN = stages({ READY: 10, IMPLEMENTING: 12, REVIEW: 8, VERIFY: 70, DONE: 40 });

// 50 started and 20 landed in each window; one landed task gets a second verify receipt, an older one is outside the
// windows, and a claim older than 3 days is left out.
const busy = () => {
  const r = rows([50, 50, 50], [20, 20, 20]);
  const landed = r.find((x) => x.type === 'verify');
  return [...r, { ...landed, at: at(0.5) }, { task: 'OLD', type: 'claim', at: at(80) }, { task: 'OLD', type: 'verify', at: at(73) }];
};

test('rates: first claims and first verify receipts per day over three days, a task counted once', () => {
  const facts = flowFacts(busy(), OPEN, NOW);
  assert.deepEqual(facts.started, { perDay: 50, total: 150, windows: [50, 50, 50] });
  assert.deepEqual(facts.landed, { perDay: 20, total: 60, windows: [20, 20, 20] });
  const [line] = flowLines(facts);
  assert.match(line, /started 50\/day/);
  assert.match(line, /landed 20\/day/);
});

test('VERIFY and estimate: open work over the slower rate, and none when nothing landed', () => {
  const [line] = flowLines(flowFacts(busy(), OPEN, NOW));
  assert.equal(line, 'flow (last 3 days): started 50/day, landed 20/day; VERIFY 70, landing behind starts; estimate: about 5 days for 100 open tasks at 20/day');
  const [none] = flowLines(flowFacts(rows([50, 50, 50], [0, 0, 0]), OPEN, NOW));
  assert.match(none, /estimate: none \(nothing landed in 3 days\)/);
});

test('bottleneck: landing behind two days running with a big VERIFY, and neither line when landing keeps up', () => {
  const lines = flowLines(flowFacts(busy(), OPEN, NOW));
  assert.equal(lines.length, 2);
  assert.match(lines[1], /^bottleneck: landing \(fewer landed than started 2 days running, VERIFY 70\)/);
  assert.match(lines[1], /pump\.lane/);
  assert.match(lines[1], /hb pump --builds/);
  const even = flowLines(flowFacts(rows([20, 50, 50], [20, 20, 20]), OPEN, NOW));
  assert.equal(even.length, 1);
  assert.doesNotMatch(even[0], /landing behind starts/);
  assert.doesNotMatch(even.join('\n'), /bottleneck/);
});

test('wiring: hb brief reads the ledger and prints a flow section', () => {
  const { project } = snapshot('brief flow two claims', () => {
    const p = setup(2);
    makeReady(p.project, 'DH-1');
    makeReady(p.project, 'DH-2');
    task(p.project, ['claim', 'DH-1'], { as: 'codex:w1' });
    task(p.project, ['claim', 'DH-2'], { as: 'codex:w2' });
    return p;
  });
  // The brief's time is a minute after the last claim the ledger holds, so no wall clock decides the window.
  const claims = task(project, ['history', '--json', '--no-fetch']).history.filter((r) => r.type === 'claim');
  const now = new Date(Math.max(...claims.map((r) => Date.parse(r.at))) + 60000).toISOString();
  const archon = { runs: () => ({ runs: [] }), get: () => ({}) };
  const result = brief(project, { fetch: false, now, archon });
  assert.equal(result.flow.started.total, 2);
  const text = briefText(result, now).split('\n');
  const at = text.indexOf('flow');
  assert.ok(at > 0, 'a flow section');
  assert.match(text[at + 1], /^ {2}flow \(last 3 days\): started 1\/day, landed 0\/day; VERIFY 0, landing behind starts; estimate: none \(nothing landed in 3 days\)$/);

  // Unreadable history: the part says why, and the other sections still print.
  const unreadable = flowPart(() => { throw new Error('history unreadable\nmore'); }, now);
  assert.deepEqual(unreadable, { unavailable: 'history unreadable' });
  const lines = briefText({ ...result, flow: unreadable }, now).split('\n');
  assert.equal(lines[lines.indexOf('flow') + 1], 'unavailable: history unreadable');
  for (const head of ['release', 'changed', 'spend', 'rules', 'goals']) assert.ok(lines.includes(head), head);
});
