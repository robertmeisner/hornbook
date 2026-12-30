import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { buildBatch } from '../src/verdict-recording.mjs';
import { commitOnTaskBranch, fixtures, git, task, tmp, writeJsonFile } from './backlog-helpers.mjs';

// DH-1630: an attempt-2 run (hb run --adopt) records a review round's attempt-less coverage of its own earlier round.
const setup = (coverage) => {
  const { project } = fixtures.claimed();
  const t = tmp();
  const base = task(project, ['status', 'DH-1', '--json']).batchBaseline;
  const artifacts = path.join(t, 'artifacts');
  const gate = (command, n, output) => {
    const caller = command === 'head' ? 'review-head' : 'save-review';
    const result = spawnSync(process.execPath, [path.resolve('components/workflows/.shared/gate.mjs'), command, artifacts, String(n)], {
      cwd: project, input: output === undefined ? '' : JSON.stringify(output), encoding: 'utf8', windowsHide: true,
      env: { ...process.env, WORKFLOW_ID: 'r1', ARCHON_NODE_EXECUTION: JSON.stringify({ runId: 'r1', path: `${caller}-r${n}` }) },
    });
    assert.equal(result.status, 0, result.stderr);
  };
  commitOnTaskBranch(project, 'DH-1');
  gate('head', 1);
  gate('save-review', 1, { verdict: 'changes', findings: [{ id: 'B', severity: 'blocker', text: 'b' }], coverage: [] });
  const second = commitOnTaskBranch(project, 'DH-1');
  gate('head', 2);
  gate('save-review', 2, { verdict: 'approve', findings: [], coverage });
  const { batch } = buildBatch({ workflow: 'hornbook-task', run: 'r1', attempt: 2, provenance: { task: 'DH-1' }, nodes: {} },
    { actor: 'claude:coord', artifacts, status: { batchBaseline: base }, head: second, tree: git(project, 'rev-parse', 'HEAD^{tree}') });
  batch.receipts = batch.receipts.filter((r) => r.type !== 'run');
  const file = writeJsonFile(t, 'batch.json', batch);
  const out = task(project, ['record-batch', '--file', file, '--json'], { as: 'claude:coord' });
  const history = task(project, ['history', '--task', 'DH-1', '--json']).history;
  const source = history.find((r) => r.actor.id === 'archon:r1:review-r1').receipt;
  const target = history.find((r) => r.actor.id === 'archon:r1:review-r2').receipt;
  const recorded = JSON.parse(git(project, 'show', `origin/hb/backlog:${target}`)).coverage.map(({ receipt, finding, result }) => ({ receipt, finding, result }));
  return { project, file, out, history, source, recorded };
};

const other = { receipt: 'run:other:review-r1', finding: 'B', result: 'resolved' };
let shared;
const sameRun = () => (shared ??= setup([{ receipt: 'run:r1:review-r1', finding: 'B', result: 'resolved' }, other]));

test('an attempt-2 run records its round-2 coverage of round 1', () => {
  const { out, source, recorded } = sameRun();
  assert.equal((out.droppedCoverage ?? []).some((d) => d.receipt === 'run:r1:review-r1'), false);
  assert.deepEqual(recorded, [{ receipt: source, finding: 'B', result: 'resolved' }]);
});

test('a reference to another run is still dropped', () => {
  const { out, recorded } = sameRun();
  assert.ok(out.droppedCoverage.some((d) => d.receipt === other.receipt && d.finding === other.finding), JSON.stringify(out.droppedCoverage));
  assert.equal(recorded.some((c) => c.receipt === other.receipt), false);
});

test('recording the same attempt-2 batch again writes nothing', () => {
  const { project, file, history } = sameRun();
  const again = task(project, ['record-batch', '--file', file, '--json'], { as: 'claude:coord' });
  assert.equal(again.unchanged, true);
  assert.equal(task(project, ['history', '--task', 'DH-1', '--json']).history.length, history.length);
});

test('an attempt-2 run records a joined same-run reference', () => {
  const { out, source, recorded } = setup([{ receipt: 'run:r1:review-r1#B', finding: 'B', result: 'resolved' }]);
  assert.deepEqual(out.droppedCoverage ?? [], []);
  assert.deepEqual(recorded, [{ receipt: source, finding: 'B', result: 'resolved' }]);
});
