import test from 'node:test';
import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { historicalHost } from './historical-recovery-fixture.mjs';
import { removeFolder } from './remove-folder.mjs';
import { TEST_TMP } from './temp-root.mjs';

test('historical extraction keeps the destination out of Git Bash tar arguments', () => {
  const root = fs.mkdtempSync(path.join(TEST_TMP, 'historical-tar-'));
  const original = childProcess.spawnSync;
  childProcess.spawnSync = function (file, args, options) {
    if (file === 'tar') {
      assert.deepEqual(args, ['-xf', '-']);
      assert.equal(options.cwd, path.join(root, 'historical'));
    }
    return original.call(this, file, args, options);
  };
  syncBuiltinESMExports();
  try {
    const { historical } = historicalHost(root);
    assert.ok(fs.existsSync(path.join(historical, 'package.json')));
  } finally {
    childProcess.spawnSync = original;
    syncBuiltinESMExports();
    removeFolder(root);
  }
});
