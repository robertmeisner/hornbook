// DH-2562: on a private workflow route hb removes a landing's folder once the private remote proves the landing, right
// after it (retireRun) and with hb clean --yes, which cleans nothing else there. The landing's branch and the refs of
// both remotes stay. A folder that lacks a proof stays with its own reason.
// DH-2226 and DH-2234: only when the candidate is on the private target and just the receipt is missing or files are left
// over, the line names the two Git commands that remove the worktree and its branch, forced for leftover files. They work
// as printed; on Windows the worktree command allows long paths.
import { test } from 'node:test';
import { esc, registeredPaths } from './clean-paths.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { clone, git, makeProject } from './backlog-helpers.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { projectArg } from './project-arg.mjs';
import { PRIVATE, privateRoute } from './private-route-fixture.mjs';
import { cleanFinished } from '../src/clean-finished.mjs';
import { cleanRemove, retireRun, worktreeRemoveCommand } from '../src/clean.mjs';
import { fetchBranch } from '../src/task-branch.mjs';
import { statePath } from '../src/names.mjs';
import { placeStandIn } from './stand-in-binary.mjs';

const EXE = path.basename(process.execPath);
const HOME = path.join(TEST_TMP, 'home');
const RUNS = path.join(TEST_TMP, 'runs.json');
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
  return Object.assign(s, { runs: [], lines: [] });
}

// The run list Archon answers and hb's own verdicts, as this project's runs stand.
function write(s) {
  fs.writeFileSync(RUNS, JSON.stringify({ runs: s.runs, total: s.runs.length, scopeFallback: false }));
  fs.writeFileSync(statePath(s.project, 'runs.jsonl'), s.lines.map((l) => `${JSON.stringify(l)}\n`).join(''));
}

// Commits a file to the backlog of a remote repository, which gets its first backlog when it has none.
let writers = 0;
function onBacklog(s, repo, file, value) {
  const dir = clone(s.root, repo, `writer-${++writers}`);
  if (git(repo, 'for-each-ref', 'refs/heads/hb/backlog')) git(dir, 'checkout', '-q', 'hb/backlog');
  else {
    git(dir, 'checkout', '-q', '--orphan', 'hb/backlog');
    git(dir, 'rm', '-rfq', '.');
  }
  fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
  fs.writeFileSync(path.join(dir, file), JSON.stringify(value));
  git(dir, 'add', '--', file);
  git(dir, 'commit', '-qm', file);
  git(dir, 'push', '-q', 'origin', 'hb/backlog');
}

// A finished landing: a clean worktree on hb/hornbook-integrate-<launch> whose HEAD is the candidate, one commit over
// the private main, a done journal and a completed run; `onTarget` pushes the candidate to the private main. The route's copy of
// main is then refreshed as hb's private-route reads do. `receipt` puts its verify receipt on the private backlog, with
// the fields it names changed.
let count = 0;
function landing(s, { onTarget = true, receipt }) {
  const n = ++count;
  const launch = `l${n}-abcdef0${n}`;
  const branch = `hb/hornbook-integrate-${launch}`;
  const target = git(s.privateRepo, 'rev-parse', 'refs/heads/main');
  git(s.project, 'worktree', 'add', '-q', '-b', branch, path.join(TEST_TMP, `integrate-${n}`), target);
  const wt = registeredPaths(s.project).find((w) => path.basename(w) === `integrate-${n}`);
  fs.writeFileSync(path.join(wt, 'landed.txt'), `${n}\n`);
  git(wt, 'add', 'landed.txt');
  git(wt, 'commit', '-qm', 'land');
  const candidate = git(wt, 'rev-parse', 'HEAD');
  if (onTarget) git(s.project, 'push', '-q', PRIVATE, `${candidate}:refs/heads/main`);
  assert.ok(fetchBranch(s.project, 'main', s.route).ref, 'the route ref is refreshed');
  const run = id(n);
  fs.writeFileSync(statePath(s.project, 'integration', `${run}.json`), JSON.stringify({ v: 1, workflow: 'hornbook-integrate', launch, run, task: 'DH-2', integration: 'main', target, candidate, phase: 'done' }));
  const verify = { type: 'verify', task: 'DH-2', run, launch, integration: 'main', integrated: candidate, range: { base: target, head: candidate }, ...receipt };
  if (receipt) onBacklog(s, s.privateRepo, `receipts/DH-2/${run}-verify.json`, verify);
  s.runs.push({ id: run, workflow_name: 'hornbook-integrate', status: 'completed', working_path: wt });
  s.lines.push({ run, verdict: 'passed', at: '2026-12-01T10:00:00Z' });
  write(s);
  return { branch, wt, run, candidate, target, receipt: verify };
}

const refsOf = (repo) => git(repo, 'for-each-ref', '--format=%(refname) %(objectname)');
// The refs of the public and of the private repository; only the public ones once the private repository is gone.
const remoteRefs = (s) => [s.publicRepo, s.privateRepo].map((repo) => (fs.existsSync(repo) ? refsOf(repo) : null));
const worktreeLine = (lines, wt) => lines.find((l) => l.startsWith(`kept worktree ${wt}: `)) ?? lines.join('\n');
const hasBranch = (s, l) => git(s.project, 'branch', '--list', l.branch) !== '';
// Nothing went: the worktree, its branch and the refs of both remotes are as they were.
function nothingRemoved(s, l, before) {
  assert.ok(fs.existsSync(l.wt), 'the worktree stays');
  assert.ok(hasBranch(s, l), 'the branch stays');
  assert.deepEqual(remoteRefs(s), before, 'both remotes are untouched');
}
// Only the folder went.
function onlyFolderRemoved(s, l, before) {
  assert.ok(!fs.existsSync(l.wt), 'the folder is gone');
  assert.ok(hasBranch(s, l), 'the branch stays');
  assert.deepEqual(remoteRefs(s), before, 'both remotes are untouched');
}
// hb as a person starts it.
const hb = (s, ...args) => spawnSync(process.execPath, [path.join(import.meta.dirname, '../bin/hb.mjs'), ...args, '--project', s.project], { cwd: s.project, encoding: 'utf8', windowsHide: true });

// The missing proof of the landings below that got no receipt.
const noReceipt = (l) => `verify receipt for integration run ${l.run} is missing from the backlog on ${PRIVATE}`;

test('a candidate on the private target without a receipt: the line names the missing receipt and the two commands that remove what the landing left', () => {
  const s = setup();
  const l = landing(s, { onTarget: true });
  const before = remoteRefs(s);
  const lines = retireRun(s.project, l.run, l.wt);
  assert.equal(worktreeLine(lines, l.wt), `kept worktree ${l.wt}: ${noReceipt(l)}; the candidate is on ${PRIVATE} main: remove it with ${worktreeRemoveCommand(l.wt)} and git branch -D ${l.branch}`);
  nothingRemoved(s, l, before);
});

test('a candidate not on the private target: the line says it stays and names no branch removal', () => {
  const s = setup();
  const l = landing(s, { onTarget: false });
  const before = remoteRefs(s);
  const lines = retireRun(s.project, l.run, l.wt);
  const line = worktreeLine(lines, l.wt);
  assert.equal(line, `kept worktree ${l.wt}: the candidate ${l.candidate} is not on ${PRIVATE} main, so it stays`);
  assert.ok(!line.includes('git branch -D'));
  nothingRemoved(s, l, before);
});

test('a candidate on the private target with a leftover file: the line names the file and the forced command', () => {
  const s = setup();
  const l = landing(s, { onTarget: true });
  fs.writeFileSync(path.join(l.wt, 'left.txt'), 'left\n');
  const before = remoteRefs(s);
  const lines = retireRun(s.project, l.run, l.wt);
  assert.equal(worktreeLine(lines, l.wt), `kept worktree ${l.wt}: ${noReceipt(l)}; the candidate is on ${PRIVATE} main, and the worktree holds 1 uncommitted or untracked files that are not part of the landing (left.txt): remove it and them with ${worktreeRemoveCommand(l.wt, { force: true })} and git branch -D ${l.branch}`);
  nothingRemoved(s, l, before);
});

test('the two commands the line names work as printed and leave the candidate on the private main', () => {
  const s = setup();
  const l = landing(s, { onTarget: true });
  fs.writeFileSync(path.join(l.wt, 'left.txt'), 'left\n');
  const line = worktreeLine(retireRun(s.project, l.run, l.wt), l.wt);
  const m = / with (git .+) and (git branch -D \S+)$/.exec(line);
  assert.ok(m, line);
  for (const cmd of [m[1], m[2]]) {
    const r = spawnSync(cmd, { shell: true, cwd: s.project, encoding: 'utf8', windowsHide: true });
    assert.equal(r.status, 0, `${cmd}: ${r.stderr}`);
  }
  assert.ok(!fs.existsSync(l.wt), 'the worktree folder is gone');
  assert.equal(git(s.project, 'branch', '--list', l.branch), '', 'the branch is gone');
  assert.equal(spawnSync('git', ['merge-base', '--is-ancestor', l.candidate, 'refs/heads/main'], { cwd: s.privateRepo, windowsHide: true }).status, 0, 'the private main holds the candidate');
});

test('the worktree removal command allows long paths on Windows only', () => {
  assert.equal(worktreeRemoveCommand('/w/x', { force: true, platform: 'win32' }), 'git -c core.longpaths=true worktree remove --force /w/x');
  assert.equal(worktreeRemoveCommand('C:\\w\\my app', { force: true, platform: 'win32' }), 'git -c core.longpaths=true worktree remove --force "C:\\w\\my app"');
  assert.equal(worktreeRemoveCommand('/w/x', { force: true, platform: 'linux' }), 'git worktree remove --force /w/x');
  assert.equal(worktreeRemoveCommand('/w/x', { platform: 'linux' }), 'git worktree remove /w/x');
});

test('hb clean lists a proven landing with its size and hb clean --yes removes only its folder, also when the commit is on origin', () => {
  const s = setup();
  const l = landing(s, { receipt: {} });
  const other = landing(s, { onTarget: false, receipt: {} });
  git(s.project, 'push', '-q', 'origin', `${l.candidate}:refs/heads/main`);
  // What a project that moved to the private route can still have on origin: an old backlog hb must not judge by.
  onBacklog(s, s.publicRepo, 'receipts/DH-1/old.json', 'not a receipt');
  const before = remoteRefs(s);
  const listed = hb(s, 'clean');
  assert.equal(listed.status, 0, listed.stderr);
  assert.match(listed.stdout, new RegExp(`^remove worktree ${esc(l.wt)}: runs ${l.run} completed; \\d+\\.\\d MB$`, 'm'));
  assert.ok(listed.stdout.includes(`keep worktree ${other.wt}: the candidate ${other.candidate} is not on ${PRIVATE} main`), listed.stdout);
  assert.equal(listed.stdout.split('\n').filter((line) => line.includes('nothing else is cleaned')).length, 1, listed.stdout);
  nothingRemoved(s, l, before);
  const removed = hb(s, 'clean', '--yes');
  assert.equal(removed.status, 0, removed.stderr);
  assert.ok(removed.stdout.includes(`git branch -D ${l.branch}`), removed.stdout);
  onlyFolderRemoved(s, l, before);
  nothingRemoved(s, other, before);
  const json = JSON.parse(hb(s, 'clean', '--json').stdout);
  assert.deepEqual([json.remove, json.keep.map((i) => i.name)], [[], [other.wt]]);
});

test('the folder of a proven landing that has just finished goes by itself, and its branch line names git branch -D', () => {
  const s = setup();
  const l = landing(s, { receipt: {} });
  const before = remoteRefs(s);
  const lines = retireRun(s.project, l.run, l.wt);
  assert.ok(lines.includes(`retired worktree ${l.wt}`), lines.join('\n'));
  assert.match(lines.find((line) => line.startsWith(`kept branch ${l.branch}: `)) ?? lines.join('\n'), new RegExp(`git branch -D ${esc(l.branch)}$`));
  onlyFolderRemoved(s, l, before);
});

// Each cause that lies in the folder or its records: what it changes on a landing, and what the folder's line then says.
// Only leftover files leave a command a person may run: `command`. `failed`: Git itself refuses the removal.
const leftover = (s, l) => fs.writeFileSync(path.join(l.wt, 'left.txt'), 'left\n');
const secondRun = (n) => (s, l) => { s.runs.push({ id: id(n), workflow_name: 'hornbook-task', status: 'completed', working_path: l.wt }); write(s); };
const CAUSES = {
  'leftover files': { change: leftover, says: () => 'holds 1 uncommitted or untracked files that are not part of the landing (left.txt)', command: (l) => worktreeRemoveCommand(l.wt, { force: true }) },
  'a receipt that names another commit, and leftover files': { receipt: { integrated: 'a'.repeat(40) }, change: leftover, says: (l) => `verify receipt for run ${l.run} does not confirm main at ${l.candidate}` },
  'a second run hb has not checked': { change: secondRun(900), says: () => `hb has not checked run ${id(900)}` },
  'a second run hb has not checked, and no receipt': { receipt: null, change: secondRun(901), says: noReceipt },
  'a repository inside the folder with work of its own, and no receipt': {
    receipt: null,
    change(s, l) {
      const inner = path.join(l.wt, 'inner');
      git(l.wt, 'init', '-q', inner);
      git(inner, '-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-q', '--allow-empty', '-m', 'work');
    },
    says: () => 'it holds a Git repository of its own in "inner"',
  },
  'an ignored render that nothing else holds, and no receipt': {
    receipt: null,
    change(s, l) {
      fs.appendFileSync(path.join(s.project, '.git/info/exclude'), 'renders/\n');
      fs.writeFileSync(path.join(s.project, '.git/info/attributes'), '*.mp4 filter=lfs\n');
      fs.mkdirSync(path.join(l.wt, 'renders'));
      fs.writeFileSync(path.join(l.wt, 'renders/film.mp4'), 'film');
    },
    says: () => '"renders/film.mp4"',
  },
  'a locked folder': { change: (s, l) => git(s.project, 'worktree', 'lock', '--reason', 'kept by a person', l.wt), says: () => 'fatal: cannot remove a locked working tree, lock reason: kept by a person', failed: true },
  'a cancelled run': { change: (s, l) => { s.runs.find((r) => r.id === l.run).status = 'cancelled'; write(s); }, says: (l) => `the landing of run ${l.run} was cancelled` },
  'no landing record, with the commit on origin': {
    change(s, l) {
      fs.rmSync(statePath(s.project, 'integration', `${l.run}.json`));
      git(s.project, 'push', '-q', 'origin', `${l.candidate}:refs/heads/main`);
    },
    says: (l) => `integration run ${l.run} has no landing record`,
  },
};
// The folder's line right after the landing and the one of hb clean --yes each name the cause.
function stays(l, cause, { says, command, failed }, retired, cleaned) {
  const after = retired.find((line) => line.startsWith(`${failed ? 'not retired' : 'kept'} worktree ${l.wt}: `)) ?? retired.join('\n');
  for (const line of [after, cleaned[failed ? 'failed' : 'keep'].find((i) => i.name === l.wt)?.reason ?? 'not listed']) {
    assert.ok(line.includes(says(l)), `${cause}: ${line}`);
    if (command) assert.ok(line.endsWith(`remove it and them with ${command(l)} and git branch -D ${l.branch}`), `${cause}: ${line}`);
    else assert.doesNotMatch(line, /worktree remove|remove -f/, cause);
  }
}

test('each folder that lacks a proof stays with its own reason, right after the landing and with hb clean --yes, and a proven one beside them goes', () => {
  const s = setup();
  const kept = Object.entries(CAUSES).map(([cause, c]) => {
    const l = landing(s, { receipt: 'receipt' in c ? c.receipt : {} });
    c.change(s, l);
    return { cause, c, l };
  });
  const proven = landing(s, { receipt: {} });
  const before = remoteRefs(s);
  const retired = kept.map(({ l }) => retireRun(s.project, l.run, l.wt));
  const cleaned = cleanRemove(s.project);
  kept.forEach(({ cause, c, l }, i) => {
    stays(l, cause, c, retired[i], cleaned);
    nothingRemoved(s, l, before);
  });
  onlyFolderRemoved(s, proven, before);
});

// DH-2860: the project's ordinary copy of the private branch is often old, so the printed commands must fetch first.
for (const [cause, proves] of [['no landing record, with the commit on origin', true], ['a cancelled run', false]]) {
  test(`${cause}: the line names two commands that show whether the private branch holds the folder's commits`, () => {
    const s = setup();
    const l = landing(s, { onTarget: proves, receipt: {} });
    CAUSES[cause].change(s, l);
    git(s.project, 'update-ref', `refs/remotes/${PRIVATE}/main`, l.target);
    const line = worktreeLine(retireRun(s.project, l.run, l.wt), l.wt);
    assert.ok(line.includes(CAUSES[cause].says(l)), line);
    const commands = [...line.matchAll(/`(git [^`]+)`/g)].map((m) => m[1]);
    assert.deepEqual(commands, [`git -C ${projectArg(l.wt)} fetch ${PRIVATE} main`, `git -C ${projectArg(l.wt)} log --oneline FETCH_HEAD..HEAD`], line);
    const [fetched, log] = commands.map((command) => spawnSync(command, { shell: true, cwd: s.project, encoding: 'utf8', windowsHide: true }));
    assert.deepEqual([fetched.status, log.status], [0, 0], fetched.stderr + log.stderr);
    assert.equal(log.stdout === '', proves, log.stdout);
  });
}

for (const [cause, change, says] of [
  ['a private repository that is gone', (s) => fs.renameSync(s.privateRepo, `${s.privateRepo}.gone`), `workflowRemote routing refused: a local Git endpoint for ${PRIVATE} could not be resolved`],
  ['a private remote that was removed from Git', (s) => git(s.project, 'remote', 'remove', PRIVATE), `workflowRemote routing refused: configure the ${PRIVATE} remote`],
]) {
  test(`${cause}: the folder stays with the route's own error, also when origin holds the commit and a receipt`, () => {
    const s = setup();
    const l = landing(s, { receipt: {} });
    git(s.project, 'push', '-q', 'origin', `${l.candidate}:refs/heads/main`);
    onBacklog(s, s.publicRepo, `receipts/DH-2/${l.run}-verify.json`, l.receipt);
    change(s);
    const before = remoteRefs(s);
    stays(l, cause, { says: () => says }, retireRun(s.project, l.run, l.wt), cleanRemove(s.project));
    nothingRemoved(s, l, before);
  });
}

test('an edit in the folder after the listing keeps it', () => {
  const s = setup();
  const l = landing(s, { receipt: {} });
  const before = remoteRefs(s);
  const r = cleanRemove(s.project, { beforeRemove: () => fs.writeFileSync(path.join(l.wt, 'app.txt'), 'edited\n') });
  assert.deepEqual(r.failed.map((i) => [i.name, i.reason]), [[l.wt, 'has uncommitted changes']]);
  nothingRemoved(s, l, before);
});

test('a target moved back after the listing keeps the folder', () => {
  const s = setup();
  const l = landing(s, { receipt: {} });
  let before;
  const r = cleanRemove(s.project, { beforeRemove() {
    git(s.privateRepo, 'update-ref', 'refs/heads/main', l.target);
    before = remoteRefs(s);
  } });
  assert.deepEqual(r.failed.map((i) => [i.name, i.reason]), [[l.wt, `the candidate ${l.candidate} is not on ${PRIVATE} main, so it stays`]]);
  nothingRemoved(s, l, before);
});

test('an old backlog on origin that moves during the removal does not judge a private landing', () => {
  const s = setup();
  const l = landing(s, { receipt: {} });
  onBacklog(s, s.publicRepo, 'receipts/DH-1/a.json', { type: 'note' });
  let before;
  const lines = retireRun(s.project, l.run, l.wt, { beforeRemove() {
    onBacklog(s, s.publicRepo, 'receipts/DH-1/b.json', { type: 'note' });
    before = remoteRefs(s);
  } });
  assert.ok(lines.includes(`retired worktree ${l.wt}`), lines.join('\n'));
  onlyFolderRemoved(s, l, before);
});

test('a landing refused for good gives back its folder by both ways, without the private remote', () => {
  for (const way of [(s, l) => retireRun(s.project, l.run, l.wt), (s) => cleanRemove(s.project)]) {
    const s = setup();
    const l = landing(s, { onTarget: false });
    const file = statePath(s.project, 'integration', `${l.run}.json`);
    fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, 'utf8')), candidate: null, phase: 'refused', refusal: { code: 'run-failed', kind: 'final' } }));
    git(s.project, 'remote', 'remove', PRIVATE);
    const before = remoteRefs(s);
    way(s, l);
    onlyFolderRemoved(s, l, before);
  }
});

test('DH-2910: after another check a proven landing goes by itself; the folder of an ordinary finished run stays without a word', () => {
  const s = setup();
  const l = landing(s, { receipt: {} });
  const run = id(++count);
  git(s.project, 'worktree', 'add', '-q', '-b', `hb/hornbook-task-${count}`, path.join(TEST_TMP, `ordinary-${count}`), 'main');
  const wt = registeredPaths(s.project).at(-1);
  const artifacts = path.join(TEST_TMP, `ordinary-${count}-artifacts`);
  fs.mkdirSync(artifacts);
  fs.writeFileSync(path.join(artifacts, 'run-record.json'), JSON.stringify({ run, verdict: 'passed' }));
  s.runs.push({ id: run, workflow_name: 'hornbook-task', status: 'completed', working_path: wt, user_message: 'Backlog task DH-2 v' });
  s.lines.push({ run, verdict: 'passed', at: '2026-12-01T10:00:00Z', artifacts });
  write(s);
  const before = remoteRefs(s);
  const printed = [];
  let handed = 0;
  cleanFinished(s.project, id(99), { print: (line) => printed.push(line), remove: (...args) => { handed++; return cleanRemove(...args); } });
  assert.equal(handed, 1, 'only the landing is handed to the plan');
  onlyFolderRemoved(s, l, before);
  assert.ok(fs.existsSync(wt), 'the ordinary folder stays');
  assert.deepEqual(printed, [`removed the folder of a finished run: ${l.wt}`]);
});
