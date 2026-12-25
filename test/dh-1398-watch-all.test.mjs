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
import { recentRuns } from '../src/brief.mjs';
import { statePath } from '../src/names.mjs';
import { readInFlight, readWaiting, watch, watchAll } from '../src/waiting.mjs';
import { fixtures, makeReady, refine, setup, snapshot, stageOf, task, tmp } from './backlog-helpers.mjs';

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
  refine(two, 'DH-2', 'claude:coord', { dependencies: '[DH-1]' });
  makeReady(two, 'DH-2');
  assert.equal(stageOf(two, 'DH-2'), 'READY');
  assert.equal(await last(two), 'RESULT: settled');
});

// DH-2964. DH-1 is DONE, DH-2 CLOSED and DH-3 open, on a real backlog.
const finishedProject = () => snapshot('watch-all finished tasks', () => {
  const p = fixtures.at('DONE');
  for (const title of ['Dropped', 'Open']) task(p.project, ['new', title], { as: 'claude:coord' });
  refine(p.project, 'DH-2', 'claude:coord');
  task(p.project, ['close', 'DH-2', '--kind', 'obsolete', '--reason', 'Nobody needs it.'], { as: 'human:robert' });
  refine(p.project, 'DH-3', 'claude:coord');
  assert.deepEqual(['DH-1', 'DH-2', 'DH-3'].map((id) => stageOf(p.project, id)), ['DONE', 'CLOSED', 'REFINING']);
  return p;
});
const ranFor = (id, message, extra = {}) => ({ id, workflow_name: 'hornbook-task', status: 'failed', user_message: message, completed_at: '2026-12-01T10:20:00.000Z', ...extra });
const DONE_RUN = ranFor('done-run', 'Backlog task DH-1'), CLOSED_RUN = ranFor('closed-run', 'Backlog task DH-2'), OPEN_RUN = ranFor('open-run', 'Backlog task DH-3');
const LEFT_OUT = '2 runs of DONE or CLOSED tasks are not listed (hb runs recent --limit 100 shows them)';
const pendingRun = (id, what) => `PENDING: run ${id} failed hornbook-task ${what}, waiting 10m: record: hb run --check ${id} --as claude:coord`;
const clientOf = (rows, wait) => ({ runs: () => rows, get: () => ({ metadata: { wait } }) });
// watchAll with its own two readers on the project, over a fixed run list.
const watchingProject = (project, client) => watching([], {
  read: (_, o) => readInFlight(project, { ...o, client }), waiting: (_, o) => readWaiting(project, { ...o, client }), pump: async () => false, maxMinutes: 0.1, everySeconds: 6,
});

test('unrecorded runs of a DONE and a CLOSED task are one count line and never hold back the last line; the run of the open task is named', async () => {
  const { project } = finishedProject();
  assert.deepEqual((await watchingProject(project, clientOf([DONE_RUN, CLOSED_RUN, OPEN_RUN]))).lines,
    [pendingRun('open-run', 'DH-3'), LEFT_OUT, 'hb watch --all: nothing in flight', 'RESULT: needs-coordinator open-run']);
  const old = clientOf([DONE_RUN, CLOSED_RUN]);
  assert.deepEqual((await watchingProject(project, old)).lines, [LEFT_OUT, 'hb watch --all: nothing in flight', 'RESULT: settled']);
  makeReady(project, 'DH-3');
  assert.deepEqual((await watchingProject(project, old)).lines, [LEFT_OUT, 'hb watch --all: nothing in flight', WAITS(1)]);
});

test('the command the count line names lists a run left out that lies beyond the newest 1000', async () => {
  const { project } = finishedProject();
  const newer = Array.from({ length: 1200 }, (_, i) => ({ id: `newer-${i}`, workflow_name: 'hornbook-selftest', status: 'completed', completed_at: '2026-12-01T10:25:00.000Z' }));
  const client = clientOf([DONE_RUN, ...newer]);
  const [line] = (await watchingProject(project, client)).lines;
  assert.match(line, /^1 run of DONE or CLOSED tasks is not listed \(hb runs recent --limit \d+ shows them\)$/);
  const limit = Number(line.match(/--limit (\d+)/)[1]);
  assert.ok(recentRuns(project, { limit, now: NOW, archon: client }).rows.some((r) => r.run === 'done-run'), line);
});

test('hb watch counts them once and does not wake for a new one', async () => {
  const { project } = finishedProject();
  const watched = async (later) => {
    const lines = [];
    let n = 0;
    await watch(project, { actor: 'claude:coord', maxMinutes: 2, say: (l) => lines.push(l), sleep: async () => {}, now: () => NOW,
      read: (_, o) => readWaiting(project, { ...o, client: clientOf(n++ ? later : [DONE_RUN, CLOSED_RUN]) }) });
    return lines;
  };
  assert.deepEqual(await watched([DONE_RUN, CLOSED_RUN, ranFor('done-again', 'Backlog task DH-1')]), [LEFT_OUT, 'hb watch: nothing new in 2 minutes']);
  assert.deepEqual(await watched([DONE_RUN, CLOSED_RUN, OPEN_RUN]),
    [LEFT_OUT, 'NEEDS COORDINATOR: run open-run failed hornbook-task DH-3, waiting 10m: record: hb run --check open-run --as claude:coord']);
});

test('a run without a task, a waiting decision and a refused landing of a DONE task are named as before', async () => {
  const { project } = finishedProject();
  const wait = { kind: 'attention', nodeId: 'implement-decision-wait', form: 'message', waitingSince: '2026-12-01T10:25:00.000Z' };
  const client = clientOf([ranFor('free-run', 'no task named'), ranFor('wait-run', 'Backlog task DH-1', { status: 'paused' })], wait);
  const { lines } = await watchingProject(project, client);
  assert.deepEqual(lines.slice(0, 2), ['PENDING: decision wait-run hornbook-task DH-1, waiting 5m: hb run --check wait-run --as claude:coord', pendingRun('free-run', '-')]);
  assert.equal(lines.at(-1), 'RESULT: needs-coordinator wait-run free-run');
  const journal = statePath(project, 'integration/x.json');
  fs.mkdirSync(path.dirname(journal), { recursive: true });
  fs.writeFileSync(journal, JSON.stringify({ v: 1, task: 'DH-1', phase: 'refused', refusal: { code: 'moved-origin', kind: 'final', at: NOW } }));
  assert.deepEqual(readWaiting(project, { client }).items.filter((i) => i.part === 'lane').map((i) => [i.kind, i.id, i.stage]), [['landing', 'DH-1', '[moved-origin] final']]);
});

test('a ledger that cannot be read is named and the watch is never settled, also when only the task list fails', async () => {
  const { project } = finishedProject();
  const script = statePath(project, 'bin/task.mjs');
  for (const answered of ['none', 'brief']) {
    fs.writeFileSync(script, `if (process.argv[2] === '${answered}') console.log(JSON.stringify({ runs: [], next: [] }));
      else { console.error('ledger gone'); process.exit(1); }`);
    assert.deepEqual((await watchingProject(project, clientOf([DONE_RUN, OPEN_RUN]))).lines,
      ['unavailable: ledger gone', 'hb watch --all: nothing in flight', 'RESULT: unreadable'], answered);
  }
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
