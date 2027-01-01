// DH-887: hb uninstall --all also lists and removes the project's run worktrees, its local hb/ branches and its Archon
// workspace folder (all before DH-886's origin steps), refuses while a run holds the project, drops the project's entry in
// hb's list of projects last, and names what stays. One --all --yes run over the fixture also checks the results of DH-885
// and DH-886 (no .harness/ folder, no hb/ branch on the remote, no remote folder). The stand-in Archon is a copy of node
// whose --require shim answers `workflow runs` and `project list` from files of the fixture.
import { esc } from './clean-paths.mjs';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { runsHolding } from '../src/activation.mjs';
import { projectsFile } from '../src/changes.mjs';
import { initProject, localRemotePath } from '../src/edit.mjs';
import { statePath } from '../src/names.mjs';
import { parseWorktrees } from '../src/clean.mjs';
import { notesFile, sendNote } from '../src/project-notes.mjs';
import { apply, isRunWorktree, plan } from '../src/uninstall-all.mjs';
import { hashFile, storeDir, walk, writeFile, writeJson } from '../src/util.mjs';
import { task } from './backlog-helpers.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { placeStandIn } from './stand-in-binary.mjs';

test('local uninstall recognizes Windows run paths and preserves literal POSIX backslashes', () => {
  const gitPath = 'C:/workspaces/o/r/worktrees/run [1]+';
  const native = path.win32.normalize(gitPath);
  const paths = (names, platform) => parseWorktrees(names.map(name => `worktree ${name}\ndetached\n`).join('\n'), platform).map(w => w.path);
  for (const spelling of [gitPath, native]) {
    const listed = paths([spelling, 'C:/unrelated/worktrees/run'], 'win32');
    assert.deepEqual(listed, [native, 'C:\\unrelated\\worktrees\\run']);
    assert.deepEqual(listed.filter(dir => isRunWorktree(dir, 'win32')), [native]);
  }
  const posix = ['/workspaces/o/r/worktrees/run', '/workspaces/o/r/worktrees\\run'];
  assert.deepEqual(paths(posix, 'linux'), posix);
  assert.deepEqual(posix.filter(dir => isRunWorktree(dir, 'linux')), [posix[0]]);
});

// A run of the workflow-run suite has it set; only the refusal case sets it, on purpose.
delete process.env.HB_READONLY;

const HB = path.resolve(import.meta.dirname, '../bin/hb.mjs');
const EXE = path.basename(process.execPath);
const git = (cwd, ...a) => execFileSync('git', a, { cwd, encoding: 'utf8', stdio: 'pipe', windowsHide: true }).trim();
const clean = (s) => s.replace(/\r/g, '');
const RUN = '00000000-0000-4000-8000-000000000001';
const PAUSED = '00000000-0000-4000-8000-000000000002';

// `workflow runs` prints <fixture>/runs.json and `project list` prints <fixture>/projects.json, each exiting 1 when its file
// is missing; the shim does nothing outside a binary under tools/archon/, so git and node itself run as usual.
const SHIM = path.join(TEST_TMP, 'archon-shim.cjs');
fs.writeFileSync(SHIM, `if (/[\\\\/]tools[\\\\/]archon[\\\\/]/.test(process.execPath)) {
  const fs = require('fs'), path = require('path');
  const [a, b] = [path.basename(process.argv[1]), process.argv[2]];
  const file = a === 'project' ? 'projects.json' : a === 'workflow' && b === 'runs' ? 'runs.json' : null;
  const from = file && path.join(process.env.FIXTURE, file);
  if (!from || !fs.existsSync(from)) { process.stderr.write('the stand-in has no answer\\n'); process.exit(1); }
  process.stdout.write(fs.readFileSync(from, 'utf8'));
  process.exit(0);
}
`);
const archonBin = (version) => path.join(storeDir(), 'tools/archon', version, EXE);
const ARCHON_BIN = archonBin('test');
for (const version of ['test', '0.20.2']) placeStandIn(archonBin(version));

const ARCHON_HOME = process.env.ARCHON_HOME;
let n = 0;
const folder = (name) => {
  const d = path.join(TEST_TMP, `${name}${++n}`);
  fs.mkdirSync(d, { recursive: true });
  return d;
};
const identify = (p) => { git(p, 'config', 'user.name', 'tester'); git(p, 'config', 'user.email', 'tester@example.com'); };
const repo = (p) => { fs.mkdirSync(p, { recursive: true }); git(p, 'init', '-q', '-b', 'main'); identify(p); writeFile(path.join(p, 'app.txt'), 'v1\n'); git(p, 'add', '-A'); git(p, 'commit', '-qm', 'app'); };
const link = (target, at) => { fs.mkdirSync(path.dirname(at), { recursive: true }); fs.symlinkSync(target, at, 'junction'); };

// A link is hashed by what it points at, not followed (the workspace's `source` is one).
const snap = (dir, skip = new Set()) => Object.fromEntries(walk(dir, skip).map((f) => {
  const p = path.join(dir, f);
  return [f, fs.lstatSync(p).isSymbolicLink() ? `-> ${fs.readlinkSync(p)}` : hashFile(p)];
}));
const refs = (p) => git(p, 'for-each-ref', '--format=%(refname) %(objectname)');
const trees = (p) => git(p, 'worktree', 'list', '--porcelain');
const heads = (bare) => git(bare, 'for-each-ref', '--format=%(refname:short)', 'refs/heads').split('\n').filter(Boolean).sort();
const branches = (p) => git(p, 'for-each-ref', '--format=%(refname:short)', 'refs/heads').split('\n').filter(Boolean).sort();

// The project: one commit, a ledger naming one owned file and two records, the local remote hb init --local-remote makes
// (at localRemotePath(project), the one folder DH-886 deletes from, not another folder under remotes/) holding hb/ branches,
// the backlog/ worktree on local hb/backlog, and an active release pinning the stand-in Archon. Its Archon workspace
// <ARCHON_HOME>/workspaces/acme/<name> links to it and holds three run worktrees (W1 with a commit of its own, W2, W3
// detached), W3's folder nested one level deeper as Archon's hb/<run> branches are, and two local hb/ branches without one.
// A second workspace links to another repository, which has a worktree of its own there.
function fixture() {
  const root = folder('f');
  const p = path.join(root, 'proj');
  repo(p);
  writeFile(path.join(p, '.claude/skills/hb-x/SKILL.md'), 'skill\n');
  writeJson(statePath(p, 'ledger.json'), { files: { '.claude/skills/hb-x/SKILL.md': hashFile(path.join(p, '.claude/skills/hb-x/SKILL.md')) }, preexisting: {}, reused: {} });
  writeFile(statePath(p, 'runs.jsonl'), '{"run":"a"}\n');
  writeFile(statePath(p, 'last-run-x.log'), 'the last run\n');
  const bare = initProject(p, { localRemote: true, probe: () => ({}) }).remote;
  assert.equal(bare, localRemotePath(p));
  task(p, ['init', '--prefix', 'DH'], { as: 'claude:coord' });
  git(p, 'branch', 'feature/x', 'main');
  git(p, 'branch', 'hb/task/DH-1', 'main');
  git(p, 'push', '-q', 'origin', 'hb/task/DH-1', 'feature/x');

  writeJson(statePath(p, 'active.json'), { release: 'test' });
  writeJson(statePath(p, 'releases/test/release.json'), { id: 'test', tools: { archon: { version: 'test', bin: { [`${process.platform}-${process.arch}`]: EXE } } } });
  writeFile(path.join(root, 'runs.json'), JSON.stringify({ runs: [], total: 0, scopeFallback: false }));
  writeFile(path.join(root, 'projects.json'), JSON.stringify({ projects: [{ id: 'proj-id-1', name: 'proj', default_cwd: p }, { id: 'proj-id-2', name: 'other', default_cwd: path.join(root, 'other') }] }));

  const ws = path.join(ARCHON_HOME, 'workspaces', 'acme', `proj${n}`);
  link(p, path.join(ws, 'source'));
  for (const d of ['artifacts/runs/x/plan.md', 'logs/x.jsonl', 'state/x.json', 'workflow-source/hornbook-task.yaml']) writeFile(path.join(ws, d), `${d}\n`);
  const wt = { W1: path.join(ws, 'worktrees/proj-w1'), W2: path.join(ws, 'worktrees/proj [2]+'), W3: path.join(ws, 'worktrees/hb/proj-w3') };
  git(p, 'worktree', 'add', '-q', '-b', 'hb/hornbook-task-1001', wt.W1, 'main');
  git(wt.W1, 'commit', '-q', '--allow-empty', '-m', 'own commit');
  git(p, 'worktree', 'add', '-q', '-b', 'hb/hornbook-task-1002', wt.W2, 'main');
  git(p, 'worktree', 'add', '-q', '--detach', wt.W3, 'main');
  // W1's branch is not pushed, so its own commit is one no other branch holds.
  git(p, 'push', '-q', 'origin', 'hb/hornbook-task-1002');

  const other = path.join(root, 'other');
  repo(other);
  const ows = path.join(ARCHON_HOME, 'workspaces', 'acme', `other${n}`);
  link(other, path.join(ows, 'source'));
  writeFile(path.join(ows, 'logs/y.jsonl'), 'y\n');
  git(other, 'worktree', 'add', '-q', '-b', 'hb/other-1', path.join(ows, 'worktrees/other-w1'), 'main');
  writeFile(projectsFile(), JSON.stringify({ projects: [
    { identity: 'file:///an/old/origin.git', path: p, release: 'test' },
    { identity: 'https://example.com/other.git', path: other, release: 'test' }] }));
  return { root, p, bare, ws, ows, wt, other };
}

const env = (f, extra = {}) => {
  const e = { ...process.env, FIXTURE: f.root, NODE_OPTIONS: `--require="${SHIM.replaceAll('\\', '/')}"` };
  delete e.HB_READONLY;
  return { ...e, ...extra };
};
const hb = (f, extra) => spawnSync(process.execPath, [HB, 'uninstall', '--all', ...(extra?.yes ? ['--yes'] : []), '--project', f.p], { encoding: 'utf8', env: env(f, extra?.env), windowsHide: true });
const runs = (f, list) => writeFile(path.join(f.root, 'runs.json'), JSON.stringify({ runs: list, total: list.length, scopeFallback: false }));
// What the command could change: the project folder (not .git, read through git instead), its branches and worktree list, the remote, the Archon home.
const state = (f) => [snap(f.p, new Set(['.git'])), refs(f.p), trees(f.p), refs(f.bare), snap(ARCHON_HOME), fs.existsSync(f.p)];

// Git cannot have both hb and hb/... refs, so this project is separate from the main fixture.
function exactHbFixture() {
  const root = folder('exact-hb');
  const p = path.join(root, 'proj');
  repo(p);
  git(p, 'branch', 'hb', 'main');
  const sha = git(p, 'rev-parse', 'refs/heads/hb');
  writeJson(statePath(p, 'active.json'), { release: 'test' });
  writeJson(statePath(p, 'releases/test/release.json'), { id: 'test', tools: { archon: { version: 'test', bin: { [`${process.platform}-${process.arch}`]: EXE } } } });
  writeJson(path.join(root, 'runs.json'), { runs: [], total: 0, scopeFallback: false });
  writeJson(path.join(root, 'projects.json'), { projects: [] });
  return { root, p, sha };
}

test('plan succeeds without listing an exact hb branch as a local hb/ branch', () => {
  const f = exactHbFixture();
  const r = hb(f);
  assert.equal(r.status, 0, r.stderr);
  assert.match(clean(r.stdout), /^local hb\/ branches: none$/m);
  assert.equal(git(f.p, 'rev-parse', 'refs/heads/hb'), f.sha);
});

test('--all --yes succeeds and leaves an exact hb branch at its original commit', () => {
  const f = exactHbFixture();
  const r = hb(f, { yes: true });
  assert.equal(r.status, 0, r.stderr + r.stdout);
  assert.doesNotMatch(clean(r.stdout), /^deleted local branch hb$/m);
  assert.equal(git(f.p, 'rev-parse', 'refs/heads/hb'), f.sha);
});

test('--all --yes never deletes the outside target of a symbolic hb/ branch', () => {
  const root = folder('symbolic-hb');
  const p = path.join(root, 'proj');
  repo(p);
  git(p, 'branch', 'feature', 'main');
  const sha = git(p, 'rev-parse', 'refs/heads/feature');
  git(p, 'symbolic-ref', 'refs/heads/hb/alias', 'refs/heads/feature');
  const f = { root, p };
  const preview = hb(f);
  assert.equal(preview.status, 0, preview.stderr);
  assert.match(clean(preview.stdout), /^  hb\/alias [0-9a-f]{8}, .*; kept: symbolic ref; not removed$/m);
  const result = hb(f, { yes: true });
  assert.equal(result.status, 0, result.stderr + result.stdout);
  assert.equal(git(p, 'rev-parse', '--verify', 'refs/heads/feature'), sha, 'the outside branch stays at its original commit');
  assert.match(clean(result.stdout), /^kept branch hb\/alias: symbolic ref; not removed$/m);
  assert.equal(git(p, 'symbolic-ref', 'refs/heads/hb/alias'), 'refs/heads/feature');

  git(p, 'branch', 'hb/old', 'main');
  const first = plan(p);
  git(p, 'commit', '-q', '--allow-empty', '-m', 'new commit');
  const moved = git(p, 'rev-parse', 'HEAD');
  git(p, 'update-ref', 'refs/heads/hb/old', moved);
  git(p, 'update-ref', 'refs/heads/feature', moved);
  const lines = [];
  assert.equal(apply(p, first, { print: (line) => lines.push(line) }).failed, null);
  assert.equal(git(p, 'rev-parse', '--verify', 'refs/heads/hb/old'), moved);
  assert.equal(git(p, 'rev-parse', '--verify', 'refs/heads/feature'), moved);
  assert.equal(git(p, 'symbolic-ref', 'refs/heads/hb/alias'), 'refs/heads/feature');
  assert.match(lines.join('\n'), /^kept branch hb\/old:/m);
  assert.match(lines.join('\n'), /^kept branch hb\/alias:/m);
});

test('a surviving worktree on a symbolic hb/ ref keeps its HEAD and target', () => {
  const root = folder('checked-out-symbolic-hb');
  const p = path.join(root, 'proj');
  const wt = path.join(root, 'worktree');
  repo(p);
  git(p, 'branch', 'feature', 'main');
  const sha = git(p, 'rev-parse', 'refs/heads/feature');
  git(p, 'symbolic-ref', 'refs/heads/hb/alias', 'refs/heads/feature');
  git(p, 'worktree', 'add', '-q', '--detach', wt, 'feature');
  git(wt, 'symbolic-ref', 'HEAD', 'refs/heads/hb/alias');
  assert.equal(git(wt, 'symbolic-ref', '--no-recurse', 'HEAD'), 'refs/heads/hb/alias');
  const f = { root, p };
  const preview = hb(f);
  assert.equal(preview.status, 0, preview.stderr);
  assert.match(clean(preview.stdout), /^  hb\/alias [0-9a-f]{8}, .*; kept: symbolic ref; not removed$/m);
  const result = hb(f, { yes: true });
  assert.equal(result.status, 0, result.stderr + result.stdout);
  assert.match(clean(result.stdout), /^kept branch hb\/alias: symbolic ref; not removed$/m);
  assert.equal(git(wt, 'rev-parse', '--verify', 'HEAD'), sha);
  assert.equal(git(p, 'symbolic-ref', 'refs/heads/hb/alias'), 'refs/heads/feature');
  assert.equal(git(p, 'rev-parse', '--verify', 'refs/heads/feature'), sha);
});

test('a direct branch changed to a symbolic ref after planning is kept', () => {
  const root = folder('changed-symbolic-hb');
  const p = path.join(root, 'proj');
  repo(p);
  git(p, 'branch', 'feature', 'main');
  git(p, 'branch', 'hb/alias', 'main');
  const first = plan(p);
  const sha = git(p, 'rev-parse', 'refs/heads/feature');
  git(p, 'symbolic-ref', 'refs/heads/hb/alias', 'refs/heads/feature');
  const lines = [];
  assert.equal(apply(p, first, { print: (line) => lines.push(line) }).failed, null);
  assert.match(lines.join('\n'), /^kept branch hb\/alias: symbolic ref; not removed$/m);
  assert.equal(git(p, 'symbolic-ref', 'refs/heads/hb/alias'), 'refs/heads/feature');
  assert.equal(git(p, 'rev-parse', '--verify', 'refs/heads/feature'), sha);
});

test('--all --yes deletes direct hb/ branches with Git tracing enabled', () => {
  const root = folder('traced-hb');
  const p = path.join(root, 'proj');
  repo(p);
  git(p, 'branch', 'hb/direct', 'main');
  git(p, 'branch', 'feature', 'main');
  git(p, 'symbolic-ref', 'refs/heads/hb/alias', 'refs/heads/feature');
  const sha = git(p, 'rev-parse', 'refs/heads/feature');
  writeJson(statePath(p, 'active.json'), { release: 'test' });
  writeJson(statePath(p, 'releases/test/release.json'), { id: 'test', tools: { archon: { version: 'test', bin: { [`${process.platform}-${process.arch}`]: EXE } } } });
  writeJson(path.join(root, 'runs.json'), { runs: [], total: 0, scopeFallback: false });
  writeJson(path.join(root, 'projects.json'), { projects: [] });
  const result = hb({ root, p }, { yes: true, env: { GIT_TRACE: '1', GIT_TRACE_SETUP: '1', GIT_TRACE2: '1' } });
  assert.equal(result.status, 0, result.stderr + result.stdout);
  assert.match(clean(result.stdout), /^deleted local branch hb\/direct$/m);
  assert.match(clean(result.stdout), /^kept branch hb\/alias: symbolic ref; not removed$/m);
  assert.deepEqual(branches(p), ['feature', 'hb/alias', 'main']);
  assert.equal(git(p, 'symbolic-ref', 'refs/heads/hb/alias'), 'refs/heads/feature');
  assert.equal(git(p, 'rev-parse', 'refs/heads/feature'), sha);
});

for (const mode of ['before-lock', 'while-locked', 'read-error']) test(`symbolic-ref ${mode} cannot break branch deletion safety`, () => {
  const root = folder('racing-symbolic-hb');
  const p = path.join(root, 'proj');
  repo(p);
  git(p, 'branch', 'feature', 'main');
  git(p, 'branch', 'hb/alias', 'main');
  const sha = git(p, 'rev-parse', 'refs/heads/feature');
  const name = process.platform === 'win32' ? 'git.exe' : 'git';
  const realGit = process.env.PATH.split(path.delimiter).map((d) => path.join(d, name)).find((f) => fs.existsSync(f));
  assert.ok(realGit, 'git is on PATH');
  const bin = path.join(root, 'bin');
  fs.mkdirSync(bin);
  placeStandIn(path.join(bin, name));
  const shim = path.join(root, 'git-shim.cjs');
  writeFile(shim, `const path = require('node:path'), fs = require('node:fs'), cp = require('node:child_process');
if (path.basename(process.execPath).toLowerCase() === ${JSON.stringify(name)}) {
  const args = [path.basename(process.argv[1]), ...process.argv.slice(2)], real = process.env.REAL_GIT;
  if (!fs.existsSync(process.env.RACE_MARKER) && (process.env.RACE_MODE === 'before-lock' ? args[0] === 'update-ref' : args[0] === 'symbolic-ref' && args[1] === '-q')) {
    if (process.env.RACE_MODE === 'read-error') {
      fs.writeFileSync(process.env.RACE_MARKER, 'read-error');
      process.stderr.write('fatal: cannot read ref\\n');
      process.exit(1);
    }
    const race = cp.spawnSync(real, ['symbolic-ref', 'refs/heads/hb/alias', 'refs/heads/feature'], { encoding: 'utf8', windowsHide: true });
    fs.writeFileSync(process.env.RACE_MARKER, String(race.status));
  }
  const child = cp.spawnSync(real, args, { stdio: 'inherit', windowsHide: true });
  process.exit(child.status ?? 1);
}
`);
  const marker = path.join(root, 'raced');
  const result = hb({ root, p }, { yes: true, env: {
    PATH: `${bin}${path.delimiter}${process.env.PATH}`, REAL_GIT: realGit, RACE_MARKER: marker, RACE_MODE: mode, GIT_TRACE: '1',
    NODE_OPTIONS: `--require="${SHIM.replaceAll('\\', '/')}" --require="${shim.replaceAll('\\', '/')}"`,
  } });
  assert.equal(result.status, 0, result.stderr + result.stdout);
  assert.equal(fs.existsSync(marker), true, 'the concurrent rewrite was attempted');
  if (mode === 'before-lock') {
    assert.equal(fs.readFileSync(marker, 'utf8'), '0');
    assert.match(clean(result.stdout), /^kept branch hb\/alias: symbolic ref; not removed$/m);
    assert.equal(git(p, 'symbolic-ref', 'refs/heads/hb/alias'), 'refs/heads/feature');
  } else if (mode === 'while-locked') {
    assert.notEqual(fs.readFileSync(marker, 'utf8'), '0', 'Git refuses the rewrite while the deletion holds the ref lock');
    assert.match(clean(result.stdout), /^deleted local branch hb\/alias$/m);
  } else {
    assert.equal(fs.readFileSync(marker, 'utf8'), 'read-error');
    assert.match(clean(result.stdout), /^kept branch hb\/alias: cannot read ref: fatal: cannot read ref$/m);
    assert.equal(git(p, 'rev-parse', 'refs/heads/hb/alias'), sha);
  }
  assert.equal(git(p, 'rev-parse', 'refs/heads/feature'), sha);
});

test('an alias to origin tracking does not make an otherwise unheld remote tip safe to delete', () => {
  const root = folder('origin-symbolic-hb');
  const p = path.join(root, 'proj');
  repo(p);
  const bare = initProject(p, { localRemote: true, probe: () => ({}) }).remote;
  git(p, 'checkout', '-qb', 'feature');
  git(p, 'commit', '-q', '--allow-empty', '-m', 'remote-only commit');
  const sha = git(p, 'rev-parse', 'HEAD');
  git(p, 'push', '-q', 'origin', 'feature');
  git(p, 'checkout', '-q', 'main');
  git(p, 'branch', '-D', 'feature');
  git(p, 'symbolic-ref', 'refs/heads/hb/alias', 'refs/remotes/origin/feature');
  const first = plan(p);
  assert.match(first.stay, /feature outside hb\//);
  assert.equal(first.localBranches.find((b) => b.name === 'hb/alias').keep, 'symbolic ref; not removed');
  const lines = [];
  assert.equal(apply(p, first, { print: (line) => lines.push(line) }).failed, null);
  assert.equal(fs.existsSync(bare), true);
  assert.equal(git(bare, 'rev-parse', 'refs/heads/feature'), sha);
  assert.equal(git(p, 'symbolic-ref', 'refs/heads/hb/alias'), 'refs/remotes/origin/feature');
  assert.equal(git(p, 'rev-parse', 'refs/heads/hb/alias'), sha);
});

// Criterion 1.
test('plan lists each run worktree and local hb/ branch with size, uncommitted changes and commits no other branch holds, and the workspace folder with its size, and changes nothing', () => {
  const f = fixture();
  fs.writeFileSync(path.join(f.wt.W2, 'new.txt'), 'untracked\n');
  const before = state(f);
  const r = hb(f);
  assert.equal(r.status, 0, r.stderr);
  const out = clean(r.stdout);
  const line = (w, branch, changes, commits, kept = '') => new RegExp(`^  ${esc(w)} on ${branch}, \\d+ KB, ${changes}, ${commits}${kept}$`, 'm');
  assert.match(out, line(f.wt.W1, 'hb/hornbook-task-1001', 'no uncommitted changes', '1 commit no other branch holds'));
  assert.match(out, line(f.wt.W2, 'hb/hornbook-task-1002', 'uncommitted changes', '0 commits no other branch holds', '; kept: has uncommitted changes'));
  assert.match(out, line(f.wt.W3, 'no branch', 'no uncommitted changes', '0 commits no other branch holds'));
  assert.match(out, /^  hb\/hornbook-task-1001 [0-9a-f]{8}, 1 commit no other branch holds$/m);
  assert.match(out, new RegExp(`^  hb/hornbook-task-1002 [0-9a-f]{8}, 0 commits no other branch holds; kept: checked out in ${esc(f.wt.W2)}$`, 'm'));
  assert.match(out, /^  hb\/task\/DH-1 [0-9a-f]{8}, 0 commits no other branch holds$/m);
  assert.match(out, /^  hb\/backlog [0-9a-f]{8}, 0 commits no other branch holds; kept: /m);
  assert.doesNotMatch(out, /feature\/x/, 'a branch outside hb/ is not listed');
  assert.match(out, new RegExp(`^Archon workspace folder: ${esc(f.ws)}, \\d+(\\.\\d)? (KB|MB); --yes skips workspace removal: the worktree ${esc(f.wt.W2)} is kept; the records sweep can still delete it if nested inside the project state folder$`, 'm'));
  assert.doesNotMatch(out, new RegExp(esc(f.ows)), 'the other workspace is not listed');
  assert.match(out, /^--yes first checks that no run of this project is running or paused/m);
  // projects.json is not part of the snapshot: the command records the project in it as every command does.
  assert.deepEqual(state(f), before);
});

// The one --all --yes run of criteria 2 and 5 and of DH-885 and DH-886: the fixture has no dirty worktree and no stray entry.
let full;
function allYes() {
  if (full) return full;
  const f = fixture();
  // DH-3175: a request from other waits for the project, which has no id yet, so only its folder and origin tell; other also
  // has notes with a third project, which stay.
  const third = path.join(f.root, 'third');
  repo(third);
  for (const dir of [f.other, third]) writeJson(statePath(dir, 'active.json'), { release: 'test' });
  const by = { as: 'claude:coord', roles: () => ({ coordinator: 1 }) };
  sendNote(f.other, f.p, 'GOESTEXT', by);
  sendNote(f.other, third, 'STAYSTEXT', by);
  const before = { other: snap(f.ows), otherRepo: snap(f.other, new Set(['.git'])), otherRefs: refs(f.other), otherTrees: trees(f.other), outside: branches(f.p).filter((b) => !b.startsWith('hb/')), source: snap(f.p, new Set(['.git', '.harness'])) };
  assert.ok(heads(f.bare).some((b) => b.startsWith('hb/')));
  const r = hb(f, { yes: true });
  return (full = { f, r, out: clean(r.stdout), before });
}

// Criterion 2, with DH-885 and DH-886 on the same fixture.
test('--yes removes the run worktrees, the local hb/ branches except hb/backlog, the workspace folder and the projects.json entry, and leaves a second workspace and the other branches alone', () => {
  const { f, r, out, before } = allYes();
  assert.equal(r.status, 0, r.stderr + out);
  const listed = git(f.p, 'worktree', 'list', '--porcelain').split('\n').filter((l) => l.startsWith('worktree ')).map((l) => path.resolve(l.slice(9)));
  assert.deepEqual(listed.sort(), [f.p, path.join(f.p, 'backlog')].map((x) => path.resolve(x)).sort(), 'only the project and its backlog/ worktree are left');
  for (const w of Object.values(f.wt)) { assert.equal(fs.existsSync(w), false, w); assert.match(out, new RegExp(`^removed worktree ${esc(w)}$`, 'm')); }
  assert.deepEqual(branches(f.p), ['feature/x', 'hb/backlog', 'main'], 'every local hb/ branch but hb/backlog is gone');
  assert.equal(git(f.p, 'branch', '--show-current'), 'main');
  assert.equal(fs.existsSync(f.ws), false, 'the workspace folder is gone');
  assert.equal(fs.existsSync(f.p), true, 'removing the workspace link did not remove the project');
  assert.match(out, new RegExp(`^deleted ${esc(f.ws)}$`, 'm'));
  // the second workspace and its repository, the other project's entry and the project's branches outside hb/
  assert.deepEqual(snap(f.ows), before.other);
  assert.deepEqual([snap(f.other, new Set(['.git'])), refs(f.other), trees(f.other)], [before.otherRepo, before.otherRefs, before.otherTrees]);
  assert.deepEqual(branches(f.p).filter((b) => !b.startsWith('hb/')), before.outside);
  const list = JSON.parse(fs.readFileSync(projectsFile(), 'utf8')).projects;
  assert.deepEqual(list.map((p) => p.path), [f.other], "the project's entry went, though its identity was not its origin URL");
  assert.match(out, new RegExp(`^notes between this project and others in ${esc(notesFile())}; --yes removes .*:\\n  ${esc(fs.realpathSync.native(f.other))}$`, 'm'), 'the list names the pair');
  const notes = fs.readFileSync(notesFile(), 'utf8');
  assert.ok(notes.includes('STAYSTEXT') && !notes.includes('GOESTEXT'), notes);
  assert.match(out, new RegExp(`^dropped \\d entr(y|ies) for ${esc(f.p)} from ${esc(projectsFile())}$`, 'm'));
  assert.equal(fs.readFileSync(path.join(f.p, 'app.txt'), 'utf8'), 'v1\n');
  assert.equal(fs.existsSync(path.join(f.p, 'backlog/.git')), true, 'the backlog/ worktree stays');
  // the steps run in the order the task names: the local ones, then origin's with the notes before its setting, then the records, then the list of projects
  const at = (re) => { const i = out.split('\n').findIndex((l) => re.test(l)); assert.ok(i >= 0, String(re)); return i; };
  const order = [/^removed worktree /, /^deleted local branch /, new RegExp(`^deleted ${esc(f.ws)}$`), /^deleted origin branch /, /^deleted .*\.git$/, /^removed the agreement and every note with 1 other project /, /^removed the project's origin remote$/, /^removed \d+ files and the records /, /^dropped /, /^hb left in place:/];
  assert.deepEqual(order.map(at), order.map(at).sort((a, b) => a - b));
});

test('the same run also removed the records, hb/ branches on the remote and the remote folder (DH-885, DH-886)', () => {
  const { f, r } = allYes();
  assert.equal(r.status, 0, r.stderr);
  assert.equal(fs.existsSync(path.join(f.p, '.harness')), false, 'no .harness/ folder');
  assert.equal(fs.existsSync(f.bare), false, 'no remote folder');
  assert.throws(() => git(f.p, 'remote', 'get-url', 'origin'));
  assert.match(allYes().out, /^deleted origin branch hb\/task\/DH-1$/m);
  assert.match(allYes().out, /^deleted origin branch hb\/backlog$/m);
});

test('a request that waits is gone also when --yes stopped at the records and was run again', (t) => {
  const f = fixture(), print = () => {}, list = () => ({ runs: [], total: 0, scopeFallback: false });
  writeJson(statePath(f.other, 'active.json'), { release: 'test' });
  sendNote(f.other, f.p, 'WAITSTEXT', { as: 'claude:coord', roles: () => ({ coordinator: 1 }) });
  const remove = fs.rmSync, stop = t.mock.method(fs, 'rmSync', (file, ...rest) => {
    if (file === statePath(f.p, 'runs.jsonl')) throw new Error('EBUSY');
    return remove(file, ...rest);
  });
  assert.equal(apply(f.p, plan(f.p), { print, list }).failed?.name, 'remove the project files and records');
  stop.mock.restore();
  assert.equal(apply(f.p, plan(f.p), { print, list }).failed, null);
  assert.doesNotMatch(fs.readFileSync(notesFile(), 'utf8'), /WAITSTEXT/);
});

// Archon 0.20.2 stores a run's workflow files read-only (DH-2721). Fails before the fix on Linux and macOS, not as root.
test('--all --yes removes a workspace whose stored workflow files are read-only', (t) => {
  const f = fixture();
  const store = path.join(f.ws, 'workflow-source/store/0123abcd');
  const inner = path.join(store, '.shared');
  const own = path.join(f.p, 'read-only');
  for (const file of [path.join(store, 'hornbook-task.yaml'), path.join(inner, 'gate.mjs')]) { writeFile(file, 'stored\n'); fs.chmodSync(file, 0o444); }
  fs.mkdirSync(own);
  const locked = [inner, store, own];
  t.after(() => { for (const d of locked) if (fs.existsSync(d)) fs.chmodSync(d, 0o755); });
  for (const d of locked) fs.chmodSync(d, 0o555);
  const mode = () => fs.statSync(own).mode & 0o777;
  const before = mode(); // 0o555, except on Windows, which keeps no such mode
  const r = hb(f, { yes: true });
  const out = clean(r.stdout);
  assert.equal(r.status, 0, r.stderr + out);
  assert.equal(fs.existsSync(f.ws), false, 'the workspace folder is gone');
  assert.match(out, new RegExp(`^dropped \\d entr(y|ies) for ${esc(f.p)} from `, 'm'), 'the last step ran');
  assert.equal(fs.readFileSync(path.join(f.p, 'app.txt'), 'utf8'), 'v1\n');
  assert.equal(mode(), before, 'the link to the project was not followed');
});

// Criterion 5.
test('--yes names the command that removes Archon\'s registration, the engine homes, each shared store folder with its size, and the person\'s own hooks as left in place', () => {
  // The shared folders other projects use; only those that exist are named. tools holds the stand-in Archon.
  const store = path.join(storeDir(), 'hosts');
  fs.mkdirSync(store, { recursive: true });
  fs.writeFileSync(path.join(store, 'x'), 'x');
  fs.mkdirSync(path.join(storeDir(), 'locks'), { recursive: true });
  const f = fixture();
  // The pinned engine has `project remove`; it names a project's folder `path` and keeps a home of its own.
  writeJson(statePath(f.p, 'releases/test/release.json'), { id: 'test', tools: { archon: { version: '0.20.2', bin: { [`${process.platform}-${process.arch}`]: EXE } } } });
  writeFile(path.join(f.root, 'projects.json'), JSON.stringify({ projects: [{ id: 'proj-id-1', name: 'proj', path: f.p }, { id: 'proj-id-2', name: 'other', path: f.other }] }));
  const engines = path.join(ARCHON_HOME, 'hornbook-engines');
  const home = path.join(engines, '0.20.2');
  writeFile(path.join(home, 'install.json'), '{}\n');
  const r = hb(f, { yes: true });
  assert.equal(r.status, 0, r.stderr);
  const out = clean(r.stdout);
  const tail = out.slice(out.indexOf('hb left in place:'));
  const entry = tail.split('\n').find((l) => l.startsWith(`  Archon's registration of this project: id proj-id-1, folder ${f.p}; to remove it, run: `));
  assert.ok(entry, tail);
  const command = entry.slice(entry.indexOf('run: ') + 5);
  assert.match(command, /project remove --project '?proj-id-1'?$/);
  for (const part of ['ARCHON_HOME=', home, archonBin('0.20.2')]) assert.ok(command.includes(part), command);
  assert.doesNotMatch(out, /no command to remove/);
  assert.doesNotMatch(tail, /proj-id-2/, "another project's registration is not named");
  for (const d of [...['tools', 'hosts', 'locks'].map((name) => path.join(storeDir(), name)), engines]) assert.match(tail, new RegExp(`^  ${esc(d)}, \\d+(\\.\\d)? (KB|MB|GB): other projects on this machine may use it, so hb does not remove it$`, 'm'), d);
  for (const d of ['cache', 'run-bin', 'git', 'sessions']) assert.doesNotMatch(tail, new RegExp(esc(path.join(storeDir(), d))), `${d} does not exist here`);
  assert.match(tail, /^  your own hooks, such as the RTK hook in your Claude settings: hb never wrote them, so it does not touch them$/m);
  assert.equal(fs.existsSync(path.join(storeDir(), 'tools')), true, 'the shared folders stay');
  assert.equal(fs.existsSync(home), true, 'the engine home stays');
});

test('an engine without a command to remove a project gets the Web UI step', () => {
  const f = fixture();
  const r = hb(f, { yes: true });
  assert.equal(r.status, 0, r.stderr);
  const out = clean(r.stdout);
  assert.match(out, new RegExp(`^  Archon's registration of this project: id proj-id-1, folder ${esc(f.p)}; to remove it, open the Archon Web UI, find the project there and delete it$`, 'm'));
  assert.doesNotMatch(out, /no command to remove|project remove/);
});

test('a registration Archon cannot list is named as unread, with the Web UI step', () => {
  const f = fixture();
  fs.rmSync(path.join(f.root, 'projects.json'));
  const r = hb(f, { yes: true });
  assert.equal(r.status, 0, r.stderr);
  assert.match(clean(r.stdout), /^  Archon's registration of this project: Archon cannot be run from here \(.*\), so its list of projects was not read; if the Archon Web UI lists this project, open the Archon Web UI, find the project there and delete it/m);
});

// Criterion 3: what cannot be removed is kept with its reason, and the rest goes all the same.
test('a worktree with uncommitted changes keeps itself, its branch and the workspace folder, with the reason; the clean worktrees go', () => {
  const f = fixture();
  fs.writeFileSync(path.join(f.wt.W2, 'new.txt'), 'untracked\n');
  const r = hb(f, { yes: true });
  assert.equal(r.status, 0, r.stderr);
  const out = clean(r.stdout);
  assert.deepEqual([f.wt.W1, f.wt.W3].map((w) => fs.existsSync(w)), [false, false], 'the clean worktrees are removed');
  assert.equal(fs.existsSync(path.join(f.wt.W2, 'new.txt')), true, 'the changes are not lost');
  assert.match(out, new RegExp(`^kept worktree ${esc(f.wt.W2)}: has uncommitted changes$`, 'm'));
  assert.match(out, new RegExp(`^kept branch hb/hornbook-task-1002: checked out in ${esc(f.wt.W2)}$`, 'm'));
  assert.deepEqual(branches(f.p), ['feature/x', 'hb/backlog', 'hb/hornbook-task-1002', 'main']);
  assert.match(out, new RegExp(`^skipped remove the project's Archon workspace folder: the worktree ${esc(f.wt.W2)} is kept; the records sweep can still delete the workspace if nested inside the project state folder$`, 'm'));
  assert.equal(fs.existsSync(path.join(f.ws, 'artifacts/runs/x/plan.md')), true, 'its artifacts stay');
  assert.equal(fs.existsSync(f.bare), false, 'the later steps ran');
});

test('a worktree with an ignored repository of its own stays', () => {
  const f = fixture();
  fs.appendFileSync(path.join(f.p, '.git/info/exclude'), 'renders/\n');
  const film = path.join(f.wt.W2, 'renders/film');
  repo(film);
  const sha = git(film, 'rev-parse', 'HEAD');
  const r = hb(f, { yes: true });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(fs.existsSync(film), true, 'the repository is gone');
  assert.equal(git(film, 'cat-file', '-t', sha), 'commit');
  assert.match(clean(r.stdout), new RegExp(`^kept worktree ${esc(f.wt.W2)}: .*"renders/film"`, 'm'));
  assert.match(clean(r.stdout), new RegExp(`${esc(f.wt.W2)} on .*, no uncommitted changes, .*; kept: .*"renders/film"`));
  assert.deepEqual([f.wt.W1, f.wt.W3].map((w) => fs.existsSync(w)), [false, false], 'the other worktrees are removed');
});

test('an entry under worktrees/ this repository does not list keeps the workspace folder, which names it; the listed clean worktrees go', () => {
  const f = fixture();
  const stray = path.join(f.ws, 'worktrees/stray');
  writeFile(path.join(stray, 'notes.txt'), 'mine\n');
  const planned = clean(hb(f).stdout);
  assert.match(planned, new RegExp(`^Archon workspace folder: ${esc(f.ws)}, .*; --yes skips workspace removal: ${esc(stray)} is not a worktree this repository lists; the records sweep can still delete it if nested inside the project state folder$`, 'm'));
  const r = hb(f, { yes: true });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(Object.values(f.wt).map((w) => fs.existsSync(w)), [false, false, false]);
  assert.match(clean(r.stdout), new RegExp(`^skipped remove the project's Archon workspace folder: ${esc(stray)} is not a worktree this repository lists; the records sweep can still delete the workspace if nested inside the project state folder$`, 'm'));
  assert.equal(fs.readFileSync(path.join(stray, 'notes.txt'), 'utf8'), 'mine\n');

  const mixed = fixture();
  const extra = path.join(ARCHON_HOME, 'workspaces/acme', `extra${n}`);
  link(mixed.p, path.join(extra, 'source'));
  writeFile(path.join(mixed.wt.W2, 'new.txt'), 'untracked\n');
  const applied = hb(mixed, { yes: true });
  assert.equal(applied.status, 0, applied.stderr);
  assert.match(clean(applied.stdout), new RegExp(`^skipped workspace removal for ${esc(mixed.ws)}: the worktree ${esc(mixed.wt.W2)} is kept; the records sweep can still delete it if nested inside the project state folder$`, 'm'));
  assert.equal(fs.existsSync(extra), false, 'the eligible workspace is removed');
});

test('with no workspace folder linking to the project the plan says so and removes no folder, though the worktrees it lists go', () => {
  const f = fixture();
  fs.rmSync(path.join(f.ws, 'source'));
  const planned = clean(hb(f).stdout);
  assert.match(planned, new RegExp(`^Archon workspace folder: none; no folder under ${esc(path.join(ARCHON_HOME, 'workspaces'))} links to this project, so no folder is removed$`, 'm'));
  const r = hb(f, { yes: true });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(Object.values(f.wt).map((w) => fs.existsSync(w)), [false, false, false]);
  assert.equal(fs.existsSync(path.join(f.ws, 'artifacts/runs/x/plan.md')), true, 'no folder was removed');
  assert.equal(fs.existsSync(path.join(f.p, '.harness')), false);
});

// Criterion 4: the check comes before every removal, origin's included.
for (const [name, list, named, absent] of [
  ['a running run', [{ id: RUN, status: 'running', workflow_name: 'hornbook-task' }], RUN, PAUSED],
  ['a paused run beside a completed one', [{ id: PAUSED, status: 'paused', workflow_name: 'hornbook-task' }, { id: RUN, status: 'completed', workflow_name: 'hornbook-task' }], PAUSED, RUN],
]) {
  test(`--all --yes refuses with the id of ${name} before it removes anything`, () => {
    const f = fixture();
    runs(f, list);
    const before = state(f);
    const stateFiles = snap(statePath(f.p));
    const r = hb(f, { yes: true });
    assert.equal(r.status, 1);
    assert.match(r.stderr, /hb uninstall --all --yes refused, nothing was removed: /);
    assert.match(r.stderr, new RegExp(`run ${named} is running or paused`));
    assert.doesNotMatch(r.stderr, new RegExp(absent));
    assert.deepEqual(state(f), before, 'no worktree, branch, workspace, remote or file changed');
    assert.deepEqual(snap(statePath(f.p)), stateFiles);
    assert.equal(heads(f.bare).includes('hb/task/DH-1'), true, 'origin keeps its branches');
  });
}

test('--all --yes refuses while the runs cannot be read, and names why', () => {
  const f = fixture();
  fs.rmSync(path.join(f.root, 'runs.json'));
  const before = state(f);
  const r = hb(f, { yes: true });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /refused, nothing was removed: the runs in progress could not be read \(Archon did not answer within 30 seconds, failed, or printed no run list\)/);
  assert.deepEqual(state(f), before);
});

test('--all --yes refuses inside a workflow run before it removes anything', () => {
  const f = fixture();
  const before = state(f);
  const r = hb(f, { yes: true, env: { HB_READONLY: '1' } });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /HB_READONLY/);
  assert.deepEqual(state(f), before);
});

// runsHolding: the ids runsInProgress counts, from the same rules.
test('runsHolding returns the ids of the runs of this project that are running or paused', () => {
  const f = fixture();
  const list = (runs) => () => ({ runs, total: runs.length, scopeFallback: false });
  const mine = [{ id: RUN, status: 'running' }, { id: PAUSED, status: 'paused' }, { id: 'c', status: 'completed' }];
  assert.deepEqual(runsHolding(f.p, { list: list(mine) }), { ids: [RUN, PAUSED], unreadable: null });
  assert.deepEqual(runsHolding(f.p, { list: list([]) }), { ids: [], unreadable: null });
  // A list Archon could not scope to this project holds every project's runs; only those started from this repository count.
  const scoped = { runs: [{ id: RUN, status: 'running', metadata: { workflow_source: { origin: f.p } } }, { id: PAUSED, status: 'running', metadata: { workflow_source: { origin: f.other } } }], total: 2, scopeFallback: true };
  assert.deepEqual(runsHolding(f.p, { list: () => scoped }), { ids: [RUN], unreadable: null });
  assert.deepEqual(runsHolding(f.p, { list: () => ({ runs: mine.slice(0, 1), total: 5, scopeFallback: false }) }).ids, [RUN]);
  assert.match(runsHolding(f.p, { list: () => ({ runs: mine.slice(0, 1), total: 5, scopeFallback: false }) }).unreadable, /listed 1 of 5 runs/);
  assert.match(runsHolding(f.p, { list: () => null }).unreadable, /did not answer/);
  // With no active release there is no run to ask about.
  fs.rmSync(statePath(f.p, 'active.json'));
  assert.deepEqual(runsHolding(f.p), { ids: [], unreadable: null });
});
