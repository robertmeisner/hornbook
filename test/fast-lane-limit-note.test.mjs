// DH-2003: the builder of a fast-lane task reads the size limits in force before it starts. The task's derived fastLane
// holds the four limits, and a hornbook-task run of it carries one run-input note naming them; a task on the full route
// gets no such note.
import assert from 'node:assert/strict';
import test from 'node:test';
import { readRunInput } from '../src/run-preflight.mjs';
import { fixtures, task } from './backlog-helpers.mjs';
import { startBuild } from './stub-launch.mjs';

// The run input of a build whose derived fastLane is `fastLane`.
const startRunInput = (fastLane) => readRunInput(startBuild({ fastLane }).message);

const derivedFastLane = (dir) => task(dir, ['show', 'DH-1', '--json']).derived.fastLane;

// A real ledger task put on the short route under a project limit of 2 source files, claimed for its build.
const short = fixtures.tasks(1).project;
task(short, ['set', 'fastLane', '{"enabled":true,"maxFiles":2}'], { as: 'human:robert' });
task(short, ['fast-lane', 'DH-1', '--attest', 'observable'], { as: 'claude:coord' });
task(short, ['ready', 'DH-1', '--channel', 'approved'], { as: 'human:robert' });
task(short, ['claim', 'DH-1'], { as: 'codex:w1' });

test('a fast-lane task holds the limits in force, with the project\'s own lower maxFiles', () => {
  assert.deepEqual(derivedFastLane(short).limits, { maxFiles: 2, maxLines: 300, maxSupportFiles: 6, maxSupportLines: 600 });
});

test('a build of a fast-lane task carries one note naming its limits, the support files and the step when it cannot fit', () => {
  const notes = startRunInput(derivedFastLane(short));
  assert.equal(notes.length, 1, JSON.stringify(notes));
  const [note] = notes;
  assert.match(note, /at most 2 source files and 300 source lines/);
  assert.match(note, /at most 6 support files and 600 support lines/);
  for (const part of ['test/', 'tests/', 'docs/', 'changelog.d/', '.changeset/', '.test.', 'README.md', 'CHANGELOG']) assert.ok(note.includes(part), part);
  assert.match(note, /harness-managed files .* may not change/i);
  // Too many test and guide files never stop the build; only too much source does.
  assert.match(note, /more support files or lines than that are no reason to stop: go on, and name them and why in your report/i);
  assert.match(note, /the coordinator can allow them with a reason/);
  assert.match(note, /only when the task needs more source files or lines [^.]*stop before the checks with a coordinator: item that names the source files it needs/i);
});

test('the note names a project\'s own numbers of the task\'s size', () => {
  const { project: own } = fixtures.tasks(1);
  task(own, ['set', 'fastLane', '{"enabled":true}'], { as: 'human:robert' });
  task(own, ['set', 'taskLimits', '{"small":{"sourceFiles":7,"supportFiles":60}}'], { as: 'human:robert' });
  task(own, ['fast-lane', 'DH-1', '--attest', 'observable'], { as: 'claude:coord' });
  const [note] = startRunInput(derivedFastLane(own));
  assert.match(note, /at most 7 source files and 300 source lines/);
  assert.match(note, /at most 60 support files and 600 support lines/);
});

test('a build of a task on the full route gets no limit note', () => {
  // Never put on the short route.
  const plain = fixtures.claimed().project;
  assert.equal(derivedFastLane(plain), null);
  assert.deepEqual(startRunInput(derivedFastLane(plain)), []);
  // Put on the short route, then returned to the full route by its coordinator.
  const { project: returned } = fixtures.tasks(1);
  task(returned, ['set', 'fastLane', '{"enabled":true}'], { as: 'human:robert' });
  task(returned, ['fast-lane', 'DH-1', '--attest', 'observable'], { as: 'claude:coord' });
  task(returned, ['ready', 'DH-1', '--channel', 'approved'], { as: 'human:robert' });
  task(returned, ['fast-lane', 'DH-1', '--full'], { as: 'claude:coord' });
  assert.equal(derivedFastLane(returned), null);
  assert.deepEqual(startRunInput(derivedFastLane(returned)), []);
});
