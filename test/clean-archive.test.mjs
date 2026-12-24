// DH-1540: hb clean --archive saves a finished task's stray worktree work (a bundle of the branch's own commits, a
// binary-safe diff of every uncommitted change) in <state>/archive/<date>/ and then removes the worktree, leaving its
// branch; plain hb clean keeps it, and it lists a worktree under an Archon home that no run names.
import { test } from 'node:test';
import { registeredPaths } from './clean-paths.mjs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { git, makeProject, task } from './backlog-helpers.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { cleanPlan, cleanRemove, formatClean } from '../src/clean.mjs';
import { statePath } from '../src/names.mjs';
import { placeStandIn } from './stand-in-binary.mjs';

const EXE = path.basename(process.execPath);
const HOME = path.join(TEST_TMP, 'home');
const RUNS = path.join(TEST_TMP, 'runs.json');
const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

// The fake Archon: a link to node under tools/archon that prints this test's run list.
fs.mkdirSync(path.join(HOME, '.dev-harness/tools/archon/test'), { recursive: true });
placeStandIn(path.join(HOME, '.dev-harness/tools/archon/test', EXE));
const SHIM = path.join(TEST_TMP, 'archon-shim.cjs');
fs.writeFileSync(SHIM, `if (/[\\\\/]tools[\\\\/]archon[\\\\/]/.test(process.execPath)) { process.stdout.write(require('fs').readFileSync(${JSON.stringify(RUNS)}, 'utf8')); process.exit(0); }\n`);
Object.assign(process.env, { HB_HOME: HOME, NODE_OPTIONS: `--require="${SHIM.replaceAll('\\', '/')}"` });
delete process.env.HB_READONLY;

// One project for the file: DH-1 DONE, DH-2 IMPLEMENTING and DH-3 CLOSED on the fetched ledger.
const { project } = makeProject();
task(project, ['init', '--prefix', 'DH'], { as: 'claude:coord' });
const md = path.join(TEST_TMP, 'backlog.md');
fs.writeFileSync(md, '## DH-1: Done\n\n- **Outcome:** shipped.\n\n## DH-2: Open\n\n- **Outcome:** in flight.\n\n## DH-3: Closed\n\n- **Outcome:** not needed.\n');
const main = git(project, 'rev-parse', 'HEAD');
task(project, ['migrate', md, '--stage', 'DH-1=DONE', '--stage', 'DH-2=IMPLEMENTING', '--stage', 'DH-3=READY', '--claim', `DH-2=claude:coord,hb/task/DH-2,${main}`, '--po', 'human:robert', '--coordinator', 'claude:coord'], { as: 'claude:coord' });
task(project, ['close', 'DH-3', '--kind', 'obsolete', '--reason', 'Not needed now.'], { as: 'human:robert' });
fs.mkdirSync(statePath(project, 'releases/test'), { recursive: true });
fs.writeFileSync(statePath(project, 'active.json'), JSON.stringify({ release: 'test' }));
fs.writeFileSync(statePath(project, 'releases/test/release.json'), JSON.stringify({ id: 'test', tools: { archon: { version: 'test', bin: { [`${process.platform}-${process.arch}`]: EXE } } } }));

const NOW = new Date('2026-01-02T12:00:00Z');
const archiveDir = (now) => statePath(project, 'archive', now.toISOString().slice(0, 10));
// A worktree on a new branch at main, by the path git lists, as Archon records it.
function worktree(branch, dir = path.join(TEST_TMP, 'wt', branch.replaceAll('/', '-'))) {
  git(project, 'worktree', 'add', '-q', '-b', branch, dir, 'main');
  const real = fs.realpathSync(dir);
  return registeredPaths(project).find((l) => fs.realpathSync(l) === real);
}
// Archon's run list and hb's verdicts: [{ n, dir, status, verdict, message, metadata }].
function setRuns(runs) {
  fs.writeFileSync(RUNS, JSON.stringify({ runs: runs.map((r) => ({ id: id(r.n), workflow_name: 'hornbook-task', status: r.status, working_path: r.dir, user_message: r.message, metadata: r.metadata })), total: runs.length, scopeFallback: false }));
  fs.writeFileSync(statePath(project, 'runs.jsonl'), runs.filter((r) => r.verdict).map((r) => `${JSON.stringify({ run: id(r.n), verdict: r.verdict })}\n`).join(''));
}
// A file-route run's message: the task line, then the pointer to the full text.
const message = (task) => `Backlog task ${task} (version 0a147b3a180d): a task\nRun message: sha256 ${'0'.repeat(64)} at /tmp/hb-run-message-x/message.md`;
const find = (items, dir) => items.find((i) => i.kind === 'worktree' && i.path === dir);
const archived = (now, dir, ext) => {
  const name = fs.readdirSync(archiveDir(now)).find((f) => f.startsWith(path.basename(dir)) && f.endsWith(ext));
  return name && path.join(archiveDir(now), name);
};
const dirtyUp = (dir) => {
  fs.writeFileSync(path.join(dir, 'app.txt'), 'v2\n');
  fs.writeFileSync(path.join(dir, 'new.txt'), 'untracked\n');
  fs.writeFileSync(path.join(dir, 'blob.bin'), Buffer.from([0, 1, 2, 255, 0, 7]));
};

test('#1 a DONE task\'s worktree with a commit on no kept branch is kept by plain --yes; --archive bundles the commit, removes the worktree and leaves the branch', () => {
  const dir = worktree('hb/hornbook-task-3001');
  git(dir, 'commit', '-q', '--allow-empty', '-m', 'stray work');
  const commit = git(dir, 'rev-parse', 'HEAD');
  setRuns([{ n: 1, dir, status: 'completed', verdict: 'passed', message: message('DH-1') }]);

  const plain = cleanRemove(project);
  assert.match(find(plain.keep, dir)?.reason ?? '', /has commits not on any kept branch/);
  assert.ok(fs.existsSync(dir));

  assert.ok(find(cleanPlan(project, { archive: true }).remove, dir), 'the --archive listing names it for removal');
  const lines = [];
  const r = cleanRemove(project, { archive: true, now: NOW, print: (s) => lines.push(s) });
  assert.ok(find(r.removed, dir), JSON.stringify(r.failed));
  assert.ok(!fs.existsSync(dir));
  const bundle = archived(NOW, dir, '.bundle');
  assert.ok(bundle, 'a bundle is written');
  const verify = spawnSync('git', ['bundle', 'verify', bundle], { cwd: project, encoding: 'utf8', windowsHide: true });
  assert.equal(verify.status, 0, verify.stderr);
  assert.match(git(project, 'bundle', 'list-heads', bundle), new RegExp(`^${commit} `, 'm'));
  assert.equal(git(project, 'rev-parse', 'refs/heads/hb/hornbook-task-3001'), commit, 'the branch stays');
  assert.ok(lines.some((l) => l.startsWith(`removed worktree ${dir}`) && l.includes(bundle) && !l.includes('(branch ')), lines.join('\n'));
});

test('#2 a DONE task\'s dirty worktree is removed only after a diff with the change and the untracked files; an IMPLEMENTING task\'s stays', () => {
  const done = worktree('hb/hornbook-task-3002');
  const open = worktree('hb/hornbook-task-3003');
  for (const dir of [done, open]) dirtyUp(dir);
  setRuns([{ n: 2, dir: done, status: 'completed', verdict: 'passed', message: message('DH-1') },
    { n: 3, dir: open, status: 'completed', verdict: 'passed', message: message('DH-2') }]);

  const r = cleanRemove(project, { archive: true, now: NOW });
  assert.ok(find(r.removed, done), JSON.stringify(r.failed));
  assert.ok(!fs.existsSync(done));
  const diff = archived(NOW, done, '.diff');
  assert.ok(diff, 'a diff is written');
  const text = fs.readFileSync(diff, 'utf8');
  for (const part of ['+v2', 'new.txt', '+untracked', 'blob.bin', 'GIT binary patch']) assert.ok(text.includes(part), part);
  // The diff is complete and binary-safe: it applies to the commit the worktree was at.
  const apply = spawnSync('git', ['apply', '--check', diff], { cwd: project, encoding: 'utf8', windowsHide: true });
  assert.equal(apply.status, 0, apply.stderr);
  assert.equal(git(project, 'rev-parse', '--verify', 'refs/heads/hb/hornbook-task-3002'), main, 'the branch stays');

  assert.equal(find(r.keep, open)?.reason, 'has uncommitted changes');
  assert.equal(fs.readFileSync(path.join(open, 'new.txt'), 'utf8'), 'untracked\n');
});

test('#3 a DONE task\'s worktree whose integration journal is not done is archived; a running run\'s and an unreadable journal\'s stay', () => {
  const journal = (n, launch, body) => {
    fs.mkdirSync(statePath(project, 'integration'), { recursive: true });
    fs.writeFileSync(statePath(project, 'integration', `${id(n)}.json`), body ?? JSON.stringify({ v: 1, workflow: 'hornbook-integrate', launch, run: id(n), phase: 'merging', task: 'DH-1', integration: 'main', target: main, candidate: main }));
  };
  const pending = worktree('hb/hornbook-integrate-3004');
  const running = worktree('hb/hornbook-integrate-3005');
  const unreadable = worktree('hb/hornbook-integrate-3006');
  journal(4, '3004');
  journal(5, '3005');
  journal(6, '3006', '{');
  setRuns([{ n: 4, dir: pending, status: 'completed', verdict: 'passed', message: message('DH-1') },
    { n: 5, dir: running, status: 'running', message: message('DH-1') },
    { n: 6, dir: unreadable, status: 'completed', verdict: 'passed', message: message('DH-1') }]);

  assert.match(find(cleanPlan(project).keep, pending)?.reason ?? '', /is not done/);
  const r = cleanRemove(project, { archive: true, now: NOW });
  assert.ok(find(r.removed, pending), JSON.stringify(r.failed));
  assert.ok(!fs.existsSync(pending));
  assert.match(find(r.keep, running)?.reason ?? '', /is running/);
  assert.match(find(r.keep, unreadable)?.reason ?? '', /cannot be read/);
  assert.ok(fs.existsSync(running) && fs.existsSync(unreadable));
});

test('#4 a worktree under an Archon home that no run names is listed as kept with no run; --archive removes it when its branch names no task', () => {
  const home = path.join(TEST_TMP, 'archon-home-x', 'workspaces', 'owner', 'repo', 'worktrees');
  const free = worktree('hb/hornbook-groom-4001', path.join(home, 'free'));
  const named = worktree('hb/DH-2-side', path.join(home, 'named'));
  const outside = worktree('hb/hornbook-groom-4002');
  fs.writeFileSync(path.join(free, 'scratch.txt'), 'notes\n');
  setRuns([]);

  const listed = cleanPlan(project);
  for (const dir of [free, named]) assert.match(find(listed.keep, dir)?.reason ?? '', /has no run/, dir);
  assert.ok(!find([...listed.keep, ...listed.remove], outside), 'a worktree outside an Archon home is not listed');
  assert.match(formatClean(listed), new RegExp(`^keep worktree ${free.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}: has no run`, 'm'));

  // A folder changed in the last 6 hours may be a run Archon does not list yet: it stays.
  const recent = cleanRemove(project, { archive: true, now: NOW });
  assert.match(find(recent.keep, free)?.reason ?? '', /6 hours/);
  assert.ok(fs.existsSync(free));

  const later = new Date(Date.now() + 7 * 3600 * 1000);
  const r = cleanRemove(project, { archive: true, now: later });
  assert.ok(find(r.removed, free), JSON.stringify(r.failed));
  assert.ok(!fs.existsSync(free));
  assert.match(fs.readFileSync(archived(later, free, '.diff'), 'utf8'), /\+notes/);
  assert.equal(git(project, 'rev-parse', '--verify', 'refs/heads/hb/hornbook-groom-4001'), main, 'the branch stays');
  assert.match(find(r.keep, named)?.reason ?? '', /task DH-2 is IMPLEMENTING/);
  assert.ok(fs.existsSync(named) && fs.existsSync(outside));
});

test('a failed archive write keeps the worktree and reports it failed', () => {
  const dir = worktree('hb/hornbook-task-3007');
  fs.writeFileSync(path.join(dir, 'left.txt'), 'keep me\n');
  setRuns([{ n: 7, dir, status: 'completed', verdict: 'passed', message: message('DH-1') }]);
  const day = new Date('2026-01-03T00:00:00Z');
  fs.mkdirSync(statePath(project, 'archive'), { recursive: true });
  fs.writeFileSync(archiveDir(day), 'a file where the folder goes\n');

  const r = cleanRemove(project, { archive: true, now: day });
  assert.ok(find(r.failed, dir), JSON.stringify(r));
  assert.ok(!find(r.removed, dir));
  assert.equal(fs.readFileSync(path.join(dir, 'left.txt'), 'utf8'), 'keep me\n');
});

// DH-1896: the listing reads CLOSED tasks too, so a closed task counts as finished like a DONE one.
test('a CLOSED task\'s dirty worktree is archived and removed like a DONE task\'s; its task branch is kept as CLOSED', () => {
  const dir = worktree('hb/hornbook-task-3009');
  dirtyUp(dir);
  git(project, 'branch', 'hb/task/DH-3', 'main');
  setRuns([{ n: 9, dir, status: 'completed', verdict: 'passed', message: message('DH-3') }]);

  const listed = cleanPlan(project, { archive: true });
  assert.ok(find(listed.remove, dir), JSON.stringify(find(listed.keep, dir)));
  assert.equal(listed.keep.find((i) => i.kind === 'branch' && i.name === 'hb/task/DH-3')?.reason, 'task DH-3 is CLOSED');

  const r = cleanRemove(project, { archive: true, now: NOW });
  assert.ok(find(r.removed, dir), JSON.stringify(r.failed));
  assert.ok(!fs.existsSync(dir));
  assert.ok(archived(NOW, dir, '.diff').startsWith(statePath(project, 'archive')), 'the change is saved under the archive');
  assert.match(fs.readFileSync(archived(NOW, dir, '.diff'), 'utf8'), /\+untracked/);
  assert.equal(git(project, 'rev-parse', '--verify', 'refs/heads/hb/task/DH-3'), main, 'the task branch stays');
});

// DH-2681: a second attempt took over the first one's worktree and stopped too.
test('a worktree shared by two blocked runs of a DONE task is archived and removed', () => {
  const dir = worktree('hb/hornbook-task-3010');
  git(dir, 'commit', '-q', '--allow-empty', '-m', 'unfinished work');
  const commit = git(dir, 'rev-parse', 'HEAD');
  dirtyUp(dir);
  setRuns([10, 11].map((n) => ({ n, dir, status: 'failed', verdict: 'blocked', message: message('DH-1') })));

  const listed = formatClean(cleanPlan(project, { archive: true })).split('\n');
  const r = cleanRemove(project, { archive: true, now: NOW });
  assert.ok(!fs.existsSync(dir), `the folder is still there: ${JSON.stringify(find([...r.keep, ...r.failed], dir)?.reason)}`);
  assert.match(git(project, 'bundle', 'list-heads', archived(NOW, dir, '.bundle')), new RegExp(`^${commit} `, 'm'));
  assert.match(fs.readFileSync(archived(NOW, dir, '.diff'), 'utf8'), /^\+v2$/m);
  assert.equal(git(project, 'rev-parse', 'refs/heads/hb/hornbook-task-3010'), commit, 'the branch stays');
  const line = listed.find((l) => l.startsWith(`remove worktree ${dir}`)) ?? '';
  assert.doesNotMatch(line, /refusing to choose/);
  for (const n of [10, 11]) assert.ok(line.includes(id(n)), line);
});

test('a shared worktree stays while its task is open or one of its runs is running, unchecked or owned', () => {
  const blocked = { status: 'failed', verdict: 'blocked', message: message('DH-1') };
  const cases = [
    ['open', { ...blocked, message: message('DH-2') }, /refusing to choose/],
    ['running', { ...blocked, status: 'running', verdict: undefined }, /is running/],
    ['unchecked', { ...blocked, verdict: undefined }, /has not recorded a blocked verdict/],
    ['owned', { ...blocked, metadata: { execution_owner: { host: os.hostname(), pid: process.pid } } }, /active owner process/],
  ].map(([name, second, why], i) => ({ dir: worktree(`hb/hornbook-task-302${i}`), name, second, why, n: 20 + 2 * i }));
  const done = worktree('hb/hornbook-task-3030');
  setRuns([...cases.flatMap(({ dir, second, n }) => [{ ...blocked, n, dir }, { ...second, n: n + 1, dir }]),
    { ...blocked, n: 30, dir: done }, { ...blocked, n: 31, dir: done }]);

  assert.match(find(cleanRemove(project).keep, done)?.reason ?? '', /refusing to choose/);
  assert.ok(fs.existsSync(done), 'plain --yes keeps the one of the DONE task');

  const r = cleanRemove(project, { archive: true, now: NOW });
  for (const { dir, name, why } of cases) {
    assert.match(find(r.keep, dir)?.reason ?? '', why, name);
    assert.ok(fs.existsSync(dir), name);
  }
});
