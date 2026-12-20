import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { TEST_TMP } from './temp-root.mjs';
import test from 'node:test';

const cache = fs.mkdtempSync(path.join(TEST_TMP, 'fixtures-'));
const env = { ...process.env, HB_TEST_FIXTURES: cache, HB_TEST_TMP: TEST_TMP };

for (const state of ['cold', 'warm']) test(state + ': a readable pointer into another copy stops the probe without printing private paths', () => {
  assert.equal(fs.readdirSync(cache).length === 0, state === 'cold');
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', `
    import fs from 'node:fs';
    import path from 'node:path';
    import { setup } from './test/backlog-helpers.mjs';
    import { checkFixture, fail } from './scripts/ci-fixture-check.mjs';
    const copy = setup(1);
    const pointer = p => path.join(p.project, 'backlog', '.git');
    fs.copyFileSync(pointer(setup(1)), pointer(copy));
    const failure = await checkFixture(() => copy);
    if (failure) fail(failure);
  `], { env, encoding: 'utf8', windowsHide: true });
  assert.equal(result.status, 1, result.stderr);
  assert.equal(result.stdout, '');
  assert.equal(result.stderr.trim(),
    'ci-fixture-check failed at verify backlog pointer. Check Git and rerun node scripts/ci-fixture-check.mjs after preparation.');
});
