// DH-2711: Archon 0.20 names a run while it is pending and makes its workspace afterwards. A detached merge run keeps its
// base branch until it has ended, and one that failed at launch gives its task back once hb reports it.
import assert from 'node:assert/strict';
import cp, { spawnSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { git } from './backlog-helpers.mjs';
import { COORD, archon as archonBin, fixture, hb, integrate, journal, journalDir, runs, untilSupervisorsEnd, useArchon, verifies } from './integrate-helpers.mjs';
import { removeFolder } from './remove-folder.mjs';
import { engineHome } from '../src/archon-home.mjs';
import { readyIntegrations } from '../src/integrate.mjs';

const START = ['run', 'hornbook-integrate', '--task', 'DH-1', '--as', COORD];
const said = (r) => `${r.stdout}${r.stderr}`;
const bases = (p) => git(p.project, 'branch', '--list', 'hb/integrate-base/*', '--format=%(refname:short)').split('\n').filter(Boolean);

// Starts a merge run in the background; it is named and pending when this returns.
function start(p, archon) {
  const started = hb(p, START);
  assert.equal(started.status, 0, said(started));
  const [run] = runs(archon);
  assert.equal(run.status, 'pending');
  return run.id;
}

// Lets the stand-in go on to its workspace and returns once the run has ended.
async function letEnd(archon) {
  fs.writeFileSync(path.join(archon.state, 'late.go'), '');
  for (const end = performance.now() + 60000; runs(archon)[0].status === 'pending';) {
    assert.ok(performance.now() < end, 'the run never ended');
    await delay(25);
  }
}

// A merge run that failed at launch whatever hb did with its base branch: the test removes the branch while it is pending.
async function failedLaunch(p, archon) {
  const run = start(p, archon);
  for (const base of bases(p)) git(p.project, 'branch', '-D', base);
  await letEnd(archon);
  return run;
}

const reported = (r) => {
  assert.equal(r.status, 1, said(r));
  assert.match(said(r), /launch-failed: .*Could not create isolated workspace \(fatal: invalid reference: hb\/integrate-base\//);
  assert.match(said(r), /recorded in runs\.jsonl; hb deleted nothing/);
};

test('a detached start keeps its base branch until the engine has made the workspace', async () => {
  const p = fixture();
  const archon = useArchon(p, 'late');
  await untilSupervisorsEnd(archon, async () => {
    const run = start(p, archon);
    const pending = bases(p);
    await letEnd(archon);
    const waited = hb(p, ['run', '--wait', run, '--as', COORD]);
    assert.equal(waited.status, 0, said(waited));
    assert.deepEqual(pending, [journal(p, run).base], 'the base branch is there while the run is pending');
    assert.equal(verifies(p).length, 1);
    assert.deepEqual(bases(p), []);
  });
});

test('a failed launch closes its integration, so the task can be started again', async (t) => {
  for (const how of ['--wait', '--check']) await t.test(how, async () => {
    const p = fixture();
    const archon = useArchon(p, 'late');
    await untilSupervisorsEnd(archon, async () => {
      const run = await failedLaunch(p, archon);
      const report = hb(p, ['run', how, run, '--as', COORD]);
      reported(report);
      archon.mode('merge');
      const again = hb(p, START);
      assert.equal(again.status, 0, said(again));
      assert.ok(said(report).includes('hb run hornbook-integrate --task DH-1'), said(report));
      const { phase, refusal } = journal(p, run);
      assert.deepEqual([phase, refusal?.code], ['refused', 'closed']);
    });
  });
});

test('a failed launch is closed only by those who may close it', async () => {
  const p = fixture();
  const archon = useArchon(p, 'late');
  await untilSupervisorsEnd(archon, async () => {
    const run = await failedLaunch(p, archon);
    const report = hb(p, ['run', '--check', run, '--as', 'claude:other']);
    reported(report);
    assert.match(said(report), /integrate refused \[wrong-actor\]/);
    assert.match(said(report), new RegExp(`the coordinator or PO of DH-1; ${COORD} or they close it`));
    assert.equal(journal(p, run).phase, 'running');
    // The failure is recorded and the integration still open, as an older release left it: the next check frees the task.
    reported(hb(p, ['run', '--check', run, '--as', COORD]));
    assert.equal(journal(p, run).refusal?.code, 'closed');
  });
});

// A landing inside this process whose run goes on without hb, with its temp folder in memory where hb gives one (Linux).
// `adrift` runs the landing; `seen` is what is left of it, `finish` lets the run end and checks it with hb.
function adrift(t) {
  const p = fixture();
  const archon = useArchon(p, 'adrift');
  const at = (name) => path.join(archon.state, name);
  fs.mkdirSync(at('shm'));
  const env = { HB_TEST_MEMORY_TMP_ROOT: at('shm'), HB_TEST_DISK_FREE_BYTES: String(8e9) };
  Object.assign(process.env, env);
  t.after(() => { for (const name of Object.keys(env)) delete process.env[name]; });
  // The run's process is one that lives through the test and is not hb's own.
  fs.writeFileSync(at('owner.json'), JSON.stringify({ pid: process.ppid }));
  const owners = () => fs.readdirSync(at('shm'), { recursive: true }).filter((f) => path.basename(f) === 'owner.json')
    .map((f) => JSON.parse(fs.readFileSync(path.join(at('shm'), f), 'utf8')).pid);
  return {
    p, archon, at,
    silence: (on) => (on ? fs.writeFileSync(at('silent'), '') : fs.rmSync(at('silent'), { force: true })),
    seen: (run) => ({ phase: journal(p, run).phase, bases: bases(p), owners: owners() }),
    lands(run) {
      const checked = hb(p, ['run', '--check', run, '--as', COORD]);
      assert.equal(checked.status, 0, said(checked));
      assert.equal(verifies(p).length, 1);
      assert.deepEqual(bases(p), []);
    },
  };
}
const kept = (p, run, owner) => ({ phase: 'running', bases: [journal(p, run).base], owners: process.platform === 'linux' ? [owner] : [] });

test('an interrupted landing whose run goes on can be finished once that run has ended', async (t) => {
  for (const status of ['running', null]) await t.test(status ?? 'Archon gives no status', async (t) => {
    const a = adrift(t);
    const signals = new EventEmitter();
    const stopped = await integrate(a.p, COORD, { signals, onNamed: () => { a.silence(status === null); setImmediate(() => signals.emit('SIGTERM')); } });
    assert.deepEqual([stopped.status, stopped.verdict], [status, 'interrupted']);
    // Without an answer hb cannot name the run's process, so the folder keeps hb's own mark.
    assert.deepEqual(a.seen(stopped.run), kept(a.p, stopped.run, status ? process.ppid : process.pid));
    a.silence(false);
    // The run ends without the process hb started: the stand-in takes the same start up again and completes it.
    a.archon.mode('late');
    fs.writeFileSync(a.at('late.go'), '');
    const started = a.archon.argv().findLast(([sub]) => sub === 'run');
    const ended = spawnSync(archonBin, ['workflow', ...started], { cwd: a.p.project, encoding: 'utf8', windowsHide: true });
    assert.equal(ended.status, 0, ended.stderr);
    a.lands(stopped.run);
  });
});

test('a landing whose run gives no status at its normal end can be finished once Archon answers', async (t) => {
  const a = adrift(t);
  let run;
  await assert.rejects(integrate(a.p, COORD, { onNamed: (id) => { run = id; a.silence(true); fs.writeFileSync(a.at('late.go'), ''); } }));
  a.silence(false);
  assert.deepEqual(a.seen(run), kept(a.p, run, process.pid));
  a.lands(run);
});

// DH-3159: a landing hb was stopped in, whose run ends without provenance.json or is gone from every Archon home.
async function cutOff(t) {
  const a = adrift(t);
  const signals = new EventEmitter();
  const { run } = await integrate(a.p, COORD, { signals, onNamed: () => setImmediate(() => signals.emit('SIGTERM')) });
  // The home a real engine makes for the run it starts.
  fs.mkdirSync(engineHome(path.basename(path.dirname(archonBin))), { recursive: true });
  const file = path.join(journalDir(a.p), `${run}.json`);
  const read = () => fs.readFileSync(file, 'utf8');
  const saved = read(), { base } = journal(a.p, run);
  assert.deepEqual([JSON.parse(saved).phase, bases(a.p)], ['running', [base]]);
  return {
    ...a, run, base, file,
    // What Archon says of the run from now on: a status, or null once it no longer holds it. The next run gets its own id.
    engine(status) {
      const db = JSON.parse(fs.readFileSync(a.at('db.json'), 'utf8'));
      const { [run]: detail = db.kept, ...details } = db.details;
      fs.writeFileSync(a.at('db.json'), JSON.stringify({ n: 1, kept: detail, runs: status ? [{ ...db.runs[0], status }] : [], details: status ? { ...details, [run]: { ...detail, status } } : details }));
    },
    say: (...args) => hb(a.p, ['run', ...args]),
    // The run's own record, as the stand-in writes it or, with `cut`, as a stopped write leaves it.
    record(cut = false) {
      const { release, lockFingerprint, builder } = JSON.parse(fs.readFileSync(path.join(a.p.project, '.harness/active.json'), 'utf8'));
      const { message, target } = JSON.parse(saved), dir = a.at(`arch/artifacts/runs/${run}`);
      const text = JSON.stringify({ run, workflow: 'hornbook-integrate', task: message, release, lockFingerprint, builder, baseline: target });
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'provenance.json'), cut ? text.slice(0, 40) : text);
    },
    // The journal as another moment left it, with its base branch.
    journalAt(change) {
      fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(saved), ...change }));
      if (!bases(a.p).length) git(a.p.project, 'branch', base, JSON.parse(saved).target);
      return read();
    },
    unchanged(before, why) { assert.equal(read(), before, why); assert.deepEqual(bases(a.p), [base], why); },
    // The task is free: a new landing starts and lands.
    async landsAnew() {
      assert.deepEqual(bases(a.p), []);
      a.archon.mode('merge');
      assert.equal((await integrate(a.p)).verdict, 'passed');
      assert.equal(verifies(a.p).length, 1);
    },
  };
}
const FORGOTTEN = /no engine home knows run 00000000-0000-4000-8000-000000000001/;
const closing = (run) => `hb run --check ${run} --close --as ${COORD}`;

test('an interrupted landing whose run ended without its own record is finished by the command hb names', async (t) => {
  const check = [['--check'], 1, 'run-failed'], wait = [['--wait'], 1, 'run-failed'], close = [['--check', '--close'], 0, 'closed'];
  // The commit the landing was pinned to is gone, or the hb of the release it started on is not here.
  const gone = (a) => a.journalAt({ target: 'd'.repeat(40) });
  const otherHb = (a) => {
    const { project } = a.p, active = path.join(project, '.harness/active.json');
    git(project, 'checkout', '-q', '--detach');
    fs.writeFileSync(active, JSON.stringify({ ...JSON.parse(fs.readFileSync(active, 'utf8')), builder: { revision: 'e'.repeat(40), fingerprint: 'e'.repeat(64) } }));
    git(project, 'commit', '-qam', 'an activation by another hb');
    const target = git(project, 'rev-parse', 'HEAD');
    git(project, 'checkout', '-q', 'main');
    a.journalAt({ target });
  };
  for (const [[args, status, code], why, set] of [
    [check], [wait], [close],
    [check, 'its record was cut off', (a) => a.record(true)], [wait, 'its record was cut off', (a) => a.record(true)],
    [check, 'its target commit is gone', gone], [wait, 'its target commit is gone', gone], [close, 'its target commit is gone', gone],
    [check, 'the hb of its release is not here', otherHb], [close, 'the hb of its release is not here', otherHb],
  ]) await t.test([args.join(' '), why].filter(Boolean).join(': '), async (t) => {
    const a = await cutOff(t);
    set?.(a);
    a.engine('failed');
    const r = a.say(args[0], a.run, ...args.slice(1), '--as', COORD);
    assert.deepEqual([r.status, journal(a.p, a.run).refusal?.code], [status, code], said(r));
    await a.landsAnew();
  });

  await t.test('a run that completed goes to the hb of its release, with a missing or a cut-off record', async (t) => {
    const a = await cutOff(t);
    otherHb(a);
    a.engine('completed');
    const before = a.journalAt({ target: journal(a.p, a.run).target });
    for (const cut of [false, true]) {
      if (cut) a.record(true);
      const r = a.say('--check', a.run, '--as', COORD);
      assert.equal(r.status, 1, said(r));
      assert.match(said(r), /recorded revision e{40} is unavailable .*hb host import/);
      a.unchanged(before, `cut off: ${cut}`);
    }
    // The command that brings that hb here answers with a refusal of its own, also beside --close.
    const brought = hb(a.p, ['host', 'import', '--check', a.run, '--close']);
    assert.equal(brought.status, 1, said(brought));
    assert.doesNotMatch(said(brought), /Cannot read properties/);
  });

  await t.test('from its update intent on, or under another release, the missing record keeps its refusal', async (t) => {
    const a = await cutOff(t);
    a.engine('failed');
    for (const change of [{ phase: 'intent' }, { phase: 'refused', refusal: { code: 'push-failed', kind: 'retry', from: 'intent' } }, { release: 'another' }]) {
      const before = a.journalAt(change);
      const r = a.say('--check', a.run, '--as', COORD);
      assert.equal(r.status, 1, said(r));
      assert.match(said(r), /has no readable provenance; restore its recorded artifacts/);
      a.unchanged(before, JSON.stringify(change));
    }
  });
});

test('a refused landing whose run is paused names the command that ends the run', async (t) => {
  const a = await cutOff(t);
  a.engine('paused');
  const ends = `hb run --cancel ${a.run} --as ${COORD}`;
  for (const record of [false, true]) for (const args of [['--check'], ['--wait'], ['--check', '--close']]) await t.test(`${args.join(' ')}, ${record ? 'with' : 'without'} its own record`, () => {
    if (record) a.record();
    a.journalAt({ phase: 'refused', refusal: { code: 'wrong-actor', kind: 'retry', from: 'running' } });
    const r = a.say(args[0], a.run, ...args.slice(1), '--as', COORD);
    assert.equal(r.status, 1, said(r));
    assert.ok(said(r).includes(ends), said(r));
    assert.deepEqual(bases(a.p), [a.base]);
  });
  // That command does not send the person back to the check: it names Archon's own way to give the run up.
  const cancel = a.say('--cancel', a.run, '--as', COORD);
  assert.match(said(cancel), new RegExp(`workflow abandon .*${a.run}`));
  assert.ok(!said(cancel).includes(`hb run --check ${a.run} --as`), said(cancel));
});

test('a landing whose run no engine home knows is closed by the command hb names, and only by that', async (t) => {
  await t.test('before its update intent', async (t) => {
    const a = await cutOff(t);
    a.engine(null);
    const before = a.journalAt({});
    for (const how of ['--check', '--wait']) {
      const r = a.say(how, a.run, '--as', COORD);
      assert.equal(r.status, 1, said(r));
      assert.match(said(r), FORGOTTEN);
      assert.ok(said(r).includes(closing(a.run)), said(r));
      a.unchanged(before, how);
    }
    const other = a.say('--check', a.run, '--close', '--as', 'claude:other');
    assert.match(said(other), /integrate refused \[wrong-actor\]/);
    a.unchanged(before, 'another actor');
    const closed = a.say('--check', a.run, '--close', '--as', COORD);
    assert.equal(closed.status, 0, said(closed));
    assert.equal(journal(a.p, a.run).refusal?.code, 'closed');
    await a.landsAnew();
  });

  await t.test('from its update intent on hb sends the coordinator to the target branch', async (t) => {
    const a = await cutOff(t);
    a.engine(null);
    const before = a.journalAt({ phase: 'intent', candidate: 'c'.repeat(40) });
    for (const how of ['--check', '--wait']) {
      const r = a.say(how, a.run, '--as', COORD);
      assert.equal(r.status, 1, said(r));
      assert.match(said(r), FORGOTTEN);
      assert.match(said(r), /main may already hold the landing.*c{40}/);
      assert.doesNotMatch(said(r), /--close/);
    }
    assert.match(said(a.say('--check', a.run, '--close', '--as', COORD)), /integrate refused \[close-refused\]/);
    a.unchanged(before);
  });
});

test('an engine home that gives no answer keeps a landing no other home knows', async (t) => {
  const a = await cutOff(t);
  a.engine(null);
  const before = a.journalAt({});
  const base = process.env.ARCHON_HOME;
  const second = path.join(base, 'hornbook-engines/second'), elsewhere = path.join(a.archon.state, 'elsewhere');
  const engine = path.join(path.dirname(path.dirname(archonBin)), 'second');
  const log = path.join(a.p.project, '.harness/runs.jsonl'), lines = fs.readFileSync(log, 'utf8');
  const without = (home) => { fs.mkdirSync(home, { recursive: true }); fs.writeFileSync(path.join(home, 'archon.db'), ''); };
  const undo = () => { for (const dir of [second, engine]) removeFolder(dir); fs.rmSync(path.join(base, 'archon.db'), { force: true }); fs.writeFileSync(log, lines); a.silence(false); };
  t.after(undo);
  for (const [why, home, set] of [
    ['its engine is silent', second, () => {
      fs.mkdirSync(second, { recursive: true });
      fs.cpSync(path.dirname(archonBin), engine, { recursive: true });
      fs.writeFileSync(a.at('silent'), second);
    }],
    ['it holds a database and its engine is not installed', base, () => without(base)],
    ['the home the launch recorded holds a database and its engine is not installed', elsewhere, () => {
      without(elsewhere);
      fs.appendFileSync(log, `${JSON.stringify({ launch: 'later', run: a.run, archonHome: elsewhere })}\n`);
    }],
    // The line runWorkflow writes for a landing hb deliver starts names no launch.
    ['the home a foreground launch recorded holds a database and its engine is not installed', elsewhere, () => {
      without(elsewhere);
      fs.appendFileSync(log, `${JSON.stringify({ run: a.run, workflow: 'hornbook-integrate', task: 'DH-1', quotaDomain: null, archonHome: elsewhere })}\n`);
    }],
  ]) await t.test(why, () => {
    set();
    try {
      for (const args of [['--close'], []]) {
        const r = a.say('--check', a.run, ...args, '--as', COORD);
        assert.equal(r.status, 1, said(r));
        assert.doesNotMatch(said(r), FORGOTTEN);
        if (args.length) assert.ok(said(r).includes(home), said(r));
        a.unchanged(before, why);
      }
    } finally { undo(); }
  });
});

test('an upgrade closes a refused landing with its base branch, unless its run may still go on', async (t) => {
  const a = await cutOff(t);
  const refused = { phase: 'refused', refusal: { code: 'wrong-actor', kind: 'retry', from: 'running' } };
  for (const [why, status, change, open, left] of [
    ['its run ended', 'failed', refused, false, false],
    ['no engine home knows its run', null, refused, false, false],
    ['its run goes on', 'running', refused, true, true],
    ['its run is paused', 'paused', refused, true, true],
    ['Archon gives no answer', 'silent', refused, false, true],
    ['it names no run', 'failed', { ...refused, run: undefined }, false, true],
  ]) await t.test(why, () => {
    a.silence(status === 'silent');
    a.engine(status === 'silent' ? 'failed' : status);
    a.journalAt(change);
    const lines = readyIntegrations(a.p.project);
    assert.equal(lines.length, 1, lines.join('\n'));
    assert.equal(journal(a.p, a.run).refusal.code, open ? 'wrong-actor' : 'closed');
    assert.deepEqual(bases(a.p), left ? [a.base] : []);
    assert.equal(lines[0].includes(`hb run --check ${a.run} --as ${COORD}`), open, lines[0]);
    assert.equal(lines[0].includes(`git branch -D ${a.base}`), left && !open, lines[0]);
    assert.equal(lines[0].includes(`hb run --cancel ${a.run} --as ${COORD}`), status === 'paused', lines[0]);
  });

  await t.test('a home that needs 15 seconds for its answer keeps the landing of a run that goes on', () => {
    a.engine('running');
    const before = a.journalAt(refused);
    const original = cp.spawnSync;
    // No time passes: a question with a shorter limit ends as that limit would end it.
    cp.spawnSync = function (command, args, options) {
      return args.includes('get') && options.timeout < 15000 ? { status: null, signal: 'SIGKILL', stdout: '', stderr: '', error: new Error('ETIMEDOUT') } : original.call(this, command, args, options);
    };
    syncBuiltinESMExports();
    try { readyIntegrations(a.p.project); } finally { cp.spawnSync = original; syncBuiltinESMExports(); }
    a.unchanged(before);
  });

  // Two landings of one home that gives no answer: it is asked once.
  const second = { ...refused, run: '00000000-0000-4000-8000-000000000002', launch: 'second', base: 'hb/integrate-base/second' };
  const sweep = (options) => {
    a.engine('failed');
    const other = a.journalAt(second);
    fs.writeFileSync(path.join(journalDir(a.p), `${second.run}.json`), other);
    git(a.p.project, 'branch', '-f', second.base, 'main');
    a.journalAt(refused);
    const asked = () => a.archon.argv().filter(([sub]) => sub === 'get').length, before = asked();
    assert.equal(readyIntegrations(a.p.project, options).length, 2);
    assert.deepEqual(bases(a.p).sort(), [a.base, second.base].sort(), 'a home without an answer proves nothing');
    return asked() - before;
  };
  await t.test('a home that gives no answer is asked once in a sweep', () => {
    a.silence(true);
    try { assert.equal(sweep(), 1); } finally { a.silence(false); }
  });
  await t.test('a home that hangs is left after the limit of the sweep', () => {
    fs.writeFileSync(a.at('slow'), '');
    try { sweep({ timeout: 300 }); } finally { fs.rmSync(a.at('slow')); }
  });
});
