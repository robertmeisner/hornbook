// DH-77 (DH-40 N3): a "*" delegation makes the write guard compare only the tasks it can change.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { addedOrder, readTree } from '../components/backlog/lib/ledger.mjs';
import { buildModel, deriveTask, guardInput } from '../components/backlog/lib/state.mjs';
import { git, importCommits, ledgerTip, makeReady, receiptFile, refine, run, setup, task } from './backlog-helpers.mjs';

const receipt = (fields) => new Map([[`receipts/_global/x-${fields.type}.json`, JSON.stringify({ task: '*', at: '2026-11-04T12:00:00Z', role: 'po', ...fields })]]);
const human = { kind: 'human', id: 'human:robert' };
const agent = { kind: 'agent', id: 'claude:coord' };

// An owner reject by a non-owner put on the ledger by hand: hb refuses that write now (DH-1006), while an older ledger
// can hold such a receipt that a later "*" delegation makes count.
function injectReject(project, id) {
  const ref = 'refs/remotes/origin/hb/backlog';
  importCommits(project, ref, [{ files: Object.fromEntries([receiptFile(id, 'owner-decision', 'claude:x', 1, { outcome: 'reject', returnTo: 'REFINING', reason: 'no', channel: 'c' }, 'owner')]), message: `hand owner reject of ${id}` }]);
  git(project, 'push', '-q', '-f', 'origin', `${ref}:refs/heads/hb/backlog`);
}

describe('write guard for "*" delegations', () => {
  test('compares the role holder\'s tasks with receipts by the delegate, and their dependents', () => {
    const { project } = setup(4);
    refine(project, 'DH-3', 'claude:coord', { dependencies: '[DH-1]' });
    // An owner reject by claude:x, ignored until claude:x is the owner's delegate.
    injectReject(project, 'DH-1');
    const tip = git(project, 'rev-parse', 'origin/hb/backlog');
    const model = buildModel(readTree(project, tip), addedOrder(project, tip));
    const derive = (m, id) => deriveTask(m, id, { repo: null });
    const ids = (fields) => [...guardInput(model, model, receipt(fields), derive).ids].sort();
    assert.deepEqual(ids({ type: 'delegation', actor: human, role: 'owner', delegate: 'claude:x', scope: '*' }), ['DH-1', 'DH-3']);
    assert.deepEqual(ids({ type: 'delegation', actor: human, role: 'owner', delegate: 'claude:nobody', scope: '*' }), []);
    assert.deepEqual(ids({ type: 'delegation', actor: agent, role: 'owner', delegate: 'claude:x', scope: '*' }), []);
    assert.deepEqual(ids({ type: 'delegation', actor: { kind: 'human', id: 'human:other' }, role: 'owner', delegate: 'claude:x', scope: '*' }), []);
    assert.deepEqual(ids({ type: 'scope-change', actor: human, reason: 'r' }), ['DH-1', 'DH-2', 'DH-3', 'DH-4']);
  });

  test('a "*" delegation that validates an earlier owner reject still refuses that task\'s move back', () => {
    const { project, remote } = setup(2);
    makeReady(project, 'DH-1');
    injectReject(project, 'DH-1');
    assert.equal(task(project, ['status', 'DH-1', '--json']).stage, 'READY');
    const tip = ledgerTip(remote);
    const res = run(project, ['delegate', '*', '--role', 'owner', '--delegate', 'claude:x', '--channel', 'c'], { as: 'human:robert' });
    assert.equal(res.status, 1, res.stdout);
    assert.match(res.stderr, /refused: this write would move DH-1 from READY to REFINING \(delegation\); reopen it with reject or scope-change, or change the task/);
    assert.equal(ledgerTip(remote), tip);
  });
});
