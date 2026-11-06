// hb clean lists merged run and task branches and finished run worktrees, removes exactly those on --yes,
// and never touches run records.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { git, makeProject, task } from './backlog-helpers.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { cleanRemove, formatClean } from '../src/clean.mjs';
import { hashFile, walk } from '../src/util.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const EXE = path.basename(process.execPath);
const key = (p) => { const r = path.resolve(p); return process.platform === 'win32' ? r.toLowerCase() : r; };
const runId = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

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
  const block = execFileSync('git', ['worktree', 'list', '--porcelain'], { encoding: 'utf8' }).split(/\\n\\n/).find((b) => b.includes('\\nbranch refs/heads/' + args[1]));
  execFileSync('git', ['worktree', 'remove', block.split('\\n')[0].slice(9)]);
  execFileSync('git', ['update-ref', '-d', 'refs/heads/' + args[1]]);
  process.exit(0);
}
`);

// A project whose origin is a bare repository under <HOME>/.dev-harness/remotes/, with an active release pinning the
// fake Archon and run records. With `backlog`, a ledger made by one migrate: DH-1 DONE, DH-2 and DH-3 IDEA, all with
// integration main and an empty baseline. Without it the project has no origin/hb/backlog.
function project({ backlog = false } = {}) {
  const { root, remote: made, project: p } = makeProject();
  const remote = path.join(HOME, '.dev-harness/remotes', `${path.basename(root)}.git`);
  fs.mkdirSync(path.dirname(remote), { recursive: true });
  fs.renameSync(made, remote);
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
  git(p, 'branch', 'hb/harness-groom-1002', git(p, 'commit-tree', '-p', 'main', '-m', 'extra', 'main^{tree}'));
  for (const b of ['hb/harness-task-1001', 'hb/task/DH-1', 'hb/task/DH-2', 'hb/keep/x', 'feature/x', 'hb/task/DH-3']) git(p, 'branch', b, 'main');
  git(p, 'push', '-q', 'origin', 'hb/harness-task-1001', 'hb/harness-groom-1002', 'hb/task/DH-1', 'hb/task/DH-2', 'hb/keep/x', 'feature/x', 'main:refs/heads/hb/harness-task-1003');
  git(f.remote, 'update-ref', '-d', 'refs/heads/hb/harness-task-1003');
  return f;
}

// Scope 9b: one worktree per run; W0 belongs to no run. checked: runs hb run --check has recorded.
const RUNS = [
  ['W1', 1, 'completed', true], ['W2', 2, 'completed', false], ['W3', 3, 'paused'], ['W4', 4, 'failed'], ['W5', 5, 'running'],
  ['W6', 6, 'completed', true], ['W7', 7, 'completed', true], ['W8', 8, 'completed', true], ['W8', 18, 'failed'], ['W9', 9, 'completed', true],
];
function worktreesFixture() {
  const f = project();
  const p = f.project;
  for (let n = 0; n <= 9; n++) {
    if (n === 9) git(p, 'worktree', 'add', '-q', '--detach', f.wt('W9'), 'main');
    else git(p, 'worktree', 'add', '-q', '-b', `hb/harness-task-200${n}`, f.wt(`W${n}`), 'main');
  }
  git(f.wt('W6'), 'commit', '-q', '--allow-empty', '-m', 'extra');
  fs.writeFileSync(path.join(f.wt('W7'), 'untracked.txt'), 'new\n');
  fs.writeFileSync(path.join(p, '.harness/runs.jsonl'), RUNS.filter((r) => r[3]).map((r) => `${JSON.stringify({ run: runId(r[1]), verdict: 'passed' })}\n`).join(''));
  // As Archon writes them on win32: backslashes and a lower-case drive letter.
  const wp = (w) => (process.platform === 'win32' ? f.wt(w).replace(/^[A-Z]:/, (d) => d.toLowerCase()) : f.wt(w));
  fs.writeFileSync(path.join(f.root, 'runs.json'), JSON.stringify({ runs: RUNS.map(([w, n, status]) => ({ id: runId(n), status, working_path: wp(w) })), total: RUNS.length, scopeFallback: false }));
  return f;
}

// A merged run branch, locally and on origin, and nothing else.
function mergedFixture() {
  const f = project();
  git(f.project, 'branch', 'hb/harness-task-1001', 'main');
  git(f.project, 'push', '-q', 'origin', 'hb/harness-task-1001');
  return f;
}

// mergedFixture plus worktrees of completed runs that hb has checked: W1 on hb/harness-task-2001 and, with
// `detached`, W9 detached at main's tip.
function finishedRuns(detached) {
  const f = mergedFixture();
  const p = f.project;
  git(p, 'worktree', 'add', '-q', '-b', 'hb/harness-task-2001', f.wt('W1'), 'main');
  if (detached) git(p, 'worktree', 'add', '-q', '--detach', f.wt('W9'), 'main');
  const runs = [[1, 'W1'], ...(detached ? [[9, 'W9']] : [])].map(([n, w]) => ({ id: runId(n), status: 'completed', working_path: f.wt(w) }));
  fs.writeFileSync(path.join(p, '.harness/runs.jsonl'), runs.map((r) => `${JSON.stringify({ run: r.id })}\n`).join(''));
  fs.writeFileSync(path.join(f.root, 'runs.json'), JSON.stringify({ runs, total: runs.length, scopeFallback: false }));
  return f;
}

// (i) and (g) change nothing (each test checks that), so they share one merged fixture.
let unchanged;
const unchangedFixture = () => (unchanged ??= mergedFixture());

function testEnv(f, extra = {}) {
  const env = { ...process.env, HB_HOME: HOME, CLEAN_FIXTURE: f.root, NODE_OPTIONS: `--require="${SHIM.replaceAll('\\', '/')}"` };
  delete env.HB_READONLY;
  delete env.HB_INTEGRATION_BRANCH;
  return { ...env, ...extra };
}

function hb(f, args, extra) {
  const r = spawnSync(process.execPath, [path.join(ROOT, 'bin/hb.mjs'), 'clean', ...args, '--project', f.project], { encoding: 'utf8', env: testEnv(f, extra) });
  let out = null;
  try { out = JSON.parse(r.stdout); } catch { /* not JSON */ }
  return { ...r, out };
}

const pairs = (items) => items.map((i) => `${i.kind} ${i.name}`).sort();
const byPath = (items, f, w) => items.find((i) => i.kind === 'worktree' && key(i.path) === key(f.wt(w)));
const exists = (dir, ref) => git(dir, 'for-each-ref', '--format=%(objectname)', ref) !== '';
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
// before and after, and the --json result.
const listings = new Map();
function listing(fixture) {
  if (!listings.has(fixture)) {
    const f = fixture();
    const before = state(f);
    const r = hb(f, ['--json']);
    listings.set(fixture, { f, before, after: state(f), ...r });
  }
  return listings.get(fixture);
}

describe('hb clean lists what is safe to remove', () => {
  test('(a) branches: merged run and task branches of DONE tasks; open tasks, unmerged and other names kept', () => {
    const { status, out, stderr } = listing(branchesFixture);
    assert.equal(status, 0, stderr);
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
    const { f, status, out, stderr } = listing(worktreesFixture);
    assert.equal(status, 0, stderr);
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

  test('(c) without --yes nothing changes but the fetch; the listing prints one line per item and a total', () => {
    for (const fixture of [branchesFixture, worktreesFixture]) {
      const { before, after } = listing(fixture);
      assert.deepEqual(after, before);
    }
    const { f, out } = listing(worktreesFixture);
    const before = state(f);
    const r = hb(f, []);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout.trim(), formatClean(out));
    assert.match(r.stdout, /^total: remove 2 worktrees \([\d.]+ MB\), 0 branches, 0 origin branches; keep 15 items$/m);
    assert.match(r.stdout, /^remove worktree \S+W1: runs \S+ completed; [\d.]+ MB$/m);
    assert.deepEqual(state(f), before);
  });

  test('(f) origin branches are removable only on the local remote, in either slash style or as a relative path', () => {
    const f = mergedFixture();
    const origins = (r) => [r.out.remove, r.out.keep].map((l) => l.filter((i) => i.kind === 'origin-branch').map((i) => `${i.name}: ${i.reason}`));
    const elsewhere = path.join(f.root, 'elsewhere.git');
    fs.cpSync(f.remote, elsewhere, { recursive: true });
    git(f.project, 'remote', 'set-url', 'origin', elsewhere);
    assert.deepEqual(origins(hb(f, ['--json'])), [[], ['hb/harness-task-1001: origin is not the local remote']]);
    const other = process.platform === 'win32' ? f.remote.replaceAll('\\', '/').replace(/^[a-zA-Z]/, (d) => d.toLowerCase()) : f.remote.replace(/\/([^/]+)$/, '/./$1');
    for (const url of [other, path.relative(f.project, f.remote)]) {
      git(f.project, 'remote', 'set-url', 'origin', url);
      assert.deepEqual(origins(hb(f, ['--json'])), [['hb/harness-task-1001: merged into main'], []], url);
    }
  });

  test("origin's default branch is kept even when it has a run branch name", () => {
    const f = mergedFixture();
    git(f.project, 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/hb/harness-task-1001');
    const { out, stderr } = hb(f, ['--json']);
    assert.deepEqual(out.remove, [], stderr);
    assert.deepEqual(out.keep.map((i) => `${i.kind} ${i.name}: ${i.reason}`), ["branch hb/harness-task-1001: origin's default branch", "origin-branch hb/harness-task-1001: origin's default branch"]);
  });

  test('(h) --json carries every field', () => {
    const shape = (i) => Object.keys(i).sort().join(',');
    const b = listing(worktreesFixture).out;
    assert.deepEqual(Object.keys(b), ['remove', 'keep', 'removed', 'failed']);
    for (const i of [...b.remove, ...b.keep]) {
      if (i.kind === 'worktree') {
        assert.equal(shape(i), 'branch,bytes,kind,name,path,reason,sha');
        assert.equal(i.name, i.path);
        assert.match(i.sha, /^[0-9a-f]{40}$/);
        assert.ok(b.remove.includes(i) ? i.bytes > 0 : i.bytes === null, i.name);
      } else assert.equal(shape(i), 'kind,name,reason,sha');
    }
    const a = listing(branchesFixture).out;
    for (const i of [...a.remove, ...a.keep]) assert.equal(shape(i), 'kind,name,reason,sha');
    assert.deepEqual([...new Set(a.remove.map((i) => i.kind))], ['branch', 'origin-branch']);
  });

  test('(i) an incomplete or unscoped Archon run list stops hb clean', () => {
    const f = unchangedFixture();
    const before = state(f);
    for (const [list, reason] of [[{ runs: [], total: 2, scopeFallback: false }, 'Archon returned 0 of 2 runs'], [{ runs: [], total: 0, scopeFallback: true }, 'Archon could not limit the run list to this project']]) {
      fs.writeFileSync(path.join(f.root, 'runs.json'), JSON.stringify(list));
      const r = hb(f, ['--yes']);
      assert.equal(r.status, 1);
      assert.match(r.stderr, new RegExp(reason));
      assert.deepEqual({ ...state(f), files: null }, { ...before, files: null });
    }
    fs.writeFileSync(path.join(f.root, 'runs.json'), JSON.stringify({ runs: [], total: 0, scopeFallback: false }));
  });
});

describe('hb clean --yes removes exactly what it listed', () => {
  test('(d) removes the listed items, keeps the rest and every run record', () => {
    const a = listing(branchesFixture);
    const b = listing(worktreesFixture);
    for (const { f, out: listed } of [a, b]) {
      const rec = records(f);
      const r = hb(f, ['--yes', '--json']);
      assert.equal(r.status, 0, r.stderr);
      assert.deepEqual(pairs(r.out.remove), pairs(listed.remove));
      assert.deepEqual(r.out.removed, r.out.remove);
      assert.deepEqual(r.out.failed, []);
      for (const i of r.out.keep) {
        if (i.kind === 'worktree') assert.ok(fs.existsSync(i.path), i.name);
        else assert.ok(exists(i.kind === 'branch' ? f.project : f.remote, `refs/heads/${i.name}`), `${i.kind} ${i.name}`);
      }
      assert.deepEqual(records(f), rec);
    }
    for (const n of ['hb/harness-task-1001', 'hb/task/DH-1']) {
      assert.ok(!exists(a.f.project, `refs/heads/${n}`), n);
      assert.ok(!exists(a.f.remote, `refs/heads/${n}`), n);
    }
    assert.deepEqual(calls(a.f), []);
    assert.deepEqual(calls(b.f), [['complete', 'hb/harness-task-2001']]);
    assert.ok(!fs.existsSync(b.f.wt('W1')) && !fs.existsSync(b.f.wt('W9')));
    assert.ok(!exists(b.f.project, 'refs/heads/hb/harness-task-2001'));
    assert.ok(fs.existsSync(b.f.wt('W0')) && exists(b.f.project, 'refs/heads/hb/harness-task-2000'));
    // The code passes no force flag: the expected-commit lease of the origin delete is the only one.
    const src = fs.readFileSync(path.join(ROOT, 'src/clean.mjs'), 'utf8');
    for (const bad of ["'--force'", "'-f'", "'-D'", "'gc'", "'prune'", 'isolation', 'fs.rm', 'fs.unlink', 'fs.write', 'fs.append', 'fs.rename']) assert.ok(!src.includes(bad), bad);
    assert.equal(src.match(/--force-with-lease/g).length, 1);
  });

  test('(e) an item that moved or changed checkout after the listing is reported failed and kept', () => {
    const f = finishedRuns(true);
    const p = f.project;
    for (const b of ['hb/harness-task-1004', 'hb/harness-task-1005']) git(p, 'branch', b, 'main');
    const commit = (msg) => git(p, 'commit-tree', '-p', 'main', '-m', msg, 'main^{tree}');
    const moved = {};
    const beforeRemove = (plan) => {
      assert.deepEqual(pairs(plan.remove), ['branch hb/harness-task-1001', 'branch hb/harness-task-1004', 'branch hb/harness-task-1005', 'origin-branch hb/harness-task-1001',
        ...['W1', 'W9'].map((w) => `worktree ${byPath(plan.remove, f, w).name}`)].sort());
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
    const saved = { ...process.env };
    Object.assign(process.env, testEnv(f));
    delete process.env.HB_READONLY;
    let r;
    try { r = cleanRemove(p, { beforeRemove }); } finally {
      for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
      Object.assign(process.env, saved);
    }
    assert.deepEqual(r.removed, []);
    assert.deepEqual(pairs(r.failed), pairs(r.remove));
    assert.equal(git(p, 'rev-parse', 'refs/heads/hb/harness-task-1001'), moved.local);
    assert.equal(git(f.remote, 'rev-parse', 'refs/heads/hb/harness-task-1001'), moved.origin);
    assert.equal(git(p, 'rev-parse', 'refs/heads/hb/harness-task-2001'), moved.w1);
    assert.ok(fs.existsSync(f.wt('W1')) && fs.existsSync(f.wt('W9')));
    for (const b of ['1004', '1005']) assert.ok(exists(p, `refs/heads/hb/harness-task-${b}`), b);
    assert.match(r.failed.find((i) => i.name === 'hb/harness-task-1004').reason, /^checked out by worktree /);
    assert.deepEqual(calls(f), []);

    // A refusal from Archon is a failed item and makes hb clean exit 1; the merged branch is still removed.
    const g = finishedRuns(false);
    fs.writeFileSync(path.join(g.root, 'complete-refuses'), '');
    const c = hb(g, ['--yes']);
    assert.equal(c.status, 1, c.stderr);
    assert.match(c.stdout, /^total: remove 1 worktrees/m);
    assert.match(c.stdout, /^failed worktree .*W1: refused by the fake$/m);
    assert.match(c.stdout, /^removed branch hb\/harness-task-1001$/m);
    assert.ok(fs.existsSync(g.wt('W1')));
    assert.deepEqual(calls(g), [['complete', 'hb/harness-task-2001']]);
  });

  test('(g) --yes refuses to run inside a workflow run', () => {
    const f = unchangedFixture();
    const before = { ...state(f), refs: git(f.project, 'for-each-ref') };
    const r = hb(f, ['--yes'], { HB_READONLY: 'x' });
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /hb clean --yes cannot run inside a workflow run/);
    assert.deepEqual({ ...state(f), refs: git(f.project, 'for-each-ref') }, before);
  });
});
