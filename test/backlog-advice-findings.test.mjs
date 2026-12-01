import { test } from 'node:test';
import assert from 'node:assert/strict';
import { commitOnTaskBranch, fixtures, task, tmp, writeJsonFile } from './backlog-helpers.mjs';

// Throwaway ledgers do not need git's automatic gc or maintenance, which starts a process per commit and fetch.
Object.assign(process.env, { GIT_CONFIG_COUNT: '4', GIT_CONFIG_KEY_0: 'gc.auto', GIT_CONFIG_VALUE_0: '0', GIT_CONFIG_KEY_1: 'maintenance.auto', GIT_CONFIG_VALUE_1: 'false', GIT_CONFIG_KEY_2: 'core.fsync', GIT_CONFIG_VALUE_2: 'none', GIT_CONFIG_KEY_3: 'core.looseCompression', GIT_CONFIG_VALUE_3: '0' });

const show = (project) => task(project, ['show', 'DH-1', '--json']).derived;
const verifyReasons = (project) => show(project).gates.find((g) => g.into === 'VERIFY')?.reasons.join('\n') ?? '';
const lastReceipt = (project, type) => task(project, ['history', '--task', 'DH-1', '--json']).history.filter((r) => r.type === type).at(-1).receipt;

// A claimed task with one independent code review of its branch carrying `findings`.
function reviewed(findings) {
  const { project } = fixtures.claimed();
  const base = task(project, ['status', 'DH-1', '--json']).batchBaseline;
  const head = commitOnTaskBranch(project, 'DH-1');
  task(project, ['record', 'DH-1', 'review', '--file', writeJsonFile(tmp(), 'review.json', { base, head, findings })], { as: 'claude:reviewer' });
  return { project, source: lastReceipt(project, 'review') };
}

test('an unadjudicated should finding of a code review does not hold VERIFY', () => {
  const { project } = reviewed([{ id: 'S1', severity: 'should', text: 'a suggestion' }]);
  const derived = show(project);
  assert.doesNotMatch(verifyReasons(project), /unadjudicated material findings/);
  assert.deepEqual(derived.open.code, []);
  assert.equal(derived.stage, 'VERIFY');
});

test('a blocker still needs an adjudication and an accepted should still needs repair evidence', () => {
  const blocked = reviewed([{ id: 'B1', severity: 'blocker', text: 'broken' }]);
  assert.match(verifyReasons(blocked.project), new RegExp(`unadjudicated material findings: ${blocked.source}#B1`));
  assert.ok(show(blocked.project).open.code.some((f) => f.finding === 'B1'));

  const { project, source } = reviewed([{ id: 'S1', severity: 'should', text: 'repair this' }]);
  task(project, ['record', 'DH-1', 'adjudication', '--file', writeJsonFile(tmp(), 'accepted.json', { subject: 'code', dispositions: [{ receipt: source, finding: 'S1', disposition: 'accepted' }] })], { as: 'claude:coord' });
  assert.match(verifyReasons(project), new RegExp(`accepted findings need independent repair evidence: ${source}#S1`));
  const selection = task(project, ['findings', 'DH-1', '--subject', 'code', '--json']);
  assert.ok(selection.findings.some((f) => f.receipt === source && f.finding === 'S1'), 'an owed finding is listed for adjudication');
  assert.ok(!selection.advice.some((f) => f.receipt === source && f.id === 'S1'), 'an owed finding is not repeated as advice');
});

test('findings lists should and nit findings of a counted code review as advice', () => {
  const { project, source } = reviewed([{ id: 'S1', severity: 'should', text: 'a suggestion' }, { id: 'N1', severity: 'nit', text: 'a nit' }]);
  const selection = task(project, ['findings', 'DH-1', '--subject', 'code', '--json']);
  assert.deepEqual(selection.advice, [{ receipt: source, id: 'S1', text: 'a suggestion' }, { receipt: source, id: 'N1', text: 'a nit' }]);
  assert.deepEqual(selection.findings, []);
  assert.match(String(task(project, ['findings', 'DH-1', '--subject', 'code'])), new RegExp(`advice +${source}#N1 a nit`));
});
