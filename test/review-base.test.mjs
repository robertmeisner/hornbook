// A review counts only from its task's batch baseline. hb knows that commit: a review file may leave it out, a review of
// another range is told that it does not count, and the texts a reviewer reads name it.
import assert from 'node:assert/strict';
import test from 'node:test';
import { advance, fixtures, git, ledgerTip, run, stageOf, task, tmp, writeJsonFile } from './backlog-helpers.mjs';

// A task branch that merged a newer main: the range a reviewer reads, origin/main...origin/hb/task/DH-1, starts after the batch baseline.
function merged() {
  const { project, remote } = fixtures.at('REVIEW');
  const batch = task(project, ['status', 'DH-1', '--json']).batchBaseline;
  git(project, 'checkout', '-q', '--detach', 'origin/main');
  git(project, 'commit', '-q', '--allow-empty', '-m', 'main moves on');
  git(project, 'push', '-q', 'origin', 'HEAD:main');
  git(project, 'checkout', '-q', '--detach', 'origin/hb/task/DH-1');
  git(project, 'merge', '-q', '--no-ff', '-m', 'merge main', 'origin/main');
  git(project, 'push', '-q', 'origin', 'HEAD:hb/task/DH-1');
  const [start, head] = [git(project, 'merge-base', 'origin/main', 'HEAD'), git(project, 'rev-parse', 'HEAD')];
  assert.notEqual(start, batch);
  return { project, remote, batch, start, head };
}
const record = (project, review, { as = 'claude:reviewer', json = false, dry = false } = {}) => run(project,
  ['record', 'DH-1', 'review', '--file', writeJsonFile(tmp(), 'review.json', review), ...(json ? ['--json'] : []), ...(dry ? ['--dry-run'] : [])], { as });
function reviewFile(remote, ledger) {
  const file = git(remote, 'diff-tree', '--no-commit-id', '--name-only', '--diff-filter=A', '-r', ledger, '--', 'receipts/DH-1');
  assert.match(file, /^receipts\/DH-1\/[^/]+-review-[^/]+\.json$/);
  return file;
}

test('a review file without a base takes the batch baseline and counts', () => {
  for (const none of [{}, { base: '' }, { base: null }]) {
    const { project, remote, batch, head } = merged();
    const note = `the file names no base, so it is recorded as a review of the whole change since ${batch}, the commit DH-1 was claimed on`;
    const json = 'base' in none;
    const findings = [{ id: 'N1', severity: 'nit', text: 'Keep the marigold caption private' }];
    const res = record(project, { ...none, head, findings }, { json });
    assert.equal(res.status, 0, res.stderr);
    assert.doesNotMatch(res.stdout + res.stderr, /marigold|"findings"/);
    const ledger = ledgerTip(remote);
    const receipt = reviewFile(remote, ledger);
    if (json) assert.deepEqual(JSON.parse(res.stdout), { id: 'DH-1', type: 'review', ledger, note, receipt });
    else {
      const [answer, path, next] = res.stdout.split('\n');
      assert.equal(answer, `recorded review for DH-1: ${note}`);
      assert.equal(path, `receipt: ${receipt}`);
      assert.match(next, /^next: /);
    }
    assert.equal(stageOf(project, 'DH-1'), 'VERIFY', JSON.stringify(none));
  }
});

test('a review of another range is recorded, and the answer says it does not count and names the base and head that do', () => {
  const { project, batch, start, head } = merged();
  const res = record(project, { base: start, head, findings: [] });
  assert.equal(res.status, 0, res.stderr);
  const [answer, ...next] = res.stdout.split('\n');
  assert.ok(answer.startsWith(`recorded review for DH-1, but it does not count for this batch: its base is ${start}, and DH-1 was claimed on ${batch}.`), answer);
  assert.ok(next.some((l) => l.startsWith('next: DH-1 needs an independent review') && l.endsWith(`; base ${batch}, head ${head}`)), res.stdout);
  assert.equal(stageOf(project, 'DH-1'), 'REVIEW');
  assert.equal(task(project, ['history', 'DH-1', '--json']).history.filter((r) => r.type === 'review').length, 1, 'hb task direct reads such a review');
  assert.match(JSON.parse(record(project, { base: start, head, findings: [] }, { json: true }).stdout).note, /^it does not count for this batch/);
  assert.match(record(project, { base: batch, head, findings: [] }).stdout, /^recorded review for DH-1\n/);
  assert.equal(stageOf(project, 'DH-1'), 'VERIFY');
});

test('a saved review by a claimant or run implementer needs an independent reviewer of the same change', () => {
  const { project, remote } = fixtures.claimed();
  advance(project, 'DH-1', 'REVIEW', { runs: false });
  const { batchBaseline: base, inputs: { taskBranch: head }, claim } = task(project, ['status', 'DH-1', '--json']);
  const review = { base, head, findings: [] };
  const dry = record(project, review, { as: claim.actor.id, dry: true });
  assert.equal(dry.status, 0, dry.stderr);
  assert.doesNotMatch(dry.stderr, /saved|independent/i);
  const save = (as, stage) => {
    const res = record(project, review, { as, json: true });
    assert.equal(res.status, 0, res.stderr);
    const ledger = ledgerTip(remote);
    const file = reviewFile(remote, ledger);
    assert.deepEqual(JSON.parse(res.stdout), { id: 'DH-1', type: 'review', ledger, receipt: file });
    assert.equal(stageOf(project, 'DH-1'), stage);
    const { at, harness, caller, actor, ...data } = JSON.parse(git(remote, 'show', `${ledger}:${file}`));
    assert.equal(actor.id, as);
    assert.deepEqual(data, { ...review, type: 'review', task: 'DH-1', role: 'reviewer' });
    return res.stderr;
  };
  const claimant = 'codex:runner', builder = 'claude:builder';
  const notes = [save(claim.actor.id, 'REVIEW')];
  const evidence = { run: 'run-1', head, verdict: 'pass', claimant, implementers: [builder] };
  task(project, ['record', 'DH-1', 'run', '--file', writeJsonFile(tmp(), 'run.json', evidence)], { as: 'claude:coord' });
  notes.push(save(claimant, 'REVIEW'), save(builder, 'REVIEW'));
  assert.equal(save('claude:reviewer', 'VERIFY'), '');
  assert.deepEqual(notes, [claim.actor.id, claimant, builder].map((as) =>
    `note: DH-1: saved the review by ${as}. It cannot count as independent because ${as} helped implement this change. A separate reviewer must review the same change and record it under their own identity.\n`));
});

test('a missing head, and a missing base on a task nobody claimed, stay errors', () => {
  const missing = record(fixtures.at('REVIEW').project, { findings: [] }, { as: 'codex:w1' });
  assert.equal(missing.status, 1);
  assert.equal(missing.stdout, '');
  assert.match(missing.stderr, /missing head/);
  assert.doesNotMatch(missing.stderr, /saved|independent|recorded review|receipt: receipts\/|"receipt"/i);
  assert.match(record(fixtures.ready().project, { head: '1'.repeat(40), findings: [] }).stderr, /missing base/);
});

test('hb task status names the batch baseline of a claimed task', () => {
  const { project } = fixtures.at('REVIEW');
  assert.ok(task(project, ['status', 'DH-1']).split('\n').includes(`batch baseline: ${task(project, ['status', 'DH-1', '--json']).batchBaseline}`));
  assert.doesNotMatch(task(fixtures.ready().project, ['status', 'DH-1']), /batch baseline/);
});
