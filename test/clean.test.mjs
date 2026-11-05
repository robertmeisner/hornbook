// hb clean lists merged run and task branches and finished run worktrees, removes exactly those on --yes,
// and never touches run records.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fixtures, git, refine, snapshot, task } from './backlog-helpers.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { cleanRemove } from '../src/clean.mjs';
import { hashFile, walk } from '../src/util.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const EXE = path.basename(process.execPath);
const key = (p) => { const r = path.resolve(p); return process.platform === 'win32' ? r.toLowerCase() : r; };
const runId = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

// The fake Archon: a copy of node under tools/archon that loads this shim. `workflow runs` prints <fixture>/runs.json;
// `complete <branch>` records its arguments, then removes that branch's worktree and the branch, or refuses when
// <fixture>/complete-refuses exists.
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

// DH-1 DONE, DH-2 and DH-3 open, DH-4 with an empty baseline; hb/task/DH-1 merged into main; origin a bare
// repository under <home>/.dev-harness/remotes/; an active release pinning the fake Archon; run records.
function base() {
  return snapshot('clean base', () => {
    const p = fixtures.at('DONE');
    const { root, project } = p;
    for (const i of [2, 3, 4]) task(project, ['new', `Task ${i}`], { as: 'claude:coord' });
    refine(project, 'DH-2', 'claude:coord');
    refine(project, 'DH-3', 'claude:coord');
    git(project, 'checkout', '-q', 'main');
    git(project, 'fetch', '-q', 'origin');
    git(project, 'merge', '-q', '-s', 'ours', '--no-edit', 'origin/hb/task/DH-1');
    git(project, 'push', '-q', 'origin', 'main');
    const home = path.join(root, 'home');
    const remote = path.join(home, '.dev-harness/remotes/p.git');
    fs.mkdirSync(path.dirname(remote), { recursive: true });
    fs.renameSync(p.remote, remote);
    git(project, 'remote', 'set-url', 'origin', remote);
    fs.mkdirSync(path.join(project, '.harness/releases/test'), { recursive: true });
    fs.writeFileSync(path.join(project, '.harness/active.json'), JSON.stringify({ release: 'test' }));
    fs.writeFileSync(path.join(project, '.harness/releases/test/release.json'), JSON.stringify({ id: 'test', tools: { archon: { version: 'test', bin: { [`${process.platform}-${process.arch}`]: EXE } } } }));
    fs.writeFileSync(path.join(project, '.harness/last-run-x.log'), 'last run\n');
    for (const [dir, file] of [['artifacts/runs/x', 'plan.md'], ['logs', 'x.jsonl'], ['workflow-source', 'harness-task.yaml']]) {
      fs.mkdirSync(path.join(root, 'archon', dir), { recursive: true });
      fs.writeFileSync(path.join(root, 'archon', dir, file), `${dir}\n`);
    }
    fs.writeFileSync(path.join(root, 'runs.json'), JSON.stringify({ runs: [], total: 0, scopeFallback: false }));
    return { root, project, remote, home, runs: [] };
  });
}

// Scope 9a: run and task branches in every state.
const branchesFixture = () => snapshot('clean A', () => {
  const f = base();
  const { project: p, remote } = f;
  git(p, 'branch', 'hb/harness-task-1001', 'main');
  git(p, 'checkout', '-q', '-b', 'hb/harness-groom-1002', 'main');
  fs.writeFileSync(path.join(p, 'groom.txt'), 'extra\n');
  git(p, 'add', 'groom.txt');
  git(p, 'commit', '-qm', 'extra');
  git(p, 'checkout', '-q', 'main');
  git(p, 'branch', 'hb/task/DH-1', 'origin/hb/task/DH-1');
  for (const b of ['hb/task/DH-2', 'hb/keep/x', 'feature/x', 'hb/task/DH-3']) git(p, 'branch', b, 'main');
  git(p, 'push', '-q', 'origin', 'hb/harness-task-1001', 'hb/harness-groom-1002', 'hb/task/DH-1', 'hb/task/DH-2', 'hb/keep/x', 'feature/x');
  git(p, 'push', '-q', 'origin', 'main:refs/heads/hb/harness-task-1003');
  git(remote, 'update-ref', '-d', 'refs/heads/hb/harness-task-1003');
  return f;
});

// Scope 9b: one worktree per run; W0 belongs to no run. checked: runs hb run --check has recorded.
const RUNS = [
  ['W1', 1, 'completed', true], ['W2', 2, 'completed', false], ['W3', 3, 'paused'], ['W4', 4, 'failed'], ['W5', 5, 'running'],
  ['W6', 6, 'completed', true], ['W7', 7, 'completed', true], ['W8', 8, 'completed', true], ['W8', 18, 'failed'], ['W9', 9, 'completed', true],
];
const worktreesFixture = () => snapshot('clean B', () => {
  const f = base();
  const { project: p, root } = f;
  git(f.remote, 'update-ref', '-d', 'refs/heads/hb/task/DH-1');
  for (let n = 0; n <= 9; n++) {
    const wt = path.join(root, 'wt', `W${n}`);
    if (n === 9) git(p, 'worktree', 'add', '-q', '--detach', wt, 'main');
    else git(p, 'worktree', 'add', '-q', '-b', `hb/harness-task-200${n}`, wt, 'main');
  }
  fs.writeFileSync(path.join(root, 'wt/W6/extra.txt'), 'extra\n');
  git(path.join(root, 'wt/W6'), 'add', 'extra.txt');
  git(path.join(root, 'wt/W6'), 'commit', '-qm', 'extra');
  fs.writeFileSync(path.join(root, 'wt/W7/untracked.txt'), 'new\n');
  fs.writeFileSync(path.join(p, '.harness/runs.jsonl'), RUNS.filter((r) => r[3]).map((r) => `${JSON.stringify({ run: runId(r[1]), verdict: 'passed' })}\n`).join(''));
  return { ...f, runs: RUNS };
});

// A copy of a fixture, with the fake Archon installed and runs.json naming the copy's worktrees as Archon does on
// win32: backslashes and a lower-case drive letter.
function copy(fixture) {
  const f = fixture();
  const bin = path.join(f.home, '.dev-harness/tools/archon/test', EXE);
  fs.mkdirSync(path.dirname(bin), { recursive: true });
  fs.copyFileSync(process.execPath, bin);
  const wp = (w) => { const p = path.join(f.root, 'wt', w); return process.platform === 'win32' ? p.replace(/^[A-Z]:/, (d) => d.toLowerCase()) : p; };
  if (f.runs.length) fs.writeFileSync(path.join(f.root, 'runs.json'), JSON.stringify({ runs: f.runs.map(([w, n, status]) => ({ id: runId(n), status, working_path: wp(w) })), total: f.runs.length, scopeFallback: false }));
  return { ...f, wt: (w) => path.join(f.root, 'wt', w) };
}

function testEnv(f, extra = {}) {
  const env = { ...process.env, HB_HOME: f.home, CLEAN_FIXTURE: f.root, NODE_OPTIONS: `--require="${SHIM.replaceAll('\\', '/')}"` };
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
  const files = (dir, skip) => walk(dir, new Set(skip)).map((x) => `${x} ${fs.statSync(path.join(dir, x)).size} ${hashFile(path.join(dir, x))}`);
  const hbDir = path.join(f.project, '.git/hb');
  return {
    heads: git(f.project, 'for-each-ref', 'refs/heads'),
    origin: git(f.remote, 'for-each-ref'),
    worktrees: git(f.project, 'worktree', 'list', '--porcelain'),
    files: files(f.root, ['.git', 'tools']),
    cache: walk(hbDir, new Set()).map((x) => `${x} ${fs.statSync(path.join(hbDir, x)).mtimeMs}`),
  };
}

// Run records: the Archon folders, runs.jsonl and the last-run logs, byte for byte.
const records = (f) => [...walk(path.join(f.root, 'archon')).map((x) => `archon/${x} ${hashFile(path.join(f.root, 'archon', x))}`),
  ...fs.readdirSync(path.join(f.project, '.harness')).filter((x) => x === 'runs.jsonl' || x.startsWith('last-run-')).map((x) => `${x} ${hashFile(path.join(f.project, '.harness', x))}`)];

// One listing per fixture, shared by (a), (b), (c) and (h): the state before and after, and the --json result.
const listings = new Map();
function listing(fixture) {
  if (!listings.has(fixture)) {
    const f = copy(fixture);
    const before = state(f);
    const r = hb(f, ['--json']);
    listings.set(fixture, { f, before, after: state(f), ...r, text: hb(f, []) });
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
      assert.match(i.reason, id ? new RegExp(`^task ${id} is (?!DONE)[A-Z]+$`) : /^has commits not on any kept branch \(\d+ checked\)$/, `${i.kind} ${i.name}`);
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

  test('(c) without --yes nothing changes but the fetch', () => {
    for (const fixture of [branchesFixture, worktreesFixture]) {
      const { f, before, after, text } = listing(fixture);
      assert.equal(text.status, 0, text.stderr);
      assert.match(text.stdout, /^total: remove \d+ worktrees \([\d.]+ MB\), \d+ branches, \d+ origin branches; keep \d+ items$/m);
      assert.match(text.stdout, /^(remove|keep) (worktree|branch|origin-branch) \S+: /);
      assert.deepEqual(after, before);
      assert.deepEqual(state(f), before);
    }
  });

  test('(f) origin branches are removable only on the local remote, in either slash style', () => {
    const f = copy(branchesFixture);
    const elsewhere = path.join(f.root, 'elsewhere.git');
    fs.cpSync(f.remote, elsewhere, { recursive: true });
    git(f.project, 'remote', 'set-url', 'origin', elsewhere);
    let { out } = hb(f, ['--json']);
    assert.deepEqual(out.remove.filter((i) => i.kind === 'origin-branch'), []);
    for (const name of ['hb/harness-task-1001', 'hb/task/DH-1']) {
      assert.equal(out.keep.find((i) => i.kind === 'origin-branch' && i.name === name).reason, 'origin is not the local remote');
    }
    const other = process.platform === 'win32' ? f.remote.replaceAll('\\', '/').replace(/^[a-zA-Z]/, (d) => d.toLowerCase()) : f.remote.replace(/\/([^/]+)$/, '/./$1');
    git(f.project, 'remote', 'set-url', 'origin', other);
    ({ out } = hb(f, ['--json']));
    assert.deepEqual(pairs(out.remove.filter((i) => i.kind === 'origin-branch')), ['origin-branch hb/harness-task-1001', 'origin-branch hb/task/DH-1']);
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
    const f = copy(branchesFixture);
    const heads = git(f.project, 'for-each-ref', 'refs/heads');
    for (const [list, reason] of [[{ runs: [], total: 2, scopeFallback: false }, 'Archon returned 0 of 2 runs'], [{ runs: [], total: 0, scopeFallback: true }, 'Archon could not limit the run list to this project']]) {
      fs.writeFileSync(path.join(f.root, 'runs.json'), JSON.stringify(list));
      const r = hb(f, ['--yes']);
      assert.equal(r.status, 1);
      assert.match(r.stderr, new RegExp(reason));
      assert.equal(git(f.project, 'for-each-ref', 'refs/heads'), heads);
    }
  });
});

describe('hb clean --yes removes exactly what it listed', () => {
  test('(d) removes the listed items, keeps the rest and every run record', () => {
    const a = copy(branchesFixture);
    const b = copy(worktreesFixture);
    const recA = records(a);
    const recB = records(b);
    for (const f of [a, b]) {
      const r = hb(f, ['--yes', '--json']);
      assert.equal(r.status, 0, r.stderr);
      assert.deepEqual(r.out.removed, r.out.remove);
      assert.deepEqual(r.out.failed, []);
      for (const i of r.out.keep) {
        if (i.kind === 'worktree') assert.ok(fs.existsSync(i.path), i.name);
        else assert.ok(exists(i.kind === 'branch' ? f.project : f.remote, `refs/heads/${i.name}`), `${i.kind} ${i.name}`);
      }
    }
    for (const n of ['hb/harness-task-1001', 'hb/task/DH-1']) {
      assert.ok(!exists(a.project, `refs/heads/${n}`), n);
      assert.ok(!exists(a.remote, `refs/heads/${n}`), n);
    }
    assert.deepEqual(calls(a), []);
    assert.deepEqual(calls(b), [['complete', 'hb/harness-task-2001']]);
    assert.ok(!fs.existsSync(b.wt('W1')) && !fs.existsSync(b.wt('W9')));
    assert.ok(!exists(b.project, 'refs/heads/hb/harness-task-2001'));
    assert.ok(fs.existsSync(b.wt('W0')) && exists(b.project, 'refs/heads/hb/harness-task-2000'));
    assert.deepEqual(records(a), recA);
    assert.deepEqual(records(b), recB);
    // The code passes no force flag: the expected-commit lease of the origin delete is the only one.
    const src = fs.readFileSync(path.join(ROOT, 'src/clean.mjs'), 'utf8');
    for (const bad of ["'--force'", "'-f'", "'-D'", "'gc'", "'prune'", 'isolation', 'fs.rm', 'fs.unlink', 'fs.write', 'fs.append', 'fs.rename']) assert.ok(!src.includes(bad), bad);
    assert.equal(src.match(/--force-with-lease/g).length, 1);
  });

  test('(e) an item that moved or changed checkout after the listing is reported failed and kept', () => {
    const f = copy(worktreesFixture);
    const p = f.project;
    for (const b of ['hb/harness-task-1001', 'hb/harness-task-1004', 'hb/harness-task-1005']) git(p, 'branch', b, 'main');
    git(p, 'push', '-q', 'origin', 'hb/harness-task-1001');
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
      git(p, 'worktree', 'add', '-q', path.join(f.root, 'wt/X'), 'hb/harness-task-1004');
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

    // A refusal from Archon is a failed item and makes hb clean exit 1.
    const g = copy(worktreesFixture);
    fs.writeFileSync(path.join(g.root, 'complete-refuses'), '');
    const c = hb(g, ['--yes']);
    assert.equal(c.status, 1, c.stderr);
    assert.match(c.stdout, /^failed worktree .*W1: refused by the fake$/m);
    assert.match(c.stdout, /^removed worktree .*W9$/m);
    assert.ok(fs.existsSync(g.wt('W1')));
    assert.deepEqual(calls(g), [['complete', 'hb/harness-task-2001']]);
  });

  test('(g) --yes refuses to run inside a workflow run', () => {
    const f = copy(branchesFixture);
    const before = { ...state(f), refs: git(f.project, 'for-each-ref') };
    const r = hb(f, ['--yes'], { HB_READONLY: 'x' });
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /hb clean --yes cannot run inside a workflow run/);
    assert.deepEqual({ ...state(f), refs: git(f.project, 'for-each-ref') }, before);
  });
});
