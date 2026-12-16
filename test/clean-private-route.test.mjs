// DH-2226: after a landing on a private workflow route, the line hb prints for the finished integration run's worktree
// names the route, says hb does not clean up there and, only when the candidate is on the route's target, names the
// two Git commands that remove the worktree and its branch. Nothing is removed and the public origin is untouched.
// DH-2234: a worktree holding leftover files gets the forced command and the files' names, and the printed commands
// work as printed; on Windows the worktree command allows long paths.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { git, makeProject } from './backlog-helpers.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { PRIVATE, privateRoute } from './private-route-fixture.mjs';
import * as clean from '../src/clean.mjs';
import { fetchBranch } from '../src/archon.mjs';
import { statePath } from '../src/names.mjs';
import { placeStandIn } from './stand-in-binary.mjs';

const EXE = path.basename(process.execPath);
const HOME = path.join(TEST_TMP, 'home');
const RUNS = path.join(TEST_TMP, 'runs.json');
// The worktree removal command a person on this platform is told to run.
const REMOVE = process.platform === 'win32' ? 'git -c core.longpaths=true worktree remove' : 'git worktree remove';
const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

// The fake Archon: a link to node under tools/archon that prints this test's run list; any other command fails.
fs.mkdirSync(path.join(HOME, '.dev-harness/tools/archon/test'), { recursive: true });
placeStandIn(path.join(HOME, '.dev-harness/tools/archon/test', EXE));
const SHIM = path.join(TEST_TMP, 'archon-shim.cjs');
fs.writeFileSync(SHIM, `if (/[\\\\/]tools[\\\\/]archon[\\\\/]/.test(process.execPath)) {
  if (require('path').basename(process.argv[1] ?? '') !== 'workflow') process.exit(2);
  process.stdout.write(require('fs').readFileSync(${JSON.stringify(RUNS)}, 'utf8'));
  process.exit(0);
}\n`);
Object.assign(process.env, { HB_HOME: HOME, NODE_OPTIONS: `--require="${SHIM.replaceAll('\\', '/')}"` });
delete process.env.HB_READONLY;

// A project on the private route hb-private, with an active release pinning the fake Archon.
function setup() {
  const p = makeProject();
  fs.writeFileSync(path.join(p.project, 'harness.json'), '{}\n');
  git(p.project, 'add', 'harness.json');
  git(p.project, 'commit', '-qm', 'manifest');
  git(p.project, 'push', '-q', 'origin', 'main');
  const s = privateRoute(p);
  fs.mkdirSync(statePath(s.project, 'releases/test'), { recursive: true });
  fs.writeFileSync(statePath(s.project, 'active.json'), JSON.stringify({ release: 'test' }));
  fs.writeFileSync(statePath(s.project, 'releases/test/release.json'), JSON.stringify({ id: 'test', tools: { archon: { version: 'test', bin: { [`${process.platform}-${process.arch}`]: EXE } } } }));
  fs.mkdirSync(statePath(s.project, 'integration'), { recursive: true });
  return s;
}

// A finished landing: a clean worktree on hb/hornbook-integrate-<launch> whose HEAD is the candidate, one commit over
// main, a done journal and a completed run; `onTarget` pushes the candidate to the private main. The route's copy of
// main is then refreshed as hb's private-route reads do.
let count = 0;
function landing(s, { onTarget }) {
  const n = ++count;
  const launch = `l${n}-abcdef0${n}`;
  const branch = `hb/hornbook-integrate-${launch}`;
  const target = git(s.project, 'rev-parse', 'main');
  git(s.project, 'worktree', 'add', '-q', '-b', branch, path.join(TEST_TMP, `integrate-${n}`), 'main');
  const wt = git(s.project, 'worktree', 'list', '--porcelain').split('\n').filter((l) => l.startsWith('worktree ')).map((l) => l.slice(9)).find((w) => path.basename(w) === `integrate-${n}`);
  fs.writeFileSync(path.join(wt, 'landed.txt'), `${n}\n`);
  git(wt, 'add', 'landed.txt');
  git(wt, 'commit', '-qm', 'land');
  const candidate = git(wt, 'rev-parse', 'HEAD');
  if (onTarget) git(s.project, 'push', '-q', PRIVATE, `${candidate}:refs/heads/main`);
  assert.ok(fetchBranch(s.project, 'main', s.route).ref, 'the route ref is refreshed');
  const run = id(n);
  fs.writeFileSync(statePath(s.project, 'integration', `${run}.json`), JSON.stringify({ v: 1, workflow: 'hornbook-integrate', launch, run, task: 'DH-2', integration: 'main', target, candidate, phase: 'done' }));
  fs.writeFileSync(RUNS, JSON.stringify({ runs: [{ id: run, workflow_name: 'hornbook-integrate', status: 'completed', working_path: wt }], total: 1, scopeFallback: false }));
  fs.writeFileSync(statePath(s.project, 'runs.jsonl'), `${JSON.stringify({ run, verdict: 'passed', at: '2026-12-01T10:00:00Z' })}\n`);
  return { branch, wt, run, candidate };
}

const publicRefs = (s) => git(s.publicRepo, 'for-each-ref', '--format=%(refname) %(objectname)');
const worktreeLine = (lines, wt) => lines.find((l) => l.startsWith(`kept worktree ${wt}: `)) ?? lines.join('\n');
// Nothing went: the worktree, its branch and the public origin's refs are as they were.
function nothingRemoved(s, l, before) {
  assert.ok(fs.existsSync(l.wt), 'the worktree stays');
  assert.notEqual(git(s.project, 'branch', '--list', l.branch), '', 'the branch stays');
  assert.equal(publicRefs(s), before, 'the public origin is untouched');
}

test('a candidate on the private target: the line names the route and the two commands that remove what the landing left', () => {
  const s = setup();
  const l = landing(s, { onTarget: true });
  const before = publicRefs(s);
  const lines = clean.retireRun(s.project, l.run, l.wt);
  assert.equal(worktreeLine(lines, l.wt), `kept worktree ${l.wt}: hb does not clean up on the private workflow route ${PRIVATE}; the candidate is on ${PRIVATE} main: remove it with ${REMOVE} ${l.wt} and git branch -D ${l.branch}`);
  nothingRemoved(s, l, before);
});

test('a candidate not on the private target: the line says it stays and names no branch removal', () => {
  const s = setup();
  const l = landing(s, { onTarget: false });
  const before = publicRefs(s);
  const lines = clean.retireRun(s.project, l.run, l.wt);
  const line = worktreeLine(lines, l.wt);
  assert.equal(line, `kept worktree ${l.wt}: hb does not clean up on the private workflow route ${PRIVATE}; the candidate ${l.candidate} is not on ${PRIVATE} main, so it stays`);
  assert.ok(!line.includes('git branch -D'));
  nothingRemoved(s, l, before);
});

test('a candidate on the private target with a leftover file: the line names the file and the forced command', () => {
  const s = setup();
  const l = landing(s, { onTarget: true });
  fs.writeFileSync(path.join(l.wt, 'left.txt'), 'left\n');
  const before = publicRefs(s);
  const lines = clean.retireRun(s.project, l.run, l.wt);
  assert.equal(worktreeLine(lines, l.wt), `kept worktree ${l.wt}: hb does not clean up on the private workflow route ${PRIVATE}; the candidate is on ${PRIVATE} main, and the worktree holds 1 uncommitted or untracked files that are not part of the landing (left.txt): remove it and them with ${REMOVE} --force ${l.wt} and git branch -D ${l.branch}`);
  nothingRemoved(s, l, before);
});

test('the two commands the line names work as printed and leave the candidate on the private main', () => {
  const s = setup();
  const l = landing(s, { onTarget: true });
  fs.writeFileSync(path.join(l.wt, 'left.txt'), 'left\n');
  const line = worktreeLine(clean.retireRun(s.project, l.run, l.wt), l.wt);
  const m = / with (git .+) and (git branch -D \S+)$/.exec(line);
  assert.ok(m, line);
  for (const cmd of [m[1], m[2]]) {
    const [bin, ...args] = cmd.split(' ');
    const r = spawnSync(bin, args, { cwd: s.project, encoding: 'utf8' });
    assert.equal(r.status, 0, `${cmd}: ${r.stderr}`);
  }
  assert.ok(!fs.existsSync(l.wt), 'the worktree folder is gone');
  assert.equal(git(s.project, 'branch', '--list', l.branch), '', 'the branch is gone');
  assert.equal(spawnSync('git', ['merge-base', '--is-ancestor', l.candidate, 'refs/heads/main'], { cwd: s.privateRepo }).status, 0, 'the private main holds the candidate');
});

test('the worktree removal command allows long paths on Windows only', () => {
  assert.equal(typeof clean.worktreeRemoveCommand, 'function', 'clean.mjs exports the helper');
  assert.equal(clean.worktreeRemoveCommand('/w/x', { force: true, platform: 'win32' }), 'git -c core.longpaths=true worktree remove --force /w/x');
  assert.equal(clean.worktreeRemoveCommand('/w/x', { force: true, platform: 'linux' }), 'git worktree remove --force /w/x');
  assert.equal(clean.worktreeRemoveCommand('/w/x', { platform: 'linux' }), 'git worktree remove /w/x');
});
