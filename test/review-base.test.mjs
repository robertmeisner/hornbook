// A review counts only from its task's batch baseline. hb knows that commit: a review file may leave it out, a review of
// another range is told that it does not count, and the texts a reviewer reads name it.
import assert from 'node:assert/strict';
import test from 'node:test';
import { fixtures, git, run, stageOf, task, tmp, writeJsonFile } from './backlog-helpers.mjs';

// A task branch that merged a newer main: the range a reviewer reads, origin/main...origin/hb/task/DH-1, starts after the batch baseline.
function merged() {
  const { project } = fixtures.at('REVIEW');
  const batch = task(project, ['status', 'DH-1', '--json']).batchBaseline;
  git(project, 'checkout', '-q', '--detach', 'origin/main');
  git(project, 'commit', '-q', '--allow-empty', '-m', 'main moves on');
  git(project, 'push', '-q', 'origin', 'HEAD:main');
  git(project, 'checkout', '-q', '--detach', 'origin/hb/task/DH-1');
  git(project, 'merge', '-q', '--no-ff', '-m', 'merge main', 'origin/main');
  git(project, 'push', '-q', 'origin', 'HEAD:hb/task/DH-1');
  const [start, head] = [git(project, 'merge-base', 'origin/main', 'HEAD'), git(project, 'rev-parse', 'HEAD')];
  assert.notEqual(start, batch);
  return { project, batch, start, head };
}
const record = (project, review, ...args) => run(project, ['record', 'DH-1', 'review', '--file', writeJsonFile(tmp(), 'review.json', review), ...args], { as: 'claude:reviewer' });

test('a review file without a base takes the batch baseline and counts', () => {
  for (const none of [{}, { base: '' }, { base: null }]) {
    const { project, batch, head } = merged();
    const note = `the file names no base, so it is recorded as a review of the whole change since ${batch}, the commit DH-1 was claimed on`;
    const json = 'base' in none;
    const res = record(project, { ...none, head, findings: [] }, ...(json ? ['--json'] : []));
    assert.equal(res.status, 0, res.stderr);
    if (json) assert.equal(JSON.parse(res.stdout).note, note);
    else assert.equal(res.stdout.split('\n')[0], `recorded review for DH-1: ${note}`);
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
  assert.match(JSON.parse(record(project, { base: start, head, findings: [] }, '--json').stdout).note, /^it does not count for this batch/);
  assert.match(record(project, { base: batch, head, findings: [] }).stdout, /^recorded review for DH-1\n/);
  assert.equal(stageOf(project, 'DH-1'), 'VERIFY');
});

test('a missing head, and a missing base on a task nobody claimed, stay errors', () => {
  assert.match(record(fixtures.at('REVIEW').project, { findings: [] }).stderr, /missing head/);
  assert.match(record(fixtures.ready().project, { head: '1'.repeat(40), findings: [] }).stderr, /missing base/);
});

test('hb task status names the batch baseline of a claimed task', () => {
  const { project } = fixtures.at('REVIEW');
  assert.ok(task(project, ['status', 'DH-1']).split('\n').includes(`batch baseline: ${task(project, ['status', 'DH-1', '--json']).batchBaseline}`));
  assert.doesNotMatch(task(fixtures.ready().project, ['status', 'DH-1']), /batch baseline/);
});
