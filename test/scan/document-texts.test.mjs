// DH-2745: eleven cases that only read documents, prompts and skills, moved unchanged out of seven test files with slow setup,
// so a changed text does not run those files; every quick and changed tier runs the files of test/scan/ by path (DH-1784).
// A later case that only reads text goes into a file of its own unit in this folder, not into this one (docs/testing.md).
// Each case reads its files itself: test/check-tier-quick.test.mjs runs this file in a copy that lacks some of them.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { APART, COMBINE, DEFAULT, NAMES, RECORDING, roleTableMarkdown } from '../../components/backlog/lib/next-step.mjs';
import { OLD_WORKFLOW_LAYOUT, WORKFLOW_RENAMES } from '../../src/names.mjs';
import { walk } from '../../src/util.mjs';
import { guideText } from '../guide-text.mjs';

const ROOT = path.resolve(import.meta.dirname, '../..');
const sourceText = (file) => fs.readFileSync(path.join(ROOT, file), 'utf8').replace(/\r\n/g, '\n');
const older = Object.keys(WORKFLOW_RENAMES);

test('the role table, what stays apart, the naming and the recording rule are one text, word for word in every copy', () => {
  const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
  assert.ok(read('components/delivery/skills/hb-delivery/SKILL.md').includes('(coordinator-playbook.md#authority-and-identity)'), 'entry directly routes roles before actor writes');
  for (const f of ['components/delivery/skills/hb-delivery/coordinator-playbook.md', 'docs/agent-guide.md']) {
    for (const s of [roleTableMarkdown(), DEFAULT, COMBINE, APART, NAMES, RECORDING]) assert.ok(read(f).includes(s), `${f}: ${s.slice(0, 50)}`);
  }
  const readme = read('docs/readme-reference.md').split('## Start here\n')[1].split('\n## ')[0];
  for (const s of [DEFAULT, NAMES, RECORDING]) assert.ok(readme.includes(s), `README: ${s.slice(0, 50)}`);
  // The default in the same words in the skills of the two roles it gives and in the cold-start chain.
  for (const f of ['components/delivery/skills/hb-po/SKILL.md', 'components/delivery/skills/hb-coordinator/SKILL.md', 'docs/cold-start.md', 'docs/guide.md']) assert.ok((f === 'docs/guide.md' ? guideText() : read(f)).includes(DEFAULT), f);
  // Every "never" of a role skill names something the code or the shared rules make true for that role.
  assert.doesNotMatch(read('components/delivery/skills/hb-po/SKILL.md'), /^- Build, review or accept/m);
  assert.doesNotMatch(read('components/delivery/skills/hb-owner/SKILL.md'), /Accept a change you built/);
  assert.doesNotMatch(read('components/delivery/skills/hb-implementer/SKILL.md'), /recheck or accept your own change/);
});

test('DH-786: the guide, the reference and the capabilities quote Archon 0.14.0 on a loop cap, and the guide describes the spend line', () => {
  const doc = (f) => (f === 'guide.md' ? guideText() : fs.readFileSync(path.join(ROOT, 'docs', f), 'utf8'));
  for (const f of ['guide.md', 'readme-reference.md', 'capabilities.md']) {
    assert.ok(doc(f).includes("'maxBudgetUsd' is not supported on this node type (loop) — it is ignored at run time"), `${f} quotes the validate message`);
    assert.doesNotMatch(doc(f), /\b[35] iterations\b|max_iterations: 5/, `${f} gives no fixed 3 or 5 iterations for the implement loop`);
  }
  assert.match(doc('guide.md'), /One line starting `spend:`.*`worst case: no ceiling`/, 'the guide describes the preflight line');
  assert.ok(!fs.readFileSync(path.join(ROOT, 'src/build.mjs'), 'utf8').includes('cap each iteration'), 'capSteps no longer says a loop would be capped per iteration');
});

test('task and selftest artifact descriptions keep their own setup artifacts and nodes', () => {
  const page = sourceText('docs/workflows.md');
  const artifacts = (name) => page.split('## `' + name + '`:')[1].split('\n## ')[0]
    .split('### Artifacts and hb ui\n')[1].split('\n### ')[0];
  const task = artifacts('hornbook-task'), selftest = artifacts('hornbook-selftest');
  for (const body of [task, selftest]) {
    assert.equal(body.split("In the run's artifacts folder:").length - 1, 1);
    assert.ok(body.includes('check-setup.json') && body.includes('check-setup.log'));
  }
  assert.doesNotMatch(task, /required-check/);
  assert.match(task, /post-fix\/<round>/);
  assert.doesNotMatch(selftest, /\bimplement\b|\bverify\b|post-fix|baseline\//);
  assert.match(selftest, /required-check/);
});

test('setup guide distinguishes dirty checks evidence from later clean-tree gates', () => {
  const guide = guideText().replace(/\r\n/g, '\n');
  const note = guide.split('\n').find((line) => line.startsWith('This assumes the worktrees'));
  assert.match(note, /checks key none/);
  assert.match(note, /key: null/);
  assert.match(note, /implement-complete/);
  assert.match(note, /clean/);
  assert.doesNotMatch(note, /the next check or/);
});

test('the policy, the delivery skill and AGENTS.md say to run hb brief first; the docs list it', () => {
  const policy = fs.readFileSync(path.join(ROOT, 'components/policy/policy.md'), 'utf8').split('\n').map((l) => l.trimEnd());
  const backlog = policy.findIndex((l) => l.startsWith('- Backlog:'));
  assert.ok(backlog >= 0);
  assert.equal(policy[backlog + 1], '- Session start: in a project with a harness backlog, an interactive or coordinating session runs `hb brief` first and acts on what it shows; a workflow node does not run it.');
  assert.equal(policy.filter((l) => l.startsWith('- Session start:')).length, 1);
  const skill = fs.readFileSync(path.join(ROOT, 'components/delivery/skills/hb-delivery/SKILL.md'), 'utf8');
  const sessionRoute = '(coordinator-playbook.md#coordinator-session)';
  assert.ok(skill.includes(sessionRoute), 'entry directly routes coordinator startup');
  assert.ok(skill.indexOf(sessionRoute) < skill.indexOf('(coordinator-playbook.md#backlog-records)'), 'startup route precedes task maintenance');
  const playbook = fs.readFileSync(path.join(ROOT, 'components/delivery/skills/hb-delivery/coordinator-playbook.md'), 'utf8');
  const session = playbook.split('## Coordinator session\n')[1]?.split('\n## ')[0];
  assert.ok(session, 'routed coordinator session section is present');
  assert.match(session, /Run `hb brief` first, before anything else/);
  assert.match(session, /Act on it:/);
  assert.match(session, /A workflow node does not run it/);
  assert.match(fs.readFileSync(path.join(ROOT, 'AGENTS.md'), 'utf8'), /hb brief/);
  assert.match(guideText(), /### Seeing what is going on[\s\S]*hb brief/);
  assert.match(fs.readFileSync(path.join(ROOT, 'docs/readme-reference.md'), 'utf8'), /## Everyday commands[\s\S]*hb brief/);
  assert.match(fs.readFileSync(path.join(ROOT, 'bin/hb.mjs'), 'utf8'), /brief \[--json\]/);
});

// DH-1193: the settle rule counts only blockers, so both grill prompts must file a build-failing defect as one.
test('the grill prompts and their doc rows call a defect that would fail the build or leave the builder guessing a blocker', () => {
  const yaml = fs.readFileSync(path.join(ROOT, 'components/workflows/hornbook-groom/hornbook-groom.yaml'), 'utf8').replace(/\s+/g, ' ');
  const rule = 'A defect that would make the build fail, be unsafe or leave the builder to guess a decision (for example a criterion or Excluded line that contradicts the code) is a blocker; should is advice the build can proceed without';
  assert.equal(yaml.split(rule).length, 3, 'both grill prompts state the rule');
  assert.equal(yaml.split('leave the builder to guess a decision').length - 1, 2, 'the rule is in both grill prompts and nowhere else');
  assert.ok(!yaml.includes('Severity blocker or should is for a defect'), 'no grill prompt leaves the severity open');
  const docs = fs.readFileSync(path.join(ROOT, 'docs/workflows.md'), 'utf8').replace(/\s+/g, ' ');
  for (const id of ['grill-structure', 'grill-risk']) {
    const start = docs.indexOf(`| \`${id}\` |`);
    const row = docs.slice(start, docs.indexOf('\n', start));
    assert.ok(row.includes(rule), `${id} row states the rule`);
  }
});

test('task-fields states the build-step limits, the draft prompt has the documentation search, and the three docs say both', () => {
  const lines = (f) => (f === 'docs/guide.md' ? guideText() : fs.readFileSync(path.join(ROOT, f), 'utf8')).split('\n').map((l) => l.replace(/\s+/g, ' '));
  const fieldLines = lines('components/workflows/.shared/task-fields.md');
  const at = fieldLines.findIndex((l) => l.startsWith('- **Build-step limits:**'));
  assert.ok(fieldLines[at - 1]?.startsWith('- **permissions:**'), 'the bullet follows the permissions bullet');
  const bullet = fieldLines[at];
  assert.ok(bullet.match(/\.(?: |$)/g).length <= 4, 'at most four sentences');
  for (const s of [
    'a build step never writes the backlog', "a named file under the run's artifacts or in a coordinator record",
    'runs only the checks closest to its change, such as named test files', "the full project checks only when the project's own instructions explicitly require them",
    'the checks gate runs the configured checks', 'Data outside the repository is quoted into the task',
    'asks a build step to breach one of these limits is a should finding', "the same check stated as the gate's or the coordinator's is not a breach",
  ]) assert.ok(bullet.includes(s), s);
  const yaml = fs.readFileSync(path.join(ROOT, 'components/workflows/hornbook-groom/hornbook-groom.yaml'), 'utf8').replace(/\s+/g, ' ');
  const draftPrompt = yaml.slice(yaml.indexOf('- id: draft'), yaml.indexOf('- id: check-proposal'));
  const search = "For each statement the task changes, grep the project's own user and operating documentation (for example its docs, README and skill pages, but never generated harness paths) for it, and list every hit in Scope or Definition of Done.";
  assert.ok(draftPrompt.includes(search), 'the draft prompt has the documentation search');
  assert.equal(yaml.split(search).length, 2, 'the sentence is in the draft prompt only');
  for (const shipped of [bullet, search]) assert.doesNotMatch(shipped, /\/|\.harness|\.claude|AGENTS|hornbook|hb-/i, 'shipped text names no path of this repository');
  for (const [f, start] of [['docs/workflows.md', '| `draft` |'], ['docs/guide.md', 'It fills in the rest of the task'], ['docs/readme-reference.md', '- **`hornbook-groom`:**']]) {
    const text = lines(f).find((l) => l.trimStart().startsWith(start));
    for (const s of ["searches the project's own documentation for each statement the task changes", 'drafters and reviewers apply the build-step limits of `task-fields.md`']) assert.ok(text?.includes(s), `${f}: ${s}`);
  }
});

test('the README and the guide say which rounds are recorded and what a mismatch does', () => {
  for (const f of ['docs/readme-reference.md', 'docs/guide.md']) {
    const text = (f === 'docs/guide.md' ? guideText() : fs.readFileSync(path.join(ROOT, f), 'utf8')).replace(/\s+/g, ' ');
    for (const phrase of [/bash nodes printed/, /round mismatch/, /task text unchanged/]) assert.ok(phrase.test(text), `${f}: ${phrase}`);
  }
});

test('the README and the guide say that a groom run refuses a proposal whose sections do not read back', () => {
  for (const f of ['docs/readme-reference.md', 'docs/guide.md']) {
    assert.match((f === 'docs/guide.md' ? guideText() : fs.readFileSync(path.join(ROOT, f), 'utf8')).replace(/\s+/g, ' '), /refuses a proposal whose sections do not read back/, f);
  }
});

test('the guide, the README and the coordinator rules describe exact pins, the upgrade order, and the task rule', () => {
  const doc = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
  const guide = guideText();
  assert.match(guide, /^### Keeping the harness up to date$/m);
  assert.match(guide, /a full `commit`/);
  assert.match(guide, /40 lowercase hex characters/);
  assert.match(guide, /refuses a moved release/);
  assert.match(guide, /still moves within that range/);
  assert.match(guide, /first 12 characters/);
  assert.match(guide, /checksum file even when its pin has not changed/);
  assert.match(guide, /at most three attempts in total, after 200 ms and then 400 ms/);
  assert.match(guide, /A sustained outage still blocks a full refresh/);
  const order = ['^1\\. \\*\\*Change the pin\\.\\*\\*', '^2\\. \\*\\*Read the new release\'s notes\\*\\*', '^3\\. \\*\\*Check and activate\\.\\*\\*', '^4\\. \\*\\*Run the project\'s checks\\*\\*'];
  let at = 0;
  for (const line of order) {
    const found = guide.slice(at).search(new RegExp(line, 'm'));
    assert.ok(found >= 0, `guide upgrade order is missing ${line}`);
    at += found + 1;
  }
  const commands = ['node bin/hb.mjs build --bump patch', 'node bin/hb.mjs install "<candidate-path>" --no-activate', 'node bin/hb.mjs activate <release>', 'node bin/hb.mjs sync', 'node bin/hb.mjs doctor', 'node bin/hb.mjs validate "<candidate-path>"'];
  let pos = guide.indexOf('Upgrading one outside component on purpose');
  assert.ok(pos >= 0, 'guide tool upgrade section is missing');
  const end = guide.indexOf('\n4. **Run the project', pos);
  assert.ok(end > pos, 'guide tool upgrade section has no end');
  assert.match(guide.slice(pos, end), /Use the build’s printed `dir` for `<candidate-path>` and `release` for `<release>`/);
  for (const c of commands) {
    const found = guide.indexOf(c, pos);
    assert.ok(found > pos && found < end, `guide tool order is missing ${c} after the previous step`);
    pos = found + 1;
  }
  assert.match(guide, /Why `hb sync` and not `hb tools`/);
  assert.match(guide, /DH-147/);
  const readme = doc('docs/readme-reference.md');
  assert.match(readme, /"constraint":"5\.4\.0"/);
  assert.match(readme, /hb install \.hornbook\/build\/my-project-0\.2\.1 --no-activate/);
  assert.match(readme, /guide\/updating\.md#keeping-the-harness-up-to-date/);
  assert.match(readme, /a moved release is refused/);
  assert.match(readme, /a range in your own `hornbook\.json` still moves within that range/);
  assert.match(readme, /checksum file on every refresh, even when its pin is unchanged/);
  assert.match(readme, /at most three attempts in total, after 200 ms and then 400 ms/);
  assert.match(readme, /A sustained outage still blocks a full refresh/);
  const rules = doc('docs/coordinator-rules.md');
  assert.match(rules, /goes through a task, tracked by DH-151/);
  assert.match(rules, /an exact pin whose release has moved is refused rather than taken/);
});

test('active source and documentation use the current workflow names and managed paths', () => {
  const namesCopies = ['src/names.mjs', 'components/backlog/lib/names.mjs', 'components/workflows/.shared/names.mjs'];
  const copies = namesCopies.map((f) => fs.readFileSync(path.join(ROOT, f), 'utf8'));
  assert.ok(copies.every((copy) => copy === copies[0]));
  const history = /^(docs\/(costs|evidence|optimisation-review|decision-record)\.md|docs\/(designs|incidents|investigations|upstream)\/)/;
  const explicit = new Set([...namesCopies, 'src/groom-proof-command.mjs', 'docs/guide/updating.md']);
  const stale = new RegExp(`(?:${older.join('|')}|(?:workflows|archon)/${OLD_WORKFLOW_LAYOUT.pack}(?:/|[\`'"]|$))`, 'm');
  const files = ['README.md', ...['src', 'bin', 'scripts', 'components', 'model-sets', 'profiles', '.github', 'fixtures/shop-api', 'docs'].flatMap((dir) =>
    walk(path.join(ROOT, dir)).map((f) => `${dir}/${f}`))];
  const failures = files.filter((f) => !explicit.has(f) && !history.test(f) &&
    (stale.test(f) || stale.test(fs.readFileSync(path.join(ROOT, f), 'utf8'))));
  assert.deepEqual(failures, []);
});
