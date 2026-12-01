// DH-1302: once legacyRetiredHead is recorded, a task naming the retired legacy branch is reviewed, rechecked, refreshed,
// recorded directly and landed against the project's integration branch, as DH-1301 claims and builds it; its stored
// fields stay. The retirement fixture of test/retired-branch-targets.test.mjs (origin's legacy branch older than main),
// local bare-Git origins only; no network and no Archon.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { advance, git, makeReady, refine, run, setup, snapshot, task, tmp, writeJsonFile } from './backlog-helpers.mjs';
import { runSync } from '../components/backlog/task.mjs';
import { launchIntegrate } from '../src/integrate.mjs';
import { laneDrop, lanePrep, laneStatus } from '../src/lane.mjs';
import { releaseContent, writeLock, writeWorkflows } from './release-fixture.mjs';

// No case here exercises heavy-slot admission (docs/testing.md).
process.env.HB_HEAVY_CHECKS = '0';

// The legacy branch is a task-branch name, so no fixture task is DH-2.
const LEGACY = 'hb/task/DH-2';
const OWNER = 'human:robert';
const COORD = 'claude:coord';
const BUILDER = 'codex:w1';
const RELEASE = 'hornbook-1.2.0';
const RELEASE_FILE = 'release-file.txt';
const plat = `${process.platform}-${process.arch}`;
const originHead = (project, branch) => git(project, 'ls-remote', '--heads', 'origin', `refs/heads/${branch}`).split(/\s/)[0];

// The active release: one host check, so an integrate launch has something to re-run.
function activate(project) {
  const dir = path.join(project, '.harness/releases', RELEASE);
  fs.mkdirSync(path.join(dir, 'archon/hornbook/.shared'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'archon/hornbook/.shared/checks.json'), JSON.stringify({ test: 'node -e 0' }));
  const tools = { archon: { version: 'test', bin: { [plat]: path.basename(process.execPath) } } };
  const facts = writeWorkflows(dir, { 'hornbook-integrate': ['provenance', 'candidate', 'final-gate'] });
  const lockFingerprint = writeLock(dir, tools);
  const content = releaseContent(dir);
  fs.writeFileSync(path.join(dir, 'release.json'), JSON.stringify({ id: RELEASE, skills: {}, content, lockFingerprint, gates: facts.gates, sessions: facts.sessions, tools }));
  fs.writeFileSync(path.join(project, '.harness/active.json'), JSON.stringify({ release: RELEASE, content, lockFingerprint }));
  fs.writeFileSync(path.join(project, '.harness/ledger.json'), JSON.stringify({ release: RELEASE, files: { [RELEASE_FILE]: 'x' }, preexisting: {}, reused: {} }));
}

// Origin's legacy branch sits on the first commit while main moves on; DH-1 (VERIFY) and DH-4 (claimed) name the legacy
// branch as baseline and integration, DH-3 (VERIFY) names main.
const retired = () => snapshot('retired branch landing', () => {
  const p = setup(4);
  const { project } = p;
  git(project, 'push', '-q', 'origin', `HEAD:refs/heads/${LEGACY}`);
  task(project, ['set', 'legacyIntegration', LEGACY], { as: OWNER });
  activate(project);
  task(project, ['set', 'maxRunChars', '50000'], { as: OWNER }); // a ledger write on the release the retirement needs
  task(project, ['set', 'legacyRetiredHead', originHead(project, LEGACY), '--min-release', RELEASE], { as: OWNER });
  fs.writeFileSync(path.join(project, RELEASE_FILE), 'release\n');
  git(project, 'add', RELEASE_FILE);
  git(project, 'commit', '-qm', 'main moves on with a release file');
  git(project, 'push', '-q', 'origin', 'HEAD:refs/heads/main');
  for (const id of ['DH-1', 'DH-4']) refine(project, id, COORD, { baseline: LEGACY, integration: LEGACY });
  for (const id of ['DH-1', 'DH-3', 'DH-4']) {
    makeReady(project, id);
    task(project, ['claim', id], { as: BUILDER });
  }
  for (const id of ['DH-1', 'DH-3']) advance(project, id, 'VERIFY');
  git(project, 'checkout', '-q', 'main');
  return p;
});

// A commit on main that the legacy branch lacks.
function moveMain(project, file) {
  git(project, 'checkout', '-q', 'main');
  git(project, 'pull', '-q', 'origin', 'main');
  fs.writeFileSync(path.join(project, file), `${file}\n`);
  git(project, 'add', file);
  git(project, 'commit', '-qm', `main adds ${file}`);
  git(project, 'push', '-q', 'origin', 'HEAD:refs/heads/main');
  return git(project, 'rev-parse', 'HEAD');
}

test('model: a VERIFY task naming the retired branch is told to integrate into main, and a merge of main after its review is in recheck scope', () => {
  const { project } = retired();
  const next = task(project, ['brief', '--json']).next.find((n) => n.id === 'DH-1');
  assert.deepEqual([next.stage, next.action], ['VERIFY', 'verify: integrate into main and record verify']);

  // After the review at A, the branch merges a commit main holds and the legacy branch lacks; the merge also edits the
  // task's file, so the review no longer covers the head and a recheck reads only the merge.
  const reviewed = originHead(project, 'hb/task/DH-1');
  moveMain(project, 'main-only.txt');
  git(project, 'checkout', '-q', '-B', 'work-DH-1', 'origin/hb/task/DH-1');
  git(project, 'merge', '-q', '--no-ff', '--no-commit', 'origin/main');
  fs.appendFileSync(path.join(project, 'src/dh-1/DH-1.txt'), 'edited in the merge\n');
  git(project, 'add', 'src/dh-1/DH-1.txt');
  git(project, 'commit', '-qm', 'merge main');
  git(project, 'push', '-q', 'origin', 'HEAD:refs/heads/hb/task/DH-1');
  const head = git(project, 'rev-parse', 'HEAD');
  git(project, 'checkout', '-q', 'main');
  const target = task(project, ['recheck-target', 'DH-1', '--subject', 'code', '--json']);
  assert.equal(target.uncovered, true, target.reason);
  assert.deepEqual(target.mergeScope, { from: reviewed, merges: [head] });
  assert.equal(task(project, ['show', 'DH-1', '--json']).meta.integration, LEGACY, 'the stored field stays');
});

test('integrate: the launch journal of a task naming the retired branch records main and pins main\'s tip', () => {
  const { project } = retired();
  const j = launchIntegrate(project, { task: 'DH-1', actor: COORD, listRuns: () => ({ runs: [] }) });
  const journal = JSON.parse(fs.readFileSync(j.file, 'utf8'));
  assert.deepEqual([journal.integration, journal.target], ['main', originHead(project, 'main')]);
});

test('lane: a lane led by a task naming the retired branch records main and takes a task naming main beside it', () => {
  const { project } = retired();
  const prep = lanePrep(project, ['DH-1', 'DH-3']);
  try {
    assert.equal(prep.ok, true, prep.lines.join('\n'));
    const lane = laneStatus(project);
    assert.deepEqual([lane.integration, lane.base], ['main', originHead(project, 'main')]);
    assert.deepEqual(prep.steps.map((s) => s.task), ['DH-1', 'DH-3']);
  } finally {
    laneDrop(project);
  }
});

test('refresh: a claimed task naming the retired branch is refreshed from origin/main, not the older legacy tip', () => {
  const { project } = retired();
  // Main and the task branch name an older harness release; then main activates the current one.
  const release = (name, message) => {
    fs.writeFileSync(path.join(project, '.harness/ledger.json'), JSON.stringify({ release: name, files: {} }));
    git(project, 'add', '-f', '.harness/ledger.json');
    git(project, 'commit', '-qm', message);
    git(project, 'push', '-q', 'origin', 'HEAD:refs/heads/main');
  };
  release('hornbook-1.1.0', 'main on the older release');
  git(project, 'checkout', '-q', '-B', 'work-DH-4', 'origin/hb/task/DH-4');
  git(project, 'merge', '-q', '--no-edit', 'main');
  git(project, 'push', '-q', 'origin', 'HEAD:refs/heads/hb/task/DH-4');
  git(project, 'checkout', '-q', 'main');
  release(RELEASE, 'main activates the release');
  const main = git(project, 'rev-parse', 'HEAD');

  const res = run(project, ['refresh', 'DH-4', '--json'], { as: BUILDER });
  assert.equal(res.status, 0, res.stderr);
  const out = JSON.parse(res.stdout);
  assert.deepEqual([out.integration, out.outcome], ['main', 'pushed']);
  git(project, 'fetch', '-q', 'origin');
  assert.equal(git(project, 'merge-base', main, out.to), main, 'the refreshed branch holds origin/main\'s tip');
});

test('direct: a head off main is refused against origin/main for a task naming the retired branch', () => {
  const { project } = retired();
  const head = originHead(project, 'hb/task/DH-1');
  const dir = tmp();
  const checks = writeJsonFile(dir, 'checks.json', { commit: head, checks: [{ name: 'unit tests', command: 'npm test', exitCode: 0 }] });
  const res = runSync(['direct', 'DH-1', '--range', `${head}~1..${head}`, '--implementer', BUILDER, '--checks', checks, '--channel', 'chat: "record it directly"', '--as', OWNER],
    { project, cwd: project, env: { ...process.env, HB_ACTOR: '', HB_SESSION: '', HB_FETCH_WINDOW: '0' }, live: [] });
  assert.notEqual(res.status, 0);
  assert.match(res.stderr, new RegExp(`DH-1: its head ${head.slice(0, 12)} is not on origin/main, its integration branch`));
});
