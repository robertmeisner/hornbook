// DH-804: the old state folder name .harness is in code only in the names.mjs copies and the hook inline lookup.
// DH-1778 moved this tree-wide rule out of hornbook-state-folder.test.mjs into a fast file of its own, so a build
// whose change adds a code file holding the name fails its own quick checks; no single changed file selects a rule that reads every file.
// DH-1784 moved it into test/scan/, whose files every quick and changed tier runs by path, with no list entry.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { STATE_DIRS } from '../../src/names.mjs';
import { walk } from '../../src/util.mjs';

const root = path.resolve(import.meta.dirname, '..', '..');

test('DoD: the literal .harness is in code only in the names.mjs copies and the hook inline lookup', () => {
  const allowed = ['src/names.mjs', 'components/backlog/lib/names.mjs', 'components/workflows/.shared/names.mjs', 'components/core/hooks/session-start.mjs'];
  const files = ['src', 'bin', 'components'].flatMap((d) => walk(path.join(root, d)).map((f) => path.join(d, f).split(path.sep).join('/'))).filter((f) => /\.(mjs|cjs|js)$/.test(f));
  // A property such as `run.harness?.release` or `report.harnessGitConfig` is not the folder; whole-line comments are not code.
  const folder = /(?<![\w$)\]?])\.harness(?![\w?.$])/;
  const found = files.filter((f) => !allowed.includes(f) && fs.readFileSync(path.join(root, f), 'utf8').split('\n').some((l) => !/^\s*\/\//.test(l) && folder.test(l)));
  assert.deepEqual(found, []);
  // The hook holds a lookup of its own; the other three allowed files are the lookup everything else goes through.
  assert.deepEqual(STATE_DIRS, ['.hornbook', '.harness']);
  const [first, ...copies] = allowed.slice(0, 3).map((f) => fs.readFileSync(path.join(root, f)));
  for (const copy of copies) assert.ok(first.equals(copy));
});
