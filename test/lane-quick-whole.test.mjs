// DH-2341: a quick command gets its own HB_CHANGED_WHOLE_SUITE path in a lane check. One that passes, writes the file and
// writes a results file stands for its afterFix and full twins of the same name, which do not run. Fixture evidence
// only: the quick command is a fake script that counts its runs and, with QUICK_MARK, writes the marker; with
// QUICK_RESULTS also a results file; with QUICK_FAIL it prints a path DH-2 changed and exits 4.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { laneCheck, laneLand, lanePrep } from '../src/lane.mjs';
import { COORD, fixture, checksRun, receipts } from './lane-fixture.mjs';
import { sealRelease } from './release-fixture.mjs';

// No case here exercises heavy-slot admission, so the check runs without waiting for a slot (docs/testing.md).
process.env.HB_HEAVY_CHECKS = '0';

const node = (file) => `"${process.execPath.replaceAll('\\', '/')}" "${file.replaceAll('\\', '/')}"`;

// The lane of DH-1 and DH-2 on a release whose check-tiers.json names a counting quick command and a counting afterFix command.
function lane() {
  const p = fixture();
  const rel = path.join(p.project, '.harness/releases/test');
  fs.writeFileSync(path.join(rel, 'quick.cjs'), `const fs = require('fs');
fs.appendFileSync(${JSON.stringify(path.join(p.root, 'quick.count'))}, 'x');
if (process.env.QUICK_MARK && process.env.HB_CHANGED_WHOLE_SUITE) fs.writeFileSync(process.env.HB_CHANGED_WHOLE_SUITE, 'whole suite');
if (process.env.QUICK_RESULTS) fs.writeFileSync(process.env.HB_TEST_RESULTS, JSON.stringify([{ id: 'test/a.test.mjs', status: 'passed' }]));
if (process.env.QUICK_FAIL) { console.log('not ok 1 - src/dh-2/DH-2.txt'); process.exit(4); }
`);
  fs.writeFileSync(path.join(rel, 'afterfix.cjs'), `require('fs').appendFileSync(${JSON.stringify(path.join(p.root, 'afterfix.count'))}, 'x');\n`);
  const shared = path.join(rel, 'archon/hornbook/.shared');
  const full = JSON.parse(fs.readFileSync(path.join(shared, 'checks.json'), 'utf8'));
  fs.writeFileSync(path.join(shared, 'check-tiers.json'), JSON.stringify({ quick: { test: node(path.join(rel, 'quick.cjs')) }, full, afterFix: { test: node(path.join(rel, 'afterfix.cjs')) } }));
  sealRelease(rel);
  const prep = lanePrep(p.project, ['DH-1', 'DH-2']);
  assert.equal(prep.ok, true, prep.lines.join('\n'));
  return p;
}
const runs = (p, name) => (fs.existsSync(path.join(p.root, `${name}.count`)) ? fs.readFileSync(path.join(p.root, `${name}.count`), 'utf8').length : 0);
const records = (p) => JSON.parse(fs.readFileSync(path.join(p.project, '.harness/integration/lane/current.json'), 'utf8')).result.records
  .map((r) => [r.name, r.timing.tier, r.timing.wholeSuite === true, r.exitCode]);

function withEnv(vars, fn) {
  for (const k of vars) process.env[k] = '1';
  try { return fn(); } finally { for (const k of vars) delete process.env[k]; }
}

test('a whole quick check stands for its changed and full twins', () => {
  const p = lane();
  const checked = withEnv(['QUICK_MARK', 'QUICK_RESULTS'], () => laneCheck(p.project));
  assert.equal(checked.ok, true, checked.lines.join('\n'));
  assert.deepEqual([runs(p, 'quick'), runs(p, 'afterfix'), checksRun(p)], [1, 0, 0]);
  assert.deepEqual(records(p), [['test', 'quick', true, 0]]);
  const again = laneCheck(p.project);
  assert.equal(again.reused, true, again.lines.join('\n'));
  assert.deepEqual([runs(p, 'quick'), runs(p, 'afterfix'), checksRun(p)], [1, 0, 0]);
  const landed = laneLand(p.project, { actor: COORD });
  assert.equal(landed.ok, true, landed.lines.join('\n'));
  assert.deepEqual(['DH-1', 'DH-2'].map((id) => receipts(p, id, 'verify').length), [1, 1]);
});

test('the skip lines name the quick tier', () => {
  const p = lane();
  const { lines } = withEnv(['QUICK_MARK', 'QUICK_RESULTS'], () => laneCheck(p.project));
  assert.ok(lines.includes('changed check test: the quick tier ran the whole check; not run again'), lines.join('\n'));
  assert.ok(lines.includes('test: the quick tier ran the whole suite; not run again'), lines.join('\n'));
});

test('a quick command that writes the marker with no results file spares nothing', () => {
  const p = lane();
  const checked = withEnv(['QUICK_MARK'], () => laneCheck(p.project));
  assert.equal(checked.ok, true, checked.lines.join('\n'));
  assert.deepEqual([runs(p, 'quick'), runs(p, 'afterfix'), checksRun(p)], [1, 1, 1]);
  assert.deepEqual(records(p), [['test', 'full', false, 0]]);
  assert.ok(!checked.lines.some((l) => l.includes('the quick tier ran the whole')), checked.lines.join('\n'));
});

test('a quick command that writes the marker and fails stops at the quick tier and is never reused', () => {
  const p = lane();
  const checked = withEnv(['QUICK_MARK', 'QUICK_RESULTS', 'QUICK_FAIL'], () => laneCheck(p.project));
  assert.equal(checked.ok, false, checked.lines.join('\n'));
  assert.deepEqual([runs(p, 'quick'), runs(p, 'afterfix'), checksRun(p)], [1, 0, 0]);
  assert.deepEqual(records(p), [['test', 'quick', false, 4]]);
  const again = withEnv(['QUICK_MARK', 'QUICK_RESULTS', 'QUICK_FAIL'], () => laneCheck(p.project));
  assert.equal(again.ok, false);
  assert.equal(again.reused, undefined);
  assert.equal(runs(p, 'quick'), 2);
});
