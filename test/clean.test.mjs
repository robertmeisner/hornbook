// hb clean lists merged run and task branches and finished run worktrees, removes exactly those on --yes,
// and never touches run records.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { git, makeProject, task } from './backlog-helpers.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { cleanPlan, cleanRemove, formatClean } from '../src/clean.mjs';
import { hashFile, walk } from '../src/util.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const EXE = path.basename(process.execPath);
const key = (p) => { const r = path.resolve(p); return process.platform === 'win32' ? r.toLowerCase() : r; };
const runId = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
// Creates or moves local branches in one git process: [[name, commit or revision], ...].
const setBranches = (dir, list) => execFileSync('git', ['update-ref', '--stdin'], { cwd: dir, input: list.map(([b, c]) => `update refs/heads/${b} ${c}
`).join(''), windowsHide: true });

// One HB_HOME for every fixture: the fake Archon (a copy of node under tools/archon that loads SHIM) is copied once,
// and each fixture's bare origin lives under its remotes/ folder.
const HOME = path.join(TEST_TMP, 'home');
fs.mkdirSync(path.join(HOME, '.dev-harness/tools/archon/test'), { recursive: true });
fs.copyFileSync(process.execPath, path.join(HOME, '.dev-harness/tools/archon/test', EXE));

// `workflow runs` prints <fixture>/runs.json; `complete <branch>` records its arguments, then removes that branch's
// worktree and the branch, or refuses when <fixture>/complete-refuses exists.
const SHIM = path.join(TEST_TMP, 'archon-shim.cjs');
fs.writeFileSync(SHIM, `if (/[\\\\/]tools[\\\\/]archon[\\\\/]/.test(process.execPath)) {
  const fs = require('fs'), path = require('path'), { execFileSync } = require('child_process');
  const root = process.env.CLEAN_FIXTURE;
  const args = [path.basename(process.argv[1]), ...process.argv.slice(2)];
  if (args[0] === 'workflow') { process.stdout.write(fs.readFileSync(path.join(root, 'runs.json'), 'utf8')); process.exit(0); }
  if (args[0] !== 'complete') process.exit(2);
  fs.appendFileSync(path.join(root, 'calls.jsonl'), JSON.stringify(args) + '\\n');
  if (fs.existsSync(path.join(root, 'complete-refuses'))) { process.stderr.write('refused by the fake\\n'); process.exit(1); }
  const block = execFileSync('git', ['worktree', 'list', '--porcelain'], { encoding: 'utf8', windowsHide: true }).split(/\\n\\n/).find((b) => b.includes('\\nbranch refs/heads/' + args[1]));
  execFileSync('git', ['worktree', 'remove', block.split('\\n')[0].slice(9)], { windowsHide: true });
  execFileSync('git', ['update-ref', '-d', 'refs/heads/' + args[1]], { windowsHide: true });
  process.exit(0);
}
`);

// The project and its bare remote are made once and copied for every fixture.
let made;
// A project whose origin is a bare repository under <HOME>/.dev-harness/remotes/, with an active release pinning the
// fake Archon and run records. With `backlog`, a ledger made by one migrate: DH-1 DONE, DH-2 and DH-3 IDEA, all with
// integration main and an empty baseline. Without it the project has no origin/hb/backlog.
function project({ backlog = false } = {}) {
  made ??= makeProject();
  const root = fs.mkdtempSync(path.join(TEST_TMP, 'clean-'));
  const p = path.join(root, 'p');
  fs.cpSync(made.project, p, { recursive: true });
  const remote = path.join(HOME, '.dev-harness/remotes', `${path.basename(root)}.git`);
  fs.cpSync(made.remote, remote, { recursive: true });
  git(p, 'remote', 'set-url', 'origin', remote);
  if (backlog) {
    task(p, ['init', '--prefix', 'DH'], { as: 'claude:coord' });
    const md = path.join(root, 'backlog.md');
    fs.writeFileSync(md, [1, 2, 3].map((i) => `## DH-${i}: Task ${i}\n\n- **Outcome:** ${i}.\n`).join('\n'));
    task(p, ['migrate', md, '--stage', 'DH-1=DONE', '--stage', 'DH-2=IDEA', '--stage', 'DH-3=IDEA', '--po', 'human:robert', '--coordinator', 'claude:coord'], { as: 'claude:coord' });
  }
  fs.mkdirSync(path.join(p, '.harness/releases/test'), { recursive: true });
  fs.writeFileSync(path.join(p, '.harness/active.json'), JSON.stringify({ release: 'test' }));
  fs.writeFileSync(path.join(p, '.harness/releases/test/release.json'), JSON.stringify({ id: 'test', tools: { archon: { version: 'test', bin: { [`${process.platform}-${process.arch}`]: EXE } } } }));
  fs.writeFileSync(path.join(p, '.harness/last-run-x.log'), 'last run\n');
  for (const [dir, file] of [['artifacts/runs/x', 'plan.md'], ['logs', 'x.jsonl'], ['workflow-source', 'harness-task.yaml']]) {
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
  setBranches(p, [['hb/harness-groom-1002', git(p, 'commit-tree', '-p', 'main', '-m', 'extra', 'main^{tree}')],
    ...['hb/harness-task-1001', 'hb/task/DH-1', 'hb/task/DH-2', 'hb/keep/x', 'feature/x', 'hb/task/DH-3'].map((b) => [b, 'main'])]);
  git(p, 'push', '-q', 'origin', 'hb/harness-task-1001', 'hb/harness-groom-1002', 'hb/task/DH-1', 'hb/task/DH-2', 'hb/keep/x', 'feature/x', 'main:refs/heads/hb/harness-task-1003');
  git(f.remote, 'update-ref', '-d', 'refs/heads/hb/harness-task-1003');
  return f;
}

// Scope 9b: one worktree per run; W0 belongs to no run. checked: runs hb run --check has recorded.
const RUNS = [
  ['W1', 1, 'completed', true], ['W2', 2, 'completed', false], ['W3', 3, 'paused'], ['W4', 4, 'failed'], ['W5', 5, 'running'],
  ['W6', 6, 'completed', true], ['W7', 7, 'completed', true], ['W8', 8, 'completed', true], ['W8', 18, 'failed'], ['W9', 9, 'completed', true],
];
// As Archon writes working paths on win32: backslashes and a lower-case drive letter.
const archonPath = (p) => (process.platform === 'win32' ? p.replace(/^[A-Z]:/, (d) => d.toLowerCase()) : p);
function writeRuns(f, runs) {
  fs.writeFileSync(path.join(f.project, '.harness/runs.jsonl'), runs.filter((r) => r[3]).map((r) => `${JSON.stringify({ run: runId(r[1]), verdict: 'passed' })}\n`).join(''));
  fs.writeFileSync(path.join(f.root, 'runs.json'), JSON.stringify({ runs: runs.map(([w, n, status]) => ({ id: runId(n), status, working_path: archonPath(f.wt(w)) })), total: runs.length, scopeFallback: false }));
}
function worktreesFixture() {
  const f = project();
  const p = f.project;
  for (let n = 0; n <= 9; n++) {
    if (n === 9) git(p, 'worktree', 'add', '-q', '--detach', f.wt('W9'), 'main');
    else git(p, 'worktree', 'add', '-q', '-b', `hb/harness-task-200${n}`, f.wt(`W${n}`), 'main');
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
    git(merged.project, 'branch', 'hb/harness-task-1001', 'main');
    git(merged.project, 'push', '-q', 'origin', 'hb/harness-task-1001');
  }
  return merged;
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
  test('(a) branches: merged run and task branches of DONE tasks; open tasks, unmerged and other names kept', () => {
    const { out } = listing(branchesFixture);
    assert.deepEqual(pairs(out.remove), ['branch hb/harness-task-1001', 'branch hb/task/DH-1', 'origin-branch hb/harness-task-1001', 'origin-branch hb/task/DH-1']);
    assert.deepEqual(pairs(out.keep), ['branch hb/harness-groom-1002', 'branch hb/task/DH-2', 'branch hb/task/DH-3', 'origin-branch hb/harness-groom-1002', 'origin-branch hb/task/DH-2']);
    for (const i of out.keep) {
      const id = i.name.match(/^hb\/task\/(DH-\d)$/)?.[1];
      assert.match(i.reason, id ? new RegExp(`^task ${id} is IDEA$`) : /^has commits not on any kept branch \(\d+ checked\)$/, `${i.kind} ${i.name}`);
    }
    for (const i of out.remove) assert.match(i.reason, /^merged into /);
    assert.deepEqual(out.removed, []);
    assert.deepEqual(out.failed, []);
  });

  test('(b) worktrees: only finished, checked, merged and clean ones; their branches are part of the item', () => {
    const { f, out } = listing(worktreesFixture);
    assert.equal(out.remove.length, 2);
    assert.equal(byPath(out.remove, f, 'W1').branch, 'hb/harness-task-2001');
    assert.equal(byPath(out.remove, f, 'W9').branch, null);
    const reasons = {
      W2: new RegExp(`^hb has not checked run ${runId(2)}; run hb run --check ${runId(2)}$`), W3: /is paused$/,
      W4: new RegExp(`is failed; archon workflow abandon ${runId(4)} finishes it$`), W5: /is running$/,
      W6: /^branch hb\/harness-task-2006: has commits not on any kept branch/, W7: /^has uncommitted changes$/, W8: new RegExp(`^run ${runId(18)} is failed`),
    };
    const worktrees = out.keep.filter((i) => i.kind === 'worktree');
    assert.equal(worktrees.length, 7);
    for (const [w, re] of Object.entries(reasons)) assert.match(byPath(worktrees, f, w).reason, re, w);
    const branches = out.keep.filter((i) => i.kind !== 'worktree');
    assert.deepEqual(pairs(branches), [0, 2, 3, 4, 5, 6, 7, 8].map((n) => `branch hb/harness-task-200${n}`));
    for (const b of branches) {
      const held = b.reason.match(/^checked out by worktree (.+)$/)?.[1];
      assert.ok(held && key(held) === key(f.wt(`W${b.name.slice(-1)}`)), `${b.name}: ${b.reason}`);
    }
    assert.ok(![...out.remove, ...out.keep].some((i) => i.kind === 'branch' && i.name === 'hb/harness-task-2001'));
    assert.ok(!byPath(out.keep, f, 'W0'));
  });

  // A detached run's launch line, a stop line and a paused verdict do not check it; only a passed or blocked verdict does.
  const uncheckedFixture = () => {
    const f = worktreesFixture();
    const line = (o) => `${JSON.stringify(o)}\n`;
    fs.appendFileSync(path.join(f.project, '.harness/runs.jsonl'), line({ launch: 'L1', run: runId(2), workflow: 'harness-task', host: os.hostname(), token: 't', log: 'x', ledger: null, at: '2026-11-06T00:00:00Z' })
      + line({ run: runId(2), workflow: 'harness-task', stopped: 'run limit', at: '2026-11-06T00:01:00Z' })
      + line({ run: runId(2), workflow: 'harness-task', verdict: 'paused' }));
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
    assert.match(text, /^total: remove 2 worktrees \([\d.]+ MB\), 0 branches, 0 origin branches; keep 15 items$/m);
    assert.match(text, /^remove worktree \S+W1: runs \S+ completed; [\d.]+ MB$/m);
    assert.match(text, /^keep branch hb\/harness-task-2000: checked out by worktree \S+W0$/m);
  });

  test('(f) origin branches are removable only on the local remote, in either slash style or as a relative path', () => {
    const f = mergedFixture();
    const origins = (r) => [r.remove, r.keep].map((l) => l.filter((i) => i.kind === 'origin-branch').map((i) => `${i.name}: ${i.reason}`));
    const elsewhere = path.join(f.root, 'elsewhere.git');
    fs.cpSync(f.remote, elsewhere, { recursive: true });
    git(f.project, 'remote', 'set-url', 'origin', elsewhere);
    assert.deepEqual(origins(plan(f)), [[], ['hb/harness-task-1001: origin is not the local remote']]);
    const other = process.platform === 'win32' ? f.remote.replaceAll('\\', '/').replace(/^[a-zA-Z]/, (d) => d.toLowerCase()) : f.remote.replace(/\/([^/]+)$/, '/./$1');
    for (const url of [other, path.relative(f.project, f.remote)]) {
      git(f.project, 'remote', 'set-url', 'origin', url);
      assert.deepEqual(origins(plan(f)), [['hb/harness-task-1001: merged into main'], []], url);
    }
    git(f.project, 'remote', 'set-url', 'origin', f.remote);
    fs.rmSync(elsewhere, { recursive: true });
  });

  test("origin's default branch is kept even when it has a run branch name", () => {
    const f = mergedFixture();
    git(f.project, 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/hb/harness-task-1001');
    const out = plan(f);
    git(f.project, 'symbolic-ref', '--delete', 'refs/remotes/origin/HEAD');
    assert.deepEqual(out.remove, []);
    assert.deepEqual(out.keep.map((i) => `${i.kind} ${i.name}: ${i.reason}`), ["branch hb/harness-task-1001: origin's default branch", "origin-branch hb/harness-task-1001: origin's default branch"]);
  });

  test('(h) --json carries every field', () => {
    const shape = (i) => Object.keys(i).sort().join(',');
    const a = listing(branchesFixture).out;
    assert.deepEqual(Object.keys(a), ['remove', 'keep', 'removed', 'failed']);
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
    for (const [list, reason] of [[{ runs: [], total: 2, scopeFallback: false }, 'Archon returned 0 of 2 runs'], [{ runs: [], total: 0, scopeFallback: true }, 'Archon could not limit the run list to this project']]) {
      fs.writeFileSync(path.join(f.root, 'runs.json'), JSON.stringify(list));
      const r = hb(f, ['--yes']);
      assert.equal(r.status, 1);
      assert.match(r.stderr, new RegExp(reason));
    }
    fs.writeFileSync(path.join(f.root, 'runs.json'), JSON.stringify({ runs: [], total: 0, scopeFallback: false }));
    assert.deepEqual(state(f), before);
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
    assert.deepEqual(calls(b.f), [['complete', 'hb/harness-task-2001']]);
    assert.ok(!branchNames(b.f.project).has('hb/harness-task-2001'));
    assert.ok(fs.existsSync(b.f.wt('W0')) && branchNames(b.f.project).has('hb/harness-task-2000'));
    assert.deepEqual(records(a.f), recA);
    assert.deepEqual(records(b.f), recB);
    // The code passes no force flag: the expected-commit lease of the origin delete is the only one.
    const src = fs.readFileSync(path.join(ROOT, 'src/clean.mjs'), 'utf8');
    for (const bad of ["'--force'", "'-f'", "'-D'", "'gc'", "'prune'", 'isolation', 'fs.rm', 'fs.unlink', 'fs.write', 'fs.append', 'fs.rename']) assert.ok(!src.includes(bad), bad);
    assert.equal(src.match(/--force-with-lease/g).length, 1);
  });

  test('(e) an item that moved or changed checkout after the listing is reported failed and kept', () => {
    const f = mergedFixture();
    const p = f.project;
    setBranches(p, [['hb/harness-task-1004', 'main'], ['hb/harness-task-1005', 'main']]);
    git(p, 'worktree', 'add', '-q', '-b', 'hb/harness-task-2001', f.wt('W1'), 'main');
    git(p, 'worktree', 'add', '-q', '--detach', f.wt('W9'), 'main');
    writeRuns(f, [['W1', 1, 'completed', true], ['W9', 9, 'completed', true]]);
    const commit = (msg) => git(p, 'commit-tree', '-p', 'main', '-m', msg, 'main^{tree}');
    const moved = {};
    const beforeRemove = (planned) => {
      assert.deepEqual(pairs(planned.remove), ['branch hb/harness-task-1001', 'branch hb/harness-task-1004', 'branch hb/harness-task-1005', 'origin-branch hb/harness-task-1001',
        ...['W1', 'W9'].map((w) => `worktree ${byPath(planned.remove, f, w).name}`)].sort());
      moved.local = commit('local');
      git(p, 'update-ref', 'refs/heads/hb/harness-task-1001', moved.local);
      moved.origin = commit('origin');
      git(p, 'push', '-q', 'origin', `${moved.origin}:refs/heads/hb/harness-task-1001`);
      git(f.wt('W1'), 'commit', '-q', '--allow-empty', '-m', 'moved');
      moved.w1 = git(f.wt('W1'), 'rev-parse', 'HEAD');
      // Same commits, new checkouts: a removable branch is now checked out, and W9 now has a branch.
      git(p, 'worktree', 'add', '-q', f.wt('X'), 'hb/harness-task-1004');
      git(f.wt('W9'), 'checkout', '-q', 'hb/harness-task-1005');
    };
    const r = inProcess(f, () => cleanRemove(p, { beforeRemove }));
    assert.deepEqual(r.removed, []);
    assert.deepEqual(pairs(r.failed), pairs(r.remove));
    assert.equal(git(p, 'rev-parse', 'refs/heads/hb/harness-task-1001'), moved.local);
    assert.equal(git(f.remote, 'rev-parse', 'refs/heads/hb/harness-task-1001'), moved.origin);
    assert.equal(git(p, 'rev-parse', 'refs/heads/hb/harness-task-2001'), moved.w1);
    assert.ok(fs.existsSync(f.wt('W1')) && fs.existsSync(f.wt('W9')));
    for (const b of ['1004', '1005']) assert.ok(branchNames(p).has(`hb/harness-task-${b}`), b);
    assert.match(r.failed.find((i) => i.name === 'hb/harness-task-1004').reason, /^checked out by worktree /);
    assert.deepEqual(calls(f), []);

    // A refusal from Archon is a failed item and makes hb clean exit 1; a merged branch is still removed. W9 is now
    // on hb/harness-task-1005 at main's tip, so it is removable through archon complete.
    git(p, 'branch', 'hb/harness-task-1006', 'main');
    fs.writeFileSync(path.join(f.root, 'complete-refuses'), '');
    const c = hb(f, ['--yes']);
    assert.equal(c.status, 1, c.stderr);
    assert.match(c.stdout, /^total: remove 1 worktrees \([\d.]+ MB\), 1 branches, 0 origin branches; keep \d+ items$/m);
    assert.match(c.stdout, /^failed worktree .*W9: refused by the fake$/m);
    assert.match(c.stdout, /^removed branch hb\/harness-task-1006$/m);
    assert.ok(fs.existsSync(f.wt('W9')));
    assert.deepEqual(calls(f), [['complete', 'hb/harness-task-1005']]);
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
