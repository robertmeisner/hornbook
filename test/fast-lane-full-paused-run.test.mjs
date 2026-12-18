// DH-2382: moving a task off the fast lane while hb's run journal records a paused run of it names that run and its
// cancel before the groom, since the paused run puts off every new start of the task; with no paused run the move says
// what it said before. Fixture ledgers and a hand-written run journal; no Archon, provider or network.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { fixtures, task } from './backlog-helpers.mjs';
import { statePath } from '../src/names.mjs';

const COORD = 'claude:coord';
const TODAY = 'Full route selected for DH-1; run hb run hornbook-groom --task DH-1, then hb deliver DH-1 --as <coordinator>.\n';
const record = (project, ...rows) => fs.appendFileSync(statePath(project, 'runs.jsonl'), rows.map((r) => `${JSON.stringify(r)}\n`).join(''));

function selected() {
  const { project } = fixtures.tasks(1);
  task(project, ['set', 'fastLane', '{"enabled":true}'], { as: 'human:robert' });
  task(project, ['fast-lane', 'DH-1', '--attest', 'observable'], { as: COORD });
  return project;
}

test('the move names a paused run of the task and its cancel before the groom', () => {
  const project = selected();
  record(project, { run: 'run-paused-1', task: 'DH-1', workflow: 'hornbook-task' }, { run: 'run-paused-1', verdict: 'paused' });
  const text = task(project, ['fast-lane', 'DH-1', '--full'], { as: COORD });
  const cancel = text.indexOf('hb run --cancel run-paused-1 --as claude:coord');
  const groom = text.indexOf('hb run hornbook-groom');
  assert.ok(cancel >= 0, text);
  assert.ok(groom > cancel, text);
  assert.match(text.slice(0, cancel), /run-paused-1 of DH-1 is paused/);
});

test('with no run journal the move says what it says today', () => {
  const project = selected();
  assert.equal(fs.existsSync(statePath(project, 'runs.jsonl')), false);
  assert.equal(task(project, ['fast-lane', 'DH-1', '--full'], { as: COORD }), TODAY);
});

test('with an ended run of the task the move says what it says today', () => {
  const project = selected();
  record(project, { run: 'run-ended-1', task: 'DH-1', workflow: 'hornbook-task' }, { run: 'run-ended-1', verdict: 'paused' }, { run: 'run-ended-1', verdict: 'blocked' });
  assert.equal(task(project, ['fast-lane', 'DH-1', '--full'], { as: COORD }), TODAY);
});
