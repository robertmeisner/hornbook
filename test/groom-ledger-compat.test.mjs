// The groom's risk reviewer must require a task that changes the ledger's shape to state, and check, how the
// previous release reads the new record, so a rollback cannot leave the backlog unreadable.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

const root = path.join(import.meta.dirname, '..');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8').replace(/\r\n/g, '\n');
// Case-insensitive, so a sentence-initial capital still matches the full asserted phrase.
const has = (text, phrase) => text.toLowerCase().includes(phrase.toLowerCase());

// The body of one `- id: <name>` node, up to the next node at the same indentation.
function nodeBody(yaml, name) {
  const lines = yaml.split('\n');
  const start = lines.findIndex((line) => new RegExp(`^\\s*- id: ${name}$`).test(line));
  assert.notEqual(start, -1, `${name} node is missing`);
  const own = lines[start].match(/^ */)[0].length;
  let end = start + 1;
  while (end < lines.length && !new RegExp(`^ {${own}}- id:`).test(lines[end])) end++;
  return lines.slice(start, end).join('\n');
}

// The node's `prompt:` block scalar without its round-1-only paragraph, so a rule placed only there does not count.
function everyRoundPrompt(yaml, name) {
  const lines = nodeBody(yaml, name).split('\n');
  const start = lines.findIndex((line) => /^\s*prompt: \|\s*$/.test(line));
  assert.notEqual(start, -1, `${name} has no prompt block`);
  const own = lines[start].match(/^ */)[0].length;
  let end = start + 1;
  while (end < lines.length && (!lines[end].trim() || lines[end].match(/^ */)[0].length > own)) end++;
  return lines.slice(start + 1, end).join('\n').split(/\n\s*\n/)
    .filter((paragraph) => !paragraph.trimStart().startsWith('If this is round 1,'))
    .join('\n\n');
}

// The Grooming and decline section of the delivery skill, up to the next level-two heading.
function section(text, heading) {
  const lines = text.split('\n');
  const start = lines.findIndex((line) => line === `## ${heading}`);
  assert.notEqual(start, -1, `${heading} section is missing`);
  const end = lines.findIndex((line, i) => i > start && line.startsWith('## '));
  return lines.slice(start, end < 0 ? undefined : end).join('\n');
}

// The `grill-risk` row of the node table.
function docRow(text, name) {
  const line = text.split('\n').find((l) => l.startsWith(`| \`${name}\` |`));
  assert.ok(line, `${name} row is missing from docs/workflows.md`);
  return line;
}

const CASE = 'a task that adds or changes a ledger receipt, a field or a record shape';
const SEVERITY = 'a statement the reader contradicts is a blocker';

// grill-structure carries the same duty for a small task's one combined grill, where grill-risk does not run (DH-1280).
for (const node of ['grill-risk', 'grill-structure']) test(`the ${node} prompt requires the previous release reader check for a ledger change`, () => {
  const prompt = everyRoundPrompt(read('components/workflows/hornbook-groom/hornbook-groom.yaml'), node);
  for (const phrase of [
    CASE,
    'previous release',
    'release in force at the claim baseline',
    'receipt types',
    "the rules it applies to their fields",
    'a receipt it does not know',
    'claim-baseline task script',
    'without a ledger error',
    SEVERITY,
    'a missing statement or check is a should finding',
  ]) {
    assert.ok(has(prompt, phrase), `${node} prompt does not name: ${phrase}`);
  }
});

test('the hb-delivery Grooming and decline section states the same rule for groom authors', () => {
  const text = section(read('components/delivery/skills/hb-delivery/backlog.md'), 'Grooming and decline');
  for (const phrase of [
    CASE,
    'previous release',
    'claim-baseline task script',
    'without a ledger error',
    'a receipt it does not know',
    SEVERITY,
    'a missing statement or check is a should finding',
  ]) {
    assert.ok(has(text, phrase), `Grooming and decline does not name: ${phrase}`);
  }
});

test('the docs grill-risk row names the ledger compatibility duty', () => {
  const row = docRow(read('docs/workflows.md'), 'grill-risk');
  for (const phrase of ['previous release', 'claim-baseline task script', 'without a ledger error', 'blocker', 'should finding']) {
    assert.ok(has(row, phrase), `docs grill-risk row does not name: ${phrase}`);
  }
});
