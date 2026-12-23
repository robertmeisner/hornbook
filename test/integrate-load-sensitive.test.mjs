// DH-1397: the hornbook-integrate host check reruns each failed test file of a failed check once, alone, through the
// release's singleTest, as hb lane check does (DH-1000), and the integrate goes on when every one passes alone. Fixture
// evidence only: the release's check is a fake suite that writes the results list a real suite writes, and the failed
// file it names writes its own entry when singleTest runs it alone.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fixedFile, task } from './backlog-helpers.mjs';
import { fixture, integrate, journal, journalFiles, originMain, refusal, useArchon, verifies } from './integrate-helpers.mjs';

const FLAKY = 'test/flaky.test.mjs';
// An outer runner's results file never reaches the fake suite.
delete process.env.HB_TEST_RESULTS;

// The suite writes FAKE_SUITE's results list (none when it names none) and each `flaky` file into the checked worktree,
// then exits with its code. A flaky file run alone logs its run and passes, or fails when FAKE_ALONE_FAIL is set.
const SUITE = `const fs = require('fs'), path = require('path');
const { exit = 1, results, flaky = [] } = JSON.parse(process.env.FAKE_SUITE || '{}');
for (const id of flaky) {
  fs.mkdirSync(path.dirname(id), { recursive: true });
  fs.writeFileSync(id, "import fs from 'node:fs';\\nconst id = " + JSON.stringify(id) + ", status = process.env.FAKE_ALONE_FAIL ? 'failed' : 'passed';\\n"
    + "fs.appendFileSync(process.env.FAKE_ALONE_LOG, JSON.stringify({ id, cwd: process.cwd(), results: process.env.HB_TEST_RESULTS }) + '\\\\n');\\n"
    + "fs.writeFileSync(process.env.HB_TEST_RESULTS, JSON.stringify([{ id, status }]));\\nprocess.exit(status === 'passed' ? 0 : 1);\\n");
}
if (results !== undefined && process.env.HB_TEST_RESULTS) fs.writeFileSync(process.env.HB_TEST_RESULTS, typeof results === 'string' ? results : JSON.stringify(results));
console.log('suite output');
process.exit(exit);
`;
const hostCheck = `node "${fixedFile('suite.cjs', SUITE).replaceAll('\\', '/')}"`;
const failing = (...ids) => ({ results: ids.map((id) => ({ id, status: 'failed' })), flaky: ids });

// A fixture whose release check is the fake suite; `tiers` gives the release singleTest `node {test}`.
function prepared({ tiers = true } = {}) {
  const p = fixture({ hostCheck, tiers });
  const st = useArchon(p);
  process.env.FAKE_ALONE_LOG = path.join(st.state, 'alone.jsonl');
  delete process.env.FAKE_ALONE_FAIL;
  return { p, st };
}
const alone = () => (fs.existsSync(process.env.FAKE_ALONE_LOG) ? fs.readFileSync(process.env.FAKE_ALONE_LOG, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
async function run(p, suite) {
  process.env.FAKE_SUITE = JSON.stringify(suite);
  try { return await integrate(p); } finally { delete process.env.FAKE_SUITE; }
}
// DH-1452: a check-failed refusal ends each failed check with the one-minute load its record holds, rounded to one decimal.
const atLoad = (n) => (Number.isFinite(n) ? ` at load ${Math.round(n * 10) / 10}` : '');
const onlyJournal = (p) => { const [name] = journalFiles(p); return journal(p, name.replace('.json', '')); };

test('a host check that fails only on a file that passes alone counts as passed, names it load-sensitive and records it in the verify receipt (DH-1397)', async () => {
  const { p } = prepared();
  const r = await run(p, failing(FLAKY));
  assert.equal(r.verdict, 'passed');
  assert.deepEqual(r.recorded.loadSensitive, [FLAKY]);
  const [record] = journal(p, r.run).hostChecks;
  assert.deepEqual([record.exitCode, record.suiteExitCode, record.loadSensitive.map((x) => x.id), record.reruns.map((x) => x.outcome)], [0, 1, [FLAKY], ['passed']]);
  // The suite's results file and the rerun's own sit under the run's host-checks folder, outside the checked worktree.
  const [one] = alone();
  const folder = path.join(p.project, '.harness/integration/host-checks', r.run);
  assert.deepEqual([alone().length, one.id, path.dirname(one.results), record.timing.results.startsWith('results-')], [1, FLAKY, folder, true]);
  assert.ok(!one.results.startsWith(one.cwd), 'the rerun results file is inside the checked worktree');
  // The ledger reads the recovered receipt; the stored check keeps the suite exit and the load-sensitive entry.
  const status = task(p.project, ['status', 'DH-1', '--json']);
  assert.equal(status.stage, 'ACCEPTANCE');
  const [receipt] = verifies(p);
  assert.deepEqual([receipt.checks[0].exitCode, receipt.checks[0].suiteExitCode, receipt.checks[0].loadSensitive.map((x) => x.id)], [0, 1, [FLAKY]]);
});

test('a file that also fails alone still refuses check-failed, leaves main unchanged and records no verify receipt', async () => {
  const { p } = prepared();
  const before = originMain(p);
  process.env.FAKE_ALONE_FAIL = '1';
  try { assert.equal(await refusal(run(p, failing(FLAKY))), 'check-failed'); } finally { delete process.env.FAKE_ALONE_FAIL; }
  const j = onlyJournal(p);
  assert.equal(j.refusal.message, `check test exited 1${atLoad(j.hostChecks[0].loadAverage)}`);
  assert.equal(originMain(p), before);
  assert.equal(verifies(p).length, 0);
});

test('a killed host check refuses check-failed, runs no file alone and leaves main unchanged (DH-2676)', async () => {
  const { p } = prepared();
  const before = originMain(p);
  assert.equal(await refusal(run(p, { ...failing(FLAKY), exit: 137 })), 'check-failed');
  const j = onlyJournal(p);
  assert.equal(j.refusal.message, `check test exited 137${atLoad(j.hostChecks[0].loadAverage)}`);
  assert.deepEqual([alone(), originMain(p), verifies(p).length], [[], before, 0]);
});

test('no singleTest, an invalid results list or more than 20 failed files start no rerun and refuse check-failed', async () => {
  const many = Array.from({ length: 21 }, (_, i) => `test/f${i}.test.mjs`);
  for (const [tiers, suite] of [[false, failing(FLAKY)], [true, { results: 'not a list', flaky: [FLAKY] }], [true, { results: [{ id: FLAKY }], flaky: [FLAKY] }], [true, failing(...many)]]) {
    const { p } = prepared({ tiers });
    const before = originMain(p);
    assert.equal(await refusal(run(p, suite)), 'check-failed', JSON.stringify(suite));
    const j = onlyJournal(p);
    assert.equal(j.refusal.message, `check test exited 1${atLoad(j.hostChecks[0].loadAverage)}`);
    assert.deepEqual([alone(), originMain(p), verifies(p).length], [[], before, 0]);
  }
});
