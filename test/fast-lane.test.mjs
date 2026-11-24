import path from 'node:path';
import { fixture as deliveryFixture, useArchon, hb, COORD, ROOT } from './integrate-helpers.mjs';
import { importHost } from '../src/host.mjs';
import { builderIdentity } from '../src/build.mjs';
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

test('a ledger-wide delegate of a person can configure the lane with a channel, another agent cannot, and a delegate of the owner role also sets other settings', () => {
  const { project } = fixtures.tasks(1);
  const on = ['set', 'fastLane', '{"enabled":true}'];
  assert.match(task(project, on, { as: 'claude:coord', fail: true }), /claude:coord may not change fastLane: it is changed by a person, the owner \(none named\), a ledger-wide delegate/);
  // A delegation an agent makes for the whole ledger does not make a coordinator: a person has to make it.
  task(project, ['delegate', '*', '--role', 'owner', '--delegate', 'claude:coord', '--channel', 'chat: I decide'], { as: 'codex:w1' });
  assert.match(task(project, on, { as: 'claude:coord', fail: true }), /may not change fastLane/);
  task(project, ['delegate', '*', '--role', 'owner', '--delegate', 'claude:coord', '--channel', 'chat: you decide'], { as: 'human:robert' });
  assert.match(task(project, on, { as: 'claude:coord', fail: true }), /gives its reason: add --channel/);
  task(project, [...on, '--channel', 'chat: lane on'], { as: 'claude:coord' });
  assert.equal(task(project, [...on, '--json', '--channel', 'chat: lane on'], { as: 'claude:coord' }).unchanged, true);
  assert.match(task(project, ['set', 'fastLane', '{"enabled":true,"maxFiles":1}'], { as: 'codex:w1', fail: true }), /codex:w1 may not change fastLane/);
  // An owner delegate changes every setting, with its channel.
  task(project, ['set', 'parallel.max', '3', '--channel', 'chat: three'], { as: 'claude:coord' });
});

test('a person can configure the lane and invalid limits are refused', () => {
  const { project } = fixtures.tasks(1);
  assert.match(task(project, ['set', 'fastLane', '{"enabled":true}'], { as: 'claude:coord', fail: true }), /claude:coord may not change fastLane/);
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

test('a small change moves through delivery to explicit owner acceptance', () => {
  const p = deliveryFixture({ fastLane: true, delivery: true });
  const archon = useArchon(p);
  process.env.ARCHON_HOME = path.join(archon.state, 'archon-home');
  importHost(ROOT, builderIdentity(), { HB_HOME: process.env.HB_HOME });
  const deliver = () => {
    const result = hb(p, ['deliver', 'DH-1', '--as', COORD, '--admission', 'isolated test capacity']);
    if (result.status !== 0) { const logs = fs.readdirSync(path.join(p.project, '.harness')).filter(f => f.startsWith('last-run-')); for (const f of logs) console.error(fs.readFileSync(path.join(p.project, '.harness', f), 'utf8')); }
    assert.equal(result.status, 0, result.stderr + result.stdout);
    return JSON.parse(result.stdout);
  };
  const first = deliver();
  assert.equal(first.outcome, 'attestation-required', JSON.stringify(first));
  const history = task(p.project, ['history', '--task', 'DH-1', '--json']);
  const receipts = history.history.map((r) => JSON.parse(git(p.project, 'show', `${history.ledger}:${r.receipt}`)));
  const run = receipts.find((r) => r.type === 'run');
  const review = receipts.find((r) => r.type === 'review');
  assert.equal(run.verdict, 'passed');
  assert.equal(review.run, run.run);
  assert.equal(review.head, run.head);
  assert.equal(run.delivery.outcome, 'pushed');
  const source = JSON.parse(fs.readFileSync(path.join(archon.state, 'db.json'), 'utf8')).details[run.run];
  assert.notDeepEqual(source.nodes.find((n) => n.nodeId === 'implement').sessionIds, source.nodes.find((n) => n.nodeId === 'review-r1').sessionIds);
  const checks = JSON.parse(fs.readFileSync(path.join(archon.state, 'arch/artifacts/runs', run.run, 'checks.json'), 'utf8'));
  assert.equal(checks[0].exitCode, 0);
  assert.equal(task(p.project, ['show', 'DH-1', '--json']).derived.fastLane.eligible, false);
  const diff = task(p.project, ['fast-lane-diff', 'DH-1', '--json']);
  task(p.project, ['fast-lane-diff', 'DH-1', '--attest', 'eligible', '--digest', diff.digest], { as: COORD });
  assert.equal(task(p.project, ['show', 'DH-1', '--json']).derived.fastLane.eligible, true);
  const final = deliver();
  assert.equal(final.outcome, 'acceptance-required', JSON.stringify(final));
  assert.ok(archon.checksRun() >= 1);
  assert.equal(final.integration.verdict, 'passed');
  assert.ok(final.packet.verify.checks.some((check) => check.name === 'test' && check.exitCode === 0));
  assert.deepEqual(archon.argv().filter((args) => args[0] === 'run').map((args) => args[1]), ['hornbook-task', 'hornbook-integrate']);
  assert.equal(task(p.project, ['status', 'DH-1', '--json']).stage, 'ACCEPTANCE');
  assert.equal(git(p.remote, 'show', 'main:docs/change.md'), 'small change');
  task(p.project, ['accept', 'DH-1', '--channel', 'accepted'], { as: 'human:robert' });
  assert.equal(task(p.project, ['status', 'DH-1', '--json']).stage, 'DONE');
});

test('the coordinator cannot select the fast lane after a claim or reviewed source', () => {
  for (const p of [fixtures.claimed(), fixtures.at('VERIFY')]) {
    task(p.project, ['set', 'fastLane', '{"enabled":true}'], { as: 'human:robert' });
    assert.match(task(p.project, ['fast-lane', 'DH-1', '--attest', 'observable'], { as: 'claude:coord', fail: true }), /before.*claimed/);
  }
});

test('fast lane sends review advice and nit findings to adjudication before integration', () => {
  const { project } = fixtures.tasks(1);
  task(project, ['set', 'fastLane', '{"enabled":true}'], { as: 'human:robert' });
  task(project, ['fast-lane', 'DH-1', '--attest', 'observable'], { as: 'claude:coord' });
  task(project, ['ready', 'DH-1', '--channel', 'approved'], { as: 'human:robert' });
  task(project, ['claim', 'DH-1'], { as: 'codex:w1' });
  const head = commitOnTaskBranch(project, 'DH-1', 'docs/change.md');
  task(project, ['record', 'DH-1', 'run', '--file', writeJsonFile(tmp(), 'run.json', { run: 'example', head, verdict: 'pass', claimant: 'codex:w1', role: 'implementer' })], { as: 'codex:w1' });
  const { batchBaseline: base } = task(project, ['status', 'DH-1', '--json']);
  task(project, ['record', 'DH-1', 'review', '--file', writeJsonFile(tmp(), 'advice.json', {
    base, head, policy: 'defects-only-v1', findings: [], advice: [{ id: 'A1', text: 'Consider improving the wording.' }],
  })], { as: 'claude:reviewer2' });
  task(project, ['record', 'DH-1', 'review', '--file', writeJsonFile(tmp(), 'nit.json', {
    base, head, findings: [{ id: 'N1', severity: 'nit', text: 'Consider a shorter title.' }],
  })], { as: 'claude:reviewer3' });
  const selection = task(project, ['findings', 'DH-1', '--subject', 'code', '--json']);
  assert.deepEqual(selection.findings.map((f) => f.finding).sort(), ['A1', 'N1']);
  assert.equal(task(project, ['status', 'DH-1', '--json']).stage, 'REVIEW');
  task(project, ['record', 'DH-1', 'adjudication', '--file', writeJsonFile(tmp(), 'adjudication.json', {
    subject: 'code', dispositions: selection.findings.map((f) => ({ receipt: f.receipt, finding: f.finding, disposition: f.finding === 'A1' ? 'accepted' : 'rejected' })),
  })], { as: 'claude:coord' });
  assert.deepEqual(task(project, ['findings', 'DH-1', '--subject', 'code', '--json']).findings, []);
  assert.equal(task(project, ['status', 'DH-1', '--json']).stage, 'VERIFY');
});
