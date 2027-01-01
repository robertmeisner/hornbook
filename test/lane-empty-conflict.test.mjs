// DH-1619 (issue #149): a lane whose only task conflicts holds nothing to land, so its prep lines, the hand-off and
// hb lane status give the empty-lane route (hb lane drop, then the conflict run) in place of "after this lane lands".
// A new lane that every task was left out of says how to inspect and drop it (issue #460).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { git, task } from './backlog-helpers.mjs';
import { preflightRun } from '../src/run-preflight.mjs';
import { laneCheck, laneDrop, laneLand, lanePrep, laneRefresh, laneSplit, laneStatus } from '../src/lane.mjs';
import { COORD, fixture, message } from './lane-fixture.mjs';

process.env.HB_HEAVY_CHECKS = '0';

test('only task conflicts: prep, the hand-off and status say nothing lands and give hb lane drop, then the conflict run', () => {
  const p = fixture({ file: 'app.mjs', base: { '.harness/ledger.json': '{"release":"test"}\n', '.harness/active.json': '{"release":"test"}\n' } });
  // DH-1's change of the long line is on origin's main already, so DH-2 conflicts with the branch itself.
  git(p.remote, 'update-ref', 'refs/heads/main', 'refs/heads/hb/task/DH-1');
  const prep = lanePrep(p.project, ['DH-2']);
  assert.deepEqual([prep.ok, prep.steps, prep.conflicts.map((c) => c.task)], [false, [], ['DH-2']]);
  const { record } = prep.conflicts[0];
  const out = prep.lines.join('\n');
  const line = prep.lines.find((l) => l.startsWith('DH-2: left out: app.mjs conflicts with the lane'));
  assert.ok(line, out);
  assert.match(line, /nothing lands/i);
  assert.ok(line.includes('hb lane drop') && line.includes(record), line);
  assert.doesNotMatch(out, /After this lane lands/);
  assert.equal(prep.createdEmpty, undefined, 'the conflict route already names hb lane drop');

  const text = fs.readFileSync(record, 'utf8');
  assert.ok(text.includes('hb lane drop') && text.includes('hb run hornbook-conflict --task DH-2'), text);
  assert.doesNotMatch(text, /once the lane has landed|holds the lane commits/);

  const { next } = laneStatus(p.project);
  assert.ok(next.includes('hb lane drop') && next.includes('hb run hornbook-conflict --task DH-2') && next.includes(record), next);
  assert.notEqual(next, 'hb lane prep <task>...');

  // DH-3083: the commands that need a task on the lane name the same route, also on a lane with a bootstrap suffix, which
  // hb lane refresh otherwise sends back to the prep that found the conflict.
  const refusals = () => [() => laneCheck(p.project), () => laneLand(p.project, { actor: COORD }), () => laneRefresh(p.project)].map(message);
  const named = (said, at) => { for (const part of ['hb lane drop', 'hb run hornbook-conflict --task DH-2', at]) assert.ok(said.includes(part), said); };
  for (const said of refusals()) named(said, record);
  const [, workflow, conflicted, actor] = refusals()[1].match(/hb run (\S+) --task (\S+) --as (\S+) \(/);
  // A prep that stops on an unknown task leaves the lane open, and says so with that route.
  named(message(() => lanePrep(p.project, ['DH-99'])), record);

  assert.equal(laneDrop(p.project).ok, true);
  assert.equal(fs.existsSync(record), true);
  // The command as hb lane land prints it, up to the start of a model: hb run takes it once the lane is dropped.
  assert.equal(preflightRun(p.project, workflow, '', { task: conflicted, actor }).message, 'DH-2');

  const suffixed = lanePrep(p.project, ['DH-2'], { bootstrapSuffix: '[skip ci]' });
  for (const said of refusals()) named(said, suffixed.conflicts[0].record);
  assert.equal(laneDrop(p.project).ok, true);
});

test('a task survives: the conflict keeps the "after this lane lands" wording', () => {
  const p = fixture({ file: 'app.mjs' });
  const prep = lanePrep(p.project, ['DH-1', 'DH-2']);
  assert.deepEqual([prep.added, prep.conflicts.map((c) => c.task)], [['DH-1'], ['DH-2']]);
  const line = prep.lines.find((l) => l.startsWith('DH-2: left out: app.mjs conflicts with the lane'));
  assert.match(line, /After this lane lands/);
  assert.match(fs.readFileSync(prep.conflicts[0].record, 'utf8'), /once the lane has landed/);
  assert.equal(laneDrop(p.project).ok, true);
});

test('a new lane that every task was left out of names its inspection, its drop and the next step of the task at another stage', () => {
  const p = fixture();
  task(p.project, ['new', 'Task 3'], { as: COORD });
  const prep = lanePrep(p.project, ['DH-3', 'DH-3']);
  assert.deepEqual([prep.ok, prep.steps, prep.missing, prep.createdEmpty], [false, [], ['DH-3', 'DH-3'], true]);
  const advice = prep.lines.at(-1);
  for (const part of ['hb lane status', 'hb lane drop', 'hb task next-step DH-3']) assert.ok(advice.includes(part), advice);
  assert.equal(advice.split('hb task next-step').length, 2, 'each task once');
  assert.equal(laneStatus(p.project).lane, prep.lane, 'the lane stays open');

  // The lane exists now, so this call did not create it; then a task joins it and it holds something to land.
  const again = lanePrep(p.project, ['DH-3']);
  assert.deepEqual([again.createdEmpty, again.lines.some((l) => l.includes('hb lane drop'))], [undefined, false]);
  assert.equal(laneDrop(p.project).ok, true);
  const mixed = lanePrep(p.project, ['DH-1', 'DH-3']);
  assert.deepEqual([mixed.added, mixed.missing, mixed.createdEmpty, mixed.lines.some((l) => l.includes('hb lane drop'))], [['DH-1'], ['DH-3'], undefined, false]);
  assert.equal(laneDrop(p.project).ok, true);

  // A task number that does not exist stops the prep after its lane was made: the refusal says what to do with it.
  const refusals = [1, 2].map(() => message(() => lanePrep(p.project, ['DH-3', 'DH-99'])));
  assert.match(refusals[0], /DH-99[^]*stays open.*hb lane drop/);
  assert.equal(refusals[1], refusals[0], 'the same words the second time, so the pump says them once');
  assert.match(laneStatus(p.project).next, /^hb lane prep <task>\.\.\. \(.*hb lane drop/);
  for (const refused of [() => laneCheck(p.project), () => laneLand(p.project, { actor: COORD }), () => laneRefresh(p.project)]) assert.match(message(refused), /the lane holds no task.*hb lane drop/);
  assert.equal(laneDrop(p.project).ok, true);

  // A lane that carries a bootstrap suffix takes no other task, so none is offered.
  const single = lanePrep(p.project, ['DH-3'], { bootstrapSuffix: '[skip ci]' });
  assert.equal(single.createdEmpty, true);
  assert.match(single.lines.at(-1), /hb lane drop/);
  // The lane is saved empty before its first task is merged, so a prep still at work reads the same: it is waited for.
  assert.match(laneStatus(p.project).next, /^hb lane drop once no hb lane prep is running/);
  for (const said of [single.lines.at(-1), laneStatus(p.project).next]) assert.doesNotMatch(said, /hb lane prep </);
  assert.equal(laneDrop(p.project).ok, true);

  // A split whose kept task has left VERIFY since builds an empty lane, after which nothing lands.
  assert.equal(lanePrep(p.project, ['DH-1', 'DH-2']).ok, true);
  task(p.project, ['pause', 'DH-1', '--reason', 'hold'], { as: 'human:robert' });
  git(p.project, 'push', '-q', 'origin', '+HEAD:refs/heads/hb/task/DH-1');
  const split = laneSplit(p.project, ['DH-2']);
  assert.deepEqual([split.steps, split.missing, split.left], [[], ['DH-1'], ['DH-2']]);
  assert.match(split.lines.at(-1), /hb lane drop/);
  assert.doesNotMatch(split.lines.join('\n'), /once this one has landed|built again with DH-1/);
  assert.equal(laneDrop(p.project).ok, true);
});

test('a task left out for another reason than its stage is not sent to its next step', () => {
  const p = fixture({ side: 'side' });
  // The lane is for main, the first task's branch once DH-1 has left it to a task on another branch.
  task(p.project, ['pause', 'DH-1', '--reason', 'hold'], { as: 'human:robert' });
  git(p.project, 'push', '-q', 'origin', '+HEAD:refs/heads/hb/task/DH-1');
  const prep = lanePrep(p.project, ['DH-1', 'DH-2']);
  assert.equal(prep.createdEmpty, true, prep.lines.join('\n'));
  assert.match(prep.lines.join('\n'), /DH-2: left out: it integrates into side, not main/);
  assert.ok(prep.lines.at(-1).includes('hb lane drop'));
  assert.ok(!prep.lines.at(-1).includes('next-step DH-2'), prep.lines.at(-1));
  assert.equal(laneDrop(p.project).ok, true);
});
