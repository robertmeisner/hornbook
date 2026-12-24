// DH-1690: tasks are written for people. The shipped guidance asks for a plain title, a plain opening and outcome-first
// criteria; save warns, without refusing, when a title or Description opening holds code, a file path or a function call.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseTask } from '../components/backlog/lib/format.mjs';
import { plainTextFindings } from '../components/backlog/lib/plain-text.mjs';
import { parseCommand } from '../src/packet-commands.mjs';
import { fixtures, git, run, task, taskPath } from './backlog-helpers.mjs';

const REPO = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (f) => fs.readFileSync(path.join(REPO, f), 'utf8').replace(/\s+/g, ' ');
const CO = 'claude:coord';
const GUIDES = [
  'components/delivery/skills/hb-po/SKILL.md', 'components/delivery/skills/hb-coordinator/SKILL.md',
  'components/delivery/skills/hb-delivery/backlog.md', 'components/workflows/.shared/task-fields.md',
];

test('guidance: every place a task is written or groomed states the three rules', () => {
  for (const f of GUIDES) {
    const text = read(f).toLowerCase();
    for (const rule of ['plain title', 'what a person gains', 'two to four plain sentences', 'outcome first']) assert.ok(text.includes(rule), `${f}: ${rule}`);
  }
  // The coordinator's fast-lane duty names the part below the card that holds the rules for its task card (DH-2871).
  const [card, detail = ''] = fs.readFileSync(path.join(REPO, GUIDES[1]), 'utf8').split('\n## Where the detail lives');
  assert.match(card.split('\n').find((l) => l.startsWith('- **Consider the fast lane')), /write its card \(below: Fast lane\)/);
  const steps = detail.split('\n### ').find((s) => s.startsWith('Fast lane\n')) ?? '';
  for (const rule of ['plain title', 'plain opening', 'outcome first']) assert.ok(steps.includes(rule), rule);
});

test('grill: task-fields makes a breach of the three rules a should finding, never a blocker', () => {
  const fields = fs.readFileSync(path.join(REPO, GUIDES[3]), 'utf8').split(/\r?\n\r?\n/)
    .map(p => p.replace(/\s+/g, ' ')).find(p => p.includes('a breach of the three rules for people'));
  assert.ok(fields);
  assert.ok(fields.includes('Wording, style and nice-to-haves are nits, with one exception: a breach of the three rules for people (a plain title, a plain opening and outcome first criteria)'));
  assert.ok(fields.includes('is a should finding, never a blocker.'));
});

test('backlog: the real-use check follows the three writing rules and their review guidance', () => {
  const guide = fs.readFileSync(path.join(REPO, GUIDES[2]), 'utf8');
  const [list, review, check] = guide.split(/by three rules:\s*/)[1].split(/\r?\n\r?\n/);
  assert.equal(list.match(/^- /gm)?.length, 3);
  assert.match(review, /a breach of the three rules/);
  assert.match(check, /^\*\*Try it for real/);
});

test('findings: one per place, every kind it holds, and only in the title and the opening paragraph', () => {
  const later = '\n\nTechnical detail: `src/x.mjs` and parseCommand(text) and save().';
  assert.deepEqual(plainTextFindings('Exports stay fast for every client', `A plain opening for people.${later}`), []);
  assert.deepEqual(plainTextFindings('Speed up src/export.mjs', 'Uses `src/export.mjs` now.'), [
    { where: 'title', holds: ['a file path'] },
    { where: 'Description opening', holds: ['backticked code', 'a file path'] },
  ]);
  assert.deepEqual(plainTextFindings('Call save() once', 'Read AGENTS.md first, then parseCommand(text) and fs.readFileSync(p).'), [
    { where: 'title', holds: ['a function call'] },
    { where: 'Description opening', holds: ['a file path', 'a function call'] },
  ]);
  // Ordinary prose with slashes, parentheses and dotted words is not code.
  assert.deepEqual(plainTextFindings('Task(s) and/or notes (see below)', 'Runs 24/7 on Node 24, e.g. TCP/IP. HTTP(S) stays.'), []);
});

test('save: a title with a path and an opening with code each print one note; the task is still saved', () => {
  const p = fixtures.tasks(0);
  const { id } = task(p.project, ['new', 'Plain start', '--description', 'Exports run `exportAll` for each key.\n\nDetail: src/export.mjs.', '--json'], { as: CO });
  const file = taskPath(p.project, id);
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(/^title: .*$/m, 'title: Speed up src/export.mjs'));
  const res = run(p.project, ['save', id], { as: CO });
  assert.equal(res.status, 0, res.stderr);
  assert.equal(res.stderr, [
    `note: ${id}: the title holds a file path; write it in plain words for a person and keep technical detail after the opening\n`,
    `note: ${id}: the Description opening holds backticked code; write it in plain words for a person and keep technical detail after the opening\n`,
  ].join(''));
  const saved = git(p.remote, 'show', `hb/backlog:tasks/${path.basename(file)}`);
  assert.match(saved, /^title: Speed up src\/export\.mjs$/m);
  assert.ok(saved.includes('Exports run `exportAll` for each key.'));
});

test('packet: an outcome-first criterion with its command at the end still gives the command to run', () => {
  const criterion = 'A person who saves a task with code in its title sees a note, and the task is saved. Check: the save case in `node --test test/task-writing-for-people.test.mjs` fails before the change and passes after.';
  assert.deepEqual(parseCommand(criterion).argv, ['node', '--test', 'test/task-writing-for-people.test.mjs']);
});

test('new: the real-use hint sits outside the empty acceptance checklist', () => {
  const { project } = fixtures.tasks(0);
  const { id } = task(project, ['new', 'Read a report', '--json'], { as: CO });
  const raw = fs.readFileSync(taskPath(project, id), 'utf8');
  assert.deepEqual(parseTask(raw).sections.acceptance, []);
  const hint = raw.match(/^## Acceptance Criteria\n\n(.+)\n\n<!-- AC:BEGIN -->/m)?.[1];
  assert.match(hint, /for real.*after-landing:/);
});

for (const file of GUIDES.slice(2)) {
  test(`real-use guidance in ${file} covers evidence, timing and review severity`, () => {
    const rule = fs.readFileSync(path.join(REPO, file), 'utf8').split('\n').find(line => line.includes('Try it for real'));
    assert.ok(rule);
    for (const phrase of ['people or other programs', 'own data', 'real program', 'what to expect',
      '$ARTIFACTS_DIR/task-record.md', 'after-landing:', 'before acceptance', 'should finding, never a blocker']) {
      assert.ok(rule.includes(phrase), phrase);
    }
  });
}
