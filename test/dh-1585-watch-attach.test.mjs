// DH-1587: hb watch --all says what already waits when it attaches (PENDING: lines), names full run IDs in its
// CHANGED: lines and ends with one RESULT: line. Each case feeds watchAll() fixture run-list and waiting reads in
// order (the last one repeats) with a sleep that returns at once and a fixed clock.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { activeRow } from '../src/brief.mjs';
import { waitingItemsOf, watchAll } from '../src/waiting.mjs';

const NOW = '2026-12-01T10:30:00.000Z';
const ID = { pass: '11111111-aaaa-4bbb-8ccc-000000000001', fail: '22222222-aaaa-4bbb-8ccc-000000000002', wait: '33333333-aaaa-4bbb-8ccc-000000000003' };
const running = (id, state = 'running') => ({ id, workflow: 'hornbook-task', task: 'DH-1', state, next: `hb run --check ${id} --as <you>` });
const ended = (id, status) => ({ kind: 'run', run: id, workflow: 'hornbook-task', task: 'DH-2', status, action: `record: hb run --check ${id} --as <you>`, since: '2026-12-01T10:20:00.000Z' });
const none = { items: [], unavailable: {} };

async function watching(reads, waits, opts = {}) {
  const lines = [];
  let n = 0, w = 0;
  const read = () => reads[Math.min(n++, reads.length - 1)];
  const waiting = () => waits[Math.min(w++, waits.length - 1)];
  const code = await watchAll('/nowhere', { actor: 'claude:coord', maxMinutes: 5, everySeconds: 60, read, waiting, say: (l) => lines.push(l), sleep: async () => {}, now: () => NOW, ...opts });
  return { code, lines, waits: w };
}

test('attach prints PENDING for a passing and a failing ended run and a decision wait', async () => {
  const wait = { kind: 'attention', nodeId: 'implement-decision-wait', form: 'message', waitingSince: '2026-12-01T10:25:00.000Z' };
  const r = { id: ID.wait, workflow_name: 'hornbook-task', status: 'paused', user_message: 'Backlog task DH-3 (version x)' };
  const row = activeRow(r, NOW, { get: () => ({ metadata: { wait } }) });
  assert.equal(row.decision, true);
  const items = waitingItemsOf({ decisions: [{ r, row }], entries: [ended(ID.pass, 'completed'), ended(ID.fail, 'failed'), { kind: 'finished-task-runs', count: 1, runs: ['x'] }] });
  // id and the watch key keep the short ID; run holds the full one.
  assert.deepEqual(items.map((i) => [i.part, i.kind, i.id, i.run]), [
    ['decisions', 'decision', ID.wait.slice(0, 8), ID.wait], ['runs', 'run', ID.pass.slice(0, 8), ID.pass], ['runs', 'run', ID.fail.slice(0, 8), ID.fail],
  ]);
  const { code, lines, waits } = await watching([{ runs: [] }], [{ items, unavailable: {} }]);
  assert.equal(code, 0);
  assert.equal(waits, 1, 'the attach read serves as the final read when the watch ends at once');
  assert.deepEqual(lines, [
    `PENDING: decision ${ID.wait} hornbook-task DH-3, waiting 5m: hb run --check ${ID.wait} --as claude:coord`,
    `PENDING: run ${ID.pass} completed hornbook-task DH-2, waiting 10m: record: hb run --check ${ID.pass} --as claude:coord`,
    `PENDING: run ${ID.fail} failed hornbook-task DH-2, waiting 10m: record: hb run --check ${ID.fail} --as claude:coord`,
    'hb watch --all: nothing in flight',
    `RESULT: needs-coordinator ${ID.wait} ${ID.pass} ${ID.fail}`,
  ]);
});

test('CHANGED names the full run id', async () => {
  const { code, lines } = await watching([{ runs: [running(ID.pass)] }, { runs: [running(ID.pass, 'completed')] }], [none]);
  assert.equal(code, 0);
  assert.equal(lines[0], `CHANGED: run ${ID.pass} hornbook-task DH-1: running -> completed: hb run --check ${ID.pass} --as claude:coord`);
  assert.equal(ID.pass.length, 36);
});

test('nothing in flight and nothing waiting ends settled', async () => {
  const { code, lines } = await watching([{ runs: [running(ID.pass, 'completed')] }], [none]);
  assert.deepEqual([code, lines], [0, ['hb watch --all: nothing in flight', 'RESULT: settled']]);
});

test('waiting, active and unreadable are not settled', async () => {
  // An ended run not yet recorded at the final read.
  const waiting = await watching([{ runs: [running(ID.pass)] }, { runs: [running(ID.pass, 'completed')] }],
    [none, { items: waitingItemsOf({ entries: [ended(ID.pass, 'completed')] }), unavailable: {} }]);
  assert.equal(waiting.code, 0);
  assert.equal(waiting.lines.filter((l) => l.startsWith('PENDING:')).length, 0, 'PENDING lines belong to the attach read only');
  assert.equal(waiting.lines.at(-1), `RESULT: needs-coordinator ${ID.pass}`);
  // --max reached with a run running.
  const active = await watching([{ runs: [running(ID.pass), running(ID.fail, 'completed')] }], [none], { maxMinutes: 0.2, everySeconds: 6 });
  assert.equal(active.code, 0);
  assert.deepEqual(active.lines.slice(-2), ['hb watch --all: still in flight after 0.2 minutes', `RESULT: active ${ID.pass}`]);
  // An unavailable run list.
  const down = await watching([{ runs: [], unavailable: { runs: 'Archon runs: down' } }], [none], { maxMinutes: 0.2, everySeconds: 6 });
  assert.equal(down.code, 0);
  assert.equal(down.lines.at(-1), 'RESULT: unreadable');
  // A final waiting read that cannot read its runs part; its reason is said once.
  const blind = { items: [], unavailable: { runs: 'backlog: unreadable' } };
  const runsUnread = await watching([{ runs: [running(ID.pass)] }, { runs: [running(ID.pass, 'completed')] }], [blind]);
  assert.equal(runsUnread.code, 0);
  assert.equal(runsUnread.lines.filter((l) => l === 'unavailable: backlog: unreadable').length, 1);
  assert.equal(runsUnread.lines.at(-1), 'RESULT: unreadable');
});
