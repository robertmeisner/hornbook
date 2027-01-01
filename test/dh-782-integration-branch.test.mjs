// DH-782: a new ledger records the branch the project really has; a missing one is refused before any paid step.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { parseTask } from '../components/backlog/lib/format.mjs';
import { preflightReport } from '../src/run-preflight-report.mjs';
import { preflightRun } from '../src/run-preflight.mjs';
import { initProject } from '../src/edit.mjs';
import { writeFile, writeJson } from '../src/util.mjs';
import { commitOnTaskBranch, fixtures, git, ledgerTip, makeProject, makeReady, setup, task, taskPath, tmp, writeJsonFile } from './backlog-helpers.mjs';
import { saveSetup, sealRelease } from './release-fixture.mjs';

const as = { as: 'claude:coord' };
const integrationOf = (remote) => JSON.parse(git(remote, 'show', 'hb/backlog:hb.json')).integration;
const meta = (project, id) => parseTask(fs.readFileSync(taskPath(project, id), 'utf8')).meta;
// What the person is told: the missing branch and the commands that fix it, which differ by what is wrong. A task that
// belongs to a run is corrected by a scope change, never by the ledger default; source-task creation leaves its source alone.
const FIXES = (b, fix) => [`origin has no ${b}.`, `If the local branch ${JSON.stringify(b)} exists, push that exact branch to origin`, fix];
const hasFixes = (text, b, fix = 'hb task set integration <branch>') => FIXES(b, fix).forEach((part) => assert.ok(text.includes(part), `${part} missing from: ${text}`));
const TASK_FIX = (id) => `hb task scope-change ${id} --reason <reason> --regrill`;
const hasTaskRecovery = (text, id) => {
  for (const part of [TASK_FIX(id), 'PO or recorded delegate', 'edit the integration field', `hb task save ${id}`, `hb run hornbook-groom --task ${id}`, '--claimed', 'Scope-change clears the counted claim', 'exact new version', `hb task ready ${id}`, `hb task claim ${id} --as <original-claimant>`, 'own commits', 'original baseline', 'fully contained', 'new baseline', 'Do not release']) assert.ok(text.includes(part), `${part} missing from: ${text}`);
};

const hasSourceFix = (text, branch, id) => {
  assert.ok(text.includes(`origin has no ${branch}.`), text);
  assert.ok(text.includes(`source task ${id}`), text);
  assert.ok(text.includes(`local branch ${JSON.stringify(branch)} exists, push that exact branch to origin`), text);
  assert.ok(text.includes('create the new task without --source-task'), text);
  assert.ok(!text.includes('scope-change') && !text.includes('hb task set integration'), text);
  assert.ok(!text.includes('git push'), 'source recovery is prose, never an unquoted copyable command');
};

test('a ledger created on develop records develop, and a new task gets it as baseline and integration', () => {
  const { project } = makeProject();
  git(project, 'checkout', '-q', '-b', 'develop');
  git(project, 'push', '-q', 'origin', 'develop');
  task(project, ['init', '--prefix', 'DH'], as);
  assert.equal(integrationOf(git(project, 'remote', 'get-url', 'origin')), 'develop');
  const id = task(project, ['new', 'On develop', '--json'], as).id;
  assert.deepEqual([meta(project, id).baseline, meta(project, id).integration], ['develop', 'develop']);
});

test('a detached HEAD takes the branch origin/HEAD names, else main', () => {
  for (const [head, expected] of [['master', 'master'], [null, 'main']]) {
    const { project, remote } = makeProject();
    git(project, 'push', '-q', 'origin', 'main:refs/heads/master');
    if (head) git(project, 'remote', 'set-head', 'origin', head);
    else git(project, 'remote', 'set-head', 'origin', '-d');
    git(project, 'checkout', '-q', '--detach');
    task(project, ['init', '--prefix', 'DH'], as);
    assert.equal(integrationOf(remote), expected, String(head));
  }
});

test('init on an existing ledger leaves hb.json byte for byte as it was, whatever branch is checked out', () => {
  const { project, remote } = setup(0);
  const before = git(remote, 'show', 'hb/backlog:hb.json');
  const tip = ledgerTip(remote);
  git(project, 'checkout', '-q', '-b', 'develop');
  task(project, ['init', '--prefix', 'DH'], as);
  assert.equal(git(remote, 'show', 'hb/backlog:hb.json'), before);
  assert.equal(ledgerTip(remote), tip);
});

// DH-1124 (GitHub #95): init --local-remote in a linked worktree publishes its branch as main and allows main, so the
// ledger records the upstream on origin, not the worktree's own branch that origin lacks.
test('a ledger created in a linked worktree after init --local-remote records main, the upstream init published', () => {
  const root = tmp();
  const repo = path.join(root, 'repo');
  git(root, 'init', '-q', '-b', 'main', repo);
  git(repo, 'config', 'user.name', 'tester');
  git(repo, 'config', 'user.email', 'tester@example.com');
  fs.writeFileSync(path.join(repo, 'app.txt'), 'v1\n');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-qm', 'app');
  const worktree = path.join(root, 'wt');
  git(repo, 'worktree', 'add', '-q', '-b', 'claude/x', worktree);
  const saved = process.env.HB_HOME;
  process.env.HB_HOME = path.join(root, 'hb-home');
  try {
    initProject(worktree, { localRemote: true, probe: () => ({}), as: 'claude:setup' });
  } finally {
    if (saved === undefined) delete process.env.HB_HOME; else process.env.HB_HOME = saved;
  }
  task(worktree, ['init', '--prefix', 'DH'], as);
  assert.equal(integrationOf(git(worktree, 'remote', 'get-url', 'origin')), 'main');
});

// DH-2723: hb init lets the setup actor land where the ledger created a moment later records, in every kind of checkout.
test('hb init lets the setup actor land on the branch the new ledger records', () => {
  const onTrunk = (project, ...push) => { git(project, 'checkout', '-q', '-b', 'trunk'); git(project, 'push', '-q', ...push, 'origin', 'trunk'); };
  // A new linked worktree on a branch of its own that follows nothing.
  const worktree = (root, project) => { git(project, 'worktree', 'add', '-q', '-b', 'claude/x', path.join(root, 'wt')); return path.join(root, 'wt'); };
  const checkouts = {
    'on trunk, pushed but following nothing': ['trunk', ({ project }) => { onTrunk(project); return project; }],
    'on main': ['main', ({ project }) => project],
    'on a branch that follows trunk of origin': ['trunk', ({ project }) => { onTrunk(project, '-u'); git(project, 'checkout', '-q', '-b', 'side', '--track', 'origin/trunk'); return project; }],
    'a worktree, origin/HEAD names master': ['master', ({ root, project }) => {
      git(project, 'push', '-q', 'origin', 'main:refs/heads/master');
      git(project, 'remote', 'set-head', 'origin', 'master');
      return worktree(root, project);
    }],
    'a worktree, origin/HEAD names nothing and the main checkout is on develop': ['develop', ({ root, project }) => {
      git(project, 'checkout', '-q', '-b', 'develop');
      git(project, 'remote', 'set-head', 'origin', '-d');
      return worktree(root, project);
    }],
  };
  for (const [name, [expected, prepare]] of Object.entries(checkouts)) {
    const made = makeProject();
    const dir = prepare(made);
    initProject(dir, { probe: () => ({}), as: 'claude:setup' });
    const { allow } = JSON.parse(fs.readFileSync(path.join(dir, 'hornbook.json'), 'utf8')).integration;
    assert.deepEqual(allow, [{ target: expected, actors: ['claude:setup'] }], name);
    task(dir, ['init', '--prefix', 'DH'], as);
    assert.equal(integrationOf(made.remote), expected, name);
  }
});

test('hb init without an origin keeps main for a later --local-remote', () => {
  const root = tmp();
  const repo = path.join(root, 'repo');
  git(root, 'init', '-q', '-b', 'trunk', repo);
  git(repo, 'config', 'user.name', 'tester');
  git(repo, 'config', 'user.email', 'tester@example.com');
  git(repo, 'commit', '-q', '--allow-empty', '-m', 'app');
  const saved = process.env.HB_HOME;
  process.env.HB_HOME = path.join(root, 'hb-home');
  try {
    initProject(repo, { probe: () => ({}), as: 'claude:setup' });
    initProject(repo, { localRemote: true, probe: () => ({}), as: 'claude:setup' });
  } finally {
    if (saved === undefined) delete process.env.HB_HOME; else process.env.HB_HOME = saved;
  }
  assert.equal(git(repo, 'branch', '--show-current'), 'main');
  assert.equal(JSON.parse(fs.readFileSync(path.join(repo, 'hornbook.json'), 'utf8')).integration.allow[0].target, 'main');
});

test('an upstream on another remote is not origin, so the checked-out branch is recorded', () => {
  const { root, project, remote } = makeProject();
  const other = path.join(root, 'other.git');
  git(root, 'clone', '-q', '--bare', remote, other);
  git(project, 'remote', 'add', 'other', other);
  git(project, 'fetch', '-q', 'other');
  git(project, 'checkout', '-q', '-b', 'feature', '--track', 'other/main');
  git(project, 'push', '-q', 'origin', 'feature');
  task(project, ['init', '--prefix', 'DH'], as);
  assert.equal(integrationOf(remote), 'feature');
});

test('a missing integration is refused by new, new --batch and the groom preflight, and each names the fix that fits', () => {
  const { project, remote, root } = setup(1);
  task(project, ['set', 'integration', 'release'], { as: 'human:robert' });
  const tip = ledgerTip(remote);
  const single = task(project, ['new', 'Never written'], { ...as, fail: true });
  hasFixes(single, 'release');
  const batch = path.join(root, 'batch.json');
  fs.writeFileSync(batch, JSON.stringify([{ title: 'Never written' }]));
  hasFixes(task(project, ['new', '--batch', batch], { ...as, fail: true }), 'release');
  assert.equal(ledgerTip(remote), tip, 'no task was written');
  // --no-fetch stays offline, so it cannot refuse.
  assert.equal(task(project, ['new', 'Offline', '--no-fetch', '--json'], as).id, 'DH-2');

  // The preflight of a groom for a task whose own integration is missing: no Archon process is involved at all.
  const file = taskPath(project, 'DH-1');
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(/^integration:.*$/m, 'integration: release'));
  task(project, ['save', 'DH-1'], { as: 'human:robert' });
  writeJson(path.join(project, '.harness/releases/rel/release.json'), { id: 'rel', agents: [], skills: {}, components: {}, tools: {} });
  sealRelease(path.join(project, '.harness/releases/rel'));
  writeJson(path.join(project, '.harness/active.json'), { release: 'rel' });
  // The ledger's own branch exists again, so only the task's is missing.
  task(project, ['set', 'integration', 'main'], { as: 'human:robert' });
  saveSetup(project);
  writeFile(path.join(project, '.archon/workflows/hornbook/hornbook-groom/hornbook-groom.yaml'), 'name: hornbook-groom\nnodes:\n  - id: gather\n    bash: echo hi\n');
  const report = preflightReport(project, 'hornbook-groom', { task: 'DH-1', actor: 'claude:coord', env: { ...process.env, HB_HOME: path.join(root, 'home') } });
  const unmet = report.lines.filter((l) => l.startsWith('unmet:'));
  assert.equal(report.ok, false);
  assert.equal(unmet.length, 1);
  assert.ok(unmet[0].includes('origin has no release.'), unmet[0]);
  assert.ok(unmet[0].includes('Branch (literal JSON data): "release"'), unmet[0]);
  hasTaskRecovery(unmet[0], 'DH-1');
  assert.ok(!unmet[0].includes('hb task set integration'), 'a task that exists is not told to change the ledger default');
  assert.ok(unmet[0].startsWith('unmet:') && unmet[0].includes('origin has no release.'));

  // A new task copied from a source whose integration is gone is told about the source, not the ledger default.
  const sourced = task(project, ['new', 'Copied', '--source-task', 'DH-1'], { ...as, fail: true });
  hasSourceFix(sourced, 'release', 'DH-1');
  assert.ok(sourced.includes('source task DH-1') && !sourced.includes('hb task set integration'), sourced);
});

test('source-task refusal names an exact valid shell-sensitive branch as non-executable advice', () => {
  const { project, remote } = setup(1);
  const branch = 'topic$HOME';
  git(project, 'check-ref-format', `refs/heads/${branch}`);
  const file = taskPath(project, 'DH-1');
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(/^integration:.*$/m, `integration: ${branch}`));
  task(project, ['save', 'DH-1'], { as: 'human:robert' });
  const tip = ledgerTip(remote);
  const text = task(project, ['new', 'Copied', '--source-task', 'DH-1'], { ...as, fail: true });
  hasSourceFix(text, branch, 'DH-1');
  assert.equal(ledgerTip(remote), tip, 'refusal writes no task or source receipt');
});

test('missing source integration preserves DONE and claimed custody and allows ordinary creation', () => {
  for (const stage of ['DONE', 'IMPLEMENTING']) {
    const { project, remote } = stage === 'DONE' ? fixtures.at('DONE') : fixtures.claimed();
    const main = git(remote, 'rev-parse', 'refs/heads/main');
    git(remote, 'update-ref', 'refs/heads/available', main);
    task(project, ['set', 'integration', 'available'], { as: 'human:robert' });
    git(remote, 'update-ref', '-d', 'refs/heads/main');
    const before = task(project, ['show', 'DH-1', '--json']);
    const tip = ledgerTip(remote);
    assert.equal(before.derived.stage, stage);
    const text = task(project, ['new', 'Copied', '--source-task', 'DH-1'], { ...as, fail: true });
    hasSourceFix(text, 'main', 'DH-1');
    assert.equal(ledgerTip(remote), tip, 'a refusal leaves the whole ledger unchanged');
    const assertSourceUnchanged = () => {
      const after = task(project, ['show', 'DH-1', '--json']);
      assert.equal(after.raw, before.raw, 'source task bytes stay unchanged');
      assert.equal(after.derived.stage, before.derived.stage);
      assert.deepEqual(after.derived.claim, before.derived.claim, 'source claimant, claim receipt and baseline stay unchanged');
    };
    assertSourceUnchanged();
    const created = task(project, ['new', 'Without source', '--json'], as).id;
    assert.deepEqual([meta(project, created).baseline, meta(project, created).integration], ['available', 'available']);
    assertSourceUnchanged();
  }
});

for (const ownCommit of [false, true]) test(`an already-claimed wrong target follows the ${ownCommit ? 'own-commit preservation' : 'contained-branch restart'} rule`, () => {
  const { project, remote } = setup(1);
  const id = 'DH-1', claimant = 'codex:w1', po = 'human:robert', coordinator = 'claude:coord';
  const file = taskPath(project, id);
  git(project, 'push', '-q', 'origin', 'main:refs/heads/release');
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(/^integration:.*$/m, 'integration: release'));
  task(project, ['save', id], { as: po });
  makeReady(project, id);
  task(project, ['claim', id], { as: claimant });
  const before = task(project, ['status', id, '--json']);
  if (ownCommit) { commitOnTaskBranch(project, id); git(project, 'checkout', '-q', 'main'); }
  const branchHead = git(remote, 'rev-parse', before.claim.branch);
  fs.appendFileSync(path.join(project, 'app.txt'), 'corrected integration advanced\n');
  git(project, 'add', 'app.txt'); git(project, 'commit', '-qm', 'fixture corrected integration advances');
  git(project, 'push', '-q', 'origin', 'main');
  const correctedHead = git(remote, 'rev-parse', 'main');
  git(project, 'push', '-q', 'origin', '--delete', 'release'); // only this fixture's local bare remote
  const build = () => preflightRun(project, 'hornbook-task', '', { task: id, actor: claimant, noWorktree: true });
  assert.throws(build, (e) => { hasTaskRecovery(e.message, id); return true; });
  const groom = (actor, claimed) => preflightRun(project, 'hornbook-groom', '', { task: id, actor, claimed });
  assert.throws(() => groom(coordinator, false), /is claimed by codex:w1/);
  assert.throws(() => groom(claimant, true), /--claimed is for/);
  assert.throws(() => groom(coordinator, true), (e) => { hasTaskRecovery(e.message, id); return true; });
  const beforeUnauthorized = task(project, ['status', id, '--json']);
  // DH-1006: an actor who is not the PO is refused before any receipt is written.
  assert.match(task(project, ['scope-change', id, '--reason', 'unauthorized target change', '--regrill'], { as: claimant, fail: true }), new RegExp(`^task: ${claimant} may not change the scope of ${id}; only the PO \\(${po}\\) or a delegate it recorded may\\n$`));
  const unauthorized = task(project, ['status', id, '--json']);
  assert.equal(unauthorized.stage, beforeUnauthorized.stage, 'an unauthorized scope-change receipt does not reopen the task');
  assert.equal(unauthorized.claim.receipt, before.claim.receipt);

  task(project, ['scope-change', id, '--reason', 'correct the wrong integration branch', '--regrill'], { as: po });
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(/^integration:.*$/m, 'integration: main'));
  task(project, ['save', id], { as: po });
  const changed = task(project, ['status', id, '--json']);
  assert.notEqual(changed.version, before.version);
  assert.equal(changed.claim, null, 'scope-change clears the counted claim');
  assert.equal(changed.gates.find((g) => g.into === 'READY').ok, false, 'old-version Grill and approval do not authorize the edited task');
  assert.throws(build, /must be claimed|claim is not authorized for the current task version/);
  assert.match(task(project, ['claim', id], { as: claimant, fail: true }), /READY|grill|approval/);
  assert.match(groom(coordinator, true).message, /^DH-1\nRun input:/, 'scope-change cleared the claim, so --claimed is not needed for this groom');

  // Supported fixture records model the exact-version Grill/READY result; no provider workflow is started.
  task(project, ['record', id, 'grill', '--file', writeJsonFile(tmp(), 'corrected-grill.json', { taskVersion: changed.version, findings: [] })], { as: 'claude:corrected-reviewer', env: { HB_SESSION: 'corrected-target-review' } });
  task(project, ['ready', id, '--channel', 'fixture PO approves this corrected exact version'], { as: po });
  const approved = task(project, ['status', id, '--json']);
  assert.equal(approved.version, changed.version);
  assert.equal(approved.claim, null, 'fresh READY does not restore the cleared claim');
  assert.equal(approved.gates.find((g) => g.into === 'READY').ok, true);
  assert.equal(approved.gates.find((g) => g.into === 'IMPLEMENTING').ok, false, 'READY alone does not create a new claim');
  assert.throws(build, /must be claimed/);
  task(project, ['claim', id], { as: claimant });
  const renewed = task(project, ['status', id, '--json']);
  assert.notEqual(renewed.claim.receipt, before.claim.receipt);
  assert.deepEqual([renewed.claim.actor.id, renewed.claim.branch], [claimant, before.claim.branch]);
  assert.equal(renewed.claim.baseline, ownCommit ? before.claim.baseline : correctedHead);
  assert.equal(git(remote, 'rev-parse', before.claim.branch), ownCommit ? branchHead : correctedHead);
  git(project, 'checkout', '-q', '-B', 'recovered-task', `origin/${renewed.claim.branch}`);
  assert.equal(build().integration, 'main');
  assert.equal(task(project, ['history', '--task', id, '--json']).history.some((r) => r.type === 'release'), false);
});
