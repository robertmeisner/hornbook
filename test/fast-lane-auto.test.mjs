import { historicalRevision, fastLane } from './historical-revision.mjs';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { advance, git, importCommits, ledgerTip, makeProject, snapshot, task, taskFile, tmp, writeJsonFile } from './backlog-helpers.mjs';
// Cases here change the ledger on the remote outside the project and read it at once, so no read may reuse a fetch (DH-1251).
process.env.HB_FETCH_WINDOW = '0';

const coordinator = 'claude:coord';
const po = 'human:robert';
const firstCard = taskFile('DH-1');
const fixture = () => snapshot('signs selection', () => {
  const p = makeProject();
  task(p.project, ['init', '--prefix', 'DH'], { as: coordinator });
  importCommits(p.remote, 'refs/heads/hb/backlog', [{ files: Object.fromEntries([firstCard, taskFile('DH-2')]) }]);
  return p;
});

test('signs selection is refused without auto or an eligible proposal', () => {
  const { project, remote } = fixture();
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
  assertRefused(/auto selection/);
  task(project, ['set', 'fastLane', '{"enabled":true,"auto":true}'], { as: po });
  assertRefused(/only the coordinator or PO/, 'codex:w1');
  const beforeOther = ledgerTip(remote);
  assert.match(task(project, ['fast-lane', 'DH-1', '--attest', 'other'], { as: coordinator, fail: true }), /use --attest observable after inspecting every criterion/);
  assert.equal(ledgerTip(remote), beforeOther);
  const [file, card] = firstCard;
  importCommits(remote, 'refs/heads/hb/backlog', [{ files: { [file]: card.replace('src/dh-1', 'src/auth.mjs') } }]);
  assertRefused(/sensitive area: src\/auth\.mjs/);
});

test('an eligible signs selection reaches READY approval and exact diff attestation', async () => {
  const { project, remote } = fixture();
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

  const evidence = tmp();
  task(project, ['record', 'DH-2', 'draft', '--file', writeJsonFile(evidence, 'draft.json', {})], { as: coordinator });
  task(project, ['record', 'DH-2', 'grill', '--file', writeJsonFile(evidence, 'grill.json', { findings: [] })], { as: 'claude:reviewer' });
  task(project, ['ready', 'DH-2', '--channel', 'approved'], { as: po });
  task(project, ['claim', 'DH-2'], { as: 'codex:w1' });
  const previous = path.join(tmp(), 'release $1');
  fs.mkdirSync(previous);
  const cwd = fileURLToPath(new URL('..', import.meta.url));
  const archive = execFileSync('git', ['archive', historicalRevision(cwd, fastLane), '.hornbook/bin'], { cwd, windowsHide: true });
  execFileSync('tar', ['-xf', '-', '-C', previous], { input: archive, windowsHide: true });
  const { runSync } = await import(pathToFileURL(path.join(previous, '.hornbook/bin/task.mjs')));
  const oldTask = (...args) => {
    const result = runSync([...args, '--json'], { project, cwd: project, env: { ...process.env, HB_FETCH_WINDOW: '0' } });
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout);
  };
  const ownership = oldTask('path-ownership', 'DH-2', 'src/dh-2');
  assert.deepEqual(ownership.paths, [{ path: 'src/dh-2', status: 'clear', holders: [], reason: null }]);
  assert.equal(oldTask('status', 'DH-1').id, 'DH-1');
  const oldHistory = oldTask('history', 'DH-1');
  assert.ok(oldHistory.history.some((entry) => entry.receipt === selection.receipt));
  const { attestation, basis } = JSON.parse(git(project, 'show', `${history.ledger}:${selection.receipt}`));
  assert.deepEqual({ attestation, basis }, { attestation: 'observable', basis: 'signs' });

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
