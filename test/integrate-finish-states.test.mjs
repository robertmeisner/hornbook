// DH-3008: every way a landing can stop halfway, or be asked for again when it is done. Four landings are prepared once
// (stopped at a failing check, done, killed before its push, killed after it) and put back before each case, which changes
// one fact and then finishes, reconciles or closes the run (fixture evidence only). The landings that test the way itself
// are in integrate-finish, -pins, -recovery and -recovery-2.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { closeIntegrate, finishIntegrate } from '../src/integrate.mjs';
import { statePath } from '../src/names.mjs';
import { commitOnTaskBranch, git, task, tmp, writeJsonFile } from './backlog-helpers.mjs';
import { check, COORD, fixture, hb, integrate, journal, journalDir, journalFiles, moveTaskIn, originMain, otherClone, refusal, untilSupervisorsEnd, useArchon, verifies } from './integrate-helpers.mjs';
import { killed, lockFile, worktreeOf } from './integrate-recovery-helpers.mjs';
import { preparedOnce } from './rewind.mjs';

const kept = (prepare) => preparedOnce(prepare, {
  folders: ({ st }) => [st.state],
  env: ['HB_HOME', 'FAKE_ARCHON_STATE', 'FAKE_CHECK_COUNTER', 'FAKE_CHECK_FAIL', 'NODE_OPTIONS'],
});
// The run writes a passing result of its own, which the host must ignore: here, and when a case finishes the run.
const stopped = kept(async () => {
  const p = fixture(), st = useArchon(p, 'forged-checks'), before = originMain(p);
  process.env.FAKE_CHECK_FAIL = '1';
  assert.equal(await refusal(integrate(p)), 'check-failed');
  delete process.env.FAKE_CHECK_FAIL;
  const run = journalFiles(p)[0].replace('.json', ''), j = journal(p, run);
  assert.deepEqual([j.phase, j.refusal.code, j.refusal.kind, j.refusal.from], ['refused', 'check-failed', 'retry', 'checked']);
  assert.equal(j.hostChecks[0].exitCode, 4);
  assert.deepEqual([originMain(p), verifies(p).length, st.checksRun()], [before, 0, 1]);
  return { p, st, run, before };
});
const done = kept(async () => {
  const p = fixture(), st = useArchon(p), r = await integrate(p);
  return { p, st, run: r.run, candidate: r.recorded.candidate };
});
// Only this launch starts a detached supervisor, which must have ended before the folders are copied.
const killedAt = (point) => kept(async () => {
  const p = fixture(), state = { p, ...killed(p, point) };
  await untilSupervisorsEnd(state.st, () => {});
  return state;
});
const beforePush = killedAt('before-push'), afterPush = killedAt('after-push');

const journalFile = ({ p, run }) => path.join(journalDir(p), `${run}.json`);
const edit = (s, change) => fs.writeFileSync(journalFile(s), JSON.stringify({ ...journal(s.p, s.run), ...change }, null, 2));
const setStatus = ({ st, run }, status) => {
  const file = path.join(st.state, 'db.json'), db = JSON.parse(fs.readFileSync(file, 'utf8'));
  db.details[run].status = status;
  fs.writeFileSync(file, JSON.stringify(db));
};
const setChecks = ({ p }, checks) => fs.writeFileSync(path.join(p.project, '.harness/releases/test/archon/hornbook/.shared/checks.json'), JSON.stringify(checks));
const finish = (s, actor = COORD, opts) => check(s.p, s.run, actor, opts);
// finishIntegrate itself, so the case does not wait out settle() for a run that never ends.
const finishNow = async (s) => finishIntegrate(s.p.project, s.run, COORD);
const close = async (s, actor = COORD) => closeIntegrate(s.p.project, s.run, actor);
const finishes = async (s, opts) => {
  const r = await finish(s, COORD, opts);
  assert.equal(r.recorded.status, 'ACCEPTANCE');
  assert.deepEqual([originMain(s.p), verifies(s.p).length], [journal(s.p, s.run).candidate, 1]);
  return r;
};

// One real start each: only that shows what the command line passes on.
const CHECK = (run) => ['--check', run, '--close'];
const HB_CLOSE = [
  ['while the run still goes', (s) => setStatus(s, 'running'), CHECK, /\[run-active\]/],
  ['together with --reconcile', () => {}, (run) => [...CHECK(run), '--reconcile'], /--close and --reconcile are different recoveries/],
  ['without --check', () => {}, () => ['hornbook-integrate', '--task', 'DH-1', '--close'], /--close goes with --check/],
];
for (const [name, change, args, said] of HB_CLOSE) {
  test(`stopped, refused: hb --close ${name}`, async () => {
    const s = await stopped(), saved = fs.readFileSync(journalFile(s), 'utf8');
    change(s);
    const r = hb(s.p, ['run', ...args(s.run), '--as', COORD]);
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, said);
    assert.equal(fs.readFileSync(journalFile(s), 'utf8'), saved, 'the journal stays as it was');
    assert.deepEqual([journalFiles(s.p), originMain(s.p), verifies(s.p).length], [[`${s.run}.json`], s.before, 0]);
  });
}

test('stopped: a run still going is refused, retryably and without a verdict, and finishes once it has ended', async () => {
  const s = await stopped();
  setStatus(s, 'running');
  assert.equal(await refusal(finishNow(s)), 'run-active');
  const { refusal: r } = journal(s.p, s.run);
  assert.deepEqual([r.kind, r.from, s.st.checksRun(), verifies(s.p).length], ['retry', 'checked', 1, 0]);
  setStatus(s, 'completed');
  await finishes(s);
});
test('stopped: a held lock refuses without touching the journal; the open run blocks a new launch and finishes once the lock is gone', async () => {
  const s = await stopped(), lock = lockFile(s.p), saved = fs.readFileSync(journalFile(s), 'utf8');
  fs.mkdirSync(path.dirname(lock), { recursive: true });
  fs.writeFileSync(lock, JSON.stringify({ pid: process.pid, host: os.hostname(), at: 'now' }));
  assert.equal(await refusal(finish(s)), 'lock-held');
  assert.equal(fs.readFileSync(journalFile(s), 'utf8'), saved);
  fs.rmSync(lock);
  assert.equal(await refusal(integrate(s.p)), 'run-unfinished');
  await finishes(s);
  assert.equal(s.st.checksRun(), 2);
});
test('stopped, goes on: the retry passes once the check is fixed, whatever result the run wrote itself', async () => {
  const s = await stopped();
  await finishes(s);
  assert.equal(s.st.checksRun(), 2);
});
test('stopped, goes on: an unrelated ledger advance does not block', async () => {
  const s = await stopped();
  task(s.p.project, ['new', 'Unrelated'], { as: COORD });
  await finishes(s);
});
test('stopped: a moved target is refused for good without another check, and a new launch lands on the repaired main', async () => {
  const s = await stopped(), { project } = s.p;
  fs.writeFileSync(path.join(project, 'repair.txt'), 'repaired\n');
  git(project, 'add', 'repair.txt');
  git(project, 'commit', '-qm', 'repair main');
  git(project, 'push', '-q', 'origin', 'main');
  const moved = originMain(s.p);
  assert.notEqual(moved, s.before);
  assert.equal(await refusal(finish(s)), 'target-moved');
  assert.deepEqual([journal(s.p, s.run).refusal.kind, originMain(s.p), verifies(s.p).length], ['final', moved, 0]);
  assert.equal(s.st.checksRun(), 1, 'the old attempt ran a check');
  assert.equal((await integrate(s.p)).recorded.status, 'ACCEPTANCE');
  assert.equal(s.st.checksRun(), 2);
});
test('stopped, goes on: a push the origin rejects is retried once the origin accepts it', async () => {
  const s = await stopped(), hook = path.join(s.p.remote, 'hooks', 'pre-receive');
  fs.writeFileSync(hook, '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  assert.equal(await refusal(finish(s)), 'push-failed');
  const j = journal(s.p, s.run);
  assert.deepEqual([j.phase, j.refusal.kind, j.refusal.from, originMain(s.p)], ['refused', 'retry', 'intent', s.before]);
  fs.rmSync(hook);
  await finishes(s);
});
test('stopped: hb --close by the launch actor closes it once, and then the task is launched again', async () => {
  const s = await stopped(), { p, run } = s;
  const closed = hb(p, ['run', '--check', run, '--as', COORD, '--close']);
  assert.equal(closed.status, 0, closed.stderr);
  assert.match(closed.stdout, /checked/);
  const j = journal(p, run);
  assert.deepEqual([j.phase, j.refusal.code, j.refusal.kind, j.refusal.from], ['refused', 'closed', 'final', 'checked']);
  assert.equal(await refusal(close(s)), 'already-finished');
  assert.deepEqual([originMain(p), verifies(p).length], [s.before, 0]);
  const r = await integrate(p);
  assert.equal(r.recorded.status, 'ACCEPTANCE');
  assert.deepEqual([originMain(p), verifies(p).length], [journal(p, r.run).candidate, 1]);
});
// DH-1344: the task's coordinator or PO, as the ledger names them, closes what an earlier coordinator launched.
test('stopped: the coordinator the ledger names closes it for another launch actor', async () => {
  const s = await stopped();
  edit(s, { actor: 'claude:old-coord' });
  assert.equal((await close(s)).closedAt, 'checked');
  const j = journal(s.p, s.run);
  assert.deepEqual([j.refusal.code, j.refusal.kind, j.actor], ['closed', 'final', 'claude:old-coord']);
  assert.match(j.refusal.message, /^closed by claude:coord at checked;/);
  assert.deepEqual([originMain(s.p), verifies(s.p).length], [s.before, 0]);
});
test('stopped: a route refusal leaves it open for closing', async () => {
  const s = await stopped();
  fs.writeFileSync(path.join(s.p.project, 'harness.json'), '{ invalid');
  await assert.rejects(finish(s), /workflowRemote routing refused.*invalid JSON/);
  assert.equal(journal(s.p, s.run).intent, null);
  assert.equal((await close(s)).closedAt, 'checked');
  assert.deepEqual([originMain(s.p), verifies(s.p).length], [s.before, 0]);
});

// The one fact that changes, the refusal's code, its kind in the journal (null: the journal stays as it is), the call.
const REFUSED = [
  ['another authorized actor finishes it', () => {}, 'wrong-actor', 'retry', (s) => finish(s, 'human:robert')],
  // The journal is an index: rewriting its actor does not change the message Archon recorded for the run.
  ['the journal names another actor, who finishes it', (s) => edit(s, { actor: 'human:robert' }), 'run-mismatch', 'final', (s) => finish(s, 'human:robert')],
  ['the journal holds another message', (s) => edit(s, { message: `${journal(s.p, s.run).message} edited` }), 'run-mismatch', 'final'],
  ['another release is active', ({ p }) => {
    const releases = path.join(p.project, '.harness/releases'), file = path.join(releases, 'test-2/release.json');
    fs.cpSync(path.join(releases, 'test'), path.join(releases, 'test-2'), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, 'utf8')), id: 'test-2' }));
    fs.writeFileSync(path.join(p.project, '.harness/active.json'), JSON.stringify({ release: 'test-2' }));
  }, 'release-changed', 'final'],
  ['the release holds other checks', (s) => setChecks(s, { test: 'node -e ""' }), 'checks-altered', 'final'],
  ...['', '   '].map((command) => [`the host check is ${JSON.stringify(command)}`, (s) => {
    edit(s, { checks: { test: command } });
    setChecks(s, { test: command });
  }, 'no-checks', 'final']),
  // This clone fetches just before, so a read that reuses that fetch would still see DH-1 as it was at launch.
  ['another clone moved the task', ({ p }) => {
    const other = otherClone(p);
    task(p.project, ['status', 'DH-1', '--json'], { env: { HB_FETCH_WINDOW: '0' } });
    assert.equal(moveTaskIn(other).status, 0);
  }, 'task-changed', 'final'],
  // A new commit on the task branch, rechecked by a reviewer: the task stays at VERIFY with another reviewed head.
  ['the reviewed head changed', ({ p }) => {
    const head = commitOnTaskBranch(p.project, 'DH-1', 'src/dh-1/DH-1.txt');
    task(p.project, ['record', 'DH-1', 'recheck', '--file', writeJsonFile(tmp(), 'r.json', { subject: 'code', head, findings: [] })], { as: 'claude:reviewer' });
    assert.equal(task(p.project, ['status', 'DH-1', '--json']).stage, 'VERIFY');
  }, 'task-changed', 'final', undefined, /reviewedHead/],
  ['a stranger closes it', () => {}, 'wrong-actor', null, (s) => close(s, 'claude:other')],
  ['a stranger closes it for another launch actor', (s) => edit(s, { actor: 'claude:old-coord' }), 'wrong-actor', null, (s) => close(s, 'claude:other')],
  // A task script that fails stands in for a ledger that cannot be read. Last: once a script was changed, every read of
  // the ledger in this process starts Node (src/task-reads.mjs).
  ['the coordinator closes it for another launch actor, but the ledger cannot be read', (s) => {
    edit(s, { actor: 'claude:old-coord' });
    fs.writeFileSync(statePath(s.p.project, 'bin/task.mjs'), "console.error('origin cannot be reached'); process.exit(1);\n");
  }, 'ledger-unreadable', null, close],
];
for (const [name, change, code, kind, act = finish, message = /./] of REFUSED) {
  test(`stopped, refused: ${name}`, async () => {
    const s = await stopped();
    change(s);
    const saved = fs.readFileSync(journalFile(s), 'utf8');
    assert.equal(await refusal(act(s)), code);
    if (kind === null) assert.equal(fs.readFileSync(journalFile(s), 'utf8'), saved, 'the journal stays as it was');
    else {
      const { refusal: r } = journal(s.p, s.run);
      assert.deepEqual([r.code, r.kind, r.from], [code, kind, 'checked']);
      assert.match(r.message, message);
    }
    if (kind === 'final') assert.equal(await refusal(act(s)), code, 'refused for good');
    // The task is compared again after the checks, so there the host check ran once more.
    assert.deepEqual([originMain(s.p), s.st.checksRun()], [s.before, code === 'task-changed' ? 2 : 1]);
    if (code !== 'ledger-unreadable') assert.equal(verifies(s.p).length, 0);
  });
}

const DONE = [
  ['its journal is gone', (s) => fs.rmSync(journalFile(s)), 'no-journal'],
  ['its candidate was moved off the pinned ref', ({ p, run }) => git(p.project, 'update-ref', `refs/hb/integrate/${run}`, journal(p, run).reviewedHead), 'candidate-changed', 'final'],
  ['its candidate has left the target', ({ p, candidate }) => git(p.project, 'push', '-q', '--force', 'origin', `${candidate}~1:refs/heads/main`), 'not-contained', 'hold'],
  // A run that was never ambiguous has no window to reconcile.
  ['a reconcile has no window', () => {}, 'no-reconcile-window', undefined, { reconcile: true }],
];
for (const [name, change, code, kind, opts] of DONE) {
  test(`done, refused: ${name}`, async () => {
    const s = await done();
    change(s);
    const main = originMain(s.p);
    assert.equal(main === s.candidate, code !== 'not-contained');
    assert.equal(await refusal(finish(s, COORD, opts)), code);
    if (kind) assert.equal(journal(s.p, s.run).refusal.kind, kind);
    else if (code !== 'no-journal') assert.equal(journal(s.p, s.run).phase, 'done');
    assert.deepEqual([originMain(s.p), verifies(s.p).length], [main, 1]);
  });
}

test('killed before the push: the next check takes over the dead lock, pushes and records once', async () => {
  const s = await beforePush();
  assert.equal(originMain(s.p), s.j.target);
  await finishes(s);
  assert.equal(originMain(s.p), s.j.candidate);
  assert.equal(fs.existsSync(lockFile(s.p)), false);
});
test('killed before the push: past its intent it cannot be closed', async () => {
  const s = await beforePush(), saved = fs.readFileSync(journalFile(s), 'utf8');
  assert.equal(await refusal(close(s)), 'close-refused');
  assert.equal(fs.readFileSync(journalFile(s), 'utf8'), saved);
  assert.equal(s.j.intent.from, s.j.target);
  assert.deepEqual([originMain(s.p), verifies(s.p).length], [s.j.target, 0]);
});
test('killed before the push: a phase edited by hand is no proof of a push', async () => {
  const s = await beforePush();
  edit(s, { phase: 'pushed' });
  assert.equal(await refusal(finish(s)), 'ambiguous-update');
  assert.deepEqual([originMain(s.p), verifies(s.p).length], [s.j.target, 0]);
});

const PUSHED_BY = [
  ['another clone', beforePush, ({ p, run, j }) => {
    const other = otherClone(p);
    git(other, 'fetch', '-q', p.project, `refs/hb/integrate/${run}`);
    git(other, 'push', '-q', 'origin', `${j.candidate}:refs/heads/main`);
  }],
  // git writes "update by push" to refs/remotes/origin/main, which a reflog check would accept.
  ['another process of this clone', beforePush, ({ p, j }) => {
    git(p.project, 'push', '-q', 'origin', `${j.candidate}:refs/heads/main`);
    assert.match(git(p.project, 'reflog', 'show', '--format=%gs', 'refs/remotes/origin/main'), /update by push/);
  }],
  ['the killed run itself', afterPush, () => {}],
];
for (const [who, state, push] of PUSHED_BY) {
  test(`killed, and ${who} pushed the candidate: only a reconcile by the launch actor finishes it, once`, async () => {
    const s = await state(), { p, run, j } = s;
    push(s);
    assert.equal(originMain(p), j.candidate);
    assert.equal(await refusal(finish(s)), 'ambiguous-update');
    assert.deepEqual([journal(p, run).refusal.kind, journal(p, run).refusal.from, verifies(p).length], ['hold', 'intent', 0]);
    assert.equal(await refusal(finish(s, 'claude:other', { reconcile: true })), 'wrong-actor');
    const r = await finishes(s, { reconcile: true });
    assert.deepEqual([r.recorded.reconciled, journal(p, run).pushProof, originMain(p)], [true, null, j.candidate]);
    assert.deepEqual(verifies(p).map((v) => [v.reconciled, v.integrated]), [[true, j.candidate]]);
    if (state === beforePush) return; // what follows does not depend on who pushed
    assert.equal(await refusal(finish(s, COORD, { reconcile: true })), 'reconciled-already');
    await finishes(s);
  });
}

const NO_WORKTREE = [
  ['the host evidence and the pinned candidate are enough to reconcile', () => {}],
  ['a candidate the host evidence does not back is refused', (s) => edit(s, { candidate: s.j.reviewedHead }), 'evidence-missing'],
  ['missing host evidence is refused', ({ p, run }) => fs.rmSync(path.join(journalDir(p), 'evidence', `${run}.json`)), 'evidence-missing'],
];
for (const [name, change, code] of NO_WORKTREE) {
  test(`killed after the push, worktree gone: ${name}`, async () => {
    const s = await afterPush();
    git(s.p.project, 'worktree', 'remove', '--force', worktreeOf(s.run));
    change(s);
    if (code) assert.equal(await refusal(finish(s, COORD, { reconcile: true })), code);
    else await finishes(s, { reconcile: true });
    assert.equal(originMain(s.p), s.j.candidate);
    assert.deepEqual(verifies(s.p).map((v) => [v.reconciled, v.integrated]), code ? [] : [[true, s.j.candidate]]);
  });
}
