// The word `taskSize` (DH-2820): a project, or one task's card, says small or large, and the size advice, the drafter's
// aims and the fast lane follow it.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { setField } from '../components/backlog/lib/format.mjs';
import { mergeCard } from '../components/backlog/lib/merge-card.mjs';
import { childTask } from '../components/backlog/lib/split.mjs';
import { git, importCommits, setup, snapshot, task, taskPath, tmp, writeJsonFile } from './backlog-helpers.mjs';
// Cases here change the ledger on the remote outside the project and read it at once, so no read may reuse a fetch (DH-1251).
process.env.HB_FETCH_WINDOW = '0';

const PO = 'human:robert', COORD = 'claude:coord', BUILDER = 'codex:w1', REVIEWER = 'claude:reviewer';
const SMALL = { maxFiles: 3, maxLines: 300, maxSupportFiles: 6, maxSupportLines: 600 };
const LARGE = { maxFiles: 10, maxLines: 900, maxSupportFiles: 18, maxSupportLines: 1800 };

const read = (project) => fs.readFileSync(taskPath(project, 'DH-1'), 'utf8').replace(/\r\n/g, '\n');
const save = (project, text, as = COORD, fail = false) => {
  const before = read(project);
  fs.writeFileSync(taskPath(project, 'DH-1'), text);
  const said = task(project, ['save', 'DH-1'], { as, fail });
  if (fail) fs.writeFileSync(taskPath(project, 'DH-1'), before);
  return said;
};
const withCriteria = (text, count) => text.replace(/(<!-- AC:BEGIN -->\n)[\s\S]*?(\n<!-- AC:END -->)/,
  (_, open, close) => `${open}${Array.from({ length: count }, (_x, i) => `- [ ] #${i + 1} Part ${i + 1} works`).join('\n')}${close}`);
const word = (project, value) => task(project, ['set', 'taskSize', value], { as: PO });
const select = (project, options = {}) => task(project, ['fast-lane', 'DH-1', '--attest', 'observable'], { as: COORD, ...options });
const status = (project) => task(project, ['status', 'DH-1', '--json']);

// One refined task with `count` criteria in a project whose fast lane is on; built once per count, copied per case.
const fixture = (count) => snapshot(`task size ${count}`, () => {
  const p = setup(1);
  task(p.project, ['set', 'fastLane', '{"enabled":true}'], { as: PO });
  save(p.project, withCriteria(read(p.project), count));
  return p;
});

// Approves and claims DH-1, commits `files` source files of `lines` lines each and records the run and its review.
function reviewed(project, files, lines) {
  task(project, ['ready', 'DH-1', '--channel', 'approved'], { as: PO });
  task(project, ['claim', 'DH-1'], { as: BUILDER });
  git(project, 'fetch', '-q', 'origin');
  git(project, 'checkout', '-q', '-B', 'work-DH-1', 'origin/hb/task/DH-1');
  fs.mkdirSync(path.join(project, 'src'), { recursive: true });
  for (let i = 1; i <= files; i++) fs.writeFileSync(path.join(project, `src/part-${i}.txt`), 'line\n'.repeat(lines));
  git(project, 'add', 'src');
  git(project, 'commit', '-qm', 'work on DH-1');
  git(project, 'push', '-q', 'origin', 'HEAD:refs/heads/hb/task/DH-1');
  git(project, 'fetch', '-q', 'origin');
  const head = git(project, 'rev-parse', 'HEAD');
  task(project, ['record', 'DH-1', 'run', '--file', writeJsonFile(tmp(), 'run.json', { run: 'example', head, verdict: 'pass', claimant: BUILDER, role: 'implementer' })], { as: BUILDER });
  task(project, ['record', 'DH-1', 'review', '--file', writeJsonFile(tmp(), 'review.json', { base: status(project).batchBaseline, head, findings: [] })], { as: REVIEWER });
}

test('one word sets the limits that hb brief shows, and only small and large are words', () => {
  const { project } = fixture(1);
  const line = () => task(project, ['brief']).split('\n').find((l) => l.includes('fast lane:')).trim();
  word(project, 'large');
  assert.equal(line(), 'fast lane: enabled; task size large, up to 8 criteria; source maxFiles 10, maxLines 900; support (tests and docs) maxSupportFiles 18, maxSupportLines 1800');
  assert.match(task(project, ['set', 'taskSize', 'medium'], { as: PO, fail: true }), /taskSize must be small or large/);
  assert.match(task(project, ['set', 'taskSize', 'small'], { as: BUILDER, fail: true }), /codex:w1 may not change taskSize/);
  // A number in fastLane stays a stricter limit under large, and today's maximum of each stays the highest it may name.
  task(project, ['set', 'fastLane', '{"enabled":true,"maxFiles":2}'], { as: PO });
  assert.match(line(), /source maxFiles 2, maxLines 900;/);
  assert.match(task(project, ['set', 'fastLane', '{"enabled":true,"maxFiles":4}'], { as: PO, fail: true }), /invalid fast lane limits/);
});

test('under large a task with 8 criteria takes the lane up to the attested change of 5 files and 500 lines', () => {
  const { project } = fixture(8);
  assert.match(select(project, { fail: true }), /one to three nonempty acceptance criteria are required/);
  word(project, 'large');
  select(project);
  reviewed(project, 5, 100);
  const { digest, source } = task(project, ['fast-lane-diff', 'DH-1', '--json']);
  assert.deepEqual(source, { files: 5, lines: 500 });
  task(project, ['fast-lane-diff', 'DH-1', '--attest', 'eligible', '--digest', digest], { as: COORD });
  const { fastLane } = status(project);
  assert.deepEqual([fastLane.eligible, fastLane.limits], [true, LARGE]);
});

test('under small the change of 5 files and 500 lines is refused', () => {
  const { project } = fixture(3);
  select(project);
  reviewed(project, 5, 100);
  assert.match(task(project, ['fast-lane-diff', 'DH-1'], { fail: true }), /source cap of 3 files and 300 lines/);
});

test('9 criteria are above the lane of a large task, by hand and by signs', () => {
  const { project } = fixture(9);
  word(project, 'large');
  task(project, ['set', 'fastLane', '{"enabled":true,"auto":true}'], { as: PO });
  assert.match(select(project, { fail: true }), /one to eight nonempty acceptance criteria are required/);
  assert.match(task(project, ['fast-lane', 'DH-1', '--attest', 'signs'], { as: COORD, fail: true }), /one to eight nonempty acceptance criteria are required/);
  save(project, withCriteria(read(project), 8));
  task(project, ['fast-lane', 'DH-1', '--attest', 'signs'], { as: COORD });
  assert.deepEqual(status(project).fastLane.limits, LARGE);
});

test('a later word never widens a selected task, and a new selection before the claim takes it', () => {
  const { project } = fixture(3);
  select(project);
  task(project, ['ready', 'DH-1', '--channel', 'approved'], { as: PO });
  const before = status(project);
  word(project, 'large');
  assert.match(save(project, setField(read(project), 'taskSize', 'large'), BUILDER, true), /codex:w1 may not change taskSize of DH-1/);
  save(project, setField(read(project), 'taskSize', 'large'));
  const after = status(project);
  assert.deepEqual([after.stage, after.version, after.fastLane.limits], ['READY', before.version, SMALL]);
  select(project);
  assert.deepEqual(status(project).fastLane.limits, LARGE);
  task(project, ['claim', 'DH-1'], { as: BUILDER });
  assert.match(select(project, { fail: true }), /before the task is claimed/);
  word(project, 'small');
  save(project, setField(read(project), 'taskSize', 'small'));
  assert.deepEqual(status(project).fastLane.limits, LARGE);
});

test('the word on a card wins over the project, in the brief and in status alike', () => {
  const { project } = fixture(8);
  assert.match(save(project, setField(read(project), 'taskSize', 'huge'), COORD, true), /taskSize must be small or large/);
  const offered = () => [status(project).fastLaneProposal.eligible, task(project, ['brief', '--json']).decisions.some((d) => d.kind === 'fast-lane')];
  assert.deepEqual(offered(), [false, false]);
  save(project, setField(read(project), 'taskSize', 'large'));
  assert.deepEqual(offered(), [true, true]);
  assert.match(save(project, read(project).replace(/^taskSize:.*\n/m, ''), BUILDER, true), /codex:w1 may not change taskSize of DH-1/);
  word(project, 'large');
  save(project, setField(read(project), 'taskSize', 'small'), PO);
  assert.deepEqual(offered(), [false, false]);
});

test('a drafted text cannot choose the word: a groomed card keeps its own and a split child takes its parent\'s', () => {
  const { project } = fixture(1);
  const card = read(project), large = setField(card, 'taskSize', 'large');
  const wordOf = (text) => text.match(/^taskSize: *(.*)$/m)?.[1] ?? '';
  assert.equal(wordOf(mergeCard(card, card, large)), '');
  assert.equal(wordOf(mergeCard(large, large, card)), 'large');
  const child = (draft, parentRaw) => wordOf(childTask(draft, { id: 'DH-2', parent: 'DH-1', ordinal: 2, ids: ['DH-2'], parentRaw }).text);
  assert.match(child(large, card), /^(''|"")?$/);
  assert.equal(child(card, large), 'large');
  assert.equal(child(card, card), '');
});

test('the size advice and the aims of the draft follow the word, and a project\'s own number only lowers them', () => {
  const { project, remote } = fixture(8);
  const advice = () => task(project, ['groom', '--json']).findings.some((f) => f.rule === 'task-checks');
  const aims = () => task(project, ['show', 'DH-1', '--json']).size.aims;
  assert.equal(advice(), true);
  assert.deepEqual(aims(), { taskSize: 'small', criteria: 5, checks: 10, splitAbove: 6 });
  word(project, 'large');
  assert.equal(advice(), false);
  assert.deepEqual(aims(), { taskSize: 'large', criteria: 8, checks: 20, splitAbove: 8 });
  const settings = (own) => importCommits(remote, 'refs/heads/hb/backlog', [{ files: { 'hb.json': JSON.stringify({ taskSize: 'large', ...own }) } }]);
  settings({ maxTaskCriteria: 5 });
  assert.equal(advice(), true);
  assert.deepEqual(aims(), { taskSize: 'large', criteria: 5, checks: 20, splitAbove: 8 });
  // A higher number moves only the advice, and null only turns it off.
  settings({ maxTaskCriteria: 12, maxTaskChecks: null });
  assert.deepEqual(aims(), { taskSize: 'large', criteria: 8, checks: 20, splitAbove: 8 });
  settings({});
  save(project, withCriteria(read(project), 9));
  assert.equal(advice(), true);
});
