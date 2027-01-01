// DH-1622: after the whole suite ran, hb lane check says how many of its tests a passed afterFix check had already
// passed, and, when it passed all of them, advises HB_CHANGED_WHOLE_SUITE. Fixture evidence only: the afterFix command
// writes the results list in COVER (none when unset); the full command counts its runs and passes three tests.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { laneCheck, lanePrep } from '../src/lane.mjs';
import { fixture } from './lane-fixture.mjs';
import { sealRelease } from './release-fixture.mjs';

// No case here exercises heavy-slot admission, so the check runs without waiting for a slot (docs/testing.md).
process.env.HB_HEAVY_CHECKS = '0';

const IDS = ['test/a.test.mjs', 'test/b.test.mjs', 'test/c.test.mjs'];

function lane(cover) {
  const p = fixture();
  const rel = path.join(p.project, '.harness/releases/test'), shared = path.join(rel, 'archon/hornbook/.shared');
  const node = process.execPath.replaceAll('\\', '/'), script = (f) => `"${node}" "${path.join(rel, f).replaceAll('\\', '/')}"`;
  fs.writeFileSync(path.join(rel, 'changed.cjs'), `const fs = require('fs');
if (process.env.COVER) fs.writeFileSync(process.env.HB_TEST_RESULTS, process.env.COVER);
`);
  fs.writeFileSync(path.join(rel, 'full.cjs'), `const fs = require('fs');
fs.appendFileSync(process.env.FULL_COUNTER, 'x');
fs.writeFileSync(process.env.HB_TEST_RESULTS, ${JSON.stringify(JSON.stringify(IDS.map((id) => ({ id, status: 'passed' }))))});
`);
  fs.writeFileSync(path.join(shared, 'checks.json'), JSON.stringify({ test: script('full.cjs') }));
  fs.writeFileSync(path.join(shared, 'check-tiers.json'), JSON.stringify({ afterFix: { test: script('changed.cjs') } }));
  sealRelease(rel);
  process.env.FULL_COUNTER = path.join(p.root, 'full.count');
  const prep = lanePrep(p.project, ['DH-1', 'DH-2']);
  assert.equal(prep.ok, true, prep.lines.join('\n'));
  if (cover) process.env.COVER = JSON.stringify(cover.map((id) => ({ id, status: 'passed' })));
  try { return { p, checked: laneCheck(p.project) }; } finally { delete process.env.COVER; }
}
const fullRuns = (p) => (fs.existsSync(process.env.FULL_COUNTER) ? fs.readFileSync(process.env.FULL_COUNTER, 'utf8').length : 0);
const coverage = (checked) => checked.lines.filter((l) => l.includes('the changed tier passed'));

test('full coverage', () => {
  const { checked } = lane(IDS);
  const lines = coverage(checked);
  assert.equal(lines.length, 1, checked.lines.join('\n'));
  assert.match(lines[0], /^test: the changed tier passed 3 of the 3 tests the whole suite ran; .*HB_CHANGED_WHOLE_SUITE and the whole suite will not run twice \(hb guide checks\)$/);
});

test('full coverage still runs the suite', () => {
  const { p, checked } = lane(IDS);
  assert.equal(checked.ok, true, checked.lines.join('\n'));
  assert.equal(fullRuns(p), 1);
  const { records } = JSON.parse(fs.readFileSync(path.join(p.project, '.harness/integration/lane/current.json'), 'utf8')).result;
  assert.deepEqual(records.map((r) => [r.name, r.timing.tier]), [['test', 'full']]);
});

test('partial coverage', () => {
  const { checked } = lane(IDS.slice(0, 1));
  const lines = coverage(checked);
  assert.equal(lines.length, 1, checked.lines.join('\n'));
  assert.match(lines[0], /^test: the changed tier passed 1 of the 3 tests the whole suite ran$/);
  assert.ok(!checked.lines.some((l) => l.includes('HB_CHANGED_WHOLE_SUITE')), checked.lines.join('\n'));
});

test('no results', () => {
  const { p, checked } = lane(null);
  assert.equal(checked.ok, true, checked.lines.join('\n'));
  assert.equal(fullRuns(p), 1);
  assert.deepEqual(coverage(checked), []);
});
