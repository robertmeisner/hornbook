// DH-1757: hb brief's flow part, how fast work starts and lands. The counts run on in-memory receipt rows with an
// injected time; only the wiring test builds a small real ledger, as test/dh-51-brief.test.mjs does.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { flowFacts, flowLines, flowPart } from '../src/flow-pace.mjs';
import { brief, briefText } from '../src/brief.mjs';
import { makeReady, setup, snapshot, task } from './backlog-helpers.mjs';
import { NOW, OPEN, busy, even, rows, stages } from './flow-fixtures.mjs';

process.env.HB_FETCH_WINDOW = '0';

test('rates: first claims and first verify receipts per day over three days, a task counted once', () => {
  const facts = flowFacts(busy(), OPEN, NOW);
  assert.deepEqual(facts.started, { perDay: 50, total: 150, windows: [50, 50, 50] });
  assert.deepEqual(facts.landed, { perDay: 20, total: 60, windows: [20, 20, 20] });
  const [line] = flowLines(facts);
  assert.match(line, /started 50\/day/);
  assert.match(line, /landed 20\/day/);
});

test('landing can fall behind in the last 24 hours while leading over three days', () => {
  const history = rows([100, 91, 91], [90, 133, 134]);
  const lines = flowLines(flowFacts(history, OPEN, NOW));
  assert.equal(lines.length, 1);
  assert.match(lines[0], /started 94\/day, landed 119\/day; VERIFY 70; last 24 hours: 90 landed, 100 started, landing is behind/);
});

test('VERIFY and estimate: open work over the slower rate, and none when nothing landed', () => {
  const [line] = flowLines(flowFacts(busy(), OPEN, NOW));
  assert.equal(line, 'flow (last 3 days): started 50/day, landed 20/day; VERIFY 70; last 24 hours: 20 landed, 50 started, landing is behind; estimate: about 5 days for 100 open tasks at 20/day');
  const [none] = flowLines(flowFacts(rows([50, 50, 50], [0, 0, 0]), OPEN, NOW));
  assert.match(none, /estimate: none \(nothing landed in 3 days\)/);
});

test('one day and one task read in the singular', () => {
  const facts = flowFacts(busy(), OPEN, NOW);
  const at = (days, open) => flowLines({ ...facts, estimate: { days, open, perDay: 84, rate: 'landed' } })[0];
  assert.match(at(1, 1), /estimate: about 1 day for 1 open task at 84\/day$/);
  assert.match(at(2, 7), /estimate: about 2 days for 7 open tasks at 84\/day$/);
});

test('under a day: the estimate in whole hours, rounded up, and `days` kept for --json readers', () => {
  const at = (open, perDay) => flowFacts(rows([perDay, perDay, perDay], [perDay, perDay, perDay]), stages({ READY: open }), NOW);
  const three = at(3, 95);
  assert.match(flowLines(three)[0], /estimate: about 1 hour for 3 open tasks at 95\/day$/);
  assert.equal(three.estimate.hours, 1);
  assert.equal(three.estimate.days, 1);
  assert.match(flowLines(at(48, 96))[0], /estimate: about 12 hours for 48 open tasks at 96\/day$/);
  assert.equal('hours' in flowFacts(busy(), OPEN, NOW).estimate, false);
});

test('bottleneck: landing behind two days running with a big VERIFY, and neither line when landing keeps up', () => {
  const lines = flowLines(flowFacts(busy(), OPEN, NOW));
  assert.equal(lines.length, 2);
  assert.match(lines[1], /^bottleneck: landing \(fewer landed than started 2 days running, VERIFY 70\)/);
  assert.match(lines[1], /pump\.lane/);
  assert.match(lines[1], /hb pump --builds/);
  const kept = flowLines(flowFacts(even(), OPEN, NOW));
  assert.equal(kept.length, 1);
  assert.doesNotMatch(kept[0], /last 24 hours|landing is behind|landing behind starts/);
  assert.doesNotMatch(kept.join('\n'), /bottleneck/);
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
  assert.match(text[at + 1], /^ {2}flow \(last 3 days\): started 1\/day, landed 0\/day; VERIFY 0; last 24 hours: 0 landed, 2 started, landing is behind; estimate: none \(nothing landed in 3 days\)$/);

  // Unreadable history: the part says why, and the other sections still print.
  const unreadable = flowPart(() => { throw new Error('history unreadable\nmore'); }, now);
  assert.deepEqual(unreadable, { unavailable: 'history unreadable' });
  const lines = briefText({ ...result, flow: unreadable }, now).split('\n');
  assert.equal(lines[lines.indexOf('flow') + 1], 'unavailable: history unreadable');
  for (const head of ['release', 'changed', 'spend', 'rules', 'goals']) assert.ok(lines.includes(head), head);
});

test('work before READY is outside the estimate', () => {
  const facts = flowFacts([], [{ id: 'DH-1', stage: 'REFINING' }], NOW);
  assert.deepEqual(facts.estimate, { none: 'no open tasks' });
  assert.match(flowLines(facts)[0], /no tasks from READY through VERIFY/);
});
