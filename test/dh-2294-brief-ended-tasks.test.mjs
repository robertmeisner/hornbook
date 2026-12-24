// DH-2294: hb brief keeps the state of finished (DONE or CLOSED) tasks between calls and works one out again only when
// something that decides it changed. The counting cases call briefOf in-process on a model built from the project's
// ledger, so the memo deriveTask writes to shows which tasks were worked out; the other cases run the brief command.
import { before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { briefOf } from '../components/backlog/task.mjs';
import { commonDir, openCache } from '../components/backlog/lib/cache.mjs';
import { leaseOf } from '../components/backlog/lib/groom.mjs';
import { clearRefs, pointReader, readLedger, refs, tip } from '../components/backlog/lib/ledger.mjs';
import { asker, buildModel, countedReceipts, deriveTask, ended } from '../components/backlog/lib/state.mjs';
import { advance, git, link, makeReady, setup, snapshot, task, taskPath, tmp, writeJsonFile } from './backlog-helpers.mjs';

process.env.HB_FETCH_WINDOW = '0';
const NOW = '2000-01-01T00:00:00.000Z';
// The store module is absent before DH-2294; its absence reads as no store, so the counting cases show the change itself.
const endedStore = await import('../components/backlog/lib/brief-ended.mjs').then((m) => m.endedStore, () => () => undefined);

// DH-1 and DH-2 DONE, DH-3 CLOSED, DH-6 a parent of DH-2 and DH-3, DH-4 open and depending on DH-1, DH-5 open.
const fixture = () => snapshot('brief ended tasks', () => {
  const p = setup(6);
  const { project } = p;
  for (const id of ['DH-2', 'DH-3']) link(project, id, 'DH-6');
  const file = taskPath(project, 'DH-4');
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('dependencies: []', 'dependencies:\n  - DH-1'));
  task(project, ['save', 'DH-4', '--json'], { as: 'claude:coord' });
  for (const id of ['DH-1', 'DH-2']) {
    makeReady(project, id);
    task(project, ['claim', id], { as: 'codex:w1' });
    advance(project, id, 'DONE');
  }
  task(project, ['close', 'DH-3', '--kind', 'obsolete', '--reason', 'No longer needed.'], { as: 'human:robert' });
  return p;
});

// The project's ledger as the task script loads it, with `memo` as the memo deriveTask writes to.
function load(project, memo = new Map()) {
  clearRefs();
  const commit = tip(project);
  const snap = readLedger(project, commit, null);
  const files = new Map(snap.files.map(([p, , c]) => [p, c]));
  const model = buildModel(files, new Map(snap.order.map(([p, index, c]) => [p, { index, commit: c }])));
  Object.assign(model, { files, commit, now: NOW, root: project, refs: refs(project), ask: asker(project), point: pointReader(project), memo });
  model.derived = (id) => deriveTask(model, id, { repo: project, memo });
  model.lease = (id) => { const { valid, legacy } = countedReceipts(model, id); return leaseOf(model.receipts.get(id) ?? [], valid, legacy, model.hb, NOW); };
  return model;
}
const store = (project) => endedStore(openCache(commonDir(project), 'dh-2294-test', null));
// One brief with the store; returns it and the ids deriveTask worked out.
function counted(project) {
  const memo = new Map();
  const brief = briefOf(load(project, memo), { ended: store(project) });
  return { brief, derived: [...memo.keys()].sort(), endedDerived: [...memo].filter(([, d]) => ended(d.stage)).map(([id]) => id).sort() };
}
const scratchBrief = (project) => briefOf(load(project));
const briefJson = (project, env = {}) => task(project, ['brief', '--json', '--no-fetch', '--now', NOW], { env });
const storeFiles = (project) => {
  const root = path.join(commonDir(project), 'hb/cache');
  return (fs.existsSync(root) ? fs.readdirSync(root) : []).map((d) => path.join(root, d, 'brief-ended.json')).filter((f) => fs.existsSync(f));
};

describe('DH-2294 hb brief remembers finished tasks', () => {
  before(() => { fixture(); });

  test('the fixture holds DONE, CLOSED and open tasks', () => {
    const { project } = fixture();
    const model = load(project);
    const stages = Object.fromEntries(['DH-1', 'DH-2', 'DH-3', 'DH-4', 'DH-5', 'DH-6'].map((id) => [id, model.derived(id).stage]));
    assert.deepEqual(stages, { 'DH-1': 'DONE', 'DH-2': 'DONE', 'DH-3': 'CLOSED', 'DH-4': 'REFINING', 'DH-5': 'REFINING', 'DH-6': 'DONE' });
  });

  test('a second brief derives no DONE or CLOSED task', () => {
    const { project } = fixture();
    counted(project);
    const second = counted(project);
    assert.deepEqual(second.endedDerived, []);
    // The open tasks are still worked out, the one that depends on a DONE task included.
    assert.deepEqual(second.derived, ['DH-4', 'DH-5']);
    assert.deepEqual(second.brief, scratchBrief(project));
  });

  test('a brief after the integration branch moves forward derives no DONE or CLOSED task', () => {
    const { project } = fixture();
    counted(project);
    git(project, 'checkout', '-q', 'main');
    fs.writeFileSync(path.join(project, 'later.txt'), 'later work\n');
    git(project, 'add', 'later.txt');
    git(project, 'commit', '-qm', 'later work lands');
    git(project, 'push', '-q', 'origin', 'main');
    const after = counted(project);
    assert.deepEqual(after.endedDerived, []);
    assert.deepEqual(after.brief, scratchBrief(project));
  });

  test('a brief without a command shows the usual line of the fast lane', () => {
    const { project } = fixture();
    assert.match(scratchBrief(project).text, /^ {2}fast lane: off \(fast lane is not configured\)$/m);
  });

  test('a brief from the store equals a brief from scratch', () => {
    const { project } = fixture();
    briefJson(project);
    const warm = briefJson(project);
    for (const f of storeFiles(project)) fs.rmSync(f, { force: true });
    assert.deepEqual(warm, briefJson(project));
  });

  test('a reopened or newly receipted task is derived again', () => {
    const { project } = fixture();
    counted(project);
    task(project, ['reopen', 'DH-3', '--channel', 'chat: bring it back'], { as: 'human:robert' });
    task(project, ['evidence', 'DH-1', '--file', writeJsonFile(tmp(), 'e.json', { seen: true })], { as: 'claude:coord' });
    const next = counted(project);
    assert.ok(next.derived.includes('DH-1') && next.derived.includes('DH-3'), next.derived.join(', '));
    assert.deepEqual(next.brief, scratchBrief(project));
  });

  test('the brief command keeps the store in its cache folder, and a read-only cache writes none', () => {
    const { project } = fixture();
    briefJson(project, { HB_TASK_CACHE: 'read' });
    assert.deepEqual(storeFiles(project), []);
    briefJson(project);
    assert.equal(storeFiles(project).length, 1);
    // A corrupt store counts as empty and never fails the brief.
    fs.writeFileSync(storeFiles(project)[0], '{not json');
    assert.deepEqual(briefJson(project), briefJson(project, { HB_TASK_CACHE: 'read' }));
  });
});
