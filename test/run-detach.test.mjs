// hb run --detach: the launch is confirmed from Archon's own record, the run and its supervisor outlive the command, the
// supervisor enforces the spend limit, and a launch that is not confirmed fails with one reason and no retry.
import { after, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { removeFolder } from './remove-folder.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { listenOn, socketAddress } from './socket-address.mjs';
import { armStallDump } from './stall-dump.mjs';
import { publishStandInState, resetStandInDirectory, standInSource } from './archon-stand-in.mjs';
import { branchName, leftoverCommand, supervisionOf, unconfirmedCleanup } from '../src/archon.mjs';
import { cancelDetached, launchDetached } from '../src/detach.mjs';
import { takeTaskLaunchLock } from '../src/task-launch.mjs';
import { endTree } from '../components/backlog/lib/process-tree.mjs';
import { endRecordedPid, startTimeOf } from './started-pid.mjs';
import { DEAD_PID } from './dead-pid.mjs';
import { builderIdentity } from '../src/build.mjs';
import { hashFile, walk } from '../src/util.mjs';
import { importHost } from '../src/host.mjs';
import { installWorkflows, ledgerFiles, releaseContent, writeLock, writeWorkflows } from './release-fixture.mjs';
import { git, makeReady, setup, task } from './backlog-helpers.mjs';
import { clearRecordLocks, parseJsonOutput, removeLeftLockFiles } from './run-detach-helpers.mjs';
import { placeStandIn } from './stand-in-binary.mjs';

// DH-906: a case still running after 120 s leaves a dump of what the test holds open (docs/testing.md, "Stalled supervisor tests").
armStallDump(import.meta.url, { folders: [TEST_TMP] });

const ROOT = path.resolve(import.meta.dirname, '..');
const UUID = 'abcdef01-2345-4789-abcd-ef0123456789';
const root = fs.mkdtempSync(path.join(TEST_TMP, 'run-detach-'));
const home = path.join(root, 'home');
const p = path.join(root, 'project');
const STATE = path.join(root, 'state');
const bin = path.join(home, '.dev-harness/tools/archon/test', path.basename(process.execPath));
const plat = `${process.platform}-${process.arch}`;
const PIPE = socketAddress(root, 'ipc');
const HELPER = pathToFileURL(path.join(import.meta.dirname, 'started-pid.mjs')).href;
// A started grandchild records its own pid and start time in the file it is given, and says hello with the same record.
const HELLO_GRANDCHILD = `import(${JSON.stringify(HELPER)}).then(({ startTimeOf }) => { const record = { pid: process.pid, startTime: startTimeOf(process.pid) }; require('fs').writeFileSync(process.argv[1], JSON.stringify(record)); require('net').connect(${JSON.stringify(PIPE)}).write(JSON.stringify({ role: 'grandchild', ...record }) + '\\n'); }); setTimeout(() => process.exit(), 120000);`;
// Short timings: the supervisor writes every 100 ms and the confirmation polls every 50 ms.
const FAST = { confirmMs: 60000, pollMs: 50, heartbeatMs: 100, spendMs: 100, readMs: 30000 };

fs.mkdirSync(path.dirname(bin), { recursive: true });
placeStandIn(bin);
const relDir = path.join(p, '.harness/releases/test');
fs.mkdirSync(relDir, { recursive: true });
fs.mkdirSync(STATE, { recursive: true });
spawnSync('git', ['init', '-q', '-b', 'main', p], { windowsHide: true });
// The task workflows some tests launch are installed too: hb run refuses a name the release does not install (DH-1456).
const gates = { 'hornbook-selftest': ['x'], 'hornbook-groom': ['x'], 'hornbook-task': ['x'] };
const facts = writeWorkflows(relDir, gates);
installWorkflows(p, relDir);
const tools = { archon: { version: 'test', bin: { [plat]: path.basename(process.execPath) } } };
const lockFingerprint = writeLock(relDir, tools);
const content = releaseContent(relDir);
const builder = builderIdentity();
fs.writeFileSync(path.join(p, '.harness/active.json'), JSON.stringify({ release: 'test', content, lockFingerprint, builder }));
fs.writeFileSync(path.join(p, '.harness/ledger.json'), JSON.stringify({ release: 'test', files: ledgerFiles(relDir), preexisting: {}, reused: {} }));
fs.writeFileSync(path.join(relDir, 'release.json'), JSON.stringify({ id: 'test', content, lockFingerprint, skills: {}, gates: facts.gates, sessions: facts.sessions, tools }));
spawnSync('git', ['add', '-f', '.harness/active.json', '.harness/ledger.json'], { cwd: p, windowsHide: true });
spawnSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'release'], { cwd: p, windowsHide: true });
const baseline = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: p, encoding: 'utf8', windowsHide: true }).stdout.trim();
const host = importHost(ROOT, builder, { HB_HOME: home });
const shim = path.join(root, 'shim.cjs');
fs.writeFileSync(shim, standInSource({ STATE, PIPE, UUID, HELLO_GRANDCHILD, HELPER }));
const previous = Object.fromEntries(['HB_HOME', 'NODE_OPTIONS'].map((k) => [k, process.env[k]]));
Object.assign(process.env, { HB_HOME: home, NODE_OPTIONS: `--require="${shim.replaceAll('\\', '/')}"` });
after(() => { for (const [k, v] of Object.entries(previous)) if (v === undefined) delete process.env[k]; else process.env[k] = v; });

const flag = (...names) => { for (const n of names) fs.writeFileSync(path.join(STATE, n), ''); };
// A record file read while its writer appends can end mid-line; an unparsable line is simply not written yet.
const jsonLines = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n').flatMap((line) => { try { return [JSON.parse(line)]; } catch { return []; } }) : []);
const calls = (sub) => {
  const all = jsonLines(path.join(STATE, 'argv.jsonl'));
  return sub ? all.filter((a) => a[0] === sub) : all;
};
// The supervisor's spend poll is a --verbose get; a launcher's confirmation read never is, so a launch that stops at
// its deadline still reads no status without racing that poll.
const launcherGets = () => calls('get').filter((a) => !a.includes('--verbose'));
// EPERM means a process exists that this one may not signal; only ESRCH means it is gone.
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code !== 'ESRCH'; } };
const runsLines = (project = p) => jsonLines(path.join(project, '.harness/runs.jsonl'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// Polls a condition the code reaches on its own; the limit only turns a missing event into a failure. It is generous
// because the stand-in Archon starts in about a second on Windows and several suite files share the machine.
async function until(check, what, ms = 60000) {
  const end = performance.now() + ms;
  for (;;) {
    const v = check();
    if (v) return v;
    if (performance.now() > end) throw new Error(`timed out waiting for ${what}`);
    await sleep(50);
  }
}

// The stand-in run says hello on PIPE and stays alive until its connection is closed or it is killed.
const peers = [];
const sockets = new Set();
const server = net.createServer((sock) => {
  sockets.add(sock);
  sock.on('close', () => sockets.delete(sock));
  let buf = '';
  sock.on('error', () => {});
  sock.on('data', (d) => {
    if (buf === null || !(buf += d).includes('\n')) return;
    peers.push({ ...JSON.parse(buf), sock });
    buf = null;
  });
});
await listenOn(server, PIPE);
after(() => { server.close(); for (const sock of sockets) sock.destroy(); });
const peer = (role, launcher) => until(() => {
  const found = peers.find((x) => x.role === role && !x.taken);
  if (!found && launcher?.result) throw new Error(JSON.stringify(launcher.result));
  return found;
}, `the stand-in ${role}`).then((x) => { x.taken = true; return x; });

// Everything a test starts is ended at its end, so no process or folder is left behind. Each record a started process
// wrote about itself in STATE is ended separately, even after an assertion failed; the supervisor records itself too.
const endAll = async (options) => {
  const files = fs.existsSync(STATE) ? fs.readdirSync(STATE).filter((f) => f.endsWith('.pid')).map((f) => path.join(STATE, f)) : [];
  for (const file of files) {
    try {
      const record = JSON.parse(fs.readFileSync(file, 'utf8'));
      await endRecordedPid(record.pid, record.startTime, { graceMs: 0 });
    } catch { /* not a record, or it ended before its record was read */ }
  }
  for (const sock of sockets) sock.destroy();
  peers.length = 0;
  await sleep(100);
  removeLeftLockFiles(p);
  // A process an earlier case started may still be recording the same run id; the next hb run --check would wait 60 s
  // for its record lock and refuse (DH-1445), so wait here, and fail naming the holder if it never lets go.
  await clearRecordLocks(p);
  removeFolder(path.join(root, 'arch'), options);
  resetStandInDirectory(fs, STATE);
  publishStandInState(fs, STATE, { runs: [] });
  fs.rmSync(path.join(p, '.harness/runs.jsonl'), { force: true });
  const dir = path.join(p, '.harness');
  if (fs.existsSync(dir)) for (const f of fs.readdirSync(dir)) if (f.startsWith('last-run-')) fs.rmSync(path.join(dir, f), { force: true });
};
// A hook hands its function the test context, so neither of these takes an argument.
const cleanup = () => endAll();
const cleanStart = () => endAll({ step: true }); // the next case needs the run files of the last one gone
beforeEach(cleanStart);

const launch = (workflow = 'hornbook-selftest', opts = {}) => launchDetached(p, workflow, 'x', { noWorktree: true, actor: 'claude:test', timing: FAST, ...opts });

// The stand-in's socket ending lets Archon's process exit normally, after it has published its terminal status.
async function finishDetached(result, detail) {
  const run = await peer('run');
  const owner = await recordOf(`supervisor-${result.supervisorPid}.pid`);
  const state = JSON.parse(fs.readFileSync(path.join(STATE, 'state.json'), 'utf8'));
  Object.assign(state.runs.find((r) => r.id === UUID), detail);
  publishStandInState(fs, STATE, state);
  run.sock.end();
  await until(() => startTimeOf(owner.pid) !== owner.startTime, 'the supervisor to finish');
  return fs.readFileSync(result.started.log, 'utf8');
}

const heartbeatCount = (log) => (fs.readFileSync(log, 'utf8').match(/heartbeat [0-9a-f]{24} /g) ?? []).length;
const supervisorPidOf = (log) => Number(fs.readFileSync(log, 'utf8').match(/supervisor-pid (\d+)/)?.[1]) || null;
const verdictLines = (run = UUID) => runsLines().filter((l) => l.run === run && l.verdict);
const artifactOf = (transcript) => path.join(path.dirname(path.dirname(transcript)), 'artifacts/runs', UUID);
const runRecordOf = (transcript) => path.join(artifactOf(transcript), 'run-record.json');
// A run whose artifacts this release can verify: a real baseline commit and the release's provenance.
function recordable(transcript = path.join(root, 'arch/logs', `${UUID}.jsonl`), worktree = p) {
  const artifacts = artifactOf(transcript);
  fs.mkdirSync(artifacts, { recursive: true });
  fs.writeFileSync(path.join(artifacts, 'provenance.json'), JSON.stringify({ release: 'test', lockFingerprint, builder, baseline }));
  return { transcript_path: transcript, working_path: worktree, checkout_baseline: { commit: baseline } };
}
// Every process whose parent chain reaches root, read from /proc (Linux only), so a kill of the launcher's tree is exact.
function descendantsOf(rootPid) {
  const parent = new Map();
  for (const entry of fs.readdirSync('/proc')) {
    if (!/^\d+$/.test(entry)) continue;
    try {
      const stat = fs.readFileSync(`/proc/${entry}/stat`, 'utf8');
      parent.set(Number(entry), Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[1]));
    } catch { /* the process ended */ }
  }
  const found = [];
  for (const pid of parent.keys()) {
    let p = parent.get(pid);
    for (let n = 0; p && n < 64; n++) { if (p === rootPid) { found.push(pid); break; } p = parent.get(p); }
  }
  return found;
}
// A session leader that starts hb and stays alive, like a shell queue or a --wait caller: the launch runs in its tree.
async function launchThroughSession(t, extra = []) {
  const wrapper = `const { spawn } = require('node:child_process');
const child = spawn(process.execPath, process.argv.slice(1), { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
let stdout = '', stderr = '';
child.stdout.on('data', d => stdout += d);
child.stderr.on('data', d => stderr += d);
child.on('error', e => { process.stdout.write(JSON.stringify({ error: e.message }) + '\\n'); });
child.on('close', code => { process.stdout.write(JSON.stringify({ code, stdout, stderr }) + '\\n'); });
process.stdin.resume();`;
  const child = spawn(process.execPath, ['-e', wrapper, path.resolve(import.meta.dirname, '../bin/hb.mjs'), 'run', 'hornbook-selftest', 'x', '--no-worktree', '--project', p, ...extra],
    { env: { ...process.env, HB_ACTOR: '' }, detached: true, windowsHide: true });
  t.after(async () => { if (child.exitCode === null && child.signalCode === null) await endTree(child, { graceMs: 0 }); });
  return child;
}
async function sessionLaunch(t) {
  const child = await launchThroughSession(t);
  let stdout = '', stderr = '';
  child.stdout.on('data', (d) => { stdout += d; });
  child.stderr.on('data', (d) => { stderr += d; });
  await until(() => stdout.includes('\n') || child.exitCode !== null || child.signalCode !== null, 'the session launcher to return');
  assert.ok(stdout.includes('\n'), stderr);
  const launched = JSON.parse(stdout);
  assert.equal(launched.code, 0, launched.stderr ?? launched.error);
  return { child, result: JSON.parse(launched.stdout), stdout: () => stdout, stderr: () => stderr };
}

// Each case is its own top-level test: the group is not a test, and its sum hid the individual cases from a report.
{
  // Processes this file starts are ended before the folder is removed; Windows will not remove a folder in use.
  after(cleanup);
  test('the run id is confirmed from Archon, and the run and its supervisor go on after the launch returns', async () => {
    // home.log records the home of every Archon call. readMs exceeds the whole confirmation budget, so the first status
    // read has a fractional remainder below readMs.
    flag('home.log');
    const r = await launch('hornbook-selftest', { timing: { ...FAST, readMs: FAST.confirmMs + 30000 } });
    assert.ok(r.started, JSON.stringify(r));
    const { run, launch: id, log, wait } = r.started;
    const { supervisorPid } = r;
    assert.equal(typeof supervisorPid, 'number', 'the launch names its supervisor');
    assert.equal(run, UUID);
    assert.equal(wait, `hb run --wait ${UUID} --as claude:test`);
    assert.ok(fs.existsSync(log) && path.basename(log).startsWith('last-run-'), log);
    const line = runsLines().find((l) => l.launch === id);
    assert.equal(line.run, UUID);
    assert.equal(runsLines().filter((l) => l.run === UUID).length, 1);
    assert.equal(line.workflow, 'hornbook-selftest');
    assert.equal(line.host, os.hostname());
    assert.equal(line.log, log);
    assert.match(line.token, /^[a-f0-9]{24}$/);
    const engineHome = path.join(process.env.ARCHON_HOME, 'hornbook-engines', 'test');
    assert.equal(line.archonHome, engineHome, 'DH-1693: the home the run runs under');
    const { pid } = await peer('run');
    assert.ok(alive(pid), 'the run is still going after the launch returned');
    assert.ok(alive(supervisorPid), `the supervisor is still going; log:
${fs.readFileSync(log, 'utf8')}`);
    assert.equal(calls('run').length, 1);
    assert.equal(calls('run')[0][1], 'hornbook-selftest');
    assert.deepEqual(calls('run')[0].slice(-2), ['--no-worktree', 'x']);
    // The supervisor writes its first heartbeat as it starts; only its timer writes the later ones.
    await until(() => heartbeatCount(log) >= 3, 'the supervisor to go on writing heartbeats');
    // The wait sees a real launch as supervised, which needs the launch line to name the log the supervisor writes to.
    await until(() => supervisionOf(p, UUID).spendEnforced, 'a spend check line');
    assert.equal(supervisionOf(p, UUID).state, 'supervised');
    // DH-1152 B1: the supervisor is started with the launch environment, whose ARCHON_HOME is the selected engine's home.
    // Its own reads must keep that home; deriving the legacy base pairs the selected engine with the 0.14.0 store. Only
    // the supervisor polls with --verbose; the launcher's confirmation is a plain get.
    await until(() => jsonLines(path.join(STATE, 'homes.jsonl')).some((h) => h.argv.includes('--verbose')), 'a supervisor spend poll');
    const reads = jsonLines(path.join(STATE, 'homes.jsonl')).filter((h) => h.argv[0] === 'runs' || h.argv.includes('--verbose'));
    for (const row of reads) assert.equal(row.home, engineHome, JSON.stringify(row));
  });

  // DH-1170 B1: the pre-spawn profile evidence must not be mistaken for the launch line. The release records a
  // run-time profile selection, so an omitted or explicit --profile composes its variant source before the supervisor
  // starts; the run is confirmed only from the supervisor's own line.
  test('a profiled fresh launch is confirmed from Archon and records its profile in both evidence rows', async (t) => {
    const rel = path.join(p, '.harness/releases/test');
    const releaseFile = path.join(rel, 'release.json');
    const savedRelease = fs.readFileSync(releaseFile, 'utf8');
    const text = 'name: profile-demo\nnodes:\n  - id: plan\n    provider: claude\n    model: opus\n    prompt: plan\n';
    const variant = path.join(rel, 'provider-profiles/work/profile-demo.yaml');
    const rosterFile = path.join(rel, 'provider-profiles.json');
    const installed = path.join(p, '.archon/workflows/hornbook/profile-demo/profile-demo.yaml');
    for (const file of [variant, installed]) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); }
    const roster = {
      runtime: 'profile-selection', failover: false,
      profiles: [{
        id: 'work', modelClass: 'frontier',
        accounts: { claude: { apiKeyEnv: { anthropic: { child: 'ANTHROPIC_API_KEY', source: 'WORK_CLAUDE_KEY' } } } },
        providers: ['claude'], efforts: { 'profile-demo': { plan: 'high' } },
        models: { 'profile-demo': { plan: { provider: 'claude', model: 'opus', effort: 'high' } } },
        gates: { 'profile-demo': [] }, sessions: { 'profile-demo': {} }, variants: { 'profile-demo': hashFile(variant) }, stepCaps: {},
      }],
    };
    const release = JSON.parse(savedRelease);
    release.archon = { ...release.archon, effort: release.archon?.effort ?? 'high', models: { ...(release.archon?.models ?? {}), 'profile-demo': { plan: { provider: 'claude', model: 'opus', effort: 'high' } } } };
    release.providerProfiles = roster;
    fs.writeFileSync(rosterFile, JSON.stringify(roster));
    fs.writeFileSync(releaseFile, JSON.stringify(release));
    const savedKey = process.env.WORK_CLAUDE_KEY;
    process.env.WORK_CLAUDE_KEY = 'synthetic-work-key';
    t.after(() => {
      fs.writeFileSync(releaseFile, savedRelease);
      for (const file of [variant, rosterFile, installed]) fs.rmSync(file, { force: true });
      if (savedKey === undefined) delete process.env.WORK_CLAUDE_KEY; else process.env.WORK_CLAUDE_KEY = savedKey;
    });
    const r = await launch('profile-demo', { profile: 'work' });
    assert.ok(r.started, JSON.stringify(r));
    assert.deepEqual([r.started.run, r.started.workflow], [UUID, 'profile-demo']);
    const rows = runsLines();
    const pending = rows.find((row) => row.launchPending);
    assert.ok(pending, 'the pre-spawn profile evidence');
    assert.equal(pending.run, undefined, 'the pre-spawn row is not a launch line');
    assert.equal(pending.profile.id, 'work');
    const line = rows.find((row) => row.launch === r.started.launch && row.run === UUID);
    assert.ok(line, 'the supervisor wrote the launch line');
    assert.deepEqual(line.profile, pending.profile);
    assert.equal(line.profile.variant, hashFile(variant));
    // The run's own source is the compiled variant, not the installed conventional workflow.
    const argv = calls('run')[0];
    const at = argv.indexOf('--workflow-source');
    assert.ok(at > 0, JSON.stringify(argv));
    assert.equal(fs.readFileSync(path.join(argv[at + 1], '.archon/workflows/hornbook/profile-demo/profile-demo.yaml'), 'utf8'), text);
  });

  test('polling survives a forward wall clock jump after it starts', async () => {
    const now = Date.now;
    let ready = false;
    const pending = until(() => ready, 'condition');
    Date.now = () => now() + 120000;
    setTimeout(() => { ready = true; }, 100);
    try { await pending; } finally { Date.now = now; }
  });

  test('a forward wall clock jump does not end confirmation early', async () => {
    const now = Date.now;
    const pending = launch();
    Date.now = () => now() + 120000;
    let r;
    try { r = await pending; } finally { Date.now = now; }
    assert.ok(r.started, JSON.stringify(r));
    assert.equal(r.started.run, UUID);
  });

  test('a launch Archon exits without naming a run fails with the reason, the log and no retry', async () => {
    flag('print.none', 'run.unlisted', 'run.completes');
    const r = await launch();
    assert.match(r.error, /^Archon exited before naming a run; the run may have started; log: .*last-run-/);
    assert.equal(calls('run').length, 1, 'nothing is retried');
    assert.equal(r.started, undefined);
  });

  test('a launch that is not confirmed within the deadline fails with one reason and cancels nothing', async () => {
    flag('print.none', 'run.unlisted');
    const r = await launch('hornbook-selftest', { timing: { ...FAST, confirmMs: 1500 } });
    assert.match(r.error, /^no confirmation within 5 minutes; the run may have started; log: /);
    // The stand-in is started by the supervisor after the deadline in this test, so its run is awaited first.
    const { pid } = await peer('run');
    assert.equal(calls('run').length, 1);
    assert.equal(calls('cancel').length, 0);
    assert.ok(alive(pid), 'the run that was not confirmed is left alone');
  });

  test('a run that names another workflow is reported as a different workflow, not confirmed', async () => {
    flag('name.other');
    const r = await launch();
    assert.match(r.error, /^the run named is a different workflow \(harness-other, not hornbook-selftest\)/);
    const { pid } = await peer('run');
  });

  test('a terminal failure appends a precise structured evidence pointer without provider content, and records the run', async () => {
    const r = await launch();
    assert.ok(r.started, JSON.stringify(r));
    const transcript = path.join(STATE, 'archon with spaces', 'logs', `${UUID}.jsonl`);
    const artifacts = artifactOf(transcript);
    const evidence = path.join(artifacts, 'failure-source.json');
    const secret = 'sk-provider-secret-must-stay-out';
    const raw = 'PRIVATE PROVIDER TRANSCRIPT';
    fs.mkdirSync(path.dirname(transcript), { recursive: true });
    fs.mkdirSync(path.dirname(evidence), { recursive: true });
    fs.writeFileSync(transcript, `${secret}\n${raw}`);
    fs.writeFileSync(evidence, JSON.stringify({ step: 'required-check', file: 'checks.json', cause: `${secret} ${raw}` }));
    fs.writeFileSync(path.join(path.dirname(evidence), 'checks.json'), JSON.stringify([{ name: secret, log: raw, exitCode: 1 }]));
    fs.writeFileSync(path.join(artifacts, 'provenance.json'), JSON.stringify({ release: 'test', lockFingerprint, builder, baseline }));
    const log = await finishDetached(r, { status: 'failed', transcript_path: transcript, error: secret, working_path: p, checkout_baseline: { commit: baseline }, nodes: [{ nodeId: 'required-check', state: 'failed', outputPreview: raw }] });
    assert.ok(log.includes(`hb: run ${UUID} failed; structured failure evidence: ${JSON.stringify(evidence)}`), log);
    assert.ok(log.includes(`hb run --check ${UUID} --as <you>`), log);
    assert.ok(!log.includes(secret) && !log.includes(raw), 'the new diagnostic never copies evidence contents or provider fields');
    // The supervisor records the ended run itself: one verdict line and the run record, with no --check call.
    await until(() => fs.existsSync(runRecordOf(transcript)), 'the supervisor to record the failed run');
    assert.deepEqual(verdictLines().map((l) => l.verdict), ['blocked']);
    assert.equal(JSON.parse(fs.readFileSync(runRecordOf(transcript), 'utf8')).run, UUID);
    assert.equal(calls('cancel').length, 0);
    // An ordinary failure has no typed provider usage-limit event, so it records no quota stop (DH-1172).
    assert.deepEqual(runsLines().filter((l) => l.quotaStop), []);
    assert.equal(JSON.parse(fs.readFileSync(runRecordOf(transcript), 'utf8')).quotaStops, undefined);
  });

  test('a typed quota failure is recorded once by the supervisor, apart from the verdict (DH-1172)', async () => {
    const r = await launch();
    assert.ok(r.started, JSON.stringify(r));
    const transcript = path.join(STATE, 'archon with spaces', 'logs', `${UUID}.jsonl`);
    const artifacts = artifactOf(transcript);
    fs.mkdirSync(artifacts, { recursive: true });
    fs.writeFileSync(path.join(artifacts, 'provenance.json'), JSON.stringify({ release: 'test', lockFingerprint, builder, baseline }));
    const secret = 'sk-provider-secret-must-stay-out';
    const at = '2026-12-01T09:00:00.000Z';
    const events = [
      { id: 'ev-1', workflow_run_id: UUID, event_type: 'node_failed', step_name: 'build', data: { provider_failure: { class: 'quota_exhausted', resetAt: '2026-12-01T14:00:00Z', evidence: secret } }, created_at: at },
      { id: 'ev-2', workflow_run_id: UUID, event_type: 'workflow_failed', step_name: null, data: {}, created_at: at },
    ];
    const log = await finishDetached(r, { status: 'failed', transcript_path: transcript, working_path: p, checkout_baseline: { commit: baseline }, events,
      nodes: [{ nodeId: 'build', state: 'failed', execution: { path: 'build', runId: UUID, binding: { provider: 'claude' } } }] });
    await until(() => fs.existsSync(runRecordOf(transcript)) && verdictLines().length > 0, 'the supervisor to record the failed run');
    const stops = runsLines().filter((l) => l.quotaStop);
    assert.equal(stops.length, 1, log);
    assert.equal(stops[0].quotaStop.occurrence, 'failed:ev-2');
    assert.deepEqual(stops[0].quotaStop.steps.map((s) => [s.step, s.provider, s.reset]), [['build', 'claude', '2026-12-01T14:00:00.000Z']]);
    assert.ok(!stops[0].verdict, 'the quota row is independent of the verdict row');
    assert.deepEqual(verdictLines().map((l) => l.verdict), ['blocked']);
    assert.deepEqual(JSON.parse(fs.readFileSync(runRecordOf(transcript), 'utf8')).quotaStops, [stops[0].quotaStop]);
    assert.ok(!JSON.stringify(runsLines()).includes(secret) && !log.includes(secret), 'no raw evidence text is copied');
  });

  test('a live quota pause is recorded by the supervisor while the Archon child is still alive (DH-1172)', async () => {
    const r = await launch();
    assert.ok(r.started, JSON.stringify(r));
    const run = await peer('run');
    const transcript = path.join(STATE, 'archon with spaces', 'logs', `${UUID}.jsonl`);
    const artifacts = artifactOf(transcript);
    fs.mkdirSync(artifacts, { recursive: true });
    fs.writeFileSync(path.join(artifacts, 'provenance.json'), JSON.stringify({ release: 'test', lockFingerprint, builder, baseline }));
    const at = '2026-12-01T09:00:00.000Z';
    const state = JSON.parse(fs.readFileSync(path.join(STATE, 'state.json'), 'utf8'));
    Object.assign(state.runs.find((x) => x.id === UUID), {
      status: 'paused', transcript_path: transcript, working_path: p,
      metadata: { ...state.runs.find((x) => x.id === UUID).metadata, wait: { pauseId: 'pause-live', kind: 'quota', waitingSince: at, resumeAt: '2026-12-01T14:00:00Z', nodeId: 'build' } },
      nodes: [{ nodeId: 'build', state: 'failed', execution: { path: 'build', runId: UUID, binding: { provider: 'codex' } } }],
      events: [{ id: 'ev-9', workflow_run_id: UUID, event_type: 'node_failed', step_name: 'build', data: { provider_failure: { class: 'quota_exhausted' } }, created_at: at }],
    });
    publishStandInState(fs, STATE, state);
    const stops = await until(() => { const found = runsLines().filter((l) => l.quotaStop); return found.length ? found : null; }, 'the paused quota stop to be recorded');
    assert.equal(stops[0].quotaStop.occurrence, 'pause:pause-live');
    assert.equal(stops[0].quotaStop.complete, true);
    assert.equal(startTimeOf(run.pid) !== null, true, 'the Archon child is still alive when the stop is recorded');
    // Further reads of the same pause add nothing.
    const spent = () => (fs.readFileSync(r.started.log, 'utf8').match(/^spend /gm) ?? []).length;
    const seen = spent();
    await until(() => spent() >= seen + 3, 'three more status reads of the same pause');
    assert.equal(runsLines().filter((l) => l.quotaStop).length, 1);
    assert.deepEqual(verdictLines(), []);
    run.sock.end();
  });

  for (const located of [false, true]) test(`a terminal failure says evidence is unavailable when ${located ? 'the retained files are missing' : 'its artifact location is missing'}`, async () => {
    const r = await launch();
    assert.ok(r.started, JSON.stringify(r));
    const transcript = located ? path.join(STATE, 'absent', 'logs', `${UUID}.jsonl`) : path.join(root, 'arch/logs', `${UUID}.jsonl`);
    const log = await finishDetached(r, { status: 'failed', transcript_path: transcript, working_path: p, checkout_baseline: { commit: baseline } });
    assert.ok(log.includes(`hb: run ${UUID} failed; structured failure evidence unavailable`), log);
    assert.ok(log.includes(`hb run --check ${UUID} --as <you>`), log);
    assert.ok(!log.includes('structured failure evidence:'), 'no nonexistent evidence is offered');
    // The run ended, so the supervisor records it even though the evidence pointer was unavailable.
    await until(() => verdictLines().length > 0, 'the supervisor to record the ended run');
    assert.deepEqual(verdictLines().map((l) => l.verdict), ['blocked']);
  });

  test('a terminal status read that hangs ends with a truthful unavailable diagnostic', async () => {
    const r = await launch('hornbook-selftest', { timing: { ...FAST, readMs: 1000 } });
    assert.ok(r.started, JSON.stringify(r));
    flag('get.hang');
    const log = await finishDetached(r, { status: 'failed', error: 'sk-private-provider-error' });
    assert.ok(log.includes(`hb: final status and failure evidence unavailable for run ${UUID}`), log);
    assert.ok(log.includes(`hb run --check ${UUID} --as <you>`), log);
    assert.ok(!log.includes(`run ${UUID} failed`) && !log.includes('sk-private-provider-error'), 'an unavailable status is not a failure verdict or a provider error');
    assert.ok(!runsLines().some((l) => l.verdict || l.stopped));
  });

  test('a terminal success adds no failure diagnostic and the supervisor records the run', async () => {
    const r = await launch();
    assert.ok(r.started, JSON.stringify(r));
    const detail = { status: 'completed', ...recordable() };
    const log = await finishDetached(r, detail);
    assert.ok(!log.includes('failure evidence') && !log.includes(`run ${UUID} failed`), log);
    await until(() => fs.existsSync(runRecordOf(detail.transcript_path)), 'the supervisor to record the completed run');
    assert.deepEqual(verdictLines().map((l) => l.verdict), ['blocked']);
  });

  test('a checked decision-pause still records its final verdict when the run ends', async () => {
    const r = await launch();
    assert.ok(r.started, JSON.stringify(r));
    // The run pauses at a coordinator decision and a check records the pause, as the coordinator's playbook does.
    const state = JSON.parse(fs.readFileSync(path.join(STATE, 'state.json'), 'utf8'));
    Object.assign(state.runs.find((row) => row.id === UUID), { status: 'paused', ...recordable() });
    publishStandInState(fs, STATE, state);
    const check = spawnSync(process.execPath, [path.resolve(import.meta.dirname, '../bin/hb.mjs'), 'run', '--check', UUID, '--as', 'claude:test', '--project', p], { encoding: 'utf8', env: process.env, windowsHide: true });
    assert.deepEqual(verdictLines().map((l) => l.verdict), ['paused'], check.stderr || check.stdout);
    // The answer resumes the same run and attempt; when the run then ends, the supervisor records the final verdict.
    const answered = JSON.parse(fs.readFileSync(path.join(STATE, 'state.json'), 'utf8'));
    Object.assign(answered.runs.find((row) => row.id === UUID), { status: 'completed', completed_at: new Date().toISOString() });
    publishStandInState(fs, STATE, answered);
    const run = await peer('run');
    run.sock.end();
    await until(() => verdictLines().some((l) => l.verdict !== 'paused'), 'the supervisor to record the final verdict', 120000);
    assert.deepEqual(verdictLines().map((l) => l.verdict), ['paused', 'blocked']);
  });

  test('the supervisor stops a detached run at its spend limit after the launch has returned, with the reason in runs.jsonl', async () => {
    flag('spend.over');
    const r = await launch();
    const stop = await until(() => runsLines().find((l) => l.stopped), 'the spend stop line');
    assert.equal(stop.run, UUID);
    assert.match(stop.stopped, /^run limit \$40\.00 of \$30\.00 reached/);
    await until(() => calls('cancel').length > 0, 'Archon cancel');
    // The supervisor's end is seen in its own record, not in the spawned intermediate's; after the cancel line it writes
    // no more heartbeats.
    const owner = await recordOf(`supervisor-${r.supervisorPid}.pid`);
    await until(() => fs.readFileSync(r.started.log, 'utf8').includes('process cleanup unconfirmed'), 'the cancel line');
    await until(() => startTimeOf(owner.pid) !== owner.startTime, 'the supervisor to finish');
    const text = fs.readFileSync(r.started.log, 'utf8');
    const at = text.indexOf('process cleanup unconfirmed');
    assert.ok(!text.slice(at).includes('heartbeat '), 'no heartbeat follows the cancel');
    assert.ok(!text.includes('failure evidence'), 'a spend stop keeps its own reason');
  });

  test('the supervisor asks Archon only when the run log has grown, and still stops the run at its limit', async () => {
    const r = await launch();
    assert.ok(r.started, JSON.stringify(r));
    await peer('run');
    const transcript = path.join(root, 'arch/logs', `${UUID}.jsonl`);
    fs.mkdirSync(path.dirname(transcript), { recursive: true });
    fs.writeFileSync(transcript, '{"type":"step"}\n');
    const update = (detail) => {
      const state = JSON.parse(fs.readFileSync(path.join(STATE, 'state.json'), 'utf8'));
      Object.assign(state.runs.find((row) => row.id === UUID), detail);
      publishStandInState(fs, STATE, state);
    };
    update({ transcript_path: transcript });
    const questions = () => calls('get').filter((a) => a.includes('--verbose')).length;
    const checks = () => (fs.readFileSync(r.started.log, 'utf8').match(/^spend /gm) ?? []).length;
    const pass = async (n) => { const from = checks(); await until(() => checks() >= from + n, `${n} more spend checks`); };
    await pass(5); // The answer under way, the one that names the log and the two at its size.
    const before = questions();
    await pass(10);
    const asked = questions() - before;
    assert.ok(asked <= 1, `${asked} questions for ten spend checks of an unchanged log`);
    update({ nodes: [{ nodeId: 'build', state: 'running', execution: { node: { kind: 'agent' }, spend: { costUsd: { source: 'provider', value: 40 } } } }] });
    fs.appendFileSync(transcript, '{"type":"step"}\n');
    const stop = await until(() => runsLines().find((l) => l.stopped), 'the spend stop line');
    assert.match(stop.stopped, /^run limit \$40\.00 of \$30\.00 reached/);
    const owner = await recordOf(`supervisor-${r.supervisorPid}.pid`);
    await until(() => startTimeOf(owner.pid) !== owner.startTime, 'the supervisor to finish');
  });
}

test('the clean-up between the cases removes the git lock files an ended process left (DH-3096)', async () => {
  const locks = [`refs/hb/record/${UUID}.lock`, 'packed-refs.lock'].map((f) => path.join(p, '.git', f));
  try {
    for (const f of locks) { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, ''); }
    await cleanup();
    assert.deepEqual(locks.filter((f) => fs.existsSync(f)), []);
  } finally { for (const f of locks) fs.rmSync(f, { force: true }); }
});

test('a default CLI launch survives its session and a later check records completion', async (t) => {
  t.after(cleanup);
  flag('complete.on.signal');
  // The session leader stays alive after hb returns, like a shell running a long-lived job.
  const { child, result } = await sessionLaunch(t);
  assert.equal(result.run, UUID, JSON.stringify(result));
  assert.match(result.wait, new RegExp(`hb run --wait ${UUID}`));
  // DH-1493 AC1: the printed summary says where the launch's time went; only the shape is checked, never a time.
  assert.deepEqual(Object.keys(result.timing ?? {}).sort(), ['confirmMs', 'nameMs', 'prepareMs', 'prepareSteps']);
  for (const key of ['confirmMs', 'nameMs', 'prepareMs']) assert.ok(Number.isSafeInteger(result.timing[key]) && result.timing[key] >= 0, `${key}: ${result.timing[key]}`);
  // DH-1611 AC3: the preparation's named steps, in the summary and as the run log's first line.
  const steps = result.timing.prepareSteps;
  assert.ok(Array.isArray(steps) && steps.length > 0 && steps[0].step === 'start', JSON.stringify(steps));
  for (const { step, ms } of steps) assert.ok(Number.isSafeInteger(ms) && ms >= 0, `${step}: ${ms}`);
  assert.match(fs.readFileSync(result.log, 'utf8').split('\n')[0], /^prepare \d+ ms: start \d+ ms/);
  const ended = new Promise((resolve) => child.on('close', resolve));
  await endTree(child, { graceMs: 0 });
  await ended;
  assert.notEqual(child.signalCode ?? child.exitCode, null, 'the launching session ended');
  const run = await peer('run');
  assert.ok(alive(run.pid));
  const supervisor = Number(fs.readFileSync(result.log, 'utf8').match(/supervisor-pid (\d+)/)?.[1]);
  assert.ok(supervisor && alive(supervisor), 'the supervisor survives the session');
  const stateFile = path.join(STATE, 'state.json');
  const state = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
  state.runs[0].transcript_path = path.join(root, 'arch', 'logs', `${UUID}.jsonl`);
  state.runs[0].working_path = p;
  state.runs[0].checkout_baseline = { commit: baseline };
  publishStandInState(fs, STATE, state);
  const artifacts = path.join(root, 'arch', 'artifacts', 'runs', UUID);
  fs.mkdirSync(artifacts, { recursive: true });
  fs.writeFileSync(path.join(artifacts, 'provenance.json'), JSON.stringify({ release: 'test', lockFingerprint, builder, baseline }));
  run.sock.write('complete');
  // the stand-in Archon rewrites the state file while the test polls it, so a partial read means not yet
  await until(() => { try { return JSON.parse(fs.readFileSync(stateFile, 'utf8')).runs[0].status === 'completed'; } catch { return false; } }, 'the run to complete');
  const check = spawnSync(process.execPath, [path.resolve(import.meta.dirname, '../bin/hb.mjs'), 'run', '--check', UUID, '--as', 'test:me', '--project', p], { encoding: 'utf8', env: process.env, windowsHide: true });
  assert.equal(check.status, 1, check.stderr);
  const summary = parseJsonOutput(check, 'hb run --check');
  assert.equal(summary.run, UUID);
  assert.equal(summary.status, 'completed');
  assert.notEqual(summary.verdict, 'running');
  assert.ok(fs.existsSync(path.join(artifacts, 'run-record.json')));
});

// AC #1 and #2: the supervisor leaves the launcher's process tree and records the ended run itself, with the launching
// session gone and no --check call.
test('a supervisor outside the launching session\'s process tree survives its kill and records the ended run', { skip: process.platform !== 'linux' }, async (t) => {
  t.after(cleanup);
  await cleanStart();
  // The status read hangs, so hb stays in the launcher while the session is killed: the launch is never confirmed here.
  flag('get.hang');
  const wrapper = await launchThroughSession(t, ['--as', 'claude:test']);
  const line = await until(() => runsLines().find((l) => l.launch && l.run === UUID), 'the launch line', 60000);
  const log = line.log;
  const supervisor = supervisorPidOf(log);
  assert.ok(supervisor && alive(supervisor), `the supervisor is running; log:\n${fs.readFileSync(log, 'utf8')}`);
  const tree = descendantsOf(wrapper.pid);
  assert.ok(!tree.includes(supervisor), `the supervisor (${supervisor}) is outside the launching session's process tree (${tree.join(', ') || 'none'})`);
  // A kill of the launcher's process tree, as a stopped shell queue does.
  for (const pid of tree) { try { process.kill(pid, 'SIGKILL'); } catch { /* already ended */ } }
  try { process.kill(wrapper.pid, 'SIGKILL'); } catch { /* already ended */ }
  await until(() => wrapper.signalCode !== null || wrapper.exitCode !== null, 'the launching session to end', 30000);
  fs.rmSync(path.join(STATE, 'get.hang'));
  assert.ok(alive(supervisor), 'the supervisor survived its launcher');
  // The run ends normally; with no check call the supervisor records it through the verified path.
  flag('complete.on.signal');
  const run = await peer('run');
  const detail = { status: 'completed', ...recordable() };
  const state = JSON.parse(fs.readFileSync(path.join(STATE, 'state.json'), 'utf8'));
  Object.assign(state.runs.find((r) => r.id === UUID), detail);
  publishStandInState(fs, STATE, state);
  run.sock.write('complete');
  try { await until(() => verdictLines().length > 0, 'the supervisor to record the run', 120000); }
  catch (e) { throw new Error(`${e.message}\nLOG:\n${fs.readFileSync(log, 'utf8')}`); }
  assert.deepEqual(verdictLines().map((l) => l.verdict), ['blocked']);
  assert.equal(JSON.parse(fs.readFileSync(runRecordOf(detail.transcript_path), 'utf8')).run, UUID);
});

// AC #2, managed part: a task run recorded by its supervisor also writes its task run receipt.
test('the supervisor records a managed task run and its task run receipt', async (t) => {
  t.after(cleanup);
  await cleanStart();
  const { project } = setup();
  fs.cpSync(path.join(p, '.harness/releases/test'), path.join(project, '.harness/releases/test'), { recursive: true });
  fs.copyFileSync(path.join(p, '.harness/active.json'), path.join(project, '.harness/active.json'));
  fs.writeFileSync(path.join(project, '.harness/ledger.json'), JSON.stringify({ release: 'test', files: {}, preexisting: {}, reused: {} }));
  git(project, 'add', '-f', '.harness');
  git(project, 'commit', '-qm', 'activate test release');
  git(project, 'push', '-q', 'origin', 'main');
  makeReady(project, 'DH-1');
  task(project, ['claim', 'DH-1'], { as: 'codex:w1' });
  // The stand-in does not record a task message, so the launch is left unconfirmed while the run goes on; the message
  // the supervisor passed to Archon is then published on the run, as a real Archon would carry it.
  const journal = path.join(project, '.harness/runs.jsonl');
  const launchLine = () => (fs.existsSync(journal) ? fs.readFileSync(journal, 'utf8').trim().split('\n').map(JSON.parse).find((l) => l.launch && l.run) : null);
  const realNow = performance.now.bind(performance);
  let start;
  t.mock.method(performance, 'now', () => {
    if (start === undefined) return (start = realNow());
    return launchLine() ? start + FAST.confirmMs - 0.5 : start;
  });
  const r = await launchDetached(project, 'hornbook-task', '', { task: 'DH-1', actor: 'codex:w1', timing: FAST });
  assert.match(r.error, /was named but its status was not read in time/);
  const line = launchLine();
  const runId = line.run;
  const message = calls('run')[0].at(-1);
  const proof = fs.readFileSync(journal, 'utf8').trim().split('\n').map(JSON.parse).find((l) => l.run === runId && l.deliveryLaunch).deliveryLaunch;
  const wt = path.join(root, 'managed-wt');
  git(project, 'worktree', 'add', '-q', '-b', proof.branch, wt, proof.baseline);
  const transcript = path.join(root, 'managed-arch/logs', `${runId}.jsonl`);
  const artifacts = path.join(path.dirname(path.dirname(transcript)), 'artifacts/runs', runId);
  fs.mkdirSync(artifacts, { recursive: true });
  fs.writeFileSync(path.join(artifacts, 'provenance.json'), JSON.stringify({ run: runId, workflow: 'hornbook-task', task: message, branch: proof.branch,
    baseline: proof.baseline, release: 'test', lockFingerprint, builder, claimBaseline: proof.claimBaseline, criteriaSnapshot: { id: 'DH-1', version: String(proof.version).slice(0, 12) } }));
  const run = await peer('run');
  const state = JSON.parse(fs.readFileSync(path.join(STATE, 'state.json'), 'utf8'));
  Object.assign(state.runs.find((x) => x.id === runId), { status: 'completed', user_message: message, working_path: wt, checkout_baseline: { commit: proof.baseline }, transcript_path: transcript, nodes: [] });
  publishStandInState(fs, STATE, state);
  run.sock.end();
  await until(() => fs.readFileSync(journal, 'utf8').split('\n').some((row) => { try { const line = JSON.parse(row); return line.run === runId && line.verdict; } catch { return false; } }), 'the supervisor to record the task run', 120000);
  // The verdict line is written after the receipts; wait for the supervisor's own process to finish.
  const owner = await recordOf(`supervisor-${supervisorPidOf(line.log)}.pid`);
  await until(() => startTimeOf(owner.pid) !== owner.startTime, 'the supervisor to write the task run receipt', 120000);
  const history = task(project, ['history', '--task', 'DH-1', '--json']);
  const entry = history.history.find((item) => item.type === 'run');
  assert.ok(entry, `the supervisor records the task run receipt; log:\n${fs.readFileSync(line.log, 'utf8')}`);
  assert.equal(JSON.parse(git(project, 'show', `${history.ledger}:${entry.receipt}`)).run, runId);
});

// DoD #1: a run whose supervisor was killed is recorded by `hb run --check` with no extra flags.
test('a run whose supervisor was killed is recorded by hb run --check with no extra flags', { skip: process.platform === 'win32' }, async (t) => {
  t.after(cleanup);
  await cleanStart();
  const r = await launch();
  assert.ok(r.started, JSON.stringify(r));
  const run = await peer('run');
  const owner = await recordOf(`supervisor-${r.supervisorPid}.pid`);
  await endRecordedPid(owner.pid, owner.startTime, { graceMs: 0 });
  await until(() => startTimeOf(owner.pid) !== owner.startTime, 'the supervisor to end');
  const detail = { status: 'completed', ...recordable() };
  const state = JSON.parse(fs.readFileSync(path.join(STATE, 'state.json'), 'utf8'));
  Object.assign(state.runs.find((x) => x.id === UUID), detail);
  publishStandInState(fs, STATE, state);
  run.sock.end();
  await until(() => !alive(run.pid), 'the run process to end');
  assert.ok(!fs.existsSync(runRecordOf(detail.transcript_path)), 'nothing recorded it before the check');
  const check = spawnSync(process.execPath, [path.resolve(import.meta.dirname, '../bin/hb.mjs'), 'run', '--check', UUID, '--as', 'test:me', '--project', p], { encoding: 'utf8', env: process.env, windowsHide: true });
  assert.equal(check.status, 1, check.stderr);
  const summary = parseJsonOutput(check, 'hb run --check');
  assert.equal(summary.status, 'completed');
  assert.notEqual(summary.verdict, 'running');
  assert.ok(fs.existsSync(runRecordOf(detail.transcript_path)));
});

const launchCli = (project, ...args) => {
  const child = spawn(process.execPath, [path.join(host, 'bin/hb.mjs'), ...args, '--project', project], {
    env: { ...process.env, HB_PROC_ROOT: TEST_TMP, HB_PROC_START: '1' }, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stdout = '', stderr = '';
  child.stdout.on('data', (chunk) => { stdout += chunk; });
  child.stderr.on('data', (chunk) => { stderr += chunk; });
  const launcher = { child };
  launcher.done = new Promise((resolve, reject) => {
    child.on('error', reject);
    child.on('close', (code) => {
      launcher.result = { code, stdout, stderr };
      resolve(launcher.result);
    });
  });
  return launcher;
};

const positionalGroom = (project, id) => launchCli(project, 'run', 'hornbook-groom', id, '--as', 'claude:test', '--no-worktree', '--detach');
// The reason a competing groom is refused, without a start of hb for each: hb run prints it, returned or thrown, and exits 1.
const refusedGroom = async (project, id, opts = { actor: 'claude:test', noWorktree: true }) => {
  let r;
  try { r = await launchDetached(project, 'hornbook-groom', '', { task: id, timing: FAST, ...opts }); } catch (e) { return e.message; }
  assert.ok(r.error, JSON.stringify(r));
  return r.error;
};
const otherId = 'fedcba98-7654-4321-abcd-0123456789ab';
const allowAnotherRun = () => {
  for (const name of ['print.none', 'run.unlisted']) fs.rmSync(path.join(STATE, name), { force: true });
  fs.writeFileSync(path.join(STATE, 'run.id'), otherId);
};

test('explicit supervisor cancellation abandons a clean paused groom and confirms the readback', async (t) => {
  t.after(cleanup);
  const project = deliveryProject();
  const wt = path.join(root, 'paused-groom');
  git(project, 'worktree', 'add', '--detach', wt, 'HEAD');
  flag('cancel.keep');
  const launch = await positionalGroom(project, 'DH-1').done;
  assert.equal(launch.code, 0, launch.stderr);
  await peer('run');
  const state = JSON.parse(fs.readFileSync(path.join(STATE, 'state.json'), 'utf8'));
  Object.assign(state.runs.find(row => row.id === UUID), { status: 'paused', working_path: wt });
  publishStandInState(fs, STATE, state);
  const result = await cancelDetached(project, UUID, { actor: 'claude:coord' });
  assert.equal(result.status, 'cancelled');
  assert.deepEqual(calls('abandon').map(a => a[1]), [UUID]);
  const log = calls();
  assert.deepEqual(log[log.findIndex(a => a[0] === 'abandon') + 1].slice(0, 2), ['get', UUID]);
});

test('the task launch window stays locked before naming and until inventory visibility', async (t) => {
  t.after(cleanup);
  const project = deliveryProject(2);
  flag('print.none', 'run.unlisted');
  const first = positionalGroom(project, 'DH-1');
  t.after(() => endTree(first.child, { graceMs: 0 }));
  const run = await peer('run');
  allowAnotherRun();
  assert.match(await refusedGroom(project, 'DH-1'), /delivery lock.*DH-1\b/, 'a competing launch must refuse before Archon prints an ID');
  assert.equal(calls('run').length, 1);
  run.sock.write('name');
  await until(() => runsLines(project).some((line) => line.run === UUID), 'the printed ID to be journaled');
  assert.match(await refusedGroom(project, 'DH-1'), new RegExp(UUID));
  assert.equal(calls('run').length, 1, 'the printed ID does not release the lock');
  publishStandInState(fs, STATE, { runs: [{ id: UUID, workflow_name: 'hornbook-groom', user_message: calls('run')[0].at(-1), status: 'running',
    metadata: { execution_owner: { host: os.hostname(), pid: run.pid }, workflow_source: { origin: project } } }] });
  assert.equal((await first.done).code, 0);
  const unrelated = await positionalGroom(project, 'DH-2').done;
  assert.equal(unrelated.code, 0, unrelated.stderr);
  assert.equal(JSON.parse(unrelated.stdout).run, otherId);
  assert.equal(calls('run').length, 2);
});

// A positional groom is the --task groom of its ID (DH-2251), so a project it launches in holds tasks DH-1 to DH-n.
function deliveryProject(n = 1) {
  const { project } = setup(n);
  const release = path.join(project, '.harness/releases/test');
  fs.cpSync(relDir, release, { recursive: true });
  fs.cpSync(path.join(project, '.harness/bin'), path.join(release, 'bin'), { recursive: true });
  const releaseFile = path.join(release, 'release.json');
  const installed = { ...JSON.parse(fs.readFileSync(releaseFile, 'utf8')), content: releaseContent(release) };
  fs.writeFileSync(releaseFile, JSON.stringify(installed));
  fs.writeFileSync(path.join(project, '.harness/active.json'), JSON.stringify({ release: 'test', content: installed.content, lockFingerprint, builder }));
  installWorkflows(project, release);
  const preexisting = Object.fromEntries(walk(path.join(project, '.harness/bin'))
    .map((file) => [`.harness/bin/${file}`, hashFile(path.join(project, '.harness/bin', file))]));
  fs.writeFileSync(path.join(project, '.harness/ledger.json'), JSON.stringify({ release: 'test', files: ledgerFiles(relDir), reused: {}, preexisting }));
  git(project, 'add', '-f', '.harness/active.json', '.harness/ledger.json', '.harness/bin', '.archon/workflows/hornbook');
  git(project, 'commit', '-qm', 'activate test release');
  git(project, 'push', '-q', 'origin', 'main');
  return project;
}

for (const foreground of [true, false]) test(`the naming barrier covers ${foreground ? 'delivery before run' : 'run before delivery'}`, async (t) => {
  t.after(cleanup);
  const project = deliveryProject(2);
  const ledgerGroom = () => launchCli(project, 'run', 'hornbook-groom', '--task', 'DH-1', '--as', 'claude:coord');
  const deliverGroom = () => launchCli(project, 'deliver', 'DH-1', '--as', 'claude:coord', '--admission', 'fixture capacity');
  const start = foreground ? deliverGroom : ledgerGroom;
  const compete = async () => {
    if (foreground) return refusedGroom(project, 'DH-1', { actor: 'claude:coord' });
    const { stdout, stderr } = await deliverGroom().done;
    return stderr + stdout;
  };
  flag('print.none', 'run.unlisted');
  const first = start();
  t.after(() => endTree(first.child, { graceMs: 0 }));
  const who = await peer('run', first);
  allowAnotherRun();
  flag('run.completes');
  assert.match(await compete(), /delivery lock.*DH-1/);
  assert.equal(calls('run').length, 1, 'the competitor cannot spawn before the ID is printed');
  who.sock.write('name');
  const journal = path.join(project, '.harness/runs.jsonl');
  await until(() => fs.existsSync(journal) && fs.readFileSync(journal, 'utf8').includes(UUID), 'the printed ID to be journaled');
  assert.match(await compete(), new RegExp(UUID));
  assert.equal(calls('run').length, 1, 'the competitor cannot spawn before the printed ID is listed');
  const message = calls('run')[0].at(-1);
  const transcript = path.join(STATE, 'logs', `${UUID}.jsonl`);
  fs.mkdirSync(path.dirname(transcript), { recursive: true });
  fs.writeFileSync(transcript, '');
  publishStandInState(fs, STATE, { runs: [{ id: UUID, workflow_name: 'hornbook-groom', user_message: message, status: 'running',
    transcript_path: transcript,
    metadata: { execution_owner: { host: os.hostname(), pid: who.pid }, workflow_source: { origin: project } } }] });
  if (foreground) {
    await until(() => !fs.existsSync(path.join(project, '.git/hb/delivery.lock')), 'the project lock to be released');
  } else assert.equal((await first.done).code, 0);
  assert.equal((await positionalGroom(project, 'DH-2').done).code, 0);
  const state = JSON.parse(fs.readFileSync(path.join(STATE, 'state.json'), 'utf8'));
  state.runs.find((row) => row.id === UUID).status = 'completed';
  publishStandInState(fs, STATE, state);
  fs.appendFileSync(transcript, '{"type":"workflow_complete"}\n');
  who.sock.end();
  await first.done;
});

// DH-3083: the commands printed after a failed first refinement, each run exactly as printed, with the stand-in as the engine.
test('after a failed refinement hb deliver prints the command that starts the next one, and the next step then prints its wait', async (t) => {
  t.after(cleanup);
  const project = deliveryProject();
  const artifacts = path.join(root, 'failed-groom');
  fs.mkdirSync(artifacts, { recursive: true });
  fs.writeFileSync(path.join(artifacts, 'task.json'), JSON.stringify({ version: task(project, ['show', 'DH-1', '--json']).version }));
  fs.appendFileSync(path.join(project, '.harness/runs.jsonl'), [{ run: otherId, task: 'DH-1', workflow: 'hornbook-groom' },
    { run: otherId, workflow: 'hornbook-groom', verdict: 'failed', at: '2026-12-01T00:00:00Z', artifacts }].map((row) => `${JSON.stringify(row)}\n`).join(''));
  publishStandInState(fs, STATE, { runs: [{ id: otherId, workflow_name: 'hornbook-groom', user_message: 'DH-1\nRun input: none', status: 'failed', metadata: { workflow_source: { origin: project } } }] });
  const printed = (line) => launchCli(project, ...line.replace(/^hb /, '').split(' ')).done;
  const lineOf = (text, start) => text.split('\n').map((l) => l.replace(/^next: (run )?/, '')).find((l) => l.startsWith(start)) ?? assert.fail(text);

  const delivered = await launchCli(project, 'deliver', 'DH-1', '--as', 'claude:coord', '--admission', 'fixture capacity').done;
  const again = lineOf(delivered.stderr, 'hb run hornbook-groom');
  assert.equal(again, 'hb run hornbook-groom --task DH-1 --as claude:coord');
  assert.equal(calls('run').length, 0, 'hb deliver starts no second refinement itself');
  const checked = await printed(delivered.stderr.match(/hb run --check \S+ --as \S+?(?=,)/)[0]);
  assert.match(checked.stdout + checked.stderr, new RegExp(otherId));
  const started = await printed(again);
  assert.equal(started.code, 0, started.stderr);
  assert.equal(calls('run').length, 1);
  const run = await peer('run');

  const next = await launchCli(project, 'task', 'next-step', 'DH-1', '--as', 'claude:coord').done;
  assert.ok(!next.stdout.includes('hornbook-groom'), next.stdout);
  const wait = printed(lineOf(next.stdout, 'hb run --wait'));
  const state = JSON.parse(fs.readFileSync(path.join(STATE, 'state.json'), 'utf8'));
  state.runs.find((row) => row.id === UUID).status = 'failed';
  publishStandInState(fs, STATE, state);
  run.sock.end();
  const waited = await wait;
  // The stand-in run leaves no evidence to judge, so the wait finds the run, sees it ended and says what it lacks.
  assert.match(waited.stdout + waited.stderr, new RegExp(UUID));
});

test('a complete scope fallback distinguishes a linked worktree from a foreign task and refuses an incomplete list', async (t) => {
  t.after(cleanup);
  const project = deliveryProject(4);
  const linked = path.join(root, 'inventory-link'), foreign = path.join(root, 'inventory-foreign');
  git(project, 'worktree', 'add', '--detach', linked, 'HEAD');
  fs.mkdirSync(foreign);
  git(foreign, 'init', '-q');
  flag('runs.fallback');
  let answer = await positionalGroom(project, 'DH-1').done;
  assert.equal(answer.code, 0, answer.stderr);
  assert.equal(calls('run').length, 1, 'a first task groom succeeds on an empty scope fallback');
  const row = (origin, workflow_name) => ({ id: otherId, workflow_name, status: 'paused', user_message: 'DH-2', metadata: { workflow_source: { origin } } });
  publishStandInState(fs, STATE, { runs: [row(linked, 'hornbook-task')] });
  assert.match(await refusedGroom(project, 'DH-2'), new RegExp(`hb run --check ${otherId}`), 'a paused build of the same task blocks a groom across linked worktrees');
  assert.equal(calls('run').length, 1);
  publishStandInState(fs, STATE, { runs: [row(path.join(root, 'unknown-checkout'), 'hornbook-groom')] });
  assert.match(await refusedGroom(project, 'DH-2'), /cannot attribute potentially conflicting run/);
  assert.equal(calls('run').length, 1);
  const liveBuild = { ...row(linked, 'hornbook-task'), id: '01234567-89ab-4cde-abcd-0123456789ab',
    status: 'running', user_message: 'Backlog task DH-3 (version abc): Other task' };
  const staleBuild = { id: '22222222-3333-4444-8555-666666666666', workflow_name: 'hornbook-task', status: 'running',
    user_message: 'Backlog task DH-2 (version abc): Stale task',
    metadata: { execution_owner: { host: os.hostname(), pid: DEAD_PID }, workflow_source: { origin: linked } } };
  publishStandInState(fs, STATE, { runs: [row(foreign, 'hornbook-groom'), liveBuild, staleBuild] });
  flag('runs.incomplete');
  assert.match(await refusedGroom(project, 'DH-2'), /complete Archon run inventory/);
  assert.equal(calls('run').length, 1);
  fs.unlinkSync(path.join(STATE, 'runs.incomplete'));
  fs.writeFileSync(path.join(STATE, 'run.id'), '33333333-4444-4555-8666-777777777777');
  answer = await positionalGroom(project, 'DH-2').done;
  assert.equal(answer.code, 0, answer.stderr);
  assert.equal(calls('run').length, 2, 'a foreign groom, unrelated live build and proven stale run do not block a launch');
  const invalid = path.join(project, '.git/hb/launch-DH-4.json');
  fs.writeFileSync(invalid, 'null');
  t.after(() => fs.rmSync(invalid, { force: true }));
  assert.match(await refusedGroom(project, 'DH-4'), /invalid task launch attempt/);
  assert.equal(calls('run').length, 2, 'invalid attempt evidence cannot be treated as absence');
});

test('a linked worktree cannot race an attempt after its detached launcher exits', async (t) => {
  t.after(cleanup);
  const project = deliveryProject();
  const linked = path.join(root, 'attempt-link');
  git(project, 'worktree', 'add', '--detach', linked, 'HEAD');
  fs.cpSync(path.join(project, '.harness/releases/test'), path.join(linked, '.harness/releases/test'), { recursive: true });
  flag('print.none', 'run.unlisted', 'runs.fallback');
  const first = positionalGroom(project, 'DH-1');
  t.after(() => endTree(first.child, { graceMs: 0 }));
  const run = await peer('run');
  assert.equal(first.child.kill('SIGKILL'), true, 'only the original launcher exits');
  await first.done;
  allowAnotherRun();
  const held = await positionalGroom(linked, 'DH-1').done;
  assert.equal(held.code, 1, 'the first Archon process can still register');
  assert.match(held.stderr, /^hb: launch deferred: launch attempt for DH-1 may still register/m);
  assert.equal(calls('run').length, 1);
  run.sock.end();
  await until(() => startTimeOf(run.pid) !== run.startTime, 'the unnamed Archon process to exit');
  const retry = await positionalGroom(linked, 'DH-1').done;
  assert.equal(retry.code, 0, retry.stderr);
  assert.equal(calls('run').length, 2);
});

// DH-1346: a launch deferred by a live delivery lock adds a "next:" line saying how long the lock is held; a legacy lock,
// which needs manual inspection, gets none.
test('a task launch deferred by the project delivery lock says how long the lock is held and to retry', async (t) => {
  const release = takeTaskLaunchLock(p, 'DH-9', 'claude:test');
  t.after(release);
  const { code, stderr } = await launchCli(p, 'run', 'hornbook-groom', '--task', 'DH-74', '--as', 'claude:test', '--no-worktree').done;
  assert.equal(code, 1, stderr);
  const lines = stderr.trimEnd().split(/\r?\n/);
  const at = lines.findIndex((line) => line.startsWith('hb: launch deferred: delivery lock held by process'));
  assert.ok(at >= 0, stderr);
  assert.equal(lines.filter((line) => line.startsWith('next: ')).length, 1, stderr);
  assert.match(lines[at + 1], /^next: .*five minutes.*retry/);
});

test('a task launch deferred by a legacy delivery lock prints no "next:" line', async (t) => {
  const lock = path.join(p, '.git/hb/delivery.lock');
  fs.mkdirSync(path.dirname(lock), { recursive: true });
  fs.writeFileSync(lock, `pid ${process.pid}\n`);
  t.after(() => fs.rmSync(lock, { force: true }));
  const { code, stderr } = await launchCli(p, 'run', 'hornbook-groom', '--task', 'DH-74', '--as', 'claude:test', '--no-worktree').done;
  assert.equal(code, 1, stderr);
  assert.match(stderr, /^hb: launch deferred: .*older format/m);
  assert.doesNotMatch(stderr, /^next: /m);
});

// The record a stand-in process wrote about itself in STATE: a bounded wait, so a missing record fails the case.
const recordOf = async (name) => until(() => { try { return JSON.parse(fs.readFileSync(path.join(STATE, name), 'utf8')); } catch { return null; } }, `the record in ${name}`, 60000);

function ownedGate(t) {
  const repo = path.join(STATE, 'gate-repo'), out = path.join(STATE, 'gate-out');
  const shared = path.join(repo, '.archon/workflows/hornbook/.shared');
  fs.mkdirSync(shared, { recursive: true }); fs.mkdirSync(out);
  const identityFile = path.join(STATE, 'check-identity.json');
  const script = path.join(STATE, 'check.cjs');
  fs.writeFileSync(script, `const fs = require('fs'); const stat = fs.readFileSync('/proc/' + process.pid + '/stat', 'utf8'); fs.writeFileSync(${JSON.stringify(identityFile)}, JSON.stringify({ pid: process.pid, startTime: stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19] })); setTimeout(() => {}, 120000);`);
  fs.writeFileSync(path.join(shared, 'checks.json'), JSON.stringify({ test: `"${process.execPath}" "${script}"` }));
  fs.writeFileSync(path.join(STATE, 'gate.fixture'), JSON.stringify({ gate: path.join(ROOT, 'components/workflows/.shared/gate.mjs'), repo, out }));
  const identity = () => { try { return JSON.parse(fs.readFileSync(identityFile)); } catch { return null; } };
  const stillOwned = (id) => { try { const stat = fs.readFileSync(`/proc/${id.pid}/stat`, 'utf8'); const f = stat.slice(stat.lastIndexOf(')') + 2).split(' '); return f[0] !== 'Z' && f[19] === id.startTime; } catch { return false; } };
  t.after(async () => { const id = identity(); if (id) await endRecordedPid(id.pid, id.startTime, { graceMs: 0 }); });
  return { identity, stillOwned };
}

test('owned asynchronous gate check ends after detached spend stop', { skip: process.platform !== 'linux' }, async (t) => {
  const fixture = ownedGate(t);
  t.after(cleanup);
  const r = await launch();
  assert.ok(r.started, JSON.stringify(r));
  const id = await until(fixture.identity, 'check identity', 60000);
  assert.ok(fixture.stillOwned(id));
  // The overspend shows only once the check has written its identity, so a check that starts slowly is not stopped before it.
  flag('spend.after-ready');
  await until(() => runsLines().find((line) => line.stopped), 'spend stop', 60000);
  await until(() => !fixture.stillOwned(id), 'owned check cleanup', 60000);
});

test('the spend stop of a detached run leaves neither its stand-in Archon nor a grandchild running', async (t) => {
  t.after(cleanup);
  flag('grandchild.tree', 'grandchild.resists');
  const r = await launch();
  assert.ok(r.started, JSON.stringify(r));
  const run = await recordOf('run.pid');
  const grandchild = await recordOf('grandchild.pid');
  // The overspend shows only once both records exist, so a loaded machine cannot stop the run before its grandchild writes its own.
  flag('spend.after-ready');
  await until(() => runsLines().find((l) => l.stopped), 'the spend stop line');
  await until(() => !alive(run.pid), 'the stand-in Archon to end');
  await until(() => !alive(grandchild.pid), 'the grandchild to end');
});

// DH-741: after a stop the supervisor's own read-only check says whether any process still has the run's working folder
// as its own (Linux /proc); the line is a confirmed result, or names the process ids it found. It ends nothing.
describe('the cleanup line after a stop', { skip: process.platform !== 'linux' }, () => {
  const worktree = () => { const dir = fs.mkdtempSync(path.join(root, 'wt-')); fs.writeFileSync(path.join(STATE, 'run.wt'), dir); return dir; };

  test('a spend stop whose worktree holds no process says so, after its descendant in the worktree has ended', async (t) => {
    t.after(cleanup);
    const dir = worktree();
    flag('grandchild.tree');
    const r = await launch();
    const grandchild = await recordOf('grandchild.pid');
    assert.ok(alive(grandchild.pid));
    assert.ok(!runsLines().some((l) => l.stopped));
    flag('spend.after-ready');
    await until(() => fs.readFileSync(r.started.log, 'utf8').includes('spend stop requested'), 'the stop line');
    const line = fs.readFileSync(r.started.log, 'utf8').split('\n').find((l) => l.includes('spend stop requested'));
    assert.equal(line, `hb: spend stop requested for run ${UUID}; Archon reports it cancelled; process cleanup confirmed: no process hb can read has ${dir} as its working folder`);
    assert.ok(!alive(grandchild.pid));
  });

  test('a spend stop names the process that survives in the worktree, and hb ends nothing', async (t) => {
    t.after(cleanup);
    const dir = worktree();
    const stray = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 120000)'], { cwd: dir, detached: true, stdio: 'ignore', windowsHide: true });
    t.after(() => { try { process.kill(stray.pid); } catch { /* ended */ } });
    flag('spend.over');
    const r = await launch();
    await until(() => fs.readFileSync(r.started.log, 'utf8').includes('spend stop requested'), 'the stop line');
    const line = fs.readFileSync(r.started.log, 'utf8').split('\n').find((l) => l.includes('spend stop requested'));
    // On a loaded machine Archon may still report the run as running here, and hb's advice for such a run then follows.
    assert.ok(line.includes(`process cleanup incomplete: 1 process(es) still have ${dir} as their working folder (pid ${stray.pid}); hb ended none of them`), line);
    assert.ok(alive(stray.pid));
  });

  test('hb run --cancel, another stop path, reports the same check', async (t) => {
    t.after(cleanup);
    const dir = worktree();
    const r = await launch();
    assert.ok(r.started, JSON.stringify(r));
    await peer('run');
    const state = JSON.parse(fs.readFileSync(path.join(STATE, 'state.json'), 'utf8'));
    Object.assign(state.runs.find(row => row.id === UUID), recordable(path.join(root, 'confirmed/logs', UUID + '.jsonl'), dir));
    publishStandInState(fs, STATE, state);
    const result = await cancelDetached(p, UUID, { actor: 'human:pat' });
    assert.deepEqual([result.status, result.cleanup], ['cancelled', `process cleanup confirmed: no process hb can read has ${dir} as its working folder`]);
    const row = await until(() => verdictLines()[0], 'confirmed cancellation verdict');
    assert.equal(row.verdict, 'blocked');
    assert.equal(row.cancelledBy, 'human:pat');
  });
});

for (const cancel of [true, false]) {
  test(`interrupted journal distinguishes ${cancel ? 'supervisor cancellation' : 'outside SIGTERM'}`, { skip: process.platform === 'win32' }, async (t) => {
    t.after(cleanup);
    flag('run.interrupt', 'cancel.keep');
    const r = await launch();
    assert.ok(r.started, JSON.stringify(r));
    const run = await peer('run');
    // DH-2165: the cancel stopped the run mid-step, and the answer says so rather than that the run had already ended.
    if (cancel) await assert.rejects(cancelDetached(p, UUID, { actor: 'human:pat' }), (err) => {
      assert.ok(err.message.startsWith(`the cancel stopped run ${UUID}`), err.message);
      assert.ok(!err.message.includes('had already ended'), err.message);
      return true;
    });
    else process.kill(run.pid, 'SIGTERM');
    const row = await until(() => verdictLines()[0], 'interrupted verdict');
    assert.equal(row.verdict, 'interrupted');
    assert.equal(row.signal, 'SIGTERM');
    assert.equal(row.by, 'claude:test');
    assert.equal(row.cancelledBy, cancel ? 'human:pat' : undefined);
  });
}

// DH-741 AC3, the fallback: when hb's own check cannot say, the line stays "unconfirmed" and names the one command that
// looks for leftovers; the test runs exactly the command the line names, as the line prints it.
describe('the cleanup line when hb cannot check', () => {
  const stopLine = async (r) => {
    await until(() => fs.readFileSync(r.started.log, 'utf8').includes('spend stop requested'), 'the stop line');
    return fs.readFileSync(r.started.log, 'utf8').split('\n').find((l) => l.includes('spend stop requested'));
  };
  const namedCommand = (line, dir) => {
    const prefix = `hb: spend stop requested for run ${UUID}; Archon reports it cancelled; process cleanup unconfirmed; to look for leftovers run: `;
    assert.ok(line.startsWith(prefix), line);
    const argv = leftoverCommand(dir);
    if (!dir) assert.equal(line.slice(prefix.length), argv.join(' '));
    return argv;
  };
  const runIt = ([cmd, ...args]) => {
    const r = spawnSync(cmd, args, { encoding: 'utf8', windowsHide: true });
    assert.equal(r.error, undefined, `the named command ${cmd} must exist`);
    return r;
  };

  test('a spend stop of a run whose folder Archon does not name gives the process list command, and it runs', async (t) => {
    t.after(cleanup);
    flag('spend.over');
    const r = await launch();
    const argv = namedCommand(await stopLine(r), undefined);
    assert.match(runIt(argv).stdout, process.platform === 'win32' ? /Image Name/i : /PID/);
  });

  test('a run that works in the project folder is not scanned: its line names the folder command, and it runs', { skip: process.platform === 'win32' }, async (t) => {
    t.after(cleanup);
    fs.writeFileSync(path.join(STATE, 'run.wt'), p);
    flag('spend.over');
    const r = await launch();
    const argv = namedCommand(await stopLine(r), p);
    if (argv[0] === 'lsof') assert.deepEqual(argv.slice(0, 5), ['lsof', '-a', '-d', 'cwd', '+D']);
    else assert.deepEqual(argv, ['ps', '-eo', 'pid,ppid,etime,args']);
    assert.ok([0, 1].includes(runIt(argv).status));
  });

  test('cancellation preserves a shell-safe diagnostic for a working folder', { skip: process.platform === 'win32' }, async (t) => {
    t.after(cleanup);
    const dir = path.join(p, "folder '$(touch injected)'");
    fs.mkdirSync(dir, { recursive: true });
    // A project-folder run takes the fallback without scanning /proc.
    fs.writeFileSync(path.join(STATE, 'run.wt'), p);
    const r = await launch();
    assert.ok(r.started);
    const result = await cancelDetached(p, UUID);
    assert.equal(result.cleanup, unconfirmedCleanup(p));
    const line = unconfirmedCleanup(dir);
    const command = line.split('run: ')[1];
    const resultShell = spawnSync('sh', ['-c', command], { cwd: p, encoding: 'utf8', windowsHide: true });
    assert.ok([0, 1].includes(resultShell.status), resultShell.stderr);
    assert.equal(fs.existsSync(path.join(p, 'injected')), false);
  });

  test('cancellation preserves a long diagnostic with a newline in the folder', { skip: process.platform === 'win32' }, async (t) => {
    t.after(cleanup);
    const dir = path.join(p, ...Array(5).fill('x'.repeat(100)), 'line\nbreak');
    fs.writeFileSync(path.join(STATE, 'run.wt'), dir);
    const r = await launch();
    assert.ok(r.started);
    const result = await cancelDetached(p, UUID);
    assert.equal(result.cleanup, unconfirmedCleanup(dir));
  });

  test('missing lsof falls back to an executable process list', { skip: process.platform === 'win32' }, () => {
    const previous = process.env.PATH;
    try {
      process.env.PATH = '';
      const command = unconfirmedCleanup('/a b/c').split('run: ')[1];
      assert.equal(command, 'ps -eo pid,ppid,etime,args');
      const result = spawnSync('sh', ['-c', command], { env: { ...process.env, PATH: previous }, encoding: 'utf8', windowsHide: true });
      assert.equal(result.status, 0);
      assert.match(result.stdout, /PID/);
    } finally { process.env.PATH = previous; }
  });

  test('the wording per platform, with a folder that has a space quoted', () => {
    assert.equal(unconfirmedCleanup(undefined, 'win32'), 'process cleanup unconfirmed; to look for leftovers run: tasklist /v');
    assert.match(unconfirmedCleanup('/a b/c', 'linux'), /to look for leftovers run: (lsof|ps)/);
    assert.equal(unconfirmedCleanup(undefined, 'linux'), 'process cleanup unconfirmed; to look for leftovers run: ps -eo pid,ppid,etime,args');
  });
});

test('a spend read that a descendant keeps open ends at its timeout, so a later read still enforces the limit', async (t) => {
  t.after(cleanup);
  flag('spend.over', 'spend.hang', 'spend.grandchild');
  // The hung read ends at readMs, so this case keeps it short.
  const r = await launch('hornbook-selftest', { timing: { ...FAST, readMs: 5000 } });
  assert.ok(r.started, JSON.stringify(r));
  // The grandchild comes from the first read, which hangs; once its pid is known, the later reads answer.
  await recordOf('spend-grandchild.pid');
  fs.rmSync(path.join(STATE, 'spend.hang'));
  fs.rmSync(path.join(STATE, 'spend.grandchild'));
  await until(() => runsLines().find((l) => l.stopped), 'the spend stop line after the hung read ends');
});

describe('branch names and supervision', () => {
  test('two launches in one millisecond get their own branch names, still ending in digits', () => {
    const a = branchName('hornbook-task', 1700000000000, 4100);
    const b = branchName('hornbook-task', 1700000000000, 4200);
    assert.notEqual(a, b);
    for (const name of [a, b]) assert.match(name, /^hb\/[a-z][a-z0-9-]*-\d+$/);
  });

  const write = (lines) => {
    const dir = fs.mkdtempSync(path.join(TEST_TMP, 'supervision-'));
    fs.mkdirSync(path.join(dir, '.harness'));
    fs.writeFileSync(path.join(dir, '.harness/runs.jsonl'), lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
    return dir;
  };
  const now = Date.parse('2026-11-06T12:00:00.000Z');
  const launchLine = (over = {}) => ({ launch: 'L1', run: UUID, workflow: 'hornbook-selftest', host: os.hostname(), token: 'tok1', log: '', at: '2026-11-06T11:59:00.000Z', ...over });

  test('a heartbeat of another token does not count, and a stopped supervisor is unsupervised', () => {
    const log = path.join(TEST_TMP, `sup-${process.pid}-${Date.now()}.log`);
    fs.writeFileSync(log, `heartbeat other-token ${new Date(now).toISOString()}\nspend other-token ${new Date(now).toISOString()}\n`);
    const dir = write([launchLine({ log })]);
    const s = supervisionOf(dir, UUID, { now });
    assert.equal(s.state, 'unsupervised');
    assert.equal(s.spendEnforced, false);
    fs.appendFileSync(log, `heartbeat tok1 ${new Date(now - 200000).toISOString()}\n`);
    assert.equal(supervisionOf(dir, UUID, { now }).state, 'unsupervised', 'a heartbeat older than 90 s is not a live supervisor');
  });

  test('a fresh heartbeat with an old spend check is supervised but its spend limit is not enforced', () => {
    const log = path.join(TEST_TMP, `sup2-${process.pid}-${Date.now()}.log`);
    fs.writeFileSync(log, `spend tok1 ${new Date(now - 200000).toISOString()}\nheartbeat tok1 ${new Date(now).toISOString()}\n`);
    const dir = write([launchLine({ log })]);
    assert.deepEqual(supervisionOf(dir, UUID, { now }), { state: 'supervised', spendEnforced: false, reason: null });
    fs.appendFileSync(log, `spend tok1 ${new Date(now).toISOString()}\n`);
    assert.equal(supervisionOf(dir, UUID, { now }).spendEnforced, true);
  });

  test('a launch from another host is supervision unknown, and a run with no launch line is unsupervised', () => {
    const dir = write([launchLine({ host: 'another-host' })]);
    assert.equal(supervisionOf(dir, UUID, { now }).state, 'unknown');
    assert.equal(supervisionOf(write([]), UUID, { now }).state, 'unsupervised');
  });
});

test('named run with 0 ms remaining is left supervised and unconfirmed', async (t) => {
  t.after(cleanup);
  const actualNow = performance.now.bind(performance);
  let start;
  t.mock.method(performance, 'now', () => {
    if (start === undefined) return (start = actualNow());
    return runsLines().some((line) => line.run === UUID) ? start + FAST.confirmMs : start;
  });
  const r = await launch();
  assert.match(r.error, new RegExp(`run ${UUID} was named but its status was not read in time`));
  assert.match(r.error, new RegExp(`hb run --wait ${UUID} --as claude:test`));
  assert.match(r.error, /log: .*last-run-/);
  assert.equal(launcherGets().length, 0);
  assert.equal(calls('run').length, 1);
  assert.equal(runsLines().filter((line) => line.run === UUID).length, 1);
  assert.ok(alive(r.supervisorPid));
});

// DH-1582: the supervisor's line lands between the launcher's record read and its deadline check. The launcher's first
// read that holds the line is shown without it, and from then on the clock says deadline: the run is still named.
test("a run named after the launcher's last record read before its deadline is reported named and unconfirmed", async (t) => {
  t.after(cleanup);
  const runsFile = path.join(p, '.harness/runs.jsonl');
  const read = fs.readFileSync;
  let hidden = false;
  t.mock.method(fs, 'readFileSync', (file, ...rest) => {
    const text = read.call(fs, file, ...rest);
    if (hidden || typeof text !== 'string' || path.resolve(String(file)) !== runsFile) return text;
    const named = (l) => { try { const r = JSON.parse(l); return r?.launch && r.run === UUID; } catch { return false; } };
    const lines = text.split('\n');
    if (!lines.some(named)) return text;
    hidden = true;
    return lines.filter((l) => !named(l)).join('\n');
  });
  const actualNow = performance.now.bind(performance);
  let start;
  t.mock.method(performance, 'now', () => {
    if (start === undefined) return (start = actualNow());
    return hidden ? start + FAST.confirmMs : start;
  });
  const r = await launch();
  assert.ok(hidden, 'the launcher read the record after the supervisor named the run');
  assert.match(r.error, new RegExp(`run ${UUID} was named but its status was not read in time`));
  assert.match(r.error, new RegExp(`hb run --wait ${UUID} --as claude:test`));
  assert.equal(launcherGets().length, 0);
  assert.equal(calls('run').length, 1);
  assert.equal(runsLines().filter((line) => line.run === UUID).length, 1);
  assert.ok(alive(r.supervisorPid));
});

// DH-1493 AC2: a detached task launch asks Archon for each run list once before it starts the run.
test('a detached task launch reads no identical run list twice before the run starts', async (t) => {
  const project = deliveryProject();
  t.after(cleanup);
  makeReady(project, 'DH-1');
  task(project, ['claim', 'DH-1'], { as: 'codex:w1' });
  // The stand-in carries no task message, so the confirmation is cut short once the run is named.
  const realNow = performance.now.bind(performance);
  let start;
  t.mock.method(performance, 'now', () => {
    if (start === undefined) return (start = realNow());
    return calls('run').length ? start + FAST.confirmMs - 0.5 : start;
  });
  // The supervisor's timed look for its run is no read of the launch: its interval outlasts this case.
  await launchDetached(project, 'hornbook-task', '', { task: 'DH-1', actor: 'codex:w1', timing: { ...FAST, spendMs: 3600000 } });
  const all = calls();
  const first = all.findIndex((a) => a[0] === 'run');
  assert.ok(first > 0, JSON.stringify(all));
  const lists = all.slice(0, first).filter((a) => a[0] === 'runs').map((a) => JSON.stringify(a));
  assert.deepEqual(lists.filter((a, i) => lists.indexOf(a) !== i), [], lists.join('\n'));
});

test('expired confirmation preserves the actual task delivery launch proof', async (t) => {
  const project = deliveryProject();
  t.after(cleanup);
  makeReady(project, 'DH-1');
  task(project, ['claim', 'DH-1'], { as: 'codex:w1' });
  const journal = path.join(project, '.harness/runs.jsonl');
  const lines = () => fs.existsSync(journal) ? fs.readFileSync(journal, 'utf8').trim().split('\n').map(JSON.parse) : [];
  const realNow = performance.now.bind(performance);
  let start;
  t.mock.method(performance, 'now', () => {
    if (start === undefined) return (start = realNow());
    return lines().some((line) => line.run === UUID) ? start + FAST.confirmMs - 0.5 : start;
  });
  const r = await launchDetached(project, 'hornbook-task', '', { task: 'DH-1', actor: 'codex:w1', timing: FAST });
  assert.match(r.error, new RegExp(`run ${UUID} was named but its status was not read in time`));
  assert.match(r.error, new RegExp(`hb run --wait ${UUID} --as codex:w1`));
  assert.match(r.error, /log: .*last-run-/);
  const proof = lines().find((line) => line.run === UUID && line.deliveryLaunch);
  assert.equal(proof.deliveryLaunch.task, 'DH-1');
  assert.match(proof.deliveryLaunch.branch, /^hb\/hornbook-task-\d+$/);
  assert.equal(proof.workflow, 'hornbook-task');
  assert.equal(proof.host, os.hostname());
  assert.ok(alive(r.supervisorPid));
  assert.equal(calls('run').length, 1);
  assert.equal(launcherGets().length, 0);
});

// DH-934: through the supervisor, a stop that leaves a hornbook-task run's files uncommitted skips the abandon and says so,
// both in the spend-stop line and in the answer of hb run --cancel. The run names no task here, so it is not checkpointed;
// its one file is listed with the folder, and Archon's own abandon, which removes the folder, is never called.
describe('a stop that leaves a hornbook-task run\'s files uncommitted', () => {
  const EFFECT = 'Archon\'s workflow abandon removes the run\'s worktree with any uncommitted files and keeps its branch.';
  const KEEP = 'hb does not save these: copy them out of that worktree, do not commit them by hand, before you run the command, because workflow abandon deletes them with it.';
  const left = (dir) => `The run's message names no task, so hb could not tell which files its claim covers and saved nothing. Uncommitted in the run's worktree ${dir} (1 file): leftover.txt. ${KEEP} ${EFFECT}`;
  // The launch is confirmed as a hornbook-selftest run, which the stand-in then records as a hornbook-task run in this folder.
  async function launchedIn(t) {
    t.after(cleanup);
    const dir = fs.mkdtempSync(path.join(root, 'dirty-'));
    spawnSync('git', ['init', '-q', dir], { windowsHide: true });
    fs.writeFileSync(path.join(dir, 'leftover.txt'), 'x\n');
    flag('cancel.keep');
    const r = await launch();
    assert.ok(r.started, JSON.stringify(r));
    const state = JSON.parse(fs.readFileSync(path.join(STATE, 'state.json'), 'utf8'));
    Object.assign(state.runs.find((x) => x.id === UUID), { workflow_name: 'hornbook-task', working_path: dir, user_message: 'build it' });
    publishStandInState(fs, STATE, state);
    return { dir, r };
  }

  test('the spend-stop line names the files and the folder, and abandon is not called', async (t) => {
    const { dir, r } = await launchedIn(t);
    flag('spend.after-ready');
    await until(() => fs.readFileSync(r.started.log, 'utf8').includes('spend stop requested'), 'the stop line');
    const line = fs.readFileSync(r.started.log, 'utf8').split('\n').find((l) => l.includes('spend stop requested'));
    assert.match(line, new RegExp(`^hb: spend stop requested for run ${UUID}; Archon reports it running; process cleanup `));
    assert.ok(line.endsWith(`. ${left(dir)}`), line);
    assert.equal(calls('abandon').length, 0);
  });

  test('hb run --cancel prints the same text after what it already said', async (t) => {
    const { dir } = await launchedIn(t);
    await peer('run');
    await assert.rejects(cancelDetached(p, UUID), (e) => {
      assert.match(e.message, new RegExp(`^cannot confirm supervisor cancellation: Archon reports running; process cleanup .*; check run ${UUID}\\. ${left(dir).replace(/[.()\\]/g, '\\$&')}$`));
      return true;
    });
    assert.equal(calls('abandon').length, 0);
    assert.equal(fs.readFileSync(path.join(dir, 'leftover.txt'), 'utf8'), 'x\n');
  });
});
