// DH-2198: a finished (VERIFY) task whose branch is several harness releases behind and also conflicts with its
// integration branch is repaired by hornbook-conflict, the route the landing lane names: the task branch check takes it
// when origin/<integration> holds the active release, whatever the branch's own copy of the conflict workflow says.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { TEST_TMP } from './temp-root.mjs';
import { checkTaskBranch } from '../src/task-branch.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ID = 'DH-9001';
const BRANCH = `hb/task/${ID}`;
const ACTOR = 'claude:tester';
const NAMES = '.archon/workflows/hornbook/.shared/names.mjs';
const NAMES_NOW = "export const STATE_DIRS = ['.hornbook', '.harness'];\n";
const CONFLICT_YAML = '.archon/workflows/hornbook/hornbook-conflict/hornbook-conflict.yaml';
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true }).trim();

// origin/main and the task branch start on rel-A; the task changes app.txt and keeps its own conflict workflow without the
// merged-release marker; main then takes rel-B, rel-C and `mainRelease` and changes app.txt too. The checkout's active
// release is rel-D, so with mainRelease rel-D the branch is three releases behind and its merge conflicts.
function setup({ mainRelease = 'rel-D', names = NAMES_NOW } = {}) {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'hb-stale-verify-'));
  const origin = path.join(dir, 'origin.git');
  git(dir, 'init', '-q', '--bare', '-b', 'main', origin);
  const project = path.join(dir, 'p');
  git(dir, 'clone', '-q', origin, project);
  for (const [k, v] of Object.entries({ 'user.name': 'tester', 'user.email': 'tester@example.com', 'commit.gpgsign': 'false', 'gc.auto': '0', 'maintenance.auto': 'false' })) git(project, 'config', k, v);
  const write = (f, t) => { fs.mkdirSync(path.dirname(path.join(project, f)), { recursive: true }); fs.writeFileSync(path.join(project, f), t); };
  const commit = (m) => { git(project, 'add', '-A'); git(project, 'commit', '-qm', m); };
  const release = (id) => { write('.hornbook/ledger.json', `${JSON.stringify({ release: id, files: {} })}\n`); commit(`release ${id}`); };
  fs.writeFileSync(path.join(project, '.git/info/exclude'), '.hornbook/active.json\n');
  write('app.txt', 'one\n');
  write(NAMES, names);
  release('rel-A');
  git(project, 'checkout', '-q', '-b', BRANCH);
  write('app.txt', 'task\n');
  write(CONFLICT_YAML, 'name: hornbook-conflict\nnodes:\n');
  commit(`${ID} work`);
  git(project, 'push', '-q', 'origin', BRANCH);
  git(project, 'checkout', '-q', 'main');
  write('app.txt', 'main\n');
  for (const id of ['rel-B', 'rel-C', mainRelease]) release(id);
  git(project, 'push', '-q', 'origin', 'main');
  write('.hornbook/active.json', `${JSON.stringify({ release: 'rel-D', history: [] })}\n`);
  return project;
}

const attempt = (fn) => { try { return { result: fn() }; } catch (error) { return { error }; } };

test('a VERIFY task three releases behind that conflicts passes the task branch check for hornbook-conflict', () => {
  const project = setup();
  // The merge really conflicts: git merge-tree exits 1 on a conflicted merge.
  assert.equal(spawnSync('git', ['merge-tree', '--write-tree', `origin/${BRANCH}`, 'origin/main'], { cwd: project, windowsHide: true }).status, 1);
  const { result, error } = attempt(() => checkTaskBranch(project, ID, { integration: 'main', actor: ACTOR, behind: 'allow' }));
  assert.equal(error, undefined, error?.message);
  assert.deepEqual(result, { ref: `refs/remotes/origin/${BRANCH}`, release: 'rel-A', behind: true });
  // Without behind: 'allow' (a build) the same branch is still refused as stale.
  assert.equal(attempt(() => checkTaskBranch(project, ID, { integration: 'main', actor: ACTOR })).error?.refusal, 'stale-task-branch');
});

// Today's refusal, word for word: the message a build's check gives for the same branch.
function assertTodaysRefusal(project, why) {
  const allowed = attempt(() => checkTaskBranch(project, ID, { integration: 'main', actor: ACTOR, behind: 'allow' })).error;
  const strict = attempt(() => checkTaskBranch(project, ID, { integration: 'main', actor: ACTOR })).error;
  assert.ok(allowed, 'refused');
  assert.equal(allowed.refusal, 'stale-task-branch');
  assert.equal(allowed.message, strict.message);
  assert.match(allowed.message, new RegExp(`origin's ${BRANCH} holds harness rel-A, but this project's active harness is rel-D`));
  assert.match(allowed.message, why);
}

test('a stale branch whose integration branch does not hold the active release is still refused, with today\'s message', () => {
  assertTodaysRefusal(setup({ mainRelease: 'rel-C2' }), /origin\/main holds rel-C2, so merging it would not help\./);
});

test('a stale branch whose names.mjs lacks STATE_DIRS (before DH-804) keeps today\'s refusal', () => {
  // The conflict workflow's provenance node imports STATE_DIRS from the worktree's names.mjs before the merge.
  assertTodaysRefusal(setup({ names: "export const SHARED = '.archon/workflows/hornbook/.shared';\n" }), /hb task refresh/);
});

test('the landing guide names the conflict workflow as the route for a stale, conflicting VERIFY task', () => {
  const page = fs.readFileSync(path.join(root, 'docs/guide/landing.md'), 'utf8');
  const section = page.split(/^### /m).find((s) => /^A finished task on an older release that conflicts/.test(s));
  assert.ok(section, 'the landing guide has the section');
  assert.match(section, /VERIFY/);
  assert.match(section, /hb run hornbook-conflict --task <id> --as <you>/);
  assert.match(section, /hb task refresh/);
});
