// The hb-handover skill: /hb-handover saves the coordinator's note and writes one short prompt for the next coordinator.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { runSync } from '../components/backlog/task.mjs';
import { noteLines, saveNote } from '../src/coordinator-note.mjs';
import { usageBlock } from '../src/guide.mjs';
import { readJson } from '../src/util.mjs';
import { git } from './backlog-helpers.mjs';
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

test('every command and guide page it names exists, and it is short enough to be read whole', () => {
  const usage = usageBlock(read('bin/hb.mjs')), tasks = runSync(['--help'], { project: REPO }).stdout;
  // The words of each command, with the option right behind them, as in hb run --wait.
  const named = [...skill().matchAll(/(?:`|^)hb ([a-z]+(?: [a-z]+)*(?: --[a-z]+)?)/gm)].map((m) => m[1].split(' '));
  assert.ok(named.length >= 9, `${named.length} commands`);
  // Its first word starts a usage entry, and that entry's line has the others.
  for (const words of named) {
    const [first, ...others] = words[0] === 'task' ? words.slice(1) : words;
    const lines = (words[0] === 'task' ? tasks : usage).split('\n').filter((l) => new RegExp(`(?:^  |\\| )${first}(?: |$)`).test(l));
    assert.ok(lines.some((l) => others.every((w) => l.match(/(?:--)?[a-z]+/g).includes(w))), `hb ${words.join(' ')}`);
  }
  for (const [, page] of skill().matchAll(/`(guide\/[a-z-]+\.md)`/g)) assert.ok(fs.existsSync(path.join(REPO, 'docs', page)), page);
  assert.ok(Buffer.byteLength(skill()) <= 6500, `${Buffer.byteLength(skill())} bytes`);
});
