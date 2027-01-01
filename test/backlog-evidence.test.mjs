// DH-1548: hb task evidence keeps chosen text files with a task on the ledger, under evidence/<id>/<sha256>, so a decision
// can cite them after the scratch copy is gone; oversized, invalid, sensitive or unauthorised adds write nothing.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { scrub } from '../components/backlog/lib/jev.mjs';
import { readsOnly } from '../src/session.mjs';
import { fixtures, git, ledgerTip, run, task, tmp } from './backlog-helpers.mjs';

const dir = tmp();
let n = 0;
// A file of these bytes in this file's own folder.
const put = (content, name = `e${n++}.txt`) => { const f = path.join(dir, name); fs.writeFileSync(f, content); return f; };
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');
// A refusal: exit 1, and the ledger tip unchanged.
function refused(p, args, as = 'claude:coord') {
  const before = ledgerTip(p.remote);
  const res = run(p.project, args, { as });
  assert.equal(res.status, 1, `expected a refusal of ${args.join(' ')}; got ${res.status}: ${res.stdout}${res.stderr}`);
  assert.equal(ledgerTip(p.remote), before, 'a refused add moved the ledger');
  return res;
}

test('retained evidence reads back after its source is removed', () => {
  const p = fixtures.claimed();
  const bytes = Buffer.from('rerun of test/x.test.mjs\nété: 12 passed\r\nno trailing newline');
  const file = put(bytes, 'rerun.log');
  const digest = sha(bytes);
  const added = task(p.project, ['evidence', 'DH-1', '--file', file], { as: 'claude:coord' });
  assert.match(added, new RegExp(`evidence/DH-1/${digest}`));
  fs.rmSync(file);
  const shown = run(p.project, ['evidence', 'DH-1', '--show', digest]);
  assert.equal(shown.status, 0, shown.stderr);
  assert.ok(Buffer.from(shown.stdout, 'utf8').equals(bytes), 'show prints the exact bytes');
  const { evidence } = task(p.project, ['evidence', 'DH-1', '--json']);
  assert.equal(evidence.length, 1);
  assert.deepEqual({ ...evidence[0], date: typeof evidence[0].date }, { reference: `evidence/DH-1/${digest}`, name: 'rerun.log', bytes: bytes.length, sha256: digest, actor: 'claude:coord', date: 'string' });
  // A digest the task has not retained is refused.
  assert.equal(run(p.project, ['evidence', 'DH-1', '--show', 'a'.repeat(64)]).status, 1);
  // DoD #4: the ledger holding the receipt and blob verifies.
  const verified = task(p.project, ['verify', '--json']);
  assert.deepEqual(verified.problems, []);
  assert.ok(!verified.warnings.some((w) => /evidence/.test(w)), verified.warnings.join('\n'));
});

// DH-3186: one file often proves something for several tasks.
test('one call keeps the same file with several tasks in one ledger commit', () => {
  const p = fixtures.tasks(3);
  const file = put('one proof for three\n', 'shared.log');
  const digest = sha('one proof for three\n');
  const before = ledgerTip(p.remote);
  const kept = run(p.project, ['evidence', 'DH-1', 'DH-2', 'DH-3', 'DH-2', '--file', file], { as: 'claude:coord' });
  assert.equal(kept.status, 0, kept.stderr);
  assert.deepEqual(kept.stdout.trimEnd().split('\n'), ['DH-1', 'DH-2', 'DH-3'].map((id) => `evidence/${id}/${digest} shared.log 20 bytes`));
  assert.equal(git(p.remote, 'rev-parse', `${ledgerTip(p.remote)}^`), before, 'one ledger commit');
  for (const id of ['DH-1', 'DH-2', 'DH-3']) {
    assert.equal(task(p.project, ['evidence', id, '--json']).evidence.length, 1, `${id}: one receipt, also for a task named twice`);
    assert.equal(run(p.project, ['evidence', id, '--show', digest]).stdout, 'one proof for three\n');
  }
  assert.deepEqual(task(p.project, ['verify', '--json']).problems, []);
  const entry = (id, sha256) => ({ id, evidence: [{ reference: `evidence/${id}/${sha256}`, name: 'next.log', bytes: 5, sha256 }] });
  const next = put('next\n', 'next.log');
  const many = task(p.project, ['evidence', 'DH-3', 'DH-1', '--file', next, '--json'], { as: 'claude:coord' });
  assert.deepEqual(many, { ledger: ledgerTip(p.remote), tasks: [entry('DH-3', sha('next\n')), entry('DH-1', sha('next\n'))] });
  const one = task(p.project, ['evidence', 'DH-2', '--file', next, '--json'], { as: 'claude:coord' });
  assert.deepEqual(one, { id: 'DH-2', ledger: ledgerTip(p.remote), evidence: entry('DH-2', sha('next\n')).evidence });
  // Reading still takes one task.
  for (const read of [[], ['--show', digest]]) assert.match(refused(p, ['evidence', 'DH-1', 'DH-2', ...read]).stderr, /evidence takes one word after its name, so it does not read DH-2/);
});

test('one refused task keeps the file with none of them, and the refusal names it', () => {
  const p = fixtures.tasks(1);
  task(p.project, ['new', 'Of another coordinator', '--coordinator', 'claude:other', '--po', 'claude:other', '--owner', 'human:other'], { as: 'claude:coord' });
  const file = put('for both or none\n');
  const unknown = refused(p, ['evidence', 'DH-1', 'DH-99', '--file', file]).stderr;
  assert.match(unknown, /DH-99: there is no such task/);
  assert.doesNotMatch(unknown, /DH-1:/);
  assert.match(refused(p, ['evidence', 'DH-1', 'DH-2', '--file', file]).stderr, /DH-2: claude:coord may not add evidence to it; only the coordinator \(claude:other\)/);
  assert.match(refused(p, ['evidence', 'DH-1', 'dh-2', '--file', file]).stderr, /hb task evidence DH-1 DH-2 --file/);
});

test('oversized evidence is refused', () => {
  const p = fixtures.claimed();
  const big = refused(p, ['evidence', 'DH-1', '--file', put('a'.repeat(257 * 1024), 'big.txt')]);
  assert.match(big.stderr, /big\.txt/);
  assert.match(big.stderr, /256 KiB/);
  const files = Array.from({ length: 5 }, (_, i) => put(`${i}`.repeat(250 * 1024), `part${i}.txt`));
  const call = refused(p, ['evidence', 'DH-1', ...files.flatMap((f) => ['--file', f])]);
  assert.match(call.stderr, /1 MiB/);
  assert.match(call.stderr, /part\d\.txt/);
});

test('invalid evidence is refused', () => {
  const p = fixtures.claimed();
  const target = put('fine\n', 'target.txt');
  const link = path.join(dir, 'link.txt');
  fs.symlinkSync(target, link);
  const folder = path.join(dir, 'folder');
  fs.mkdirSync(folder);
  const cases = [path.join(dir, 'missing.txt'), folder, link, put(Buffer.from([0x61, 0xff, 0xfe, 0x0a]), 'latin.txt')];
  for (const file of cases) {
    const res = refused(p, ['evidence', 'DH-1', '--file', file]);
    assert.match(res.stderr, new RegExp(path.basename(file).replace('.', '\\.')), res.stderr);
  }
});

test('sensitive evidence is refused without its value', () => {
  const p = fixtures.claimed();
  const token = `gh${'p'}_${'Q7'.repeat(18)}`;
  const res = refused(p, ['evidence', 'DH-1', '--file', put(`first line\nsecond line\nauth uses ${token} here\n`, 'secret.log')]);
  assert.match(res.stderr, /secret\.log/);
  assert.match(res.stderr, /line 3/);
  assert.match(res.stderr, /credential/);
  assert.ok(!`${res.stdout}${res.stderr}`.includes(token), 'the refusal printed the token');
});

// DH-3155: the rules for an address do not try every character of a long word, and hide what they hid.
test('a mail address and a sign-in in a web address are hidden whole, also next to a very long word', () => {
  const longest = `${'z'.repeat(64)}@${`${'d'.repeat(62)}.`.repeat(4)}com`;
  for (const word of ['x'.repeat(5000), 'x.'.repeat(2500), 'x-'.repeat(2500)]) {
    for (const mail of ['zoe@example.com', longest]) assert.equal(scrub(`${word} ${mail} ${word}/${mail},${mail}`), `${word} <email> ${word}/<email>,<email>`);
    assert.equal(scrub(`${word}zoe@example.com`), '<email>', 'joined to the word');
    assert.equal(scrub(`${word}://zoe:pw@example.com/a`), `${word}://<secret>@example.com/a`);
  }
  // DH-3160: a sign-in token too. Joined here, so this file holds none.
  const start = `ey${'J'}`, token = [`${start}hbGciOiJ`, `${start}zdWIiOiJ`, 'c2lnbmF0dXJl'].join('.'), word = `-${start}`.repeat(1250);
  assert.equal(scrub(`${word} ${token} ${word}/${token},${token}`), `${word} <secret> ${word}/<secret>,<secret>`);
  assert.equal(scrub(`${word}-${token}`), '-<secret>', 'joined to the word');
  for (const kept of [word, `${word}.${word}`, `${word}.short.${word}`]) assert.equal(scrub(kept), kept);
  assert.equal(scrub('zoe@example.com_quill@example.org'), '<email><email>', 'an address joined to the one before it');
  for (const kept of ['zoe@example', '@example.com', 'https://example.com/@zoe']) assert.equal(scrub(kept), kept);
});

// DH-2823: a slash behind an alias, a variable or a bracket goes on a relative path; a home folder or a drive never does.
test('ordinary code is kept', () => {
  const lines = [
    'import { list } from "@/lib/catalog";', 'const file = `${root}/_shared/file.ts`;', 'import Edit from "@/app/[id]/edit/page";',
    'import Cart from "@/app/(shop)/cart/page";', 'ls $(pwd)/a/b', "getByRole('button', { name: /save/i })", 'expect(text).toMatch(/saved/);',
    "await get('/api/users/1');", "const route = '/users/:id/posts';", '#!/usr/bin/env bash', 'command >/dev/null 2>&1',
  ];
  for (const line of lines) assert.equal(scrub(line), line);
  const p = fixtures.claimed();
  task(p.project, ['evidence', 'DH-1', '--file', put(`${lines.join('\n')}\n`, 'page.test.ts')], { as: 'claude:coord' });
  assert.equal(task(p.project, ['evidence', 'DH-1', '--json']).evidence[0].name, 'page.test.ts');
});

test('a home folder or a drive is refused wherever it stands', (t) => {
  const name = 'zoe-private';
  // Joined here, so this file holds no home folder of its own.
  const folders = [['', 'home', name, 'plan.txt'], ['', 'Users', name, 'plan.txt'], ['', 'root', name, 'plan.txt'], ['', 'mnt', 'c', 'Users', name, 'plan.txt']].map((parts) => parts.join('/'));
  const before = ['', '@', '${root}', '$(pwd)', '[id]', 'PATH=$PATH:', 'at file://', String.raw`"stderr": "failed\n`];
  const windows = ['C:', 'Users', name, 'plan.txt'];
  const texts = [
    ...folders.flatMap((folder) => before.map((b) => `${b}${folder}`)),
    windows.join('\\'), windows.join('\\\\'), `file:///${windows.join('/')}`,
    ['', '', 'server', name, 'plan.txt'].join('\\'), ['', 'srv', name, 'plan.txt'].join('/'),
  ];
  for (const text of texts) {
    const clean = scrub(text);
    assert.ok(clean.includes('<path>') && !clean.includes('zoe'), `${text} came back as ${clean}`);
  }
  // DH-3141: a folder hb knows is hidden whole, a second word of its name too, and the words after the path stay.
  const saved = Object.fromEntries(['HOME', 'USERPROFILE', 'TMPDIR', 'TMP', 'TEMP'].map((key) => [key, process.env[key]])), cwd = process.cwd();
  t.after(() => { process.chdir(cwd); for (const [key, value] of Object.entries(saved)) if (value === undefined) delete process.env[key]; else process.env[key] = value; });
  const drive = process.platform === 'win32' ? 'C:' : '', top = drive ? '/' : '';
  const home = [drive, drive ? 'Users' : 'home', 'Zoe Quill'], scratch = [drive, 'srv', 'zoe quill scratch'].join('/'), current = path.join(dir, 'zoe quill shop');
  fs.mkdirSync(current);
  process.chdir(current);
  Object.assign(process.env, { HOME: home.join('/'), USERPROFILE: home.join('\\'), TMPDIR: scratch, TMP: scratch, TEMP: scratch });
  const known = [...['/', '\\', '\\\\', '\\/'].map((slash) => [...home, 'plan.txt'].join(slash)), `file://${top}${home.join('/')}/plan.txt`,
    `${home.join('/').replace(' ', '\\ ')}/plan.txt`, home.join('/'), `${scratch}/plan.txt`, path.join(process.cwd(), 'plan.txt')];
  // A home folder of one word is hidden with escaped slashes too, and a name with an apostrophe to its end.
  for (const text of known) assert.match(scrub(`see ${text} and go on`), /^see (?:file:\/{2,3})?<path> and go on$/, text);
  for (const name of ['zoe', "Zoe O'Quill"]) {
    process.env.HOME = process.env.USERPROFILE = [...home.slice(0, 2), name].join('/');
    const text = [...home.slice(0, 2), name, 'plan.txt'].join('\\/');
    assert.equal(scrub(`see ${text} and go on`), 'see <path> and go on', text);
  }
  // DH-3190: a home folder on a Windows drive is the same folder in each of its spellings, whichever one the system reports;
  // and one of one word is found directly behind a dash or an underscore.
  const spelled = (...names) => [['C:', ...names].join('\\'), ...[[''], ['', 'mnt']].map((top) => [...top, 'c', ...names].join('/'))];
  for (const reported of spelled('Users', 'Zoe Quill')) {
    process.env.HOME = process.env.USERPROFILE = reported;
    for (const text of spelled('Users', 'Zoe Quill', 'plan.txt')) assert.equal(scrub(`see ${text} and go on`), 'see <path> and go on', `${text} with the home folder ${reported}`);
  }
  process.env.HOME = process.env.USERPROFILE = [...home.slice(0, 2), 'zoe'].join('/');
  for (const before of ['-', '_']) assert.equal(scrub(`see copy${before}${process.env.HOME}/plan.txt and go on`), `see copy${before}<path> and go on`);
  // A value stays hidden whatever stands before it: a folder that runs up to its key, or one whose last word is the key itself.
  for (const [name, text, clean] of [
    ...['zoe', 'Zoe Quill'].map((name) => [name, (folder) => `credentials=${folder}/gcp.json;token: abc123 next`, 'credentials=<secret>token: <secret> next']),
    ['Zoe Token', (folder) => `${folder}: abc123 next`, '<path> <secret> next'],
    ['Zoe Token', (folder) => `credentials=${folder}: abc123 next`, 'credentials=<secret><path> <secret> next'],
    ['Zoe Bearer', (folder) => `${folder} abcdef123456 next`, '<path> <secret> next'],
  ]) {
    process.env.HOME = process.env.USERPROFILE = [...home.slice(0, 2), name].join('/');
    assert.equal(scrub(text(process.env.HOME)), clean, `${name}: ${text('<home>')}`);
  }
  // Of the folders of one word only the home folder is looked for behind \/: a regular expression names the others in ordinary code.
  Object.assign(process.env, { TMPDIR: '/var/tmp', TMP: '/var/tmp', TEMP: '/var/tmp' });
  const code = String.raw`const name = file.replace(/^\/var\/tmp\//, '');`;
  assert.equal(scrub(code), code);
  const p = fixtures.claimed();
  const res = refused(p, ['evidence', 'DH-1', '--file', put(`const a = 1;\nconst file = \`\${root}${folders[0]}\`;\n`, 'home.ts')]);
  assert.match(res.stderr, /home\.ts: line 2 holds what looks like an absolute path/);
  assert.ok(!`${res.stdout}${res.stderr}`.includes('zoe'), 'the refusal printed the name');
});

test('a secret in a variable or in JSON is hidden; a count, a reference and an empty value stay', () => {
  for (const [text, clean] of [
    ['GITHUB_TOKEN=value then', 'GITHUB_TOKEN=<secret> then'],
    ['export db_password: "value" then', 'export db_password: <secret> then'],
    ['{"token":"value","id":7}', '{"token":"<secret>","id":7}'],
    ['{"client_secret": "two words, \\" a quote", "id": 7}', '{"client_secret": "<secret>", "id": 7}'],
    ['{"password": 12345678}', '{"password": <secret>}'],
    ['"token": "cut off in the middle', '"token": "<secret>"'],
    ['passwords: 12345678', 'passwords: <secret>'],
    ['tokens: 12ab34', 'tokens: <secret>'],
    ['secrets: nonesuch', 'secrets: <secret>'],
    ['token=$value', 'token=<secret>'],
    ['token:\nnext', 'token:\n<secret>'],
    ['credentials: 123456', 'credentials: <secret>'],
    ['api_keys: 12345678', 'api_keys: <secret>'],
    ['tokens: 1234567890123', 'tokens: <secret>'],
    ['?access_token=<token>&refresh_token=value1', '?access_token=<token>&refresh_token=<secret>'],
    ['?access_token=demo&refresh_token=$TOKEN', '?access_token=<secret>&refresh_token=$TOKEN'],
    ['"token":' + ['', 'srv', 'file,part'].join('/'), '"token":<path>'],
    ...['a,b', 'a[b]'].map((part) => ['"token": ' + ['', 'home', part, 'file'].join('/'), '"token": <path>']),
  ]) {
    assert.equal(scrub(text), clean);
    assert.equal(scrub(clean), clean, 'a cleaned text is not cleaned again');
  }
  for (const kept of [
    'GITHUB_TOKEN=\nNEXT=on', 'GITHUB_TOKEN=  \r\nNEXT=on', 'github_token:\n  required: true',
    'GITHUB_TOKEN: ***', 'token: ***', 'password: [REDACTED]', 'GITHUB_TOKEN=""', 'GITHUB_TOKEN="', 'GITHUB_TOKEN=`',
    ...['true', 'false', 'yes', 'null'].map((v) => 'GITHUB_TOKEN=' + v),
    'cost_per_token: 0.000015', '{"cost_per_token":0.000015}', 'cost_per_token: 1.5e-5', 'time_to_first_token=412',
    'next_token == expected', 'next_token === expected', 'secrets: 123456789012',
    'input tokens: 1.2M', 'set `max_tokens=500` here', '`secrets: none`', 'input_tokens=1,200, output_tokens=40k.', 'secrets: none found', 'token: no', 'GITHUB_TOKEN: ${{ secrets.GITHUB_TOKEN }}',
    'GITHUB_TOKEN=<your token>', 'GITHUB_TOKEN="$OTHER"', 'GITHUB_TOKEN=?', '{"input_tokens":1200,"token":null,"secret": true, "password": false}',
    '{"token": {"id": 7}, "tokens": ["a"], "secret": "", "GITHUB_TOKEN": "${GITHUB_TOKEN}"}',
  ]) assert.equal(scrub(kept), kept);
  const word = 'a'.repeat(1_000_000);
  assert.equal(scrub(`${word} "token": "${word}" ${word}_token=${word} ${'token '.repeat(1000)}`), `${word} "token": "<secret>" ${word}_token=<secret> ${'token '.repeat(1000)}`);
});

test('a refused picture is told at once that evidence is text and where it goes', () => {
  const p = fixtures.claimed();
  for (const [size, name] of [[300 * 1024, 'large.png'], [100, 'small.png']]) {
    const res = refused(p, ['evidence', 'DH-1', '--file', put(Buffer.alloc(size, 0xff), name)]);
    assert.match(res.stderr, /text only/, name);
    assert.match(res.stderr, /hb deliverables protect/, name);
  }
  const help = run(p.project, ['help', 'evidence']).stdout;
  assert.match(help, /text only/);
  assert.match(help, /hb deliverables protect/);
});

test("only the task's coordinator, PO, owner or their delegate may add", () => {
  const p = fixtures.claimed();
  const file = put('a rerun log\n', 'payload.txt');
  // codex:w1 holds the claim, so it is the implementer and nothing else.
  const res = refused(p, ['evidence', 'DH-1', '--file', file], 'codex:w1');
  assert.match(res.stderr, /codex:w1/);
  const payload = put(JSON.stringify({ files: [{ name: 'payload.txt', bytes: 12, sha256: sha('a rerun log\n') }] }), 'payload.json');
  const record = refused(p, ['record', 'DH-1', 'evidence', '--file', payload]);
  assert.match(record.stderr, /hb task evidence/);
});

test('evidence list and show are reads for an unoriented session; an add is a write', () => {
  assert.equal(readsOnly('task', ['evidence', 'DH-1']), true);
  assert.equal(readsOnly('task', ['evidence', 'DH-1', '--json']), true);
  assert.equal(readsOnly('task', ['evidence', 'DH-1', '--show', 'a'.repeat(64)]), true);
  assert.equal(readsOnly('task', ['evidence', 'DH-1', '--file', 'x.log']), false);
});
