// hb lane end to end (src/lane.mjs): a real backlog with two tasks at VERIFY, a local bare origin and a release whose one
// check is a trivial command. Fixture evidence only. This file holds the prepare and split cases.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { git, stageOf, task, tmp, writeJsonFile } from './backlog-helpers.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { laneCheck, laneDrop, laneLand, lanePrep, laneSplit, laneStatus } from '../src/lane.mjs';
import { targetLock, withLock } from '../src/integrate.mjs';

import { COORD, BOTH, fixture, originMain, checksRun, receipts, message, untouched, prepared, pushedWithoutRecord } from './lane-fixture.mjs';
import { sealRelease } from './release-fixture.mjs';

// No case here exercises heavy-slot admission, so the check runs without waiting for a slot (docs/testing.md).
process.env.HB_HEAVY_CHECKS = '0';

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

// DH-1367: hb upgrade writes the active record before the coordinator commits it; a lane prepared in that gap fails its check.
test('prep refuses while the checkout holds an activation HEAD does not and writes nothing; once it is committed the same prep goes on', () => {
  const p = fixture();
  git(p.project, 'add', '-f', '.harness/active.json');
  git(p.project, 'commit', '-qm', 'activate test');
  fs.cpSync(path.join(p.project, '.harness/releases/test'), path.join(p.project, '.harness/releases/next'), { recursive: true });
  fs.writeFileSync(path.join(p.project, '.harness/active.json'), JSON.stringify({ release: 'next' }));
  const worktrees = git(p.project, 'worktree', 'list');
  assert.match(message(() => lanePrep(p.project, ['DH-1', 'DH-2'])), /activation is written but not committed.*commit and push/);
  assert.equal(laneStatus(p.project).lane, null);
  assert.equal(fs.existsSync(path.join(p.project, '.harness/integration/lane')), false);
  assert.equal(git(p.project, 'worktree', 'list'), worktrees);
  git(p.project, 'commit', '-qam', 'activate next');
  const prep = lanePrep(p.project, ['DH-1', 'DH-2']);
  assert.equal(prep.ok, true, prep.lines.join('\n'));
  assert.deepEqual(prep.added, ['DH-1', 'DH-2']);
  assert.equal(laneDrop(p.project).ok, true);
});

// DH-3013: the pump holds no task that a lane left out only because it integrates into another branch.
test('prep names a task left out for its integration branch apart from the others, with that branch', () => {
  const p = fixture({ side: 'side' });
  const prep = lanePrep(p.project, ['DH-1', 'DH-2'], { byPump: true, beforeYes: true });
  assert.equal(laneDrop(p.project).ok, true);
  assert.deepEqual([prep.integration, prep.steps.map((s) => s.task), prep.missing, prep.otherBranch], ['main', ['DH-1'], ['DH-2'], [{ task: 'DH-2', integration: 'side' }]]);
  assert.match(prep.lines.join('\n'), /DH-2: left out: it integrates into side, not main/);
});

// DH-969: a build whose first verify ran the afterFix tier owes the whole suite to the lane. The lane reads no build evidence: with no
// proof of its own on the lane head it runs the release's full checks, once. DH-1357: the afterFix command runs once before them, as a
// quick stop, and never stands in for them. DH-1819: the quick command runs once before it.
test('a lane head with no proof of its own runs the full tier; the afterFix tier a build owes the suite after never replaces it (DH-969)', () => {
  const p = fixture();
  const shared = path.join(p.project, '.harness/releases/test/archon/hornbook/.shared');
  const full = JSON.parse(fs.readFileSync(path.join(shared, 'checks.json'), 'utf8'));
  const marker = path.join(p.root, 'smaller-tier.count');
  const smaller = `"${process.execPath.replaceAll('\\', '/')}" -e "require('fs').appendFileSync('${marker.replaceAll('\\', '/')}', 'x')"`;
  fs.writeFileSync(path.join(shared, 'check-tiers.json'), JSON.stringify({ quick: { test: smaller }, full, afterFix: { test: smaller }, singleTest: ['node', '{test}'] }));
  sealRelease(path.join(p.project, '.harness/releases/test'));
  const prep = lanePrep(p.project, ['DH-1', 'DH-2']);
  assert.equal(prep.ok, true, prep.lines.join('\n'));
  const checked = laneCheck(p.project);
  assert.equal(checked.ok, true, checked.lines.join('\n'));
  assert.deepEqual(checked.checks.map((c) => [c.name, c.command, c.exitCode, c.candidate]), [['test', full.test, 0, prep.head]]);
  assert.equal(checksRun(p), 1);
  const smallerRuns = () => (fs.existsSync(marker) ? fs.readFileSync(marker, 'utf8').length : 0);
  assert.equal(smallerRuns(), 2, 'the quick and the afterFix commands each run once on the lane head');
  // Only the lane's own passing result for this head is proof: it is kept, and nothing else is run again.
  assert.equal(laneCheck(p.project).reused, true);
  assert.deepEqual([checksRun(p), smallerRuns()], [1, 2]);
  assert.equal(laneDrop(p.project).ok, true);
});

test('different words in żółw.md survive the landing merge', () => {
  const p = fixture({ file: 'żółw.md' });
  const prep = lanePrep(p.project, ['DH-1', 'DH-2']);
  assert.equal(prep.ok, true, prep.lines.join('\n'));
  assert.equal(prep.steps[1]?.how, 'conflict merged word by word: żółw.md', prep.lines.join('\n'));
  assert.equal(git(p.project, 'show', `${prep.head}:żółw.md`), `# Guide\n\n${BOTH}`);
  assert.equal(laneDrop(p.project).ok, true);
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

// DH-2839: small overlaps in code and JSON files no longer take a task out of the batch.
test('two tasks that each add an import at one place land in one batch, once a reviewer has rechecked that merge', () => {
  const code = (imports) => `import fs from 'node:fs';\n${imports}\nexport const read = fs.readFileSync;\n`;
  const [one, two] = ["import os from 'node:os';\n", "import path from 'node:path';\n"];
  const p = fixture({ base: { 'lib.mjs': code('') }, adds: { 'DH-1': { 'lib.mjs': code(one) }, 'DH-2': { 'lib.mjs': code(two) } } });
  const before = originMain(p);
  const prep = lanePrep(p.project, ['DH-1', 'DH-2']);
  assert.equal(prep.ok, true, prep.lines.join('\n'));
  assert.deepEqual(prep.steps.map((s) => [s.task, s.samePatch, s.how]), [['DH-1', true, 'clean merge'], ['DH-2', false, 'conflict merged word by word: lib.mjs']]);
  assert.equal(`${git(p.project, 'show', `${prep.head}:lib.mjs`)}\n`, code(one + two));
  process.env.FAKE_CHECK_PASS = '1';
  try { assert.equal(laneCheck(p.project).ok, true); } finally { delete process.env.FAKE_CHECK_PASS; }
  assert.match(message(() => laneLand(p.project, { actor: COORD })), /nothing is pushed: DH-2: the integrated change differs from the reviewed one and has no recheck/);
  untouched(p, before);
  task(p.project, ['record', 'DH-2', 'recheck', '--file', writeJsonFile(tmp(), 'r.json', { subject: 'code', head: prep.steps[1].merge, findings: [] })], { as: 'claude:reviewer' });
  assert.deepEqual(laneLand(p.project, { actor: COORD }).stages, { 'DH-1': 'ACCEPTANCE', 'DH-2': 'ACCEPTANCE' });
  assert.equal(originMain(p), prep.head);
});

test('different words of one line of a JSON file and of an import stay in one batch, and the reviewer is shown each composed line', () => {
  const files = (a, b) => ({
    'data.json': `{ "text": "the ${a} word and the ${b} word of one string" }\n`,
    'lib.mjs': `import { ${a}, middle, ${b} } from './names.mjs';\n`,
  });
  const p = fixture({ base: files('first', 'last'), adds: { 'DH-1': files('FIRST', 'last'), 'DH-2': files('first', 'LAST') } });
  const prep = lanePrep(p.project, ['DH-1', 'DH-2']);
  assert.equal(prep.ok, true, prep.lines.join('\n'));
  for (const [f, text] of Object.entries(files('FIRST', 'LAST'))) assert.equal(`${git(p.project, 'show', `${prep.head}:${f}`)}\n`, text);
  JSON.parse(git(p.project, 'show', `${prep.head}:data.json`));
  const material = fs.readFileSync(path.join(p.project, '.harness/integration/lane', prep.lane, 'recheck-DH-2.txt'), 'utf8');
  for (const f of ['data.json', 'lib.mjs']) assert.ok(material.includes(`--- ${f}: 1 line(s) composed by the merge`), material);
  assert.equal(laneDrop(p.project).ok, true);
});

test('a code file whose merged text is not valid is not merged: the task is left out with a hand-off for its claimant, and the lane goes on', () => {
  const p = fixture({ file: 'app.mjs' });
  const before = originMain(p);
  const prep = lanePrep(p.project, ['DH-1', 'DH-2']);
  assert.equal(prep.ok, false);
  assert.deepEqual([prep.added, prep.missing, prep.conflicts.map((c) => [c.task, c.files])], [['DH-1'], ['DH-2'], [['DH-2', ['app.mjs']]]]);
  const { record } = prep.conflicts[0];
  assert.match(prep.lines.join('\n'), /DH-2: app\.mjs: the merged text is not valid JavaScript, so the file keeps its conflicts\nDH-2: left out: app\.mjs conflicts with the lane/);
  assert.ok(prep.lines.join('\n').includes(record));
  // The hand-off holds both sides of the file, the lane commit (and so the task) behind the other side, and the claimant's route.
  const text = fs.readFileSync(record, 'utf8');
  assert.match(text, /^[0-9a-f]+ Integrate DH-1 \(/m);
  assert.match(text, /^\+.*one very long line/m);
  assert.match(text, /^\+.*do not touch/m);
  // DH-1361: the route is the hornbook-conflict run, not a merge by hand; the recheck of the repaired head stays.
  assert.ok(text.includes('hb run hornbook-conflict --task DH-2') && text.includes('hb run hornbook-recheck --task DH-2 --subject code'), text);
  assert.doesNotMatch(text, /git worktree add/);
  // The time the conflict was recorded is the pump's retry key.
  assert.ok(Date.parse(prep.conflicts[0].at) > 0, prep.conflicts[0].at);
  // The lane holds DH-1 alone and nothing is left half merged.
  const status = laneStatus(p.project);
  assert.deepEqual([status.steps.map((s) => s.task), git(status.worktree, 'status', '--porcelain')], [['DH-1'], '']);
  assert.ok(status.lines.join('\n').includes(`DH-2: left out, app.mjs conflict; hand-off for its claimant: ${record}`));
  // DH-1254: the lane worktree lies in the test's own folder, and a dropped lane leaves nothing in the temporary folder.
  assert.ok(status.worktree.startsWith(TEST_TMP + path.sep), status.worktree);
  assert.equal(laneDrop(p.project).ok, true);
  assert.deepEqual(fs.readdirSync(os.tmpdir()).filter((n) => n.startsWith('hb-lane')), []);
  untouched(p, before);
});

// DH-1353: a word merge whose result still held a marker was committed as "conflict merged word by word".
test('a prose conflict that leaves a conflict marker after the word merge is left out with its hand-off, and no merge commit holds the marker', () => {
  const p = fixture({ file: 'guide.md', mark: true });
  const before = originMain(p);
  const prep = lanePrep(p.project, ['DH-1', 'DH-2']);
  assert.equal(prep.ok, false, prep.lines.join('\n'));
  assert.deepEqual([prep.added, prep.missing, prep.conflicts.map((c) => [c.task, c.files])], [['DH-1'], ['DH-2'], [['DH-2', ['guide.md']]]]);
  const { record } = prep.conflicts[0];
  assert.match(prep.lines.join('\n'), /DH-2: guide\.md: a conflict marker is left after the word merge, so the file stays as git left it\nDH-2: left out: guide\.md conflicts with the lane/);
  assert.ok(fs.existsSync(record), record);
  const status = laneStatus(p.project);
  assert.deepEqual([status.steps.map((s) => s.task), git(status.worktree, 'status', '--porcelain')], [['DH-1'], '']);
  // No commit on the lane holds a marker.
  assert.equal(git(p.project, 'log', '--format=%H', '-G<<<<<<< ', `${before}..${prep.head}`, '--', 'guide.md'), '');
  assert.equal(laneDrop(p.project).ok, true);
  untouched(p, before);
});

// DH-1444: a repair line names the reject, claim, refresh and run commands in that order, and whose decision the reject is.
function repairRoute(line, id) {
  const at = [`hb task reject ${id} --to IMPLEMENTING`, `hb task claim ${id}`, `hb task refresh ${id}`, `hb run hornbook-task --task ${id}`].map((c) => line.indexOf(c));
  assert.ok(at[0] >= 0 && at.every((n, i) => i === 0 || n > at[i - 1]), `the route is out of order or missing (${at}): ${line}`);
  assert.match(line, /rejecting finished work is the owner's or the coordinator's decision/);
}

test('failed checks name the failing test and the task whose file it names; hb lane split builds the lane again without it, or with its first half', () => {
  const p = fixture();
  const before = originMain(p);
  lanePrep(p.project, ['DH-1', 'DH-2']);
  process.env.FAKE_CHECK_FAIL = 'src/dh-2/DH-2.txt';
  let failed;
  try { failed = laneCheck(p.project); } finally { delete process.env.FAKE_CHECK_FAIL; }
  assert.deepEqual([failed.ok, failed.suspects], [false, ['DH-2']]);
  assert.match(failed.lines.join('\n'), /not ok 1 - src\/dh-2\/DH-2\.txt[\s\S]*next: hb lane split DH-2 /);
  // DH-1291: one line names the suspect's claimant and the build that repairs it, printed and never started.
  // DH-1444: the build is reached by the route hb accepts for a task at VERIFY: reject, claim, refresh, run.
  const repair = failed.lines.filter((l) => l.startsWith('repair: DH-2:'));
  assert.equal(repair.length, 1, failed.lines.join('\n'));
  assert.match(repair[0], /codex:w2/);
  repairRoute(repair[0], 'DH-2');
  assert.match(laneStatus(p.project).next, /^hb lane split/);
  for (const advice of [failed.lines.join('\n'), laneStatus(p.project).next]) {
    assert.match(advice, /named tasks.*excluded.*later lane/);
    assert.match(advice, /first half.*rounded up/);
  }
  assert.match(message(() => laneSplit(p.project, ['DH-3'])), /DH-3 is not on the lane/);
  // DH-1308: naming every task drops the lane; each named task waits for the next lane.
  const all = laneSplit(p.project, ['DH-1', 'DH-2']);
  assert.deepEqual([all.steps, all.left, laneStatus(p.project).lane], [[], ['DH-1', 'DH-2'], null]);
  assert.match(all.lines.join('\n'), /DH-1 DH-2 wait for the next lane: hb lane prep DH-1 DH-2 once each is ready/);
  lanePrep(p.project, ['DH-1', 'DH-2']);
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
  // DH-1291: a lane of one names its claimant and the repair build too, with no split.
  const repair = failed.lines.filter((l) => l.startsWith('repair: DH-1:'));
  assert.equal(repair.length, 1, failed.lines.join('\n'));
  assert.match(repair[0], /codex:w1/);
  assert.match(repair[0], /nothing is started/);
  assert.doesNotMatch(repair[0], /hb lane split/);
  repairRoute(repair[0], 'DH-1');
  const status = laneStatus(p.project);
  assert.deepEqual(status.steps, prep.steps, 'failed advice does not run a split or change selection');
  for (const advice of [failed.lines.join('\n'), status.next]) {
    assert.match(advice, /one-task lane cannot be split/);
    assert.match(advice, /fix the cause and run hb lane check again/);
    assert.match(advice, /hb lane drop.*hb lane prep DH-1/);
    assert.doesNotMatch(advice, /hb lane split/);
  }
  assert.match(message(() => laneSplit(p.project, [])), /leaves every task/);
  // DH-1308: naming the one task names every task, so the split drops the lane as hb lane drop does.
  const all = laneSplit(p.project, ['DH-1']);
  assert.deepEqual([all.steps, all.left, laneStatus(p.project).lane], [[], ['DH-1'], null]);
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
