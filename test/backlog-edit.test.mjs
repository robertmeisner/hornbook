// DH-2847: hb task edit changes the parts of one card that a JSON file names, in one ledger write and without a backlog/ folder.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { parseTask } from '../components/backlog/lib/format.mjs';
import { fixtures, git, ledgerTip, run, stageOf, task, taskPath, tmp, writeJsonFile } from './backlog-helpers.mjs';

const CO = 'claude:coord';
const PO = 'human:robert';
const edit = (dir, changes, { id = 'DH-1', as = CO, args = [] } = {}) =>
  run(dir, ['edit', id, '--file', writeJsonFile(tmp(), 'changes.json', changes), ...args], { as });
const passed = (res) => { assert.equal(res.status, 0, res.stderr); return res; };
const version = (project, id = 'DH-1') => task(project, ['status', id, '--json']).version;
const onLedger = (remote, id = 'DH-1') => {
  const file = git(remote, '-c', 'core.quotePath=false', 'ls-tree', '-r', '--name-only', 'hb/backlog').split('\n').find((f) => f.startsWith(`tasks/${id.toLowerCase()} - `));
  return git(remote, 'show', `hb/backlog:${file}`);
};
// Changes a card's file in backlog/ as a person does; every change has to hit.
const byHand = (project, changes, id = 'DH-1') => {
  const file = taskPath(project, id);
  let text = fs.readFileSync(file, 'utf8');
  for (const [from, to] of changes) {
    assert.ok(text.includes(from), from);
    text = text.replace(from, () => to);
  }
  fs.writeFileSync(file, text);
};

test('one command changes the named parts and leaves the rest, as a hand edit and a save would', () => {
  const byCommand = fixtures.tasks(2);
  const before = ledgerTip(byCommand.remote);
  const res = passed(edit(byCommand.project, {
    scope: '- The page.\r\n- Its link.',
    acceptance: ['The page opens', 'The link works'],
    dependencies: ['DH-2'],
    priority: 'high',
    paths: ['docs/page.md', 'docs/link.md'],
  }));
  assert.match(res.stdout, /^edited DH-1$/m);
  assert.equal(git(byCommand.remote, 'rev-parse', 'hb/backlog^'), before);

  const hand = fixtures.tasks(2);
  byHand(hand.project, [
    ['The change.', '- The page.\n- Its link.'],
    ['- [ ] #1 It works', '- [ ] #1 The page opens\n- [ ] #2 The link works'],
    ['dependencies: []', 'dependencies:\n  - DH-2'],
    ['  - src/dh-1', '  - docs/page.md\n  - docs/link.md'],
    ['\n---\n', '\npriority: high\n---\n'],
  ]);
  task(hand.project, ['save', 'DH-1'], { as: CO });

  const facts = ({ project, remote }) => ({
    card: onLedger(remote).replace(/^created_date:.*$/m, ''),
    version: version(project),
    stage: stageOf(project, 'DH-1'),
    records: task(project, ['history', '--task', 'DH-1', '--json']).history.map((r) => r.type),
  });
  assert.deepEqual(facts(byCommand), facts(hand));
  const read = parseTask(onLedger(byCommand.remote));
  assert.equal(read.sections.scope, '- The page.\n- Its link.');
  assert.deepEqual([read.meta.dependencies, read.meta.priority], [['DH-2'], 'high']);
});

test('it works in a linked worktree and leaves an unsaved edit of another card alone', () => {
  const { project, remote } = fixtures.tasks(2);
  byHand(project, [['Do DH-2.', 'Do DH-2, not saved yet.']], 'DH-2');
  byHand(project, [['Do DH-1.', 'Do DH-1, not saved yet.']]);
  const linked = path.join(fs.realpathSync(tmp()), 'linked');
  git(project, 'worktree', 'add', '-q', '--detach', linked);
  passed(edit(linked, { excluded: 'From the worktree.' }));
  assert.equal(fs.existsSync(path.join(linked, 'backlog')), false);
  passed(edit(project, { scope: 'From the main folder.' }));
  const read = parseTask(onLedger(remote)).sections;
  assert.deepEqual([read.excluded, read.scope, read.description], ['From the worktree.', 'From the main folder.', 'Do DH-1.']);
  assert.match(fs.readFileSync(taskPath(project, 'DH-2'), 'utf8'), /Do DH-2, not saved yet\./);

  // The unsaved line of the edited card itself joins the edit at the next save.
  task(project, ['save', 'DH-1'], { as: CO });
  const joined = parseTask(onLedger(remote)).sections;
  assert.deepEqual([joined.excluded, joined.scope, joined.description], ['From the worktree.', 'From the main folder.', 'Do DH-1, not saved yet.']);
});

test('a bad edit writes nothing and names what is wrong', () => {
  const { project, remote } = fixtures.tasks(1);
  const old = version(project);
  passed(edit(project, { scope: 'A second version.' }));
  const now = version(project);
  const tip = ledgerTip(remote);
  for (const [changes, message, args] of [
    [{ labels: ['x'] }, /unknown key "labels"/],
    [{ alias: 'x' }, /unknown key "alias"/],
    [{ scope: 'A third version.' }, new RegExp(now), ['--expect-version', old]],
    [{ dependencies: ['DH-9'] }, /dependencies names DH-9/],
    [{ dependencies: ['DH-1'] }, /dependencies names DH-1 itself/],
    [{ description: 'Text <!-- SECTION:HB_SCOPE:BEGIN --> here.' }, /description holds section marker text/],
    [{ title: ' ' }, /title must be a nonblank string/],
    [{}, /names no part to change/],
    [[{ scope: 'x' }], /must be an object/],
  ]) {
    const res = edit(project, changes, { args });
    assert.equal(res.status, 1, `${JSON.stringify(changes)}: ${res.stdout}`);
    assert.match(res.stderr, message);
    assert.equal(ledgerTip(remote), tip, JSON.stringify(changes));
  }
  const same = passed(edit(project, { scope: 'A second version.', acceptance: ['It works'] }));
  assert.match(same.stdout, /unchanged/);
  assert.equal(ledgerTip(remote), tip);
  assert.match(passed(edit(project, { scope: 'Only shown.' }, { args: ['--dry-run'] })).stdout, /would write/);
  assert.equal(ledgerTip(remote), tip);
  // The version just read passes, and an empty text empties its part.
  passed(edit(project, { excluded: '', permissions: '' }, { args: ['--expect-version', now] }));
  const read = parseTask(onLedger(remote));
  assert.deepEqual([read.sections.excluded, read.meta.permissions, read.sections.scope], ['', '', 'A second version.']);
});

test('an edit of a card with damaged marker lines is refused', () => {
  const { project, remote } = fixtures.tasks(3);
  const end = (marker) => `<!-- SECTION:${marker}:END -->`;
  const notes = '## Implementation Notes\n\n<!-- SECTION:NOTES:BEGIN -->\nA decision.\n<!-- SECTION:NOTES:END -->\n';
  byHand(project, [[`The change.\n${end('HB_SCOPE')}`, 'The change.']], 'DH-1');
  byHand(project, [[`The change.\n${end('HB_SCOPE')}`, 'The change.'], [end('HB_EXCLUDED'), `${end('HB_EXCLUDED')}\n${end('HB_SCOPE')}`]], 'DH-2');
  byHand(project, [[`1. Build it\n${end('PLAN')}\n`, `1. Build it\n\n${notes}${end('PLAN')}\n`]], 'DH-3');
  for (const [id, key, part] of [['DH-1', 'scope', 'Scope'], ['DH-2', 'scope', 'Excluded'], ['DH-3', 'plan', 'Implementation Notes']]) {
    task(project, ['save', id], { as: CO });
    const tip = ledgerTip(remote);
    const res = edit(project, { [key]: 'New text.' }, { id });
    assert.equal(res.status, 1, `${id}: ${res.stdout}`);
    assert.match(res.stderr, new RegExp(`${part}[^;]*; nothing was written.*To repair it: .*hb task save ${id}`), id);
    assert.equal(ledgerTip(remote), tip, id);
  }
});

// DH-2860: without its start marker a section reads as empty, and an edit put a second copy of it at the end of the card.
test('an edit of a card whose section lost its start marker is refused and names the section', () => {
  const { project, remote } = fixtures.tasks(3);
  const marker = (name, side) => `<!-- SECTION:${name}:${side} -->\n`;
  byHand(project, [[marker('HB_SCOPE', 'BEGIN'), '']], 'DH-1');
  byHand(project, [[marker('HB_SCOPE', 'BEGIN'), ''], [marker('HB_SCOPE', 'END'), '']], 'DH-2');
  for (const [id, key] of [['DH-1', 'scope'], ['DH-1', 'excluded'], ['DH-2', 'scope']]) {
    if (key === 'scope') task(project, ['save', id], { as: CO });
    const tip = ledgerTip(remote);
    const res = edit(project, { [key]: 'New text.' }, { id });
    assert.equal(res.status, 1, `${id} ${key}: ${res.stdout}`);
    assert.match(res.stderr, new RegExp(`Scope[^;]*; nothing was written.*To repair it: .*hb task save ${id}`), `${id} ${key}`);
    assert.equal(ledgerTip(remote), tip, `${id} ${key}`);
  }
  // A card that never had the section, not even its heading, still takes it.
  const file = taskPath(project, 'DH-3');
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(/## Scope\n[\s\S]*?<!-- SECTION:HB_SCOPE:END -->\n/, ''));
  task(project, ['save', 'DH-3'], { as: CO });
  passed(edit(project, { scope: 'New text.' }, { id: 'DH-3' }));
  assert.equal(onLedger(remote, 'DH-3').split('## Scope').length, 2);
});

test("a reviewer's words put in by the PO with one command need no second check", () => {
  const { project } = fixtures.tasks(2);
  for (const [id, as] of [['DH-1', PO], ['DH-2', CO]]) {
    const findings = [{ id: 'F1', severity: 'should', text: 'say which page' }];
    task(project, ['record', id, 'grill', '--file', writeJsonFile(tmp(), 'g.json', { findings })], { as: 'codex:rev', env: { HB_SESSION: 's-rev' } });
    passed(edit(project, { scope: 'The start page.' }, { id, as }));
  }
  const ready = (id) => run(project, ['ready', id, '--channel', 'chat: approved'], { as: PO });
  passed(ready('DH-1'));
  assert.equal(stageOf(project, 'DH-1'), 'READY');
  const refused = ready('DH-2');
  assert.equal(refused.status, 1, refused.stdout);
  assert.match(refused.stderr, /has no recheck/);
});
