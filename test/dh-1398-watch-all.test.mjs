// DH-1410: hb watch --all waits on every in-flight run and the lane, prints one CHANGED: line per run state change and
// exits when no run is in flight, with a RESULT: line (DH-1587). The in-process cases feed watchAll() a fixture sequence of reads with a sleep that
// returns at once; one case reads a fake Archon client; one spawned case runs the command in a project.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readInFlight, readWaiting, watchAll } from '../src/waiting.mjs';
import { fixtures, refine, setup, snapshot, task, tmp } from './backlog-helpers.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const NOW = '2026-12-01T10:30:00.000Z';
const check = (id) => `hb run --check ${id} --as <you>`;
const A = (state) => ({ id: 'aaaa1111-run', workflow: 'hornbook-task', task: 'DH-1', state, next: check('aaaa1111-run') });
const B = (state) => ({ id: 'bbbb2222-run', workflow: 'hornbook-deliver', task: 'DH-2', state, next: check('bbbb2222-run') });
const lane = (stage) => ({ kind: 'lane', id: 'L1', stage, since: '2026-12-01T10:20:00.000Z', action: 'hb lane land --as <coordinator>' });
const landing = { kind: 'landing', id: 'DH-7', stage: '[moved-origin] refusal', since: '2026-12-01T10:25:00.000Z', action: 'journal x.json' };

// Runs watchAll over the reads in order (the last one repeats) and returns its exit code, its lines and how many reads it made.
async function watching(reads, opts = {}) {
  const lines = [];
  let n = 0;
  const read = () => reads[Math.min(n++, reads.length - 1)];
  const code = await watchAll('/nowhere', { actor: 'claude:coord', maxMinutes: 5, everySeconds: 60, read, waiting: () => ({ items: [], unavailable: {} }), say: (l) => lines.push(l), sleep: async () => {}, now: () => NOW, ...opts });
  return { code, lines, reads: n };
}

test('two runs: one CHANGED: line per change in the order of the reads, and 0 after the read where neither is in flight', async () => {
  const { code, lines, reads } = await watching([
    { runs: [A('running'), B('running')] },
    { runs: [A('completed'), B('running')] },
    { runs: [A('completed'), B('paused at a decision')] },
    { runs: [A('completed'), B('completed')] },
    { runs: [A('running'), B('running')] },
  ]);
  assert.equal(code, 0);
  assert.equal(reads, 4);
  assert.deepEqual(lines, [
    'CHANGED: run aaaa1111-run hornbook-task DH-1: running -> completed: hb run --check aaaa1111-run --as claude:coord',
    'CHANGED: run bbbb2222-run hornbook-deliver DH-2: running -> paused at a decision: hb run --check bbbb2222-run --as claude:coord',
    'CHANGED: run bbbb2222-run hornbook-deliver DH-2: paused at a decision -> completed: hb run --check bbbb2222-run --as claude:coord',
    'hb watch --all: nothing in flight',
    'RESULT: settled',
  ]);
});

test('a run first seen after the baseline is new, and a baseline with nothing in flight ends at once', async () => {
  const started = await watching([{ runs: [A('running')] }, { runs: [A('running'), B('pending')] }, { runs: [A('completed'), B('failed')] }]);
  assert.deepEqual(started.lines, [
    'CHANGED: run bbbb2222-run hornbook-deliver DH-2: new -> pending: hb run --check bbbb2222-run --as claude:coord',
    'CHANGED: run aaaa1111-run hornbook-task DH-1: running -> completed: hb run --check aaaa1111-run --as claude:coord',
    'CHANGED: run bbbb2222-run hornbook-deliver DH-2: pending -> failed: hb run --check bbbb2222-run --as claude:coord',
    'hb watch --all: nothing in flight',
    'RESULT: settled',
  ]);
  const idle = await watching([{ runs: [A('completed')] }]);
  assert.deepEqual([idle.code, idle.reads, idle.lines], [0, 1, ['hb watch --all: nothing in flight', 'RESULT: settled']]);
});

test('lane and max: lane lines never end the watch, and a run in flight at --max ends it with still in flight', async () => {
  const { code, lines, reads } = await watching([
    { runs: [A('running')], lane: [lane('checks failed')] },
    { runs: [A('running')], lane: [lane('checks passed')] },
    { runs: [A('running')], lane: [lane('checks passed'), landing] },
  ], { maxMinutes: 0.5, everySeconds: 6 });
  assert.equal(code, 0);
  assert.equal(reads, 6);
  assert.deepEqual(lines, [
    'NEEDS COORDINATOR: lane L1 checks passed, waiting 10m: hb lane land --as <coordinator>',
    'NEEDS COORDINATOR: landing DH-7 [moved-origin] refusal, waiting 5m: journal x.json',
    'hb watch --all: still in flight after 0.5 minutes',
    'RESULT: active aaaa1111-run',
  ]);
  // The lane alone never keeps it open.
  const laneOnly = await watching([{ runs: [], lane: [lane('checks failed')] }]);
  assert.deepEqual([laneOnly.reads, laneOnly.lines], [1, ['hb watch --all: nothing in flight', 'RESULT: settled']]);
});

test('an unreadable run list is said once and never counts as ended; its runs keep their last known state', async () => {
  const down = { runs: [], unavailable: { runs: 'Archon runs: down' } };
  const { code, lines } = await watching([{ runs: [A('running')] }, down, down, { runs: [A('completed')] }]);
  assert.equal(code, 0);
  assert.deepEqual(lines, [
    'unavailable: Archon runs: down',
    'CHANGED: run aaaa1111-run hornbook-task DH-1: running -> completed: hb run --check aaaa1111-run --as claude:coord',
    'hb watch --all: nothing in flight',
    'RESULT: settled',
  ]);
  const never = await watching([down], { maxMinutes: 0.2, everySeconds: 6 });
  assert.deepEqual(never.lines, ['unavailable: Archon runs: down', 'hb watch --all: run list unavailable after 0.2 minutes', 'RESULT: unreadable']);
});

test('readInFlight gives each run its Archon status, a decision wait as paused at a decision, and its next command', () => {
  const wait = { kind: 'attention', nodeId: 'implement-decision-wait', form: 'message', waitingSince: NOW };
  const rows = [
    { id: 'run-1', workflow_name: 'hornbook-task', status: 'paused', user_message: 'Backlog task DH-1 (version x)' },
    { id: 'run-2', workflow_name: 'hornbook-groom', status: 'paused', user_message: 'DH-2' },
    { id: 'run-3', workflow_name: 'hornbook-task', status: 'running', user_message: 'Backlog task DH-3' },
    { id: 'run-4', workflow_name: 'hornbook-task', status: 'cancelled', user_message: 'Backlog task DH-4' },
  ];
  const client = { runs: () => rows, get: (id) => (id === 'run-1' ? { metadata: { wait } } : {}) };
  const { runs } = readInFlight('/nowhere', { now: NOW, client });
  assert.deepEqual(runs, [
    { id: 'run-1', workflow: 'hornbook-task', task: 'DH-1', state: 'paused at a decision', next: 'hb run --check run-1 --as <you>' },
    { id: 'run-2', workflow: 'hornbook-groom', task: 'DH-2', state: 'paused', next: 'hb brief --as <you>' },
    { id: 'run-3', workflow: 'hornbook-task', task: 'DH-3', state: 'running', next: 'hb watch --all --as <you>' },
    { id: 'run-4', workflow: 'hornbook-task', task: 'DH-4', state: 'cancelled', next: 'hb run --check run-4 --as <you>' },
  ]);
});

const WAITS = (n) => `RESULT: waiting ${n} approved task${n === 1 ? '' : 's'}, and nothing builds ${n === 1 ? 'it' : 'them'}; next: hb task next --parallel ${n}`;

test('approved tasks that could start while nothing builds them: the last line says how many and names the next command, never settled', async () => {
  const waiting = (ready) => () => ({ items: [], unavailable: {}, ready });
  const ended = [{ runs: [A('completed')] }];
  const stopped = { pump: async () => false };
  assert.equal((await watching(ended, { ...stopped, waiting: waiting(['DH-1']) })).lines.at(-1), WAITS(1));
  // The last read counts, not the first one.
  let reads = 0;
  const later = await watching([{ runs: [A('running')] }, ...ended], { ...stopped, waiting: () => waiting(reads++ ? ['DH-1', 'DH-2'] : [])() });
  assert.deepEqual(later.lines.slice(-2), ['hb watch --all: nothing in flight', WAITS(2)]);
  // A running pump builds them itself, and it is asked for only when a task waits.
  assert.equal((await watching(ended, { pump: async () => true, waiting: waiting(['DH-1']) })).lines.at(-1), 'RESULT: settled');
  assert.equal((await watching(ended, { pump: async () => assert.fail('not asked'), waiting: waiting([]) })).lines.at(-1), 'RESULT: settled');
  // A pump that cannot be asked is named and hides no waiting task.
  const unknown = await watching(ended, { pump: async () => { throw new Error('no answer'); }, waiting: waiting(['DH-1']) });
  assert.deepEqual(unknown.lines.slice(-2), ['unavailable: pump: no answer', WAITS(1)]);
  // What needs the coordinator, and a run in flight, still come first.
  const decide = () => ({ items: [{ part: 'runs', kind: 'run', id: 'x', run: 'x-run', stage: 'completed', action: 'record' }], unavailable: {}, ready: ['DH-1'] });
  assert.equal((await watching(ended, { ...stopped, waiting: decide })).lines.at(-1), 'RESULT: needs-coordinator x-run');
  assert.equal((await watching([{ runs: [A('running')] }], { ...stopped, maxMinutes: 0.1, everySeconds: 6, waiting: waiting(['DH-1']) })).lines.at(-1), 'RESULT: active aaaa1111-run');
});

test('on a real backlog only a task that nothing holds back counts: not one held by a pause, a claim or a dependency', async () => {
  const idle = { runs: () => [] };
  // The pump is read for real here: none runs in these projects.
  const last = async (project) => (await watching([{ runs: [] }], { read: () => ({ runs: [] }), waiting: () => readWaiting(project, { client: idle }) })).lines.at(-1);
  const { project } = fixtures.ready();
  assert.equal(await last(project), WAITS(1));
  task(project, ['pause', 'DH-1', '--reason', 'away'], { as: 'claude:coord' });
  assert.equal(await last(project), 'RESULT: settled');
  assert.equal(await last(fixtures.claimed().project), 'RESULT: settled');
  assert.equal(await last(fixtures.tasks(0).project), 'RESULT: settled');
  // DH-2 is approved and waits for DH-1, which is not built.
  const two = fixtures.tasks(2).project;
  const { version } = refine(two, 'DH-2', 'claude:coord', { dependencies: '[DH-1]' });
  task(two, ['ready', 'DH-2', '--channel', 'chat: ready', '--expect-version', version ?? task(two, ['show', 'DH-2', '--json']).version], { as: 'human:robert' });
  assert.equal(task(two, ['show', 'DH-2', '--json']).stage, 'READY');
  assert.equal(await last(two), 'RESULT: settled');
});

test('the shipped coordinator skill says, where it speaks of watching builds, that an alarm also ends on silence', () => {
  const skill = fs.readFileSync(path.join(ROOT, 'components/delivery/skills/hb-coordinator/SKILL.md'), 'utf8');
  const duty = skill.split('\n').find((line) => line.startsWith('- **Keep watching every build until it settles.**'));
  assert.match(duty, /alarm of your own also ends on silence/);
});

// Every file under dir, with its bytes' hash, .git included.
function tree(dir, out = {}) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) tree(p, out);
    else out[p] = e.isSymbolicLink() ? fs.readlinkSync(p) : createHash('sha256').update(fs.readFileSync(p)).digest('hex');
  }
  return out;
}

test('project: hb watch --all in a project with no runs exits 0 and leaves the project folder byte-identical', () => {
  const { project } = snapshot('watch-all project', () => setup(1));
  const before = tree(project);
  const res = spawnSync(process.execPath, [path.join(ROOT, 'bin/hb.mjs'), 'watch', '--all', '--as', 'claude:test', '--max', '0.02', '--every', '0.01'], {
    cwd: project, encoding: 'utf8', env: { ...process.env, HOME: tmp(), ARCHON_HOME: tmp(), HB_ACTOR: '' }, windowsHide: true,
  });
  assert.equal(res.status, 0, res.stderr);
  assert.doesNotMatch(res.stdout, /nothing new/);
  // This project has no active release, so its run list cannot be read: the watch says so and never claims an end.
  assert.match(res.stdout, /^unavailable: Archon runs: no active harness in this project$/m);
  assert.match(res.stdout, /^hb watch --all: run list unavailable after 0\.02 minutes\nRESULT: unreadable\n$/m);
  assert.deepEqual(tree(project), before);
  assert.equal(fs.existsSync(path.join(project, '.git/hb/brief.json')), false);
});
