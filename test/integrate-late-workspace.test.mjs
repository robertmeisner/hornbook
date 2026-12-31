// DH-2711: Archon 0.20 names a run while it is pending and makes its workspace afterwards. A detached merge run keeps its
// base branch until it has ended, and one that failed at launch gives its task back once hb reports it.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { git } from './backlog-helpers.mjs';
import { COORD, archon as archonBin, fixture, hb, integrate, journal, runs, untilSupervisorsEnd, useArchon, verifies } from './integrate-helpers.mjs';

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
