import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { thawWorkflowSources } from './archon-fixtures.mjs';

test('snapshot cleanup leaves adjacent stores and linked directories alone', () => {
  const home = path.join(TEST_TMP, 'home');
  const store = path.join(home, 'workflow-source/store');
  const snapshot = path.join(store, 'hash/nested');
  const adjacent = path.join(home, 'workflow-source/store-backup/hash');
  const outside = path.join(TEST_TMP, 'other/workflow-source/store/hash');
  for (const dir of [snapshot, adjacent, outside]) fs.mkdirSync(dir, { recursive: true });
  fs.symlinkSync(path.join(TEST_TMP, 'other'), path.join(home, 'link'), 'junction');
  fs.symlinkSync(outside, path.join(store, 'link'), 'junction');
  fs.writeFileSync(path.join(snapshot, 'workflow.yaml'), 'fixture');
  const mode = dir => fs.statSync(dir).mode;
  const before = [adjacent, outside].map(mode);
  try {
    fs.chmodSync(snapshot, 0o555);
    thawWorkflowSources(home);
    assert.deepEqual([adjacent, outside].map(mode), before);
    fs.rmSync(snapshot, { recursive: true });
  } finally {
    if (fs.existsSync(snapshot)) fs.chmodSync(snapshot, 0o700);
  }
});
