// DH-1452: a loaded machine is named when a check fails or times out. hb doctor warns while the 15-minute load average
// is above the core count and a run is running or paused; the failed check line of hb lane check and the check-failed refusal of
// hb integrate end with the one-minute load the check's record holds, rounded to one decimal. The load, the cores and
// the runs running or paused are injected or read from the check's record, never compared with this machine's own load.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import * as doctorJs from '../src/doctor.mjs';
import * as integrateJs from '../src/integrate.mjs';
import * as laneJs from '../src/lane.mjs';
import { fixture as laneFixture } from './lane-fixture.mjs';
import { fixture as integrateFixture, integrate, journal, journalFiles, refusal, useArchon } from './integrate-helpers.mjs';
import { TEST_TMP } from './temp-root.mjs';

// No case here exercises heavy-slot admission, so the check runs without waiting for a slot (docs/testing.md).
process.env.HB_HEAVY_CHECKS = '0';
delete process.env.HB_TEST_RESULTS;

const loadLines = (report) => report.warnings.filter((w) => w.startsWith('load:'));
// The text a record's one-minute load adds: none when the record holds none.
const atLoad = (n) => (Number.isFinite(n) ? ` at load ${Math.round(n * 10) / 10}` : '');
const sampled = (record) => {
  if (process.platform !== 'win32') assert.ok(Number.isFinite(record.loadAverage), `no load sampled: ${record.loadAverage}`);
};

test('doctor', () => {
  const project = fs.mkdtempSync(path.join(TEST_TMP, 'doctor-'));
  const asked = [];
  const report = (load15, running) => doctorJs.doctor(project, {
    external: {
      projects: () => [], spend: () => ({ usd: 0, tokens: 0, runs: 0, dayUsd: 5, dayTokens: 1000 }),
      load: () => ({ load15, cores: 20 }), running: () => { asked.push(load15); return running; },
    },
  });
  const lines = loadLines(report(47.26, 1));
  assert.equal(lines.length, 1, `no load warning: ${lines}`);
  assert.match(lines[0], /^load: the 15-minute load average is 47\.3 on 20 cores while 1 run is running or paused;/);
  assert.deepEqual(loadLines(report(47.26, 0)), []);
  // The decision itself, at and below the cores and with an unreadable run list (null).
  const { loadWarning } = doctorJs;
  assert.equal(loadWarning({ load15: 20, cores: 20, running: () => 1 }), null);
  assert.equal(loadWarning({ load15: 3, cores: 20, running: () => 1 }), null);
  assert.equal(loadWarning({ load15: 47.26, cores: 20, running: () => null }), null);
  assert.match(loadWarning({ load15: 47.26, cores: 20, running: () => 2 }), /^load: .* 47\.3 on 20 cores while 2 runs are running or paused;/);
  // The runs are read only when the load is above the cores.
  asked.length = 0;
  assert.equal(loadWarning({ load15: 20, cores: 20, running: () => { asked.push('read'); return 1; } }), null);
  assert.deepEqual(asked, []);
});

test('doctor counts the runs from the saved listings', () => {
  // DH-1515: the default count reads the engine listings without `fresh`, so a saved listing may answer.
  const project = fs.mkdtempSync(path.join(TEST_TMP, 'doctor-'));
  const asked = [];
  const listings = (_project, options) => {
    asked.push(options);
    return [{ home: null, selected: true, listing: { runs: [{ id: 'r1', status: 'paused', workflow_name: 'hornbook-task' }] } }];
  };
  const report = doctorJs.doctor(project, {
    external: {
      projects: () => [], spend: () => ({ usd: 0, tokens: 0, runs: 0, dayUsd: 5, dayTokens: 1000 }),
      load: () => ({ load15: 47.26, cores: 20 }), listings,
    },
  });
  assert.equal(asked.length, 1, 'the listing reader was not asked');
  assert.notEqual(asked[0].fresh, true);
  assert.match(loadLines(report)[0] ?? '', /^load: the 15-minute load average is 47\.3 on 20 cores while 1 run is running or paused;/);
});

test('lane', () => {
  // A real lane check whose check fails prints the load sampled for that check.
  const p = laneFixture();
  const prep = laneJs.lanePrep(p.project, ['DH-1', 'DH-2']);
  assert.equal(prep.ok, true, prep.lines.join('\n'));
  process.env.FAKE_CHECK_FAIL = 'src/dh-2/DH-2.txt';
  let checked;
  try { checked = laneJs.laneCheck(p.project); } finally { delete process.env.FAKE_CHECK_FAIL; }
  assert.equal(checked.ok, false, checked.lines.join('\n'));
  const [record] = JSON.parse(fs.readFileSync(path.join(p.project, '.harness/integration/lane/current.json'), 'utf8')).result.records;
  sampled(record);
  const line = checked.lines.find((l) => l.startsWith('test: exit 3'));
  assert.equal(line, `test: exit 3 in ${Math.round(record.durationMs / 1000)} s; output ${record.output}${atLoad(record.loadAverage).replace(/^ /, '; ')}`);

  // The line of a passed check carries no load, nor does a record without one; a check recovered by a rerun alone printed
  // its suite's failed exit, so its line names the load too.
  const { checkLine } = laneJs;
  const r = { exitCode: 3, durationMs: 4000, output: 'x.log', loadAverage: 47.26 };
  assert.equal(checkLine('test', r, 'full'), 'test: exit 3 in 4 s; output x.log; at load 47.3');
  assert.equal(checkLine('test', { ...r, exitCode: 0 }, 'full'), 'test: exit 0 in 4 s; output x.log');
  assert.equal(checkLine('test', { ...r, loadAverage: null }, 'afterFix'), 'changed tier test: exit 3 in 4 s; output x.log');
  assert.equal(checkLine('test', { ...r, exitCode: 0, suiteExitCode: 1 }, 'full'), 'test: exit 1 in 4 s; output x.log; at load 47.3');
});

test('integrate', async () => {
  // A real integrate whose host check fails names the load its record holds.
  const p = integrateFixture({ hostCheck: 'node -e "process.exit(1)"' });
  useArchon(p);
  assert.equal(await refusal(integrate(p)), 'check-failed');
  const [name] = journalFiles(p);
  const j = journal(p, name.replace('.json', ''));
  const [record] = j.hostChecks;
  sampled(record);
  assert.equal(j.refusal.message, `check test exited 1${atLoad(record.loadAverage)}`);

  // A record with no load names none; a target failure follows the load.
  const { checkFailedMessage } = integrateJs;
  const failed = [{ name: 'test', exitCode: 1, loadAverage: 47.26 }, { name: 'lint', exitCode: 2, loadAverage: null }];
  assert.equal(checkFailedMessage(failed), 'check test exited 1 at load 47.3, lint exited 2');
  const target = (c) => (c.name === 'test' ? '; t also fails alone on main' : '');
  assert.equal(checkFailedMessage(failed.slice(0, 1), target), 'check test exited 1 at load 47.3; t also fails alone on main');
  assert.equal(checkFailedMessage([{ name: 'test', exitCode: 1, loadAverage: null }]), 'check test exited 1');
});
