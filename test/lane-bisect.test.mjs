// DH-1485: when a test file fails alone in the lane's check, hb lane check runs that file at the lane's base and then at
// each task's merge in order, and names the first merge where it fails as the suspect. Fixture evidence only: the suite
// fails on FILE and prints paths DH-1 and DH-3 changed; singleTest fails FILE where DH-2's file exists (or always, with
// BISECT_ALWAYS), prints DH-2's file when it fails, and logs each run. DH-2376: before a merge is named, the file runs at
// the base twice more. DH-2416: a named task with no link to the failure runs at its merge up to twice more; it is marked
// possibly flaky only when a rerun there passes.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { laneCheck, lanePrep } from '../src/lane.mjs';
import { git } from './backlog-helpers.mjs';
import { fixture } from './lane-fixture.mjs';

// No case here exercises heavy-slot admission, so the check runs without waiting for a slot (docs/testing.md).
process.env.HB_HEAVY_CHECKS = '0';
// A file every commit of the lane holds; the fake singleTest takes it as its test file.
const FILE = 'app.mjs';

// With `lfs`, the release runs lfs as pointers and the lane's base makes every task's src/dh-N/DH-N.txt LFS-filtered;
// after the prep merges, the repository's required smudge filter fails unless GIT_LFS_SKIP_SMUDGE=1, as git-lfs with no
// LFS store does (DH-1517). `flakyBase`: the file fails at the base (where DH-1's file is absent) from its second run
// there on. `runner`: every run prints a runner line naming DH-2's file, and a failure prints nothing more. `imports`: the
// failing file imports DH-2's file by a relative path. `flakyMerge`: at DH-2's merge (DH-2's file present, DH-3's absent)
// the file fails only on its first run there, counted with a marker file of its own.
function lane({ single = true, lfs = false, flakyBase = false, runner = false, imports = false, flakyMerge = false } = {}) {
  const p = fixture({ third: true, ...(imports && { base: { [FILE]: "import './src/dh-2/DH-2.txt';\n" } }) });
  const rel = path.join(p.project, '.harness/releases/test'), shared = path.join(rel, 'archon/hornbook/.shared');
  fs.writeFileSync(path.join(rel, 'suite.cjs'), `const fs = require('fs');
fs.writeFileSync(process.env.HB_TEST_RESULTS, JSON.stringify([{ id: ${JSON.stringify(FILE)}, status: 'failed' }]));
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
const fail = !!process.env.BISECT_ALWAYS || (fs.existsSync('src/dh-2/DH-2.txt') && !againAtMerge) || (${flakyBase} && atBase && baseRuns >= 1);
fs.appendFileSync(process.env.BISECT_LOG, (atBase ? 'base' : id) + '\\n');
if (${runner}) console.log('> node test/run.mjs src/dh-2/DH-2.txt ' + id);
else if (fail) console.log('not ok 1 - src/dh-2/DH-2.txt');
fs.writeFileSync(process.env.HB_TEST_RESULTS, JSON.stringify([{ id, status: fail ? 'failed' : 'passed' }]));
process.exit(fail ? 1 : 0);
`);
  const full = { test: `"${process.execPath.replaceAll('\\', '/')}" "${path.join(rel, 'suite.cjs').replaceAll('\\', '/')}"` };
  fs.writeFileSync(path.join(shared, 'checks.json'), JSON.stringify(full));
  if (single) fs.writeFileSync(path.join(shared, 'check-tiers.json'), JSON.stringify({ quick: full, full, singleTest: [process.execPath, path.join(rel, 'alone.cjs'), '{test}'] }));
  const proc = path.join(p.root, 'empty-proc');
  fs.mkdirSync(proc, { recursive: true });
  process.env.HB_TEST_PROC_ROOT = proc;
  process.env.BISECT_LOG = path.join(p.root, 'bisect.log');
  if (lfs) {
    fs.writeFileSync(path.join(shared, 'lfs.json'), JSON.stringify({ runs: 'pointers' }));
    fs.writeFileSync(path.join(p.project, '.gitattributes'), '*.txt filter=lfs diff=lfs merge=lfs -text\n');
    git(p.project, 'add', '.gitattributes');
    git(p.project, 'commit', '-qm', 'LFS-filtered task files');
    git(p.project, 'push', '-q', 'origin', 'main');
  }
  const prep = lanePrep(p.project, ['DH-1', 'DH-2', 'DH-3']);
  assert.equal(prep.ok, true, prep.lines.join('\n'));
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
  return { p, prep };
}
const runs = () => (fs.existsSync(process.env.BISECT_LOG) ? fs.readFileSync(process.env.BISECT_LOG, 'utf8').trim().split('\n') : []);
const bisected = (checked) => checked.lines.filter((l) => l.startsWith('bisected:'));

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
  // The rerun at the lane head and the one at the base; no merge is run.
  assert.deepEqual(runs(), [FILE, 'base']);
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
  assert.equal(checked.bisect, undefined);
  assert.deepEqual(checked.suspects, ['DH-1', 'DH-3'], checked.lines.join('\n'));
});

// DH-2376: a file that fails at the base only on a later run predates the lane too, so no task is named.
test('a file that fails at the base only now and then names no task', () => {
  const { p, prep } = lane({ flakyBase: true });
  const checked = laneCheck(p.project);
  assert.equal(checked.ok, false, checked.lines.join('\n'));
  assert.deepEqual(checked.bisect, { file: FILE, base: prep.steps[0].base }, checked.lines.join('\n'));
  assert.deepEqual(checked.suspects, [], checked.lines.join('\n'));
  assert.equal(checked.lines.filter((l) => l.includes('hb task reject')).length, 0, checked.lines.join('\n'));
  // The base passes once, DH-2's merge fails, and the first run at the base again fails.
  assert.deepEqual(runs(), [FILE, 'base', FILE, FILE, 'base']);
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
});
