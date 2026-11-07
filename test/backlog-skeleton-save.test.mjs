// DH-162: save names each section whose marker lines are missing under its heading, and keeps what it saved before.
// Its own file, so the slow save cases run beside the form cases in the skeleton file. Fixtures are built once per name.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { parseTask, taskVersion } from '../components/backlog/lib/format.mjs';
import { fixtures, ledgerTip, run, task, taskPath } from './backlog-helpers.mjs';

const CO = 'claude:coord';
const begin = (m) => `<!-- ${m}:BEGIN -->`;
const end = (m) => `<!-- ${m}:END -->`;
const note = (title, lacks) => `note: section ${title} lacks ${lacks.join(' and ')} under its heading, so its text may not be read
`;
const newTask = (p, title, extra = []) => task(p.project, ['new', title, ...extra, '--json'], { as: CO }).id;
const file = (p, id) => fs.readFileSync(taskPath(p.project, id), 'utf8');
const write = (p, id, text) => fs.writeFileSync(taskPath(p.project, id), text);
// The text with the marker's BEGIN line removed, or its END line.
const without = (text, line) => text.replace(`${line}
`, '');

describe('save names a section whose marker lines are missing', () => {
  test('a draft with markers removed is saved as written, with one note per section in form order', () => {
    const p = fixtures.tasks(0);
    const id = newTask(p, 'Draft');
    const edited = without(without(file(p, id), begin('SECTION:HB_SCOPE')), begin('SECTION:HB_EXCLUDED'))
      .replace(`${end('SECTION:HB_EXCLUDED')}\n`, '');
    write(p, id, edited);
    const res = run(p.project, ['save', id], { as: CO });
    assert.equal(res.status, 0, res.stderr);
    assert.equal(res.stderr, note('Scope', [begin('SECTION:HB_SCOPE')]) + note('Excluded', [begin('SECTION:HB_EXCLUDED'), end('SECTION:HB_EXCLUDED')]));
    assert.equal(file(p, id), edited);
  });

  test('--dry-run prints the note and writes nothing', () => {
    const p = fixtures.tasks(0);
    const id = newTask(p, 'Dry');
    const before = ledgerTip(p.remote);
    const edited = without(file(p, id), begin('SECTION:HB_SCOPE'));
    write(p, id, edited);
    const res = run(p.project, ['save', id, '--dry-run'], { as: CO });
    assert.equal(res.status, 0, res.stderr);
    assert.equal(res.stderr, note('Scope', [begin('SECTION:HB_SCOPE')]));
    assert.equal(ledgerTip(p.remote), before);
  });

  // A text change makes a new task version, which moves a READY task back under the guard's "new task version" reason
  // (state.mjs reopenReason). A move with no new version is refused, as the next test with a material question shows.
  test('a READY task that lost a marker line is saved as before: the note comes first, then the existing new-version note', () => {
    const p = fixtures.ready();
    write(p, 'DH-1', without(file(p, 'DH-1'), begin('SECTION:HB_SCOPE')));
    const res = run(p.project, ['save', 'DH-1'], { as: CO });
    assert.equal(res.status, 0, res.stderr);
    assert.equal(res.stderr, `${note('Scope', [begin('SECTION:HB_SCOPE')])}note: DH-1 moved from READY to REFINING (new task version)\n`);
    assert.equal(task(p.project, ['status', 'DH-1', '--json']).stage, 'REFINING');
  });

  test('an edit the stage guard refuses gets its note first, and nothing is written', () => {
    const p = fixtures.ready();
    const before = ledgerTip(p.remote);
    // A material question adds no task version, so the guard refuses the move back to REFINING; the note on a
    // non-normative section comes before the refusal.
    write(p, 'DH-1', `${file(p, 'DH-1').replace(/\n*$/, '\n')}\n${[
      '## Open Questions', '', begin('SECTION:HB_QUESTIONS'), '- [ ] material: is this right?', end('SECTION:HB_QUESTIONS'), '',
      '## Implementation Notes', '', end('SECTION:NOTES'), '',
    ].join('\n')}`);
    const res = run(p.project, ['save', 'DH-1'], { as: CO });
    assert.equal(res.status, 1);
    assert.equal(res.stdout, '');
    assert.equal(res.stderr, `${note('Implementation Notes', [begin('SECTION:NOTES')])}task: refused: this write would move DH-1 from READY to REFINING; reopen it with reject or scope-change, or change the task\n`);
    assert.equal(ledgerTip(p.remote), before);
  });

  test('a line typed under the hint with BEGIN missing is named; adding BEGIN reads the text back once', () => {
    const p = fixtures.tasks(0);
    const id = newTask(p, 'Typed under hint');
    const S = 'SECTION:HB_SCOPE';
    write(p, id, without(file(p, id), begin(S)).replace(`${end(S)}`, `Typed scope.\n${end(S)}`));
    const first = run(p.project, ['save', id], { as: CO });
    assert.equal(first.status, 0, first.stderr);
    assert.equal(first.stderr, note('Scope', [begin(S)]));
    assert.equal(parseTask(file(p, id)).sections.scope, '');
    write(p, id, file(p, id).replace(`Typed scope.\n${end(S)}`, `${begin(S)}\nTyped scope.\n${end(S)}`));
    const second = run(p.project, ['save', id], { as: CO });
    assert.equal(second.status, 0, second.stderr);
    assert.equal(second.stderr, '');
    assert.equal(parseTask(file(p, id)).sections.scope, 'Typed scope.');
    assert.equal(file(p, id).split(begin(S)).length - 1, 1, 'one BEGIN line');
  });

  test('a complete file gets no note, and save --json prints the object it printed before, with its values', () => {
    const p = fixtures.tasks(1);
    const same = run(p.project, ['save', 'DH-1', '--json'], { as: CO });
    assert.equal(same.status, 0, same.stderr);
    assert.equal(same.stderr, '');
    assert.equal(same.stdout, `${JSON.stringify({ id: 'DH-1', version: null, ledger: ledgerTip(p.remote), unchanged: true }, null, 2)}\n`);
    write(p, 'DH-1', file(p, 'DH-1').replace('The change.', 'The wider change.'));
    const changed = run(p.project, ['save', 'DH-1', '--json'], { as: CO });
    assert.equal(changed.status, 0, changed.stderr);
    assert.equal(changed.stderr, '');
    assert.equal(changed.stdout, `${JSON.stringify({ id: 'DH-1', version: taskVersion(parseTask(file(p, 'DH-1'))), ledger: ledgerTip(p.remote), unchanged: false }, null, 2)}\n`);
  });

  // A `## ` line inside a complete section's text is text: the markers are all there, so the file gets no note.
  test('a heading inside a complete section text gets no note, and reads back with its text', () => {
    const p = fixtures.tasks(1);
    write(p, 'DH-1', file(p, 'DH-1').replace(`${begin('SECTION:DESCRIPTION')}\n`, `${begin('SECTION:DESCRIPTION')}\n## Scope\n\nA heading inside the description.\n`));
    const res = run(p.project, ['save', 'DH-1', '--json'], { as: CO });
    assert.equal(res.status, 0, res.stderr);
    assert.equal(res.stderr, '');
    assert.match(parseTask(file(p, 'DH-1')).sections.description, /^## Scope$/m);
  });
});
