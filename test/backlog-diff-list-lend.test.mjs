// DH-2348: a new script version takes the delivered-diff (`d`) answers and the file lists of another version's folder
// only when that folder's read mark (`read-code`, the hash of ledger.mjs and fast-lane.mjs) equals its own.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import cp from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { deserialize, serialize } from 'node:v8';
import { fileURLToPath } from 'node:url';
import { syncBuiltins } from './runtime-fakes.cjs';
import { commonDir, readAnswers } from '../components/backlog/lib/cache.mjs';
import * as taskScript from '../components/backlog/task.mjs';
import { advance, run, setup, snapshot, task, tmp } from './backlog-helpers.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT = path.join(HERE, '../components/backlog');
const READ_FILE = 'read-code';
const ARGS = ['list', '--json', '--no-fetch'];
// Only a command that shows the delivered diff works it out (DH-3124); the list leaves it out.
const STATUS = ['status', 'DH-1', '--json', '--no-fetch'];
const READS = ['ls-tree', 'log', 'cat-file'];
// A `d` answer no git read gives, so finding it in the new folder shows it was taken from the sibling.
const PLANTED = { [`d:${'3'.repeat(40)}:${'4'.repeat(40)}`]: { stats: 'planted\0', digest: '5'.repeat(64) } };

// A fast-lane task delivered to DONE, so its status shows its delivered diff (state.mjs, fastLaneDiff).
const delivered = () => snapshot('diff-list-lend', () => {
  const p = setup(1);
  const coord = { as: 'claude:coord' };
  task(p.project, ['set', 'fastLane', '{"enabled":true}'], { as: 'human:robert' });
  task(p.project, ['fast-lane', 'DH-1', '--attest', 'observable'], coord);
  task(p.project, ['ready', 'DH-1', '--channel', 'approved'], { as: 'human:robert' });
  task(p.project, ['claim', 'DH-1'], { as: 'codex:w1' });
  advance(p.project, 'DH-1', 'VERIFY');
  const { digest } = task(p.project, ['fast-lane-diff', 'DH-1', '--json']);
  task(p.project, ['fast-lane-diff', 'DH-1', '--attest', 'eligible', '--digest', digest], coord);
  advance(p.project, 'DH-1', 'DONE');
  return p;
});
const cacheRoot = (p) => path.join(commonDir(p), 'hb/cache');
const versionDir = (p) => path.join(cacheRoot(p), fs.readdirSync(cacheRoot(p)).find((d) => !/^0+$/.test(d)));
const answersOf = (dir) => JSON.parse(fs.readFileSync(path.join(dir, 'answers.json'), 'utf8'));
const lists = (dir) => fs.readdirSync(dir).filter((f) => /^files-[0-9a-f]+\.bin$/.test(f)).sort();

// Runs the task script in this process; returns what it printed and the git commands it started.
function counted(project, args) {
  const cmds = [];
  const original = cp.spawnSync;
  cp.spawnSync = function spawnSync(command, a, options) {
    if (command === 'git') cmds.push(a[0]);
    return original.call(this, command, a, options);
  };
  syncBuiltins();
  let res;
  try { res = run(project, args); } finally { cp.spawnSync = original; syncBuiltins(); }
  assert.equal(res.status, 0, res.stderr);
  return { out: res.stdout, cmds };
}
// A status names the moment it was read; the rest is what two of them share.
const shown = ({ out }) => ({ ...JSON.parse(out), now: null });
const count = (cmds, name) => cmds.filter((c) => c === name).length;

// The project after a first list and a first status of its task with a cold cache: its own version folder, answers, file
// lists and what both printed.
function warmed() {
  const { project } = delivered();
  fs.rmSync(cacheRoot(project), { recursive: true, force: true });
  const first = counted(project, ARGS);
  const status = counted(project, STATUS);
  const own = versionDir(project);
  const answers = answersOf(own);
  assert.ok(Object.keys(answers).some((k) => k.startsWith('d:')), 'the fixture asks delivered-diff answers');
  assert.ok(count(status.cmds, 'diff') > 0, 'the cold status diffs with git');
  assert.ok(lists(own).length > 0, 'the cold list stores a file list');
  assert.ok(READS.some((c) => first.cmds.includes(c)), 'the cold list reads the ledger with git');
  return { project, own, answers, lists: lists(own), want: first.out, status: shown(status) };
}

// Moves the version folder aside as another script version's, with `mark` as its read-code file (none when null).
function asSibling({ project, own, answers }, mark) {
  const other = path.join(cacheRoot(project), '0'.repeat(64));
  fs.renameSync(own, other);
  fs.rmSync(path.join(other, READ_FILE), { force: true });
  if (mark !== null) fs.writeFileSync(path.join(other, READ_FILE), mark);
  fs.writeFileSync(path.join(other, 'answers.json'), JSON.stringify({ ...answers, ...PLANTED }));
  for (const f of fs.readdirSync(other).filter((f) => f.startsWith('result-'))) fs.rmSync(path.join(other, f));
  return other;
}
const ownMark = () => `${taskScript.readMark?.(SCRIPT)}\n`;

describe('delivered-diff answers and file lists lent between script versions (DH-2348)', () => {
  test('a new version whose sibling has an equal read mark takes its d answers and starts no git diff for them', () => {
    const state = warmed();
    asSibling(state, ownMark());
    const next = counted(state.project, STATUS);
    assert.deepEqual(shown(next), state.status);
    assert.equal(count(next.cmds, 'diff'), 0);
    const kept = answersOf(versionDir(state.project));
    for (const [k, v] of Object.entries({ ...state.answers, ...PLANTED })) if (k.startsWith('d:')) assert.deepEqual(kept[k], v, k);
    // The new folder holds its own read mark, written when it was created.
    assert.equal(fs.readFileSync(path.join(versionDir(state.project), READ_FILE), 'utf8'), ownMark());
  });

  test('a new version whose sibling has an equal read mark reads that sibling\'s listed commit with no ls-tree, log or cat-file', () => {
    const state = warmed();
    asSibling(state, ownMark());
    const next = counted(state.project, ARGS);
    assert.equal(next.out, state.want);
    assert.deepEqual(next.cmds.filter((c) => READS.includes(c)), []);
    assert.deepEqual(lists(versionDir(state.project)), state.lists);
  });

  test('a sibling with another read mark, no read-code file or a file list of another format lends neither d answers nor file lists', () => {
    for (const [name, mark] of [['another read mark', `${'f'.repeat(64)}\n`], ['no read-code file', null]]) {
      const state = warmed();
      asSibling(state, mark);
      const next = counted(state.project, STATUS);
      assert.deepEqual(shown(next), state.status, name);
      assert.ok(count(next.cmds, 'diff') > 0, `${name}: diffs are worked out with git again`);
      assert.ok(READS.some((c) => next.cmds.includes(c)), `${name}: the ledger is read with git again`);
      const kept = answersOf(versionDir(state.project));
      assert.deepEqual(Object.keys(PLANTED).filter((k) => k in kept), [], name);
    }
    const state = warmed();
    const other = asSibling(state, ownMark());
    for (const f of lists(other)) {
      const l = deserialize(fs.readFileSync(path.join(other, f)));
      fs.writeFileSync(path.join(other, f), serialize({ ...l, format: 99 }));
    }
    const next = counted(state.project, ARGS);
    assert.equal(next.out, state.want, 'another format');
    assert.ok(READS.some((c) => next.cmds.includes(c)), 'another format: the ledger is read with git again');
    for (const f of lists(versionDir(state.project))) assert.notEqual(deserialize(fs.readFileSync(path.join(versionDir(state.project), f))).format, 99, f);
  });

  // DH-2852: a report reads the backlog without writing; its own version has no folder yet, and it makes none.
  test('a report of a new version takes the d answers of a sibling with an equal read mark only, and writes nothing', () => {
    for (const [mark, lends] of [[ownMark(), true], [`${'f'.repeat(64)}\n`, false]]) {
      const state = warmed();
      const other = asSibling(state, mark);
      // The report shows no delivered diff, so the lending is asked of the reader of answers that it loads with (DH-3124).
      const report = counted(state.project, ['report', '--json']);
      assert.equal(count(report.cmds, 'diff'), 0);
      const answers = readAnswers(commonDir(state.project), path.basename(state.own), undefined, undefined, ownMark().trim());
      for (const [k, v] of Object.entries(PLANTED)) assert.deepEqual(answers.answer(k), lends ? v : undefined, `${lends ? 'an equal' : 'another'} read mark`);
      assert.deepEqual(fs.readdirSync(cacheRoot(state.project)), [path.basename(other)]);
    }
  });

  test('in a copy of the script folder, altering lib/ledger.mjs or lib/fast-lane.mjs changes the read mark, and altering another file of the folder does not', () => {
    const readMark = taskScript.readMark;
    assert.equal(typeof readMark, 'function', 'task.mjs exports readMark');
    const copy = (change) => {
      const dir = path.join(tmp(), 'backlog');
      fs.cpSync(SCRIPT, dir, { recursive: true });
      if (change) fs.appendFileSync(path.join(dir, change), '// changed\n');
      return readMark(dir);
    };
    const same = readMark(SCRIPT);
    assert.match(same, /^[0-9a-f]{64}$/);
    assert.equal(copy(null), same);
    for (const f of ['lib/ledger.mjs', 'lib/fast-lane.mjs']) assert.notEqual(copy(f), same, f);
    for (const f of ['task.mjs', 'lib/cache.mjs', 'lib/state.mjs', 'lib/format.mjs']) assert.equal(copy(f), same, f);
  });
});
