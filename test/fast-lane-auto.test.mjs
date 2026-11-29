import assert from 'node:assert/strict';
import test from 'node:test';
import { advance, fixtures, git, importCommits, ledgerTip, refine, task } from './backlog-helpers.mjs';

const coordinator = 'claude:coord';
const po = 'human:robert';

test('signs selection is refused without auto or an eligible proposal', () => {
  const { project, remote } = fixtures.tasks(1);
  const assertRefused = (reason, as = coordinator) => {
    const before = ledgerTip(remote);
    assert.match(task(project, ['fast-lane', 'DH-1', '--attest', 'signs'], { as, fail: true }), reason);
    assert.equal(ledgerTip(remote), before);
  };
  task(project, ['set', 'fastLane', '{"enabled":true}'], { as: po });
  assertRefused(/auto selection/);
  task(project, ['set', 'fastLane', '{"enabled":true,"auto":false}'], { as: po });
  const { fastLaneProposal } = task(project, ['status', 'DH-1', '--json']);
  assert.equal(fastLaneProposal?.eligible, true);
  assert.equal(fastLaneProposal.auto, false);
  task(project, ['set', 'fastLane', '{"enabled":true,"auto":true}'], { as: po });
  assertRefused(/only the coordinator or PO/, 'codex:w1');
  refine(project, 'DH-1', coordinator, { path: 'src/auth.mjs' });
  assertRefused(/sensitive area: src\/auth\.mjs/);
});

test('an eligible signs selection reaches READY approval and exact diff attestation', () => {
  const { project, remote } = fixtures.tasks(1);
  const status = () => task(project, ['status', 'DH-1', '--json']);
  // Seed the setting to exercise the selection command itself against the baseline.
  importCommits(remote, 'refs/heads/hb/backlog', [{ files: { 'hb.json': '{"fastLane":{"enabled":true,"auto":true}}' } }]);
  const proposed = status();
  assert.match(task(project, ['fast-lane', 'DH-1', '--attest', 'signs'], { as: coordinator }), /hb task ready DH-1/);
  assert.equal(proposed.fastLaneProposal?.eligible, true);
  assert.equal(proposed.fastLaneProposal.auto, true);
  const selected = status();
  assert.equal(selected.fastLaneProposal, null);
  assert.deepEqual(selected.gates.find((gate) => gate.into === 'READY').reasons, ['no PO approval for the current version']);
  const history = task(project, ['history', 'DH-1', '--json']);
  const selection = history.history.find((entry) => entry.type === 'fast-lane');
  assert.equal(JSON.parse(git(project, 'show', `${history.ledger}:${selection.receipt}`)).attestation, 'signs');

  task(project, ['ready', 'DH-1', '--channel', 'approved'], { as: po });
  task(project, ['claim', 'DH-1'], { as: 'codex:w1' });
  advance(project, 'DH-1', 'VERIFY');
  const reviewed = status();
  assert.equal(reviewed.fastLane.eligible, false);
  const diff = task(project, ['fast-lane-diff', 'DH-1', '--json']);
  assert.deepEqual([diff.files, diff.base, diff.head], [1, reviewed.batchBaseline, reviewed.reviewedHead]);
  assert.ok(task(project, ['fast-lane-diff', 'DH-1']).includes(`Inspect git diff ${diff.base} ${diff.head}`));
  task(project, ['fast-lane-diff', 'DH-1', '--attest', 'eligible', '--digest', diff.digest], { as: po });
  assert.equal(status().fastLane.eligible, true);
});
