// DH-2843: hb task list reads finished (DONE or CLOSED) tasks from the store hb brief and the start screen share, and
// fills it for them. Every case runs the command itself, in-process.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { commonDir } from '../components/backlog/lib/cache.mjs';
import { advance, git, link, makeReady, run, setup, snapshot, task, taskPath } from './backlog-helpers.mjs';

const NOW = '2000-01-01T00:00:00.000Z';
const COORD = 'claude:coord';
const PO = 'human:robert';
const OPEN = ['DH-5', 'DH-6'];
const FINISHED = ['DH-1', 'DH-2', 'DH-3', 'DH-4'];
const LISTS = [[], ['--all'], ['--closed'], ['--status', 'DONE,CLOSED']];

// DH-1 DONE with its own goal fit; DH-2 DONE with only the goal fit of DH-3, its parent; DH-4 CLOSED after a requested new
// refinement; DH-5 open and depending on DH-1; DH-6 open. The branches of the DONE tasks are merged into main.
const fixture = () => snapshot('list ended tasks', () => {
  const p = setup(6);
  const { project } = p;
  link(project, 'DH-2', 'DH-3');
  const file = taskPath(project, 'DH-5');
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('dependencies: []', 'dependencies:\n  - DH-1'));
  task(project, ['save', 'DH-5', '--json'], { as: COORD });
  for (const id of ['DH-1', 'DH-3']) task(project, ['goal-fit', id, 'yes', 'G1: wait less'], { as: COORD });
  for (const id of ['DH-1', 'DH-2']) {
    makeReady(project, id);
    task(project, ['claim', id], { as: 'codex:w1' });
    advance(project, id, 'DONE');
    git(project, 'merge', '-q', '-s', 'ours', '-m', `merge ${id}`, `origin/hb/task/${id}`);
    git(project, 'push', '-q', 'origin', 'main');
  }
  task(project, ['scope-change', 'DH-4', '--reason', 'rethink', '--regrill', '--channel', 'chat: rethink'], { as: PO });
  task(project, ['close', 'DH-4', '--kind', 'obsolete', '--reason', 'No longer needed.'], { as: PO });
  return p;
}).project;

const read = (project, args, { as, env } = {}) => {
  const res = run(project, [...args, '--no-fetch', '--now', NOW], { as, env });
  assert.equal(res.status, 0, res.stderr);
  return res.stdout;
};
const lists = (project, env) => LISTS.flatMap((form) => [read(project, ['list', ...form], { env }), read(project, ['list', ...form, '--json'], { env })]);
const storeFiles = (project) => {
  const root = path.join(commonDir(project), 'hb/cache');
  return (fs.existsSync(root) ? fs.readdirSync(root) : []).map((d) => path.join(root, d, 'brief-ended.json')).filter((f) => fs.existsSync(f));
};
const dropStore = (project) => { for (const f of storeFiles(project)) fs.rmSync(f); };
// The lists worked out from scratch: no stored file, and a read-only cache that writes none.
const scratch = (project) => { dropStore(project); return lists(project, { HB_TASK_CACHE: 'read' }); };
const change = (project) => task(project, ['lesson', 'a change of the backlog', '--task', 'DH-6'], { as: COORD });

// The ids `fn` works out: deriveTask puts each result, the only values with an id and gates, into a Map memo.
function workedOut(fn) {
  const ids = new Set();
  const { set } = Map.prototype;
  Map.prototype.set = function (key, value) {
    if (value?.id === key && Array.isArray(value.gates)) ids.add(key);
    return set.call(this, key, value);
  };
  try { fn(); } finally { Map.prototype.set = set; }
  return [...ids].sort();
}

// The tasks whose receipts `fn` parses.
function parsed(fn) {
  const ids = new Set();
  const { parse } = JSON;
  JSON.parse = function (...args) {
    const value = parse.apply(this, args);
    if (value?.task && value.type && value.actor) ids.add(value.task);
    return value;
  };
  try { fn(); } finally { JSON.parse = parse; }
  return [...ids].sort();
}

test('a second list works out only the open tasks', () => {
  const project = fixture();
  dropStore(project);
  assert.deepEqual(workedOut(() => read(project, ['list'])), [...FINISHED, ...OPEN]);
  for (const form of LISTS) assert.deepEqual(workedOut(() => read(project, ['list', ...form])), OPEN);
  change(project);
  assert.deepEqual(workedOut(() => read(project, ['list'])), OPEN);
  dropStore(project);
  read(project, ['list']);
  assert.deepEqual(workedOut(() => read(project, ['start'], { as: COORD })), OPEN);
});

test('a second list and start read the receipts of no finished task', () => {
  const project = fixture();
  read(project, ['list']);
  change(project);
  for (const [args, as] of [[['list', '--all']], [['start']], [['start'], COORD]]) {
    const ids = parsed(() => read(project, args, { as }));
    assert.ok(ids.includes('DH-6'), `${args.join(' ')} parses the receipts of an open task`);
    assert.deepEqual(ids.filter((id) => FINISHED.includes(id)), [], `${args.join(' ')} ${as ?? ''}`);
  }
});

test('the lists are the same with an empty, a filled and a damaged store', () => {
  const project = fixture();
  // A worked-out list, then the lists from each state of the store.
  const same = () => {
    const filled = lists(project);
    const want = scratch(project);
    assert.deepEqual(filled, want);
    assert.deepEqual(storeFiles(project), [], 'a read-only cache writes no store');
    assert.deepEqual(lists(project), want);
    assert.deepEqual(lists(project), want);
    return Object.fromEntries(JSON.parse(want[3]).tasks.map((t) => [t.id, t]));
  };
  let rows = same();
  assert.deepEqual(FINISHED.map((id) => [id, rows[id].stage, rows[id].goalFit, !!rows[id].regrill, rows[id].coordinator]), [
    ['DH-1', 'DONE', true, false, COORD], ['DH-2', 'DONE', true, false, COORD], ['DH-3', 'DONE', true, false, null], ['DH-4', 'CLOSED', false, true, COORD]]);

  const want = lists(project);
  for (const damaged of ['{not json', '{"common":1,"entries":[]}']) {
    const [file, ...more] = storeFiles(project);
    assert.ok(file && !more.length, 'a list writes the store');
    fs.writeFileSync(file, damaged);
    assert.deepEqual(lists(project), want);
  }

  task(project, ['reopen', 'DH-4', '--channel', 'chat: bring it back'], { as: PO });
  rows = same();
  assert.equal(rows['DH-4'].stage, 'REFINING');

  const file = taskPath(project, 'DH-3');
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(/^coordinator:.*$/m, 'coordinator: claude:other'));
  task(project, ['save', 'DH-3', '--json'], { as: PO });
  rows = same();
  assert.equal(rows['DH-2'].goalFit, false, "a parent with another coordinator no longer lends its record");
});
