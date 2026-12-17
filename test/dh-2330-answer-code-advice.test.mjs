import assert from 'node:assert/strict';
import test from 'node:test';
import { commitOnTaskBranch, fixtures, run, task, tmp, writeJsonFile } from './backlog-helpers.mjs';
// Cases here change the ledger on the remote outside the project and read it at once, so no read may reuse a fetch (DH-1251).
process.env.HB_FETCH_WINDOW = '0';

// DH-2330: --answers answers task advice (the reported grill case) and refuses code advice with a message that says
// code advice needs no answer and names the plain lesson form, writing nothing.
const answer = (project, ref) => run(project, ['lesson', 'handled in the next task', '--task', 'DH-1', '--answers', ref], { as: 'human:robert' });
const history = (project) => task(project, ['history', '--task', 'DH-1', '--json']).history;
const answers = (project) => history(project).filter((r) => r.type === 'answer').length;
const notes = (project) => task(project, ['show', 'DH-1', '--json']).sections.notes;

test('the reported case: a grill should finding listed as advice is answered and then listed as answered', () => {
  const { project } = fixtures.ready();
  task(project, ['record', 'DH-1', 'grill', '--file', writeJsonFile(tmp(), 'g.json', { findings: [{ id: 'S1', severity: 'should', text: 'which of the two stores?' }] })], { as: 'codex:rev', env: { HB_SESSION: 's-rev' } });
  const receipt = history(project).filter((r) => r.type === 'grill').at(-1).receipt;
  assert.deepEqual(task(project, ['status', 'DH-1', '--json']).advice.map((f) => `${f.receipt}#${f.id}`), [`${receipt}#S1`]);
  const done = answer(project, `${receipt}#S1`);
  assert.equal(done.status, 0, done.stderr);
  assert.deepEqual(task(project, ['status', 'DH-1', '--json']).answered.map((f) => `${f.receipt}#${f.id}`), [`${receipt}#S1`]);
});

test('a code review should finding and a defects-only review advice entry are refused with the plain lesson form, writing nothing', () => {
  const { project } = fixtures.claimed();
  const base = task(project, ['status', 'DH-1', '--json']).batchBaseline;
  const head = commitOnTaskBranch(project, 'DH-1');
  const review = (body) => {
    task(project, ['record', 'DH-1', 'review', '--file', writeJsonFile(tmp(), 'review.json', { base, head, ...body })], { as: 'claude:reviewer' });
    return history(project).filter((r) => r.type === 'review').at(-1).receipt;
  };
  const should = `${review({ findings: [{ id: 'S1', severity: 'should', text: 'a suggestion' }] })}#S1`;
  const entry = `${review({ policy: 'defects-only-v1', findings: [], advice: [{ id: 'A1', text: 'an aside' }] })}#A1`;
  const listed = task(project, ['findings', 'DH-1', '--subject', 'code', '--json']).advice.map((f) => `${f.receipt}#${f.id}`);
  assert.ok(listed.includes(should) && listed.includes(entry), listed.join(', '));
  const count = answers(project);
  const before = notes(project);
  for (const ref of [should, entry]) {
    const res = answer(project, ref);
    assert.notEqual(res.status, 0, ref);
    assert.match(res.stderr, /code advice needs no answer/, ref);
    assert.ok(res.stderr.includes('hb task lesson "<text>" --task DH-1'), res.stderr);
  }
  assert.equal(answers(project), count);
  assert.equal(notes(project), before);
});
