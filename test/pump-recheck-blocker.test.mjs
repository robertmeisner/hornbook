// DH-1865: under pumpConfirm a repair recheck that finds a new blocker reaches its repair build without the coordinator:
// the pump confirms the recheck, starts the code adjudication of its findings and confirms one that accepts every finding,
// and the repair build (DH-1705) follows. Anything that needs judgement still waits for the coordinator.
import assert from 'node:assert/strict';
import test from 'node:test';
import { pumpCycle } from '../src/pump.mjs';

const NOW = Date.parse('2026-12-10T23:30:00Z');
const ago = (minutes) => NOW - minutes * 60000;
const ACTOR = 'claude:coordinator';
const RECHECK = 'receipts/DH-5/0009-recheck.json';
const REVIEW = 'receipts/DH-5/0007-review.json';
const BLOCKER = { id: 'N1', severity: 'blocker', text: 'the merge left a test expecting the old duration form' };

const run = (id, workflow, minutesAgo, { subject = null, status = 'completed' } = {}) => ({
  id, workflow, task: 'DH-5', subject, status, live: status === 'running', stale: false, started: ago(minutesAgo), ended: ago(minutesAgo - 4),
});
const build = () => run('build-1', 'hornbook-task', 60);
const recheck = () => run('recheck-1', 'hornbook-recheck', 20, { subject: 'code' });
const adjudication = () => run('adjudicate-1', 'hornbook-adjudicate', 10, { subject: 'code' });
const history = [
  { type: 'claim', receipt: 'receipts/DH-5/0005-claim.json' },
  { type: 'review', receipt: REVIEW },
  { type: 'recheck', receipt: RECHECK },
];
const weighing = (...dispositions) => ({
  task: 'DH-5', subject: 'code',
  findings: dispositions.map((disposition, i) => ({ receipt: RECHECK, finding: `N${i + 1}`, disposition, reason: 'r', evidence: 'e' })),
});

// One project's facts as plain values; `state` holds what a later cycle may change (the brief's next rows and the open
// code findings). A start returns a run that Archon does not list, so only the pump's own memory keeps a second one back.
function pumpFake({ pumpConfirm = true, roles = { coordinator: ACTOR, po: 'human:po' }, runs = [], conflicts, proposals = {}, state = {} }) {
  const calls = [], lines = [];
  let n = 0;
  const io = {
    runs: () => runs.map((r) => ({ ...r })),
    recorded: () => new Map(),
    check(id) {
      calls.push(`check ${id}`);
      return proposals[id] ? { verdict: 'passed', proposal: { text: JSON.stringify(proposals[id]), digest: `sha-${id}` } } : { verdict: 'passed' };
    },
    confirm(id, digest) { calls.push(`confirm ${id} ${digest}`); return { recorded: { receipt: 'receipt' } }; },
    start(workflow, task, receipt, profile, subject) {
      calls.push(`start ${workflow} ${task}${subject ? ` --subject ${subject}` : ''}`);
      return { run: `new-run-${++n}` };
    },
    propose: () => ({ ids: [], free: 0 }),
    roles: () => roles,
    refining: () => [],
    status: () => ({ stage: 'REVIEW', condition: null, open: { task: [], code: state.open ?? [], owed: [] }, claim: { actor: { id: ACTOR } } }),
    history: () => history,
    brief: () => ({ settings: { pumpConfirm: { value: pumpConfirm, source: 'stored' } }, claims: [{ task: 'DH-5', actor: { id: ACTOR }, since: new Date(ago(120)).toISOString() }], decisions: [], next: state.next ?? [] }),
    running: () => [],
    launches: () => ({ tasks: [], unnamed: [] }),
    verifying: () => [],
    ...(conflicts && { conflicts }),
  };
  const memo = { said: new Set(), tried: new Set() };
  const cycle = () => pumpCycle({ actor: ACTOR, builds: 1, grooms: 0, io, memo, now: NOW, say: (line) => lines.push(line) });
  const confirms = () => calls.filter((c) => c.startsWith('confirm '));
  const starts = (workflow) => calls.filter((c) => c.startsWith(`start ${workflow} `));
  const needs = () => lines.filter((l) => l.startsWith('NEEDS COORDINATOR'));
  return { calls, lines, cycle, confirms, starts, needs };
}

// The repaired head's recheck: a hornbook-conflict run repaired DH-5's conflict, and recheck-1 rechecked its head.
const repaired = (options = {}) => pumpFake({
  runs: [run('repair-1', 'hornbook-conflict', 30), recheck()],
  conflicts: () => [{ task: 'DH-5', at: new Date(ago(40)).toISOString() }],
  proposals: { 'recheck-1': { run: 'recheck-1', subject: 'code', selected: [], newFindings: [BLOCKER, { id: 'N2', severity: 'nit', text: 'a name' }] } },
  ...options,
});
// A task at REVIEW whose only open code finding is the recorded recheck's, its newest run that recheck.
const recorded = (options = {}) => pumpFake({
  runs: [build(), recheck()],
  state: { next: [{ id: 'DH-5', stage: 'REVIEW', action: 'adjudicate: weigh the open code findings' }], open: [{ receipt: RECHECK, finding: 'N1' }] },
  ...options,
});
// A completed code adjudication of the recheck's findings, its proposal given.
const weighed = (proposal, options = {}) => pumpFake({
  runs: [build(), recheck(), adjudication()],
  proposals: { 'adjudicate-1': proposal },
  state: { next: [{ id: 'DH-5', stage: 'REVIEW', action: 'adjudicate: weigh the open code findings' }], open: [{ receipt: RECHECK, finding: 'N1' }] },
  ...options,
});

test('a repair recheck with no selected finding and a new blocker is confirmed by its digest, its line naming the blocker', async () => {
  const p = repaired();
  await p.cycle();
  await p.cycle();
  assert.deepEqual(p.confirms(), ['confirm recheck-1 sha-recheck-1'], p.lines.join('\n'));
  assert.deepEqual(p.needs().filter((l) => l.includes('recheck-1')), [], p.lines.join('\n'));
  const said = p.lines.filter((l) => l.startsWith('confirmed recheck recheck-1'));
  assert.equal(said.length, 1, p.lines.join('\n'));
  assert.match(said[0], /1 new blocker/);
  // The nit keeps its follow-up line; the blocker is left to its adjudication.
  assert.equal(p.lines.filter((l) => l.startsWith('follow-up: DH-5 recheck-1 N2')).length, 1, p.lines.join('\n'));
  assert.equal(p.lines.filter((l) => l.startsWith('follow-up: DH-5 recheck-1 N1')).length, 0, p.lines.join('\n'));
});

test('the recorded recheck\'s blocker gets exactly one code adjudication over two cycles', async () => {
  const p = recorded();
  await p.cycle();
  await p.cycle();
  assert.deepEqual(p.starts('hornbook-adjudicate'), ['start hornbook-adjudicate DH-5 --subject code'], p.lines.join('\n'));
});

test('a code adjudication accepting every finding of the recheck is confirmed, and the repair build follows', async () => {
  const state = { next: [{ id: 'DH-5', stage: 'REVIEW', action: 'adjudicate: weigh the open code findings' }], open: [{ receipt: RECHECK, finding: 'N1' }] };
  const p = weighed(weighing('accepted'), { state });
  await p.cycle();
  assert.deepEqual(p.confirms(), ['confirm adjudicate-1 sha-adjudicate-1'], p.lines.join('\n'));
  assert.equal(p.lines.filter((l) => l.startsWith('confirmed adjudication adjudica')).length, 1, p.lines.join('\n'));
  // The ledger now owes the repair of the accepted finding, and the claim is the pump's actor's.
  state.next = [{ id: 'DH-5', stage: 'REVIEW', action: 'repair: N1 of the recheck needs repair evidence' }];
  state.open = [];
  await p.cycle();
  assert.deepEqual(p.starts('hornbook-task'), ['start hornbook-task DH-5'], p.lines.join('\n'));
  assert.deepEqual(p.needs(), [], p.lines.join('\n'));
});

test('an open code finding of another receipt beside the recheck\'s starts no adjudication', async () => {
  const p = recorded({ state: { next: [{ id: 'DH-5', stage: 'REVIEW', action: 'adjudicate: weigh the open code findings' }], open: [{ receipt: RECHECK, finding: 'N1' }, { receipt: REVIEW, finding: 'B1' }] } });
  await p.cycle();
  await p.cycle();
  assert.deepEqual(p.starts('hornbook-adjudicate'), [], p.lines.join('\n'));
});

test('an open finding of a build\'s review, left by a recheck with a selected finding, starts no adjudication', async () => {
  const p = recorded({ state: { next: [{ id: 'DH-5', stage: 'REVIEW', action: 'adjudicate: weigh the open code findings' }], open: [{ receipt: REVIEW, finding: 'B1' }] } });
  await p.cycle();
  await p.cycle();
  assert.deepEqual(p.starts('hornbook-adjudicate'), [], p.lines.join('\n'));
});

for (const disposition of ['rejected', 'deferred']) {
  test(`a code adjudication with a ${disposition} finding is not confirmed and is named once for the coordinator`, async () => {
    const p = weighed(weighing('accepted', disposition));
    await p.cycle();
    await p.cycle();
    assert.deepEqual(p.confirms(), [], p.lines.join('\n'));
    const named = p.needs().filter((l) => l.includes('adjudicate-1'));
    assert.equal(named.length, 1, p.lines.join('\n'));
    assert.match(named[0], new RegExp(`${disposition}.*needs judgement`));
  });
}

test('a code adjudication accepting a finding of another receipt is not confirmed', async () => {
  const proposal = weighing('accepted', 'accepted');
  proposal.findings[1].receipt = REVIEW;
  const p = weighed(proposal);
  await p.cycle();
  assert.deepEqual(p.confirms(), [], p.lines.join('\n'));
  assert.equal(p.needs().filter((l) => l.includes('adjudicate-1')).length, 1, p.lines.join('\n'));
});

test('an actor that is the task\'s PO but not its coordinator or a coordinator delegate confirms and starts nothing', async () => {
  const roles = { coordinator: 'claude:other', coordinators: ['claude:delegate'], po: ACTOR };
  const recheckRun = repaired({ roles });
  const start = recorded({ roles });
  const confirm = weighed(weighing('accepted'), { roles });
  for (const p of [recheckRun, start, confirm]) { await p.cycle(); await p.cycle(); }
  assert.deepEqual(recheckRun.confirms(), [], recheckRun.lines.join('\n'));
  assert.deepEqual(start.starts('hornbook-adjudicate'), [], start.lines.join('\n'));
  assert.deepEqual(confirm.confirms(), [], confirm.lines.join('\n'));
});

test('a coordinator delegate confirms the recheck and starts its adjudication', async () => {
  const roles = { coordinator: 'claude:other', coordinators: [ACTOR], po: 'human:po' };
  const recheckRun = repaired({ roles });
  const start = recorded({ roles });
  for (const p of [recheckRun, start]) { await p.cycle(); await p.cycle(); }
  assert.deepEqual(recheckRun.confirms(), ['confirm recheck-1 sha-recheck-1'], recheckRun.lines.join('\n'));
  assert.equal(start.starts('hornbook-adjudicate').length, 1, start.lines.join('\n'));
});

test('with pumpConfirm off nothing is confirmed and no adjudication starts', async () => {
  const recheckRun = repaired({ pumpConfirm: false });
  const start = recorded({ pumpConfirm: false });
  const confirm = weighed(weighing('accepted'), { pumpConfirm: false });
  for (const p of [recheckRun, start, confirm]) { await p.cycle(); await p.cycle(); }
  assert.deepEqual([...recheckRun.confirms(), ...confirm.confirms()], [], `${recheckRun.lines.join('\n')}\n${confirm.lines.join('\n')}`);
  assert.deepEqual(start.starts('hornbook-adjudicate'), [], start.lines.join('\n'));
});
