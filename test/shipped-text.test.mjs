import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

// DH-879: the guidance this repository ships to every project must make sense in any project, so its source text names none of
// this repository's files, folders or reports. The repository's own rules live in AGENTS.md and docs/coordinator-rules.md. These
// checks read the source files with fs (no build) and check the sentences the task names, so a reworded line fails here and not
// in someone's project.
const root = path.resolve(import.meta.dirname, '..');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8').replace(/\r\n/g, '\n');
const TESTING = 'components/delivery/skills/hb-testing/SKILL.md';
const PLAYBOOK = 'components/delivery/skills/hb-delivery/coordinator-playbook.md';
const DELIVERY = 'components/delivery/skills/hb-delivery/SKILL.md';
const POLICY = 'components/policy/policy.md';
const BATCH = 'components/delivery/skills/hb-batch/SKILL.md';
// DH-1243: the lane rule reads the same in the four texts that state it.
const LANE_RULE = ['Open a lane when two or more tasks wait at VERIFY, unless one is urgent.', 'Land an urgent task alone instead of holding it for another, because a lane normally runs the whole suite and only a lane of one unchanged task can use its build\'s checks instead.'];

const present = (text, strings, what) => assert.deepEqual(strings.filter((s) => !text.includes(s)), [], `${what} must contain these`);
const absent = (text, strings, what) => assert.deepEqual(strings.filter((s) => text.includes(s)), [], `${what} must not contain these`);
// The text from a heading to the next heading of the same level.
function section(text, heading) {
  const start = text.indexOf(`\n${heading}\n`);
  assert.ok(start >= 0, `missing section ${heading}`);
  const rest = text.slice(start + heading.length + 2);
  const end = rest.search(/\n## /);
  return end === -1 ? rest : rest.slice(0, end);
}

// The text from a heading to the next heading of the same or a higher level.
function subsection(text, heading) {
  const level = heading.match(/^#+/)[0].length;
  const start = text.indexOf(`\n${heading}\n`);
  assert.ok(start >= 0, `missing section ${heading}`);
  const rest = text.slice(start + heading.length + 2);
  const end = rest.search(new RegExp(`\\n#{1,${level}} `));
  return end === -1 ? rest : rest.slice(0, end);
}

test('the hb-testing rule on naming test files fits any project and no other bullet changes', () => {
  const text = read(TESTING);
  absent(text, ['dev-harness', 'test/', '*.test.mjs', 'npm test'], TESTING);
  const bullets = text.split('\n').filter((line) => line.startsWith('- '));
  const rule = bullets.filter((line) => line.includes('test command'));
  assert.equal(rule.length, 1, 'one bullet names the project test command');
  present(rule[0], ["Name each test file the way the project's own test command expects", 'a name that command does not run'], 'the naming rule');
  // A lower bound, so a task adding a bullet does not fail another in flight.
  assert.ok(bullets.length >= 20, `the skill has at least twenty bullets, not ${bullets.length}`);
  // The bullets the audit kept stay as they are: the project's own test temporary folder and the Archon home rule.
  present(text, [
    "Minimize added check time. Measure a test's disk writes as well as its time.",
    "Build costly fixtures once per file and copy or clone them cheaply, and keep every temporary file under the project's one test temporary folder and remove it at the end.",
    'Link or share a large read-only file instead of copying it per test, and keep such a file out of any folder a fixture helper copies. When a test reads a Git repository, fetch only the depth a test reads.',
    'Wait on an event instead of polling with new processes.',
    'sets `ARCHON_HOME` to a new folder under the project\'s test temporary folder',
    "Keep each new or changed test file within the time budget the project documents",
  ], TESTING);
});

test('the hb-batch Land together step says when a lane opens and what an urgent task is', () => {
  const step = read(BATCH).split('\n').find((l) => l.startsWith('3. **Land together.**'));
  assert.ok(step, 'hb-batch has its Land together step');
  present(step, [...LANE_RULE, 'an urgent task blocks delivery or is one the owner asked for now'], 'the hb-batch Land together step');
});

test('the playbook states the lane rule under Parallel work and conflicts', () => {
  present(section(read(PLAYBOOK), '## Parallel work and conflicts'), LANE_RULE, 'the playbook section Parallel work and conflicts');
});

test('the guide and the README reference state the lane rule where they describe a lane', () => {
  present(subsection(read('docs/guide/parallel.md'), '### Integrating several tasks in one batch'), LANE_RULE, 'the guide section on integrating a batch');
  const paragraph = read('docs/readme-reference.md').split('\n').find((l) => l.includes('Several tasks at VERIFY are integrated as one batch with `hb lane`'));
  assert.ok(paragraph, 'the README reference has its lane paragraph');
  present(paragraph, LANE_RULE, 'the README reference lane paragraph');
});

test('AGENTS.md has the rule that harness and test-practice fixes are made in the shipped components', () => {
  const rule = section(read('AGENTS.md'), '## Generalise harness and test-practice fixes');
  present(rule, ['shipped components', 'every project using hb gets it'], 'the AGENTS.md generalisation rule');
  const origin = read('docs/rule-history.md').split('\n').find((l) => l.startsWith('- **A fix found here is made in the shipped components.**')) ?? '';
  present(origin, ['`human:robert`', '2026-11-30', 'Tracked by DH-1243'], 'the origin of the generalisation rule');
});

test('the optimisation log asks for hb runs report and the project\'s own cost records', () => {
  const log = section(read(PLAYBOOK), '## Optimisation log');
  present(log, ['`hb runs report`', "the project's own cost records"], 'the Optimisation log section');
  absent(log, ['docs/costs.md'], 'the Optimisation log section');
});

test('an inherited hb:default workflow is changed through a workflow of the project\'s own or upstream', () => {
  const text = read(PLAYBOOK);
  absent(text, ['components/workflows/'], PLAYBOOK);
  const sentence = text.split(/(?<=\.) /).find((s) => s.includes('cannot be replaced'));
  assert.ok(sentence, 'a sentence says an inherited workflow cannot be replaced');
  present(sentence, ['`hb:default`', "adding a workflow of the project's own with `hb component add <id> workflows --local <dir>`", 'proposing the change upstream'], 'that sentence');
});

test('AGENTS.md fits what Codex reads, keeps its documentation rule and states this repository\'s two rules', () => {
  const text = read('AGENTS.md');
  present(text, [
    // DH-1783: a change updates its own topic page; the topic list in docs/guide.md is generated at release builds.
    'A change people can see updates its own topic page under `docs/guide/` (and `docs/guide/features.md` where it lists the feature) in the same change, never the topic list in `docs/guide.md`, which a release build generates from the pages; the README changes only when its value summary, its pictures or its Quickstart change.',
    'Never write or merge that list by hand. When you delete or rename a page, or the list conflicts: section "Deleting or renaming a topic page".',
  ], 'AGENTS.md');
  // DH-2177: a page removal or rename regenerates the list with the release build's generator, never by hand.
  present(section(read('docs/rule-procedures.md'), '## Deleting or renaming a topic page'), [
    "The one exception: a change that deletes or renames a topic page regenerates that list in the same change with the release build's own generator, never by hand, as docs/guide/maintainers.md says; a conflict in that list is resolved by running the same command again on the merged pages, never by merging the generated lines by hand.",
  ], 'the procedure for a topic page');
  // Codex reads the first 32 KiB of the project's instruction file and drops the rest without a word.
  assert.ok(Buffer.byteLength(text) <= 32768, `AGENTS.md is ${Buffer.byteLength(text)} bytes`);
  present(read('docs/coordinator-rules.md'), ['the coordinator regenerates `docs/costs.md`'], 'the coordinator rules');
  const rules = section(text, '## Test files and shipped workflows');
  present(rules, ['only files named `*.test.mjs` under `test/` run as tests', 'docs/testing.md, "Which files run"', 'source of the shipped workflows is `components/workflows/`'], 'the AGENTS.md rules');
  assert.ok(read('docs/testing.md').includes('## Which files run'), 'docs/testing.md has the section AGENTS.md points to');
});

test('a Claude step loads AGENTS.md alone, a Claude chat also the coordinator rules, and AGENTS.md sends a coordinator in any other tool to them', () => {
  // Claude Code follows an @ path inside a sentence too, so the whole text counts. A workflow step reads no CLAUDE.local.md.
  const imports = (file) => read(file).match(/@\S+/g);
  assert.deepEqual(imports('CLAUDE.md'), ['@AGENTS.md']);
  assert.match(read('CLAUDE.md'), /^@AGENTS\.md$/m, 'hb doctor looks for @AGENTS.md alone on its line');
  assert.deepEqual(imports('CLAUDE.local.md'), ['@docs/coordinator-rules.md']);
  present(read('AGENTS.md').split('\n## ')[0], ['](docs/coordinator-rules.md)'], 'AGENTS.md before its first section');
  section(read('docs/coordinator-rules.md'), '## Current owner reservation on publication');
});

test('the Guide rule names where a Pi step finds hb-guide, so a Pi step does not stop for a missing guide', () => {
  const bullet = read(POLICY).split('\n').find((l) => l.startsWith('- Guide: '));
  present(bullet, ['Claude Code `.claude/skills/hb-guide/SKILL.md`', 'Codex `.agents/skills/hb-guide/SKILL.md`, which is also where a Pi step finds it'], 'the Guide rule');
  assert.ok(!/\$|\{\{/.test(bullet), 'the Guide bullet holds no dollar sign or double brace');
});

test('the shipped policy and the hb-delivery SKILL.md name nothing of this repository', () => {
  const names = ['docs/guide.md', 'docs/costs.md', 'docs/testing.md', 'README', 'components/', 'src/', 'test/'];
  const policy = read(POLICY);
  absent(policy, names, POLICY);
  // These two bullets are guarded as written: the documentation duty is project-neutral (DH-624), and the RTK bullet keeps its
  // first sentence (the hook still rewrites where it is active), its two sentences about a rejected or repeated command, and
  // the DH-778 sentence for workflow steps: hb-rtk before programs, never before a builtin, commands as written without it.
  present(policy, [
    "- Documentation: a change people can see (a command, a behaviour, a default) updates the project's own user and operating documentation, as its own instructions name it, in the same change, and corrects every other place that still states the old behaviour (pages, help, messages, comments): search the project for its words.",
    '- RTK: where the host hook is active, commands are rewritten automatically.',
    'Use a plain command only when RTK rejects it before the command runs. Never repeat a command that may already have had side effects.',
    'In a workflow step, put `hb-rtk` in front of the programs you run (`hb-rtk git status`), never in front of a shell builtin such as `cd`, and run commands as written where `hb-rtk` is not found.',
  ], POLICY);
  const rtkBullet = policy.split('\n').find((l) => l.startsWith('- RTK:'));
  const example = '`rtk git status`';
  present(rtkBullet, [example, '`rtk proxy <cmd>`'], 'interactive RTK commands');
  present(read('docs/guide/getting-started.md'), [example], 'interactive RTK example');
  assert.ok(!/\$|\{\{/.test(rtkBullet), 'the RTK bullet holds no dollar sign or double brace');
  absent(read(DELIVERY), ['dev-harness', 'docs/costs.md', 'components/workflows/'], DELIVERY);
});

test('the routing test no longer requires components/workflows/ and keeps the strings that carry the replaced sentence', () => {
  const source = read('test/workflow-routing.test.mjs');
  const strings = source.slice(source.indexOf('const ROUTING_STRINGS = ['), source.indexOf('];', source.indexOf('const ROUTING_STRINGS = [')));
  absent(strings, ["'components/workflows/'"], 'ROUTING_STRINGS');
  present(strings, ["'hb component add <id> workflows --local <dir>'", "'hb:default'", "'cannot be replaced'", "'hb upgrade'", "'hornbook-groom or hornbook-task is missing'"], 'ROUTING_STRINGS');
});
