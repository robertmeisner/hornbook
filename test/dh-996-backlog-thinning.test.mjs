import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { guideText } from './guide-text.mjs';

// DH-996: backlog thinning is part of every agent's work. The rule is shipped text (policy, the hb-coordinator and hb-delivery
// skills, one paragraph of the hornbook-groom draft prompt), so these checks read the source files with fs, no build, and
// check the sentences the task names; a reworded line fails here and not in someone's project.
const root = path.resolve(import.meta.dirname, '..');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8').replace(/\r\n/g, '\n');
const POLICY = 'components/policy/policy.md';
const COORDINATOR = 'components/delivery/skills/hb-coordinator/SKILL.md';
const BACKLOG = 'components/delivery/skills/hb-delivery/backlog.md';
const PLAYBOOK = 'components/delivery/skills/hb-delivery/coordinator-playbook.md';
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
// DH-2819: small repairs that belong together are one task. One rule in the skill, the draft step, AGENTS.md and the guide.
const GROUPING = [
  'mall repairs of one theme or one file', 'together into one task', 'each part with its own', 'criterion that a person can see', 'until the task fills one build',
  'roughly 100 to 600 changed lines where a strong model builds and up to about 300 with another one', 'as much as one person reviews in one sitting',
  'nobody has claimed', 'ifferent themes, risky changes and work that needs another approval stay separate', 'put in order where they share a file',
];
const noOldRule = (text, what) => assert.doesNotMatch(text, /put in order,? (?:and )?not merged/, `${what} still forbids the grouping`);
const bullet = (text, start) => {
  const found = text.split('\n').filter((l) => l.startsWith(start));
  assert.equal(found.length, 1, `one line starts with ${start}`);
  return found[0];
};
// The prompt of the drafter: the draft node of the source, from its id line to the next node, and the paragraph that asks for the overlap line.
const draftNode = () => {
  const text = read(GROOM);
  const at = text.indexOf('        - id: draft\n');
  assert.ok(at >= 0, 'the draft node is in hornbook-groom.yaml');
  const rest = text.slice(at + 1);
  const end = rest.search(/\n        - id: /);
  return end === -1 ? rest : rest.slice(0, end);
};
const overlapParagraph = () => {
  const paragraphs = draftNode().split('\n\n').filter((p) => p.includes('Backlog overlap:'));
  assert.equal(paragraphs.length, 1, 'one paragraph of the draft prompt asks for the overlap line');
  return paragraphs[0];
};

test('criterion 1: the Friction rule below "Further rules" says to look for an open task before filing and to add to it', () => {
  const policy = read(POLICY);
  const friction = bullet(policy, '- Friction:');
  assert.ok(policy.indexOf(friction) > policy.indexOf('\n## Further rules\n'), 'the sentence stays out of the node and session core');
  present(friction, [
    'Before filing a task, an idea or an improvement (`hb task new`, `hb task lesson` without `--task`, `hb task improvement`)',
    'look for an open task with the same purpose or the same files',
    'add your context to it with `hb task lesson <text> --task <id>` instead',
    'a lesson is context, never new scope',
    'a workflow node that sees such an overlap proposes the merge or closure in its output and leaves the writing to the coordinator or PO',
  ], 'the Friction bullet');
});

test('criterion 2: the coordinator duty merges the same outcome, groups small repairs that belong together, closes duplicates and obsolete ideas, pauses owner waits', () => {
  // The duty line says when and what; its steps stand in the part it names, below the card that hb start prints (DH-2871).
  const [card, detail = ''] = read(COORDINATOR).split('\n## Where the detail lives');
  const line = bullet(card, '- **Keep the backlog worth working from.**');
  present(line, ['After each batch', 'close, merge, group or pause (below: Triage)'], 'the duty line');
  assert.match(line, / Reason: \S/);
  const duty = `${line}\n${detail.split('\n### ').find((s) => s.startsWith('Triage\n')) ?? ''}`;
  present(duty, [
    'merge tasks with the same outcome, or the same change to the same code, into the one that goes on',
    ...GROUPING, 'whenever you write new tasks',
    "its outcome must be in the survivor's acceptance criteria",
    'closed as a duplicate',
    'Put an obsolete idea to the product owner to be closed',
    'pause with `hb task pause <id> --reason` the work that waits on an owner decision',
    "a groom's `Backlog overlap:` line as the proposal",
  ], 'the duty');
  noOldRule(duty, 'the duty');
});

test('criterion 3: backlog.md and the playbook say to look for an open task before each way of filing, and to add to it', () => {
  const find = section(read(BACKLOG), '## Find the existing task first');
  present(find, [
    '`hb task new`', '`hb task lesson` without `--task`', '`hb task improvement`', 'look for an open task',
    'add your context to it with `hb task lesson <text> --task <id>` instead of filing another',
    'never new scope', "the PO's `hb task scope-change <id> --reason ... --regrill`",
    'writes nothing: the coordinator or the PO writes the backlog',
  ], 'Find the existing task first');
  const friction = section(read(PLAYBOOK), '## Friction and improvements');
  present(friction, [
    'Before you file anything without `--task` (`hb task new`, `hb task lesson` without `--task`, `hb task improvement`)',
    'look for an open task', 'add to it with `hb task lesson <text> --task <id>` instead',
    'the merge or closure it proposes', 'the coordinator files or acts on it',
  ], 'Friction and improvements');
});

test('criterion 4: the draft prompt asks for one Backlog overlap line with its sources, proposals and bound', () => {
  const prompt = draftNode();
  const paragraph = overlapParagraph();
  present(paragraph, [
    'open tasks that overlap this one in purpose or in files', '`related` in task.json',
    '`git grep -l -F <path> <ledger> -- tasks` at the pinned ledger commit task.json names in its `ledger` field', '`hb task list`',
    'one line in Implementation Notes that starts with `Backlog overlap:`',
    'merge it into one of the two, only when it has the same outcome or the same change to the same code',
    'close it as a duplicate or as obsolete', 'keep both and say which lands first',
    ...GROUPING,
    '`Backlog overlap: none`', '`Backlog overlap: not checked (<why>)`',
    'You only propose', 'you never close, merge, pause or file a task, and never write the backlog',
  ], 'the overlap paragraph');
  noOldRule(paragraph, 'the overlap paragraph');
  // Its own line, between the paragraph on existing tests and the one on paths, and the `related` and `dependency` paragraph stays as it was.
  assert.ok(prompt.indexOf('Name existing tests whose expectations must change') < prompt.indexOf(paragraph), 'after the tests paragraph');
  assert.ok(prompt.indexOf(paragraph) < prompt.indexOf('Paths and the Implementation Plan guide planning'), 'before the paths paragraph');
  assert.ok(!/\$(?!ARTIFACTS_DIR)|\{\{/.test(paragraph), 'no dollar sign or double brace the template could expand');
});

test('criterion 5: AGENTS.md states the rule in four parts, and the rule history its attribution', () => {
  const rule = section(read('AGENTS.md'), "## Backlog thinning is every agent's work");
  present(rule, [
    'Every agent helps thin and groom the backlog',
    'first looks for an open task with the same purpose or the same files',
    'The coordinator merges tasks with the same outcome or the same change to the same code',
    ...GROUPING, 'when an agent writes new tasks',
    '1. **Filing.**', "2. **The groom's overlap line.**", "3. **The coordinator's thinning after every batch.**", '4. **The shipped text.**',
    '`Backlog overlap:`',
  ], 'the AGENTS.md section');
  const history = read('docs/rule-history.md').split('\n### Backlog thinning\n')[1]?.split('\n### ')[0] ?? '';
  present(history, ['human:robert', '2026-11-19', '2026-12-24', 'Tracked by DH-996'], 'the origin of the rule');
  noOldRule(rule, 'the AGENTS.md section');
});

test('the shipped text and the new draft paragraph carry no task id', () => {
  const shipped = { [POLICY]: read(POLICY), [COORDINATOR]: read(COORDINATOR), [BACKLOG]: read(BACKLOG), [PLAYBOOK]: read(PLAYBOOK), 'the draft overlap paragraph': overlapParagraph() };
  for (const [name, text] of Object.entries(shipped)) assert.doesNotMatch(text, /\bDH-\d+/, `${name} names no task of this repository`);
});

test('the guide, the readme reference and the workflows page say the same at each hit', () => {
  const guide = guideText().replace(/\r\n/g, '\n'); // the guide is an index plus topic files (DH-992)
  const duties = guide.split("### The coordinator's duties")[1].split('\n### ')[0];
  present(duties, ['thinned after each batch', 'small repairs of one theme or one file', 'put in order where they share a file', 'work that waits on an owner decision paused'], "the guide's coordinator duties");
  assert.doesNotMatch(duties, /`hb /, 'the duties name no command');
  present(guide, ['**Backlog overlap.**', '`Backlog overlap: none`', '`Backlog overlap: not checked (<why>)`', 'a lesson is context and never new scope'], 'the guide');
  present(guide.split('\n').find((l) => l.includes('**Backlog overlap.**')), GROUPING, "the guide's Backlog overlap paragraph");
  noOldRule(guide, 'the guide');
  const friction = guide.split('**Recording friction yourself.**')[1].split('\n\n')[0];
  present(friction, ['look for an open task with the same purpose or the same files', '`hb task lesson <text> --task <id>` instead'], 'Recording friction yourself');
  const reference = read('docs/readme-reference.md').split('\n');
  present(reference.find((l) => l.startsWith('`hb task lesson <text> --task <id>` adds')), ['look for an open task with the same purpose or the same files', 'a lesson is context, never new scope'], 'the hb task lesson paragraph');
  const coordinator = reference.find((l) => l.includes('`hb-coordinator` skill ships'));
  present(coordinator, ['thinned after each batch'], 'the hb-coordinator paragraph');
  assert.doesNotMatch(coordinator, /`hb /, 'the hb-coordinator paragraph names no command');
  const draftRow = read('docs/workflows.md').split('\n').find((l) => l.startsWith('| `draft` |'));
  present(draftRow, ['`Backlog overlap:`', 'small repairs of one theme or one file', 'It only proposes; the coordinator or PO writes the backlog.'], 'the draft row of the hornbook-groom table');
});
