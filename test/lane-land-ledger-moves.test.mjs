// hb lane land while other writers move the ledger (DH-1699): a rival clone writes to origin's ledger right before
// chosen task reads and fence pushes of the landing. Fixture evidence only.
import assert from 'node:assert/strict';
import cp from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import test from 'node:test';
import { clone, startedOnly } from './backlog-helpers.mjs';
import { laneLand } from '../src/lane.mjs';
import { COORD, fixture, originMain, receipts, prepared } from './lane-fixture.mjs';
import { ledgerPush, rivalWrite } from './lock-race.mjs';

// No case here exercises heavy-slot admission (docs/testing.md); the waits between rounds and pushes are cut to 1 ms.
process.env.HB_HEAVY_CHECKS = '0';
process.env.HB_TEST_LEDGER_WAIT_MS = '1';

// Lands the lane while a rival writes `file` to origin's ledger before each process start `when` picks, at most `limit`
// times. Returns the landing's result or error and the rival's commits.
function landRacing(p, { file, when, limit = Infinity }) {
  startedOnly(p.project); // the starts of the program are the moments the rival writes
  const other = clone(p.root, p.remote, 'rival');
  const original = cp.spawnSync, moved = [];
  cp.spawnSync = function spawnSync(command, args, options) {
    if (moved.length < limit && when(command, args, options)) moved.push(rivalWrite(other, file).moved);
    return original.call(this, command, args, options);
  };
  syncBuiltinESMExports();
  try { return { result: laneLand(p.project, { actor: COORD }), moved }; } catch (error) { return { error, moved }; } finally {
    cp.spawnSync = original;
    syncBuiltinESMExports();
  }
}
// The landing's integration-check of DH-1, a task-script process of its validation.
const checkOfDH1 = (command, args) => command === process.execPath && args[1] === 'integration-check' && args[2] === 'DH-1';

test('unrelated writes: other tasks\' records written between the task reads and before the fence pushes, six times in all, do not stop the landing', () => {
  const p = fixture();
  const prep = prepared(p);
  const fencePush = (command, args, options) => Boolean(ledgerPush(command, args)) && options?.cwd === p.project;
  const { result, error, moved } = landRacing(p, { file: 'receipts/DH-99/race.txt', limit: 6, when: (c, a, o) => checkOfDH1(c, a) || fencePush(c, a, o) });
  assert.equal(error, undefined, error?.message);
  assert.equal(moved.length, 6);
  assert.equal(result.ok, true, result.lines.join('\n'));
  assert.equal(originMain(p), prep.head);
  assert.deepEqual(['DH-1', 'DH-2'].map((id) => receipts(p, id, 'verify').length), [1, 1]);
});

test('own write: a lane task\'s own receipt written before every validation round stops the landing with nothing pushed, naming the last moving commit', () => {
  const p = fixture();
  prepared(p);
  const before = originMain(p);
  const { error, moved } = landRacing(p, { file: 'receipts/DH-1/race.txt', when: checkOfDH1 });
  assert.ok(error, 'the landing stops');
  assert.ok(moved.length >= 2);
  assert.ok(error.message.includes(`${moved.at(-1).slice(0, 12)} "concurrent write of receipts/DH-1/race.txt"`), error.message);
  assert.match(error.message, /nothing is pushed or recorded/);
  assert.equal(originMain(p), before);
  assert.deepEqual(['DH-1', 'DH-2'].map((id) => receipts(p, id, 'verify')), [[], []]);
});
