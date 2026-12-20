import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { isMainThread, parentPort } from 'node:worker_threads';
import { checkFixture } from '../scripts/ci-fixture-check.mjs';
import { TEST_TMP } from './temp-root.mjs';

if (!isMainThread) {
  const { setup } = await import('./backlog-helpers.mjs');
  const copy = setup(1);
  const pointer = p => path.join(p.project, 'backlog', '.git');
  fs.copyFileSync(pointer(setup(1)), pointer(copy));
  parentPort.postMessage(await checkFixture(() => copy));
} else {
  const { default: test } = await import('node:test');
  const cache = fs.mkdtempSync(path.join(TEST_TMP, 'fixtures-'));
  const env = { ...process.env, HB_TEST_FIXTURES: cache, HB_TEST_TMP: TEST_TMP };
  const launch = `import('./scripts/ci-fixture-check.mjs').then(({ runProbe }) => runProbe(${JSON.stringify(import.meta.filename)}))`;

  for (const state of ['cold', 'warm']) test(`${state} cache rejects a cross-copy pointer without printing private paths`, () => {
    assert.equal(fs.readdirSync(cache).length === 0, state === 'cold');
    const result = spawnSync(process.execPath, ['-e', launch],
      { env, encoding: 'utf8', windowsHide: true });
    assert.equal(result.status, 1, result.stderr);
    assert.equal(result.stdout, '');
    assert.equal(result.stderr.trim(),
      'ci-fixture-check failed at verify backlog pointer. Check Git and rerun node scripts/ci-fixture-check.mjs after preparation.');
  });
}
