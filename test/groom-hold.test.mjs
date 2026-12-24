// DH-1627: a groom hold the coordinator or PO records on a REFINING task, so the pump, hb deliver and the brief's refine
// plan leave it alone until the hold is cleared.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fixtures, ledgerTip, refine, task, tmp, writeJsonFile } from './backlog-helpers.mjs';

const COORD = 'claude:coord';
const status = (p, id) => task(p, ['status', id, '--json']);
const row = (p, id) => task(p, ['list', '--status', 'REFINING', '--json']).tasks.find((r) => r.id === id);

test('set and clear', () => {
  const { project } = fixtures.tasks(1);
  assert.equal(row(project, 'DH-1').groomHold, null);
  task(project, ['groom-hold', 'DH-1', '--reason', 'R'], { as: COORD });
  const held = status(project, 'DH-1').groomHold;
  assert.equal(held.reason, 'R');
  assert.equal(held.by, COORD);
  assert.ok(held.at);
  assert.equal(row(project, 'DH-1').groomHold.reason, 'R');
  assert.equal(task(project, ['show', 'DH-1', '--json']).derived.groomHold.reason, 'R');
  task(project, ['groom-hold', 'DH-1', '--clear', '--reason', 'C'], { as: COORD });
  assert.equal('groomHold' in status(project, 'DH-1'), false);
  assert.equal(row(project, 'DH-1').groomHold, null);
});

test('an idea is held while its fast-lane card is written', () => {
  const { project } = fixtures.tasks(1);
  task(project, ['set', 'fastLane', JSON.stringify({ enabled: true, maxFiles: 1, maxSupportFiles: 1 })], { as: 'human:robert' });
  task(project, ['new', 'Task 2', '--coordinator', COORD], { as: COORD });
  task(project, ['groom-hold', 'DH-2', '--reason', 'card in progress'], { as: COORD });
  const idea = status(project, 'DH-2');
  assert.equal(idea.stage, 'IDEA');
  assert.equal(idea.groomHold.reason, 'card in progress');
  refine(project, 'DH-2', COORD, { path: 'src/widget.mjs' });
  const saved = status(project, 'DH-2');
  assert.equal(saved.stage, 'REFINING');
  assert.equal(saved.groomHold.reason, 'card in progress');
  assert.equal(saved.fastLaneProposal.eligible, true);
});

test('refusals', () => {
  const refused = (p, remote, args, as, pattern) => {
    const tip = ledgerTip(remote);
    assert.match(task(p, args, { as, fail: true }), pattern);
    assert.equal(ledgerTip(remote), tip);
  };
  const one = fixtures.tasks(1);
  refused(one.project, one.remote, ['groom-hold', 'DH-1', '--reason', 'R'], 'codex:someone', /may not hold the groom of DH-1/);
  refused(one.project, one.remote, ['record', 'DH-1', 'groom-hold', '--file', 'x.json'], COORD, /groom-hold has its own command/);
  const ready = fixtures.ready();
  refused(ready.project, ready.remote, ['groom-hold', 'DH-1', '--reason', 'R'], COORD, /DH-1 is READY; a groom hold is recorded only on an IDEA or REFINING task/);
  const paused = fixtures.tasks(1);
  task(paused.project, ['pause', 'DH-1', '--reason', 'away'], { as: COORD });
  refused(paused.project, paused.remote, ['groom-hold', 'DH-1', '--reason', 'R'], COORD, /DH-1 is paused/);
});

test('brief', () => {
  const { project } = fixtures.tasks(2);
  const refine = () => task(project, ['brief', '--json']).plan.refine;
  assert.deepEqual(refine(), ['DH-1', 'DH-2']);
  task(project, ['groom-hold', 'DH-1', '--reason', 'waits for the other project'], { as: COORD });
  assert.deepEqual(refine(), ['DH-2']);
});

// DH-2740: the next step and the start screen name the hold instead of proposing to refine the held task.
test('the next step names the hold, and the start screen offers the next free task', () => {
  const { project } = fixtures.tasks(2);
  const PO = 'human:robert';
  const step = (as, id = 'DH-1') => task(project, ['next-step', id], { as });
  const hold = (id) => `${id} is held from grooming (waits for the other project); clear it with hb task groom-hold ${id} --clear --reason "<why>"`;
  task(project, ['groom-hold', 'DH-1', '--reason', 'waits for the other project'], { as: COORD });
  for (const as of [COORD, PO]) {
    assert.ok(step(as).includes(`next: ${hold('DH-1')}`), step(as));
    assert.doesNotMatch(step(as), /hornbook-groom|hb deliver|hb task close/, as);
  }
  const start = () => task(project, ['start'], { as: COORD });
  assert.match(start(), /^next, for DH-2 at REFINING:$/m);
  assert.doesNotMatch(start(), /DH-1/);
  task(project, ['groom-hold', 'DH-2', '--reason', 'waits for the other project'], { as: COORD });
  assert.ok(start().includes(`next, for DH-1 at REFINING:\n  ${hold('DH-1')}`), start());
  // An implementer has no hold to clear, so none is named to it.
  assert.doesNotMatch(task(project, ['start'], { as: 'codex:w1' }), /is held from grooming/);
  // The hold is advice on refining alone: its end brings the command back, and a groomed text still asks for its approval.
  task(project, ['groom-hold', 'DH-1', '--clear', '--reason', 'C'], { as: COORD });
  assert.match(step(COORD), /hb run hornbook-groom --task DH-1/);
  task(project, ['record', 'DH-2', 'grill', '--file', writeJsonFile(tmp(), 'g.json', { findings: [] })], { as: 'claude:reviewer', env: { HB_SESSION: 's-rev' } });
  assert.equal(status(project, 'DH-2').groomHold.reason, 'waits for the other project');
  assert.match(step(PO, 'DH-2'), /^next: hb task ready DH-2 --channel /m);
});
