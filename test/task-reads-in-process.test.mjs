// DH-2829: hb answers its own reads of the backlog in its own process, from the project's installed script, with the
// answer the program gives; a write, a bounded read, an older script and a replaced one still start the program.
import assert from 'node:assert/strict';
import cp from 'node:child_process';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
import test from 'node:test';
import { taskScript } from '../src/archon.mjs';
import { laneCheck, lanePrep } from '../src/lane.mjs';
import * as reader from '../src/task-reads.mjs';
import { commitOnTaskBranch, fixtures, run, startedOnly, tmp } from './backlog-helpers.mjs';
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
});

test('a fresh read gives the memory of the backlog back before it returns', { skip: SHORT_WAY }, () => {
  const { project } = fixtures.tasks(1);
  const script = path.join(project, '.harness/bin/task.mjs');
  // Some 50 MB stand in for the backlog of a large project.
  fs.writeFileSync(script, `${fs.readFileSync(script, 'utf8').replace('export function dropModel() {', '$& ballast = null;')}\nlet ballast = Array.from({ length: 1e6 }, (_, i) => [i]);\n`);
  const heap = (opts) => { taskScript(project, ['status', 'DH-1', '--no-fetch', '--json'], opts); return process.memoryUsage().heapTotal / 1e6; };
  const held = heap(), left = heap({ env: { ...process.env, HB_FETCH_WINDOW: '0' } });
  assert.ok(held - left > 30, `${held} MB of heap with the backlog, ${left} MB after the fresh read`);
});

// Such a check blocks hb for its whole run, so no timer can let the backlog go meanwhile.
test('no backlog is held when the check of a lane or of an integration starts', { skip: SHORT_WAY }, async () => {
  const original = cp.spawnSync;
  let log, atCheck = [];
  cp.spawnSync = function spawnSync(cmd, args, opts) {
    if (String(args?.[0]).endsWith('heavy-check-run.mjs')) atCheck.push(log.taken().filter((l) => /^own /.test(l)).at(-1));
    return original.call(this, cmd, args, opts);
  };
  syncBuiltinESMExports();
  // This process logs every read of the backlog and every time it is let go, so its last line tells whether one is held.
  const watched = (project) => {
    const { script, taken } = logged(project);
    const file = fs.readFileSync(script, 'utf8'), line = file.match(/^export function dropModel\(\) \{ (fs\.appendFileSync\(.*?\);)/m)[1];
    const own = (text) => `if (process.pid === ${process.pid}) ${line.replace('let go', `own ${text}`)}`;
    fs.writeFileSync(script, file.replace('export function load(opts) {', `$& ${own('read')}`).replace('export function dropModel() {', `$& ${own('let go')}`));
    return { taken };
  };
  try {
    const l = lane();
    log = watched(l.project);
    assert.ok(lanePrep(l.project, ['DH-1', 'DH-2']).ok);
    assert.ok(laneCheck(l.project).ok);
    assert.deepEqual(atCheck.splice(0), ['own let go']);
    const i = integration();
    useArchon(i);
    log = watched(i.project);
    await integrate(i);
    assert.deepEqual(atCheck, ['own let go']);
  } finally {
    cp.spawnSync = original;
    syncBuiltinESMExports();
  }
});

test('a read after a write of another process sees it', () => {
  const { project } = fixtures.claimed();
  const list = () => taskScript(project, ['list', '--no-fetch', '--json']).tasks.map((t) => t.title);
  const status = () => taskScript(project, ['status', 'DH-1', '--no-fetch', '--json']);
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
