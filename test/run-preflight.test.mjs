// The run preflight: actor, claim and task-branch release are checked before any Archon process starts.
import assert from 'node:assert/strict';
import { execFileSync, execSync, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import { removeFolder } from './remove-folder.mjs';
import { TEST_TMP } from './temp-root.mjs';
import path from 'node:path';
import test, { after } from 'node:test';
import { fileURLToPath } from 'node:url';
import { writeFile } from '../src/util.mjs';
import { runWorkflow } from '../src/run-start.mjs';
import { taskRunLimitCheck, prepareRun, runChildEnv } from '../src/run-prepare.mjs';
import { preflightReport } from '../src/run-preflight-report.mjs';
import { preflightRun, readRunInput, releaseSourceWarnings } from '../src/run-preflight.mjs';
import { checkTaskBranch } from '../src/task-branch.mjs';
import { projectIo } from '../src/pump.mjs';
import { fixtures, snapshot } from './backlog-helpers.mjs';
import { placeStandIn } from './stand-in-binary.mjs';

// An id no real task uses, because the merge route's temporary folder is named after it. The pid and the random part
// keep two runs of this file apart, so their folders never meet even if the redirect below were removed.
const ID = `T-${process.pid}${randomBytes(4).readUInt32BE()}`;
const BRANCH = `hb/task/${ID}`;
const ACTOR = 'claude:tester';
// Two suites on one machine would otherwise share os.tmpdir()/hb-fix-<ID>, and one run's cleanup can delete
// the other's worktree between the printed commands. Point os.tmpdir() at a folder of this test process.
const OS_TMP = fs.mkdtempSync(path.join(TEST_TMP, 'os-tmp-'));
for (const v of ['TMPDIR', 'TMP', 'TEMP']) process.env[v] = OS_TMP;
const TMP = path.join(os.tmpdir(), `hb-fix-${ID}`);
after(() => removeFolder(TMP));
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true }).trim();
const ledger = (dir, release) => fs.writeFileSync(path.join(dir, '.harness/ledger.json'), `${JSON.stringify({ release, files: {} })}\n`);

// A linked node binary under tools/archon/ is the stand-in Archon; a --require shim records the child environment.
const platform = `${process.platform}-${process.arch}`;
const archonRoot = fs.mkdtempSync(path.join(TEST_TMP, 'hb-preflight-archon-'));
const home = path.join(archonRoot, 'home');
const STATE = path.join(archonRoot, 'state');
const bin = path.join(home, `.dev-harness/tools/archon/test/${path.basename(process.execPath)}`);
fs.mkdirSync(path.dirname(bin), { recursive: true });
fs.mkdirSync(STATE);
placeStandIn(bin);
// runWorkflow's own queries answer {runs: []}; `workflow run` records HB_INTEGRATION_BRANCH and ends.
const shim = path.join(archonRoot, 'shim.cjs');
fs.writeFileSync(shim, `if (/[\\\\/]tools[\\\\/]archon[\\\\/]/.test(process.execPath)) {
  const fs = require('fs'), path = require('path');
  const f = (n) => path.join(${JSON.stringify(STATE)}, n);
  const out = (o) => fs.writeSync(1, JSON.stringify(o));
  const [sub] = process.argv.slice(2);
  fs.appendFileSync(f('argv.jsonl'), JSON.stringify(process.argv.slice(2)) + '\\n');
  if (sub === 'runs' || sub === 'status') out({ runs: [] });
  else if (sub === 'run') fs.appendFileSync(f('env.jsonl'), JSON.stringify({ HB_INTEGRATION_BRANCH: process.env.HB_INTEGRATION_BRANCH ?? null }) + '\\n');
  process.exit(0);
}`);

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
// `cut: 'b'` moves the task branch to the rel-B commit: its ledger names the active release while its tree can still
// hold older release source. `.harness/.gitignore` names releases/ as hb writes it, so only `git add -f` entries count.
// Each set of options is built once per file; every test gets its own copy.
const setup = (opts = {}) => snapshot(`preflight ${JSON.stringify(opts)}`, () => build(opts));
function build({ ownCommit = false, claim = ACTOR, integration = '', roles = true, releaseSource = [], cut = 'a', stage = null, owed = [], settingsOnly = false, conflictYaml = null, names = null } = {}) {
  const root = fs.mkdtempSync(path.join(TEST_TMP, 'hb-preflight-'));
  const remote = path.join(root, 'remote.git');
  git(root, 'init', '-q', '--bare', '-b', 'main', remote);
  const project = clone(root, remote, 'p');
  fs.mkdirSync(path.join(project, '.harness/bin'), { recursive: true });
  fs.writeFileSync(path.join(project, '.git/info/exclude'), '.harness/bin/\n.harness/stub.json\n.harness/active.json\n');
  fs.writeFileSync(path.join(project, 'README.md'), 'readme\n');
  fs.writeFileSync(path.join(project, '.harness/.gitignore'), 'releases/\n');
  // A settings-only release: the two release commits differ only in the recorded provider and model, plus the release name.
  const settings = (provider, model) => settingsOnly && fs.writeFileSync(path.join(project, '.harness/settings.json'), JSON.stringify({ provider, model }));
  settings('claude', 'opus');
  ledger(project, 'rel-A');
  const a = commit(project, 'release A');
  git(project, 'push', '-q', 'origin', 'main', `main:refs/heads/${BRANCH}`);
  ledger(project, 'rel-B');
  settings('deepseek', 'deepseek-chat');
  for (const id of releaseSource) {
    const marker = path.join(project, `.harness/releases/${id}/marker.txt`);
    fs.mkdirSync(path.dirname(marker), { recursive: true });
    fs.writeFileSync(marker, 'x\n');
    git(project, 'add', '-f', `.harness/releases/${id}/marker.txt`);
  }
  const b = commit(project, 'release B');
  git(project, 'push', '-q', 'origin', 'main');
  if (cut === 'b') git(project, 'push', '-q', 'origin', `${b}:refs/heads/${BRANCH}`);
  fs.writeFileSync(path.join(project, '.harness/active.json'), `${JSON.stringify({ release: 'rel-B', history: [] })}\n`);
  // The active release names the stand-in Archon, so runWorkflow can spawn: its shim records the child environment.
  fs.mkdirSync(path.join(project, '.harness/releases/rel-B'), { recursive: true });
  fs.writeFileSync(path.join(project, '.harness/releases/rel-B/release.json'), JSON.stringify({
    id: 'rel-B', archon: { effort: 'max' }, tools: { archon: { version: 'test', bin: { [platform]: path.basename(process.execPath) } } },
  }));
  const other = clone(root, remote, 'other');
  git(other, 'checkout', '-q', BRANCH);
  if (ownCommit) {
    fs.writeFileSync(path.join(other, 'work.txt'), 'work\n');
    commit(other, 'own work');
    git(other, 'push', '-q', 'origin', BRANCH);
  }
  // The task branch's own hornbook-conflict workflow and names.mjs, as its release rendered them.
  if (conflictYaml !== null) {
    const file = path.join(other, '.archon/workflows/hornbook/hornbook-conflict/hornbook-conflict.yaml');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, conflictYaml);
    if (names !== null) {
      fs.mkdirSync(path.join(other, '.archon/workflows/hornbook/.shared'), { recursive: true });
      fs.writeFileSync(path.join(other, '.archon/workflows/hornbook/.shared/names.mjs'), names);
    }
    commit(other, 'release A workflow');
    git(other, 'push', '-q', 'origin', BRANCH);
  }
  // A stub task script answers status and show from .harness/stub.json. Its refresh reply merges origin/main into the task
  // branch and pushes it, as hb task refresh does, and records each refresh call so a test can see the gate skipped it.
  fs.writeFileSync(path.join(project, '.harness/bin/task.mjs'), `import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { removeFolder } from ${JSON.stringify(new URL('./remove-folder.mjs', import.meta.url).href)};
const stub = JSON.parse(fs.readFileSync(new URL('../stub.json', import.meta.url), 'utf8'));
const cmd = process.argv[2];
if (cmd === 'refresh') {
  fs.appendFileSync(new URL('../refresh.jsonl', import.meta.url), JSON.stringify(process.argv.slice(2)) + '\\n');
  const r = stub.refresh;
  if (!r) { process.stderr.write('task: the stub has no refresh reply\\n'); process.exit(1); }
  const branch = 'hb/task/' + r.id;
  const id = ['-c', 'user.name=tester', '-c', 'user.email=tester@example.com', '-c', 'commit.gpgsign=false'];
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'stub-refresh-'));
  const dir = path.join(parent, 'wt');
  let files = null;
  try {
    execFileSync('git', [...id, 'fetch', '-q', 'origin'], { cwd: process.cwd(), windowsHide: true });
    execFileSync('git', [...id, 'worktree', 'add', '-q', '--detach', dir, 'origin/' + branch], { cwd: process.cwd(), windowsHide: true });
    const merged = spawnSync('git', [...id, 'merge', '--no-edit', 'origin/main'], { cwd: dir, encoding: 'utf8', windowsHide: true });
    if (merged.status === 0) execFileSync('git', [...id, 'push', '-q', 'origin', 'HEAD:refs/heads/' + branch], { cwd: dir, windowsHide: true });
    else files = execFileSync('git', [...id, 'diff', '--name-only', '--diff-filter=U'], { cwd: dir, encoding: 'utf8', windowsHide: true }).trim().split('\\n').filter(Boolean);
  } finally {
    spawnSync('git', ['worktree', 'remove', '--force', dir], { cwd: process.cwd(), windowsHide: true });
    removeFolder(parent);
  }
  if (files) {
    process.stderr.write('task: merging origin/main into ' + branch + ' conflicts in ' + files.join(', ') + '; nothing was pushed and ' + branch + ' is unchanged.\\n');
    process.exit(1);
  }
  process.stdout.write(JSON.stringify({ id: r.id, stage: 'IMPLEMENTING', integration: 'main', outcome: 'pushed', release: { from: r.from, to: r.to } }));
  process.exit(0);
}
process.stdout.write(JSON.stringify(stub[cmd]));
`);
  fs.writeFileSync(path.join(project, '.harness/stub.json'), JSON.stringify({
    status: { id: ID, claim: claim ? { actor: { id: claim }, baseline: a } : null, batchBaseline: a },
    show: { id: ID, version: 'f'.repeat(64), derived: { version: 'f'.repeat(64), stage, claim: claim ? { actor: { id: claim }, baseline: a } : null, batchBaseline: a, gates: [{ into: 'IMPLEMENTING', ok: true }], open: { task: [], code: [], owed } }, meta: { title: 'Stub task', integration, ...(roles && { po: 'human:po', owner: 'human:po' }) }, sections: { description: 'd', scope: 's', excluded: 'e', acceptance: [{ text: 'a' }], dod: [{ text: 'd' }], plan: 'p' } },
  }));
  return { root, remote, project, other, a, b };
}

const stale = (project) => preflightRun(project, 'hornbook-task', '', { task: ID, actor: ACTOR });
const POINTER = 'Run hb brief to see the current claims, runs and next steps.';
// Every refusal a preflight throws ends with the pointer, wherever its own words stop.
const refusal = (fn) => {
  try { fn(); } catch (e) {
    assert.ok(e.message.endsWith(`\n${POINTER}`), e.message);
    return e.message;
  }
  assert.fail('expected a refusal');
};
const commands = (msg) => msg.split('\n').filter((l) => /^(git|hb) /.test(l));
// The refresh reply the stub gives, and how many times the preflight asked for it.
const stubRefresh = (project, reply) => {
  const file = path.join(project, '.harness/stub.json');
  const stub = JSON.parse(fs.readFileSync(file, 'utf8'));
  stub.refresh = reply;
  fs.writeFileSync(file, JSON.stringify(stub));
};
const emptyRuns = (project) => fs.writeFileSync(path.join(project, '.harness/runs.jsonl'), '');
const refreshCalls = (project) => {
  const file = path.join(project, '.harness/refresh.jsonl');
  return fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).length : 0;
};
const tmp = `"${TMP.replace(/\\/g, '/')}"`;
const MERGE = ['git fetch origin', `git worktree add --detach ${tmp} origin/${BRANCH}`, `git -C ${tmp} merge --no-edit origin/main`,
  `git -C ${tmp} push origin HEAD:${BRANCH}`, `git worktree remove ${tmp}`];
const REFRESH = `hb task refresh ${ID} --as ${ACTOR}`;
const RESTART = [`hb task release ${ID} --reason "stale harness branch" --as ${ACTOR}`, `hb task claim ${ID} --as ${ACTOR}`];

function buildPreview(project) {
  writeFile(path.join(project, '.archon/workflows/hornbook/hornbook-task/hornbook-task.yaml'),
    'name: hornbook-task\nnodes:\n  - id: gather\n    bash: echo hi\n');
  return preflightReport(project, 'hornbook-task', { task: ID, actor: ACTOR, env: { HB_HOME: home } });
}

test('a stale task branch with no own commits offers release-and-claim-again before the merge route', () => {
  const { project } = setup();
  const msg = refusal(() => stale(project));
  assert.match(msg, new RegExp(`origin's ${BRANCH} holds harness rel-A, but this project's active harness is rel-B`));
  assert.match(msg, /has no commits of its own, so release it and claim again/);
  assert.match(msg, /A released task needs the PO's approval again/);
  assert.match(msg, /A merge keeps the old claim baseline; the commits which came in with the merge are left out of the review:/);
  assert.doesNotMatch(msg, /would also cover commits from before/);
  assert.ok(msg.indexOf(`hb task ready ${ID}`) < msg.indexOf(`hb task release ${ID}`));
  assert.ok(msg.indexOf(`hb task release ${ID}`) < msg.indexOf(`hb task claim ${ID}`));
  assert.ok(msg.indexOf(`hb task claim ${ID}`) < msg.indexOf(`Or merge origin/main`));
  // The one-step form of the merge alternative is offered after release-and-claim and before any git command.
  assert.ok(msg.indexOf(`hb task claim ${ID}`) < msg.indexOf(REFRESH));
  assert.ok(msg.indexOf(REFRESH) < msg.indexOf('git fetch origin'));
  assert.match(msg, /leave this checkout's branch and files unchanged/);
  assert.match(msg, new RegExp(`resolve and commit it in ${tmp.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}, then continue with the push`));
  assert.deepEqual(commands(msg), [...RESTART, REFRESH, ...MERGE]);
  const report = buildPreview(project);
  assert.equal(report.ok, false);
  assert.ok(report.lines.at(-1).includes(REFRESH) && report.lines.at(-1).endsWith(POINTER), report.lines.join('\n'));
  assert.equal(refreshCalls(project), 0);
  assert.match(report.lines.join('\n'), /build source: origin\/hb\/task\/.*release rel-A .*activation unknown/);
});

test('a stale task branch with its own commits gets only the merge route', () => {
  const msg = refusal(() => stale(setup({ ownCommit: true }).project));
  assert.doesNotMatch(msg, /has no commits of its own|PO's approval again|old claim baseline/);
  assert.match(msg, /hb task refresh/);
  // The refresh line is the first fix command, before any git line.
  assert.ok(msg.indexOf(REFRESH) < msg.indexOf('git fetch origin'));
  assert.deepEqual(commands(msg), [REFRESH, ...MERGE]);
});

test('the printed merge route, run as printed, fixes origin and leaves this checkout alone', () => {
  const { root, project } = setup({ ownCommit: true });
  git(project, 'fetch', '-q', 'origin');
  git(project, 'worktree', 'add', '-q', '-b', BRANCH, path.join(root, 'wt'), `origin/${BRANCH}`);
  fs.appendFileSync(path.join(project, 'README.md'), 'uncommitted\n');
  const state = () => [git(project, 'branch', '--show-current'), git(project, 'status', '--porcelain'), git(project, 'worktree', 'list', '--porcelain')];
  const before = state();
  // Only the git lines: a printed hb command would start whatever hb the test machine has.
  for (const line of commands(refusal(() => stale(project))).filter((l) => l.startsWith('git '))) execSync(line, { cwd: project, stdio: 'pipe', windowsHide: true });
  assert.deepEqual(state(), before);
  assert.match(before[1], /README\.md/);
  assert.equal(fs.existsSync(TMP), false);
  assert.doesNotThrow(() => checkTaskBranch(project, ID, { integration: 'main', actor: ACTOR }));
  assert.ok(git(project, 'ls-remote', 'origin', `refs/heads/${BRANCH}`));
});

// A task past building is refused before the claim and branch checks, with the route that lands or accepts it.
const stageRefusal = (opts) => refusal(() => preflightRun(setup(opts).project, 'hornbook-task', '', { task: ID, actor: ACTOR }));
const LANE_ROUTE = ['hb lane prep', 'hb lane check', 'hb lane land', 'hb run hornbook-integrate'];

test('a task at VERIFY is refused with the lane route before the claim and branch checks', () => {
  // Unclaimed before the change printed the claim-missing refusal; claimed with a stale branch printed the stale refusal.
  for (const opts of [{ stage: 'VERIFY', claim: null }, { stage: 'VERIFY' }]) {
    const msg = stageRefusal(opts);
    for (const part of LANE_ROUTE) assert.ok(msg.includes(part), `${part} missing: ${msg}`);
    // The owner routes are runnable as printed: an owner-decision receipt needs a channel, and a reject a reason.
    assert.match(msg, /hb task accept \S+ --as \S+ --channel/);
    assert.match(msg, /hb task reject \S+ --to REVIEW --reason \S+ --as \S+ --channel/);
    assert.doesNotMatch(msg, /must be claimed by|holds harness rel-A|has no commits of its own/);
  }
});

test('a VERIFY task with an accepted finding still owed keeps its repair run', () => {
  const { project } = setup({ stage: 'VERIFY', cut: 'b', owed: [{ receipt: 'receipts/recheck-1.json', finding: 'F1', text: 'fix it' }] });
  assert.doesNotThrow(() => preflightRun(project, 'hornbook-task', '', { task: ID, actor: ACTOR }));
});

// DH-1862: a hornbook-conflict run of the task passed and delivered a merge that still fails a check (conflict-build.json
// in its artifacts); the build that fixes it starts at VERIFY, until a hornbook-task run of the task passes after it.
const journal = (project, rows) => fs.appendFileSync(path.join(project, '.harness/runs.jsonl'), rows.map((r) => `${JSON.stringify(r)}\n`).join(''));
function conflictRepaired(project, { build = true } = {}) {
  const artifacts = fs.mkdtempSync(path.join(path.dirname(project), 'conflict-artifacts-'));
  fs.writeFileSync(path.join(artifacts, 'run-record.json'), JSON.stringify({ verdict: 'passed' }));
  if (build) fs.writeFileSync(path.join(artifacts, 'conflict-build.json'), JSON.stringify({ reason: 'check changed failed', check: { name: 'changed' } }));
  journal(project, [
    { run: 'conflict-1', workflow: 'hornbook-conflict', deliveryLaunch: { task: ID, branch: 'hb/hornbook-conflict-1' } },
    { run: 'conflict-1', workflow: 'hornbook-conflict', verdict: 'passed', artifacts, at: '2026-12-10T22:20:00Z' },
  ]);
}
const VERIFY_REFUSAL = /is at VERIFY, so its reviewed work is integrated rather than built again/;

test('a VERIFY task whose repaired conflict merge still fails a check gets its build', () => {
  const { project } = setup({ stage: 'VERIFY', cut: 'b' });
  conflictRepaired(project);
  assert.doesNotThrow(() => preflightRun(project, 'hornbook-task', '', { task: ID, actor: ACTOR }));
});

test('a VERIFY task is still refused a build once one passed after the repair, or when the repair left no failing check', () => {
  const built = setup({ stage: 'VERIFY', cut: 'b' });
  conflictRepaired(built.project);
  journal(built.project, [
    { run: 'build-1', workflow: 'hornbook-task', deliveryLaunch: { task: ID, branch: 'hb/hornbook-task-1' } },
    { run: 'build-1', workflow: 'hornbook-task', verdict: 'passed', artifacts: null, at: '2026-12-10T22:50:00Z' },
  ]);
  assert.match(refusal(() => preflightRun(built.project, 'hornbook-task', '', { task: ID, actor: ACTOR })), VERIFY_REFUSAL);

  const clean = setup({ stage: 'VERIFY', cut: 'b' });
  conflictRepaired(clean.project, { build: false });
  assert.match(refusal(() => preflightRun(clean.project, 'hornbook-task', '', { task: ID, actor: ACTOR })), VERIFY_REFUSAL);

  // Another task's repair opens no build of this one.
  const other = setup({ stage: 'VERIFY', cut: 'b' });
  conflictRepaired(other.project);
  journal(other.project, [{ run: 'conflict-1', workflow: 'hornbook-conflict', deliveryLaunch: { task: 'T-other', branch: 'hb/hornbook-conflict-1' } }]);
  assert.match(refusal(() => preflightRun(other.project, 'hornbook-task', '', { task: ID, actor: ACTOR })), VERIFY_REFUSAL);
});

test('a task at ACCEPTANCE is refused with the owner decision, and DONE says the work is accepted', () => {
  const acceptance = stageRefusal({ stage: 'ACCEPTANCE', claim: null });
  assert.match(acceptance, /hb task accept/);
  assert.match(acceptance, /hb task reject/);
  // The routes are runnable as printed: an owner-decision receipt needs a channel.
  assert.match(acceptance, /hb task accept \S+ --as \S+ --channel/);
  assert.match(acceptance, /hb task reject \S+ --to REVIEW --reason \S+ --as \S+ --channel/);
  const done = stageRefusal({ stage: 'DONE', claim: null });
  assert.match(done, /accepted/);
  // The refusal's own words, not the hb brief pointer's "current claims".
  for (const msg of [acceptance, done]) {
    assert.doesNotMatch(msg.slice(0, msg.lastIndexOf(POINTER)), /claim|task branch/);
  }
});

test('a task branch built on a settings-only release is refreshed before its run starts', async () => {
  // The two release commits differ only in their recorded provider and model, and hb's own run records are readable and
  // hold no run of the task, so the stale branch is brought to the active release instead of refused.
  const fx = setup({ settingsOnly: true });
  emptyRuns(fx.project);
  stubRefresh(fx.project, { id: ID, from: 'rel-A', to: 'rel-B' });
  const mainHead = git(fx.project, 'rev-parse', 'origin/main');
  assert.notEqual(git(fx.project, 'rev-parse', `origin/${BRANCH}`), mainHead);
  const plan = stale(fx.project);
  assert.equal(plan.base, BRANCH);
  assert.equal(plan.warnings.filter((w) => /refreshed/.test(w)).length, 1, plan.warnings.join('\n'));
  assert.match(plan.warnings.find((w) => /refreshed/.test(w)), /rel-A.*rel-B/);
  assert.equal(git(fx.project, 'rev-parse', `origin/${BRANCH}`), mainHead);
  assert.equal(git(fx.project, 'rev-parse', 'origin/main'), mainHead);
  assert.equal(refreshCalls(fx.project), 1);

  // runWorkflow takes the same route: it refreshes, then starts the launch on the active release.
  const started = setup({ settingsOnly: true });
  emptyRuns(started.project);
  stubRefresh(started.project, { id: ID, from: 'rel-A', to: 'rel-B' });
  const startedMain = git(started.project, 'rev-parse', 'origin/main');
  fs.rmSync(STATE, { recursive: true, force: true });
  fs.mkdirSync(STATE);
  const cap = captureErrors();
  try {
    // No run is listed, so runWorkflow ends by refusing to name it; the child has already recorded its environment.
    await assert.rejects(runWorkflow(started.project, 'hornbook-task', '', { task: ID, actor: ACTOR }), /cannot tell which run this was/);
  } finally { cap.restore(); }
  assert.equal(cap.errs.filter((e) => /refreshed/.test(e)).length, 1, cap.errs.join('\n'));
  assert.equal(git(started.project, 'rev-parse', `origin/${BRANCH}`), startedMain);
  const recorded = fs.readFileSync(path.join(STATE, 'env.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.deepEqual(recorded, [{ HB_INTEGRATION_BRANCH: 'main' }]);
});

// The task branch and origin/main change the same line, so the refresh's merge conflicts.
function conflicting(opts) {
  const fx = setup(opts);
  git(fx.other, 'checkout', '-q', BRANCH);
  fs.writeFileSync(path.join(fx.other, 'README.md'), 'task side\n');
  commit(fx.other, 'task change');
  git(fx.other, 'push', '-q', 'origin', BRANCH);
  fs.writeFileSync(path.join(fx.project, 'README.md'), 'main side\n');
  commit(fx.project, 'main change');
  git(fx.project, 'push', '-q', 'origin', 'main');
  emptyRuns(fx.project);
  stubRefresh(fx.project, { id: ID, from: 'rel-A', to: 'rel-B' });
  git(fx.project, 'fetch', '-q', 'origin');
  return fx.project;
}

test('a conflicting refresh stops the run, names the files and leaves the branch alone', () => {
  const project = conflicting({ conflictYaml: CONFLICT_MARKER, names: NAMES });
  const before = git(project, 'rev-parse', `origin/${BRANCH}`);
  const command = `hb run hornbook-conflict --task ${ID} --as ${ACTOR}`;
  for (const [profile, expected] of [[undefined, command], ['claude-subscription', `${command} --profile claude-subscription`]]) {
    const msg = refusal(() => preflightRun(project, 'hornbook-task', '', { task: ID, actor: ACTOR, profile, profileResolved: true }));
    assert.match(msg, /holds harness rel-A, but this project's active harness is rel-B/);
    assert.match(msg, /conflicts in README\.md/);
    // The one command is the repair workflow: neither the refresh that just failed nor the steps by hand.
    assert.deepEqual(commands(msg), [expected]);
    assert.doesNotMatch(msg, /hb task refresh|git worktree|by hand|manual/);
    assert.match(msg.slice(msg.indexOf(expected)), /start the build again once that run has passed/);
  }
  assert.equal(refreshCalls(project), 2);
  git(project, 'fetch', '-q', 'origin');
  assert.equal(git(project, 'rev-parse', `origin/${BRANCH}`), before);
  assert.equal(fs.readFileSync(path.join(project, '.harness/runs.jsonl'), 'utf8'), '');
});

test('a conflicting refresh of a branch the conflict workflow cannot take keeps the steps by hand', () => {
  const project = conflicting();
  const before = git(project, 'rev-parse', `origin/${BRANCH}`);
  const msg = refusal(() => stale(project));
  assert.match(msg, /The automatic refresh conflicts in README\.md/);
  assert.deepEqual(commands(msg), [REFRESH, ...MERGE]);
  assert.equal(refreshCalls(project), 1);
  assert.equal(git(project, 'rev-parse', `origin/${BRANCH}`), before);
});

// The line a kept stale refusal adds just above the brief pointer: why the automatic refresh did not run.
const cause = (msg) => msg.split('\n').at(-2);

test('a live or paused run of the task, or unreadable run records, keeps the stale refusal, names why and moves nothing', () => {
  // The records show a live hornbook-task run of this task: the branch is not refreshed under it.
  const live = setup();
  fs.writeFileSync(path.join(live.project, '.harness/runs.jsonl'), `${JSON.stringify({ run: 'live-1', workflow: 'hornbook-task', task: ID })}\n`);
  stubRefresh(live.project, { id: ID, from: 'rel-A', to: 'rel-B' });
  const before = git(live.project, 'rev-parse', `origin/${BRANCH}`);
  const msg = refusal(() => stale(live.project));
  assert.match(msg, new RegExp(`origin's ${BRANCH} holds harness rel-A, but this project's active harness is rel-B`));
  assert.match(cause(msg), new RegExp(`^No automatic refresh: run live-1 of ${ID} is live\\.`));
  assert.equal(refreshCalls(live.project), 0);
  assert.equal(git(live.project, 'rev-parse', `origin/${BRANCH}`), before);

  // A paused run of this task records no end: it resumes in its own worktree, so the branch is not refreshed either.
  const paused = setup();
  fs.writeFileSync(path.join(paused.project, '.harness/runs.jsonl'), [
    { run: 'paused-1', workflow: 'hornbook-task', task: ID },
    { run: 'paused-1', workflow: 'hornbook-task', task: ID, verdict: 'paused' },
  ].map((r) => `${JSON.stringify(r)}\n`).join(''));
  stubRefresh(paused.project, { id: ID, from: 'rel-A', to: 'rel-B' });
  const pausedBefore = git(paused.project, 'rev-parse', `origin/${BRANCH}`);
  const pausedMsg = refusal(() => stale(paused.project));
  assert.match(pausedMsg, /holds harness rel-A, but this project's active harness is rel-B/);
  assert.match(cause(pausedMsg), new RegExp(`^No automatic refresh: run paused-1 of ${ID} is paused\\.`));
  assert.equal(refreshCalls(paused.project), 0);
  assert.equal(git(paused.project, 'rev-parse', `origin/${BRANCH}`), pausedBefore);

  // No run record file at all cannot be read, so the stale refusal stands there too.
  const unreadable = setup();
  stubRefresh(unreadable.project, { id: ID, from: 'rel-A', to: 'rel-B' });
  const unreadableBefore = git(unreadable.project, 'rev-parse', `origin/${BRANCH}`);
  const unreadableMsg = refusal(() => stale(unreadable.project));
  assert.match(unreadableMsg, /holds harness rel-A, but this project's active harness is rel-B/);
  assert.match(cause(unreadableMsg), /^No automatic refresh: hb's run records \(.*runs\.jsonl\) could not be read\./);
  assert.equal(refreshCalls(unreadable.project), 0);
  assert.equal(git(unreadable.project, 'rev-parse', `origin/${BRANCH}`), unreadableBefore);
});

// A stale branch with one row in runs.jsonl and a clean merge is refreshed once, and the run starts on rel-B.
function refreshedPast(row) {
  const fx = setup();
  fs.writeFileSync(path.join(fx.project, '.harness/runs.jsonl'), `${JSON.stringify(row(fx.project))}\n`);
  stubRefresh(fx.project, { id: ID, from: 'rel-A', to: 'rel-B' });
  const mainHead = git(fx.project, 'rev-parse', 'origin/main');
  const plan = stale(fx.project);
  assert.equal(refreshCalls(fx.project), 1);
  assert.equal(plan.warnings.filter((w) => /refreshed/.test(w)).length, 1, plan.warnings.join('\n'));
  assert.equal(git(fx.project, 'rev-parse', `origin/${BRANCH}`), mainHead);
}

test('a live run with no recorded task does not stop the refresh', () => {
  // A supervised hornbook-groom launch with no task and a fresh heartbeat in its log is not a run of this task.
  const token = 'a'.repeat(24);
  refreshedPast((project) => {
    const log = path.join(project, '.harness/last-run-groom.log');
    fs.writeFileSync(log, `heartbeat ${token} ${new Date().toISOString()}\n`);
    return { run: 'groom-1', workflow: 'hornbook-groom', token, log };
  });
});

test('a live run of another task does not stop the refresh', () => {
  refreshedPast(() => ({ run: 'other-1', workflow: 'hornbook-task', task: `${ID}-other` }));
});

test('a refresh that fails without a conflict keeps the refusal and says how it failed', () => {
  const fx = setup();
  emptyRuns(fx.project);
  // The stub has no refresh reply, so its refresh exits 1 with one stderr line and pushes nothing.
  const before = git(fx.project, 'rev-parse', `origin/${BRANCH}`);
  const msg = refusal(() => stale(fx.project));
  assert.match(msg, /holds harness rel-A, but this project's active harness is rel-B/);
  assert.equal(cause(msg), 'The automatic refresh failed: task refresh: task: the stub has no refresh reply');
  assert.equal(refreshCalls(fx.project), 1);
  assert.equal(git(fx.project, 'rev-parse', `origin/${BRANCH}`), before);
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
});

// DH-1364: a conflict run merges origin/<integration> into the task branch and checks the release on the merged tree, so
// a branch on an older release is taken. Since DH-2198 the run's own (active) workflow decides, not the branch's copy: only a
// branch whose names.mjs lacks STATE_DIRS, which that workflow's provenance node imports before the merge, stays refused.
const conflictRun = (project) => preflightRun(project, 'hornbook-conflict', '', { task: ID, actor: ACTOR });
const CONFLICT_MARKER = 'name: hornbook-conflict\nnodes:\n  # hb:conflict-merged-release-check\n';
const NAMES = "export const STATE_DIRS = ['.hornbook', '.harness'];\n";

test('hornbook-conflict takes a task branch one release behind whose own workflow carries the merged-release check', () => {
  const { project } = setup({ conflictYaml: CONFLICT_MARKER, names: NAMES });
  const { base, message } = conflictRun(project);
  assert.equal(base, BRANCH);
  assert.equal(message, ID);
});

test('hornbook-conflict keeps the stale refusal for a behind branch without a names.mjs exporting STATE_DIRS', () => {
  for (const conflictYaml of ['name: hornbook-conflict\nnodes:\n', null]) {
    const { project } = setup({ conflictYaml, ownCommit: conflictYaml === null });
    const msg = refusal(() => conflictRun(project));
    assert.match(msg, new RegExp(`origin's ${BRANCH} holds harness rel-A, but this project's active harness is rel-B`));
    let direct;
    try { checkTaskBranch(project, ID, { integration: 'main', actor: ACTOR }); } catch (e) { direct = e; }
    assert.equal(direct.refusal, 'stale-task-branch');
    assert.equal(msg, `${direct.message}\n${POINTER}`, "today's stale refusal, word for word");
  }
});

// DH-1701: the run merges origin/<integration> before anything reads the release files, so a behind branch's files are
// checked on origin/<integration>; a file origin/<integration> lacks too is still refused.
test('hornbook-conflict checks a behind branch\'s release files on origin/<integration>, not the task branch', () => {
  for (const onMain of [true, false]) {
    const { project } = setup({ conflictYaml: CONFLICT_MARKER, names: NAMES });
    fs.writeFileSync(path.join(project, '.harness/ledger.json'), `${JSON.stringify({ release: 'rel-B', files: { 'release-owned.txt': 'x' } })}\n`);
    if (onMain) {
      fs.writeFileSync(path.join(project, 'release-owned.txt'), 'owned\n');
      git(project, 'add', 'release-owned.txt');
      git(project, 'commit', '-qm', 'release file on main');
      git(project, 'push', '-q', 'origin', 'main');
      const { base, message } = conflictRun(project);
      assert.equal(base, BRANCH);
      assert.equal(message, ID);
    } else {
      assert.match(refusal(() => conflictRun(project)), /lacks 1 file\(s\) the active release needs[^\n]*release-owned\.txt/);
    }
  }
});

// DH-1511: a task branch that already holds origin/<integration> (a hand merge got there first) has nothing to merge, so
// the launch stops with one line before any Archon call instead of a run its prepare gate refuses.
test('hornbook-conflict on a task branch that already holds the integration head starts nothing and says so in one line', async () => {
  const { project } = setup({ cut: 'b', ownCommit: true });
  assert.equal(git(project, 'merge-base', `origin/${BRANCH}`, 'origin/main'), git(project, 'rev-parse', 'origin/main'));
  fs.rmSync(STATE, { recursive: true, force: true });
  fs.mkdirSync(STATE);
  const saved = { HB_HOME: process.env.HB_HOME, NODE_OPTIONS: process.env.NODE_OPTIONS };
  process.env.HB_HOME = home; process.env.NODE_OPTIONS = `--require="${shim.replaceAll('\\', '/')}"`;
  let error = null;
  try { await runWorkflow(project, 'hornbook-conflict', '', { task: ID, actor: ACTOR }); } catch (e) { error = e; } finally {
    for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
  }
  // The only Archon call is the stale-run read every launch makes before its preflight (DH-1187); no workflow call.
  const calls = fs.readFileSync(path.join(STATE, 'argv.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.deepEqual(calls, [['status', '--json']]);
  assert.ok(error, 'the launch did not fail');
  assert.equal(error.message, `${BRANCH} already holds origin/main; nothing to merge, nothing launched`);
});

test('a task whose integration branch origin lacks is refused before start, in both run modes', () => {
  const fix = 'origin has no release.';
  for (const noWorktree of [false, true]) {
    const { project } = setup({ integration: 'release' });
    const opts = { task: ID, actor: ACTOR, ...(noWorktree && { noWorktree: true }) };
    const advice = refusal(() => preflightRun(project, 'hornbook-task', '', opts));
    assert.ok(advice.startsWith(fix), advice);
    assert.ok(advice.includes('Branch (literal JSON data): "release"'), advice);
    assert.ok(advice.includes('Fetch refspec (literal JSON data): "refs/heads/release:refs/remotes/origin/release"'), advice);
    assert.ok(advice.endsWith(`\n${POINTER}`), advice);
    for (const part of [`hb task save ${ID}`, `hb run hornbook-groom --task ${ID}`, '--claimed', 'Scope-change clears the counted claim', `hb task ready ${ID}`, `hb task claim ${ID} --as <original-claimant>`, 'own commits', 'original baseline', 'fully contained', 'new baseline', 'Do not release']) assert.ok(advice.includes(part), `${part} missing: ${advice}`);
  }
});

test('preflight preserves a shell-sensitive missing integration as literal data rather than a push command', () => {
  const branch = 'topic$HOME', { project } = setup({ integration: branch });
  const advice = refusal(() => preflightRun(project, 'hornbook-task', '', { task: ID, actor: ACTOR, noWorktree: true }));
  assert.ok(advice.includes(`Branch (literal JSON data): ${JSON.stringify(branch)}`), advice);
  assert.ok(advice.includes(`Fetch refspec (literal JSON data): ${JSON.stringify(`refs/heads/${branch}:refs/remotes/origin/${branch}`)}`), advice);
  assert.doesNotMatch(advice, /git (?:fetch|push) origin/);
});

test('matching releases pass with the task message, the task branch as base and the integration branch', () => {
  let fx = setup();
  git(fx.project, 'push', '-q', '-f', 'origin', `main:refs/heads/${BRANCH}`);
  const { message, base, integration } = stale(fx.project);
  assert.equal(base, BRANCH);
  assert.equal(integration, 'main');
  assert.match(message, /\nClaim baseline: [0-9a-f]{40}$/);
  assert.match(message, new RegExp(`^Backlog task ${ID} \\(version f{12}\\): Stub task`));
  // The review range line follows the batch baseline line and names the integration branch.
  assert.match(message, /\nBatch baseline: [0-9a-f]{40}\nReview range: origin\/main\.\.\.HEAD\n/);
  git(fx.other, 'checkout', '-q', 'main');
  ledger(fx.other, 'rel-C');
  commit(fx.other, 'Advance integration after claim');
  git(fx.other, 'push', '-q', 'origin', 'main');
  const report = buildPreview(fx.project);
  const output = report.lines.join('\n');
  assert.equal(report.ok, true, output);
  assert.ok(output.includes(`build source: origin/${BRANCH} at ${fx.b.slice(0, 10)}`), output);
  assert.match(output, /build source: .*release rel-B .*activation unknown/);
  assert.ok(output.includes(`target origin/main, claim baseline ${fx.a}`), output);
  // A named integration branch is returned as it is, and an absent one is refused.
  fx = setup({ integration: 'release' });
  git(fx.project, 'push', '-q', '-f', 'origin', `main:refs/heads/${BRANCH}`, 'main:refs/heads/release');
  const named = stale(fx.project);
  assert.equal(named.integration, 'release');
  assert.match(named.message, /\nReview range: origin\/release\.\.\.HEAD\n/);
});

test('the review range of a task started on another task begins at its start commit, and the message says it replaces the usual one', () => {
  const { project, b } = setup({ cut: 'b' });
  const file = path.join(project, '.harness/stub.json');
  const stub = JSON.parse(fs.readFileSync(file, 'utf8'));
  const message = (startedOn) => {
    Object.assign(stub.show.derived, { batchBaseline: b, claim: { ...stub.show.derived.claim, baseline: b }, startedOn });
    fs.writeFileSync(file, JSON.stringify(stub));
    return stale(project).message;
  };
  const early = message({ task: 'T-1', commit: b, ownRange: true });
  assert.match(early, new RegExp(`\\nReview range: ${b}\\.\\.\\.HEAD\\n`));
  assert.match(early, /\n.*started on the reviewed branch of T-1.*replaces origin\/main\.\.\.HEAD in every step/);
  // Once the integration branch holds the first task's change, the range is the usual one again.
  const later = message({ task: 'T-1', commit: b, ownRange: false });
  assert.match(later, /\nReview range: origin\/main\.\.\.HEAD\n/);
  assert.doesNotMatch(later, /started on the reviewed branch/);
});

test('an unanswered coordinator stop refuses the managed rerun before Archon starts; an answer records the coordinator-stop recovery', () => {
  const fx = setup();
  git(fx.project, 'push', '-q', '-f', 'origin', `main:refs/heads/${BRANCH}`);
  // The active release binds implement to claude/opus, as the prior run's record says it ran.
  fs.writeFileSync(path.join(fx.project, '.harness/releases/rel-B/release.json'), JSON.stringify({
    id: 'rel-B', archon: { provider: 'claude', model: 'opus' },
    tools: { archon: { version: 'test', bin: { [platform]: path.basename(process.execPath) } } },
  }));
  const artifacts = path.join(fx.root, 'artifacts', 'prior');
  const version = 'f'.repeat(64);
  fs.mkdirSync(artifacts, { recursive: true });
  fs.writeFileSync(path.join(artifacts, 'run-record.json'), JSON.stringify({
    run: 'prior-run', workflow: 'hornbook-task', status: 'failed', verdict: 'blocked', artifacts,
    workingPath: path.join(fx.root, 'wt'),
    provenance: { criteriaSnapshot: { id: ID, version: version.slice(0, 12) }, task: `Backlog task ${ID} (version ${version}): x`, requestedModel: 'opus' },
    bindings: { implement: { provider: 'claude', requestedModel: 'opus' } },
    steps: { implement: { provider: 'claude', state: 'failed', sessionIds: ['prior-s'], origin: 'fresh', resumeFrom: null } },
    stopped: null,
  }));
  fs.writeFileSync(path.join(artifacts, 'implement-diagnostic.json'), JSON.stringify({ ok: false, blocked: true, message: 'coordinator-owned work stops retries; choose the storage shape', count: 1, checks: [] }));
  // The prior run's receipt advanced the ledger and its commit moved the derived gates after it pinned its context, so
  // the pinned whole `hb task show` differs from the current one; the task's own content is unchanged and nothing has
  // answered the stop, which must still refuse.
  const stubFile = path.join(fx.project, '.harness/stub.json');
  const stub = JSON.parse(fs.readFileSync(stubFile, 'utf8'));
  stub.show.ledger = 'c'.repeat(40);
  stub.show.raw = `# ${ID} Stub task\n`;
  fs.writeFileSync(stubFile, JSON.stringify(stub));
  const show = stub.show;
  fs.writeFileSync(path.join(artifacts, 'task-context.json'), JSON.stringify({
    ...show, ledger: 'b'.repeat(40), derived: { ...show.derived, gates: [{ into: 'IMPLEMENTING', ok: true, reasons: ['pinned before the stop'] }] },
  }));
  // The delivery launch line hb writes at launch comes before the verdict line it appends when the run is recorded.
  fs.writeFileSync(path.join(fx.project, '.harness/runs.jsonl'), [
    { run: 'prior-run', workflow: 'hornbook-task', deliveryLaunch: { task: ID, branch: 'hb/hornbook-task-9', taskBranch: BRANCH } },
    { run: 'prior-run', workflow: 'hornbook-task', at: '2026-11-06T10:05:00Z', artifacts, verdict: 'blocked' },
  ].map((l) => JSON.stringify(l)).join('\n') + '\n');
  const refused = refusal(() => preflightRun(fx.project, 'hornbook-task', '', { task: ID, actor: ACTOR }));
  assert.match(refused, /coordinator-owned work stops retries; choose the storage shape/);
  assert.match(refused, new RegExp(`hb task save ${ID}`));
  // The PO's own route is named beside the notes and the run message.
  assert.ok(refused.includes(`hb task interpret ${ID} --run prior-run`), refused);
  // A decision recorded in the task's own content answers the stop with no rerun message. Implementation Notes are
  // outside the task version, so only comparing the content itself sees it.
  stub.show.sections = { ...stub.show.sections, notes: 'Use the flat storage shape for the new store.' };
  fs.writeFileSync(stubFile, JSON.stringify(stub));
  const answered = preflightRun(fx.project, 'hornbook-task', '', { task: ID, actor: ACTOR });
  assert.equal(answered.recovery.action, 'fresh');
  assert.equal(answered.recovery.code, 'unsupported');
  assert.equal(answered.recovery.source.kind, 'coordinator-stop');
  // An answer in the run message lets the rerun start, and its launch records the source and the reason it starts fresh
  // on the pinned Archon (no cross-run resume mechanism).
  const saved = { HB_HOME: process.env.HB_HOME, NODE_OPTIONS: process.env.NODE_OPTIONS };
  process.env.HB_HOME = home; process.env.NODE_OPTIONS = `--require="${shim.replaceAll('\\', '/')}"`;
  let prep;
  try { prep = prepareRun(fx.project, 'hornbook-task', 'use the flat storage shape', { task: ID, actor: ACTOR }); } finally {
    for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
  }
  assert.equal(prep.deliveryLaunch.taskBranch, BRANCH);
  assert.equal(prep.deliveryLaunch.recovery.action, 'fresh');
  assert.equal(prep.deliveryLaunch.recovery.code, 'unsupported');
  assert.equal(prep.deliveryLaunch.recovery.source.run, 'prior-run');
  assert.equal(prep.deliveryLaunch.recovery.source.kind, 'coordinator-stop');
  assert.equal(prep.deliveryLaunch.recovery.source.sessionId, 'prior-s');
  const intent = fs.readFileSync(path.join(fx.project, '.harness/runs.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)).find((l) => !l.run && l.deliveryLaunch?.task === ID);
  assert.deepEqual(intent.deliveryLaunch.recovery, prep.deliveryLaunch.recovery);
  assert.equal(intent.deliveryLaunch.taskBranch, BRANCH);
});

test('a --no-worktree run refreshes origin/<integration> before Archon starts', () => {
  const fx = setup();
  const before = git(fx.project, 'rev-parse', 'refs/remotes/origin/main');
  git(fx.other, 'fetch', '-q', 'origin');
  git(fx.other, 'checkout', '-q', '-b', 'advance', 'origin/main');
  fs.writeFileSync(path.join(fx.other, 'ahead.txt'), 'ahead\n');
  const ahead = commit(fx.other, 'advance main');
  git(fx.other, 'push', '-q', 'origin', 'HEAD:refs/heads/main');
  const { integration } = preflightRun(fx.project, 'hornbook-task', '', { task: ID, actor: ACTOR, noWorktree: true });
  assert.equal(integration, 'main');
  assert.notEqual(before, ahead);
  assert.equal(git(fx.project, 'rev-parse', 'refs/remotes/origin/main'), ahead);
});

test('runChildEnv adds the absolute CLI entry, the Archon binary and the integration branch only when one is known, and never keeps an inherited CLI or Archon', () => {
  const cli = fileURLToPath(new URL('../bin/hb.mjs', import.meta.url));
  const archon = path.join(TEST_TMP, 'archon');
  assert.ok(path.isAbsolute(cli) && fs.existsSync(cli));
  assert.ok(path.isAbsolute(archon));
  assert.deepEqual(runChildEnv({ A: '1' }, 'url', 'main', undefined, archon), { A: '1', HB_READONLY: 'url', HB_CLI: cli, HB_ARCHON: archon, HB_INTEGRATION_BRANCH: 'main' });
  assert.deepEqual(runChildEnv({ A: '1' }, 'url', undefined, undefined, archon), { A: '1', HB_READONLY: 'url', HB_CLI: cli, HB_ARCHON: archon });
  assert.deepEqual(runChildEnv({ HB_INTEGRATION_BRANCH: 'kept' }, 'url'), { HB_INTEGRATION_BRANCH: 'kept', HB_READONLY: 'url', HB_CLI: cli });
  assert.equal(runChildEnv({ HB_CLI: '/elsewhere/hb.mjs' }, 'url').HB_CLI, cli);
  assert.equal(runChildEnv({ HB_ARCHON: '/elsewhere/archon' }, 'url', undefined, undefined, archon).HB_ARCHON, archon);
  assert.equal(runChildEnv({ HB_ARCHON: '/elsewhere/archon' }, 'url').HB_ARCHON, undefined);
  assert.equal(runChildEnv({ HB_PUMP_ROUTE: 'key' }, 'url').HB_PUMP_ROUTE, undefined, 'the route key of a pump stays with hb (DH-2616)');
});

test('runWorkflow gives the task integration branch to the Archon child', async () => {
  const { project } = setup();
  fs.rmSync(STATE, { recursive: true, force: true });
  fs.mkdirSync(STATE);
  const saved = { HB_HOME: process.env.HB_HOME, NODE_OPTIONS: process.env.NODE_OPTIONS };
  process.env.HB_HOME = home;
  process.env.NODE_OPTIONS = `--require="${shim.replaceAll('\\', '/')}"`;
  try {
    // No run is listed, so runWorkflow ends by refusing to name it; the child has already recorded its environment.
    await assert.rejects(runWorkflow(project, 'hornbook-task', '', { task: ID, actor: ACTOR, noWorktree: true }), /cannot tell which run this was/);
  } finally {
    for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
  }
  const recorded = fs.readFileSync(path.join(STATE, 'env.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.deepEqual(recorded, [{ HB_INTEGRATION_BRANCH: 'main' }]);
});

test('no active release, a missing branch, an unreadable origin or a missing ledger each refuse with their cause', () => {
  let fx = setup();
  fs.rmSync(path.join(fx.project, '.harness/active.json'));
  assert.match(refusal(() => stale(fx.project)), /^no active harness in this project$/m);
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

test('the branch check runs only for hornbook-task worktree runs with --task; the claim check still runs', () => {
  const { project } = setup();
  assert.equal(preflightRun(project, 'hornbook-task', '', { task: ID, actor: ACTOR, noWorktree: true }).base, BRANCH);
  assert.equal(preflightRun(project, 'hornbook-task', 'go', { actor: ACTOR }).message, 'go');
  // The stub task is claimed, so its groom is the PO's explicit one, and the message says who admitted it.
  assert.equal(preflightRun(project, 'hornbook-groom', '', { task: ID, actor: 'human:po', claimed: true }).message, `${ID}\nClaimed groom: human:po\nRun input: none`);
  const unclaimed = setup({ claim: null }).project;
  assert.match(refusal(() => preflightRun(unclaimed, 'hornbook-task', '', { task: ID, actor: ACTOR, noWorktree: true })), new RegExp(`${ID} must be claimed by ${ACTOR} before a run \\(claim: none\\)`));
});

test('a groom of a task with no PO is refused before any model step with per-task recovery', () => {
  const { project } = setup({ claim: null, roles: false });
  const advice = refusal(() => preflightRun(project, 'hornbook-groom', '', { task: ID, actor: ACTOR }));
  assert.match(advice, new RegExp('^' + ID + ' has no product owner yet.*Nothing launched.*hb task save ' + ID + ' --as <the product owner>'));
  assert.doesNotMatch(advice, /hb task role-default|has no owner/);
  const file = path.join(project, '.harness/stub.json');
  const stub = JSON.parse(fs.readFileSync(file, 'utf8'));
  stub.show.meta.po = ACTOR;
  stub.show.sections.questions = '';
  const pump = projectIo(project, ACTOR);
  const launch = () => preflightRun(project, 'hornbook-groom', '', { task: ID, actor: ACTOR });
  fs.writeFileSync(file, JSON.stringify(stub));
  assert.equal(launch().message, ID + '\nRun input: none');
  assert.equal(pump.roles(ID).po, ACTOR);
  for (const roles of [{ po: { holder: '' } }, {}, null, { po: { holder: 1 } }]) {
    stub.show.roles = roles;
    fs.writeFileSync(file, JSON.stringify(stub));
    assert.match(refusal(launch), /has no product owner yet/);
    assert.equal(pump.roles(ID).po, '');
  }
});

test('a --task run needs a well-formed actor, except hornbook-adjudicate', () => {
  const { project } = setup({ claim: null });
  const named = /^name who runs this with --as <host>:<name> \(or set HB_ACTOR\)/;
  for (const actor of [undefined, '', 'robert']) {
    assert.match(refusal(() => preflightRun(project, 'hornbook-task', '', { task: ID, actor })), named);
    assert.match(refusal(() => preflightRun(project, 'hornbook-groom', '', { task: ID, actor })), named);
  }
  assert.equal(preflightRun(project, 'hornbook-adjudicate', `${ID} code`, { task: ID }).message, `${ID} code`);
  assert.equal(preflightRun(project, 'hornbook-groom', 'x', {}).message, 'x');
});

// The temp project has no release folder or Archon, so reaching archonBin would fail with another error.
test('runWorkflow refuses before any Archon call', async () => {
  const { project } = setup();
  await assert.rejects(runWorkflow(project, 'hornbook-task', '', { task: ID, actor: ACTOR }), /holds harness rel-A, but this project's active harness is rel-B/);
  await assert.rejects(runWorkflow(project, 'hornbook-groom', '', { task: ID }), /^Error: name who runs this with --as <host>:<name>/);
});

test('the task id is unique to this process, so its temporary folder cannot collide', () => {
  assert.match(ID, new RegExp(`^T-${process.pid}[0-9]{1,10}$`));
  assert.equal(TMP, path.join(os.tmpdir(), `hb-fix-${ID}`));
});

test('prepared task message retains notes and findings through the real provenance gate', () => {
  const { project } = setup();
  git(project, 'push', '-q', '-f', 'origin', `main:refs/heads/${BRANCH}`);
  const stubFile = path.join(project, '.harness/stub.json');
  const stub = JSON.parse(fs.readFileSync(stubFile, 'utf8'));
  stub.show.derived.repairs = [{ receipt: 'review.json', finding: 'F1', severity: 'blocker', head: 'a'.repeat(40), text: 'Repair this finding' }];
  fs.writeFileSync(stubFile, JSON.stringify(stub));
  const shared = path.join(project, '.archon/workflows/hornbook/.shared');
  const workflowDir = path.join(project, '.archon/workflows/hornbook/hornbook-task');
  const out = path.join(project, 'artifacts');
  fs.mkdirSync(shared, { recursive: true }); fs.mkdirSync(workflowDir, { recursive: true }); fs.mkdirSync(out);
  fs.writeFileSync(path.join(shared, 'identity.json'), JSON.stringify({ release: 'rel-B' }));
  fs.writeFileSync(path.join(workflowDir, 'hornbook-task.yaml'), 'workflow');
  const saved = { HB_HOME: process.env.HB_HOME, NODE_OPTIONS: process.env.NODE_OPTIONS };
  process.env.HB_HOME = home; process.env.NODE_OPTIONS = `--require="${shim.replaceAll('\\', '/')}"`;
  let prep;
  try { prep = prepareRun(project, 'hornbook-task', 'caller note', { task: ID, actor: ACTOR }); }
  finally { for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  const gate = fileURLToPath(new URL('../components/workflows/.shared/gate.mjs', import.meta.url));
  const result = spawnSync(process.execPath, [gate, 'provenance', out, 'run-1', 'hornbook-task', prep.message], { cwd: project, encoding: 'utf8', windowsHide: true });
  assert.equal(result.status, 0, result.stderr);
  const notes = JSON.parse(fs.readFileSync(path.join(out, 'run-input.json')));
  assert.equal(notes[0], 'caller note');
  assert.match(notes[1], /Repair this finding/);
  assert.ok(prep.message.length <= 24000);
});

// The run input the prepared message encodes, as the provenance gate writes it for every node of the run.
const runInput = readRunInput;
const REJECTION = { receipt: 'receipts/T-1/2026-reject.json', returnTo: 'IMPLEMENTING', reason: 'The export still truncates names' };
function stubRejection(project, rejection = REJECTION) {
  const file = path.join(project, '.harness/stub.json');
  const stub = JSON.parse(fs.readFileSync(file, 'utf8'));
  stub.show.derived.rejection = rejection;
  fs.writeFileSync(file, JSON.stringify(stub));
}

test('a rejection is a run-input item on its own and keeps its place beside the caller and repair notes', () => {
  const { project } = setup();
  const opts = { task: ID, actor: ACTOR, noWorktree: true };
  assert.deepEqual(runInput(preflightRun(project, 'hornbook-task', '', opts).message), []);
  stubRejection(project);
  const only = runInput(preflightRun(project, 'hornbook-task', '', opts).message);
  assert.equal(only.length, 1);
  assert.ok(only[0].includes(REJECTION.receipt), only[0]);
  assert.match(only[0], /return stage IMPLEMENTING/);
  assert.match(only[0], /The export still truncates names/);
  const file = path.join(project, '.harness/stub.json');
  const stub = JSON.parse(fs.readFileSync(file, 'utf8'));
  stub.show.derived.repairs = [{ receipt: 'review.json', finding: 'F1', severity: 'blocker', head: 'a'.repeat(40), text: 'Repair this finding' }];
  fs.writeFileSync(file, JSON.stringify(stub));
  const notes = runInput(preflightRun(project, 'hornbook-task', 'caller note', opts).message);
  assert.equal(notes[0], 'caller note');
  assert.match(notes[1], /Repair this finding/);
  assert.equal(notes[2], only[0]);
});

test('a reason over 500 characters is truncated in the run input and the note names the receipt with the full text', () => {
  const { project } = setup();
  stubRejection(project, { ...REJECTION, reason: `${'x'.repeat(500)}TAIL` });
  const [note] = runInput(preflightRun(project, 'hornbook-task', '', { task: ID, actor: ACTOR, noWorktree: true }).message);
  assert.ok(note.includes('x'.repeat(500)), note.length);
  assert.equal(note.includes('TAIL'), false);
  assert.match(note, /truncated at 500 characters/);
  assert.ok(note.includes(REJECTION.receipt));
});

test('a rejection whose receipt recorded no reason says so in the run input', () => {
  const { project } = setup();
  stubRejection(project, { ...REJECTION, reason: null });
  const [note] = runInput(preflightRun(project, 'hornbook-task', '', { task: ID, actor: ACTOR, noWorktree: true }).message);
  assert.match(note, /no reason was recorded/);
  assert.ok(note.includes(REJECTION.receipt));
});

// Runs fn with the stand-in Archon in place and every console.error line captured, as a launcher reads prepareRun's
// warnings off stderr. The caller restores in a finally, so a refusal still lets its lines be read.
function captureErrors() {
  const saved = { HB_HOME: process.env.HB_HOME, NODE_OPTIONS: process.env.NODE_OPTIONS, error: console.error };
  const errs = [];
  process.env.HB_HOME = home;
  process.env.NODE_OPTIONS = `--require="${shim.replaceAll('\\', '/')}"`;
  console.error = (...args) => errs.push(args.join(' '));
  return {
    errs,
    restore: () => {
      console.error = saved.error;
      for (const k of ['HB_HOME', 'NODE_OPTIONS']) { const v = saved[k]; if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    },
  };
}

const RELEASE_WARNING = 'hb: warning: the task branch tracks release source for rel-A under .harness/releases but not the active release rel-B; its fresh worktree will lack the active harness files. Track it with: git add -f .harness/releases/rel-B';
// These projects hold no earlier run, so a launch also prints the estimate (DH-815); the fixture release has none.
const ESTIMATE_LINE = 'estimate: no estimate is available for this release; original evidence is unavailable';
// Every hornbook-task task run prints the effort it applies and its source (DH-1032); a card without the field takes the manifest's.
const EFFORT_LINE = 'effort: max (manifest)';
// A worktree launch also prints its one disk line (DH-1552), whose free space is the machine's own reading.
const noDisk = (lines) => {
  assert.equal(lines.filter((l) => l.startsWith('disk: ')).length, 1, JSON.stringify(lines));
  return lines.filter((l) => !l.startsWith('disk: '));
};
const DELIVERY_WARNING = `hb: warning: a --no-worktree run cannot deliver its task branch automatically: delivery needs a host launch proof that only a managed run records. The run still starts; rerun it as a managed run (hb run hornbook-task --task ${ID} --as ${ACTOR}) to deliver.`;

test('a managed run whose task branch tracks an older release warns before it starts and keeps its launch plan', () => {
  // The branch's ledger names rel-B, the active release, so checkTaskBranch passes; only its tree holds older source.
  const { project } = setup({ releaseSource: ['rel-A'], cut: 'b' });
  assert.equal(checkTaskBranch(project, ID, { integration: 'main', actor: ACTOR }).release, 'rel-B');
  const cap = captureErrors();
  let prep;
  try { prep = prepareRun(project, 'hornbook-task', '', { task: ID, actor: ACTOR }); } finally { cap.restore(); }
  assert.deepEqual(noDisk(cap.errs), [RELEASE_WARNING, ESTIMATE_LINE, EFFORT_LINE]);
  assert.deepEqual(noDisk(prep.warnings), [RELEASE_WARNING, ESTIMATE_LINE]);
  // The warning changes neither the launch plan nor the delivery decision.
  assert.equal(prep.where[0], '--branch');
  assert.equal(prep.where[2], '--base');
  assert.equal(prep.where[3], BRANCH);
  assert.equal(prep.deliveryLaunch.task, ID);
  assert.equal(prep.deliveryLaunch.branch, prep.where[1]);
});

test('a managed run whose task branch tracks the active release or no release source gets no warning', () => {
  for (const fx of [setup({ releaseSource: ['rel-B'], cut: 'b' }), setup({ cut: 'b' })]) {
    const cap = captureErrors();
    let prep;
    try { prep = prepareRun(fx.project, 'hornbook-task', '', { task: ID, actor: ACTOR }); } finally { cap.restore(); }
    assert.deepEqual(noDisk(cap.errs), [ESTIMATE_LINE, EFFORT_LINE]);
    assert.deepEqual(noDisk(prep.warnings), [ESTIMATE_LINE]);
  }
});

test('releaseSourceWarnings reports nothing for a ref whose tree cannot be listed', () => {
  const { project } = setup();
  assert.deepEqual(releaseSourceWarnings(project, '0'.repeat(40), 'rel-B'), []);
});

test('a --no-worktree task run warns that delivery needs a managed run and still starts Archon', async () => {
  // The fixture tracks older release source: a release-source warning here would show the managed-only guard failed.
  const { project } = setup({ releaseSource: ['rel-A'], cut: 'b' });
  fs.rmSync(STATE, { recursive: true, force: true });
  fs.mkdirSync(STATE);
  const cap = captureErrors();
  try { await assert.rejects(runWorkflow(project, 'hornbook-task', '', { task: ID, actor: ACTOR, noWorktree: true }), /cannot tell which run this was/); }
  finally { cap.restore(); }
  assert.deepEqual(cap.errs, [DELIVERY_WARNING, ESTIMATE_LINE, EFFORT_LINE]);
  // The child recorded its environment, so Archon was started after the warning.
  const recorded = fs.readFileSync(path.join(STATE, 'env.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.deepEqual(recorded, [{ HB_INTEGRATION_BRANCH: 'main' }]);
});

test('correlation is included in the command line length guard', () => {
  const { project } = setup();
  git(project, 'push', '-q', '-f', 'origin', `main:refs/heads/${BRANCH}`);
  const baseline = preflightRun(project, 'hornbook-task', '', { task: ID, actor: ACTOR });
  // 60 characters below the limit: 40 for the words the run-input line puts before a note, 20 for the encoding's slack.
  const note = 'n'.repeat(Math.floor((23940 - baseline.message.length) / 4) * 3);
  assert.ok(preflightRun(project, 'hornbook-task', note, { task: ID, actor: ACTOR }).message.length <= 24000);
  const saved = { HB_HOME: process.env.HB_HOME, NODE_OPTIONS: process.env.NODE_OPTIONS };
  process.env.HB_HOME = home; process.env.NODE_OPTIONS = `--require="${shim.replaceAll('\\', '/')}"`;
  try { assert.throws(() => prepareRun(project, 'hornbook-task', note, { task: ID, actor: ACTOR }), /24,000-character/); }
  finally { for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k]; else process.env[k] = v; }
});

test('task context reports prior review-walk merges, none, and unreadable comparisons', () => {
  const { project, a } = setup({ cut: 'b' });
  const options = { task: ID, actor: ACTOR, noWorktree: true };
  assert.match(preflightRun(project, 'hornbook-task', '', options).message, /Prior task-branch merges \(review walk\): none/);
  git(project, 'checkout', '-q', '-b', 'task-fixture', a);
  fs.writeFileSync(path.join(project, 'own.txt'), 'own\n');
  commit(project, 'task work');
  git(project, 'merge', '-q', '--no-ff', '-m', 'integrate', 'origin/main');
  const merge = git(project, 'rev-parse', 'HEAD');
  assert.ok(preflightRun(project, 'hornbook-task', '', options).message.includes(`Prior task-branch merges (review walk): ${merge}`));
  const stubPath = path.join(project, '.harness/stub.json');
  const stub = JSON.parse(fs.readFileSync(stubPath));
  stub.show.derived.batchBaseline = '0'.repeat(40);
  fs.writeFileSync(stubPath, JSON.stringify(stub));
  assert.match(preflightRun(project, 'hornbook-task', '', options).message, /Prior task-branch merges \(review walk\): unavailable/);
});

test('matching PO interpretations admit a message-free rerun and are pinned to its context', () => {
  const fx = setup();
  git(fx.project, 'push', '-q', '-f', 'origin', `main:refs/heads/${BRANCH}`);
  const artifacts = path.join(fx.root, 'artifacts', 'decision-stop');
  fs.mkdirSync(artifacts, { recursive: true });
  const version = 'f'.repeat(64), question = 'coordinator: Which shape?';
  fs.writeFileSync(path.join(artifacts, 'run-record.json'), JSON.stringify({ run: 'stopped', workflow: 'hornbook-task', status: 'failed', completedAt: '2026-11-06T10:00:00Z', artifacts, provenance: { criteriaSnapshot: { id: ID, version: version.slice(0, 12) } } }));
  fs.writeFileSync(path.join(artifacts, 'implement-diagnostic.json'), JSON.stringify({ blocked: true, message: `coordinator-owned work stops retries; ${question}` }));
  fs.writeFileSync(path.join(fx.project, '.harness/runs.jsonl'), [
    { run: 'stopped', workflow: 'hornbook-task', deliveryLaunch: { task: ID, taskBranch: BRANCH } },
    { run: 'stopped', workflow: 'hornbook-task', at: '2026-11-06T10:01:00Z', artifacts },
  ].map(JSON.stringify).join('\n') + '\n');
  const stubFile = path.join(fx.project, '.harness/stub.json');
  const stub = JSON.parse(fs.readFileSync(stubFile, 'utf8'));
  const decision = { run: 'stopped', question, criterion: 1, answer: 'The existing shape.', taskVersion: version, at: '2026-11-06T10:02:00Z' };
  stub.show.interpretations = [decision];
  fs.writeFileSync(stubFile, JSON.stringify(stub));
  const prepared = preflightRun(fx.project, 'hornbook-task', '', { task: ID, actor: ACTOR });
  assert.deepEqual(runInput(prepared.message), []);
  const match = prepared.message.match(/Task context: source (".*?") \(SHA-256/);
  const context = JSON.parse(fs.readFileSync(JSON.parse(match[1]), 'utf8'));
  assert.deepEqual(context.interpretations, [decision]);

  // The next attempt may fail for another reason, after it has already read the decision.
  const retryArtifacts = path.join(fx.root, 'artifacts', 'retry');
  fs.mkdirSync(retryArtifacts, { recursive: true });
  fs.writeFileSync(path.join(retryArtifacts, 'task-context.json'), JSON.stringify(context));
  fs.writeFileSync(path.join(retryArtifacts, 'run-record.json'), JSON.stringify({ run: 'retry', workflow: 'hornbook-task', status: 'failed', artifacts: retryArtifacts, provenance: { criteriaSnapshot: { id: ID, version: version.slice(0, 12) } } }));
  fs.appendFileSync(path.join(fx.project, '.harness/runs.jsonl'), [
    { run: 'retry', workflow: 'hornbook-task', deliveryLaunch: { task: ID, taskBranch: BRANCH } },
    { run: 'retry', workflow: 'hornbook-task', at: '2026-11-06T10:03:00Z', artifacts: retryArtifacts },
  ].map(JSON.stringify).join('\n') + '\n');
  const next = preflightRun(fx.project, 'hornbook-task', '', { task: ID, actor: ACTOR });
  const nextContext = JSON.parse(fs.readFileSync(JSON.parse(next.message.match(/Task context: source (".*?") \(SHA-256/)[1]), 'utf8'));
  assert.deepEqual(nextContext.interpretations, [decision]);

  // A decision no longer counted on the current ledger must not be revived from old evidence.
  delete stub.show.interpretations;
  fs.writeFileSync(stubFile, JSON.stringify(stub));
  const invalidated = preflightRun(fx.project, 'hornbook-task', '', { task: ID, actor: ACTOR });
  const invalidatedContext = JSON.parse(fs.readFileSync(JSON.parse(invalidated.message.match(/Task context: source (".*?") \(SHA-256/)[1]), 'utf8'));
  assert.equal(invalidatedContext.interpretations, undefined);
});

// A stopped run of the stub task with the given coordinator items, and the stub ledger's current-version decisions.
function stoppedWithDecisions(name, items, decisions, completedAt) {
  const fx = setup();
  git(fx.project, 'push', '-q', '-f', 'origin', `main:refs/heads/${BRANCH}`);
  const artifacts = path.join(fx.root, 'artifacts', name);
  fs.mkdirSync(artifacts, { recursive: true });
  const version = 'f'.repeat(64);
  fs.writeFileSync(path.join(artifacts, 'run-record.json'), JSON.stringify({ run: name, workflow: 'hornbook-task', status: 'failed', completedAt, artifacts, provenance: { criteriaSnapshot: { id: ID, version: version.slice(0, 12) } } }));
  fs.writeFileSync(path.join(artifacts, 'implement-diagnostic.json'), JSON.stringify({ blocked: true, message: `coordinator-owned work stops retries; ${items.join('; ')}`, coordinatorItems: items }));
  fs.writeFileSync(path.join(fx.project, '.harness/runs.jsonl'), [
    { run: name, workflow: 'hornbook-task', deliveryLaunch: { task: ID, taskBranch: BRANCH } },
    { run: name, workflow: 'hornbook-task', at: completedAt, artifacts },
  ].map(JSON.stringify).join('\n') + '\n');
  const stubFile = path.join(fx.project, '.harness/stub.json');
  const stub = JSON.parse(fs.readFileSync(stubFile, 'utf8'));
  stub.show.interpretations = decisions.map((d) => ({ run: name, taskVersion: version, ...d }));
  fs.writeFileSync(stubFile, JSON.stringify(stub));
  const prepared = preflightRun(fx.project, 'hornbook-task', '', { task: ID, actor: ACTOR });
  const context = JSON.parse(fs.readFileSync(JSON.parse(prepared.message.match(/Task context: source (".*?") \(SHA-256/)[1]), 'utf8'));
  return { prepared, context, pinned: stub.show.interpretations };
}

test('a stop answered by one done and two criterion decisions admits a message-free rerun that pins all three', () => {
  // As for run 2534e0b0: three items, one done by the PO and two interpreted.
  const items = ['coordinator: run the migration', 'coordinator: which storage shape?', 'coordinator: which name?'];
  const { prepared, context, pinned } = stoppedWithDecisions('mixed-stop', items, [
    { question: items[0], done: 'Ran it in the named checkout.', at: '2026-11-06T10:02:00Z' },
    { question: items[1], criterion: 1, answer: 'The flat shape.', at: '2026-11-06T10:02:10Z' },
    { question: items[2], criterion: 2, answer: 'The existing name.', at: '2026-11-06T10:02:20Z' },
  ], '2026-11-06T10:00:00Z');
  assert.deepEqual(runInput(prepared.message), []);
  assert.notEqual(prepared.recovery.action, 'blocked');
  assert.deepEqual(context.interpretations, pinned);
  assert.deepEqual(context.interpretations.filter((d) => d.criterion).map((d) => d.answer), ['The flat shape.', 'The existing name.']);
  // The done answer reaches the fresh run with the run it names.
  assert.deepEqual(context.interpretations.filter((d) => d.done).map((d) => [d.run, d.done]), [['mixed-stop', 'Ran it in the named checkout.']]);
});

test('an answer recorded before a resume rewrote its run\'s completion still admits a message-free rerun and is pinned', () => {
  const item = 'coordinator: which storage shape?';
  // hb run --resume of the run moved its recorded completion past the answer.
  const { prepared, context, pinned } = stoppedWithDecisions('resumed-stop', [item], [
    { question: item, criterion: 1, answer: 'The flat shape.', at: '2026-11-06T09:00:00Z' },
  ], '2026-11-06T10:00:00Z');
  assert.notEqual(prepared.recovery.action, 'blocked');
  assert.deepEqual(context.interpretations, pinned);
});

test('task run limit counts a complete project inventory and handles unknown counts', () => {
  const runs = ['pending', 'queued', 'running', 'completed'].map((status) => ({ workflow_name: 'hornbook-task', status }));
  runs.push({ workflow_name: 'other', status: 'running' });
  const list = () => ({ runs, total: runs.length });
  assert.match(taskRunLimitCheck({ limit: 3, mode: 'warn' }, list), /limit 3.*count 3/);
  assert.throws(() => taskRunLimitCheck({ limit: 3, mode: 'refuse' }, list), /limit 3.*count 3/);
  assert.equal(taskRunLimitCheck({ limit: 4, mode: 'refuse' }, list), null);
  for (const bad of [() => ({ runs: [], total: 1 }), () => ({ runs: [], total: 0, scopeFallback: true }), () => { throw Error('offline'); }]) {
    assert.match(taskRunLimitCheck({ limit: 1, mode: 'warn' }, bad), /count unknown/);
    assert.throws(() => taskRunLimitCheck({ limit: 1, mode: 'refuse' }, bad), /count unknown/);
  }
  assert.throws(() => taskRunLimitCheck({ limit: 0, mode: 'warn' }, list), /positive integer/);
  assert.equal(taskRunLimitCheck(undefined, () => assert.fail()), null);
});


test('both launch routes refuse an invalid task run limit before starting Archon', async () => {
  const { project } = setup({ cut: 'b' });
  fs.writeFileSync(path.join(project, '.harness/releases/rel-B/task-run-limit.json'), JSON.stringify({ limit: 0, mode: 'warn' }));
  const capture = captureErrors();
  try {
    assert.throws(() => prepareRun(project, 'hornbook-task', '', { noWorktree: true }), /positive integer/);
    await assert.rejects(runWorkflow(project, 'hornbook-task', '', { noWorktree: true }), /positive integer/);
  } finally { capture.restore(); }
});


test('launch rejects the same invalid recheck target options before starting a provider', () => {
  const { project } = fixtures.claimed();
  const cases = [
    [{ subject: 'task' }, /needs --task/],
    [{ task: 'DH-1' }, /needs --subject task or code/],
    [{ task: 'DH-1', subject: 'wrong' }, /needs --subject task or code/],
    [{ task: 'DH-1', subject: 'task', head: '0'.repeat(40) }, /--head is only for --subject code/],
    [{ task: 'DH-1', subject: 'code', head: 'bad' }, /--head must be a full commit id/],
    [{ task: 'DH-1', subject: 'code', head: '0'.repeat(40) }, /is not a commit/],
  ];
  for (const [opts, expected] of cases) {
    assert.throws(() => prepareRun(project, 'hornbook-recheck', '', opts), expected);
  }
  assert.throws(() => prepareRun(project, 'demo', '', { subject: 'code' }), /--subject is only for/);
  assert.throws(() => prepareRun(project, 'demo', '', { head: '0'.repeat(40) }), /--head is only for/);
  assert.throws(() => prepareRun(project, 'hornbook-adjudicate', '', { task: 'DH-1', head: '0'.repeat(40) }), /--head is only for/);
  assert.equal(fs.existsSync(path.join(project, '.harness/runs.jsonl')), false);
});
