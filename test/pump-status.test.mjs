// DH-1594: hb pump keeps monitor/pump-status.json in the primary checkout's state folder while it holds its project
// lock. observePump runs the real pump with fake io, lock, drift and sleep, so only what the status file says is tested.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import test from 'node:test';
import { pumpLock } from '../src/pump.mjs';
import { observePump, pumpLockAddress } from '../src/pump-status.mjs';
import { git } from '../src/util.mjs';
import { TEST_TMP } from './temp-root.mjs';

const ACTOR = 'claude:coordinator';
const V = 'a'.repeat(64);
const HOLD = { route: 'claude/claude-opus', until: '2026-12-06T18:00:00.000Z' };
const LANDED = 'f'.repeat(40);
const moved = () => new Error("origin's main is at 1111111111aa, the lane starts at 2222222222bb; nothing is pushed or recorded. Rebuild the lane on it with hb lane refresh");

let n = 0;
// A fresh Git repository; `commit` gives it a first commit so a worktree can be added.
function repo(name = `repo-${++n}`, { commit = false, args = [] } = {}) {
  const dir = path.join(TEST_TMP, name);
  fs.mkdirSync(path.dirname(dir), { recursive: true });
  assert.ok(git(TEST_TMP, 'init', '-q', ...args, dir).ok);
  if (commit) assert.ok(git(dir, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'init').ok);
  return dir;
}
const statusFile = (dir) => path.join(dir, '.hornbook', 'monitor', 'pump-status.json');
const read = (dir) => JSON.parse(fs.readFileSync(statusFile(dir), 'utf8'));

// A project whose cycles start nothing unless told: `holds` answers io.holds per call (an Error is thrown), `refining`
// names tasks to groom with `start` answering io.start, and `verify` names tasks the landing takes through `lane`.
function fakeIo({ holds = [], refining = [], start = () => ({ noWork: 'nothing' }), verify = [], lane } = {}) {
  let read = 0;
  return {
    max: () => 1,
    runs: () => [],
    recorded: () => new Map(),
    brief: () => ({ claims: [], next: [], delegations: [], settings: { pumpConfirm: { value: true, source: 'default' } }, decisions: [] }),
    refining: () => refining.map((id) => ({ id })),
    propose: () => ({ ids: [], free: 0 }),
    launches: () => ({ tasks: [], unnamed: [] }),
    roles: () => ({ coordinator: ACTOR, po: ACTOR, version: V, material: 0 }),
    status: (id) => ({ stage: verify.includes(id) ? 'VERIFY' : 'REFINING', condition: null, reviewedHead: `${id}-head`, gates: [], open: { task: [], code: [], owed: [] }, fastLane: null }),
    verifying: () => verify.map((id) => ({ id, condition: null })),
    claim() { throw new Error('nothing is claimed here'); },
    start,
    holds() {
      const answer = holds[read++] ?? [];
      if (answer instanceof Error) throw answer;
      return answer;
    },
    ...(lane && { lane }),
  };
}

// The pump's own options, with a lock that only resolves and a drift that never changes unless given.
const options = (over = {}) => ({ builds: 1, grooms: 0, env: {}, say: () => {}, sleep: async () => {}, drift: () => ({ release: 'hornbook-0.0.1', fingerprint: 'x' }), lock: async () => async () => {}, ...over });

test('ended at its limit: a 2-cycle pump ends with its last cycle and the hold its second cycle read', async () => {
  const dir = repo();
  const seen = [];
  const io = fakeIo({ holds: [[], [HOLD]] });
  await observePump(dir, ACTOR, options({ io, cycles: 2, sleep: async () => { seen.push(read(dir)); } }));
  const s = read(dir);
  assert.equal(s.schema, 1);
  assert.equal(s.pid, process.pid);
  assert.equal(s.actor, ACTOR);
  assert.equal(s.release, 'hornbook-0.0.1');
  assert.equal(s.limit, 2);
  assert.equal(s.phase, 'ended');
  assert.equal(s.endedReason, 'limit');
  assert.equal(s.cycle, 2);
  assert.deepEqual(s.held, [{ workflow: 'hornbook-task', ...HOLD }]);
  assert.equal(typeof s.lastCycleAt, 'string');
  assert.equal(s.landingSince, null);
  // The one sleep came after cycle 1, which held nothing.
  assert.equal(seen.length, 1);
  assert.equal(seen[0].phase, 'sleeping');
  assert.equal(seen[0].cycle, 1);
  assert.equal(seen[0].endedReason, null);
  assert.deepEqual(seen[0].held, []);
});

test('holds: a workflow whose holds cannot be read is unknown, and a cycle that held nothing leaves held empty', async () => {
  const dir = repo();
  const seen = [];
  const io = fakeIo({ holds: [new Error('archon is unreachable'), []] });
  await observePump(dir, ACTOR, options({ io, cycles: 2, intervalMs: 5, sleep: async (ms) => { seen.push({ ms, ...read(dir) }); } }));
  assert.equal(seen.length, 1);
  assert.deepEqual(seen[0].held, [{ workflow: 'hornbook-task', unknown: true }]);
  assert.equal(seen[0].ms, 5);
  assert.equal(seen[0].intervalMs, 5);
  const s = read(dir);
  assert.equal(s.cycle, 2);
  assert.deepEqual(s.held, []);
});

test('holdsRead: a cycle that read a workflow\'s holds names it with its routes; a failed or skipped read names none', async () => {
  const dir = repo();
  const seen = [];
  const io = fakeIo({ holds: [[], new Error('archon is unreachable')] });
  // The third cycle cannot read the runs and returns before any hold read.
  let cycles = 0;
  io.runs = () => { if (++cycles === 3) throw new Error('archon is unreachable'); return []; };
  await observePump(dir, ACTOR, options({ io, cycles: 3, holdRoutes: () => [HOLD.route], sleep: async () => { seen.push(read(dir)); } }));
  assert.equal(seen.length, 2);
  assert.deepEqual(seen[0].held, []);
  assert.deepEqual(seen[0].holdsRead, { at: seen[0].lastCycleAt, workflows: [{ workflow: 'hornbook-task', routes: [HOLD.route] }] });
  assert.deepEqual(seen[1].held, [{ workflow: 'hornbook-task', unknown: true }]);
  assert.deepEqual(seen[1].holdsRead, { at: seen[1].lastCycleAt, workflows: [] });
  const s = read(dir);
  assert.equal(s.cycle, 3);
  assert.deepEqual(s.held, []);
  assert.deepEqual(s.holdsRead, { at: s.lastCycleAt, workflows: [] });
});

test('output: a started run, then a landing, and a new pump starts with the last output', async () => {
  const dir = repo();
  const started = fakeIo({ refining: ['DH-1'], start: (workflow, task) => ({ run: `run-${task}` }) });
  // The file already names the run when the pump says it started, before the cycle ends.
  let live;
  const say = (line) => { if (line.includes('run-DH-1')) live ??= read(dir); };
  await observePump(dir, ACTOR, options({ io: started, once: true, builds: 0, grooms: 1, say }));
  assert.equal(live.phase, 'cycle');
  assert.equal(live.lastOutput.ref, 'run-DH-1');
  const first = read(dir);
  assert.equal(first.limit, 1);
  assert.equal(first.lastOutput.kind, 'run-started');
  assert.equal(first.lastOutput.ref, 'run-DH-1');
  assert.equal(typeof first.lastOutput.at, 'string');

  let atStart;
  let current = null;
  const lane = async (sub, tasks = []) => {
    if (sub === 'status') return { lane: current, steps: [] };
    if (sub === 'prep') { current = 'lane-1'; return { ok: true, steps: tasks.map((task) => ({ task, reviewedHead: `${task}-head` })), missing: [], lines: [] }; }
    if (sub === 'check') return { ok: true, lines: [] };
    if (sub === 'land') { current = null; return { ok: true, tasks: ['DH-2'], integration: 'main', integrated: LANDED, lines: [] }; }
    throw new Error(`unknown lane command ${sub}`);
  };
  const landing = fakeIo({ verify: ['DH-2'], lane });
  const drift = () => { atStart ??= read(dir); return { release: 'hornbook-0.0.1', fingerprint: 'x' }; };
  await observePump(dir, ACTOR, options({ io: landing, once: true, builds: 0, land: true, drift }));
  assert.equal(atStart.phase, 'starting');
  assert.deepEqual(atStart.lastOutput, first.lastOutput);
  const s = read(dir);
  assert.equal(s.lastOutput.kind, 'landed');
  assert.equal(s.lastOutput.ref, LANDED);
  assert.equal(s.landingSince, null);
});

test('restart: the reports asked about and the entries found not measured that day reach the next pump (DH-3017)', async () => {
  const dir = repo();
  const NOW = Date.parse('2026-12-01T08:00:00.000Z');
  const lines = [], skips = [];
  const io = () => ({
    ...fakeIo(),
    waitingReports: () => [{ run: 'retro-9', at: '2026-12-01T06:00:00.000Z', waiting: 1, total: 2 }],
    optimiseReview(_signal, { skip, found } = {}) {
      skips.push(skip);
      found('O3');
      return { needsCoordinator: [], counts: { measured: 0, kept: 0, dropped: 0, stillMeasuring: 0, notMeasured: 1, improvementsFiled: 0, draftsWritten: 0 } };
    },
  });
  const pump = () => observePump(dir, ACTOR, options({ io: io(), once: true, builds: 0, now: () => NOW, say: (line) => lines.push(line) }));
  await pump();
  assert.deepEqual([read(dir).askedReports, read(dir).unmeasured], [['retro-9'], { day: '2026-12-01', ids: ['O3'] }]);
  await pump();
  assert.equal(lines.filter((l) => l.includes('delivery report retro-9')).length, 1);
  assert.deepEqual(skips, [[], ['O3']]);
});

test('landing and handoff: a moved-origin land keeps landingSince, and the handoff is written before the lock is released', async () => {
  const dir = repo();
  let refreshCalled, refreshDone;
  const refreshing = new Promise((r) => { refreshCalled = r; });
  let lands = 0, current = { lane: null, steps: [] };
  const lane = async (sub, tasks = []) => {
    if (sub === 'status') return current;
    if (sub === 'prep') {
      current = { lane: 'lane-1', preparedBy: 'pump', steps: tasks.map((task) => ({ task, reviewedHead: `${task}-head` })) };
      return { ok: true, ...current, missing: [], lines: [] };
    }
    if (sub === 'check') return { ok: true, lines: [] };
    if (sub === 'land' && lands++ === 0) throw moved();
    if (sub === 'land') return { ok: true, tasks: ['DH-3'], integration: 'main', integrated: LANDED, lines: [] };
    if (sub === 'refresh') { refreshCalled(); return new Promise((r) => { refreshDone = r; }); }
    throw new Error(`unknown lane command ${sub}`);
  };
  const io = fakeIo({ verify: ['DH-3'], lane });
  const seen = [];
  let sleeps = 0;
  const sleep = async () => {
    if (sleeps++ === 0) { await refreshing; return; }
    // Cycle 2 ran while the refresh was pending: the landing is still in flight.
    seen.push(read(dir));
    current = { ...current, lane: 'lane-2' };
    refreshDone({ ok: true, ...current, lines: [] });
  };
  let drifts = 0;
  const drift = () => ({ release: drifts++ < 2 ? 'hornbook-0.0.1' : 'hornbook-0.0.2', fingerprint: 'x' });
  let atRelease, atReexec;
  const lock = async () => async () => { atRelease = read(dir); };
  const reexec = async () => { atReexec = read(dir); };
  await observePump(dir, ACTOR, options({ io, cycles: 3, builds: 0, land: true, drift, lock, sleep, reexec }));
  assert.equal(seen.length, 1);
  assert.equal(seen[0].cycle, 2);
  assert.equal(typeof seen[0].landingSince, 'string');
  assert.ok(!Number.isNaN(Date.parse(seen[0].landingSince)));
  for (const s of [atRelease, atReexec]) {
    assert.equal(s.phase, 'handoff');
    assert.equal(s.endedReason, 'handoff');
    assert.equal(s.cycle, 2);
    assert.equal(s.release, 'hornbook-0.0.1');
    assert.equal(s.landingSince, null);
    assert.equal(s.lastOutput.ref, LANDED);
  }
});

test('live landing: a one-cycle pump writes landingSince while its lane check runs, and the landing while its release runs', async () => {
  const dir = repo();
  const deferred = () => { let resolve; const p = new Promise((r) => { resolve = r; }); return { p, resolve }; };
  const checking = deferred(), checked = deferred(), releasing = deferred(), released = deferred();
  const lane = async (sub, tasks = []) => {
    if (sub === 'status') return { lane: null, steps: [] };
    if (sub === 'prep') return { ok: true, steps: tasks.map((task) => ({ task, reviewedHead: `${task}-head` })), missing: [], lines: [] };
    if (sub === 'check') { checking.resolve(); return checked.p; }
    if (sub === 'land') return { ok: true, tasks: ['DH-4'], integration: 'main', integrated: LANDED, lines: [] };
    throw new Error(`unknown lane command ${sub}`);
  };
  const io = { ...fakeIo({ verify: ['DH-4'], lane }), releaseOn: () => true, release: () => { releasing.resolve(); return released.p; } };
  const pumping = observePump(dir, ACTOR, options({ io, once: true, builds: 0, land: true }));
  await checking.p;
  const during = read(dir);
  assert.equal(during.phase, 'cycle');
  assert.equal(during.cycle, 1);
  assert.ok(!Number.isNaN(Date.parse(during.landingSince)), JSON.stringify(during));
  assert.equal(during.lastOutput, null);
  checked.resolve({ ok: true, lines: [] });
  await releasing.p;
  // Landed, and the release of what landed still runs: the output is out, and the landing is not over yet.
  const releasingNow = read(dir);
  assert.equal(releasingNow.phase, 'cycle');
  assert.equal(releasingNow.lastOutput.kind, 'landed');
  assert.equal(releasingNow.lastOutput.ref, LANDED);
  assert.equal(releasingNow.landingSince, during.landingSince);
  released.resolve([]);
  await pumping;
  const s = read(dir);
  assert.equal(s.phase, 'ended');
  assert.equal(s.landingSince, null);
  assert.equal(s.lastOutput.ref, LANDED);
});

test('shared and ignored: a pump in a linked worktree writes the primary checkout\'s file, which git status does not list', async () => {
  const main = repo(undefined, { commit: true });
  const linked = path.join(TEST_TMP, `linked-${n}`);
  assert.ok(git(main, 'worktree', 'add', '-q', '--detach', linked).ok);
  await observePump(linked, ACTOR, options({ io: fakeIo(), once: true }));
  assert.equal(read(main).phase, 'ended');
  assert.equal(fs.existsSync(path.join(linked, '.hornbook')), false);
  assert.equal(fs.existsSync(path.join(main, '.hornbook', '.gitignore')), false);
  for (const dir of [main, linked]) {
    const r = git(dir, 'status', '--porcelain', '--untracked-files=all');
    assert.ok(r.ok);
    assert.equal(r.stdout.split('\n').filter((l) => l.includes('monitor/')).length, 0, r.stdout);
  }
});

test('separate Git directories side by side keep a file each, and a worktree whose primary cannot be proven writes none', async () => {
  const meta = path.join(TEST_TMP, `meta-${++n}`);
  fs.mkdirSync(meta);
  const a = repo(`sgd-${n}/A`, { args: ['--separate-git-dir', path.join(meta, 'a.git')] });
  const b = repo(`sgd-${n}/B`, { args: ['--separate-git-dir', path.join(meta, 'b.git')] });
  await observePump(a, ACTOR, options({ io: fakeIo(), once: true }));
  await observePump(b, 'claude:other', options({ io: fakeIo(), once: true }));
  assert.equal(read(a).actor, ACTOR);
  assert.equal(read(b).actor, 'claude:other');
  assert.equal(fs.existsSync(path.join(TEST_TMP, `meta-${n}`, '.hornbook')), false);
  // A linked worktree outside its primary checkout: nothing ties it to A, so no file is written and the pump goes on.
  assert.ok(git(a, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'init').ok);
  const stray = path.join(TEST_TMP, `stray-${n}`);
  assert.ok(git(a, 'worktree', 'add', '-q', '--detach', stray).ok);
  const before = fs.readFileSync(statusFile(a));
  const warned = await stderrOf(() => observePump(stray, ACTOR, options({ io: fakeIo(), cycles: 2 })));
  assert.equal(warned.length, 1, warned.join(''));
  assert.match(warned[0], /status/);
  assert.deepEqual(fs.readFileSync(statusFile(a)), before);
  for (const dir of [stray, meta, path.dirname(meta)]) assert.equal(fs.existsSync(path.join(dir, '.hornbook', 'monitor')), false, dir);
});

// What fn writes to stderr, line by line, while it runs.
async function stderrOf(fn) {
  const lines = [];
  const write = process.stderr.write;
  process.stderr.write = (chunk) => { lines.push(String(chunk)); return true; };
  try { await fn(); } finally { process.stderr.write = write; }
  return lines;
}

test('a status write that fails is said once on stderr and never ends the pump', async () => {
  const dir = repo();
  fs.mkdirSync(path.join(dir, '.hornbook'));
  fs.writeFileSync(path.join(dir, '.hornbook', 'monitor'), 'not a folder');
  const warned = await stderrOf(() => observePump(dir, ACTOR, options({ io: fakeIo(), cycles: 3 })));
  assert.equal(warned.length, 1, warned.join(''));
});

test('refused lock: a second pump leaves the running pump\'s status file byte-identical', async () => {
  const dir = repo();
  await observePump(dir, ACTOR, options({ io: fakeIo(), once: true }));
  const before = fs.readFileSync(statusFile(dir));
  const refusal = new Error('a pump is already running for this project (process 1); one pump per project');
  await assert.rejects(observePump(dir, 'claude:second', options({ io: fakeIo(), once: true, lock: async () => { throw refusal; } })), refusal);
  assert.deepEqual(fs.readFileSync(statusFile(dir)), before);
});

test('lock address: while pumpLock holds the repository, its address answers with the holder\'s process id', async () => {
  const dir = repo();
  const release = await pumpLock(dir);
  try {
    const answer = await new Promise((resolve, reject) => {
      let got = '';
      const socket = net.createConnection(pumpLockAddress(dir));
      socket.on('data', (d) => { got += d; });
      socket.on('error', reject);
      socket.on('close', () => resolve(got));
    });
    assert.equal(answer, String(process.pid));
  } finally { await release(); }
});
