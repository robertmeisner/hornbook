// DH-2187: a write that adds a private e-mail address to the backlog is refused, naming the field and never the address,
// and nothing is written; the review records a workflow run writes have the address replaced by <email>. Public addresses
// pass, and a task whose card already held an address can still be worked on.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fixtures, git, importCommits, ledgerTip, run, task, taskPath, tmp, writeJsonFile } from './backlog-helpers.mjs';
import { maskPrivateEmails, privateEmails } from '../components/backlog/lib/private-email.mjs';
import { statePath } from '../src/names.mjs';
import { scanText } from '../src/private-material.mjs';
// Cases change the ledger on the remote and read it at once, so no read may reuse a fetch.
process.env.HB_FETCH_WINDOW = '0';

// Joined at run time, so a scan of this file for private material finds no address in it.
const PRIVATE = ['jan.nowak', 'mail-host.pl'].join('@');
const PRIVATE2 = ['eva.kowal', 'post-host.pl'].join('@');
const CO = 'claude:coord';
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
  const res = spawnSync(process.execPath, args, { encoding: 'utf8', timeout: 180_000, windowsHide: true, ...options });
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
