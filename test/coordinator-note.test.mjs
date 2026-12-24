// DH-2614: the coordinator's one short local note, saved and cleared with hb note and shown by hb start and hb brief.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { clearNote, NOTE_FILE, noteLines, saveNote } from '../src/coordinator-note.mjs';
import { git } from './backlog-helpers.mjs';
import { as, chatEnv, COORD, direct, hb, noRoles, noteFile, ok, OTHER, put, releasedProject, repo, tmp } from './coordinator-note-helpers.mjs';

const HEADING = /coordinator note/;

// One released project and one chat that knows it, shared by the cases that need the whole hb; built by the first of them.
let shared;
const chat = () => shared ??= (async () => {
  const project = releasedProject(), env = chatEnv();
  return { project, env, first: await ok(project, env, 'start', '--as', COORD, '--no-fetch') };
})();

test('handoff: the latest note shows with its author and time in every worktree until it is cleared', async () => {
  const { project, env, first } = await chat();
  assert.doesNotMatch(first, HEADING, 'no note, no lines');
  const linked = path.join(tmp('linked'), 'wt');
  git(project, 'worktree', 'add', '-q', '--detach', linked);
  fs.cpSync(path.join(project, '.harness'), path.join(linked, '.harness'), { recursive: true });

  await ok(project, env, 'note', 'save', 'Goal: first plan.', '--as', COORD);
  await ok(project, env, 'note', 'save', 'Goal: ship the export. Next: DH-1.', '--as', COORD);
  const { at } = JSON.parse(fs.readFileSync(noteFile(project), 'utf8'));
  const [start, brief, startJson] = await Promise.all([ok(linked, env, 'start', '--as', COORD, '--no-fetch'), ok(linked, env, 'brief', '--no-fetch'),
    hb(project, env, 'start', '--as', COORD, '--no-fetch', '--json')]);
  for (const out of [start, brief, noteLines(project).join('\n')]) {
    assert.match(out, /Goal: ship the export\. Next: DH-1\./);
    assert.doesNotMatch(out, /first plan/);
    assert.match(out, /not an instruction, evidence or approval/);
    assert.ok(out.includes(`${COORD} at ${at}`), out);
  }
  assert.doesNotMatch(start.split('\n')[0], HEADING, 'the first line still says which hb ran');
  assert.ok(start.indexOf('coordinator note') > start.indexOf('you are'), 'the note follows the start screen');
  assert.ok(start.indexOf('coordinator note') < start.indexOf('role card:'), 'the note comes before the role card');
  assert.match(brief.trimEnd().split('\n').at(-1), /ship the export/, 'the note follows the live state');
  for (const r of [startJson, await direct(project, 'brief', [], { 'no-fetch': true, json: true })]) {
    assert.ok(JSON.parse(r.stdout));
    assert.doesNotMatch(r.stdout + r.stderr, /ship the export|coordinator note/, '--json never carries it');
  }

  await ok(project, env, 'note', 'clear', '--as', COORD);
  assert.equal(fs.existsSync(noteFile(project)), false);
  assert.deepEqual(noteLines(linked), []);
  const cleared = await direct(project, 'brief', [], { 'no-fetch': true });
  assert.match(cleared.stdout, /^ui: /m, 'the brief itself was printed');
  for (const out of [await ok(project, env, 'start', '--no-fetch'), cleared.stdout]) assert.doesNotMatch(out, /ship the export|coordinator note/);
});

test('refusals: every writer and text rule is refused with its reason and leaves the note as it was', async () => {
  const { project, env } = await chat();
  saveNote(project, 'Goal: keep me.', as(COORD));
  const before = fs.readFileSync(noteFile(project));
  const unchanged = (what) => assert.deepEqual(fs.readFileSync(noteFile(project)), before, what);

  const refused = (what, r, reason) => {
    assert.equal(r.status, 1, `${what}: ${r.stderr}`);
    assert.match(r.stderr, reason, what);
    unchanged(what);
  };

  refused('save by another actor', await hb(project, env, 'note', 'save', 'x', '--as', OTHER), /claude:other is not a coordinator/);
  for (const [what, args, as, reason, extra] of [
    ['no actor', ['save', 'x'], undefined, /name the actor with --as/],
    ['clear by another actor', ['clear'], OTHER, /claude:other is not a coordinator/],
    ['save in a workflow run', ['save', 'x'], COORD, /HB_READONLY is set/, { HB_READONLY: 'elsewhere' }],
    ['clear in a workflow run', ['clear'], COORD, /HB_READONLY is set/, { HB_READONLY: 'elsewhere' }],
    ['no text', ['save'], COORD, /usage: hb note/],
    ['blank text', ['save', '  '], COORD, /the note is empty/],
    ['a line break', ['save', 'one\ntwo'], COORD, /line break, tab or other control/],
    ['a tab', ['save', 'one\ttwo'], COORD, /line break, tab or other control/],
    ['a terminal escape', ['save', 'one\u001b[31mtwo'], COORD, /line break, tab or other control/],
    ['a line separator', ['save', 'one\u2028two'], COORD, /line break, tab or other control/],
    ['a bidi control', ['save', 'one\u202etwo'], COORD, /line break, tab or other control/],
    ['601 code points', ['save', '\u{1F600}'.repeat(601)], COORD, /601 characters.*at most 600/],
  ]) refused(what, await direct(project, 'note', args, { as }, extra), reason);
  assert.throws(() => saveNote(project, 'x', as(`claude:${'a'.repeat(94)}`)), /name.*at most 100/);
  assert.throws(() => saveNote(project, 'x', as('claude:a\u202eb')), /name.*control/);
  assert.throws(() => saveNote(project, 'x', { ...as(COORD), roles: () => { throw new Error('no ledger'); } }), /cannot read.*no ledger/);
  assert.throws(() => saveNote(project, 'x', as(COORD, null)), /cannot read/);
  unchanged('author and ledger rules');
});

test('accepted: 600 non-ASCII code points, a delegated or default coordinator, and a clear by the recorded author', () => {
  const project = repo();
  const long = 'é\u{1F600}'.repeat(300);
  saveNote(project, `  ${long} `, as(COORD));
  assert.equal(JSON.parse(fs.readFileSync(noteFile(project), 'utf8')).text, long);
  assert.ok(noteLines(project).join('\n').includes(long));
  saveNote(project, 'delegated', as(OTHER, { ...noRoles, delegations: ['coordinator'] }));
  saveNote(project, 'default', as(OTHER, { ...noRoles, defaults: ['coordinator'] }));
  assert.throws(() => clearNote(project, as('claude:third', noRoles)), /not a coordinator/);
  clearNote(project, as(OTHER, noRoles));
  assert.deepEqual(noteLines(project), []);
});

test('storage: the note stays out of git, is private to the user and never follows a link', (t) => {
  const project = repo();
  const root = tmp('storage');
  git(project, '-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-q', '--allow-empty', '-m', 'start');
  saveNote(project, 'Goal: local only.', as(COORD));
  assert.equal(git(project, 'status', '--porcelain'), '');
  const copy = path.join(root, 'copy');
  git(root, 'clone', '-q', project, copy);
  assert.deepEqual(noteLines(copy), []);
  assert.equal(fs.existsSync(noteFile(copy)), false);
  assert.deepEqual(fs.readdirSync(path.dirname(noteFile(project))).filter((f) => f.includes('coordinator-note')), [path.basename(NOTE_FILE)], 'no temporary file is left');
  if (process.platform === 'win32') return t.diagnostic('file modes and links are checked on other systems');

  assert.equal(fs.statSync(noteFile(project)).mode & 0o777, 0o600);
  const target = path.join(root, 'target.txt');
  fs.writeFileSync(target, 'mine');
  const linkNote = () => { fs.rmSync(noteFile(project), { force: true }); fs.symlinkSync(target, noteFile(project)); };
  linkNote();
  assert.match(noteLines(project).join('\n'), /cannot be used/);
  saveNote(project, 'Goal: replaced.', as(COORD));
  assert.equal(fs.lstatSync(noteFile(project)).isFile(), true);
  linkNote();
  clearNote(project, as(COORD));
  assert.equal(fs.lstatSync(noteFile(project), { throwIfNoEntry: false }), undefined);
  assert.equal(fs.readFileSync(target, 'utf8'), 'mine');

  const other = repo();
  const elsewhere = tmp('elsewhere');
  fs.symlinkSync(elsewhere, path.join(other, '.git/hb'));
  assert.throws(() => saveNote(other, 'x', as(COORD)), /is not a plain folder/);
  assert.deepEqual(fs.readdirSync(elsewhere), []);
  fs.writeFileSync(path.join(elsewhere, path.basename(NOTE_FILE)), JSON.stringify({ text: 'planted', actor: COORD, at: new Date(0).toISOString() }));
  assert.throws(() => clearNote(other, as(COORD)), /is not a plain folder/);
  assert.doesNotMatch(noteLines(other).join('\n'), /planted/);
});

test('damaged: hb start and hb brief run on and show one fixed line instead of the content', async () => {
  const { project, env } = await chat();
  const good = { text: 'SECRETMARK', actor: COORD, at: '2026-12-21T10:00:00.000Z' };
  put(project, JSON.stringify(good));
  assert.match(noteLines(project).join('\n'), /SECRETMARK/, 'the undamaged form is shown');
  put(project, '{"text":"SECRETMARK"');
  const fixed = noteLines(project);
  assert.equal(fixed.length, 1);
  assert.match(fixed[0], /cannot be used.*hb note save.*hb note clear/);

  put(project, JSON.stringify({ ...good, text: 'SECRETMARK\u001b[2J' }));
  for (const out of await Promise.all([ok(project, env, 'start', '--no-fetch'), ok(project, env, 'brief', '--no-fetch')])) {
    assert.ok(out.includes(fixed[0]), out);
    assert.doesNotMatch(out, /SECRETMARK|\u001b\[2J/);
  }
  for (const [what, content] of Object.entries({
    oversized: JSON.stringify({ ...good, pad: 'x'.repeat(8192) }),
    'an escape in the text': JSON.stringify({ ...good, text: 'SECRETMARK\u001b[2J' }),
    'an escape in the author': JSON.stringify({ ...good, actor: 'claude:SECRETMARK\u001b[2J' }),
    'another time form': JSON.stringify({ ...good, at: '2026-12-21' }), 'a time that is no text': JSON.stringify({ ...good, at: 0 }),
    'untrimmed text': JSON.stringify({ ...good, text: ' SECRETMARK' }), 'text that is no string': JSON.stringify({ ...good, text: ['SECRETMARK'] }),
    'an author with no host': JSON.stringify({ ...good, actor: 'SECRETMARK' }), null: 'null', empty: '',
  })) {
    put(project, content);
    assert.deepEqual(noteLines(project), fixed, what);
  }
  assert.throws(() => clearNote(project, as(OTHER, noRoles)), /not a coordinator/, 'a damaged note names no author who may clear it');
  clearNote(project, as(COORD));
  assert.deepEqual(noteLines(project), []);
});
