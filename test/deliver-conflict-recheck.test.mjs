// After a hornbook-conflict repair the task waits at REVIEW with an uncovered head; hb deliver starts the hornbook-task
// build that reviews it, once, as for a REVIEW task with no batch review (DH-1706, issue #199).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { TEST_TMP } from './temp-root.mjs';
import { deliver } from '../src/deliver.mjs';

const AT = 'claude:coord';
const UNCOVERED = 'task branch head abcdef012345 is not covered by a review or recheck';

// Injected delivery parts over a claimed REVIEW task whose VERIFY gate gives `reasons`.
function deps(reasons, listing = []) {
  const project = fs.mkdtempSync(path.join(TEST_TMP, 'deliver-conflict-'));
  fs.mkdirSync(path.join(project, '.git'));
  const calls = [];
  return {
    project, calls, listing,
    deps: {
      admission: 'the coordinator confirmed the instruction and the capacity', recordAdmission: () => {}, sayAdmission: () => {}, now: () => '2026-01-01T00:00:00.000Z',
      task: (_project, args) => {
        if (args[0] === 'show') return { ledger: 'l', version: 'v', meta: { coordinator: AT, po: 'human:po', owner: 'human:owner' }, sections: { acceptance: '- [ ] #1 criteria' } };
        if (args[0] === 'history') return { ledger: 'l', history: [] };
        return { ledger: 'l', version: 'v', stage: 'REVIEW', fastLane: null, claim: { actor: { id: AT } }, open: { task: [], code: [] }, children: [],
          gates: [{ into: 'VERIFY', ok: false, reasons }], batchBaseline: 'b'.repeat(40), reviewedHead: 'c'.repeat(40) };
      },
      runs: () => ({ runs: listing, total: listing.length }),
      readJournals: () => [], readReceipt: () => { throw new Error('no receipt'); },
      continuation: () => null,
      launch: async (_project, workflow) => { calls.push(workflow); return { run: 'build-1', status: 'completed', verdict: 'blocked', recorded: null }; },
      resume: async () => { throw new Error('nothing to resume'); },
    },
  };
}

test('an uncovered repaired head gets one review build', async () => {
  const f = deps([UNCOVERED]);
  const result = await deliver(f.project, 'DH-1', AT, f.deps);
  assert.deepEqual(f.calls, ['hornbook-task']);
  assert.doesNotMatch(result.reason, /task needs a different action before delivery/);
});

test('a second deliver while that build runs starts no second build', async () => {
  const f = deps([UNCOVERED]);
  await deliver(f.project, 'DH-1', AT, f.deps);
  f.listing.push({ id: 'build-1', status: 'running', workflow_name: 'hornbook-task', user_message: 'Backlog task DH-1 (version v): task' });
  const retry = await deliver(f.project, 'DH-1', AT, f.deps);
  assert.deepEqual(f.calls, ['hornbook-task']);
  assert.equal(retry.outcome, 'blocked');
  assert.match(retry.reason, /build-1/);
});

for (const [name, other] of [
  ['unadjudicated material findings', 'unadjudicated material findings: receipts/DH-1/review/01.json#F1'],
  ['a recheck by an implementer', 'receipts/DH-1/recheck/01.json: recheck by an implementer'],
]) {
  test(`an uncovered head beside ${name} keeps the refusal`, async () => {
    const f = deps([UNCOVERED, other]);
    const result = await deliver(f.project, 'DH-1', AT, f.deps);
    assert.deepEqual(f.calls, []);
    assert.match(result.reason, /task needs a different action before delivery/);
  });
}
