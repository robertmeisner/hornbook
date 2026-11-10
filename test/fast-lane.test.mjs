import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fastLaneSettings, fastLaneDiff } from '../components/backlog/lib/fast-lane.mjs';

test('fast lane requires explicit valid settings and defaults to conservative limits', () => {
  assert.equal(fastLaneSettings({}).enabled, false);
  assert.deepEqual(fastLaneSettings({ fastLane: { enabled: true } }), { enabled: true, maxFiles: 2, maxLines: 200 });
  assert.deepEqual(fastLaneSettings({ fastLane: { enabled: true, maxFiles: 1, maxLines: 25 } }), { enabled: true, maxFiles: 1, maxLines: 25 });
  for (const fastLane of [null, true, {}, { enabled: 'true' }, { enabled: true, maxFiles: 3 }, { enabled: true, maxLines: 201 }, { enabled: true, maxFiles: 0 }, { enabled: true, extra: 1 }]) {
    const result = fastLaneSettings({ fastLane });
    assert.equal(result.enabled, false);
    assert.ok(result.reason);
  }
});

import fs from 'node:fs';
import { fixtures, task, taskPath, refine, tmp, writeJsonFile, commitOnTaskBranch, git } from './backlog-helpers.mjs';

test('a person can configure the lane and invalid limits are refused', () => {
  const { project } = fixtures.tasks(1);
  assert.match(task(project, ['set', 'fastLane', '{"enabled":true}'], { as: 'claude:coord', fail: true }), /only a person/);
  task(project, ['set', 'fastLane', '{"enabled":true}'], { as: 'human:robert' });
  assert.match(task(project, ['set', 'fastLane', '{"enabled":true,"maxFiles":3}'], { as: 'human:robert', fail: true }), /invalid fast lane limits/);
  assert.equal(task(project, ['set', 'fastLane', '{"enabled":true}', '--json'], { as: 'human:robert' }).unchanged, true);
});

test('selection requires an authorized actor, enabled setting and observability attestation', () => {
  const { project } = fixtures.tasks(1);
  assert.match(task(project, ['fast-lane', 'DH-1', '--attest', 'observable'], { as: 'claude:coord', fail: true }), /not configured/);
  task(project, ['set', 'fastLane', '{"enabled":true}'], { as: 'human:robert' });
  assert.match(task(project, ['fast-lane', 'DH-1', '--attest', 'observable'], { as: 'claude:builder', fail: true }), /coordinator|PO/);
  assert.match(task(project, ['fast-lane', 'DH-1'], { as: 'claude:coord', fail: true }), /attest/);
  assert.match(task(project, ['fast-lane', 'DH-1', '--attest', 'observable'], { as: 'claude:coord' }), /hb task ready DH-1/);
  const selection = task(project, ['history', '--task', 'DH-1', '--json']).history.find((r) => r.type === 'fast-lane');
  assert.ok(selection);
});

test('selection refuses missing or excessive criteria and missing scope', () => {
  const { project } = fixtures.tasks(1);
  task(project, ['set', 'fastLane', '{"enabled":true}'], { as: 'human:robert' });
  const file = taskPath(project, 'DH-1');
  const original = fs.readFileSync(file, 'utf8');
  const select = () => task(project, ['fast-lane', 'DH-1', '--attest', 'observable'], { as: 'human:robert', fail: true });
  for (const [content, reason] of [
    ['', /one to three/],
    ['- [ ] #1 One\n- [ ] #2 Two\n- [ ] #3 Three\n- [ ] #4 Four', /one to three/],
    ['- [ ] One', /numbered/],
  ]) {
    fs.writeFileSync(file, original.replace(/(<!-- AC:BEGIN -->)[\s\S]*?(<!-- AC:END -->)/, `$1\n${content}\n$2`));
    task(project, ['save', 'DH-1'], { as: 'claude:coord' });
    assert.match(select(), reason);
  }
  fs.writeFileSync(file, original.replace(/(<!-- SECTION:HB_SCOPE:BEGIN -->)[\s\S]*?(<!-- SECTION:HB_SCOPE:END -->)/, '$1\n$2'));
  task(project, ['save', 'DH-1'], { as: 'claude:coord' });
  assert.match(select(), /description and scope/);
});


test('the active implementer cannot select the lane even when also coordinator', () => {
  const { project } = fixtures.tasks(1);
  refine(project, 'DH-1', 'claude:coord', { coordinator: 'codex:w1' });
  task(project, ['set', 'fastLane', '{"enabled":true}'], { as: 'human:robert' });
  task(project, ['record', 'DH-1', 'grill', '--file', writeJsonFile(tmp(), 'grill.json', { findings: [] })], { as: 'claude:reviewer' });
  task(project, ['ready', 'DH-1', '--channel', 'approved'], { as: 'human:robert' });
  task(project, ['claim', 'DH-1'], { as: 'codex:w1' });
  assert.match(task(project, ['fast-lane', 'DH-1', '--attest', 'observable'], { as: 'codex:w1', fail: true }), /implementer/);
});

test('diff evidence refuses unreadable, binary and over-limit changes', () => {
  const limits = { enabled: true, maxFiles: 2, maxLines: 200 };
  const fake = (stats, patch = 'patch') => (_repo, args) => args.includes('--numstat') ? stats : patch;
  const base = 'a'.repeat(40), head = 'b'.repeat(40);
  const one = fastLaneDiff('repo', base, head, limits, fake('1\t2\tfile\0'));
  assert.deepEqual({ files: one.files, lines: one.lines }, { files: 1, lines: 3 });
  assert.match(one.digest, /^[a-f0-9]{64}$/);
  assert.notEqual(one.digest, fastLaneDiff('repo', base, head, limits, fake('1\t2\tfile\0', 'changed')).digest);
  assert.match(fastLaneDiff('repo', base, head, limits, fake('-\t-\timage\0')).reason, /binary/);
  assert.match(fastLaneDiff('repo', base, head, limits, fake('201\t0\tfile\0')).reason, /limit/);
  assert.match(fastLaneDiff('repo', base, head, limits, () => { throw Error('bad'); }).reason, /read/);
});

function selectedAtVerify() {
  const p = fixtures.tasks(1);
  const { project } = p;
  task(project, ['set', 'fastLane', '{"enabled":true}'], { as: 'human:robert' });
  task(project, ['fast-lane', 'DH-1', '--attest', 'observable'], { as: 'claude:coord' });
  task(project, ['ready', 'DH-1', '--channel', 'approved'], { as: 'human:robert' });
  task(project, ['claim', 'DH-1'], { as: 'codex:w1' });
  const head = commitOnTaskBranch(project, 'DH-1', 'docs/change.md');
  task(project, ['record', 'DH-1', 'run', '--file', writeJsonFile(tmp(), 'run.json', { run: 'example', head, verdict: 'pass', claimant: 'codex:w1', role: 'implementer' })], { as: 'codex:w1' });
  const base = task(project, ['status', 'DH-1', '--json']).batchBaseline;
  task(project, ['record', 'DH-1', 'review', '--file', writeJsonFile(tmp(), 'review.json', { base, head, findings: [] })], { as: 'claude:reviewer' });
  return p;
}

test('diff attestation requires an authorized actor and the inspected exact digest', () => {
  const { project } = selectedAtVerify();
  const probe = task(project, ['fast-lane-diff', 'DH-1', '--json']);
  assert.match(probe.digest, /^[a-f0-9]{64}$/);
  assert.match(task(project, ['fast-lane-diff', 'DH-1', '--attest', 'eligible', '--digest', probe.digest], { as: 'codex:w1', fail: true }), /coordinator|PO/);
  assert.match(task(project, ['fast-lane-diff', 'DH-1', '--attest', 'eligible', '--digest', '0'.repeat(64)], { as: 'claude:coord', fail: true }), /digest/);
  assert.equal(task(project, ['show', 'DH-1', '--json']).derived.fastLane.eligible, false);
  assert.match(task(project, ['fast-lane-diff', 'DH-1', '--attest', 'eligible', '--digest', probe.digest], { as: 'claude:coord' }), /hb deliver DH-1/);
  assert.equal(task(project, ['show', 'DH-1', '--json']).derived.fastLane.eligible, true);
  assert.ok(task(project, ['history', '--task', 'DH-1', '--json']).history.find((r) => r.type === 'fast-lane-diff'));
});

test('an authorized coordinator can return a selected task to the full route', () => {
  const { project } = selectedAtVerify();
  assert.ok(task(project, ['show', 'DH-1', '--json']).derived.fastLane);
  task(project, ['fast-lane', 'DH-1', '--full'], { as: 'claude:coord' });
  const status = task(project, ['show', 'DH-1', '--json']).derived;
  assert.equal(status.fastLane, null);
  assert.equal(status.stage, 'REFINING');
  assert.equal(status.claim, null);
});

test('an admitted short task can be approved without a grill while the full route still requires one', () => {
  const { project } = fixtures.tasks(1);
  task(project, ['set', 'fastLane', '{"enabled":true}'], { as: 'human:robert' });
  assert.match(task(project, ['ready', 'DH-1', '--channel', 'approved'], { as: 'human:robert', fail: true }), /grill/);
  task(project, ['fast-lane', 'DH-1', '--attest', 'observable'], { as: 'claude:coord' });
  task(project, ['ready', 'DH-1', '--channel', 'approved'], { as: 'human:robert' });
  assert.equal(task(project, ['status', 'DH-1', '--json']).stage, 'READY');
  task(project, ['fast-lane', 'DH-1', '--full'], { as: 'claude:coord' });
  assert.equal(task(project, ['status', 'DH-1', '--json']).stage, 'REFINING');
});

test('lane selection cannot reopen work awaiting owner acceptance', () => {
  const { project } = fixtures.at('ACCEPTANCE');
  task(project, ['set', 'fastLane', '{"enabled":true}'], { as: 'human:robert' });
  assert.match(task(project, ['fast-lane', 'DH-1', '--attest', 'observable'], { as: 'claude:coord', fail: true }), /owner acceptance/);
});

test('a small change moves through the selected lane to explicit owner acceptance', () => {
  const { project } = fixtures.tasks(1);
  task(project, ['set', 'fastLane', '{"enabled":true}'], { as: 'human:robert' });
  task(project, ['fast-lane', 'DH-1', '--attest', 'observable'], { as: 'claude:coord' });
  task(project, ['ready', 'DH-1', '--channel', 'approved'], { as: 'human:robert' });
  task(project, ['claim', 'DH-1'], { as: 'codex:w1' });
  const head = commitOnTaskBranch(project, 'DH-1', 'docs/change.md');
  task(project, ['record', 'DH-1', 'run', '--file', writeJsonFile(tmp(), 'run.json', { run: 'example', head, verdict: 'pass', claimant: 'codex:w1', role: 'implementer' })], { as: 'codex:w1' });
  const base = task(project, ['status', 'DH-1', '--json']).batchBaseline;
  task(project, ['record', 'DH-1', 'review', '--file', writeJsonFile(tmp(), 'review.json', { base, head, findings: [] })], { as: 'claude:reviewer' });
  const before = task(project, ['show', 'DH-1', '--json']).derived;
  assert.equal(before.fastLane.eligible, false);
  const diff = task(project, ['fast-lane-diff', 'DH-1', '--json']);
  task(project, ['fast-lane-diff', 'DH-1', '--attest', 'eligible', '--digest', diff.digest], { as: 'claude:coord' });
  assert.equal(task(project, ['show', 'DH-1', '--json']).derived.fastLane.eligible, true);
  git(project, 'checkout', '-q', 'main');
  git(project, 'merge', '-q', '--squash', 'origin/hb/task/DH-1');
  git(project, 'commit', '-qm', 'integrate small change');
  git(project, 'push', '-q', 'origin', 'main');
  const integrated = git(project, 'rev-parse', 'HEAD');
  task(project, ['record', 'DH-1', 'verify', '--file', writeJsonFile(tmp(), 'verify.json', { integrated, integration: 'main', range: { base, head: integrated }, reviewedHead: head, checks: [{ name: 'test', exitCode: 0 }] })], { as: 'claude:coord' });
  assert.equal(task(project, ['status', 'DH-1', '--json']).stage, 'ACCEPTANCE');
  task(project, ['accept', 'DH-1', '--channel', 'accepted'], { as: 'human:robert' });
  assert.equal(task(project, ['status', 'DH-1', '--json']).stage, 'DONE');
});

test('the coordinator cannot select the fast lane after a claim or reviewed source', () => {
  for (const p of [fixtures.claimed(), fixtures.at('VERIFY')]) {
    task(p.project, ['set', 'fastLane', '{"enabled":true}'], { as: 'human:robert' });
    assert.match(task(p.project, ['fast-lane', 'DH-1', '--attest', 'observable'], { as: 'claude:coord', fail: true }), /before.*claimed/);
  }
});
