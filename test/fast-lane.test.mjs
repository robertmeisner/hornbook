import path from 'node:path';
import { fixture as deliveryFixture, useArchon, hb, COORD, ROOT } from './integrate-helpers.mjs';
import { importHost } from '../src/host.mjs';
import { builderIdentity } from '../src/build.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fastLaneSettings, fastLaneDiff } from '../components/backlog/lib/fast-lane.mjs';

// Build the delivery fixture once per file and let the case copy it: the build makes repositories and records, and
// that time belongs to the fixture rather than to the case that runs it (docs/testing.md, "The helpers").
deliveryFixture({ fastLane: true, delivery: true });
// These cases check lane selection and delivery, not check admission, so the checks the delivery runs take the
// documented test settings: no heavy-check slot and no post-check grace (docs/testing.md, "Time limits on a busy machine").
Object.assign(process.env, { HB_HEAVY_CHECKS: '0', HB_TEST_CHECK_GRACE_MS: '0' });

test('fast lane requires explicit valid settings and defaults to conservative limits', () => {
  assert.equal(fastLaneSettings({}).enabled, false);
  assert.deepEqual(fastLaneSettings({ fastLane: { enabled: true, auto: true } }), { enabled: true, auto: true, maxCriteria: 3, maxFiles: 3, maxLines: 300, maxSupportFiles: 6, maxSupportLines: 600 });
  assert.deepEqual(fastLaneSettings({ fastLane: { enabled: true, auto: 'yes' } }), { enabled: false, reason: 'invalid fast lane settings' });
  assert.deepEqual(fastLaneSettings({ fastLane: { enabled: true } }), { enabled: true, auto: false, maxCriteria: 3, maxFiles: 3, maxLines: 300, maxSupportFiles: 6, maxSupportLines: 600 });
  assert.deepEqual(fastLaneSettings({ fastLane: { enabled: true, maxFiles: 1, maxLines: 25 } }), { enabled: true, auto: false, maxCriteria: 3, maxFiles: 1, maxLines: 25, maxSupportFiles: 6, maxSupportLines: 600 });
  assert.deepEqual(fastLaneSettings({ fastLane: { enabled: true, maxSupportFiles: 2, maxSupportLines: 50 } }), { enabled: true, auto: false, maxCriteria: 3, maxFiles: 3, maxLines: 300, maxSupportFiles: 2, maxSupportLines: 50 });
  for (const fastLane of [{ enabled: true, maxFiles: 4 }, { enabled: true, maxLines: 301 }, { enabled: true, maxSupportFiles: 7 }, { enabled: true, maxSupportLines: 601 }, { enabled: true, maxFiles: 0 }, { enabled: true, maxSupportLines: 1.5 }, { enabled: true, maxFiles: null }, { enabled: true, maxSupportLines: null }]) {
    assert.deepEqual(fastLaneSettings({ fastLane }), { enabled: false, reason: 'invalid fast lane limits' });
  }
  for (const fastLane of [null, true, {}, { enabled: 'true' }, { enabled: true, extra: 1 }, JSON.parse('{"enabled":true,"constructor":1}'), JSON.parse('{"enabled":true,"__proto__":1}')]) {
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
  assert.match(task(project, ['delegate', '*', '--role', 'owner', '--delegate', 'claude:coord', '--channel', 'chat: I decide'], { as: 'codex:w1', fail: true }), /would count on no task.*nothing recorded/);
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
  assert.match(task(project, ['set', 'fastLane', '{"enabled":true,"maxFiles":4}'], { as: 'human:robert', fail: true }), /invalid fast lane limits/);
  assert.match(task(project, ['set', 'fastLane', '{"enabled":true,"maxSupportLines":601}'], { as: 'human:robert', fail: true }), /invalid fast lane limits/);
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

test('a claimant who is the coordinator or PO can return its fast-lane task to the full route, another claimant cannot', () => {
  // Selects the lane, approves READY and claims the task as `claimant`, after `fields` set its roles.
  const claimedBy = (claimant, fields) => {
    const { project } = fixtures.tasks(1);
    if (fields) refine(project, 'DH-1', 'claude:coord', fields);
    task(project, ['set', 'fastLane', '{"enabled":true}'], { as: 'human:robert' });
    task(project, ['fast-lane', 'DH-1', '--attest', 'observable'], { as: 'claude:coord' });
    task(project, ['ready', 'DH-1', '--channel', 'approved'], { as: fields?.po ?? 'human:robert' });
    task(project, ['claim', 'DH-1'], { as: claimant });
    return project;
  };
  for (const [claimant, fields] of [['claude:coord'], ['codex:w2', { po: 'codex:w2' }]]) {
    const project = claimedBy(claimant, fields);
    assert.match(task(project, ['fast-lane', 'DH-1', '--full'], { as: claimant }), /Full route selected for DH-1/, claimant);
    const status = task(project, ['show', 'DH-1', '--json']).derived;
    assert.equal(status.stage, 'REFINING', claimant);
    assert.equal(status.claim, null, claimant);
    assert.ok(!status.ignored.some((r) => r.reason === 'the implementer cannot select the fast lane'), claimant);
  }
  const project = claimedBy('codex:w1');
  assert.match(task(project, ['fast-lane', 'DH-1', '--full'], { as: 'codex:w1', fail: true }), /only the coordinator or PO may select the fast lane/);
  assert.equal(task(project, ['show', 'DH-1', '--json']).derived.claim.actor.id, 'codex:w1');
});

const fake = (stats, patch = 'patch') => (_repo, args) => args.includes('--numstat') ? stats : patch;
const base = 'a'.repeat(40), head = 'b'.repeat(40);
const numstat = (files) => files.map(([file, lines]) => `${lines}\t0\t${file}\0`).join('');
const diff = (files, limits = fastLaneSettings({ fastLane: { enabled: true } })) => fastLaneDiff('repo', base, head, limits, fake(numstat(files)));

test('diff evidence counts tests, docs, readmes and changelogs as support and other paths as source', () => {
  for (const file of ['test/h.mjs', 'pkg/tests/test_b.py', 'src/c.test.js', 'docs/d.md', 'sub/README.md', 'CHANGELOG.md', 'changelog.d/e.md', '.changeset/f.md']) {
    const result = diff([['src/a.mjs', 1], [file, 2]]);
    assert.deepEqual({ source: result.source, support: result.support, files: result.files, lines: result.lines }, { source: { files: 1, lines: 1 }, support: { files: 1, lines: 2 }, files: 2, lines: 3 }, file);
    assert.match(result.digest, /^[a-f0-9]{64}$/);
  }
  for (const file of ['testing/x.mjs', 'docsite/x.md', 'hornbook.json', 'sub/.claude/x.md']) {
    assert.deepEqual(diff([['src/a.mjs', 1], [file, 2]]).source, { files: 2, lines: 3 }, file);
  }
});

test('diff evidence applies the source and support caps separately', () => {
  const sources = [['src/a.mjs', 100], ['src/b.mjs', 100], ['src/c.mjs', 100]];
  const supports = Array.from({ length: 6 }, (_, i) => [`test/t${i}.mjs`, 100]);
  const atCap = diff([...sources, ...supports]);
  assert.equal(atCap.reason, undefined);
  assert.match(atCap.digest, /^[a-f0-9]{64}$/);
  assert.deepEqual({ source: atCap.source, support: atCap.support }, { source: { files: 3, lines: 300 }, support: { files: 6, lines: 600 } });
  for (const files of [
    [...sources, ['src/d.mjs', 1], ...supports],
    [...sources.slice(1), ['src/a.mjs', 101], ...supports],
    [['src/d.mjs', 1], ...sources, ...supports, ['docs/x.md', 1]],
  ]) {
    const over = diff(files);
    assert.match(over.reason, /source cap/);
    assert.deepEqual([over.digest, over.supportOver], [undefined, undefined]);
  }
  // A support overage within the source cap is attestable evidence (DH-1534): counts and digest, no refusal.
  for (const files of [
    [...sources, ...supports, ['docs/x.md', 1]],
    [...sources, ...supports.slice(1), ['test/t0.mjs', 101]],
  ]) {
    const over = diff(files);
    assert.equal(over.reason, undefined);
    assert.match(over.supportOver, /support cap of 6 files and 600 lines/);
    assert.match(over.digest, /^[a-f0-9]{64}$/);
    assert.deepEqual(over.source, { files: 3, lines: 300 });
  }
  const strict = fastLaneSettings({ fastLane: { enabled: true, maxSupportFiles: 1 } });
  assert.match(diff([['src/a.mjs', 1], ['test/a.mjs', 1], ['test/b.mjs', 1]], strict).supportOver, /support cap of 1 files/);
});

test('diff evidence refuses a harness-managed path and names it', () => {
  for (const file of ['.hornbook/bin/task.mjs', '.harness/x.json', '.agents/skills/a.md', '.claude/skills/b.md', '.archon/workflows/c.yaml', 'hornbook.lock.json', 'harness.lock.json']) {
    const result = diff([['src/a.mjs', 1], [file, 1]]);
    assert.equal(result.digest, undefined);
    assert.ok(result.reason.includes(file), result.reason);
  }
});

test('diff evidence refuses unreadable, binary and over-limit changes', () => {
  const limits = fastLaneSettings({ fastLane: { enabled: true } });
  const one = fastLaneDiff('repo', base, head, limits, fake('1\t2\tfile\0'));
  assert.deepEqual({ files: one.files, lines: one.lines }, { files: 1, lines: 3 });
  assert.match(one.digest, /^[a-f0-9]{64}$/);
  assert.notEqual(one.digest, fastLaneDiff('repo', base, head, limits, fake('1\t2\tfile\0', 'changed')).digest);
  assert.match(fastLaneDiff('repo', base, head, limits, fake('-\t-\timage\0')).reason, /binary/);
  assert.match(fastLaneDiff('repo', base, head, limits, fake('301\t0\tfile\0')).reason, /source cap/);
  assert.match(fastLaneDiff('repo', base, head, limits, () => { throw Error('bad'); }).reason, /read/);
});

// A reviewed fast-lane task at VERIFY whose branch changes `files`, one commit each.
function claimedFastLane() {
  const p = fixtures.tasks(1);
  const { project } = p;
  task(project, ['set', 'fastLane', '{"enabled":true}'], { as: 'human:robert' });
  task(project, ['fast-lane', 'DH-1', '--attest', 'observable'], { as: 'claude:coord' });
  task(project, ['ready', 'DH-1', '--channel', 'approved'], { as: 'human:robert' });
  task(project, ['claim', 'DH-1'], { as: 'codex:w1' });
  return p;
}

function selectedAtVerify(files = ['docs/change.md']) {
  const p = claimedFastLane();
  const { project } = p;
  let head;
  for (const file of files) head = commitOnTaskBranch(project, 'DH-1', file);
  task(project, ['record', 'DH-1', 'run', '--file', writeJsonFile(tmp(), 'run.json', { run: 'example', head, verdict: 'pass', claimant: 'codex:w1', role: 'implementer' })], { as: 'codex:w1' });
  const base = task(project, ['status', 'DH-1', '--json']).batchBaseline;
  task(project, ['record', 'DH-1', 'review', '--file', writeJsonFile(tmp(), 'review.json', { base, head, findings: [] })], { as: 'claude:reviewer' });
  return p;
}

// A fast-lane task whose branch merged a main commit adding a generated skill file, as hb task refresh does, before its
// run and review were recorded at that merge; `own` is the task's own commit. Returns the main commit and the merge.
function refreshedAtVerify(own = 'docs/change.md') {
  const p = fixtures.tasks(1);
  const { project } = p;
  task(project, ['set', 'fastLane', '{"enabled":true}'], { as: 'human:robert' });
  task(project, ['fast-lane', 'DH-1', '--attest', 'observable'], { as: 'claude:coord' });
  task(project, ['ready', 'DH-1', '--channel', 'approved'], { as: 'human:robert' });
  task(project, ['claim', 'DH-1'], { as: 'codex:w1' });
  commitOnTaskBranch(project, 'DH-1', 'docs/change.md');
  if (own !== 'docs/change.md') {
    fs.mkdirSync(path.join(project, path.dirname(own)), { recursive: true });
    fs.writeFileSync(path.join(project, own), 'own\n');
    git(project, 'add', '-f', own);
    git(project, 'commit', '-qm', 'own harness file');
  }
  git(project, 'checkout', '-q', 'main');
  git(project, 'pull', '-q', 'origin', 'main');
  fs.mkdirSync(path.join(project, '.agents/skills/x'), { recursive: true });
  fs.writeFileSync(path.join(project, '.agents/skills/x/SKILL.md'), 'release\n');
  git(project, 'add', '-f', '.agents/skills/x/SKILL.md');
  git(project, 'commit', '-qm', 'activate a release');
  git(project, 'push', '-q', 'origin', 'main');
  const main = git(project, 'rev-parse', 'HEAD');
  git(project, 'checkout', '-q', 'work-DH-1');
  git(project, 'merge', '-q', '--no-edit', 'main');
  git(project, 'push', '-q', 'origin', 'HEAD:refs/heads/hb/task/DH-1');
  git(project, 'fetch', '-q', 'origin');
  const head = git(project, 'rev-parse', 'HEAD');
  task(project, ['record', 'DH-1', 'run', '--file', writeJsonFile(tmp(), 'run.json', { run: 'example', head, verdict: 'pass', claimant: 'codex:w1', role: 'implementer' })], { as: 'codex:w1' });
  task(project, ['record', 'DH-1', 'review', '--file', writeJsonFile(tmp(), 'review.json', { base: task(project, ['status', 'DH-1', '--json']).batchBaseline, head, findings: [] })], { as: 'claude:reviewer' });
  return { ...p, main, head };
}

// DH-1106: the lane's diff is the task's own patch, from the merge base of its reviewed head with the integration branch.
test('a task refreshed before its review shows and attests its own patch, not the files main gained', () => {
  const { project, main, head } = refreshedAtVerify();
  const probe = task(project, ['fast-lane-diff', 'DH-1', '--json']);
  assert.deepEqual([probe.files, probe.base, probe.head], [1, main, head]);
  assert.match(task(project, ['fast-lane-diff', 'DH-1'], {}), new RegExp(`Inspect git diff ${main} ${head}`));
  task(project, ['fast-lane-diff', 'DH-1', '--attest', 'eligible', '--digest', probe.digest], { as: 'claude:coord' });
  const d = task(project, ['show', 'DH-1', '--json']).derived;
  assert.deepEqual([d.fastLane.eligible, d.fastLane.base, d.fastLane.digest], [true, main, probe.digest]);
});

test('a refreshed task whose own patch changes a harness path is still refused for that path', () => {
  const { project } = refreshedAtVerify('.claude/own.md');
  const out = task(project, ['fast-lane-diff', 'DH-1'], { fail: true });
  assert.match(out, /diff changes the harness-managed path \.claude\/own\.md/);
  assert.doesNotMatch(out, /\.agents\/skills\/x\/SKILL\.md/);
});

test('an attested refreshed task stays eligible with its digest after its reviewed head reaches main', () => {
  const { project, head } = refreshedAtVerify();
  const probe = task(project, ['fast-lane-diff', 'DH-1', '--json']);
  task(project, ['fast-lane-diff', 'DH-1', '--attest', 'eligible', '--digest', probe.digest], { as: 'claude:coord' });
  git(project, 'push', '-q', 'origin', `${head}:refs/heads/main`);
  git(project, 'fetch', '-q', 'origin');
  const d = task(project, ['show', 'DH-1', '--json']).derived;
  assert.deepEqual([d.fastLane.eligible, d.fastLane.digest], [true, probe.digest]);
  // A base recomputed from the moved main tip is the reviewed head itself, whose diff is empty.
  const moved = git(project, 'merge-base', head, 'origin/main');
  assert.ok(fastLaneDiff(project, moved, head, fastLaneSettings({ fastLane: { enabled: true } })).reason);
});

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

// DH-1534: a reviewed diff within the source cap but over the support cap joins the lane on an attestation with a reason.
const SUPPORT_OVER = Array.from({ length: 7 }, (_, i) => `docs/c${i}.md`);
const lane = (project) => task(project, ['show', 'DH-1', '--json']).derived.fastLane;

test('a reviewed diff over the support cap is attestable and becomes eligible once attested with a reason', () => {
  const { project } = selectedAtVerify(SUPPORT_OVER);
  const before = lane(project);
  assert.deepEqual([before.eligible, before.attestable], [false, true]);
  assert.match(before.reason, /support cap of 6 files/);
  const probe = task(project, ['fast-lane-diff', 'DH-1', '--json']);
  assert.deepEqual([probe.support.files, probe.source.files], [7, 0]);
  assert.match(probe.supportOver, /support cap/);
  const text = task(project, ['fast-lane-diff', 'DH-1']);
  assert.match(text, /7 support files/);
  assert.match(text, /support cap.*--reason/);
  task(project, ['fast-lane-diff', 'DH-1', '--attest', 'eligible', '--digest', probe.digest, '--reason', 'seven reviewed docs pages'], { as: 'claude:coord' });
  const after = lane(project);
  assert.deepEqual([after.eligible, after.reason, after.attestable], [true, null, undefined]);
});

test('a support overage needs a reason to attest and a source-cap overage cannot be attested', () => {
  const over = selectedAtVerify(SUPPORT_OVER).project;
  const { digest } = task(over, ['fast-lane-diff', 'DH-1', '--json']);
  for (const extra of [[], ['--reason', ' ']]) {
    assert.match(task(over, ['fast-lane-diff', 'DH-1', '--attest', 'eligible', '--digest', digest, ...extra], { as: 'claude:coord', fail: true }), /support cap.*--reason/);
  }
  assert.equal(lane(over).eligible, false);
  const source = selectedAtVerify(['src/a.txt', 'src/b.txt', 'src/c.txt', 'src/d.txt']).project;
  const left = lane(source);
  assert.deepEqual([left.eligible, left.attestable], [false, undefined]);
  assert.match(left.reason, /source cap/);
  assert.match(task(source, ['fast-lane-diff', 'DH-1', '--attest', 'eligible', '--digest', 'f'.repeat(64), '--reason', 'small'], { as: 'claude:coord', fail: true }), /source cap/);
  assert.equal(lane(source).eligible, false);
});

test('the receipt of an overage attestation holds its reason', () => {
  const { project } = selectedAtVerify(SUPPORT_OVER);
  const { digest } = task(project, ['fast-lane-diff', 'DH-1', '--json']);
  task(project, ['fast-lane-diff', 'DH-1', '--attest', 'eligible', '--digest', digest, '--reason', 'seven reviewed docs pages'], { as: 'claude:coord' });
  const history = task(project, ['history', 'DH-1', '--json']);
  const row = history.history.find((r) => r.type === 'fast-lane-diff');
  const receipt = JSON.parse(git(project, 'show', `${history.ledger}:${row.receipt}`));
  assert.deepEqual([receipt.reason, receipt.digest], ['seven reviewed docs pages', digest]);
});

// DH-1103: a clean merge of the integration branch, as hb task refresh makes, keeps the lane and the reviewed diff.
test('a task branch refreshed by a clean merge of main can be attested with the digest of its reviewed diff', () => {
  const { project } = selectedAtVerify();
  const probe = task(project, ['fast-lane-diff', 'DH-1', '--json']);
  git(project, 'checkout', '-q', 'main');
  git(project, 'pull', '-q', 'origin', 'main');
  fs.writeFileSync(path.join(project, 'unrelated.txt'), 'unrelated\n');
  git(project, 'add', 'unrelated.txt');
  git(project, 'commit', '-qm', 'unrelated work');
  git(project, 'push', '-q', 'origin', 'main');
  git(project, 'checkout', '-q', 'work-DH-1');
  git(project, 'merge', '-q', '--no-edit', 'main');
  git(project, 'push', '-q', 'origin', 'HEAD:refs/heads/hb/task/DH-1');
  assert.match(task(project, ['fast-lane-diff', 'DH-1', '--attest', 'eligible', '--digest', probe.digest], { as: 'claude:coord' }), /hb deliver DH-1/);
  const d = task(project, ['show', 'DH-1', '--json']).derived;
  assert.equal(d.fastLane.eligible, true);
  assert.equal(d.inputs.refreshMerges[0], d.inputs.taskBranch);
  // The lane's digest stays that of the task's own patch, up to the reviewed head, which the probe printed.
  assert.deepEqual([d.reviewedHead, d.fastLane.digest], [probe.head, probe.digest]);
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
  let said = '';
  const deliver = () => {
    const result = hb(p, ['deliver', 'DH-1', '--as', COORD, '--admission', 'isolated test capacity']);
    said = result.stderr;
    if (result.status !== 0) { const logs = fs.readdirSync(path.join(p.project, '.harness')).filter(f => f.startsWith('last-run-')); for (const f of logs) console.error(fs.readFileSync(path.join(p.project, '.harness', f), 'utf8')); }
    assert.equal(result.status, 0, result.stderr + result.stdout);
    return JSON.parse(result.stdout);
  };
  const first = deliver();
  assert.equal(first.outcome, 'attestation-required', JSON.stringify(first));
  // The build ran under the detached supervisor, which hb deliver's own launcher names (DH-1354).
  assert.match(said, /hb: run \S+ keeps going if this command ends; wait for it again with hb deliver DH-1 --as /);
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

test('fast lane leaves review advice and nit findings for the notes, not adjudication, through VERIFY and ACCEPTANCE', () => {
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
  // Only a blocker stops a build (DH-1282): advice and nit findings are listed for the coordinator, never selected.
  const selection = task(project, ['findings', 'DH-1', '--subject', 'code', '--json']);
  assert.deepEqual(selection.findings, []);
  assert.deepEqual(selection.advice.map((f) => f.id).sort(), ['A1', 'N1']);
  assert.equal(task(project, ['status', 'DH-1', '--json']).stage, 'VERIFY');
  git(project, 'checkout', '-q', 'main');
  git(project, 'pull', '-q', 'origin', 'main');
  const integrationBase = git(project, 'rev-parse', 'HEAD');
  git(project, 'merge', '-q', '--no-ff', '-m', 'integrate', 'origin/hb/task/DH-1');
  git(project, 'push', '-q', 'origin', 'main');
  const integrated = git(project, 'rev-parse', 'HEAD');
  task(project, ['record', 'DH-1', 'verify', '--file', writeJsonFile(tmp(), 'verify.json', { integrated, integration: 'main', range: { base: integrationBase, head: integrated }, reviewedHead: head, checks: [] })], { as: 'claude:coord' });
  assert.equal(task(project, ['status', 'DH-1', '--json']).stage, 'ACCEPTANCE');
});

import { buildBatch, fastLaneSessionProblems, recordedVerdict } from '../src/archon.mjs';

for (const [scenario, refusal] of [
  ['independent'], ['missing'], ['shared'], ['shared with new blocker'], ['failed checks'],
  ['source', /exceeds the fast lane source cap/], ['harness', /harness-managed path/],
]) {
  test(`delivered fast lane repair: ${scenario}`, () => {
    const { project } = claimedFastLane();
    const status = task(project, ['status', 'DH-1', '--json']);
    const artifacts = tmp();
    const reviews = path.join(artifacts, 'reviews');
    fs.mkdirSync(reviews);
    const first = commitOnTaskBranch(project, 'DH-1', 'src/a');
    const review = { policy: 'defects-only-v1', advice: [] };
    writeJsonFile(reviews, '01.json', { ...review, n: 1, head: first, verdict: 'changes',
      findings: [{ id: 'B', severity: 'blocker', text: 'Wrong result' }] });
    if (scenario === 'source') {
      commitOnTaskBranch(project, 'DH-1', 'src/b');
      commitOnTaskBranch(project, 'DH-1', 'src/c');
    }
    const head = commitOnTaskBranch(project, 'DH-1', scenario === 'harness' ? '.claude/repair.md' : 'src/d');
    const newBlocker = scenario === 'shared with new blocker';
    writeJsonFile(reviews, '02.json', { ...review, n: 2, head, verdict: newBlocker ? 'changes' : 'approve',
      findings: newBlocker ? [{ id: 'C', severity: 'blocker', text: 'Another defect' }] : [],
      coverage: [{ receipt: 'run:r1:review-r1', finding: 'B', result: 'resolved' }] });
    const nodes = ['implement', 'review-r1', 'fix-r1', 'review-r2'].map((nodeId) => ({ nodeId, state: 'completed', sessionIds: [nodeId] }));
    if (scenario === 'missing') nodes.at(-1).sessionIds = [];
    if (scenario === 'shared' || newBlocker) nodes.at(-1).sessionIds = ['fix-r1'];
    const problems = fastLaneSessionProblems(nodes);
    const verdict = recordedVerdict({ start: [], status: scenario === 'failed checks' ? 'failed' : 'completed', problems });
    const { batch } = buildBatch({ workflow: 'hornbook-task', run: 'r1', provenance: { task: 'DH-1' },
      baseline: status.batchBaseline, problems, verdict, nodes: Object.fromEntries(nodes.map((n) => [n.nodeId, n.state])) },
    { actor: 'claude:coord', artifacts, status, head, tree: git(project, 'rev-parse', 'HEAD^{tree}') });
    task(project, ['record-batch', '--file', writeJsonFile(artifacts, 'batch.json', batch)], { as: 'claude:coord' });
    const d = task(project, ['show', 'DH-1', '--json']).derived;
    const diff = ['fast-lane-diff', 'DH-1'];
    if (newBlocker || ['missing', 'shared', 'failed checks'].includes(scenario)) {
      assert.deepEqual(d.open.code.map((f) => f.finding).sort(), newBlocker ? ['B', 'C'] : ['B']);
      const history = task(project, ['history', '--task', 'DH-1', '--json']).history;
      const run = history.find((r) => r.type === 'run');
      assert.equal(JSON.parse(git(project, 'show', `origin/hb/backlog:${run.receipt}`)).run, 'r1');
      assert.match(task(project, diff, { fail: true }), /needs independent review/);
    } else {
      assert.deepEqual(d.open.code, []);
      assert.equal(d.reviewedHead, head);
      if (refusal) assert.match(task(project, diff, { fail: true }), refusal);
      else {
        const { digest } = task(project, [...diff, '--json']);
        task(project, [...diff, '--attest', 'eligible', '--digest', digest], { as: 'claude:coord' });
      }
    }
  });
}
