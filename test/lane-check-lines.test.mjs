import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { laneCheck, laneDrop, lanePrep, laneStatus } from '../src/lane.mjs';
import { fixture } from './lane-fixture.mjs';
import { sealRelease } from './release-fixture.mjs';

process.env.HB_HEAVY_CHECKS = '0';

const NO_LANE = 'no lane; start one with: hb lane prep <task>...';
const closedFile = (p, id) => path.join(p.project, '.harness/integration/lane', id, 'lane.json');

// A lane of DH-1 and DH-2 checked with quick, afterFix and full tiers; the afterFix command runs the whole suite, so the
// check prints its quick proof decision and its whole-suite line.
function checked() {
  const p = fixture();
  const shared = path.join(p.project, '.harness/releases/test/archon/hornbook/.shared');
  const script = path.join(p.root, 'tier.cjs');
  fs.writeFileSync(script, `const fs = require('node:fs');
const [tier, file] = process.argv.slice(2), results = process.env.HB_TEST_RESULTS, id = file || tier;
if (tier === 'quick') fs.writeFileSync(results + '.expected', JSON.stringify([id]));
if (tier === 'changed') fs.writeFileSync(process.env.HB_CHANGED_WHOLE_SUITE, '');
fs.writeFileSync(results, JSON.stringify([{ id, status: 'passed' }]));
`);
  const node = `"${process.execPath}" "${script}"`.replaceAll('\\', '/');
  fs.writeFileSync(path.join(shared, 'checks.json'), JSON.stringify({ test: node + ' full' }));
  fs.writeFileSync(path.join(shared, 'check-tiers.json'), JSON.stringify({ quick: { test: node + ' quick' }, full: { test: node + ' full' },
    afterFix: { test: node + ' changed' }, singleTest: [process.execPath, script, 'solo', '{test}'] }));
  sealRelease(path.join(p.project, '.harness/releases/test'));
  const prep = lanePrep(p.project, ['DH-1', 'DH-2']);
  assert.ok(prep.ok, prep.lines.join('\n'));
  const result = laneCheck(p.project);
  assert.ok(result.ok, result.lines.join('\n'));
  return { p, result, id: prep.lane ?? laneStatus(p.project).lane };
}

test('status shows the stored check lines', () => {
  const { p, result } = checked();
  const status = laneStatus(p.project);
  assert.deepEqual(status.checkLines, result.lines);
  assert.match(result.lines.at(-1), /^the checks passed on the lane head/);
  const text = status.lines.join('\n');
  assert.match(text, /^ {2}changed check test: quick proof supplied$/m);
  assert.match(text, /^ {2}test: the changed tier ran the whole suite; not run again$/m);
  const heading = status.lines.findIndex((l) => l.startsWith('last check on '));
  assert.match(status.lines[heading], new RegExp(`^last check on ${result.head.slice(0, 12)} at \\S+:$`));
  assert.deepEqual(status.lines.slice(heading + 1, heading + 1 + result.lines.length), result.lines.map((l) => `  ${l}`));
});

test('a closed lane keeps its check lines', () => {
  const { p, result, id } = checked();
  assert.equal(laneDrop(p.project).ok, true);
  const closed = JSON.parse(fs.readFileSync(closedFile(p, id), 'utf8'));
  assert.equal(closed.outcome, 'dropped');
  assert.deepEqual(closed.result.lines, result.lines);
  assert.ok(closed.result.lines.some((l) => l === 'changed check test: quick proof supplied'));
});

test('no open lane shows the last closed lane', () => {
  const { p, result, id } = checked();
  assert.equal(laneDrop(p.project).ok, true);
  // An older closed lane, and one whose record cannot be read, do not hide the newest.
  const older = closedFile(p, 'lane-older'), broken = closedFile(p, 'lane-broken');
  fs.mkdirSync(path.dirname(older), { recursive: true });
  fs.writeFileSync(older, JSON.stringify({ id: 'lane-older', outcome: 'landed', closed: '2000-01-01T00:00:00.000Z', steps: [] }));
  fs.mkdirSync(path.dirname(broken), { recursive: true });
  fs.writeFileSync(broken, '{');
  const status = laneStatus(p.project);
  assert.equal(status.lane, null);
  assert.equal(status.lines[0], NO_LANE);
  const closed = JSON.parse(fs.readFileSync(closedFile(p, id), 'utf8')).closed;
  // The check's decision is in its stored lines, so it is not shown a second time (DH-2615).
  assert.deepEqual(status.last, { lane: id, outcome: 'dropped', closed, selection: { checks: 'full', reason: 'the active release has no short route', head: result.head, release: 'test' }, checkLines: result.lines });
  assert.equal(status.lines.filter((l) => l.includes('checks to run:')).length, 1);
  assert.equal(status.lines[1], `last closed lane ${id}: dropped at ${closed}`);
  assert.ok(status.lines.includes('  changed check test: quick proof supplied'), status.lines.join('\n'));

  // A newer closed lane recorded before lines were stored shows its id and outcome, and that no decision was saved.
  const before = closedFile(p, 'lane-before');
  fs.mkdirSync(path.dirname(before), { recursive: true });
  fs.writeFileSync(before, JSON.stringify({ id: 'lane-before', outcome: 'landed', closed: '2999-01-01T00:00:00.000Z', steps: [], result: { head: result.head, records: [] } }));
  const again = laneStatus(p.project);
  assert.equal(again.lane, null);
  assert.deepEqual(again.last, { lane: 'lane-before', outcome: 'landed', closed: '2999-01-01T00:00:00.000Z', selection: null, checkLines: [] });
  assert.deepEqual(again.lines, [NO_LANE, 'last closed lane lane-before: landed at 2999-01-01T00:00:00.000Z', 'checks to run: not decided, because no decision was saved for this lane head']);
});

test('no closed lane leaves the no-lane status as it was', () => {
  const p = fixture();
  assert.deepEqual(laneStatus(p.project), { lane: null, lines: [NO_LANE], last: null });
});
