// DH-2914: a coordinator's note can be marked as read, the notes before it can be listed, and a note can go for good.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { noteLines, saveNote } from '../src/coordinator-note.mjs';
import { readsOnly } from '../src/session.mjs';
import { as, chatEnv, COORD, direct, noteFile, ok, OTHER, put, releasedProject, repo, tmp } from './coordinator-note-helpers.mjs';

const time = (minute) => new Date(Date.UTC(2026, 11, 24, 10, minute)).toISOString();
const save = (project, text, minute, actor = COORD) => saveNote(project, text, { ...as(actor), now: () => new Date(time(minute)) });
const historyFile = (project) => path.join(path.dirname(noteFile(project)), 'coordinator-note-history.json');

// A real project: its ledger answers who is a coordinator. Built once, by the first case that needs it.
let released;
const project = () => released ??= releasedProject();

async function note(dir, args, opts = {}, env = {}) {
  const r = await direct(dir, 'note', args, opts, env);
  assert.equal(r.status, 0, `${args.join(' ')}: ${r.stderr}`);
  return r.stdout;
}
const refused = async (dir, args, opts, reason, env) => {
  const r = await direct(dir, 'note', args, opts, env);
  assert.equal(r.status, 1, `${args.join(' ')}: ${r.stdout}`);
  assert.match(r.stderr, reason);
};
// The files of hb's folder in the Git common directory that hold `text`.
const holding = (dir, text) => fs.readdirSync(path.dirname(noteFile(dir)), { withFileTypes: true, recursive: true })
  .filter((f) => f.isFile() && fs.readFileSync(path.join(f.parentPath, f.name)).includes(text)).map((f) => f.name);

test('read: hb start and hb brief name who read the note and when instead of its text, until a new note comes', async () => {
  const dir = project(), env = chatEnv();
  const screens = async () => [await ok(dir, env, 'start', '--as', COORD, '--no-fetch'), (await direct(dir, 'brief', [], { 'no-fetch': true })).stdout];
  save(dir, 'Goal: alpha.', 1);
  assert.match(await note(dir, ['read'], { as: COORD }), /marked as read/);
  const { read } = JSON.parse(fs.readFileSync(noteFile(dir), 'utf8'));
  assert.equal(read.actor, COORD);
  assert.deepEqual(noteLines(dir), [`coordinator note saved by ${COORD} at ${time(1)} was read by ${COORD} at ${read.at}; hb note list shows it again`]);
  for (const out of await screens()) {
    assert.ok(out.split('\n').includes(noteLines(dir)[0]), out);
    assert.doesNotMatch(out, /Goal: alpha/);
  }

  assert.match(await note(dir, ['read'], { as: COORD }), /already read/);
  assert.deepEqual(JSON.parse(fs.readFileSync(noteFile(dir), 'utf8')).read, read, 'the first mark stays');

  save(dir, 'Goal: beta.', 2);
  for (const out of await screens()) {
    assert.match(out, /Goal: beta\./);
    assert.doesNotMatch(out, /was read by|Goal: alpha/);
  }
});

test('list: three saves, one of them read, are three entries, newest first, with author, time and reader', async () => {
  const dir = project();
  await note(dir, ['clear'], { as: COORD, all: true });
  assert.match(await note(dir, ['list']), /^there is no coordinator note$/);
  assert.match(await note(dir, ['read'], { as: COORD }), /^there is no coordinator note to mark/);
  save(dir, 'Goal: one.', 1);
  save(dir, 'Goal: two.', 2, OTHER);
  await note(dir, ['read'], { as: COORD });
  const { read } = JSON.parse(fs.readFileSync(noteFile(dir), 'utf8'));
  save(dir, 'Goal: three.', 3);
  assert.deepEqual((await note(dir, ['list'], {}, { HB_READONLY: 'elsewhere' })).split('\n').slice(1), [
    `- present note, saved by ${COORD} at ${time(3)}:`, '  Goal: three.',
    `- earlier note, saved by ${OTHER} at ${time(2)}, read by ${COORD} at ${read.at}:`, '  Goal: two.',
    `- earlier note, saved by ${COORD} at ${time(1)}:`, '  Goal: one.',
  ]);
  assert.equal(readsOnly('note', ['list']), true, 'a chat may list before its hb start');
  for (const sub of ['save', 'read', 'clear']) assert.equal(readsOnly('note', [sub]), false, sub);
});

test('limit: 20 notes of the largest size are kept, and the 21st save drops the oldest', async () => {
  const dir = repo();
  const texts = Array.from({ length: 21 }, (_, i) => `${String.fromCharCode(65 + i)}${'\u{1F600}'.repeat(599)}`);
  const listed = async () => (await note(dir, ['list'])).split('\n').filter((l) => l.startsWith('  ')).map((l) => l.trim());
  texts.slice(0, 20).forEach((text, i) => save(dir, text, i));
  assert.deepEqual(await listed(), texts.slice(0, 20).reverse());
  save(dir, texts[20], 20);
  assert.deepEqual(await listed(), texts.slice(1).reverse());
  if (process.platform !== 'win32') assert.equal(fs.statSync(historyFile(dir)).mode & 0o777, 0o600);
});

test('damaged history: one line names it, none of it is printed, and hb start and the next save go on', async (t) => {
  const dir = project(), env = chatEnv();
  const good = { text: 'SECRETMARK', actor: COORD, at: time(1) };
  save(dir, 'Goal: present.', 5);
  const listed = async () => (await note(dir, ['list'])).split('\n').slice(1);
  const damage = (content) => fs.writeFileSync(historyFile(dir), content);
  damage(JSON.stringify([good]));
  assert.ok((await listed()).includes('  SECRETMARK'), 'the undamaged form is shown');
  let fixed;
  for (const [what, content] of Object.entries({
    'cut off': '[{"text":"SECRETMARK"', empty: '', null: 'null', 'no list': JSON.stringify(good), oversized: JSON.stringify([{ ...good, pad: 'x'.repeat(200 * 1024) }]),
    'an escape in a text': JSON.stringify([good, { ...good, text: 'SECRETMARK\u001b[2J' }]), 'an escape in a reader': JSON.stringify([{ ...good, read: { actor: 'claude:SECRETMARK\u001b[2J', at: time(2) } }]),
    'a reader without a time': JSON.stringify([{ ...good, read: { actor: COORD } }]),
  })) {
    damage(content);
    const lines = await listed();
    assert.deepEqual(lines.slice(0, 2), [`- present note, saved by ${COORD} at ${time(5)}:`, '  Goal: present.'], what);
    assert.equal(lines.length, 3, what);
    assert.match(lines[2], /^earlier coordinator notes: .*cannot be used.*hb note clear --all/, what);
    assert.equal(lines[2], fixed ??= lines[2], what);
  }
  const start = await ok(dir, env, 'start', '--no-fetch');
  assert.match(start, /Goal: present\./);
  assert.doesNotMatch(start, /SECRETMARK/);

  // The present note's text could be in there too, and hb cannot tell.
  const cleared = await note(dir, ['clear'], { as: COORD });
  assert.match(cleared, /coordinator note cleared.*cannot be read.*hb note clear --all/);
  save(dir, 'Goal: before.', 6);
  damage('[{"text":"SECRETMARK"');
  const saved = await note(dir, ['save', 'Goal: after.'], { as: COORD });
  assert.match(saved, /earlier notes could not be used/);
  assert.doesNotMatch(saved, /SECRETMARK/);
  assert.deepEqual((await listed()).filter((l) => l.startsWith('  ')), ['  Goal: after.', '  Goal: before.'], 'the history starts again');

  if (process.platform === 'win32') return t.diagnostic('links are checked on other systems');
  const target = path.join(tmp('target'), 'mine.json');
  fs.writeFileSync(target, JSON.stringify([good]));
  fs.rmSync(historyFile(dir));
  fs.symlinkSync(target, historyFile(dir));
  assert.equal((await listed()).at(-1), fixed, 'a link is not followed');
  save(dir, 'Goal: last.', 7);
  assert.equal(fs.lstatSync(historyFile(dir)).isFile(), true);
  assert.equal(fs.readFileSync(target, 'utf8'), JSON.stringify([good]));
});

test('clear: the present note is gone from every file, --all takes the history too', async () => {
  const dir = project();
  await note(dir, ['clear'], { as: COORD, all: true });
  save(dir, 'Goal: keep this.', 1);
  save(dir, 'WRONGTEXT', 2);
  save(dir, 'WRONGTEXT', 3);
  save(dir, 'Goal: between.', 4);
  save(dir, 'WRONGTEXT', 5);
  assert.deepEqual(holding(dir, 'WRONGTEXT').sort(), ['coordinator-note-history.json', 'coordinator-note.json']);
  assert.match(await note(dir, ['clear'], { as: COORD }), /^coordinator note cleared$/);
  assert.equal(fs.existsSync(noteFile(dir)), false);
  assert.deepEqual(holding(dir, 'WRONGTEXT'), []);
  assert.deepEqual((await note(dir, ['list'])).split('\n').filter((l) => l.startsWith('  ')), ['  Goal: between.', '  Goal: keep this.']);

  save(dir, 'Goal: newest.', 6);
  assert.match(await note(dir, ['clear'], { as: COORD, all: true }), /history/);
  assert.deepEqual(['Goal: newest.', 'Goal: between.', 'Goal: keep this.'].flatMap((text) => holding(dir, text)), []);
  assert.equal(fs.existsSync(historyFile(dir)), false);
  assert.match(await note(dir, ['clear'], { as: COORD, all: true }), /^there is no coordinator note to clear$/);
});

test('refusals: only a coordinator marks a note or removes the history, and never from a workflow step', async () => {
  const dir = project();
  save(dir, 'Goal: earlier.', 1);
  save(dir, 'Goal: by its author.', 2, OTHER);
  const files = () => [noteFile(dir), historyFile(dir)].map((f) => fs.readFileSync(f, 'utf8'));
  const before = files();
  await refused(dir, ['read'], { as: OTHER }, /claude:other is not a coordinator/);
  await refused(dir, ['read'], {}, /name the actor with --as/);
  await refused(dir, ['read'], { as: COORD }, /HB_READONLY is set/, { HB_READONLY: 'elsewhere' });
  await refused(dir, ['clear'], { as: OTHER, all: true }, /claude:other is not a coordinator/);
  await refused(dir, ['clear'], { as: COORD, all: true }, /HB_READONLY is set/, { HB_READONLY: 'elsewhere' });
  // With an id it is about a note of another project (DH-3175).
  await refused(dir, ['read', 'x'], { as: COORD }, /no note with that id/);
  for (const [args, opts] of [[['list', 'x'], {}], [['read'], { all: true }], [['list'], { all: true }], [['save', 'x'], { all: true }]]) {
    await refused(dir, args, { as: COORD, ...opts }, /usage: hb note/);
  }
  assert.deepEqual(files(), before);
  put(dir, '{"text":"SECRETMARK"');
  await refused(dir, ['read'], { as: COORD }, /cannot be used/);
  assert.doesNotMatch((await direct(dir, 'note', ['read'], { as: COORD })).stderr, /SECRETMARK/);
});
