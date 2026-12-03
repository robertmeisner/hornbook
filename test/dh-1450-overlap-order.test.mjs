import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

// DH-1450: an order the groom proposes in its `Backlog overlap:` line ("X lands first", both change the same text) is also a
// dependency of the proposal, so the claim and the build wait for that task while READY may still be recorded. The rule is
// shipped text (one paragraph of the hornbook-groom draft prompt, the guide and the workflow table), so these checks read
// the source files with fs and look for the sentences the task names.
const root = path.resolve(import.meta.dirname, '..');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8').replace(/\r\n/g, '\n');
const present = (text, strings, what) => assert.deepEqual(strings.filter((s) => !text.includes(s)), [], `${what} must contain these`);

// The prompt of the drafter: the draft node, from its id line to the next node, and its one paragraph with the overlap line.
const draftNode = () => {
  const text = read('components/workflows/hornbook-groom/hornbook-groom.yaml');
  const at = text.indexOf('        - id: draft\n');
  assert.ok(at >= 0, 'the draft node is in hornbook-groom.yaml');
  const rest = text.slice(at + 1);
  const end = rest.search(/\n        - id: /);
  return end === -1 ? rest : rest.slice(0, end);
};
const overlapParagraph = () => {
  const paragraphs = draftNode().split('\n\n').filter((p) => p.includes('Backlog overlap:'));
  assert.equal(paragraphs.length, 1, 'one paragraph of the draft prompt asks for the overlap line');
  return paragraphs[0].replace(/\s+/g, ' ');
};
// The one sentence of a text that holds a marker.
const sentenceWith = (text, marker) => {
  const found = text.split(/(?<=\.) /).filter((s) => s.includes(marker));
  assert.equal(found.length, 1, `one sentence holds ${marker}`);
  return found[0];
};

test('the overlap paragraph asks for a dependency', () => {
  const sentence = sentenceWith(overlapParagraph(), "in the proposal's `dependencies`");
  present(sentence, ['open task', 'lands first', 'both tasks change the same text', 'the claim and the build wait', 'not READY'], 'the dependency sentence');
});

test('the dependency is bounded', () => {
  const sentence = sentenceWith(overlapParagraph(), 'not made a dependency');
  present(sentence, ['only shares a file', 'a file many tasks name by habit'], 'the bound sentence');
});

test('the guide and the workflow table say it', () => {
  const guide = read('docs/guide/tasks.md').split('\n').filter((l) => l.includes('**Backlog overlap.**'));
  assert.equal(guide.length, 1, 'one "Backlog overlap" paragraph in docs/guide/tasks.md');
  const row = read('docs/workflows.md').split('\n').filter((l) => l.startsWith('| `draft` |') && l.includes('Backlog overlap:'));
  assert.equal(row.length, 1, 'one draft row of hornbook-groom in docs/workflows.md');
  for (const [text, what] of [[guide[0], 'the guide paragraph'], [row[0], 'the draft row']]) {
    const sentence = sentenceWith(text, '`dependencies`');
    present(sentence, ['lands first', 'same text', 'the claim and the build wait until that task is DONE', 'dependency override'], what);
    assert.doesNotMatch(sentence, /READY (?:waits|is held)/, `${what} does not say READY waits`);
  }
});
