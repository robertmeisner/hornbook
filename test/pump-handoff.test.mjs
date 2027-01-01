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
import { CHECK_MS, DEADLINE_MS, limitedPump, successorSafety, TAKEOVER_CHECK_MS } from '../src/pump-handoff.mjs';
import { printedArg } from '../src/project.mjs';
import { projectKey, releaseGate } from '../src/session.mjs';
import { hbId } from '../src/changes.mjs';
import { runRoute } from '../src/task-branch.mjs';
import { git, storeDir } from '../src/util.mjs';
import { originRoute } from '../components/backlog/lib/remotes.mjs';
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
const commit = (dir, active) => {
  fs.mkdirSync(path.join(dir, '.hornbook'), { recursive: true });
  fs.writeFileSync(path.join(dir, '.hornbook', 'active.json'), JSON.stringify(active));
  assert.ok(git(dir, 'add', '.hornbook/active.json').ok);
  const made = git(dir, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-qm', active.release);
  assert.ok(made.ok, made.stderr);
};
// A checkout of `active` whose origin/main, as last fetched, holds the release `elsewhere` in a commit of its own.
function releasedElsewhere(active, elsewhere) {
  const dir = repo();
  assert.ok(git(dir, 'symbolic-ref', 'HEAD', 'refs/heads/main').ok);
  commit(dir, active);
  commit(dir, elsewhere);
  assert.ok(git(dir, 'update-ref', 'refs/remotes/origin/main', 'HEAD').ok);
  assert.ok(git(dir, 'reset', '-q', '--hard', 'HEAD~1').ok);
  return dir;
}
// Routes the checkout's workflow to a private remote of its own.
function routed(dir) {
  for (const name of ['origin', 'hb-private']) {
    assert.ok(git(dir, 'init', '-q', '--bare', `${dir}-${name}.git`).ok);
    assert.ok(git(dir, 'remote', 'add', name, `${dir}-${name}.git`).ok);
  }
  fs.writeFileSync(path.join(dir, 'hornbook.json'), JSON.stringify({ workflowRemote: 'hb-private' }));
  return runRoute(dir);
}
// Gives the private remote a second push address, so that hb cannot verify the route.
function twoPushAddresses(dir) {
  for (const name of ['hb-private', 'origin']) assert.ok(git(dir, 'remote', 'set-url', '--add', '--push', 'hb-private', `${dir}-${name}.git`).ok);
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
// hand-over check's wait, after the injected clock has moved 15 seconds. real: the pending release and the workflow route
// are read from the project's own Git refs.
function fixture(dir, { active, moved, pending = () => null, own = () => true, me = () => NEW, env = {}, carried, each = () => {}, expect = {}, limited = false, real = false } = {}) {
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
      readActive: () => f.active, ...(!real && { pending: () => pending(f), route: () => originRoute }), own, me: () => me(f), env,
      // The successor takes over at once (DH-1607), so its takeover check makes no wait of its own.
      probe: async () => ({ pid: f.child?.pid ?? null }), readStatus: () => ({ pid: f.child?.pid, release: f.active.release }),
    },
  });
  return f;
}

const tail = (f) => f.started[0].argv.slice(1);
// The kinds of pump, and the options each goes on with: the limited one runs 5 cycles and is in its third.
const KINDS = [['a continuous pump', false, ['--continuous']], ['a limited pump', true, ['--cycles', '3']]];
// What a hand-over that waits for nothing takes: the one wait before the second look at the hb on disk.
const AT_ONCE = [1, TAKEOVER_CHECK_MS];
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
  assert.deepEqual([f.sleeps, f.t], AT_ONCE);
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

for (const [kind, limited, left] of KINDS) test(`${kind} hands over at once on a release of the hb on disk, whatever other release origin/main holds`, async () => {
  const active = { release: 'hornbook-0.12.395', builder: NEW, activatedBy: NEW };
  const dir = releasedElsewhere(active, { ...active, release: 'hornbook-0.12.390' });
  const f = fixture(dir, { limited, active, real: true });
  await f.run();
  assert.deepEqual([f.sleeps, f.t], AT_ONCE, f.lines.join('\n'));
  assert.deepEqual(tail(f), [...base(dir, left), '--expect-release', active.release, '--expect-hb', NEW.fingerprint]);
});

test('on a private route the hand-over and the release gate look for a pending release there, not on origin', async () => {
  const active = { release: 'hornbook-0.12.394', builder: OLD, activatedBy: OLD };
  const dir = releasedElsewhere(active, { release: 'hornbook-0.12.395', builder: NEW, activatedBy: NEW });
  const gate = () => releaseGate({ project: dir, active, me: NEW, cmd: 'pump', env: {} }).state;
  const unmet = () => successorSafety(dir, null, { readActive: () => active, own: () => false, me: () => NEW, env: {} }).unmet;
  assert.equal(gate(), 'branch', 'on origin the release there is pending');
  assert.match(unmet(), /release hornbook-0\.12\.395 on origin\/main is not yet in this checkout/);
  const route = routed(dir);
  assert.equal(gate(), 'behind');
  const f = fixture(dir, { limited: true, active, own: () => false, real: true });
  await f.run();
  assert.deepEqual([f.sleeps, f.t], AT_ONCE, f.lines.join('\n'));
  assert.equal(f.started.length, 1);
  assert.ok(git(dir, 'update-ref', route.ref('main'), 'refs/remotes/origin/main').ok);
  assert.equal(gate(), 'branch');
  assert.match(unmet(), /release hornbook-0\.12\.395 on hb-private\/main is not yet in this checkout/);
});

test('on a private route the pump waits until the activation is committed, as its successor requires', async () => {
  const before = { release: 'hornbook-0.12.394', builder: OLD, activatedBy: OLD };
  const active = { release: 'hornbook-0.12.395', builder: NEW, activatedBy: NEW };
  const dir = releasedElsewhere(before, { ...before, release: 'hornbook-0.12.390' });
  routed(dir);
  fs.writeFileSync(path.join(dir, '.hornbook', 'active.json'), JSON.stringify(active));
  let waiting;
  const f = fixture(dir, { limited: true, active, real: true, each: (x) => {
    if (x.sleeps === 2) { waiting = { started: x.started.length, released: x.released, unmet: read(dir).unmet }; commit(dir, active); }
  } });
  await f.run();
  assert.deepEqual([waiting?.started, waiting?.released], [0, 0], f.lines.join('\n'));
  assert.match(waiting.unmet, /the activation of hornbook-0\.12\.395 is not committed here/);
  assert.equal(f.sleeps, 2, 'it goes on at the first check after the commit');
  assert.equal(f.started.length, 1);
});

test('on origin the pump does not wait for the activation to be committed, as its successor does not ask for it', async () => {
  const before = { release: 'hornbook-0.12.394', builder: OLD, activatedBy: OLD };
  const active = { release: 'hornbook-0.12.395', builder: NEW, activatedBy: NEW };
  const dir = releasedElsewhere(before, { ...before, release: 'hornbook-0.12.390' });
  fs.writeFileSync(path.join(dir, '.hornbook', 'active.json'), JSON.stringify(active));
  const f = fixture(dir, { limited: true, active, real: true });
  await f.run();
  assert.deepEqual([f.sleeps, f.t], AT_ONCE, f.lines.join('\n'));
  assert.equal(f.started.length, 1);
});

test('with a private remote that has two push addresses a newer hb still answers, and the pump waits and shows no address', async () => {
  const active = { release: 'hornbook-0.12.394', builder: OLD, activatedBy: OLD };
  const dir = releasedElsewhere(active, { release: 'hornbook-0.12.395', builder: NEW, activatedBy: NEW });
  routed(dir);
  twoPushAddresses(dir);
  const gate = releaseGate({ project: dir, active, me: NEW, cmd: 'brief', env: {} });
  assert.deepEqual([gate.state, gate.refuse], ['behind', undefined], gate.lines.join('\n'));
  assert.match(gate.lines.join('\n'), /a newer hb is available\. The project keeps working on its active release/);
  let waiting;
  const f = fixture(dir, { limited: true, active, own: () => false, real: true, each: (x) => {
    if (x.sleeps === 2) { waiting = { started: x.started.length, unmet: read(dir).unmet }; assert.ok(git(dir, 'config', '--unset-all', 'remote.hb-private.pushurl').ok); }
  } });
  await f.run();
  assert.deepEqual(waiting, { started: 0, unmet: 'the workflow route cannot be verified (hb-private must have one fetch and one push destination for the same repository)' });
  assert.equal(f.started.length, 1, f.lines.join('\n'));
  assert.ok(!f.lines.join('\n').includes(`${dir}-`), f.lines.join('\n'));
});

test('with a private remote that has two push addresses a copy is still stopped for a release on the local integration branch', () => {
  const active = { release: 'hornbook-0.12.394', builder: OLD, activatedBy: OLD };
  const dir = releasedElsewhere(active, { release: 'hornbook-0.12.395', builder: NEW, activatedBy: NEW });
  routed(dir);
  twoPushAddresses(dir);
  // The copy is a linked worktree: hb takes the branch of the main worktree as the integration branch.
  const copy = `${dir}-copy`;
  assert.ok(git(dir, 'worktree', 'add', '-q', '-b', 'topic', copy).ok);
  assert.ok(git(dir, 'reset', '-q', '--hard', 'refs/remotes/origin/main').ok);
  assert.throws(() => runRoute(copy), /hb-private must have one fetch and one push destination/);
  const gate = releaseGate({ project: copy, active, me: NEW, cmd: 'task', args: ['list'], env: {} });
  assert.deepEqual([gate.state, gate.refuse], ['branch', true], gate.lines.join('\n'));
  assert.match(gate.lines[1], /this checkout needs hornbook-0\.12\.395 from main to pass that check.*git merge refs\/heads\/main/);
});

test('outside hb itself the pump waits while the hb on disk cannot be read or is older than the release', async () => {
  const dir = repo();
  const seen = [];
  const f = fixture(dir, {
    own: () => false, active: { release: 'hornbook-0.12.395', builder: NEW, activatedBy: NEW },
    me: (x) => [{ version: null, fingerprint: null, source: null }, OLD][x.sleeps] ?? NEW,
    each: () => seen.push(read(dir).unmet),
  });
  await f.run();
  assert.equal(f.sleeps, 3, f.lines.join('\n'));
  assert.match(seen[0], /the hb on disk cannot be read/);
  assert.match(seen[1], /the hb on disk 0\.12\.394.* is older than the hb that built the active release hornbook-0\.12\.395/);
  assert.deepEqual(tail(f), [...base(dir), '--expect-release', 'hornbook-0.12.395', '--expect-hb', NEW.fingerprint]);
});

for (const [kind, limited, left] of KINDS) test(`${kind} hands over to an hb only when two looks in a row find it, not in the middle of its update`, async () => {
  const dir = repo();
  const waits = [];
  const f = fixture(dir, {
    limited, own: () => false, active: { release: 'hornbook-0.12.395', builder: NEW, activatedBy: NEW },
    me: (x) => [{ ...NEW, fingerprint: 'fp-half' }, { ...NEW, fingerprint: 'fp-more' }][x.sleeps] ?? NEW,
    each: (x) => waits.push([x.t, x.started.length, x.released]),
  });
  await f.run();
  assert.deepEqual(tail(f), [...base(dir, left), '--expect-release', 'hornbook-0.12.395', '--expect-hb', NEW.fingerprint]);
  assert.deepEqual(waits, [[5000, 0, 0], [20000, 0, 0], [35000, 0, 0]]);
  assert.equal(f.started.length, 1);
  const said = f.lines.filter((l) => l.startsWith('the pump waits to hand over until '));
  assert.equal(said.length, 1, f.lines.join('\n'));
  assert.match(said[0], /the hb on disk changed between two looks/);
});

for (const [kind, limited, left] of KINDS) test(`${kind} does not hand over while an update still writes parts of hb outside its code`, async () => {
  const dir = repo();
  const waits = [];
  const f = fixture(dir, {
    limited, own: () => false, active: { release: 'hornbook-0.12.395', builder: NEW, activatedBy: NEW },
    me: (x) => (x.sleeps === 0 ? { ...NEW, source: 'files:half-source' } : NEW),
    each: (x) => waits.push([x.t, x.started.length, x.released]),
  });
  await f.run();
  assert.deepEqual(waits, [[5000, 0, 0], [20000, 0, 0]], f.lines.join('\n'));
  assert.deepEqual(tail(f), [...base(dir, left), '--expect-release', 'hornbook-0.12.395', '--expect-hb', NEW.fingerprint]);
});

for (const [kind, limited, left] of KINDS) test(`a release left pending until the 60-minute deadline ends ${kind} with handoff-refused before the release`, async () => {
  const dir = repo();
  const f = fixture(dir, {
    limited,
    active: { release: 'hornbook-0.12.395', builder: OLD, activatedBy: OLD },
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
  assert.ok(needs[0].endsWith(`starts nothing if a pump runs by then: hb ${[...base(dir, left), '--detach'].map((a) => printedArg(a)).join(' ')}`), needs[0]);
  assert.deepEqual(f.started, []);
});

for (const [kind, limited] of KINDS) test(`a successor whose expected release or hb differs refuses before its lock with one line: ${kind}`, async () => {
  const dir = repo();
  const active = { release: 'hornbook-0.12.396', builder: NEW, activatedBy: NEW };
  for (const [expect, pattern] of [
    [{ expectRelease: 'hornbook-0.12.399' }, /hornbook-0\.12\.399.*hornbook-0\.12\.396/],
    [{ expectHb: 'fp-other' }, /fp-other.*fp-new/],
  ]) {
    const f = fixture(dir, { active, expect, limited });
    await assert.rejects(f.run(), (e) => { assert.match(e.message, pattern); assert.doesNotMatch(e.message, /\n/); return true; });
    assert.equal(f.lockCalls, 0);
  }
});

test('hb pump --help does not show the options of a hand-over', () => {
  const cli = path.resolve(import.meta.dirname, '../bin/hb.mjs');
  const help = spawnSync(process.execPath, [cli, 'pump', '--help'], { cwd: TEST_TMP, encoding: 'utf8', windowsHide: true });
  assert.doesNotMatch(help.stdout, /expect-release|expect-hb|carry-session/);
});
