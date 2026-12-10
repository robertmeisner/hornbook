import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

// DH-1432: the coordinator, the PO and the groom's drafter keep work out of large central files. The guidance is shipped
// text, so these checks read the source files with fs, no build, and check the sentences the task names.
const root = path.resolve(import.meta.dirname, '..');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8').replace(/\r\n/g, '\n');
const COORDINATOR = 'components/delivery/skills/hb-coordinator/SKILL.md';
const PLAYBOOK = 'components/delivery/skills/hb-delivery/coordinator-playbook.md';
const PO = 'components/delivery/skills/hb-po/SKILL.md';
const GROOM = 'components/workflows/hornbook-groom/hornbook-groom.yaml';

const present = (text, strings, what) => assert.deepEqual(strings.filter((s) => !text.includes(s)), [], `${what} must contain these`);
// The text from a heading to the next heading of the same level.
function section(text, heading) {
  const start = text.indexOf(`\n${heading}\n`);
  assert.ok(start >= 0, `missing section ${heading}`);
  const rest = text.slice(start + heading.length + 2);
  const end = rest.search(/\n## /);
  return end === -1 ? rest : rest.slice(0, end);
}
const draftNode = () => {
  const text = read(GROOM);
  const at = text.indexOf('        - id: draft\n');
  assert.ok(at >= 0, 'the draft node is in hornbook-groom.yaml');
  const rest = text.slice(at + 1);
  const end = rest.search(/\n        - id: /);
  return end === -1 ? rest : rest.slice(0, end);
};
const paragraphWith = (text, phrase) => {
  const found = text.split('\n\n').filter((p) => p.includes(phrase));
  assert.equal(found.length, 1, `one paragraph holds ${phrase}`);
  return found[0];
};
const noTaskId = (text, what) => assert.doesNotMatch(text, /\bDH-\d+/, `${what} names no task of this repository`);

const SPLIT = ['keeps drawing lane conflicts', 'keeps READY tasks from being built together', 'is a design problem',
  'split it by feature', '`parallel.additive`', 'keyed entries', 'put the tasks that share it in order'];

test('criterion 1: the coordinator skill and the playbook split a file that keeps conflicting, or list it as additive, and order its tasks', () => {
  const skill = read(COORDINATOR);
  const files = section(skill, '## Files that keep conflicting');
  present(files, [...SPLIT, 'where hb names'], 'the coordinator section');
  assert.equal(files.trim().split('\n').length, 1, 'the section is one paragraph on one line');
  assert.equal(skill.split('\n').filter((l) => l.startsWith('- **')).length, 18, 'the eighteen duties stay eighteen (DH-1460 added the retrospective bug rule, DH-1587 the watch duty, DH-1597 the monitor and event wait duty, DH-1637 the deliverables duty)');
  noTaskId(files, 'the coordinator section');

  const lines = read(PLAYBOOK).split('\n');
  const keep = lines.findIndex((l) => l.startsWith('   - Keep shared text apart:'));
  assert.ok(keep >= 0, 'the playbook keeps its Keep shared text apart bullet');
  const bullet = lines[keep + 1];
  assert.ok(bullet.startsWith('   - Split a file that keeps conflicting:'), 'the new bullet follows Keep shared text apart');
  present(bullet, [...SPLIT, 'where hb names'], 'the playbook bullet');
  noTaskId(bullet, 'the playbook bullet');
});

test("criterion 2: the draft prompt puts a feature's text and code in its own file and names central files in the overlap line", () => {
  const prompt = draftNode();
  const own = paragraphWith(prompt, "in that feature's own file");
  present(own, ["Put a feature's new documentation and code in that feature's own file", 'at most a one-line link or registration'], 'the own-file paragraph');
  assert.equal(own.trim().split('\n').length, 1, 'the paragraph is one line');
  const overlap = paragraphWith(prompt, 'Backlog overlap:');
  present(overlap, ['each central file the task must touch', 'with the other open tasks that touch it'], 'the overlap paragraph');
  // Its place: after the paragraph on existing tests, before the overlap paragraph.
  assert.ok(prompt.indexOf('Name existing tests whose expectations must change') < prompt.indexOf(own), 'after the tests paragraph');
  assert.ok(prompt.indexOf(own) < prompt.indexOf(overlap), 'before the overlap paragraph');
  for (const p of [own, overlap]) {
    noTaskId(p, 'the draft prompt');
    assert.ok(!/\$(?!ARTIFACTS_DIR)|\{\{/.test(p), 'no dollar sign or double brace the template could expand');
  }
});

test("criterion 3: hb-po treats a card that appends whole paragraphs or functions to a central file as a sizing finding", () => {
  const po = read(PO);
  const central = section(po, '## Central files');
  present(central, ['appends whole paragraphs or functions to a central file', 'a sizing finding', "ask for the feature's own file"], 'the hb-po section');
  assert.ok(po.indexOf('\n## Central files\n') < po.indexOf('\n## Where the detail lives\n'), 'before Where the detail lives');
  noTaskId(central, 'the hb-po section');
});
