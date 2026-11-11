// hb lane end to end (src/lane.mjs): a real backlog with two tasks at VERIFY, a local bare origin and a release whose one
// check is a trivial command. Fixture evidence only.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { advance, git, makeReady, refine, setup, snapshot, stageOf, task, tmp, writeJsonFile } from './backlog-helpers.mjs';
import { fixture as integrateFixture, hb, useArchon } from './integrate-helpers.mjs';
import { laneCheck, laneDrop, laneLand, lanePrep, laneStatus } from '../src/lane.mjs';
import { targetLock, withLock } from '../src/integrate.mjs';

const COORD = 'claude:coord';
const PARAGRAPH = 'This paragraph is kept on one long line, the way the guide keeps its paragraphs, so two tasks that each change a few words of it conflict line by line although their changes never touch the same words.';
const BOTH = PARAGRAPH.replace('one long line', 'one very long line').replace('never touch', 'do not touch');

// DH-1 and DH-2 at VERIFY for main. Each adds a file of its own; with `file`, each instead changes other words of the
// one long line of that file.
function build({ file = null, second = COORD } = {}) {
  const p = setup(2);
  const { project } = p;
  if (second !== COORD) refine(project, 'DH-2', COORD, { coordinator: second });
  const rel = path.join(project, '.harness/releases/test');
  fs.mkdirSync(path.join(rel, 'archon/harness/.shared'), { recursive: true });
  // The check passes only where both tasks' changes exist, so it proves it ran on the head of the batch.
  fs.writeFileSync(path.join(rel, 'check.cjs'), `const fs = require('fs');
fs.appendFileSync(process.env.LANE_CHECK_COUNTER, 'x');
const both = ${file ? `fs.readFileSync(${JSON.stringify(file)}, 'utf8').includes(${JSON.stringify(BOTH)})` : "fs.existsSync('src/dh-1/DH-1.txt') && fs.existsSync('src/dh-2/DH-2.txt')"};
process.exit(both && !process.env.FAKE_CHECK_FAIL ? 0 : 3);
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
  for (const [id, actor, coordinator] of [['DH-1', 'codex:w1', COORD], ['DH-2', 'codex:w2', second]]) {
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
    if (file) {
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

test('a conflict in a code file is never merged word by word: the lane stops there, and continues without the task once its merge is aborted', () => {
  const p = fixture({ file: 'app.mjs' });
  const before = originMain(p);
  const prep = lanePrep(p.project, ['DH-1', 'DH-2']);
  assert.equal(prep.ok, false);
  assert.deepEqual([prep.added, prep.missing, prep.stopped.task, prep.stopped.files], [['DH-1'], ['DH-2'], 'DH-2', ['app.mjs']]);
  assert.match(prep.lines.join('\n'), /DH-2: app\.mjs: not a prose file, so it is not merged word by word\nDH-2: the lane stops here: app\.mjs still conflicts/);
  const { worktree } = laneStatus(p.project);
  assert.match(fs.readFileSync(path.join(worktree, 'app.mjs'), 'utf8'), /^<<<<<<< /m);
  for (const refused of [() => laneCheck(p.project), () => laneLand(p.project, { actor: COORD }), () => lanePrep(p.project, [])]) assert.match(message(refused), /DH-2/);
  git(worktree, 'merge', '--abort');
  const again = lanePrep(p.project, []);
  assert.deepEqual([again.ok, again.steps.map((s) => s.task), again.stopped], [true, ['DH-1'], null]);
  assert.match(again.lines.join('\n'), /DH-2: its merge was aborted; the task is left out of the lane/);
  assert.equal(laneDrop(p.project).ok, true);
  untouched(p, before);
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
