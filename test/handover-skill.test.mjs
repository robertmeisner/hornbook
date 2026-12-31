// The hb-handover skill: /hb-handover saves the coordinator's note and writes one short prompt for the next coordinator.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { runSync } from '../components/backlog/task.mjs';
import { noteLines, saveNote } from '../src/coordinator-note.mjs';
import { usageBlock } from '../src/guide.mjs';
import { readJson } from '../src/util.mjs';
import { fixtures, git, makeProject, run, stageOf, task, taskPath } from './backlog-helpers.mjs';
import { TEST_TMP } from './temp-root.mjs';

const REPO = path.resolve(import.meta.dirname, '..');
const read = (f) => fs.readFileSync(path.join(REPO, f), 'utf8');
const skill = () => read('components/delivery/skills/hb-handover/SKILL.md');

test('it is called /hb-handover, and ships to Codex but to no workflow step', () => {
  assert.match(skill(), /^---\nname: hb-handover\n/);
  const profile = readJson(path.join(REPO, 'profiles/default/hornbook.json'));
  assert.ok(profile.components.delivery.codexSkills.includes('hb-handover'));
  assert.ok(!profile.archon.workflowSkills.includes('hb-handover'));
});

test('the coordinator skill names it, so a coordinator finds it at a switch', () => {
  assert.match(read('components/delivery/skills/hb-coordinator/SKILL.md'), /`hb-handover`/);
});

test('the worked example works: hb takes its note, and the prompt holds that note word for word, the plans and the open questions', () => {
  const [, note, actor, prompt] = skill().match(/```sh\nhb note save "([^"\n]+)" --as (\S+)\n```\n+```text\n([\s\S]+?)\n```/);
  const project = fs.mkdtempSync(path.join(TEST_TMP, 'handover-'));
  git(project, 'init', '-q', '-b', 'main');
  saveNote(project, note, { as: actor, env: {}, roles: () => ({ coordinator: 1, delegations: [], defaults: [] }) });
  assert.equal(noteLines(project)[1], `  ${note}`);
  for (const part of [note, `hb start --as ${actor}`, `hb brief --as ${actor}`, 'Next plans:\n1. ', 'Waiting for a person:\n1. ']) assert.ok(prompt.includes(part), part);
});

test('the Git commands of step 1 show an unsaved file and an unpushed commit in a second working folder', () => {
  const { project } = makeProject();
  git(project, 'remote', 'rename', 'origin', 'private');
  const second = path.join(fs.mkdtempSync(path.join(TEST_TMP, 'handover-second-')), 'folder');
  git(project, 'worktree', 'add', '-q', '-b', 'side', second);
  git(second, 'commit', '-q', '--allow-empty', '-m', 'Forgotten commit');
  fs.writeFileSync(path.join(second, 'forgotten-draft.txt'), 'draft\n');

  const commands = [...skill().match(/^1\. .*$/m)[0].matchAll(/`git ([^`]+)`/g)].map((m) => m[1].split(' '));
  const folders = git(project, 'worktree', 'list', '--porcelain').split('\n').filter((l) => l.startsWith('worktree ')).map((l) => l.slice(9));
  assert.equal(folders.length, 2);
  const shown = commands.flatMap((args) => (args.includes('<folder>') ? folders : [project])
    .map((folder) => git(project, ...args.map((a) => (a === '<folder>' ? folder : a))))).join('\n');
  assert.match(shown, /forgotten-draft\.txt/);
  assert.match(shown, /Forgotten commit/);
});

test('a question written into an approved task the way step 3 says shows in hb brief and holds the build', () => {
  const [, line] = skill().match(/`(- \[ \] material: owner: <question>)`/) ?? [];
  assert.ok(line, 'step 3 names the line for an open question');
  assert.match(skill(), /`hb task scope-change /);
  const { project } = fixtures.ready();
  task(project, ['scope-change', 'DH-1', '--reason', 'a question is open'], { as: 'human:robert' });
  const question = line.replace('<question>', 'CSV or PDF?');
  fs.appendFileSync(taskPath(project, 'DH-1'), `\n## Open Questions\n\n<!-- SECTION:HB_QUESTIONS:BEGIN -->\n${question}\n<!-- SECTION:HB_QUESTIONS:END -->\n`);
  task(project, ['save', 'DH-1'], { as: 'claude:coord' });
  assert.match(task(project, ['brief']), /DH-1 owner-question: material: owner: CSV or PDF\?/);
  const ready = run(project, ['ready', 'DH-1', '--channel', 'chat: "Publish READY"'], { as: 'human:robert' });
  assert.notEqual(ready.status, 0);
  assert.match(ready.stderr, /1 material question\(s\) open/);
  assert.equal(stageOf(project, 'DH-1'), 'REFINING');
});

test('every command and guide page it names exists, and it is short enough to be read whole', () => {
  const usage = usageBlock(read('bin/hb.mjs')), tasks = runSync(['--help'], { project: REPO }).stdout;
  // The words of each command, with the option right behind them, as in hb run --wait.
  const named = [...skill().matchAll(/(?:`|^)hb ([a-z][a-z-]*(?: [a-z][a-z-]*)*(?: --[a-z-]+)?)/gm)].map((m) => m[1].split(' '));
  assert.ok(named.length >= 9, `${named.length} commands`);
  // hb guide names a page of the guide; of any other command the first word starts a usage entry, whose line has the others.
  const pages = named.filter(([first, page]) => first === 'guide' && page).map(([, page]) => page);
  assert.ok(pages.length > 0, 'the skill names a guide page');
  for (const page of pages) assert.ok(fs.existsSync(path.join(REPO, 'docs/guide', `${page}.md`)), `hb guide ${page}`);
  for (const words of named.filter(([first]) => first !== 'guide')) {
    const [first, ...others] = words[0] === 'task' ? words.slice(1) : words;
    const lines = (words[0] === 'task' ? tasks : usage).split('\n').filter((l) => new RegExp(`(?:^  |\\| )${first}(?: |$)`).test(l));
    assert.ok(lines.some((l) => others.every((w) => l.match(/(?:--)?[a-z][a-z-]*/g).includes(w))), `hb ${words.join(' ')}`);
  }
  // A draft file for the next build, and every usual command that a limit on landing rules out.
  for (const command of ['hb deliverables protect', 'hb run hornbook-integrate', 'hb lane land', 'hb release']) assert.ok(skill().includes(`\`${command}`), command);
  assert.ok(Buffer.byteLength(skill()) <= 6500, `${Buffer.byteLength(skill())} bytes`);
});
