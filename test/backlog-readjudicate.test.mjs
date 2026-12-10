import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { selectionOf } from '../components/backlog/lib/adjudicate.mjs';
import { commitOnTaskBranch, fixtures, git, task, tmp, writeJsonFile } from './backlog-helpers.mjs';

// One claimed task with a review finding F1 on a committed head; the helpers record each disposition.
function reviewed() {
  const { project } = fixtures.claimed();
  const t = tmp();
  const base = task(project, ['status', 'DH-1', '--json']).batchBaseline;
  const head = commitOnTaskBranch(project, 'DH-1');
  task(project, ['record', 'DH-1', 'review', '--file', writeJsonFile(t, 'review.json', { base, head, findings: [{ id: 'F1', severity: 'blocker', text: 'run the checks' }] })], { as: 'claude:reviewer' });
  const source = task(project, ['history', '--task', 'DH-1', '--json']).history.filter((r) => r.type === 'review').at(-1).receipt;
  let n = 0;
  const adjudicate = (disposition) => task(project, ['record', 'DH-1', 'adjudication', '--file', writeJsonFile(t, `adj${n++}.json`, { subject: 'code', dispositions: [{ receipt: source, finding: 'F1', disposition, ...(disposition === 'rejected' && { reason: 'the gates run the checks', evidence: ['evidence/x'] }) }] })], { as: 'claude:coord' });
  const findings = () => task(project, ['findings', 'DH-1', '--subject', 'code', '--json']).findings;
  const status = () => task(project, ['status', 'DH-1', '--json']);
  return { project, t, base, head, source, adjudicate, findings, status };
}

test('an accepted code finding with no repair evidence is offered to adjudication again, and a rejection closes it', () => {
  const { head, adjudicate, findings, status } = reviewed();
  assert.equal(findings()[0].accepted, undefined);
  adjudicate('accepted');
  assert.deepEqual(findings().map((f) => [f.finding, f.accepted, f.head]), [['F1', true, head]]);
  assert.match(JSON.stringify(status().gates), /accepted findings need independent repair evidence: \S+#F1; repair them with hb run hornbook-task --task DH-1 --as <claimant>, [^;]*; if the repair is not code, run hb run hornbook-adjudicate --task DH-1 --subject code/);
  assert.match(status().actionable.next_action, /hb run hornbook-adjudicate --task DH-1 --subject code/);
  // accepting it again leaves it owed and the gate unchanged
  adjudicate('accepted');
  assert.deepEqual(findings().map((f) => f.accepted), [true]);
  assert.equal(status().stage, 'REVIEW');
  // a later rejection closes it with no new commit
  adjudicate('rejected');
  assert.deepEqual(findings(), []);
  assert.doesNotMatch(JSON.stringify(status().gates), /need independent repair evidence/);
  assert.equal(status().stage, 'VERIFY');
  assert.equal(status().open.owed.length, 0);
});

test('a deferred finding still blocks as an open finding, not as an owed one', () => {
  const { adjudicate, findings, status } = reviewed();
  adjudicate('accepted');
  adjudicate('deferred');
  const [f] = findings();
  assert.equal(f.finding, 'F1');
  assert.equal(f.accepted, undefined);
  assert.deepEqual(status().open.owed, []);
  assert.match(JSON.stringify(status().gates), /unadjudicated material findings/);
});

test('resolved repair evidence removes the finding from the owed list', () => {
  const { project, t, source, adjudicate, findings, status } = reviewed();
  adjudicate('accepted');
  const repaired = commitOnTaskBranch(project, 'DH-1');
  task(project, ['record', 'DH-1', 'recheck', '--file', writeJsonFile(t, 'recheck.json', { subject: 'code', head: repaired, findings: [], coverage: [{ receipt: source, finding: 'F1', result: 'resolved' }] })], { as: 'claude:reviewer' });
  assert.deepEqual(findings(), []);
  assert.equal(status().stage, 'VERIFY');
});

test('off-branch resolved coverage leaves a branch-gate finding selectable for rejection', () => {
  const { project, t, head, source, adjudicate, findings, status } = reviewed();
  adjudicate('accepted');
  // The recheck descends from the finding, but is on neither the task nor integration branch.
  git(project, 'checkout', '-q', '-b', 'off-branch', head);
  fs.writeFileSync(path.join(project, 'off-branch.txt'), 'unrelated repair\n');
  git(project, 'add', 'off-branch.txt');
  git(project, 'commit', '-qm', 'off-branch repair');
  const otherHead = git(project, 'rev-parse', 'HEAD');
  task(project, ['record', 'DH-1', 'recheck', '--file', writeJsonFile(t, 'off-branch.json', {
    subject: 'code', head: otherHead, findings: [], coverage: [{ receipt: source, finding: 'F1', result: 'resolved' }],
  })], { as: 'claude:reviewer' });
  assert.match(JSON.stringify(status().gates), /accepted findings need independent repair evidence/);
  assert.deepEqual(findings().map((f) => [f.receipt, f.finding, f.accepted]), [[source, 'F1', true]]);
  adjudicate('rejected');
  assert.deepEqual(findings(), []);
  assert.doesNotMatch(JSON.stringify(status().gates), /need independent repair evidence/);
  assert.equal(status().stage, 'VERIFY');
  assert.equal(git(project, 'rev-parse', 'HEAD'), otherHead);
});

test('selectionOf adds owed entries to the open code findings once, and leaves task findings alone', () => {
  const open = { task: [{ receipt: 'a', finding: 'T1' }], code: [{ receipt: 'r', finding: 'F1' }], owed: [{ receipt: 'r', finding: 'F1', accepted: true }, { receipt: 'r', finding: 'F2', accepted: true }] };
  assert.deepEqual(selectionOf({ open }, 'code').map((e) => `${e.finding}${e.accepted ? '*' : ''}`), ['F1', 'F2*']);
  assert.equal(selectionOf({ open }, 'task'), open.task);
});
