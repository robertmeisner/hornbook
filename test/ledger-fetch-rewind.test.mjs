// DH-1864: an hb ledger fetch never moves the ledger's tracking ref back over a write another process made meanwhile,
// and a ledger missing or deleted on origin, and the other hb branches, are fetched as before.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { clearRefs, fetchLedger, REMOTE_REF } from '../components/backlog/lib/ledger.mjs';
import { originRoute } from '../components/backlog/lib/remotes.mjs';
import { git, makeProject } from './backlog-helpers.mjs';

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

test('a write that moves the ledger ref while the fetch runs is kept, not rewound to origin\'s older answer', () => {
  const { project, older } = withLedger();
  // A local child of the ledger, never pushed: the commit another hb process just wrote and moved the ref to.
  const newer = git(project, 'commit-tree', `${older}^{tree}`, '-p', older, '-m', 'newer');
  let moved = false;
  const route = { ...originRoute, run(...args) {
    if (!moved) { moved = true; git(project, 'update-ref', REMOTE_REF, newer, older); }
    return originRoute.run(...args);
  } };
  fetchLedger(project, route);
  assert.ok(moved);
  assert.equal(refOf(project, REMOTE_REF), newer);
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
