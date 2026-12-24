// DH-2886: hb task sizes reads finished tasks from the store hb brief, the start screen and hb task list share, and with
// --counts fills it for them. Every case runs the command itself, in-process, and compares it with a report worked out
// from scratch.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { commonDir } from '../components/backlog/lib/cache.mjs';
import { statePath } from '../src/names.mjs';
import { writeJson } from '../src/util.mjs';
import { advance, commitOnTaskBranch, git, link, makeReady, run, setup, snapshot, task, taskPath, tmp, writeJsonFile } from './backlog-helpers.mjs';

const COORD = 'claude:coord';
const PO = 'human:robert';
const OPEN = ['DH-6'];
const FINISHED = ['DH-1', 'DH-2', 'DH-3', 'DH-4', 'DH-5'];
const TOKENS = { nodes: [{ node: 'review-r1', state: 'completed' }, { node: 'review-r2', state: 'completed' }] };
const record = (project, id, type, fields, as) => task(project, ['record', id, type, '--file', writeJsonFile(tmp(), `${type}.json`, fields)], { as });

// DH-1 DONE, its card with 15 checks, more than a small task's 10 and fewer than a large one's 40; DH-2 DONE, sent back and
// DONE again; DH-3 CLOSED; DH-4 split into DH-1 and DH-3; DH-5 DONE on the fast lane; DH-6 open.
const fixture = () => snapshot('sizes kept', () => {
  const p = setup(6);
  const { project } = p;
  for (const id of ['DH-1', 'DH-3']) link(project, id, 'DH-4');
  const file = taskPath(project, 'DH-1');
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('It works', Array.from({ length: 15 }, (_, i) => `Part ${i + 1} works.`).join(' ')));
  task(project, ['save', 'DH-1', '--json'], { as: COORD });
  for (const id of ['DH-1', 'DH-2']) {
    makeReady(project, id);
    task(project, ['claim', id], { as: 'codex:w1' });
  }
  advance(project, 'DH-1', 'DONE');
  const reviewedHead = commitOnTaskBranch(project, 'DH-2', 'src/dh-2/change.txt');
  record(project, 'DH-2', 'run', { run: 'run-tokens', head: reviewedHead, verdict: 'pass', claimant: 'codex:w1', role: 'implementer', tokens: TOKENS }, 'codex:w1');
  advance(project, 'DH-2', 'DONE');
  task(project, ['reject', 'DH-2', '--to', 'VERIFY', '--reason', 'check it again', '--channel', 'chat: no'], { as: PO });
  const [head, base] = ['HEAD', 'HEAD~1'].map((rev) => git(project, 'rev-parse', rev));
  record(project, 'DH-2', 'verify', { integrated: head, integration: 'main', range: { base, head }, reviewedHead, checks: [{ name: 'test', exitCode: 0 }] }, COORD);
  task(project, ['accept', 'DH-2', '--channel', 'chat: accepted'], { as: PO });
  task(project, ['close', 'DH-3', '--kind', 'obsolete', '--reason', 'No longer needed.'], { as: PO });
  task(project, ['set', 'fastLane', '{"enabled":true}'], { as: PO });
  task(project, ['fast-lane', 'DH-5', '--attest', 'observable'], { as: COORD });
  task(project, ['ready', 'DH-5', '--channel', 'approved'], { as: PO });
  task(project, ['claim', 'DH-5'], { as: 'codex:w1' });
  advance(project, 'DH-5', 'VERIFY');
  const { digest } = task(project, ['fast-lane-diff', 'DH-5', '--json']);
  task(project, ['fast-lane-diff', 'DH-5', '--attest', 'eligible', '--digest', digest], { as: COORD });
  advance(project, 'DH-5', 'DONE');
  return p;
}).project;

const sizes = (project, extra = [], env = {}) => {
  const res = run(project, ['sizes', ...extra], { env });
  assert.equal(res.status, 0, res.stderr);
  assert.equal(res.stderr, '');
  return res.stdout;
};
const counts = () => ['--counts', path.join(tmp(), 'counts.json')];
const storeFiles = (project) => {
  const root = path.join(commonDir(project), 'hb/cache');
  return (fs.existsSync(root) ? fs.readdirSync(root) : []).map((d) => path.join(root, d, 'brief-ended.json')).filter((f) => fs.existsSync(f));
};
// The one store a call with --counts leaves behind.
const filled = (project) => {
  sizes(project, counts());
  const [file, ...more] = storeFiles(project);
  assert.ok(file && !more.length, 'sizes --counts writes the store');
  return file;
};
const dropStore = (project) => { for (const f of storeFiles(project)) fs.rmSync(f); };
// The report as text and as JSON, with and without --counts.
const reports = (project, env) => [[], counts(), ['--json'], ['--json', ...counts()]].map((extra) => sizes(project, extra, env));
// The same reports worked out from scratch: no stored file, and a read-only cache that writes none.
const scratch = (project) => { dropStore(project); return reports(project, { HB_TASK_CACHE: 'read' }); };
// One more record on a finished task: a run whose tokens name two reviews.
const addRun = (project, id) => record(project, id, 'run', { run: `run-more-${id}`, head: git(project, 'rev-parse', `origin/hb/task/${id}`), verdict: 'pass', claimant: 'codex:w1', role: 'implementer', tokens: TOKENS }, 'codex:w1');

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

test('a second sizes --counts works out only the changed finished task and the open ones', () => {
  const project = fixture();
  dropStore(project);
  const args = counts();
  assert.deepEqual(workedOut(() => sizes(project, args)), [...FINISHED, ...OPEN]);
  addRun(project, 'DH-5');
  assert.deepEqual(workedOut(() => sizes(project, args)), ['DH-5', ...OPEN]);
  assert.deepEqual(workedOut(() => sizes(project, args)), OPEN);
});

test('hb start fills the store for sizes, and sizes without --counts reads it and writes nothing', () => {
  const project = fixture();
  dropStore(project);
  task(project, ['start'], { as: COORD });
  const [file] = storeFiles(project);
  addRun(project, 'DH-5');
  const before = fs.readFileSync(file, 'utf8');
  assert.deepEqual(workedOut(() => sizes(project)), ['DH-5', ...OPEN]);
  assert.equal(fs.readFileSync(file, 'utf8'), before);
});

test('the report is the same with and without the kept store after each change', () => {
  const project = fixture();
  let last = null;
  // The reports from the store of the state before the change, against those worked out from scratch; the store is then
  // filled again for the next change. Returns the rows by id.
  const same = () => {
    const kept = reports(project);
    const want = scratch(project);
    assert.deepEqual(kept, want);
    assert.equal(want[0], want[1]);
    assert.equal(want[2], want[3]);
    const { tasks } = JSON.parse(want[2]);
    assert.notDeepEqual(tasks, last, 'the change alters the report');
    last = tasks;
    sizes(project, counts());
    return Object.fromEntries(tasks.map((t) => [t.id, t]));
  };
  let rows = same();
  assert.deepEqual(Object.keys(rows), ['DH-1', 'DH-2', 'DH-4', 'DH-5']);
  assert.deepEqual([rows['DH-1'].checks, !!rows['DH-1'].finding], [15, true]);
  assert.deepEqual([rows['DH-1'].files, rows['DH-2'].files, rows['DH-4'].files, rows['DH-5'].files], [1, 1, null, 1]);
  assert.deepEqual([rows['DH-1'].reviewRounds, rows['DH-2'].reviewRounds], [null, 2]);

  task(project, ['set', 'taskLimits', '{"small":{"checks":20}}'], { as: PO });
  assert.equal(same()['DH-1'].finding, null);
  task(project, ['set', 'taskLimits', '{}'], { as: PO });
  assert.ok(same()['DH-1'].finding);
  writeJson(statePath(project, 'active.json'), { release: 'rel-1' });
  writeJson(statePath(project, 'releases', 'rel-1', 'release.json'), { id: 'rel-1', buildModels: { default: { model: 'claude-opus-5-5', class: 'frontier' } } });
  assert.equal(same()['DH-1'].finding, null);
  task(project, ['set', 'taskSize', 'small'], { as: PO });
  assert.ok(same()['DH-1'].finding);

  addRun(project, 'DH-5');
  assert.equal(same()['DH-5'].reviewRounds, 2);
  task(project, ['reject', 'DH-2', '--to', 'VERIFY', '--reason', 'not yet', '--channel', 'chat: no'], { as: PO });
  rows = same();
  assert.deepEqual(Object.keys(rows), ['DH-1', 'DH-4', 'DH-5']);
});

test('a damaged store gives the plain report', () => {
  const project = fixture();
  const file = filled(project);
  const want = scratch(project);
  for (const damaged of ['{not json', '{"common":1,"entries":[]}']) {
    fs.writeFileSync(file, damaged);
    assert.deepEqual(reports(project), want);
  }
});

test('a store whose entries lack the facts of a delivery, or hold others, gives the plain report and is filled again', () => {
  const project = fixture();
  const file = filled(project);
  const whole = JSON.parse(fs.readFileSync(file, 'utf8'));
  const want = scratch(project);
  const damage = [
    (e) => { assert.ok(e.task.delivery); delete e.task.delivery; },
    (e) => { e.task.delivery = { ...e.task.delivery, range: { base: 'x', head: '--output=y' } }; },
    (e) => { e.task.delivery = { ...e.task.delivery, groomRounds: 'many' }; },
  ];
  for (const change of damage) {
    const store = structuredClone(whole);
    for (const e of Object.values(store.entries)) change(e);
    fs.writeFileSync(file, JSON.stringify(store));
    assert.deepEqual(reports(project), want);
    assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), whole);
  }
});

test('a read-only cache gives the plain report and writes nothing', () => {
  const project = fixture();
  const file = filled(project);
  addRun(project, 'DH-5');
  const before = fs.readFileSync(file, 'utf8');
  const kept = reports(project, { HB_TASK_CACHE: 'read' });
  assert.equal(fs.readFileSync(file, 'utf8'), before);
  assert.deepEqual(kept, scratch(project));
});
