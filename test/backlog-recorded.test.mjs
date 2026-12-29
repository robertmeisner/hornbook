// The backlog script on a store that holds the newest backlog revision without the code and without older revisions, as
// hb ui makes one for a project opened by its address (HB_RECORDED, DH-3071). It must read what a checkout reads.
import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { recordFetch } from '../components/backlog/lib/cache.mjs';
import { advance, git, makeReady, setup, task, tmp } from './backlog-helpers.mjs';

const REF = 'refs/remotes/origin/hb/backlog', env = { HB_RECORDED: '1', GIT_NO_LAZY_FETCH: '1' };
const rows = (dir, more) => task(dir, ['list', '--all', '--json'], { env: more }).tasks;

test('a store without code and history lists every task with the stage and the facts a checkout gives', () => {
  const { project, remote } = setup(4), store = tmp();
  // A branch that moved to REVIEW without a record in the backlog is not known here (DH-3081).
  for (const [id, to] of [['DH-1', 'DONE'], ['DH-2', 'VERIFY'], ['DH-3', 'IMPLEMENTING'], ['DH-4', null]]) {
    makeReady(project, id);
    if (!to) continue;
    task(project, ['claim', id], { as: 'codex:w1' });
    advance(project, id, to, { runs: false });
  }
  task(project, ['new', 'Gift cards'], { as: 'claude:coord' });
  git(store, 'init', '-q');
  const fetch = (...flags) => {
    git(store, 'fetch', '-q', ...flags, remote, `+refs/heads/hb/backlog:${REF}`);
    recordFetch(path.join(store, '.git'), null); // so the script does not ask for an origin, which a store never names
  };
  fetch('--depth=1');
  const there = rows(project);
  assert.deepEqual(there.map((r) => [r.id, r.stage]).sort(), [['DH-1', 'DONE'], ['DH-2', 'VERIFY'], ['DH-3', 'IMPLEMENTING'], ['DH-4', 'READY'], ['DH-5', 'IDEA']]);
  assert.deepEqual(rows(store, env), there);
  // A later revision comes on top of the one the store began with, whose receipts are in no order of their own.
  task(project, ['claim', 'DH-4'], { as: 'codex:w1' });
  task(project, ['lesson', 'Weigh the tea first.', '--task', 'DH-1'], { as: 'claude:coord' });
  fetch();
  assert.deepEqual(rows(store, env), rows(project));
  const words = (dir, more) => task(dir, ['history', '--task', 'DH-1', '--json'], { env: more }).history.map((e) => [e.type, e.at]);
  assert.ok(words(project).length > 5);
  assert.deepEqual(words(store, env), words(project), 'the history of a task in the order it was made');
});
