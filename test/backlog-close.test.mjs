// The PO closes a task for good, one or several in one write: its stage is CLOSED with a kind and a reason, it leaves
// list, next and the brief's open counts, takes no claim or approval, and returns to its stage when reopened (DH-683).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { advance, commitOnTaskBranch, git, makeReady, refine, setup, sharedSnapshot, stageOf, task, taskPath } from './backlog-helpers.mjs';

// Throwaway ledgers do not need git's automatic gc or maintenance, which starts a process per commit and fetch.
Object.assign(process.env, { GIT_CONFIG_COUNT: '4', GIT_CONFIG_KEY_0: 'gc.auto', GIT_CONFIG_VALUE_0: '0', GIT_CONFIG_KEY_1: 'maintenance.auto', GIT_CONFIG_VALUE_1: 'false', GIT_CONFIG_KEY_2: 'core.fsync', GIT_CONFIG_VALUE_2: 'none', GIT_CONFIG_KEY_3: 'core.looseCompression', GIT_CONFIG_VALUE_3: '0' });

const PO = 'human:robert';
// Reads reuse the clone's latest fetch: writes always fetch, so the origin refs are current without one per read.
const WINDOW = { HB_FETCH_WINDOW: '30' };
const read = (project, args, opts = {}) => task(project, args, { ...opts, env: { ...WINDOW, ...(opts.env ?? {}) } });
const close = (project, ids, extra = [], opts = { as: PO }) => task(project, ['close', ...ids, ...extra], opts);
const statusField = (project, id) => fs.readFileSync(taskPath(project, id), 'utf8').match(/^status: (.*)$/m)[1];
const ledgerCommits = (project) => Number(git(project, 'rev-list', '--count', 'origin/hb/backlog'));

test('a closed task is at CLOSED with its kind and reason, takes no claim or approval, and reopens at the stage it had', () => {
  const { project } = setup(1);
  makeReady(project, 'DH-1');
  assert.equal(close(project, ['DH-1'], ['--kind', 'not-a-fit', '--reason', 'It does not serve the goals of the project.']),
    'closed DH-1 as not-a-fit\nnext: to bring it back at the stage it had: hb task reopen DH-1 --channel "<the PO\'s words and where>" --as human:robert\n');

  const closed = read(project, ['status', 'DH-1', '--json']);
  assert.equal(closed.stage, 'CLOSED');
  assert.deepEqual({ kind: closed.closed.kind, reason: closed.closed.reason, from: closed.closed.from, by: closed.closed.by },
    { kind: 'not-a-fit', reason: 'It does not serve the goals of the project.', from: 'READY', by: PO });
  assert.ok(closed.gates.every((g) => !g.ok && /^DH-1 is closed \(not-a-fit\)/.test(g.reasons[0])));
  assert.equal(statusField(project, 'DH-1'), 'CLOSED');
  assert.match(read(project, ['status', 'DH-1']), /^DH-1 CLOSED\n[^]*closed as not-a-fit by human:robert at \S+: It does not serve the goals of the project\. \(it was READY; reopen: hb task reopen DH-1 /);
  assert.match(read(project, ['show', 'DH-1']), /^DH-1 CLOSED$/m);
  assert.equal(read(project, ['show', 'DH-1', '--json']).derived.stage, 'CLOSED');

  // Nothing moves a closed task but its reopening.
  assert.match(task(project, ['claim', 'DH-1'], { as: 'codex:w1', fail: true }), /DH-1 is closed \(not-a-fit\); its PO reopens it with hb task reopen DH-1/);
  assert.match(task(project, ['ready', 'DH-1', '--channel', 'chat: approve'], { as: PO, fail: true }), /DH-1 is closed; a PO decision counts only after hb task reopen DH-1/);
  assert.match(close(project, ['DH-1'], ['--kind', 'obsolete', '--reason', 'Again.'], { as: PO, fail: true }), /DH-1 is already closed \(not-a-fit\)/);
  assert.equal(stageOf(project, 'DH-1'), 'CLOSED');

  assert.equal(task(project, ['reopen', 'DH-1', '--channel', 'chat: "we want it after all"'], { as: PO }), ['reopened DH-1 READY', 'next: DH-1 is READY for its implementer (pool:agents): hb task claim DH-1 --as <an implementer>',
    'next: or, if the project will not do it, close it (kind declined, duplicate with --of <id>, obsolete or not-a-fit; hb task reopen brings it back):',
    'next: hb task close DH-1 --kind declined --reason "<one sentence>" --as human:robert', ''].join('\n'));
  const reopened = read(project, ['status', 'DH-1', '--json']);
  assert.equal(reopened.stage, 'READY');
  assert.equal(reopened.closed, undefined);
  assert.equal(statusField(project, 'DH-1'), 'READY');
  assert.match(task(project, ['reopen', 'DH-1', '--channel', 'chat: again'], { as: PO, fail: true }), /DH-1 is not closed/);
  task(project, ['claim', 'DH-1'], { as: 'codex:w1' });
  assert.equal(stageOf(project, 'DH-1'), 'IMPLEMENTING');
  // Work in progress is not closed.
  assert.match(close(project, ['DH-1'], ['--kind', 'obsolete', '--reason', 'Too late.'], { as: PO, fail: true }), /DH-1 is IMPLEMENTING, claimed by codex:w1; only a task with no claim is closed: release its claim first/);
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
  assert.equal(read(project, ['status', 'DH-1', '--json']).closed.duplicateOf, 'DH-2');
  assert.match(read(project, ['status', 'DH-1']), /closed as duplicate of DH-2 by human:robert/);

  const ids = (...args) => read(project, ['list', ...args, '--json']).tasks.map((t) => `${t.id} ${t.stage}`);
  assert.deepEqual(ids(), ['DH-2 READY', 'DH-3 REFINING']);
  assert.deepEqual(ids('--closed'), ['DH-1 CLOSED']);
  assert.deepEqual(ids('--status', 'CLOSED'), ['DH-1 CLOSED']);
  assert.deepEqual(ids('--all'), ['DH-1 CLOSED', 'DH-2 READY', 'DH-3 REFINING']);
  assert.doesNotMatch(read(project, ['list']), /DH-1/);

  const brief = read(project, ['brief', '--json']);
  assert.deepEqual({ ...brief.stages, closed: brief.closed }, { IDEA: 0, REFINING: 1, READY: 1, IMPLEMENTING: 0, REVIEW: 0, VERIFY: 0, ACCEPTANCE: 0, DONE: 0, closed: 1 });
  assert.match(brief.text, /^stages\n  REFINING 1\n  READY 1\n  CLOSED 1$/m);
  assert.deepEqual([brief.plan.claim, brief.next.map((n) => n.id)], [['DH-2'], ['DH-2']]);
  assert.ok(!brief.decisions.some((d) => d.task === 'DH-1'));

  const proposal = read(project, ['next', '--parallel', '3', '--json'], { as: 'codex:w1' });
  assert.deepEqual(proposal.tasks.map((t) => t.id), ['DH-2']);
  assert.ok(![...proposal.tasks, ...proposal.skipped].some((t) => t.id === 'DH-1'));
  // The groom reports nothing about the closed task itself, and tells the PO of the task that still waits for it.
  const findings = read(project, ['groom', '--json']).findings;
  assert.ok(!findings.some((f) => f.task === 'DH-1'));
  assert.deepEqual(findings.filter((f) => f.rule === 'dependency-not-done-or-cycle'), [{ task: 'DH-3', rule: 'dependency-not-done-or-cycle', message: 'dependency DH-1 is CLOSED; drop the dependency, or have its PO reopen DH-1' }]);  // next claims the first READY task that is not closed, although the closed one comes first.
  assert.equal(read(project, ['next', '--json'], { as: 'codex:w1' }).id, 'DH-2');
});

test('several tasks close and reopen in one ledger write, with one reason', () => {
  const { project } = setup(3);
  const before = ledgerCommits(project);
  assert.equal(close(project, ['DH-1', 'DH-2', 'DH-3'], ['--kind', 'obsolete', '--reason', 'The feature they extend was removed.']),
    'closed DH-1, DH-2, DH-3 as obsolete\nnext: to bring them back at the stage each had: hb task reopen DH-1 DH-2 DH-3 --channel "<the PO\'s words and where>" --as human:robert\n');
  assert.equal(ledgerCommits(project), before + 1);
  const closes = read(project, ['history', '--json']).history.filter((r) => r.type === 'close');
  assert.deepEqual(closes.map((r) => r.task).sort(), ['DH-1', 'DH-2', 'DH-3']);
  assert.equal(new Set(closes.map((r) => r.commit)).size, 1);
  for (const id of ['DH-1', 'DH-2', 'DH-3']) {
    assert.equal(read(project, ['status', id, '--json']).closed.reason, 'The feature they extend was removed.');
    assert.equal(statusField(project, id), 'CLOSED');
  }
  assert.equal(read(project, ['list']), 'no tasks\n');
  assert.match(git(project, 'show', 'origin/hb/backlog:config.yml'), /^statuses: \[.*DONE, CLOSED\]$/m);

  // A reopen of several tasks ends with each one's next step, the lines next-step prints for the same actor.
  const reopened = task(project, ['reopen', 'DH-1', 'DH-3', '--channel', 'chat: "two of them come back"'], { as: PO });
  const steps = read(project, ['next-step', 'DH-1', 'DH-3'], { as: PO });
  assert.equal(reopened, `reopened DH-1 REFINING, DH-3 REFINING\n${steps}`);
  for (const id of ['DH-1', 'DH-3']) assert.match(steps, new RegExp(`^next: .*\\b${id}\\b`, 'm'), id);
  assert.equal(ledgerCommits(project), before + 2);
  assert.deepEqual(['DH-1', 'DH-2', 'DH-3'].map((id) => stageOf(project, id)), ['REFINING', 'CLOSED', 'REFINING']);
});

// A finished release keeps VERIFY, so the task is at VERIFY with no claim, as DH-153 and DH-755 are. A new commit on its
// branch is not reviewed and drops it to REVIEW; a release at REVIEW would drop it to REFINING instead.
function unclaimedAt(project, id, stage) {
  makeReady(project, id);
  task(project, ['claim', id], { as: 'codex:w1' });
  advance(project, id, 'VERIFY');
  task(project, ['release', id, '--reason', 'its builder moved on'], { as: 'claude:coord' });
  if (stage === 'REVIEW') commitOnTaskBranch(project, id);
}

// Built once per file and copied for each test: DH-1 VERIFY and DH-2 REVIEW with no claim, DH-3 VERIFY with a claim,
// DH-4 ACCEPTANCE and DH-5 DONE, the last two still showing their claim.
const later = () => sharedSnapshot('close later stages', () => {
  const p = setup(5);
  const { project } = p;
  unclaimedAt(project, 'DH-1', 'VERIFY');
  unclaimedAt(project, 'DH-2', 'REVIEW');
  for (const [id, to] of [['DH-3', 'VERIFY'], ['DH-4', 'ACCEPTANCE'], ['DH-5', 'ACCEPTANCE']]) {
    makeReady(project, id);
    task(project, ['claim', id], { as: 'codex:w1' });
    advance(project, id, to);
  }
  task(project, ['accept', 'DH-5', '--channel', 'chat: accepted'], { as: PO });
  const status = (id) => read(project, ['status', id, '--json']);
  assert.deepEqual([1, 2, 3, 4, 5].map((n) => status(`DH-${n}`).stage), ['VERIFY', 'REVIEW', 'VERIFY', 'ACCEPTANCE', 'DONE']);
  assert.deepEqual([1, 2].map((n) => status(`DH-${n}`).claim ?? null), [null, null]);
  return p;
});
const branchHead = (project, id) => git(project, 'ls-remote', 'origin', `refs/heads/hb/task/${id}`).split(/\s/)[0];
const only = (project) => read(project, ['list', '--json']).tasks.map((t) => `${t.id} ${t.stage}`);

test('a task with no claim at REVIEW or VERIFY is closed, leaves the list, and reopens at its stage with its branch kept', () => {
  const { project } = later();
  const heads = ['DH-1', 'DH-2'].map((id) => branchHead(project, id));
  assert.ok(heads.every(Boolean));

  assert.match(close(project, ['DH-1', 'DH-2'], ['--kind', 'obsolete', '--reason', 'Other work delivered its outcome.']), /^closed DH-1, DH-2 as obsolete\n/);
  for (const [id, from] of [['DH-1', 'VERIFY'], ['DH-2', 'REVIEW']]) {
    const closed = read(project, ['status', id, '--json']);
    assert.deepEqual([closed.stage, closed.closed.from, closed.closed.kind], ['CLOSED', from, 'obsolete'], id);
  }
  assert.deepEqual(only(project), ['DH-3 VERIFY', 'DH-4 ACCEPTANCE', 'DH-5 DONE']);

  task(project, ['reopen', 'DH-1', 'DH-2', '--channel', 'chat: "it is needed again"'], { as: PO });
  assert.deepEqual([stageOf(project, 'DH-1'), stageOf(project, 'DH-2')], ['VERIFY', 'REVIEW']);
  assert.deepEqual(['DH-1', 'DH-2'].map((id) => branchHead(project, id)), heads);
});

test('an agent holding a PO delegation closes a paused task with no claim at REVIEW or VERIFY', () => {
  const { project } = later();
  for (const id of ['DH-1', 'DH-2']) {
    task(project, ['pause', id, '--reason', 'waiting for the PO'], { as: 'claude:coord' });
    task(project, ['delegate', id, '--role', 'po', '--delegate', 'claude:dh', '--channel', 'chat: "close it for me"'], { as: PO });
    assert.equal(read(project, ['status', id, '--json']).condition, 'PAUSED', id);
  }
  assert.equal(close(project, ['DH-1', 'DH-2'], ['--kind', 'obsolete', '--reason', 'Other work delivered its outcome.'], { as: 'claude:dh' }),
    'closed DH-1, DH-2 as obsolete\nnext: to bring them back at the stage each had: hb task reopen DH-1 DH-2 --channel "<the PO\'s words and where>" --as claude:dh\n');
  assert.deepEqual([stageOf(project, 'DH-1'), stageOf(project, 'DH-2')], ['CLOSED', 'CLOSED']);
  assert.deepEqual(only(project), ['DH-3 VERIFY', 'DH-4 ACCEPTANCE', 'DH-5 DONE']);
});

test('a claimed task, a task at ACCEPTANCE and a DONE task are refused and nothing is written', () => {
  const { project } = later();
  const before = ledgerCommits(project);
  const refused = (...ids) => close(project, ids, ['--kind', 'obsolete', '--reason', 'Overtaken.'], { as: PO, fail: true });
  assert.match(refused('DH-3'), /DH-3 is VERIFY, claimed by codex:w1; only a task with no claim is closed: release its claim first \(hb task release DH-3 --reason/);
  assert.match(refused('DH-4'), /DH-4 is ACCEPTANCE; its work is integrated and its owner accepts or rejects it \(hb task accept or hb task reject\)/);
  assert.match(refused('DH-5'), /DH-5 is DONE; finished work is not closed/);
  // One refused task refuses the whole command, the closable one included.
  assert.match(refused('DH-1', 'DH-3'), /DH-3 is VERIFY, claimed by codex:w1/);
  assert.equal(ledgerCommits(project), before);
  assert.deepEqual([1, 2, 3, 4, 5].map((n) => stageOf(project, `DH-${n}`)), ['VERIFY', 'REVIEW', 'VERIFY', 'ACCEPTANCE', 'DONE']);
});
