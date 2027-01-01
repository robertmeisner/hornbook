// hb lane end to end (src/lane.mjs): a real backlog with two tasks at VERIFY, a local bare origin and a release whose one
// check is a trivial command. Fixture evidence only. This file keeps the DH-869 lane setup cases and the private-route case.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { git, task, tmp, writeJsonFile } from './backlog-helpers.mjs';
import { fixture as integrateFixture, hb, useArchon } from './integrate-helpers.mjs';
import { clearAbortedMerge, laneCheck, laneDrop, laneLand, lanePrep, laneSplit, laneStatus } from '../src/lane.mjs';
import { targetLock, withLock } from '../src/integrate.mjs';

import { COORD, fixture, originMain, checksRun, receipts, message, untouched, prepared, pushedWithoutRecord } from './lane-fixture.mjs';
import { privateMain, privateRoute, publicHb } from './private-route-fixture.mjs';
import { sealRelease } from './release-fixture.mjs';

// No case here exercises heavy-slot admission, so the check runs without waiting for a slot (docs/testing.md).
process.env.HB_HEAVY_CHECKS = '0';

// The git in use cleans up an aborted merge itself, so the leftovers are made by hand in a repository named as a lane
// worktree is.
test('what an aborted merge left untracked is removed, a directory with its files; any other change stops the lane; only a lane worktree is touched', () => {
  const lane = { id: 'lane-test', worktree: path.join(tmp(), 'hb-lane-test') };
  const d = lane.worktree;
  fs.mkdirSync(d);
  git(d, 'init', '-q');
  fs.writeFileSync(path.join(d, 'a.txt'), 'a\n');
  git(d, 'add', 'a.txt');
  git(d, '-c', 'user.name=t', '-c', 'user.email=t@t.invalid', 'commit', '-qm', 'a');
  fs.writeFileSync(path.join(d, 'x~HEAD'), 'left\n');
  fs.mkdirSync(path.join(d, 'dir/sub'), { recursive: true });
  fs.writeFileSync(path.join(d, 'dir/sub/f.txt'), 'left\n');
  assert.match(message(() => clearAbortedMerge({ ...lane, id: 'lane-other' }, 'DH-9')), /is not the root of the worktree of lane lane-other; nothing is removed/);
  assert.match(message(() => clearAbortedMerge({ id: 'lane-test', worktree: path.join(d, 'dir') }, 'DH-9')), /not the root of the worktree/);
  assert.equal(fs.existsSync(path.join(d, 'x~HEAD')), true);
  assert.deepEqual(clearAbortedMerge(lane, 'DH-9').sort(), ['dir/', 'x~HEAD']);
  assert.equal(git(d, 'status', '--porcelain'), '');
  fs.writeFileSync(path.join(d, 'a.txt'), 'changed\n');
  assert.match(message(() => clearAbortedMerge(lane, 'DH-9')), /DH-9: after its conflicting merge was aborted, the lane worktree .* still differs: .*a\.txt/);
});

test('a changed active release asks for the checks again before a push, even with the same check commands', () => {
  const p = fixture();
  const before = originMain(p);
  prepared(p);
  fs.cpSync(path.join(p.project, '.harness/releases/test'), path.join(p.project, '.harness/releases/test2'), { recursive: true });
  fs.writeFileSync(path.join(p.project, '.harness/active.json'), JSON.stringify({ release: 'test2' }));
  assert.match(message(() => laneLand(p.project, { actor: COORD })), /the active release changed to test2 since the checks ran on test/);
  untouched(p, before);
});

// DH-1103: a clean merge of the integration branch into a task branch at VERIFY, as hb task refresh makes, keeps the review.
// DH-1861: the lane merges that branch head, so the step names it beside the reviewed head.
test('a task at VERIFY whose branch took a clean merge of main joins the lane with its reviewed head, merged from its branch head', () => {
  const p = fixture();
  const { project } = p;
  const reviewed = git(project, 'rev-parse', 'origin/hb/task/DH-1');
  git(project, 'pull', '-q', 'origin', 'main');
  fs.writeFileSync(path.join(project, 'unrelated.txt'), 'unrelated\n');
  git(project, 'add', 'unrelated.txt');
  git(project, 'commit', '-qm', 'unrelated work');
  git(project, 'push', '-q', 'origin', 'main');
  git(project, 'checkout', '-q', '-B', 'refresh', reviewed);
  git(project, 'merge', '-q', '--no-edit', 'main');
  git(project, 'push', '-q', 'origin', 'HEAD:refs/heads/hb/task/DH-1');
  const branchHead = git(project, 'rev-parse', 'HEAD');
  git(project, 'checkout', '-q', 'main');
  const prep = lanePrep(project, ['DH-1']);
  assert.equal(prep.ok, true, prep.lines.join('\n'));
  assert.ok(prep.lines.some((l) => /^DH-1: clean merge; .*the patch is the reviewed one$/.test(l)), prep.lines.join('\n'));
  assert.deepEqual(prep.steps.map((s) => [s.task, s.reviewedHead, s.branchHead, s.samePatch]), [['DH-1', reviewed, branchHead, true]]);
  assert.equal(git(project, 'rev-list', '--parents', '-n', '1', prep.head), `${prep.head} ${originMain(p)} ${branchHead}`);
});

test('a lane whose head origin holds, or whose origin cannot be read, is not dropped; nor is a pushed lane split', () => {
  const p = fixture();
  const prep = prepared(p);
  pushedWithoutRecord(p);
  // Origin moved on past the lane head.
  git(p.project, 'fetch', '-q', 'origin');
  git(p.project, 'checkout', '-q', '-B', 'after', 'origin/main');
  fs.writeFileSync(path.join(p.project, 'later.txt'), 'later\n');
  git(p.project, 'add', 'later.txt');
  git(p.project, 'commit', '-qm', 'a later integration');
  git(p.project, 'push', '-q', 'origin', 'HEAD:refs/heads/main');
  git(p.project, 'checkout', '-q', 'main');
  assert.match(message(() => laneDrop(p.project)), /origin's main holds the merge of DH-1 DH-2 without a verify receipt/);
  const url = git(p.project, 'remote', 'get-url', 'origin');
  git(p.project, 'remote', 'set-url', 'origin', path.join(p.root, 'no-such-remote'));
  try { assert.match(message(() => laneDrop(p.project)), /origin's main cannot be read/); } finally { git(p.project, 'remote', 'set-url', 'origin', url); }
  assert.match(message(() => laneSplit(p.project, ['DH-2'])), /origin's main holds commits of the lane; nothing is split/);
  // land records the receipts; the branch moving on does not lose the lane's head.
  assert.equal(laneLand(p.project, { actor: COORD }).integrated, prep.head);
  assert.deepEqual(['DH-1', 'DH-2'].map((id) => receipts(p, id, 'verify').length), [1, 1]);
});

test('origin\'s integration branch moves between check and land: the landing is refused and nothing is written', () => {
  const p = fixture();
  prepared(p);
  fs.writeFileSync(path.join(p.project, 'other.txt'), 'another integration landed\n');
  git(p.project, 'add', 'other.txt');
  git(p.project, 'commit', '-qm', 'another integration');
  git(p.project, 'push', '-q', 'origin', 'main');
  const moved = originMain(p);
  assert.match(message(() => laneLand(p.project, { actor: COORD })), /origin's main is at [0-9a-f]{12}, the lane starts at [0-9a-f]{12}; nothing is pushed or recorded/);
  untouched(p, moved);
  assert.equal(laneStatus(p.project).pushed, null);
});

test('the coordinator of the first task who is not the second task\'s is refused before any write', () => {
  const p = fixture({ second: 'claude:second' });
  const before = originMain(p);
  prepared(p);
  assert.match(message(() => laneLand(p.project, { actor: COORD })), /claude:coord is not the coordinator \(claude:second\) or PO \(human:robert\) of DH-2; nothing is pushed or recorded/);
  untouched(p, before);
  assert.equal(laneStatus(p.project).pushed, null);
});

test('a second land after a recording whose cleanup failed, or whose process died, records no second receipt, also for a task accepted meanwhile', () => {
  const p = fixture();
  const prep = prepared(p);
  process.env.HB_TEST_LANE_FAIL = 'cleanup';
  let first;
  try { first = laneLand(p.project, { actor: COORD }); } finally { delete process.env.HB_TEST_LANE_FAIL; }
  assert.deepEqual([first.ok, first.cleaned], [true, false]);
  assert.match(first.lines.join('\n'), /landed and recorded, but its worktree and state could not be removed .*hb lane drop/);
  // The lane is marked recorded, so nothing asks for another land.
  const status = laneStatus(p.project);
  assert.ok(status.recorded);
  assert.match(status.next, /^hb lane drop/);
  const one = () => ['DH-1', 'DH-2'].map((id) => receipts(p, id, 'verify').length);
  assert.deepEqual(one(), [1, 1]);
  // As if the process had died right after the ledger write: the lane knows only that it pushed. The owner accepts DH-1.
  const state = path.join(p.project, '.harness/integration/lane/current.json');
  fs.writeFileSync(state, JSON.stringify({ ...JSON.parse(fs.readFileSync(state, 'utf8')), recorded: null }));
  task(p.project, ['accept', 'DH-1', '--channel', 'chat: accepted'], { as: 'human:robert' });
  const second = laneLand(p.project, { actor: COORD });
  assert.deepEqual([second.ok, second.cleaned, second.integrated], [true, true, prep.head]);
  assert.deepEqual(one(), [1, 1]);
  assert.equal(laneStatus(p.project).lane, null);
  assert.equal(originMain(p), prep.head);
});

test('failed checks land nothing; a dropped lane leaves origin and the ledger as they were; a task not at VERIFY is left out', () => {
  const p = fixture();
  const before = originMain(p);
  task(p.project, ['new', 'Task 3'], { as: COORD });
  const prep = lanePrep(p.project, ['DH-1', 'DH-3', 'DH-2']);
  assert.equal(prep.ok, false);
  assert.deepEqual([prep.added, prep.missing], [['DH-1', 'DH-2'], ['DH-3']]);
  assert.match(prep.lines.join('\n'), /DH-3: left out: it is at \w+, not VERIFY/);
  process.env.FAKE_CHECK_FAIL = '1';
  try { assert.equal(laneCheck(p.project).ok, false); } finally { delete process.env.FAKE_CHECK_FAIL; }
  assert.equal(laneStatus(p.project).checks, 'failed');
  assert.match(message(() => laneLand(p.project, { actor: COORD })), /checks did not pass on the lane head/);
  const { worktree } = laneStatus(p.project);
  assert.equal(laneDrop(p.project).ok, true);
  assert.equal(fs.existsSync(worktree), false);
  untouched(p, before);
  assert.match(message(() => laneCheck(p.project)), /this project has no lane/);
});

// Through bin/hb.mjs the lane runs from the host recorded for the active release, as hb run and hb deliver do.
test('hb lane through the CLI: prep, check and land of one task run from the release\'s host', () => {
  const p = integrateFixture();
  useArchon(p);
  const before = originMain(p);
  for (const args of [['lane', 'prep', 'DH-1'], ['lane', 'check'], ['lane', 'land', '--as', COORD]]) {
    const r = hb(p, args);
    assert.equal(r.status, 0, `${args.join(' ')}: ${r.stderr}${r.stdout}`);
  }
  assert.notEqual(originMain(p), before);
  assert.deepEqual(receipts(p, 'DH-1', 'verify').map((v) => [v.integrated, v.batch]), [[originMain(p), ['DH-1']]]);
  assert.match(hb(p, ['lane', 'status']).stdout, /^no lane/);
  assert.equal(hb(p, ['lane', 'land', '--as', COORD, '--recheck-as', 'claude:x']).status, 2);
});


test('DH-869 lane setup evidence controls checks, reuse and landing', () => {
  const p = fixture(), before = originMain(p);
  const prep = lanePrep(p.project, ['DH-1', 'DH-2']);
  const shared = path.join(p.project, '.harness/releases/test/archon/hornbook/.shared');
  const marker = path.join(p.root, 'setup-count');
  const setup = [process.execPath, '-e', `require('fs').appendFileSync(${JSON.stringify(marker)},'s');console.log("setup output")`];
  fs.writeFileSync(path.join(shared, 'check-setup.json'), JSON.stringify(setup));
  sealRelease(path.join(p.project, '.harness/releases/test'));
  const first = laneCheck(p.project);
  assert.equal(first.ok, true, first.lines.join('\n'));
  assert.equal(fs.readFileSync(marker, 'utf8'), 's');
  assert.equal(first.checks[0].setup.exitCode, 0);
  const log = path.join(p.project, first.checks[0].setup.output);
  assert.match(fs.readFileSync(log, 'utf8'), /setup output/);
  assert.equal(laneCheck(p.project).reused, true);
  assert.equal(fs.readFileSync(marker, 'utf8'), 's'); assert.equal(checksRun(p), 1);
  fs.appendFileSync(log, 'corrupt');
  assert.match(message(() => laneLand(p.project, { actor: COORD })), /retained log/);
  assert.equal(originMain(p), before);
  assert.equal(laneCheck(p.project).ok, true);
  assert.equal(fs.readFileSync(marker, 'utf8'), 'ss'); assert.equal(checksRun(p), 2);
  fs.writeFileSync(path.join(shared, 'check-setup.json'), JSON.stringify([...setup, 'changed']));
  assert.equal(laneCheck(p.project).ok, true);
  assert.equal(fs.readFileSync(marker, 'utf8'), 'sss'); assert.equal(checksRun(p), 3);
  assert.equal(laneLand(p.project, { actor: COORD }).integrated, prep.head);
  assert.deepEqual(receipts(p, 'DH-1', 'verify')[0].checks[0].setup.command, [...setup, 'changed']);
});

test('DH-869 lane setup failure and timeout retain output and prevent checks and landing', () => {
  for (const [tag, code, timedOut] of [['failed', 'console.error("setup failed");process.exit(7)', false], ['timeout', 'setInterval(()=>{},1000)', true]]) {
    const p = fixture(), before = originMain(p);
    lanePrep(p.project, ['DH-1', 'DH-2']);
    const shared = path.join(p.project, '.harness/releases/test/archon/hornbook/.shared');
    fs.writeFileSync(path.join(shared, 'check-limit.json'), JSON.stringify({ seconds: timedOut ? 0.2 : 120 }));
    fs.writeFileSync(path.join(shared, 'check-setup.json'), JSON.stringify([process.execPath, '-e', code]));
    sealRelease(path.join(p.project, '.harness/releases/test'));
    const result = laneCheck(p.project);
    assert.equal(result.ok, false, tag);
    assert.equal(checksRun(p), 0);
    const lane = JSON.parse(fs.readFileSync(path.join(p.project, '.harness/integration/lane/current.json')));
    assert.equal(lane.result.setup.timedOut, timedOut);
    assert.ok(fs.existsSync(path.join(p.project, lane.result.setup.output)));
    assert.match(message(() => laneLand(p.project, { actor: COORD })), /checks did not pass/);
    untouched(p, before);
  }
});

// DH-1075: a lane on a private workflow route lands on the private remote: the lane head and the ledger fence move in the
// one leased atomic push hornbook-integrate makes, and the public origin keeps its main.
test('a lane on a private route advances the candidate and the ledger fence in one atomic push to the private remote', () => {
  const p = privateRoute(fixture());
  const log = path.join(p.root, 'pushes.log');
  // Each push the private remote receives: one "<old> <new> <ref>" line per ref, then a blank line.
  fs.writeFileSync(path.join(p.privateRepo, 'hooks/post-receive'), `#!/bin/sh\ncat >> '${log}'\necho >> '${log}'\n`, { mode: 0o755 });
  const [base, publicMain, ledger] = [privateMain(p), originMain(p), git(p.privateRepo, 'rev-parse', 'refs/heads/hb/backlog')];
  const prep = prepared(p);
  assert.equal(prep.steps[0].base, base);
  assert.equal(JSON.parse(fs.readFileSync(path.join(p.project, '.harness/integration/lane/current.json'), 'utf8')).route, p.route.key);
  // The lane and hornbook-integrate hold the same lock of the private target.
  assert.match(message(() => withLock(targetLock(p.project, 'main'), () => laneLand(p.project, { actor: COORD }))), /lock-held/);
  const landed = laneLand(p.project, { actor: COORD });
  assert.deepEqual([landed.integrated, landed.stages], [prep.head, { 'DH-1': 'ACCEPTANCE', 'DH-2': 'ACCEPTANCE' }]);
  const pushes = fs.readFileSync(log, 'utf8').trim().split('\n\n')
    .map((block) => Object.fromEntries(block.split('\n').map((line) => { const [from, to, ref] = line.split(' '); return [ref, { from, to }]; })));
  const landing = pushes.filter((refs) => refs['refs/heads/main']);
  assert.equal(landing.length, 1);
  const [{ 'refs/heads/main': main, 'refs/heads/hb/backlog': fence, ...other }] = landing;
  assert.deepEqual([main, other], [{ from: base, to: prep.head }, {}]);
  assert.deepEqual([fence?.from, git(p.privateRepo, 'rev-parse', `${fence?.to}^`)], [ledger, ledger]);
  assert.match(git(p.privateRepo, 'log', '-1', '--format=%s', fence.to), /^Integration fence [0-9a-f]{16}$/);
  for (const id of ['DH-1', 'DH-2']) assert.equal(receipts(p, id, 'verify')[0].integrated, prep.head);
  assert.deepEqual([privateMain(p), originMain(p), publicHb(p)], [prep.head, publicMain, '']);
});

// DH-1769: hb lane status reads the ledger for the recheck of a differing merge, so it names only what is still missing.
test('lane status asks for the recheck of a differing merge until the recheck of that merge commit is recorded, then names its receipt', () => {
  const p = fixture({ file: 'guide.md' });
  const prep = lanePrep(p.project, ['DH-1', 'DH-2']);
  assert.equal(prep.ok, true, prep.lines.join('\n'));
  const { merge } = prep.steps[1];
  assert.deepEqual(prep.steps.map((s) => [s.task, s.samePatch]), [['DH-1', true], ['DH-2', false]]);
  const lines = () => laneStatus(p.project).lines.join('\n');
  assert.match(lines(), new RegExp(`land needs an independent recheck of the merge commit ${merge} on the ledger`));
  // A recheck of another commit settles nothing.
  task(p.project, ['record', 'DH-2', 'recheck', '--file', writeJsonFile(tmp(), 'r.json', { subject: 'code', head: prep.steps[0].merge, findings: [] })], { as: 'claude:reviewer' });
  assert.match(lines(), /land needs an independent recheck of the merge commit/);
  task(p.project, ['record', 'DH-2', 'recheck', '--file', writeJsonFile(tmp(), 'r.json', { subject: 'code', head: merge, findings: [] })], { as: 'claude:reviewer' });
  const recheck = task(p.project, ['history', '--task', 'DH-2', '--json']).history.filter((h) => h.type === 'recheck').at(-1).receipt;
  const shown = lines();
  assert.doesNotMatch(shown, /needs an independent recheck/);
  assert.match(shown, new RegExp(`the recheck of the merge commit ${merge} is recorded on the ledger: ${recheck.replace(/[.]/g, '\\.')}`));
});
