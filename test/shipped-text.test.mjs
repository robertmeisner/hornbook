import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

// DH-879: the guidance this repository ships to every project must make sense in any project, so its source text names none of
// this repository's files, folders or reports. The repository's own rules live in AGENTS.md. These checks read the source
// files with fs (no build) and check the sentences the task names, so a reworded line fails here and not in someone's project.
const root = path.resolve(import.meta.dirname, '..');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8').replace(/\r\n/g, '\n');
const TESTING = 'components/delivery/skills/hb-testing/SKILL.md';
const PLAYBOOK = 'components/delivery/skills/hb-delivery/coordinator-playbook.md';
const DELIVERY = 'components/delivery/skills/hb-delivery/SKILL.md';
const POLICY = 'components/policy/policy.md';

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

test('the hb-testing rule on naming test files fits any project and no other bullet changes', () => {
  const text = read(TESTING);
  absent(text, ['dev-harness', 'test/', '*.test.mjs', 'npm test'], TESTING);
  const bullets = text.split('\n').filter((line) => line.startsWith('- '));
  const rule = bullets.filter((line) => line.includes('test command'));
  assert.equal(rule.length, 1, 'one bullet names the project test command');
  present(rule[0], ["Name each test file the way the project's own test command expects", 'a name that command does not run'], 'the naming rule');
  assert.equal(bullets.length, 11, 'the skill keeps its eleven bullets');
  // The bullets the audit kept stay as they are: the project's own test temporary folder and the Archon home rule.
  present(text, [
    "keep every temporary file under the project's one test temporary folder and remove it at the end",
    'sets `ARCHON_HOME` to a new folder under the project\'s test temporary folder',
    "Keep each new or changed test file within the time budget the project documents",
  ], TESTING);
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

test('AGENTS.md keeps its documentation and cost rules and states this repository\'s two rules', () => {
  const text = read('AGENTS.md');
  present(text, [
    'A change people can see updates `docs/guide.md` and the README in the same change.',
    'the coordinator regenerates `docs/costs.md`',
  ], 'AGENTS.md');
  const rules = section(text, '## Test files and shipped workflows');
  present(rules, ['only files named `*.test.mjs` under `test/` run as tests', 'docs/testing.md, "Which files run"', 'source of the shipped workflows is `components/workflows/`'], 'the AGENTS.md rules');
  assert.ok(read('docs/testing.md').includes('## Which files run'), 'docs/testing.md has the section AGENTS.md points to');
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
    "- Documentation: a change people can see (a command, a behaviour, a default) updates the project's own user and operating documentation, as its own instructions name it, in the same change.",
    '- RTK: where the host hook is active, commands are rewritten automatically.',
    'Use a plain command only when RTK rejects it before the command runs. Never repeat a command that may already have had side effects.',
    'In a workflow step, put `hb-rtk` in front of the programs you run (`hb-rtk git status`), never in front of a shell builtin such as `cd`, and run commands as written where `hb-rtk` is not found.',
  ], POLICY);
  const rtkBullet = policy.split('\n').find((l) => l.startsWith('- RTK:'));
  assert.ok(!/\$|\{\{/.test(rtkBullet), 'the RTK bullet holds no dollar sign or double brace');
  absent(read(DELIVERY), ['dev-harness', 'docs/costs.md', 'components/workflows/'], DELIVERY);
});

test('the routing test no longer requires components/workflows/ and keeps the strings that carry the replaced sentence', () => {
  const source = read('test/workflow-routing.test.mjs');
  const strings = source.slice(source.indexOf('const ROUTING_STRINGS = ['), source.indexOf('];', source.indexOf('const ROUTING_STRINGS = [')));
  absent(strings, ["'components/workflows/'"], 'ROUTING_STRINGS');
  present(strings, ["'hb component add <id> workflows --local <dir>'", "'hb:default'", "'cannot be replaced'", "'hb upgrade'", "'hornbook-groom or hornbook-task is missing'"], 'ROUTING_STRINGS');
});
