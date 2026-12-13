import test from 'node:test';
import assert from 'node:assert/strict';
import { git } from './backlog-helpers.mjs';
import { fixture } from './launch-fixture.mjs';

test('linked grooms overlap before listing and restore the public ref', async t => {
  const { p, f, start, linked, mark, publish } = fixture(t, 2, { privateRoute: true });
  const side = linked();
  const tip = dir => git(dir, 'rev-parse', 'HEAD');
  const tracking = () => git(p, 'rev-parse', 'origin/main');
  const original = tracking();
  const first = start(1);
  await first.reached('fetch-DH-1');
  assert.equal(tracking(), tip(p));
  const second = start(2, side);
  await second.reached('prepared-DH-2');
  mark('cut');
  await first.reached();
  await second.reached();
  for (const run of [first, second]) {
    assert.equal(tip(f('wt-' + run.id)), tip(p));
    publish(run.id);
    assert.equal((await run.done).code, 0);
  }
  assert.equal(tracking(), original);
  console.log('private', tip(p), 'restored', tracking());
});

test('last place admits ten builds and defers two until capacity returns', async t => {
  const { start, publish } = fixture(t, 12);
  const runs = [];
  for (let i = 1; i <= 10; i++) {
    const run = start(i);
    await run.reached();
    runs.push(run);
  }
  const full = async i => assert.match((await start(i).done).out, /deferred: .*parallel.max 10/);
  await full(11);
  for (const run of runs) publish(run.id);
  for (const run of runs) assert.equal((await run.done).code, 0);
  await full(12);
});

for (const mode of ['warn', 'refuse']) test('lower limit counts pending builds in ' + mode + ' mode', async t => {
  const { start, publish } = fixture(t, 2, { mode });
  const first = start(1);
  await first.reached();
  const second = start(2);
  if (mode === 'warn') {
    await second.reached();
    publish(second.id);
  }
  const result = await second.done;
  assert.equal(result.code, mode === 'warn' ? 0 : 1);
  assert.match(result.out, /task-run limit 1 reached: active count 1/);
  publish(first.id);
  assert.equal((await first.done).code, 0);
});

test('dead starter before supervisor handoff leaves both tasks free to launch', async t => {
  const { start, publish, mark } = fixture(t, 0);
  const abandoned = start(1, undefined, { env: { STOP_BEFORE: '1' } });
  await abandoned.reached('stop');
  abandoned.child.kill('SIGKILL');
  mark('resume');
  const stopped = await abandoned.done;
  assert.equal(stopped.code, null);
  for (const i of [2, 1]) {
    const run = start(i);
    await run.reached();
    publish(run.id);
    assert.equal((await run.done).code, 0);
  }
});
