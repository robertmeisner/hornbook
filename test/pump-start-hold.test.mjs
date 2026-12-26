// DH-2146: under --land and pumpConfirm the pump records no READY for a task under a start hold, waits 3 minutes after a
// groom that left advice findings before it approves, and claims no READY task under a start hold. Fake reads and writes,
// an injected clock; no ledger and no provider.
import assert from 'node:assert/strict';
import test from 'node:test';
import { proposalOf, pumpCycle } from '../src/pump.mjs';

const NOW = Date.parse('2026-12-14T12:00:00Z');
const PO = 'claude:po';
const V = 'a'.repeat(64);
const ago = (minutes) => new Date(NOW - minutes * 60000).toISOString();
// A clean groom: its READY gate misses only the PO approval.
const groomed = (extra = {}) => ({ stage: 'REFINING', condition: null, gates: [{ into: 'READY', reasons: ['no PO approval for the current version'] }], open: { task: [] }, advice: [], ...extra });

function pump({ status = groomed(), reply = { tasks: [], free: 0 }, builds = 0 } = {}) {
  const lines = [], calls = [];
  const io = {
    status: () => status, roles: () => ({ po: PO, coordinator: PO, version: V }),
    brief: () => ({ claims: [], decisions: [{ kind: 'po-approval', task: 'DH-1' }], next: [], delegations: [], settings: { pumpConfirm: { value: true, source: 'default' } } }),
    ready: (id, v) => { calls.push(`ready ${id} ${v.slice(0, 4)}`); },
    runs: () => [], recorded: () => new Map(), refining: () => [], verifying: () => [], launches: () => ({ tasks: [], unnamed: [] }),
    running: () => [], outcomes: () => new Map(),
    lane: (sub) => { if (sub === 'status') return { lane: null, steps: [] }; throw new Error(`unexpected lane ${sub}`); },
    propose: () => proposalOf(reply), start: () => { throw new Error('unexpected launch'); }, claim: (id) => { calls.push(`claim ${id}`); throw new Error('unexpected claim'); },
  };
  const memo = { said: new Set(), tried: new Set() };
  const cycle = () => pumpCycle({ actor: PO, builds, grooms: 0, land: true, io, memo, now: NOW, say: (l) => lines.push(l) });
  return { lines, calls, cycle, approve: () => lines.filter((l) => l.startsWith('NEEDS COORDINATOR: approve READY for DH-1')) };
}

test('the pump records no READY for a held clean groom and says why', async () => {
  const p = pump({ status: groomed({ startHold: { reason: 'R', until: null, by: PO, at: ago(1) } }) });
  await p.cycle();
  await p.cycle();
  assert.deepEqual(p.calls, []);
  assert.equal(p.approve().length, 1, p.lines.join('\n'));
  assert.ok(p.approve()[0].includes('(not approved by the pump: it is held: R)'), p.approve()[0]);
});

test('after a groom with advice the pump approves only 3 minutes after its newest grill', async () => {
  const advice = [{ receipt: 'g', id: 'S1', severity: 'should', text: 'tighten' }];
  const early = pump({ status: groomed({ advice, groomedAt: ago(2) }) });
  await early.cycle();
  assert.deepEqual(early.calls, []);
  assert.ok(early.approve()[0]?.includes('its groom left 1 advice finding(s); the pump approves it from 2026-12-14 12:01:00 UTC unless it is held'), early.lines.join('\n'));
  const late = pump({ status: groomed({ advice, groomedAt: ago(3) }) });
  await late.cycle();
  assert.deepEqual(late.calls, [`ready DH-1 ${V.slice(0, 4)}`]);
  assert.deepEqual(late.approve(), []);
});

// DH-3012: the unread parts are a reason of their own, so the line about the advice wait does not swallow it, and they
// win over the wait, whose line says that the pump approves the task later.
test('a text with unread parts after the advice wait is asked about in a line of its own', async () => {
  const status = groomed({ advice: [{ receipt: 'g', id: 'S1', severity: 'should', text: 'tighten' }], groomedAt: ago(1) });
  const p = pump({ status });
  await p.cycle();
  status.unread = ['Scope', 'Definition of Done'];
  await p.cycle();
  await p.cycle();
  assert.deepEqual(p.calls, []);
  assert.equal(p.approve().length, 2, p.lines.join('\n'));
  assert.ok(p.approve()[0].includes('its groom left 1 advice finding(s)'), p.approve()[0]);
  assert.ok(p.approve()[1].includes('no independent reviewer has read these parts of its text: Scope, Definition of Done;'), p.approve()[1]);
});

test('a text saved between the two reads of a cycle is left to the next cycle without a line', async () => {
  const status = groomed({ version: 'b'.repeat(64) });
  const p = pump({ status });
  await p.cycle();
  assert.deepEqual([p.calls, p.approve()], [[], []]);
  status.version = V;
  await p.cycle();
  assert.deepEqual([p.calls, p.approve()], [[`ready DH-1 ${V.slice(0, 4)}`], []]);
});

test('the pump confirms no adjudication of a held task', async () => {
  const lines = [], calls = [];
  const run = (id, workflow) => ({ id, workflow: `hornbook-${workflow}`, task: 'DH-1', status: 'completed', stale: false, live: false, started: NOW - 60000, ended: NOW - 60000 });
  const io = {
    runs: () => [run('groom', 'groom'), run('adj', 'adjudicate')], recorded: () => new Map([['groom', 'passed'], ['adj', 'passed']]),
    status: () => groomed({ startHold: { reason: 'R', until: null, by: PO, at: ago(1) } }),
    check: (id) => { calls.push(`check ${id}`); return { verdict: 'passed', proposal: { text: JSON.stringify({ subject: 'task', taskVersion: V, findings: [{ receipt: 'g', finding: 'F1', disposition: 'rejected' }] }), digest: 'd'.repeat(64) } }; },
    confirm: (id) => { calls.push(`confirm ${id}`); }, ready: (id) => { calls.push(`ready ${id}`); },
    roles: () => ({ po: PO, coordinator: PO, version: V }), refining: () => [{ id: 'DH-1', condition: null }],
    brief: () => ({ claims: [], decisions: [], next: [], delegations: [], settings: { pumpConfirm: { value: true, source: 'default' } } }),
    propose: () => ({ ids: [], free: 0 }), start: () => { throw new Error('unexpected launch'); }, claim() {},
  };
  await pumpCycle({ actor: PO, builds: 0, grooms: 0, io, memo: { said: new Set(), tried: new Set() }, now: NOW, say: (l) => lines.push(l) });
  assert.deepEqual(calls, []);
  assert.ok(lines.some((l) => l.startsWith('NEEDS COORDINATOR: the adjudication of DH-1 ended') && l.includes('(not confirmed by the pump: it is held: R)')), lines.join('\n'));
});

test('the pump claims no READY task under a start hold and says so once per hold', async () => {
  const reply = (until) => ({ tasks: [], free: 1, skipped: [{ id: 'DH-1', reason: `DH-1 is held: waits (for DH-3)${until ? ` (until ${until} is DONE)` : ''}` }] });
  assert.deepEqual(proposalOf(reply('DH-2')).held, [{ id: 'DH-1', reason: 'waits (for DH-3)', until: 'DH-2' }]);
  for (const [until, end] of [[null, 'once hb task start-hold DH-1 --clear --reason <why> is recorded'], ['DH-2', 'once DH-2 is DONE']]) {
    const p = pump({ status: groomed({ stage: 'READY' }), reply: reply(until), builds: 1 });
    await p.cycle();
    await p.cycle();
    assert.deepEqual(p.calls, []);
    assert.deepEqual(p.lines.filter((l) => l.includes('is READY and held')), [`DH-1 is READY and held (waits (for DH-3)); this pump builds it ${end}`]);
  }
});
