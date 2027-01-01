// DH-1357: hb lane check runs the release's afterFix tier (the tests of the changed files) before the whole suite and
// stops when it fails. Fixture evidence only: the afterFix command is a fake script that counts its runs, records the
// HB_CHANGED_BASE it was given and, with AFTERFIX_FAIL, prints a path DH-2 changed and exits 3.
// DH-1455: with AFTERFIX_WHOLE it writes that text into HB_CHANGED_WHOLE_SUITE and a results file, as a changed command that ran the
// whole suite does.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { laneCheck, laneLand, lanePrep, laneStatus } from '../src/lane.mjs';
import { COORD, fixture, checksRun, receipts, message } from './lane-fixture.mjs';
import { sealRelease } from './release-fixture.mjs';

// No case here exercises heavy-slot admission, so the check runs without waiting for a slot (docs/testing.md).
process.env.HB_HEAVY_CHECKS = '0';

function withAfterFix(p) {
  const rel = path.join(p.project, '.harness/releases/test');
  fs.writeFileSync(path.join(rel, 'changed.cjs'), `const fs = require('fs');
fs.appendFileSync(process.env.AFTERFIX_COUNTER, 'x');
fs.writeFileSync(process.env.AFTERFIX_BASE, process.env.HB_CHANGED_BASE || '');
if (process.env.AFTERFIX_WHOLE && process.env.HB_CHANGED_WHOLE_SUITE) {
  fs.writeFileSync(process.env.HB_CHANGED_WHOLE_SUITE, process.env.AFTERFIX_WHOLE);
  fs.writeFileSync(process.env.HB_TEST_RESULTS, JSON.stringify([{ id: 'test/a.test.mjs', status: 'passed' }]));
}
if (process.env.AFTERFIX_FAIL) { console.log('not ok 1 - src/dh-2/DH-2.txt'); process.exit(3); }
`);
  const command = `"${process.execPath.replaceAll('\\', '/')}" "${path.join(rel, 'changed.cjs').replaceAll('\\', '/')}"`;
  fs.writeFileSync(path.join(rel, 'archon/hornbook/.shared/check-tiers.json'), JSON.stringify({ afterFix: { test: command } }));
  sealRelease(rel);
  process.env.AFTERFIX_COUNTER = path.join(p.root, 'afterfix.count');
  process.env.AFTERFIX_BASE = path.join(p.root, 'afterfix.base');
  const prep = lanePrep(p.project, ['DH-1', 'DH-2']);
  assert.equal(prep.ok, true, prep.lines.join('\n'));
  return p;
}
const afterFixRuns = (p) => (fs.existsSync(process.env.AFTERFIX_COUNTER) ? fs.readFileSync(process.env.AFTERFIX_COUNTER, 'utf8').length : 0);
const STATE = (p) => path.join(p.project, '.harness/integration/lane/current.json');
const laneState = (p) => JSON.parse(fs.readFileSync(STATE(p), 'utf8'));

function failing(p) {
  process.env.AFTERFIX_FAIL = '1';
  try { return laneCheck(p.project); } finally { delete process.env.AFTERFIX_FAIL; }
}

function whole(p, run = () => laneCheck(p.project), text = 'whole suite') {
  process.env.AFTERFIX_WHOLE = text;
  try { return run(); } finally { delete process.env.AFTERFIX_WHOLE; }
}

test('a failing afterFix command stops the lane check before the whole suite', () => {
  const p = withAfterFix(fixture());
  const checked = failing(p);
  assert.equal(checked.ok, false, checked.lines.join('\n'));
  assert.equal(afterFixRuns(p), 1);
  assert.equal(checksRun(p), 0);
  assert.deepEqual(checked.suspects, ['DH-2']);
  assert.ok(checked.lines.some((l) => l.includes('hb lane split DH-2')), checked.lines.join('\n'));
  assert.ok(checked.lines.some((l) => /^changed tier test: exit 3/.test(l)), checked.lines.join('\n'));
  assert.ok(checked.lines.some((l) => /the whole suite did not run/.test(l)), checked.lines.join('\n'));
});

test('a passing afterFix command runs the whole suite once and the result lands', () => {
  const p = withAfterFix(fixture());
  const checked = laneCheck(p.project);
  assert.equal(checked.ok, true, checked.lines.join('\n'));
  assert.equal(afterFixRuns(p), 1);
  assert.equal(fs.readFileSync(process.env.AFTERFIX_BASE, 'utf8'), laneStatus(p.project).steps[0].base);
  assert.equal(checksRun(p), 1);
  const { records } = laneState(p).result;
  assert.deepEqual(records.map((r) => [r.name, r.timing.tier, r.exitCode]), [['test', 'full', 0]]);
  const landed = laneLand(p.project, { actor: COORD });
  assert.equal(landed.ok, true, landed.lines.join('\n'));
  assert.deepEqual(['DH-1', 'DH-2'].map((id) => receipts(p, id, 'verify').length), [1, 1]);
});

test('a failed afterFix check is never reused', () => {
  const p = withAfterFix(fixture());
  assert.equal(failing(p).ok, false);
  assert.deepEqual(laneState(p).result.records.map((r) => [r.timing.tier, r.exitCode]), [['afterFix', 3]]);
  assert.equal(laneStatus(p.project).checks, 'failed');
  assert.match(message(() => laneLand(p.project, { actor: COORD })), /the checks did not pass on the lane head/);
  const again = failing(p);
  assert.equal(again.ok, false);
  assert.equal(again.reused, undefined);
  assert.equal(afterFixRuns(p), 2);
  assert.equal(checksRun(p), 0);
});

test('an afterFix command that ran the whole suite and passed stands for the full check of its name (DH-1455)', () => {
  const p = withAfterFix(fixture());
  // DH-3022: the lane adds what the command left out, only from a first line in the agreed form, without control characters and shortened.
  const line = (text) => {
    const { ok, lines } = whole(p, () => laneCheck(p.project), text);
    assert.equal(ok, true, lines.join('\n'));
    fs.rmSync(process.env.AFTERFIX_COUNTER);
    fs.writeFileSync(STATE(p), JSON.stringify({ ...laneState(p), result: null })); // so that the next check runs again
    return lines.find((l) => l.startsWith('test: the changed tier ran the whole suite'));
  };
  const today = 'test: the changed tier ran the whole suite; not run again';
  assert.equal(line('left out: 31 test files, because nothing they depend on has changed\nmore\n'), `${today}; left out: 31 test files, because nothing they depend on has changed`);
  assert.equal(line(`left out: \u001b[2J2 files\r${'x'.repeat(5000)}`), `${today}; left out: [2J2 files ${'x'.repeat(286)}...`);
  assert.equal(line('a note\nleft out: 2 files'), today);
  const checked = whole(p);
  assert.equal(checked.ok, true, checked.lines.join('\n'));
  assert.ok(checked.lines.includes(today), checked.lines.join('\n'));
  assert.equal(afterFixRuns(p), 1);
  assert.equal(checksRun(p), 0);
  const { records } = laneState(p).result;
  assert.deepEqual(records.map((r) => [r.name, r.timing.tier, r.timing.wholeSuite, r.exitCode]), [['test', 'afterFix', true, 0]]);
  const again = laneCheck(p.project);
  assert.equal(again.reused, true, again.lines.join('\n'));
  assert.equal(afterFixRuns(p), 1);
  const landed = laneLand(p.project, { actor: COORD });
  assert.equal(landed.ok, true, landed.lines.join('\n'));
  assert.deepEqual(['DH-1', 'DH-2'].map((id) => receipts(p, id, 'verify').length), [1, 1]);
});

test('an afterFix command that wrote the file but failed runs no whole suite and is never reused (DH-1455)', () => {
  const p = withAfterFix(fixture());
  const checked = whole(p, () => failing(p));
  assert.equal(checked.ok, false, checked.lines.join('\n'));
  assert.equal(checksRun(p), 0);
  assert.ok(checked.lines.includes('the whole suite ran in the changed tier (afterFix) and failed'), checked.lines.join('\n'));
  assert.ok(!checked.lines.some((l) => l.includes('the whole suite did not run')), checked.lines.join('\n'));
  const again = whole(p, () => failing(p));
  assert.equal(again.ok, false);
  assert.equal(again.reused, undefined);
  assert.equal(afterFixRuns(p), 2);
  assert.equal(checksRun(p), 0);
});
