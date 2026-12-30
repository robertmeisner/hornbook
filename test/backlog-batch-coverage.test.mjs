import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { buildBatch } from '../src/verdict-recording.mjs';
import { commitOnTaskBranch, fixtures, git, task, tmp, writeJsonFile } from './backlog-helpers.mjs';

// DH-775: a passed, approved run whose review covers something that is no code finding of the task is still recorded.
const setup = () => {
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
  const stray = { receipt: 'receipts/DH-2/20261114T000000000Z-owner-decision-8ba86d0f.json', finding: 'verifyRun skills-folder branch', result: 'resolved' };
  gate('save-review', 2, { verdict: 'approve', findings: [], coverage: [{ receipt: 'run:r1:review-r1', finding: 'B', result: 'resolved' }, stray] });
  const { batch } = buildBatch({ workflow: 'hornbook-task', run: 'r1', provenance: { task: 'DH-1' }, nodes: {} },
    { actor: 'claude:coord', artifacts, status: { batchBaseline: base }, head: second, tree: git(project, 'rev-parse', 'HEAD^{tree}') });
  batch.receipts = batch.receipts.filter((r) => r.type !== 'run');
  const file = writeJsonFile(t, 'batch.json', batch);

  return { project, t, file, stray, second };
};

test('record-batch drops a coverage entry that names no code finding and reports it in JSON; record still refuses it', () => {
  const { project, t, file, stray, second } = setup();
  const out = task(project, ['record-batch', '--file', file, '--json'], { as: 'claude:coord' });
  assert.deepEqual(out.droppedCoverage, [{ receipt: stray.receipt, finding: stray.finding }]);
  const history = task(project, ['history', '--task', 'DH-1', '--json']).history;
  const source = history.find((r) => r.actor.id === 'archon:r1:review-r1').receipt;
  const target = history.find((r) => r.actor.id === 'archon:r1:review-r2').receipt;
  const coverage = JSON.parse(git(project, 'show', `origin/hb/backlog:${target}`)).coverage;
  assert.deepEqual(coverage.map(({ receipt, finding, result }) => ({ receipt, finding, result })), [{ receipt: source, finding: 'B', result: 'resolved' }]);
  assert.throws(() => task(project, ['record', 'DH-1', 'recheck', '--file', writeJsonFile(t, 'bad.json', { subject: 'code', head: second, findings: [], coverage: [stray] })], { as: 'claude:reviewer' }), /unknown code finding/);
});

test('record-batch text output warns for each dropped coverage entry', () => {
  const { project, file, stray } = setup();
  const out = String(task(project, ['record-batch', '--file', file], { as: 'claude:coord' }));
  assert.match(out, new RegExp(`warning: dropped coverage entry ${stray.receipt.replace(/[.]/g, '\\.')}#${stray.finding}`));
});
