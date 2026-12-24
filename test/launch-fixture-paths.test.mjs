import test from 'node:test';
import assert from 'node:assert/strict';
import { join, posix, win32 } from 'node:path';
import fs from 'node:fs';
import { TEST_TMP } from './temp-root.mjs';
import { fixture, launchMarkers, onMarker } from './launch-fixture.mjs';

for (const [platform, root] of [[posix, '/scratch space'], [win32, 'C:/scratch space']]) {
  for (const [marker, target, unrelated] of [
    ['binary', 'tools/archon/test/node.exe', ['mytools/archon/node', 'tools/archon-old/node']],
    ['lock', 'repo/delivery.lock', ['repo/redelivery.lock', 'delivery.lock.old', 'delivery.lock/file']],
    ['snapshot', 'hb/view-123/file', ['otherhb/view-123/file', 'hb/views/file']],
  ]) {
    test(platform.join(root, target) + ' matches only the intended launch marker', () => {
      const none = { binary: false, lock: false, snapshot: false };
      assert.deepEqual(launchMarkers(platform.join(root, target)), { ...none, [marker]: true });
      for (const other of unrelated) assert.deepEqual(launchMarkers(platform.join(root, other)), none, other);
    });
  }
}

test('a silent launch watcher still finds a newly published marker', t => {
  const file = join(TEST_TMP, 'resume');
  t.mock.timers.enable({ apis: ['setInterval'] });
  const act = t.mock.fn(), close = t.mock.fn();
  t.mock.method(fs, 'watch', dir => {
    assert.equal(dir, TEST_TMP);
    return { close };
  });
  onMarker(fs, TEST_TMP, file, act);
  assert.equal(close.mock.callCount(), 0);
  assert.equal(act.mock.callCount(), 0);
  fs.writeFileSync(file, '');
  t.mock.timers.tick(1000);
  assert.equal(close.mock.callCount(), 1, 'missed resume marker');
  assert.equal(act.mock.callCount(), 1);
});

for (const outcome of ['immediate', 'notification', 'recheck', 'cancel', 'final read', 'missing']) {
  test('launch marker settles once on ' + outcome, t => {
    const file = join(TEST_TMP, outcome);
    const mark = () => fs.writeFileSync(file, '');
    const cancel = new AbortController();
    const act = t.mock.fn(), missing = t.mock.fn(), close = t.mock.fn();
    let notify, recheck;
    t.mock.method(fs, 'watch', (dir, check) => {
      assert.equal(dir, TEST_TMP);
      notify = check;
      return { close };
    });
    // Hold the interval back so only the deadline can perform the final read.
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const interval = {};
    t.mock.method(globalThis, 'setInterval', (check, ms) => {
      assert.ok(ms > 0 && ms <= 1000);
      recheck = check;
      return interval;
    });
    const clear = t.mock.method(globalThis, 'clearInterval', handle => assert.equal(handle, interval));
    const clearDeadline = t.mock.method(globalThis, 'clearTimeout');
    if (outcome === 'immediate') mark();
    onMarker(fs, TEST_TMP, file, act, cancel.signal, missing);
    if (outcome !== 'immediate') assert.equal(close.mock.callCount(), 0);
    switch (outcome) {
      case 'cancel': cancel.abort(); break;
      case 'notification': mark(); notify(); break;
      case 'recheck': mark(); recheck(); break;
      case 'missing':
      case 'final read':
        t.mock.timers.tick(44999);
        assert.equal(close.mock.callCount(), 0);
        if (outcome === 'final read') mark();
        t.mock.timers.tick(1);
    }
    assert.equal(close.mock.callCount(), 1);
    assert.equal(clear.mock.callCount(), 1);
    assert.equal(clearDeadline.mock.callCount(), 1);
    mark();
    notify();
    recheck();
    cancel.abort();
    t.mock.timers.tick(45000);
    assert.equal(close.mock.callCount(), 1);
    assert.equal(act.mock.callCount(), outcome === 'cancel' || outcome === 'missing' ? 0 : 1);
    assert.equal(missing.mock.callCount(), outcome === 'missing' ? 1 : 0);
  });
}

test('a slow launch is waited for while its launcher still runs', async t => {
  const { start, mark } = fixture(t, 0);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const run = start(1, undefined, { env: { STOP_BEFORE: '1' } });
  const reached = run.reached('stop');
  t.mock.timers.tick(299000); // Just under the five minutes hb gives a launch.
  t.mock.timers.reset(); // The cleanup's waits need the real clock.
  try { await reached; } finally { mark('resume'); }
});

test('a launcher that ended without the marker fails at once with its own output', async t => {
  const { start } = fixture(t, 0);
  t.mock.timers.enable({ apis: ['setTimeout'] }); // No limit can pass, so only the launcher's end settles the wait.
  await assert.rejects(start(99).reached('stop'), /DH-99/);
  t.mock.timers.reset();
});

test('a launch whose test was cut off ends by itself', async t => {
  const { start, wait } = fixture(t, 0, { engineMs: 3000 });
  const run = start(1);
  await run.reached();
  await wait('done-DH-1'); // The supervisor's end; nothing publishes the run or marks it finished.
  assert.equal((await run.done).code, 1);
});
