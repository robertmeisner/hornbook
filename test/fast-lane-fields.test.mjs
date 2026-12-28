// A coordinator's observable fast-lane choice names every empty required field and records nothing (DH-2149).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import { fixtures, task, taskPath, tmp, writeJsonFile } from './backlog-helpers.mjs';

const COORD = 'claude:coord', PO = 'human:robert';
const choose = (project, opts) => task(project, ['fast-lane', 'DH-1', '--attest', 'observable'], { as: COORD, ...opts });
const selections = (project) => task(project, ['history', 'DH-1', '--json']).history.filter((r) => r.type === 'fast-lane');

// DH-1 with the lane on and environment, permissions and paths blanked, as DH-2148 was on 2026-12-14.
function blanked() {
  const { project } = fixtures.tasks(1);
  task(project, ['set', 'fastLane', '{"enabled":true}'], { as: PO });
  const file = taskPath(project, 'DH-1');
  const filled = fs.readFileSync(file, 'utf8');
  fs.writeFileSync(file, filled.replace('environment: local', 'environment: ""').replace('permissions: none', 'permissions: ""').replace(/^paths:\n {2}- .*$/m, 'paths: []'));
  task(project, ['save', 'DH-1'], { as: COORD });
  return { project, file, filled };
}

test('an observable choice names every empty required field', () => {
  const { project } = blanked();
  const err = choose(project, { fail: true });
  const line = err.split('\n').find((l) => l.includes('required fields are empty'));
  assert.ok(line, err);
  assert.match(line, /required fields are empty: environment, permissions, paths; fill them, save the task with hb task save DH-1, then run this command again/);
});

test('a refused choice writes no selection', () => {
  const { project } = blanked();
  choose(project, { fail: true });
  assert.deepEqual(selections(project), []);
});

test('several problems are named together in one line', () => {
  const { project, file } = blanked();
  const text = fs.readFileSync(file, 'utf8');
  fs.writeFileSync(file, text.replace(/(<!-- AC:BEGIN -->)[\s\S]*?(<!-- AC:END -->)/, '$1\n- [ ] #1 One\n- [ ] #2 Two\n- [ ] #3 Three\n- [ ] #4 Four\n$2'));
  task(project, ['save', 'DH-1'], { as: COORD });
  assert.match(choose(project, { fail: true }), /one to 3 nonempty acceptance criteria are required; required fields are empty: environment, permissions, paths; fill them/);
});

test('filled fields need one choice', () => {
  const { project, file, filled } = blanked();
  fs.writeFileSync(file, filled);
  task(project, ['save', 'DH-1'], { as: COORD });
  choose(project);
  task(project, ['ready', 'DH-1', '--channel', 'approved'], { as: PO });
  assert.equal(task(project, ['status', 'DH-1', '--json']).stage, 'READY');
  assert.equal(selections(project).length, 1);
});

for (const attest of ['observable', 'signs']) test('filled fields need one choice after handover with ' + attest, () => {
  const { project } = fixtures.tasks(1);
  task(project, ['set', 'fastLane', '{"enabled":true,"auto":true}'], { as: PO });
  const file = taskPath(project, 'DH-1');
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(/^(po|coordinator|implementer):.*$/gm, "$1: ''"));
  task(project, ['save', 'DH-1'], { as: PO });
  const appoint = (roles) => {
    const auth = { owner: PO, delegate: COORD, roles, tasks: ['DH-1'], words: 'Appoint the coordinator for ' + roles.join(', '), source: 'fixture instruction' };
    task(project, ['handover', 'DH-1', '--authorization', writeJsonFile(tmp(), 'auth.json', auth)], { as: COORD });
  };
  appoint(['po', 'coordinator']);
  const args = ['fast-lane', 'DH-1', '--attest', attest];
  assert.match(task(project, args, { as: COORD, fail: true }), /required fields are empty: .*implementer/);
  assert.deepEqual(selections(project), []);
  appoint(['implementer']);
  task(project, args, { as: COORD });
  task(project, ['ready', 'DH-1', '--channel', 'approved'], { as: COORD });
  assert.equal(task(project, ['status', 'DH-1', '--json']).stage, 'READY');
  assert.equal(selections(project).length, 1);
});
