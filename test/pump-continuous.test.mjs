// DH-1605: hb pump --continuous runs the pump with no cycle limit, and the status file says truthfully why a pump ended.
// The pump runs with fake io, lock, drift and sleep; the continuous module is imported per test, so the finite-mode
// check runs on its own.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { limitedPump } from '../src/pump-handoff.mjs';
import { printedArg } from '../src/project.mjs';
import { observePump } from '../src/pump-status.mjs';
import { git } from '../src/util.mjs';
import { TEST_TMP } from './temp-root.mjs';

const ACTOR = 'claude:coordinator';
const continuous = async () => (await import('../src/pump-continuous.mjs')).continuousPump;

let n = 0;
function repo() {
  const dir = path.join(TEST_TMP, `continuous-${++n}`);
  fs.mkdirSync(path.dirname(dir), { recursive: true });
  assert.ok(git(TEST_TMP, 'init', '-q', dir).ok);
  return dir;
}
const read = (dir) => JSON.parse(fs.readFileSync(path.join(dir, '.hornbook', 'monitor', 'pump-status.json'), 'utf8'));

// A project whose cycles find nothing to start.
const fakeIo = ({ max = 1 } = {}) => ({
  max: () => max,
  runs: () => [],
  recorded: () => new Map(),
  brief: () => ({ claims: [], next: [], delegations: [], settings: { pumpConfirm: { value: true, source: 'default' } }, decisions: [] }),
  refining: () => [],
  propose: () => ({ ids: [], free: 0 }),
  launches: () => ({ tasks: [], unnamed: [] }),
  roles: () => ({ coordinator: ACTOR, po: ACTOR, version: 'a'.repeat(64), material: 0 }),
  verifying: () => [],
  claim() { throw new Error('nothing is claimed here'); },
  start: () => ({ noWork: 'nothing' }),
  holds: () => [],
  lane: async (sub) => { if (sub === 'status') return { lane: null, steps: [] }; throw new Error(`unexpected lane ${sub}`); },
});
const options = (over = {}) => ({ builds: 1, grooms: 0, env: {}, say: () => {}, sleep: async () => {}, drift: () => ({ release: 'hornbook-0.0.1', fingerprint: 'x' }), lock: async () => async () => {}, ...over });
// A sleep that throws after cycle `at`, calling `each` with the cycle that just ran.
const failingSleep = (at, each = () => {}) => { let c = 0; return async () => { c += 1; each(c); if (c === at) throw new Error(`sleep failed after cycle ${c}`); }; };

test('hb pump refuses --continuous with --cycles or --once', () => {
  const cli = path.resolve(import.meta.dirname, '../bin/hb.mjs');
  const hb = (...args) => spawnSync(process.execPath, [cli, ...args], { cwd: TEST_TMP, encoding: 'utf8', windowsHide: true });
  for (const [flag, ...rest] of [['--cycles', '5'], ['--once']]) {
    const r = hb('pump', '--as', 'claude:x', '--continuous', flag, ...rest);
    assert.equal(r.status, 1);
    assert.match(r.stderr, new RegExp(`--continuous cannot go with ${flag}`));
  }
  assert.match(hb('pump', '--help').stdout, /\[--land \[--lane N\]\] \[--continuous\]/);
});

// A hand-over starts either kind with what it must find; only a continuous pump carries an agent session (DH-3195).
test('hb pump with a cycle limit takes the release and hb to find, and no carried session', () => {
  const cli = path.resolve(import.meta.dirname, '../bin/hb.mjs');
  const hb = (...args) => spawnSync(process.execPath, [cli, 'pump', '--as', 'claude:x', '--cycles', '2', ...args], { cwd: TEST_TMP, encoding: 'utf8', windowsHide: true }).stderr;
  assert.doesNotMatch(hb('--expect-release', 'r', '--expect-hb', 'x'), /unknown option/);
  assert.match(hb('--carry-session', 'pseudo'), /unknown option '--carry-session'/);
});

test('a continuous pump runs 400 cycles with no signal listener, records no limit, and an error end starts no successor', async () => {
  const continuousPump = await continuous();
  const dir = repo();
  const signals = () => process.listenerCount('SIGINT') + process.listenerCount('SIGTERM');
  const before = signals();
  let during, mid;
  const started = [];
  const sleep = failingSleep(401, (c) => { if (c === 400) { during = signals(); mid = read(dir); } });
  await assert.rejects(continuousPump(dir, ACTOR, options({ io: fakeIo(), sleep, start: (...a) => { started.push(a); } })), /sleep failed after cycle 401/);
  assert.equal(during, before);
  assert.equal(signals(), before);
  assert.equal(mid.cycle, 400);
  assert.equal(mid.continuous, true);
  assert.equal(mid.limit, null);
  const s = read(dir);
  assert.equal(s.cycle, 401);
  assert.equal(s.continuous, true);
  assert.equal(s.limit, null);
  assert.equal(s.phase, 'ended');
  assert.equal(s.endedReason, 'error');
  assert.deepEqual(started, []);
});

test('on a release drift a continuous pump re-executes as a continuous pump, and no line names Infinity', async () => {
  const continuousPump = await continuous();
  const dir = repo();
  let drifts = 0;
  const drift = () => ({ release: drifts++ < 2 ? 'hornbook-0.0.1' : 'hornbook-0.0.2', fingerprint: 'x' });
  const lines = [], started = [];
  const start = (cmd, argv, opts) => {
    started.push({ cmd, argv, opts });
    const child = new EventEmitter();
    child.pid = 4100;
    child.exitCode = null;
    child.unref = () => {};
    setImmediate(() => child.emit('spawn'));
    return child;
  };
  // DH-1606: a successor that is safe at once (readers of a current release), so the hand-over does not wait; DH-1607:
  // it also takes over at once, so the takeover check does not wait either.
  const handoff = {
    readActive: () => ({ release: 'hornbook-0.0.2' }), pending: () => null, own: () => false, me: () => ({ fingerprint: 'x' }),
    probe: async () => ({ pid: 4100 }), readStatus: () => ({ pid: 4100, release: 'hornbook-0.0.2' }),
  };
  const expect = ['--expect-release', 'hornbook-0.0.2', '--expect-hb', 'x'];
  await continuousPump(dir, ACTOR, options({ io: fakeIo({ max: 2 }), builds: undefined, grooms: 1, profile: 'p', land: true, drift, start, handoff, say: (l) => lines.push(l) }));
  assert.equal(started.length, 1);
  assert.equal(started[0].cmd, process.execPath);
  assert.deepEqual(started[0].argv.slice(1), ['pump', '--as', ACTOR, '--builds', '2', '--grooms', '1', '--continuous', '--profile', 'p', '--land', '--project', dir, ...expect]);
  assert.ok(lines.some((l) => l.startsWith('pump started with no cycle limit')), lines.join('\n'));
  assert.ok(lines.some((l) => l.endsWith('the pump re-executes on the current hb as a continuous pump')), lines.join('\n'));
  assert.ok(lines.every((l) => !l.includes('Infinity')), lines.join('\n'));
  assert.equal(read(dir).endedReason, 'handoff');
  assert.ok(lines.includes('handed over to pump 4100'), lines.join('\n'));

  // Without --profile or --land the successor gets neither.
  drifts = 0;
  started.length = 0;
  await continuousPump(dir, ACTOR, options({ io: fakeIo(), drift, start, handoff }));
  assert.deepEqual(started[0].argv.slice(1), ['pump', '--as', ACTOR, '--builds', '1', '--grooms', '0', '--continuous', '--project', dir, ...expect]);
});

test('a finite pump whose sleep throws reads error; one that ends after its default 360 cycles reads limit', async () => {
  const dir = repo();
  await assert.rejects(observePump(dir, ACTOR, options({ io: fakeIo(), cycles: 5, sleep: failingSleep(3) })), /sleep failed after cycle 3/);
  assert.equal(read(dir).cycle, 3);
  assert.equal(read(dir).endedReason, 'error');

  await observePump(dir, ACTOR, options({ io: fakeIo() }));
  const s = read(dir);
  assert.equal(s.cycle, 360);
  assert.equal(s.limit, null);
  assert.equal(s.endedReason, 'limit');
  assert.equal(s.continuous, undefined);
});

// DH-3195: both kinds start their successor the same way. `run` hands over on the second cycle of 5 to a successor that
// takes over at once, or fails at once; it answers the one start and the command a person would type after a failure.
async function handedOver(pump, over = {}) {
  const dir = repo();
  const lines = [];
  let drifts = 0, started, holder;
  const run = () => pump(dir, ACTOR, options({
    io: fakeIo(), ...(pump === limitedPump && { cycles: 5 }), say: (l) => lines.push(l),
    sleep: () => new Promise((r) => setImmediate(r)), // a landing that finds nothing ends before the next cycle
    drift: () => ({ release: drifts++ ? 'r2' : 'r1', fingerprint: 'x' }),
    start(cmd, argv, opts) {
      started = { argv: argv.slice(1), opts };
      const child = Object.assign(new EventEmitter(), { pid: 4100, exitCode: holder ? null : 3, unref() {} });
      setImmediate(() => child.emit('spawn'));
      return child;
    },
    handoff: { readActive: () => ({ release: 'r2' }), pending: () => null, own: () => false, me: () => ({ fingerprint: 'x' }), sleep: async () => {}, probe: async () => holder, readStatus: () => null },
    ...over,
  }));
  holder = { pid: 4100 };
  await run();
  const handed = started;
  assert.ok(lines.includes('handed over to pump 4100'), lines.join('\n'));
  drifts = 0;
  holder = null;
  await run();
  const command = lines.find((l) => l.startsWith('NEEDS COORDINATOR:'))?.split('if a pump runs by then: ')[1];
  return { dir, ...handed, command };
}

for (const [name, over, limits] of [
  ['builds, grooms, lane, profile and land', { builds: 2, grooms: 1, profile: 'work', land: true, lane: 7 }, (left) => ['--builds', '2', '--grooms', '1', ...left, '--profile', 'work', '--land', '--lane', '7']],
  ['total', { total: 4 }, (left) => ['--builds', '1', '--grooms', '0', ...left, '--total', '4']],
  ['economy', { economy: { total: 4, roles: { build: 2 } } }, (left) => ['--economy', ...left]],
]) {
  test(`a limited pump's successor and the printed command take over its ${name}`, async () => {
    const { dir, argv, command } = await handedOver(limitedPump, over);
    const own = ['pump', '--as', ACTOR, ...limits(['--cycles', '4']), '--project', dir];
    assert.deepEqual(argv, [...own, '--expect-release', 'r2', '--expect-hb', 'x']);
    assert.equal(command, `hb ${[...own, '--detach'].map((a) => printedArg(a)).join(' ')}`);
  });
}

test('on Windows alone a successor is detached, so it does not end with the pump that started it', async () => {
  for (const pump of [limitedPump, await continuous()]) {
    for (const [platform, detached] of [['win32', true], ['linux', undefined]]) {
      const { opts } = await handedOver(pump, { platform });
      assert.equal(opts.detached, detached, `${pump.name} on ${platform}`);
      assert.equal(opts.stdio, 'inherit');
    }
  }
});
