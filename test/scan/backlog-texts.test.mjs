// DH-2840: what the guide, the README, the workflow page and the skills say about the backlog, moved out of six test files
// that work on temporary projects, so a changed text does not start those. Every quick and changed tier runs this file by path.
// Each case reads its files itself: test/check-tier-quick.test.mjs runs this file in a copy of the project.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test, { describe } from 'node:test';
import { refused, sources } from '../../components/backlog/lib/documents.mjs';
import { guideText } from '../guide-text.mjs';

const ROOT = path.resolve(import.meta.dirname, '../..');
// A page as text with the same line ends on every machine; docs/guide.md stands for the index and every topic page.
const read = (file) => (file === 'docs/guide.md' ? guideText() : fs.readFileSync(path.join(ROOT, file), 'utf8')).replace(/\r\n/g, '\n');

// From test/backlog-landed.test.mjs.
test('the guide describes hb task landed', () => {
  const guide = read('docs/guide.md');
  for (const text of ['hb task landed', 'squash or rebase', 'not at DONE', 'landings']) assert.ok(guide.includes(text), text);
});

// From test/backlog-settings-owner.test.mjs, which checks the help text of hb task for the same words.
test('the guide, the README and the skills do not say a person alone changes a setting', () => {
  const files = ['docs/guide.md', 'docs/readme-reference.md', 'components/delivery/skills/hb-coordinator/SKILL.md', 'components/delivery/skills/hb-owner/SKILL.md',
    'components/delivery/skills/hb-batch/SKILL.md', 'components/delivery/skills/hb-delivery/SKILL.md', 'components/delivery/skills/hb-delivery/backlog.md'];
  const stale = /only a person may (change|set)|(only|alone) a person (changes|sets)|(\(|—|, )a person only\)?|only a person changes it|the person runs `hb task set|person runs hb task set/i;
  for (const file of files) assert.equal(read(file).match(stale)?.[0], undefined, file);
  for (const file of files.slice(0, 4)) assert.match(read(file), /parallel\.additive/, `${file} says who may change the settings`);
});

// From test/backlog-skeleton.test.mjs.
describe('the docs define the fields and say where text goes', () => {
  const FIELDS = ['title', 'labels', 'dependencies', 'po', 'owner', 'coordinator', 'implementer', 'baseline', 'integration', 'environment', 'paths', 'permissions'];
  // One bullet per field, with its definition and one example in code.
  const defined = (text, field) => new RegExp(`^\\s*- \\*\\*${field}:\\*\\* .*Example: \`${field}: `, 'm').test(text);

  test('the guide has "The fields of a task" under Everyday use, before "A task from idea to done"', () => {
    const guide = read('docs/guide.md');
    const everyday = guide.search(/^## Everyday use$/m);
    const fields = guide.search(/^### The fields of a task$/m);
    const idea = guide.search(/^### A task from idea to done$/m);
    assert.ok(everyday >= 0 && everyday < fields && fields < idea, 'order');
    assert.equal(guide.slice(everyday + 1, idea).match(/^## /m), null, 'no other ## heading between them');
  });

  test('the guide and the hb-delivery backlog section define each field with one example, and say which fields READY requires', () => {
    const guide = read('docs/guide.md');
    const fieldsPart = guide.slice(guide.search(/^### The fields of a task$/m), guide.search(/^### A task from idea to done$/m));
    assert.ok(read('components/delivery/skills/hb-delivery/SKILL.md').includes('(coordinator-playbook.md#backlog-records)'), 'entry directly routes task fields before editing');
    const reference = read('components/delivery/skills/hb-delivery/coordinator-playbook.md');
    const backlog = reference.split('## Backlog records\n')[1]?.split('\n## ')[0];
    assert.ok(backlog, 'routed backlog section is present');
    for (const f of FIELDS) {
      assert.ok(defined(fieldsPart, f), `guide defines ${f} with an example`);
      assert.ok(defined(backlog, f), `hb-delivery defines ${f} with an example`);
      const fieldLine = (text) => text.split('\n').find((line) => line.trimStart().startsWith(`- **${f}:**`)).trim();
      assert.equal(fieldLine(fieldsPart), fieldLine(backlog), `${f} has the same definition and example`);
    }
    for (const text of [fieldsPart, backlog]) {
      const rule = text.split('\n').find((line) => line.includes('READY requires'));
      assert.match(rule, /holders.*`po`.*`coordinator`.*`implementer`/);
      assert.match(rule, /baseline.*integration.*environment.*permissions.*paths/);
      assert.match(rule, /[Aa]cceptance requires .*owner/);
    }
  });

  test('the guide says where text goes, that hint lines are not read, and what save and --description do', () => {
    const guide = read('docs/guide.md');
    assert.match(guide, /Type each section's text between its marker lines, below its hint/);
    assert.match(guide, /The hint lines are not read, so you may delete them/);
    assert.match(guide, /prints one `note:` line on stderr that names the section and the line it lacks/);
    assert.match(guide, /READY needs the fields and sections listed under/);
  });

  test('the README Backlog section says the full form is written, where text goes, hint lines are not read, and save names a section', () => {
    const readme = read('docs/readme-reference.md');
    const backlog = readme.slice(readme.search(/^## Backlog$/m), readme.search(/^## Run workflows$/m));
    for (const s of ['writes the full form', 'type the text between', 'The hint lines are not read', 'names each section whose heading lacks a marker line',
      'prints no such note for a complete file']) {
      assert.ok(backlog.includes(s), s);
    }
  });
});

// From test/dh-787-required-fields.test.mjs.
for (const [file, prefix] of [['docs/guide.md', '- Refining a task,'], ['docs/workflows.md', '`load` ']]) {
  test(file + ' keeps grooming role recovery PO-required and owner-optional', () => {
    const entry = read(file).split('\n').find((line) => line.startsWith(prefix));
    assert.match(entry, /requires a product owner/);
    assert.match(entry, /unnamed owner does not block grooming/);
    assert.ok(entry.includes('hb task save <id> --as <the product owner>'), entry);
  });
}

// From test/suggestions.test.mjs.
test('the three documents describe the file, its limits, the summary and where an idea goes', () => {
  for (const file of ['docs/workflows.md', 'docs/guide.md', 'docs/readme-reference.md']) {
    const text = read(file);
    for (const phrase of ['suggestions/<node-id>.json', 'at most 3', '600 characters', 'harness', 'process', 'project', 'task',
      'improvement', 'suggestions: <line>', 'suggestions: failed:']) assert.ok(text.includes(phrase), `${file}: ${phrase}`);
  }
});

// From test/backlog-documents.test.mjs, which copies documents in temporary projects: hb task docs refresh copies the nine
// sources and each guide page whose name it takes, and refuses a line that looks private.
const pages = () => fs.readdirSync(path.join(ROOT, 'docs/guide')).filter((name) => name.endsWith('.md'));
const refusedLines = (file, text) => text.split(/\r\n?|\n/).flatMap((line, i) => (refused(line) ? [`${file}:${i + 1}`] : []));
const source = (file) => fs.readFileSync(path.join(ROOT, file), 'utf8');

test('no copied document holds a line the copy rule refuses', () => {
  const files = [...sources.map(([file]) => file), ...pages().map((name) => `docs/guide/${name}`)];
  assert.ok(files.length > sources.length);
  assert.deepEqual(files.flatMap((file) => refusedLines(file, source(file))), []);
});

test('a private-looking line in a copy of a document is found and named', () => {
  const lines = source('README.md').split(/\r\n?|\n/);
  lines.splice(2, 0, 'cat //server/share/private');
  assert.deepEqual(refusedLines('README.md', lines.join('\n')), ['README.md:3']);
});

test('every guide page has a name the copy takes', () => {
  assert.deepEqual(pages().filter((name) => !/^[a-z0-9-]+\.md$/.test(name)), []);
});
