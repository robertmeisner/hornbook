// DH-1607, DH-2204: after its one spawn, a pump waits up to 2 minutes on an injected clock for proof that its own
// successor took over (no other pid answers the lock, the child has not failed, and either the lock answers with the
// child's pid or the status names the child's pid, whatever its release or phase), prints one line for the result and
// never writes the status file. DH-3195: a pump with a cycle limit does the same as one without. The pump runs with fake io, lock, drift, clock, sleep, spawn and lock probe; the status
// file is the real one, written by the fixture as a successor (or the predecessor) would.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { continuousPump } from '../src/pump-continuous.mjs';
import { printedArg } from '../src/project.mjs';
import { limitedPump } from '../src/pump-handoff.mjs';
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

// The command a person starts each kind of pump again with: the limited one runs 5 cycles and is in its third.
const KINDS = [['a continuous pump', false, '--continuous'], ['a limited pump', true, '--cycles 3']];
const restart = (dir, left) => `starts nothing if a pump runs by then: hb pump --as ${printedArg(ACTOR)} --builds 1 --grooms 0 ${left} --project ${printedArg(dir)} --detach`;

// A pump whose hb code changes on its third drift read and whose successor is safe at once, so the takeover check
// starts at t = 0: the wait before it, for the second look at the hb on disk, is not counted. `each(f)` runs on every wait of the check, after the injected clock has moved; it sets f.holder (what
// the lock probe answers) and may write the status file or make the child exit. startError: the spawn fails with it.
function fixture(dir, each = () => {}, { limited = false, startError } = {}) {
  const f = { lines: [], started: [], sleeps: 0, t: 0, holder: null, child: null, written: null };
  let drifts = 0;
  const start = (cmd, argv) => {
    f.started.push({ cmd, argv });
    const child = new EventEmitter();
    child.pid = CHILD;
    child.exitCode = null;
    child.unref = () => {};
    f.child = child;
    setImmediate(() => (startError ? child.emit('error', startError) : child.emit('spawn')));
    return child;
  };
  f.write = (status) => {
    fs.writeFileSync(statusFile(dir), `${JSON.stringify({ schema: 1, phase: 'cycle', ...status }, null, 2)}\n`);
    f.written = fs.readFileSync(statusFile(dir));
  };
  f.exit = (code) => { f.child.exitCode = code; f.child.emit('exit', code, null); };
  f.run = () => (limited ? limitedPump : continuousPump)(dir, ACTOR, {
    ...(limited && { cycles: 5 }), io: fakeIo(), builds: 1, grooms: 0, env: {}, lock: async () => async () => {}, start, say: (l) => f.lines.push(l), sleep: async () => {},
    drift: () => ({ release: 'hornbook-0.12.395', fingerprint: drifts++ < 2 ? OLD.fingerprint : NEW.fingerprint }),
    handoff: {
      clock: () => f.t,
      sleep: async (ms) => { if (!f.child) return; f.t += ms; f.sleeps += 1; await each(f); },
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
  // A successor with one cycle left may be done before the next look.
  ['a successor that took over and has already ended well', (x) => {
    if (x.sleeps === 1) { x.write({ pid: CHILD, release: RELEASE, phase: 'ended' }); x.exit(0); }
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
    if (x.sleeps === 2) x.exit(3);
  }, new RegExp(`successor pump ${CHILD} exited \\(exit code 3\\) before it took over`)],
  ['the spawned child fails right after it took over', (x) => {
    if (x.sleeps === 1) { x.write({ pid: CHILD, release: null, phase: 'starting' }); x.exit(1); }
  }, new RegExp(`successor pump ${CHILD} exited \\(exit code 1\\) right after it took over`)],
  ['the lock holder answers with another process id', (x) => {
    if (x.sleeps === 2) { x.holder = { pid: OTHER }; x.write({ pid: OTHER, release: RELEASE }); }
  }, new RegExp(`pump ${OTHER} holds the project's pump lock, not the successor pump ${CHILD}`)],
  ['no proof appears within 2 minutes', (x) => {
    if (x.sleeps === 1) { x.holder = { pid: null }; x.write(PREDECESSOR); }
  }, new RegExp(`successor pump ${CHILD} did not take over within 2 minutes`)],
]) {
  for (const [kind, limited, left] of KINDS) test(`${kind}, ${name}: one NEEDS COORDINATOR line, one spawn and the status file untouched`, async () => {
    const dir = repo();
    const f = fixture(dir, each, { limited });
    await f.run();
    const lines = needs(f);
    assert.equal(lines.length, 1, f.lines.join('\n'));
    assert.match(lines[0], pattern);
    assert.ok(lines[0].endsWith(restart(dir, left)), lines[0]);
    assert.deepEqual(handed(f), []);
    assert.equal(f.started.length, 1);
    assert.ok(f.written, 'the fixture wrote a status');
    assert.deepEqual(fs.readFileSync(statusFile(dir)), f.written);
    if (name.includes('2 minutes')) assert.equal(f.t, 2 * 60000);
  });
}

for (const [kind, limited, left] of KINDS) test(`${kind} whose successor cannot be started says so in one NEEDS COORDINATOR line`, async () => {
  const dir = repo();
  const f = fixture(dir, () => {}, { limited, startError: new Error('spawn ENOENT') });
  await f.run();
  const lines = needs(f);
  assert.equal(lines.length, 1, f.lines.join('\n'));
  assert.match(lines[0], /the successor pump could not be started \(spawn ENOENT\)/);
  assert.ok(lines[0].endsWith(restart(dir, left)), lines[0]);
  assert.deepEqual(handed(f), []);
  assert.equal(f.started.length, 1);
});

// DH-3195: real processes, as hb pump --detach starts them: the pump and its successor write to one file. The script is
// both of them, since a pump starts its successor with its own script; the successor says why it cannot go on and exits.
test('a limited pump tells in the same log that its successor ended, after the reason the successor gave', async () => {
  const dir = repo();
  const script = path.join(dir, 'pump.mjs'), log = path.join(dir, 'pump.log');
  const url = (file) => JSON.stringify(new URL(file, import.meta.url).href);
  fs.writeFileSync(script, `
import { limitedPump } from ${url('../src/pump-handoff.mjs')};
if (process.argv[2] === 'pump') {
  console.log('the successor cannot go on');
  process.exit(3);
}
let drifts = 0;
await limitedPump(${JSON.stringify(dir)}, ${JSON.stringify(ACTOR)}, {
  cycles: 3, builds: 1, grooms: 0, env: {}, io: { runs() { throw new Error('nothing to do here'); } }, sleep: async () => {},
  drift: () => ({ release: drifts++ ? 'r2' : 'r1', fingerprint: 'x' }),
  handoff: { readActive: () => ({ release: 'r2' }), pending: () => null, own: () => false, me: () => ({ fingerprint: 'x' }), sleep: () => new Promise((r) => setTimeout(r, 20)) },
});
`);
  const fd = fs.openSync(log, 'a');
  try {
    const old = spawn(process.execPath, [script], { cwd: dir, stdio: ['ignore', fd, fd], windowsHide: true });
    await new Promise((resolve, reject) => { old.once('close', resolve); old.once('error', reject); });
  } finally { fs.closeSync(fd); }
  const lines = fs.readFileSync(log, 'utf8').trim().split('\n');
  const asks = lines.filter((l) => l.includes('NEEDS COORDINATOR:'));
  assert.equal(asks.length, 1, lines.join('\n'));
  assert.match(asks[0], /exited \(exit code 3\) before it took over/);
  assert.ok(asks[0].endsWith(restart(dir, '--cycles 2')), asks[0]);
  const reason = lines.indexOf('the successor cannot go on');
  assert.ok(reason >= 0 && reason < lines.indexOf(asks[0]), lines.join('\n'));
});
