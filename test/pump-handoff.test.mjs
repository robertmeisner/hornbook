// DH-1606: on a release or hb change a pump keeps its lock until its successor is safe, writes its last status before
// the release, and starts one successor that refuses a mismatched release or hb before its lock; DH-3195: a pump with a
// cycle limit too. The pump
// runs with fake io, lock, drift, clock, sleep and spawn; the active release, pending release and hb on disk are fixtures.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { continuousPump } from '../src/pump-continuous.mjs';
import { CHECK_MS, DEADLINE_MS, limitedPump } from '../src/pump-handoff.mjs';
import { printedArg } from '../src/project.mjs';
import { projectKey } from '../src/session.mjs';
import { hbId } from '../src/changes.mjs';
import { git, storeDir } from '../src/util.mjs';
import { TEST_TMP } from './temp-root.mjs';

const ACTOR = 'claude:coordinator';
const OLD = { version: '0.12.394', fingerprint: 'fp-old', source: 'git:old-source' };
const NEW = { version: '0.12.395', fingerprint: 'fp-new', source: 'git:new-source' };
const ACTIVATED = '2026-12-08T10:00:00.000Z';

let n = 0;
function repo() {
  const dir = path.join(TEST_TMP, `handoff-${++n}`);
  assert.ok(git(TEST_TMP, 'init', '-q', dir).ok);
  return dir;
}
const statusFile = (dir) => path.join(dir, '.hornbook', 'monitor', 'pump-status.json');
const read = (dir) => JSON.parse(fs.readFileSync(statusFile(dir), 'utf8'));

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

// A pump whose hb code changes on its third drift read (and whose active release then becomes `moved`), with a fake
// lock, spawn and clock. `each` runs on every
// hand-over check's wait, after the injected clock has moved 15 seconds.
function fixture(dir, { active, moved, pending = () => null, own = () => true, env = {}, carried, each = () => {}, expect = {}, limited = false } = {}) {
  const f = { lines: [], started: [], sleeps: 0, released: 0, lockCalls: 0, statusAtRelease: null, active, t: 0 };
  let drifts = 0;
  const start = (cmd, argv, opts) => {
    f.started.push({ cmd, argv, opts });
    const child = new EventEmitter();
    child.pid = 4100 + f.started.length;
    child.exitCode = null;
    child.unref = () => {};
    f.child = child;
    setImmediate(() => child.emit('spawn'));
    return child;
  };
  const lock = async () => {
    f.lockCalls += 1;
    return async () => { f.released += 1; f.statusAtRelease = read(dir); };
  };
  f.run = () => (limited ? limitedPump : continuousPump)(dir, ACTOR, {
    ...(limited && { cycles: 5 }), io: fakeIo(), builds: 1, grooms: 0, env: {}, lock, start, say: (l) => f.lines.push(l), sleep: async () => {},
    drift: () => {
      if (drifts++ === 2 && moved) f.active = moved;
      return { release: 'hornbook-0.12.395', fingerprint: drifts <= 2 ? OLD.fingerprint : NEW.fingerprint };
    },
    carried, ...expect,
    handoff: {
      clock: () => f.t,
      sleep: async (ms) => { f.t += ms; f.sleeps += 1; await each(f); },
      readActive: () => f.active, pending: () => pending(f), own, me: () => NEW, env,
      // The successor takes over at once (DH-1607), so its takeover check makes no wait of its own.
      probe: async () => ({ pid: f.child?.pid ?? null }), readStatus: () => ({ pid: f.child?.pid, release: f.active.release }),
    },
  });
  return f;
}

const tail = (f) => f.started[0].argv.slice(1);
// The kinds of pump, and the options each goes on with: the limited one runs 5 cycles and is in its third.
const KINDS = [['a continuous pump', false, ['--continuous']], ['a limited pump', true, ['--cycles', '3']]];
const base = (dir, left = ['--continuous']) => ['pump', '--as', ACTOR, '--builds', '1', '--grooms', '0', ...left, '--project', dir];

for (const [kind, limited, left] of KINDS) test(`in hb's own checkout ${kind} keeps its lock while the release is not the hb on disk, says why, then hands over once`, async () => {
  const dir = repo();
  let waiting;
  const f = fixture(dir, {
    limited,
    active: { release: 'hornbook-0.12.395', builder: OLD, activatedBy: OLD },
    each: (x) => {
      if (x.sleeps === 2) waiting = { status: read(dir), released: x.released, started: x.started.length, lines: x.lines.filter((l) => l.startsWith('the pump waits to hand over until ')) };
      if (x.sleeps === 3) x.active = { release: 'hornbook-0.12.396', builder: NEW, activatedBy: NEW };
    },
  });
  await f.run();
  assert.equal(waiting.released, 0);
  assert.equal(waiting.started, 0);
  assert.equal(waiting.status.phase, 'handoff-waiting');
  assert.match(waiting.status.unmet, /0\.12\.395/);
  assert.equal(waiting.lines.length, 1);
  assert.match(waiting.lines[0], /the active release hornbook-0\.12\.395 was neither built nor activated by the hb on disk/);
  assert.equal(waiting.status.deadline, new Date(60 * 60000).toISOString());
  assert.equal(f.sleeps, 3);
  assert.equal(f.started.length, 1);
  assert.deepEqual(tail(f), [...base(dir, left), '--expect-release', 'hornbook-0.12.396', '--expect-hb', NEW.fingerprint]);
  assert.equal(f.released, 1);
  assert.equal(f.statusAtRelease.phase, 'handoff');
  assert.equal(f.statusAtRelease.expectRelease, 'hornbook-0.12.396');
  assert.equal(f.statusAtRelease.expectHb, NEW.fingerprint);
  assert.deepEqual(read(dir), f.statusAtRelease);
});

test('a rolled-back release that the hb on disk activated hands over without waiting', async () => {
  const dir = repo();
  const f = fixture(dir, { active: { release: 'hornbook-0.12.390', builder: OLD, activatedBy: NEW } });
  await f.run();
  assert.equal(f.sleeps, 0);
  assert.equal(f.started.length, 1);
  assert.deepEqual(tail(f), [...base(dir), '--expect-release', 'hornbook-0.12.390', '--expect-hb', NEW.fingerprint]);
});

test('the carried agent session must be oriented on the new release, and the pump never writes its record', async () => {
  const dir = repo();
  const env = { HB_HOME: path.join(TEST_TMP, `home-${n}`) };
  const file = path.join(storeDir(env), 'sessions', '4242-777.json');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const mark = (release) => ({ hb: hbId(NEW), actor: ACTOR, at: '2026-12-08T11:00:00.000Z', release });
  const record = (releases) => `${JSON.stringify({ projects: { [projectKey(dir)]: Object.fromEntries(releases.map((r) => [r, mark(r)])) } })}\n`;
  fs.writeFileSync(file, record(['hornbook-0.12.395']));
  const bytes = [fs.readFileSync(file)];
  let startedWhileRefused = null;
  const f = fixture(dir, {
    env, carried: { pid: 4242, start: '777' },
    active: { release: 'hornbook-0.12.395', builder: NEW, activatedBy: NEW },
    moved: { release: 'hornbook-0.12.396', builder: NEW, activatedBy: NEW, history: [{ release: 'hornbook-0.12.396', at: ACTIVATED }] },
    each: (x) => {
      if (x.sleeps === 2) {
        startedWhileRefused = x.started.length;
        bytes.push(fs.readFileSync(file));
        fs.writeFileSync(file, record(['hornbook-0.12.395', 'hornbook-0.12.396']));
        bytes.push(fs.readFileSync(file));
      }
    },
  });
  await f.run();
  assert.equal(startedWhileRefused, 0);
  assert.equal(f.sleeps, 2);
  assert.equal(f.started.length, 1);
  assert.deepEqual(tail(f), [...base(dir), '--expect-release', 'hornbook-0.12.396', '--expect-hb', NEW.fingerprint, '--carry-session', '4242:777']);
  assert.deepEqual(bytes[1], bytes[0]);
  assert.deepEqual(fs.readFileSync(file), bytes[2]);
});

for (const [kind, limited, left] of KINDS) test(`a release left pending until the 60-minute deadline ends ${kind} with handoff-refused before the release`, async () => {
  const dir = repo();
  const f = fixture(dir, {
    limited,
    active: { release: 'hornbook-0.12.395', builder: NEW, activatedBy: NEW },
    pending: () => ({ release: 'hornbook-0.12.397', name: 'origin/main' }),
  });
  await f.run();
  assert.equal(CHECK_MS, 15000);
  assert.equal(DEADLINE_MS, 60 * 60000);
  assert.equal(f.t, 60 * 60000);
  assert.equal(f.sleeps, 240);
  assert.equal(f.released, 1);
  assert.equal(f.statusAtRelease.phase, 'ended');
  assert.equal(f.statusAtRelease.endedReason, 'handoff-refused');
  assert.match(f.statusAtRelease.unmet, /hornbook-0\.12\.397/);
  const needs = f.lines.filter((l) => l.startsWith('NEEDS COORDINATOR:'));
  assert.equal(needs.length, 1, f.lines.join('\n'));
  assert.match(needs[0], /hornbook-0\.12\.397/);
  assert.ok(needs[0].endsWith(`start it with: hb ${[...base(dir, left), '--detach'].map((a) => printedArg(a)).join(' ')}`), needs[0]);
  assert.deepEqual(f.started, []);
});

test('a successor whose expected release or hb differs refuses before its lock with one line', async () => {
  const dir = repo();
  const active = { release: 'hornbook-0.12.396', builder: NEW, activatedBy: NEW };
  for (const [expect, pattern] of [
    [{ expectRelease: 'hornbook-0.12.399' }, /hornbook-0\.12\.399.*hornbook-0\.12\.396/],
    [{ expectHb: 'fp-other' }, /fp-other.*fp-new/],
  ]) {
    const f = fixture(dir, { active, expect });
    await assert.rejects(f.run(), (e) => { assert.match(e.message, pattern); assert.doesNotMatch(e.message, /\n/); return true; });
    assert.equal(f.lockCalls, 0);
  }
  const cli = path.resolve(import.meta.dirname, '../bin/hb.mjs');
  const help = spawnSync(process.execPath, [cli, 'pump', '--help'], { cwd: TEST_TMP, encoding: 'utf8', windowsHide: true });
  assert.doesNotMatch(help.stdout, /expect-release|expect-hb|carry-session/);
});
