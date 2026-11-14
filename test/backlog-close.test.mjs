// The PO closes a task for good, one or several in one write: its stage is CLOSED with a kind and a reason, it leaves
// list, next and the brief's open counts, takes no claim or approval, and returns to its stage when reopened (DH-683).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { git, makeReady, refine, setup, stageOf, task, taskPath } from './backlog-helpers.mjs';

const PO = 'human:robert';
const close = (project, ids, extra = [], opts = { as: PO }) => task(project, ['close', ...ids, ...extra], opts);
const statusField = (project, id) => fs.readFileSync(taskPath(project, id), 'utf8').match(/^status: (.*)$/m)[1];
const ledgerCommits = (project) => { git(project, 'fetch', '-q', 'origin'); return Number(git(project, 'rev-list', '--count', 'origin/hb/backlog')); };

test('a closed task is at CLOSED with its kind and reason, takes no claim or approval, and reopens at the stage it had', () => {
  const { project } = setup(1);
  makeReady(project, 'DH-1');
  assert.equal(close(project, ['DH-1'], ['--kind', 'not-a-fit', '--reason', 'It does not serve the goals of the project.']),
    'closed DH-1 as not-a-fit\nnext: to bring it back at the stage it had: hb task reopen DH-1 --channel "<the PO\'s words and where>" --as human:robert\n');

  const closed = task(project, ['status', 'DH-1', '--json']);
  assert.equal(closed.stage, 'CLOSED');
  assert.deepEqual({ kind: closed.closed.kind, reason: closed.closed.reason, from: closed.closed.from, by: closed.closed.by },
    { kind: 'not-a-fit', reason: 'It does not serve the goals of the project.', from: 'READY', by: PO });
  assert.ok(closed.gates.every((g) => !g.ok && /^DH-1 is closed \(not-a-fit\)/.test(g.reasons[0])));
  assert.equal(statusField(project, 'DH-1'), 'CLOSED');
  assert.match(task(project, ['status', 'DH-1']), /^DH-1 CLOSED\n[^]*closed as not-a-fit by human:robert at \S+: It does not serve the goals of the project\. \(it was READY; reopen: hb task reopen DH-1 /);
  assert.match(task(project, ['show', 'DH-1']), /^DH-1 CLOSED$/m);
  assert.equal(task(project, ['show', 'DH-1', '--json']).derived.stage, 'CLOSED');

  // Nothing moves a closed task but its reopening.
  assert.match(task(project, ['claim', 'DH-1'], { as: 'codex:w1', fail: true }), /DH-1 is closed \(not-a-fit\); its PO reopens it with hb task reopen DH-1/);
  assert.match(task(project, ['ready', 'DH-1', '--channel', 'chat: approve'], { as: PO, fail: true }), /DH-1 is closed; a PO decision counts only after hb task reopen DH-1/);
  assert.match(close(project, ['DH-1'], ['--kind', 'obsolete', '--reason', 'Again.'], { as: PO, fail: true }), /DH-1 is already closed \(not-a-fit\)/);
  assert.equal(stageOf(project, 'DH-1'), 'CLOSED');

  assert.equal(task(project, ['reopen', 'DH-1', '--channel', 'chat: "we want it after all"'], { as: PO }), ['reopened DH-1 READY', 'next: DH-1 is READY for its implementer (pool:agents): hb task claim DH-1 --as <an implementer>',
    'next: or, if the project will not do it, close it (kind declined, duplicate with --of <id>, obsolete or not-a-fit; hb task reopen brings it back):',
    'next: hb task close DH-1 --kind declined --reason "<one sentence>" --as human:robert', ''].join('\n'));
  const reopened = task(project, ['status', 'DH-1', '--json']);
  assert.equal(reopened.stage, 'READY');
  assert.equal(reopened.closed, undefined);
  assert.equal(statusField(project, 'DH-1'), 'READY');
  assert.match(task(project, ['reopen', 'DH-1', '--channel', 'chat: again'], { as: PO, fail: true }), /DH-1 is not closed/);
  task(project, ['claim', 'DH-1'], { as: 'codex:w1' });
  assert.equal(stageOf(project, 'DH-1'), 'IMPLEMENTING');
  // Work in progress is not closed.
  assert.match(close(project, ['DH-1'], ['--kind', 'obsolete', '--reason', 'Too late.'], { as: PO, fail: true }), /DH-1 is IMPLEMENTING, claimed by codex:w1; only a task before implementation with no claim is closed/);
});

test('only the PO or a delegate it recorded closes and reopens', () => {
  const { project } = setup(2);
  const refusal = /claude:coord may not close DH-1; only the PO \(human:robert\) or a delegate it recorded may/;
  assert.match(close(project, ['DH-1'], ['--kind', 'declined', '--reason', 'No.'], { as: 'claude:coord', fail: true }), refusal);
  // One task the actor may not close refuses the whole command.
  task(project, ['delegate', 'DH-2', '--role', 'po', '--delegate', 'claude:coord', '--channel', 'chat: "close it for me"'], { as: PO });
  assert.match(close(project, ['DH-2', 'DH-1'], ['--kind', 'declined', '--reason', 'No.'], { as: 'claude:coord', fail: true }), refusal);
  assert.deepEqual([stageOf(project, 'DH-1'), stageOf(project, 'DH-2')], ['REFINING', 'REFINING']);
  close(project, ['DH-2'], ['--kind', 'declined', '--reason', 'The PO turned it down.'], { as: 'claude:coord' });
  assert.equal(stageOf(project, 'DH-2'), 'CLOSED');

  close(project, ['DH-1'], ['--kind', 'declined', '--reason', 'No.']);
  assert.match(task(project, ['reopen', 'DH-1', '--channel', 'chat'], { as: 'claude:coord', fail: true }), /claude:coord may not reopen DH-1; only the PO \(human:robert\)/);
  assert.equal(stageOf(project, 'DH-1'), 'CLOSED');

  // The command says what it needs; a duplicate names the task it repeats.
  assert.match(close(project, ['DH-1'], ['--kind', 'boring', '--reason', 'x'], { as: PO, fail: true }), /usage: close <id>\.\.\. --kind declined\|duplicate\|obsolete\|not-a-fit --reason/);
  assert.match(close(project, ['DH-1'], ['--kind', 'duplicate', '--reason', 'x'], { as: PO, fail: true }), /--of <id> names the task a duplicate repeats/);
});

test('a closed task is absent from list, next, groom and the open counts of the brief', () => {
  const { project } = setup(3);
  refine(project, 'DH-3', 'claude:coord', { dependencies: '[DH-1]' });
  makeReady(project, 'DH-1');
  makeReady(project, 'DH-2');
  close(project, ['DH-1'], ['--kind', 'duplicate', '--of', 'DH-2', '--reason', 'DH-2 asks for the same change.']);
  assert.equal(task(project, ['status', 'DH-1', '--json']).closed.duplicateOf, 'DH-2');
  assert.match(task(project, ['status', 'DH-1']), /closed as duplicate of DH-2 by human:robert/);

  const ids = (...args) => task(project, ['list', ...args, '--json']).tasks.map((t) => `${t.id} ${t.stage}`);
  assert.deepEqual(ids(), ['DH-2 READY', 'DH-3 REFINING']);
  assert.deepEqual(ids('--closed'), ['DH-1 CLOSED']);
  assert.deepEqual(ids('--status', 'CLOSED'), ['DH-1 CLOSED']);
  assert.deepEqual(ids('--all'), ['DH-1 CLOSED', 'DH-2 READY', 'DH-3 REFINING']);
  assert.doesNotMatch(task(project, ['list']), /DH-1/);

  const brief = task(project, ['brief', '--json']);
  assert.deepEqual({ ...brief.stages, closed: brief.closed }, { IDEA: 0, REFINING: 1, READY: 1, IMPLEMENTING: 0, REVIEW: 0, VERIFY: 0, ACCEPTANCE: 0, DONE: 0, closed: 1 });
  assert.match(brief.text, /^stages\n  REFINING 1\n  READY 1\n  CLOSED 1$/m);
  assert.deepEqual([brief.plan.claim, brief.next.map((n) => n.id)], [['DH-2'], ['DH-2']]);
  assert.ok(!brief.decisions.some((d) => d.task === 'DH-1'));

  const proposal = task(project, ['next', '--parallel', '3', '--json'], { as: 'codex:w1' });
  assert.deepEqual(proposal.tasks.map((t) => t.id), ['DH-2']);
  assert.ok(![...proposal.tasks, ...proposal.skipped].some((t) => t.id === 'DH-1'));
  // The groom reports nothing about the closed task itself, and tells the PO of the task that still waits for it.
  const findings = task(project, ['groom', '--json']).findings;
  assert.ok(!findings.some((f) => f.task === 'DH-1'));
  assert.deepEqual(findings.filter((f) => f.rule === 'dependency-not-done-or-cycle'), [{ task: 'DH-3', rule: 'dependency-not-done-or-cycle', message: 'dependency DH-1 is CLOSED; drop the dependency, or have its PO reopen DH-1' }]);  // next claims the first READY task that is not closed, although the closed one comes first.
  assert.equal(task(project, ['next', '--json'], { as: 'codex:w1' }).id, 'DH-2');
});

test('several tasks close and reopen in one ledger write, with one reason', () => {
  const { project } = setup(3);
  const before = ledgerCommits(project);
  assert.equal(close(project, ['DH-1', 'DH-2', 'DH-3'], ['--kind', 'obsolete', '--reason', 'The feature they extend was removed.']),
    'closed DH-1, DH-2, DH-3 as obsolete\nnext: to bring them back at the stage each had: hb task reopen DH-1 DH-2 DH-3 --channel "<the PO\'s words and where>" --as human:robert\n');
  assert.equal(ledgerCommits(project), before + 1);
  const closes = task(project, ['history', '--json']).history.filter((r) => r.type === 'close');
  assert.deepEqual(closes.map((r) => r.task).sort(), ['DH-1', 'DH-2', 'DH-3']);
  assert.equal(new Set(closes.map((r) => r.commit)).size, 1);
  for (const id of ['DH-1', 'DH-2', 'DH-3']) {
    assert.equal(task(project, ['status', id, '--json']).closed.reason, 'The feature they extend was removed.');
    assert.equal(statusField(project, id), 'CLOSED');
  }
  assert.equal(task(project, ['list']), 'no tasks\n');
  assert.match(git(project, 'show', 'origin/hb/backlog:config.yml'), /^statuses: \[.*DONE, CLOSED\]$/m);

  // A reopen of several tasks ends with each one's next step, the lines next-step prints for the same actor.
  const reopened = task(project, ['reopen', 'DH-1', 'DH-3', '--channel', 'chat: "two of them come back"'], { as: PO });
  const steps = task(project, ['next-step', 'DH-1', 'DH-3'], { as: PO });
  assert.equal(reopened, `reopened DH-1 REFINING, DH-3 REFINING\n${steps}`);
  for (const id of ['DH-1', 'DH-3']) assert.match(steps, new RegExp(`^next: .*\\b${id}\\b`, 'm'), id);
  assert.equal(ledgerCommits(project), before + 2);
  assert.deepEqual(['DH-1', 'DH-2', 'DH-3'].map((id) => stageOf(project, id)), ['REFINING', 'CLOSED', 'REFINING']);
});
