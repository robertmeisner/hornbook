// DH-1503: `runAttribution` reads a run record only when it is new or changed, and `hb run --check` names its phase times.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import * as archonCalls from '../src/archon.mjs';
import * as verdictRecording from '../src/verdict-recording.mjs';
import { runAttribution, runRecordReader } from '../src/runs.mjs';
import { statePath } from '../src/names.mjs';
import { TEST_TMP } from './temp-root.mjs';

const archon = { ...archonCalls, ...verdictRecording };

const RUNS = 200;
const runId = (i) => `run-${String(i).padStart(4, '0')}`;
const writeRecord = (dir, i, record) => {
  fs.mkdirSync(path.join(dir, 'art', runId(i)), { recursive: true });
  fs.writeFileSync(path.join(dir, 'art', runId(i), 'run-record.json'), JSON.stringify(record));
};
const journalRow = (i) => JSON.stringify({ run: runId(i), verdict: 'passed', artifacts: `art/${runId(i)}` });

// A project whose journal names RUNS run records, each with its own release and profile.
function project() {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'attribution-'));
  for (let i = 0; i < RUNS; i++) writeRecord(dir, i, { run: runId(i), provenance: { release: `r${i % 3}` }, profile: { id: `p${i % 2}` }, extra: 'x'.repeat(50) });
  fs.mkdirSync(statePath(dir), { recursive: true });
  fs.writeFileSync(statePath(dir, 'runs.jsonl'), `${Array.from({ length: RUNS }, (_, i) => journalRow(i)).join('\n')}\n`);
  return dir;
}

// The project's own reader, counting each record it is asked for.
function counting(dir) {
  const inner = runRecordReader(dir);
  const reader = (artifacts) => { reader.reads++; return inner(artifacts); };
  reader.reads = 0;
  return reader;
}

test('a second runAttribution call reads no run record that has not changed', () => {
  const dir = project();
  const first = counting(dir);
  runAttribution(dir, { readRecord: first });
  assert.equal(first.reads, RUNS);
  const second = counting(dir);
  runAttribution(dir, { readRecord: second });
  assert.equal(second.reads, 0);
});

test('the cached result equals the uncached one, and a changed, touched or new record is read again', () => {
  const dir = project();
  const uncached = runAttribution(dir);
  assert.equal(uncached.size, RUNS);
  assert.deepEqual(uncached.get(runId(4)), { release: 'r1', profile: 'p0' });
  assert.deepEqual(runAttribution(dir, { readRecord: counting(dir) }), uncached);

  // Run 1 grows (a new size), run 2 keeps its size but gets another profile and modification time, run RUNS is new.
  writeRecord(dir, 1, { run: runId(1), provenance: { release: 'r-new-release' }, profile: { id: 'p1' } });
  writeRecord(dir, 2, { run: runId(2), provenance: { release: 'r2' }, profile: { id: 'p9' }, extra: 'x'.repeat(50) });
  const later = new Date(Date.UTC(2030, 0, 1));
  fs.utimesSync(path.join(dir, 'art', runId(2), 'run-record.json'), later, later);
  writeRecord(dir, RUNS, { run: runId(RUNS), provenance: { release: 'r-added' }, profile: { id: 'p-added' } });
  fs.appendFileSync(statePath(dir, 'runs.jsonl'), `${journalRow(RUNS)}\n`);

  const reader = counting(dir);
  const after = runAttribution(dir, { readRecord: reader });
  assert.equal(reader.reads, 3);
  assert.deepEqual(after.get(runId(1)), { release: 'r-new-release', profile: 'p1' });
  assert.deepEqual(after.get(runId(2)), { release: 'r2', profile: 'p9' });
  assert.deepEqual(after.get(runId(RUNS)), { release: 'r-added', profile: 'p-added' });
  fs.rmSync(statePath(dir, 'run-attribution.json'));
  assert.deepEqual(after, runAttribution(dir));

  // A torn cache file is an empty cache: every record is read and the result is the uncached one.
  fs.writeFileSync(statePath(dir, 'run-attribution.json'), '{"torn');
  const again = counting(dir);
  assert.deepEqual(runAttribution(dir, { readRecord: again }), after);
  assert.equal(again.reads, RUNS + 1);
});

test('the timing line names the record with its verify, receipt and filing, the cost record with its task sizes, and retire, only under HB_CHECK_TIMING=1', () => {
  assert.equal(typeof archon.checkTimingLine, 'function');
  const times = { record: 1234.4, verify: 100.2, receipt: 800.6, filing: 300, costRecord: 5.6, taskSizes: 4.4, retire: 0 };
  assert.equal(archon.checkTimingLine(times, { HB_CHECK_TIMING: '1' }), 'check timing: record 1234 ms (verify 100 ms, receipt 801 ms, filing 300 ms), cost record 6 ms (task sizes 4 ms), retire 0 ms');
  // A phase the check did not reach is 0.
  assert.equal(archon.checkTimingLine({ record: 5, costRecord: 2 }, { HB_CHECK_TIMING: '1' }), 'check timing: record 5 ms (verify 0 ms, receipt 0 ms, filing 0 ms), cost record 2 ms (task sizes 0 ms), retire 0 ms');
  assert.equal(archon.checkTimingLine(times, {}), null);
});

test('the cost record adds the time of its task-size read to the timing object it is given', () => {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'timing-costs-'));
  fs.mkdirSync(path.join(dir, 'docs'));
  fs.writeFileSync(path.join(dir, 'docs/costs.md'), '# Costs\n<!-- hb:costs:begin -->\nold\n<!-- hb:costs:end -->\n');
  const timing = {};
  let reads = 0;
  const result = archon.updateCostRecord(dir, () => ({ runs: [], total: 0, counts: {}, scopeFallback: false }), () => { reads++; return null; }, undefined, () => new Map(), () => new Map(), { only: 'costs', timing });
  assert.equal(result.error, undefined);
  assert.equal(reads, 1);
  assert.ok(Number.isFinite(timing.taskSizes) && timing.taskSizes >= 0, `task sizes ${timing.taskSizes}`);
});
