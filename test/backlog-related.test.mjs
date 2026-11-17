// DH-928: `hb task show <id> --related` lists the other tasks a task names, depends on or shares open paths with, so a
// groom's task.json shows them to the drafter. Without the flag the output has no `related` key.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { makeReady, refine, setup, task, taskPath } from './backlog-helpers.mjs';

// One ledger for the file. DH-1 is the shown task: it names DH-2, DH-3 and DH-404 (not on the ledger) in its text,
// DH-9 in its title, depends on DH-3 and DH-99 (not on the ledger) and holds a folder and a file.
const { project } = setup(0);
const mk = (title, fields = {}) => {
  const { id } = task(project, ['new', title, '--json'], { as: 'claude:coord' });
  refine(project, id, 'claude:coord', fields);
  return id;
};
mk('Task 1 follows DH-9', { path: 'src/app', description: 'Builds on DH-2 and DH-3; DH-2 again, and DH-404.', dependencies: "['DH-3', 'DH-99']" });
fs.writeFileSync(taskPath(project, 'DH-1'), fs.readFileSync(taskPath(project, 'DH-1'), 'utf8').replace('  - src/app\n', '  - src/app\n  - docs/guide.md\n'));
task(project, ['save', 'DH-1', '--json'], { as: 'claude:coord' });
mk('Task 2');
mk('Task 3');
mk('Task 4', { path: 'src/app/core.js' });
mk('Task 5', { path: 'docs/guide.md' });
mk('Task 6', { path: 'docs/guide.md' });
mk('Task 7', { path: 'src/app/closed.js' });
mk('Task 8', { path: 'src/other' });
mk('Task 9');
// DH-5 is claimed, so its claim holds paths; DH-7 is closed.
makeReady(project, 'DH-5');
task(project, ['claim', 'DH-5'], { as: 'codex:w1' });
task(project, ['close', 'DH-7', '--kind', 'not-a-fit', '--reason', 'It does not serve the goals of the project.'], { as: 'human:robert' });

const related = (id) => task(project, ['show', id, '--related', '--json']).related;
const entry = (id, title, stage, claim, why, grade = {}) => ({ id, title, stage, claim, why, ...grade });

test('a related list holds each named, depended-on and path-sharing task once, in ordinal order', () => {
  assert.deepEqual(related('DH-1'), [
    entry('DH-2', 'Task 2', 'REFINING', null, ['named']),
    entry('DH-3', 'Task 3', 'REFINING', null, ['named', 'dependency']),
    entry('DH-4', 'Task 4', 'REFINING', null, ['paths'], { overlap: 'blocking', paths: ['src/app/core.js'] }),
    entry('DH-5', 'Task 5', 'IMPLEMENTING', 'codex:w1', ['paths'], { overlap: 'shared', paths: ['docs/guide.md'] }),
    entry('DH-9', 'Task 9', 'REFINING', null, ['named']),
  ]);
});

test('an id the ledger lacks, a shared overlap with an unclaimed task and an overlap with a closed task are not listed', () => {
  const ids = related('DH-1').map((r) => r.id);
  // DH-99 (a dependency) and DH-404 (named) are not on the ledger; DH-6 shares a file but holds no claim; DH-7 is closed.
  for (const gone of ['DH-99', 'DH-404', 'DH-6', 'DH-7', 'DH-8', 'DH-1']) assert.ok(!ids.includes(gone), gone);
});

test('a task saved with no paths gets no paths entries', () => {
  const { id } = task(project, ['new', 'Task 10', '--json'], { as: 'claude:coord' });
  assert.deepEqual(related(id), []);
});

test('without the flag the output has no related key, and the text form lists one line per related task with it', () => {
  assert.ok(!('related' in task(project, ['show', 'DH-1', '--json'])));
  assert.doesNotMatch(task(project, ['show', 'DH-1']), /^related /m);
  const lines = task(project, ['show', 'DH-1', '--related']).split('\n').filter((l) => l.startsWith('related '));
  assert.deepEqual(lines, [
    'related DH-2 REFINING: Task 2 [named]',
    'related DH-3 REFINING: Task 3 [named, dependency]',
    'related DH-4 REFINING: Task 4 [paths: blocking src/app/core.js]',
    'related DH-5 IMPLEMENTING (claimed by codex:w1): Task 5 [paths: shared docs/guide.md]',
    'related DH-9 REFINING: Task 9 [named]',
  ]);
});
