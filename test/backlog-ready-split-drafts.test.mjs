// hb task ready refuses a task whose last groom run left split drafts at its current version (DH-1274).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { ledgerTip, setup, task, taskPath, tmp, writeJsonFile } from './backlog-helpers.mjs';
import { groomRun } from './groom-split-fixture.mjs';

const PO = 'human:robert';
const COORD = 'claude:coord';
const status = (project, id = 'DH-1') => task(project, ['status', id, '--json']);

test('ready refuses a task whose last groom left split drafts', () => {
  const p = setup(1);
  const { run } = groomRun(p.project);
  const before = ledgerTip(p.remote);
  const message = task(p.project, ['ready', 'DH-1', '--channel', 'chat: approve'], { as: PO, fail: true });
  assert.match(message, new RegExp(`DH-1 was split by groom run ${run}: its last round holds 2 child drafts; create the children with hb task split DH-1 --run ${run} --as <po-or-coordinator>, or change the task text to deliver it whole`));
  assert.equal(ledgerTip(p.remote), before, 'a refusal writes nothing');
  assert.notEqual(status(p.project).stage, 'READY');

  // The command it names works, and each child it creates is approved as usual.
  task(p.project, ['split', 'DH-1', '--run', run], { as: PO });
  task(p.project, ['ready', 'DH-2', '--channel', 'chat: approve the child'], { as: PO });
  assert.equal(status(p.project, 'DH-2').stage, 'READY');
});

test('ready still approves when no drafts can be found', () => {
  const p = setup(1);
  groomRun(p.project, { drafts: 0 });
  task(p.project, ['ready', 'DH-1', '--channel', 'chat: approve'], { as: PO });
  assert.equal(status(p.project).stage, 'READY');

  const q = setup(1);
  const { artifacts } = groomRun(q.project);
  fs.rmSync(artifacts, { recursive: true });
  task(q.project, ['ready', 'DH-1', '--channel', 'chat: approve'], { as: PO });
  assert.equal(status(q.project).stage, 'READY');
});

test('ready approves a task whose last groom left drafts but failed (DH-1948)', () => {
  const p = setup(1);
  groomRun(p.project, { status: 'failed', verdict: 'blocked' });
  task(p.project, ['ready', 'DH-1', '--channel', 'chat: approve'], { as: PO });
  assert.equal(status(p.project).stage, 'READY');
});

test('a decline is recorded and a changed task text lifts the refusal', () => {
  const p = setup(1);
  groomRun(p.project);
  task(p.project, ['ready', 'DH-1', '--decline', '--channel', 'chat: not this one'], { as: PO });
  const decisions = task(p.project, ['history', '--task', 'DH-1', '--json']).history.filter((r) => r.type === 'po-decision');
  assert.deepEqual(decisions.map((r) => JSON.parse(fs.readFileSync(path.join(p.project, 'backlog', r.receipt), 'utf8')).outcome), ['decline']);

  // A normative edit gives a version no round settled at; a fresh grill of it is then approved.
  const file = taskPath(p.project, 'DH-1');
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('Do DH-1.', 'Deliver DH-1 whole.'));
  task(p.project, ['save', 'DH-1', '--json'], { as: COORD });
  task(p.project, ['record', 'DH-1', 'grill', '--file', writeJsonFile(tmp(), 'g.json', { findings: [] })], { as: 'claude:reviewer', env: { HB_SESSION: 's-rev' } });
  task(p.project, ['ready', 'DH-1', '--channel', 'chat: approve'], { as: PO });
  assert.equal(status(p.project).stage, 'READY');
});
