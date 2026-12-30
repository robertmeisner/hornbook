// DH-3102: how the process that watches a run measures the computer's sleep, and what its journal rows say about the run.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { sleepWatch, sleepsOf } from '../src/run-sleep.mjs';
import { readMetricSources } from '../src/metrics.mjs';
import { projectSleeps, recordInterrupted } from '../src/run-stops.mjs';
import { TEST_TMP } from './temp-root.mjs';

const MINUTE = 60000;
const RUN = '11111111-1111-4111-8111-111111111111';
// Two clocks a test moves: awake time moves both, sleep only the time of day.
function watched({ platform = 'linux', attempt, append } = {}) {
  let day = Date.parse('2026-11-07T11:30:00Z'), still = 5000.5;
  const rows = [], said = [];
  const watch = sleepWatch({ append: append ?? ((row) => rows.push(row)), attempt, now: () => day, clock: () => still, platform, say: (m) => said.push(m) });
  return { rows, said, watch, awake: (min) => { day += min * MINUTE; still += min * MINUTE; }, asleep: (min) => { day += min * MINUTE; } };
}

test('a jump of 536 minutes is one sleep with its start and end, and the rest of the run none', () => {
  const w = watched();
  w.watch.named(RUN);
  w.awake(28); w.watch.look();
  w.asleep(536); w.watch.look();
  w.awake(41); w.watch.look();
  w.watch.end();
  assert.deepEqual(w.rows.map((r) => [r.run, r.sleepWatch, r.sleeps.length]), [[RUN, 'started', 0], [RUN, 'slept', 1], [RUN, 'ended', 0]]);
  assert.deepEqual(sleepsOf(w.rows, RUN), [{ start: '2026-11-07T11:58:00.000Z', end: '2026-11-07T20:54:00.000Z' }]);
});

test('a jump of less than two minutes and a clock set back are no sleep', () => {
  const w = watched();
  w.watch.named(RUN);
  w.asleep(1.9); w.watch.look();
  w.asleep(-60); w.watch.look();
  w.watch.end();
  assert.deepEqual(sleepsOf(w.rows, RUN), []);
});

test('a jump between the last look and the end of the run is recorded, once', () => {
  const w = watched();
  w.watch.named(RUN);
  w.awake(10); w.watch.look();
  w.asleep(30); w.watch.end();
  w.asleep(30); w.watch.look(); w.watch.end();
  assert.deepEqual(sleepsOf(w.rows, RUN), [{ start: '2026-11-07T11:40:00.000Z', end: '2026-11-07T12:10:00.000Z' }]);
});

test('macOS and Windows give no figure instead of an empty one', () => {
  for (const platform of ['darwin', 'win32']) {
    const w = watched({ platform });
    w.watch.named(RUN);
    w.asleep(536); w.watch.look(); w.watch.end();
    assert.deepEqual(w.rows, [], platform);
    assert.equal(sleepsOf(w.rows, RUN), null, platform);
  }
});

test('a sleep before the run has its id, a corrected id and a journal that refuses for a while lose nothing', () => {
  const rows = [];
  let refuse = true;
  const w = watched({ append: (row) => { if (refuse) throw new Error('journal busy'); rows.push(row); } });
  w.asleep(30); w.watch.look();
  rows.push({ launch: 'l', run: 'guessed', ...w.watch.begun('guessed') });
  rows.push({ launch: 'l', run: RUN, ...w.watch.begun(RUN) });
  w.asleep(30); w.watch.look();
  assert.equal(rows.length, 2);
  refuse = false;
  w.watch.end();
  assert.equal(sleepsOf(rows, RUN).length, 2);
  assert.equal(sleepsOf(rows, 'guessed'), null, 'the other run was not watched to its end');
  assert.deepEqual(w.said, []);
  const lost = watched({ append: () => { throw new Error('journal busy'); } });
  lost.watch.named(RUN); lost.watch.end();
  assert.match(lost.said.join(), /sleep of the computer during run .* is not recorded: journal busy/);
});

test('sleep is known only when every attempt of the run was watched to its end', () => {
  const span = (attempt) => ['started', 'ended'].map((sleepWatch) => ({ run: RUN, ...(attempt && { attempt }), sleepWatch, sleeps: [] }));
  const launch = { run: RUN, launch: 'l' };
  const resumed = (attempt, state = 'started') => ({ run: RUN, recovery: 'resume', attempt, state });
  const cases = [
    ['watched', [launch, ...span(0)], []],
    ['mark on the launch line', [{ ...launch, ...span(0)[0] }, span(0)[1]], []],
    ['older run', [launch], null],
    ['watcher ended first', [launch, span(0)[0]], null],
    ['watched continuation', [launch, ...span(0), resumed(1), ...span(1)], []],
    ['continuation nobody watched', [launch, ...span(0), resumed(1)], null],
    ['first attempt nobody watched', [launch, resumed(1), ...span(1)], null],
    ['refused continuation', [launch, ...span(0), resumed(1, 'starting'), span(1)[0], resumed(1, 'failed')], []],
    ['adopting run', [{ run: RUN, launch: 'l', recovery: 'adopt', attempt: 1, sourceRun: 's' }, ...span(1)], []],
    ['adopted run', [launch, ...span(0), { run: RUN, recovery: 'adopt', attempt: 1, state: 'started', continuedBy: 'n' }], []],
    // The answered run goes on in an Archon process of its own.
    ['answered pause', [launch, ...span(0), { run: RUN, decisionWait: { node: 'implement-decision-wait' } }], null],
    ['other run', [launch, ...span(0).map((r) => ({ ...r, run: 'other' }))], null],
  ];
  for (const [name, rows, expected] of cases) assert.deepEqual(sleepsOf(rows, RUN), expected, name);
});

test('a record another process wrote first gets the sleep, and one written as interrupted holds it', async () => {
  const project = path.join(TEST_TMP, 'sleep-record');
  const artifacts = path.join(project, 'arch', 'artifacts', 'runs', RUN);
  const file = path.join(artifacts, 'run-record.json');
  const read = () => JSON.parse(fs.readFileSync(file, 'utf8'));
  fs.mkdirSync(path.join(project, '.hornbook'), { recursive: true });
  fs.mkdirSync(artifacts, { recursive: true });
  const w = watched();
  w.watch.named(RUN);
  w.asleep(30);
  const journal = () => fs.writeFileSync(path.join(project, '.hornbook', 'runs.jsonl'), w.rows.map((r) => `${JSON.stringify(r)}\n`).join(''));
  journal();
  await projectSleeps(project, RUN, artifacts);
  assert.equal(fs.existsSync(file), false, 'no record is made up');
  const first = { run: RUN, verdict: 'passed', costUsd: 1 };
  fs.writeFileSync(file, JSON.stringify(first));
  await projectSleeps(project, RUN, artifacts);
  assert.deepEqual(read(), first, 'not known while the run is still watched');
  w.watch.end();
  journal();
  await projectSleeps(project, RUN, artifacts);
  const sleeps = [{ start: '2026-11-07T11:30:00.000Z', end: '2026-11-07T12:00:00.000Z' }];
  assert.deepEqual(read(), { ...first, sleeps });

  fs.rmSync(file);
  recordInterrupted(project, RUN, { workflow_name: 'hornbook-task', status: 'failed', started_at: '2026-11-07T11:30:00Z', completed_at: '2026-11-07T12:01:00Z',
    transcript_path: path.join(project, 'arch', 'logs', `${RUN}.jsonl`) }, 'claude:test', { cause: 'signal' });
  assert.deepEqual([read().verdict, read().sleeps], ['interrupted', sleeps]);
});

test('the rows of the sleep watch add no launch to hb metrics', () => {
  const project = path.join(TEST_TMP, 'sleep-launches');
  fs.mkdirSync(path.join(project, '.hornbook'), { recursive: true });
  const claudeConfig = { dir: '/work', source: 'HB_CLAUDE_CONFIG_DIR' };
  const w = watched();
  const rows = [{ run: RUN, workflow: 'hornbook-selftest', claudeConfig, ...w.watch.begun(RUN), at: '2026-11-07T11:30:00Z' }];
  w.asleep(30); w.watch.end();
  rows.push(...w.rows.map((row) => ({ ...row, claudeConfig })));
  fs.writeFileSync(path.join(project, '.hornbook', 'runs.jsonl'), rows.map((r) => `${JSON.stringify(r)}\n`).join(''));
  assert.equal(rows.length, 3);
  assert.equal(readMetricSources(project).launches.length, 1);
});
