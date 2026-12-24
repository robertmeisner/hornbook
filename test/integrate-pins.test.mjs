// Before it updates the target the host re-reads every pin: permission, task facts, target, release and the patch rules.
// Each case stops a run at a retryable refusal, changes one fact, then finishes with hb run --check (fixture evidence only).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { commitOnTaskBranch, git, task, tmp, writeJsonFile } from './backlog-helpers.mjs';
import { check, COORD, fixture, integrate, journal, journalFiles, originMain, refusal, useArchon, verifies } from './integrate-helpers.mjs';

// Runs until the host check fails on demand, so the run waits at a retryable refusal before any intent.
async function stopped(p, opts) {
  useArchon(p);
  process.env.FAKE_CHECK_FAIL = '1';
  assert.equal(await refusal(integrate(p, undefined, opts)), 'check-failed');
  delete process.env.FAKE_CHECK_FAIL;
  return journalFiles(p)[0].replace('.json', '');
}

function moveMain(p, file, edit) {
  git(p.project, 'checkout', '-q', 'main');
  git(p.project, 'pull', '-q', 'origin', 'main');
  const f = path.join(p.project, file);
  fs.writeFileSync(f, edit(fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : ''));
  git(p.project, 'add', file);
  git(p.project, 'commit', '-qm', `main changes ${file}`);
  git(p.project, 'push', '-q', 'origin', 'main');
}

test('without an integration.allow entry the checks run but the update is refused as permission', async () => {
  const p = fixture({ allow: null });
  const st = useArchon(p);
  const before = originMain(p);
  assert.equal(await refusal(integrate(p)), 'permission');
  const j = journal(p, journalFiles(p)[0].replace('.json', ''));
  assert.deepEqual([j.refusal.code, j.refusal.kind, j.refusal.from, j.permissionAtLaunch.ok], ['permission', 'retry', 'checked', false]);
  assert.match(j.refusal.message, /has no integration\.allow/);
  assert.equal(st.checksRun(), 1);
  // The retry meets the same refusal and reuses the passed checks instead of running them again (DH-697).
  assert.equal(await refusal(check(p, j.run)), 'permission');
  assert.equal(st.checksRun(), 1);
  assert.equal(j.intent, null);
  assert.equal(originMain(p), before);
  assert.equal(verifies(p).length, 0);
});

test('an unrelated ledger advance does not block; a changed reviewed head refuses with task-changed', async () => {
  const p = fixture();
  const run = await stopped(p);
  task(p.project, ['new', 'Unrelated'], { as: 'claude:coord' });
  const r = await check(p, run);
  assert.equal(r.recorded.status, 'ACCEPTANCE');
  const q = fixture();
  const run2 = await stopped(q);
  // A new commit on the task branch, rechecked by a reviewer: the task stays at VERIFY with another reviewed head.
  const head = commitOnTaskBranch(q.project, 'DH-1', 'src/dh-1/DH-1.txt');
  task(q.project, ['record', 'DH-1', 'recheck', '--file', writeJsonFile(tmp(), 'r.json', { subject: 'code', head, findings: [] })], { as: 'claude:reviewer' });
  assert.equal(task(q.project, ['status', 'DH-1', '--json']).stage, 'VERIFY');
  const before = originMain(q);
  assert.equal(await refusal(check(q, run2)), 'task-changed');
  assert.match(journal(q, run2).refusal.message, /reviewedHead/);
  assert.equal(originMain(q), before);
  assert.equal(verifies(q).length, 0);
});

test('a moved target and a changed release each refuse for good', async () => {
  const p = fixture();
  const run = await stopped(p);
  moveMain(p, 'other.txt', () => 'other\n');
  const moved = originMain(p);
  assert.equal(await refusal(check(p, run)), 'target-moved');
  assert.equal(journal(p, run).refusal.kind, 'final');
  assert.equal(originMain(p), moved);
  const q = fixture();
  const run2 = await stopped(q);
  // Another installed release becomes active; the run stays pinned to the first one.
  const releases = path.join(q.project, '.harness/releases');
  fs.cpSync(path.join(releases, 'test'), path.join(releases, 'test-2'), { recursive: true });
  const rel = JSON.parse(fs.readFileSync(path.join(releases, 'test-2/release.json'), 'utf8'));
  fs.writeFileSync(path.join(releases, 'test-2/release.json'), JSON.stringify({ ...rel, id: 'test-2' }));
  fs.writeFileSync(path.join(q.project, '.harness/active.json'), JSON.stringify({ release: 'test-2' }));
  assert.equal(await refusal(check(q, run2)), 'release-changed');
  assert.equal(verifies(p).length + verifies(q).length, 0);
});

test('a repaired main ends the old attempt without another check', async () => {
  const p = fixture();
  const run = await stopped(p);
  const checksRun = () => fs.readFileSync(process.env.FAKE_CHECK_COUNTER, 'utf8').length;
  const before = checksRun();
  moveMain(p, 'repair.txt', () => 'repaired\n');
  assert.equal(await refusal(check(p, run)), 'target-moved');
  assert.equal(checksRun(), before, 'the old attempt ran a check');
  assert.deepEqual([journal(p, run).refusal.kind, verifies(p).length], ['final', 0]);
  // Refused for good, the old attempt leaves the way free for a landing on the repaired main.
  assert.equal((await integrate(p)).recorded.status, 'ACCEPTANCE');
  assert.equal(checksRun(), before + 1);
});

test('a DH-2-like batch whose merged patch differs needs a covering recheck and its adjudication before the update', async () => {
  const p = fixture({ lines: true });
  // main changes a line next to the task's own change after the claim, so the merge is clean but its patch differs.
  moveMain(p, 'lines.txt', (text) => text.replace('line 9\n', 'line nine\n'));
  const st = useArchon(p);
  assert.equal(await refusal(integrate(p)), 'range-differs');
  const run = journalFiles(p)[0].replace('.json', '');
  const j = journal(p, run);
  // The recheck is asked for before the checks are spent on the candidate (DH-697).
  assert.equal(st.checksRun(), 0);
  assert.deepEqual([j.refusal.from, j.hostChecks], ['prepared', []]);
  assert.match(j.refusal.message, /differs from the reviewed one and has no recheck/);
  const candidate = git(p.project, 'rev-parse', `refs/hb/integrate/${run}`);
  assert.equal(candidate, j.candidate);
  assert.ok(j.refusal.message.includes(candidate));
  assert.match(j.refusal.message, /hb task record DH-1 recheck --file/);
  const t = tmp();
  task(p.project, ['record', 'DH-1', 'recheck', '--file', writeJsonFile(t, 'r.json', { subject: 'code', head: candidate, findings: [{ id: 'F1', severity: 'blocker', text: 'check the merged context' }] })], { as: 'claude:reviewer' });
  assert.equal(await refusal(check(p, run)), 'range-differs');
  assert.match(journal(p, run).refusal.message, /unadjudicated material findings in the integration recheck/);
  const recheck = task(p.project, ['history', '--task', 'DH-1', '--json']).history.filter((h) => h.type === 'recheck').at(-1).receipt;
  task(p.project, ['record', 'DH-1', 'adjudication', '--file', writeJsonFile(t, 'a.json', { subject: 'code', dispositions: [{ receipt: recheck, finding: 'F1', disposition: 'accepted', note: 'context only' }] })], { as: 'claude:coord' });
  assert.equal(await refusal(check(p, run)), 'range-differs');
  assert.match(journal(p, run).refusal.message, /independent repair evidence/);
  task(p.project, ['record', 'DH-1', 'adjudication', '--file', writeJsonFile(t, 'a2.json', { subject: 'code', dispositions: [{ receipt: recheck, finding: 'F1', disposition: 'rejected', note: 'context only' }] })], { as: 'claude:coord' });
  const r = await check(p, run);
  assert.equal(r.recorded.status, 'ACCEPTANCE');
  assert.equal(originMain(p), candidate);
  assert.equal(st.checksRun(), 1);
  assert.equal(verifies(p).length, 1);
});

test('Archon\'s record names the launch actor: another authorized actor is refused, even after the journal is edited', async () => {
  const p = fixture();
  const run = await stopped(p);
  const before = originMain(p);
  assert.equal(await refusal(check(p, run, 'human:robert')), 'wrong-actor');
  assert.deepEqual([journal(p, run).refusal.code, journal(p, run).refusal.kind], ['wrong-actor', 'retry']);
  // The journal is an index: rewriting its actor does not change the message Archon recorded for the run.
  const file = path.join(p.project, '.harness/integration', `${run}.json`);
  fs.writeFileSync(file, JSON.stringify({ ...journal(p, run), actor: 'human:robert' }, null, 2));
  assert.equal(await refusal(check(p, run, 'human:robert')), 'run-mismatch');
  assert.equal(originMain(p), before);
  assert.equal(verifies(p).length, 0);
});

test('a release that configures no checks refuses the launch before anything is pinned or updated', async () => {
  const p = fixture();
  useArchon(p);
  fs.writeFileSync(path.join(p.project, '.harness/releases/test/archon/hornbook/.shared/checks.json'), '{}');
  const before = originMain(p);
  let said = '';
  assert.equal(await refusal(integrate(p).catch((e) => { said = e.message; throw e; })), 'no-checks');
  assert.match(said, /finished work cannot land without a check: add a check .*; the finished build is kept/);
  assert.deepEqual(journalFiles(p), []);
  assert.equal(originMain(p), before);
});

test('a DH-2-shaped batch (several commits, a sibling merge, an activation commit) integrates when main moved in another file', async () => {
  const p = fixture({ batch: true });
  moveMain(p, 'unrelated.txt', () => 'main note\n');
  const st = useArchon(p);
  const r = await integrate(p);
  const j = journal(p, r.run);
  assert.equal(r.recorded.status, 'ACCEPTANCE');
  assert.equal(originMain(p), j.candidate);
  assert.deepEqual(git(p.project, 'rev-list', '--parents', '-n', '1', j.candidate).split(' ').slice(1), [j.target, j.reviewedHead]);
  assert.equal(git(p.project, 'show', `${j.candidate}:VERSION`), '0.1.1');
  assert.equal(git(p.project, 'show', `${j.candidate}:src/sibling/S.txt`), 'sibling');
  assert.equal(st.checksRun(), 1);
  assert.equal(verifies(p).length, 1);
});

test('a permission refused for want of an allow entry is retried, but once the entry lands on main the pin moves and the run is refused', async () => {
  const p = fixture({ allow: null });
  useArchon(p);
  assert.equal(await refusal(integrate(p)), 'permission');
  const run = journalFiles(p)[0].replace('.json', '');
  // The permission is read before the intent, so nothing was announced and the journal is refused at checked.
  assert.deepEqual([journal(p, run).phase, journal(p, run).refusal.kind, journal(p, run).refusal.from], ['refused', 'retry', 'checked']);
  moveMain(p, 'harness.json', () => `${JSON.stringify({ name: 'fixture', integration: { allow: [{ target: 'main', actors: [COORD] }] } }, null, 2)}\n`);
  assert.equal(await refusal(check(p, run)), 'target-moved');
  assert.equal(verifies(p).length, 0);
});


test('DH-869 integration retains setup output, reuses intact proof and reruns after loss', async () => {
  const checkSetup = [process.execPath, '-e', 'require("fs").appendFileSync(process.env.FAKE_CHECK_COUNTER+".setup","s");console.log("integration setup")'];
  const p = fixture({ allow: null, checkSetup }), st = useArchon(p);
  const marker = process.env.FAKE_CHECK_COUNTER + '.setup';
  assert.equal(await refusal(integrate(p)), 'permission');
  const j = journal(p, journalFiles(p)[0].replace('.json', ''));
  assert.match(fs.readFileSync(path.join(p.project, j.hostSetup.output), 'utf8'), /integration setup/);
  assert.deepEqual(j.hostChecks[0].setup, j.hostSetup);
  assert.equal(await refusal(check(p, j.run)), 'permission');
  assert.equal(st.checksRun(), 1); assert.equal(fs.readFileSync(marker, 'utf8'), 's');
  fs.rmSync(path.join(p.project, j.hostSetup.output));
  assert.equal(await refusal(check(p, j.run)), 'permission');
  assert.equal(st.checksRun(), 2); assert.equal(fs.readFileSync(marker, 'utf8'), 'ss');
});
