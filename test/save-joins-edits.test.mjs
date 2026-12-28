// DH-2679: hb task save joins an edit with what somebody else wrote on the same card meanwhile, part by part, and
// refuses only a part that both sides changed.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { joinEdit, sectionInner, setSection } from '../components/backlog/lib/merge-card.mjs';
import { parseTask, setField } from '../components/backlog/lib/format.mjs';
import { setMetaField } from '../components/backlog/task.mjs';
import { clone, fixtures, git, ledgerTip, run, snapshot, task, taskPath } from './backlog-helpers.mjs';

const ME = 'claude:coord';
const read = (project, id = 'DH-1') => fs.readFileSync(taskPath(project, id), 'utf8');
const edit = (project, change, id = 'DH-1') => fs.writeFileSync(taskPath(project, id), change(read(project, id)));
const save = (project, id = 'DH-1', as = ME) => task(project, ['save', id], { as });
const card = (project) => task(project, ['show', 'DH-1', '--json'], {});
const checkout = (project) => git(path.join(project, 'backlog'), 'status', '--porcelain');

// Two people's folders at the same state: DH-1 asks two questions and has one note.
const twoFolders = () => {
  const p = snapshot('save joins edits', () => {
    const made = fixtures.tasks(2);
    edit(made.project, (t) => setSection(setSection(t, 'questions', '\n- [ ] Which colour?\n- [ ] Which size?\n'), 'notes', '\n- First note.\n'));
    save(made.project);
    return made;
  });
  const other = clone(p.root, p.remote, 'other');
  task(other, ['init'], { as: 'claude:other' });
  return { ...p, other };
};
// What the other person saves first.
const theirs = (other, change) => { edit(other, change); save(other, 'DH-1', 'claude:other'); };

test('a save joins an edit with a note and an answer from the ledger, and says so', () => {
  const { project, remote, other } = twoFolders();
  theirs(other, (t) => t.replace('- [ ] Which colour?', '- [x] Which colour? Blue.').replace('- First note.\n', '- First note.\n- Their note.\n'));
  edit(project, (t) => t.replace('Do DH-1.', 'Do DH-1 with care.').replace('- First note.\n', '- First note.\n- My note.\n'));
  const dry = run(project, ['save', 'DH-1', '--dry-run'], { as: ME });
  assert.equal(dry.status, 0, dry.stderr);
  assert.match(dry.stderr, /DH-1: taken over from the ledger: Open Questions, Implementation Notes/);
  const res = run(project, ['save', 'DH-1'], { as: ME });
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stderr, /DH-1: taken over from the ledger: Open Questions, Implementation Notes\n/);
  const { sections } = card(project);
  assert.equal(sections.description, 'Do DH-1 with care.');
  assert.equal(sections.questions, '- [x] Which colour? Blue.\n- [ ] Which size?');
  assert.equal(sections.notes, '- First note.\n- Their note.\n- My note.');
  assert.equal(checkout(project), '');
  assert.equal(git(path.join(project, 'backlog'), 'rev-parse', 'HEAD'), ledgerTip(remote));
});

test('a save refuses when both sides changed the same section or question, and names it', () => {
  for (const [part, line, mine, other] of [
    ['Description', 'Do DH-1.', 'Do DH-1 my way.', 'Do DH-1 their way.'],
    ['Open Questions', '- [ ] Which colour?', '- [x] Which colour? Red.', '- [x] Which colour? Blue.'],
  ]) {
    const p = twoFolders();
    theirs(p.other, (t) => t.replace(line, other));
    edit(p.project, (t) => t.replace(line, mine));
    const [bytes, tip] = [read(p.project), ledgerTip(p.remote)];
    const res = run(p.project, ['save', 'DH-1'], { as: ME });
    assert.equal(res.status, 1, res.stdout);
    assert.match(res.stderr, new RegExp(`DH-1 changed on the ledger since your checkout, and both sides changed ${part}; to update: copy your edit`));
    assert.equal(read(p.project), bytes);
    assert.equal(ledgerTip(p.remote), tip);
  }
});

test('a second save of a joined card repeats nothing while backlog/ stays behind', () => {
  const { project, other } = twoFolders();
  edit(other, (t) => t.replace('Do DH-2.', 'Do DH-2 their way.'), 'DH-2');
  save(other, 'DH-2', 'claude:other');
  theirs(other, (t) => t.replace('- First note.\n', '- First note.\n- Their note.\n'));
  edit(project, (t) => t.replace('Do DH-2.', 'Do DH-2 my way.'), 'DH-2');
  edit(project, (t) => t.replace('- First note.\n', '- First note.\n- My note.\n'));
  save(project);
  assert.equal(save(project), 'DH-1 unchanged\n');
  edit(project, (t) => t.replace('- My note.\n', '- My note.\n- My second note.\n'));
  save(project);
  assert.equal(card(project).sections.notes, '- First note.\n- Their note.\n- My note.\n- My second note.');
});

test('saving two joinable edits one after the other brings backlog/ to the ledger tip', () => {
  const { project, remote, other } = twoFolders();
  edit(other, (t) => t.replace('Do DH-2.', 'Do DH-2 their way.'), 'DH-2');
  save(other, 'DH-2', 'claude:other');
  theirs(other, (t) => setMetaField(t.replace('- [ ] Which colour?', '- [x] Which colour? Blue.'), 'paths', ['docs/*.md']));
  edit(project, (t) => t.replace('- [ ] Which size?', '- [x] Which size? Large.'));
  edit(project, (t) => setSection(t, 'notes', '\n- My note.\n'), 'DH-2');
  const typed = read(project, 'DH-2');
  const first = run(project, ['save', 'DH-1'], { as: ME });
  assert.match(first.stderr, /To update: hb task save DH-2 --as /);
  assert.match(first.stderr, /docs\/\*\.md would reserve docs\./);
  assert.equal(read(project, 'DH-2'), typed);
  const second = run(project, ['save', 'DH-2'], { as: ME });
  assert.equal(second.status, 0, second.stderr);
  assert.doesNotMatch(second.stderr, /stays at/);
  assert.equal(checkout(project), '');
  assert.equal(git(path.join(project, 'backlog'), 'rev-parse', 'HEAD'), ledgerTip(remote));
  assert.equal(card(project).sections.questions, '- [x] Which colour? Blue.\n- [x] Which size? Large.');
  const two = parseTask(read(project, 'DH-2')).sections;
  assert.deepEqual([two.description, two.notes], ['Do DH-2 their way.', '- My note.']);
});

// The join itself, on texts: what each side changed in the card `seen`.
const seen = setSection(setSection(setSection("---\nid: DH-1\ntitle: 'A card'\nstatus: IDEA\npriority: low\npaths: []\n---\n\nOutside.\n",
  'scope', '\n- One.\n'), 'acceptance', '\n- [ ] #1 Works\nA loose line.\n'), 'questions', '\n- [ ] Which colour?\n- [x] Which size? Large.\n');

test('a field only one side changed takes that side, the status is always the ledger\'s, and a field both changed clashes', () => {
  const ledger = setField(setField(seen, 'status', 'READY'), 'priority', 'high');
  const mine = setField(seen, 'title', 'My card').replace('Outside.', 'Outside, mine.');
  const joined = joinEdit(seen, ledger, mine);
  const { meta } = parseTask(joined.text);
  assert.deepEqual([meta.title, meta.status, meta.priority], ['My card', 'READY', 'high']);
  assert.match(joined.text, /\nOutside, mine\.\n/);
  assert.deepEqual([joined.taken, joined.clashes], [['priority'], []]);
  assert.deepEqual(joinEdit(seen, ledger, setField(seen, 'priority', 'medium')).clashes, ['priority']);
  assert.deepEqual(joinEdit(seen, ledger, seen), { text: ledger, taken: [], clashes: [] });
});

test('a section only the ledger changed comes over whole, one it added too, and one whose markers the edit broke clashes', () => {
  const ledger = setSection(setSection(seen, 'acceptance', '\n- [x] #1 Works\nAnother loose line.\n'), 'plan', '\n1. Build.\n');
  const joined = joinEdit(seen, ledger, seen.replace('- One.', '- Two.'));
  assert.deepEqual([joined.taken, joined.clashes], [['Acceptance Criteria', 'Implementation Plan'], []]);
  for (const part of ['- Two.', '- [x] #1 Works\nAnother loose line.', '1. Build.']) assert.ok(joined.text.includes(part), part);
  assert.deepEqual(joinEdit(seen, ledger, seen.replace('<!-- AC:END -->', '')).clashes, ['Acceptance Criteria']);
});

test('an answer takes the place of its question on either side, and a question asked again stays', () => {
  const asked = seen.replace('- [x] Which size? Large.\n', (l) => `${l}- [ ] Which font?\n`);
  const answered = asked.replace('- [ ] Which font?', '- [x] Which font? Serif.');
  for (const [ledger, mine] of [[asked, answered], [answered, asked]]) {
    assert.equal(parseTask(joinEdit(seen, ledger, mine).text).sections.questions, '- [ ] Which colour?\n- [x] Which size? Large.\n- [x] Which font? Serif.');
  }
  const again = seen.replace('- [x] Which size? Large.\n', (l) => `${l}- [ ] Which size?\n`);
  const blue = seen.replace('- [ ] Which colour?', '- [x] Which colour? Blue.');
  assert.equal(parseTask(joinEdit(seen, blue, again).text).sections.questions, '- [x] Which colour? Blue.\n- [x] Which size? Large.\n- [ ] Which size?');
  // The same answer on both sides is one answer.
  assert.deepEqual(joinEdit(seen, blue, blue.replace('- One.', '- Two.')).clashes, []);
});

test('an edit the ledger holds already joins to the ledger\'s card, wherever its lines stand there', () => {
  const two = setSection(setSection(seen, 'questions', '\n- [ ] Q one?\n- [ ] Q two?\n'), 'notes', '\n- First.\n- Second.\n');
  const swap = (from, to) => (t) => t.replace(from, () => to);
  for (const [name, theirChange, myChange, part, want] of [
    ['answers', swap('- [ ] Q one?', '- [x] Q one? Theirs.'), swap('- [ ] Q two?', '- [x] Q two? Mine.'), 'questions', '- [x] Q one? Theirs.\n- [x] Q two? Mine.'],
    ['a detail', swap('- First.', '- First, theirs.'), swap('- First.\n', '- First.\n  Mine.\n'), 'notes', '- First, theirs.\n  Mine.\n- Second.'],
    ['a moved note', swap('- Second.\n', '- Second.\n- Third.\n'), swap('- First.\n- Second.\n', '- Second.\n- First.\n'), 'notes', '- Second.\n- First.\n- Third.'],
    ['plain lines', swap('- Second.\n', '- Second.\nTheirs.\n'), swap('- Second.\n', '- Second.\nMine.\n'), 'notes', '- First.\n- Second.\nTheirs.\nMine.'],
    // Text hb writes itself is the ledger's.
    ['a tick', swap('- First.', '- First, theirs.'), swap('- [ ] #1 Works', '- [x] #1 Works'), 'acceptance', '- [ ] #1 Works\nA loose line.'],
  ]) {
    const [ledger, mine] = [theirChange(two), myChange(two)];
    const once = joinEdit(two, ledger, mine);
    assert.deepEqual(once.clashes, [], name);
    assert.equal(sectionInner(once.text, part).trim(), want, name);
    const again = joinEdit(two, once.text, mine);
    assert.deepEqual([again.text, again.clashes], [once.text, []], `${name}, saved again`);
  }
});

test('notes that share a line, a fence or a table row with the other side stay whole', () => {
  const noted = setSection(seen, 'notes', '\n- First.\n- Second.\n');
  for (const [theirNote, myNote] of [
    ['Their log:\n```\nfoo\n```', 'My log:\n```\nbar\n```'],
    ['| a | b |\n|---|---|\n| 1 | 2 |', '| c | d |\n|---|---|\n| 3 | 4 |'],
  ]) {
    const [ledger, mine] = [theirNote, myNote].map((note) => setSection(noted, 'notes', `\n- First.\n- Second.\n\n${note}\n`));
    const { text, clashes } = joinEdit(noted, ledger, mine);
    assert.deepEqual(clashes, []);
    assert.ok(text.includes(theirNote) && text.includes(myNote), text);
    assert.equal(joinEdit(noted, text, mine).text, text);
  }
  // The same detail under two different notes is two details.
  const [ledger, mine] = ['- First.\n', '- Second.\n'].map((line) => noted.replace(line, `${line}  Agreed.\n`));
  assert.ok(joinEdit(noted, ledger, mine).text.includes('- First.\n  Agreed.\n- Second.\n  Agreed.\n'));
});
