// DH-1485: when a test file fails alone in the lane's check, hb lane check runs that file at the lane's base and then at
// each task's merge in order, and names the first merge where it fails as the suspect. Fixture evidence only: the suite
// fails on FILE and prints paths DH-1 and DH-3 changed; singleTest fails FILE where DH-2's file exists (or always, with
// BISECT_ALWAYS), and logs each run.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { laneCheck, lanePrep } from '../src/lane.mjs';
import { fixture } from './lane-fixture.mjs';

// No case here exercises heavy-slot admission, so the check runs without waiting for a slot (docs/testing.md).
process.env.HB_HEAVY_CHECKS = '0';
// A file every commit of the lane holds; the fake singleTest takes it as its test file.
const FILE = 'app.mjs';

function lane({ single = true } = {}) {
  const p = fixture({ third: true });
  const rel = path.join(p.project, '.harness/releases/test'), shared = path.join(rel, 'archon/hornbook/.shared');
  fs.writeFileSync(path.join(rel, 'suite.cjs'), `const fs = require('fs');
fs.writeFileSync(process.env.HB_TEST_RESULTS, JSON.stringify([{ id: ${JSON.stringify(FILE)}, status: 'failed' }]));
console.log('not ok 1 - src/dh-1/DH-1.txt');
console.log('not ok 2 - src/dh-3/DH-3.txt');
process.exit(1);
`);
  fs.writeFileSync(path.join(rel, 'alone.cjs'), `const fs = require('fs');
const id = process.argv[2], fail = !!process.env.BISECT_ALWAYS || fs.existsSync('src/dh-2/DH-2.txt');
fs.appendFileSync(process.env.BISECT_LOG, id + '\\n');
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
  const prep = lanePrep(p.project, ['DH-1', 'DH-2', 'DH-3']);
  assert.equal(prep.ok, true, prep.lines.join('\n'));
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
  // The rerun at the lane head, then the base, DH-1's merge and DH-2's merge; DH-3's merge is not run.
  assert.deepEqual(runs(), [FILE, FILE, FILE, FILE]);
});

test('a failure that predates the lane', () => {
  const { p } = lane();
  process.env.BISECT_ALWAYS = '1';
  let checked;
  try { checked = laneCheck(p.project); } finally { delete process.env.BISECT_ALWAYS; }
  assert.equal(checked.ok, false, checked.lines.join('\n'));
  assert.deepEqual(checked.suspects, [], checked.lines.join('\n'));
  const lines = bisected(checked);
  assert.equal(lines.length, 1, checked.lines.join('\n'));
  assert.ok(lines[0].includes(FILE) && /predates the lane/.test(lines[0]), lines[0]);
  assert.equal(checked.lines.filter((l) => l.startsWith('repair:')).length, 0, checked.lines.join('\n'));
  // The rerun at the lane head and the one at the base; no merge is run.
  assert.equal(runs().length, 2);
});

test('no singleTest', () => {
  const { p } = lane({ single: false });
  const checked = laneCheck(p.project);
  assert.equal(checked.ok, false, checked.lines.join('\n'));
  assert.deepEqual(checked.suspects, ['DH-1', 'DH-3'], checked.lines.join('\n'));
  assert.deepEqual([bisected(checked), runs()], [[], []]);
});
