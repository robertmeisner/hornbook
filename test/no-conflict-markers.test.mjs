// A merge once committed conflict markers into README.md and the suite stayed green (DH-1352). Shipped text must hold
// none: a line opening with `<<<<<<< ` or `>>>>>>> `, a line that is `=======`, or the ours/theirs/origin markers mid-line.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import test from 'node:test';

const REPO = path.resolve(import.meta.dirname, '..');
const MARKER = '^(<<<<<<< |>>>>>>> |=======$)|<<<<<<< ours|>>>>>>> theirs|>>>>>>> origin/';
// Tracked files that hold markers on purpose, each with its reason. None today: src/wordmerge.mjs names a marker only
// mid-line, which the pattern does not match, and its tests and fixtures live under test/, which this scan skips.
const EXCEPTIONS = new Map();

test('no tracked file in README.md, docs/, components/ or src/ holds a conflict marker', () => {
  const r = spawnSync('git', ['grep', '-n', '-I', '-E', MARKER, '--', 'README.md', 'docs', 'components', 'src'], { cwd: REPO, encoding: 'utf8', windowsHide: true });
  assert.ok(r.status === 0 || r.status === 1, `git grep failed: ${r.stderr}`);
  const hits = r.stdout.split('\n').filter((line) => line && !EXCEPTIONS.has(line.slice(0, line.indexOf(':'))));
  assert.deepEqual(hits.map((line) => line.slice(0, 200)), [], 'conflict markers (file:line:text)');
});
