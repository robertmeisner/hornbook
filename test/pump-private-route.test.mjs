// DH-2616: a pump with a cycle limit on a private workflow route. One plain project is set up through the CLI
// (private-project-fixture.mjs) and copied per case. Its public origin refuses and logs every push, and so does the
// other private repository a case repoints to. The stand-in Archon answers every run, so no agent or network is used.
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { git, makeReady, refine } from './backlog-helpers.mjs';
import { useArchon } from './integrate-helpers.mjs';
import { configure, COORD, HB, hb, ok, plainProject, publicPushes, publicRefs, REMOTE, ROOT, saveSetup } from './private-project-fixture.mjs';
import { gateWorkflow } from './release-fixture.mjs';
import { appendRunsLine, journalLines } from '../src/verdict-recording.mjs';
import { builderIdentity } from '../src/build.mjs';
import { importHost } from '../src/host.mjs';
import { statePath, stateRel } from '../src/names.mjs';
import { probePump } from '../src/pump-monitor.mjs';
import { treeHash, walk } from '../src/util.mjs';
import { git as routeGit } from '../components/backlog/lib/ledger.mjs';

// The pump here stands for a coordinator's, not a workflow node's, so a run's marks from the launching shell stay out.
for (const name of ['HB_READONLY', 'HB_PROJECT', 'HB_INTEGRATION_BRANCH', 'HB_PUMP_ROUTE', 'HB_ACTOR']) delete process.env[name];
Object.assign(process.env, { HB_HEAVY_CHECKS: '0', HB_TEST_CHECK_GRACE_MS: '0' });

const needs = (r) => `${r.stdout}\n${r.stderr}`.split('\n').filter((l) => l.includes('NEEDS COORDINATOR:'));
const recordOf = (s) => statePath(s.project, 'monitor/pump-route.json');
const setUrl = (s, repo) => git(s.project, 'remote', 'set-url', REMOTE, repo);
const denying = (repo, log) => fs.writeFileSync(path.join(repo, 'hooks/pre-receive'), `#!/bin/sh\ncat >> "${log}"\nexit 1\n`, { mode: 0o755 });
// `what` is a text, or a function that says at the limit what is still missing.
async function until(what, done, ms = 90000) {
  for (const end = performance.now() + ms; !(await done());) {
    if (performance.now() >= end) assert.fail(`timed out waiting for ${typeof what === 'function' ? what() : what}`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

const runLogs = (s) => fs.readdirSync(statePath(s.project)).filter((f) => /^last-run-.*\.log$/.test(f)).map((name) => ({ name, text: fs.readFileSync(statePath(s.project, name), 'utf8') }));
// The runs a case still waits for: its folder, the supervisors still counted and how each run log ends (DH-2787).
const openRuns = (s) => [`the runs of a case to end: case ${path.basename(s.root)}, supervisor pid ${s.archon.running().map((r) => r.pid).join(', ') || 'none'}`,
  ...runLogs(s).map(({ name, text }) => `${name} ends with:\n${text.trimEnd().split('\n').slice(-10).join('\n')}`)].join('\n');

// hb in a case's own copy, without blocking the other cases.
const run = (s, ...args) => new Promise((resolve) => {
  const child = spawn(process.execPath, [HB, ...args, '--project', s.project], { cwd: s.project, env: s.env, windowsHide: true });
  let stdout = '', stderr = '';
  child.stdout.on('data', (d) => { stdout += d; });
  child.stderr.on('data', (d) => { stderr += d; });
  child.on('close', (status) => resolve({ status, stdout, stderr }));
});
const pump = (s, ...args) => run(s, 'pump', '--as', COORD, ...args);

let base, one, holdRun; // one: the project while SHOP-1 is its only task
const copies = [];
before(() => {
  const s = plainProject();
  useArchon(s);
  // Keeps the stand-in Archon of a run at its exit while $FAKE_ARCHON_STATE/run.hold exists, so a case can change the
  // remote before the run's result is recorded.
  holdRun = path.join(s.root, 'hold-run.cjs');
  fs.writeFileSync(holdRun, `const fs = require('fs'), hold = require('path').join(process.env.FAKE_ARCHON_STATE ?? '.', 'run.hold');
if (/[\\\\/]tools[\\\\/]archon[\\\\/]/.test(process.execPath)) {
  if (process.argv.includes('run') && process.env.HB_PUMP_ROUTE) fs.writeFileSync(hold + '.leak', '');
  if (process.argv.includes('run')) {
    // The stand-in keeps its runs in one file, so overlapping starts take turns.
    const turn = hold + '.turn', wait = () => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
    for (let i = 0; i < 1200; i++) { try { fs.mkdirSync(turn); break; } catch { wait(); } }
    process.on('exit', () => {
      fs.rmdirSync(turn);
      // 15 minutes, longer than any single wait of this file.
      for (let i = 0; i < 18000 && fs.existsSync(hold); i++) wait();
    });
  }
}
`);
  importHost(ROOT, builderIdentity(), { HB_HOME: process.env.HB_HOME });
  ok(hb(s, ['init', '--as', COORD]));
  configure(s);
  const file = path.join(s.project, 'hornbook.json');
  const claude = path.join(s.root, 'claude-work');
  fs.mkdirSync(claude);
  fs.writeFileSync(path.join(claude, '.credentials.json'), JSON.stringify({ claudeAiOauth: { accessToken: 'synthetic' } }));
  fs.writeFileSync(path.join(claude, '.claude.json'), JSON.stringify({ numStartups: 1, oauthAccount: { accountUuid: 'synthetic-account' } }));
  const providerProfiles = { profiles: { work: { mapping: { default: 'claude/sonnet high' }, accounts: { claude: { claudeConfigDir: claude } } } }, allowed: ['work'] };
  fs.writeFileSync(file, `${JSON.stringify({ ...JSON.parse(fs.readFileSync(file, 'utf8')), providerProfiles }, null, 2)}\n`);
  // A profile's steps are named without their review round, which the legacy review step carries in its id.
  const flow = path.join(s.project, 'flows/hornbook-task/hornbook-task.yaml');
  fs.writeFileSync(flow, fs.readFileSync(flow, 'utf8').replace('  - id: review-r1', '  - id: review'));
  // The pump checks its profile against every workflow it may start, so the project ships those too.
  for (const name of ['hornbook-groom', 'hornbook-adjudicate']) {
    fs.mkdirSync(path.join(s.project, 'flows', name));
    fs.writeFileSync(path.join(s.project, 'flows', name, `${name}.yaml`), gateWorkflow(['provenance'], { name, body: '  - id: draft\n    context: fresh\n    prompt: draft\n' }));
  }
  git(s.project, 'add', 'flows');
  git(s.project, 'commit', '-qm', 'The workflows the pump starts');
  git(s.project, 'push', '-q', REMOTE, 'main');
  saveSetup(s, ok(hb(s, ['apply', '--as', COORD])).stdout, 'Set up Hornbook');
  for (const id of ['SHOP-1', 'SHOP-2', 'SHOP-3']) {
    ok(hb(s, ['task', 'new', `Task ${id}`, '--as', COORD]));
    refine(s.project, id, COORD);
    if (id !== 'SHOP-3') makeReady(s.project, id);
    if (id === 'SHOP-1') one = duplicate(s, path.join(s.root, 'one'));
  }
  base = s;
});
after(async () => { for (const s of copies) { s.go(); await until(() => openRuns(s), () => !s.archon.running().length); } });

// The project and its two repositories in another folder, without the backlog folder: its older guard could hide a
// missing route check.
function duplicate(from, root) {
  const at = (p) => path.join(root, path.relative(from.root, p));
  for (const dir of [from.project, from.publicRepo, from.privateRepo]) fs.cpSync(dir, at(dir), { recursive: true });
  const s = { root, project: at(from.project), publicRepo: at(from.publicRepo), privateRepo: at(from.privateRepo), log: at(from.log), trace: at(from.trace) };
  for (const dir of ['backlog', '.git/worktrees/backlog']) fs.rmSync(path.join(s.project, dir), { recursive: true, force: true });
  git(s.project, 'remote', 'set-url', 'origin', s.publicRepo);
  setUrl(s, s.privateRepo);
  return s;
}

// A case's own copy, with a third repository it can repoint to.
function copy(name, from = base) {
  const s = duplicate(from, path.join(base.root, name));
  s.other = path.join(s.root, 'other.git');
  fs.cpSync(s.privateRepo, s.other, { recursive: true });
  denying(s.publicRepo, s.log);
  denying(s.other, s.log);
  s.archon = useArchon(s);
  s.env = { ...process.env, GIT_TRACE: s.trace, NODE_OPTIONS: `--require="${holdRun.replaceAll('\\', '/')}" ${process.env.NODE_OPTIONS}` };
  const hold = path.join(s.archon.state, 'run.hold');
  s.hold = () => fs.writeFileSync(hold, '');
  s.go = () => fs.rmSync(hold, { force: true });
  s.starts = () => s.archon.argv().filter((a) => a.includes('run') && a.some((x) => /^hornbook-/.test(x)));
  s.startsOf = (id) => s.starts().filter((a) => a.join(' ').includes(id)).length;
  s.ended = () => until(() => openRuns(s), () => s.archon.supervisors().length && !s.archon.running().length);
  // Each run's supervisor said why it kept the result back; a refusal for any other reason would hide a missing route check.
  s.keptBack = (n) => {
    const logs = runLogs(s);
    assert.equal(logs.length, n);
    for (const { text } of logs) assert.match(text, /recording run \S+ was refused: .*is not the private workflow route this pump was started on/);
  };
  const refs = [publicRefs(s), publicRefs({ publicRepo: s.other })];
  // Neither the public repository nor the other destination was sent anything, and nothing said or kept holds an address.
  s.untouched = (...answers) => {
    assert.deepEqual(publicPushes(s), [], 'no push to the public repository');
    assert.equal(fs.existsSync(s.log), false, 'no other repository received anything');
    assert.deepEqual([publicRefs(s), publicRefs({ publicRepo: s.other })], refs);
    assert.equal(fs.existsSync(`${hold}.leak`), false, 'a run never sees the key');
    const kept = fs.existsSync(recordOf(s)) ? fs.readFileSync(recordOf(s), 'utf8') : '';
    for (const text of [kept, ...answers.map((r) => r.stdout + r.stderr)]) for (const repo of [s.publicRepo, s.privateRepo, s.other]) assert.ok(!text.includes(repo), `an address was shown: ${text}`);
  };
  copies.push(s);
  return s;
}
const MARKER = /^export const FIXED_ROUTE = .*$/m;
// Records the active release as built by a retained hb version from before the fixed-route marker.
function olderHost(s) {
  const dir = path.join(s.root, 'older-host');
  for (const sub of ['bin', 'src', 'components/backlog/lib']) fs.cpSync(path.join(ROOT, sub), path.join(dir, sub), { recursive: true });
  fs.copyFileSync(path.join(ROOT, 'package.json'), path.join(dir, 'package.json'));
  const remotes = path.join(dir, 'components/backlog/lib/remotes.mjs');
  fs.writeFileSync(remotes, fs.readFileSync(remotes, 'utf8').replace(MARKER, ''));
  const builder = { hostFingerprint: treeHash(dir, walk(dir)) };
  importHost(dir, builder, { HB_HOME: process.env.HB_HOME });
  const file = statePath(s.project, 'active.json');
  fs.writeFileSync(file, `${JSON.stringify({ ...JSON.parse(fs.readFileSync(file, 'utf8')), builder }, null, 2)}\n`);
  git(s.project, 'commit', '-qm', 'recorded as built by the older host', '--', stateRel(s.project, 'active.json'));
}
const ledger = (s) => git(s.privateRepo, 'rev-parse', 'hb/backlog');
const dropRoute = (s) => {
  const file = path.join(s.project, 'hornbook.json');
  const { workflowRemote: _, ...rest } = JSON.parse(fs.readFileSync(file, 'utf8'));
  fs.writeFileSync(file, `${JSON.stringify(rest, null, 2)}\n`);
};

describe('hb pump on a private workflow route', { concurrency: true }, () => {
  test('bounded cycle', async () => {
    const s = copy('bounded', one);
    s.hold();
    const r = await pump(s, '--once', '--builds', '1', '--grooms', '0', '--profile', 'work');
    ok(r);
    assert.match(r.stdout, /build of SHOP-1 started: run \S+ with effort: high \(profile work\)$/m);
    assert.match(r.stdout, /pump ended after its limit of 1 cycle,/);
    assert.deepEqual([s.starts().length, s.startsOf('SHOP-1')], [1, 1]);
    assert.match(fs.readFileSync(s.trace, 'utf8'), /receive-pack/, 'the trace sees the pushes');
    s.untouched(r);
    // The build ends after workflowRemote was removed, so origin is the route now: its result must not go there.
    dropRoute(s);
    s.go();
    await s.ended();
    s.keptBack(1);
    s.untouched();
  });

  test('detached start', async () => {
    const s = copy('detached');
    // WSL can reparent the detached pump under a relay that looks like an agent session.
    Object.assign(s.env, { HB_PROC_ROOT: s.root, HB_PROC_START: '1' });
    s.hold();
    const r = await pump(s, '--cycles', '1', '--builds', '1', '--grooms', '1', '--profile', 'work', '--detach');
    ok(r);
    const pid = Number(/^pump started \(process (\d+)\)/m.exec(r.stdout)?.[1]);
    assert.ok(pid, r.stdout);
    let log;
    try {
      log = statePath(s.project, 'monitor/pump.log');
      await until('the detached pump to end', async () => !(await probePump(s.project)), 600000);
    } catch (e) { try { process.kill(pid); } catch { /* already gone */ } throw e; }
    const text = fs.readFileSync(log, 'utf8');
    assert.match(text, /pump ended after/);
    assert.match(text, /build of SHOP-1 started: run /);
    assert.match(text, /groom of SHOP-3 started: run /);
    assert.deepEqual([s.starts().length, s.startsOf('SHOP-1'), s.startsOf('SHOP-3')], [2, 1, 1]);
    s.untouched({ stdout: text, stderr: '' });
    // The build and the groom end after the remote was repointed: their results must not follow it.
    setUrl(s, s.other);
    s.go();
    await s.ended();
    s.keptBack(2);
    s.untouched();
  });

  describe('changed after admission, then a restart', { concurrency: false }, () => {
    let s;
    test('changed after admission', async () => {
      s = copy('changed');
      // The private repository repoints the remote as it takes the first claim, so before the claimed build can start.
      const hook = path.join(s.privateRepo, 'hooks/post-receive');
      fs.writeFileSync(hook, `#!/bin/sh
git log -1 --format=%s hb/backlog | grep -q 'claims SHOP-' || exit 0
env -i PATH="$PATH" git -C "${s.project}" remote set-url ${REMOTE} "${s.other}"
`, { mode: 0o755 });
      const r = await pump(s, '--cycles', '2', '--builds', '2', '--grooms', '0', '--profile', 'work');
      fs.rmSync(hook);
      assert.equal(r.status, 1, `${r.stderr}\n${r.stdout}`);
      assert.equal(needs(r).length, 1, r.stdout);
      assert.match(needs(r)[0], /SHOP-1.*SHOP-2.*the pump stopped.*hb-private.*Restore the hb-private remote.*start the same pump again from this checkout/);
      assert.equal(s.starts().length, 0);
      assert.match(git(s.privateRepo, 'log', '--format=%s', 'hb/backlog'), /claims SHOP-1/);
      s.untouched(r);
    });

    test('restart', async () => {
      const at = ledger(s);
      const refusedPump = async (why) => {
        const r = await pump(s, '--once', '--grooms', '0', '--profile', 'work');
        assert.equal(r.status, 1, r.stdout);
        assert.match(r.stderr, why);
        assert.match(r.stderr, /Unfinished tasks: SHOP-1, SHOP-2\./);
        assert.deepEqual([s.starts().length, ledger(s)], [0, at]);
        s.untouched(r);
      };
      await refusedPump(/hb-private leads to another repository now/);
      const file = path.join(s.project, 'hornbook.json');
      const manifest = fs.readFileSync(file, 'utf8');
      dropRoute(s);
      await refusedPump(/the route is origin now/);
      fs.writeFileSync(file, manifest);
      setUrl(s, s.privateRepo);
      const r = await pump(s, '--once', '--builds', '2', '--grooms', '0', '--profile', 'work');
      ok(r);
      assert.deepEqual([s.starts().length, s.startsOf('SHOP-1'), s.startsOf('SHOP-2')], [2, 1, 1]);
      s.untouched(r);
    });
  });

  test('still refused', async () => {
    const s = copy('refused', one);
    const at = ledger(s);
    const refusal = async (why, ...args) => {
      const r = await pump(s, ...args);
      assert.equal(r.status, 1, r.stdout);
      assert.match(r.stderr, why);
      assert.match(r.stderr, /hb pump --as claude:coord --detach/, 'it names the supported command');
      assert.match(r.stderr, /Nothing was written or started/);
      assert.deepEqual([s.starts().length, ledger(s), fs.existsSync(recordOf(s))], [0, at, false]);
      s.untouched(r);
    };
    await Promise.all([
      refusal(/hb pump --land is unavailable on the private workflow route hb-private.*by hand: hb lane prep/, '--land', '--lane', '2'),
      refusal(/hb pump --continuous is unavailable on the private workflow route hb-private.*start it again by hand/, '--continuous'),
    ]);
    // A release whose task script would ignore the key, and an hb version that would, get no pump command either.
    const script = statePath(s.project, 'bin/lib/remotes.mjs');
    const text = fs.readFileSync(script, 'utf8');
    fs.writeFileSync(script, text.replace(MARKER, ''));
    await refusal(/the active release cannot bind a pump to the private workflow route hb-private.*hb upgrade --bump patch/, '--once');
    fs.writeFileSync(script, text);
    olderHost(s);
    await refusal(/the active release cannot bind a pump to the private workflow route hb-private.*hb run hornbook-task --task <id>/, '--once');
    const { resolveWorkflowRoute, workflowConfig } = await import('../components/backlog/lib/remotes.mjs');
    const { key } = resolveWorkflowRoute(s.project, workflowConfig(s.project, routeGit), routeGit);
    const handed = await run({ ...s, env: { ...s.env, HB_PUMP_ROUTE: key } }, 'run', 'hornbook-task', '--task', 'SHOP-1', '--as', COORD);
    assert.equal(handed.status, 1, handed.stdout);
    assert.match(handed.stderr, /cannot check the private workflow route a pump is bound to; run the command by hand/);
    assert.equal(s.starts().length, 0);
    s.untouched(handed);
  });

  test('brief', async () => {
    const s = copy('brief', one);
    const brief = ok(await run(s, 'brief', '--as', COORD));
    assert.doesNotMatch(brief.stdout, /hb pump [^\n]*--land/);
    assert.match(brief.stdout, /by hand/);
    const printed = /(hb pump --as claude:coord --once)/.exec(brief.stdout)?.[1];
    assert.ok(printed, brief.stdout);
    const r = ok(await run(s, ...printed.split(' ').slice(1)));
    assert.match(r.stdout, /pump ended after its limit of 1 cycle,/);
    s.untouched(brief, r);
  });
});

// The same pump in this process, on the real route and a stand-in for everything it writes and starts.
test('variants of a changed route', async (t) => {
  const { admitPump } = await import('../src/pump-route.mjs');
  const { pump: runPump } = await import('../src/pump.mjs');
  const s = copy('variants', one);
  t.after(() => { delete process.env.HB_PUMP_ROUTE; });
  // `on` maps a call of the pump to a change made as that call answers.
  async function inProcess({ on = {}, runs = [], check, cycles = 2, pump: started = runPump, io: more, ...options } = {}) {
    fs.rmSync(recordOf(s), { force: true });
    delete process.env.HB_PUMP_ROUTE;
    let open;
    const calls = [], said = [], ready = ['SHOP-1', 'SHOP-2'];
    const answer = (call, out) => { calls.push(call); on[call]?.(); return out; };
    const io = {
      runs: () => runs.map((r) => ({ ...r })), recorded: () => new Map(), decision: () => ({ decision: false }),
      check: (id) => { calls.push(`check ${id}`); return check(id); },
      propose: (n) => answer('propose', { ids: ready.slice(0, n), free: n }),
      claim: (id) => { ready.splice(ready.indexOf(id), 1); return answer(`claim ${id}`, `receipt-${id}`); },
      start: (workflow, id) => { runs.push({ id: `run-${id}`, workflow, task: id, status: 'running', stale: false, live: true, started: 0, ended: 0 }); return answer(`start ${id}`, { run: `run-${id}` }); },
      roles: () => ({ coordinator: COORD, po: COORD }), refining: () => [], status: () => ({ stage: 'READY', condition: null }),
      brief: () => ({ claims: [], decisions: [], next: [] }), running: () => [], launches: () => ({ tasks: [], unnamed: [] }), max: () => 2,
      requests: (list) => { open = list.open; }, ...more,
    };
    const route = admitPump(s.project, { cycles }, COORD, () => ROOT);
    const result = await started(s.project, COORD, { builds: 2, grooms: 0, cycles, io, route, lock: () => () => {}, env: {}, say: (l) => said.push(l), sleep: async () => {}, drift: () => null, ...options });
    return { calls, said, open, result, writes: calls.filter((c) => c !== 'propose'), asks: said.filter((l) => l.startsWith('NEEDS COORDINATOR:')), tasks: JSON.parse(fs.readFileSync(recordOf(s), 'utf8')).tasks };
  }

  await t.test('a later cycle sees the runs and starts nothing more', async () => {
    const r = await inProcess();
    assert.deepEqual(r.writes.toSorted(), ['claim SHOP-1', 'claim SHOP-2', 'start SHOP-1', 'start SHOP-2']);
    assert.deepEqual([r.asks, r.tasks, r.result.routeStopped], [[], [], undefined]);
  });

  const file = path.join(s.project, 'hornbook.json');
  const gitDir = path.join(s.project, '.git');
  const manifest = fs.readFileSync(file, 'utf8');
  for (const [name, call, change, restore] of [
    ['repointed before a claim', 'propose', () => setUrl(s, s.other), () => setUrl(s, s.privateRepo)],
    ['a second push destination', 'claim SHOP-1', () => { for (const repo of [s.privateRepo, s.other]) git(s.project, 'remote', 'set-url', '--add', '--push', REMOTE, repo); }, () => git(s.project, 'config', '--unset-all', `remote.${REMOTE}.pushurl`)],
    ['workflowRemote removed', 'claim SHOP-1', () => dropRoute(s), () => fs.writeFileSync(file, manifest)],
    ['a primary checkout that cannot be identified', 'claim SHOP-1', () => fs.renameSync(gitDir, `${gitDir}.away`), () => fs.renameSync(`${gitDir}.away`, gitDir)],
  ]) {
    await t.test(name, async () => {
      let r;
      try { r = await inProcess({ on: { [call]: change } }); } finally { restore(); }
      assert.deepEqual(r.writes, call === 'propose' ? [] : [call], 'nothing is written or started after the change');
      assert.equal(r.result.routeStopped, true);
      assert.equal(r.asks.length, 1, r.said.join('\n'));
      assert.match(r.asks[0], /SHOP-1.*the pump stopped and starts nothing more on the private workflow route hb-private/);
      assert.ok(r.tasks.includes('SHOP-1'));
      // DH-2980: the line stays in the pump's list of open requests, under the tasks it left unstarted.
      assert.deepEqual(r.open.map((e) => [e.key, e.tasks, `NEEDS COORDINATOR: ${e.text}`]), [['route:stop', r.tasks, r.asks[0]]]);
      s.untouched({ stdout: r.said.join('\n'), stderr: '' });
    });
  }

  // DH-3195: the review in flight meets the changed route as the hand-over cuts it off.
  await t.test('a route that changes as a hand-over falls due ends the pump and hands nothing over', async () => {
    const { limitedPump } = await import('../src/pump-handoff.mjs');
    const { readPumpStatus } = await import('../src/pump-status.mjs');
    let reads = 0, r;
    try {
      r = await inProcess({
        pump: limitedPump, cycles: 3, drift: () => ({ release: 'fx-1', fingerprint: reads++ ? 'new' : 'old' }),
        start: () => assert.fail('a successor was started'),
        io: { optimiseReview: (signal) => new Promise((_, reject) => signal.addEventListener('abort', () => { dropRoute(s); reject(new Error('cut off')); })) },
      });
    } finally { fs.writeFileSync(file, manifest); }
    assert.equal(r.result.routeStopped, true);
    assert.equal(r.asks.length, 1, r.said.join('\n'));
    assert.match(r.asks[0], /the pump stopped and starts nothing more on the private workflow route hb-private/);
    const status = readPumpStatus(s.project);
    assert.equal(status.phase, 'ended');
    assert.match(status.endedReason, /the private route hb-private changed or could not be verified/);
    s.untouched({ stdout: r.said.join('\n'), stderr: '' });
  });

  await t.test('after a stop a start that still answers is said, with its level too, and nothing else', () => {
    fs.rmSync(recordOf(s), { force: true });
    delete process.env.HB_PUMP_ROUTE;
    const said = [], route = admitPump(s.project, { cycles: 1 }, COORD, () => ROOT);
    const say = route.lines((l) => said.push(l));
    try {
      dropRoute(s);
      assert.throws(() => route.guard({ claim: () => 'receipt' }).claim('SHOP-1'), /the pump stopped at its private workflow route/);
    } finally { fs.writeFileSync(file, manifest); }
    const starts = ['groom of SHOP-3 started: run run-3', 'build of SHOP-1 started: run run-1 with effort: high (manifest); economy: this build keeps its level: the task is of size M'];
    for (const line of [...starts, 'SHOP-2 stays claimed']) say(line);
    assert.deepEqual(said, starts);
  });

  await t.test('a run of an older hb version is named once and other work goes on', async () => {
    const ended = { id: 'old-run', workflow: 'hornbook-task', task: 'SHOP-9', status: 'completed', stale: false, live: false, started: Date.now(), ended: Date.now() };
    const { NO_FIXED_ROUTE } = await import('../components/backlog/lib/remotes.mjs');
    const r = await inProcess({ runs: [ended], check: () => { throw new Error(`the hb version recorded for this command ${NO_FIXED_ROUTE}`); } });
    assert.equal(r.asks.length, 1, r.said.join('\n'));
    assert.match(r.asks[0], /old-run.*hb run --check old-run --as claude:coord/);
    assert.ok(r.writes.includes('start SHOP-1') && r.writes.includes('start SHOP-2'));
  });
});

// DH-2639: a pump in this process with stand-in runs stops over the route; the real start screen, monitor status and next
// pump then say what is still open.
test('a stop names the runs whose results are held back', async (t) => {
  const { admitPump } = await import('../src/pump-route.mjs');
  const { observePump } = await import('../src/pump-status.mjs');
  const s = copy('held-back', one);
  t.after(() => { delete process.env.HB_PUMP_ROUTE; });
  const build = (n, status) => ({ id: `build-${n}`, workflow: 'hornbook-task', task: `SHOP-${n}`, status, stale: false, live: status === 'running', started: n, ended: status === 'running' ? 0 : Date.now() });
  const record = (id) => appendRunsLine(s.project, { run: id, workflow: 'hornbook-task', verdict: 'passed', at: new Date().toISOString() });
  let runs = [];
  async function inProcess(cycles, rest = () => {}, ready = []) {
    delete process.env.HB_PUMP_ROUTE;
    const said = [];
    const io = {
      runs: () => runs.map((r) => ({ ...r })), recorded: () => new Map(journalLines(s.project).filter((r) => r.verdict).map((r) => [r.run, r.verdict])), decision: () => ({ decision: false }),
      check: (id) => { record(id); return { status: 'completed', verdict: 'passed' }; },
      propose: (n) => ({ ids: ready.splice(0, n), free: n }), claim: (id) => `receipt-${id}`, start: () => ({ error: 'the machine is busy', deferred: true }),
      roles: () => ({ coordinator: COORD, po: COORD }), refining: () => [], status: () => ({ stage: 'READY', condition: null }),
      brief: () => ({ claims: [], decisions: [], next: [] }), running: () => [], launches: () => ({ tasks: [], unnamed: [] }), max: () => 4,
    };
    const route = admitPump(s.project, { cycles }, COORD, () => ROOT);
    await observePump(s.project, COORD, { builds: 4, grooms: 0, cycles, io, route, lock: () => () => {}, env: {}, say: (l) => said.push(l), sleep: async () => rest(), drift: () => null });
    return said;
  }
  // The line of each place that says how the last pump ended.
  async function places(...more) {
    const answers = await Promise.all([run(s, 'brief', '--as', COORD), run(s, 'monitor', 'status'), ...more]);
    s.untouched(...answers);
    return answers.map((r) => `${r.stdout}\n${r.stderr}`.split('\n').find((l) => /pump:? stopped|hb pump last ran here/.test(l)) ?? assert.fail(r.stdout + r.stderr));
  }
  const next = () => pump(s, '--once', '--grooms', '0', '--profile', 'work');
  const HELD = 'Runs of SHOP-1, SHOP-2, SHOP-3 are still open: their results are held back until the route is back';

  // Three builds go on beside a claimed one that waits for its start. Then SHOP-3 ends as the remote leads elsewhere.
  record('build-8');
  runs = [build(1, 'running'), build(2, 'running'), build(3, 'running'), build(7, 'cancelled'), { ...build(8, 'completed'), ended: 0 }];
  const said = await inProcess(2, () => { runs[2] = build(3, 'completed'); setUrl(s, s.other); }, ['SHOP-4']);
  for (const line of [...await places(next()), said.at(-1)]) {
    assert.ok(line.includes(HELD), line);
    assert.match(line.replace(HELD, ''), /SHOP-4/, 'the claimed build that never started is named apart');
    assert.doesNotMatch(line, /SHOP-[78]/);
  }

  // The route is back, and two results are recorded without a pump.
  setUrl(s, s.privateRepo);
  for (const id of ['build-1', 'build-3']) record(id);
  for (const line of await places()) {
    assert.match(line, /Runs of SHOP-2 are still open/);
    assert.doesNotMatch(line, /SHOP-[13]/);
  }

  // The next pump records the last one, so a later change of the route finds nothing open.
  runs = [1, 2, 3].map((n) => ({ ...build(n, 'completed'), ended: n === 2 ? Date.now() : 0 }));
  await inProcess(1);
  setUrl(s, s.other);
  const after = await places(next());
  for (const line of after) assert.doesNotMatch(line, /SHOP-|Runs of/);
  assert.match(after[2], /It left no task unfinished/);

  // A real build is open as the route changes. A check of it there is refused, though it writes a verdict line.
  setUrl(s, s.privateRepo);
  s.hold();
  const id = /build of SHOP-1 started: run (\S+)/.exec(ok(await pump(s, '--once', '--builds', '1', '--grooms', '0', '--profile', 'work')).stdout)?.[1];
  runs = [{ ...build(1, 'running'), id }];
  await inProcess(2, () => setUrl(s, s.other));
  s.go();
  await s.ended();
  s.keptBack(1);
  const db = path.join(s.archon.state, 'db.json'); // the stand-in Archon leaves out the end time the real one gives
  const kept = JSON.parse(fs.readFileSync(db, 'utf8'));
  kept.details[id].completed_at = new Date().toISOString();
  fs.writeFileSync(db, JSON.stringify(kept));
  const check = async () => { const r = await run(s, 'run', '--check', id, '--as', COORD, '--json'); s.untouched(r); return JSON.parse(r.stdout).recorded; };
  assert.match((await check()).refused, /nothing was delivered or recorded/);
  assert.ok(journalLines(s.project).some((r) => r.run === id && r.verdict && r.at), 'the refused check wrote a verdict line');
  for (const line of await places(next())) assert.match(line, /Runs of SHOP-1 are still open/);
  setUrl(s, s.privateRepo);
  const recorded = await check();
  assert.equal(recorded.refused, undefined, JSON.stringify(recorded));
  for (const line of await places()) assert.doesNotMatch(line, /SHOP-|Runs of/);
});
