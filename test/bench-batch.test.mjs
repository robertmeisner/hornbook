// DH-1057: hb bench batches, resume and lock cases. The fixtures stand in for claude, python3, docker and the harness
// (--hb) through PATH, so this file needs no Archon, no model and no Docker (test/bench-fixture.mjs).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { DEAD_PID } from './dead-pid.mjs';
import { selectTasks } from '../benchmarks/heavy/analysis.mjs';
import { readJson, writeJson } from '../src/util.mjs';
import {
  TMP, ORDER, DATASET, FIXTURE_HB, PROJECT, CLI, prepareProject, batchFixture, calls, argOf, armCalls, armStarts, startsFor,
} from './bench-fixture.mjs';

test('a batch resumes where it stopped', async () => {
  await prepareProject();
  const batch = batchFixture('resume');
  const options = ['--dataset-file', DATASET, '--instances', 'beta-ok,epsilon-ok', '--batch', '1'];
  const first = batch.run(options, batch.log(1));
  assert.equal(first.status, 0, first.stderr);
  assert.deepEqual(armStarts(batch.log(1)), startsFor(['beta-ok']));
  assert.doesNotMatch(batch.report(), /^\| epsilon-ok \|/m);

  const interrupted = path.join(batch.work, 'epsilon-ok');
  fs.mkdirSync(interrupted);
  const resumed = batch.run([...options, '--resume'], batch.log(2), { HB_BENCH_FIXTURE_FAIL_GRADE: 'hb-bench-direct' });
  assert.equal(resumed.status, 0, resumed.stderr);
  assert.deepEqual(armStarts(batch.log(2)), startsFor(['epsilon-ok']));
  for (const { cwd } of armCalls(batch.log(2))) assert.ok(cwd.startsWith(interrupted + path.sep), cwd);
  const evaluationCalls = (run) => calls(batch.log(run)).filter(({ prog, argv }) => prog === 'python3' && argv[0] === '-m');
  const evaluations = [...evaluationCalls(1), ...evaluationCalls(2)];
  assert.deepEqual(evaluations.map(({ cwd }) => path.basename(cwd)), ['beta-ok', 'beta-ok', 'epsilon-ok', 'epsilon-ok']);
  assert.equal(new Set(evaluations.map(({ argv }) => argOf(argv, '--run_id'))).size, 4);
  assert.equal(new Set(evaluations.map(({ argv }) => argOf(argv, '--report_dir'))).size, 4);
  const archives = fs.readdirSync(batch.work).filter((name) => name.startsWith('epsilon-ok.') && fs.statSync(path.join(batch.work, name)).isDirectory());
  assert.equal(archives.length, 1);
  assert.deepEqual(fs.readdirSync(path.join(batch.work, archives[0])), []);
  assert.match(batch.report(), /^\| beta-ok \| direct \| resolved \|/m);
  assert.match(batch.report(), /^\| epsilon-ok \| harness \| resolved \|/m);
  assert.match(batch.report(), /^\| epsilon-ok \| direct \| unresolved \| unknown .*grading failed:/m);
  assert.match(batch.report(), /excluded 1/);

  const rebuilt = batch.run(['--resume'], batch.log(3));
  assert.equal(rebuilt.status, 0, rebuilt.stderr);
  assert.deepEqual(armCalls(batch.log(3)), []);
  assert.match(batch.report(), /excluded 1/);
});

test('a resume with other settings is refused before any model call', async () => {
  await prepareProject();
  const batch = batchFixture('resume-settings');
  const initial = batch.run(['--dataset-file', DATASET, '--instances', 'beta-ok'], batch.log(1));
  assert.equal(initial.status, 0, initial.stderr);
  const mismatch = batch.run(['--resume', '--model', 'claude/other-model'], batch.log(2));
  assert.notEqual(mismatch.status, 0);
  assert.match(mismatch.stderr, /claude\/bench-model/);
  assert.match(mismatch.stderr, /claude\/other-model/);
  assert.deepEqual(calls(batch.log(2)).filter(({ prog }) => prog === 'claude' || prog === 'hb'), []);

  const version = batch.run(['--resume'], batch.log(3), { HB_BENCH_FIXTURE_HB_VERSION: '2.3.4' });
  assert.notEqual(version.status, 0);
  assert.match(version.stderr, /1\.2\.3.*2\.3\.4/);
  assert.deepEqual(armCalls(batch.log(3)), []);

  const revision = batch.run(['--resume'], batch.log(4), { HB_BENCH_FIXTURE_HB_REVISION: 'new-revision' });
  assert.notEqual(revision.status, 0);
  assert.match(revision.stderr, /1\.2\.3 revision fixture.*1\.2\.3 revision new-revision/);
  assert.deepEqual(armCalls(batch.log(4)), []);
});

test('a resume refuses a second invocation for the same work folder', async () => {
  await prepareProject();
  const batch = batchFixture('overlap');
  const initial = batch.run(['--dataset-file', DATASET, '--instances', 'beta-ok,epsilon-ok', '--batch', '1'], batch.log(1));
  assert.equal(initial.status, 0, initial.stderr);

  // The preflight stand-in starts the competing resume after the outer command has read its saved results.
  const receipt = path.join(TMP, 'overlap.json');
  const args = [CLI, 'bench', '--project', PROJECT, '--work', batch.work, '--resume'];
  const resumed = batch.run(['--resume'], batch.log(2), {
    HB_BENCH_FIXTURE_OVERLAP: JSON.stringify({ args, log: batch.log(3), receipt }),
  });
  assert.equal(resumed.status, 0, resumed.stderr);
  const competing = readJson(receipt);
  assert.notEqual(competing.status, 0);
  assert.match(competing.stderr, /work folder .* is already in use/);
  assert.deepEqual(armCalls(batch.log(3)), []);
  assert.deepEqual(armStarts(batch.log(2)), startsFor(['epsilon-ok']));
  assert.ok(!fs.readdirSync(batch.work).some((name) => name.startsWith('epsilon-ok.interrupted-')));
});

test('resume recovers an interrupted lock takeover', async () => {
  await prepareProject();
  const batch = batchFixture('interrupted-recovery');
  const first = batch.run(['--dataset-file', DATASET, '--instances', 'beta-ok,epsilon-ok', '--batch', '1'], batch.log(1));
  assert.equal(first.status, 0, first.stderr);
  const lock = path.join(batch.work, '.bench.lock');
  const owner = { pid: DEAD_PID, host: os.hostname() };
  writeJson(lock, owner);
  fs.writeFileSync(`${lock}.recover`, String(process.pid));

  const held = batch.run(['--resume'], batch.log(2));
  assert.notEqual(held.status, 0);
  assert.match(held.stderr, /work folder .* is already in use/);
  assert.deepEqual(armCalls(batch.log(2)), []);

  fs.writeFileSync(`${lock}.recover`, String(DEAD_PID));
  const host = Buffer.from(os.hostname()).toString('hex');
  fs.mkdirSync(path.join(batch.work, '.bench-claims', `${host}.${DEAD_PID}.abandoned`), { recursive: true });
  const resumed = batch.run(['--resume'], batch.log(3));
  assert.equal(resumed.status, 0, resumed.stderr);
  assert.deepEqual(armStarts(batch.log(3)), startsFor(['epsilon-ok']));
  assert.match(batch.report(), /^\| beta-ok \| direct \| resolved \|/m);
  assert.match(batch.report(), /^\| epsilon-ok \| direct \| resolved \|/m);
});

test('the grader summary can exclude a pair without a per-instance report', async () => {
  await prepareProject();
  const batch = batchFixture('grader-infra');
  const result = batch.run(['--dataset-file', DATASET, '--instances', 'beta-ok'], batch.log(1), {
    HB_BENCH_FIXTURE_INFRA_GRADE: 'hb-bench-direct',
  });
  assert.equal(result.status, 0, result.stderr);
  assert.match(batch.report(), /^\| beta-ok \| direct \| unresolved \| unknown .*grading failed: the grader reported an infrastructure failure/m);
  assert.match(batch.report(), /both 0, harness only 0, direct only 0, neither 0, excluded 1/);
});

test('a seeded sample selects as DH-38 does and grows on resume', async () => {
  await prepareProject();
  const batch = batchFixture('seed');
  const options = ['--dataset-file', DATASET, '--seed', 's1'];
  const first = batch.run([...options, '--sample', '2'], batch.log(1));
  assert.equal(first.status, 0, first.stderr);
  assert.deepEqual(armStarts(batch.log(1)), startsFor(selectTasks(ORDER, 2, 's1')));
  const expected = selectTasks(ORDER, 3, 's1');
  const resumed = batch.run([...options, '--resume', '--sample', '3'], batch.log(2));
  assert.equal(resumed.status, 0, resumed.stderr);
  assert.deepEqual(armStarts(batch.log(2)), startsFor(expected.slice(2)));
  assert.ok(batch.report().includes(`- Instances: ${expected.join(', ')}`));
});

// DH-1178: a harness run refused before any model call because Claude did not load the workflow plugins measures the
// machine, not a solve: the row says so and the pair leaves the paired counts, as a grading infrastructure failure does.
test('a workflow-plugins refusal of the harness arm is an infrastructure refusal, excluded from the paired counts', async () => {
  await prepareProject();
  const batch = batchFixture('plugins-refused');
  const result = batch.run(['--dataset-file', DATASET, '--instances', 'gamma-unresolved'], batch.log(1), { HB_BENCH_FIXTURE_PLUGINS_REFUSED: '1' });
  assert.equal(result.status, 0, result.stderr);
  assert.match(batch.report(), /^\| gamma-unresolved \| harness \| unresolved \| not run \|.*infrastructure refusal: hb run exited 1: .*Workflow plugins are not ready: read-guard/m);
  assert.match(batch.report(), /^\| gamma-unresolved \| direct \| unresolved \| applied \|/m);
  assert.match(batch.report(), /both 0, harness only 0, direct only 0, neither 0, excluded 1/);
});
