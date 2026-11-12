// hb lane end to end (src/lane.mjs): a real backlog with two tasks at VERIFY, a local bare origin and a release whose one
// check is a trivial command. Fixture evidence only.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { advance, git, makeReady, refine, setup, snapshot, stageOf, task, tmp, writeJsonFile } from './backlog-helpers.mjs';
import { fixture as integrateFixture, hb, useArchon } from './integrate-helpers.mjs';
import { clearAbortedMerge, laneCheck, laneDrop, laneLand, lanePrep, laneSplit, laneStatus } from '../src/lane.mjs';
import { targetLock, withLock } from '../src/integrate.mjs';

const COORD = 'claude:coord';
const PARAGRAPH = 'This paragraph is kept on one long line, the way the guide keeps its paragraphs, so two tasks that each change a few words of it conflict line by line although their changes never touch the same words.';
const BOTH = PARAGRAPH.replace('one long line', 'one very long line').replace('never touch', 'do not touch');

// DH-1 and DH-2 at VERIFY for main. Each adds a file of its own; with `file`, each instead changes other words of the
// one long line of that file.
function build({ file = null, second = COORD, third = false } = {}) {
  const p = setup(third ? 3 : 2);
  const { project } = p;
  if (second !== COORD) refine(project, 'DH-2', COORD, { coordinator: second });
  const rel = path.join(project, '.harness/releases/test');
  fs.mkdirSync(path.join(rel, 'archon/harness/.shared'), { recursive: true });
  // The check passes only where both tasks' changes exist, so it proves it ran on the head of the batch.
  fs.writeFileSync(path.join(rel, 'check.cjs'), `const fs = require('fs');
fs.appendFileSync(process.env.LANE_CHECK_COUNTER, 'x');
const both = ${file ? `fs.readFileSync(${JSON.stringify(file)}, 'utf8').includes(${JSON.stringify(BOTH)})` : "fs.existsSync('src/dh-1/DH-1.txt') && fs.existsSync('src/dh-2/DH-2.txt')"};
if (process.env.FAKE_CHECK_FAIL) console.log('not ok 1 - ' + process.env.FAKE_CHECK_FAIL);
// FAKE_CHECK_PASS=first passes only where the second task's file is absent: on the merge of the first task alone.
const pass = process.env.FAKE_CHECK_PASS === 'first' ? !fs.existsSync('src/dh-2/DH-2.txt') : both || !!process.env.FAKE_CHECK_PASS;
process.exit(pass && !process.env.FAKE_CHECK_FAIL ? 0 : 3);
`);
  fs.writeFileSync(path.join(rel, 'archon/harness/.shared/checks.json'), JSON.stringify({ test: `"${process.execPath.replaceAll('\\', '/')}" "${path.join(rel, 'check.cjs').replaceAll('\\', '/')}"` }));
  fs.writeFileSync(path.join(rel, 'archon/harness/.shared/check-limit.json'), JSON.stringify({ seconds: 300 }));
  fs.writeFileSync(path.join(project, '.harness/active.json'), JSON.stringify({ release: 'test' }));
  fs.writeFileSync(path.join(project, 'harness.json'), `${JSON.stringify({ name: 'fixture', integration: { allow: [{ target: 'main', actors: [COORD] }] } }, null, 2)}\n`);
  for (const f of ['guide.md', 'app.mjs']) fs.writeFileSync(path.join(project, f), `# Guide\n\n${PARAGRAPH}\n`);
  git(project, 'add', 'harness.json', 'guide.md', 'app.mjs');
  git(project, 'commit', '-qm', 'fixture');
  git(project, 'push', '-q', 'origin', 'main');
  const edits = { 'DH-1': ['one long line', 'one very long line'], 'DH-2': ['never touch', 'do not touch'] };
  for (const [id, actor, coordinator] of [['DH-1', 'codex:w1', COORD], ['DH-2', 'codex:w2', second], ...(third ? [['DH-3', 'codex:w3', COORD]] : [])]) {
    if (coordinator === COORD) makeReady(project, id);
    else {
      // makeReady, with the adjudication by the task's own coordinator.
      const t = tmp();
      task(project, ['record', id, 'grill', '--file', writeJsonFile(t, 'g.json', { findings: [{ id: 'F1', severity: 'should', text: 'tighten' }] })], { as: 'claude:reviewer', env: { HB_SESSION: 's-rev' } });
      const grill = task(project, ['history', '--task', id, '--json']).history.find((r) => r.type === 'grill').receipt;
      task(project, ['record', id, 'adjudication', '--file', writeJsonFile(t, 'a.json', { subject: 'task', dispositions: [{ receipt: grill, finding: 'F1', disposition: 'accepted', note: 'no change needed' }] })], { as: coordinator });
      task(project, ['ready', id, '--channel', 'chat: "Publish READY"'], { as: 'human:robert' });
    }
    task(project, ['claim', id], { as: actor });
    if (file && edits[id]) {
      git(project, 'fetch', '-q', 'origin');
      git(project, 'checkout', '-q', '-B', `work-${id}`, `origin/hb/task/${id}`);
      fs.writeFileSync(path.join(project, file), `# Guide\n\n${PARAGRAPH.replace(...edits[id])}\n`);
      git(project, 'commit', '-qam', `${id} changes ${file}`);
      git(project, 'push', '-q', 'origin', `HEAD:refs/heads/hb/task/${id}`);
    }
    advance(project, id, 'VERIFY');
  }
  git(project, 'checkout', '-q', 'main');
  return p;
}
// A copy of the built state for each test; the check counts its runs in a file of that copy.
function fixture(opts = {}) {
  const p = snapshot(`lane ${JSON.stringify(opts)}`, () => build(opts));
  process.env.LANE_CHECK_COUNTER = path.join(p.root, 'checks.count');
  return p;
}

const originMain = (p) => git(p.remote, 'rev-parse', 'refs/heads/main');
const checksRun = (p) => (fs.existsSync(path.join(p.root, 'checks.count')) ? fs.readFileSync(path.join(p.root, 'checks.count'), 'utf8').length : 0);
const receipts = (p, id, type) => {
  const { ledger, history } = task(p.project, ['history', '--task', id, '--json']);
  return history.filter((h) => h.type === type).map((h) => JSON.parse(git(p.project, 'show', `${ledger}:${h.receipt}`)));
};
const message = (fn) => { try { fn(); } catch (e) { return e.message; } throw new Error('expected a refusal'); };
// Everything a landing could have written outside the lane's own folder.
const untouched = (p, before) => {
  assert.equal(originMain(p), before);
  for (const id of ['DH-1', 'DH-2']) assert.deepEqual([receipts(p, id, 'verify'), receipts(p, id, 'recheck'), stageOf(p.project, id)], [[], [], 'VERIFY']);
  assert.equal(fs.existsSync(path.join(p.project, '.harness/integration/attempts')), false);
};
const prepared = (p) => {
  const prep = lanePrep(p.project, ['DH-1', 'DH-2']);
  assert.equal(prep.ok, true, prep.lines.join('\n'));
  const checked = laneCheck(p.project);
  assert.equal(checked.ok, true, checked.lines.join('\n'));
  return prep;
};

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
  // A harness-integrate finish and a landing lane hold the same lock, so they never move the branch at the same time.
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
  assert.ok(text.includes('merge --no-edit origin/main') && text.includes('push origin HEAD:hb/task/DH-2') && text.includes('hb run harness-recheck --task DH-2 --subject code'), text);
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
  assert.match(message(() => laneSplit(p.project, ['DH-3'])), /DH-3 is not on the lane/);
  const split = laneSplit(p.project, ['DH-2']);
  assert.deepEqual([split.steps.map((s) => s.task), split.left, laneStatus(p.project).checks], [['DH-1'], ['DH-2'], 'not run on this head']);
  assert.match(split.lines.join('\n'), /hb lane prep DH-2 once this one has landed/);
  assert.match(message(() => laneSplit(p.project, [])), /leaves every task/);
  // With no task named, the first half stays.
  laneDrop(p.project);
  lanePrep(p.project, ['DH-2', 'DH-1']);
  assert.deepEqual(laneSplit(p.project, []).steps.map((s) => s.task), ['DH-2']);
  laneDrop(p.project);
  untouched(p, before);
});

// As if the process had died right after the push: origin holds the lane head, the lane's state does not say so.
const pushedWithoutRecord = (p) => {
  process.env.HB_TEST_LANE_FAIL = 'after-push';
  try { assert.match(message(() => laneLand(p.project, { actor: COORD })), /stopped by HB_TEST_LANE_FAIL/); } finally { delete process.env.HB_TEST_LANE_FAIL; }
  assert.equal(laneStatus(p.project).pushed, null);
};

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

test('every task of a pushed lane without its receipts can be given up, by the task\'s coordinator or PO only; the lane then ends', () => {
  const p = fixture();
  const prep = prepared(p);
  pushedWithoutRecord(p);
  // A failing check on the pushed head leaves no pass to record on.
  fs.rmSync(path.join(p.project, JSON.parse(fs.readFileSync(path.join(p.project, '.harness/integration/lane/current.json'), 'utf8')).result.records[0].output));
  process.env.FAKE_CHECK_FAIL = '1';
  try { assert.equal(laneCheck(p.project).ok, false); } finally { delete process.env.FAKE_CHECK_FAIL; }
  // Its record was lost, but origin holds the checked head: the status advises giving receipts up, never a split.
  assert.match(laneStatus(p.project).next, /^fix the cause and run hb lane check again, or hb lane drop --give-up <task> --as <coordinator>/);
  assert.match(message(() => laneDrop(p.project)), /give each up with hb lane drop --give-up/);
  assert.match(message(() => laneDrop(p.project, { giveUp: 'DH-1', actor: 'claude:other' })), /claude:other is not the coordinator .* of DH-1; nothing is given up/);
  const one = laneDrop(p.project, { giveUp: 'DH-1', actor: COORD });
  assert.match(one.lines.join('\n'), /hb task record DH-1 verify --file[\s\S]*the lane still owes DH-2 a receipt/);
  const two = laneDrop(p.project, { giveUp: 'DH-2', actor: 'human:robert' });
  assert.match(two.lines.join('\n'), /ends landed in part/);
  assert.deepEqual([laneStatus(p.project).lane, originMain(p), receipts(p, 'DH-1', 'verify'), receipts(p, 'DH-2', 'verify')], [null, prep.head, [], []]);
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


test('an owner-appointed coordinator lands only with target permission', () => {
  const p = fixture();
  const actor = 'codex:appointed';
  task(p.project, ['delegate', '*', '--role', 'owner', '--delegate', actor, '--channel', 'chat: owner delegation'], { as: 'human:robert' });
  task(p.project, ['appoint-coordinator', '*', '--delegate', actor, '--channel', 'chat: coordinator appointment'], { as: actor });
  const prep = lanePrep(p.project, ['DH-1', 'DH-2']);
  assert.equal(prep.ok, true, prep.lines.join('\n'));
  const check = laneCheck(p.project);
  assert.equal(check.ok, true, check.lines.join('\n'));
  assert.match(message(() => laneLand(p.project, { actor })), /integration\.allow does not name/);
  const allowed = fixture();
  task(allowed.project, ['delegate', '*', '--role', 'owner', '--delegate', actor, '--channel', 'chat: owner delegation'], { as: 'human:robert' });
  task(allowed.project, ['appoint-coordinator', '*', '--delegate', actor, '--channel', 'chat: coordinator appointment'], { as: actor });
  const configPath = path.join(allowed.project, 'harness.json');
  const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
  config.integration.allow[0].actors.push(actor);
  fs.writeFileSync(configPath, JSON.stringify(config));
  git(allowed.project, 'add', 'harness.json');
  git(allowed.project, 'commit', '-qm', 'allow appointed coordinator');
  git(allowed.project, 'push', '-q', 'origin', 'main');
  assert.equal(lanePrep(allowed.project, ['DH-1', 'DH-2']).ok, true);
  assert.equal(laneCheck(allowed.project).ok, true);
  const landed = laneLand(allowed.project, { actor });
  assert.deepEqual(landed.tasks, ['DH-1', 'DH-2']);
});
