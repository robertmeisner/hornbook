import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fixture } from './launch-fixture.mjs';
import { takeActivationLock } from '../src/task-launch.mjs';

test('release switch waits for all three listings and verifies the checkout before spawn', async t => {
  const { p, start, linked, activate, commit, publish, f } = fixture(t, 0);
  const side = linked();
  const runs = [];
  for (const i of [1, 2, 3]) {
    const run = start(i);
    await run.reached();
    runs.push(run);
  }
  let waits = 0;
  const unlock = takeActivationLock(p, 'test:activation', { pollMs: 20, pause(ms) {
    if (waits < runs.length) publish(runs[waits].id);
    waits++;
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  } });
  assert.ok(waits >= 3);
  for (const run of runs) assert.equal((await run.done).code, 0);
  const waiting = start(4);
  await waiting.reached('selected-DH-4');
  activate('next');
  unlock();
  assert.match((await waiting.done).out, /retry/i);
  assert.match((await start(5).done).out, /HEAD|commit/i);
  for (const i of [4, 5]) assert.ok(!fs.existsSync(f('pending-DH-' + i)));
  commit();
  const fresh = start(6);
  await fresh.reached();
  publish(fresh.id);
  assert.equal((await fresh.done).code, 0);
  assert.match((await start(7, side).done).out, /older|behind|up to date/);
});
