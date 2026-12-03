// DH-1404 (split from DH-1398): a parallel.additive entry may be a name pattern with `*` in its last segment, so a family
// of dictionary files that every task adds keys to is shared between claims instead of building one task at a time.
import assert from 'node:assert/strict';
import test from 'node:test';
import { parallelSettings, pathOverlap } from '../components/backlog/lib/groom.mjs';
import { ownershipOverlap } from '../components/backlog/task.mjs';

const settings = () => parallelSettings({ parallel: { additive: ['src/content/diary-copy*.ts'] } }).exclusive;
const file = 'src/content/diary-copy-pl.ts';

test('pattern shared', () => {
  const exclusive = settings();
  for (const overlap of [pathOverlap, (a, b, e) => ownershipOverlap(a, b, e, 'linux')]) {
    // Two tasks that name the same matching file, and that file against a claim on the folder that holds it.
    assert.deepEqual(overlap([file], [file], exclusive), { blocking: [], shared: [file] });
    assert.deepEqual(overlap([file], ['src/content/'], exclusive), { blocking: [], shared: [file] });
    assert.deepEqual(overlap(['src/content/'], [file], exclusive), { blocking: [], shared: ['src/content/'] });
  }
  // A Windows path-ownership answer compares case-insensitively and still matches the pattern.
  assert.deepEqual(ownershipOverlap(['src\\Content\\Diary-Copy-PL.ts'], [file], exclusive, 'win32').blocking, []);
});

test('pattern limits', () => {
  const exclusive = settings();
  for (const overlap of [pathOverlap, (a, b, e) => ownershipOverlap(a, b, e, 'linux')]) {
    // A source file the pattern does not match still blocks, beside a matching one and against the folder.
    assert.deepEqual(overlap([file, 'src/content/other.ts'], [file, 'src/content/other.ts'], exclusive).blocking, [['src/content/other.ts', 'src/content/other.ts']]);
    assert.equal(overlap(['src/content/other.ts'], ['src/content/'], exclusive).blocking.length, 1);
    // Two folder-wide claims, and a task path that itself holds `*`, never match a pattern: only a concrete file does.
    assert.equal(overlap(['src/content/'], ['src/content/'], exclusive).blocking.length, 1);
    assert.equal(overlap(['src/content/diary-copy*.ts'], ['src/content/diary-copy*.ts'], exclusive).blocking.length, 1);
    // A `*` never crosses `/`.
    assert.equal(overlap(['src/content/diary-copy/x.ts'], ['src/content/diary-copy/x.ts'], exclusive).blocking.length, 1);
  }
  // The exclusive list still wins.
  const both = parallelSettings({ parallel: { exclusive: [file], additive: ['src/content/diary-copy*.ts'] } }).exclusive;
  assert.equal(pathOverlap([file], [file], both).blocking.length, 1);
  // A pattern outside the last segment, `?`, brackets, no literal extension, the root, `..` or an absolute path is refused.
  for (const bad of ['src/*/x.ts', 'src/content/diary-copy?', 'src/content/diary-copy*', 'src/content/*.*', 'src/[ab]*.ts', '*.ts', './*.ts', '../src/*.ts', '/src/*.ts']) {
    assert.throws(() => parallelSettings({ parallel: { additive: [bad] } }),
      (e) => e.message.startsWith('hb.json parallel.additive must be an array of exact file paths, or folder paths ending in /, below the repository root') && e.message.includes(JSON.stringify([bad]).slice(1, -1)), bad);
  }
  assert.doesNotThrow(() => parallelSettings({ parallel: { additive: ['src/locales/*.json', 'src/content/diary-copy*.ts'] } }));
});
