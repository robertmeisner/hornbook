import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { readSync } from '../src/ui-reads.mjs';
import { gitRun, makeLedgerFixture } from './ledger-history-fixture.mjs';

// The existing UI reads at a pinned revision.
function readRemoteLedger(dir, ledger) {
  const read = (...args) => readSync({ dir }, [...args, '--ref', ledger, '--no-fetch']);
  return { ...read('list', '--all'), show: (id) => read('show', id) };
}

test('a bare ledger supplies one historical list and pane without project scripts or code', (t) => {
  const { root, project, ledger, ledgerRef, baseCommit, makeCodeCommit } = makeLedgerFixture('remote-ui');
  const store = path.join(root, 'origin.git');
  const empty = ledger.init('2026-11-01T00:00:00Z');
  const at = '2026-11-02T03:00:00Z';
  const parent = ledger.taskSpec('APP-1');
  const older = ledger.taskSpec('APP-2', { status: 'DONE' });
  const task = ledger.taskSpec('APP-3', { title: 'Earlier title', parent_task_id: parent.id, dependencies: [older.id] });
  const { id, version: taskVersion } = task;
  const head = makeCodeCommit();
  const verify = ledger.receipt(id, 'verify', 'claude:coord', 'coordinator', at, {
    integrated: head, integration: 'main', range: { base: baseCommit, head }, reviewedHead: head, checks: [{ name: 'test', exitCode: 0 }],
  });
  const pinned = ledger.commit(at, [
    ['.hornbook/bin/task.mjs', 'throw new Error("decoy script ran");'],
    ['hb.json', null], // Older ledgers have no settings file.
    [parent.file, parent.raw], [older.file, older.raw], [task.file, task.raw],
    ledger.receipt(older.id, 'migrated', 'claude:coord', 'coordinator', at, { legacyStage: 'DONE', history: 'old.md', taskVersion: older.version }),
    ledger.receipt(id, 'draft', 'claude:drafter', 'coordinator', at, { taskVersion }),
    ledger.receipt(id, 'grill', 'codex:rev', 'coordinator', at, { taskVersion, findings: [] }),
    ledger.receipt(id, 'po-decision', 'human:alice', 'po', at, { outcome: 'approve', taskVersion, channel: 'approved' }),
    ledger.receipt(id, 'claim', 'codex:w1', 'implementer', at, { taskVersion, branch: 'hb/task/APP-3', baseline: baseCommit }),
    ledger.receipt(id, 'run', 'codex:w1', 'implementer', at, { run: 'r1', head, verdict: 'passed' }),
    ledger.receipt(id, 'review', 'claude:rev', 'coordinator', at, { base: baseCommit, head, findings: [] }),
    verify,
    ledger.receipt(id, 'from-a-newer-hb', 'claude:coord', 'coordinator', at),
  ]);
  const later = ledger.commit('2026-11-03T00:00:00Z', [
    [task.file, task.raw.replace('Earlier title', 'Later title')],
    ledger.receipt(parent.id, 'checkpoint', 'claude:coord', 'coordinator', at, { condition: 'PAUSED', reason: 'hold' }),
  ]);
  const broken = ledger.commit('2026-11-04T00:00:00Z', [[task.file, 'no front matter']]);
  // Transfer just the fixture ledger's objects. Neither a branch nor FETCH_HEAD is created.
  gitRun(store, ['fetch', '--no-write-fetch-head', '--no-auto-maintenance', project, ledgerRef]);
  assert.equal(gitRun(store, ['for-each-ref']), '');
  assert.equal(gitRun(store, ['cat-file', '--batch-check'], { input: head + '\n' }), head + ' missing');

  let snapshot;
  assert.doesNotThrow(() => { snapshot = readRemoteLedger(store, pinned); });
  const row = snapshot.tasks.find((r) => r.id === id);
  const detail = snapshot.show(id);
  assert.equal(snapshot.ledger, pinned);
  assert.equal(detail.ledger, pinned);
  assert.equal(row.title, 'Earlier title');
  assert.equal(detail.meta.title, row.title);
  assert.equal(detail.meta.status, 'IDEA');
  assert.equal(row.stage, 'ACCEPTANCE');
  assert.equal(detail.derived.stage, row.stage);
  assert.deepEqual(row.historicalGaps, ['missing-branch-fact']);
  assert.deepEqual(detail.derived.historicalGaps, row.historicalGaps);
  assert.match(snapshot.newer.join('\n'), /from-a-newer-hb.*not counted/);
  assert.deepEqual(detail.newer, snapshot.newer);
  assert.equal(detail.sections.description, task.sections.description);
  assert.deepEqual(detail.sections.acceptance, task.sections.acceptance);
  assert.equal(row.parent, parent.id);
  assert.deepEqual(row.dependencies, [older.id]);
  assert.deepEqual(snapshot.show(parent.id).derived.children, [{ id, stage: row.stage }]);
  assert.equal(snapshot.show(parent.id).derived.stage, row.stage);
  assert.equal(snapshot.show(older.id).derived.stage, 'DONE');
  assert.throws(() => snapshot.show('APP-404'), /APP-404/);
  t.diagnostic(`Pinned ${pinned} returned ${id} at ${row.stage} with ${row.historicalGaps}`);

  const updated = readRemoteLedger(store, later);
  assert.equal(updated.show(id).meta.title, 'Later title');
  assert.equal(updated.tasks.find((r) => r.id === parent.id).condition, 'PAUSED');
  assert.equal(updated.show(parent.id).derived.condition, 'PAUSED');
  assert.deepEqual(readRemoteLedger(store, empty).tasks, []);
  assert.throws(() => readRemoteLedger(store, broken), /front matter/);
  assert.throws(() => readRemoteLedger(store, 'HEAD'), /commit/);
  assert.throws(() => readRemoteLedger(store, gitRun(store, ['rev-parse', pinned + '^{tree}'])), /commit/);
});
