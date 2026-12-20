// hb clean lists merged run branches and finished run worktrees, keeps every task branch and receipt-named branch,
// removes exactly the rest on --yes, and never touches run records.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { git, importCommits, makeProject, makeReady, refine, task, tmp, writeJsonFile } from './backlog-helpers.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { cleanPlan, cleanRemove, formatClean } from '../src/clean.mjs';
import { hashFile, walk } from '../src/util.mjs';
import { placeStandIn } from './stand-in-binary.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const EXE = path.basename(process.execPath);
const key = (p) => { const r = path.resolve(p); return process.platform === 'win32' ? r.toLowerCase() : r; };
const runId = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
// Creates or moves local branches in one git process: [[name, commit or revision], ...].
const setBranches = (dir, list) => execFileSync('git', ['update-ref', '--stdin'], { cwd: dir, input: list.map(([b, c]) => `update refs/heads/${b} ${c}
`).join(''), windowsHide: true });

// One HB_HOME for every fixture: the fake Archon (a link to node under tools/archon that loads SHIM) is placed once,
// and each fixture's bare origin lives under its remotes/ folder.
const HOME = path.join(TEST_TMP, 'home');
fs.mkdirSync(path.join(HOME, '.dev-harness/tools/archon/test'), { recursive: true });
placeStandIn(path.join(HOME, '.dev-harness/tools/archon/test', EXE));

// `workflow runs` prints <fixture>/runs.json; `workflow abandon <id> --json` records its arguments and releases the
// run's worktree like Archon does, leaving the branch, or refuses when <fixture>/abandon-refuses exists, or exits 0
// without releasing anything when <fixture>/abandon-retains exists. `complete <branch>` records its arguments, then
// removes that branch's worktree and the branch, or refuses when <fixture>/complete-refuses exists.
const SHIM = path.join(TEST_TMP, 'archon-shim.cjs');
fs.writeFileSync(SHIM, `if (/[\\\\/]tools[\\\\/]archon[\\\\/]/.test(process.execPath)) {
  const fs = require('fs'), path = require('path'), { execFileSync } = require('child_process');
  const root = process.env.CLEAN_FIXTURE;
  const args = [path.basename(process.argv[1]), ...process.argv.slice(2)];
  const key = (x) => (process.platform === 'win32' ? path.resolve(x).toLowerCase() : path.resolve(x));
  const blocks = () => execFileSync('git', ['worktree', 'list', '--porcelain'], { encoding: 'utf8', windowsHide: true }).split(/\\n\\n/).filter(Boolean);
  if (args[0] === 'workflow' && args[1] === 'runs') { process.stdout.write(fs.readFileSync(path.join(root, 'runs.json'), 'utf8')); process.exit(0); }
  if (args[0] === 'workflow' && args[1] === 'abandon') {
    fs.appendFileSync(path.join(root, 'calls.jsonl'), JSON.stringify(args) + '\\n');
    if (fs.existsSync(path.join(root, 'abandon-refuses'))) { process.stderr.write('abandon refused by the fake\\n'); process.exit(1); }
    const run = JSON.parse(fs.readFileSync(path.join(root, 'runs.json'), 'utf8')).runs.find((r) => r.id === args[2]);
    if (!run) { process.stderr.write('no such run\\n'); process.exit(1); }
    const block = blocks().find((b) => key(b.split('\\n')[0].slice(9)) === key(run.working_path));
    if (!block) { process.stderr.write('worktree not found\\n'); process.exit(1); }
    if (fs.existsSync(path.join(root, 'abandon-retains'))) {
      process.stdout.write(JSON.stringify({ ok: true, runId: args[2], action: 'abandon', status: 'cancelled', cleanupWarnings: ['the owner could not be proven'] }) + '\\n');
      process.exit(0);
    }
    execFileSync('git', ['worktree', 'remove', run.working_path], { windowsHide: true });
    const line = block.split('\\n').find((l) => l.startsWith('branch '));
    const branch = line ? line.slice(7).replace('refs/heads/', '') : null;
    process.stdout.write(JSON.stringify({ ok: true, runId: args[2], action: 'abandon', status: 'cancelled', releasedWorktrees: [{ path: run.working_path, branch }] }) + '\\n');
    process.exit(0);
  }
  if (args[0] !== 'complete') process.exit(2);
  fs.appendFileSync(path.join(root, 'calls.jsonl'), JSON.stringify(args) + '\\n');
  if (fs.existsSync(path.join(root, 'complete-refuses'))) { process.stderr.write('refused by the fake\\n'); process.exit(1); }
  const block = blocks().find((b) => b.includes('\\nbranch refs/heads/' + args[1]));
  execFileSync('git', ['worktree', 'remove', block.split('\\n')[0].slice(9)], { windowsHide: true });
  execFileSync('git', ['update-ref', '-d', 'refs/heads/' + args[1]], { windowsHide: true });
  process.exit(0);
}
`);

// The projects and their bare remotes are made once and copied for every fixture.
let made, madeBacklog;
// The backlog project: DH-1 DONE, DH-2 and DH-3 IDEA, all with integration main and an empty baseline.
function backlogProject() {
  const f = makeProject();
  task(f.project, ['init', '--prefix', 'DH'], { as: 'claude:coord' });
  const md = path.join(f.root, 'backlog.md');
  fs.writeFileSync(md, [1, 2, 3].map((i) => `## DH-${i}: Task ${i}\n\n- **Outcome:** ${i}.\n`).join('\n'));
  task(f.project, ['migrate', md, '--stage', 'DH-1=DONE', '--stage', 'DH-2=IDEA', '--stage', 'DH-3=IDEA', '--po', 'human:robert', '--coordinator', 'claude:coord'], { as: 'claude:coord' });
  return f;
}
// A project whose origin is a bare repository under <HOME>/.dev-harness/remotes/, with an active release pinning the
// fake Archon and run records. With `backlog`, the template carries the ledger; without it the project has no
// origin/hb/backlog.
function project({ backlog = false } = {}) {
  made ??= makeProject();
  if (backlog) madeBacklog ??= backlogProject();
  const source = backlog ? madeBacklog : made;
  const root = fs.mkdtempSync(path.join(TEST_TMP, 'clean-'));
  const p = path.join(root, 'p');
  fs.cpSync(source.project, p, { recursive: true });
  const remote = path.join(HOME, '.dev-harness/remotes', `${path.basename(root)}.git`);
  fs.cpSync(source.remote, remote, { recursive: true });
  git(p, 'remote', 'set-url', 'origin', remote);
  fs.mkdirSync(path.join(p, '.harness/releases/test'), { recursive: true });
  fs.writeFileSync(path.join(p, '.harness/active.json'), JSON.stringify({ release: 'test' }));
  fs.writeFileSync(path.join(p, '.harness/releases/test/release.json'), JSON.stringify({ id: 'test', tools: { archon: { version: 'test', bin: { [`${process.platform}-${process.arch}`]: EXE } } } }));
  fs.writeFileSync(path.join(p, '.harness/last-run-x.log'), 'last run\n');
  for (const [dir, file] of [['artifacts/runs/x', 'plan.md'], ['logs', 'x.jsonl'], ['workflow-source', 'hornbook-task.yaml']]) {
    fs.mkdirSync(path.join(root, 'archon', dir), { recursive: true });
    fs.writeFileSync(path.join(root, 'archon', dir, file), `${dir}\n`);
  }
  fs.writeFileSync(path.join(root, 'runs.json'), JSON.stringify({ runs: [], total: 0, scopeFallback: false }));
  return { root, project: p, remote, wt: (w) => path.join(root, 'wt', w) };
}

// Scope 9a: run and task branches in every state.
function branchesFixture() {
  const f = project({ backlog: true });
  const p = f.project;
  setBranches(p, [['hb/hornbook-groom-1002', git(p, 'commit-tree', '-p', 'main', '-m', 'extra', 'main^{tree}')],
    ...['hb/hornbook-task-1001', 'hb/task/DH-1', 'hb/task/DH-2', 'hb/keep/x', 'feature/x', 'hb/task/DH-3'].map((b) => [b, 'main'])]);
  git(p, 'push', '-q', 'origin', 'hb/hornbook-task-1001', 'hb/hornbook-groom-1002', 'hb/task/DH-1', 'hb/task/DH-2', 'hb/keep/x', 'feature/x', 'main:refs/heads/hb/hornbook-task-1003');
  git(f.remote, 'update-ref', '-d', 'refs/heads/hb/hornbook-task-1003');
  return f;
}

// Scope 9b: one worktree per run; W0 belongs to no run. The fourth field is the verdict hb recorded, if any: a
// passed run is finished, a blocked failed run is what hb clean may retire, and 'repaired' is a groom recorded passed
// with outcome refusal-repaired while Archon still reports it failed (DH-801). The fifth is Archon's execution owner.
const RUNS = [
  ['W1', 1, 'completed', 'passed'], ['W2', 2, 'completed'], ['W3', 3, 'paused'], ['W4', 4, 'failed'], ['W5', 5, 'running'],
  ['W6', 6, 'completed', 'passed'], ['W7', 7, 'completed', 'passed'], ['W8', 8, 'completed', 'passed'], ['W8', 18, 'failed', 'blocked'],
  ['W9', 9, 'completed', 'passed'],
];
// A pid a released child no longer holds: proof that an owner process is gone.
const deadPid = spawnSync(process.execPath, ['-e', '0'], { windowsHide: true }).pid;
// As Archon writes working paths on win32: backslashes and a lower-case drive letter.
const archonPath = (p) => (process.platform === 'win32' ? p.replace(/^[A-Z]:/, (d) => d.toLowerCase()) : p);
function writeRuns(f, runs) {
  const line = (r) => (r[3] === 'repaired' ? { verdict: 'passed', outcome: 'refusal-repaired' } : { verdict: r[3] });
  fs.writeFileSync(path.join(f.project, '.harness/runs.jsonl'), runs.filter((r) => r[3]).map((r) => `${JSON.stringify({ run: runId(r[1]), ...line(r) })}\n`).join(''));
  fs.writeFileSync(path.join(f.root, 'runs.json'), JSON.stringify({ runs: runs.map(([w, n, status, , owner]) => ({
    id: runId(n), status, working_path: archonPath(f.wt(w)), ...(owner && { metadata: { execution_owner: owner } }),
  })), total: runs.length, scopeFallback: false }));
}
function worktreesFixture() {
  const f = project();
  const p = f.project;
  for (let n = 0; n <= 9; n++) {
    if (n === 9) git(p, 'worktree', 'add', '-q', '--detach', f.wt('W9'), 'main');
    else git(p, 'worktree', 'add', '-q', '-b', `hb/hornbook-task-200${n}`, f.wt(`W${n}`), 'main');
  }
  git(f.wt('W6'), 'commit', '-q', '--allow-empty', '-m', 'extra');
  fs.writeFileSync(path.join(f.wt('W7'), 'untracked.txt'), 'new\n');
  writeRuns(f, RUNS);
  return f;
}

// A merged run branch, locally and on origin. (f), the default-branch test, (i), (e) and (g) share it in that order;
// each restores what it changes or adds only what the later ones expect.
let merged;
function mergedFixture() {
  if (!merged) {
    merged = project();
    git(merged.project, 'branch', 'hb/hornbook-task-1001', 'main');
    git(merged.project, 'push', '-q', 'origin', 'hb/hornbook-task-1001');
  }
  return merged;
}

// A merged run branch on the project and on origin, with or without a fetched backlog; the ledger tests below add
// whatever else they need.
function runBranchFixture({ backlog = false } = {}) {
  const f = project({ backlog });
  git(f.project, 'branch', 'hb/hornbook-task-1001', 'main');
  git(f.project, 'push', '-q', 'origin', 'hb/hornbook-task-1001');
  return f;
}

// A URL origin, as a project whose code is hosted on GitHub has: the fixture's bare remote behind a file:// URL.
function urlOrigin(f) {
  git(f.project, 'remote', 'set-url', 'origin', pathToFileURL(f.remote).href);
  return f;
}

// A URL origin with one merged run branch and one finished, checked, merged run worktree, with or without a backlog.
function urlFixture({ backlog = false } = {}) {
  const f = urlOrigin(runBranchFixture({ backlog }));
  git(f.project, 'worktree', 'add', '-q', '-b', 'hb/hornbook-task-2001', f.wt('W1'), 'main');
  writeRuns(f, [['W1', 1, 'completed', 'passed']]);
  return f;
}

// A finished integration: a clean worktree on hb/hornbook-integrate-<launch> at the candidate, its done journal, and a
// verify receipt for the same run, integration, launch and commit range on the fetched ledger. The candidate is main's
// tip, and the target hb/task/DH-2 is the ledger's IDEA task branch, so the target branch is kept.
function integrationFixture({ receipt = true } = {}) {
  const f = project({ backlog: true });
  const p = f.project;
  const target = git(p, 'rev-parse', 'main');
  setBranches(p, [['hb/task/DH-2', target]]);
  git(p, 'push', '-q', 'origin', 'hb/task/DH-2');
  const launch = 'li1-aaaaaaaa';
  const branch = `hb/hornbook-integrate-${launch}`;
  const run = runId(77);
  git(p, 'worktree', 'add', '-q', '-b', branch, f.wt('I1'), 'main');
  writeRuns(f, [['I1', 77, 'completed']]);
  const journal = { v: 1, workflow: 'hornbook-integrate', launch, run, phase: 'done', task: 'DH-2', integration: 'hb/task/DH-2', target, candidate: target };
  fs.mkdirSync(path.join(p, '.harness/integration'), { recursive: true });
  const journalFile = path.join(p, '.harness/integration', `${run}.json`);
  fs.writeFileSync(journalFile, JSON.stringify(journal));
  const receiptFile = 'receipts/DH-2/20260101T000000000Z-verify-aaaaaaaa.json';
  const receiptBody = { type: 'verify', task: 'DH-2', node: 'host', actor: 'claude:coord', role: 'coordinator', run, integration: 'hb/task/DH-2',
    integrated: target, reviewedHead: target, range: { base: target, head: target }, launch, checks: [] };
  if (receipt) {
    const pushed = pushLedger(f, { [receiptFile]: JSON.stringify(receiptBody) });
    assert.equal(pushed.status, 0, pushed.stderr);
  }
  return { ...f, p, target, launch, branch, run, journal, journalFile, receiptFile, receiptBody };
}

// Commits files (path -> text) on origin's hb/backlog with one fast-import; a file that is not valid JSON makes a
// malformed receipt.
function pushLedger(f, files) {
  try {
    const has = spawnSync('git', ['rev-parse', '--verify', '-q', 'refs/heads/hb/backlog'], { cwd: f.remote, windowsHide: true });
    if (has.status !== 0) execFileSync('git', ['update-ref', 'refs/heads/hb/backlog', 'refs/heads/main'], { cwd: f.remote, windowsHide: true });
    importCommits(f.remote, 'refs/heads/hb/backlog', [{ files, message: 'ledger update' }]);
    return { status: 0, stderr: '' };
  } catch (e) {
    return { status: 1, stderr: String(e.message) };
  }
}

// A ledger update that concerns no listed item: a note and a receipt naming another branch.
const OTHER_UPDATE = { 'note.txt': 'moved\n', 'receipts/DH-77/20260101T000000000Z-claim-aaaaaaaa.json': JSON.stringify({ type: 'claim', task: 'DH-77', branch: 'hb/other-77', baseline: 'main' }) };

// origin's hb/backlog commit, or null.
function remoteLedger(f) {
  const r = spawnSync('git', ['rev-parse', '-q', '--verify', 'refs/heads/hb/backlog'], { cwd: f.remote, encoding: 'utf8', windowsHide: true });
  return r.status === 0 ? r.stdout.trim() : null;
}

// A task taken genuinely to DONE without run receipts, then merged with --no-ff: only origin's hb/task/DH-1 can
// supply the REVIEW head, and a real merge makes the branch eligible for removal. Receipts added to the ledger name
// one branch of each shape: historical ones for tasks it does not hold, and a verify for DH-2 whose integration
// differs from DH-2's integration field, plus a commit head and a boolean recheck attestation.
let derived;
function derivedFixture() {
  if (derived) return derived;
  const f = project();
  const p = f.project;
  task(p, ['init', '--prefix', 'DH'], { as: 'claude:coord' });
  task(p, ['new', 'Done task'], { as: 'claude:coord' });
  task(p, ['new', 'Second task'], { as: 'claude:coord' });
  refine(p, 'DH-1', 'claude:coord');
  // DH-2 stays REFINING; its verify receipt names an integration other than its current integration branch.
  refine(p, 'DH-2', 'claude:coord', { integration: 'hb/task/DH-2' });
  makeReady(p, 'DH-1');
  task(p, ['claim', 'DH-1'], { as: 'codex:w1' });
  git(p, 'fetch', '-q', 'origin');
  git(p, 'checkout', '-q', '-B', 'work-DH-1', 'origin/hb/task/DH-1');
  fs.mkdirSync(path.join(p, 'src'), { recursive: true });
  fs.writeFileSync(path.join(p, 'src/dh-1.txt'), 'done\n');
  git(p, 'add', 'src/dh-1.txt');
  git(p, 'commit', '-qm', 'implement DH-1');
  // No run receipt: the branch pushed here is the only REVIEW head.
  const head = git(p, 'rev-parse', 'HEAD');
  git(p, 'push', '-q', 'origin', 'HEAD:refs/heads/hb/task/DH-1');
  git(p, 'fetch', '-q', 'origin');
  git(p, 'branch', 'hb/task/DH-1', 'origin/hb/task/DH-1');
  const t = tmp();
  const base = task(p, ['status', 'DH-1', '--json']).batchBaseline;
  task(p, ['record', 'DH-1', 'review', '--file', writeJsonFile(t, 'review.json', { base, head, findings: [] })], { as: 'claude:reviewer' });
  git(p, 'checkout', '-q', 'main');
  git(p, 'pull', '-q', 'origin', 'main');
  const before = git(p, 'rev-parse', 'HEAD');
  git(p, 'merge', '-q', '--no-ff', '--no-edit', '-m', 'integrate DH-1', 'origin/hb/task/DH-1');
  const integrated = git(p, 'rev-parse', 'HEAD');
  git(p, 'push', '-q', 'origin', 'main');
  task(p, ['record', 'DH-1', 'verify', '--file', writeJsonFile(t, 'verify.json', { integrated, integration: 'main', range: { base: before, head: integrated }, reviewedHead: head, checks: [{ name: 'test', exitCode: 0 }] })], { as: 'claude:coord' });
  task(p, ['accept', 'DH-1', '--channel', 'chat: accepted'], { as: 'human:robert' });

  const named = ['hb/claim-99', 'hb/migrated-98', 'hb/historical-97', 'hb/verify-96'];
  const hex = git(p, 'rev-parse', 'main');
  for (const b of [...named, 'hb/hornbook-task-1001']) git(p, 'branch', b, 'main');
  git(p, 'push', '-q', 'origin', ...named, 'hb/hornbook-task-1001');
  const pushed = pushLedger(f, {
    'receipts/DH-99/20260101T000000000Z-claim-aaaaaaaa.json': JSON.stringify({ type: 'claim', task: 'DH-99', branch: 'hb/claim-99', baseline: 'main' }),
    'receipts/DH-98/20260101T000001000Z-claim-bbbbbbbb.json': JSON.stringify({ type: 'claim', task: 'DH-98', claim: { implementer: 'codex:w1', branch: 'hb/migrated-98', baseline: 'main' } }),
    'receipts/DH-97/20260101T000002000Z-review-cccccccc.json': JSON.stringify({ type: 'review', task: 'DH-97', head: 'hb/historical-97', base: 'main' }),
    'receipts/DH-96/20260101T000003000Z-verify-dddddddd.json': JSON.stringify({ type: 'verify', task: 'DH-2', integration: 'hb/verify-96', integrated: hex, range: { base: hex, head: hex } }),
    'receipts/DH-95/20260101T000004000Z-run-eeeeeeee.json': JSON.stringify({ type: 'run', task: 'DH-95', head: hex, verdict: 'pass', claimant: 'codex:w1' }),
    'receipts/DH-94/20260101T000005000Z-recheck-ffffffff.json': JSON.stringify({ type: 'recheck', task: 'DH-94', subject: 'code', head: hex, branch: true }),
  });
  assert.equal(pushed.status, 0, pushed.stderr);
  derived = f;
  return f;
}

function testEnv(f, extra = {}) {
  const env = { ...process.env, HB_HOME: HOME, CLEAN_FIXTURE: f.root, NODE_OPTIONS: `--require="${SHIM.replaceAll('\\', '/')}"` };
  delete env.HB_READONLY;
  delete env.HB_INTEGRATION_BRANCH;
  return { ...env, ...extra };
}

// The CLI, for the end-to-end cases: exit codes, the printed listing and --json.
function hb(f, args, extra) {
  const r = spawnSync(process.execPath, [path.join(ROOT, 'bin/hb.mjs'), 'clean', ...args, '--project', f.project], { encoding: 'utf8', env: testEnv(f, extra), windowsHide: true });
  let out = null;
  try { out = JSON.parse(r.stdout); } catch { /* not JSON */ }
  return { ...r, out };
}

// The module in this process, with the environment the CLI gets; results pass through JSON as --json prints them.
function inProcess(f, fn) {
  const saved = { ...process.env };
  Object.assign(process.env, testEnv(f));
  delete process.env.HB_READONLY;
  delete process.env.HB_INTEGRATION_BRANCH;
  try { return JSON.parse(JSON.stringify(fn())); } finally {
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
    Object.assign(process.env, saved);
  }
}
const plan = (f) => inProcess(f, () => ({ ...cleanPlan(f.project), removed: [], failed: [] }));

const pairs = (items) => items.map((i) => `${i.kind} ${i.name}`).sort();
const byPath = (items, f, w) => items.find((i) => i.kind === 'worktree' && key(i.path) === key(f.wt(w)));
const branchNames = (dir) => new Set(git(dir, 'for-each-ref', '--format=%(refname:strip=2)', 'refs/heads').split('\n'));
const calls = (f) => (fs.existsSync(path.join(f.root, 'calls.jsonl')) ? fs.readFileSync(path.join(f.root, 'calls.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : []);

// Everything hb clean may not change without --yes: local branches, origin's refs, worktrees, every fixture file
// with its size and hash, and the backlog cache under .git/hb with modification times.
function state(f) {
  const hbDir = path.join(f.project, '.git/hb');
  return {
    heads: git(f.project, 'for-each-ref', 'refs/heads'),
    origin: git(f.remote, 'for-each-ref'),
    worktrees: git(f.project, 'worktree', 'list', '--porcelain'),
    files: walk(f.root, new Set(['.git'])).map((x) => `${x} ${fs.statSync(path.join(f.root, x)).size} ${hashFile(path.join(f.root, x))}`),
    cache: walk(hbDir, new Set()).map((x) => `${x} ${fs.statSync(path.join(hbDir, x)).mtimeMs}`),
  };
}

// Run records: the Archon folders, runs.jsonl and the last-run logs, byte for byte.
const records = (f) => [...walk(path.join(f.root, 'archon')).map((x) => `archon/${x} ${hashFile(path.join(f.root, 'archon', x))}`),
  ...fs.readdirSync(path.join(f.project, '.harness')).filter((x) => x === 'runs.jsonl' || x.startsWith('last-run-')).map((x) => `${x} ${hashFile(path.join(f.project, '.harness', x))}`)];

// One listing per fixture, shared by (a), (b), (c), (h) and then (d), which removes on the same fixture: the state
// before and after `hb clean --json` without --yes, through the CLI, and the plan it printed. (d) checks that the
// CLI's --yes run prints exactly these listings.
const listings = new Map();
function listing(fixture) {
  if (!listings.has(fixture)) {
    const f = fixture();
    const before = state(f);
    const r = hb(f, ['--json']);
    assert.equal(r.status, 0, r.stderr);
    listings.set(fixture, { f, before, after: state(f), out: r.out });
  }
  return listings.get(fixture);
}

describe('hb clean lists what is safe to remove', () => {
  test('(a) branches: merged run branches go; every task branch, DONE included, is kept with its stage', () => {
    const { out } = listing(branchesFixture);
    assert.deepEqual(pairs(out.remove), ['branch hb/hornbook-task-1001', 'origin-branch hb/hornbook-task-1001']);
    assert.deepEqual(pairs(out.keep), ['branch hb/hornbook-groom-1002', 'branch hb/task/DH-1', 'branch hb/task/DH-2', 'branch hb/task/DH-3',
      'origin-branch hb/hornbook-groom-1002', 'origin-branch hb/task/DH-1', 'origin-branch hb/task/DH-2']);
    const stages = { 'DH-1': 'DONE', 'DH-2': 'IDEA', 'DH-3': 'IDEA' };
    for (const i of out.keep) {
      const id = i.name.match(/^hb\/task\/(DH-\d)$/)?.[1];
      assert.match(i.reason, id ? new RegExp(`^task ${id} is ${stages[id]}$`) : /^has commits not on any kept branch \(\d+ checked\)$/, `${i.kind} ${i.name}`);
    }
    for (const i of out.remove) assert.match(i.reason, /^merged into /);
    assert.deepEqual(out.removed, []);
    assert.deepEqual(out.failed, []);
  });

  test('(b) worktrees: finished, checked and merged ones go, as does a blocked failed run; the rest keep their reason', () => {
    const { f, out } = listing(worktreesFixture);
    assert.equal(out.remove.length, 4);
    assert.equal(byPath(out.remove, f, 'W1').branch, 'hb/hornbook-task-2001');
    assert.equal(byPath(out.remove, f, 'W8').branch, 'hb/hornbook-task-2008');
    assert.equal(byPath(out.remove, f, 'W9').branch, null);
    const reasons = {
      W2: new RegExp(`^hb has not checked run ${runId(2)}; run hb run --check ${runId(2)}$`), W3: /is paused$/,
      W4: new RegExp(`^run ${runId(4)} is failed and hb has not recorded a blocked verdict; run hb run --check ${runId(4)}$`),
      W5: /is running$/, W6: /^branch hb\/hornbook-task-2006: has commits not on any kept branch/, W7: /^has uncommitted changes$/,
    };
    const worktrees = out.keep.filter((i) => i.kind === 'worktree');
    assert.equal(worktrees.length, 6);
    for (const [w, re] of Object.entries(reasons)) assert.match(byPath(worktrees, f, w).reason, re, w);
    const branches = out.keep.filter((i) => i.kind !== 'worktree');
    assert.deepEqual(pairs(branches), [0, 2, 3, 4, 5, 6, 7].map((n) => `branch hb/hornbook-task-200${n}`));
    for (const b of branches) {
      const held = b.reason.match(/^checked out by worktree (.+)$/)?.[1];
      assert.ok(held && key(held) === key(f.wt(`W${b.name.slice(-1)}`)), `${b.name}: ${b.reason}`);
    }
    // The abandoned run's branch is planned with its worktree: it goes because it is merged, and neither it nor the
    // completed run's branch is left for the general loop.
    assert.match(out.remove.find((i) => i.kind === 'branch' && i.name === 'hb/hornbook-task-2008').reason, /^merged into /);
    assert.ok(![...out.remove, ...out.keep].some((i) => i.kind === 'branch' && i.name === 'hb/hornbook-task-2001'));
    assert.ok(!byPath(out.keep, f, 'W0'));
  });

  // A detached run's launch line, a stop line and a paused verdict do not check it; only a passed or blocked verdict does.
  const uncheckedFixture = () => {
    const f = worktreesFixture();
    const line = (o) => `${JSON.stringify(o)}\n`;
    fs.appendFileSync(path.join(f.project, '.harness/runs.jsonl'), line({ launch: 'L1', run: runId(2), workflow: 'hornbook-task', host: os.hostname(), token: 't', log: 'x', ledger: null, at: '2026-11-06T00:00:00Z' })
      + line({ run: runId(2), workflow: 'hornbook-task', stopped: 'run limit', at: '2026-11-06T00:01:00Z' })
      + line({ run: runId(2), workflow: 'hornbook-task', verdict: 'paused' }));
    return f;
  };
  test('(b2) a launch line, a stop line and a paused verdict do not check a run: its worktree stays', () => {
    const { f, out } = listing(uncheckedFixture);
    const w2 = byPath(out.keep.filter((i) => i.kind === 'worktree'), f, 'W2');
    assert.match(w2.reason, new RegExp(`^hb has not checked run ${runId(2)}; run hb run --check ${runId(2)}$`));
    assert.ok(!byPath(out.remove, f, 'W2'));
  });

  test('(c) without --yes nothing changes but the fetch; the listing has one line per item and a total', () => {
    // listing() ran the CLI without --yes on both fixtures: branches, origin's refs, worktrees and files are unchanged.
    for (const fixture of [branchesFixture, worktreesFixture]) {
      const { before, after, out } = listing(fixture);
      assert.deepEqual(after, before);
      assert.ok(out.remove.length > 0);
      assert.deepEqual([out.removed, out.failed], [[], []]);
    }
    const text = formatClean(listing(worktreesFixture).out);
    assert.equal(text.split('\n').length, 18);
    assert.match(text, /^total: remove 3 worktrees \([\d.]+ MB\), 1 branches, 0 origin branches; keep 13 items$/m);
    assert.match(text, /^remove worktree \S+W1: runs \S+ completed; [\d.]+ MB$/m);
    assert.match(text, new RegExp(`^remove worktree \\S+W8: runs ${runId(8)} completed, ${runId(18)} failed; [\\d.]+ MB$`, 'm'));
    assert.match(text, /^keep branch hb\/hornbook-task-2000: checked out by worktree \S+W0$/m);
  });

  test('(f) origin branches are removable only on the local remote, in either slash style or as a relative path', () => {
    const f = mergedFixture();
    const origins = (r) => [r.remove, r.keep].map((l) => l.filter((i) => i.kind === 'origin-branch').map((i) => `${i.name}: ${i.reason}`));
    const elsewhere = path.join(f.root, 'elsewhere.git');
    fs.cpSync(f.remote, elsewhere, { recursive: true });
    git(f.project, 'remote', 'set-url', 'origin', elsewhere);
    assert.deepEqual(origins(plan(f)), [[], ['hb/hornbook-task-1001: origin is not the local remote']]);
    const other = process.platform === 'win32' ? f.remote.replaceAll('\\', '/').replace(/^[a-zA-Z]/, (d) => d.toLowerCase()) : f.remote.replace(/\/([^/]+)$/, '/./$1');
    for (const url of [other, path.relative(f.project, f.remote)]) {
      git(f.project, 'remote', 'set-url', 'origin', url);
      assert.deepEqual(origins(plan(f)), [['hb/hornbook-task-1001: merged into main'], []], url);
    }
    git(f.project, 'remote', 'set-url', 'origin', f.remote);
    fs.rmSync(elsewhere, { recursive: true });
  });

  test("origin's default branch is kept even when it has a run branch name", () => {
    const f = mergedFixture();
    git(f.project, 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/hb/hornbook-task-1001');
    const out = plan(f);
    git(f.project, 'symbolic-ref', '--delete', 'refs/remotes/origin/HEAD');
    assert.deepEqual(out.remove, []);
    assert.deepEqual(out.keep.map((i) => `${i.kind} ${i.name}: ${i.reason}`), ["branch hb/hornbook-task-1001: origin's default branch", "origin-branch hb/hornbook-task-1001: origin's default branch"]);
  });

  test('(h) --json carries every field', () => {
    const shape = (i) => Object.keys(i).sort().join(',');
    const a = listing(branchesFixture).out;
    assert.deepEqual(Object.keys(a), ['remove', 'keep', 'engines', 'removed', 'failed']);
    assert.deepEqual(Object.keys(a.engines), ['unreadable', 'homes', 'programs']);
    for (const i of [...a.remove, ...a.keep]) assert.equal(shape(i), 'kind,name,reason,sha');
    assert.deepEqual([...new Set(a.remove.map((i) => i.kind))], ['branch', 'origin-branch']);
    // (d) checks that the CLI prints these lists unchanged, the worktrees one through --json.
    const b = listing(worktreesFixture).out;
    for (const i of [...b.remove, ...b.keep]) {
      if (i.kind === 'worktree') {
        assert.equal(shape(i), 'branch,bytes,kind,name,path,reason,sha');
        assert.equal(i.name, i.path);
        assert.match(i.sha, /^[0-9a-f]{40}$/);
        assert.ok(b.remove.includes(i) ? i.bytes > 0 : i.bytes === null, i.name);
      } else assert.equal(shape(i), 'kind,name,reason,sha');
    }
  });

  test('(i) an incomplete or unscoped Archon run list stops hb clean', () => {
    const f = mergedFixture();
    const before = state(f);
    for (const [list, reason] of [[{ runs: [], total: 2, scopeFallback: false }, 'Archon returned 0 of 2 runs'], [{ runs: [], total: 2, scopeFallback: true }, "Archon listed every project's runs and returned 0 of 2 runs"]]) {
      fs.writeFileSync(path.join(f.root, 'runs.json'), JSON.stringify(list));
      const r = hb(f, ['--yes']);
      assert.equal(r.status, 1);
      assert.match(r.stderr, new RegExp(reason));
    }
    fs.writeFileSync(path.join(f.root, 'runs.json'), JSON.stringify({ runs: [], total: 0, scopeFallback: false }));
    assert.deepEqual(state(f), before);
  });
});

describe('hb clean retires failed runs and finished integrations', () => {
  test('(v) a blocked failed run is retirable only while Archon reports it failed and no owner is active', () => {
    const f = worktreesFixture();
    const base = RUNS.filter((r) => r[1] !== 18);
    const owner = (o) => writeRuns(f, [...base, ['W8', 18, 'failed', 'blocked', o]]);
    const w8 = () => byPath(plan(f).keep, f, 'W8');
    owner({ host: os.hostname(), pid: process.pid, ...(process.getuid ? { uid: process.getuid() } : {}) });
    assert.match(w8().reason, new RegExp(`^run ${runId(18)} still has an active owner process \\(pid ${process.pid}\\)$`));
    owner({ host: 'elsewhere', pid: process.pid });
    assert.match(w8().reason, new RegExp(`^run ${runId(18)} is owned on elsewhere, not this host$`));
    if (process.getuid) {
      owner({ host: os.hostname(), pid: deadPid, uid: process.getuid() + 1 });
      assert.match(w8().reason, new RegExp(`^run ${runId(18)} is owned by uid ${process.getuid() + 1}, not ${process.getuid()}$`));
    }
    owner({ host: os.hostname(), pid: deadPid, ...(process.getuid ? { uid: process.getuid() } : {}) });
    assert.equal(byPath(plan(f).remove, f, 'W8').branch, 'hb/hornbook-task-2008');
    // The blocked verdict is required: a failed run without one keeps its worktree.
    writeRuns(f, [...base, ['W8', 18, 'failed']]);
    assert.match(w8().reason, /^run \S+ is failed and hb has not recorded a blocked verdict; run hb run --check \S+$/);
  });

  test('(w) --yes abandons blocked failed runs, removes their merged branches, keeps an unmerged one and their records', () => {
    const f = worktreesFixture();
    const p = f.project;
    writeRuns(f, RUNS.map((r) => (r[1] === 4 ? ['W4', 4, 'failed', 'blocked'] : r)));
    git(f.wt('W4'), 'commit', '-q', '--allow-empty', '-m', 'work on W4');
    const rec = records(f);
    const listed = plan(f);
    assert.equal(byPath(listed.remove, f, 'W4').branch, 'hb/hornbook-task-2004');
    const b4 = listed.keep.find((i) => i.kind === 'branch' && i.name === 'hb/hornbook-task-2004');
    assert.match(b4.reason, /^has commits not on any kept branch/);
    assert.ok(byPath(listed.remove, f, 'W8'));
    const r = inProcess(f, () => cleanRemove(f.project));
    assert.ok(!fs.existsSync(f.wt('W4')) && !fs.existsSync(f.wt('W8')));
    assert.ok(branchNames(p).has('hb/hornbook-task-2004'));
    assert.ok(!branchNames(p).has('hb/hornbook-task-2008'));
    assert.deepEqual(records(f), rec);
    assert.deepEqual(calls(f), [['complete', 'hb/hornbook-task-2001'], ['workflow', 'abandon', runId(4), '--json'], ['workflow', 'abandon', runId(18), '--json']]);
  });

  test('(w2) a failed groom recorded passed after a repaired refusal retires like a blocked one; a plain pass on a failed run does not', () => {
    const f = worktreesFixture();
    const base = RUNS.filter((r) => r[1] !== 18);
    writeRuns(f, [...base, ['W8', 18, 'failed', 'passed']]);
    assert.match(byPath(plan(f).keep, f, 'W8').reason, new RegExp(`^run ${runId(18)} is failed and hb has not recorded a blocked verdict; run hb run --check ${runId(18)}$`));
    writeRuns(f, [...base, ['W8', 18, 'failed', 'repaired']]);
    assert.equal(byPath(plan(f).remove, f, 'W8').branch, 'hb/hornbook-task-2008');
    const r = inProcess(f, () => cleanRemove(f.project));
    assert.ok(!fs.existsSync(f.wt('W8')) && !branchNames(f.project).has('hb/hornbook-task-2008'));
    assert.deepEqual(calls(f), [['complete', 'hb/hornbook-task-2001'], ['workflow', 'abandon', runId(18), '--json']]);
  });

  // DH-1201 A2: a run stopped from outside and recorded interrupted retires like a blocked one; the safety checks stay.
  test('(w3) a failed run whose last verdict is interrupted retires like a blocked one; a completed one still needs a check', () => {
    const f = worktreesFixture();
    const base = RUNS.filter((r) => r[1] !== 18);
    writeRuns(f, [...base, ['W8', 18, 'failed', 'interrupted']]);
    const listed = plan(f);
    assert.equal(byPath(listed.keep, f, 'W8')?.reason, undefined);
    assert.equal(byPath(listed.remove, f, 'W8').branch, 'hb/hornbook-task-2008');
    inProcess(f, () => cleanRemove(f.project));
    assert.ok(!fs.existsSync(f.wt('W8')) && !branchNames(f.project).has('hb/hornbook-task-2008'));
    assert.deepEqual(calls(f), [['complete', 'hb/hornbook-task-2001'], ['workflow', 'abandon', runId(18), '--json']]);
    // An interrupted line does not check a run that was resumed and completed: it still waits for hb run --check.
    const g = worktreesFixture();
    writeRuns(g, RUNS.map((r) => (r[1] === 8 ? ['W8', 8, 'completed', 'interrupted'] : r)));
    assert.match(byPath(plan(g).keep, g, 'W8').reason, new RegExp(`^hb has not checked run ${runId(8)}; run hb run --check ${runId(8)}$`));
  });

  test('(x) a refused or unconfirmed abandon is reported failed and keeps the worktree and its branch', () => {
    const f = worktreesFixture();
    fs.writeFileSync(path.join(f.root, 'abandon-refuses'), '');
    const r = hb(f, ['--yes', '--json']);
    assert.equal(r.status, 1, r.stderr);
    const w8 = r.out.failed.find((i) => i.kind === 'worktree' && key(i.path) === key(f.wt('W8')));
    assert.equal(w8.reason, 'abandon refused by the fake');
    const b8 = r.out.failed.find((i) => i.kind === 'branch' && i.name === 'hb/hornbook-task-2008');
    assert.match(b8.reason, /^checked out by worktree .* since the listing$/);
    assert.ok(fs.existsSync(f.wt('W8')) && branchNames(f.project).has('hb/hornbook-task-2008'));
    assert.ok(!fs.existsSync(f.wt('W1')) && !fs.existsSync(f.wt('W9')));
    assert.deepEqual(calls(f), [['complete', 'hb/hornbook-task-2001'], ['workflow', 'abandon', runId(18), '--json']]);

    // Archon exiting 0 without confirming the checkout's release is a failure too.
    fs.rmSync(path.join(f.root, 'abandon-refuses'));
    fs.writeFileSync(path.join(f.root, 'abandon-retains'), '');
    const c = hb(f, ['--yes']);
    assert.equal(c.status, 1, c.stderr);
    assert.match(c.stdout, new RegExp(`^failed worktree .*W8: archon workflow abandon ${runId(18)} did not confirm retiring the worktree$`, 'm'));
    assert.ok(fs.existsSync(f.wt('W8')) && branchNames(f.project).has('hb/hornbook-task-2008'));
  });

  test('(ab) a failed run that moved or gained an owner after the listing is not abandoned', () => {
    const f = worktreesFixture();
    const moved = JSON.parse(fs.readFileSync(path.join(f.root, 'runs.json'), 'utf8'));
    for (const r of moved.runs) if (r.id === runId(18)) r.status = 'completed';
    const r = inProcess(f, () => cleanRemove(f.project, { beforeRemove: () => fs.writeFileSync(path.join(f.root, 'runs.json'), JSON.stringify(moved)) }));
    assert.deepEqual(pairs(r.removed), [`worktree ${f.wt('W1')}`, `worktree ${f.wt('W9')}`].sort());
    const w8 = r.failed.find((i) => i.kind === 'worktree' && key(i.path) === key(f.wt('W8')));
    assert.match(w8.reason, new RegExp(`^run ${runId(18)} is completed since the listing$`));
    assert.ok(fs.existsSync(f.wt('W8')) && branchNames(f.project).has('hb/hornbook-task-2008'));
    assert.deepEqual(calls(f), [['complete', 'hb/hornbook-task-2001']]);

    const g = worktreesFixture();
    const owned = JSON.parse(fs.readFileSync(path.join(g.root, 'runs.json'), 'utf8'));
    for (const o of owned.runs) if (o.id === runId(18)) o.metadata = { execution_owner: { host: os.hostname(), pid: process.pid } };
    const s = inProcess(g, () => cleanRemove(g.project, { beforeRemove: () => fs.writeFileSync(path.join(g.root, 'runs.json'), JSON.stringify(owned)) }));
    const w = s.failed.find((i) => i.kind === 'worktree' && key(i.path) === key(g.wt('W8')));
    assert.match(w.reason, new RegExp(`^run ${runId(18)} still has an active owner process \\(pid ${process.pid}\\)$`));
    assert.ok(fs.existsSync(g.wt('W8')) && branchNames(g.project).has('hb/hornbook-task-2008'));
  });

  test('(ac) ambiguous, pending and queued runs stay', () => {
    const f = worktreesFixture();
    const moved = RUNS.map((r) => (r[1] === 4 ? ['W4', 4, 'pending'] : r[1] === 5 ? ['W5', 5, 'queued'] : r));
    writeRuns(f, [...moved, ['W8', 19, 'failed', 'blocked']]);
    const out = plan(f);
    assert.match(byPath(out.keep, f, 'W4').reason, new RegExp(`^run ${runId(4)} is pending$`));
    assert.match(byPath(out.keep, f, 'W5').reason, new RegExp(`^run ${runId(5)} is queued$`));
    assert.match(byPath(out.keep, f, 'W8').reason, /^runs .* are failed and blocked; refusing to choose which one retires the worktree$/);
    assert.ok(!byPath(out.remove, f, 'W8'));
  });

  test('(y) a finished integration goes with its journal, its receipt and a merged candidate, and keeps its records', () => {
    const f = integrationFixture();
    const listed = plan(f);
    assert.deepEqual(pairs(listed.remove), [`branch ${f.branch}`, `worktree ${f.wt('I1')}`].sort());
    const kept = (kind, name) => listed.keep.find((i) => i.kind === kind && i.name === name);
    assert.equal(kept('branch', 'hb/task/DH-2').reason, 'task DH-2 is REFINING');
    assert.equal(kept('origin-branch', 'hb/task/DH-2').reason, 'task DH-2 is REFINING');
    assert.deepEqual([listed.removed, listed.failed], [[], []]);
    const r = inProcess(f, () => cleanRemove(f.project));
    assert.ok(!fs.existsSync(f.wt('I1')));
    assert.ok(!branchNames(f.p).has(f.branch));
    assert.ok(branchNames(f.p).has('hb/task/DH-2') && branchNames(f.remote).has('hb/task/DH-2'));
    assert.ok(fs.existsSync(f.journalFile), 'the journal is a run record and stays');
  });

  test('(z) integration evidence must be complete and current; each refusal keeps the worktree with its reason', () => {
    const f = integrationFixture();
    const { p, journal, journalFile } = f;
    const other = git(p, 'commit-tree', '-m', 'unrelated', 'main^{tree}');
    const write = (o) => fs.writeFileSync(journalFile, typeof o === 'string' ? o : JSON.stringify(o));
    const reason = () => byPath(plan(f).keep, f, 'I1')?.reason;
    assert.deepEqual(pairs(plan(f).remove), [`branch ${f.branch}`, `worktree ${f.wt('I1')}`].sort());

    write('{not json');
    assert.match(reason(), /^integration journal .* cannot be read: /);
    write({ ...journal, phase: 'launching' });
    assert.match(reason(), /is not done \(phase launching\)$/);
    write({ ...journal, launch: 'other-launch' });
    assert.match(reason(), new RegExp(`^integration journal other-launch belongs to hb/hornbook-integrate-other-launch, but the worktree is on ${f.branch}$`));
    write({ ...journal, candidate: other });
    assert.match(reason(), /^integration candidate \S+ is not the worktree HEAD \S+$/);
    write(journal);

    // A target that is not on origin any more.
    git(p, 'push', '-q', 'origin', ':refs/heads/hb/task/DH-2');
    assert.match(reason(), /^integration target hb\/task\/DH-2 is not on origin$/);
    git(p, 'push', '-q', 'origin', `${f.target}:refs/heads/hb/task/DH-2`);

    // A candidate that is not on the target any more: the integration is not complete.
    git(p, 'push', '-q', '--force', 'origin', `${other}:refs/heads/hb/task/DH-2`);
    assert.match(reason(), new RegExp(`^integration candidate ${f.target} is not on the fetched origin hb/task/DH-2$`));
    git(p, 'push', '-q', '--force', 'origin', `${f.target}:refs/heads/hb/task/DH-2`);

    // A second verify receipt for the same run that tells another story conflicts with the journal.
    const pushed = pushLedger(f, { 'receipts/DH-2/20260101T000001000Z-verify-bbbbbbbb.json': JSON.stringify({ ...f.receiptBody, integrated: other, range: { base: f.target, head: other } }) });
    assert.equal(pushed.status, 0, pushed.stderr);
    assert.match(reason(), new RegExp(`^verify receipt for run ${f.run} does not confirm hb/task/DH-2 at ${f.target}$`));

    // Without any verify receipt the journal alone cannot prove the integration finished.
    const g = integrationFixture({ receipt: false });
    assert.match(byPath(plan(g).keep, g, 'I1')?.reason, new RegExp(`^verify receipt for integration run ${g.run} is missing from the fetched backlog$`));
  });

  test('(aa) an integration target that moved after the listing fails the removal and keeps both items', () => {
    const f = integrationFixture();
    const other = git(f.p, 'commit-tree', '-m', 'unrelated', 'main^{tree}');
    const r = inProcess(f, () => cleanRemove(f.p, { beforeRemove: () => { git(f.p, 'push', '-q', '--force', 'origin', `${other}:refs/heads/hb/task/DH-2`); } }));
    assert.deepEqual(r.removed, []);
    assert.equal(r.failed.length, 2);
    const w = r.failed.find((i) => i.kind === 'worktree');
    assert.match(w.reason, new RegExp(`^integration candidate ${f.target} is not on the fetched origin hb/task/DH-2$`));
    const b = r.failed.find((i) => i.kind === 'branch');
    assert.match(b.reason, /^checked out by worktree .* since the listing$/);
    assert.ok(fs.existsSync(f.wt('I1')) && branchNames(f.p).has(f.branch));
  });

  // A retire-mode branch gets the ordinary keep rules too: the always-kept names, the run/task-branch gate and the
  // unmerged rule. The integration branch of (y) is the only non-run name that may pass, and only with its evidence.
  test('(ad) a retired worktree leaves always-kept and non-run branches; only an evidence-matched integration branch passes the gate', () => {
    const f = worktreesFixture();
    const p = f.project;
    const extra = [['W10', 'hb/keep/x', 20], ['W11', 'hb/backlog', 21], ['W12', 'feature/x', 22]];
    for (const [w, branch] of extra) git(p, 'worktree', 'add', '-q', '-b', branch, f.wt(w), 'main');
    writeRuns(f, [...RUNS, ...extra.map(([w, , n]) => [w, n, 'failed', 'blocked'])]);
    const out = plan(f);
    const kept = (name) => out.keep.find((i) => i.kind === 'branch' && i.name === name);
    for (const [w] of extra) assert.ok(byPath(out.remove, f, w), w);
    assert.equal(kept('hb/keep/x')?.reason, 'hb/keep branches are always kept');
    assert.equal(kept('hb/backlog')?.reason, 'hb/backlog is always kept');
    assert.equal(kept('feature/x')?.reason, 'not a run or task branch');
    for (const name of ['hb/keep/x', 'hb/backlog', 'feature/x']) assert.ok(!out.remove.some((i) => i.kind === 'branch' && i.name === name), name);
    const r = inProcess(f, () => cleanRemove(f.project));
    for (const [w] of extra) assert.ok(!fs.existsSync(f.wt(w)), w);
    for (const name of ['hb/keep/x', 'hb/backlog', 'feature/x']) assert.ok(branchNames(p).has(name), name);
  });
});

describe('hb clean --yes removes exactly what it listed', () => {
  test('(d) removes the listed items, keeps the rest and every run record', () => {
    const a = listing(branchesFixture);
    const b = listing(worktreesFixture);
    const recA = records(a.f);
    const recB = records(b.f);
    // The branches fixture prints the listing and each removal; the worktrees fixture gives --json.
    const ra = hb(a.f, ['--yes']);
    assert.equal(ra.status, 0, ra.stderr);
    assert.equal(ra.stdout.trim(), formatClean({ ...a.out, removed: a.out.remove, failed: [] }));
    const rb = hb(b.f, ['--yes', '--json']);
    assert.equal(rb.status, 0, rb.stderr);
    assert.deepEqual(rb.out, { ...b.out, removed: b.out.remove, failed: [] });
    for (const { f, out } of [a, b]) {
      const local = branchNames(f.project);
      const origin = branchNames(f.remote);
      for (const i of out.keep) assert.ok(i.kind === 'worktree' ? fs.existsSync(i.path) : (i.kind === 'branch' ? local : origin).has(i.name), `${i.kind} ${i.name}`);
      for (const i of out.remove) assert.ok(i.kind === 'worktree' ? !fs.existsSync(i.path) : !(i.kind === 'branch' ? local : origin).has(i.name), `${i.kind} ${i.name}`);
    }
    assert.deepEqual(calls(a.f), []);
    assert.deepEqual(calls(b.f), [['complete', 'hb/hornbook-task-2001'], ['workflow', 'abandon', runId(18), '--json']]);
    assert.ok(!branchNames(b.f.project).has('hb/hornbook-task-2001'));
    assert.ok(!branchNames(b.f.project).has('hb/hornbook-task-2008'));
    assert.ok(fs.existsSync(b.f.wt('W0')) && branchNames(b.f.project).has('hb/hornbook-task-2000'));
    assert.deepEqual(records(a.f), recA);
    assert.deepEqual(records(b.f), recB);
    // The code passes one force flag, only to remove a worktree --archive has saved first (DH-1540); otherwise the
    // expected-commit lease of the origin delete is the only one. Its only file writes are origin's hb/backlog lock, its
    // release and an archive's diff, which never overwrites.
    const src = fs.readFileSync(path.join(ROOT, 'src/clean.mjs'), 'utf8');
    for (const bad of ["'-f'", "'-D'", "'gc'", "'prune'", 'fs.append', 'fs.rename']) assert.ok(!src.includes(bad), bad);
    assert.deepEqual(src.split('\n').filter((l) => l.includes('isolation')).map((l) => l.trim()), ["? ['isolation', 'complete', '--branch', item.branch]"]);
    assert.deepEqual(src.split('\n').filter((l) => l.includes("'--force'")).map((l) => l.trim()), ["const r = worktreeGit(project, ['worktree', 'remove', '--force', item.path]);"]);
    // DH-1499: its only deletions are a removed temp worktree's owner record and its emptied folder, never recursive,
    // and an archive's temporary index (DH-1540); DH-1533: the one recursive removal is sweepLaneCheckTemps's, of a gone
    // lane check's hb-lane-check-* folder.
    assert.deepEqual(src.match(/fs\.rm\w*\([^\n]*?\)(?=[;)])/g), ['fs.rmSync(dir, { recursive: true, force: true })', 'fs.rmSync(index, { force: true })', "fs.rmSync(path.join(folder, 'owner.json'), { force: true })", 'fs.rmdirSync(folder)']);
    const sweep = src.slice(src.indexOf('export function sweepLaneCheckTemps('), src.indexOf('\n}\n', src.indexOf('export function sweepLaneCheckTemps(')));
    assert.match(sweep, /fs\.rmSync\(dir, \{ recursive: true, force: true \}\)/);
    assert.equal(src.match(/--force-with-lease/g).length, 1);
    const writes = src.split('\n').filter((l) => /fs\.(?:writeFileSync|unlinkSync)/.test(l));
    assert.equal(writes.length, 3, writes.join('\n'));
    assert.match(writes[0], /fs\.writeFileSync\(lock/);
    assert.match(writes[1], /fs\.unlinkSync\(lock\)/);
    assert.match(writes[2], /fs\.writeFileSync\(diff, d\.stdout, \{ flag: 'wx' \}\)/);
  });

  test('(e) an item that moved or changed checkout after the listing is reported failed and kept', () => {
    const f = mergedFixture();
    const p = f.project;
    setBranches(p, [['hb/hornbook-task-1004', 'main'], ['hb/hornbook-task-1005', 'main']]);
    git(p, 'worktree', 'add', '-q', '-b', 'hb/hornbook-task-2001', f.wt('W1'), 'main');
    git(p, 'worktree', 'add', '-q', '--detach', f.wt('W9'), 'main');
    writeRuns(f, [['W1', 1, 'completed', 'passed'], ['W9', 9, 'completed', 'passed']]);
    const commit = (msg) => git(p, 'commit-tree', '-p', 'main', '-m', msg, 'main^{tree}');
    const moved = {};
    const beforeRemove = (planned) => {
      assert.deepEqual(pairs(planned.remove), ['branch hb/hornbook-task-1001', 'branch hb/hornbook-task-1004', 'branch hb/hornbook-task-1005', 'origin-branch hb/hornbook-task-1001',
        ...['W1', 'W9'].map((w) => `worktree ${byPath(planned.remove, f, w).name}`)].sort());
      moved.local = commit('local');
      git(p, 'update-ref', 'refs/heads/hb/hornbook-task-1001', moved.local);
      moved.origin = commit('origin');
      git(p, 'push', '-q', 'origin', `${moved.origin}:refs/heads/hb/hornbook-task-1001`);
      git(f.wt('W1'), 'commit', '-q', '--allow-empty', '-m', 'moved');
      moved.w1 = git(f.wt('W1'), 'rev-parse', 'HEAD');
      // Same commits, new checkouts: a removable branch is now checked out, and W9 now has a branch.
      git(p, 'worktree', 'add', '-q', f.wt('X'), 'hb/hornbook-task-1004');
      git(f.wt('W9'), 'checkout', '-q', 'hb/hornbook-task-1005');
    };
    const r = inProcess(f, () => cleanRemove(p, { beforeRemove }));
    assert.deepEqual(r.removed, []);
    assert.deepEqual(pairs(r.failed), pairs(r.remove));
    assert.equal(git(p, 'rev-parse', 'refs/heads/hb/hornbook-task-1001'), moved.local);
    assert.equal(git(f.remote, 'rev-parse', 'refs/heads/hb/hornbook-task-1001'), moved.origin);
    assert.equal(git(p, 'rev-parse', 'refs/heads/hb/hornbook-task-2001'), moved.w1);
    assert.ok(fs.existsSync(f.wt('W1')) && fs.existsSync(f.wt('W9')));
    for (const b of ['1004', '1005']) assert.ok(branchNames(p).has(`hb/hornbook-task-${b}`), b);
    assert.match(r.failed.find((i) => i.name === 'hb/hornbook-task-1004').reason, /^checked out by worktree /);
    assert.deepEqual(calls(f), []);

    // A refusal from Archon is a failed item and makes hb clean exit 1; a merged branch is still removed. W9 is now
    // on hb/hornbook-task-1005 at main's tip, so it is removable through archon complete.
    git(p, 'branch', 'hb/hornbook-task-1006', 'main');
    fs.writeFileSync(path.join(f.root, 'complete-refuses'), '');
    const c = hb(f, ['--yes']);
    assert.equal(c.status, 1, c.stderr);
    assert.match(c.stdout, /^total: remove 1 worktrees \([\d.]+ MB\), 1 branches, 0 origin branches; keep \d+ items$/m);
    assert.match(c.stdout, /^failed worktree .*W9: refused by the fake$/m);
    assert.match(c.stdout, /^removed branch hb\/hornbook-task-1006$/m);
    assert.ok(fs.existsSync(f.wt('W9')));
    assert.deepEqual(calls(f), [['complete', 'hb/hornbook-task-1005']]);
  });

  test('(g) --yes refuses to run inside a workflow run', () => {
    const f = mergedFixture();
    const before = { ...state(f), refs: git(f.project, 'for-each-ref') };
    const r = hb(f, ['--yes'], { HB_READONLY: 'x' });
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /hb clean --yes cannot run inside a workflow run/);
    assert.deepEqual({ ...state(f), refs: git(f.project, 'for-each-ref') }, before);
  });
});

describe('hb clean keeps the refs the fetched ledger reads', () => {
  test('(j) a derived DONE task keeps its merged task branch and every receipt-named branch on both sides', () => {
    const f = derivedFixture();
    const p = f.project;
    assert.equal(task(p, ['status', 'DH-1', '--json']).stage, 'DONE');
    assert.equal(task(p, ['status', 'DH-2', '--json']).stage, 'REFINING');
    assert.equal(task(p, ['show', 'DH-2', '--json']).meta.integration, 'hb/task/DH-2');
    const out = plan(f);
    const kept = (kind, name) => out.keep.find((i) => i.kind === kind && i.name === name);
    const named = {
      'hb/claim-99': 'receipts/DH-99/20260101T000000000Z-claim-aaaaaaaa.json',
      'hb/migrated-98': 'receipts/DH-98/20260101T000001000Z-claim-bbbbbbbb.json',
      'hb/historical-97': 'receipts/DH-97/20260101T000002000Z-review-cccccccc.json',
      'hb/verify-96': 'receipts/DH-96/20260101T000003000Z-verify-dddddddd.json',
    };
    for (const kind of ['branch', 'origin-branch']) {
      assert.equal(kept(kind, 'hb/task/DH-1')?.reason, 'task DH-1 is DONE', `${kind} task branch`);
      for (const [name, file] of Object.entries(named)) assert.equal(kept(kind, name)?.reason, `named by receipt ${file}`, `${kind} ${name}`);
    }
    // A hexadecimal commit head and a boolean recheck attestation name no branch.
    for (const i of out.keep) assert.doesNotMatch(i.reason, /receipts\/DH-(94|95)\//, i.reason);
    assert.deepEqual(pairs(out.remove), ['branch hb/hornbook-task-1001', 'origin-branch hb/hornbook-task-1001']);

    const r = hb(f, ['--yes']);
    assert.equal(r.status, 0, r.stderr);
    const local = branchNames(p);
    const origin = branchNames(f.remote);
    for (const name of ['hb/task/DH-1', ...Object.keys(named)]) {
      assert.ok(local.has(name), `local ${name}`);
      assert.ok(origin.has(name), `origin ${name}`);
    }
    assert.ok(!local.has('hb/hornbook-task-1001') && !origin.has('hb/hornbook-task-1001'));
    // The kept origin task branch is still what derives DONE after cleanup.
    assert.equal(task(p, ['status', 'DH-1', '--json']).stage, 'DONE');
    assert.equal(task(p, ['status', 'DH-2', '--json']).stage, 'REFINING');
  });
});

describe('hb clean refuses when the fetched ledger cannot be read', () => {
  test('(k) a fetched backlog without the task script fails before any removal', () => {
    const f = runBranchFixture({ backlog: true });
    fs.rmSync(path.join(f.project, '.harness/bin/task.mjs'));
    const before = state(f);
    const r = hb(f, ['--yes']);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /hb\/backlog is fetched but \.harness\/bin\/task\.mjs is missing/);
    assert.deepEqual(state(f), before);
    assert.ok(branchNames(f.project).has('hb/hornbook-task-1001'));
    assert.ok(branchNames(f.remote).has('hb/hornbook-task-1001'));
  });

  test('(l) a malformed receipt fails before any removal', () => {
    const f = runBranchFixture({ backlog: true });
    const file = 'receipts/DH-77/20260101T000000000Z-claim-aaaaaaaa.json';
    const bad = pushLedger(f, { [file]: '{not json\n' });
    assert.equal(bad.status, 0, bad.stderr);
    const before = state(f);
    const r = hb(f, ['--yes']);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /receipt receipts\/DH-77\/.* is not valid JSON/);
    assert.deepEqual(state(f), before);
    assert.ok(branchNames(f.project).has('hb/hornbook-task-1001'));
    assert.ok(branchNames(f.remote).has('hb/hornbook-task-1001'));

    // A relevant field that is neither a branch name nor an allowed attestation stops the plan the same way.
    const field = pushLedger(f, { [file]: JSON.stringify({ type: 'claim', task: 'DH-77', branch: 42 }) });
    assert.equal(field.status, 0, field.stderr);
    const again = hb(f, ['--yes']);
    assert.equal(again.status, 1);
    assert.match(again.stderr, /has a malformed branch/);
    assert.ok(branchNames(f.project).has('hb/hornbook-task-1001'));
    assert.ok(branchNames(f.remote).has('hb/hornbook-task-1001'));
  });
});

describe("hb clean locks origin's backlog from the snapshot to the last deletion", () => {
  for (const backlog of [false, true]) {
    const label = backlog ? 'with a backlog' : 'without a backlog';
    // DH-1892: the update names another branch only, so the recheck keeps nothing and every removal goes ahead.
    test(`(m) a ledger update committed before verification that concerns no listed item lets every removal go ahead, ${label}`, () => {
      const f = runBranchFixture({ backlog });
      let updated;
      const r = inProcess(f, () => cleanRemove(f.project, { beforeRemove: () => { updated = pushLedger(f, OTHER_UPDATE); } }));
      assert.equal(updated.status, 0, updated.stderr);
      assert.deepEqual(r.failed, []);
      assert.deepEqual(pairs(r.removed), ['branch hb/hornbook-task-1001', 'origin-branch hb/hornbook-task-1001']);
      assert.ok(!branchNames(f.project).has('hb/hornbook-task-1001'));
      assert.ok(!branchNames(f.remote).has('hb/hornbook-task-1001'));
    });

    test(`(n) a ledger update attempted while the lock is held is rejected and removals proceed, ${label}`, () => {
      const f = runBranchFixture({ backlog });
      const tip = remoteLedger(f);
      let updated;
      const r = inProcess(f, () => cleanRemove(f.project, { afterLock: () => { updated = pushLedger(f, { 'note.txt': 'moved\n' }); } }));
      assert.notEqual(updated.status, 0, 'the update must not commit under the lock');
      assert.match(updated.stderr, /lock/i);
      assert.equal(remoteLedger(f), tip);
      assert.deepEqual(r.failed, []);
      assert.deepEqual(pairs(r.removed), ['branch hb/hornbook-task-1001', 'origin-branch hb/hornbook-task-1001']);
      assert.ok(!branchNames(f.project).has('hb/hornbook-task-1001'));
      assert.ok(!branchNames(f.remote).has('hb/hornbook-task-1001'));
    });
  }

  test("(o) a lock held by another process fails the CLI before any removal", () => {
    const f = runBranchFixture({ backlog: true });
    const lock = path.join(f.remote, 'refs/heads/hb/backlog.lock');
    fs.mkdirSync(path.dirname(lock), { recursive: true });
    fs.writeFileSync(lock, '');
    const r = hb(f, ['--yes']);
    fs.rmSync(lock);
    assert.equal(r.status, 1, r.stderr);
    assert.match(r.stdout, /^failed branch hb\/hornbook-task-1001: cannot lock origin's hb\/backlog ref: another process holds it; if no hb clean, hb run --check or ledger write is running and \S+backlog\.lock stays, a stopped one left it: delete that file$/m);
    assert.match(r.stdout, /^failed origin-branch hb\/hornbook-task-1001: /m);
    assert.ok(branchNames(f.project).has('hb/hornbook-task-1001'));
    assert.ok(branchNames(f.remote).has('hb/hornbook-task-1001'));
  });

  test('(u) a reftable local origin still refuses before any removal', () => {
    const f = project();
    git(f.project, 'branch', 'hb/hornbook-task-1001', 'main');
    const reftable = path.join(f.root, 'reftable.git');
    git(f.root, 'init', '-q', '--bare', '-b', 'main', '--ref-format=reftable', reftable);
    git(f.project, 'remote', 'set-url', 'origin', reftable);
    git(f.project, 'push', '-q', 'origin', 'main', 'hb/hornbook-task-1001');
    const before = state(f);
    const r = hb(f, ['--yes']);
    assert.equal(r.status, 1, r.stderr);
    assert.match(r.stdout, /^failed branch hb\/hornbook-task-1001: origin stores refs as reftable, so its hb\/backlog ref cannot be locked$/m);
    assert.deepEqual(state(f), before);
    assert.ok(branchNames(f.project).has('hb/hornbook-task-1001'));
    assert.ok(branchNames(reftable).has('hb/hornbook-task-1001'));
  });
});

describe('hb clean re-reads a URL origin from the listing to the first removal', () => {
  for (const backlog of [false, true]) {
    const label = backlog ? 'with a backlog' : 'without a backlog';
    test(`(q) --yes removes the listed run branches and worktrees, ${label}`, () => {
      const f = urlFixture({ backlog });
      const rec = records(f);
      const listed = hb(f, ['--json']);
      assert.equal(listed.status, 0, listed.stderr);
      assert.deepEqual(pairs(listed.out.remove), ['branch hb/hornbook-task-1001', `worktree ${f.wt('W1')}`].sort());
      const kept = listed.out.keep.find((i) => i.kind === 'origin-branch');
      assert.deepEqual([kept.name, kept.reason], ['hb/hornbook-task-1001', 'origin is not the local remote']);
      assert.deepEqual([listed.out.removed, listed.out.failed], [[], []]);
      const r = hb(f, ['--yes', '--json']);
      assert.equal(r.status, 0, r.stderr);
      assert.deepEqual(r.out, { ...listed.out, removed: listed.out.remove, failed: [] });
      assert.doesNotMatch(r.stderr, /lock/i);
      assert.ok(!branchNames(f.project).has('hb/hornbook-task-1001'));
      assert.ok(!fs.existsSync(f.wt('W1')));
      assert.ok(branchNames(f.remote).has('hb/hornbook-task-1001'));
      assert.deepEqual(records(f), rec);
    });

    // DH-1892: the recheck reads the moved ledger, finds nothing that concerns a listed item, and re-reads against it.
    test(`(r) a ledger pushed after the listing that concerns no listed item lets every removal go ahead, ${label}`, () => {
      const f = urlFixture({ backlog });
      let updated;
      const r = inProcess(f, () => cleanRemove(f.project, { beforeRemove: () => { updated = pushLedger(f, OTHER_UPDATE); } }));
      assert.equal(updated.status, 0, updated.stderr);
      assert.deepEqual(r.failed, []);
      assert.deepEqual(pairs(r.removed), pairs(r.remove));
      assert.deepEqual(pairs(r.removed), ['branch hb/hornbook-task-1001', `worktree ${f.wt('W1')}`].sort());
      assert.ok(!branchNames(f.project).has('hb/hornbook-task-1001'));
      assert.ok(!fs.existsSync(f.wt('W1')));
    });
  }

  test('(s) an origin that cannot be read after the listing stops every removal', () => {
    const f = urlFixture({ backlog: true });
    const gone = pathToFileURL(path.join(f.root, 'gone.git')).href;
    const r = inProcess(f, () => cleanRemove(f.project, { beforeRemove: () => { git(f.project, 'remote', 'set-url', 'origin', gone); } }));
    assert.deepEqual(r.removed, []);
    assert.deepEqual(pairs(r.failed), pairs(r.remove));
    for (const i of r.failed) assert.match(i.reason, /^cannot read origin's hb\/backlog ref: /);
    assert.ok(branchNames(f.project).has('hb/hornbook-task-1001'));
    assert.ok(fs.existsSync(f.wt('W1')));
  });
});

describe('hb clean accepts a receipt head of null', () => {
  test('(t) a null head names no branch; another non-string head still stops the plan', () => {
    const f = runBranchFixture({ backlog: true });
    const file = 'receipts/DH-77/20260101T000000000Z-run-aaaaaaaa.json';
    const pushed = pushLedger(f, { [file]: JSON.stringify({ type: 'run', task: 'DH-77', head: null, verdict: 'pass' }) });
    assert.equal(pushed.status, 0, pushed.stderr);
    const listed = hb(f, ['--json']);
    assert.equal(listed.status, 0, listed.stderr);
    assert.deepEqual(pairs(listed.out.remove), ['branch hb/hornbook-task-1001', 'origin-branch hb/hornbook-task-1001']);
    assert.ok(!listed.out.keep.some((i) => i.reason.includes(file)));
    const r = hb(f, ['--yes']);
    assert.equal(r.status, 0, r.stderr);
    assert.ok(!branchNames(f.project).has('hb/hornbook-task-1001'));

    // Any other non-string head is still malformed and stops the plan before any removal.
    const bad = runBranchFixture({ backlog: true });
    const badFile = 'receipts/DH-78/20260101T000000000Z-run-bbbbbbbb.json';
    const badPush = pushLedger(bad, { [badFile]: JSON.stringify({ type: 'run', task: 'DH-78', head: 42, verdict: 'pass' }) });
    assert.equal(badPush.status, 0, badPush.stderr);
    const refused = hb(bad, ['--yes']);
    assert.equal(refused.status, 1);
    assert.match(refused.stderr, /has a malformed head/);
    assert.ok(branchNames(bad.project).has('hb/hornbook-task-1001'));
    assert.ok(branchNames(bad.remote).has('hb/hornbook-task-1001'));
  });
});

describe('hb clean without a fetched backlog keeps its conservative behavior', () => {
  test('(p) task branches stay with the no-backlog reason and merged run branches still go', () => {
    const f = runBranchFixture();
    git(f.project, 'branch', 'hb/task/DH-1001', 'main');
    git(f.project, 'push', '-q', 'origin', 'hb/task/DH-1001');
    const out = plan(f);
    const taskKept = out.keep.filter((i) => i.name === 'hb/task/DH-1001');
    assert.deepEqual(taskKept.map((i) => `${i.kind} ${i.reason}`).sort(), ['branch no backlog', 'origin-branch no backlog']);
    assert.deepEqual(pairs(out.remove), ['branch hb/hornbook-task-1001', 'origin-branch hb/hornbook-task-1001']);
    const r = hb(f, ['--yes']);
    assert.equal(r.status, 0, r.stderr);
    assert.ok(branchNames(f.project).has('hb/task/DH-1001'));
    assert.ok(branchNames(f.remote).has('hb/task/DH-1001'));
    assert.ok(!branchNames(f.project).has('hb/hornbook-task-1001'));
    assert.ok(!branchNames(f.remote).has('hb/hornbook-task-1001'));
  });
});
