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
import { sealRelease } from './release-fixture.mjs';

const node = process.execPath.replaceAll('\\', '/');
const FLAKY = 'test/flaky.test.mjs';
const LEAK_GUARD = 'test/process-leaks.mjs';

// The suite writes FAKE_SUITE's results list (none when it names none) and exits with its code; singleTest writes the
// entry FAKE_ALONE names for the id it is given (passed by default, none with status null) and exits with its code.
// Both log where they ran and which results file they were given.
function release(p) {
  const rel = path.join(p.project, '.harness/releases/test'), shared = path.join(rel, 'archon/hornbook/.shared');
  fs.writeFileSync(path.join(rel, 'suite.cjs'), `const fs = require('fs'), path = require('node:path');
fs.appendFileSync(process.env.LANE_CHECK_COUNTER, 'x');
fs.appendFileSync(process.env.FAKE_SUITE_LOG, JSON.stringify({ cwd: process.cwd(), results: process.env.HB_TEST_RESULTS }) + '\\n');
const { exit = 0, results, leaks = [] } = JSON.parse(process.env.FAKE_SUITE || '{}');
if (results !== undefined) fs.writeFileSync(process.env.HB_TEST_RESULTS, typeof results === 'string' ? results : JSON.stringify(results));
console.log('suite output');
for (const { id } of leaks) {
  fs.mkdirSync(path.dirname(id), { recursive: true });
  fs.writeFileSync(id, '');
}
if (leaks.length) console.log('✖ failing tests:\\n');
for (const { id } of leaks) {
  console.log('test at ${LEAK_GUARD}:63:5');
  console.log('✖ ' + path.resolve('${LEAK_GUARD}') + ' (6.475465ms)');
  console.log('  Error: leaked child process from ' + path.resolve(id) + ' (pid 123, 456)');
  console.log('      at TestContext.<anonymous> (file://' + path.resolve('${LEAK_GUARD}') + ':78:13)');
  console.log('');
}
process.exit(exit);
`);
  fs.writeFileSync(path.join(rel, 'alone.cjs'), `const fs = require('fs');
const id = process.argv[2], plan = { status: 'passed', ...JSON.parse(process.env.FAKE_ALONE || '{}')[id] };
fs.appendFileSync(process.env.FAKE_ALONE_LOG, JSON.stringify({ argv: process.argv.slice(2), cwd: process.cwd(), results: process.env.HB_TEST_RESULTS }) + '\\n');
if (!id.endsWith('.test.mjs')) process.exit(2);
if (plan.status) fs.writeFileSync(process.env.HB_TEST_RESULTS, JSON.stringify([{ id, status: plan.status }]));
console.log('alone output ' + id);
process.exit(plan.exit || 0);
`);
  const full = { test: `"${node}" "${path.join(rel, 'suite.cjs').replaceAll('\\', '/')}"` };
  fs.writeFileSync(path.join(shared, 'checks.json'), JSON.stringify(full));
  fs.writeFileSync(path.join(shared, 'check-tiers.json'), JSON.stringify({ quick: full, full, singleTest: [process.execPath, path.join(rel, 'alone.cjs'), '{test}'] }));
  sealRelease(rel);
  const proc = path.join(p.root, 'empty-proc');
  fs.mkdirSync(proc, { recursive: true });
  process.env.HB_TEST_PROC_ROOT = proc;
  for (const k of ['FAKE_SUITE_LOG', 'FAKE_ALONE_LOG']) process.env[k] = path.join(p.root, `${k}.jsonl`);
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
function leaking(leaks, ...failed) {
  const suite = failing(LEAK_GUARD, ...failed);
  suite.results.push(...leaks.filter(({ id }) => !failed.includes(id)).map(({ id }) => ({ id, status: 'passed' })));
  return { ...suite, leaks };
}
const rerunIds = () => alone().map((x) => x.argv[0]);
// The prepared lane of a fixture whose release is the fake one.
function prepared() {
  const p = fixture();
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
    ['singleTest exits non-zero', failing(FLAKY), { [FLAKY]: { exit: 1 } }, [FLAKY], ['failed']],
    ['singleTest writes a failed entry and exits 0', failing(FLAKY), { [FLAKY]: { status: 'failed' } }, [FLAKY], ['failed']],
    ['singleTest writes no entry', failing(FLAKY), { [FLAKY]: { status: null } }, [FLAKY], ['failed']],
    // The literal id is one argument, with no shell; the second file fails, so the lane fails, and the rest still run (DH-3142).
    ['the second of three files fails alone', failing(odd, FLAKY, 'test/later.test.mjs'), { [FLAKY]: { exit: 1 } }, [odd, FLAKY, 'test/later.test.mjs'], ['passed', 'failed', 'passed']],
  ];
  for (const [what, suite, plan, ran, outcomes] of cases) {
    fs.rmSync(process.env.FAKE_ALONE_LOG, { force: true });
    const checked = check(p, suite, plan);
    assert.equal(checked.ok, false, what);
    const [record] = checked.checks;
    assert.deepEqual([record.exitCode, 'loadSensitive' in record, 'suiteExitCode' in record], [1, false, false], what);
    // DH-1167: every rerun that ran, the failed one too, keeps its own timing observation; the verdict above is unchanged.
    assert.deepEqual(record.reruns.map((x) => x.outcome), outcomes, what);
    assert.ok(record.reruns.every((x) => /^[0-9a-f]{32}$/.test(x.id) && Number.isInteger(x.durationMs) && x.durationMs >= 0), what);
    assert.deepEqual(alone().map((x) => x.argv), ran.map((id) => [id]), what);
    assert.equal(laneStatus(p.project).checks, 'failed', what);
    assert.equal(laneStatus(p.project).loadSensitive.length, 0, what);
    assert.match(message(() => laneLand(p.project, { actor: COORD })), /the checks did not pass/, what);
    untouched(p, before);
  }
});

// The rules on which files run alone are tables in test/rerun-alone.test.mjs. These two have a second copy in
// src/lane-failure-watch.mjs, which reruns a failed file while the suite still runs, so a real lane shows them.
test('a lane reruns nothing for an id that climbs out of the checkout or for 21 failed files (DH-1000)', () => {
  const { p } = prepared();
  const before = originMain(p);
  for (const [what, suite] of [
    ['a path that climbs out', failing(FLAKY, '../x.test.mjs')],
    ['21 failed files', failing(...Array.from({ length: 21 }, (_, i) => `test/f${i}.test.mjs`))],
  ]) {
    const checked = check(p, suite);
    assert.deepEqual([checked.ok, checked.checks[0].exitCode, 'loadSensitive' in checked.checks[0], alone()], [false, 1, false, []], what);
    assert.match(message(() => laneLand(p.project, { actor: COORD })), /the checks did not pass/, what);
    untouched(p, before);
  }
});

test('the direct-child guard failure reruns its absolute-path owner and retains suite evidence (DH-1079)', () => {
  const { p, prep } = prepared();
  const checked = check(p, leaking([{ id: FLAKY }]));
  assert.equal(checked.ok, true, checked.lines.join('\n'));
  const [record] = checked.checks;
  assert.deepEqual([record.exitCode, record.suiteExitCode, record.loadSensitive.map((x) => x.id), rerunIds()], [0, 1, [FLAKY], [FLAKY]]);
  const kept = fs.readFileSync(path.join(p.project, record.output), 'utf8');
  assert.ok(kept.includes('Error: leaked child process from ' + path.resolve(logOf('FAKE_SUITE_LOG')[0].cwd, FLAKY)));
  assert.equal(record.outputSha256, sha256(kept));
  assert.deepEqual(records(p, prep.lane), [record]);
});

test('an unreadable suite log retains the failed record and starts no reruns (DH-1079)', (t) => {
  const { p, prep } = prepared();
  const actualRead = fs.readFileSync;
  t.mock.method(fs, 'readFileSync', (file, ...args) => {
    if (typeof file === 'string' && path.dirname(file) === hostChecks(p, prep.lane) && file.endsWith('.log')) {
      throw Object.assign(new Error('mock log read error'), { code: 'EACCES' });
    }
    return actualRead(file, ...args);
  });
  const checked = check(p, leaking([{ id: FLAKY }], 'test/ordinary.test.mjs'));
  assert.deepEqual([checked.ok, checked.checks[0].exitCode, rerunIds()], [false, 1, []]);
  assert.ok(checked.lines.some((line) => line.includes('cannot read') && line.includes(checked.checks[0].output)));
  assert.deepEqual(records(p, prep.lane), checked.checks);
  assert.equal(laneStatus(p.project).checks, 'failed');
});
