// DH-2678 (issue 358): answers, notes and saved fields that reach a card while a groom of it runs are still there after
// the groom's result is recorded, beside the refined text, and an answered question never comes back as an open one.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { parseTask, renderTask, taskVersion } from '../components/backlog/lib/format.mjs';
import { fixtures, ledgerTip, task, taskPath, tmp, writeJsonFile } from './backlog-helpers.mjs';

const RUN = '7c1e0f52-1111-4222-8333-444455556666';
const COORD = { as: 'claude:coord' };
const QUESTION = 'material: owner: CSV or PDF?';
const NEW_QUESTION = 'material: owner: which locale?';

const shown = (p) => task(p.project, ['show', 'DH-1', '--json']);
// Edits the card by hand and saves it, as a person in the backlog checkout does.
function edit(p, change) {
  const file = taskPath(p.project, 'DH-1');
  const t = parseTask(fs.readFileSync(file, 'utf8'));
  change(t);
  fs.writeFileSync(file, renderTask(t.meta, t.sections));
  task(p.project, ['save', 'DH-1', '--json'], COORD);
}
const count = (text, part) => text.split(part).length - 1;
const lines = (p, section) => shown(p).sections[section].split('\n').filter(Boolean);

// A task with one open question and three notes, as a groom loads it.
function loaded() {
  const p = fixtures.tasks(1);
  edit(p, (t) => {
    t.meta.priority = 'low';
    t.sections.questions = `- [ ] ${QUESTION}`;
    t.sections.notes = '- The first note.\n- The second note.\n- The third note.';
  });
  return { p, card: shown(p) };
}
// What the drafter makes of the loaded card: a new criterion, a new question and a new note.
function refined(card, change = () => {}) {
  const t = parseTask(card.raw);
  t.sections.acceptance.push({ checked: false, text: 'The drafter\'s criterion.' });
  t.sections.questions += `\n- [ ] ${NEW_QUESTION}`;
  t.sections.notes += '\n- The drafter\'s note.';
  change(t);
  return renderTask(t.meta, t.sections);
}
const batchOf = (card, content, { limit = false, older = false } = {}) => ({
  message: 'Record hornbook-groom run', snapshots: [],
  receipts: [{ type: 'draft', task: 'DH-1', run: RUN, node: 'draft-r1', role: 'drafter', taskVersion: taskVersion(parseTask(content)), actor: { kind: 'agent', id: `archon:${RUN}:draft-r1`, host: 'archon', model: 'unknown', session: RUN } }],
  proposal: { task: 'DH-1', expectVersion: card.version, content, run: RUN, ...(!older && { loaded: card.raw }) },
  ...(limit && { note: { run: RUN, text: `${RUN}: the task is unsettled` } }),
});
const record = (p, batch) => task(p.project, ['record-batch', '--file', writeJsonFile(tmp(), 'batch.json', batch), '--json'], COORD);
const byCommand = (p, n = 1) => task(p.project, ['answer', 'DH-1', '--question', String(n), '--decision', 'CSV'], COORD);
const byHand = (p, question = QUESTION) => edit(p, (t) => { t.sections.questions = t.sections.questions.replace(`- [ ] ${question}`, `- [x] ${question} CSV, says the owner`); });

test('a settled groom keeps an answer, a note, a goal fit and a priority given while it ran', () => {
  const { p, card } = loaded();
  const content = refined(card, (t) => { t.meta.priority = 'medium'; t.meta.title = 'A clearer title'; });
  byCommand(p);
  task(p.project, ['lesson', 'The export runs at night.', '--task', 'DH-1'], COORD);
  task(p.project, ['goal-fit', 'DH-1', 'yes', 'G2: it keeps answers'], COORD);
  edit(p, (t) => { t.meta.priority = 'high'; });
  const batch = batchOf(card, content);
  record(p, batch);

  const now = shown(p);
  assert.match(now.sections.questions, /\[x\] material: owner: CSV or PDF\?/);
  assert.equal(count(now.sections.questions, QUESTION), 1, 'the answered question stands there once');
  assert.ok(now.sections.questions.split('\n').includes(`- [ ] ${NEW_QUESTION}`));
  for (const note of ['The first note.', 'The third note.', 'The drafter\'s note.', 'The export runs at night.', 'Goal fit (coordinator): yes, G2: it keeps answers']) {
    assert.equal(count(now.sections.notes, note), 1, note);
  }
  assert.equal(now.meta.priority, 'high', 'a priority saved meanwhile wins');
  assert.equal(now.meta.title, 'A clearer title', 'a field nobody else touched is the drafter\'s');
  assert.ok(now.sections.acceptance.some((c) => c.text === 'The drafter\'s criterion.'));
  assert.equal(now.version, taskVersion(parseTask(content)));

  const tip = ledgerTip(p.remote);
  assert.equal(record(p, batch).unchanged, true);
  assert.equal(ledgerTip(p.remote), tip, 'a second recording writes nothing');
});

test('an answered question does not come back open after the round limit or a second recording', () => {
  for (const [how, answer] of [['by command', byCommand], ['by hand', byHand]]) {
    // Answered while the groom ran, which then ran out of rounds.
    const during = loaded();
    const batch = batchOf(during.card, refined(during.card), { limit: true });
    answer(during.p);
    record(during.p, batch);
    const asked = (p, question) => lines(p, 'questions').filter((l) => l.includes(question)).map((l) => l.slice(0, 5));
    assert.deepEqual(asked(during.p, QUESTION), ['- [x]'], `${how}, round limit`);
    assert.deepEqual(asked(during.p, NEW_QUESTION), ['- [ ]'], `${how}, the drafter's question is asked`);

    // The drafter's own question answered after the first recording, then the run recorded again.
    if (how === 'by command') byCommand(during.p, 2); else byHand(during.p, NEW_QUESTION);
    record(during.p, batch);
    assert.deepEqual(asked(during.p, NEW_QUESTION), ['- [x]'], `${how}, second recording`);
    assert.deepEqual(asked(during.p, QUESTION), ['- [x]'], `${how}, second recording`);
  }
});

test('a note one side reworded or removed stays so, and a note both sides reworded keeps both wordings', () => {
  const { p, card } = loaded();
  const content = refined(card, (t) => {
    t.sections.notes = t.sections.notes.replace('- The second note.', '- The second note, by the drafter.').replace('- The third note.\n', '');
  });
  edit(p, (t) => { t.sections.notes = t.sections.notes.replace('The first note.', 'The first note, by a person.').replace('The second note.', 'The second note, by a person.'); });
  record(p, batchOf(card, content));
  assert.deepEqual(lines(p, 'notes'), ['- The first note, by a person.', '- The second note, by the drafter.', '- The second note, by a person.', '- The drafter\'s note.']);
});

test('a drafter\'s question that only begins like an answered one is still asked', () => {
  const { p, card } = loaded();
  const content = refined(card, (t) => { t.sections.questions += '\n- [ ] Wait for DH-1'; });
  edit(p, (t) => { t.sections.questions += '\n- [x] Wait for DH-12? No.'; });
  for (const limit of [true, false]) {
    const copy = limit ? loaded() : { p, card };
    if (limit) edit(copy.p, (t) => { t.sections.questions += '\n- [x] Wait for DH-12? No.'; });
    record(copy.p, batchOf(copy.card, content, { limit }));
    assert.ok(lines(copy.p, 'questions').includes('- [ ] Wait for DH-1'), `limit ${limit}`);
  }
});

test('a refinement that leaves the versioned text alone still adds its question and note, once', () => {
  const { p, card } = loaded();
  const content = refined(card, (t) => { t.sections.acceptance.pop(); });
  assert.equal(taskVersion(parseTask(content)), card.version);
  byCommand(p);
  const batch = batchOf(card, content);
  record(p, batch);
  assert.deepEqual(lines(p, 'questions').map((l) => l.slice(0, 5)), ['- [x]', '- [ ]']);
  assert.ok(lines(p, 'notes').includes('- The drafter\'s note.'));
  edit(p, (t) => { t.sections.notes = t.sections.notes.replace('\n- The drafter\'s note.', ''); });
  record(p, batch);
  assert.ok(!lines(p, 'notes').includes('- The drafter\'s note.'), 'a later removal is not undone by a second recording');
});

test('a proposal without the loaded card, as an older hb writes it, is recorded as before', () => {
  const { p, card } = loaded();
  const content = refined(card);
  record(p, batchOf(card, content, { older: true }));
  assert.deepEqual(parseTask(shown(p).raw).sections, parseTask(content).sections);
});
