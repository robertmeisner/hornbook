// DH-1864: an hb ledger fetch never moves the ledger's tracking ref back over a write another process made meanwhile,
// and a ledger missing or deleted on origin, and the other hb branches, are fetched as before.
// DH-3116: the same fetch brings the integration branches the backlog names, so another clone reads a landed task as DONE.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { clearRefs, fetchLedger, REMOTE_REF } from '../components/backlog/lib/ledger.mjs';
import { originRoute } from '../components/backlog/lib/remotes.mjs';
import { advance, clone, git, makeProject, makeReady, refine, setup, stageOf, task } from './backlog-helpers.mjs';

const refOf = (project, ref) => git(project, 'for-each-ref', '--format=%(objectname)', ref) || null;

// A project whose origin holds hb/backlog at one commit, fetched into the tracking ref.
function withLedger() {
  const p = makeProject();
  const older = git(p.project, 'commit-tree', 'HEAD^{tree}', '-m', 'ledger');
  git(p.project, 'push', '-q', 'origin', `${older}:refs/heads/hb/backlog`);
  git(p.project, 'fetch', '-q', 'origin');
  clearRefs();
  return { ...p, older };
}

test('a write that moves the ledger ref while the fetch runs is kept, not rewound to origin\'s older answer', async (t) => {
  const MAIN = 'refs/remotes/origin/main';
  const child = (project, parent, message) => git(project, 'commit-tree', `${parent}^{tree}`, '-p', parent, '-m', message);
  // Each row changes something while the fetch waits and names the ref with the commit it must hold after it.
  for (const [name, meanwhile] of [
    // A local child of the ledger, never pushed: the commit another hb process just wrote and moved the ref to.
    ['the ledger, written here', ({ project, older }) => {
      const newer = child(project, older, 'newer');
      git(project, 'update-ref', REMOTE_REF, newer, older);
      return [REMOTE_REF, newer];
    }],
    ['origin/main, moved forward here', ({ project }) => {
      const newer = child(project, refOf(project, MAIN), 'newer');
      git(project, 'update-ref', MAIN, newer);
      return [MAIN, newer];
    }],
    ['main, rewritten on origin', ({ project, remote }) => {
      const rewritten = git(project, 'commit-tree', 'HEAD^{tree}', '-m', 'rewritten');
      // Moved in the origin itself: a push from here would move origin/main here too.
      git(project, 'push', '-q', 'origin', `${rewritten}:refs/heads/spare`);
      git(remote, 'update-ref', 'refs/heads/main', rewritten);
      return [MAIN, rewritten];
    }],
  ]) await t.test(name, () => {
    const p = withLedger();
    let kept = null;
    const route = { ...originRoute, run(...args) {
      kept ??= meanwhile(p);
      return originRoute.run(...args);
    } };
    fetchLedger(p.project, route);
    assert.ok(kept);
    assert.equal(refOf(p.project, kept[0]), kept[1]);
  });
});

test('a ledger missing on origin fetches with no ledger ref, and one deleted there is removed locally', () => {
  const { project, remote } = makeProject();
  clearRefs();
  assert.equal(fetchLedger(project), null);
  assert.equal(refOf(project, REMOTE_REF), null);
  const ledger = git(project, 'commit-tree', 'HEAD^{tree}', '-m', 'ledger');
  git(project, 'push', '-q', 'origin', `${ledger}:refs/heads/hb/backlog`);
  assert.equal(fetchLedger(project), ledger);
  git(remote, 'update-ref', '-d', 'refs/heads/hb/backlog');
  assert.equal(fetchLedger(project), null);
  assert.equal(refOf(project, REMOTE_REF), null);
});

test('the other hb branches follow origin: moved, added and deleted', () => {
  const { project, remote, older } = withLedger();
  const a = git(project, 'commit-tree', 'HEAD^{tree}', '-m', 'a');
  const b = git(project, 'commit-tree', 'HEAD^{tree}', '-m', 'b');
  git(project, 'push', '-q', 'origin', `${a}:refs/heads/hb/task/DH-1`, `${a}:refs/heads/hb/task/DH-2`, `${b}:refs/heads/keep`);
  assert.equal(fetchLedger(project), older);
  // A rewritten task branch, a new one and a deleted one.
  git(remote, 'update-ref', 'refs/heads/hb/task/DH-1', b);
  git(remote, 'update-ref', 'refs/heads/hb/task/DH-3', b);
  git(remote, 'update-ref', '-d', 'refs/heads/hb/task/DH-2');
  assert.equal(fetchLedger(project), older);
  assert.equal(refOf(project, 'refs/remotes/origin/hb/task/DH-1'), b);
  assert.equal(refOf(project, 'refs/remotes/origin/hb/task/DH-3'), b);
  assert.equal(refOf(project, 'refs/remotes/origin/hb/task/DH-2'), null);
});

const FRESH = { HB_FETCH_WINDOW: '0' };
// What a read must leave alone in a clone: tags, HEAD, local branches, and every file outside .git.
const untouched = (project) => ({
  refs: git(project, 'for-each-ref', '--format=%(refname) %(objectname)', 'refs/tags', 'refs/heads'),
  head: fs.readFileSync(path.join(project, '.git/HEAD'), 'utf8'),
  files: fs.readdirSync(project, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => path.join(e.parentPath, e.name))
    .filter((file) => !path.relative(project, file).startsWith('.git' + path.sep)).sort().map((file) => [file, fs.readFileSync(file, 'utf8')]),
});

for (const into of ['main', 'release/1']) test(`a task accepted in one clone reads as DONE in another whose ${into} is old, and nothing else moves there`, () => {
  const { root, remote, project } = setup(1);
  // The backlog this clone holds names main alone.
  const other = clone(root, remote, 'other');
  if (into !== 'main') {
    git(project, 'push', '-q', 'origin', `origin/main:refs/heads/${into}`);
    git(project, 'fetch', '-q', 'origin');
    refine(project, 'DH-1', 'claude:coord', { integration: into });
  }
  makeReady(project, 'DH-1');
  task(project, ['claim', 'DH-1'], { as: 'codex:w1' });
  advance(project, 'DH-1', 'DONE', { into });
  assert.equal(stageOf(project, 'DH-1'), 'DONE');
  const landed = git(remote, 'rev-parse', `refs/heads/${into}`);
  git(remote, 'tag', 'v1', landed);
  git(remote, 'update-ref', 'refs/heads/unrelated', landed);
  const before = untouched(other);
  assert.equal(task(other, ['status', 'DH-1', '--json'], { env: FRESH }).stage, 'DONE');
  assert.equal(refOf(other, `refs/remotes/origin/${into}`), landed);
  assert.deepEqual(untouched(other), before);
  assert.equal(refOf(other, 'refs/remotes/origin/unrelated'), null);
});

test('a branch a task names that is gone from origin costs a later read no contact of its own, and is fetched once it is back', (t) => {
  const { root, remote, project } = setup(1);
  refine(project, 'DH-1', 'claude:coord', { integration: 'gone' });
  const trace = path.join(root, 'trace.txt');
  const read = (options) => {
    fs.rmSync(trace, { force: true });
    task(project, ['status', 'DH-1', '--json'], { ...options, env: { ...FRESH, GIT_TRACE: trace } });
    // Each contact with origin starts one upload-pack there.
    return fs.readFileSync(trace, 'utf8').split('\n').filter((line) => /run_command: .*git-upload-pack/.test(line)).length;
  };
  read();
  assert.equal(read({ cli: true }), 1, 'contacts of a read in a new process');
  const back = git(project, 'rev-parse', 'origin/main');
  git(remote, 'update-ref', 'refs/heads/gone', back);
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() + 10 * 60000 });
  assert.equal(read(), 1);
  assert.equal(refOf(project, 'refs/remotes/origin/gone'), back);
});
