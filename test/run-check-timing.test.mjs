// DH-1503: `runAttribution` reads a run record only when it is new or changed, and `hb run --check` names its phase times.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import * as archon from '../src/archon.mjs';
import { runAttribution, runRecordReader } from '../src/runs.mjs';
import { statePath } from '../src/names.mjs';
import { TEST_TMP } from './temp-root.mjs';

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

test('the timing line names the record, cost record and retire milliseconds, and only under HB_CHECK_TIMING=1', () => {
  assert.equal(typeof archon.checkTimingLine, 'function');
  const times = { record: 1234.4, costRecord: 5.6, retire: 0 };
  assert.equal(archon.checkTimingLine(times, { HB_CHECK_TIMING: '1' }), 'check timing: record 1234 ms, cost record 6 ms, retire 0 ms');
  assert.equal(archon.checkTimingLine(times, {}), null);
});
