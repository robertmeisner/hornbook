// DH-1607, DH-2204: after its one spawn, a continuous pump waits up to 2 minutes on an injected clock for proof that its
// own successor took over (the child has not exited, no other pid answers the lock, and either the lock answers with the
// child's pid or the status names the child's pid, whatever its release or phase), prints one line for the result and
// never writes the status file. The pump runs with fake io, lock, drift, clock, sleep, spawn and lock probe; the status
// file is the real one, written by the fixture as a successor (or the predecessor) would.
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { continuousPump } from '../src/pump-continuous.mjs';
import { git } from '../src/util.mjs';
import { TEST_TMP } from './temp-root.mjs';

const ACTOR = 'claude:coordinator';
const OLD = { version: '0.12.394', fingerprint: 'fp-old', source: 'git:old-source' };
const NEW = { version: '0.12.395', fingerprint: 'fp-new', source: 'git:new-source' };
const RELEASE = 'hornbook-0.12.396';
const CHILD = 424242;
const OTHER = 515151;

let n = 0;
function repo() {
  const dir = path.join(TEST_TMP, `takeover-${++n}`);
  assert.ok(git(TEST_TMP, 'init', '-q', dir).ok);
  return dir;
}
const statusFile = (dir) => path.join(dir, '.hornbook', 'monitor', 'pump-status.json');

// A project whose cycles find nothing to start.
const fakeIo = () => ({
  max: () => 1,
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

// A pump whose hb code changes on its third drift read and whose successor is safe at once, so the takeover check
// starts at t = 0. `each(f)` runs on every wait of the check, after the injected clock has moved; it sets f.holder (what
// the lock probe answers) and may write the status file or make the child exit.
function fixture(dir, each = () => {}) {
  const f = { lines: [], started: [], sleeps: 0, t: 0, holder: null, child: null, written: null };
  let drifts = 0;
  const start = (cmd, argv) => {
    f.started.push({ cmd, argv });
    const child = new EventEmitter();
    child.pid = CHILD;
    child.exitCode = null;
    child.unref = () => {};
    f.child = child;
    setImmediate(() => child.emit('spawn'));
    return child;
  };
  f.write = (status) => {
    fs.writeFileSync(statusFile(dir), `${JSON.stringify({ schema: 1, phase: 'cycle', ...status }, null, 2)}\n`);
    f.written = fs.readFileSync(statusFile(dir));
  };
  f.exit = (code) => { f.child.exitCode = code; f.child.emit('exit', code, null); };
  f.run = () => continuousPump(dir, ACTOR, {
    io: fakeIo(), builds: 1, grooms: 0, env: {}, lock: async () => async () => {}, start, say: (l) => f.lines.push(l), sleep: async () => {},
    drift: () => ({ release: 'hornbook-0.12.395', fingerprint: drifts++ < 2 ? OLD.fingerprint : NEW.fingerprint }),
    handoff: {
      clock: () => f.t,
      sleep: async (ms) => { f.t += ms; f.sleeps += 1; await each(f); },
      readActive: () => ({ release: RELEASE, builder: NEW, activatedBy: NEW }), pending: () => null, own: () => true, me: () => NEW, env: {},
      probe: async () => (typeof f.holder === 'function' ? f.holder() : f.holder),
    },
  });
  return f;
}

const handed = (f) => f.lines.filter((l) => l.startsWith('handed over to pump'));
const needs = (f) => f.lines.filter((l) => l.startsWith('NEEDS COORDINATOR:'));

// The status the predecessor left: it names this process, never the child.
const PREDECESSOR = { pid: process.pid, release: 'hornbook-0.12.395' };

test("the child's own status proves the takeover after no holder, a holder with no pid and a probe error, once", async () => {
  const dir = repo();
  const seen = [];
  const f = fixture(dir, (x) => {
    seen.push(handed(x).length);
    // Before proof: no holder, a holder with no pid, a probe error, then the predecessor's status; then the child's
    // own status before its first cycle (release null) while the lock still answers with no pid.
    if (x.sleeps === 1) x.holder = { pid: null };
    if (x.sleeps === 2) x.holder = () => new Error('the pump lock probe failed (EPERM)');
    if (x.sleeps === 3) { x.holder = { pid: null }; x.write(PREDECESSOR); }
    if (x.sleeps === 4) x.write({ pid: CHILD, release: null, phase: 'starting' });
  });
  await f.run();
  assert.deepEqual(seen, [0, 0, 0, 0], f.lines.join('\n'));
  assert.equal(f.sleeps, 4);
  assert.deepEqual(handed(f), [`handed over to pump ${CHILD}`]);
  assert.deepEqual(needs(f), []);
  assert.equal(f.started.length, 1);
  assert.deepEqual(fs.readFileSync(statusFile(dir)), f.written);
});

for (const [name, each] of [
  // A successor busy in synchronous reads never answers the probe in time, but its status already names it.
  ['a busy successor whose lock never answers but whose status names it', (x) => {
    if (x.sleeps === 1) { x.holder = { pid: null }; x.write({ pid: CHILD, release: null, phase: 'starting' }); }
  }],
  // A successor whose status write failed still answers the lock with its pid.
  ['a successor whose status write failed but whose lock answers with its pid', (x) => {
    if (x.sleeps === 1) { x.holder = { pid: CHILD }; x.write(PREDECESSOR); }
  }],
]) {
  test(`${name}: one handed-over line and no NEEDS COORDINATOR line`, async () => {
    const dir = repo();
    const f = fixture(dir, each);
    await f.run();
    assert.deepEqual(handed(f), [`handed over to pump ${CHILD}`], f.lines.join('\n'));
    assert.deepEqual(needs(f), []);
    assert.equal(f.started.length, 1);
    assert.equal(f.sleeps, 1);
    assert.deepEqual(fs.readFileSync(statusFile(dir)), f.written);
  });
}

for (const [name, each, pattern] of [
  ['the spawned child exits before proof', (x) => {
    if (x.sleeps === 1) { x.holder = { pid: null }; x.write(PREDECESSOR); }
    if (x.sleeps === 2) x.exit(1);
  }, new RegExp(`successor pump ${CHILD} exited \\(exit code 1\\) before it took over`)],
  ['the lock holder answers with another process id', (x) => {
    if (x.sleeps === 2) { x.holder = { pid: OTHER }; x.write({ pid: OTHER, release: RELEASE }); }
  }, new RegExp(`pump ${OTHER} holds the project's pump lock, not the successor pump ${CHILD}`)],
  ['no proof appears within 2 minutes', (x) => {
    if (x.sleeps === 1) { x.holder = { pid: null }; x.write(PREDECESSOR); }
  }, new RegExp(`successor pump ${CHILD} did not take over within 2 minutes`)],
]) {
  test(`${name}: one NEEDS COORDINATOR line, one spawn and the status file untouched`, async () => {
    const dir = repo();
    const f = fixture(dir, each);
    await f.run();
    const lines = needs(f);
    assert.equal(lines.length, 1, f.lines.join('\n'));
    assert.match(lines[0], pattern);
    assert.deepEqual(handed(f), []);
    assert.equal(f.started.length, 1);
    assert.ok(f.written, 'the fixture wrote a status');
    assert.deepEqual(fs.readFileSync(statusFile(dir)), f.written);
    if (name.includes('2 minutes')) assert.equal(f.t, 2 * 60000);
  });
}
