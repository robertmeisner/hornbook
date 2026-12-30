// DH-2251 (GitHub #275): a groom started with the task ID as the first word of its message launches as --task <ID>,
// with the rest of the message as its notes: same base, run message, actor rule and claim check.
import assert from 'node:assert/strict';
import test from 'node:test';
import * as runPreflight from '../src/run-preflight.mjs';
import * as runPrepare from '../src/run-prepare.mjs';
import { fixtures, git, setup } from './backlog-helpers.mjs';

const archon = { ...runPreflight, ...runPrepare };

// One project, its bare origin holding main and hb/backlog, and a checkout on a private branch origin lacks.
const { project } = setup(1);
git(project, 'checkout', '-q', '-b', 'claude/x');
// Through the namespace, so before DH-2251 each case fails on its own assertion rather than on a missing export.
const { preflightRun } = archon;
const groomRunTarget = (...a) => archon.groomRunTarget(...a);
const refusal = (fn) => { try { fn(); } catch (e) { return e; } throw new Error('expected a refusal'); };

test('a plain-word groom on a branch origin lacks is cut from the integration branch', () => {
  assert.equal(preflightRun(project, 'hornbook-groom', 'DH-1', { actor: 'claude:coord' }).base, 'main');
});

test('a plain-word groom gets the --task form\'s run message and actor rule', () => {
  const plain = preflightRun(project, 'hornbook-groom', 'DH-1 tighten the plan', { actor: 'claude:coord' });
  const flagged = preflightRun(project, 'hornbook-groom', 'tighten the plan', { task: 'DH-1', actor: 'claude:coord' });
  assert.equal(plain.message, flagged.message);
  assert.equal(refusal(() => preflightRun(project, 'hornbook-groom', 'DH-1 tighten the plan', {})).refusal, 'actor-missing');
});

test('a plain-word groom of a claimed task gets the --task form\'s claim check', () => {
  const p = fixtures.claimed();
  assert.match(preflightRun(p.project, 'hornbook-groom', 'DH-1', { actor: 'claude:coord', claimed: true }).message, /^DH-1\nClaimed groom: claude:coord\nRun input: /);
  const plain = refusal(() => preflightRun(p.project, 'hornbook-groom', 'DH-1', { actor: 'claude:coord' }));
  const flagged = refusal(() => preflightRun(p.project, 'hornbook-groom', '', { task: 'DH-1', actor: 'claude:coord' }));
  assert.equal(plain.refusal, 'task-claimed');
  assert.equal(plain.message, flagged.message);
});

test('groomRunTarget rewrites only a groom without a task whose message starts with an ID', () => {
  assert.deepEqual(groomRunTarget('hornbook-groom', undefined, 'DH-1 tighten the plan'), { task: 'DH-1', message: 'tighten the plan' });
  assert.deepEqual(groomRunTarget('hornbook-groom', undefined, 'DH-1'), { task: 'DH-1', message: '' });
  for (const [workflow, task, message] of [
    ['hornbook-task', undefined, 'DH-1 tighten the plan'],
    ['hornbook-groom', undefined, 'tighten DH-1'],
    ['hornbook-groom', 'DH-2', 'DH-1 tighten the plan'],
  ]) assert.deepEqual(groomRunTarget(workflow, task, message), { task, message }, `${workflow} ${task} ${message}`);
});
