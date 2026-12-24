// DH-1590: a run with a complete hb run --retire line is settled for hb pump: it is not checked, a retired paused run
// raises nothing, and a retired groom is named once with the command for a new groom. The journal is a real runs.jsonl
// in a temporary project read by projectIo(...).recorded(); every other fact and action is a fake.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { statePath } from '../src/names.mjs';
import { projectIo, pumpCycle } from '../src/pump.mjs';
import { TEST_TMP } from './temp-root.mjs';

const NOW = Date.parse('2026-12-06T12:00:00Z');
const ACTOR = 'claude:coordinator';
const ENDED = NOW - 10 * 60000;
const NO_PROVENANCE = (id) => ({ status: null, verdict: 'failed', problems: [`run ${id} has no readable provenance`] });

const retirement = (run, fields = {}) => ({ run, workflow: 'hornbook-task', retired: true, reason: 'its artifacts are gone', by: ACTOR, retiredAt: '2026-12-06T11:55:00.000Z', ...fields });
const ended = (id, workflow, task, status = 'failed') => ({ id, workflow, task, status, stale: false, live: false, started: ENDED - 60000, ended: ENDED });

let n = 0;
function project(lines) {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, `retired-${++n}-`));
  fs.mkdirSync(statePath(dir, ''), { recursive: true });
  fs.writeFileSync(statePath(dir, 'runs.jsonl'), lines.map((l) => (typeof l === 'string' ? l : JSON.stringify(l))).join('\n') + '\n');
  const append = (row) => fs.appendFileSync(statePath(dir, 'runs.jsonl'), `${JSON.stringify(row)}\n`);
  return { dir, append };
}

// One pump over fakes, except io.recorded, which is the real journal reader of the project.
function pump({ dir, runs = [], refining = [], decision = () => null, check = (id) => NO_PROVENANCE(id) }) {
  const calls = [], lines = [];
  const io = {
    runs: () => runs.map((r) => ({ ...r })),
    recorded: () => projectIo(dir, ACTOR).recorded(),
    check(id) { calls.push(`check ${id}`); return check(id); },
    decision: (id) => decision(id),
    answer(id) { calls.push(`answer ${id}`); },
    start(workflow, task) { calls.push(`start ${workflow} ${task}`); return { noWork: true }; },
    propose: () => ({ ids: [], free: 0 }),
    claim(id) { calls.push(`claim ${id}`); },
    refresh: () => ({ outcome: 'no-op' }),
    roles: () => ({ coordinator: ACTOR, po: ACTOR }),
    refining: () => refining.map((id) => ({ id, condition: null })),
    status: () => ({ stage: 'REFINING', condition: null }),
    brief: () => ({ claims: [], decisions: [], next: [] }),
    running: () => [],
    launches: () => ({ tasks: [], unnamed: [] }),
  };
  const memo = { said: new Set(), tried: new Set(), refused: new Map() };
  const cycle = () => pumpCycle({ actor: ACTOR, builds: 0, grooms: 0, io, memo, now: NOW, say: (line) => lines.push(line) });
  return { calls, lines, cycle };
}
const needs = (lines) => lines.filter((l) => l.startsWith('NEEDS COORDINATOR:'));

test('the journal reader settles a complete retirement only', () => {
  const { dir } = project([
    { run: 'run-passed', verdict: 'passed', at: '2026-12-06T11:00:00.000Z' },
    retirement('run-retired'),
    retirement('run-no-time', { retiredAt: undefined }),
    '{"run":"run-partial","retired":true,"reason":"gone","by":"claude:x","retir',
  ]);
  const recorded = projectIo(dir, ACTOR).recorded();
  assert.equal(recorded.get('run-retired'), 'retired');
  assert.equal(recorded.get('run-passed'), 'passed');
  assert.equal(recorded.has('run-no-time'), false);
  assert.equal(recorded.has('run-partial'), false);
});

test('a retired run with missing artifacts is not checked', async () => {
  const { dir } = project([retirement('run-retired'), retirement('run-no-time', { retiredAt: undefined })]);
  const p = pump({ dir, runs: [ended('run-retired', 'hornbook-task', 'DH-1'), ended('run-no-time', 'hornbook-task', 'DH-2')] });
  for (let c = 0; c < 4; c++) await p.cycle();
  assert.deepEqual(p.calls.filter((c) => c.includes('run-retired')), []);
  assert.deepEqual(p.lines.filter((l) => l.includes('run-reti')), []);
  assert.deepEqual(p.calls, ['check run-no-time', 'check run-no-time', 'check run-no-time']);
  const named = needs(p.lines);
  assert.equal(named.length, 1);
  assert.match(named[0], /run run-no-time of DH-2 was not recorded in 3 checks .*hb run --check run-no-time/);
});

test('a retirement written during a pump stops its rechecks', async () => {
  const { dir, append } = project([]);
  const p = pump({ dir, runs: [ended('run-a', 'hornbook-task', 'DH-1')] });
  await p.cycle();
  assert.deepEqual(p.calls, ['check run-a']);
  append(retirement('run-a'));
  for (let c = 0; c < 3; c++) await p.cycle();
  assert.deepEqual(p.calls, ['check run-a']);
  assert.deepEqual(needs(p.lines), []);
});

test('a retired paused run raises nothing', async () => {
  const { dir } = project([retirement('run-paused-retired')]);
  const paused = (id, task) => ({ ...ended(id, 'hornbook-task', task, 'paused'), ended: undefined });
  const p = pump({
    dir,
    runs: [paused('run-paused-retired', 'DH-1'), paused('run-paused', 'DH-2')],
    decision: (id) => (id === 'run-paused-retired' ? { decision: true, task: 'DH-1', items: ['which file'], answered: [] } : null),
  });
  await p.cycle();
  await p.cycle();
  assert.deepEqual(p.calls, []);
  assert.deepEqual(needs(p.lines), [`NEEDS COORDINATOR: run run-paused of DH-2 is paused; open it in hb ui, then run hb run --check run-paused --as ${ACTOR}`]);
});

// DH-2860
test('a run paused on a usage limit names the commands that resume it or give it up', async () => {
  const { dir } = project([]);
  const p = pump({
    dir,
    runs: [['run-build', 'hornbook-task'], ['run-groom', 'hornbook-groom']].map(([id, workflow]) => ({ ...ended(id, workflow, 'DH-2', 'paused'), ended: undefined })),
    decision: () => ({ decision: false, quotaPaused: true }),
  });
  await p.cycle();
  await p.cycle();
  const [build, groom, ...more] = needs(p.lines);
  assert.deepEqual(more, []);
  assert.match(build, /run run-build of DH-2 is paused on a provider usage limit; .*hb run --resume run-build --as <claimant>; or .*hb run --cancel run-build --as /);
  assert.match(groom, /run run-groom of DH-2 is paused on a provider usage limit; .*hb run --cancel run-groom --as /);
  assert.doesNotMatch(groom, /--resume/);
  assert.doesNotMatch(build + groom, /hb ui/);
});

test('a retired groom names a new groom', async () => {
  const { dir } = project([retirement('run-groom', { workflow: 'hornbook-groom' })]);
  const p = pump({ dir, runs: [ended('run-groom', 'hornbook-groom', 'DH-5', 'completed')], refining: ['DH-5'] });
  for (let c = 0; c < 4; c++) await p.cycle();
  assert.deepEqual(p.calls, []);
  const named = needs(p.lines);
  assert.equal(named.length, 1);
  assert.match(named[0], /retired/);
  assert.match(named[0], /hb run hornbook-groom --task DH-5 --as /);
  assert.doesNotMatch(named[0], /hb run --check/);
});
