// DH-2840: what the guide, the README and the capabilities page say about setting up a project, moved out of three test files
// that install or run hb in temporary projects, so a changed text does not start those. Every quick and changed tier runs this
// file by path. The commands a page must quote are compared with the program's own text too, so neither changes alone.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { NO_HARNESS_TEXT } from '../../src/brief.mjs';
import { workflowSkillRoute } from '../../src/project.mjs';
import { builderTools, supportedPlatforms } from '../../src/tools.mjs';
import { guideText } from '../guide-text.mjs';

const ROOT = path.resolve(import.meta.dirname, '../..');
// A page as text with the same line ends on every machine; docs/guide.md stands for the index and every topic page.
const read = (file) => (file === 'docs/guide.md' ? guideText() : fs.readFileSync(path.join(ROOT, file), 'utf8')).replace(/\r\n/g, '\n');

// From test/dh-509-workflow-skill-component.test.mjs.
test('the guide, README and capabilities document the route', () => {
  const commands = [
    `hb component set ponytail kind '"skills"'`,
    `hb component set ponytail source '{"type":"local","path":".agents/skills"}'`,
    `hb component set ponytail include '["ponytail"]'`,
  ];
  const plugin = "Component ponytail is a plugin, so this replaces its Claude plugin hb-ponytail; if its hooks or agents are used, add the original plugin as a separate component with codexSkills '[]'.";
  const printed = workflowSkillRoute({ components: { ponytail: { kind: 'plugin' } } }, 'ponytail', ['ponytail']);
  for (const text of [...commands, plugin]) assert.ok(printed.includes(text), `hb does not print: ${text}`);

  const guide = read('docs/guide.md');
  assert.ok(guide.includes('### Your own version of a workflow skill'));
  for (const command of commands) assert.ok(guide.includes(command), `guide is missing: ${command}`);
  assert.ok(guide.includes('hb build --bump patch'));
  assert.ok(guide.includes('hb upgrade'));
  assert.ok(guide.includes(plugin));

  const readme = read('docs/readme-reference.md');
  assert.match(readme, /cannot be disabled/);
  assert.ok(readme.includes('guide/customising.md#your-own-version-of-a-workflow-skill'));

  assert.match(read('docs/capabilities.md'), /workflow skill.*dh-509-workflow-skill-component\.test\.mjs/s);
});

// From test/no-harness-guidance.test.mjs.
test('README and docs/guide.md name the same block, route and JSON shape', () => {
  const route = 'hb task migrate <file> --stage <ID>=<status> ... --po <po> --coordinator <coordinator> --as human:<name>';
  assert.ok(NO_HARNESS_TEXT.includes(route), 'hb brief prints the route');
  for (const file of ['docs/readme-reference.md', 'docs/guide.md']) {
    const text = read(file);
    assert.ok(text.includes('no harness yet'), file);
    assert.ok(text.includes('--local-remote'), file);
    assert.ok(text.includes(route), file);
    assert.ok(text.includes('{ "noHarness": true, "text": "<the block>" }'), file);
    assert.match(text, /non-empty `backlog\/` folder, move that folder aside before `hb apply`/, file);
  }
});

// DH-3084. The setup guide asks where hb is kept before it is installed; the line hb prints afterwards and the pages that quote it
// neither ask again nor tell the reader to pass over a question.
test('the setup guide asks once whether hb is shared on this computer or kept by the project, and the printed line does not', () => {
  const guide = read('docs/readme-reference.md');
  assert.equal(guide.split('hb is installed once for this whole computer, as one command that every project uses.').length - 1, 1);
  assert.equal(guide.split('*Where hb is kept:*').length - 1, 1);
  assert.doesNotMatch(NO_HARNESS_TEXT, /ask the person|shared on this machine|keeps its own/);
  for (const file of ['docs/readme-reference.md', 'docs/cold-start.md', 'docs/guide.md']) assert.doesNotMatch(read(file), /question [^.;]{0,20}about a shared hb|do not ask it again/, file);
});

// From test/platform-support.test.mjs.
test('AC 5: the capabilities matrix, README and the guide tell one support story', () => {
  const SUPPORTED = supportedPlatforms(builderTools());
  const docs = { capabilities: read('docs/capabilities.md'), readme: read('README.md'), guide: read('docs/guide.md') };
  const KNOWN = ['win32-x64', 'win32-arm64', 'linux-x64', 'linux-arm64', 'darwin-x64', 'darwin-arm64'];
  const UNSUPPORTED = KNOWN.filter((p) => !SUPPORTED.includes(p));
  const rows = (text, re) => [...text.matchAll(re)].map((m) => m[1]);
  // The matrix: a row per supported platform, and every other known platform on a row that says Unsupported.
  const supportedRows = rows(docs.capabilities, /^\| `([a-z0-9-]+)` \| (?!Unsupported)/gm);
  assert.deepEqual(supportedRows.sort(), [...SUPPORTED].sort(), 'capabilities lists exactly the supported platforms as supported');
  assert.deepEqual(rows(docs.capabilities, /^\| `([a-z0-9-]+)` \| Unsupported/gm).sort(), [...UNSUPPORTED].sort());
  // README and the guide: the sentence that gives the supported list names exactly these platforms.
  for (const name of ['readme', 'guide']) {
    const lists = docs[name].split('\n').filter((l) => /supported platforms?\b|one hb supports/i.test(l) && SUPPORTED.every((p) => l.includes(`\`${p}\``)));
    assert.ok(lists.length, `${name} gives the supported list`);
    // Only the text before "unsupported" or "refuse" can claim support: the unsupported ones are named after it.
    for (const line of lists) {
      const claim = line.split(/\b(?:On any other platform|unsupported|refuses?|Intel Macs)\b/i)[0];
      const named = KNOWN.filter((p) => claim.includes(`\`${p}\``));
      assert.deepEqual(named.sort(), [...SUPPORTED].sort(), `${name}: the supported list is exactly ${SUPPORTED.join(', ')}`);
    }
  }
  for (const [name, text] of Object.entries(docs)) {
    assert.doesNotMatch(text, /Linux(?:,| and| or)? (?:and |or )?macOS\W+(?:are |is )?(?:untested|not tested)/i, `${name}: no wholesale untested row`);
    assert.doesNotMatch(text, /(?:untested|not tested) on (?:linux|macos)\b(?! arm64)/i, `${name}: Linux and macOS are not untested wholesale`);
    assert.doesNotMatch(text, /(?:tested|developed|supported|works|runs)[^.\n]{0,30}\bon windows\b[^.\n]{0,10}\bonly\b|windows only|only (?:on |for )?windows/i, `${name}: not Windows only`);
  }
});
