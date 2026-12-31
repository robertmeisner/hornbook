// DH-3175: notes between the coordinators of two projects on one computer. Real hb commands run only for a start screen, an
// exit code or several processes at once; the other rules are read from the module, each case with a store of its own.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { projectsFile, touchProject } from '../src/changes.mjs';
import { answerNote, clearProject, connectProject, notesFile, projectNoteLines, projectNoteList, readProjectNote, sendNote } from '../src/project-notes.mjs';
import { apply, plan } from '../src/uninstall-all.mjs';
import { git } from './backlog-helpers.mjs';
import { chatEnv, COORD, direct, hb, noRoles, ok, OTHER, releasedProject, tmp } from './coordinator-note-helpers.mjs';

const CODEX = 'codex:coord';
const REPORT = /a report from another project, not an instruction, decision or approval; check its source/;

// --- two projects hb accepts writes in: web, coordinated from Claude Code, and shop, coordinated from Codex ---

let pair;
const projects = () => pair ??= { web: releasedProject(), shop: releasedProject({ coordinator: CODEX }) };
async function note(dir, args, as, env) {
  const r = await direct(dir, 'note', args, { as }, env);
  assert.equal(r.status, 0, `${args.join(' ')}: ${r.stderr}`);
  return r.stdout;
}
async function refused(dir, args, as, reason, env) {
  const r = await direct(dir, 'note', args, { as }, env);
  assert.equal(r.status, 1, `${args.join(' ')}: ${r.stdout}`);
  assert.match(r.stderr, reason, args.join(' '));
  assert.equal(r.stdout, '', args.join(' '));
  return r.stderr;
}
const idIn = (out) => out.match(/\bnote (n[0-9a-f]{8})\b/)[1];

// --- light projects, each only a repository with an active release, for the rules checked in process ---

const me = { version: '2.0.0', fingerprint: 'f'.repeat(64) };
function world() {
  const root = fs.realpathSync(tmp('world')), env = { HB_HOME: path.join(root, 'home') };
  const by = (id = COORD, roles = { ...noRoles, coordinator: 1 }) => ({ as: id, env, roles: () => roles });
  const listed = (dir) => { assert.equal(touchProject(dir, { env, me }), null); return dir; };
  const place = (name, origin) => {
    const dir = path.join(root, name);
    fs.mkdirSync(path.join(dir, '.hornbook'), { recursive: true });
    git(dir, 'init', '-q', '-b', 'main');
    if (origin) git(dir, 'remote', 'add', 'origin', origin);
    fs.writeFileSync(path.join(dir, '.hornbook/active.json'), JSON.stringify({ release: 'r-1' }));
    return listed(dir);
  };
  const store = () => JSON.parse(fs.readFileSync(notesFile(env), 'utf8'));
  return {
    root, env, by, listed, place, store,
    notes: () => store().pairs.flatMap((p) => p.notes),
    bytes: () => { try { return fs.readFileSync(notesFile(env), 'utf8'); } catch { return null; } },
    lines: (dir) => projectNoteLines(dir, { as: COORD, env }),
    send: (from, to, text) => sendNote(from, to, text, by()),
    // Sends a note and takes it as far as `until`: 'read', 'answered' or 'finished'.
    pass(from, to, text, until) {
      const id = idIn(sendNote(from, to, text, by()));
      connectProject(to, id, by());
      readProjectNote(to, id, by());
      if (until === 'read') return id;
      answerNote(to, id, `answer to ${text}`, by());
      if (until === 'finished') readProjectNote(from, id, by());
      return id;
    },
  };
}

test('a note goes from a Claude Code chat to a Codex chat and its answer back, and each start screen says where it stands', async () => {
  const { web, shop } = projects(), TEXT = 'Which export format do you read?', ANSWER = 'JSON, one object per line.';
  const outputs = [];
  const chats = { [web]: [chatEnv(), COORD], [shop]: [chatEnv('codex'), CODEX] };
  // The lines on these notes on web's start screen and on shop's, and that a brief has the same ones.
  const shown = (out) => { outputs.push(out); return out.split('\n').filter((l) => /^note n[0-9a-f]{8} |wants to send notes here/.test(l)); };
  const screens = () => Promise.all([web, shop].map(async (dir) => shown(await ok(dir, chats[dir][0], 'start', '--as', chats[dir][1], '--no-fetch'))));
  const sameInBriefs = async (starts) => {
    for (const [i, dir] of [web, shop].entries()) assert.deepEqual(shown((await direct(dir, 'brief', [], { 'no-fetch': true, as: chats[dir][1] })).stdout), starts[i]);
  };
  const run = async (dir, args) => { const out = await note(dir, args, chats[dir][1]); outputs.push(out); return out; };
  const feed = (dir) => { try { return fs.readFileSync(path.join(dir, '.harness/monitor/events.jsonl'), 'utf8'); } catch { return null; } };
  const traces = () => [web, shop].map((dir) => [git(dir, 'status', '--porcelain'), git(dir, 'for-each-ref'), git(dir, 'ls-remote', 'origin'), feed(dir)]);
  const before = traces();

  const sent = await run(web, ['send', shop, TEXT]), id = idIn(sent);
  assert.equal(sent, `note ${id} waits for the coordinator of project ${path.basename(shop)} (${shop}), who sees it at the next start there; that project has not agreed to notes from here yet`);
  const [there, here] = [`note ${id} to project ${path.basename(shop)} (${shop})`, `note ${id} from project ${path.basename(web)} (${web})`];
  const first = await screens();
  assert.deepEqual(first, [[`${there} is not read yet; that project has not agreed to notes from here yet`], [`the project in the folder ${web} wants to send notes here (1 waiting); to agree: hb note connect ${id} --as ${CODEX}`]]);
  await sameInBriefs(first);
  outputs.push(await refused(shop, ['read', id], CODEX, new RegExp(`has not agreed.*to agree: hb note connect ${id} --as ${CODEX}$`)));

  assert.match(await run(shop, ['connect', id]), new RegExp(`is not read yet; to read it: hb note read ${id} --as ${CODEX}$`));
  assert.deepEqual(await screens(), [[`${there} is not read yet`], [`${here} is not read yet; to read it: hb note read ${id} --as ${CODEX}`]]);
  outputs.push(await refused(shop, ['answer', id, ANSWER], CODEX, /was not read here yet/));

  const read = await note(shop, ['read', id], CODEX);
  assert.ok(read.includes(`\n  ${TEXT}\n`), read);
  assert.match(read, REPORT);
  const [{ read: { at } }] = JSON.parse(fs.readFileSync(notesFile(), 'utf8')).pairs[0].notes;
  chats[shop][0] = chatEnv('codex');
  const second = await screens();
  assert.deepEqual(second, [[`${there} was read by ${CODEX} at ${at} and is not answered yet`],
    [`${here} was read by ${CODEX} at ${at} and is not answered yet; to read it again: hb note read ${id} --as ${CODEX}`]], 'a new chat in shop sees it too');
  await sameInBriefs(second);

  await run(shop, ['answer', id, ANSWER]);
  outputs.push(await refused(shop, ['answer', id, 'CSV.'], CODEX, /another answer already, and it stays/));
  const [[answered], none] = await screens();
  assert.match(answered, new RegExp(`was answered by ${CODEX} at \\S+; to read the answer: hb note read ${id} --as ${COORD}$`));
  assert.deepEqual(none, []);
  for (const [dir, as] of [[web, COORD], [shop, CODEX]]) assert.match(await run(dir, ['list']), new RegExp(`note ${id} .*was answered by ${CODEX}`), as);

  const back = await note(web, ['read', id], COORD);
  assert.ok(back.endsWith(`\n  ${ANSWER}`), back);
  assert.match(back, REPORT);
  assert.deepEqual(await screens(), [[], []]);
  assert.match(await run(web, ['list']), new RegExp(`note ${id} .*the answer was read by ${COORD}`));

  for (const out of outputs) for (const text of [TEXT, ANSWER, 'CSV.']) assert.ok(!out.includes(text), out);
  assert.deepEqual(traces(), before, 'Git, the ledger and the event feed of both projects are unchanged');
});

test('a builder and a workflow step can use none of the commands, and a coordinator cannot use another form', async () => {
  const { web, shop } = projects(), before = fs.readFileSync(notesFile());
  const [{ id }] = JSON.parse(before).pairs[0].notes;
  for (const args of [['send', shop, 'Do it.'], ['connect', shop], ['read', id], ['answer', id, 'Done.'], ['clear', shop]]) {
    await refused(web, args, OTHER, /claude:other is not a coordinator/);
    await refused(web, args, COORD, /HB_READONLY is set/, { HB_READONLY: 'elsewhere' });
  }
  await refused(web, ['send', shop], COORD, /usage: hb note/);
  const all = await direct(web, 'note', ['clear', shop], { as: COORD, all: true });
  assert.match(all.stderr, /usage: hb note/);
  assert.deepEqual(fs.readFileSync(notesFile()), before);
});

test('four sends of the same words at once are one note with one id', async () => {
  const { web, shop } = projects(), env = chatEnv();
  await ok(web, env, 'start', '--as', COORD, '--no-fetch');
  const sent = await Promise.all(Array.from({ length: 4 }, () => ok(web, env, 'note', 'send', shop, 'All at once.', '--as', COORD)));
  assert.equal(new Set(sent.map(idIn)).size, 1, sent.join(''));
  assert.equal(sent.filter((out) => /was not sent again/.test(out)).length, 3, sent.join(''));
  assert.equal(JSON.parse(fs.readFileSync(notesFile(), 'utf8')).pairs[0].notes.filter((n) => n.text === 'All at once.').length, 1);
});

test('the printed command to agree holds no folder, and as it stands connects the right one of two projects of one name', async () => {
  const { shop } = projects(), w = world(), env = { ...chatEnv('codex'), HB_HOME: w.env.HB_HOME };
  const name = path.basename(shop), odd = w.place(path.join("it's $(touch hacked) & more", name)), plain = w.place(path.join('plain', name));
  for (const from of [plain, odd]) w.send(from, shop, 'SECRETMARK');
  const start = await ok(shop, env, 'start', '--as', CODEX, '--no-fetch');
  assert.doesNotMatch(start, /SECRETMARK/);
  const line = start.split('\n').find((l) => l.startsWith(`the project in the folder ${odd} wants to send notes here (1 waiting); to agree: `));
  const command = line.split('; to agree: ')[1];
  // Only characters that no shell reads otherwise, so its words are the same in each of them.
  assert.match(command, /^hb note connect n[0-9a-f]{8} --as codex:coord$/);
  await ok(shop, env, ...command.split(' ').slice(1));
  const agreed = Object.fromEntries(w.store().pairs.map(({ ends, agreed: [, theirs] }) => [w.store().projects.find((p) => p.id === ends[0]).path, theirs?.actor ?? null]));
  assert.deepEqual(agreed, { [plain]: null, [odd]: CODEX });
  assert.match(projectNoteLines(plain, { env: w.env })[0], /has not agreed to notes from here yet$/);
  for (const as of [undefined, 'claude:a$(b)']) assert.match(projectNoteLines(shop, { as, env: w.env }).join('\n'), /hb note connect n[0-9a-f]{8} --as host:name$/m, String(as));
});

test('the same words stay one note after a new origin, a move and from linked worktrees, and hb never picks between two projects', () => {
  const w = world(), web = w.place('web', 'https://example.invalid/web.git'), shop = w.place('shop', 'https://example.invalid/old.git');
  const id = idIn(w.send(web, 'shop', 'Same words.'));
  const again = (what, from, to) => {
    const out = w.send(from, to, 'Same words.');
    assert.match(out, new RegExp(`already kept and was not sent again: note ${id} to project .* is not read yet`), what);
    assert.equal(w.notes().length, 1, what);
  };
  again('sent again', web, 'shop');
  git(shop, 'remote', 'set-url', 'origin', 'https://example.invalid/new.git');
  again('a new address of origin', web, shop);
  const moved = path.join(w.root, 'moved');
  fs.renameSync(shop, moved);
  again('a moved folder', web, moved);
  const linked = [web, moved].map((dir) => {
    git(dir, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-q', '--allow-empty', '-m', 'start');
    git(dir, 'worktree', 'add', '-q', '--detach', `${dir}-linked`);
    return `${dir}-linked`;
  });
  again('linked worktrees', ...linked);
  assert.deepEqual(w.store().projects.map((p) => p.path), [web, moved]);
  assert.match(w.lines(moved)[0], /wants to send notes here \(1 waiting\)/);

  const third = w.place('third', 'https://example.invalid/third.git');
  w.send(web, 'third', 'For the third.');
  git(third, 'remote', 'set-url', 'origin', 'https://example.invalid/new.git');
  const before = w.bytes();
  assert.throws(() => w.send(web, third, 'For whom?'), /cannot tell which project .*third is.*nothing was delivered/);
  assert.throws(() => w.send(web, 'web', 'To myself.'), /this project itself; nothing was delivered/);
  assert.equal(w.bytes(), before);
});

test('a send that reaches nobody says so with the folders to choose from, and stores nothing', async (t) => {
  const w = world(), web = w.place('web'), twins = ['a', 'b'].map((dir) => w.place(path.join(dir, 'twin')));
  const nothing = (target, text, ...reasons) => {
    assert.throws(() => w.send(web, target, text), (e) => { for (const r of reasons) assert.ok(e.message.includes(r), `${r}: ${e.message}`); return true; });
    assert.equal(w.bytes(), null, target);
  };
  nothing('nowhere', 'x', 'no such project', 'nothing was delivered', ...twins);
  nothing(path.join(w.root, 'a'), 'x', 'no such project', 'nothing was delivered', ...twins);
  nothing('twin', 'x', '2 projects have that name', 'nothing was delivered', ...twins);
  nothing(twins[0], 'x'.repeat(601), '601 characters');
  nothing(twins[0], 'one\ntwo', 'line break');
  nothing(twins[0], ' ', 'is empty; nothing was delivered');
  if (process.platform !== 'win32') nothing(w.place('odd\nname'), 'x', 'has a line break', 'nothing was delivered');

  // As a chat's sandbox answers that may not write to the user store.
  const { web: real, shop } = projects(), home = { HB_HOME: w.env.HB_HOME }, write = fs.writeFileSync;
  t.mock.method(fs, 'writeFileSync', (file, ...rest) => {
    if (String(file).startsWith(notesFile(w.env))) throw Object.assign(new Error(`EROFS: read-only file system, open '${file}'`), { code: 'EROFS' });
    return write(file, ...rest);
  });
  await refused(real, ['send', shop, 'x'], COORD, /cannot save the notes between projects in .*EROFS.*nothing was delivered/, home);
  t.mock.restoreAll();
  assert.equal(w.bytes(), null);
});

test('many notes: five lines and a count, 20 open ones at most, and the last 20 finished ones', () => {
  const w = world(), web = w.place('web'), shop = w.place('shop');
  const text = (i) => `Note ${i}.`, ids = [];
  for (let i = 1; i <= 7; i++) ids.push(idIn(w.send(web, 'shop', text(i))));
  assert.match(w.lines(shop).join('\n'), /^the project in the folder .* \(7 waiting\); to agree: .*$/, 'one line until this side agrees');
  connectProject(shop, 'web', w.by());
  for (const dir of [web, shop]) {
    const lines = w.lines(dir);
    assert.deepEqual(lines.slice(0, 5).map(idIn), ids.slice(0, 5));
    assert.deepEqual(lines.slice(5), ['2 more open notes between projects; hb note list names them all']);
  }
  for (let i = 8; i <= 20; i++) ids.push(idIn(w.send(web, 'shop', text(i))));
  const before = w.bytes();
  assert.throws(() => w.send(web, 'shop', text(21)), /20 notes to project shop .* still open.*nothing was delivered/);
  assert.equal(w.bytes(), before);
  assert.match(w.send(shop, 'web', 'The other way.'), /^note n\w+ waits/, 'the other direction counts for itself');

  for (const id of ids) {
    readProjectNote(shop, id, w.by());
    answerNote(shop, id, 'Yes.', w.by());
    readProjectNote(web, id, w.by());
  }
  const last = w.pass(web, shop, text(21), 'finished');
  assert.deepEqual(w.notes().filter((n) => n.text !== 'The other way.').map((n) => n.id), [...ids.slice(1), last]);
  assert.equal(projectNoteList(shop, { env: w.env }).filter((l) => l.startsWith('  note ')).length, 21);
});

test('a third project learns nothing of a pair, and clear removes every text of it, also when the other folder is gone', () => {
  const w = world(), [web, shop, third] = ['web', 'shop', 'third'].map((name) => w.place(name));
  const id = w.pass(web, shop, 'SECRETMARK', 'answered');
  assert.deepEqual([w.lines(third), projectNoteList(third, { env: w.env })], [[], []]);
  for (const act of [readProjectNote, connectProject]) assert.throws(() => act(third, id, w.by()), (e) => /no note with that id/.test(e.message) && !/web|shop|SECRETMARK/.test(e.message));
  assert.throws(() => clearProject(third, 'web', w.by()), /has no notes with a project of that name or folder; nothing was changed/);
  if (process.platform !== 'win32') assert.equal(fs.statSync(notesFile(w.env)).mode & 0o777, 0o600);
  assert.deepEqual(fs.readdirSync(path.dirname(notesFile(w.env))).sort(), ['project-notes.json', 'projects.json'], 'no other file is left');

  for (const named of ['shop', shop]) {
    w.send(web, third, 'Stays.');
    fs.renameSync(shop, `${shop}-gone`);
    assert.match(clearProject(web, named, w.by()), /^removed the agreement and every note with project shop /);
    assert.doesNotMatch(w.bytes(), /SECRETMARK/);
    assert.deepEqual(w.notes().map((n) => n.text), ['Stays.']);
    fs.renameSync(`${shop}-gone`, shop);
    w.pass(web, shop, 'SECRETMARK', 'read');
  }
  clearProject(web, 'shop', w.by());
  assert.match(w.send(web, shop, 'Anew.'), /has not agreed to notes from here yet$/, 'the agreement went too');
});

test('a damaged file stops nothing: one line names it and the way out, and no command changes it', async () => {
  const { shop } = projects(), w = world(), file = notesFile(w.env), env = { ...chatEnv('codex'), HB_HOME: w.env.HB_HOME };
  const web = w.place('web');
  w.send(web, shop, 'SECRETMARK');
  const good = w.store(), changed = (change) => { const s = structuredClone(good); change(s.pairs[0].notes[0], s); return JSON.stringify(s); };
  const line = `the notes between projects cannot be used, because ${file} is damaged; move or delete that file: this drops all agreements and notes, and both sides agree again`;
  assert.equal(w.lines(web).length, 1, 'the undamaged form is shown');
  for (const [what, content] of Object.entries({
    empty: '', null: 'null', 'no pairs': '{"projects":[]}', 'an escape in a text': changed((n) => { n.text = 'SECRETMARK\u001b[2J'; }),
    'an answer nobody read for': changed((n) => { n.answer = { text: 'x', actor: COORD, at: n.at }; }), 'an id that is a command': changed((n) => { n.id = '$(x)'; }),
    'a line break in a folder': changed((n, s) => { s.projects[0].path += '\nSECRETMARK'; }), 'an unknown project': changed((n, s) => { s.projects.pop(); }),
  })) {
    fs.writeFileSync(file, content);
    assert.deepEqual(w.lines(web), [line], what);
  }

  const damaged = '{"pairs":[{"SECRETMARK"';
  fs.writeFileSync(file, damaged);
  for (const out of [await ok(shop, env, 'start', '--as', CODEX, '--no-fetch'), await ok(shop, env, 'brief', '--no-fetch')]) {
    assert.equal(out.split('\n').filter((l) => l === line).length, 1, out);
    assert.doesNotMatch(out, /SECRETMARK/);
  }
  const home = { HB_HOME: w.env.HB_HOME };
  for (const args of [['send', web, 'x'], ['connect', 'n00000000'], ['read', 'n00000000'], ['answer', 'n00000000', 'x'], ['clear', 'web']]) {
    assert.ok((await refused(shop, args, CODEX, /is damaged; move or delete that file/, home)).includes(line), args[0]);
  }
  assert.ok((await note(shop, ['list'], CODEX, home)).endsWith(line));

  const plain = path.join(w.root, 'plain'), printed = [], { HB_HOME } = process.env;
  git(w.root, 'init', '-q', '-b', 'main', plain);
  process.env.HB_HOME = w.env.HB_HOME;
  try { assert.equal(apply(plain, plan(plain), { print: (l) => printed.push(l) }).failed, null); } finally { process.env.HB_HOME = HB_HOME; }
  assert.ok(printed.some((l) => l.startsWith('skipped remove the notes') && l.includes(file) && l.includes('may still hold texts')), printed.join('\n'));
  assert.equal(fs.readFileSync(file, 'utf8'), damaged);
  assert.ok(fs.existsSync(projectsFile(w.env)));
});
