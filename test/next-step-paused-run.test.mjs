// DH-2382: while hb's run journal records a paused run of an IDEA or REFINING task, that run puts off every new start of
// the task, so the task's next step names its cancel first, before the hb deliver line. Fixture
// ledgers and a hand-written run journal; no Archon, provider or network. Below that: the versions hb deliver starts no
// groom for keep the groom command (DH-3064).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { fixtures, refine, run, task, tmp, writeJsonFile } from './backlog-helpers.mjs';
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

test('the coordinator of a REFINING task is told to cancel its paused run before hb deliver', () => {
  const { project } = fixtures.tasks(1);
  paused(project);
  const lines = nextLines(project, ['DH-1'], 'claude:coord');
  before(lines, 'hb run --cancel run-paused-1 --as claude:coord', 'hb deliver DH-1');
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
  before(nextLines(project, ['DH-1'], 'claude:coord'), 'hb run --cancel run-paused-1', 'hb deliver DH-1');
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

// DH-3064: hb deliver never grooms again a version that a recorded groom produced or failed on, nor while a dependency has
// not landed; there it launches nothing, so the next step names the groom command, which is never held back.
const coord = 'claude:coord', PO = 'human:robert';
const GROOM = (id) => `next: hb run hornbook-groom --task ${id} --as ${coord}`, DELIVER = (id) => `next: hb deliver ${id} --as ${coord}`;
const refinesWith = (project, id, line, why) => {
  const lines = nextLines(project, [id], coord), other = line === GROOM(id) ? DELIVER(id) : GROOM(id);
  assert.ok(lines.includes(line) && !lines.includes(other), `${why}:\n${lines.join('\n')}`);
};

test('a groomed version the product owner sends back names the groom command, and a new text hb deliver again', () => {
  const { project } = fixtures.tasks(1);
  refinesWith(project, 'DH-1', DELIVER('DH-1'), 'no groom recorded');
  const { version } = task(project, ['show', 'DH-1', '--json']);
  for (const [type, fields] of [['draft', { taskVersion: version, run: 'groom-1' }], ['grill', { taskVersion: version, findings: [] }]]) {
    task(project, ['record', 'DH-1', type, '--file', writeJsonFile(tmp(), 'r.json', fields)], { as: type === 'draft' ? coord : 'claude:reviewer' });
  }
  task(project, ['ready', 'DH-1', '--decline', '--channel', 'chat: not like this'], { as: PO });
  refinesWith(project, 'DH-1', GROOM('DH-1'), 'declined');
  assert.match(run(project, ['start'], { as: coord }).stdout, /\n {2}hb run hornbook-groom --task DH-1 /, 'the start screen too');
  task(project, ['scope-change', 'DH-1', '--reason', 'think again', '--regrill'], { as: PO });
  refinesWith(project, 'DH-1', GROOM('DH-1'), 'sent back for another groom without a new text');
  // DH-3083: the refinement it asked for ran, so what the text waits for now is named and no refinement is.
  task(project, ['record', 'DH-1', 'draft', '--file', writeJsonFile(tmp(), 'r.json', { taskVersion: version, run: 'groom-2' })], { as: coord });
  const settled = nextLines(project, ['DH-1'], coord);
  assert.ok(settled.some((l) => l.includes('no grill receipt')) && !settled.includes(GROOM('DH-1')) && !settled.includes(DELIVER('DH-1')), settled.join('\n'));
  // DH-3199: its owner sends the task itself back to be refined.
  task(project, ['reject', 'DH-1', '--to', 'REFINING', '--reason', 'the text asks for the wrong thing', '--channel', 'chat: no'], { as: PO });
  refinesWith(project, 'DH-1', GROOM('DH-1'), 'sent back by its owner');
  refine(project, 'DH-1', coord, { description: 'Another text.' });
  refinesWith(project, 'DH-1', DELIVER('DH-1'), 'a new version');
});

test('a version whose recorded groom failed names the groom command; a passed or cleared groom, and one of another version, does not', () => {
  const { project } = fixtures.tasks(1);
  const { version } = task(project, ['show', 'DH-1', '--json']);
  const groom = (name, taskVersion, end) => {
    const artifacts = tmp();
    writeJsonFile(artifacts, 'task.json', { version: taskVersion });
    record(project, { run: name, task: 'DH-1', workflow: 'hornbook-groom' }, { run: name, workflow: 'hornbook-groom', artifacts, at: '2026-12-01T00:00:00Z', ...end });
  };
  groom('groom-old', 'f'.repeat(64), { verdict: 'failed' });
  groom('groom-passed', version, { verdict: 'passed' });
  groom('groom-cleared', version, { verdict: 'blocked' });
  record(project, { run: 'groom-cleared', retired: true, reason: 'cleared', by: coord, retiredAt: '2026-12-01T01:00:00Z' });
  refinesWith(project, 'DH-1', DELIVER('DH-1'), 'nothing failed on this version');
  groom('groom-failed', version, { verdict: 'failed' });
  refinesWith(project, 'DH-1', GROOM('DH-1'), 'the groom of this version failed');
});

test('a task that waits for a dependency names the groom command until the dependency is overridden', () => {
  const { project } = fixtures.tasks(2);
  refine(project, 'DH-2', coord, { dependencies: '[DH-1]' });
  refinesWith(project, 'DH-2', GROOM('DH-2'), 'waiting');
  refinesWith(project, 'DH-1', DELIVER('DH-1'), 'the dependency itself');
  task(project, ['override', 'DH-2', '--dependency', 'DH-1', '--reason', 'the wait is accepted'], { as: coord });
  refinesWith(project, 'DH-2', DELIVER('DH-2'), 'overridden');
});

// DH-3083: while a new refinement runs after a failed one, a second would only be refused.
test('after a failed refinement the next step names the one that runs and how to wait for it, and proposes no second one', () => {
  const { project } = fixtures.tasks(1);
  const { version } = task(project, ['show', 'DH-1', '--json']);
  const artifacts = tmp();
  writeJsonFile(artifacts, 'task.json', { version });
  record(project, { run: 'groom-failed', task: 'DH-1', workflow: 'hornbook-groom' }, { run: 'groom-failed', workflow: 'hornbook-groom', artifacts, at: '2026-12-01T00:00:00Z', verdict: 'failed' },
    { run: 'groom-running', task: 'DH-1', workflow: 'hornbook-groom' }, { run: 'build-running', task: 'DH-1', workflow: 'hornbook-task' });
  const lines = nextLines(project, ['DH-1'], coord);
  assert.ok(lines.includes(`next: hb run --wait groom-running --as ${coord}`), lines.join('\n'));
  assert.ok(!lines.some((l) => l.includes('hornbook-groom') || l.includes('build-running')), lines.join('\n'));
  // Once it has failed too, nothing runs and the text can be refined again.
  record(project, { run: 'groom-running', workflow: 'hornbook-groom', artifacts, at: '2026-12-01T01:00:00Z', verdict: 'failed' });
  refinesWith(project, 'DH-1', GROOM('DH-1'), 'no refinement runs');
});
