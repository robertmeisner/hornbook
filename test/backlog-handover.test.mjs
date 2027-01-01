import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import { extractGitTree } from './archive-fixture.mjs';
import { beforeOpenHandover, historicalRevision } from './historical-revision.mjs';
import { runSync } from '../components/backlog/task.mjs';
import { launchIntegrate } from '../src/integrate.mjs';
import { laneDrop, laneLand } from '../src/lane.mjs';
import { fixture as laneFixture, prepared, pushedWithoutRecord, message } from './lane-fixture.mjs';
import { fixtures, sharedSnapshot, snapshot, refine, task, run, tmp, writeJsonFile, git, advance, importCommits, clone, ledgerTip } from './backlog-helpers.mjs';
import { lostLock, withFirstPush } from './lock-race.mjs';
import { deliver } from '../src/deliver.mjs';
import { validateReceipt } from '../components/backlog/lib/state.mjs';
import { authorizationStatement, handoverRequest } from '../components/backlog/lib/handover.mjs';
import { canonical, sha256 } from '../components/backlog/lib/format.mjs';
import { sealRelease } from './release-fixture.mjs';
// Cases here change the ledger on the remote outside the project and read it at once, so no read may reuse a fetch (DH-1251).
process.env.HB_FETCH_WINDOW = '0';

// Throwaway ledgers do not need git's automatic gc or maintenance, which starts a process per commit and fetch.
Object.assign(process.env, { GIT_CONFIG_COUNT: '4', GIT_CONFIG_KEY_0: 'gc.auto', GIT_CONFIG_VALUE_0: '0', GIT_CONFIG_KEY_1: 'maintenance.auto', GIT_CONFIG_VALUE_1: 'false', GIT_CONFIG_KEY_2: 'core.fsync', GIT_CONFIG_VALUE_2: 'none', GIT_CONFIG_KEY_3: 'core.looseCompression', GIT_CONFIG_VALUE_3: '0' });

const old = 'claude:coord', next = 'codex:new';
const allRoles = ['po', 'owner', 'coordinator', 'implementer'];
// The lane fixture built once as a shared template and copied per test; fixture() sets the counter path for its own copy.
// The recorded check command names the build's own folder, so point it at this copy, whose files the check reads.
const laneFixtureCopy = () => {
  const p = sharedSnapshot('handover lane fixture', () => laneFixture());
  process.env.LANE_CHECK_COUNTER = path.join(p.root, 'checks.count');
  const rel = path.join(p.project, '.harness/releases/test');
  fs.writeFileSync(path.join(rel, 'archon/hornbook/.shared/checks.json'),
    JSON.stringify({ test: `"${process.execPath.replaceAll('\\', '/')}" "${path.join(rel, 'check.cjs').replaceAll('\\', '/')}"` }));
  sealRelease(rel);
  return p;
};
const show = (p, id = 'DH-1') => task(p, ['show', id, '--json']);
const status = (p, id = 'DH-1') => task(p, ['status', id, '--json']);
const history = (p, id = 'DH-1') => task(p, ['history', '--task', id, '--json']);
const authorization = (overrides = {}) => ({ owner: 'human:robert', delegate: next, roles: allRoles, tasks: ['DH-1'],
  words: 'Appoint codex:new to these four roles for DH-1.', source: 'owner chat 2026-11-15 message 42', ...overrides });
function handover(p, ids = ['DH-1'], changes = {}, options = {}) {
  const file = writeJsonFile(tmp(), 'authorization.json', authorization(changes));
  return run(p, ['handover', ...ids, '--authorization', file, '--json'], { as: next, ...options });
}
const passed = (r) => { assert.equal(r.status, 0, r.stderr); return JSON.parse(r.stdout); };
const openArgs = (changes = {}) => ['handover', 'open', '--authorization', writeJsonFile(tmp(), 'authorization.json',
  authorization({ tasks: ['open'], words: 'Private decision on unfinished work.', ...changes }))];
const preview = (p, args) => task(p, [...args, '--dry-run', '--json'], { as: next });
const confirm = (p, args, token) => run(p, [...args, '--confirm', token, '--json'], { as: next });
const close = (p, id) => task(p, ['close', id, '--kind', 'obsolete', '--reason', 'superseded'], { as: old });
const actor = (id) => ({ id, kind: 'agent', host: id.split(':')[0], session: 'earlier-session', model: 'test' });
function readyAgents() {
  return sharedSnapshot('handover agents ready', () => {
    const p = fixtures.tasks(2);
    for (const id of ['DH-1', 'DH-2']) {
      refine(p.project, id, 'human:robert', Object.fromEntries(allRoles.map((role) => [role, old])));
      task(p.project, ['record', id, 'grill', '--file', writeJsonFile(tmp(), 'grill.json', { findings: [] })], { as: 'codex:reviewer' });
      task(p.project, ['ready', id, '--channel', 'approved original contract'], { as: old });
    }
    return p;
  });
}
function atAcceptance() {
  return sharedSnapshot('handover agents acceptance', () => {
    const p = readyAgents();
    task(p.project, ['claim', 'DH-1'], { as: old, env: { HB_SESSION: 'original-session' } });
    advance(p.project, 'DH-1', 'ACCEPTANCE');
    return p;
  });
}
function insert(p, name, fields) {
  const receipt = { task: 'DH-1', at: '2026-11-15T00:00:00.000Z', actor: actor(next), role: 'test', harness: { release: 'test', scriptHash: 'test' }, ...fields };
  importCommits(p.remote, 'refs/heads/hb/backlog', [{ files: { ['receipts/DH-1/' + name + '.json']: JSON.stringify(receipt) } }]);
  return receipt;
}

test('agent-owned READY tasks keep their version and approvals while planner and new claims follow the appointment', () => {
  const p = readyAgents(), before = show(p.project);
  const original = history(p.project).history.map((r) => [r.receipt, git(p.remote, 'show', 'refs/heads/hb/backlog:' + r.receipt)]);
  const blocked = task(p.project, ['next', '--parallel', '1', '--json'], { as: next });
  assert.equal(blocked.tasks.length, 0);
  const result = passed(handover(p.project));
  assert.deepEqual(result.selection.tasks, ['DH-1']);
  const after = show(p.project);
  assert.equal(after.version, before.version);
  assert.equal(after.raw, before.raw);
  assert.equal(after.derived.stage, 'READY');
  for (const role of allRoles) assert.equal(after.roles[role].holder, next);
  assert.deepEqual(status(p.project).roles, after.roles);
  assert.equal(task(p.project, ['who', '--json']).roles.implementer.tasks.includes(next), true);
  assert.equal(task(p.project, ['next', '--parallel', '1', '--json'], { as: next }).tasks[0].id, 'DH-1');
  assert.match(task(p.project, ['claim', 'DH-1'], { as: old, fail: true }), /does not match implementer/);
  task(p.project, ['claim', 'DH-1'], { as: next });
  assert.equal(status(p.project).stage, 'IMPLEMENTING');
  assert.equal(status(p.project).claim.actor.id, next);
  for (const [file, bytes] of original) assert.equal(git(p.remote, 'show', 'refs/heads/hb/backlog:' + file), bytes);
  assert.equal(show(p.project, 'DH-2').roles.po.holder, old);
});

test('open preview and confirmation keep the claimant, the pause and both approvals in one batch', () => {
  const { project: p, remote } = readyAgents(), args = openArgs();
  task(p, ['claim', 'DH-1'], { as: old });
  task(p, ['pause', 'DH-2', '--reason', 'hold'], { as: old });
  const ids = ['DH-1', 'DH-2'], before = ids.map((id) => show(p, id));
  const text = task(p, [...args, '--dry-run'], { as: next });
  const raw = run(p, [...args, '--dry-run', '--json'], { as: next });
  for (const output of [text, raw.stdout, raw.stderr]) assert.doesNotMatch(output, /Private decision|owner chat/);
  const report = passed(raw);
  assert.deepEqual(report.stages, { IMPLEMENTING: 1, READY: 1 });
  assert.deepEqual(report.tasks.map((t) => [t.id, t.stage, t.paused, t.claimant]),
    [['DH-1', 'IMPLEMENTING', false, old], ['DH-2', 'READY', true, null]]);
  assert.deepEqual(report.changes, Object.fromEntries(allRoles.map((role) => [role, 2])));
  assert.match(report.token, /^[a-f0-9]{64}$/);
  assert.ok(report.confirm.includes('--confirm ' + report.token));
  for (const part of ['2 open', 'IMPLEMENTING 1', 'READY 1', 'DH-1 IMPLEMENTING', 'claim stays with ' + old,
    'DH-2 READY paused', 'po 2', '--confirm ' + report.token]) assert.ok(text.includes(part), text);
  assert.deepEqual(ids.map((id) => show(p, id)), before);
  const result = passed(confirm(p, args, report.token));
  assert.equal(git(remote, 'rev-parse', result.ledger + '^'), before[0].ledger);
  assert.deepEqual(result.selection.tasks, ids);
  assert.deepEqual(result.selection.requested, ['open']);
  assert.deepEqual(JSON.parse(git(remote, 'show', result.ledger + ':handover-selections/' + result.selection.list + '.json')).tasks, ids);
  const files = git(remote, 'diff', '--name-status', before[0].ledger, result.ledger).split('\n');
  assert.equal(files.length, 3);
  for (const line of files) assert.match(line, /^A\s+(handover-selections|receipts)\//);
  for (const [i, id] of ids.entries()) {
    const after = show(p, id);
    for (const key of ['stage', 'condition', 'claim', 'version']) assert.deepEqual(after.derived[key], before[i].derived[key]);
    assert.equal(after.raw, before[i].raw);
    for (const role of allRoles) assert.equal(after.roles[role].holder, next);
    const file = after.roles.po.via[next];
    const proof = JSON.parse(git(remote, 'show', result.ledger + ':' + file));
    assert.deepEqual([proof.type, proof.task, proof.scope, proof.confirmation], ['handover-open', id, id, report.token]);
    assert.deepEqual(proof.selection, { ...result.selection, tasks: [id] });
    assert.deepEqual(proof.authorization.tasks, ['open']);
    assert.equal(proof.request, handoverRequest(proof.authorization, ['open']));
    for (const changes of [{ type: 'handover' }, { confirmation: '' }, { selection: { ...proof.selection, list: undefined } }])
      assert.ok(validateReceipt({ ...proof, ...changes }).length);
  }
});

test('DONE and CLOSED are outside even an otherwise empty open selection', () => {
  const { project: p, remote } = atAcceptance(), args = openArgs();
  task(p, ['accept', 'DH-1', '--channel', 'accepted'], { as: old });
  close(p, 'DH-2');
  const tip = ledgerTip(remote);
  const empty = preview(p, args), text = task(p, [...args, '--dry-run'], { as: next });
  assert.deepEqual([empty.count, empty.tasks], [0, []]);
  assert.match(text, /0 open/);
  assert.doesNotMatch(text + JSON.stringify(empty), /--confirm|token|Private decision/);
  assert.notEqual(confirm(p, args, '0'.repeat(64)).status, 0);
  assert.equal(ledgerTip(remote), tip);
  task(p, ['new', 'Later idea'], { as: old });
  const mixed = preview(p, args);
  assert.deepEqual(mixed.tasks.map((t) => t.id), ['DH-3']);
  passed(confirm(p, args, mixed.token));
  for (const [id, stage] of [['DH-1', 'DONE'], ['DH-2', 'CLOSED']]) {
    const card = show(p, id);
    assert.equal(card.derived.stage, stage);
    assert.equal(card.roles.po.holder, old);
    assert.equal(git(remote, 'diff', tip, ledgerTip(remote), '--', card.file, 'receipts/' + id), '');
  }
});

test('handover preserves an active claim, exact verification and prior legitimate acceptance without granting its claim to the recipient', () => {
  const p = atAcceptance(), before = show(p.project), beforeStatus = status(p.project);
  task(p.project, ['accept', 'DH-1', '--channel', 'original owner accepts'], { as: old });
  const accepted = show(p.project);
  passed(handover(p.project));
  const after = show(p.project);
  assert.equal(after.version, before.version);
  assert.equal(after.derived.stage, 'DONE');
  assert.deepEqual(after.derived.claim, beforeStatus.claim);
  assert.equal(after.derived.batchBaseline, beforeStatus.batchBaseline);
  assert.equal(after.derived.reviewedHead, beforeStatus.reviewedHead);
  assert.deepEqual(after.derived.gates, accepted.derived.gates);
  assert.match(task(p.project, ['claim', 'DH-1'], { as: next, fail: true }), /claimed by claude:coord/);
});

test('prior unauthorized approval, acceptance and claim do not gain authority retroactively', () => {
  {
    const p = readyAgents(), before = show(p.project);
    insert(p, 'earlier-po', { type: 'po-decision', outcome: 'approve', taskVersion: before.version, channel: 'unauthorized earlier approval' });
    assert.equal(status(p.project).stage, 'REFINING');
    passed(handover(p.project));
    assert.equal(status(p.project).stage, 'REFINING');
    task(p.project, ['ready', 'DH-1', '--channel', 'new decision after appointment'], { as: next });
    assert.equal(status(p.project).stage, 'READY');
    assert.match(task(p.project, ['ready', 'DH-1', '--channel', 'former PO'], { as: old, fail: true }), /may not decide/);
  }
  {
    const p = readyAgents(), before = show(p.project);
    insert(p, 'earlier-claim', { type: 'claim', taskVersion: before.version, branch: 'hb/task/DH-1', baseline: git(p.project, 'rev-parse', 'HEAD') });
    passed(handover(p.project));
    const s = status(p.project);
    assert.equal(s.stage, 'READY');
    assert.ok(s.gates.find((g) => g.into === 'IMPLEMENTING').reasons.some((r) => r.includes('does not match implementer')));
  }
  {
    const p = atAcceptance(), before = show(p.project);
    const verify = history(p.project).history.filter((r) => r.type === 'verify').at(-1).receipt;
    insert(p, 'earlier-accept', { type: 'owner-decision', outcome: 'accept', taskVersion: before.version, verify, channel: 'unauthorized earlier acceptance' });
    passed(handover(p.project));
    assert.equal(status(p.project).stage, 'ACCEPTANCE');
    task(p.project, ['accept', 'DH-1', '--expect-version', before.version, '--expect-verify', verify, '--channel', 'accepted current exact result'], { as: next });
    assert.equal(status(p.project).stage, 'DONE');
  }
});

test('malformed or mismatched evidence, another recipient and an unauthorized batch member write nothing', () => {
  const p = readyAgents();
  const tip = () => git(p.remote, 'rev-parse', 'refs/heads/hb/backlog');
  const before = tip();
  for (const changes of [
    { words: '' }, { source: '' }, { owner: old }, { delegate: 'codex:*' }, { delegate: 'human:robert' },
    { roles: [] }, { roles: ['po', 'admin'] }, { roles: ['po', 'po'] }, { tasks: [] }, { tasks: ['DH-2'] },
  ]) {
    assert.notEqual(handover(p.project, ['DH-1'], changes).status, 0, JSON.stringify(changes));
    assert.equal(tip(), before);
  }
  assert.notEqual(handover(p.project, ['DH-1'], {}, { as: 'codex:other' }).status, 0);
  assert.notEqual(handover(p.project, ['DH-1'], {}, { as: 'human:robert' }).status, 0);
  assert.notEqual(handover(p.project, ['DH-1', 'DH-2']).status, 0);
  assert.equal(tip(), before, 'a later unauthorized member leaves the whole batch unwritten');
  // The named human owner cannot be replaced by somebody else's claimed words.
  const q = fixtures.ready();
  const prior = git(q.remote, 'rev-parse', 'refs/heads/hb/backlog');
  assert.notEqual(handover(q.project, ['DH-1'], { owner: 'human:other' }).status, 0);
  assert.equal(git(q.remote, 'rev-parse', 'refs/heads/hb/backlog'), prior);
});

test('open confirmation refuses changed authorization, selectors or reviewed state without a write', () => {
  const { project: p, remote } = readyAgents(), args = openArgs();
  const stale = (args) => {
    const tip = ledgerTip(remote);
    assert.match(task(p, ['--as', next, ...args], { fail: true }), /--dry-run/);
    assert.equal(ledgerTip(remote), tip);
  };
  const { token } = preview(p, args);
  const malformed = openArgs();
  fs.writeFileSync(malformed.at(-1), 'Private decision text');
  const error = task(p, [...malformed, '--dry-run'], { as: next, fail: true });
  assert.match(error, /authorization.*JSON/);
  assert.doesNotMatch(error, /Private/);
  stale(args);
  stale([...args, '--confirm']);
  stale([...args, '--confirm', 'f'.repeat(64)]);
  for (const change of [{ roles: ['po'] }, { source: 'other' }, { words: 'Other decision' }, { owner: 'human:other' }])
    stale([...openArgs(change), '--confirm', token]);
  const tip = ledgerTip(remote);
  for (const invalid of [[...args, '--confirm', token, '--dry-run'], [...args, 'DH-1', '--dry-run'], [...args, '*', '--dry-run'],
    ...[['*'], ['DH-1'], ['open', 'DH-1']].map((tasks) => [...openArgs({ tasks }), '--dry-run']),
    ...['*', 'DH-1'].flatMap((id) => [['handover', id, ...args.slice(2), '--dry-run'],
      ['handover', id, ...openArgs({ tasks: [id] }).slice(2), '--confirm', token]])])
    assert.notEqual(run(p, invalid, { as: next }).status, 0);
  assert.equal(ledgerTip(remote), tip);
  for (const change of [
    () => task(p, ['new', 'Later idea'], { as: old }),
    () => close(p, 'DH-2'),
    () => task(p, ['pause', 'DH-1', '--reason', 'hold'], { as: old }),
    () => passed(handover(p, ['DH-1'], { roles: ['po'] })),
    () => {
      refine(p, 'DH-3', old);
      task(p, ['record', 'DH-3', 'grill', '--file', writeJsonFile(tmp(), 'grill.json', { findings: [] })], { as: 'codex:reviewer' });
    },
    () => task(p, ['ready', 'DH-3', '--channel', 'approved'], { as: 'human:robert' }),
  ]) {
    const prior = preview(p, args);
    change();
    stale([...args, '--confirm', prior.token]);
  }
});

test('a different active claimant alone invalidates confirmation, as does a new delegate', () => {
  const { project: p, remote } = fixtures.claimed(), args = openArgs();
  for (const change of [
    () => {
      task(p, ['release', 'DH-1', '--reason', 'restart'], { as: old });
      task(p, ['ready', 'DH-1', '--channel', 'readmit'], { as: 'human:robert' });
      task(p, ['claim', 'DH-1'], { as: 'codex:w2' });
    },
    () => task(p, ['delegate', 'DH-1', '--role', 'po', '--delegate', 'codex:other', '--channel', 'chat'], { as: 'human:robert' }),
  ]) {
    const prior = preview(p, args);
    change();
    const tip = ledgerTip(remote);
    const current = preview(p, args);
    assert.deepEqual(current.stages, prior.stages);
    assert.deepEqual(current.changes, prior.changes);
    const res = confirm(p, args, prior.token);
    assert.notEqual(res.status, 0);
    assert.match(res.stderr, /--dry-run/);
    assert.equal(ledgerTip(remote), tip);
  }
});

test('open confirmation rechecks the selection after losing the first push', () => {
  const p = readyAgents(), args = openArgs(), { token } = preview(p.project, args);
  const other = clone(p.root, p.remote, 'contender');
  const raw = show(p.project, 'DH-2').raw.replaceAll('DH-2', 'DH-3');
  let competing;
  const result = withFirstPush((spec) => {
    importCommits(p.remote, 'refs/heads/hb/backlog', [{ files: { 'tasks/dh-3 - Concurrent.md': raw } }]);
    const rejection = lostLock(other, spec);
    competing = rejection.moved;
    return rejection;
  }, () => confirm(p.project, args, token));
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /--dry-run/);
  assert.equal(ledgerTip(p.remote), competing);
  for (const id of ['DH-1', 'DH-2', 'DH-3']) assert.equal(show(p.project, id).roles.po.holder, old);
});

test('wildcard expands once and CAS retry never grants authority to a task created during contention', () => {
  const p = readyAgents(), before = show(p.project);
  const other = clone(p.root, p.remote, 'contender');
  const raw = show(p.project, 'DH-2').raw.replaceAll('DH-2', 'DH-3');
  const result = withFirstPush((spec) => {
    importCommits(p.remote, 'refs/heads/hb/backlog', [{ files: { 'tasks/dh-3 - Concurrent.md': raw } }]);
    return lostLock(other, spec);
  }, () => passed(handover(p.project, ['*'], { tasks: ['*'], words: 'Appoint codex:new to these roles for all current tasks.' })));
  assert.equal(result.selection.ledger, before.ledger);
  assert.deepEqual(result.selection.tasks, ['DH-1', 'DH-2']);
  for (const id of result.selection.tasks) {
    const rows = history(p.project, id).history.filter((r) => r.type === 'handover');
    assert.equal(rows.length, 1);
    const receipt = JSON.parse(git(p.remote, 'show', result.ledger + ':' + rows[0].receipt));
    assert.equal(receipt.task, id);
    assert.equal(receipt.scope, id);
    assert.deepEqual(receipt.selection, { ...result.selection, tasks: [id] });
  }
  // The frozen list is stored once and every receipt names it (DH-2140).
  assert.deepEqual(JSON.parse(git(p.remote, 'show', `${result.ledger}:handover-selections/${result.selection.list}.json`)).tasks, result.selection.tasks);
  assert.equal(show(p.project, 'DH-3').roles.po.holder, old);
  assert.equal(history(p.project, '*').history.some((r) => r.type === 'handover'), false);
  const retried = passed(handover(p.project, ['*'], { tasks: ['*'], words: 'Appoint codex:new to these roles for all current tasks.' }));
  assert.equal(retried.unchanged, true);
  assert.equal(retried.ledger, result.ledger);
  assert.deepEqual(retried.selection, result.selection);
  assert.equal(show(p.project, 'DH-3').roles.po.holder, old);
});

test('omitted roles, pauses, permissions and independent review remain binding', () => {
  const subset = readyAgents().project, args = openArgs({ roles: ['owner'] });
  const prior = show(subset).roles;
  passed(confirm(subset, args, preview(subset, args).token));
  const current = show(subset).roles;
  assert.equal(current.owner.holder, next);
  for (const role of ['po', 'coordinator', 'implementer']) assert.deepEqual(current[role], prior[role]);
  const p = readyAgents();
  passed(handover(p.project, ['DH-1'], { roles: ['owner'] }));
  assert.match(task(p.project, ['ready', 'DH-1', '--channel', 'not PO'], { as: next, fail: true }), /may not decide/);
  assert.match(task(p.project, ['claim', 'DH-1'], { as: next, fail: true }), /does not match implementer/);
  const q = readyAgents(), before = show(q.project);
  task(q.project, ['pause', 'DH-1', '--reason', 'owner hold'], { as: old });
  passed(handover(q.project));
  assert.equal(status(q.project).condition, 'PAUSED');
  assert.equal(show(q.project).meta.permissions, before.meta.permissions);
  assert.match(task(q.project, ['claim', 'DH-1'], { as: next, fail: true }), /paused/);
  assert.match(task(q.project, ['resume', 'DH-1', '--channel', 'not a human'], { as: next, fail: true }), /may not resume/);
  const r = readyAgents();
  passed(handover(r.project));
  task(r.project, ['claim', 'DH-1'], { as: next });
  advance(r.project, 'DH-1', 'REVIEW');
  const s = status(r.project), head = git(r.project, 'rev-parse', 'origin/hb/task/DH-1');
  task(r.project, ['record', 'DH-1', 'review', '--file', writeJsonFile(tmp(), 'self-review.json', { base: s.batchBaseline, head, findings: [] })], { as: next });
  assert.equal(status(r.project).stage, 'REVIEW');
  assert.ok(status(r.project).gates.find((g) => g.into === 'VERIFY').reasons.some((x) => /independent|implementer|no review/.test(x)));
});

test('foreground delivery reads actual effective roles and offers the same bound acceptance that the task command permits', async () => {
  // A PO-only appointment must admit delivery while owner acceptance remains with the earlier owner.
  const q = readyAgents();
  passed(handover(q.project, ['DH-1'], { roles: ['po', 'implementer'] }));
  task(q.project, ['claim', 'DH-1'], { as: next });
  advance(q.project, 'DH-1', 'REVIEW');
  const s = status(q.project), head = git(q.project, 'rev-parse', 'origin/hb/task/DH-1');
  task(q.project, ['record', 'DH-1', 'review', '--file', writeJsonFile(tmp(), 'review.json', { base: s.batchBaseline, head, findings: [] })], { as: 'codex:reviewer' });
  // Integration fixture uses the real ledger verify route, without launching a model.
  advance(q.project, 'DH-1', 'ACCEPTANCE');
  assert.throws(() => launchIntegrate(q.project, { task: 'DH-1', actor: next, preflight: true, listRuns: () => ({ runs: [] }) }), (error) => error.code === 'wrong-stage');
  const deps = {
    task: (_project, args) => task(q.project, args),
    readJournals: () => [], runs: () => ({ runs: [], total: 0 }), deliveryRuns: () => [],
    launch: () => assert.fail('an acceptance-ready task launches nothing'),
  };
  const first = await deliver(q.project, 'DH-1', next, deps);
  assert.equal(first.outcome, 'acceptance-required', first.reason);
  assert.equal(first.packet.authority.canDecide, false);
  assert.equal(first.packet.command, null);
  passed(handover(q.project, ['DH-1'], { roles: ['owner'], words: 'Now appoint codex:new as acceptance owner for DH-1.', source: 'owner chat 2026-11-15 message 43' }));
  const result = await deliver(q.project, 'DH-1', next, deps);
  assert.equal(result.outcome, 'acceptance-required', result.reason);
  assert.equal(result.packet.authority.canDecide, true);
  assert.equal(result.packet.authority.owner, next);
  assert.match(result.packet.authority.delegate, /handover/);
  const packet = result.packet;
  task(q.project, ['accept', 'DH-1', '--expect-version', packet.task.version, '--expect-verify', packet.verify.receipt, '--expect-integrated', packet.integration.integrated, '--channel', 'accepted exact packet'], { as: next });
  assert.equal(status(q.project).stage, 'DONE');
  const accepted = show(q.project);
  assert.equal(accepted.sections.acceptance.every((c) => c.checked), true);
  assert.equal(accepted.sections.dod.every((c) => c.checked), true);
  assert.match(accepted.sections.summary, /accepted by: codex:new .*handover/);
  assert.ok(accepted.sections.summary.includes(result.packet.authority.delegate));
});

test('a task-bound named owner may accept its direct record, while a per-task owner delegate still may not', () => {
  for (const appointed of [true, false]) {
    const p = fixtures.tasks(1);
    if (appointed) passed(handover(p.project, ['DH-1'], { roles: ['po', 'owner'] }));
    else {
      for (const role of ['po', 'owner']) task(p.project, ['delegate', 'DH-1', '--role', role, '--delegate', next, '--channel', 'specific task delegation'], { as: 'human:robert' });
    }
    const base = git(p.project, 'rev-parse', 'HEAD');
    fs.writeFileSync(path.join(p.project, 'app.txt'), 'independently reviewed change\\n');
    git(p.project, 'add', 'app.txt');
    git(p.project, 'commit', '-qm', 'direct work');
    git(p.project, 'push', '-q', 'origin', 'main');
    const head = git(p.project, 'rev-parse', 'HEAD');
    task(p.project, ['record', 'DH-1', 'review', '--file', writeJsonFile(tmp(), 'review.json', { base, head, findings: [] })], { as: 'codex:reviewer' });
    const checks = writeJsonFile(tmp(), 'checks.json', { commit: head, checks: [{ name: 'focused', command: 'node --test', exitCode: 0 }] });
    const result = runSync(['direct', 'DH-1', '--range', base + '..' + head, '--implementer', 'codex:builder', '--checks', checks, '--channel', 'authorized direct delivery', '--as', next],
      { project: p.project, cwd: p.project, env: { ...process.env, HB_ACTOR: '', HB_SESSION: '' }, live: [] });
    assert.equal(result.status, 0, result.stderr);
    if (appointed) {
      task(p.project, ['accept', 'DH-1', '--channel', 'named owner accepts reviewed direct result'], { as: next });
      assert.equal(status(p.project).stage, 'DONE');
    } else assert.match(task(p.project, ['accept', 'DH-1', '--channel', 'task delegate'], { as: next, fail: true }), /may not also accept/);
  }
});

test('prospective handover retires previous global delegates but preserves their earlier legitimate approval', () => {
  const p = fixtures.ready(), previous = 'codex:previous';
  for (const role of ['po', 'owner']) task(p.project, ['delegate', '*', '--role', role, '--delegate', previous, '--channel', 'earlier valid delegation'], { as: 'human:robert' });
  task(p.project, ['appoint-coordinator', 'DH-1', '--delegate', previous, '--channel', 'earlier coordinator appointment'], { as: previous });
  task(p.project, ['ready', 'DH-1', '--channel', 'earlier legitimate approval'], { as: previous });
  passed(handover(p.project));
  assert.equal(status(p.project).stage, 'READY');
  const now = show(p.project);
  for (const role of allRoles) assert.deepEqual(now.roles[role].actors, [next]);
  assert.match(task(p.project, ['ready', 'DH-1', '--channel', 'former PO delegate'], { as: previous, fail: true }), /may not decide/);
  assert.match(task(p.project, ['goal-fit', 'DH-1', 'yes', 'former coordinator'], { as: previous, fail: true }), /may not assess/);
});

test('generic record cannot replay an old wildcard statement onto a task absent from the frozen revision', () => {
  const p = readyAgents();
  const result = passed(handover(p.project, ['*'], { tasks: ['*'] }));
  const file = history(p.project).history.find((r) => r.type === 'handover').receipt;
  const proof = JSON.parse(git(p.remote, 'show', result.ledger + ':' + file));
  task(p.project, ['new', 'Later task'], { as: old });
  refine(p.project, 'DH-3', 'human:robert', Object.fromEntries(allRoles.map((role) => [role, old])));
  const before = show(p.project, 'DH-3').ledger;
  const replay = { ...proof, task: 'DH-3', scope: 'DH-3', selection: { ...proof.selection, tasks: ['DH-3'] } };
  const receiptFile = writeJsonFile(tmp(), 'replayed-handover.json', replay);
  const denied = run(p.project, ['record', 'DH-3', 'handover', '--file', receiptFile], { as: next });
  assert.notEqual(denied.status, 0);
  assert.match(denied.stderr, /handover has its own command/);
  assert.equal(show(p.project, 'DH-3').ledger, before);
  // Reading a ledger containing an invalid old-source replay must also fail closed.
  importCommits(p.remote, 'refs/heads/hb/backlog', [{ files: { 'receipts/DH-3/replayed-handover.json': JSON.stringify(replay) } }]);
  const after = show(p.project, 'DH-3');
  assert.equal(after.roles.po.holder, old);
  assert.ok(after.derived.ignored.some((r) => /selection|snapshot/.test(r.reason)));
});

test('later delegations by the former human holder cannot legalize earlier unauthorized PO or owner decisions', () => {
  const p = fixtures.ready(), initial = show(p.project);
  insert(p, 'old-unauthorized-po', { type: 'po-decision', outcome: 'approve', taskVersion: initial.version, channel: 'earlier unauthorized PO' });
  passed(handover(p.project));
  assert.equal(status(p.project).stage, 'REFINING');
  task(p.project, ['delegate', '*', '--role', 'po', '--delegate', next, '--channel', 'future delegation'], { as: 'human:robert' });
  assert.equal(status(p.project).stage, 'REFINING', 'a later delegation cannot repair the old unauthorized approval');

  const q = fixtures.at('ACCEPTANCE'), current = show(q.project);
  const verify = history(q.project).history.filter((r) => r.type === 'verify').at(-1).receipt;
  insert(q, 'old-unauthorized-owner', { type: 'owner-decision', outcome: 'accept', taskVersion: current.version, verify, channel: 'earlier unauthorized owner' });
  passed(handover(q.project));
  assert.equal(status(q.project).stage, 'ACCEPTANCE');
  task(q.project, ['delegate', '*', '--role', 'owner', '--delegate', next, '--channel', 'future owner delegation'], { as: 'human:robert' });
  assert.equal(status(q.project).stage, 'ACCEPTANCE', 'a later delegation cannot repair the old unauthorized acceptance');
});

test('the owner authority pointer names its own delegation, not a later PO delegation to the same actor', () => {
  const p = fixtures.at('ACCEPTANCE');
  task(p.project, ['delegate', '*', '--role', 'owner', '--delegate', next, '--channel', 'owner delegation'], { as: 'human:robert' });
  const ownerProof = history(p.project, '*').history.filter((r) => r.type === 'delegation').at(-1).receipt;
  task(p.project, ['delegate', '*', '--role', 'po', '--delegate', next, '--channel', 'PO delegation'], { as: 'human:robert' });
  const poProof = history(p.project, '*').history.filter((r) => r.type === 'delegation').at(-1).receipt;
  assert.notEqual(poProof, ownerProof);
  assert.equal(show(p.project).roles.owner.via[next], ownerProof);
  assert.equal(show(p.project).roles.po.via[next], poProof);
});

test('open replay needs the original complete evidence and older readers skip both new types', () => {
  const { project: p, remote } = readyAgents(), args = openArgs();
  const { token } = preview(p, args);
  const first = passed(confirm(p, args, token));
  const proof = show(p).roles.po.via[next];
  const receipt = JSON.parse(git(remote, 'show', first.ledger + ':' + proof));
  assert.match(task(p, ['record', 'DH-1', 'handover-open', '--file', writeJsonFile(tmp(), 'proof.json', receipt)], { as: next, fail: true }), /handover-open has its own command/);
  assert.equal(ledgerTip(remote), first.ledger);
  task(p, ['new', 'Unrelated later task'], { as: old });
  const tip = ledgerTip(remote);
  const replay = passed(confirm(p, args, token));
  assert.equal(replay.unchanged, true);
  assert.deepEqual(replay.selection, first.selection);
  assert.notEqual(show(p, 'DH-3').roles.po.holder, next);
  for (const res of [confirm(p, args, '0'.repeat(64)), confirm(p, openArgs({ roles: ['po'] }), token)]) {
    assert.notEqual(res.status, 0);
    assert.match(res.stderr, /--dry-run/);
  }
  assert.equal(ledgerTip(remote), tip);
  task(p, ['set', 'keepQuotes', 'false', '--channel', 'privacy'], { as: 'human:robert' });
  const summary = openArgs({ words: undefined, summary: 'Appoint the new agent.', roles: ['owner'] });
  passed(confirm(p, summary, preview(p, summary).token));
  const root = path.resolve(import.meta.dirname, '..'), dir = tmp();
  extractGitTree(root, historicalRevision(root, beforeOpenHandover), 'components/backlog', dir);
  const call = (...args) => {
    const res = spawnSync(process.execPath, [path.join(dir, 'components/backlog/task.mjs'), ...args, '--json'],
      { cwd: p, encoding: 'utf8', env: { ...process.env, HB_ACTOR: '', HB_SESSION: '', HB_PROJECT: p }, windowsHide: true });
    assert.equal(res.status, 0, res.stderr + res.stdout);
    return JSON.parse(res.stdout);
  };
  const verify = call('verify');
  assert.deepEqual(verify.problems, []);
  for (const type of ['handover-open', 'handover-open-summary'])
    assert.ok(verify.warnings.some((w) => w.includes('receipt type ' + type + ' ') && w.includes('not counted')), verify.warnings.join('\n'));
  const earlier = call('show', 'DH-1');
  for (const role of allRoles) assert.equal(earlier.roles[role].holder, old);
  importCommits(remote, 'refs/heads/hb/backlog', [{ files: { [proof]: null } }]);
  const damaged = ledgerTip(remote);
  assert.match(task(p, [...args, '--confirm', token], { as: next, fail: true }), /missing.*DH-1/);
  assert.equal(ledgerTip(remote), damaged);
});

test('wildcard grant identity survives set reordering and rejects a changed request reusing the same owner statement', () => {
  const p = readyAgents();
  const auth = { tasks: ['*'] };
  const first = passed(handover(p.project, ['*'], auth));
  task(p.project, ['new', 'Later task'], { as: old });
  refine(p.project, 'DH-3', 'human:robert', Object.fromEntries(allRoles.map((role) => [role, old])));
  const before = show(p.project, 'DH-3').ledger;
  const reordered = passed(handover(p.project, ['*'], { ...auth, roles: [...allRoles].reverse() }));
  assert.equal(reordered.unchanged, true);
  assert.deepEqual(reordered.selection, first.selection);
  assert.equal(show(p.project, 'DH-3').ledger, before);
  assert.equal(show(p.project, 'DH-3').roles.po.holder, old);
  assert.notEqual(handover(p.project, ['*'], { ...auth, note: 'ignored noise' }).status, 0);
  assert.notEqual(handover(p.project, ['DH-3'], { ...auth, roles: ['po'] }).status, 0);
  assert.equal(show(p.project, 'DH-3').ledger, before);
});

test('lane landing and give-up use effective PO authority and refuse the retired holders', () => {
  const p = laneFixtureCopy();
  prepared(p);
  // The original coordinator performs the authorized push before its authority is replaced.
  pushedWithoutRecord(p);
  passed(handover(p.project, ['DH-1', 'DH-2'], { tasks: ['DH-1', 'DH-2'], roles: ['po'] }));
  assert.match(message(() => laneDrop(p.project, { giveUp: 'DH-1', actor: 'human:robert' })), /not the coordinator.*PO \(codex:new\)/);
  const given = laneDrop(p.project, { giveUp: 'DH-1', actor: next });
  assert.equal(given.ok, true);
  const q = laneFixtureCopy();
  prepared(q);
  passed(handover(q.project, ['DH-1', 'DH-2'], { tasks: ['DH-1', 'DH-2'], roles: ['po', 'coordinator'] }));
  assert.match(message(() => laneLand(q.project, { actor: old })), /not the coordinator.*PO \(codex:new\)/);
  // Passing role admission still does not confer target permission.
  assert.match(message(() => laneLand(q.project, { actor: next })), /integration\.allow does not name/);
});

test('legacy delegation granted before handover preserves the earlier approval and acceptance it already authorized', () => {
  const p = fixtures.ready(), initial = show(p.project), legacy = 'codex:legacy';
  insert(p, 'legacy-po-decision', { type: 'po-decision', actor: actor(legacy), outcome: 'approve', taskVersion: initial.version, channel: 'earlier decision' });
  task(p.project, ['delegate', '*', '--role', 'po', '--delegate', legacy, '--channel', 'legacy grant before handover'], { as: 'human:robert' });
  assert.equal(status(p.project).stage, 'READY', 'preserve existing non-handover delegation semantics');
  passed(handover(p.project));
  assert.equal(status(p.project).stage, 'READY', 'handover retains the already valid approval');
  assert.equal(show(p.project).roles.po.holder, next);

  const q = fixtures.at('ACCEPTANCE'), current = show(q.project);
  const verify = history(q.project).history.filter((r) => r.type === 'verify').at(-1).receipt;
  insert(q, 'legacy-owner-decision', { type: 'owner-decision', actor: actor(legacy), outcome: 'accept', taskVersion: current.version, verify, channel: 'earlier acceptance' });
  task(q.project, ['delegate', '*', '--role', 'owner', '--delegate', legacy, '--channel', 'legacy owner grant before handover'], { as: 'human:robert' });
  assert.equal(status(q.project).stage, 'DONE');
  const accepted = show(q.project).sections.summary;
  passed(handover(q.project));
  assert.equal(status(q.project).stage, 'DONE', 'handover retains the already valid acceptance');
  assert.equal(show(q.project).sections.summary, accepted);
});

test('retry refuses a partially missing batch instead of claiming every frozen member was appointed', () => {
  const p = readyAgents();
  const auth = { tasks: ['*'] };
  const first = passed(handover(p.project, ['*'], auth));
  const secondReceipt = history(p.project, 'DH-2').history.find((r) => r.type === 'handover').receipt;
  importCommits(p.remote, 'refs/heads/hb/backlog', [{ files: { [secondReceipt]: null } }]);
  const before = show(p.project, 'DH-2').ledger;
  assert.equal(show(p.project).roles.owner.holder, next);
  assert.equal(show(p.project, 'DH-2').roles.owner.holder, old);
  const retried = handover(p.project, ['*'], auth);
  assert.notEqual(retried.status, 0);
  assert.match(retried.stderr, /DH-2.*missing|missing.*DH-2/);
  assert.equal(show(p.project).ledger, before, 'retry writes and repairs nothing');
  assert.equal(show(p.project, 'DH-2').roles.owner.holder, old);
  assert.equal(history(p.project, 'DH-2').history.some((r) => r.type === 'handover'), false);
  assert.deepEqual(first.selection.tasks, ['DH-1', 'DH-2']);
});

test('owner-only handover preserves an established coordinator until the coordinator role is explicitly handed over', () => {
  const p = fixtures.ready(), appointed = 'codex:previous';
  task(p.project, ['delegate', '*', '--role', 'owner', '--delegate', appointed, '--channel', 'earlier owner delegation'], { as: 'human:robert' });
  task(p.project, ['appoint-coordinator', 'DH-1', '--delegate', appointed, '--channel', 'earlier explicit coordinator appointment'], { as: appointed });
  const before = show(p.project).roles.coordinator;
  assert.ok(before.actors.includes(appointed));
  task(p.project, ['goal-fit', 'DH-1', 'yes', 'continue existing work'], { as: appointed });

  passed(handover(p.project, ['DH-1'], { roles: ['owner'], words: 'Appoint codex:new as owner for DH-1.' }));
  assert.deepEqual(show(p.project).roles.coordinator, before, 'an unselected coordinator role keeps its holder and appointment evidence');
  task(p.project, ['goal-fit', 'DH-1', 'yes', 'continue existing coordination'], { as: appointed });

  const copy = snapshot('established coordinator before handover', () => p);
  const args = openArgs({ roles: ['coordinator'], delegate: before.holder });
  const report = task(copy.project, [...args, '--dry-run', '--json'], { as: before.holder });
  assert.equal(report.changes.coordinator, 0);
  assert.deepEqual(report.tasks[0].roles.coordinator, { holder: before.holder, source: 'field', proposed: before.holder, lost: [appointed] });
  const text = task(copy.project, [...args, '--dry-run'], { as: before.holder });
  for (const part of ['coordinator 0', 'DH-1', before.holder, appointed + ' loses coordinator']) assert.ok(text.includes(part), text);
  task(copy.project, [...args, '--confirm', report.token], { as: before.holder });
  assert.deepEqual(show(copy.project).roles.coordinator.actors, [before.holder]);

  passed(handover(p.project, ['DH-1'], { roles: ['coordinator'], words: 'Appoint codex:new as coordinator for DH-1.', source: 'owner chat 2026-11-15 message 43' }));
  assert.equal(show(p.project).roles.coordinator.actors.includes(appointed), false);
  assert.notEqual(run(p.project, ['goal-fit', 'DH-1', 'yes', 'retired coordinator'], { as: appointed }).status, 0);
  task(p.project, ['goal-fit', 'DH-1', 'yes', 'new coordinator'], { as: next });
});

test('delegate feedback evaluates the recorded grant against the complete current authority', () => {
  const p = fixtures.ready(), delegatedActor = 'codex:later';
  passed(handover(p.project, ['DH-1'], { roles: ['po'] }));
  for (const delegate of [delegatedActor, next]) {
    // A retired holder grants nothing, even to someone who already holds the role, so it is refused and writes nothing (DH-2200).
    const before = git(p.project, 'rev-parse', 'origin/hb/backlog');
    const refused = task(p.project, ['delegate', 'DH-1', '--role', 'po', '--delegate', delegate, '--channel', 'former holder grant', '--json'], { as: 'human:robert', fail: true });
    assert.match(refused, /would count on no task: human:robert does not hold the po role of DH-1/);
    assert.equal(git(p.project, 'rev-parse', 'origin/hb/backlog'), before);
  }
  assert.equal(show(p.project).roles.po.actors.includes(delegatedActor), false);
  assert.equal(show(p.project).roles.po.holder, next);
  const unaffected = task(p.project, ['delegate', 'DH-1', '--role', 'owner', '--delegate', delegatedActor, '--channel', 'current owner grant', '--json'], { as: 'human:robert' });
  assert.equal(unaffected.effective, true);
  assert.deepEqual(unaffected.tasks, ['DH-1']);
  assert.ok(show(p.project).roles.owner.actors.includes(delegatedActor));
});

for (const paused of [false, true]) test('handover preserves ' + (paused ? 'an already paused' : 'a fresh') + ' IDEA without refining or approving it', () => {
  const p = fixtures.tasks(0);
  task(p.project, ['new', 'Unrefined idea', '--po', 'human:robert', '--owner', 'human:robert', '--coordinator', old, '--implementer', old], { as: 'human:robert' });
  if (paused) {
    // Existing metadata pauses are readable independently of checkpoint receipts; keep their original stage.
    const file = fs.readdirSync(path.join(p.project, 'backlog/tasks')).find((name) => name.startsWith('dh-1 - '));
    importCommits(p.remote, 'refs/heads/hb/backlog', [{ files: { ['tasks/' + file]: show(p.project).raw.replace('status: IDEA', 'status: IDEA\ncondition: PAUSED') } }]);
  }
  const before = show(p.project), receipts = history(p.project).history;
  assert.equal(before.derived.stage, 'IDEA');
  assert.equal(before.meta.status, 'IDEA');
  assert.equal(before.derived.condition, paused ? 'PAUSED' : null);
  if (paused) {
    const raw = run(p.project, [...openArgs(), '--dry-run', '--json'], { as: next, cli: true });
    assert.doesNotMatch(raw.stdout + raw.stderr, /Private decision|owner chat/);
    const report = passed(raw);
    assert.deepEqual(report.stages, { IDEA: 1 });
    assert.equal(report.tasks[0].paused, true);
    assert.equal(report.tasks[0].id, 'DH-1');
  }
  const file = writeJsonFile(tmp(), 'idea-handover.json', authorization());
  const preview = passed(run(p.project, ['handover', 'DH-1', '--authorization', file, '--dry-run', '--json'], { as: next }));
  assert.equal(show(p.project).ledger, before.ledger, 'preview writes nothing');
  passed(handover(p.project));
  const after = show(p.project);
  assert.equal(after.derived.stage, 'IDEA', 'administrative handover starts no refinement');
  assert.equal(status(p.project).stage, 'IDEA');
  assert.deepEqual(preview.stages, []);
  assert.equal(preview.files.some((entry) => entry.path.startsWith('tasks/')), false);
  assert.equal(after.derived.condition, before.derived.condition);
  assert.equal(after.meta.status, before.meta.status);
  assert.deepEqual(after.meta, before.meta);
  assert.equal(after.version, before.version);
  assert.equal(after.raw, before.raw);
  assert.deepEqual(after.sections, before.sections, 'scope, criteria and approval view remain unchanged');
  assert.deepEqual(history(p.project).history.filter((r) => r.type !== 'handover'), receipts);
  for (const role of allRoles) assert.equal(after.roles[role].holder, next);
});

// DH-2647: the text of show, split at its stage line; the lines after it start with the line under the stage.
const text = (p, id = 'DH-1') => task(p, ['show', id]);
const underStage = (p, id = 'DH-1') => { const lines = text(p, id).split('\n'); return lines[lines.findIndex((l) => l.startsWith(`${id} `)) + 1]; };
const lastHandover = (p, id = 'DH-1') => history(p, id).history.filter((r) => r.type === 'handover').at(-1).receipt;
const COUNTS = '; for these roles the handover counts, not the fields above';

test('the text of show names who holds the roles a handover moved, and a task nobody handed over reads as before', () => {
  const p = readyAgents().project, before = text(p), other = text(p, 'DH-2');
  assert.match(underStage(p), /^ {2}ok {3}READY/, 'the gates follow the stage while no role has moved');
  passed(handover(p));
  const line = `roles now: codex:new is po, owner, coordinator, implementer by ${lastHandover(p)}${COUNTS}`;
  assert.equal(underStage(p), line);
  assert.equal(text(p).replace(`${line}\n`, ''), before, 'the line is the only change');
  assert.equal(text(p, 'DH-2'), other);
});

test('the text of show names each holder of separate handovers and only the roles that moved', () => {
  const p = readyAgents().project, third = 'codex:third', before = text(p);
  passed(handover(p, ['DH-1'], { roles: ['po', 'coordinator'], words: 'Appoint codex:new as PO and coordinator of DH-1.' }));
  const first = lastHandover(p);
  passed(handover(p, ['DH-1'], { delegate: third, roles: ['owner'], words: 'Appoint codex:third as owner of DH-1.' }, { as: third }));
  assert.equal(underStage(p), `roles now: codex:new is po, coordinator by ${first}; codex:third is owner by ${lastHandover(p)}${COUNTS}`);
  const args = openArgs(), report = preview(p, args), { roles } = show(p);
  const output = task(p, [...args, '--dry-run'], { as: next });
  assert.deepEqual(report.changes, { po: 1, coordinator: 1, owner: 2, implementer: 2 });
  for (const role of allRoles) {
    const { holder, via } = roles[role], source = via[holder] ?? 'field';
    const row = report.tasks[0].roles[role];
    assert.deepEqual([row.holder, row.source, row.proposed], [holder, source, next]);
    assert.ok(output.includes(`${role} ${holder} (${source}) -> ${next}`), output);
  }
  passed(handover(p, ['DH-1'], { delegate: old, roles: ['po', 'owner', 'coordinator'], words: 'Give the three roles of DH-1 back to claude:coord.' }, { as: old }));
  assert.equal(text(p), before);
});

test('the text of show prints nothing new for an empty owner field that the project default fills', () => {
  const p = fixtures.tasks(1).project;
  refine(p, 'DH-1', 'human:robert', { owner: "''" });
  task(p, ['role-default', 'owner=human:robert'], { as: 'human:robert' });
  const { meta, roles } = show(p);
  assert.deepEqual([meta.owner || '', roles.owner.holder], ['', 'human:robert']);
  const args = openArgs();
  assert.equal(preview(p, args).tasks[0].roles.owner.source, 'default');
  assert.match(task(p, [...args, '--dry-run'], { as: next }), /owner human:robert \(default\)/);
  task(p, ['appoint-coordinator', 'DH-1', '--delegate', old, '--channel', 'also appointed'], { as: 'human:robert' });
  assert.ok(show(p).roles.coordinator.via[old]);
  assert.equal(preview(p, args).tasks[0].roles.coordinator.source, 'field');
  assert.match(underStage(p), /^ {2}(ok {2}|todo) READY/);
});

test('after a handover the start screen names only the present holders', () => {
  const p = readyAgents().project;
  const defaults = (id) => task(p, ['role-default', ...allRoles.map((role) => `${role}=${id}`), '--channel', `chat: ${id} takes the roles of new tasks`], { as: 'human:robert' });
  const start = (as) => task(p, ['start', ...(as ? ['--as', as] : []), '--json']);
  const everyRole = (id) => Object.fromEntries(allRoles.map((role) => [role, [id]]));
  defaults(old);
  assert.deepEqual({ ...start().named }, everyRole(old));
  passed(handover(p, ['DH-1', 'DH-2'], { tasks: ['DH-1', 'DH-2'], words: 'Appoint codex:new to these roles for DH-1 and DH-2.' }));
  defaults(next);
  assert.deepEqual({ ...start().named }, everyRole(next));
  assert.doesNotMatch(task(p, ['start']), new RegExp(old));
  // An agent no role names reads the same holders; what else the answer holds for the former agent stays as it was.
  assert.deepEqual(start('claude:newcomer').unsettled, { coordinator: [next], po: [next], owner: [next] });
  assert.equal('unsettled' in start(old), false);
});

// A ledger read validates every handover receipt, each with the same large frozen selection, so the selection is checked
// once per distinct selection, not once per receipt (DH-1323). Receipts are separate parsed copies, as read from the ledger.
const bigIds = Array.from({ length: 1000 }, (_, i) => `DH-${i + 1}`);
const bigAuthorization = authorization({ tasks: bigIds });
const bigReceipt = (id, delegate = next) => JSON.parse(JSON.stringify({ type: 'handover', task: id, scope: id, at: '2026-11-15T00:00:00.000Z',
  role: 'appointee', harness: 'test', actor: actor(delegate), authorization: bigAuthorization,
  selection: { ledger: 'a'.repeat(40), tasks: bigIds, requested: bigIds }, request: handoverRequest(bigAuthorization, bigIds) }));

test('validating 300 handover receipts that share one 1,000-id selection takes under a second', () => {
  const receipts = bigIds.slice(0, 300).map((id) => bigReceipt(id));
  const start = performance.now();
  for (const r of receipts) assert.deepEqual(validateReceipt(r), []);
  const ms = performance.now() - start;
  assert.ok(ms < 1000, `took ${Math.round(ms)} ms`);
});

test('a remembered selection still refuses a handover recorded by another agent', () => {
  assert.deepEqual([bigReceipt('DH-1'), bigReceipt('DH-2', 'codex:other')].map(validateReceipt),
    [[], ['only the appointed agent records its own handover']]);
});

test('the handover request hash is unchanged, so receipts recorded before DH-1323 still match', () => {
  const old = (a, requested) => sha256(canonical({ statement: authorizationStatement(a), roles: [...a.roles].sort(), tasks: [...a.tasks].sort(), requested: [...new Set(requested)].sort() }));
  for (const [a, requested] of [[authorization(), ['DH-1']], [authorization({ tasks: ['*'], roles: ['po', 'implementer'] }), ['*']],
    [authorization({ tasks: ['DH-3', 'DH-1', 'DH-3'] }), ['DH-3', 'DH-1', 'DH-1']], [bigAuthorization, [...bigIds].reverse()]]) assert.equal(handoverRequest(a, requested), old(a, requested));
});
