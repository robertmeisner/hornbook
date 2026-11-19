// DH-997: the reporter that keeps the slow tests with their times, and where run-suite.mjs sends that file. Calls the reporter with a
// hand-made event list and the two functions of the runner, so no test waits for real time; test/check-tier-quick.test.mjs runs the wrapper.
import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { durationsFile, resultsReporters } from './run-suite.mjs';
import testDurations, { MIN_MS } from './test-durations-reporter.mjs';

const file = path.join(process.cwd(), 'test', 'a.test.mjs');
const event = (type, name, ms, data = {}) => ({ type, data: { name, nesting: 1, line: 7, file, details: { duration_ms: ms }, ...data } });
async function rowsOf(events) {
  const out = [];
  for await (const chunk of testDurations((async function* () { yield* events; })())) out.push(chunk);
  assert.equal(out.length, 1, 'the rows come as one chunk');
  return JSON.parse(out[0]);
}

test('the floor is 1000 ms', () => {
  assert.equal(MIN_MS, 1000);
});

test('the reporter keeps the passes and failures that have a file and took the floor or more, as one JSON array of rows', async () => {
  const rows = await rowsOf([
    event('test:pass', 'slow pass', 1500.4),
    event('test:pass', 'just under', 999.9),
    event('test:pass', 'at the floor', MIN_MS, { nesting: 0, line: 3 }),
    event('test:fail', 'slow fail', 2500.6, { file: path.join(process.cwd(), 'test', 'sub', 'b.test.mjs') }),
    event('test:fail', 'fast fail', 12),
    event('test:pass', 'no file', 5000, { file: undefined }),
    event('test:pass', 'no duration', undefined, { details: {} }),
    event('test:pass', 'no details', 0, { details: undefined }),
    event('test:start', 'not a result', 5000),
    event('test:diagnostic', 'not a result either', 5000),
  ]);
  assert.deepEqual(rows, [
    { file: 'test/a.test.mjs', name: 'slow pass', nesting: 1, line: 7, durationMs: 1500, status: 'passed' },
    { file: 'test/a.test.mjs', name: 'at the floor', nesting: 0, line: 3, durationMs: 1000, status: 'passed' },
    { file: 'test/sub/b.test.mjs', name: 'slow fail', nesting: 1, line: 7, durationMs: 2501, status: 'failed' },
  ]);
});

test('with no slow test the reporter still yields an empty array', async () => {
  assert.deepEqual(await rowsOf([]), []);
  assert.deepEqual(await rowsOf([event('test:pass', 'fast', 3)]), []);
});

test('durationsFile: beside HB_TEST_RESULTS without its trailing .json, whatever the arguments', () => {
  const at = (HB_TEST_RESULTS, args = []) => durationsFile({ env: { HB_TEST_RESULTS }, args, root: path.resolve('/t'), now: new Date(0), pid: 1 });
  assert.equal(at('r.json'), path.resolve('r-durations.json'));
  assert.equal(at(path.resolve('/x/artifacts/check-test.json')), path.resolve('/x/artifacts/check-test-durations.json'));
  assert.equal(at(path.resolve('/x/results')), path.resolve('/x/results-durations.json'), 'a path with no .json gets the suffix');
  assert.equal(at('a.json.json'), path.resolve('a.json-durations.json'), 'only a trailing .json is dropped');
  assert.equal(at('r.json', ['test/a.test.mjs']), path.resolve('r-durations.json'), 'a named run');
  assert.equal(at('r.json', ['--quick']), path.resolve('r-durations.json'), 'the quick tier');
  assert.equal(at('r.json', ['--changed']), path.resolve('r-durations.json'), 'the changed tier');
});

test('durationsFile: without HB_TEST_RESULTS a whole-suite run takes test-durations under the test root, any other run none', () => {
  const root = path.resolve('/t');
  const at = (env, args) => durationsFile({ env, args, root, now: new Date(Date.UTC(2026, 10, 19, 2, 4, 5, 332)), pid: 4242 });
  assert.equal(at({}, []), path.join(root, 'test-durations', '20261119T020405332Z-4242.json'));
  assert.equal(at({ HB_TEST_RESULTS: '' }, []), path.join(root, 'test-durations', '20261119T020405332Z-4242.json'), 'an empty variable is unset');
  for (const args of [['test/a.test.mjs'], ['--quick'], ['--changed'], ['test/a.test.mjs', 'test/b.test.mjs']]) assert.equal(at({}, args), null, args.join(' '));
});

test('resultsReporters adds the durations pair after the results pair when given a destination, and spec first unless NODE_OPTIONS names a reporter', () => {
  const destination = path.resolve('d.json');
  const results = path.resolve('r.json');
  const isDurations = (a) => a.endsWith('/test-durations-reporter.mjs');
  const isResults = (a) => a.endsWith('/test-results-reporter.mjs');

  const only = resultsReporters({}, destination);
  assert.deepEqual([only[0], only[1]], ['--test-reporter=spec', '--test-reporter-destination=stdout'], 'spec is still added first, with only the durations pair');
  assert.equal(only.length, 4);
  assert.ok(isDurations(only[2]) && only[3] === '--test-reporter-destination=' + destination);

  const both = resultsReporters({ HB_TEST_RESULTS: 'r.json' }, destination);
  assert.equal(both.length, 6);
  assert.equal(both[0], '--test-reporter=spec');
  assert.ok(isResults(both[2]) && both[3] === '--test-reporter-destination=' + results, 'the results pair comes first');
  assert.ok(isDurations(both[4]) && both[5] === '--test-reporter-destination=' + destination);

  const timed = resultsReporters({ HB_TEST_RESULTS: 'r.json', NODE_OPTIONS: '--test-reporter=file-times' }, destination);
  assert.equal(timed.length, 4, 'no spec when NODE_OPTIONS names a reporter');
  assert.ok(isResults(timed[0]) && isDurations(timed[2]));

  assert.deepEqual(resultsReporters({}, null), []);
  assert.deepEqual(resultsReporters({ HB_TEST_RESULTS: 'r.json' }), resultsReporters({ HB_TEST_RESULTS: 'r.json' }, null), 'without a destination the result is the results pair alone');
});
