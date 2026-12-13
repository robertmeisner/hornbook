// A recheck of an integration candidate is recorded before any verify receipt exists; its material findings must be
// open (adjudicable) then, or `hb integrate` refuses them forever (DH-297, 2026-11-09). Once a verify receipt exists,
// ACCEPTANCE weighs only the covering recheck, so a recheck of an abandoned attempt never blocks a finished task.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { buildModel, deriveTask } from '../components/backlog/lib/state.mjs';
import { commitOnTaskBranch, fixtures, git, task, tmp, writeJsonFile } from './backlog-helpers.mjs';

describe('candidate rechecks before verify', () => {
  test('material findings of a candidate recheck are open code findings until a verify receipt exists', () => {
    const { project } = fixtures.at('VERIFY');
    const t = tmp();
    git(project, 'checkout', '-q', 'main');
    git(project, 'pull', '-q', 'origin', 'main');
    git(project, 'merge', '-q', '--no-ff', '-m', 'candidate DH-1', 'origin/hb/task/DH-1');
    const candidate = git(project, 'rev-parse', 'HEAD');
    git(project, 'reset', '-q', '--hard', 'origin/main');
    task(project, ['record', 'DH-1', 'recheck', '--file', writeJsonFile(t, 'c.json', { subject: 'code', head: candidate, findings: [{ id: 'F1', severity: 'blocker', text: 'the merge drops a guard' }] })], { as: 'claude:reviewer' });
    const open = task(project, ['findings', 'DH-1', '--subject', 'code', '--json']).findings;
    assert.deepEqual(open.map((f) => f.finding), ['F1']);
    const row = task(project, ['history', 'DH-1', '--json']).history.find((r) => r.receipt === open[0].receipt);
    assert.equal(row.subject, 'code');
    assert.equal(row.head, candidate);
    const s = task(project, ['status', 'DH-1', '--json']);
    assert.equal(s.stage, 'VERIFY');
    assert.match(s.gates.find((g) => g.into === 'ACCEPTANCE').reasons.join(' '), /unadjudicated material findings in integration rechecks: .*#F1/);
  });
});

test('independent descendant coverage resolves a new-policy blocker and a later unresolved result reopens it', () => {
  const { project } = fixtures.claimed();
  const t = tmp();
  const state = () => task(project, ['status', 'DH-1', '--json']);
  const base = state().batchBaseline;
  const first = commitOnTaskBranch(project, 'DH-1');
  task(project, ['record', 'DH-1', 'review', '--file', writeJsonFile(t, 'review.json', { base, head: first, policy: 'defects-only-v1', advice: [{ id: 'A', text: 'advice' }], findings: [{ id: 'B', severity: 'blocker', text: 'broken' }] })], { as: 'claude:reviewer' });
  const source = task(project, ['history', '--task', 'DH-1', '--json']).history.filter((r) => r.type === 'review').at(-1).receipt;
  const recheck = (head, result) => task(project, ['record', 'DH-1', 'recheck', '--file', writeJsonFile(t, 'recheck.json', { subject: 'code', head, findings: [], coverage: [{ receipt: source, finding: 'B', result }] })], { as: 'claude:reviewer' });
  assert.equal(state().stage, 'REVIEW');
  recheck(commitOnTaskBranch(project, 'DH-1'), 'resolved');
  assert.equal(state().stage, 'VERIFY');
  assert.equal(task(project, ['findings', 'DH-1', '--subject', 'code', '--json']).advice[0].id, 'A');
  const history = task(project, ['history', '--task', 'DH-1', '--json']).history;
  const names = git(project, 'ls-tree', '-r', '--name-only', 'origin/hb/backlog').split('\n');
  const files = new Map(names.map((name) => [name, git(project, 'show', `origin/hb/backlog:${name}`)]));
  const order = new Map(history.map((r, index) => [r.receipt, { index }]));
  const recheckFile = history.filter((r) => r.type === 'recheck').at(-1).receipt;
  const recorded = JSON.parse(files.get(recheckFile));
  const check = (change) => {
    const copy = new Map(files);
    const receipt = structuredClone(recorded);
    change(receipt, copy);
    copy.set(recheckFile, JSON.stringify(receipt));
    return deriveTask(buildModel(copy, order), 'DH-1', { repo: null, ledgerOnly: true }).open.code.some((f) => f.receipt === source && f.finding === 'B');
  };
  assert.equal(check(() => {}), false);
  for (const change of [
    (r) => { delete r.coverage; },
    (r) => { r.coverage[0].finding = 'other'; },
    (r) => { r.coverage[0].receipt = 'other'; },
    (r) => { r.coverage[0].sourceHead = 'other'; },
    (r) => { r.coverage[0].result = 'invalid'; },
    (r) => { r.head = r.coverage[0].head = r.coverage[0].sourceHead; },
    (r) => { r.actor.id = history.find((h) => h.type === 'claim').actor.id; },
    (r, copy) => { const review = JSON.parse(copy.get(source)); delete review.policy; delete review.advice; copy.set(source, JSON.stringify(review)); },
  ]) assert.equal(check(change), true);
  recheck(commitOnTaskBranch(project, 'DH-1'), 'unresolved');
  assert.equal(state().stage, 'REVIEW');
  task(project, ['record', 'DH-1', 'adjudication', '--file', writeJsonFile(t, 'deferred.json', { subject: 'code', dispositions: [{ receipt: source, finding: 'B', disposition: 'deferred' }] })], { as: 'claude:coord' });
  recheck(commitOnTaskBranch(project, 'DH-1'), 'resolved');
  assert.equal(state().stage, 'REVIEW');
  assert.equal(state().open.code.find((f) => f.finding === 'B').deferred, true);
});
