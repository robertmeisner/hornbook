// hb lane end to end (src/lane.mjs): a real backlog with two tasks at VERIFY, a local bare origin and a release whose one
// check is a trivial command. Fixture evidence only.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test, { before } from 'node:test';
import { git, stageOf, task, tmp, writeJsonFile } from './backlog-helpers.mjs';
import { fixture as integrateFixture, hb, useArchon } from './integrate-helpers.mjs';
import { clearAbortedMerge, laneCheck, laneDrop, laneLand, lanePrep, laneSplit, laneStatus } from '../src/lane.mjs';
import { targetLock, withLock } from '../src/integrate.mjs';

import { COORD, BOTH, fixture, originMain, checksRun, receipts, message, untouched, prepared, pushedWithoutRecord } from './lane-fixture.mjs';
import { privateMain, privateRoute, publicHb } from './private-route-fixture.mjs';

// Build each named lane fixture once before the tests, so the first test that uses one does not pay the build: each test
// still gets its own copy from fixture() (DH-1213).
before(() => {
  for (const opts of [{}, { file: 'guide.md' }, { file: 'app.mjs' }, { file: 'guide.md', third: true }, { third: true }, { file: 'app.mjs', third: true }, { second: 'claude:second' }]) fixture(opts);
});

test('two tasks at VERIFY are prepared, checked once and landed: origin holds the batch head and each task holds a verify receipt naming it', () => {
  const p = fixture();
  const before = originMain(p);
  const prep = lanePrep(p.project, ['DH-1', 'DH-2']);
  assert.equal(prep.ok, true, prep.lines.join('\n'));
  assert.deepEqual(prep.steps.map((s) => [s.task, s.samePatch, s.how]), [['DH-1', true, 'clean merge'], ['DH-2', true, 'clean merge']]);
  const [one, two] = prep.steps;
  // A chain of merge commits in the order given: first parent the lane, second parent the reviewed head.
  assert.deepEqual([one.base, two.base, prep.head], [before, one.merge, two.merge]);
  for (const s of prep.steps) assert.equal(git(p.project, 'rev-list', '--parents', '-n', '1', s.merge), `${s.merge} ${s.base} ${s.reviewedHead}`);
  assert.match(git(p.project, 'log', '-1', '--format=%s', one.merge), /^Integrate DH-1 \([0-9a-f]{12}\)$/);
  assert.equal(laneStatus(p.project).next, 'hb lane check');
  // Nothing lands before the checks ran on the lane head, and only the tasks' coordinator or PO lands.
  assert.match(message(() => laneLand(p.project, { actor: COORD })), /checks have not run on the lane head/);
  const checked = laneCheck(p.project);
  assert.equal(checked.ok, true, checked.lines.join('\n'));
  assert.deepEqual(checked.checks.map((c) => [c.name, c.exitCode, c.candidate]), [['test', 0, prep.head]]);
  assert.equal(laneCheck(p.project).reused, true);
  assert.equal(checksRun(p), 1);
  assert.match(message(() => laneLand(p.project, { actor: 'claude:other' })), /claude:other is not the coordinator \(claude:coord\) or PO \(human:robert\) of DH-1/);
  // A hornbook-integrate finish and a landing lane hold the same lock, so they never move the branch at the same time.
  assert.match(message(() => withLock(targetLock(p.project, 'main'), () => laneLand(p.project, { actor: COORD }))), /lock-held/);
  untouched(p, before);

  const { worktree } = laneStatus(p.project);
  const landed = laneLand(p.project, { actor: COORD });
  assert.deepEqual([landed.integrated, landed.tasks, landed.stages, landed.cleaned], [prep.head, ['DH-1', 'DH-2'], { 'DH-1': 'ACCEPTANCE', 'DH-2': 'ACCEPTANCE' }, true]);
  assert.equal(originMain(p), prep.head);
  for (const s of prep.steps) {
    const [v, ...more] = receipts(p, s.task, 'verify');
    assert.deepEqual(more, []);
    assert.deepEqual([v.integration, v.integrated, v.reviewedHead, v.range, v.actor.id, v.batch], ['main', prep.head, s.reviewedHead, { base: s.base, head: s.merge }, COORD, ['DH-1', 'DH-2']]);
    assert.deepEqual(v.checks.map((c) => [c.name, c.exitCode, c.candidate]), [['test', 0, prep.head]]);
    // The lane never accepts and never records a recheck: the task waits at ACCEPTANCE for its owner.
    assert.equal(stageOf(p.project, s.task), 'ACCEPTANCE');
    assert.deepEqual([receipts(p, s.task, 'owner-decision'), receipts(p, s.task, 'recheck')], [[], []]);
  }
  assert.equal(checksRun(p), 1);
  // The lane is gone, its record stays.
  assert.equal(laneStatus(p.project).lane, null);
  assert.equal(fs.existsSync(path.join(p.project, '.harness/integration/lane', landed.lane, 'lane.json')), true);
  assert.equal(fs.existsSync(worktree), false);
  assert.equal(git(p.project, 'worktree', 'list').includes(worktree), false);
  // DH-1189: the reviewed heads are already on origin/main, yet the REVIEW gate keeps its count, so the stages stay
  // ACCEPTANCE; a rejection back to REVIEW after that real merge stays at REVIEW rather than dropping to IMPLEMENTING.
  for (const s of prep.steps) assert.doesNotThrow(() => git(p.project, 'merge-base', '--is-ancestor', s.reviewedHead, 'origin/main'));
  task(p.project, ['reject', 'DH-1', '--to', 'REVIEW', '--reason', 'more work', '--channel', 'chat: rejected'], { as: 'human:robert' });
  assert.equal(stageOf(p.project, 'DH-1'), 'REVIEW');
});

// DH-969: a build whose first verify ran the afterFix tier owes the whole suite to the lane. The lane reads no build evidence: with no
// proof of its own on the lane head it runs the release's full checks, once, and an afterFix or quick command of the release never runs.
test('a lane head with no proof of its own runs the full tier, never the afterFix tier a build owes the suite after (DH-969)', () => {
  const p = fixture();
  const shared = path.join(p.project, '.harness/releases/test/archon/hornbook/.shared');
  const full = JSON.parse(fs.readFileSync(path.join(shared, 'checks.json'), 'utf8'));
  const marker = path.join(p.root, 'smaller-tier.count');
  const smaller = `"${process.execPath.replaceAll('\\', '/')}" -e "require('fs').appendFileSync('${marker.replaceAll('\\', '/')}', 'x')"`;
  fs.writeFileSync(path.join(shared, 'check-tiers.json'), JSON.stringify({ quick: { test: smaller }, full, afterFix: { test: smaller }, singleTest: ['node', '{test}'] }));
  const prep = lanePrep(p.project, ['DH-1', 'DH-2']);
  assert.equal(prep.ok, true, prep.lines.join('\n'));
  const checked = laneCheck(p.project);
  assert.equal(checked.ok, true, checked.lines.join('\n'));
  assert.deepEqual(checked.checks.map((c) => [c.name, c.command, c.exitCode, c.candidate]), [['test', full.test, 0, prep.head]]);
  assert.equal(checksRun(p), 1);
  assert.equal(fs.existsSync(marker), false, 'a smaller tier ran on the lane head');
  // Only the lane's own passing result for this head is proof: it is kept, and nothing else is run again.
  assert.equal(laneCheck(p.project).reused, true);
  assert.deepEqual([checksRun(p), fs.existsSync(marker)], [1, false]);
});

test('different words of one long line are merged word by word; the batch lands only once the reviewer has recorded a recheck of that merge', () => {
  const p = fixture({ file: 'guide.md' });
  const before = originMain(p);
  const prep = lanePrep(p.project, ['DH-1', 'DH-2']);
  assert.equal(prep.ok, true, prep.lines.join('\n'));
  assert.deepEqual(prep.steps.map((s) => [s.task, s.samePatch, s.how]), [['DH-1', true, 'clean merge'], ['DH-2', false, 'conflict merged word by word: guide.md']]);
  assert.equal(git(p.project, 'show', `${prep.head}:guide.md`), `# Guide\n\n${BOTH}`);
  const { merge } = prep.steps[1];
  const file = path.join(p.project, '.harness/integration/lane', prep.lane, 'recheck-DH-2.txt');
  const material = fs.readFileSync(file, 'utf8');
  assert.ok(material.includes(`the head to recheck: ${merge}`));
  assert.match(material, /--- guide\.md: 1 line\(s\) composed by the merge/);
  // prep and status name the merge commit to recheck and where the material is.
  for (const text of [prep.lines.join('\n'), laneStatus(p.project).lines.join('\n')]) assert.ok(text.includes(`recheck of the merge commit ${merge}`) && text.includes(file), text);
  const checked = laneCheck(p.project);
  assert.equal(checked.ok, true, checked.lines.join('\n'));
  // Without the recheck the ledger refuses the batch before anything is written, naming the task, the commit and the command.
  const refused = message(() => laneLand(p.project, { actor: COORD }));
  assert.match(refused, /nothing is pushed: DH-2: the integrated change differs from the reviewed one and has no recheck/);
  assert.ok(refused.includes(`Its merge commit ${merge} needs an independent recheck`) && refused.includes('hb task record DH-2 recheck --file'), refused);
  untouched(p, before);
  // The reviewer records the recheck under their own name; the lane has no way to record one.
  task(p.project, ['record', 'DH-2', 'recheck', '--file', writeJsonFile(tmp(), 'r.json', { subject: 'code', head: merge, findings: [] })], { as: 'claude:reviewer' });
  const landed = laneLand(p.project, { actor: COORD });
  assert.deepEqual(landed.stages, { 'DH-1': 'ACCEPTANCE', 'DH-2': 'ACCEPTANCE' });
  assert.equal(originMain(p), prep.head);
  assert.deepEqual(receipts(p, 'DH-2', 'recheck').map((r) => [r.head, r.actor.id]), [[merge, 'claude:reviewer']]);
  assert.equal(checksRun(p), 1);
});

test('a conflict in a code file is never merged word by word: the task is left out with a hand-off for its claimant, and the lane goes on', () => {
  const p = fixture({ file: 'app.mjs' });
  const before = originMain(p);
  const prep = lanePrep(p.project, ['DH-1', 'DH-2']);
  assert.equal(prep.ok, false);
  assert.deepEqual([prep.added, prep.missing, prep.conflicts.map((c) => [c.task, c.files])], [['DH-1'], ['DH-2'], [['DH-2', ['app.mjs']]]]);
  const { record } = prep.conflicts[0];
  assert.match(prep.lines.join('\n'), /DH-2: app\.mjs: not a prose file, so it is not merged word by word\nDH-2: left out: app\.mjs conflicts with the lane/);
  assert.ok(prep.lines.join('\n').includes(record));
  // The hand-off holds both sides of the file, the lane commit (and so the task) behind the other side, and the claimant's route.
  const text = fs.readFileSync(record, 'utf8');
  assert.match(text, /^[0-9a-f]+ Integrate DH-1 \(/m);
  assert.match(text, /^\+.*one very long line/m);
  assert.match(text, /^\+.*do not touch/m);
  assert.ok(text.includes('merge --no-edit origin/main') && text.includes('push origin HEAD:hb/task/DH-2') && text.includes('hb run hornbook-recheck --task DH-2 --subject code'), text);
  // The lane holds DH-1 alone and nothing is left half merged.
  const status = laneStatus(p.project);
  assert.deepEqual([status.steps.map((s) => s.task), git(status.worktree, 'status', '--porcelain')], [['DH-1'], '']);
  assert.ok(status.lines.join('\n').includes(`DH-2: left out, app.mjs conflict; hand-off for its claimant: ${record}`));
  assert.equal(laneDrop(p.project).ok, true);
  untouched(p, before);
});

test('failed checks name the failing test and the task whose file it names; hb lane split builds the lane again without it, or with its first half', () => {
  const p = fixture();
  const before = originMain(p);
  lanePrep(p.project, ['DH-1', 'DH-2']);
  process.env.FAKE_CHECK_FAIL = 'src/dh-2/DH-2.txt';
  let failed;
  try { failed = laneCheck(p.project); } finally { delete process.env.FAKE_CHECK_FAIL; }
  assert.deepEqual([failed.ok, failed.suspects], [false, ['DH-2']]);
  assert.match(failed.lines.join('\n'), /not ok 1 - src\/dh-2\/DH-2\.txt[\s\S]*next: hb lane split DH-2 /);
  assert.match(laneStatus(p.project).next, /^hb lane split/);
  for (const advice of [failed.lines.join('\n'), laneStatus(p.project).next]) {
    assert.match(advice, /named tasks.*excluded.*later lane/);
    assert.match(advice, /first half.*rounded up/);
  }
  assert.match(message(() => laneSplit(p.project, ['DH-3'])), /DH-3 is not on the lane/);
  assert.match(message(() => laneSplit(p.project, ['DH-1', 'DH-2'])), /leaves no task/);
  const split = laneSplit(p.project, ['DH-2']);
  assert.deepEqual([split.steps.map((s) => s.task), split.left, laneStatus(p.project).checks], [['DH-1'], ['DH-2'], 'not run on this head']);
  assert.match(split.lines.join('\n'), /hb lane prep DH-2 once this one has landed/);
  assert.match(message(() => laneSplit(p.project, [])), /leaves every task/);
  // With no task named, the first half stays.
  laneDrop(p.project);
  lanePrep(p.project, ['DH-2', 'DH-1']);
  process.env.FAKE_CHECK_FAIL = 'unrelated-output.txt';
  let unnamedFailure;
  try { unnamedFailure = laneCheck(p.project); } finally { delete process.env.FAKE_CHECK_FAIL; }
  assert.deepEqual(unnamedFailure.suspects, []);
  assert.match(unnamedFailure.lines.join('\n'), /next: hb lane split \(keeps the first half, rounded up/);
  const unnamed = laneSplit(p.project, []);
  assert.deepEqual([unnamed.steps.map((s) => s.task), unnamed.left], [['DH-2'], ['DH-1']]);
  laneDrop(p.project);
  untouched(p, before);
});


test('failed single-task lane advice offers valid recovery without suggesting either impossible split', () => {
  const p = fixture();
  const before = originMain(p);
  const prep = lanePrep(p.project, ['DH-1']);
  process.env.FAKE_CHECK_FAIL = 'src/dh-1/DH-1.txt';
  let failed;
  try { failed = laneCheck(p.project); } finally { delete process.env.FAKE_CHECK_FAIL; }
  assert.equal(failed.ok, false);
  const status = laneStatus(p.project);
  assert.deepEqual(status.steps, prep.steps, 'failed advice does not run a split or change selection');
  for (const advice of [failed.lines.join('\n'), status.next]) {
    assert.match(advice, /one-task lane cannot be split/);
    assert.match(advice, /fix the cause and run hb lane check again/);
    assert.match(advice, /hb lane drop.*hb lane prep DH-1/);
    assert.doesNotMatch(advice, /hb lane split/);
  }
  assert.match(message(() => laneSplit(p.project, [])), /leaves every task/);
  assert.match(message(() => laneSplit(p.project, ['DH-1'])), /leaves no task/);
  assert.equal(laneDrop(p.project).ok, true);
  assert.deepEqual(lanePrep(p.project, ['DH-1']).steps.map((s) => s.task), ['DH-1']);
  // The shared fixture normally requires both task files; its existing first-task mode checks this singleton.
  process.env.FAKE_CHECK_PASS = 'first';
  try { assert.equal(laneCheck(p.project).ok, true, 'the advised drop/rebuild route remains usable'); }
  finally { delete process.env.FAKE_CHECK_PASS; }
  laneDrop(p.project);
  untouched(p, before);
});

test('hb lane split keeps the merge commits before the first task left out, and a recheck recorded for one still counts', () => {
  const p = fixture({ file: 'guide.md', third: true });
  const first = lanePrep(p.project, ['DH-1', 'DH-2', 'DH-3']).steps;
  // DH-2's merge is a word-by-word one: its recheck is on the ledger before the split.
  task(p.project, ['record', 'DH-2', 'recheck', '--file', writeJsonFile(tmp(), 'r.json', { subject: 'code', head: first[1].merge, findings: [] })], { as: 'claude:reviewer' });
  // #1, #3: without DH-3 the first two merges are the same commits and the ledger asks for no recheck; without DH-2 only DH-1's is kept.
  const kept = laneSplit(p.project, ['DH-3']);
  assert.deepEqual(kept.steps, first.slice(0, 2));
  assert.match(kept.lines.join('\n'), /DH-2: conflict merged word by word: guide\.md; merge [0-9a-f]{12} kept from the earlier lane/);
  const range = task(p.project, ['integration-check', 'DH-2', '--base', kept.steps[1].base, '--head', kept.steps[1].merge, '--json']);
  assert.deepEqual([range.ok, range.problems], [true, []]);
  assert.deepEqual(laneStatus(p.project).steps, first.slice(0, 2));
  const later = laneSplit(p.project, ['DH-2']);
  assert.deepEqual(later.steps, first.slice(0, 1));
  lanePrep(p.project, ['DH-3']);
  laneDrop(p.project);
  // #1: a task after the one left out is merged again.
  lanePrep(p.project, ['DH-1', 'DH-2', 'DH-3']);
  const three = laneStatus(p.project).steps;
  const rebuilt = laneSplit(p.project, ['DH-2']).steps;
  assert.deepEqual(rebuilt.map((s) => s.task), ['DH-1', 'DH-3']);
  assert.equal(rebuilt[0].merge, three[0].merge);
  assert.notEqual(rebuilt[1].merge, three[2].merge);
  assert.equal(git(p.project, 'rev-list', '--parents', '-n', '1', rebuilt[1].merge), `${rebuilt[1].merge} ${rebuilt[0].merge} ${three[2].reviewedHead}`);
});

test('hb lane split merges a task anew when its earlier merge no longer has the lane head as first parent; with no task named the first half is kept', () => {
  const p = fixture({ third: true });
  const first = lanePrep(p.project, ['DH-1', 'DH-2', 'DH-3']).steps;
  // #4: no task named, the first half (two of three) keeps its merges.
  const half = laneSplit(p.project, []);
  assert.deepEqual([half.steps, half.left], [first.slice(0, 2), ['DH-3']]);
  laneDrop(p.project);
  // #2: origin's branch moved before the split, so the lane starts elsewhere and DH-1's earlier merge is not reused.
  const before = lanePrep(p.project, ['DH-1', 'DH-2']).steps;
  fs.writeFileSync(path.join(p.project, 'moved.txt'), 'moved\n');
  git(p.project, 'add', 'moved.txt');
  git(p.project, 'commit', '-qm', 'main moves');
  git(p.project, 'push', '-q', 'origin', 'main');
  assert.deepEqual(laneStatus(p.project).steps, before);
  const after = laneSplit(p.project, ['DH-2']);
  assert.deepEqual(after.steps.map((s) => s.task), ['DH-1']);
  assert.equal(after.steps[0].base, originMain(p));
  assert.notEqual(after.steps[0].merge, before[0].merge);
});

test('a land whose process died between the push and its record continues from origin; a land after the recording only cleans up', () => {
  const p = fixture();
  const prep = prepared(p);
  pushedWithoutRecord(p);
  assert.equal(originMain(p), prep.head);
  assert.deepEqual(['DH-1', 'DH-2'].map((id) => receipts(p, id, 'verify')), [[], []]);
  // A drop would lose the receipts the pushed head is owed.
  assert.match(message(() => laneDrop(p.project)), /origin's main holds the merge of DH-1 DH-2 without a verify receipt of this lane/);
  assert.match(message(() => lanePrep(p.project, [])), /origin's main holds lane commits; .*nothing is added/);
  // The PO of both tasks is not on integration.allow: it records nothing, also once the head is pushed.
  assert.match(message(() => laneLand(p.project, { actor: 'human:robert' })), /integration\.allow does not name human:robert for main; nothing is recorded/);
  assert.deepEqual(['DH-1', 'DH-2'].map((id) => receipts(p, id, 'verify')), [[], []]);
  process.env.HB_TEST_LANE_FAIL = 'cleanup';
  let first;
  try { first = laneLand(p.project, { actor: COORD }); } finally { delete process.env.HB_TEST_LANE_FAIL; }
  assert.deepEqual([first.ok, first.cleaned, first.integrated], [true, false, prep.head]);
  assert.equal(first.lines.some((l) => l.startsWith('pushed')), false);
  const again = laneLand(p.project, { actor: COORD });
  assert.deepEqual([again.ok, again.cleaned], [true, true]);
  assert.match(again.lines.join('\n'), /was landed and recorded before; only its cleanup was left/);
  assert.deepEqual(['DH-1', 'DH-2'].map((id) => receipts(p, id, 'verify').length), [1, 1]);
  assert.equal(laneStatus(p.project).lane, null);
  assert.equal(originMain(p), prep.head);
});

test('after its own push the lane records on the pass the push stood on, even once a retained log is gone; without proof of its push it asks for the checks again', () => {
  const p = fixture();
  const prep = prepared(p);
  process.env.HB_TEST_LANE_FAIL = 'before-record';
  try { assert.match(message(() => laneLand(p.project, { actor: COORD })), /stopped by HB_TEST_LANE_FAIL/); } finally { delete process.env.HB_TEST_LANE_FAIL; }
  assert.equal(laneStatus(p.project).pushed, prep.head);
  assert.match(message(() => laneSplit(p.project, [])), /origin's main holds commits of the lane; nothing is split/);
  const state = path.join(p.project, '.harness/integration/lane/current.json');
  const lane = JSON.parse(fs.readFileSync(state, 'utf8'));
  fs.rmSync(path.join(p.project, lane.result.records[0].output));
  // A failed run of the checks on the pushed head is never the pass that stays the evidence.
  process.env.FAKE_CHECK_FAIL = '1';
  try { assert.equal(laneCheck(p.project).ok, false); } finally { delete process.env.FAKE_CHECK_FAIL; }
  assert.match(message(() => laneLand(p.project, { actor: COORD })), /the checks did not pass on the lane head/);
  // The same lane without its proof of the push, or with a proof naming another head or another lane, is refused:
  // nothing says the pass came before this push.
  for (const pushProof of [null, { ...lane.pushProof, to: prep.steps[0].merge }, { ...lane.pushProof, run: 'lane-other' }]) {
    fs.writeFileSync(state, JSON.stringify({ ...lane, pushProof }));
    assert.match(message(() => laneLand(p.project, { actor: COORD })), /retained log no longer matches its record; run hb lane check/);
  }
  fs.writeFileSync(state, JSON.stringify(lane));
  const landed = laneLand(p.project, { actor: COORD });
  assert.equal(landed.ok, true);
  assert.match(landed.lines.join('\n'), /the checks are not run again/);
  assert.deepEqual(['DH-1', 'DH-2'].map((id) => receipts(p, id, 'verify').length), [1, 1]);
  assert.equal(checksRun(p), 2);
});

test('after the push, a task that left VERIFY without its receipt is named; the others get theirs, and the lane can end', () => {
  const p = fixture();
  const prep = prepared(p);
  pushedWithoutRecord(p);
  // The builder of DH-2 pushes more work: DH-2 leaves VERIFY.
  git(p.project, 'fetch', '-q', 'origin');
  git(p.project, 'checkout', '-q', '-B', 'more', 'origin/hb/task/DH-2');
  fs.writeFileSync(path.join(p.project, 'more.txt'), 'more\n');
  git(p.project, 'add', 'more.txt');
  git(p.project, 'commit', '-qm', 'more work');
  git(p.project, 'push', '-q', 'origin', 'HEAD:refs/heads/hb/task/DH-2');
  git(p.project, 'checkout', '-q', 'main');
  assert.notEqual(stageOf(p.project, 'DH-2'), 'VERIFY');
  const part = laneLand(p.project, { actor: COORD });
  assert.deepEqual([part.ok, part.recorded, part.left.map((l) => l.task)], [false, ['DH-1'], ['DH-2']]);
  assert.match(part.lines.join('\n'), /DH-2 is at \w+, not VERIFY; main holds its merge without a verify receipt of this lane/);
  assert.deepEqual([receipts(p, 'DH-1', 'verify').length, receipts(p, 'DH-2', 'verify').length, stageOf(p.project, 'DH-1')], [1, 0, 'ACCEPTANCE']);
  assert.match(laneStatus(p.project).next, /hb lane drop --give-up <task>/);
  // A second land records nothing twice and still names DH-2; a plain drop refuses while DH-2 is owed its receipt.
  assert.deepEqual(laneLand(p.project, { actor: COORD }).recorded, []);
  assert.equal(receipts(p, 'DH-1', 'verify').length, 1);
  assert.match(message(() => laneDrop(p.project)), /origin's main holds the merge of DH-2 without a verify receipt of this lane/);
  assert.match(message(() => laneDrop(p.project, { giveUp: 'DH-1', actor: COORD })), /owes no verify receipt to DH-1; it owes DH-2/);
  const { lane } = laneStatus(p.project);
  const gave = laneDrop(p.project, { giveUp: 'DH-2', actor: COORD }).lines.join('\n');
  assert.ok(gave.includes('hb task record DH-2 verify --file') && gave.includes(`"head":"${prep.steps[1].merge}"`), gave);
  assert.match(gave, /ends landed in part/);
  const record = JSON.parse(fs.readFileSync(path.join(p.project, '.harness/integration/lane', lane, 'lane.json'), 'utf8'));
  assert.deepEqual([record.outcome, record.givenUp.map((g) => [g.task, g.by])], ['landed in part', [['DH-2', COORD]]]);
  assert.equal(laneStatus(p.project).lane, null);
  assert.equal(originMain(p), prep.head);
});

test('a land about to push applies every check again: after origin was reset, the pass of the earlier push no longer counts', () => {
  const p = fixture();
  const prep = prepared(p);
  process.env.HB_TEST_LANE_FAIL = 'before-record';
  try { assert.match(message(() => laneLand(p.project, { actor: COORD })), /stopped by HB_TEST_LANE_FAIL/); } finally { delete process.env.HB_TEST_LANE_FAIL; }
  // Someone undoes the batch on origin; then a retained log of the pass goes missing, or a new release is activated.
  git(p.project, 'push', '-q', '-f', 'origin', `${prep.steps[0].base}:refs/heads/main`);
  const state = path.join(p.project, '.harness/integration/lane/current.json');
  const saved = fs.readFileSync(state, 'utf8');
  const log = path.join(p.project, JSON.parse(saved).result.records[0].output);
  const kept = fs.readFileSync(log);
  fs.rmSync(log);
  assert.match(message(() => laneLand(p.project, { actor: COORD })), /retained log no longer matches its record; run hb lane check/);
  // Seeing origin without the head, land clears the saved push record, so no later push can reuse the old pass.
  assert.deepEqual([laneStatus(p.project).pushed, JSON.parse(fs.readFileSync(state, 'utf8')).pushProof], [null, null]);
  fs.writeFileSync(log, kept);
  fs.writeFileSync(state, saved);
  fs.cpSync(path.join(p.project, '.harness/releases/test'), path.join(p.project, '.harness/releases/test2'), { recursive: true });
  fs.writeFileSync(path.join(p.project, '.harness/active.json'), JSON.stringify({ release: 'test2' }));
  assert.match(message(() => laneLand(p.project, { actor: COORD })), /the active release changed to test2 since the checks ran on test/);
  assert.equal(laneStatus(p.project).pushed, null);
  assert.equal(originMain(p), prep.steps[0].base);
  assert.deepEqual(['DH-1', 'DH-2'].map((id) => receipts(p, id, 'verify')), [[], []]);
});

test('a lane once pushed whose head origin no longer holds can be split and dropped; its saved push record is cleared', () => {
  const p = fixture();
  const prep = prepared(p);
  process.env.HB_TEST_LANE_FAIL = 'before-record';
  try { message(() => laneLand(p.project, { actor: COORD })); } finally { delete process.env.HB_TEST_LANE_FAIL; }
  // Origin is reset to the base and another integration lands there, without the lane head.
  git(p.project, 'fetch', '-q', 'origin');
  git(p.project, 'checkout', '-q', '-B', 'other', prep.steps[0].base);
  fs.writeFileSync(path.join(p.project, 'other.txt'), 'other\n');
  git(p.project, 'add', 'other.txt');
  git(p.project, 'commit', '-qm', 'another integration');
  git(p.project, 'push', '-q', '-f', 'origin', 'HEAD:refs/heads/main');
  git(p.project, 'checkout', '-q', 'main');
  const split = laneSplit(p.project, ['DH-2']);
  assert.match(split.lines.join('\n'), /does not hold the lane head [0-9a-f]{12}; the lane's saved push record is cleared/);
  assert.deepEqual([split.steps.map((s) => s.task), laneStatus(p.project).pushed], [['DH-1'], null]);
  assert.equal(laneDrop(p.project).ok, true);
  assert.equal(laneStatus(p.project).lane, null);
});

test('a pushed head whose process died before the proof, under a new release and without its worktree, is checked again and recorded', () => {
  const p = fixture();
  const prep = prepared(p);
  pushedWithoutRecord(p);
  fs.cpSync(path.join(p.project, '.harness/releases/test'), path.join(p.project, '.harness/releases/test2'), { recursive: true });
  fs.writeFileSync(path.join(p.project, '.harness/active.json'), JSON.stringify({ release: 'test2' }));
  const { worktree } = laneStatus(p.project);
  fs.rmSync(worktree, { recursive: true, force: true });
  git(p.project, 'worktree', 'prune');
  assert.match(message(() => laneLand(p.project, { actor: COORD })), /the active release changed to test2.*run hb lane check again/);
  assert.deepEqual([laneCheck(p.project).ok, checksRun(p)], [true, 2]);
  assert.deepEqual(laneLand(p.project, { actor: COORD }).stages, { 'DH-1': 'ACCEPTANCE', 'DH-2': 'ACCEPTANCE' });
  assert.equal(originMain(p), prep.head);
});

test('a land after one task\'s receipt was given up records the other, counts both, and points the given-up task at its own verify record', () => {
  const p = fixture();
  prepared(p);
  pushedWithoutRecord(p);
  laneDrop(p.project, { giveUp: 'DH-1', actor: COORD });
  const landed = laneLand(p.project, { actor: COORD });
  const text = landed.lines.join('\n');
  assert.equal(landed.ok, true, text);
  assert.match(text, /^1 verify receipt recorded \(DH-2\); given up: DH-1; the lane accepts no task/m);
  assert.match(text, /^next: DH-1: its receipt was given up; record its verify with hb task record DH-1 verify --file <verify\.json> --as <coordinator>$/m);
  // None of the lane's own steps, which would all refuse DH-1 now.
  assert.doesNotMatch(text, /hb lane (prep|check|land)|hb deliver DH-1/);
  assert.deepEqual([receipts(p, 'DH-1', 'verify').length, receipts(p, 'DH-2', 'verify').length], [0, 1]);
});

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

test('what the lane owes is read from origin, never from what an earlier landing noted, and a push clears those notes', () => {
  const p = fixture();
  prepared(p);
  const state = path.join(p.project, '.harness/integration/lane/current.json');
  const noted = (extra) => fs.writeFileSync(state, JSON.stringify({ ...JSON.parse(fs.readFileSync(state, 'utf8')), ...extra }));
  // Notes of an earlier landing whose commits origin no longer holds: one task left unrecorded, one given up.
  noted({ partial: { at: 'x', left: [{ task: 'DH-1', why: 'noted earlier' }] }, givenUp: [{ task: 'DH-2', by: COORD, at: 'x', why: 'noted earlier' }] });
  process.env.HB_TEST_LANE_FAIL = 'before-record';
  try { assert.match(message(() => laneLand(p.project, { actor: COORD })), /stopped by HB_TEST_LANE_FAIL/); } finally { delete process.env.HB_TEST_LANE_FAIL; }
  const pushed = JSON.parse(fs.readFileSync(state, 'utf8'));
  assert.deepEqual([pushed.partial, pushed.givenUp], [null, []]);
  // Origin holds both merges now, so both are owed; a stale note naming only DH-1 changes nothing.
  noted({ partial: { at: 'x', left: [{ task: 'DH-1', why: 'noted earlier' }] } });
  assert.match(laneDrop(p.project, { giveUp: 'DH-1', actor: COORD }).lines.join('\n'), /the lane still owes DH-2 a receipt/);
  assert.match(message(() => laneDrop(p.project)), /origin's main holds the merge of DH-2 without a verify receipt of this lane/);
  assert.match(message(() => laneDrop(p.project, { giveUp: 'DH-1', actor: COORD })), /owes no verify receipt to DH-1; it owes DH-2/);
  assert.notEqual(laneStatus(p.project).lane, null);
});

// The lane head H was pushed and its process died before recording; origin is then reset to the merge of DH-1.
const prefixOnOrigin = (p, prep) => {
  pushedWithoutRecord(p);
  git(p.project, 'push', '-q', '-f', 'origin', `${prep.steps[0].merge}:refs/heads/main`);
};

test('origin reset to the first step of a pushed lane: that step is owed its receipt, is recorded after a check on it, and the rest is no longer owed', () => {
  const p = fixture();
  const prep = prepared(p);
  prefixOnOrigin(p, prep);
  assert.match(message(() => laneDrop(p.project)), /origin's main holds the merge of DH-1 without a verify receipt of this lane/);
  assert.match(message(() => lanePrep(p.project, [])), /nothing is added/);
  // The refusal keeps the line that says DH-2 is no longer owed.
  assert.match(message(() => laneLand(p.project, { actor: COORD })), /DH-2 is not on it and no longer owed by this lane\nthe checks have not run on [0-9a-f]{12}, the last lane commit origin's main holds; run hb lane check/);
  // The check passes only on a tree without DH-2's file, so a pass proves it ran on the merge of DH-1.
  process.env.FAKE_CHECK_PASS = 'first';
  let checked;
  try { checked = laneCheck(p.project); } finally { delete process.env.FAKE_CHECK_PASS; }
  assert.deepEqual([checked.ok, checked.head], [true, prep.steps[0].merge]);
  assert.match(checked.lines.join('\n'), /holds the lane only up to the merge of DH-1 .*; DH-2 is not on it and no longer owed by this lane/);
  assert.match(laneStatus(p.project).next, /^hb lane land --as/);
  const landed = laneLand(p.project, { actor: COORD });
  assert.deepEqual([landed.tasks, landed.integrated, landed.stages], [['DH-1'], prep.steps[0].merge, { 'DH-1': 'ACCEPTANCE' }]);
  const [v] = receipts(p, 'DH-1', 'verify');
  assert.deepEqual([v.integrated, v.range, v.batch], [prep.steps[0].merge, { base: prep.steps[0].base, head: prep.steps[0].merge }, ['DH-1']]);
  assert.deepEqual([receipts(p, 'DH-2', 'verify'), stageOf(p.project, 'DH-2'), originMain(p)], [[], 'VERIFY', prep.steps[0].merge]);
  assert.equal(laneStatus(p.project).lane, null);
});

test('origin reset to the first step of a pushed lane, plus a new commit: that step can be given up, and only that step', () => {
  const p = fixture();
  const prep = prepared(p);
  prefixOnOrigin(p, prep);
  git(p.project, 'fetch', '-q', 'origin');
  git(p.project, 'checkout', '-q', '-B', 'later', 'origin/main');
  fs.writeFileSync(path.join(p.project, 'later.txt'), 'later\n');
  git(p.project, 'add', 'later.txt');
  git(p.project, 'commit', '-qm', 'a later integration');
  git(p.project, 'push', '-q', 'origin', 'HEAD:refs/heads/main');
  git(p.project, 'checkout', '-q', 'main');
  assert.match(message(() => laneDrop(p.project)), /holds the merge of DH-1 without a verify receipt/);
  assert.match(message(() => laneDrop(p.project, { giveUp: 'DH-2', actor: COORD })), /owes no verify receipt to DH-2; it owes DH-1/);
  const gave = laneDrop(p.project, { giveUp: 'DH-1', actor: COORD }).lines.join('\n');
  assert.ok(gave.includes('hb task record DH-1 verify --file') && gave.includes(`"head":"${prep.steps[0].merge}"`), gave);
  assert.match(gave, /ends landed in part/);
  assert.equal(laneStatus(p.project).lane, null);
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
test('a task at VERIFY whose branch took a clean merge of main joins the lane with its reviewed head', () => {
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
  git(project, 'checkout', '-q', 'main');
  const prep = lanePrep(project, ['DH-1']);
  assert.equal(prep.ok, true, prep.lines.join('\n'));
  assert.ok(prep.lines.some((l) => /^DH-1: clean merge; .*the patch is the reviewed one$/.test(l)), prep.lines.join('\n'));
  assert.deepEqual(prep.steps.map((s) => [s.task, s.reviewedHead, s.samePatch]), [['DH-1', reviewed, true]]);
  assert.equal(git(project, 'rev-list', '--parents', '-n', '1', prep.head), `${prep.head} ${originMain(p)} ${reviewed}`);
});

test('a task after a conflicting one still joins the lane and lands; the conflicting task stays at VERIFY with its hand-off', () => {
  const p = fixture({ file: 'app.mjs', third: true });
  const prep = lanePrep(p.project, ['DH-1', 'DH-2', 'DH-3']);
  assert.deepEqual([prep.steps.map((s) => s.task), prep.missing, prep.conflicts.map((c) => c.task)], [['DH-1', 'DH-3'], ['DH-2'], ['DH-2']]);
  process.env.FAKE_CHECK_PASS = '1';
  try { assert.equal(laneCheck(p.project).ok, true); } finally { delete process.env.FAKE_CHECK_PASS; }
  const landed = laneLand(p.project, { actor: COORD });
  assert.deepEqual([landed.tasks, landed.stages], [['DH-1', 'DH-3'], { 'DH-1': 'ACCEPTANCE', 'DH-3': 'ACCEPTANCE' }]);
  assert.equal(originMain(p), prep.head);
  assert.deepEqual([receipts(p, 'DH-2', 'verify'), stageOf(p.project, 'DH-2')], [[], 'VERIFY']);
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
