// DH-1235: a finished run records itself even when the code or task script it runs from moves while it records, or when
// the supervisor is killed partway. The verdict line is written only after the receipts, so a killed recording leaves the
// run unrecorded and one hb pump cycle (through the same check) finishes it; a repeated check adds no second verdict line.
// The mechanism and the retained evidence are in the run's task-record.md.
import { after, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { TEST_TMP } from './temp-root.mjs';
import { listenOn, socketAddress } from './socket-address.mjs';
import { armStallDump } from './stall-dump.mjs';
import { publishStandInState, resetStandInDirectory, standInSource } from './archon-stand-in.mjs';
import { endRecordedPid, startTimeOf } from './started-pid.mjs';
import { inventoryRuns, pumpCycle } from '../src/pump.mjs';
import { taskScript } from '../src/task-branch.mjs';
import { statePath } from '../src/names.mjs';
import { builderIdentity } from '../src/build.mjs';
import { importHost } from '../src/host.mjs';
import { DEFAULT_LIMITS } from '../src/limits.mjs';
import { installWorkflows, ledgerFiles, releaseContent, writeLock, writeWorkflows } from './release-fixture.mjs';
import { placeStandIn } from './stand-in-binary.mjs';

armStallDump(import.meta.url, { folders: [TEST_TMP] });

const ROOT = path.resolve(import.meta.dirname, '..');
const HB = path.join(ROOT, 'bin/hb.mjs');
const UUID = 'abcdef01-2345-4789-abcd-ef0123456789';
const ACTOR = 'claude:test';
const MESSAGE = 'DH-1 (version 1): a fixture task\nRun input: W10=';
const root = fs.mkdtempSync(path.join(TEST_TMP, 'run-record-'));
const home = path.join(root, 'home');
const p = path.join(root, 'project');
const STATE = path.join(root, 'state');
const CONTROL = path.join(root, 'control');
const RELEASE = path.join(p, '.hornbook/releases/test');
const bin = path.join(home, `.dev-harness/tools/archon/test/${path.basename(process.execPath)}`);
const plat = `${process.platform}-${process.arch}`;
const PIPE = socketAddress(root, 'ipc');
const HELPER = pathToFileURL(path.join(import.meta.dirname, 'started-pid.mjs')).href;
const HELLO_GRANDCHILD = `process.exit(0);`;
const FAST = { confirmMs: 60000, pollMs: 50, heartbeatMs: 100, spendMs: 100, readMs: 30000 };

fs.mkdirSync(path.join(p, '.hornbook/bin'), { recursive: true });
fs.mkdirSync(STATE, { recursive: true });
fs.mkdirSync(CONTROL, { recursive: true });
fs.mkdirSync(path.dirname(bin), { recursive: true });
placeStandIn(bin);
spawnSync('git', ['init', '-q', '-b', 'main', p], { windowsHide: true });
const facts = writeWorkflows(RELEASE, { 'hornbook-groom': ['draft', 'final-gate'] });
installWorkflows(p, RELEASE);
const tools = { archon: { version: 'test', bin: { [plat]: path.basename(process.execPath) } } };
const lockFingerprint = writeLock(RELEASE, tools);
const content = releaseContent(RELEASE);
const builder = builderIdentity();
fs.writeFileSync(path.join(p, '.hornbook/active.json'), JSON.stringify({ release: 'test', content, lockFingerprint, builder }));
fs.writeFileSync(path.join(p, '.hornbook/ledger.json'), JSON.stringify({ release: 'test', files: ledgerFiles(RELEASE), preexisting: {}, reused: {} }));
fs.writeFileSync(path.join(RELEASE, 'release.json'), JSON.stringify({ id: 'test', content, lockFingerprint, skills: {}, gates: facts.gates, sessions: facts.sessions, tools }));
spawnSync('git', ['add', '-f', '.hornbook/active.json', '.hornbook/ledger.json'], { cwd: p, windowsHide: true });
spawnSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'release'], { cwd: p, windowsHide: true });
const baseline = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: p, encoding: 'utf8', windowsHide: true }).stdout.trim();
importHost(ROOT, builder, { HB_HOME: home });
const shim = path.join(root, 'shim.cjs');
fs.writeFileSync(shim, standInSource({ STATE, PIPE, UUID, HELLO_GRANDCHILD, HELPER }));
const previous = Object.fromEntries(['HB_HOME', 'NODE_OPTIONS'].map((k) => [k, process.env[k]]));
Object.assign(process.env, { HB_HOME: home, NODE_OPTIONS: `--require="${shim.replaceAll('\\', '/')}"` });
after(() => { for (const [k, v] of Object.entries(previous)) if (v === undefined) delete process.env[k]; else process.env[k] = v; });

// A copy of the shared code the supervisor runs from: the activation moves the real one under a recording, and this
// copy lets a case do the same without touching the repository.
function supervisorHost() {
  const dir = fs.mkdtempSync(path.join(root, 'host-'));
  for (const d of ['src', 'components']) fs.cpSync(path.join(ROOT, d), path.join(dir, d), { recursive: true });
  fs.copyFileSync(path.join(ROOT, 'package.json'), path.join(dir, 'package.json'));
  return dir;
}

// The fixture task script. A mode file drives the case: `kill` and `throw` interrupt the recording at its first task call,
// `activate` replaces the shared code the supervisor runs from (as an activation does) and lets the recording finish.
function stubSource(host) {
  return `import fs from 'node:fs';
import path from 'node:path';
const CONTROL = ${JSON.stringify(CONTROL)};
const HOST = ${JSON.stringify(host)};
const out = (o) => process.stdout.write(JSON.stringify(o));
const append = (name, text) => fs.appendFileSync(path.join(CONTROL, name), text + '\\n');
const mode = () => { try { return fs.readFileSync(path.join(CONTROL, 'mode'), 'utf8').trim(); } catch { return 'ok'; } };
const setMode = (m) => fs.writeFileSync(path.join(CONTROL, 'mode'), m);
const [cmd] = process.argv.slice(2);
append('task-argv.jsonl', JSON.stringify(process.argv.slice(2)));
if (cmd === 'status') {
  const m = mode();
  if (m === 'kill') { process.kill(process.ppid, 'SIGKILL'); process.exit(0); }
  if (m === 'throw') { process.stderr.write('task status: the ledger is unavailable\\nand the second line must not surface\\n'); process.exit(1); }
  if (m === 'activate') {
    for (const f of ['archon.mjs', 'detach.mjs', 'run-proposal.mjs', 'run-answer.mjs', 'run-wait.mjs', 'run-costs.mjs', 'run-cancel.mjs', 'run-resume.mjs', 'run-start.mjs', 'run-prepare.mjs', 'run-preflight-report.mjs', 'run-effort.mjs', 'run-preflight.mjs', 'task-branch.mjs', 'run-stops.mjs', 'verdict-recording.mjs', 'run-verify.mjs', 'run-listings.mjs']) fs.writeFileSync(path.join(HOST, 'src', f), 'throw new Error("the shared hb moved under the recording");\\n');
    setMode('ok');
  }
  out({ stage: 'REFINING', claim: null });
  process.exit(0);
}
if (cmd === 'record-batch') { append('recorded.jsonl', ${JSON.stringify(UUID)}); out({}); process.exit(0); }
if (cmd === 'history') { out({ history: [] }); process.exit(0); }
if (cmd === 'brief') { out({ claims: [], decisions: [], next: [], settings: {}, runs: [] }); process.exit(0); }
if (cmd === 'list') { out({ tasks: [] }); process.exit(0); }
if (cmd === 'show') { out({ meta: { coordinator: ${JSON.stringify(ACTOR)}, po: 'human:po' } }); process.exit(0); }
process.exit(0);
`;
}

const jsonLines = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n').flatMap((line) => { try { return [JSON.parse(line)]; } catch { return []; } }) : []);
const runsLines = () => jsonLines(statePath(p, 'runs.jsonl'));
const verdictLines = () => runsLines().filter((line) => line.run === UUID && line.verdict);
const taskArgv = () => jsonLines(path.join(CONTROL, 'task-argv.jsonl')).map((args) => args[0]);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(check, what, ms = 60000) {
  const end = performance.now() + ms;
  for (;;) {
    const value = check();
    if (value) return value;
    if (performance.now() > end) throw new Error(`timed out waiting for ${what}`);
    await sleep(50);
  }
}

// The stand-in Archon says hello on PIPE and stays alive until its connection closes.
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

const artifacts = path.join(STATE, 'arch/artifacts/runs', UUID);
const transcript = path.join(STATE, 'arch/logs', `${UUID}.jsonl`);
// A run whose artifacts this release can verify; its worktree is the fixture checkout, so it outlives the recording.
function recordable() {
  fs.mkdirSync(artifacts, { recursive: true });
  fs.writeFileSync(path.join(artifacts, 'provenance.json'), JSON.stringify({ release: 'test', lockFingerprint, builder, baseline }));
  return { id: UUID, transcript_path: transcript, working_path: p, checkout_baseline: { commit: baseline } };
}

// Everything a case starts is ended here, and each run's fixture state is cleared.
const cleanup = async () => {
  const files = fs.existsSync(STATE) ? fs.readdirSync(STATE).filter((f) => f.endsWith('.pid')).map((f) => path.join(STATE, f)) : [];
  for (const file of files) {
    try { const record = JSON.parse(fs.readFileSync(file, 'utf8')); await endRecordedPid(record.pid, record.startTime, { graceMs: 0 }); } catch { /* ended already */ }
  }
  for (const sock of sockets) sock.destroy();
  peers.length = 0;
  await sleep(100);
  resetStandInDirectory(fs, STATE);
  publishStandInState(fs, STATE, { runs: [] });
  for (const f of fs.readdirSync(CONTROL)) fs.rmSync(path.join(CONTROL, f), { force: true });
  fs.rmSync(artifacts, { recursive: true, force: true });
  fs.rmSync(statePath(p, 'runs.jsonl'), { force: true });
  if (fs.existsSync(statePath(p))) for (const f of fs.readdirSync(statePath(p))) if (f.startsWith('last-run-')) fs.rmSync(path.join(statePath(p), f), { force: true });
};
beforeEach(cleanup);

// Starts the real supervisor on the fixture run with a spec, as hb run --detach hands it one.
async function startSupervisor(head) {
  fs.writeFileSync(path.join(statePath(p), 'bin/task.mjs'), stubSource(head));
  const launch = `${Date.now()}-${process.pid}-${randomBytes(4).toString('hex')}`;
  const log = statePath(p, `last-run-${launch}.log`);
  const spec = { launch, token: randomBytes(12).toString('hex'), host: os.hostname(), project: p, bin, workflow: 'hornbook-groom',
    args: [MESSAGE], limits: DEFAULT_LIMITS, dayBefore: { usd: 0, tokens: 0 }, ledgerBefore: baseline,
    billing: 'charged', log, timing: FAST, actor: ACTOR };
  const fd = fs.openSync(log, 'a');
  const child = spawn(process.execPath, [path.join(head, 'src/detach.mjs'), '--supervise'], {
    cwd: p, env: process.env, detached: true, windowsHide: true, stdio: ['pipe', fd, fd],
  });
  fs.closeSync(fd);
  child.stdin.end(JSON.stringify(spec));
  child.stdin.unref?.();
  child.unref();
  const run = await until(() => peers.find((x) => x.role === 'run' && !x.taken), 'the stand-in run').then((x) => { x.taken = true; return x; });
  const owner = await until(() => {
    const file = fs.readdirSync(STATE).find((n) => /^supervisor-\d+\.pid$/.test(n));
    return file ? JSON.parse(fs.readFileSync(path.join(STATE, file), 'utf8')) : null;
  }, 'the supervisor pid');
  // Waited for by its parent, so the killed process is reaped and its pid stops naming a live holder of the record lock.
  const exited = new Promise((resolve) => child.once('exit', resolve));
  return { child, exited, log, run, owner };
}

// Ends the Archon side of the run with its terminal record, as Archon writes it when the workflow completes.
function finishRun(run, detail) {
  const state = JSON.parse(fs.readFileSync(path.join(STATE, 'state.json'), 'utf8'));
  Object.assign(state.runs.find((row) => row.id === UUID), detail);
  publishStandInState(fs, STATE, state);
  run.sock.end();
}
const supervisorEnded = async (exited, owner) => { await exited; await until(() => startTimeOf(owner.pid) !== owner.startTime, 'the supervisor to end'); };

// The parts of hb's pump facts this case needs, taken from the real code: Archon's run list, the journal verdicts, and
// the same hb run --check the pump runs. The task-script facts answer from the fixture script.
function pumpIo() {
  return {
    runs: () => inventoryRuns(p),
    recorded() {
      const out = new Map();
      for (const row of runsLines()) if (row?.run && ['passed', 'blocked'].includes(row.verdict)) out.set(row.run, row.verdict);
      return out;
    },
    check(id) {
      const r = spawnSync(process.execPath, [HB, 'run', '--check', id, '--as', ACTOR, '--json', '--project', p], { cwd: p, encoding: 'utf8', env: process.env, windowsHide: true });
      try { return JSON.parse(r.stdout); } catch { throw new Error(r.stderr.trim() || `hb run --check exited ${r.status}`); }
    },
    brief: () => taskScript(p, ['brief', '--json']),
    roles: () => ({ coordinator: ACTOR, po: 'human:po' }),
    refining: () => [],
    launches: () => ({ tasks: [], unnamed: [] }),
  };
}
const lockRef = () => spawnSync('git', ['for-each-ref', `refs/hb/record/${UUID}`], { cwd: p, encoding: 'utf8', windowsHide: true }).stdout.trim();

test('a recording finishes when the shared code moves under it, and a following check adds no second verdict line', async () => {
  const host = supervisorHost();
  const manual = [];
  const { log, run, owner, exited } = await startSupervisor(host);
  fs.writeFileSync(path.join(CONTROL, 'mode'), 'activate');
  finishRun(run, { status: 'completed', completed_at: new Date().toISOString(), ...recordable() });
  await until(() => verdictLines().length === 1, 'the supervisor to record the ended run');
  await supervisorEnded(exited, owner);
  // The supervisor wrote it itself: no command here checked or waited on the run.
  assert.deepEqual(manual, [], 'no manual hb run --check or --wait recorded the run');
  assert.deepEqual(verdictLines().map((row) => row.verdict), ['blocked']);
  assert.equal(taskArgv().filter((cmd) => cmd === 'record-batch').length, 1, fs.readFileSync(log, 'utf8'));
  // A later plain check finds the run recorded and adds nothing, so the journal keeps one verdict line.
  const check = spawnSync(process.execPath, [HB, 'run', '--check', UUID, '--as', ACTOR, '--json', '--project', p], { cwd: p, encoding: 'utf8', env: process.env, windowsHide: true });
  manual.push(`hb run --check ${UUID}`);
  assert.ok([0, 1].includes(check.status), check.stderr);
  assert.deepEqual(verdictLines().map((row) => row.verdict), ['blocked']);
  assert.deepEqual(manual, [`hb run --check ${UUID}`]);
  assert.equal(lockRef(), '', 'the record lock is released or reclaimable');
});

test('a supervisor killed mid-recording leaves the run unrecorded, and one pump cycle finishes it once', async () => {
  const host = supervisorHost();
  const { run, owner, exited } = await startSupervisor(host);
  fs.writeFileSync(path.join(CONTROL, 'mode'), 'kill');
  finishRun(run, { status: 'completed', completed_at: new Date().toISOString(), ...recordable() });
  await supervisorEnded(exited, owner);
  // The verdict line is written only once the receipts are in, so the killed recording left none.
  assert.deepEqual(verdictLines(), []);
  fs.writeFileSync(path.join(CONTROL, 'mode'), 'ok');
  const said = [];
  await pumpCycle({ actor: ACTOR, builds: 0, grooms: 0, io: pumpIo(), say: (line) => said.push(line) });
  assert.deepEqual(verdictLines().map((row) => row.verdict), ['blocked']);
  assert.equal(taskArgv().filter((cmd) => cmd === 'record-batch').length, 1, said.join('\n'));
  assert.equal(lockRef(), '', 'the record lock is released or reclaimable');
});

test('a recording that throws is reported in exactly one line naming the run and the failure', async () => {
  const host = supervisorHost();
  const { log, run, owner, exited } = await startSupervisor(host);
  fs.writeFileSync(path.join(CONTROL, 'mode'), 'throw');
  finishRun(run, { status: 'completed', completed_at: new Date().toISOString(), ...recordable() });
  await supervisorEnded(exited, owner);
  const lines = fs.readFileSync(log, 'utf8').split('\n');
  const start = lines.findIndex((line) => line.startsWith(`hb: recording run ${UUID} was refused:`));
  assert.notEqual(start, -1, lines.join('\n'));
  assert.equal(lines.filter((line) => line.startsWith(`hb: recording run ${UUID} was refused:`)).length, 1);
  assert.match(lines[start], /the ledger is unavailable/);
  assert.match(lines[start], /must not surface/);
  // The failure stays on that one line: nothing spills into a line of its own after it.
  assert.deepEqual(lines.slice(start + 1).filter(Boolean), []);
});
