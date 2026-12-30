// DH-2829: hb answers its own reads of the backlog in its own process, from the project's installed script, with the
// answer the program gives; a write, a bounded read, an older script and a replaced one still start the program.
import assert from 'node:assert/strict';
import cp from 'node:child_process';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import { acquireHeavyCheckSync } from '../components/backlog/lib/heavy-checks.mjs';
import { taskScript } from '../src/task-branch.mjs';
import { keptHostSetup, runHostCheck } from '../src/integrate.mjs';
import { laneCheck, lanePrep } from '../src/lane.mjs';
import * as reader from '../src/task-reads.mjs';
import { commitOnTaskBranch, fixtures, git, run, startedOnly, tmp } from './backlog-helpers.mjs';
import { fixture as integration, integrate, useArchon } from './integrate-helpers.mjs';
import { fixture as lane } from './lane-fixture.mjs';

process.env.HB_ACTOR = '';
const NOW = ['--now', '2026-11-05T12:00:00.000Z', '--no-fetch'];
const SHORT_WAY = reader.loadsAtOnce?.() === false && 'this runtime cannot load a module at once without a warning, so hb starts the program';

// The project's installed script, which now logs the process of every load and every time its backlog is let go.
function logged(project) {
  const script = path.join(project, '.harness/bin/task.mjs'), log = path.join(tmp(), 'loads');
  const line = (text) => `fs.appendFileSync(${JSON.stringify(log)}, ${text} + '\\n');`;
  fs.writeFileSync(script, `${fs.readFileSync(script, 'utf8').replace('export function dropModel() {', `$& ${line("'let go'")}`)}\n${line('process.pid')}\n`);
  return { script, taken: () => { const lines = fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n') : []; fs.rmSync(log, { force: true }); return lines; } };
}
// The same script, which also logs what this process does with the backlog: each read, each time it is built and each time it
// is let go, so the last line tells whether one is held.
function watched(project) {
  const { script, taken } = logged(project);
  const file = fs.readFileSync(script, 'utf8'), line = file.match(/^export function dropModel\(\) \{ (fs\.appendFileSync\(.*?\);)/m)[1];
  const heads = { read: 'export function load(opts) {', built: 'function built(commit, keep = keepsModel()) {', 'let go': 'export function dropModel() {' };
  fs.writeFileSync(script, Object.entries(heads).reduce((text, [what, head]) => {
    assert.ok(text.includes(head), head);
    return text.replace(head, `$& if (process.pid === ${process.pid}) ${line.replace('let go', `own ${what}`)}`);
  }, file));
  return () => taken().filter((l) => l.startsWith('own '));
}
const FRESH = { env: { ...process.env, HB_FETCH_WINDOW: '0' } };
const OWN = [String(process.pid)];
const program = (project, args) => { const { status, stdout, stderr } = run(project, args, { cli: true }); return { status, stdout, stderr }; };
const refusal = (fn) => { try { fn(); } catch (e) { return e.message; } return assert.fail('the read was not refused'); };

test('reads are answered in this process, once loaded, with the answer of the program', { skip: SHORT_WAY }, () => {
  const { project } = fixtures.at('REVIEW');
  const { taken } = logged(project);
  const reads = [['show', 'DH-1'], ['status', 'DH-1'], ['list'], ['history', '--task', 'DH-1']].flatMap((r) => [[...r, ...NOW], [...r, ...NOW, '--json']]);
  const unknown = ['show', 'DH-99', ...NOW];
  const answers = reads.map((args) => program(project, args)), refused = program(project, unknown);
  assert.ok(answers.every((a) => a.status === 0 && a.stdout));
  assert.equal(refused.status, 1);
  taken();
  const timers = () => process.getActiveResourcesInfo().filter((r) => r === 'Timeout').length, before = timers();
  // The second round names its environment, as the landing does.
  for (const opts of [{}, { env: { ...process.env, HB_FETCH_WINDOW: '0' } }]) {
    reads.forEach((args, i) => assert.deepEqual(taskScript(project, args, opts), args.includes('--json') ? JSON.parse(answers[i].stdout) : answers[i].stdout, args.join(' ')));
    assert.equal(refusal(() => taskScript(project, unknown, opts)), `task show: ${refused.stderr.trim()}`);
  }
  assert.deepEqual(reader.taskReads(project, [...reads, unknown]), [...answers, refused]);
  // A batch the script refuses is answered read by read.
  assert.deepEqual(reader.taskReads(project, [reads[0], ['next-step', '--bogus']]), [answers[0], program(project, ['next-step', '--bogus'])]);
  assert.deepEqual(taken().filter((l) => l !== OWN[0] && l !== 'let go').length, 1, 'only the comparison with next-step started the program');
  assert.equal(timers(), before, 'the timer that lets the backlog go does not keep a command alive');
});

test('the reads of a landing build the backlog once while the ledger stays the same', { skip: SHORT_WAY }, () => {
  const { project } = lane();
  const at = ['--now', '2026-11-05T12:00:00.000Z', '--json'], base = git(project, 'rev-parse', 'origin/main');
  const range = (id) => ({ id, base, head: git(project, 'rev-parse', `origin/hb/task/${id}`) });
  const reads = ['DH-1', 'DH-2'].flatMap((id) => [['show', id, ...at], ['integration-check', id, '--base', base, '--head', range(id).head, ...at],
    ['history', '--task', id, ...at], ['status', id, ...at]]);
  reads.push(['integration-check', '--batch', JSON.stringify(['DH-1', 'DH-2'].map(range)), '--json']);
  const answers = reads.map((args) => JSON.parse(program(project, args).stdout));
  const taken = watched(project);
  assert.deepEqual(reads.map((args) => taskScript(project, args, FRESH)), answers);
  const lines = taken();
  assert.equal(lines.filter((l) => l === 'own read').length, reads.length, 'every read was answered in this process');
  assert.equal(lines.filter((l) => l === 'own built').length, 1, 'the backlog was built once');
});

test('the backlog is let go five seconds after the last read', { skip: SHORT_WAY }, (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { project } = fixtures.tasks(1);
  const { taken } = logged(project);
  const status = () => taskScript(project, ['status', 'DH-1', '--no-fetch', '--json']).stage;
  status();
  t.mock.timers.tick(4000);
  status();
  t.mock.timers.tick(4000);
  assert.deepEqual(taken(), OWN);
  t.mock.timers.tick(1000);
  assert.deepEqual(taken(), ['let go']);
  assert.equal(status(), 'REFINING');
  // Node's stand-in for clearTimeout cannot clear the timer of an earlier test, so none is left.
  t.mock.timers.tick(5000);
});

test('a large backlog gives its memory back when it is let go, and a small one forces no collection', { skip: SHORT_WAY }, (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { project } = fixtures.tasks(1);
  const script = path.join(project, '.harness/bin/task.mjs');
  // Some 100 MB stand in for the backlog of a large project.
  fs.writeFileSync(script, `${fs.readFileSync(script, 'utf8').replace('export function dropModel() {', '$& ballast = null;')}\nlet ballast = Array.from({ length: 2e6 }, (_, i) => [i]);\n`);
  const collections = t.mock.method(vm, 'runInNewContext').mock;
  const heap = () => process.memoryUsage().heapTotal / 1e6;
  const read = () => taskScript(project, ['status', 'DH-1', '--no-fetch', '--json'], FRESH);
  read();
  const held = heap();
  t.mock.timers.tick(5000);
  const left = heap();
  assert.ok(held - left > 30, `${held} MB of heap with the backlog, ${left} MB after it was let go`);
  assert.equal(collections.callCount(), 1);
  // The heap of this test process says nothing about a small backlog, so its size is given.
  t.mock.method(process, 'memoryUsage', () => ({ heapUsed: 40 * 2 ** 20 }));
  read();
  t.mock.timers.tick(5000);
  assert.equal(collections.callCount(), 1, 'nothing is collected for 40 MB');
});

// Such a check blocks hb for its whole run, so no timer can let the backlog go meanwhile.
test('no backlog is held when a lane check, an integration check or a check setup starts, nor while a lane waits for its slot', { skip: SHORT_WAY }, async (t) => {
  const original = cp.spawnSync;
  let taken;
  const atStart = [], last = () => taken().at(-1);
  cp.spawnSync = function spawnSync(cmd, args, opts) {
    if (/(?:heavy-check-run|setup-supervisor)\.mjs$/.test(args?.[0])) atStart.push(last());
    return original.call(this, cmd, args, opts);
  };
  syncBuiltinESMExports();
  t.after(() => { cp.spawnSync = original; syncBuiltinESMExports(); });

  const { project } = fixtures.tasks(1);
  taken = watched(project);
  const read = () => taskScript(project, ['status', 'DH-1', '--no-fetch', '--json']);
  read();
  assert.equal(runHostCheck('exit 0', { cwd: project, project, run: 'check' }).exitCode, 0);
  read();
  assert.equal(keptHostSetup(project, 'setup', { command: [process.execPath, '--version'], cwd: project, candidate: 'none', execution: { limitSeconds: 60 } }).exitCode, 0);
  assert.deepEqual(atStart.splice(0), ['own let go', 'own let go']);

  const l = lane();
  taken = watched(l.project);
  assert.ok(lanePrep(l.project, ['DH-1', 'DH-2']).ok);
  // The one slot is taken when the lane check asks for it, and is given back once the lane check waits.
  const machine = { HB_HOME: tmp(), HB_HEAVY_CHECKS: '1' }, before = Object.keys(machine).map((k) => [k, process.env[k]]);
  Object.assign(process.env, machine);
  const busy = acquireHeavyCheckSync({ project, run: 'busy', log: () => {} }), waiting = [];
  const wait = t.mock.method(Atomics, 'wait');
  wait.mock.mockImplementationOnce(() => { waiting.push(last()); busy.releaseSync(); return 'timed-out'; });
  try { assert.ok(laneCheck(l.project).ok); } finally {
    busy.releaseSync();
    wait.mock.restore();
    for (const [k, v] of before) if (v === undefined) delete process.env[k]; else process.env[k] = v;
  }
  assert.deepEqual(waiting, ['own let go']);
  assert.equal(atStart.splice(0).length, 1);

  const i = integration();
  useArchon(i);
  taken = watched(i.project);
  await integrate(i);
  assert.deepEqual(atStart, ['own let go']);
});

test('a read after a write of another process sees it', () => {
  const { project } = fixtures.claimed();
  // Each read is asked for twice, the second time as a fresh read, the way the landing asks.
  const read = (args) => { const answer = taskScript(project, [...args, '--now', NOW[1], '--no-fetch', '--json']); assert.deepEqual(taskScript(project, [...args, '--now', NOW[1], '--json'], FRESH), answer); return answer; };
  const list = () => read(['list']).tasks.map((t) => t.title);
  const status = () => read(['status', 'DH-1']);
  assert.deepEqual(list(), ['Task 1']);
  const before = status().inputs.taskBranch;
  // The task branch moves and the ledger does not, then the ledger moves too.
  const head = commitOnTaskBranch(project, 'DH-1');
  assert.notEqual(head, before);
  assert.equal(status().inputs.taskBranch, head);
  assert.equal(run(project, ['new', 'Written elsewhere'], { cli: true, as: 'claude:coord' }).status, 0);
  assert.deepEqual(list(), ['Task 1', 'Written elsewhere']);
});

test('after an activation replaced the script, the new script answers', () => {
  const { project } = fixtures.tasks(1);
  const refused = () => refusal(() => taskScript(project, ['status', 'DH-1', '--bogus']));
  assert.match(refused(), /status has no option --bogus/);
  // Only a file beside the script changes: the script's own file says nothing about it.
  const lib = path.join(project, '.harness/bin/lib/task-args.mjs');
  fs.writeFileSync(lib, fs.readFileSync(lib, 'utf8').replace('has no option', 'of the new release has no option'));
  assert.match(refused(), /status of the new release has no option --bogus/);
});

test('writes and reads with a time limit stay their own program', () => {
  const { project } = fixtures.tasks(1);
  const { taken } = logged(project);
  taskScript(project, ['lesson', 'learnt', '--task', 'DH-1', '--as', 'claude:coord']);
  assert.equal(taskScript(project, ['status', 'DH-1', '--no-fetch', '--json'], { timeout: 60000 }).id, 'DH-1');
  const pids = taken();
  assert.equal(pids.length, 2);
  assert.ok(!pids.includes(OWN[0]));
});

test('an older release\'s script is run, never loaded', () => {
  const { project } = fixtures.tasks(1);
  const { taken } = logged(project);
  startedOnly(project);
  assert.equal(taskScript(project, ['status', 'DH-1', '--no-fetch', '--json']).id, 'DH-1');
  assert.equal(reader.taskReads(project, [['status', 'DH-1', '--no-fetch', '--json']])[0].status, 0);
  const pids = taken();
  assert.equal(pids.length, 2);
  assert.ok(!pids.includes(OWN[0]));
});

test('Node 22.12 and 23.4 and Bun, which warn or load otherwise, keep the program', () => {
  const at = (node, more) => reader.loadsAtOnce({ node, ...more }, { require_module: true });
  assert.deepEqual(['22.0.0', '22.12.0', '23.0.0', '23.4.0'].map((v) => at(v)), [false, false, false, false]);
  assert.deepEqual(['22.13.0', '23.5.0', '24.0.0', '26.1.0'].map((v) => at(v)), [true, true, true, true]);
  assert.equal(at('24.0.0', { bun: '1.3.0' }), false);
  assert.equal(reader.loadsAtOnce({ node: '24.0.0' }, {}), false, 'a Node told not to load modules this way');
});
