// DH-696: the coordinator's goal-fit line on a task, what `ready` does without one, and what `hb brief` says about it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { brief, briefText } from '../src/brief.mjs';
import { fixtures, run, snapshot, task, tmp, writeJsonFile } from './backlog-helpers.mjs';

const NOW = '2026-11-11T09:00:00.000Z';
const CHANNEL = ['--channel', 'chat: "Publish READY"'];
const HOW = 'hb task goal-fit DH-1 yes|partly|no "<reason>" --as <coordinator>';
const emptyArchon = { runs: () => ({ runs: [] }), get: () => ({}) };

// One refined task with a clean grill, so only the PO's approval is missing. Built once, copied for each test.
const groomed = () => snapshot('goal-fit groomed', () => {
  const p = fixtures.tasks(1);
  task(p.project, ['record', 'DH-1', 'grill', '--file', writeJsonFile(tmp(), 'g.json', { findings: [] })], { as: 'claude:reviewer', env: { HB_SESSION: 's-rev' } });
  return p;
});
const notes = (project) => task(project, ['show', 'DH-1', '--json']).sections.notes.split('\n');
const status = (project) => task(project, ['status', 'DH-1', '--json']);
const ready = (project) => run(project, ['ready', 'DH-1', ...CHANNEL], { as: 'human:robert' });
const fit = (project, verdict = 'yes') => task(project, ['goal-fit', 'DH-1', verdict, 'G1: builders', 'wait less', '--now', NOW, '--json'], { as: 'claude:coord' });

test('goal-fit adds one dated line to the notes and leaves the version and the stage as they were', () => {
  const { project } = groomed();
  const before = status(project);
  assert.equal(task(project, ['list', '--json']).tasks[0].goalFit, false);
  const out = fit(project, 'partly');
  assert.deepEqual([out.id, out.verdict, out.version], ['DH-1', 'partly', before.version]);
  assert.deepEqual(notes(project).filter((l) => l.includes('Goal fit')), ['- 2026-11-11: Goal fit (coordinator): partly, G1: builders wait less']);
  const after = status(project);
  assert.deepEqual([after.version, after.stage], [before.version, before.stage]);
  assert.equal(task(project, ['list', '--json']).tasks[0].goalFit, true);
});

test('goal-fit refuses another answer, a missing reason and an actor who is not the coordinator, and writes nothing', () => {
  const { project } = groomed();
  for (const args of [['DH-1', 'maybe', 'a reason'], ['DH-1', 'yes'], ['DH-1']]) {
    assert.match(task(project, ['goal-fit', ...args], { as: 'claude:coord', fail: true }), /usage: goal-fit <id> yes\|partly\|no "<reason>" --as <coordinator>/);
  }
  assert.match(task(project, ['goal-fit', 'DH-1', 'yes', 'G1'], { as: 'codex:w1', fail: true }), /codex:w1 may not assess DH-1; only its coordinator \(claude:coord\) or a delegate recorded for that role may/);
  assert.deepEqual(notes(project).filter((l) => l.includes('Goal fit')), []);
});

test('goal-fit refuses a DONE task in one line', () => {
  const { project } = fixtures.tasks(0);
  const md = path.join(tmp(), 'b.md');
  fs.writeFileSync(md, '# B\n\n## DH-1: Old\n\n- **Outcome:** x.\n');
  task(project, ['migrate', md, '--stage', 'DH-1=DONE', '--po', 'human:robert', '--coordinator', 'claude:coord'], { as: 'claude:coord' });
  assert.equal(task(project, ['goal-fit', 'DH-1', 'yes', 'G1'], { as: 'claude:coord', fail: true }), 'task: DH-1 is DONE; a goal-fit line is for a task not yet delivered\n');
});

test('ready approves a task without the line and warns naming the task and the command; with the line it says nothing', () => {
  const { project } = groomed();
  const warned = ready(project);
  assert.equal(warned.status, 0, warned.stderr);
  assert.equal(warned.stderr, `warning: DH-1 has no goal-fit line; its coordinator records one with: ${HOW}\n`);
  assert.equal(status(project).stage, 'READY');

  const other = groomed().project;
  fit(other);
  const quiet = ready(other);
  assert.equal(quiet.status, 0, quiet.stderr);
  assert.equal(quiet.stderr, '');
  assert.equal(status(other).stage, 'READY');
});

test('with goalFit required, ready refuses a task without the line and approves it once the line is there', () => {
  const { project } = groomed();
  assert.match(task(project, ['set', 'goalFit', 'required'], { as: 'claude:coord', fail: true }), /only a person may change backlog settings/);
  assert.match(task(project, ['set', 'goalFit', 'always'], { as: 'human:robert', fail: true }), /goalFit must be warn or required/);
  task(project, ['set', 'goalFit', 'required'], { as: 'human:robert' });
  const refused = ready(project);
  assert.equal(refused.status, 1);
  assert.equal(refused.stderr, `task: DH-1 has no goal-fit line; its coordinator records one with: ${HOW}\n`);
  assert.equal(status(project).stage, 'REFINING');
  fit(project);
  assert.equal(ready(project).status, 0);
  assert.equal(status(project).stage, 'READY');
  // Back to the default: the setting is written, and the same value again changes nothing.
  task(project, ['set', 'goalFit', 'warn'], { as: 'human:robert' });
  assert.equal(task(project, ['set', 'goalFit', 'warn', '--json'], { as: 'human:robert' }).unchanged, true);
});

test('hb brief shows the first lines of docs/goals.md and counts the open tasks without a goal-fit line', () => {
  const { project } = groomed();
  const read = () => brief(project, { fetch: false, now: NOW, archon: emptyArchon });
  const none = read();
  assert.deepEqual(none.goals, { file: 'docs/goals.md', lines: null, missingFit: 1 });
  assert.ok(briefText(none).endsWith("\ngoals\n  no docs/goals.md; write the project's goals there as a short numbered list\n  tasks at REFINING or READY without a goal-fit line: 1"));

  const lines = ['# Goals', ...Array.from({ length: 9 }, (_, i) => `${i + 1}. Goal ${i + 1}`)];
  fs.mkdirSync(path.join(project, 'docs'), { recursive: true });
  fs.writeFileSync(path.join(project, 'docs/goals.md'), `${lines.join('\n\n')}\n`);
  fit(project);
  const shown = read();
  assert.deepEqual(shown.goals, { file: 'docs/goals.md', lines: lines.slice(0, 8), missingFit: 0 });
  assert.ok(briefText(shown).endsWith(`\ngoals\n${lines.slice(0, 8).map((l) => `  ${l}`).join('\n')}\n  tasks at REFINING or READY without a goal-fit line: 0`));
});
