// DH-2382: while hb's run journal records a paused run of an IDEA or REFINING task, that run puts off every new start of
// the task, so the task's next step names its cancel first, before the groom line or the hb deliver line. Fixture
// ledgers and a hand-written run journal; no Archon, provider or network.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { fixtures, refine, run, task } from './backlog-helpers.mjs';
import { statePath } from '../src/names.mjs';

const record = (project, ...rows) => fs.appendFileSync(statePath(project, 'runs.jsonl'), rows.map((r) => `${JSON.stringify(r)}\n`).join(''));
const paused = (project, id = 'DH-1', run = 'run-paused-1') => record(project, { run, task: id, workflow: 'hornbook-task' }, { run, verdict: 'paused' });
const nextLines = (project, ids, as) => {
  const res = run(project, ['next-step', ...ids], { as });
  assert.equal(res.status, 0, res.stderr);
  return res.stdout.split('\n').filter(Boolean);
};
const before = (lines, first, then) => {
  const a = lines.findIndex((l) => l.includes(first)), b = lines.findIndex((l) => l.includes(then));
  assert.ok(a >= 0 && b > a, `${first} before ${then}:\n${lines.join('\n')}`);
};

test('a coordinator who grooms a REFINING task is told to cancel its paused run before the groom', () => {
  const { project } = fixtures.tasks(1);
  paused(project);
  const lines = nextLines(project, ['DH-1'], 'claude:coord');
  before(lines, 'hb run --cancel run-paused-1 --as claude:coord', 'hb run hornbook-groom --task DH-1');
  assert.match(lines.join('\n'), /run-paused-1 of DH-1 is paused/);
});

test('one actor holding every role is told to cancel the paused run before hb deliver', () => {
  const { project } = fixtures.tasks(1);
  refine(project, 'DH-1', 'human:robert', { po: 'claude:solo', owner: 'claude:solo', coordinator: 'claude:solo', implementer: 'claude:solo' });
  paused(project);
  before(nextLines(project, ['DH-1'], 'claude:solo'), 'hb run --cancel run-paused-1 --as claude:solo', 'hb deliver DH-1');
});

test('an IDEA task with a paused run names the cancel first too', () => {
  const { project } = fixtures.tasks(0);
  task(project, ['role-default', 'po=human:robert', 'coordinator=claude:coord', 'implementer=pool:agents', '--channel', 'chat: "these are the roles"'], { as: 'human:robert' });
  task(project, ['new', 'An idea'], { as: 'claude:coord' });
  assert.equal(task(project, ['status', 'DH-1', '--json']).stage, 'IDEA');
  paused(project);
  before(nextLines(project, ['DH-1'], 'claude:coord'), 'hb run --cancel run-paused-1', 'hb run hornbook-groom --task DH-1');
});

test('the cancel goes only to the task whose run is paused, and a task with none keeps its lines', () => {
  const { project } = fixtures.tasks(2);
  const plain = nextLines(project, ['DH-2'], 'claude:coord');
  paused(project, 'DH-1');
  const lines = nextLines(project, ['DH-1', 'DH-2'], 'claude:coord');
  assert.equal(lines.filter((l) => l.includes('hb run --cancel')).length, 1, lines.join('\n'));
  assert.deepEqual(lines.slice(lines.findIndex((l) => l.includes('DH-2'))), plain);
});

test('an ended run names no cancel', () => {
  const { project } = fixtures.tasks(1);
  paused(project);
  record(project, { run: 'run-paused-1', verdict: 'blocked' });
  assert.ok(!nextLines(project, ['DH-1'], 'claude:coord').some((l) => l.includes('hb run --cancel')));
});
