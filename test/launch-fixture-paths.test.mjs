import test from 'node:test';
import assert from 'node:assert/strict';
import { posix, win32 } from 'node:path';
import { launchMarkers } from './launch-fixture.mjs';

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
