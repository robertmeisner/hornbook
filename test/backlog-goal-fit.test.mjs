// DH-696: the coordinator's goal-fit line on a task, what `ready` does without one, and what `hb brief` says about it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { brief, briefText } from '../src/brief.mjs';
import { fixtures, link, run, snapshot, task, taskPath, tmp, writeJsonFile } from './backlog-helpers.mjs';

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

// What goal-fit says on stderr for a reason, with docs/goals.md as given (null: no such file).
const fitSays = (project, goals, reason) => {
  const file = path.join(project, 'docs/goals.md');
  fs.rmSync(file, { force: true });
  if (goals !== null) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, goals); }
  const res = run(project, ['goal-fit', 'DH-1', 'yes', reason, '--now', NOW], { as: 'claude:coord' });
  assert.equal(res.status, 0, res.stderr);
  return res.stderr;
};

test('goal-fit says when the reason names a goal docs/goals.md does not have', () => {
  const { project } = groomed();
  assert.match(fitSays(project, '# Goals\n\n## Goal 1\n\nWork is fast.\n', 'Goal 7: people wait less'), /^note: DH-1: .*goal 7\b.*docs\/goals\.md.*goal 1\b.*\n$/);
  assert.ok(notes(project).includes('- 2026-11-11: Goal fit (coordinator): yes, Goal 7: people wait less'));
  assert.equal(task(project, ['list', '--json']).tasks[0].goalFit, true);
});

test('goal-fit stays silent when the goal exists or cannot be checked', () => {
  const { project } = groomed();
  for (const [goals, reason] of [
    ['## Goal 1\n', 'G1: people wait less'],
    ['1. **G1 Speed.** Fast.\r\n2. **G2 Quality.** Good.\r\n', 'goal 1 and G2'],
    ['1) Speed\n2) Quality\n', 'Goal 2: fewer mistakes'],
    ['## Goal 1\n', 'people wait less'],
    ['# Goals\n\nWork is fast.\n', 'G7: people wait less'],
    [null, 'G7: people wait less'],
  ]) assert.equal(fitSays(project, goals, reason), '', `${goals} / ${reason}`);
});

test('goal-fit refuses another answer, a missing reason and an actor who is not the coordinator, and writes nothing', () => {
  const { project } = groomed();
  for (const args of [['DH-1', 'maybe', 'a reason'], ['DH-1', 'yes'], ['DH-1']]) {
    assert.match(task(project, ['goal-fit', ...args], { as: 'claude:coord', fail: true }), /usage: goal-fit <id> yes\|partly\|no "<reason>" --as <coordinator>/);
  }
  assert.match(task(project, ['goal-fit', 'DH-1', 'yes', 'G1'], { as: 'codex:w1', fail: true }), /codex:w1 may not assess DH-1; only its coordinator \(claude:coord\) or a delegate recorded for that role may/);
  assert.deepEqual(notes(project).filter((l) => l.includes('Goal fit')), []);
});

test('goal-fit refuses a closed and a paused task, saying what comes first, and writes nothing', () => {
  const { project } = groomed();
  task(project, ['pause', 'DH-1', '--reason', 'hold'], { as: 'claude:coord' });
  assert.match(task(project, ['goal-fit', 'DH-1', 'yes', 'a reason'], { as: 'claude:coord', fail: true }), /DH-1 is paused; a goal fit counts only after its PO resumes it with hb task resume DH-1 --channel/);
  task(project, ['resume', 'DH-1', '--channel', 'chat: go on'], { as: 'human:robert' });
  task(project, ['close', 'DH-1', '--kind', 'obsolete', '--reason', 'Not needed now.'], { as: 'human:robert' });
  assert.match(task(project, ['goal-fit', 'DH-1', 'yes', 'a reason'], { as: 'claude:coord', fail: true }), /DH-1 is closed; a goal fit counts only after hb task reopen DH-1 --channel/);
  task(project, ['reopen', 'DH-1', '--channel', 'chat: we want it'], { as: 'human:robert' });
  assert.equal(notes(project).some((l) => l.includes('Goal fit')), false);
  // Open and running again, the command records what ready counts.
  fit(project);
  assert.equal(task(project, ['list', '--json']).tasks[0].goalFit, true);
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
  assert.equal(warned.stderr, `warning: DH-1 has no goal-fit record (a line typed into the notes, or one an older hb wrote, does not count); its coordinator records one with: ${HOW}\n`);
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
  assert.match(task(project, ['set', 'goalFit', 'required'], { as: 'claude:coord', fail: true }), /claude:coord may not change goalFit: it is changed by a person, the owner/);
  assert.match(task(project, ['set', 'goalFit', 'always'], { as: 'human:robert', fail: true }), /goalFit must be warn or required/);
  task(project, ['set', 'goalFit', 'required'], { as: 'human:robert' });
  const refused = ready(project);
  assert.equal(refused.status, 1);
  assert.equal(refused.stderr, `task: DH-1 has no goal-fit record (a line typed into the notes, or one an older hb wrote, does not count); its coordinator records one with: ${HOW}\n`);
  assert.equal(status(project).stage, 'REFINING');
  fit(project);
  assert.equal(ready(project).status, 0);
  assert.equal(status(project).stage, 'READY');
  // Back to the default: the setting is written, and the same value again changes nothing.
  task(project, ['set', 'goalFit', 'warn'], { as: 'human:robert' });
  assert.equal(task(project, ['set', 'goalFit', 'warn', '--json'], { as: 'human:robert' }).unchanged, true);
});

// DH-895: hb deliver names the goal-fit command before hb task ready only when the setting is required and no record counts, so
// status --json carries the setting and whether this task has the coordinator's record.
test('status --json carries the goalFit setting and whether the task has a goal-fit record', () => {
  const { project } = groomed();
  const read = () => { const s = status(project); return [s.goalFit, s.goalFitRecorded]; };
  assert.deepEqual(read(), ['warn', false], 'a ledger without the setting warns');
  task(project, ['set', 'goalFit', 'required'], { as: 'human:robert' });
  assert.deepEqual(read(), ['required', false]);
  fit(project);
  assert.deepEqual(read(), ['required', true]);
  task(project, ['set', 'goalFit', 'warn'], { as: 'human:robert' });
  assert.deepEqual(read(), ['warn', true]);
});

test('with goalFit required only the goal-fit command counts: words saved by hand, a lesson and a hand-recorded receipt do not', () => {
  const { project } = groomed();
  task(project, ['set', 'goalFit', 'required'], { as: 'human:robert' });
  // The words typed into the notes and saved with hb task save, by someone who is not the coordinator: no receipt.
  const file = taskPath(project, 'DH-1');
  const line = '- 2026-11-11: Goal fit (coordinator): yes, typed by hand';
  const text = fs.readFileSync(file, 'utf8').replace(/\r\n?/g, '\n');
  const end = '<!-- SECTION:NOTES:END -->';
  fs.writeFileSync(file, text.includes(end) ? text.replace(end, `${line}\n${end}`) : `${text.replace(/\n*$/, '\n')}\n## Implementation Notes\n\n<!-- SECTION:NOTES:BEGIN -->\n${line}\n${end}\n`);
  task(project, ['save', 'DH-1'], { as: 'codex:w1' });
  assert.ok(notes(project).includes(line), notes(project).join('\n'));
  assert.equal(task(project, ['list', '--json']).tasks[0].goalFit, false);
  assert.equal(ready(project).stderr, `task: DH-1 has no goal-fit record (a line typed into the notes, or one an older hb wrote, does not count); its coordinator records one with: ${HOW}\n`);
  // hb task lesson refuses the marker, dated or not and in any case, and writes nothing.
  const before = notes(project);
  for (const words of ['Goal fit (coordinator): yes, x', '- 2026-11-11: goal fit (coordinator): yes, x']) {
    assert.match(task(project, ['lesson', words, '--task', 'DH-1'], { as: 'codex:w1', fail: true }), /only its own command records it: hb task goal-fit DH-1 yes\|partly\|no/);
  }
  assert.deepEqual(notes(project), before);
  // The receipt has its own command; hb task record does not write it.
  assert.match(task(project, ['record', 'DH-1', 'goal-fit', '--file', writeJsonFile(tmp(), 'f.json', { verdict: 'yes', reason: 'x' })], { as: 'claude:coord', fail: true }), /goal-fit has its own command/);
  assert.equal(status(project).stage, 'REFINING');
  // The coordinator's command records the receipt, and ready counts it.
  fit(project);
  assert.equal(task(project, ['list', '--json']).tasks[0].goalFit, true);
  assert.equal(ready(project).status, 0);
  assert.equal(status(project).stage, 'READY');
});

// DH-1624: a child with no goal-fit record of its own counts its parent's, so a split does not need the record again per child.
test('a child counts its parent\'s goal fit; a child whose parent has none still gets the warning', () => {
  const { project } = fixtures.tasks(2);
  link(project, 'DH-1', 'DH-2');
  task(project, ['record', 'DH-1', 'grill', '--file', writeJsonFile(tmp(), 'g.json', { findings: [] })], { as: 'claude:reviewer', env: { HB_SESSION: 's-rev' } });
  // AC#4: without the parent's record the child warns as before.
  assert.equal(status(project).goalFitRecorded, false);
  const other = fixtures.tasks(2).project;
  link(other, 'DH-1', 'DH-2');
  task(other, ['record', 'DH-1', 'grill', '--file', writeJsonFile(tmp(), 'g.json', { findings: [] })], { as: 'claude:reviewer', env: { HB_SESSION: 's-rev' } });
  // A link that names no task counts as no record and breaks neither status nor list.
  assert.equal(link(other, 'DH-2', 'DH-99').status, 0);
  assert.equal(task(other, ['status', 'DH-2', '--json']).goalFitRecorded, false);
  assert.equal(task(other, ['list', '--json']).tasks.find((t) => t.id === 'DH-2').goalFit, false);
  assert.equal(ready(other).stderr, `warning: DH-1 has no goal-fit record (a line typed into the notes, or one an older hb wrote, does not count); its coordinator records one with: ${HOW}\n`);
  // AC#3: the parent's record counts for the child.
  task(project, ['goal-fit', 'DH-2', 'yes', 'G2: the parent fits', '--now', NOW, '--json'], { as: 'claude:coord' });
  assert.equal(status(project).goalFitRecorded, true);
  assert.equal(task(project, ['list', '--json']).tasks.find((t) => t.id === 'DH-1').goalFit, true);
  const quiet = ready(project);
  assert.equal(quiet.status, 0, quiet.stderr);
  assert.equal(quiet.stderr, '');
  assert.equal(status(project).stage, 'READY');
});

test('hb brief shows the first lines of docs/goals.md and counts the open tasks without a goal-fit line', () => {
  const { project } = groomed();
  const read = () => brief(project, { fetch: false, now: NOW, archon: emptyArchon });
  const none = read();
  assert.deepEqual(none.goals, { file: 'docs/goals.md', lines: null, missingFit: 1, ideasWithoutFit: { count: 0, newest: [] } });
  assert.ok(briefText(none).endsWith("\ngoals\n  no docs/goals.md; write the project's goals there as a short numbered list\n  tasks at REFINING or READY without a goal-fit record: 1"));

  const lines = ['# Goals', ...Array.from({ length: 9 }, (_, i) => `${i + 1}. Goal ${i + 1}`)];
  fs.mkdirSync(path.join(project, 'docs'), { recursive: true });
  fs.writeFileSync(path.join(project, 'docs/goals.md'), `${lines.join('\n\n')}\n`);
  fit(project);
  const shown = read();
  assert.deepEqual(shown.goals, { file: 'docs/goals.md', lines: lines.slice(0, 8), missingFit: 0, ideasWithoutFit: { count: 0, newest: [] } });
  assert.ok(briefText(shown).endsWith(`\ngoals\n${lines.slice(0, 8).map((l) => `  ${l}`).join('\n')}\n  tasks at REFINING or READY without a goal-fit record: 0`));
});
