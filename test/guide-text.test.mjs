// DH-991: guideText returns the whole user guide as one text: guide.md, then its linked topic files in link order,
// then (DH-1783) the topic files it does not link, by file name.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { guideText } from './guide-text.mjs';

let n = 0;
// A fixture docs folder: guide.md, plus topic files under guide/ when given.
function docs(guide, topics = {}) {
  const dir = path.join(TEST_TMP, `docs-${n++}`);
  fs.mkdirSync(path.join(dir, 'guide'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'guide.md'), guide);
  for (const [name, text] of Object.entries(topics)) fs.writeFileSync(path.join(dir, 'guide', name), text);
  return dir;
}

test('AC1: a guide that links no topic file comes back exactly as it is, with or without a guide/ folder', () => {
  const text = '# Guide\n\nSee [workflows](workflows.md) and [a guide/ mention](https://example.com/guide/x.md).';
  assert.equal(guideText(docs(text)), text);
  const bare = path.join(TEST_TMP, 'bare');
  fs.mkdirSync(bare);
  fs.writeFileSync(path.join(bare, 'guide.md'), text);
  assert.equal(guideText(bare), text);
});

test('AC1: linked topic files follow guide.md in order of first link, once each, joined by one newline', () => {
  const guide = '# Index\n[b](guide/b-topic.md#part)\n[a](guide/a-topic.md)\n[b again](guide/b-topic.md)\n';
  const dir = docs(guide, { 'a-topic.md': '# A\n', 'b-topic.md': '# B\nno end newline' });
  fs.writeFileSync(path.join(dir, 'guide', 'notes.txt'), 'not a topic');
  assert.equal(guideText(dir), `${guide}\n# B\nno end newline\n# A\n`);
});

test('AC1: a link with no file throws and names the file', () => {
  const dir = docs('[gone](guide/gone.md)\n');
  assert.throws(() => guideText(dir), (e) => e.message.includes(path.join(dir, 'guide', 'gone.md')));
});

// DH-1783: a page added on a task branch before the next release build regenerates the index still reads.
test('a .md file in guide/ that guide.md does not link follows the linked ones, by file name', () => {
  const guide = '[z](guide/z.md)\n';
  const dir = docs(guide, { 'z.md': 'Z', 'm.md': 'M', 'a.md': 'A' });
  assert.equal(guideText(dir), `${guide}\nZ\nA\nM`);
});

test('with no argument it reads the builder docs: docs/guide.md comes first', () => {
  const own = fs.readFileSync(path.join(import.meta.dirname, '../docs/guide.md'), 'utf8');
  assert.ok(guideText().startsWith(own));
});
