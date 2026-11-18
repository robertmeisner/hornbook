import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { storeDir } from '../src/util.mjs';

test('store selection follows the presence of the two names', () => {
  for (const [name, current, old, selected] of [
    ['neither', false, false, '.hornbook'],
    ['current', true, false, '.hornbook'],
    ['old', false, true, '.dev-harness'],
    ['both', true, true, '.hornbook'],
  ]) {
    const home = path.join(TEST_TMP, name);
    fs.mkdirSync(home);
    if (current) fs.mkdirSync(path.join(home, '.hornbook'));
    if (old) fs.mkdirSync(path.join(home, '.dev-harness'));
    assert.equal(storeDir({ HB_HOME: home }), path.join(home, selected));
  }
});
