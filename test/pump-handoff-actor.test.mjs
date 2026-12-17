// DH-2272: a continuous pump's hand-over (and its successor's fence) also passes when a current agent session of the
// pump's actor, not only the carried one, has run hb start on the new release after its activation. Session records sit
// under a temporary HB_HOME and the process table is faked (HB_PROC_ROOT under NODE_TEST_CONTEXT); the pump runs with
// the fake io, lock, drift, clock, sleep and spawn of test/pump-handoff.test.mjs.
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { continuousPump } from '../src/pump-continuous.mjs';
import { successorSafety } from '../src/pump-handoff.mjs';
import { markOriented, projectKey } from '../src/session.mjs';
import { hbId } from '../src/changes.mjs';
import { git, storeDir } from '../src/util.mjs';
import { TEST_TMP } from './temp-root.mjs';

const ACTOR = 'claude:coordinator';
const OLD = { version: '0.12.394', fingerprint: 'fp-old', source: 'git:old-source' };
const NEW = { version: '0.12.395', fingerprint: 'fp-new', source: 'git:new-source' };
const ACTIVATED = '2026-12-08T10:00:00.000Z';
const RELEASE = 'hornbook-0.12.396';
const ACTIVE = { release: RELEASE, builder: NEW, activatedBy: NEW, history: [{ release: RELEASE, at: ACTIVATED }] };
const CARRIED = { pid: 4242, start: '777' };

let n = 0;
function repo() {
  const dir = path.join(TEST_TMP, `handoff-actor-${++n}`);
  assert.ok(git(TEST_TMP, 'init', '-q', dir).ok);
  return dir;
}
const statusFile = (dir) => path.join(dir, '.hornbook', 'monitor', 'pump-status.json');
const read = (dir) => JSON.parse(fs.readFileSync(statusFile(dir), 'utf8'));

// A project, a session folder and a fake process table. The carried session's record marks only the old release.
function world({ proc = true } = {}) {
  const dir = repo();
  const env = { NODE_TEST_CONTEXT: 'child', HB_PROC_ROOT: path.join(TEST_TMP, `proc-${n}`), HB_HOME: path.join(TEST_TMP, `home-${n}`) };
  if (proc) fs.mkdirSync(env.HB_PROC_ROOT);
  const sessions = path.join(storeDir(env), 'sessions');
  fs.mkdirSync(sessions, { recursive: true });
  const live = (pid, start) => {
    fs.mkdirSync(path.join(env.HB_PROC_ROOT, String(pid)), { recursive: true });
    fs.writeFileSync(path.join(env.HB_PROC_ROOT, String(pid), 'stat'), `${pid} (claude) ${['S', '1', ...Array(17).fill('0'), String(start)].join(' ')} 0 0\n`);
  };
  const record = (pid, start, release, { actor = ACTOR, at = '2026-12-08T11:00:00.000Z', hb = hbId(NEW) } = {}) => {
    const file = path.join(sessions, `${pid}-${start}.json`);
    fs.writeFileSync(file, `${JSON.stringify({ projects: { [projectKey(dir)]: { [release]: { hb, actor, at } } } })}\n`);
    return file;
  };
  const carriedFile = record(CARRIED.pid, CARRIED.start, 'hornbook-0.12.395');
  return { dir, env, live, record, carriedFile };
}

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

// As test/pump-handoff.test.mjs: the hb code changes on the third drift read (and the active release then becomes
// `moved`), with a fake lock, spawn and clock.
function fixture(dir, { active, moved, env = {}, carried, expect = {} } = {}) {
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
  f.run = () => continuousPump(dir, ACTOR, {
    io: fakeIo(), builds: 1, grooms: 0, env: {}, lock, start, say: (l) => f.lines.push(l), sleep: async () => {},
    drift: () => {
      if (drifts++ === 2 && moved) f.active = moved;
      return { release: 'hornbook-0.12.395', fingerprint: drifts <= 2 ? OLD.fingerprint : NEW.fingerprint };
    },
    carried, ...expect,
    handoff: {
      clock: () => f.t,
      sleep: async (ms) => { f.t += ms; f.sleeps += 1; },
      readActive: () => f.active, pending: () => null, own: () => true, me: () => NEW, env,
      probe: async () => ({ pid: f.child?.pid ?? null }), readStatus: () => ({ pid: f.child?.pid, release: f.active.release }),
    },
  });
  return f;
}

const safety = (w, carried = CARRIED) => successorSafety(w.dir, carried, { readActive: () => ACTIVE, pending: () => null, own: () => true, me: () => NEW, env: w.env }, ACTOR);

test('a live session of the pump\'s actor marked on the new release lets the pump hand over, and no record is written', async () => {
  const w = world();
  w.live(5151, 888);
  const actorFile = w.record(5151, 888, RELEASE);
  const before = [fs.readFileSync(w.carriedFile), fs.readFileSync(actorFile)];
  const f = fixture(w.dir, {
    env: w.env, carried: CARRIED,
    active: { release: 'hornbook-0.12.395', builder: NEW, activatedBy: NEW },
    moved: ACTIVE,
  });
  await f.run();
  assert.equal(f.started.length, 1, f.lines.join('\n'));
  assert.equal(f.statusAtRelease.phase, 'handoff');
  assert.equal(f.statusAtRelease.expectRelease, RELEASE);
  assert.deepEqual(f.started[0].argv.slice(-2), ['--carry-session', '4242:777']);
  assert.deepEqual(fs.readFileSync(w.carriedFile), before[0]);
  assert.deepEqual(fs.readFileSync(actorFile), before[1]);
});

test('no other actor, early mark, ended process, pseudo record or unreadable process table lifts the hand-over', () => {
  const cases = {
    'another actor': (w) => { w.live(5151, 888); w.record(5151, 888, RELEASE, { actor: 'claude:other' }); },
    'a mark before the activation': (w) => { w.live(5151, 888); w.record(5151, 888, RELEASE, { at: '2026-12-08T09:00:00.000Z' }); },
    'an ended process': (w) => { w.live(5151, 999); w.record(5151, 888, RELEASE); w.record(6161, 888, RELEASE); },
    'the pseudo record only': (w) => {
      assert.equal(markOriented({ pseudo: true }, { project: w.dir, hb: hbId(NEW), release: RELEASE, actor: ACTOR, env: w.env, now: '2026-12-08T11:00:00.000Z' }).error, null);
    },
  };
  for (const [name, set] of Object.entries(cases)) {
    const w = world();
    set(w);
    assert.match(safety(w).unmet ?? '', /run hb start on hornbook-0\.12\.396/, name);
  }
  const unreadable = world({ proc: false });
  unreadable.record(5151, 888, RELEASE);
  assert.match(safety(unreadable).unmet ?? '', /run hb start on hornbook-0\.12\.396/, 'unreadable process table');
});

test('the unmet reason names both the carried session and the pump\'s actor', () => {
  const w = world();
  const { unmet } = safety(w);
  assert.match(unmet, /4242:777/);
  assert.match(unmet, /claude:coordinator/);
  assert.match(unmet, /hornbook-0\.12\.396 with hb /);
});

test('a successor takes its lock when its actor has a live oriented session, and refuses naming the actor when none', async () => {
  const expect = { expectRelease: RELEASE, expectHb: NEW.fingerprint };
  const ok = world();
  ok.live(5151, 888);
  ok.record(5151, 888, RELEASE);
  const f = fixture(ok.dir, { env: ok.env, carried: CARRIED, active: ACTIVE, expect });
  await f.run();
  assert.equal(f.lockCalls, 1, f.lines.join('\n'));
  const none = world();
  const g = fixture(none.dir, { env: none.env, carried: CARRIED, active: ACTIVE, expect });
  await assert.rejects(g.run(), (e) => {
    assert.match(e.message, /claude:coordinator/);
    assert.match(e.message, /no pump started$/);
    assert.doesNotMatch(e.message, /\n/);
    return true;
  });
  assert.equal(g.lockCalls, 0);
});
