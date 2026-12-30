import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { buildBatch } from '../src/verdict-recording.mjs';
import { removeFolder } from './remove-folder.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { buildModel, countedReceipts, deriveTask } from '../components/backlog/lib/state.mjs';
import { commitOnTaskBranch, dropLane, fixtures, git, laneCandidate, run, scratch, stageOf, task, tmp, writeJsonFile } from './backlog-helpers.mjs';

// Throwaway ledgers do not need git's automatic gc or maintenance, which starts a process per commit and fetch.
Object.assign(process.env, { GIT_CONFIG_COUNT: '4', GIT_CONFIG_KEY_0: 'gc.auto', GIT_CONFIG_VALUE_0: '0', GIT_CONFIG_KEY_1: 'maintenance.auto', GIT_CONFIG_VALUE_1: 'false', GIT_CONFIG_KEY_2: 'core.fsync', GIT_CONFIG_VALUE_2: 'none', GIT_CONFIG_KEY_3: 'core.looseCompression', GIT_CONFIG_VALUE_3: '0' });

const WINDOW = { HB_FETCH_WINDOW: '30' };
const read = (project, args, opts = {}) => task(project, args, { ...opts, env: { ...WINDOW, ...(opts.env ?? {}) } });
const status = (p) => read(p, ['status', 'DH-1', '--json']);

test('a later integration finding blocks ledger-only acceptance', () => {
  const { project } = fixtures.at('DONE');
  git(project, 'checkout', '-q', 'main');
  git(project, 'pull', '-q', 'origin', 'main');
  fs.writeFileSync(path.join(project, 'advance.txt'), 'advance\n');
  git(project, 'add', 'advance.txt');
  git(project, 'commit', '-qm', 'advance');
  git(project, 'push', '-q', 'origin', 'main');
  const head = git(project, 'rev-parse', 'HEAD');
  task(project, ['record', 'DH-1', 'recheck', '--file', writeJsonFile(tmp(), 'finding.json', { subject: 'code', head, findings: [{ id: 'I1', severity: 'blocker', text: 'broken' }] })], { as: 'claude:reviewer' });
  const history = read(project, ['history', '--task', 'DH-1', '--json']).history;
  const names = git(project, 'ls-tree', '-r', '--name-only', 'origin/hb/backlog').split('\n');
  const files = new Map(names.map((name) => [name, git(project, 'show', `origin/hb/backlog:${name}`)]));
  const recheck = history.filter((r) => r.type === 'recheck').at(-1).receipt;
  assert.equal(JSON.parse(files.get(recheck)).branch, false);
  const order = new Map(history.map((r, index) => [r.receipt, { index }]));
  const state = deriveTask(buildModel(files, order), 'DH-1', { repo: null, ledgerOnly: true });
  assert.notEqual(state.stage, 'DONE');
  assert.ok(state.open.code.some((f) => f.finding === 'I1'));
});


test('coverage of a finding invalidated by a scope change is dropped, not refused', () => {
  const { project } = fixtures.claimed();
  const t = tmp();
  const base = read(project, ['status', 'DH-1', '--json']).batchBaseline;
  const first = commitOnTaskBranch(project, 'DH-1');
  task(project, ['record', 'DH-1', 'review', '--file', writeJsonFile(t, 'review.json', { base, head: first, findings: [{ id: 'F1', severity: 'blocker', text: 'broken' }] })], { as: 'claude:reviewer' });
  const source = read(project, ['history', '--task', 'DH-1', '--json']).history.filter((r) => r.type === 'review').at(-1).receipt;
  task(project, ['scope-change', 'DH-1', '--reason', 'changed', '--channel', 'chat: yes'], { as: 'human:robert' });
  const repaired = commitOnTaskBranch(project, 'DH-1');
  const out = task(project, ['record', 'DH-1', 'recheck', '--file', writeJsonFile(t, 'stale.json', { subject: 'code', head: repaired, findings: [], coverage: [{ receipt: source, finding: 'F1', result: 'resolved' }] })], { as: 'claude:reviewer' });
  assert.doesNotMatch(String(out), /unknown code finding/);
  const recorded = read(project, ['history', '--task', 'DH-1', '--json']).history.filter((r) => r.type === 'recheck').at(-1);
  assert.ok(recorded, 'the recheck is recorded');
  // a receipt that never existed is still refused
  assert.throws(() => task(project, ['record', 'DH-1', 'recheck', '--file', writeJsonFile(t, 'bad.json', { subject: 'code', head: repaired, findings: [], coverage: [{ receipt: 'receipts/DH-1/nope.json', finding: 'F1', result: 'resolved' }] })], { as: 'claude:reviewer' }), /unknown code finding/);
  // An invalidated review is validated before its entry is dropped: a joined exact reference is dropped, another
  // receipt kind keeps the existing drop, and an invented finding refuses the whole batch with nothing written.
  const before = git(project, 'rev-parse', 'origin/hb/backlog');
  const decision = read(project, ['history', '--task', 'DH-1', '--json']).history.filter((r) => r.type === 'scope-change').at(-1).receipt;
  const entry = (node, coverage) => ({ type: 'recheck', task: 'DH-1', actor: { id: `archon:stale:${node}`, kind: 'agent', host: 'archon', session: 'stale', model: 'unknown' }, role: 'reviewer', run: 'stale', node, subject: 'code', head: repaired, findings: [], coverage });
  const exact = { receipt: `${source}#F1`, finding: 'F1', result: 'resolved' };
  const invented = { receipt: `${source}#NOT_A_FINDING`, finding: 'NOT_A_FINDING', result: 'resolved' };
  const other = { receipt: decision, finding: 'D1', result: 'resolved' };
  assert.throws(() => task(project, ['record-batch', '--file', writeJsonFile(t, 'stale-batch.json', { receipts: [entry('one', [exact, other]), entry('two', [invented])] })], { as: 'claude:coord' }), /unknown code finding/);
  assert.throws(() => task(project, ['record-batch', '--file', writeJsonFile(t, 'stale-shape.json', { receipts: [entry('four', [{ ...exact, result: 'maybe' }])] })], { as: 'claude:coord' }), /malformed coverage/);
  assert.equal(git(project, 'rev-parse', 'origin/hb/backlog'), before, 'a failed stale check writes nothing');
  const batch = task(project, ['record-batch', '--file', writeJsonFile(t, 'stale-ok.json', { receipts: [entry('three', [exact, other])] }), '--json'], { as: 'claude:coord' });
  assert.deepEqual(batch.droppedCoverage, [{ receipt: decision, finding: 'D1' }]);
});

test('an exact joined coverage reference records as the same verified finding', () => {
  const { project } = fixtures.claimed();
  const t = tmp();
  const base = status(project).batchBaseline;
  const first = commitOnTaskBranch(project, 'DH-1');
  task(project, ['record', 'DH-1', 'review', '--file', writeJsonFile(t, 'source.json', { base, head: first, findings: [{ id: 'A', severity: 'blocker', text: 'a' }, { id: 'B', severity: 'blocker', text: 'b' }] })], { as: 'claude:reviewer' });
  const source = read(project, ['history', '--task', 'DH-1', '--json']).history.filter((r) => r.type === 'review').at(-1).receipt;
  const second = commitOnTaskBranch(project, 'DH-1');
  task(project, ['record', 'DH-1', 'review', '--file', writeJsonFile(t, 'covered.json', { base, head: second, findings: [], coverage: [
    { receipt: source, finding: 'A', result: 'resolved' },
    { receipt: `${source}#B`, finding: 'B', result: 'resolved' },
  ] })], { as: 'claude:reviewer' });
  const history = read(project, ['history', '--task', 'DH-1', '--json']).history;
  const covered = JSON.parse(git(project, 'show', `origin/hb/backlog:${history.filter((r) => r.type === 'review').at(-1).receipt}`));
  assert.deepEqual(covered.coverage.map(({ receipt, finding, result }) => ({ receipt, finding, result })), [
    { receipt: source, finding: 'A', result: 'resolved' },
    { receipt: source, finding: 'B', result: 'resolved' },
  ]);
  const before = git(project, 'rev-parse', 'origin/hb/backlog');
  const refused = (coverage) => task(project, ['record', 'DH-1', 'recheck', '--file', writeJsonFile(tmp(), 'bad.json', { subject: 'code', head: second, findings: [], coverage })], { as: 'claude:reviewer', fail: true });
  assert.match(refused([{ receipt: `${source}#other`, finding: 'A', result: 'resolved' }]), /mismatched or ambiguous/);
  assert.match(refused([{ receipt: `${source}#A#B`, finding: 'A', result: 'resolved' }]), /mismatched or ambiguous/);
  assert.match(refused([{ receipt: `${source}#missing`, finding: 'missing', result: 'resolved' }]), /unknown code finding/);
  assert.equal(git(project, 'rev-parse', 'origin/hb/backlog'), before, 'refusals write nothing');
});

test('a later unresolved recheck reopens an accepted finding', () => {
  const { project } = fixtures.claimed();
  const t = tmp();
  const status = () => read(project, ['status', 'DH-1', '--json']);
  const base = status().batchBaseline;
  const first = commitOnTaskBranch(project, 'DH-1');
  task(project, ['record', 'DH-1', 'review', '--file', writeJsonFile(t, 'review.json', { base, head: first, findings: [{ id: 'F1', severity: 'blocker', text: 'broken' }] })], { as: 'claude:reviewer' });
  const source = read(project, ['history', '--task', 'DH-1', '--json']).history.filter((r) => r.type === 'review').at(-1).receipt;
  task(project, ['record', 'DH-1', 'adjudication', '--file', writeJsonFile(t, 'accepted.json', { subject: 'code', dispositions: [{ receipt: source, finding: 'F1', disposition: 'accepted' }] })], { as: 'claude:coord' });
  const recheck = (head, result) => task(project, ['record', 'DH-1', 'recheck', '--file', writeJsonFile(t, `${result}.json`, { subject: 'code', head, findings: [], coverage: [{ receipt: source, finding: 'F1', result }] })], { as: 'claude:reviewer' });
  const record = (name, head, coverage, actor = 'claude:reviewer') => task(project, ['record', 'DH-1', 'recheck', '--file', writeJsonFile(t, `${name}.json`, { subject: 'code', head, findings: [], ...(coverage && { coverage }) })], { as: actor, fail: true });
  const covered = [{ receipt: source, finding: 'F1', result: 'resolved' }];
  assert.match(record('same', first, covered), /cannot prove newer descendant/);
  assert.match(record('earlier', base, covered), /cannot prove newer descendant/);
  assert.match(record('missing', '0'.repeat(40), covered), /cannot prove newer descendant/);
  assert.match(record('unknown', first, [{ ...covered[0], finding: 'other' }]), /unknown code finding/);
  const repaired = commitOnTaskBranch(project, 'DH-1');
  assert.match(record('author', repaired, covered, 'codex:w1'), /independent/);
  task(project, ['record', 'DH-1', 'recheck', '--file', writeJsonFile(t, 'legacy.json', { subject: 'code', head: repaired, findings: [] })], { as: 'claude:reviewer' });
  assert.equal(status().stage, 'REVIEW');
  recheck(repaired, 'resolved');
  assert.equal(status().stage, 'VERIFY');
  recheck(commitOnTaskBranch(project, 'DH-1'), 'unresolved');
  const state = status();
  assert.equal(state.stage, 'REVIEW');
  assert.equal(state.repairs.find((r) => r.receipt === source && r.finding === 'F1').repair, null);
  assert.match(JSON.stringify(state.gates), /accepted findings need independent repair evidence/);
  // The repair build is the route named first, the adjudication route for a repair that is not code second (DH-1705).
  const owed = state.gates.find((g) => g.into === 'VERIFY').reasons;
  assert.equal(owed.length, 1, JSON.stringify(owed));
  assert.match(owed[0], /^accepted findings need independent repair evidence: \S+#F1; repair them with hb run hornbook-task --task DH-1 --as <claimant>, [^;]*; if the repair is not code, run hb run hornbook-adjudicate --task DH-1 --subject code --as <coordinator>$/);
  const claimant = state.claim.actor.id;
  assert.equal(read(project, ['brief', '--json', '--no-fetch']).next.find((n) => n.id === 'DH-1').action, `repair: hb run hornbook-task --task DH-1 --as ${claimant}`);
  assert.match(state.actionable.next_action, /repair it with hb run hornbook-task --task DH-1 --as <claimant>; if its repair is not code, run hb run hornbook-adjudicate --task DH-1 --subject code/);
});


test('integration coverage supersedes branch repair for acceptance, including ledger-only', () => {
  const { project } = fixtures.claimed();
  const t = tmp();
  const status = () => read(project, ['status', 'DH-1', '--json']);
  const base = status().batchBaseline;
  const first = commitOnTaskBranch(project, 'DH-1');
  task(project, ['record', 'DH-1', 'review', '--file', writeJsonFile(t, 'r.json', { base, head: first, findings: [{ id: 'F1', severity: 'blocker', text: 'broken' }] })], { as: 'claude:reviewer' });
  const source = read(project, ['history', '--task', 'DH-1', '--json']).history.filter((r) => r.type === 'review').at(-1).receipt;
  task(project, ['record', 'DH-1', 'adjudication', '--file', writeJsonFile(t, 'a.json', { subject: 'code', dispositions: [{ receipt: source, finding: 'F1', disposition: 'accepted' }] })], { as: 'claude:coord' });
  const recheck = (head, result) => task(project, ['record', 'DH-1', 'recheck', '--file', writeJsonFile(t, 'c.json', { subject: 'code', head, findings: [], coverage: [{ receipt: source, finding: 'F1', result }] })], { as: 'claude:reviewer' });
  const reviewedHead = commitOnTaskBranch(project, 'DH-1');
  recheck(reviewedHead, 'resolved');
  git(project, 'checkout', '-q', 'main');
  const before = git(project, 'rev-parse', 'HEAD');
  git(project, 'merge', '-q', '--no-ff', '-m', 'integrate', 'origin/hb/task/DH-1');
  git(project, 'push', '-q', 'origin', 'main');
  const integrated = git(project, 'rev-parse', 'HEAD');
  task(project, ['record', 'DH-1', 'verify', '--file', writeJsonFile(t, 'v.json', { integrated, integration: 'main', range: { base: before, head: integrated }, reviewedHead, checks: [{ name: 'test', exitCode: 0 }] })], { as: 'claude:coord' });
  const advanceIntegration = (content) => {
    fs.writeFileSync(path.join(project, 'integration.txt'), content);
    git(project, 'add', 'integration.txt');
    git(project, 'commit', '-qm', content);
    git(project, 'push', '-q', 'origin', 'main');
    return git(project, 'rev-parse', 'HEAD');
  };
  recheck(advanceIntegration('unresolved'), 'unresolved');
  const ledgerState = () => {
    const history = read(project, ['history', '--task', 'DH-1', '--json']).history;
    const names = git(project, 'ls-tree', '-r', '--name-only', 'origin/hb/backlog').split('\n');
    return deriveTask(buildModel(new Map(names.map((name) => [name, git(project, 'show', `origin/hb/backlog:${name}`)])), new Map(history.map((r, index) => [r.receipt, { index }]))), 'DH-1', { repo: null, ledgerOnly: true });
  };
  for (const state of [status(), ledgerState()]) {
    assert.equal(state.stage, 'VERIFY');
    assert.equal(state.repairs.find((r) => r.receipt === source && r.finding === 'F1').repair, null);
    assert.match(JSON.stringify(state.gates), /accepted integration findings need independent repair evidence/);
    // An integration finding keeps the adjudication route alone: its repair is no build of the task branch (DH-1705).
    const acceptance = state.gates.find((g) => g.into === 'ACCEPTANCE').reasons.join(' ');
    assert.match(acceptance, /hb run hornbook-adjudicate --task DH-1 --subject code/);
    assert.doesNotMatch(acceptance, /hb run hornbook-task/);
  }
  assert.match(status().actionable.next_action, /hb run hornbook-adjudicate --task DH-1 --subject code/);
  assert.doesNotMatch(status().actionable.next_action, /hb run hornbook-task/);
  const repaired = advanceIntegration('resolved');
  recheck(repaired, 'resolved');
  for (const state of [status(), ledgerState()]) {
    assert.ok(state.repairs.find((r) => r.receipt === source && r.finding === 'F1').repair);
    assert.match(JSON.stringify(state.gates), /verify must follow repair evidence/);
  }
  task(project, ['record', 'DH-1', 'verify', '--file', writeJsonFile(t, 'v2.json', { integrated: repaired, integration: 'main', range: { base: before, head: repaired }, reviewedHead, checks: [{ name: 'test', exitCode: 0 }] })], { as: 'claude:coord' });
  task(project, ['accept', 'DH-1', '--channel', 'chat: accepted'], { as: 'human:robert' });
  assert.equal(status().stage, 'DONE');
  assert.equal(ledgerState().stage, 'DONE');
});


// hornbook issue 82: a task already integrated when a task-branch recheck's finding was accepted. The repair lands on
// the integration branch, so repeated task-branch rechecks cannot close it; only an independent recheck at the repaired
// integration head does, and a fresh verify covering that head then reaches acceptance.
test('an integration-head recheck closes a branch-raised accepted finding (issue 82)', () => {
  const { project } = fixtures.claimed();
  const t = tmp();
  const state = () => read(project, ['status', 'DH-1', '--json']);
  const mentions = (pattern) => pattern.test(JSON.stringify(state().gates));
  const base = state().batchBaseline;
  const reviewHead = commitOnTaskBranch(project, 'DH-1');
  task(project, ['record', 'DH-1', 'review', '--file', writeJsonFile(t, 'review.json', { base, head: reviewHead, findings: [] })], { as: 'claude:reviewer' });
  const sourceHead = commitOnTaskBranch(project, 'DH-1');
  task(project, ['record', 'DH-1', 'recheck', '--file', writeJsonFile(t, 'finding.json', { subject: 'code', head: sourceHead, findings: [{ id: 'F1', severity: 'blocker', text: 'broken' }] })], { as: 'claude:reviewer' });
  const source = read(project, ['history', '--task', 'DH-1', '--json']).history.filter((r) => r.type === 'recheck').at(-1).receipt;
  task(project, ['record', 'DH-1', 'adjudication', '--file', writeJsonFile(t, 'accepted.json', { subject: 'code', dispositions: [{ receipt: source, finding: 'F1', disposition: 'accepted' }] })], { as: 'claude:coord' });
  assert.ok(mentions(/accepted findings need independent repair evidence/), 'a finding with no coverage entry still blocks');
  // Coverage at the source head or an earlier commit is refused at recording time.
  const refused = (head, name) => task(project, ['record', 'DH-1', 'recheck', '--file', writeJsonFile(t, `${name}.json`, { subject: 'code', head, findings: [], coverage: [{ receipt: source, finding: 'F1', result: 'resolved' }] })], { as: 'claude:reviewer', fail: true });
  assert.match(refused(sourceHead, 'source-head'), /cannot prove newer descendant head/);
  assert.match(refused(base, 'earlier'), /cannot prove newer descendant head/);
  const recheck = (head, result, as = 'claude:reviewer', name = `${result}-${head.slice(0, 8)}`) => task(project, ['record', 'DH-1', 'recheck', '--file', writeJsonFile(t, `${name}.json`, { subject: 'code', head, findings: [], coverage: [{ receipt: source, finding: 'F1', result }] })], { as, fail: as === 'codex:w1' });
  // The reported loop: repeated task-branch rechecks keep recording the finding unresolved.
  recheck(commitOnTaskBranch(project, 'DH-1'), 'unresolved');
  const reviewedHead = commitOnTaskBranch(project, 'DH-1');
  recheck(reviewedHead, 'unresolved');
  assert.equal(state().stage, 'REVIEW');
  assert.ok(mentions(/accepted findings need independent repair evidence/));
  // The task was already integrated, so the coordinator repairs it on the integration branch.
  git(project, 'checkout', '-q', 'main');
  const before = git(project, 'rev-parse', 'HEAD');
  git(project, 'merge', '-q', '--no-ff', '-m', 'integrate', 'origin/hb/task/DH-1');
  git(project, 'push', '-q', 'origin', 'main');
  const integrated = git(project, 'rev-parse', 'HEAD');
  fs.writeFileSync(path.join(project, 'repair.txt'), 'repair\n');
  git(project, 'add', 'repair.txt');
  git(project, 'commit', '-qm', 'repair on integration');
  git(project, 'push', '-q', 'origin', 'main');
  const repaired = git(project, 'rev-parse', 'HEAD');
  assert.ok(mentions(/accepted findings need independent repair evidence/), 'the integration repair alone closes nothing');
  // A recheck at a head on neither the task branch nor the integration branch does not close it.
  git(project, 'checkout', '-q', '-b', 'scratch', repaired);
  fs.writeFileSync(path.join(project, 'scratch.txt'), 'scratch\n');
  git(project, 'add', 'scratch.txt');
  git(project, 'commit', '-qm', 'repair off to the side');
  recheck(git(project, 'rev-parse', 'HEAD'), 'resolved', 'claude:reviewer', 'off-branch');
  assert.ok(mentions(/accepted findings need independent repair evidence/), 'a head off the integration branch closes nothing');
  git(project, 'checkout', '-q', 'main');
  // Coverage authored by an implementer is still refused at recording time.
  assert.match(recheck(repaired, 'resolved', 'codex:w1', 'implementer'), /independent/);
  // Only the independent recheck at the repaired integration head closes it.
  recheck(repaired, 'resolved');
  const closed = state();
  assert.equal(closed.stage, 'VERIFY');
  assert.doesNotMatch(JSON.stringify(closed.gates), /accepted findings need independent repair evidence/);
  const repair = closed.repairs.find((r) => r.receipt === source && r.finding === 'F1').repair;
  assert.equal(repair.head, repaired);
  assert.equal(JSON.parse(git(project, 'show', `origin/hb/backlog:${repair.receipt}`)).actor.id, 'claude:reviewer');
  // A verify whose integrated head does not contain the repaired head does not reach acceptance.
  task(project, ['record', 'DH-1', 'verify', '--file', writeJsonFile(t, 'early-verify.json', { integrated, integration: 'main', range: { base: before, head: integrated }, reviewedHead, checks: [] })], { as: 'claude:coord' });
  assert.equal(state().stage, 'VERIFY');
  assert.ok(mentions(/verify must cover repaired head/));
  // A fresh verify whose integrated head contains the repaired head does.
  fs.writeFileSync(path.join(project, 'after.txt'), 'after\n');
  git(project, 'add', 'after.txt');
  git(project, 'commit', '-qm', 'later integration work');
  git(project, 'push', '-q', 'origin', 'main');
  const after = git(project, 'rev-parse', 'HEAD');
  task(project, ['record', 'DH-1', 'verify', '--file', writeJsonFile(t, 'verify.json', { integrated: after, integration: 'main', range: { base: before, head: repaired }, reviewedHead, checks: [] })], { as: 'claude:coord' });
  assert.equal(state().stage, 'ACCEPTANCE');
  task(project, ['accept', 'DH-1', '--channel', 'chat: accepted'], { as: 'human:robert' });
  assert.equal(state().stage, 'DONE');
  // The ledger alone reaches the same stage, so a later finished release keeps the work.
  const history = read(project, ['history', '--task', 'DH-1', '--json']).history;
  const names = git(project, 'ls-tree', '-r', '--name-only', 'origin/hb/backlog').split('\n');
  const files = new Map(names.map((name) => [name, git(project, 'show', `origin/hb/backlog:${name}`)]));
  const order = new Map(history.map((r, index) => [r.receipt, { index }]));
  assert.equal(deriveTask(buildModel(files, order), 'DH-1', { repo: null, ledgerOnly: true }).stage, 'DONE');
  assert.equal(JSON.parse(run(project, ['release', 'DH-1', '--reason', 'finished', '--json'], { as: 'claude:coord' }).stdout).finished, true);
});

test('successive branch repairs stay finished without Git', () => {
  const { project } = fixtures.claimed();
  const t = tmp();
  const base = read(project, ['status', 'DH-1', '--json']).batchBaseline;
  const first = commitOnTaskBranch(project, 'DH-1');
  const findings = ['A', 'B'].map((id) => ({ id, severity: 'blocker', text: id }));
  task(project, ['record', 'DH-1', 'review', '--file', writeJsonFile(t, 'review.json', { base, head: first, findings })], { as: 'claude:reviewer' });
  const source = read(project, ['history', '--task', 'DH-1', '--json']).history.filter((r) => r.type === 'review').at(-1).receipt;
  task(project, ['record', 'DH-1', 'adjudication', '--file', writeJsonFile(t, 'a.json', { subject: 'code', dispositions: findings.map(({ id }) => ({ receipt: source, finding: id, disposition: 'accepted' })) })], { as: 'claude:coord' });
  let reviewedHead;
  for (const finding of ['A', 'B']) {
    reviewedHead = commitOnTaskBranch(project, 'DH-1');
    task(project, ['record', 'DH-1', 'recheck', '--file', writeJsonFile(t, 'c.json', { subject: 'code', head: reviewedHead, findings: [], coverage: [{ receipt: source, finding, result: 'resolved' }] })], { as: 'claude:reviewer' });
  }
  git(project, 'checkout', '-q', 'main');
  const before = git(project, 'rev-parse', 'HEAD');
  git(project, 'merge', '-q', '--no-ff', '-m', 'integrate', 'origin/hb/task/DH-1');
  git(project, 'push', '-q', 'origin', 'main');
  const integrated = git(project, 'rev-parse', 'HEAD');
  task(project, ['record', 'DH-1', 'verify', '--file', writeJsonFile(t, 'v.json', { integrated, integration: 'main', range: { base: before, head: integrated }, reviewedHead, checks: [] })], { as: 'claude:coord' });
  task(project, ['accept', 'DH-1', '--channel', 'chat: accepted'], { as: 'human:robert' });
  assert.equal(read(project, ['status', 'DH-1', '--json']).stage, 'DONE');
  const history = read(project, ['history', '--task', 'DH-1', '--json']).history;
  const names = git(project, 'ls-tree', '-r', '--name-only', 'origin/hb/backlog').split('\n');
  const files = new Map(names.map((name) => [name, git(project, 'show', `origin/hb/backlog:${name}`)]));
  const order = new Map(history.map((r, index) => [r.receipt, { index }]));
  assert.equal(deriveTask(buildModel(files, order), 'DH-1', { repo: null, ledgerOnly: true }).stage, 'DONE');
  const adjudicationFile = history.filter((r) => r.type === 'adjudication').at(-1).receipt;
  const adjudication = JSON.parse(files.get(adjudicationFile));
  assert.equal(adjudication.repairEvidenceRule, 1);
  delete adjudication.repairEvidenceRule;
  files.set(adjudicationFile, JSON.stringify(adjudication));
  assert.equal(deriveTask(buildModel(files, order), 'DH-1', { repo: null, ledgerOnly: true }).repairs.length, 0);
  adjudication.repairEvidenceRule = 1;
  files.set(adjudicationFile, JSON.stringify(adjudication));
  const verifyFile = history.filter((r) => r.type === 'verify').at(-1).receipt;
  const verify = JSON.parse(files.get(verifyFile));
  assert.ok(verify.repairedTaskHeads.length >= 2);
  delete verify.repairedTaskHeads;
  files.set(verifyFile, JSON.stringify(verify));
  assert.notEqual(deriveTask(buildModel(files, order), 'DH-1', { repo: null, ledgerOnly: true }).stage, 'DONE');
  assert.equal(task(project, ['release', 'DH-1', '--reason', 'finished', '--json'], { as: 'claude:coord' }).finished, true);
});

test('successive integration repairs stay finished without Git', () => {
  const { project } = fixtures.at('DONE');
  const t = tmp();
  git(project, 'checkout', '-q', 'main');
  git(project, 'pull', '-q', 'origin', 'main');
  const reviewedHead = read(project, ['status', 'DH-1', '--json']).reviewedHead;
  const before = git(project, 'rev-parse', 'HEAD');
  const advance = (content) => {
    fs.writeFileSync(path.join(project, 'integration-repair.txt'), content);
    git(project, 'add', 'integration-repair.txt');
    git(project, 'commit', '-qm', content);
    git(project, 'push', '-q', 'origin', 'main');
    return git(project, 'rev-parse', 'HEAD');
  };
  const findings = ['A', 'B'].map((id) => ({ id, severity: 'blocker', text: id }));
  task(project, ['record', 'DH-1', 'recheck', '--file', writeJsonFile(t, 'finding.json', { subject: 'code', head: advance('finding'), findings })], { as: 'claude:reviewer' });
  const source = read(project, ['history', '--task', 'DH-1', '--json']).history.filter((r) => r.type === 'recheck').at(-1).receipt;
  task(project, ['record', 'DH-1', 'adjudication', '--file', writeJsonFile(t, 'a.json', { subject: 'code', dispositions: findings.map(({ id }) => ({ receipt: source, finding: id, disposition: 'accepted' })) })], { as: 'claude:coord' });
  let integrated;
  for (const finding of ['A', 'B']) {
    integrated = advance(`repair ${finding}`);
    task(project, ['record', 'DH-1', 'recheck', '--file', writeJsonFile(t, 'c.json', { subject: 'code', head: integrated, findings: [], coverage: [{ receipt: source, finding, result: 'resolved' }] })], { as: 'claude:reviewer' });
  }
  task(project, ['record', 'DH-1', 'verify', '--file', writeJsonFile(t, 'v.json', { integrated, integration: 'main', range: { base: before, head: integrated }, reviewedHead, checks: [] })], { as: 'claude:coord' });
  task(project, ['accept', 'DH-1', '--channel', 'chat: accepted'], { as: 'human:robert' });
  assert.equal(read(project, ['status', 'DH-1', '--json']).stage, 'DONE');
  const history = read(project, ['history', '--task', 'DH-1', '--json']).history;
  const names = git(project, 'ls-tree', '-r', '--name-only', 'origin/hb/backlog').split('\n');
  const files = new Map(names.map((name) => [name, git(project, 'show', `origin/hb/backlog:${name}`)]));
  const order = new Map(history.map((r, index) => [r.receipt, { index }]));
  assert.equal(deriveTask(buildModel(files, order), 'DH-1', { repo: null, ledgerOnly: true }).stage, 'DONE');
  const verifyFile = history.filter((r) => r.type === 'verify').at(-1).receipt;
  const decisionFile = history.filter((r) => r.type === 'adjudication').at(-1).receipt;
  const decisionOrder = order.get(decisionFile);
  order.set(decisionFile, { index: order.get(verifyFile).index + 0.5 });
  const refs = new Map(git(project, 'for-each-ref', '--format=%(refname) %(objectname)').split('\n').map((line) => line.split(' ')));
  assert.equal(deriveTask(Object.assign(buildModel(files, order), { refs }), 'DH-1', { repo: project }).stage, 'DONE');
  assert.equal(deriveTask(buildModel(files, order), 'DH-1', { repo: null, ledgerOnly: true }).stage, 'DONE');
  order.set(decisionFile, decisionOrder);
  const verify = JSON.parse(files.get(verifyFile));
  assert.ok(verify.repairedIntegrationHeads.length >= 2);
  delete verify.repairedIntegrationHeads;
  files.set(verifyFile, JSON.stringify(verify));
  assert.notEqual(deriveTask(buildModel(files, order), 'DH-1', { repo: null, ledgerOnly: true }).stage, 'DONE');
  assert.equal(task(project, ['release', 'DH-1', '--reason', 'finished', '--json'], { as: 'claude:coord' }).finished, true);
});


test('a branch recheck finding prevents finished release without Git', () => {
  const { project } = fixtures.claimed();
  const t = tmp();
  const base = read(project, ['status', 'DH-1', '--json']).batchBaseline;
  const head = commitOnTaskBranch(project, 'DH-1');
  task(project, ['record', 'DH-1', 'review', '--file', writeJsonFile(t, 'review.json', { base, head, findings: [] })], { as: 'claude:reviewer' });
  const newer = commitOnTaskBranch(project, 'DH-1');
  task(project, ['record', 'DH-1', 'recheck', '--file', writeJsonFile(t, 'recheck.json', { subject: 'code', head: newer, findings: [{ id: 'F1', severity: 'blocker', text: 'broken' }] })], { as: 'claude:reviewer' });
  assert.equal(read(project, ['status', 'DH-1', '--json']).stage, 'REVIEW');
  assert.equal(task(project, ['release', 'DH-1', '--reason', 'unfinished', '--json'], { as: 'claude:coord' }).finished, false);
  const history = read(project, ['history', '--task', 'DH-1', '--json']).history;
  const names = git(project, 'ls-tree', '-r', '--name-only', 'origin/hb/backlog').split('\n');
  const files = new Map(names.map((name) => [name, git(project, 'show', `origin/hb/backlog:${name}`)]));
  const source = history.filter((r) => r.type === 'recheck').at(-1).receipt;
  const legacy = JSON.parse(files.get(source));
  delete legacy.branch;
  files.set(source, JSON.stringify(legacy));
  const model = buildModel(files, new Map(history.map((r, index) => [r.receipt, { index }])));
  assert.equal(countedReceipts(model, 'DH-1').finished.size, 0);
});

  test('a batch resolves multiple same-run coverage references to its actual review receipt', () => {
    const { project } = fixtures.claimed();
    const t = tmp();
    const base = read(project, ['status', 'DH-1', '--json']).batchBaseline;
    const artifacts = path.join(t, 'artifacts');
    const gate = (command, n, output) => {
      const caller = command === 'head' ? 'review-head' : 'save-review';
      const result = spawnSync(process.execPath, [path.resolve('components/workflows/.shared/gate.mjs'), command, artifacts, String(n)], {
        cwd: project, input: output === undefined ? '' : JSON.stringify(output), encoding: 'utf8', windowsHide: true,
        env: { ...process.env, WORKFLOW_ID: 'r1', ARCHON_NODE_EXECUTION: JSON.stringify({ runId: 'r1', path: `${caller}-r${n}` }) },
      });
      assert.equal(result.status, 0, result.stderr);
    };
    const first = commitOnTaskBranch(project, 'DH-1');
    gate('head', 1);
    gate('save-review', 1, { verdict: 'changes', findings: [{ id: 'A', severity: 'should', text: 'a' }, { id: 'B', severity: 'blocker', text: 'b' }], coverage: [] });
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(artifacts, 'reviews/01.json'))).coverage, []);
    const second = commitOnTaskBranch(project, 'DH-1');
    gate('head', 2);
    gate('save-review', 2, { verdict: 'approve', findings: [], coverage: ['A', 'B'].map((finding) => ({ receipt: 'run:r1:review-r1', finding, result: 'resolved' })) });
    const { batch } = buildBatch({ workflow: 'hornbook-task', run: 'r1', provenance: { task: 'DH-1' }, nodes: {} },
      { actor: 'claude:coord', artifacts, status: { batchBaseline: base }, head: second, tree: git(project, 'rev-parse', 'HEAD^{tree}') });
    batch.receipts = batch.receipts.filter((receipt) => receipt.type !== 'run');
    const file = writeJsonFile(t, 'batch.json', batch);
    task(project, ['record-batch', '--file', file], { as: 'claude:coord' });
    const history = read(project, ['history', '--task', 'DH-1', '--json']).history;
    const source = history.find((r) => r.actor.id === 'archon:r1:review-r1').receipt;
    assert.deepEqual(JSON.parse(git(project, 'show', `origin/hb/backlog:${source}`)).coverage, []);
    const target = history.find((r) => r.actor.id === 'archon:r1:review-r2').receipt;
    const receipt = JSON.parse(git(project, 'show', `origin/hb/backlog:${target}`));
    assert.deepEqual(receipt.coverage, ['A', 'B'].map((finding) => ({ receipt: source, finding, result: 'resolved', sourceHead: first, head: second, branch: true })));
    const count = history.length;
    task(project, ['record-batch', '--file', file], { as: 'claude:coord' });
    assert.equal(read(project, ['history', '--task', 'DH-1', '--json']).history.length, count);
    const dispositions = ['A', 'B'].map((finding) => ({ receipt: source, finding, disposition: 'accepted' }));
    task(project, ['record', 'DH-1', 'adjudication', '--file', writeJsonFile(t, 'a.json', { subject: 'code', dispositions })], { as: 'claude:coord' });
    assert.equal(read(project, ['status', 'DH-1', '--json']).stage, 'VERIFY');
  });



test('a finding on the current integration descendant blocks the earlier acceptance until repaired', () => {
  const { project } = fixtures.at('DONE');
  const t = tmp();
  const status = () => read(project, ['status', 'DH-1', '--json']);
  const old = status();
  git(project, 'checkout', '-q', 'main');
  git(project, 'pull', '-q', 'origin', 'main');
  fs.writeFileSync(path.join(project, 'integration-finding.txt'), 'broken\n');
  git(project, 'add', 'integration-finding.txt');
  git(project, 'commit', '-qm', 'advance integration');
  git(project, 'push', '-q', 'origin', 'main');
  const head = git(project, 'rev-parse', 'HEAD');
  task(project, ['record', 'DH-1', 'recheck', '--file', writeJsonFile(t, 'finding.json', { subject: 'code', head, findings: [{ id: 'I1', severity: 'blocker', text: 'broken' }] })], { as: 'claude:reviewer' });
  const finding = read(project, ['findings', 'DH-1', '--subject', 'code', '--json']).findings.find((f) => f.finding === 'I1');
  assert.ok(finding);
  assert.notEqual(status().stage, 'DONE');
  task(project, ['record', 'DH-1', 'adjudication', '--file', writeJsonFile(t, 'accepted.json', { subject: 'code', dispositions: [{ receipt: finding.receipt, finding: 'I1', disposition: 'accepted' }] })], { as: 'claude:coord' });
  assert.match(JSON.stringify(status().gates), /accepted integration findings need independent repair evidence/);
  fs.writeFileSync(path.join(project, 'integration-finding.txt'), 'fixed\n');
  git(project, 'add', 'integration-finding.txt');
  git(project, 'commit', '-qm', 'repair integration');
  git(project, 'push', '-q', 'origin', 'main');
  const repaired = git(project, 'rev-parse', 'HEAD');
  task(project, ['record', 'DH-1', 'recheck', '--file', writeJsonFile(t, 'repair.json', { subject: 'code', head: repaired, findings: [], coverage: [{ receipt: finding.receipt, finding: 'I1', result: 'resolved' }] })], { as: 'claude:reviewer' });
  assert.match(JSON.stringify(status().gates), /verify must follow repair evidence/);
  const verifyFile = read(project, ['history', '--task', 'DH-1', '--json']).history.filter((r) => r.type === 'verify').at(-1).receipt;
  const verify = JSON.parse(git(project, 'show', `origin/hb/backlog:${verifyFile}`));
  task(project, ['record', 'DH-1', 'verify', '--file', writeJsonFile(t, 'verify.json', { integrated: repaired, integration: verify.integration, range: { base: verify.range.base, head: repaired }, reviewedHead: old.reviewedHead, checks: verify.checks })], { as: 'claude:coord' });
  assert.equal(status().stage, 'ACCEPTANCE');
  task(project, ['accept', 'DH-1', '--channel', 'chat'], { as: 'human:robert' });
  assert.equal(status().stage, 'DONE');
});


  test('a repaired branch finding permits a finished release using ledger evidence', () => {
    const { project } = fixtures.claimed();
    const t = tmp();
    const base = status(project).batchBaseline;
    const first = commitOnTaskBranch(project, 'DH-1');
    task(project, ['record', 'DH-1', 'review', '--file', writeJsonFile(t, 'r.json', { base, head: first, findings: [{ id: 'F', severity: 'should', text: 'repair' }] })], { as: 'claude:reviewer' });
    const source = read(project, ['history', '--task', 'DH-1', '--json']).history.filter((r) => r.type === 'review').at(-1).receipt;
    task(project, ['record', 'DH-1', 'adjudication', '--file', writeJsonFile(t, 'a.json', { subject: 'code', dispositions: [{ receipt: source, finding: 'F', disposition: 'accepted' }] })], { as: 'claude:coord' });
    assert.equal(stageOf(project, 'DH-1'), 'REVIEW');
    const head = commitOnTaskBranch(project, 'DH-1');
    task(project, ['record', 'DH-1', 'recheck', '--file', writeJsonFile(t, 'c.json', { subject: 'code', head, findings: [], coverage: [{ receipt: source, finding: 'F', result: 'resolved' }] })], { as: 'claude:reviewer' });
    assert.equal(stageOf(project, 'DH-1'), 'VERIFY');
    assert.equal(JSON.parse(run(project, ['release', 'DH-1', '--reason', 'x', '--json'], { as: 'claude:coord' }).stdout).finished, true);
    assert.equal(stageOf(project, 'DH-1'), 'VERIFY');
  });

  test('accepted integration finding needs a newer recheck, verify and acceptance', () => {
    const { project } = fixtures.at('VERIFY');
    const t = tmp();
    const reviewedHead = git(project, 'rev-parse', 'origin/hb/task/DH-1');
    git(project, 'checkout', '-q', 'main');
    git(project, 'pull', '-q', 'origin', 'main');
    const base = git(project, 'rev-parse', 'HEAD');
    git(project, 'merge', '-q', '--no-ff', '-m', 'integrate', 'origin/hb/task/DH-1');
    git(project, 'push', '-q', 'origin', 'main');
    const oldHead = git(project, 'rev-parse', 'HEAD');
    const verify = (head) => task(project, ['record', 'DH-1', 'verify', '--file', writeJsonFile(t, 'v.json', { integrated: head, integration: 'main', range: { base, head }, reviewedHead, checks: [] })], { as: 'claude:coord' });
    verify(oldHead);
    task(project, ['accept', 'DH-1', '--channel', 'chat'], { as: 'human:robert' });
    assert.equal(stageOf(project, 'DH-1'), 'DONE');
    task(project, ['record', 'DH-1', 'recheck', '--file', writeJsonFile(t, 'c.json', { subject: 'code', head: oldHead, findings: [{ id: 'I1', severity: 'blocker', text: 'repair' }] })], { as: 'claude:reviewer' });
    const source = read(project, ['history', '--task', 'DH-1', '--json']).history.filter((r) => r.type === 'recheck').at(-1).receipt;
    assert.ok(read(project, ['findings', 'DH-1', '--subject', 'code', '--json']).findings.some((f) => f.receipt === source && f.finding === 'I1'));
    task(project, ['record', 'DH-1', 'adjudication', '--file', writeJsonFile(t, 'a.json', { subject: 'code', dispositions: [{ receipt: source, finding: 'I1', disposition: 'accepted' }] })], { as: 'claude:coord' });
    assert.match(JSON.stringify(status(project).gates), /accepted integration findings need independent repair evidence/);
    fs.writeFileSync(path.join(project, 'repair.txt'), 'repair\n');
    git(project, 'add', 'repair.txt');
    git(project, 'commit', '-qm', 'repair integration');
    git(project, 'push', '-q', 'origin', 'main');
    const repaired = git(project, 'rev-parse', 'HEAD');
    task(project, ['record', 'DH-1', 'recheck', '--file', writeJsonFile(t, 'repair.json', { subject: 'code', head: repaired, findings: [], coverage: [{ receipt: source, finding: 'I1', result: 'resolved' }] })], { as: 'claude:reviewer' });
    assert.match(JSON.stringify(status(project).gates), /verify must follow repair evidence/);
    verify(repaired);
    assert.equal(stageOf(project, 'DH-1'), 'ACCEPTANCE');
    task(project, ['accept', 'DH-1', '--channel', 'chat'], { as: 'human:robert' });
    assert.equal(stageOf(project, 'DH-1'), 'DONE');
    assert.equal(JSON.parse(run(project, ['release', 'DH-1', '--reason', 'x', '--json'], { as: 'claude:coord' }).stdout).finished, true);
  });



test('buildBatch carries review coverage into its receipt', () => {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'hb-coverage-'));
  try {
    fs.mkdirSync(path.join(dir, 'reviews'));
    const coverage = [{ receipt: 'receipts/DH-1/source.json', finding: 'F1', result: 'resolved' }];
    fs.writeFileSync(path.join(dir, 'reviews/01.json'), JSON.stringify({ n: 1, head: 'h', tree: 't', verdict: 'approve', findings: [], coverage }));
    const { batch } = buildBatch({ workflow: 'hornbook-task', run: 'run1', provenance: { task: 'DH-1' }, nodes: {} },
      { actor: 'claude:coord', artifacts: dir, status: { batchBaseline: 'base' }, head: 'h', tree: 't' });
    assert.deepEqual(batch.receipts[1].coverage, coverage);
    fs.writeFileSync(path.join(dir, 'reviews/01.json'), JSON.stringify({ n: 1, head: 'h', tree: 't', verdict: 'approve', findings: [], coverage: [] }));
    const empty = buildBatch({ workflow: 'hornbook-task', run: 'run1', provenance: { task: 'DH-1' }, nodes: {} },
      { actor: 'claude:coord', artifacts: dir, status: { batchBaseline: 'base' }, head: 'h', tree: 't' });
    assert.deepEqual(empty.batch.receipts[1].coverage, []);
  } finally { removeFolder(dir); }
});


test('receipt fields cannot impersonate an independent reviewer', () => {
  const { project } = fixtures.claimed();
  const base = status(project).batchBaseline;
  const head = commitOnTaskBranch(project, 'DH-1');
  const file = writeJsonFile(tmp(), 'forged.json', { base, head, findings: [], actor: { id: 'claude:reviewer', kind: 'agent', host: 'claude', model: 'unknown', session: 'unknown' } });
  task(project, ['record', 'DH-1', 'review', '--file', file], { as: 'codex:w1' });
  assert.notEqual(status(project).stage, 'VERIFY');
});

test('legacy decisions and later dispositions preserve completed work with or without Git', () => {
  const { project } = fixtures.at('DONE');
  const history = read(project, ['history', '--task', 'DH-1', '--json']).history;
  const names = git(project, 'ls-tree', '-r', '--name-only', 'origin/hb/backlog').split('\n');
  const files = new Map(names.map((name) => [name, git(project, 'show', `origin/hb/backlog:${name}`)]));
  const order = new Map(history.map((r, index) => [r.receipt, { index }]));
  const reviewFile = history.filter((r) => r.type === 'review').at(-1).receipt;
  const review = JSON.parse(files.get(reviewFile));
  review.findings.push({ id: 'legacy', severity: 'blocker', text: 'historically accepted' });
  files.set(reviewFile, JSON.stringify(review));
  const coord = history.find((r) => r.type === 'verify').receipt;
  const verify = JSON.parse(files.get(coord));
  const decisionFile = 'receipts/DH-1/legacy-adjudication.json';
  const decision = { ...verify, type: 'adjudication', subject: 'code', dispositions: [{ receipt: reviewFile, finding: 'legacy', disposition: 'accepted' }] };
  files.set(decisionFile, JSON.stringify(decision));
  order.set(decisionFile, { index: order.get(reviewFile).index + 0.5 });
  const refs = new Map(git(project, 'for-each-ref', '--format=%(refname) %(objectname)').split('\n').map((line) => line.split(' ')));
  const model = () => Object.assign(buildModel(files, order), { refs });
  const stages = () => [deriveTask(model(), 'DH-1', { repo: project }).stage, deriveTask(model(), 'DH-1', { repo: null, ledgerOnly: true }).stage];
  assert.deepEqual(stages(), ['DONE', 'DONE']);
  const dependent = model();
  const original = dependent.tasks.get('DH-1');
  dependent.tasks.set('DH-2', { ...original, id: 'DH-2', meta: { ...original.meta, dependencies: ['DH-1'] } });
  dependent.receipts.set('DH-2', dependent.receipts.get('DH-1').map((r) => ({ ...r, task: 'DH-2', ...(r.type === 'claim' ? { branch: 'hb/task/DH-2' } : {}) })));
  dependent.refs.set('refs/remotes/origin/hb/task/DH-2', dependent.refs.get('refs/remotes/origin/hb/task/DH-1'));
  const dependentState = deriveTask(dependent, 'DH-2', { repo: project });
  assert.equal(dependentState.stage, 'DONE', JSON.stringify(dependentState.gates));
  assert.equal(deriveTask(dependent, 'DH-2', { repo: null, ledgerOnly: true }).stage, 'DONE');
  const laterFile = 'receipts/DH-1/later-adjudication.json';
  const later = { ...decision, repairEvidenceRule: 1 };
  const setLater = (disposition) => {
    later.dispositions = [{ receipt: reviewFile, finding: 'legacy', disposition }];
    files.set(laterFile, JSON.stringify(later));
    order.set(laterFile, { index: history.length + 1 });
  };
  setLater('accepted');
  assert.deepEqual(stages(), ['REVIEW', 'REVIEW']);
  setLater('rejected');
  assert.deepEqual(stages(), ['DONE', 'DONE']);
  setLater('deferred');
  assert.deepEqual(stages(), ['REVIEW', 'REVIEW']);
});

test('verification before a later acceptance attests descendant repair heads', () => {
  const { project } = fixtures.claimed();
  const t = tmp();
  const base = status(project).batchBaseline;
  const sourceHead = commitOnTaskBranch(project, 'DH-1');
  task(project, ['record', 'DH-1', 'review', '--file', writeJsonFile(t, 'source.json', { base, head: sourceHead, findings: [{ id: 'F', severity: 'should', text: 'repair' }] })], { as: 'claude:reviewer' });
  const source = read(project, ['history', '--task', 'DH-1', '--json']).history.filter((r) => r.type === 'review').at(-1).receipt;
  const repaired = commitOnTaskBranch(project, 'DH-1');
  task(project, ['record', 'DH-1', 'recheck', '--file', writeJsonFile(t, 'coverage.json', { subject: 'code', head: repaired, findings: [], coverage: [{ receipt: source, finding: 'F', result: 'resolved' }] })], { as: 'claude:reviewer' });
  const reviewedHead = commitOnTaskBranch(project, 'DH-1');
  task(project, ['record', 'DH-1', 'recheck', '--file', writeJsonFile(t, 'descendant.json', { subject: 'code', head: reviewedHead, findings: [] })], { as: 'claude:reviewer' });
  git(project, 'checkout', '-q', 'main');
  const before = git(project, 'rev-parse', 'HEAD');
  git(project, 'merge', '-q', '--no-ff', '-m', 'integrate', 'origin/hb/task/DH-1');
  git(project, 'push', '-q', 'origin', 'main');
  const integrated = git(project, 'rev-parse', 'HEAD');
  task(project, ['record', 'DH-1', 'verify', '--file', writeJsonFile(t, 'verify.json', { integrated, integration: 'main', range: { base: before, head: integrated }, reviewedHead, checks: [] })], { as: 'claude:coord' });
  task(project, ['record', 'DH-1', 'adjudication', '--file', writeJsonFile(t, 'decision.json', { subject: 'code', repairEvidenceRule: 0, dispositions: [{ receipt: source, finding: 'F', disposition: 'accepted' }] })], { as: 'claude:coord' });
  task(project, ['accept', 'DH-1', '--channel', 'chat'], { as: 'human:robert' });
  const history = read(project, ['history', '--task', 'DH-1', '--json']).history;
  const names = git(project, 'ls-tree', '-r', '--name-only', 'origin/hb/backlog').split('\n');
  const files = new Map(names.map((name) => [name, git(project, 'show', `origin/hb/backlog:${name}`)]));
  const order = new Map(history.map((r, index) => [r.receipt, { index }]));
  const verify = JSON.parse(files.get(history.filter((r) => r.type === 'verify').at(-1).receipt));
  const decision = JSON.parse(files.get(history.filter((r) => r.type === 'adjudication').at(-1).receipt));
  assert.equal(decision.repairEvidenceRule, 1);
  assert.ok(verify.repairedTaskHeads.includes(repaired));
  assert.ok(verify.repairedIntegrationHeads.includes(repaired));
  assert.equal(status(project).stage, 'DONE');
  assert.equal(deriveTask(buildModel(files, order), 'DH-1', { repo: null, ledgerOnly: true }).stage, 'DONE');
  delete verify.repairedTaskHeads;
  delete verify.repairedIntegrationHeads;
  files.set(history.filter((r) => r.type === 'verify').at(-1).receipt, JSON.stringify(verify));
  assert.notEqual(deriveTask(buildModel(files, order), 'DH-1', { repo: null, ledgerOnly: true }).stage, 'DONE');
});

test('a declined finding a later round calls resolved at the same head records without coverage', () => {
  // DH-304 run 0af2e3fa: the fixer declined F1, review round 2 at the same head called it resolved, and recording
  // refused the whole batch with "cannot prove newer descendant head".
  const { project } = fixtures.claimed();
  const t = tmp();
  const base = read(project, ['status', 'DH-1', '--json']).batchBaseline;
  const artifacts = path.join(t, 'artifacts');
  const gate = (command, n, output) => {
    const caller = command === 'head' ? 'review-head' : 'save-review';
    const result = spawnSync(process.execPath, [path.resolve('components/workflows/.shared/gate.mjs'), command, artifacts, String(n)], {
      cwd: project, input: output === undefined ? '' : JSON.stringify(output), encoding: 'utf8', windowsHide: true,
      env: { ...process.env, WORKFLOW_ID: 'r1', ARCHON_NODE_EXECUTION: JSON.stringify({ runId: 'r1', path: `${caller}-r${n}` }) },
    });
    assert.equal(result.status, 0, result.stderr);
  };
  const first = commitOnTaskBranch(project, 'DH-1');
  gate('head', 1);
  gate('save-review', 1, { verdict: 'changes', findings: [{ id: 'B', severity: 'blocker', text: 'b' }], coverage: [] });
  gate('head', 2);
  gate('save-review', 2, { verdict: 'approve', findings: [], coverage: [{ receipt: 'run:r1:review-r1', finding: 'B', result: 'resolved' }] });
  const { batch } = buildBatch({ workflow: 'hornbook-task', run: 'r1', provenance: { task: 'DH-1' }, nodes: {} },
    { actor: 'claude:coord', artifacts, status: { batchBaseline: base }, head: first, tree: git(project, 'rev-parse', 'HEAD^{tree}') });
  batch.receipts = batch.receipts.filter((receipt) => receipt.type !== 'run');
  task(project, ['record-batch', '--file', writeJsonFile(t, 'batch.json', batch)], { as: 'claude:coord' });
  const history = read(project, ['history', '--task', 'DH-1', '--json']).history;
  const target = history.find((r) => r.actor.id === 'archon:r1:review-r2').receipt;
  assert.deepEqual(JSON.parse(git(project, 'show', `origin/hb/backlog:${target}`)).coverage, []);
});

test('new advice and old should findings are listed as advice while new blockers retain their obligations', () => {
  const { project } = fixtures.claimed();
  const t = tmp();
  const base = status(project).batchBaseline;
  const first = commitOnTaskBranch(project, 'DH-1');
  task(project, ['record', 'DH-1', 'review', '--file', writeJsonFile(t, 'new.json', { base, head: first, policy: 'defects-only-v1', findings: [{ id: 'B', severity: 'blocker', text: 'broken' }], advice: [{ id: 'A', text: 'consider' }] })], { as: 'codex:reviewer' });
  task(project, ['record', 'DH-1', 'review', '--file', writeJsonFile(t, 'legacy.json', { base, head: first, findings: [{ id: 'OLD', severity: 'should', text: 'old obligation' }] })], { as: 'claude:reviewer' });
  const selected = read(project, ['findings', 'DH-1', '--subject', 'code', '--json']);
  // Only a blocker needs an adjudication (DH-1282): an old should finding is listed as advice with the new advice.
  assert.deepEqual(selected.findings.map((f) => f.finding), ['B']);
  assert.deepEqual(selected.advice.map((f) => [f.id, f.text]).sort(), [['A', 'consider'], ['OLD', 'old obligation']]);
  assert.ok(selected.advice.every((f) => f.receipt.startsWith('receipts/DH-1/')));
  assert.equal(stageOf(project, 'DH-1'), 'REVIEW');
  const blocker = selected.findings.find((f) => f.finding === 'B');
  task(project, ['record', 'DH-1', 'adjudication', '--file', writeJsonFile(t, 'decisions.json', { subject: 'code', dispositions: [
    { receipt: blocker.receipt, finding: 'B', disposition: 'accepted' },
  ] })], { as: 'claude:coord' });
  assert.equal(stageOf(project, 'DH-1'), 'REVIEW');
  const next = commitOnTaskBranch(project, 'DH-1');
  task(project, ['record', 'DH-1', 'recheck', '--file', writeJsonFile(t, 'repair.json', { subject: 'code', head: next, findings: [], policy: 'defects-only-v1', advice: [], coverage: [{ receipt: blocker.receipt, finding: 'B', result: 'resolved' }] })], { as: 'codex:reviewer' });
  assert.equal(stageOf(project, 'DH-1'), 'VERIFY');
});

// GitHub issue 84 (DH-883); the lane candidate helpers are in backlog-helpers.mjs.
const recheckAt = (project, head, findings, coverage, as = 'claude:reviewer', fail = false) => task(project, ['record', 'DH-1', 'recheck', '--file', writeJsonFile(tmp(), `recheck-${head.slice(0, 8)}.json`, { subject: 'code', head, findings, ...(coverage && { coverage }) })], { as, fail });
const lastReceipt = (project, type) => read(project, ['history', '--task', 'DH-1', '--json']).history.filter((r) => r.type === type).at(-1).receipt;
const accept = (project, source, ...ids) => task(project, ['record', 'DH-1', 'adjudication', '--file', writeJsonFile(tmp(), 'accept.json', { subject: 'code', dispositions: ids.map((finding) => ({ receipt: source, finding, disposition: 'accepted' })) })], { as: 'claude:coord' });
const reasonsOf = (state, into) => state.gates.find((g) => g.into === into).reasons.join('\n');
// The same task derived from the receipts alone, as a release classification reads it.
const ledgerStateOf = (project) => {
  const history = read(project, ['history', '--task', 'DH-1', '--json']).history;
  const names = git(project, 'ls-tree', '-r', '--name-only', 'origin/hb/backlog').split('\n');
  return deriveTask(buildModel(new Map(names.map((name) => [name, git(project, 'show', `origin/hb/backlog:${name}`)])), new Map(history.map((r, index) => [r.receipt, { index }]))), 'DH-1', { repo: null, ledgerOnly: true });
};
const bothStates = (project) => [read(project, ['status', 'DH-1', '--json']), ledgerStateOf(project)];

test('a dropped lane candidate keeps its accepted finding owed until a descendant of the reviewed head repairs it (issue 84)', () => {
  const { project } = fixtures.at('VERIFY');
  const t = tmp();
  const owed = /accepted integration findings need independent repair evidence/;
  const check = (c) => task(project, ['integration-check', 'DH-1', '--base', c.base, '--head', c.head, '--json']);
  const reviewedHead = git(project, 'rev-parse', 'origin/hb/task/DH-1');
  // The lane's recheck found two things at its merge commit, then the lane was dropped.
  const dropped = laneCandidate(project, 'lane candidate');
  dropLane(project, dropped);
  assert.notEqual(git(project, 'rev-list', '--parents', '-n', '1', dropped.head).split(' ')[2], dropped.base);
  assert.equal(git(project, 'rev-list', '--parents', '-n', '1', dropped.head).split(' ')[2], reviewedHead);
  recheckAt(project, dropped.head, [{ id: 'F1', severity: 'should', text: 'the merge composed a wrong line' }, { id: 'F2', severity: 'should', text: 'a second point' }]);
  const source = lastReceipt(project, 'recheck');
  // The task is integrated at its reviewed head by another candidate, and its verify is recorded.
  git(project, 'checkout', '-q', 'main');
  git(project, 'pull', '-q', 'origin', 'main');
  const before = git(project, 'rev-parse', 'HEAD');
  git(project, 'merge', '-q', '--no-ff', '-m', 'integrate', 'origin/hb/task/DH-1');
  git(project, 'push', '-q', 'origin', 'main');
  const integrated = git(project, 'rev-parse', 'HEAD');
  const verify = (head, base, reviewed) => task(project, ['record', 'DH-1', 'verify', '--file', writeJsonFile(t, `v-${head.slice(0, 8)}.json`, { integrated: head, integration: 'main', range: { base, head }, reviewedHead: reviewed, checks: [{ name: 'test', exitCode: 0 }] })], { as: 'claude:coord' });
  verify(integrated, before, reviewedHead);
  // Unadjudicated findings of the abandoned candidate do not block a task that already has a verify receipt.
  for (const state of bothStates(project)) assert.equal(state.stage, 'ACCEPTANCE', JSON.stringify(state.gates));
  accept(project, source, 'F1');
  // An accepted one does, although the verify names another integrated commit of the same reviewed head; F2 stays quiet.
  for (const state of bothStates(project)) {
    assert.equal(state.stage, 'VERIFY');
    assert.match(reasonsOf(state, 'ACCEPTANCE'), owed);
    assert.match(reasonsOf(state, 'ACCEPTANCE'), new RegExp(`${source}#F1`));
    assert.doesNotMatch(reasonsOf(state, 'ACCEPTANCE'), /F2|unadjudicated/);
    assert.deepEqual(state.open.owed.map((f) => `${f.receipt}#${f.finding}`), [`${source}#F1`]);
    assert.equal(state.repairs.find((r) => r.finding === 'F1').repair, null);
  }
  const ledgerBeforeQuery = git(project, 'rev-parse', 'origin/hb/backlog');
  assert.equal(task(project, ['path-ownership', 'DH-1', 'repair.txt', '--json'], { cli: true }).paths[0].status, 'clear');
  assert.equal(task(project, ['path-ownership', 'DH-1', 'repair.txt'], { cli: true }), 'repair.txt: clear\n');
  assert.equal(git(project, 'rev-parse', 'origin/hb/backlog'), ledgerBeforeQuery);
  // A new candidate containing the reviewed head lists it as well.
  const second = laneCandidate(project, 'second candidate');
  const listed = check(second);
  assert.equal(listed.ok, false);
  assert.match(listed.problems.join('\n'), owed);
  assert.match(listed.problems.join('\n'), new RegExp(`${source}#F1`));
  // Coverage at the reviewed head itself, or at a commit that does not descend from it, is refused.
  const covered = [{ receipt: source, finding: 'F1', result: 'resolved' }];
  assert.match(recheckAt(project, reviewedHead, [], covered, 'claude:reviewer', true), /cannot prove newer descendant head/);
  assert.match(recheckAt(project, dropped.base, [], covered, 'claude:reviewer', true), /cannot prove newer descendant head/);
  // The repair on the task branch descends from the reviewed head, though no head will ever descend from the candidate.
  const repaired = commitOnTaskBranch(project, 'DH-1');
  assert.match(recheckAt(project, repaired, [], covered, 'codex:w1', true), /independent/);
  recheckAt(project, repaired, [], covered);
  const repair = lastReceipt(project, 'recheck');
  assert.deepEqual(JSON.parse(git(project, 'show', `origin/hb/backlog:${repair}`)).coverage, [{ receipt: source, finding: 'F1', result: 'resolved', sourceHead: dropped.head, head: repaired, branch: true }]);
  for (const state of bothStates(project)) {
    assert.equal(state.repairs.find((r) => r.finding === 'F1').repair.head, repaired);
    assert.deepEqual(state.open.owed, []);
    assert.doesNotMatch(reasonsOf(state, 'ACCEPTANCE'), owed);
  }
  // A candidate holding the repair lists no problem, and a verify of it reaches acceptance, here and from the ledger alone.
  const third = laneCandidate(project, 'third candidate');
  const ready = check(third);
  assert.deepEqual([ready.ok, ready.problems], [true, []]);
  git(third.wt, 'push', '-q', 'origin', 'HEAD:refs/heads/main');
  git(project, 'fetch', '-q', 'origin');
  verify(third.head, third.base, repaired);
  for (const state of bothStates(project)) assert.equal(state.stage, 'ACCEPTANCE', JSON.stringify(state.gates));
  task(project, ['accept', 'DH-1', '--channel', 'chat: accepted'], { as: 'human:robert' });
  for (const state of bothStates(project)) assert.equal(state.stage, 'DONE');
});

test('a merge that origin holds, or whose second parent the task branch never held, keeps the refusal (issue 84)', () => {
  const { project } = fixtures.at('VERIFY');
  const refused = (head, source, finding) => assert.match(recheckAt(project, head, [], [{ receipt: source, finding, result: 'resolved' }], 'claude:reviewer', true), /cannot prove newer descendant head/);
  // A merge that origin's integration branch holds is an ordinary integrated commit: a repair that does not descend from it is refused.
  const landed = laneCandidate(project, 'landed candidate');
  git(landed.wt, 'push', '-q', 'origin', 'HEAD:refs/heads/main');
  recheckAt(project, landed.head, [{ id: 'L1', severity: 'should', text: 'landed with a defect' }]);
  const held = lastReceipt(project, 'recheck');
  accept(project, held, 'L1');
  const first = commitOnTaskBranch(project, 'DH-1');
  refused(first, held, 'L1');
  // A never-pushed merge whose second parent is a side commit, not a head the task branch holds (a conflict merge
  // takes the integration head as its second parent): a descendant of that parent proves nothing for this task.
  const side = scratch(project);
  git(side.wt, 'checkout', '-q', '-b', 'side');
  fs.writeFileSync(path.join(side.wt, 'side.txt'), 'side\n');
  git(side.wt, 'add', 'side.txt');
  git(side.wt, 'commit', '-qm', 'side work');
  git(side.wt, 'checkout', '-q', '--detach', side.base);
  fs.writeFileSync(path.join(side.wt, 'main.txt'), 'main\n');
  git(side.wt, 'add', 'main.txt');
  git(side.wt, 'commit', '-qm', 'main work');
  git(side.wt, 'merge', '-q', '--no-ff', '-m', 'side merge', 'side');
  const unrelated = git(side.wt, 'rev-parse', 'HEAD');
  recheckAt(project, unrelated, [{ id: 'U1', severity: 'should', text: 'an unrelated merge' }]);
  const other = lastReceipt(project, 'recheck');
  accept(project, other, 'U1');
  git(side.wt, 'checkout', '-q', 'side');
  fs.writeFileSync(path.join(side.wt, 'side.txt'), 'side two\n');
  git(side.wt, 'commit', '-qam', 'side work two');
  refused(git(side.wt, 'rev-parse', 'HEAD'), other, 'U1');
  refused(first, other, 'U1');
  for (const state of bothStates(project)) assert.deepEqual(state.open.owed.map((f) => f.finding).sort(), ['L1', 'U1']);
});
