// A repair made only in the task record, verified by an independent code recheck at the finding's own head (DH-884).
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildModel, deriveTask } from '../components/backlog/lib/state.mjs';
import { commitOnTaskBranch, dropLane, fixtures, git, laneCandidate, ledgerTip, run, task, tmp, writeJsonFile } from './backlog-helpers.mjs';

const history = (p) => task(p, ['history', '--task', 'DH-1', '--json']).history;
const lastReceipt = (p, type) => history(p).filter((r) => r.type === type).at(-1).receipt;
const blob = (p, file) => spawnSync('git', ['cat-file', 'blob', `origin/hb/backlog:${file}`], { cwd: p, windowsHide: true }).stdout;
const evidenceOf = (p, file) => ({ path: file, sha256: createHash('sha256').update(blob(p, file)).digest('hex') });
function refused(p, args, as) {
  const res = run(p, args, { as });
  assert.notEqual(res.status, 0);
  assert.equal(res.stdout, '');
  assert.doesNotMatch(res.stderr, /recorded (review|recheck) for|receipt: receipts\/|"receipt"/);
  return res.stderr;
}
const recheckAt = (p, head, coverage, as = 'claude:reviewer', fail = false) => {
  const args = ['record', 'DH-1', 'recheck', '--file', writeJsonFile(tmp(), `recheck-${head.slice(0, 8)}.json`, { subject: 'code', head, findings: [], coverage })];
  return fail ? refused(p, args, as) : task(p, args, { as });
};
// Exact blob text, since a receipt's hash is the sha256 of its file.
const ledgerFiles = (p) => new Map(git(p, 'ls-tree', '-r', '--name-only', 'origin/hb/backlog').split('\n').map((name) => [name, blob(p, name).toString('utf8')]));
// The task derived from the receipts alone, as a release classification reads it; `edit` may rewrite a receipt first.
const ledgerStateOf = (p, edit) => {
  const files = ledgerFiles(p);
  edit?.(files);
  return deriveTask(buildModel(files, new Map(history(p).map((r, index) => [r.receipt, { index }]))), 'DH-1', { repo: null, ledgerOnly: true });
};
const bothStates = (p) => [task(p, ['status', 'DH-1', '--json']), ledgerStateOf(p)];
const repairOf = (state, finding) => state.repairs.find((r) => r.finding === finding).repair;
const reasons = (state) => state.gates.find((g) => g.into === 'VERIFY').reasons.join('\n');
const OWED = /accepted findings need independent repair evidence/;

test('an independent recheck at the finding\'s own head repairs it from record evidence, with no commit (DH-884)', () => {
  const { project: p, remote } = fixtures.claimed();
  const base = task(p, ['status', 'DH-1', '--json']).batchBaseline;
  const first = commitOnTaskBranch(p, 'DH-1');
  const { receipt: source } = task(p, ['record', 'DH-1', 'review', '--json', '--file', writeJsonFile(tmp(), 'review.json', { base, head: first, findings: [
    { id: 'F1', severity: 'blocker', text: 'the code differs from a criterion' }, { id: 'F3', severity: 'blocker', text: 'a point declined' }] })], { as: 'claude:reviewer' });
  assert.ok(source, 'record must return the review receipt for adjudication');
  task(p, ['record', 'DH-1', 'adjudication', '--file', writeJsonFile(tmp(), 'decide.json', { subject: 'code', dispositions: [
    { receipt: source, finding: 'F1', disposition: 'accepted' }, { receipt: source, finding: 'F3', disposition: 'rejected' }] })], { as: 'claude:coord' });
  // The repair is in the record: a receipt written after the adjudication.
  const draft = task(p, ['record', 'DH-1', 'draft', '--json', '--file', writeJsonFile(tmp(), 'draft.json', {})], { as: 'claude:coord' });
  const evidence = evidenceOf(p, lastReceipt(p, 'draft'));
  assert.equal(draft.receipt, evidence.path);
  const owed = { receipt: source, finding: 'F1', result: 'resolved', evidence };
  for (const state of bothStates(p)) {
    assert.match(reasons(state), OWED);
    assert.equal(repairOf(state, 'F1'), null);
  }

  // Criterion 4 and 5: nothing is recorded for any of these, and the message names why.
  const refuse = (coverage, pattern, as) => {
    const tip = ledgerTip(remote);
    assert.match(recheckAt(p, first, [coverage], as, true), pattern);
    assert.equal(ledgerTip(remote), tip, 'nothing is recorded');
  };
  const { evidence: _none, ...bare } = owed;
  refuse(bare, /cannot prove newer descendant head.*naming record evidence: none is named/);
  refuse({ ...owed, evidence: { ...evidence, sha256: '0'.repeat(64) } }, /differs from the ledger's content/);
  refuse({ ...owed, evidence: { path: 'receipts/DH-1/nope.json', sha256: evidence.sha256 } }, /is not a receipt the ledger holds/);
  refuse({ ...owed, evidence: evidenceOf(p, source) }, /was recorded before the accepting adjudication/);
  refuse({ ...owed, finding: 'F3' }, /no accepting adjudication/);
  refuse(owed, /independent/, 'codex:w1');
  // Only a code recheck records it, not a review.
  const tip = ledgerTip(remote);
  assert.match(refused(p, ['record', 'DH-1', 'review', '--file', writeJsonFile(tmp(), 'again.json', { base, head: first, findings: [], coverage: [owed] })], 'claude:reviewer'), /only a code recheck may record it/);
  assert.equal(ledgerTip(remote), tip, 'nothing is recorded');
  // Record evidence never stands in for a newer descendant at another head.
  assert.match(recheckAt(p, base, [owed], 'claude:reviewer', true), /cannot prove newer descendant head/);

  // An unresolved result with the same evidence is recorded and leaves the finding owed.
  recheckAt(p, first, [{ ...owed, result: 'unresolved' }]);
  for (const state of bothStates(p)) {
    assert.match(reasons(state), OWED);
    assert.equal(repairOf(state, 'F1'), null);
    assert.deepEqual(state.open.owed.map((f) => f.finding), ['F1']);
  }

  // The resolved result repairs it, from the Git and from the ledger alone, and the branch gets no commit.
  const branch = git(p, 'rev-parse', 'origin/hb/task/DH-1');
  recheckAt(p, first, [owed]);
  const recorded = JSON.parse(blob(p, lastReceipt(p, 'recheck')).toString('utf8'));
  assert.deepEqual(recorded.coverage, [{ receipt: source, finding: 'F1', result: 'resolved', sourceHead: first, head: first, evidence, branch: true }]);
  for (const state of bothStates(p)) {
    assert.equal(repairOf(state, 'F1').head, first);
    assert.deepEqual(state.open.owed, []);
    assert.doesNotMatch(reasons(state), OWED);
    assert.equal(state.stage, 'VERIFY');
  }
  assert.equal(git(p, 'rev-parse', 'origin/hb/task/DH-1'), branch);
  assert.equal(branch, first);

  // The derivation checks the evidence itself: a recorded entry whose hash, or whose receipt's time, no longer holds repairs nothing.
  const rewrite = (change) => ledgerStateOf(p, (files) => {
    const file = lastReceipt(p, 'recheck');
    const receipt = JSON.parse(files.get(file));
    change(receipt.coverage[0]);
    files.set(file, JSON.stringify(receipt));
  });
  assert.equal(repairOf(rewrite((c) => { c.evidence = { ...evidence, sha256: '1'.repeat(64) }; }), 'F1'), null);
  assert.equal(repairOf(rewrite((c) => { c.evidence = evidenceOf(p, source); }), 'F1'), null);
  assert.equal(repairOf(rewrite((c) => { delete c.evidence; }), 'F1'), null);
});

// DH-883 leaves the repair proof of a dropped lane candidate to a descendant of its reviewed head: record evidence at the
// candidate's own head, which no task branch or integration branch holds, does not stand in for it.
test('record evidence at a dropped lane candidate\'s own head repairs nothing (DH-884, DH-883)', () => {
  const { project: p, remote } = fixtures.at('VERIFY');
  const t = tmp();
  const record = (type, as, data) => task(p, ['record', 'DH-1', type, '--file', writeJsonFile(t, `${type}.json`, data)], { as });
  const lane = laneCandidate(p, 'lane candidate');
  dropLane(p, lane);
  record('recheck', 'claude:reviewer', { subject: 'code', head: lane.head, findings: [{ id: 'F1', severity: 'should', text: 'the merge composed a wrong line' }, { id: 'F2', severity: 'should', text: 'a second point' }] });
  const source = lastReceipt(p, 'recheck');
  for (const finding of ['F1', 'F2']) record('adjudication', 'claude:coord', { subject: 'code', dispositions: [{ receipt: source, finding, disposition: 'accepted' }] });
  // Any receipt of the task recorded after the adjudication, here the last one, is exact record evidence.
  const covered = { receipt: source, finding: 'F1', result: 'resolved', evidence: evidenceOf(p, lastReceipt(p, 'adjudication')) };
  const owed = (state) => { assert.equal(repairOf(state, 'F1'), null); assert.deepEqual(state.open.owed.map((f) => f.finding), ['F1', 'F2']); };

  const tip = ledgerTip(remote);
  assert.match(recheckAt(p, lane.head, [covered], 'claude:reviewer', true), /cannot prove newer descendant head.*dropped lane candidate/);
  assert.equal(ledgerTip(remote), tip, 'nothing is recorded');
  recheckAt(p, lane.head, []);
  for (const state of bothStates(p)) owed(state);

  // A receipt that holds the entry anyway, written by hand or by an earlier release, repairs nothing from the receipts alone.
  owed(ledgerStateOf(p, (files) => {
    const file = lastReceipt(p, 'recheck');
    files.set(file, JSON.stringify({ ...JSON.parse(files.get(file)), coverage: [{ ...covered, sourceHead: lane.head, head: lane.head }] }));
  }));

  // The repair is a descendant of the reviewed head, as before.
  const repaired = commitOnTaskBranch(p, 'DH-1');
  recheckAt(p, repaired, [{ receipt: source, finding: 'F1', result: 'resolved' }]);
  for (const state of bothStates(p)) assert.equal(repairOf(state, 'F1').head, repaired);
});
