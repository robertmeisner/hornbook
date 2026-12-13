import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { git, refine, task } from './backlog-helpers.mjs';
import { fixture } from './launch-fixture.mjs';
import { takeActivationLock } from '../src/task-launch.mjs';

test('release switch waits for all three listings and verifies the checkout before spawn', async t => {
  const { p, start, linked, activate, commit, publish, f, host } = fixture(t, 0);
  const side = linked();
  git(side, 'push', '-q', 'origin', 'side');
  const priorHost = host();
  task(p, ['new', 'Groom after activation'], { as: 'claude:coord' });
  refine(p, 'DH-1', 'claude:coord');
  const runs = [];
  for (const i of [9, 2, 3]) {
    const run = start(i);
    await run.reached();
    runs.push(run);
  }
  let waits = 0, waiting;
  const unlock = takeActivationLock(p, 'test:activation', { pollMs: 20, pause(ms) {
    assert.ok(fs.existsSync(p + '/.git/hb/delivery.lock'), 'activation excludes arrivals while draining');
    waiting ??= start(4);
    if (waits < runs.length) publish(runs[waits].id);
    waits++;
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  } });
  assert.ok(waits >= 3);
  for (const run of runs) assert.equal((await run.done).code, 0);
  await waiting.reached('selected-DH-4');
  try { activate('next'); } finally { unlock(); }
  const changed = await waiting.done;
  const uncommitted = await start(5).done;
  assert.deepEqual([changed.code, uncommitted.code], [1, 1]);
  assert.match(changed.out, /^hb: launch deferred: active release changed during launch selection; retry/m);
  assert.match(uncommitted.out, /^hb: launch deferred: active release differs from the project baseline/m);
  for (const i of [4, 5]) assert.ok(!fs.existsSync(f('pending-DH-' + i)));
  const finish = takeActivationLock(p);
  const behind = start(7, side, { cli: priorHost });
  try {
    await behind.reached('selected-DH-7');
    commit(false);
  } finally { finish(); }
  const refused = await behind.event();
  assert.match(refused.out, /older|behind|up to date/);
  assert.doesNotMatch(refused.out, /launch deferred: /);
  assert.match((await start(8).event()).out, /lacks the active release/);
  const missing = await start(1, p, { positional: false }).done;
  assert.match(missing.out, /lacks the active release/);
  git(p, 'push', '-q', 'origin', 'main');
  const fresh = start(6);
  await fresh.reached();
  assert.notEqual(host(), priorHost);
  assert.ok(fs.readFileSync(f('supervisor-DH-6'), 'utf8').startsWith(host()));
  assert.equal(fs.readFileSync(f('release-DH-6'), 'utf8'), 'next');
  publish(fresh.id);
  assert.equal((await fresh.done).code, 0);
  const stale = await start(10, side).event();
  assert.match(stale.out, /older|behind|up to date/);
  assert.doesNotMatch(stale.out, /launch deferred: /);
});
