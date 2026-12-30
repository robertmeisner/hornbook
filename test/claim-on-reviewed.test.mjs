// DH-2850: `hb task claim <id> --on <first task>` starts a task on the reviewed branch of the one dependency that has not
// landed. Its change begins at that start commit wherever hb reads it, and it never lands before the first task.
// Before the change `hb task claim` had no option --on, so every case here failed.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { extractGitTree } from './archive-fixture.mjs';
import { advance, commitOnTaskBranch, git, link, makeProject, makeReady, refine, snapshot, stageOf, task, tmp, writeJsonFile } from './backlog-helpers.mjs';
import { historicalRevision } from './historical-revision.mjs';
import { laneCheck, laneLand, lanePrep } from '../src/lane.mjs';
import { COORD, fixture, originMain, receipts } from './lane-fixture.mjs';

// No case here exercises heavy-slot admission, and the lane check of the fixture asks for files these lanes lack.
Object.assign(process.env, { HB_HEAVY_CHECKS: '0', FAKE_CHECK_PASS: '1' });

const FIRST = 'DH-1', NEXT = 'DH-3', W1 = 'codex:w1', W3 = 'codex:w3';
const status = (p, id = NEXT) => task(p.project, ['status', id, '--json']);
const reasons = (p, into, id = NEXT) => status(p, id).gates.find((g) => g.into === into)?.reasons ?? [];
const branchHead = (p, id) => git(p.remote, 'for-each-ref', '--format=%(objectname)', `refs/heads/hb/task/${id}`) || null;
const claimOn = (p, id = NEXT, first = FIRST, opts = {}) => task(p.project, ['claim', id, '--on', first, ...(opts.fail ? [] : ['--json'])], { as: W3, ...opts });
// Files committed on top of the branch of `id`, or on `from` in its place; a null text removes the file.
const commitFiles = (p, id, files, from = `origin/hb/task/${id}`) => {
  git(p.project, 'fetch', '-q', 'origin');
  git(p.project, 'checkout', '-q', '-B', `work-${id}`, from);
  for (const [file, text] of Object.entries(files)) {
    const at = path.join(p.project, file);
    fs.mkdirSync(path.dirname(at), { recursive: true });
    if (text === null) fs.rmSync(at); else fs.writeFileSync(at, text);
    git(p.project, 'add', '-f', '--', file);
  }
  git(p.project, 'commit', '-qm', `${id} changes ${Object.keys(files).join(' ')}`);
  git(p.project, 'push', '-q', '--force', 'origin', `HEAD:refs/heads/hb/task/${id}`);
  git(p.project, 'fetch', '-q', 'origin');
  git(p.project, 'checkout', '-q', 'main');
  return branchHead(p, id);
};
const review = (p, id, claimant) => {
  const t = tmp(), head = branchHead(p, id), base = status(p, id).batchBaseline;
  task(p.project, ['record', id, 'run', '--file', writeJsonFile(t, 'run.json', { run: `run-${head.slice(0, 8)}`, head, verdict: 'pass', claimant, role: 'implementer' })], { as: claimant });
  task(p.project, ['record', id, 'review', '--file', writeJsonFile(t, 'r.json', { base, head, findings: [] })], { as: 'claude:reviewer' });
};
// A new READY task, with the given fields.
const ready = (p, id, fields) => {
  task(p.project, ['new', `Task ${id}`], { as: COORD });
  refine(p.project, id, COORD, fields);
  makeReady(p.project, id);
};
// The approval a task needs again after a release or a scope change.
const approveAgain = (p, id) => {
  task(p.project, ['record', id, 'grill', '--file', writeJsonFile(tmp(), 'g.json', { findings: [] })], { as: 'claude:reviewer', env: { HB_SESSION: 's-rev' } });
  task(p.project, ['ready', id, '--channel', 'chat: "Publish READY"'], { as: 'human:robert' });
};
// DH-1 and DH-2 at VERIFY, and DH-3 READY and waiting for DH-1. DH-1's branch also holds old.txt.
const waiting = () => snapshot('waiting', () => {
  const p = fixture({ adds: { [FIRST]: { 'src/dh-1/DH-1.txt': 'one\n', 'src/dh-1/old.txt': 'old\n' } } });
  ready(p, NEXT, { dependencies: `[${FIRST}]` });
  git(p.project, 'checkout', '-q', 'main');
  return p;
});
// DH-3 claimed on DH-1's branch, and the same with its own reviewed work, at VERIFY.
const started = () => snapshot('started', () => { const p = waiting(); claimOn(p); return p; });
const reviewed = () => snapshot('reviewed', () => { const p = started(); advance(p.project, NEXT, 'VERIFY'); git(p.project, 'checkout', '-q', 'main'); return p; });

const lineOf = (prep, id = NEXT) => {
  const lines = prep.lines.filter((l) => l.startsWith(`${id}: `));
  assert.equal(lines.length, 1, prep.lines.join('\n'));
  return lines[0];
};
const land = (p, ids, actor = COORD) => {
  const prep = lanePrep(p.project, ids);
  assert.equal(prep.ok, true, prep.lines.join('\n'));
  const checked = laneCheck(p.project);
  assert.equal(checked.ok, true, checked.lines.join('\n'));
  laneLand(p.project, { actor });
  return prep;
};

test('a task starts on the reviewed branch of the task it waits for, and a later claim keeps that start', () => {
  const p = waiting(), start = branchHead(p, FIRST);
  const plain = task(p.project, ['claim', NEXT], { as: W3, fail: true });
  assert.match(plain, /dependency DH-1 is VERIFY/);
  assert.match(plain, /hb task claim DH-3 --on DH-1 --as codex:w3/);
  assert.equal(branchHead(p, NEXT), null);

  claimOn(p);
  let s = status(p);
  assert.deepEqual([s.stage, branchHead(p, NEXT), s.batchBaseline, s.claim.baseline], ['IMPLEMENTING', start, start, start]);
  assert.equal(receipts(p, NEXT, 'claim').at(-1).on, FIRST);
  assert.deepEqual(s.startedOn, { task: FIRST, commit: start, ownRange: true });

  // The claimant renews the claim without the option.
  task(p.project, ['claim', NEXT], { as: W3 });
  assert.deepEqual([receipts(p, NEXT, 'claim').at(-1).on, status(p).claim.baseline], [FIRST, start]);

  // After its own work, a release and a newer reviewed commit on the first task, a new claim keeps branch and start.
  const work = commitOnTaskBranch(p.project, NEXT, 'src/dh-3/DH-3.txt');
  git(p.project, 'checkout', '-q', 'main');
  task(p.project, ['release', NEXT, '--reason', 'another worker goes on'], { as: W3 });
  commitFiles(p, FIRST, { 'src/dh-1/more.txt': 'more\n' });
  review(p, FIRST, W1);
  approveAgain(p, NEXT);
  claimOn(p, NEXT, FIRST, { as: 'codex:w4' });
  s = status(p);
  assert.deepEqual([s.claim.actor.id, branchHead(p, NEXT), s.batchBaseline, s.claim.baseline], ['codex:w4', work, start, start]);
});

test('a branch without work of its own moves to the reviewed branch, and one with other work is refused', () => {
  const p = waiting(), start = branchHead(p, FIRST);
  git(p.project, 'push', '-q', 'origin', `origin/main:refs/heads/hb/task/${NEXT}`);
  claimOn(p);
  assert.deepEqual([branchHead(p, NEXT), status(p).claim.baseline], [start, start]);

  const other = waiting();
  const own = commitFiles(other, NEXT, { 'src/dh-3/own.txt': 'own\n' }, 'origin/main');
  assert.match(claimOn(other, NEXT, FIRST, { fail: true }), /hb\/task\/DH-3 .*commits of its own.*DH-1.*nothing was claimed/);
  assert.deepEqual([branchHead(other, NEXT), status(other).claim], [own, null]);
});

test('each start that is not allowed is refused with its own cause and leaves no claim and no branch', () => {
  const rows = [
    ['a first task that is not reviewed', (p) => { commitFiles(p, FIRST, { 'src/dh-1/more.txt': 'more\n' }); }, /DH-1 is at REVIEW/],
    ['a paused first task', (p) => { task(p.project, ['pause', FIRST, '--reason', 'wait'], { as: COORD }); }, /DH-1 is paused/],
    ['a parent task', (p) => { link(p.project, 'DH-2', FIRST); }, /DH-1 is a parent task/],
    ['a second task that has not landed', (p) => { ready(p, 'DH-4', { dependencies: '[DH-1, DH-2]' }); return ['DH-4', FIRST]; }, /DH-4 .*dependency DH-2 is VERIFY/],
    ['a first task that was started early itself', (p) => {
      claimOn(p);
      advance(p.project, NEXT, 'VERIFY');
      ready(p, 'DH-4', { dependencies: '[DH-3]' });
      return ['DH-4', NEXT];
    }, /DH-3 was itself started on DH-1, which has not landed/],
    ['a task that is no dependency', () => [NEXT, 'DH-2'], /DH-2 is no dependency of DH-3.*DH-3 depends on DH-1; run hb task claim DH-3 --on DH-1/],
    ['another harness release', (p) => { commitFiles(p, FIRST, { '.harness/ledger.json': '{"release":"rel-0","files":{}}\n' }); review(p, FIRST, W1); }, /harness release rel-0.*main/, (p, refused) => {
      // The commands it names, for the first task's coordinator and then for the claimant, work as printed (DH-3087).
      const printed = (command) => new RegExp(`^ *hb ${command}$`, 'm').exec(refused)?.[1] ?? assert.fail(`no line hb ${command} in: ${refused}`);
      assert.match(refused, /claude:coord, the coordinator of DH-1/);
      printed('lane (check)');
      land(p, printed('lane prep (.+)').split(' '), printed('lane land --as (\\S+)'));
      task(p.project, printed('task (claim DH-3 --as codex:w3)').split(' '));
      assert.deepEqual([status(p).claim.actor.id, status(p).stage], [W3, 'IMPLEMENTING']);
    }],
    ['another integration branch', (p) => {
      git(p.project, 'push', '-q', 'origin', 'main:refs/heads/release');
      ready(p, 'DH-4', { dependencies: '[DH-1]', baseline: 'release', integration: 'release' });
      return ['DH-4', FIRST];
    }, /DH-1 lands on main and DH-4 on release/],
  ];
  for (const [name, change, cause, goOn] of rows) {
    const p = waiting();
    const [id, first] = change(p) ?? [NEXT, FIRST];
    const refused = claimOn(p, id, first, { fail: true });
    assert.match(refused, cause, name);
    assert.match(refused, /nothing was claimed/, name);
    assert.deepEqual([status(p, id).claim, branchHead(p, id)], [null, null], name);
    goOn?.(p, refused);
  }
});

test('the task waits again while the first one is not reviewed, and an older hb shows it as waiting', async () => {
  const p = reviewed();
  assert.equal(stageOf(p.project, NEXT), 'VERIFY');
  const head = branchHead(p, NEXT);
  commitFiles(p, FIRST, { 'src/dh-1/more.txt': 'more\n' });
  const s = status(p);
  assert.deepEqual([s.stage, s.claim.actor.id, branchHead(p, NEXT)], ['READY', W3, head]);
  assert.deepEqual(reasons(p, 'IMPLEMENTING'), ['dependency DH-1 is REVIEW']);
  review(p, FIRST, W1);
  assert.equal(stageOf(p.project, NEXT), 'VERIFY');

  // The task script of the release before this change reads the same ledger and sees a plain claim that waits.
  const cwd = fileURLToPath(new URL('..', import.meta.url)), previous = tmp();
  extractGitTree(cwd, historicalRevision(cwd, { original: 'fce8267ce7013e73a1fe97f382dc99b3097f0d9c', timestamp: 1798100732, subject: 'Activate Hornbook 0.12.747 for one reviewed repair',
    pins: { '.hornbook/bin': 'a45fc34f6cb9ee4f5c4d3822b2486035e3c049be' } }), '.hornbook/bin', previous);
  const { runSync } = await import(pathToFileURL(path.join(previous, '.hornbook/bin/task.mjs')));
  const old = (...args) => {
    const r = runSync(args, { project: p.project, cwd: p.project, env: { ...process.env, HB_FETCH_WINDOW: '0' } });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout;
  };
  const seen = JSON.parse(old('status', NEXT, '--json'));
  assert.deepEqual([seen.stage, seen.claim.actor.id, seen.gates.find((g) => g.into === 'IMPLEMENTING').reasons], ['READY', W3, ['dependency DH-1 is VERIFY']]);
  old('verify');
});

test('the second task never lands before the first, and both land in one lane', () => {
  const p = reviewed();
  const alone = lanePrep(p.project, [NEXT]);
  assert.deepEqual([alone.ok, alone.steps.length], [false, 0]);
  assert.match(lineOf(alone), /left out: .*DH-1, which is at VERIFY and has not landed/);
  const both = land(p, [FIRST, NEXT]);
  assert.deepEqual(both.steps.map((s) => [s.task, s.samePatch]), [[FIRST, true], [NEXT, true]]);
  assert.deepEqual([stageOf(p.project, FIRST), stageOf(p.project, NEXT)], ['ACCEPTANCE', 'ACCEPTANCE']);
});

test('after the first task landed as one squashed commit, the second lands without a recheck', () => {
  const p = reviewed();
  advance(p.project, FIRST, 'ACCEPTANCE');
  const prep = land(p, [NEXT]);
  assert.match(lineOf(prep), /the patch is the reviewed one/);
  assert.equal(stageOf(p.project, NEXT), 'ACCEPTANCE');
  assert.deepEqual(receipts(p, NEXT, 'recheck'), []);
});

test('when the first task landed from a rewritten branch, the second is left out and is built again by the steps the line names', () => {
  const p = reviewed(), start = status(p).claim.baseline;
  // The rewritten branch no longer adds old.txt, which the second task's branch still holds.
  commitFiles(p, FIRST, { 'src/dh-1/DH-1.txt': 'one\n' }, 'origin/main');
  review(p, FIRST, W1);
  advance(p.project, FIRST, 'ACCEPTANCE');
  assert.equal(stageOf(p.project, NEXT), 'VERIFY');
  const prep = lanePrep(p.project, [NEXT]);
  assert.deepEqual([prep.ok, prep.steps.length], [false, 0]);
  const line = lineOf(prep);
  assert.match(line, new RegExp(`left out: .*${start.slice(0, 12)}.*DH-1`));
  for (const step of [/hb task scope-change DH-3 --reason .* --regrill/, /a person removes .*hb\/task\/DH-3/, /hb task ready DH-3/, /hb task claim DH-3/, /close DH-3 and file its text again as a new task/]) assert.match(line, step);

  task(p.project, ['scope-change', NEXT, '--reason', 'build again', '--regrill'], { as: 'human:robert' });
  git(p.project, 'push', '-q', 'origin', '--delete', `hb/task/${NEXT}`);
  approveAgain(p, NEXT);
  task(p.project, ['claim', NEXT], { as: W3 });
  const s = status(p);
  assert.deepEqual([s.stage, branchHead(p, NEXT), s.batchBaseline, receipts(p, NEXT, 'claim').at(-1).on], ['IMPLEMENTING', originMain(p), originMain(p), undefined]);
});

test('when the first task is closed, the second waits and its status says how to go on', () => {
  const p = started();
  commitFiles(p, NEXT, { 'src/dh-3/DH-3.txt': 'three\n' });
  task(p.project, ['release', FIRST, '--reason', 'not needed'], { as: W1 });
  task(p.project, ['close', FIRST, '--kind', 'obsolete', '--reason', 'not needed'], { as: 'human:robert' });
  assert.equal(stageOf(p.project, NEXT), 'READY');
  const [reason] = reasons(p, 'IMPLEMENTING');
  assert.match(reason, /^dependency DH-1 is CLOSED/);
  assert.match(reason, /hb task override DH-3 --dependency DH-1/);
  assert.match(reason, /hb task scope-change DH-3 --reason .* --regrill/);
  task(p.project, ['override', NEXT, '--dependency', FIRST, '--reason', 'its code is wanted here'], { as: COORD });
  assert.equal(stageOf(p.project, NEXT), 'REVIEW');
});

test('the small-change check of the second task reads its own change only', () => {
  const p = waiting();
  task(p.project, ['set', 'fastLane', '{"enabled":true}'], { as: 'human:robert' });
  task(p.project, ['fast-lane', NEXT, '--attest', 'observable'], { as: COORD });
  claimOn(p);
  const start = branchHead(p, FIRST);
  commitFiles(p, NEXT, { 'src/dh-3/DH-3.txt': 'three\n' });
  review(p, NEXT, W3);
  const { fastLane } = status(p);
  assert.equal(fastLane.base, start);
  const { source, support } = task(p.project, ['fast-lane-diff', NEXT, '--json'], { as: COORD });
  assert.equal(source.files + support.files, 1);
});

test('in a project whose tasks live on a private remote, a claim from a linked worktree starts there and leaves origin alone', () => {
  const { root, project, remote: origin } = makeProject(), store = path.join(root, 'private.git');
  git(root, 'init', '-q', '--bare', '-b', 'main', store);
  git(project, 'remote', 'add', 'hb-private', store.split(path.sep).join('/'));
  git(project, 'push', '-q', 'hb-private', 'main');
  writeJsonFile(project, 'hornbook.json', { name: 'private-tasks', version: '1.0.0', checks: 'none', workflowRemote: 'hb-private' });
  task(project, ['init', '--prefix', 'DH', '--json'], { as: COORD });
  // Both remotes hold a branch of the first task; only the private one is its reviewed head.
  const p = { project, remote: store };
  ready(p, FIRST, {});
  task(project, ['claim', FIRST], { as: W1 });
  git(project, 'checkout', '-q', '-b', 'work', git(store, 'rev-parse', `refs/heads/hb/task/${FIRST}`));
  fs.writeFileSync(path.join(project, 'first.txt'), 'one\n');
  git(project, 'add', 'first.txt');
  git(project, 'commit', '-qm', 'first');
  git(project, 'push', '-q', 'hb-private', `HEAD:refs/heads/hb/task/${FIRST}`);
  git(project, 'push', '-q', 'origin', `main:refs/heads/hb/task/${FIRST}`);
  git(project, 'checkout', '-q', 'main');
  review(p, FIRST, W1);
  ready(p, 'DH-2', { dependencies: `[${FIRST}]` });
  const worktree = path.join(root, 'linked');
  git(project, 'worktree', 'add', '-q', '--detach', worktree, 'main');
  task(worktree, ['claim', 'DH-2', '--on', FIRST], { as: W3 });
  const start = branchHead(p, FIRST), s = status(p, 'DH-2');
  assert.deepEqual([s.stage, s.claim.baseline, branchHead(p, 'DH-2'), s.startedOn.ownRange], ['IMPLEMENTING', start, start, true]);
  assert.equal(git(origin, 'for-each-ref', '--format=%(refname)', 'refs/heads/hb/task/DH-2'), '');
});
