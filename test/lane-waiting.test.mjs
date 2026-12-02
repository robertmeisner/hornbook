// laneWaiting: the open lane's stage with the time it was reached, and the refused landings, from fixture lane states and
// integration journals. Read only: the project folder is the same before and after.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { laneWaiting } from '../src/lane.mjs';
import { statePath } from '../src/names.mjs';

const T0 = '2026-12-01T08:00:00.000Z', T1 = '2026-12-01T09:00:00.000Z', T2 = '2026-12-01T10:00:00.000Z';
const STEP = { task: 'DH-1', base: 'a'.repeat(40), reviewedHead: 'b'.repeat(40), merge: 'c'.repeat(40), how: 'merge', samePatch: true, files: [] };
const PASS = { head: STEP.merge, checks: { test: 'npm test' }, records: [{ name: 'test', exitCode: 0 }], at: T1 };

let n = 0;
function project({ lane = null, journals = [] } = {}) {
  const dir = path.join(TEST_TMP, `p${n++}`);
  const write = (rel, data) => { fs.mkdirSync(path.dirname(rel), { recursive: true }); fs.writeFileSync(rel, `${JSON.stringify(data)}\n`); };
  if (lane) write(statePath(dir, 'integration/lane/current.json'), { v: 1, id: 'lane-1', integration: 'main', remote: 'origin', base: STEP.base, worktree: path.join(dir, 'wt'), steps: [STEP], conflicts: [], result: null, pushed: null, at: T0, ...lane });
  journals.forEach((j, i) => write(statePath(dir, `integration/j${i}.json`), { v: 1, ...j }));
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

const files = (dir) => fs.readdirSync(dir, { recursive: true }).sort().map((f) => {
  const p = path.join(dir, f);
  return [f, fs.statSync(p).isFile() ? fs.readFileSync(p, 'utf8') : null];
});

test('each lane stage is named with the time it was reached and the next command', () => {
  const cases = [
    [{ steps: [] }, 'empty', T0, /^hb lane prep/],
    [{}, 'prepared', T0, /^hb lane check$/],
    [{ result: PASS }, 'checks passed', T1, /^hb lane land --as <coordinator>$/],
    [{ result: { ...PASS, records: [{ name: 'test', exitCode: 1 }] } }, 'checks failed', T1, /^fix the cause|^A one-task lane/],
    [{ result: PASS, pushed: STEP.merge }, 'pushed', T1, /the head is pushed/],
    [{ result: PASS, pushed: STEP.merge, partial: { at: T2, left: [{ task: 'DH-1', why: 'owed a recheck' }] } }, 'landed in part', T2, /once what it named for DH-1 is settled/],
    [{ result: PASS, pushed: STEP.merge, recorded: T2 }, 'landed', T1, /^hb lane drop/],
  ];
  for (const [lane, stage, since, next] of cases) {
    const dir = project({ lane });
    const before = files(dir);
    const got = laneWaiting(dir);
    assert.deepEqual({ ...got.lane, next: undefined }, { id: 'lane-1', stage, since, next: undefined }, stage);
    assert.match(got.lane.next, next, stage);
    assert.deepEqual(got.refused, []);
    assert.deepEqual(files(dir), before, `${stage}: the reader writes nothing`);
  }
});

test('no lane is null; a refused landing is listed until its task has a done landing', () => {
  assert.deepEqual(laneWaiting(project()), { lane: null, refused: [] });
  const refusal = (task, code, at) => ({ task, phase: 'refused', refusal: { code, kind: 'retry', message: 'm', from: 'checks', at } });
  const dir = project({ journals: [refusal('DH-2', 'check-failed', T1), refusal('DH-3', 'run-active', T2), { task: 'DH-3', phase: 'done' }, { task: 'DH-4', phase: 'running' }] });
  const before = files(dir);
  const got = laneWaiting(dir);
  assert.equal(got.lane, null);
  assert.deepEqual(got.refused, [{ task: 'DH-2', code: 'check-failed', kind: 'retry', since: T1, file: statePath(dir, 'integration/j0.json') }]);
  assert.deepEqual(files(dir), before);
});
