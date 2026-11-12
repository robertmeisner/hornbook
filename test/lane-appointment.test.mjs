import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { git, task } from './backlog-helpers.mjs';
import { laneCheck, laneDrop, laneLand, lanePrep, laneStatus } from '../src/lane.mjs';
import { fixture, originMain, receipts, message, prepared, pushedWithoutRecord } from './lane-fixture.mjs';

test('every task of a pushed lane without its receipts can be given up, by the task\'s coordinator or PO only; the lane then ends', () => {
  const p = fixture();
  const prep = prepared(p);
  pushedWithoutRecord(p);
  // A failing check on the pushed head leaves no pass to record on.
  fs.rmSync(path.join(p.project, JSON.parse(fs.readFileSync(path.join(p.project, '.harness/integration/lane/current.json'), 'utf8')).result.records[0].output));
  process.env.FAKE_CHECK_FAIL = '1';
  try { assert.equal(laneCheck(p.project).ok, false); } finally { delete process.env.FAKE_CHECK_FAIL; }
  // Its record was lost, but origin holds the checked head: the status advises giving receipts up, never a split.
  assert.match(laneStatus(p.project).next, /^fix the cause and run hb lane check again, or hb lane drop --give-up <task> --as <coordinator>/);
  assert.match(message(() => laneDrop(p.project)), /give each up with hb lane drop --give-up/);
  assert.match(message(() => laneDrop(p.project, { giveUp: 'DH-1', actor: 'claude:other' })), /claude:other is not the coordinator .* of DH-1; nothing is given up/);
  task(p.project, ['delegate', 'DH-1', '--role', 'owner', '--delegate', 'codex:appointed', '--channel', 'chat: delegated'], { as: 'human:robert' });
  task(p.project, ['appoint-coordinator', 'DH-1', '--delegate', 'codex:appointed', '--channel', 'chat: appointed'], { as: 'codex:appointed' });
  const one = laneDrop(p.project, { giveUp: 'DH-1', actor: 'codex:appointed' });
  assert.match(one.lines.join('\n'), /hb task record DH-1 verify --file[\s\S]*the lane still owes DH-2 a receipt/);
  const two = laneDrop(p.project, { giveUp: 'DH-2', actor: 'human:robert' });
  assert.match(two.lines.join('\n'), /ends landed in part/);
  assert.deepEqual([laneStatus(p.project).lane, originMain(p), receipts(p, 'DH-1', 'verify'), receipts(p, 'DH-2', 'verify')], [null, prep.head, [], []]);
});

test('an owner-appointed coordinator lands only with target permission', () => {
  const p = fixture();
  const actor = 'codex:appointed';
  task(p.project, ['delegate', '*', '--role', 'owner', '--delegate', actor, '--channel', 'chat: owner delegation'], { as: 'human:robert' });
  task(p.project, ['appoint-coordinator', '*', '--delegate', actor, '--channel', 'chat: coordinator appointment'], { as: actor });
  const prep = lanePrep(p.project, ['DH-1', 'DH-2']);
  assert.equal(prep.ok, true, prep.lines.join('\n'));
  const check = laneCheck(p.project);
  assert.equal(check.ok, true, check.lines.join('\n'));
  assert.match(message(() => laneLand(p.project, { actor })), /integration\.allow does not name/);
  laneDrop(p.project);
  const configPath = path.join(p.project, 'harness.json');
  const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
  config.integration.allow[0].actors.push(actor);
  fs.writeFileSync(configPath, JSON.stringify(config));
  git(p.project, 'add', 'harness.json');
  git(p.project, 'commit', '-qm', 'allow appointed coordinator');
  git(p.project, 'push', '-q', 'origin', 'main');
  assert.equal(lanePrep(p.project, ['DH-1', 'DH-2']).ok, true);
  assert.equal(laneCheck(p.project).ok, true);
  const landed = laneLand(p.project, { actor });
  assert.deepEqual(landed.tasks, ['DH-1', 'DH-2']);
});
