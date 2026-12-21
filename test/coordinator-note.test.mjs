// DH-2614: the coordinator's one short local note, saved and cleared with hb note and shown by hb start and hb brief.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { text } from 'node:stream/consumers';
import test, { mock } from 'node:test';
import { dispatch } from '../bin/hb-main.mjs';
import { thisHb } from '../src/changes.mjs';
import { clearNote, NOTE_FILE, noteLines, saveNote } from '../src/coordinator-note.mjs';
import { hashFile, walk } from '../src/util.mjs';
import { fixtures, git } from './backlog-helpers.mjs';
import { noHbPath } from './path-tools.mjs';
import { TEST_TMP } from './temp-root.mjs';

const HB = path.resolve(import.meta.dirname, '../bin/hb.mjs');
const COORD = 'claude:coord';
const OTHER = 'claude:other';
const HEADING = /coordinator note/;
const tmp = (name) => fs.mkdtempSync(path.join(TEST_TMP, `hb-note-${name}-`));

// A Claude Code chat (pid 200) running hb through bash (pid 300) under a fake /proc; stat field 22 is the start time.
function fakeProc() {
  const root = tmp('proc');
  for (const [pid, ppid, argv, start] of [[300, 200, ['bash'], 9], [200, 1, ['claude'], 777]]) {
    fs.mkdirSync(path.join(root, String(pid)));
    fs.writeFileSync(path.join(root, String(pid), 'cmdline'), `${argv.join('\0')}\0`);
    fs.writeFileSync(path.join(root, String(pid), 'stat'), `${pid} (${argv[0]}) ${['S', String(ppid), ...Array(17).fill('0'), String(start)].join(' ')} 0 0\n`);
  }
  return root;
}

// This process runs hb's handlers too, so the hb variables a workflow run or a shell may have set go for both.
for (const name of ['HB_INTEGRATION_BRANCH', 'HB_ACTOR', 'HB_READONLY', 'HB_PASS_OLD_RELEASE', 'HB_PROJECT', 'HB_PROC_ROOT', 'HB_PROC_START']) delete process.env[name];
Object.assign(process.env, { HB_HOME: tmp('home'), ARCHON_HOME: tmp('archon') });
// A chat's environment. Its PATH has no hb: every hb start would otherwise run the machine's own installed hb once.
const chatEnv = () => ({ ...process.env, NODE_TEST_CONTEXT: 'child', HB_PROC_ROOT: fakeProc(), HB_PROC_START: '300', PATH: noHbPath(tmp('tools')) });

// The fixture project, whose one open task names COORD, at a release this hb built and activated, so the write gates pass after hb start.
function releasedProject() {
  const { project } = fixtures.tasks(1);
  const me = thisHb();
  fs.mkdirSync(path.join(project, '.harness/releases/fx-1.0.0'), { recursive: true });
  fs.writeFileSync(path.join(project, '.harness/active.json'), JSON.stringify({ release: 'fx-1.0.0', builder: me, activatedBy: me }));
  const files = Object.fromEntries(walk(path.join(project, '.harness/bin')).map((f) => [`.harness/bin/${f}`, hashFile(path.join(project, '.harness/bin', f))]));
  fs.writeFileSync(path.join(project, '.harness/ledger.json'), JSON.stringify({ release: 'fx-1.0.0', files, preexisting: {}, reused: {} }));
  return project;
}

async function hb(project, env, ...args) {
  const child = spawn(process.execPath, [HB, ...args, '--project', project], { cwd: project, env, stdio: ['ignore', 'pipe', 'pipe'], timeout: 60000, windowsHide: true });
  const [stdout, stderr, [status]] = await Promise.all([text(child.stdout), text(child.stderr), once(child, 'close')]);
  return { status, stdout, stderr };
}
async function ok(...call) {
  const r = await hb(...call);
  assert.equal(r.status, 0, `${call.slice(2).join(' ')}: ${r.stderr}`);
  return r.stdout;
}

// One released project and one chat that knows it, shared by the cases that need the whole hb; built by the first of them.
let shared;
const chat = () => shared ??= (async () => {
  const project = releasedProject(), env = chatEnv();
  return { project, env, first: await ok(project, env, 'start', '--as', COORD, '--no-fetch') };
})();

// A command's own handler run in this process: its exit code and what it printed, without a new hb.
async function direct(project, cmd, args, opts = {}, env = {}) {
  const out = mock.method(console, 'log', () => {}), err = mock.method(console, 'error', () => {});
  const printed = (m) => m.mock.calls.map((c) => c.arguments.join(' ')).join('\n');
  Object.assign(process.env, env);
  try {
    await dispatch({ cmd, args, opts, project, validateOptions() {} });
    return { status: process.exitCode ?? 0, stdout: printed(out), stderr: printed(err) };
  } finally {
    process.exitCode = undefined;
    for (const name of Object.keys(env)) delete process.env[name];
    out.mock.restore();
    err.mock.restore();
  }
}

// An empty repository is enough for the rules checked in process; `roles` stands in for the ledger's answer.
function repo() {
  const project = tmp('repo');
  git(project, 'init', '-q', '-b', 'main');
  return project;
}
const noRoles = { coordinator: 0, delegations: [], defaults: [] };
const as = (id, roles = { ...noRoles, coordinator: 1 }) => ({ as: id, env: {}, roles: () => roles });
const noteFile = (project) => path.join(project, '.git', NOTE_FILE);
const put = (project, content) => {
  fs.mkdirSync(path.dirname(noteFile(project)), { recursive: true });
  fs.writeFileSync(noteFile(project), content);
};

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
