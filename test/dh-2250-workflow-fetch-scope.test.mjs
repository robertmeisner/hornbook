// DH-2250: on a private workflow route hb copies only the branches it reads (hb/*, the integration branches the
// ledger, its tasks and the manifest name), and removes the copies an earlier hb made of any other branch.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { clone, git, makeProject, refine, task, writeJsonFile } from './backlog-helpers.mjs';
import { git as ledgerGit } from '../components/backlog/lib/ledger.mjs';
import { resolveWorkflowRoute, workflowConfig } from '../components/backlog/lib/remotes.mjs';
import * as deliverModule from '../src/deliver.mjs';

const REMOTE = 'hb-private';
const COORD = { as: 'claude:coord' };
const FRESH = { HB_FETCH_WINDOW: '0' };
const manifest = {
  name: 'fetch-scope', version: '1.0.0', checks: 'none', workflowRemote: REMOTE,
  integration: { allow: [{ target: 'refs/heads/release/stable', actors: ['claude:coord'] }] },
};

const refsEnding = (dir, end) => git(dir, 'for-each-ref', '--format=%(refname)').split('\n').filter((r) => r.endsWith(end));
const tipOf = (dir, ref) => git(dir, 'for-each-ref', '--format=%(objectname)', ref);
const commitOn = (repo, ref) => {
  const old = git(repo, 'rev-parse', ref);
  const next = git(repo, '-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit-tree', `${old}^{tree}`, '-p', old, '-m', 'next');
  git(repo, 'update-ref', ref, next, old);
  return next;
};

// A private route whose remote holds hb's branches, an integration branch the manifest names, one a task names, and a
// branch of the project's own (notes/record); task DH-2 names gone/branch, which the remote lacks.
function fixture() {
  const { root, project, remote: publicRepo } = makeProject();
  const privateRepo = path.join(root, 'private.git');
  git(root, 'init', '-q', '--bare', '-b', 'main', privateRepo);
  git(privateRepo, 'config', 'receive.autoGc', 'false');
  git(project, 'remote', 'add', REMOTE, privateRepo);
  git(project, 'push', '-q', REMOTE, 'main');
  // Made in the remote itself, so the fixture's own push leaves no remote-tracking copy of them.
  for (const branch of ['release/stable', 'side/one', 'notes/record', 'hb/task/DH-1']) git(privateRepo, 'update-ref', `refs/heads/${branch}`, 'main');
  writeJsonFile(project, 'hornbook.json', manifest);
  task(project, ['init', '--prefix', 'DH', '--json'], COORD);
  task(project, ['new', 'Uses a side branch', '--json'], COORD);
  refine(project, 'DH-1', COORD.as, { integration: 'side/one' });
  task(project, ['new', 'Names a missing branch', '--json'], COORD);
  refine(project, 'DH-2', COORD.as, { integration: 'gone/branch' });
  const route = resolveWorkflowRoute(project, workflowConfig(project, ledgerGit), ledgerGit);
  return { root, project, publicRepo, privateRepo, route };
}

test('a project branch on the private remote stays out, earlier copies go, and every branch hb reads is copied', () => {
  const { project, privateRepo, route } = fixture();
  const old = git(project, 'rev-parse', 'HEAD');
  // Copies an earlier hb made: the project's own branch, in both namespaces, and the branch the remote no longer has.
  for (const ref of [`refs/hb/fetched/${route.key}/notes/record`, route.ref('notes/record'), `refs/hb/fetched/${route.key}/gone/branch`, route.ref('gone/branch')]) {
    git(project, 'update-ref', ref, old);
  }
  task(project, ['list', '--json'], { env: FRESH });
  assert.deepEqual(refsEnding(project, 'notes/record'), []);
  assert.deepEqual(refsEnding(project, 'gone/branch'), []);
  for (const branch of ['hb/backlog', 'hb/task/DH-1', 'main', 'release/stable', 'side/one']) {
    assert.equal(tipOf(project, route.ref(branch)), git(privateRepo, 'rev-parse', `refs/heads/${branch}`), branch);
  }
});

test('a fresh clone takes the branches the fetched ledger names, and a missing one reads as absent', () => {
  const { root, publicRepo, privateRepo, route } = fixture();
  const other = clone(root, publicRepo, 'other');
  git(other, 'remote', 'add', REMOTE, privateRepo);
  writeJsonFile(other, 'hornbook.json', manifest);
  assert.equal(task(other, ['list', '--json'], { env: FRESH }).tasks.length, 2);
  for (const branch of ['hb/backlog', 'hb/task/DH-1', 'main', 'release/stable', 'side/one']) {
    assert.equal(tipOf(other, route.ref(branch)), git(privateRepo, 'rev-parse', `refs/heads/${branch}`), branch);
  }
  assert.deepEqual(refsEnding(other, 'gone/branch'), []);
  assert.deepEqual(refsEnding(other, 'notes/record'), []);
});

test("hb deliver's ref refresh copies only the branches hb reads and leaves the ledger alone", () => {
  const { project, privateRepo, route } = fixture();
  task(project, ['list', '--json'], { env: FRESH });
  const ledger = tipOf(project, route.ref('hb/backlog'));
  const next = commitOn(privateRepo, 'refs/heads/hb/task/DH-1');
  commitOn(privateRepo, 'refs/heads/hb/backlog');
  const res = deliverModule.refreshWorkflowRefs(project);
  assert.equal(res.ok, true, res.stderr);
  assert.equal(tipOf(project, route.ref('hb/task/DH-1')), next);
  assert.equal(tipOf(project, route.ref('hb/backlog')), ledger);
  assert.deepEqual(refsEnding(project, 'notes/record'), []);
});
