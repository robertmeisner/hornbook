// DH-2247: the text a release ships is copied into every project that uses hb, so it names none of the owner's other
// projects. DH-3010: neither do the tests and .gitignore, which are published with the source. This reads those roots with
// fs (no build) and names each path:line that holds a deny-listed name.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { walk } from '../../src/util.mjs';

const root = path.resolve(import.meta.dirname, '../..');
const ROOTS = ['components', 'docs/guide.md', 'docs/guide', 'profiles', 'model-sets', 'docs/model-guidance.json', 'test', '.gitignore'];
// Joined at run time so this file itself holds neither name whole.
const DENY = ['nove' + 'numa', 'co' + 'ri'];
// A name matches when no letter or digit touches it, so `NAME_KEY` and `../name-schema` match and a longer word does not.
const deny = new RegExp(`(?<![\\p{L}\\p{N}])(?:${DENY.join('|')})(?![\\p{L}\\p{N}])`, 'iu');

const files = () => ROOTS.flatMap((r) => {
  const abs = path.join(root, r);
  return fs.statSync(abs).isDirectory() ? walk(abs).map((f) => `${r}/${f}`) : [r];
});

test('the matcher catches a deny name as a prefix and ignores a longer word holding it', () => {
  const [name] = DENY;
  assert.equal(deny.test(`${name.toUpperCase()}_CLAUDE_API_KEY`), true);
  assert.equal(deny.test(`../${name}-schema/x`), true);
  assert.equal(deny.test(`an ${name}ous word`), false);
});

test('no shipped source file, test or ignore line names another project', () => {
  const hits = [];
  for (const file of files()) {
    const body = fs.readFileSync(path.join(root, file));
    if (body.includes(0)) continue; // binary
    body.toString('utf8').split('\n').forEach((line, i) => { if (deny.test(line)) hits.push(`${file}:${i + 1}`); });
  }
  assert.deepEqual(hits, []);
});
