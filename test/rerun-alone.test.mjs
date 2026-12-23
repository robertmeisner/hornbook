// rerunAlone in-process (DH-1000, DH-1666): each failed file runs once alone through singleTest with the environment the
// caller gives, so a host check's settle can name its reruns admitted under the slot its suite held. The singleTest is a
// stand-in that logs the marker it was given and passes or fails the file as told.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { rerunAlone } from '../src/rerun-alone.mjs';
import { TEST_TMP } from './temp-root.mjs';

function setup(fail = [], plan) {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'rerun-alone-'));
  const results = path.join(dir, 'results.json'), seen = path.join(dir, 'seen.jsonl'), single = path.join(dir, 'single.cjs');
  fs.writeFileSync(results, JSON.stringify([{ id: 'test/a.test.mjs', status: 'failed' }, { id: 'test/b.test.mjs', status: 'passed' }]));
  if (plan) fs.writeFileSync(`${results}.expected`, plan);
  fs.writeFileSync(single, `const fs = require('fs'), id = process.argv[2], failed = ${JSON.stringify(fail)}.includes(id);
fs.appendFileSync(${JSON.stringify(seen)}, JSON.stringify({ id, admitted: process.env.HB_HEAVY_ADMITTED ?? null }) + '\\n');
fs.writeFileSync(process.env.HB_TEST_RESULTS, JSON.stringify([{ id, status: failed ? 'failed' : 'passed' }]));
process.exit(failed ? 1 : 0);
`);
  let n = 0;
  const keepOutput = (project, run, bytes) => { const output = path.join(dir, `out-${n++}.log`); fs.writeFileSync(output, bytes); return { output }; };
  const opts = { results, singleTest: [process.execPath, single, '{test}'], cwd: dir, execution: { limitSeconds: 60 }, notes: [], log: '', keepOutput, env: { ...process.env, HB_HEAVY_ADMITTED: '1' } };
  const runs = () => (fs.existsSync(seen) ? fs.readFileSync(seen, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : []);
  return { dir, opts, runs };
}

test('a failed file that passes alone counts the check as passed, and its run carries the environment given', () => {
  const { dir, opts, runs } = setup();
  const out = rerunAlone(dir, 'run', { exitCode: 1 }, opts);
  assert.deepEqual([out.exitCode, out.suiteExitCode, out.loadSensitive.map((x) => x.id)], [0, 1, ['test/a.test.mjs']]);
  assert.deepEqual(runs(), [{ id: 'test/a.test.mjs', admitted: '1' }]);
});

test('a file that fails alone keeps the check failed and is named', () => {
  const { dir, opts, runs } = setup(['test/a.test.mjs']);
  const out = rerunAlone(dir, 'run', { exitCode: 1 }, opts);
  assert.deepEqual([out.exitCode, out.failedAlone, out.reruns.map((r) => r.outcome)], [1, 'test/a.test.mjs', ['failed']]);
  assert.deepEqual(runs(), [{ id: 'test/a.test.mjs', admitted: '1' }]);
});

// DH-2676: the failed entries are the whole reason for a failure only when the check ended by itself and its plan, if any, is covered.
const LISTED = ['test/a.test.mjs', 'test/b.test.mjs'];

test('a killed check stays failed and runs nothing alone, unless the lane stopped it on a confirmed failure', () => {
  const { dir, opts, runs } = setup();
  const out = rerunAlone(dir, 'run', { exitCode: 137 }, opts);
  assert.deepEqual([out.exitCode, out.loadSensitive, runs()], [137, undefined, []]);
  assert.match(opts.notes.join('\n'), /killed.*137/);
  const confirmed = rerunAlone(dir, 'run', { exitCode: 143 }, { ...opts, progress: { confirmed: 'test/a.test.mjs' } });
  assert.deepEqual([confirmed.exitCode, confirmed.failedAlone], [143, 'test/a.test.mjs']);
});

test('a planned test without a result keeps the check failed and is named, and a file that also fails alone still is', () => {
  const plan = JSON.stringify([...LISTED, ...Array.from({ length: 7 }, (_, i) => `test/lost-${i}.test.mjs`)]);
  const { dir, opts } = setup([], plan);
  const out = rerunAlone(dir, 'run', { exitCode: 1 }, opts);
  assert.deepEqual([out.exitCode, out.loadSensitive, out.failedAlone, out.reruns.map((r) => r.outcome)], [1, undefined, undefined, ['passed']]);
  assert.match(opts.notes.join('\n'), /7 planned tests have no result: test\/lost-0\.test\.mjs, .* and 2 more/);
  const broken = setup(['test/a.test.mjs'], plan);
  assert.equal(rerunAlone(broken.dir, 'run', { exitCode: 1 }, broken.opts).failedAlone, 'test/a.test.mjs');
});

test('a plan that is no nonempty array of unique names keeps the check failed; a complete one recovers', () => {
  for (const plan of ['not json', '{}', '[]', JSON.stringify([...LISTED, LISTED[0]]), JSON.stringify([...LISTED, 1]), JSON.stringify([...LISTED, ' '])]) {
    const { dir, opts } = setup([], plan);
    assert.equal(rerunAlone(dir, 'run', { exitCode: 1 }, opts).exitCode, 1, plan);
    assert.match(opts.notes.join('\n'), /plan .*is not a nonempty JSON array of unique names/, plan);
  }
  const { dir, opts } = setup([], JSON.stringify(LISTED));
  assert.equal(rerunAlone(dir, 'run', { exitCode: 1 }, opts).exitCode, 0);
});
