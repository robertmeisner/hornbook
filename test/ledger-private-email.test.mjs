// DH-2187: a write that adds a private e-mail address to the backlog is refused, naming the field and never the address,
// and nothing is written; the review records a workflow run writes have the address replaced by <email>. Public addresses
// pass in a card, and a task whose card already held an address can still be worked on.
// DH-3178: the home folder, a public address and a secret in a text typed into a command are replaced before it is saved.
// DH-3190: a command that replaced something in a typed text says so, and shows the text as it is saved.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { advance, fixtures, git, importCommits, ledgerTip, run, task, taskPath, tmp, writeJsonFile } from './backlog-helpers.mjs';
import { maskPrivateEmails, privateEmails } from '../components/backlog/lib/private-email.mjs';
import { isTypedText, READS, unsortedOptions } from '../components/backlog/lib/task-args.mjs';
import { statePath } from '../src/names.mjs';
import { scanText } from '../src/private-material.mjs';
// Cases change the ledger on the remote and read it at once, so no read may reuse a fetch.
process.env.HB_FETCH_WINDOW = '0';

// Joined at run time, so a scan of this file for private material finds no address in it.
const PRIVATE = ['jan.nowak', 'mail-host.pl'].join('@');
const PRIVATE2 = ['eva.kowal', 'post-host.pl'].join('@');
const CO = 'claude:coord';
const PO = 'human:robert';
const history = (p) => task(p.project, ['history', '--task', 'DH-1', '--json']).history;
const stored = (p, file) => JSON.parse(git(p.project, 'show', `origin/hb/backlog:${file}`));
const cardFile = (p) => `tasks/${path.basename(taskPath(p.project, 'DH-1'))}`;
const withDescription = (text, description) => text.replace(/(<!-- SECTION:DESCRIPTION:BEGIN -->\n)[\s\S]*?(\n<!-- SECTION:DESCRIPTION:END -->)/, `$1${description}$2`);
const grillOf = (text) => ({ findings: [{ id: 'F1', severity: 'should', text }] });

// Runs a write that must be refused: it fails, names `field`, never shows the address and leaves the ledger as it was.
function assertRefused(p, args, as, field) {
  const tip = ledgerTip(p.remote);
  const res = run(p.project, args, { as });
  assert.notEqual(res.status, 0, `${args[0]} was written`);
  assert.match(res.stderr, new RegExp(`${field}[^\\n]*private e-mail address`), res.stderr);
  assert.equal(`${res.stdout}${res.stderr}`.includes(PRIVATE), false, 'the message does not show the address');
  assert.equal(ledgerTip(p.remote), tip, 'nothing is written');
}

// Runs Node with a time limit from outside: a pattern that reads a long word again and again blocks its own process (DH-2781).
function runLimited(args, options = {}) {
  const res = spawnSync(process.execPath, args, { ...options, encoding: 'utf8', timeout: 180_000, windowsHide: true });
  assert.notEqual(res.error?.code, 'ETIMEDOUT', 'the child process did not end within three minutes');
  assert.equal(res.status, 0, res.stderr);
  return res.stdout;
}

test('a card, a lesson, a READY channel and a decision\'s words that hold a private address are refused, naming the field (AC1)', () => {
  const p = fixtures.tasks(1);
  const file = taskPath(p.project, 'DH-1');
  const original = fs.readFileSync(file, 'utf8');
  fs.writeFileSync(file, withDescription(original, `Ask ${PRIVATE} first.`));
  assertRefused(p, ['save', 'DH-1'], CO, 'section Description');
  fs.writeFileSync(file, original);

  assertRefused(p, ['lesson', `Write to ${PRIVATE} when it breaks`, '--task', 'DH-1'], CO, 'section Implementation Notes');

  task(p.project, ['record', 'DH-1', 'grill', '--file', writeJsonFile(tmp(), 'g.json', { findings: [] })], { as: 'codex:reviewer', env: { HB_SESSION: 's-review' } });
  assertRefused(p, ['ready', 'DH-1', '--channel', `mail from ${PRIVATE}: ready`], 'human:robert', 'field channel');

  task(p.project, ['pause', 'DH-1', '--reason', 'owner hold'], { as: CO });
  assertRefused(p, ['resume', 'DH-1', '--person', 'human:robert', '--words', `go on, ${PRIVATE}`, '--source', 'chat 2026-12-15'], CO, 'field said.words');
});

test('public addresses are written unchanged (AC2)', () => {
  const p = fixtures.tasks(1);
  const file = taskPath(p.project, 'DH-1');
  const publics = ['user@example.invalid', '1+me@users.noreply.github.com', 'noreply@anthropic.com'];
  fs.writeFileSync(file, withDescription(fs.readFileSync(file, 'utf8'), `Write to ${publics.join(', ')}.`));
  task(p.project, ['save', 'DH-1'], { as: CO });
  const card = git(p.project, 'show', `origin/hb/backlog:${cardFile(p)}`);
  for (const address of publics) assert.ok(card.includes(address), address);
});

test('a task whose card already held a private address takes a lesson and a pause with a reason (AC3)', () => {
  const p = fixtures.tasks(1);
  const ref = 'refs/remotes/origin/hb/backlog';
  const name = cardFile(p);
  importCommits(p.project, ref, [{ files: { [name]: withDescription(git(p.project, 'show', `${ref}:${name}`), `Ask ${PRIVATE} first.`) }, message: 'an address from before the check' }]);
  git(p.project, 'push', '-q', 'origin', `${ref}:refs/heads/hb/backlog`);
  task(p.project, ['lesson', 'The fixture runs slowly', '--task', 'DH-1'], { as: CO });
  task(p.project, ['pause', 'DH-1', '--reason', 'owner hold'], { as: CO });
  assert.equal(task(p.project, ['status', 'DH-1', '--json']).condition, 'PAUSED');
  assert.match(git(p.project, 'show', `${ref}:${name}`), /The fixture runs slowly/);
});

test('a run\'s review records store <email> for a private address, and a proposal holding one is refused (AC4)', () => {
  const p = fixtures.tasks(1);
  task(p.project, ['record', 'DH-1', 'grill', '--file', writeJsonFile(tmp(), 'g.json', grillOf(`ask ${PRIVATE} about it, or noreply@example.com`))], { as: 'claude:reviewer' });
  const grill = history(p).findLast((r) => r.type === 'grill');
  assert.equal(stored(p, grill.receipt).findings[0].text, 'ask <email> about it, or noreply@example.com');

  const version = task(p.project, ['show', 'DH-1', '--json']).version;
  const receipt = {
    type: 'grill', task: 'DH-1', run: 'run-1', node: 'review', role: 'reviewer',
    actor: { kind: 'workflow-node', id: 'archon:run-1:review', host: 'claude', session: 'run-1', model: 'm' },
    taskVersion: version, ...grillOf(`quoted from ${PRIVATE}`),
  };
  const batch = writeJsonFile(tmp(), 'batch.json', { receipts: [receipt] });
  task(p.project, ['record-batch', '--file', batch], { as: CO });
  const recorded = history(p).findLast((r) => r.actor.id === 'archon:run-1:review');
  assert.equal(stored(p, recorded.receipt).findings[0].text, 'quoted from <email>');
  const again = run(p.project, ['record-batch', '--file', batch], { as: CO });
  assert.equal(again.status, 0, again.stderr);
  assert.match(again.stdout, /already recorded/);

  const content = withDescription(fs.readFileSync(taskPath(p.project, 'DH-1'), 'utf8'), `Ask ${PRIVATE} first.`);
  const proposal = writeJsonFile(tmp(), 'proposal.json', { message: 'Record hornbook-groom run', receipts: [], snapshots: [], proposal: { task: 'DH-1', expectVersion: version, content, run: 'run-2' } });
  assertRefused(p, ['record-batch', '--file', proposal], CO, 'groomed proposal, section Description');
});

// The home folder of a person whose user name has two words. hb reads it from the environment at each call; this process
// runs this file's cases only, one after another.
const HOME = path.join(tmp(), 'Anna Nowak');
process.env.HOME = process.env.USERPROFILE = HOME;
const LIST = path.join(HOME, 'notes', 'list.md');
const PUBLIC = 'noreply@example.com';
const SECRET = ['ghp', 'a1B2c3D4e5F6g7H8i9J0k1L2'].join('_');
const TYPED = `waits for ${LIST} from ${PUBLIC} with ${SECRET} at hand`;
const CLEAN = 'waits for <path> from <email> with <secret> at hand';
const passed = (p, args, as) => { const res = run(p.project, args, { as }); assert.equal(res.status, 0, `${args[0]}: ${res.stderr}`); };
// What a command says on stderr about the typed texts it changed.
const told = (p, args, as) => { const res = run(p.project, args, { as }); assert.equal(res.status, 0, `${args[0]}: ${res.stderr}`); return res.stderr.split('\n').filter((line) => /hb (?:saved|would save) /.test(line)); };
// Every new commit of the ledger: its message, the names of its files and what it adds to them.
const written = (p, tip) => git(p.remote, 'log', '-p', '--format=%B', `${tip}..refs/heads/hb/backlog`);

test('new and save report a channel as saved only when it records the choice of an agent owner', () => {
  const p = fixtures.tasks(1), file = taskPath(p.project, 'DH-1');
  fs.writeFileSync(file, withDescription(fs.readFileSync(file, 'utf8'), 'A changed description.'));
  const batch = writeJsonFile(tmp(), 'new.json', [{ title: 'A batch task' }]);
  for (const args of [['save', 'DH-1', '--dry-run'], ['save', 'DH-1'], ['new', 'A task'], ['new', '--batch', batch, '--json']]) {
    const r = run(p.project, [...args, '--channel', PUBLIC], { as: CO });
    assert.equal(r.status, 0, r.stderr);
    assert.doesNotMatch(r.stderr, /(?:saved|would save) --channel/);
    assert.match(r.stderr, /--channel .*not recorded/);
    assert.ok(!r.stderr.includes(PUBLIC));
  }
  assert.deepEqual(told(p, ['new', 'Another task', '--owner', CO, '--channel', PUBLIC], CO), ['note: hb saved --channel as: <email>']);
});

const closed = () => { const p = fixtures.tasks(1); passed(p, ['close', 'DH-1', '--kind', 'obsolete', '--reason', 'not needed'], PO); return p; };
const paused = () => { const p = fixtures.tasks(1); passed(p, ['pause', 'DH-1', '--reason', 'owner hold'], CO); return p; };
const quoteless = () => { const p = fixtures.tasks(1); passed(p, ['set', 'keepQuotes', 'false', '--channel', 'privacy'], PO); return p; };
// The list of a tryout that found one fault, set aside with `reason`.
const aside = (p, reason) => {
  const list = { run: 'run-1', task: 'DH-1', head: task(p.project, ['status', 'DH-1', '--json']).reviewedHead,
    faults: [{ id: '1-1', severity: 'should', title: 'The total is low', steps: ['open it'], expected: 'three', happened: 'two', inBase: 'no', repair: { none: 'needs a page' } }] };
  const file = writeJsonFile(tmp(), 'list.json', list);
  const digest = createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  return ['confirm-tryout', 'DH-1', '--run', 'run-1', '--proposal', file, '--digest', digest, '--set-aside', JSON.stringify({ '1-1': reason })];
};
const decline = ['ready', 'DH-1', '--decline', '--person', PO];

// What is typed, the project it is typed in, who types it, and the command. One command stands for all that take a --reason:
// each is cleaned on the same way in, and the test of the sorted options below names a command whose reason is not.
const SAID = [
  ['pause', () => fixtures.tasks(1), CO, ['pause', 'DH-1', '--reason', TYPED]],
  ['resume', paused, PO, ['resume', 'DH-1', '--channel', TYPED]],
  ['reopen', closed, PO, ['reopen', 'DH-1', '--channel', TYPED]],
  // A review record has a private address replaced, and its set-aside reasons go on doing so.
  ['confirm-tryout, a fault set aside', () => fixtures.at('VERIFY'), CO, (p) => aside(p, `${TYPED}, says ${PRIVATE}`)],
  ['set --channel', () => fixtures.tasks(1), PO, ['set', 'keepQuotes', 'true', '--channel', TYPED]],
  ['role-default --channel', () => fixtures.tasks(1), PO, ['role-default', 'owner=human:eva', '--channel', TYPED]],
  ['optimise add', () => fixtures.tasks(1), CO, ['optimise', 'add', '--option', TYPED, '--effect', TYPED, '--evidence', TYPED, '--rule', TYPED, '--status', 'works']],
  ['new, title and description', () => fixtures.tasks(1), CO, ['new', TYPED, '--description', TYPED]],
  ['ready --decline --source', () => fixtures.tasks(1), CO, [...decline, '--words', 'not yet', '--source', TYPED]],
  ['ready --decline --summary', quoteless, CO, [...decline, '--summary', TYPED, '--source', 'chat 2026-12-15']],
];
for (const [name, make, as, args] of SAID) {
  test(`typed text is saved without the home folder, a public address and a secret: ${name}`, () => {
    const p = make();
    const command = typeof args === 'function' ? args(p) : args;
    const tip = ledgerTip(p.remote);
    const lines = told(p, command, as);
    assert.ok(lines.length && lines.every((line) => line.includes(CLEAN)), `not told: ${lines.join('\n')}`);
    const commits = written(p, tip);
    for (const part of ['Anna', 'Nowak', 'list.md', PUBLIC, PRIVATE, SECRET]) assert.equal(commits.includes(part), false, `${part} is saved: ${commits}`);
    assert.ok(commits.includes(CLEAN), commits);
  });
}

for (const [name, make, as, command, line] of [
  ['reject --reason', () => fixtures.at('ACCEPTANCE'), PO, (text) => ['reject', 'DH-1', '--to', 'REVIEW', '--reason', text, '--channel', 'chat: no'], '--reason as'],
  ['lesson', () => fixtures.tasks(1), CO, (text) => ['lesson', text, '--task', 'DH-1'], 'the typed words as'],
]) {
  test(`hb shows a typed text it changed, as it is saved, and says nothing about one it left: ${name}`, () => {
    const p = make();
    const text = 'see the page\n/shop/cart once more';
    const tip = ledgerTip(p.remote);
    assert.deepEqual(told(p, [...command(text), '--dry-run'], as), [`note: hb would save ${line}: see the page <path> once more`]);
    assert.equal(ledgerTip(p.remote), tip, 'the dry run writes nothing');
    assert.deepEqual(told(p, command(text), as), [`note: hb saved ${line}: see the page <path> once more`]);
    assert.deepEqual(told(make(), command('see the cart page\nonce more'), as), []);
  });
}

test('every option of every command is sorted as a typed text or as an exact value', () => {
  assert.deepEqual(unsortedOptions(), [], 'name each of these options in TEXTS or EXACT of components/backlog/lib/task-args.mjs');
  const [most, options] = READS.pause;
  assert.deepEqual(unsortedOptions({ ...READS, pause: [most, `${options} remark`], 'a-new-command': [1, 'reason title'] }), ['pause --remark', 'a-new-command --title']);
  const withReason = Object.entries(READS).filter(([, [, own]]) => own.split(' ').includes('reason')).map(([name]) => name.split(' ')[0]);
  assert.deepEqual(withReason.filter((cmd) => !isTypedText(cmd, 'reason')), [], 'the --reason of each of these commands would be saved as it is typed');
});

test('a commit, a digest, a task id, an evidence reference and a person\'s exact words are saved as typed', () => {
  const exact = `see ${'3f9a'.repeat(10)}, ${'0c7e'.repeat(16)}, DH-2, evidence/DH-1/${'ab12'.repeat(16)} and receipts/DH-1/20261215T101500Z-grill-1a2b3c.json`;
  const p = fixtures.tasks(1);
  passed(p, ['pause', 'DH-1', '--reason', exact], CO);
  assert.equal(stored(p, history(p).at(-1).receipt).reason, exact);
  const q = fixtures.tasks(1);
  passed(q, [...decline, '--words', `not before ${LIST} is read`, '--source', 'chat 2026-12-15'], CO);
  assert.equal(stored(q, history(q).at(-1).receipt).said.words, `not before ${LIST} is read`);
});

test('an acceptance given as a command and in a batch file is saved once, without the home folder', () => {
  for (const batchFirst of [false, true]) {
    const p = fixtures.at('ACCEPTANCE');
    const { receipt: verify } = history(p).findLast((r) => r.type === 'verify');
    const { integrated } = stored(p, verify);
    const { version } = task(p.project, ['show', 'DH-1', '--json']).derived;
    const said = { channel: `chat: ${LIST}`, scope: `as in ${LIST}`, residuals: `see ${LIST}` };
    const calls = [
      ['accept', 'DH-1', '--expect-version', version, '--expect-verify', verify, '--expect-integrated', integrated, ...Object.entries(said).flatMap(([key, text]) => [`--${key}`, text])],
      ['accept', '--batch', writeJsonFile(tmp(), 'accept.json', [{ task: 'DH-1', version, verify, integrated, ...said }])],
    ];
    if (batchFirst) calls.reverse();
    passed(p, calls[0], PO);
    const tip = ledgerTip(p.remote);
    passed(p, calls[1], PO);
    assert.equal(ledgerTip(p.remote), tip, 'the second call writes nothing');
    const { channel, scope, residuals } = stored(p, history(p).findLast((r) => r.type === 'owner-decision').receipt);
    assert.deepEqual({ channel, scope, residuals }, { channel: 'chat: <path>', scope: 'as in <path>', residuals: 'see <path>' });
  }
});

test('a private address in a typed text is refused, also by a command that cleaned it before', () => {
  const p = fixtures.tasks(1);
  const text = `ask ${PRIVATE} first`;
  assertRefused(p, ['groom-hold', 'DH-1', '--reason', text], CO, 'field reason');
  assertRefused(p, ['goal-fit', 'DH-1', 'yes', text], CO, 'field reason');
  assertRefused(p, ['decision', 'record', '--title', text], CO, 'field title');
  assertRefused(p, ['new', text], CO, 'field title');
  assertRefused(p, ['accept', '--batch', writeJsonFile(tmp(), 'accept.json', [{ task: 'DH-1', version: 'a'.repeat(16), verify: 'receipts/DH-1/r.json', integrated: 'a'.repeat(40), channel: text }])], PO, 'field channel');
});

test('a task whose text opens with a word of a million characters is saved at once', () => {
  const p = fixtures.tasks(1);
  const file = taskPath(p.project, 'DH-1');
  const word = 'a'.repeat(1_000_000);
  fs.writeFileSync(file, withDescription(fs.readFileSync(file, 'utf8'), `${word} x@a.${word}1`));
  const tip = ledgerTip(p.remote);
  runLimited([statePath(p.project, 'bin/task.mjs'), 'save', 'DH-1', '--as', CO], { cwd: p.project, env: { ...process.env, HB_ACTOR: '', HB_SESSION: '' } });
  assert.notEqual(ledgerTip(p.remote), tip, 'the save is a new commit on the ledger');
});

test('two addresses that stand directly behind each other are both found and both masked', () => {
  const joined = `${PRIVATE}+${PRIVATE2}`;
  assert.deepEqual([...privateEmails(joined)], [PRIVATE, `+${PRIVATE2}`]);
  assert.equal(maskPrivateEmails(joined), '<email><email>');
  assert.deepEqual(scanText(`dev@example.com+${PRIVATE}`), [{ line: 1, category: 'email' }]);
});

test('a private address between two words of a million characters is found and masked', () => {
  const lib = new URL('../components/backlog/lib/private-email.mjs', import.meta.url).href;
  const script = `import { maskPrivateEmails, privateEmails } from ${JSON.stringify(lib)};
    const word = 'a'.repeat(1_000_000);
    const text = word + ' ' + ${JSON.stringify(PRIVATE)} + ' ' + word;
    console.log(JSON.stringify({ found: [...privateEmails(text)], masked: maskPrivateEmails(text) === word + ' <email> ' + word }));`;
  assert.deepEqual(JSON.parse(runLimited(['--input-type=module', '-e', script])), { found: [PRIVATE], masked: true });
});
