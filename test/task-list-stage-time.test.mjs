// DH-2879: each row of `hb task list --json` says since when its task is in the present stage (`stageSince`, the time of
// the receipt that opened it) and, for a paused task, when and why it was paused (`paused`), so the views of hb ui can
// show one age on every card. Expected times are read from the receipts themselves, never from the clock.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { advance, fixtures, git, makeReady, setup, link, refine, task, tmp, writeJsonFile } from './backlog-helpers.mjs';

const ROBERT = 'human:robert';
const COORD = 'claude:coord';
const rowOf = (project, id = 'DH-1') => task(project, ['list', '--all', '--json', '--no-fetch']).tasks.find((r) => r.id === id);
const receipts = (project, id = 'DH-1') => task(project, ['history', id, '--json', '--no-fetch']).history;
// The time of the newest receipt of a type, or of the first with `first`.
const timeOf = (project, type, { first = false, id = 'DH-1' } = {}) => {
  const found = receipts(project, id).filter((r) => r.type === type);
  return found.at(first ? 0 : -1)?.at ?? assert.fail(`no ${type} receipt`);
};
const reject = (project, to) => task(project, ['reject', 'DH-1', '--to', to, '--reason', 'not yet', '--channel', 'chat: no'], { as: ROBERT });
const review = (project) => {
  const { batchBaseline: base } = task(project, ['status', 'DH-1', '--json']);
  const head = git(project, 'rev-parse', 'origin/hb/task/DH-1');
  task(project, ['record', 'DH-1', 'review', '--file', writeJsonFile(tmp(), 'r.json', { base, head, findings: [] })], { as: 'claude:reviewer' });
};

test('a row gives the time of the receipt that opened each stage from READY to DONE, the same when it is read again', () => {
  const { project } = fixtures.ready();
  const at = (stage, type, options) => {
    for (const turn of ['first', 'second']) {
      const row = rowOf(project);
      assert.equal(row.stage, stage);
      assert.equal(row.stageSince, timeOf(project, type, options), `${stage}, ${turn} read: the time of its ${type}`);
      assert.equal(row.paused, null, `${stage}: not paused`);
    }
  };
  at('READY', 'po-decision');
  task(project, ['claim', 'DH-1'], { as: 'codex:w1' });
  at('IMPLEMENTING', 'claim');
  advance(project, 'DH-1', 'REVIEW');
  at('REVIEW', 'run', { first: true });
  advance(project, 'DH-1', 'VERIFY');
  at('VERIFY', 'review');
  review(project);
  at('VERIFY', 'review');
  advance(project, 'DH-1', 'ACCEPTANCE');
  at('ACCEPTANCE', 'verify');
  advance(project, 'DH-1', 'DONE');
  at('DONE', 'owner-decision');
});

test('an idea counts from its creation, refinement from its first draft or grill, and a parent has no time', () => {
  const { project } = setup(3);
  task(project, ['new', 'An idea'], { as: COORD });
  const created = task(project, ['show', 'DH-4', '--json']).meta.created_date;
  assert.equal(rowOf(project, 'DH-4').stage, 'IDEA');
  assert.equal(rowOf(project, 'DH-4').stageSince, `${created.replace(' ', 'T')}:00.000Z`);
  task(project, ['record', 'DH-1', 'grill', '--file', writeJsonFile(tmp(), 'g.json', { findings: [] })], { as: 'claude:reviewer' });
  const refining = rowOf(project);
  assert.equal(refining.stage, 'REFINING');
  assert.equal(refining.stageSince, receipts(project).find((r) => r.type === 'draft' || r.type === 'grill').at);
  link(project, 'DH-3', 'DH-2');
  assert.equal(rowOf(project, 'DH-2').stageSince ?? null, null, 'a parent has no stage of its own');
  assert.ok('stageSince' in rowOf(project, 'DH-2'), 'and the row says so');
});

test('a card filed complete stays an idea, and its refinement counts from the goal fit that began it, not from the filing', () => {
  const { project } = setup(1);
  const card = { title: 'Complete card', description: 'Does it.', scope: 'The change.', excluded: 'Rest.', acceptance: ['It works'], dod: ['Tests pass'], paths: ['src/zz'], environment: 'local', permissions: 'none' };
  task(project, ['new', '--batch', writeJsonFile(tmp(), 'b.json', [card]), '--po', ROBERT, '--owner', ROBERT, '--coordinator', COORD], { as: COORD });
  const filed = timeOf(project, 'draft', { id: 'DH-2' });
  assert.equal(rowOf(project, 'DH-2').stage, 'IDEA');
  task(project, ['goal-fit', 'DH-2', 'yes', 'G1: builders wait less'], { as: COORD });
  const fit = timeOf(project, 'goal-fit', { id: 'DH-2' });
  assert.notEqual(fit, filed, 'the two receipts have times of their own');
  const refining = () => { const { stage, stageSince } = rowOf(project, 'DH-2'); return { stage, stageSince }; };
  assert.deepEqual(refining(), { stage: 'REFINING', stageSince: fit });
  task(project, ['record', 'DH-2', 'grill', '--file', writeJsonFile(tmp(), 'g.json', { findings: [] })], { as: 'claude:reviewer' });
  assert.deepEqual(refining(), { stage: 'REFINING', stageSince: fit }, 'a later grill does not set it back');
});

test('a task imported in refinement has no time, as no receipt shows when that began', () => {
  const { project } = fixtures.tasks(0);
  const md = path.join(tmp(), 'b.md');
  fs.writeFileSync(md, '# B\n\n## DH-1: Old\n\n- **Outcome:** x.\n');
  task(project, ['migrate', md, '--stage', 'DH-1=REFINING', '--po', ROBERT, '--coordinator', COORD], { as: COORD });
  task(project, ['goal-fit', 'DH-1', 'yes', 'G1: builders wait less'], { as: COORD });
  const { stage, stageSince } = rowOf(project);
  assert.deepEqual({ stage, stageSince }, { stage: 'REFINING', stageSince: null });
});

test('a pause and a handover leave the time alone, and the row gives when and why the task was paused', () => {
  const { project } = fixtures.tasks(2);
  refine(project, 'DH-2', ROBERT, { po: COORD, owner: COORD, coordinator: COORD });
  const task2 = () => rowOf(project, 'DH-2');
  const before = task2().stageSince;
  assert.ok(before, 'the task has a time to keep');
  const authorization = { owner: ROBERT, delegate: COORD, roles: ['po', 'owner', 'coordinator'], tasks: ['DH-2'], words: 'Appoint claude:coord to po, owner and coordinator for DH-2.', source: 'owner chat 2026-12-09' };
  task(project, ['handover', 'DH-2', '--authorization', writeJsonFile(tmp(), 'authorization.json', authorization)], { as: COORD });
  assert.equal(task2().stageSince, before, 'a handover');
  makeReady(project, 'DH-1');
  const ready = rowOf(project).stageSince;
  task(project, ['pause', 'DH-1', '--reason', 'waits for the print shop'], { as: ROBERT });
  const first = timeOf(project, 'checkpoint');
  assert.equal(rowOf(project).stageSince, ready, 'a pause');
  assert.deepEqual(rowOf(project).paused, { at: first, reason: 'waits for the print shop' });
  task(project, ['resume', 'DH-1', '--channel', 'chat: go on'], { as: ROBERT });
  assert.equal(rowOf(project).paused, null, 'a resumed task is not paused');
  assert.equal(rowOf(project).stageSince, ready, 'and has kept its time');
});

test('a REVIEW without a run receipt has no time', () => {
  const { project } = fixtures.claimed();
  advance(project, 'DH-1', 'REVIEW', { runs: false });
  const row = rowOf(project);
  assert.equal(row.stage, 'REVIEW');
  assert.ok('stageSince' in row);
  assert.equal(row.stageSince, null);
});

test('a release that ends a finished task\'s claim keeps the time; one that sends the task back sets it', () => {
  const done = fixtures.at('VERIFY').project;
  task(done, ['release', 'DH-1', '--reason', 'work is in the release'], { as: COORD });
  assert.equal(rowOf(done).stage, 'VERIFY');
  assert.equal(rowOf(done).stageSince, timeOf(done, 'review'), 'the review still opened VERIFY');
  assert.equal(receipts(done).findLast((r) => r.type === 'release').finished, true, 'the history row says that this release ended finished work');

  const back = fixtures.claimed().project;
  task(back, ['release', 'DH-1', '--reason', 'another session goes on'], { as: 'codex:w1' });
  const row = rowOf(back);
  assert.notEqual(row.stage, 'IMPLEMENTING');
  assert.equal(row.stageSince, timeOf(back, 'release'), `${row.stage} counts from the release`);
  assert.equal(receipts(back).findLast((r) => r.type === 'release').finished, false);
});

test('a rejection opens the stage it sends the task back to', () => {
  // Landed work sent back to IMPLEMENTING is free for a new claim, so its task stands at READY.
  for (const [to, stage] of [['IMPLEMENTING', 'READY'], ['REVIEW', 'REVIEW'], ['VERIFY', 'VERIFY']]) {
    const { project } = fixtures.at('ACCEPTANCE');
    reject(project, to);
    const row = rowOf(project);
    assert.equal(row.stage, stage);
    assert.equal(row.stageSince, timeOf(project, 'owner-decision'), `${to}: the rejection opened it`);
  }
});

test('a scope change sends the task back to refinement and counts from there', () => {
  const { project } = fixtures.claimed();
  task(project, ['scope-change', 'DH-1', '--reason', 'wider', '--channel', 'chat: wider'], { as: ROBERT });
  const row = rowOf(project);
  assert.equal(row.stageSince, timeOf(project, 'scope-change'), row.stage);
});
