// DH-143: the active-build count is the tasks in flight on origin/hb/backlog as this checkout holds it; nothing is fetched.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { before, test } from 'node:test';
import { activeBuilds } from '../components/workflows/.shared/test-concurrency.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { clone, git, makeProject, makeReady, setup, task } from './backlog-helpers.mjs';

// Each case works in its own copy of the prepared remote, because claims push to it.
let prepared;
let root;
before(() => {
  prepared = setup(3);
  for (const id of ['DH-1', 'DH-2', 'DH-3']) makeReady(prepared.project, id);
  root = fs.mkdtempSync(path.join(TEST_TMP, 'hb-active-'));
});

const envWithout = () => { const e = { ...process.env }; delete e.HB_ACTIVE_BUILDS; return e; };
const count = (dir) => activeBuilds(envWithout(), dir);
const fresh = (name) => {
  const remote = path.join(root, `${name}.git`);
  git(root, 'clone', '-q', '--bare', prepared.remote, remote);
  return clone(root, remote, name);
};

test('three claimed tasks give 3', () => {
  const dir = fresh('three');
  task(dir, ['claim', 'DH-1'], { as: 'codex:w1' });
  task(dir, ['claim', 'DH-2'], { as: 'codex:w2' });
  task(dir, ['claim', 'DH-3'], { as: 'codex:w3' });
  assert.equal(count(dir), 3);
});

test('no claim gives 1, the least a build counts', () => {
  assert.equal(count(fresh('none')), 1);
});

test('a checkout with no origin/hb/backlog gives 1', () => {
  assert.equal(count(makeProject().project), 1);
});

test('a checkout with the ledger but no .harness/bin/task.mjs gives 1', () => {
  const dir = fresh('nobin');
  fs.rmSync(path.join(dir, '.harness'), { recursive: true, force: true });
  assert.equal(count(dir), 1);
});

test('a claim pushed from another clone counts only after this checkout fetches it', () => {
  const p = fresh('p');
  task(p, ['claim', 'DH-2'], { as: 'codex:w1' });
  assert.equal(count(p), 1);
  // q is cloned after p's claim, so it sees both claims; its push moves the remote, not p's tracking ref.
  const q = clone(root, path.join(root, 'p.git'), 'q');
  task(q, ['claim', 'DH-1'], { as: 'codex:w2' });
  assert.equal(count(p), 1, 'p has not fetched q\'s claim');
  git(p, 'fetch', '-q', 'origin');
  assert.equal(count(p), 2);
});
