// DH-1307: a task whose declared dependency is not delivered yet waits for it before an automatic groom. `task status
// --json` names each wait in the IMPLEMENTING gate's words, and the grill prompts treat the code such a dependency will add
// as a stated assumption, never as a contradicted prerequisite.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fixtures, refine, task } from './backlog-helpers.mjs';

const COORD = 'claude:coord';
const waits = (project, id) => task(project, ['status', id, '--json']).dependencyWaits;

test('status lists a dependency that is not DONE until it is overridden, and none for a cycle', () => {
  const { project } = fixtures.tasks(3);
  refine(project, 'DH-2', COORD, { dependencies: '[DH-1]' });
  assert.deepEqual(waits(project, 'DH-2'), ['dependency DH-1 is REFINING']);
  assert.deepEqual(waits(project, 'DH-1'), []);
  task(project, ['override', 'DH-2', '--dependency', 'DH-1', '--reason', 'the wait is accepted'], { as: COORD });
  assert.deepEqual(waits(project, 'DH-2'), []);
  // A cycle is the groom's to report, not a wait.
  refine(project, 'DH-3', COORD, { dependencies: '[DH-1]' });
  refine(project, 'DH-1', COORD, { dependencies: '[DH-3]' });
  assert.deepEqual([waits(project, 'DH-1'), waits(project, 'DH-3')], [[], []]);
});

test('status lists nothing once the dependency is DONE', () => {
  const { project } = fixtures.at('DONE');
  task(project, ['new', 'Task 2'], { as: COORD });
  refine(project, 'DH-2', COORD, { dependencies: '[DH-1]' });
  assert.deepEqual(waits(project, 'DH-2'), []);
});

test('every grill prompt with the contradicted-prerequisite rule says an undelivered dependency is an assumption, not a blocker', () => {
  const yaml = fs.readFileSync(path.join(import.meta.dirname, '../components/workflows/hornbook-groom/hornbook-groom.yaml'), 'utf8');
  const rules = yaml.split('\n').filter((line) => line.includes('contradicted prerequisite or invariant among them also as a blocker finding'));
  assert.equal(rules.length, 2, 'the combined grill-structure prompt and the pair grill-risk prompt');
  for (const line of rules) {
    assert.ok(line.includes('Code that a declared dependency not yet DONE will add is an assumption the task states, not a contradicted prerequisite: record it as an observation with result untestable, and raise a should finding only when the task does not state the assumption, never a blocker.'), line.slice(0, 120));
  }
});
