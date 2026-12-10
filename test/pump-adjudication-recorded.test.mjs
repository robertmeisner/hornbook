// hb pump step (b) after a reject (DH-1632, issue #175): only an adjudication of task findings follows a groom, and one a
// ledger receipt already names is not inspected, confirmed or offered a --digest again. Fake io; pumpConfirm is on and
// the pump's actor is the PO, so a confirmation would be attempted if the pump still weighed the run.
import assert from 'node:assert/strict';
import test from 'node:test';
import { projectRuns, pumpCycle } from '../src/pump.mjs';

const NOW = Date.parse('2026-12-08T12:00:00Z');
const PO = 'claude:po';
const at = (minutesAgo) => new Date(NOW - minutesAgo * 60000).toISOString();
const row = (id, workflow, message, minutesAgo) => ({ id, workflow_name: `hornbook-${workflow}`, user_message: message, status: 'completed', started_at: at(minutesAgo), completed_at: at(minutesAgo) });
const ROWS = [row('groom', 'groom', 'Backlog task DH-1 (version v): rework', 90), row('adj-task', 'adjudicate', 'DH-1 task', 60), row('adj-code', 'adjudicate', 'DH-1 code', 5)];

function pump({ adjudicated, rows = ROWS } = {}) {
  const calls = [], lines = [];
  const io = {
    runs: () => projectRuns(rows, null),
    recorded: () => new Map(rows.map((r) => [r.id, 'passed'])),
    check(id) { calls.push(`check ${id}`); return { verdict: 'passed', proposal: { text: JSON.stringify({ subject: 'task', taskVersion: 'v', findings: [{ disposition: 'accepted' }] }), digest: 'd'.repeat(64) } }; },
    confirm(id) { calls.push(`confirm ${id}`); return { recorded: { receipt: 'r' } }; },
    ready() { calls.push('ready'); },
    start(workflow) { calls.push(`start ${workflow}`); return { noWork: true }; },
    propose: () => ({ ids: [], free: 0 }),
    claim() {},
    roles: () => ({ coordinator: PO, po: PO, version: 'v' }),
    refining: () => [{ id: 'DH-1', condition: null }],
    brief: () => ({ claims: [], decisions: [], next: [], delegations: [], settings: { pumpConfirm: { value: true, source: 'default' } } }),
    ...(adjudicated && { adjudicated }),
  };
  const memo = { said: new Set(), tried: new Set() };
  const cycle = () => pumpCycle({ actor: PO, builds: 0, grooms: 0, io, memo, now: NOW, say: (l) => lines.push(l) });
  return { calls, lines, cycle, needs: () => lines.filter((l) => l.startsWith('NEEDS COORDINATOR: ')) };
}

test('projectRuns reads the subject of an adjudication message and none from other messages', () => {
  assert.deepEqual(projectRuns(ROWS, null).map((r) => [r.id, r.task, r.subject]), [['groom', 'DH-1', null], ['adj-task', 'DH-1', 'task'], ['adj-code', 'DH-1', 'code']]);
});

test('a code adjudication is not the adjudication of a groom', async () => {
  const p = pump();
  await p.cycle();
  assert.ok(!p.lines.some((l) => l.includes('adj-code')), p.lines.join('\n'));
  assert.ok(!p.calls.includes('check adj-code'), p.calls.join('\n'));
  assert.ok(p.calls.includes('check adj-task'), 'the task adjudication is the one weighed');
  assert.ok(!p.calls.some((c) => c.startsWith('start')), 'an adjudication after the groom starts no new one');
});

test('a recorded adjudication is not asked again', async () => {
  const reads = [];
  const receipt = 'receipts/DH-1/20261201T000000000Z-adjudication-abcd1234.json';
  const p = pump({ adjudicated: (id, run) => { reads.push(`${id} ${run}`); return { receipt, counted: false }; } });
  await p.cycle();
  await p.cycle();
  const mine = p.needs().filter((l) => l.includes('DH-1'));
  assert.equal(mine.length, 1, p.lines.join('\n'));
  assert.ok(mine[0].includes(`already recorded in ${receipt}`), mine[0]);
  assert.ok(!mine[0].includes('--digest'), mine[0]);
  assert.match(mine[0], /groom DH-1 again with hb run hornbook-groom --task DH-1 --as claude:po, or approve READY/);
  assert.deepEqual(p.calls.filter((c) => /^(check|confirm)/.test(c)), []);
  assert.deepEqual(reads, ['DH-1 adj-task'], 'a found receipt is read once per pump');
});

test('only a code adjudication after the passed groom names neither run and starts nothing', async () => {
  const p = pump({ rows: ROWS.filter((r) => r.id !== 'adj-task') });
  await p.cycle();
  assert.deepEqual(p.calls, []);
  assert.equal(p.needs().length, 1, p.lines.join('\n'));
  assert.ok(!p.needs()[0].includes('adj-code') && !p.needs()[0].includes('--digest'), p.needs()[0]);
  assert.match(p.needs()[0], /groom DH-1 again/);
});
