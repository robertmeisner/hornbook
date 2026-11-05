// The run preflight: actor, claim and task-branch release are checked before any Archon process starts.
import assert from 'node:assert/strict';
import { execFileSync, execSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import { TEST_TMP } from './temp-root.mjs';
import path from 'node:path';
import test from 'node:test';
import { checkTaskBranch, preflightRun, runWorkflow } from '../src/archon.mjs';
import { snapshot } from './backlog-helpers.mjs';

// An id no real task uses, because the merge route's temporary folder is named after it.
const ID = 'T-90417';
const BRANCH = `hb/task/${ID}`;
const ACTOR = 'claude:tester';
const TMP = path.join(os.tmpdir(), `hb-fix-${ID}`);
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const ledger = (dir, release) => fs.writeFileSync(path.join(dir, '.harness/ledger.json'), `${JSON.stringify({ release, files: {} })}\n`);

function clone(root, remote, name) {
  const dir = path.join(root, name);
  const config = { 'user.name': 'tester', 'user.email': 'tester@example.com', 'commit.gpgsign': 'false', 'core.autocrlf': 'false' };
  git(root, 'clone', '-q', ...Object.entries(config).flatMap(([k, v]) => ['-c', `${k}=${v}`]), remote, dir);
  return dir;
}

function commit(dir, msg) {
  git(dir, 'add', '-A');
  git(dir, 'commit', '-qm', msg);
  return git(dir, 'rev-parse', 'HEAD');
}

// Origin main names rel-A, the task branch is cut there, then main moves to rel-B, the project's active release.
// Each set of options is built once per file; every test gets its own copy.
const setup = (opts = {}) => snapshot(`preflight ${JSON.stringify(opts)}`, () => build(opts));
function build({ ownCommit = false, claim = ACTOR, integration = '' } = {}) {
  const root = fs.mkdtempSync(path.join(TEST_TMP, 'hb-preflight-'));
  const remote = path.join(root, 'remote.git');
  git(root, 'init', '-q', '--bare', '-b', 'main', remote);
  const project = clone(root, remote, 'p');
  fs.mkdirSync(path.join(project, '.harness/bin'), { recursive: true });
  fs.writeFileSync(path.join(project, '.git/info/exclude'), '.harness/bin/\n.harness/stub.json\n.harness/active.json\n');
  fs.writeFileSync(path.join(project, 'README.md'), 'readme\n');
  ledger(project, 'rel-A');
  const a = commit(project, 'release A');
  git(project, 'push', '-q', 'origin', 'main', `main:refs/heads/${BRANCH}`);
  ledger(project, 'rel-B');
  const b = commit(project, 'release B');
  git(project, 'push', '-q', 'origin', 'main');
  fs.writeFileSync(path.join(project, '.harness/active.json'), `${JSON.stringify({ release: 'rel-B', history: [] })}\n`);
  const other = clone(root, remote, 'other');
  git(other, 'checkout', '-q', BRANCH);
  if (ownCommit) {
    fs.writeFileSync(path.join(other, 'work.txt'), 'work\n');
    commit(other, 'own work');
    git(other, 'push', '-q', 'origin', BRANCH);
  }
  // A stub task script answers status and show from .harness/stub.json.
  fs.writeFileSync(path.join(project, '.harness/bin/task.mjs'), `import fs from 'node:fs';
const stub = JSON.parse(fs.readFileSync(new URL('../stub.json', import.meta.url), 'utf8'));
process.stdout.write(JSON.stringify(stub[process.argv[2]]));
`);
  fs.writeFileSync(path.join(project, '.harness/stub.json'), JSON.stringify({
    status: { id: ID, claim: claim ? { actor: { id: claim }, baseline: a } : null, batchBaseline: a },
    show: { id: ID, version: 'f'.repeat(64), meta: { title: 'Stub task', integration }, sections: { description: 'd', scope: 's', excluded: 'e', acceptance: [{ text: 'a' }], dod: [{ text: 'd' }], plan: 'p' } },
  }));
  return { root, remote, project, other, a, b };
}

const stale = (project) => preflightRun(project, 'harness-task', '', { task: ID, actor: ACTOR });
const refusal = (fn) => { try { fn(); } catch (e) { return e.message; } assert.fail('expected a refusal'); };
const commands = (msg) => msg.split('\n').filter((l) => /^(git|hb) /.test(l));
const tmp = `"${TMP.replace(/\\/g, '/')}"`;
const MERGE = ['git fetch origin', `git worktree add --detach ${tmp} origin/${BRANCH}`, `git -C ${tmp} merge --no-edit origin/main`,
  `git -C ${tmp} push origin HEAD:${BRANCH}`, `git worktree remove ${tmp}`];
const RESTART = [`hb task release ${ID} --reason "stale harness branch" --as ${ACTOR}`, `hb task claim ${ID} --as ${ACTOR}`];

test('a stale task branch with no own commits offers release-and-claim-again before the merge route', () => {
  const { project } = setup();
  const msg = refusal(() => stale(project));
  assert.match(msg, new RegExp(`origin's ${BRANCH} holds harness rel-A, but this project's active harness is rel-B`));
  assert.match(msg, /has no commits of its own, so release it and claim again/);
  assert.match(msg, /A released task needs the PO's approval again/);
  assert.match(msg, /A merge keeps the old claim baseline, so the review would also cover commits from before this batch/);
  assert.ok(msg.indexOf(`hb task ready ${ID}`) < msg.indexOf(`hb task release ${ID}`));
  assert.ok(msg.indexOf(`hb task release ${ID}`) < msg.indexOf(`hb task claim ${ID}`));
  assert.ok(msg.indexOf(`hb task claim ${ID}`) < msg.indexOf(`Or merge origin/main`));
  assert.match(msg, /leave this checkout's branch and files unchanged/);
  assert.match(msg, new RegExp(`resolve and commit it in ${tmp.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}, then continue with the push`));
  assert.deepEqual(commands(msg), [...RESTART, ...MERGE]);
});

test('a stale task branch with its own commits gets only the merge route', () => {
  const msg = refusal(() => stale(setup({ ownCommit: true }).project));
  assert.doesNotMatch(msg, /has no commits of its own|PO's approval again|old claim baseline/);
  assert.deepEqual(commands(msg), MERGE);
});

test('the printed merge route, run as printed, fixes origin and leaves this checkout alone', () => {
  fs.rmSync(TMP, { recursive: true, force: true });
  try {
    const { root, project } = setup({ ownCommit: true });
    git(project, 'fetch', '-q', 'origin');
    git(project, 'worktree', 'add', '-q', '-b', BRANCH, path.join(root, 'wt'), `origin/${BRANCH}`);
    fs.appendFileSync(path.join(project, 'README.md'), 'uncommitted\n');
    const state = () => [git(project, 'branch', '--show-current'), git(project, 'status', '--porcelain'), git(project, 'worktree', 'list', '--porcelain')];
    const before = state();
    for (const line of commands(refusal(() => stale(project)))) execSync(line, { cwd: project, stdio: 'pipe' });
    assert.deepEqual(state(), before);
    assert.match(before[1], /README\.md/);
    assert.equal(fs.existsSync(TMP), false);
    assert.doesNotThrow(() => checkTaskBranch(project, ID, { integration: 'main', actor: ACTOR }));
    assert.ok(git(project, 'ls-remote', 'origin', `refs/heads/${BRANCH}`));
  } finally {
    fs.rmSync(TMP, { recursive: true, force: true });
  }
});

test('when origin/<integration> does not hold the active release, neither route is offered', () => {
  const cases = [
    ['holds rel-A', ({ project, a }) => git(project, 'push', '-q', '-f', 'origin', `${a}:refs/heads/main`)],
    ['holds rel-C', ({ project }) => { ledger(project, 'rel-C'); commit(project, 'C'); git(project, 'push', '-q', 'origin', 'main'); }],
    ['holds no readable ledger', ({ project }) => { git(project, 'rm', '-q', '.harness/ledger.json'); commit(project, 'no ledger'); git(project, 'push', '-q', 'origin', 'main'); }],
  ];
  for (const [holds, change] of cases) {
    const fx = setup();
    change(fx);
    const msg = refusal(() => stale(fx.project));
    assert.match(msg, new RegExp(`origin/main ${holds}`));
    assert.match(msg, /commit and push the activation of rel-B to main, or bring this checkout to the release origin\/main holds/i);
    assert.deepEqual(commands(msg), []);
  }
  const msg = refusal(() => stale(setup({ integration: 'release' }).project));
  assert.match(msg, /origin\/release does not exist/);
  assert.deepEqual(commands(msg), []);
});

test('matching releases pass with the task message and the task branch as base', () => {
  const { project } = setup();
  git(project, 'push', '-q', '-f', 'origin', `main:refs/heads/${BRANCH}`);
  const { message, base } = stale(project);
  assert.equal(base, BRANCH);
  assert.match(message, new RegExp(`^Backlog task ${ID} \\(version f{12}\\): Stub task`));
});

test('no active release, a missing branch, an unreadable origin or a missing ledger each refuse with their cause', () => {
  let fx = setup();
  fs.rmSync(path.join(fx.project, '.harness/active.json'));
  assert.match(refusal(() => stale(fx.project)), /^no active harness in this project$/);
  fx = setup();
  git(fx.project, 'push', '-q', 'origin', '--delete', BRANCH);
  assert.match(refusal(() => stale(fx.project)), new RegExp(`origin has no ${BRANCH}`));
  fx = setup();
  git(fx.project, 'remote', 'set-url', 'origin', path.join(fx.root, 'missing.git'));
  assert.match(refusal(() => stale(fx.project)), new RegExp(`cannot read ${BRANCH} from origin: .*fatal`, 's'));
  fx = setup();
  git(fx.other, 'rm', '-q', '.harness/ledger.json');
  commit(fx.other, 'drop ledger');
  git(fx.other, 'push', '-q', 'origin', BRANCH);
  assert.match(refusal(() => stale(fx.project)), new RegExp(`${BRANCH} has no readable .harness/ledger.json with a release`));
});

test('origin decides: a stale local branch does not matter and a fix pushed elsewhere passes', () => {
  const { project, other, a, b } = setup();
  git(project, 'branch', '-f', BRANCH, b);
  assert.match(refusal(() => stale(project)), /holds harness rel-A/);
  git(other, 'fetch', '-q', 'origin');
  git(other, 'merge', '-q', '--no-edit', 'origin/main');
  git(other, 'push', '-q', 'origin', BRANCH);
  git(project, 'branch', '-f', BRANCH, a);
  assert.equal(stale(project).base, BRANCH);
});

test('the branch check runs only for harness-task worktree runs with --task; the claim check still runs', () => {
  const { project } = setup();
  assert.equal(preflightRun(project, 'harness-task', '', { task: ID, actor: ACTOR, noWorktree: true }).base, BRANCH);
  assert.equal(preflightRun(project, 'harness-task', 'go', { actor: ACTOR }).message, 'go');
  assert.equal(preflightRun(project, 'harness-groom', '', { task: ID, actor: ACTOR }).message, ID);
  const unclaimed = setup({ claim: null }).project;
  assert.match(refusal(() => preflightRun(unclaimed, 'harness-task', '', { task: ID, actor: ACTOR, noWorktree: true })), new RegExp(`${ID} must be claimed by ${ACTOR} before a run \\(claim: none\\)`));
});

test('a --task run needs a well-formed actor, except harness-adjudicate', () => {
  const { project } = setup({ claim: null });
  const named = /^name who runs this with --as <host>:<name> \(or set HB_ACTOR\)/;
  for (const actor of [undefined, '', 'robert']) {
    assert.match(refusal(() => preflightRun(project, 'harness-task', '', { task: ID, actor })), named);
    assert.match(refusal(() => preflightRun(project, 'harness-groom', '', { task: ID, actor })), named);
  }
  assert.equal(preflightRun(project, 'harness-adjudicate', `${ID} code`, { task: ID }).message, `${ID} code`);
  assert.equal(preflightRun(project, 'harness-groom', 'x', {}).message, 'x');
});

// The temp project has no release folder or Archon, so reaching archonBin would fail with another error.
test('runWorkflow refuses before any Archon call', async () => {
  const { project } = setup();
  await assert.rejects(runWorkflow(project, 'harness-task', '', { task: ID, actor: ACTOR }), /holds harness rel-A, but this project's active harness is rel-B/);
  await assert.rejects(runWorkflow(project, 'harness-groom', '', { task: ID }), /^Error: name who runs this with --as <host>:<name>/);
});
