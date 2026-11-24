// DH-1000: hb lane check reruns each failed test file of a failed check once, alone, through the release's singleTest, and
// the lane goes on when every one passes alone. Fixture evidence only: the release's check and singleTest are fake scripts
// that write the results list a real suite writes.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { sha256 } from '../src/util.mjs';
import { laneCheck, laneLand, lanePrep, laneStatus } from '../src/lane.mjs';
import { COORD, fixture, originMain, receipts, message, untouched, checksRun } from './lane-fixture.mjs';

const node = process.execPath.replaceAll('\\', '/');
const FLAKY = 'test/flaky.test.mjs';

// The suite writes FAKE_SUITE's results list (none when it names none) and exits with its code; singleTest writes the
// entry FAKE_ALONE names for the id it is given (passed by default, none with status null) and exits with its code.
// Both log where they ran and which results file they were given.
function release(p, { tiers = true } = {}) {
  const rel = path.join(p.project, '.harness/releases/test'), shared = path.join(rel, 'archon/hornbook/.shared');
  fs.writeFileSync(path.join(rel, 'suite.cjs'), `const fs = require('fs');
fs.appendFileSync(process.env.LANE_CHECK_COUNTER, 'x');
fs.appendFileSync(process.env.FAKE_SUITE_LOG, JSON.stringify({ cwd: process.cwd(), results: process.env.HB_TEST_RESULTS }) + '\\n');
const { exit = 0, results } = JSON.parse(process.env.FAKE_SUITE || '{}');
if (results !== undefined) fs.writeFileSync(process.env.HB_TEST_RESULTS, typeof results === 'string' ? results : JSON.stringify(results));
console.log('suite output');
process.exit(exit);
`);
  fs.writeFileSync(path.join(rel, 'alone.cjs'), `const fs = require('fs');
const id = process.argv[2], plan = { status: 'passed', ...JSON.parse(process.env.FAKE_ALONE || '{}')[id] };
fs.appendFileSync(process.env.FAKE_ALONE_LOG, JSON.stringify({ argv: process.argv.slice(2), cwd: process.cwd(), results: process.env.HB_TEST_RESULTS }) + '\\n');
if (plan.status) fs.writeFileSync(process.env.HB_TEST_RESULTS, JSON.stringify([{ id, status: plan.status }]));
console.log('alone output ' + id);
process.exit(plan.exit || 0);
`);
  const full = { test: `"${node}" "${path.join(rel, 'suite.cjs').replaceAll('\\', '/')}"` };
  fs.writeFileSync(path.join(shared, 'checks.json'), JSON.stringify(full));
  if (tiers) fs.writeFileSync(path.join(shared, 'check-tiers.json'), JSON.stringify({ quick: full, full, singleTest: [process.execPath, path.join(rel, 'alone.cjs'), '{test}'] }));
  for (const k of ['FAKE_SUITE_LOG', 'FAKE_ALONE_LOG']) process.env[k] = path.join(p.root, `${k}.jsonl`);
  return shared;
}
const logOf = (name) => (fs.existsSync(process.env[name]) ? fs.readFileSync(process.env[name], 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
const alone = () => logOf('FAKE_ALONE_LOG');
// Runs the lane check with the suite and singleTest plans given.
function check(p, suite, plan = {}) {
  process.env.FAKE_SUITE = JSON.stringify(suite);
  process.env.FAKE_ALONE = JSON.stringify(plan);
  try { return laneCheck(p.project); } finally { delete process.env.FAKE_SUITE; delete process.env.FAKE_ALONE; }
}
const failing = (...ids) => ({ exit: 1, results: ids.map((id) => ({ id, status: 'failed' })) });
// The prepared lane of a fixture whose release is the fake one.
function prepared(opts) {
  const p = fixture(opts);
  release(p);
  const prep = lanePrep(p.project, ['DH-1', 'DH-2']);
  assert.equal(prep.ok, true, prep.lines.join('\n'));
  return { p, prep };
}
const hostChecks = (p, lane) => path.join(p.project, '.harness/integration/host-checks', lane);
const records = (p, lane) => fs.readdirSync(hostChecks(p, lane)).filter((f) => /^[0-9a-f]{32}\.json$/.test(f)).map((f) => JSON.parse(fs.readFileSync(path.join(hostChecks(p, lane), f), 'utf8')));

test('a check that fails only on a file that passes alone counts as passed, names the file as load-sensitive, and lands with that record in each receipt (DH-1000)', () => {
  const { p, prep } = prepared();
  const before = originMain(p);
  const checked = check(p, failing(FLAKY));
  assert.equal(checked.ok, true, checked.lines.join('\n'));
  const [record] = checked.checks;
  assert.deepEqual([record.exitCode, record.suiteExitCode, record.loadSensitive.map((x) => x.id)], [0, 1, [FLAKY]]);
  // The suite and the file ran once each, in the same worktree, the file with its own results file outside it.
  const [suite, ...more] = logOf('FAKE_SUITE_LOG'), [one, ...rest] = alone();
  assert.deepEqual([more, rest, checksRun(p)], [[], [], 1]);
  assert.deepEqual([one.argv, one.cwd], [[FLAKY], suite.cwd]);
  assert.ok(path.isAbsolute(suite.results) && path.isAbsolute(one.results) && suite.results !== one.results);
  assert.ok(!suite.results.startsWith(suite.cwd) && !one.results.startsWith(suite.cwd), 'a results file is inside the checked worktree');
  assert.equal(path.dirname(suite.results), path.dirname(one.results));
  // Each rerun's raw output is kept beside the check's own, and the record file holds the final record.
  const [{ id, durationMs, output, outputSha256 }] = record.loadSensitive;
  assert.deepEqual([id, Number.isInteger(durationMs) && durationMs >= 0, Object.keys(record.loadSensitive[0]).sort()], [FLAKY, true, ['durationMs', 'id', 'output', 'outputSha256']]);
  const kept = fs.readFileSync(path.join(p.project, output));
  assert.deepEqual([kept.toString(), sha256(kept), path.dirname(output) === path.dirname(record.output)], [`alone output ${FLAKY}\n`, outputSha256, true]);
  assert.deepEqual(records(p, prep.lane), [record]);
  // The line names the file; status returns it too, and a second check reuses the pass and says so again.
  const line = checked.lines.find((l) => l.startsWith('load-sensitive:'));
  assert.ok(line.includes(FLAKY) && line.includes('flaky test to fix with a task of its own'), line);
  assert.deepEqual(checked.lines.filter((l) => l.startsWith('test: exit ')).map((l) => l.slice(0, 12)), ['test: exit 1']);
  const status = laneStatus(p.project);
  assert.deepEqual([status.checks, status.loadSensitive, status.lines.includes(line)], ['passed', [FLAKY], true]);
  const again = laneCheck(p.project);
  assert.deepEqual([again.reused, again.lines.includes(line), alone().length], [true, true, 1]);
  // The lane lands, and every task's verify receipt holds that record.
  assert.equal(originMain(p), before);
  laneLand(p.project, { actor: COORD });
  assert.equal(originMain(p), prep.head);
  for (const id of ['DH-1', 'DH-2']) {
    const [v, ...left] = receipts(p, id, 'verify');
    assert.deepEqual([left, v.checks], [[], [record]]);
  }
});

test('a file that does not pass alone fails the lane: the record stays as the suite left it and nothing is pushed (DH-1000)', () => {
  const { p } = prepared();
  const before = originMain(p);
  const odd = 'test/odd name; & more.test.mjs';
  const cases = [
    ['singleTest exits non-zero', failing(FLAKY), { [FLAKY]: { exit: 1 } }, [FLAKY]],
    ['singleTest writes a failed entry and exits 0', failing(FLAKY), { [FLAKY]: { status: 'failed' } }, [FLAKY]],
    ['singleTest writes no entry', failing(FLAKY), { [FLAKY]: { status: null } }, [FLAKY]],
    // The literal id is one argument, with no shell; the first file passes, the second fails, so the lane fails and the rest are not run.
    ['the second of two files fails alone', failing(odd, FLAKY, 'test/never.test.mjs'), { [FLAKY]: { exit: 1 } }, [odd, FLAKY]],
  ];
  for (const [what, suite, plan, ran] of cases) {
    fs.rmSync(process.env.FAKE_ALONE_LOG, { force: true });
    const checked = check(p, suite, plan);
    assert.equal(checked.ok, false, what);
    const [record] = checked.checks;
    assert.deepEqual([record.exitCode, 'loadSensitive' in record, 'suiteExitCode' in record], [1, false, false], what);
    assert.deepEqual(alone().map((x) => x.argv), ran.map((id) => [id]), what);
    assert.equal(laneStatus(p.project).checks, 'failed', what);
    assert.equal(laneStatus(p.project).loadSensitive.length, 0, what);
    assert.match(message(() => laneLand(p.project, { actor: COORD })), /the checks did not pass/, what);
    untouched(p, before);
  }
});

test('no rerun starts without singleTest, without a valid results list naming 1 to 20 failed files, or for an id that is absolute, climbs out of the checkout or starts with - (DH-1000)', () => {
  const { p } = prepared();
  const before = originMain(p);
  const ids = (n) => Array.from({ length: n }, (_, i) => `test/f${i}.test.mjs`);
  const abs = path.resolve('/x.test.mjs');
  const cases = [
    ['no results list', { exit: 1 }],
    ['an empty list', { exit: 1, results: [] }],
    ['only passed entries', { exit: 1, results: [{ id: FLAKY, status: 'passed' }] }],
    ['text that is no list', { exit: 1, results: 'not json' }],
    ['a duplicate id', { exit: 1, results: [{ id: FLAKY, status: 'failed' }, { id: FLAKY, status: 'failed' }] }],
    ['an unknown status', { exit: 1, results: [{ id: FLAKY, status: 'skipped' }] }],
    ['an extra key', { exit: 1, results: [{ id: FLAKY, status: 'failed', note: 'x' }] }],
    ['21 failed files', failing(...ids(21))],
    ['a path that climbs out', failing(FLAKY, '../x.test.mjs')],
    ['a path that climbs out after normalising', failing('test/../../x.test.mjs')],
    ['an id that starts with -', failing(FLAKY, '-x.test.mjs')],
    ['an absolute id', failing(abs)],
  ];
  for (const [what, suite] of cases) {
    fs.rmSync(process.env.FAKE_ALONE_LOG, { force: true });
    const checked = check(p, suite);
    assert.deepEqual([checked.ok, checked.checks[0].exitCode, 'loadSensitive' in checked.checks[0], alone()], [false, 1, false, []], what);
    assert.match(message(() => laneLand(p.project, { actor: COORD })), /the checks did not pass/, what);
    untouched(p, before);
  }
  // No singleTest in the release: the same failure fails as it does today.
  fs.rmSync(path.join(release(p, { tiers: false }), 'check-tiers.json'), { force: true });
  fs.rmSync(process.env.FAKE_ALONE_LOG, { force: true });
  const bare = check(p, failing(FLAKY));
  assert.deepEqual([bare.ok, bare.checks[0].exitCode, alone()], [false, 1, []]);
  // 20 failed files are the most that are rerun: each runs once and the lane goes on.
  release(p);
  const twenty = check(p, failing(...ids(20)));
  assert.deepEqual([twenty.ok, twenty.checks[0].loadSensitive.map((x) => x.id), alone().map((x) => x.argv[0])], [true, ids(20), ids(20)]);
});

test('a singleTest that is not an argv array with exactly one whole-argument {test} is no rerun command (DH-1000)', () => {
  const { p } = prepared();
  const file = path.join(release(p), 'check-tiers.json'), argv = (...a) => JSON.stringify({ singleTest: a });
  for (const text of [argv(process.execPath, 'x'), argv(process.execPath, '{test}', '{test}'), argv('a-{test}'), argv(process.execPath, '{test}', 'x{test}'), JSON.stringify({ singleTest: `${node} {test}` }), '{', JSON.stringify({ singleTest: [] })]) {
    fs.writeFileSync(file, text);
    const checked = check(p, failing(FLAKY));
    assert.deepEqual([checked.ok, alone()], [false, []], text);
  }
  // The same failure with a valid command is rerun.
  release(p);
  const valid = check(p, failing(FLAKY));
  assert.deepEqual([valid.ok, alone().map((x) => x.argv)], [true, [[FLAKY]]]);
});
