// DH-2146: a start hold the coordinator or PO records on a REFINING or READY task, so the pump's READY approval and the
// automatic choice of the next task to claim (hb task next, the brief's claim plan) leave it alone until it is cleared
// or the task it names is DONE or CLOSED.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fixtures, ledgerTip, makeReady, sharedSnapshot, task } from './backlog-helpers.mjs';

const COORD = 'claude:coord';
const status = (p, id) => task(p, ['status', id, '--json']);
const row = (p, id) => task(p, ['list', '--json']).tasks.find((r) => r.id === id);
// DH-1 READY and DH-2 REFINING, built once and copied for each case.
const readyPair = () => sharedSnapshot('start-hold ready pair', () => {
  const p = fixtures.tasks(2);
  makeReady(p.project, 'DH-1');
  return p;
});

test('a coordinator holds a READY task until another one, anyone reads the hold, and --clear lifts it', () => {
  const { project } = readyPair();
  assert.equal(row(project, 'DH-1').startHold, null);
  task(project, ['start-hold', 'DH-1', '--reason', 'R', '--until', 'DH-2'], { as: COORD });
  const held = status(project, 'DH-1').startHold;
  assert.deepEqual({ reason: held.reason, until: held.until, by: held.by }, { reason: 'R', until: 'DH-2', by: COORD });
  assert.ok(Date.parse(held.at));
  assert.equal(row(project, 'DH-1').startHold.reason, 'R');
  assert.equal(task(project, ['show', 'DH-1', '--json']).derived.startHold.until, 'DH-2');
  // Two holds that name each other end without a loop; each still holds.
  task(project, ['start-hold', 'DH-2', '--reason', 'R2', '--until', 'DH-1'], { as: COORD });
  assert.deepEqual(task(project, ['list', '--json']).tasks.map((r) => r.startHold?.until), ['DH-2', 'DH-1']);
  task(project, ['start-hold', 'DH-1', '--clear', '--reason', 'C'], { as: COORD });
  assert.equal('startHold' in status(project, 'DH-1'), false);
  assert.equal(row(project, 'DH-1').startHold, null);
});

test('only the coordinator or PO holds, only a REFINING or READY task, and only until a task that exists', () => {
  const refused = (p, remote, args, as, pattern) => {
    const tip = ledgerTip(remote);
    assert.match(task(p, args, { as, fail: true }), pattern);
    assert.equal(ledgerTip(remote), tip);
  };
  const pair = readyPair();
  refused(pair.project, pair.remote, ['start-hold', 'DH-1', '--reason', 'R'], 'codex:someone', /codex:someone may not hold the start of DH-1/);
  refused(pair.project, pair.remote, ['start-hold', 'DH-1', '--reason', 'R', '--until', 'DH-9'], COORD, /--until names no task DH-9/);
  refused(pair.project, pair.remote, ['start-hold', 'DH-1', '--reason', 'R', '--until', 'DH-1'], COORD, /DH-1 cannot be held until itself/);
  refused(pair.project, pair.remote, ['record', 'DH-1', 'start-hold', '--file', 'x.json'], COORD, /start-hold has its own command/);
  const claimed = fixtures.at('IMPLEMENTING');
  refused(claimed.project, claimed.remote, ['start-hold', 'DH-1', '--reason', 'R'], COORD, /DH-1 is IMPLEMENTING; a start hold is recorded only on a REFINING or READY task/);
});

test('hb task next and the brief skip a held READY task until the task it waits for is closed', () => {
  const { project } = readyPair();
  const next = () => task(project, ['next', '--parallel', '2', '--json']);
  assert.deepEqual(next().tasks.map((t) => t.id), ['DH-1']);
  task(project, ['start-hold', 'DH-1', '--reason', 'R', '--until', 'DH-2'], { as: COORD });
  const held = next();
  assert.deepEqual(held.tasks.map((t) => t.id), []);
  assert.ok(held.skipped.some((s) => s.reason === 'DH-1 is held: R (until DH-2 is DONE)'), JSON.stringify(held.skipped));
  const brief = task(project, ['brief', '--json']);
  assert.deepEqual(brief.plan.claim, []);
  assert.deepEqual(brief.held.map((h) => [h.task, h.reason, h.until]), [['DH-1', 'R', 'DH-2']]);
  assert.match(task(project, ['brief']), /^held\n {2}DH-1 is held: R \(until DH-2 is DONE\); clear with hb task start-hold DH-1 --clear/m);
  task(project, ['close', 'DH-2', '--kind', 'obsolete', '--reason', 'not needed'], { as: 'human:robert' });
  assert.equal('startHold' in status(project, 'DH-1'), false);
  assert.deepEqual(next().tasks.map((t) => t.id), ['DH-1']);
  assert.equal('held' in task(project, ['brief', '--json']), false);
});

// DH-2740: the next step, the brief's next actions and the start screen name the hold instead of proposing the claim.
test('the next step and the brief name the hold, and the start screen offers the next free task', () => {
  const { project } = readyPair();
  makeReady(project, 'DH-2');
  const step = (as = COORD) => task(project, ['next-step', 'DH-1'], { as });
  const start = (as = COORD) => task(project, ['start'], { as });
  const hold = 'DH-1 is held: waits for the release; clear with hb task start-hold DH-1 --clear --reason "<why>"';
  task(project, ['start-hold', 'DH-1', '--reason', 'waits for the release'], { as: COORD });
  const claims = /task claim DH-1\b|deliver DH-1\b/;
  for (const as of [COORD, 'human:robert']) {
    assert.ok(step(as).includes(`next: ${hold}`), step(as));
    assert.doesNotMatch(step(as), claims, as);
  }
  const brief = task(project, ['brief', '--short']);
  assert.ok(brief.includes(`DH-1 waits: ${hold}`), brief);
  assert.doesNotMatch(brief, claims);
  assert.match(start(), /^next, for DH-2 at READY:$/m);
  assert.doesNotMatch(start(), /DH-1/);
  task(project, ['start-hold', 'DH-2', '--reason', 'R2'], { as: COORD });
  // The product owner, a person who may not claim a task for agents, reads the hold too.
  for (const as of [COORD, 'human:robert']) assert.ok(start(as).includes(`next, for DH-1 at READY:\n  ${hold}`), start(as));
  // The hold is advice: its end brings the claim back, and a claim made by hand all the same is built.
  task(project, ['start-hold', 'DH-1', '--clear', '--reason', 'C'], { as: COORD });
  assert.match(step(), /hb task claim DH-1 --as claude:coord/);
  task(project, ['start-hold', 'DH-1', '--reason', 'waits for the release'], { as: COORD });
  task(project, ['claim', 'DH-1'], { as: 'codex:w1' });
  assert.match(step('codex:w1'), /hb run hornbook-task --task DH-1 --as codex:w1/);
  assert.doesNotMatch(step('codex:w1'), /is held/);
});
