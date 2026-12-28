import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { handoverRequest } from '../components/backlog/lib/handover.mjs';
import { gitEnv } from '../components/backlog/lib/ledger.mjs';
import { readRemoteLedger } from '../src/ui-remote-ledger.mjs';
import { gitRun, makeLedgerFixture } from './ledger-history-fixture.mjs';
import { rejectedGitConfig } from './ui-git-config-fixture.mjs';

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
  // The resume sorts before the checkpoint by timestamp. Ledger order must still leave the parent active.
  ledger.commit('2026-11-02T02:00:00Z', [
    [parent.file, parent.raw],
    ledger.receipt(parent.id, 'checkpoint', 'claude:coord', 'coordinator', at, { condition: 'PAUSED', reason: 'initial hold' }),
  ]);
  const verify = ledger.receipt(id, 'verify', 'claude:coord', 'coordinator', at, {
    integrated: head, integration: 'main', range: { base: baseCommit, head }, reviewedHead: head, checks: [{ name: 'test', exitCode: 0 }],
  });
  const pinned = ledger.commit(at, [
    ['.hornbook/bin/task.mjs', 'throw new Error("decoy script ran");'],
    ['tasks/.keep', ''],
    ['hb.json', null], // Older ledgers have no settings file.
    [older.file, older.raw], [task.file, task.raw],
    ledger.receipt(parent.id, 'resume', 'human:alice', 'owner', '2026-11-02T01:00:00Z', { channel: 'continue' }),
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
  const authorization = { owner: 'human:alice', delegate: 'codex:next', roles: ['owner'], tasks: [id], summary: 'Transfer ownership', source: 'fixture' };
  const selection = { ledger: pinned, tasks: [id], requested: [id] };
  const renamed = ledger.taskSpec(id, { title: 'Later title', parent_task_id: parent.id, dependencies: [older.id] });
  const later = ledger.commit('2026-11-03T00:00:00Z', [
    [task.file, null], [renamed.file, renamed.raw],
    ledger.receipt(id, 'handover-summary', authorization.delegate, 'owner', at, {
      scope: id, authorization, selection, request: handoverRequest(authorization, selection.requested),
    }),
    ledger.receipt(parent.id, 'checkpoint', 'claude:coord', 'coordinator', at, { condition: 'PAUSED', reason: 'hold' }),
  ]);
  const broken = ledger.commit('2026-11-04T00:00:00Z', [[renamed.file, 'no front matter']]);
  // Transfer just the fixture ledger's objects. Neither a branch nor FETCH_HEAD is created.
  gitRun(store, ['fetch', '--no-write-fetch-head', '--no-auto-maintenance', project, ledgerRef]);
  assert.equal(gitRun(store, ['for-each-ref']), '');
  assert.equal(gitRun(store, ['cat-file', '--batch-check'], { input: head + '\n' }), head + ' missing');

  const previous = gitEnv();
  const global = process.env.GIT_CONFIG_GLOBAL;
  let snapshot;
  try {
    process.env.GIT_CONFIG_GLOBAL = rejectedGitConfig(t);
    assert.doesNotThrow(() => { snapshot = readRemoteLedger(store, pinned); });
    assert.equal(gitEnv(), previous);
  } finally {
    if (global === undefined) delete process.env.GIT_CONFIG_GLOBAL;
    else process.env.GIT_CONFIG_GLOBAL = global;
  }
  const row = snapshot.tasks.find((r) => r.id === id);
  const detail = snapshot.show(id);
  assert.equal(snapshot.ledger, pinned);
  assert.equal(snapshot.incompleteHistory, false);
  assert.equal(detail.ledger, pinned);
  assert.equal(row.title, 'Earlier title');
  assert.equal(detail.meta.title, row.title);
  assert.equal(detail.owner, 'human:alice');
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
  assert.equal(snapshot.show(parent.id).derived.condition, null);
  assert.equal(snapshot.show(older.id).derived.stage, 'DONE');
  assert.throws(() => snapshot.show('APP-404'), /APP-404/);
  t.diagnostic(`Pinned ${pinned} returned ${id} at ${row.stage} with ${row.historicalGaps}`);

  const updated = readRemoteLedger(store, later);
  assert.equal(updated.show(id).meta.title, 'Later title');
  assert.equal(updated.show(id).owner, authorization.delegate, 'the frozen handover still finds the old card by id');
  assert.equal(updated.tasks.find((r) => r.id === parent.id).condition, 'PAUSED');
  assert.equal(updated.show(parent.id).derived.condition, 'PAUSED');
  assert.deepEqual(readRemoteLedger(store, empty).tasks, []);
  assert.throws(() => readRemoteLedger(store, broken), /front matter/);
  assert.throws(() => readRemoteLedger(store, 'HEAD'), /commit/);
  assert.throws(() => readRemoteLedger(store, gitRun(store, ['rev-parse', pinned + '^{tree}'])), /commit/);
  assert.equal(gitEnv(), previous);

  fs.writeFileSync(path.join(store, 'shallow'), later + '\n');
  const truncated = readRemoteLedger(store, later);
  assert.equal(truncated.incompleteHistory, true);
  assert.equal(truncated.show(id).owner, 'human:alice', 'the frozen selection is beyond the available history');
  fs.rmSync(path.join(store, 'shallow'));

  // A partial store must neither silently lose its role defaults nor retrieve them from the fixture project.
  const config = gitRun(store, ['rev-parse', pinned + ':config.yml']);
  const loose = path.join(store, 'objects', config.slice(0, 2), config.slice(2));
  gitRun(store, ['config', 'remote.origin.url', project]);
  gitRun(store, ['config', 'remote.origin.promisor', 'true']);
  fs.rmSync(loose);
  const inherited = process.env.GIT_OBJECT_DIRECTORY;
  process.env.GIT_OBJECT_DIRECTORY = path.join(project, '.git', 'objects');
  try {
    assert.throws(() => readRemoteLedger(store, pinned), /config.yml/);
  } finally {
    if (inherited === undefined) delete process.env.GIT_OBJECT_DIRECTORY;
    else process.env.GIT_OBJECT_DIRECTORY = inherited;
  }
  assert.equal(fs.existsSync(loose), false);
});
