// DH-2717: `hb task accept --batch FILE` records several acceptances in one ledger write, each with its own words.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { advance, fixtures, git, ledgerTip, link, makeReady, run, sharedSnapshot, task, tmp, writeJsonFile } from './backlog-helpers.mjs';
import { armRace, second } from './backlog-optimisation-helpers.mjs';

const CO = 'claude:coord';
const ROBERT = 'human:robert';
const IDS = ['DH-1', 'DH-2', 'DH-3'];

// DH-1 to DH-3 at ACCEPTANCE; owner human:robert, coordinator claude:coord.
const waiting = () => sharedSnapshot('accept-batch waiting', () => {
  const p = fixtures.tasks(3);
  IDS.forEach((id, i) => {
    makeReady(p.project, id);
    task(p.project, ['claim', id], { as: `codex:w${i + 1}` });
    advance(p.project, id, 'ACCEPTANCE');
  });
  return p;
});

const receipts = (p, id, type) => task(p.project, ['history', '--task', id, '--json', '--no-fetch']).history.filter((r) => r.type === type)
  .map((r) => ({ file: r.receipt, ...JSON.parse(fs.readFileSync(path.join(p.project, 'backlog', r.receipt), 'utf8')) }));
const decisions = (p, id) => receipts(p, id, 'owner-decision');
const stage = (p, id) => task(p.project, ['status', id, '--json', '--no-fetch']).stage;
const commits = (p) => Number(git(p.remote, 'rev-list', '--count', 'hb/backlog'));

// What hb prints in the bound accept command of a landed task, with this entry's own words.
const entry = (p, id, more = { channel: `chat: ${id} does what I asked` }) => {
  const verify = receipts(p, id, 'verify').at(-1);
  return { task: id, version: task(p.project, ['show', id, '--json', '--no-fetch']).derived.version, verify: verify.file, integrated: verify.integrated, ...more };
};
const said = (more = {}) => ({ person: ROBERT, words: 'yes, take it', source: 'chat 2026-12-24', ...more });
const batch = (p, entries, { as = ROBERT, args = [] } = {}) => run(p.project, ['accept', '--batch', writeJsonFile(tmp(), 'accept.json', entries), ...args], { as });

// Runs a file that must be refused: exit 1, every pattern in its message, and the ledger where it was.
function refused(p, entries, patterns, opts) {
  const before = ledgerTip(p.remote);
  const res = batch(p, entries, opts);
  assert.equal(res.status, 1, `expected a refusal: ${JSON.stringify(entries)}\n${res.stdout}`);
  for (const pattern of patterns) assert.match(res.stderr, pattern);
  assert.equal(ledgerTip(p.remote), before, 'the refused file moved the ledger');
  return res.stderr;
}

test('one file accepts three tasks in one ledger commit, each with its own words', () => {
  const p = waiting();
  const entries = IDS.map((id) => entry(p, id));
  entries[2] = { ...entries[2], scope: 'the export only', residuals: 'the import comes later' };
  const before = commits(p);

  const dry = batch(p, entries, { args: ['--dry-run'] });
  assert.equal(dry.status, 0, dry.stderr);
  for (const id of IDS) {
    assert.match(dry.stdout, new RegExp(`receipt owner-decision ${id} `));
    assert.match(dry.stdout, new RegExp(`stage ${id} ACCEPTANCE -> DONE`));
  }
  assert.equal(commits(p), before, 'a dry run writes nothing');

  // The path is read from the caller's folder.
  writeJsonFile(p.project, 'accept.json', entries);
  const res = run(p.project, ['accept', '--batch', 'accept.json'], { as: ROBERT });
  assert.equal(res.status, 0, res.stderr);
  for (const id of IDS) assert.match(res.stdout, new RegExp(`^${id} DONE`, 'm'));
  assert.equal(commits(p), before + 1);
  for (const e of entries) {
    assert.equal(stage(p, e.task), 'DONE');
    const [d, ...more] = decisions(p, e.task);
    assert.equal(more.length, 0);
    assert.deepEqual([d.outcome, d.actor.id, d.role, d.channel, d.taskVersion, d.verify, d.scope, d.residuals],
      ['accept', ROBERT, 'owner', e.channel, e.version, e.verify, e.scope ?? 'as reviewed', e.residuals ?? 'none']);
  }
});

test('a decision already recorded is not written twice', () => {
  const p = waiting();
  const [one, two, three] = IDS.map((id) => entry(p, id));
  // The single form records the same decision, so a file that repeats it finds it.
  task(p.project, ['accept', 'DH-1', '--expect-version', one.version, '--expect-verify', one.verify, '--expect-integrated', one.integrated, '--channel', one.channel], { as: ROBERT });

  let res = batch(p, [one, two], { args: ['--json'] });
  assert.equal(res.status, 0, res.stderr);
  assert.deepEqual(JSON.parse(res.stdout), { tasks: [{ id: 'DH-1', stage: 'DONE', recorded: false }, { id: 'DH-2', stage: 'DONE', recorded: true }], ledger: ledgerTip(p.remote) });
  assert.deepEqual(IDS.map((id) => decisions(p, id).length), [1, 1, 0]);

  const tip = ledgerTip(p.remote);
  res = batch(p, [one, two], { args: ['--json'] });
  assert.equal(res.status, 0, res.stderr);
  assert.deepEqual(JSON.parse(res.stdout), { tasks: [{ id: 'DH-1', stage: 'DONE', recorded: false }, { id: 'DH-2', stage: 'DONE', recorded: false }], ledger: tip });
  assert.equal(ledgerTip(p.remote), tip);

  // Recorded, but short of DONE: a parent whose child is open. There is nothing to write, and the file still does not hold.
  task(p.project, ['new', 'Child'], { as: CO });
  assert.equal(link(p.project, 'DH-4', 'DH-3').status, 0);
  assert.equal(run(p.project, ['accept', 'DH-3', '--expect-version', three.version, '--expect-verify', three.verify, '--channel', three.channel], { as: ROBERT }).status, 1);
  assert.equal(decisions(p, 'DH-3').length, 1);
  refused(p, [one, three], [/DH-3: .*not DONE/]);
});

test('one wrong entry records nothing and is named', () => {
  const p = waiting();
  const [one, two, three] = IDS.map((id) => entry(p, id));
  const without = (key) => Object.fromEntries(Object.entries(two).filter(([k]) => k !== key));

  // Faults in the file itself.
  for (const key of ['version', 'verify', 'integrated']) refused(p, [one, without(key)], [/entry 2 \(DH-2\)/, new RegExp(key)]);
  refused(p, [one, without('channel')], [/entry 2 \(DH-2\)/, /own words/]);
  refused(p, [one, { ...two, channel: ' ' }], [/entry 2 \(DH-2\)/, /channel/]);
  refused(p, [one, { ...two, ...said() }], [/entry 2 \(DH-2\)/, /channel or .*never both/]);
  refused(p, [one, { ...two, integrated: two.integrated.slice(0, 12) }], [/entry 2 \(DH-2\)/, /40-character/]);
  refused(p, [one, { ...two, reason: 'fine' }], [/entry 2 \(DH-2\)/, /unknown key "reason"/]);
  refused(p, [one, two, one], [/entry 3 \(DH-1\)/, /twice/]);
  refused(p, [one, 'DH-2'], [/entry 2/, /object/]);
  refused(p, [], [/nonempty array/]);

  // A word or an option that decides for one task.
  for (const args of [['DH-3'], ['--channel', 'chat: all fine'], ['--expect-version', one.version], ['--person', ROBERT], ['--residuals', 'none']]) refused(p, [one], [/accept --batch FILE/], { args });

  // Values that moved, an unknown task and an actor without the right to decide.
  const old = { ...two, version: '0'.repeat(64) };
  refused(p, [one, old], [/DH-2: .*not the expected 0000/]);
  refused(p, [one, { ...two, verify: one.verify }], [/DH-2: the verify to accept is/]);
  refused(p, [one, { ...two, integrated: one.integrated }], [/DH-2: the integrated result is/]);
  refused(p, [one, { ...two, task: 'DH-99' }], [/DH-99: no task DH-99/]);
  refused(p, [one], [/DH-1: claude:stranger may not decide DH-1/], { as: 'claude:stranger' });

  // A task left short of DONE, alone and beside an out-of-date value: both are named in one message.
  task(p.project, ['new', 'Child'], { as: CO });
  assert.equal(link(p.project, 'DH-4', 'DH-3').status, 0);
  assert.doesNotMatch(refused(p, [one, three], [/DH-3: .*not DONE/]), /DH-1:/);
  assert.doesNotMatch(refused(p, [one, old, three], [/DH-2: .*not the expected 0000/, /DH-3: .*not DONE/]), /DH-1:/);

  task(p.project, ['pause', 'DH-2', '--reason', 'owner hold'], { as: CO });
  refused(p, [one, two], [/DH-2: .*paused/]);

  // The verify receipt of DH-1 moves between the first attempt's read and its push.
  const winner = second(p, 'winner');
  const { integrated, integration, range, reviewedHead } = receipts(p, 'DH-1', 'verify').at(-1);
  const again = writeJsonFile(tmp(), 'v.json', { integrated, integration, range, reviewedHead, checks: [{ name: 'again', exitCode: 0 }] });
  armRace(winner, p, ['record', 'DH-1', 'verify', '--file', again, '--as', CO]);
  const before = commits(p);
  const res = batch(p, [one]);
  assert.equal(res.status, 1, res.stdout);
  assert.match(res.stderr, /DH-1: the verify to accept is/);
  assert.equal(commits(p), before + 1, 'only the other clone wrote');
  assert.deepEqual(IDS.map((id) => decisions(p, id).length), [0, 0, 0]);
});

test('the words form keeps its limits for each entry', () => {
  const p = waiting();
  const [one, two] = IDS.map((id) => entry(p, id, said({ words: `yes to ${id}` })));
  refused(p, [one, two], [/DH-1: limit \(a\)/, /DH-2: limit \(a\)/], { as: 'claude:other' });
  refused(p, [one, { ...two, person: 'human:mallory' }], [/DH-2: limit \(b\)/], { as: CO });
  refused(p, [one, { ...two, person: 'claude:po' }], [/entry 2 \(DH-2\)/, /human:<name>/], { as: CO });
  const { words, ...half } = two;
  refused(p, [one, half], [/entry 2 \(DH-2\)/, /own words/], { as: CO });

  const res = batch(p, [one, two], { as: CO });
  assert.equal(res.status, 0, res.stderr);
  for (const e of [one, two]) {
    assert.equal(stage(p, e.task), 'DONE');
    const [d] = decisions(p, e.task);
    assert.deepEqual([d.actor.id, d.said, d.channel], [CO, { person: ROBERT, words: e.words, source: e.source }, e.source]);
  }
});

// DH-2848: the refusal of a broken file names the option and the file beside the parser's own words.
test('a file that is not valid JSON is named in the refusal', () => {
  const p = fixtures.tasks(1);
  const file = path.join(tmp(), 'broken.json');
  fs.writeFileSync(file, '{,');
  const before = ledgerTip(p.remote);
  for (const [option, ...args] of [
    ['--batch', 'accept', '--batch', file],
    ['--authorization', 'handover', 'DH-1', '--authorization', file],
    ['--file', 'record', 'DH-1', 'grill', '--file', file],
    ['--file', 'record-batch', '--file', file],
  ]) {
    const res = run(p.project, args, { as: CO });
    assert.equal(res.status, 1, `${args[0]}: ${res.stdout}`);
    assert.ok(res.stderr.includes(`${option} ${file} `), `${args[0]}: ${res.stderr}`);
    assert.match(res.stderr, /Expected property name or '}' in JSON at position 1/, args[0]);
  }
  assert.equal(ledgerTip(p.remote), before);
});
