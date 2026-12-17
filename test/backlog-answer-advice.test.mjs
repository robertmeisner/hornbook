import assert from 'node:assert/strict';
import test from 'node:test';
import { fixtures, run, task, tmp, writeJsonFile } from './backlog-helpers.mjs';
// Cases here change the ledger on the remote outside the project and read it at once, so no read may reuse a fetch (DH-1251).
process.env.HB_FETCH_WINDOW = '0';

// DH-2310: the PO answers a should finding hb lists as advice, and status shows it as answered instead.
const adviceFixture = () => {
  const { project } = fixtures.ready();
  task(project, ['record', 'DH-1', 'recheck', '--file', writeJsonFile(tmp(), 'r.json', { subject: 'task', findings: [{ id: 'S1', severity: 'should', text: 'which of the two stores?' }] })], { as: 'codex:rev', env: { HB_SESSION: 's-rev' } });
  const receipt = task(project, ['history', '--task', 'DH-1', '--json']).history.find((r) => r.type === 'recheck').receipt;
  return { project, receipt, ref: `${receipt}#S1` };
};
const answer = (project, ref, as, text = 'use the file store') => run(project, ['lesson', text, '--task', 'DH-1', '--answers', ref], { as });
const answers = (project) => task(project, ['history', '--task', 'DH-1', '--json']).history.filter((r) => r.type === 'answer');
const notes = (project) => task(project, ['show', 'DH-1', '--json']).sections.notes;

test('the PO answers a remark listed as advice: one answer receipt, a dated note, READY stays, and status shows it answered', () => {
  const { project, receipt, ref } = adviceFixture();
  assert.deepEqual(task(project, ['status', 'DH-1', '--json']).advice.map((f) => f.id), ['S1']);
  const done = answer(project, ref, 'human:robert');
  assert.equal(done.status, 0, done.stderr);
  const recorded = answers(project);
  assert.equal(recorded.length, 1);
  assert.match(notes(project), new RegExp(`- \\d{4}-\\d{2}-\\d{2}: PO answer to ${ref.replace(/[.#]/g, '\\$&')}: use the file store`));
  const status = task(project, ['status', 'DH-1', '--json']);
  assert.equal(status.stage, 'READY');
  assert.deepEqual(status.advice.filter((f) => f.id === 'S1'), []);
  assert.deepEqual(status.answered.map(({ receipt: r, id }) => ({ receipt: r, id })), [{ receipt, id: 'S1' }]);
  const text = task(project, ['status', 'DH-1']);
  assert.ok(text.includes(`answered by the PO: ${ref}`), text);
  assert.doesNotMatch(text, /advice, does not block/);
});

test('an unknown finding, a second answer to the same remark and a non-PO answer are refused and write nothing', () => {
  const { project, ref } = adviceFixture();
  // Before any answer the refusal of an unknown id lists the advice refs.
  const unknown = answer(project, `${ref.split('#')[0]}#S9`, 'human:robert');
  assert.notEqual(unknown.status, 0);
  assert.match(unknown.stderr, /names no open task finding/);
  assert.ok(unknown.stderr.includes(ref), unknown.stderr);
  assert.match(answer(project, ref, 'claude:coord').stderr, /only the PO/);
  assert.equal(answer(project, ref, 'human:robert').status, 0);
  const count = answers(project).length;
  const before = notes(project);
  for (const [r, as, pattern] of [[`${ref.split('#')[0]}#S9`, 'human:robert', /names no open task finding/], [ref, 'human:robert', /names no open task finding/], [ref, 'claude:coord', /only the PO/]]) {
    const res = answer(project, r, as);
    assert.notEqual(res.status, 0);
    assert.match(res.stderr, pattern);
  }
  assert.equal(answers(project).length, count);
  assert.equal(notes(project), before);
});
