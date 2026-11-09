import test from 'node:test';
import assert from 'node:assert/strict';
import { builderIdentity, builderRoot } from '../src/build.mjs';
import { treeHash, walk } from '../src/util.mjs';

test('builder records the complete host fingerprint including executable backlog libraries', () => {
  const files = walk(builderRoot).filter((f) => /^(bin|src|components\/backlog\/lib)\/|^package\.json$/.test(f));
  assert.ok(files.includes('components/backlog/lib/process-tree.mjs'));
  assert.equal(builderIdentity().hostFingerprint, treeHash(builderRoot, files));
});
