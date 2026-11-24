// DH-1043: an acceptance criterion names a check with the result expected before the change and after it, and the
// groom's prompts and the user documentation say so. These checks read the source files with fs, no build, and
// assert the sentences the task names, so a reworded line fails here and not in someone's project.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

const root = path.join(import.meta.dirname, '..');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8').replace(/\r\n/g, '\n');
// One line, so a phrase split across a wrapped paragraph still reads.
const oneLine = (text) => text.replace(/\s+/g, ' ');

const FORM = 'A criterion names a check a person can run: the command or the stated inspection, and the result expected before the change and after it, red then green for a change and pass at both for a prerequisite.';
const INSPECTION = 'A criterion that cannot be a command states the observation that settles it, and one that names neither expected result is a should finding for the grills, which run no command to establish it.';
const DRAFT = 'Write each acceptance criterion as a named check a person can run: the command or the stated inspection, and the result expected before the change and after it, red then green for a change and pass at both for a prerequisite, as task-fields.md requires.';
const GRILL = 'A criterion that names neither the result expected before the change nor the result expected after it is a should finding; do not run the check to establish it.';
const RULE = 'Each acceptance criterion names the command or the stated inspection and the result expected before the change and after it, red then green for a change and pass at both for a prerequisite.';
const GRILL_ROW = 'A criterion that names neither the result expected before the change nor the result expected after it is a should finding, and the reviewer runs no check to establish it.';

const yaml = read('components/workflows/hornbook-groom/hornbook-groom.yaml');
// The prompt of one node: from its id line to the next node's id line, on one line.
const prompt = (id, next) => oneLine(yaml.slice(yaml.indexOf(`- id: ${id}\n`), yaml.indexOf(`- id: ${next}\n`)));
// The one node-table row named for a node in docs/workflows.md.
const row = (page, name) => {
  const found = page.split('\n').filter((l) => l.startsWith(`| \`${name}\` |`));
  assert.equal(found.length, 1, `one ${name} row`);
  return found[0];
};

test('task-fields.md carries the criterion form: a check, both expected results, the inspection-only case and the should finding', () => {
  const fields = oneLine(read('components/workflows/.shared/task-fields.md'));
  for (const s of [
    FORM, INSPECTION,
    'the command or the stated inspection', 'the result expected before the change and after it',
    'red then green for a change', 'pass at both for a prerequisite',
    'A criterion that cannot be a command states the observation that settles it',
  ]) assert.ok(fields.includes(s), s);
});

test('the draft prompt requires the form and both grills report a criterion without each expected result as a should finding', () => {
  const draft = prompt('draft', 'check-proposal');
  assert.ok(draft.includes(DRAFT), 'the draft prompt requires the form');
  assert.ok(prompt('grill-structure', 'grill-risk').includes(GRILL), 'grill-structure names the should finding');
  assert.ok(prompt('grill-risk', 'save-grills').includes(GRILL), 'grill-risk names the should finding');
  assert.equal(yaml.split(DRAFT).length, 2, 'the draft sentence is in the draft prompt only');
  assert.equal(yaml.split(GRILL).length, 3, 'the should-finding sentence is in both grills only');
  assert.doesNotMatch(DRAFT + GRILL, /\/|\.harness|\.claude|AGENTS|hornbook|hb-/i, 'the shipped text names no path of this repository');
});

test('the four documents state the rule, and the docs/workflows.md grill rows the should finding', () => {
  for (const file of ['docs/workflows.md', 'docs/guide/tasks.md', 'docs/readme-reference.md', 'README.md']) {
    assert.ok(oneLine(read(file)).includes(RULE), `${file} states the rule`);
  }
  const page = read('docs/workflows.md');
  assert.ok(row(page, 'draft').includes(RULE), 'the draft row states the rule');
  for (const name of ['grill-structure', 'grill-risk']) assert.ok(row(page, name).includes(GRILL_ROW), `the ${name} row names the should finding`);
});
