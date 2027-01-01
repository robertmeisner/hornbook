// DH-1485: when a test file fails alone in the lane's check, hb lane check runs that file at the lane's base and then at
// each task's merge in order, and names the first merge where it fails as the suspect. Fixture evidence only: the suite
// fails on FILE and prints paths DH-1 and DH-3 changed; singleTest fails FILE where DH-2's file exists (or always, with
// BISECT_ALWAYS), prints DH-2's file when it fails, and logs each run. DH-2376: before a merge is named, the file runs at
// the base twice more. DH-2416: a named task with no link to the failure runs at its merge up to twice more; it is marked
// possibly flaky only when a rerun there passes. The prepared three-task lane is made once and put back for each case
// (DH-3005), without the result, the logs and the hook of the case before; `lfs` and `imports` change its base, so each has its own.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { laneCheck, laneDrop, lanePrep } from '../src/lane.mjs';
import { git } from './backlog-helpers.mjs';
import { LANE_ENV, fixture } from './lane-fixture.mjs';
import { preparedOnce } from './rewind.mjs';
import { sealRelease } from './release-fixture.mjs';

// No case here exercises heavy-slot admission, so the check runs without waiting for a slot (docs/testing.md).
process.env.HB_HEAVY_CHECKS = '0';
// A file every commit of the lane holds; the fake singleTest takes it as its test file.
const FILE = 'app.mjs';

function prepare(p) {
  const prep = lanePrep(p.project, ['DH-1', 'DH-2', 'DH-3']);
  assert.equal(prep.ok, true, prep.lines.join('\n'));
  return prep;
}
const preparedLane = preparedOnce(() => {
  const p = fixture({ third: true });
  return { p, prep: prepare(p) };
}, { env: LANE_ENV });

// With `lfs`, the release runs lfs as pointers and the lane's base makes every task's src/dh-N/DH-N.txt LFS-filtered;
// after the prep merges, the repository's required smudge filter fails unless GIT_LFS_SKIP_SMUDGE=1, as git-lfs with no
// LFS store does (DH-1517). `flakyBase`: how many runs of the file pass at the base (where DH-1's file is absent) before
// it fails there; 0 never fails it there. `failOnce`: only the first run alone, the rerun at the lane head, fails.
// `name`: the name the suite reports as failed, FILE unless a case needs one that is no file. `runner`: every run prints a runner line naming DH-2's file, and a failure prints nothing more. `imports`: the
// failing file imports DH-2's file by a relative path. `flakyMerge`: at DH-2's merge (DH-2's file present, DH-3's absent)
// the file fails only on its first run there, counted with a marker file of its own. `silent`: the run at the base exits 1
// and lists no failure.
function lane({ single = true, lfs = false, flakyBase = 0, failOnce = false, name = FILE, runner = false, imports = false, flakyMerge = false, silent = false } = {}) {
  const own = lfs || imports;
  const { p, prep } = own ? { p: fixture({ third: true, ...(imports && { base: { [FILE]: "import './src/dh-2/DH-2.txt';\n" } }) }) } : preparedLane();
  const rel = path.join(p.project, '.harness/releases/test'), shared = path.join(rel, 'archon/hornbook/.shared');
  fs.writeFileSync(path.join(rel, 'suite.cjs'), `const fs = require('fs');
fs.writeFileSync(process.env.HB_TEST_RESULTS, JSON.stringify([{ id: ${JSON.stringify(name)}, status: 'failed' }]));
console.log('not ok 1 - src/dh-1/DH-1.txt');
console.log('not ok 2 - src/dh-3/DH-3.txt');
process.exit(1);
`);
  fs.writeFileSync(path.join(rel, 'alone.cjs'), `const fs = require('fs');
const id = process.argv[2], atBase = !fs.existsSync('src/dh-1/DH-1.txt');
const baseRuns = fs.existsSync(process.env.BISECT_LOG) ? fs.readFileSync(process.env.BISECT_LOG, 'utf8').split('\\n').filter((l) => l === 'base').length : 0;
const atMerge = ${flakyMerge} && fs.existsSync('src/dh-2/DH-2.txt') && !fs.existsSync('src/dh-3/DH-3.txt');
const marker = process.env.BISECT_LOG + '.merge', againAtMerge = atMerge && fs.existsSync(marker);
if (atMerge) fs.writeFileSync(marker, '');
const later = ${failOnce} && fs.existsSync(process.env.BISECT_LOG);
const fail = !!process.env.BISECT_ALWAYS || (fs.existsSync('src/dh-2/DH-2.txt') && !againAtMerge && !later) || (${flakyBase} > 0 && atBase && baseRuns >= ${flakyBase});
fs.appendFileSync(process.env.BISECT_LOG, (atBase ? 'base' : id) + '\\n');
if (${runner}) console.log('> node test/run.mjs src/dh-2/DH-2.txt ' + id);
else if (fail) console.log('not ok 1 - src/dh-2/DH-2.txt');
if (${silent} && atBase) process.exit(1);
fs.writeFileSync(process.env.HB_TEST_RESULTS, JSON.stringify([{ id, status: fail ? 'failed' : 'passed' }]));
process.exit(fail ? 1 : 0);
`);
  const full = { test: `"${process.execPath.replaceAll('\\', '/')}" "${path.join(rel, 'suite.cjs').replaceAll('\\', '/')}"` };
  fs.writeFileSync(path.join(shared, 'checks.json'), JSON.stringify(full));
  if (single) fs.writeFileSync(path.join(shared, 'check-tiers.json'), JSON.stringify({ quick: full, full, singleTest: [process.execPath, path.join(rel, 'alone.cjs'), '{test}'] }));
  sealRelease(rel);
  const proc = path.join(p.root, 'empty-proc');
  fs.mkdirSync(proc, { recursive: true });
  process.env.HB_TEST_PROC_ROOT = proc;
  process.env.BISECT_LOG = path.join(p.root, 'bisect.log');
  if (lfs) {
    fs.writeFileSync(path.join(shared, 'lfs.json'), JSON.stringify({ runs: 'pointers' }));
    sealRelease(rel);
    fs.writeFileSync(path.join(p.project, '.gitattributes'), '*.txt filter=lfs diff=lfs merge=lfs -text\n');
    git(p.project, 'add', '.gitattributes');
    git(p.project, 'commit', '-qm', 'LFS-filtered task files');
    git(p.project, 'push', '-q', 'origin', 'main');
  }
  if (!own) return { p, prep };
  const ownPrep = prepare(p);
  if (lfs) {
    const filter = path.join(p.root, 'lfs-filter.cjs'), cmd = (mode) => `"${process.execPath.replaceAll('\\', '/')}" "${filter.replaceAll('\\', '/')}" ${mode}`;
    fs.writeFileSync(filter, `const input = require('fs').readFileSync(0);
if (process.argv[2] === 'smudge' && process.env.GIT_LFS_SKIP_SMUDGE !== '1') { console.error('no LFS store'); process.exit(1); }
process.stdout.write(input);
`);
    git(p.project, 'config', 'filter.lfs.smudge', cmd('smudge'));
    git(p.project, 'config', 'filter.lfs.clean', cmd('clean'));
    git(p.project, 'config', 'filter.lfs.required', 'true');
  }
  return { p, prep: ownPrep };
}
const runs = () => (fs.existsSync(process.env.BISECT_LOG) ? fs.readFileSync(process.env.BISECT_LOG, 'utf8').trim().split('\n') : []);
const bisected = (checked) => checked.lines.filter((l) => l.startsWith('bisected:'));
// DH-2802: one line per run that gave an answer, directly under the bisected: line, each with its commit and a kept log.
const ranAlone = (p, checked, expected) => {
  const text = checked.lines.join('\n'), lines = checked.lines.filter((l) => l.startsWith('  run alone: '));
  assert.equal(lines.length, expected.length, text);
  if (lines.length) assert.equal(checked.lines.indexOf(lines[0]), checked.lines.indexOf(bisected(checked)[0]) + 1, text);
  expected.forEach(([where, commit, result], i) => {
    assert.ok(lines[i].startsWith(`  run alone: ${FILE} at ${where} (${commit.slice(0, 12)}): ${result} in `), lines[i]);
    assert.ok(fs.statSync(path.join(p.project, lines[i].split('; output ')[1])).isFile(), lines[i]);
  });
};
const BASE = 'the lane\'s base';
// DH-2690: what the landing page of hb ui names, kept in the lane's record.
const kept = (p) => JSON.parse(fs.readFileSync(path.join(p.project, '.harness/integration/lane/current.json'), 'utf8')).result.failedTest;

test('the first failing merge is the suspect', () => {
  const { p, prep } = lane();
  const checked = laneCheck(p.project);
  assert.equal(checked.ok, false, checked.lines.join('\n'));
  // The failing output names DH-1's and DH-3's files; the run of FILE at each merge names DH-2.
  assert.deepEqual(checked.suspects, ['DH-2'], checked.lines.join('\n'));
  assert.ok(checked.lines.some((l) => l.includes('next: hb lane split DH-2 ')), checked.lines.join('\n'));
  const merge = prep.steps.find((s) => s.task === 'DH-2').merge.slice(0, 12);
  const lines = bisected(checked);
  assert.equal(lines.length, 1, checked.lines.join('\n'));
  assert.ok(lines[0].includes(FILE) && lines[0].includes('DH-2') && lines[0].includes(merge), lines[0]);
  // The rerun at the lane head, then the base, DH-1's merge and DH-2's merge, then the base twice more; DH-3's merge is not run.
  assert.deepEqual(runs(), [FILE, 'base', FILE, FILE, 'base', 'base']);
  assert.equal(checked.bisect.possiblyFlaky, undefined);
  assert.equal(checked.lines.filter((l) => l.startsWith('repair: DH-2:') && l.includes('hb task reject DH-2')).length, 1, checked.lines.join('\n'));
  assert.deepEqual(kept(p), { file: FILE, task: 'DH-2', uncertain: false });
});

test('the bisect checks out each commit with the release lfs environment', () => {
  const { p, prep } = lane({ lfs: true });
  const checked = laneCheck(p.project);
  assert.equal(checked.ok, false, checked.lines.join('\n'));
  // Without GIT_LFS_SKIP_SMUDGE the checkout of DH-1's merge fails and the name match names DH-1 and DH-3.
  assert.deepEqual(checked.suspects, ['DH-2'], checked.lines.join('\n'));
  const merge = prep.steps.find((s) => s.task === 'DH-2').merge.slice(0, 12);
  const lines = bisected(checked);
  assert.equal(lines.length, 1, checked.lines.join('\n'));
  assert.ok(lines[0].includes(FILE) && lines[0].includes('DH-2') && lines[0].includes(merge), lines[0]);
});

test('a failure that predates the lane', () => {
  const { p, prep } = lane();
  process.env.BISECT_ALWAYS = '1';
  let checked;
  try { checked = laneCheck(p.project); } finally { delete process.env.BISECT_ALWAYS; }
  assert.equal(checked.ok, false, checked.lines.join('\n'));
  assert.deepEqual(checked.suspects, [], checked.lines.join('\n'));
  const lines = bisected(checked);
  assert.equal(lines.length, 1, checked.lines.join('\n'));
  assert.ok(lines[0].includes(FILE) && /predates the lane/.test(lines[0]), lines[0]);
  assert.equal(checked.lines.filter((l) => l.startsWith('repair:')).length, 0, checked.lines.join('\n'));
  // DH-2350: the result tells the pump that the integration branch itself fails.
  assert.deepEqual(checked.bisect, { file: FILE, base: prep.steps[0].base });
  assert.deepEqual(kept(p), { file: FILE, task: null, uncertain: false });
  // The rerun at the lane head and the one at the base; no merge is run.
  assert.deepEqual(runs(), [FILE, 'base']);
  ranAlone(p, checked, [[BASE, prep.steps[0].base, 'failed']]);
});

// DH-2350: a checkout the bisect cannot make is said with its commit, and the name match still decides the suspects.
test('a bisect whose checkout of the base fails says so', () => {
  const { p, prep } = lane();
  const base = prep.steps[0].base;
  // A post-checkout hook's exit status is git checkout's; the worktree add at the lane head passes it.
  fs.writeFileSync(path.join(p.project, '.git/hooks/post-checkout'), `#!/bin/sh
if [ "$2" = "${base}" ]; then echo "checkout refused at the base" >&2; exit 1; fi
`, { mode: 0o755 });
  const checked = laneCheck(p.project);
  assert.equal(checked.ok, false, checked.lines.join('\n'));
  const skipped = checked.lines.filter((l) => l.startsWith('bisect not run:'));
  assert.equal(skipped.length, 1, checked.lines.join('\n'));
  assert.ok(skipped[0].includes(FILE) && skipped[0].includes(base.slice(0, 12)), skipped[0]);
  assert.deepEqual(bisected(checked), [], checked.lines.join('\n'));
  assert.equal(checked.bisectSkipped?.file, FILE);
  assert.deepEqual(kept(p), { file: FILE, task: null, uncertain: false });
  assert.equal(checked.bisect, undefined);
  assert.deepEqual(checked.suspects, ['DH-1', 'DH-3'], checked.lines.join('\n'));
});

// DH-2350: a run that ends with an error and lists no failure proves nothing about the base, so it is said and not believed.
test('a run at the base that fails without listing a failure is not taken for a failure there', () => {
  const { p, prep } = lane({ silent: true });
  const checked = laneCheck(p.project);
  const text = checked.lines.join('\n'), base = prep.steps[0].base;
  assert.equal(checked.ok, false, text);
  assert.deepEqual([checked.bisect, bisected(checked)], [undefined, []], text);
  assert.ok(checked.bisectSkipped?.reason.startsWith(`the run of ${FILE} alone at ${base.slice(0, 12)} exited 1 and listed no failure; output `), text);
  assert.deepEqual(checked.suspects, ['DH-1', 'DH-3'], text);
  assert.deepEqual(runs(), [FILE, 'base']);
});

// DH-2376: a file that fails at the base only on a later run names no task. DH-2802: it passed there too, so it is
// reported as unsteady with its counts, and nobody is sent to repair the branch.
test('a file that fails at the base only now and then names no task', () => {
  for (const passes of [1, 2]) {
    const { p, prep } = lane({ flakyBase: passes });
    const checked = laneCheck(p.project);
    const text = checked.lines.join('\n'), [{ base, merge: one }, { merge: two }] = prep.steps;
    assert.equal(checked.ok, false, text);
    assert.deepEqual(checked.bisect, { file: FILE, base, unsteady: { commit: base, passed: passes, runs: passes + 1 } }, text);
    assert.deepEqual(checked.suspects, [], text);
    assert.equal(checked.lines.filter((l) => l.includes('hb task reject')).length, 0, text);
    const lines = bisected(checked);
    assert.equal(lines.length, 1, text);
    assert.ok(lines[0].includes('unsteady') && lines[0].includes(`${BASE} ${base.slice(0, 12)}`) && lines[0].includes(`${passes} of ${passes + 1} runs`), lines[0]);
    assert.match(checked.lines.at(-1), /next: when the computer is less busy, run hb lane check again/);
    assert.doesNotMatch(text, /already fails|predates the lane|fix the cause on the target/);
    // The base passes once, DH-2's merge fails, and a later run at the base fails.
    assert.deepEqual(runs(), [FILE, 'base', FILE, FILE, ...Array(passes).fill('base')]);
    ranAlone(p, checked, [[BASE, base, 'passed'], ['the merge of DH-1', one, 'passed'], ['the merge of DH-2', two, 'failed'],
      ...(passes === 2 ? [[BASE, base, 'passed']] : []), [BASE, base, 'failed']]);
  }
});

// DH-2802: the last merge is the batch's own code, so a pass there after the failed rerun shows an unsteady file.
test('a file that passes at the base and at every merge is unsteady on the lane head and names no task', () => {
  const { p, prep } = lane({ failOnce: true });
  const checked = laneCheck(p.project);
  const text = checked.lines.join('\n'), base = prep.steps[0].base, head = prep.steps.at(-1).merge;
  assert.equal(checked.ok, false, text);
  assert.deepEqual(checked.bisect, { file: FILE, base, unsteady: { commit: head, passed: 1, runs: 2 } }, text);
  assert.deepEqual(checked.suspects, [], text);
  assert.doesNotMatch(text, /hb task reject/);
  const lines = bisected(checked);
  assert.equal(lines.length, 1, text);
  assert.ok(lines[0].includes('unsteady') && lines[0].includes(`the lane head ${head.slice(0, 12)}`) && lines[0].includes('1 of 2 runs'), lines[0]);
  assert.match(checked.lines.at(-1), /next: when the computer is less busy, run hb lane check again/);
  assert.deepEqual(runs(), [FILE, 'base', FILE, FILE, FILE]);
  ranAlone(p, checked, [[BASE, base, 'passed'], ...prep.steps.map((s) => [`the merge of ${s.task}`, s.merge, 'passed'])]);
});

// DH-2802: a name that is no file at these commits ran nowhere, so it never passed and is not called unsteady.
test('a failing name that is no file of the lane is not called unsteady', () => {
  const name = 'no such file';
  const { p } = lane({ name });
  const checked = laneCheck(p.project);
  assert.equal(checked.ok, false, checked.lines.join('\n'));
  assert.equal(checked.bisect, undefined);
  assert.deepEqual(bisected(checked), []);
  ranAlone(p, checked, []);
  assert.deepEqual(checked.suspects, ['DH-1', 'DH-3'], checked.lines.join('\n'));
  // Only the rerun at the lane head.
  assert.deepEqual(runs(), [name]);
});

// DH-2376: a runner line every run prints is no link. DH-2416: with no other link, a rerun at the merge that passes
// marks the named task possibly flaky.
test('a blamed task with no link to the failure gets no reject instructions', () => {
  const { p } = lane({ runner: true, flakyMerge: true });
  const checked = laneCheck(p.project);
  assert.equal(checked.ok, false, checked.lines.join('\n'));
  assert.equal(checked.bisect?.task, 'DH-2', checked.lines.join('\n'));
  assert.equal(checked.bisect.possiblyFlaky, true, checked.lines.join('\n'));
  assert.deepEqual(checked.suspects, ['DH-2'], checked.lines.join('\n'));
  assert.equal(checked.lines.filter((l) => l.includes('hb task reject')).length, 0, checked.lines.join('\n'));
  const flaky = checked.lines.filter((l) => l.startsWith('possibly flaky:'));
  assert.equal(flaky.length, 1, checked.lines.join('\n'));
  assert.ok(flaky[0].includes('DH-2') && flaky[0].includes(FILE), flaky[0]);
  assert.deepEqual(kept(p), { file: FILE, task: 'DH-2', uncertain: true });
  // After the base reruns, one more run at DH-2's merge passes, so no second one is made.
  assert.deepEqual(runs(), [FILE, 'base', FILE, FILE, 'base', 'base', FILE]);
});

// DH-2416: a failure with no link that every rerun at the merge reproduces is the task's own, so it is named for repair.
test('a failure that every rerun at the merge reproduces names the task for repair', () => {
  const { p, prep } = lane({ runner: true });
  const checked = laneCheck(p.project);
  assert.equal(checked.ok, false, checked.lines.join('\n'));
  assert.equal(checked.bisect?.task, 'DH-2', checked.lines.join('\n'));
  assert.equal(checked.bisect.possiblyFlaky, undefined, checked.lines.join('\n'));
  assert.deepEqual(checked.suspects, ['DH-2'], checked.lines.join('\n'));
  assert.equal(checked.lines.filter((l) => l.startsWith('possibly flaky:')).length, 0, checked.lines.join('\n'));
  assert.equal(checked.lines.filter((l) => l.startsWith('repair: DH-2:') && l.includes('hb task reject DH-2')).length, 1, checked.lines.join('\n'));
  const merge = prep.steps.find((s) => s.task === 'DH-2').merge.slice(0, 12);
  const lines = bisected(checked);
  assert.equal(lines.length, 1, checked.lines.join('\n'));
  assert.ok(lines[0].includes('DH-2') && lines[0].includes(merge) && lines[0].includes('reproduced'), lines[0]);
  // After the base reruns, two more runs at DH-2's merge, both failing.
  assert.deepEqual(runs(), [FILE, 'base', FILE, FILE, 'base', 'base', FILE, FILE]);
});

test('a relative import links the blamed task', () => {
  const { p } = lane({ runner: true, imports: true });
  const checked = laneCheck(p.project);
  assert.equal(checked.ok, false, checked.lines.join('\n'));
  assert.equal(checked.bisect?.task, 'DH-2', checked.lines.join('\n'));
  assert.equal(checked.bisect.possiblyFlaky, undefined, checked.lines.join('\n'));
  assert.equal(checked.lines.filter((l) => l.startsWith('possibly flaky:')).length, 0, checked.lines.join('\n'));
});

test('no singleTest', () => {
  const { p } = lane({ single: false });
  const checked = laneCheck(p.project);
  assert.equal(checked.ok, false, checked.lines.join('\n'));
  assert.deepEqual(checked.suspects, ['DH-1', 'DH-3'], checked.lines.join('\n'));
  assert.deepEqual([bisected(checked), runs()], [[], []]);
  assert.deepEqual(kept(p), { file: null, task: null, uncertain: false });
});

test('the failed file and its task stay with the lane once it is dropped', () => {
  const { p, prep } = lane();
  assert.equal(laneCheck(p.project).ok, false);
  const failedTest = { file: FILE, task: 'DH-2', uncertain: false };
  assert.deepEqual(kept(p), failedTest);
  assert.equal(laneDrop(p.project).ok, true);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(p.project, '.harness/integration/lane', prep.lane, 'lane.json'), 'utf8')).result.failedTest, failedTest);
});
