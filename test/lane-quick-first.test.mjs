// DH-1819: hb lane check runs the release's quick tier on the lane head before the afterFix tier and the whole suite, and
// stops there when a quick command fails. Fixture evidence only: the quick command is a fake script that counts its runs
// and, with QUICK_FAIL, prints a path DH-2 changed and exits 4. A quick command equal to its full command is not run.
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

// The lane of DH-1 and DH-2 on a release whose check-tiers.json names a counting fake quick command
// and a counting afterFix command.
function lane() {
  const p = fixture();
  const rel = path.join(p.project, '.harness/releases/test');
  const counter = (name, fail) => {
    fs.writeFileSync(path.join(rel, `${name}.cjs`), `require('fs').appendFileSync(${JSON.stringify(path.join(p.root, `${name}.count`))}, 'x');
${fail ? `if (process.env.${fail}) { console.log('not ok 1 - src/dh-2/DH-2.txt'); process.exit(4); }` : ''}
`);
    return node(path.join(rel, `${name}.cjs`));
  };
  const shared = path.join(rel, 'archon/hornbook/.shared');
  const full = JSON.parse(fs.readFileSync(path.join(shared, 'checks.json'), 'utf8'));
  fs.writeFileSync(path.join(shared, 'check-tiers.json'), JSON.stringify({ quick: { test: counter('quick', 'QUICK_FAIL') }, full, afterFix: { test: counter('afterfix') } }));
  sealRelease(rel);
  const prep = lanePrep(p.project, ['DH-1', 'DH-2']);
  assert.equal(prep.ok, true, prep.lines.join('\n'));
  return p;
}
const runs = (p, name) => (fs.existsSync(path.join(p.root, `${name}.count`)) ? fs.readFileSync(path.join(p.root, `${name}.count`), 'utf8').length : 0);
const laneState = (p) => JSON.parse(fs.readFileSync(path.join(p.project, '.harness/integration/lane/current.json'), 'utf8'));

test('a failing quick command stops the lane check before the changed tier and the whole suite', () => {
  const p = lane();
  process.env.QUICK_FAIL = '1';
  let checked;
  try { checked = laneCheck(p.project); } finally { delete process.env.QUICK_FAIL; }
  const text = checked.lines.join('\n');
  assert.equal(checked.ok, false, text);
  assert.deepEqual([runs(p, 'quick'), runs(p, 'afterfix'), checksRun(p)], [1, 0, 0]);
  assert.ok(checked.lines.some((l) => /^quick tier test: exit 4/.test(l)), text);
  assert.ok(checked.lines.some((l) => /quick tier failed, so the changed tier and the whole suite did not run/.test(l)), text);
  assert.deepEqual(checked.suspects, ['DH-2']);
  assert.deepEqual(laneState(p).result.records.map((r) => [r.timing.tier, r.exitCode]), [['quick', 4]]);
});

test('a passing quick command runs once, the whole suite once, and only the full record is kept and lands', () => {
  const p = lane();
  const checked = laneCheck(p.project);
  assert.equal(checked.ok, true, checked.lines.join('\n'));
  assert.deepEqual([runs(p, 'quick'), runs(p, 'afterfix'), checksRun(p)], [1, 1, 1]);
  assert.ok(checked.lines.some((l) => /^quick tier test: exit 0/.test(l)), checked.lines.join('\n'));
  assert.deepEqual(laneState(p).result.records.map((r) => [r.name, r.timing.tier, r.exitCode]), [['test', 'full', 0]]);
  const landed = laneLand(p.project, { actor: COORD });
  assert.equal(landed.ok, true, landed.lines.join('\n'));
  assert.deepEqual(['DH-1', 'DH-2'].map((id) => receipts(p, id, 'verify').length), [1, 1]);
});

test('a quick command that is the same text as its full command runs the suite once', () => {
  const p = fixture();
  const full = JSON.parse(fs.readFileSync(path.join(p.project, '.harness/releases/test/archon/hornbook/.shared/checks.json'), 'utf8'));
  fs.writeFileSync(path.join(p.project, '.harness/releases/test/archon/hornbook/.shared/check-tiers.json'), JSON.stringify({ quick: full, full }));
  sealRelease(path.join(p.project, '.harness/releases/test'));
  const prep = lanePrep(p.project, ['DH-1', 'DH-2']);
  assert.equal(prep.ok, true, prep.lines.join('\n'));
  const checked = laneCheck(p.project);
  assert.equal(checked.ok, true, checked.lines.join('\n'));
  assert.equal(checksRun(p), 1);
  assert.ok(!checked.lines.some((l) => l.startsWith('quick tier ')), checked.lines.join('\n'));
});
