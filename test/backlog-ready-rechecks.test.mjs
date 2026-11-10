import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fixtures, gate, makeProject, snapshot, task, tmp, writeJsonFile } from './backlog-helpers.mjs';

const recheck = (project, findings, { as = 'codex:rev', env = { HB_SESSION: 's-rev' } } = {}) =>
  task(project, ['record', 'DH-1', 'recheck', '--file', writeJsonFile(tmp(), 'r.json', { subject: 'task', findings })], { as, env });

const stageOf = (project) => task(project, ['status', 'DH-1', '--json']).stage;
const reasons = (project) => gate(project, 'DH-1', 'READY').reasons.join('\n');

// A backlog imported whole: a READY task with no receipts but its migration, so its admission is the only evidence.
const migrated = () => snapshot('migrated ready', () => {
  const p = makeProject();
  task(p.project, ['init', '--prefix', 'DH'], { as: 'claude:coord' });
  const md = path.join(p.root, 'legacy.md');
  fs.writeFileSync(md, '## DH-1: Legacy work\n\n- **Outcome:** it worked.\n');
  task(p.project, ['migrate', md, '--stage', 'DH-1=READY', '--po', 'human:robert', '--coordinator', 'claude:coord'], { as: 'claude:coord' });
  return p;
});

test('a same-version recheck with a material finding moves READY back, blocks it, and the PO restores it after adjudication', () => {
  const { project } = fixtures.ready();
  assert.equal(stageOf(project), 'READY');
  recheck(project, [{ id: 'S1', severity: 'should', text: 'the scope is too broad' }]);
  // The write is recorded, not refused: READY falls to REFINING until the finding is adjudicated.
  assert.equal(stageOf(project), 'REFINING');
  assert.match(reasons(project), /unadjudicated material findings: .*S1/);

  const history = task(project, ['history', '--task', 'DH-1', '--json']).history;
  const receipt = history.find((r) => r.type === 'recheck').receipt;
  task(project, ['record', 'DH-1', 'adjudication', '--file', writeJsonFile(tmp(), 'a.json', { subject: 'task', dispositions: [{ receipt, finding: 'S1', disposition: 'accepted', note: 'scope tightened' }] })], { as: 'claude:coord' });
  assert.doesNotMatch(reasons(project), /unadjudicated/);
  // The approval recorded before the recheck predates the adjudication, so the PO decides again.
  assert.match(reasons(project), /PO approval predates the last adjudication/);
  task(project, ['ready', 'DH-1', '--channel', 'chat: recheck adjudicated'], { as: 'human:robert' });
  assert.equal(stageOf(project), 'READY');
});

test('a recheck of the current version with no material finding leaves READY in place', () => {
  const { project } = fixtures.ready();
  recheck(project, [{ id: 'N1', severity: 'nit', text: 'a wording nit' }]);
  assert.equal(stageOf(project), 'READY');
  assert.doesNotMatch(reasons(project), /unadjudicated/);
});

test("a drafter's recheck of its own version does not count", () => {
  const { project } = fixtures.ready();
  // claude:coord saved the current version, so its draft receipt marks it as the drafter.
  recheck(project, [{ id: 'S2', severity: 'blocker', text: 'my own review' }], { as: 'claude:coord' });
  assert.equal(stageOf(project), 'READY');
  assert.doesNotMatch(reasons(project), /unadjudicated/);
});

test('a migrated READY task keeps its admission without a finding on its version', () => {
  const { project } = migrated();
  assert.equal(stageOf(project), 'READY');
  recheck(project, [{ id: 'N1', severity: 'nit', text: 'a nit on legacy work' }]);
  assert.equal(stageOf(project), 'READY');
  // The migration is the version's recorded author, so its own recheck does not count either.
  recheck(project, [{ id: 'S3', severity: 'blocker', text: 'self review of the migration' }], { as: 'claude:coord' });
  assert.equal(stageOf(project), 'READY');
});

test('a migrated READY admission stops while an independent recheck holds an open material finding', () => {
  const { project } = migrated();
  assert.equal(stageOf(project), 'READY');
  recheck(project, [{ id: 'S4', severity: 'blocker', text: 'the legacy scope is unsound' }]);
  // The recheck is recorded; the admission stops and the task falls to REFINING until the finding is adjudicated.
  assert.equal(stageOf(project), 'REFINING');
  const ready = gate(project, 'DH-1', 'READY');
  assert.equal(ready.ok, false);
  assert.equal(ready.legacy, undefined);
});

test('a SIZE blocker in a same-version recheck blocks READY like any other material finding', () => {
  const { project } = fixtures.ready();
  const size = { id: 'SIZE', severity: 'blocker', text: 'the task text is over its size budget' };
  recheck(project, [size]);
  assert.equal(stageOf(project), 'REFINING');
  assert.match(reasons(project), /unadjudicated material findings: .*SIZE/);
  const receipt = task(project, ['history', '--task', 'DH-1', '--json']).history.find((r) => r.type === 'recheck').receipt;
  task(project, ['record', 'DH-1', 'adjudication', '--file', writeJsonFile(tmp(), 'a.json', { subject: 'task', dispositions: [{ receipt, finding: 'SIZE', disposition: 'accepted', note: 'task split' }] })], { as: 'claude:coord' });
  assert.doesNotMatch(reasons(project), /unadjudicated/);
});
