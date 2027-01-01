// DH-59: hb hands a run message to Archon through a file when the installed workflow reads one, so a task whose run
// message is long starts; the command-line route keeps its 24,000-character limit. These tests use a stand-in Archon (a
// copy of the Node binary installed as the active release's Archon tool, plus a --require shim), a stub task script and
// disposable git projects, as the existing host run verification test does.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { after } from 'node:test';
import { removeFolder } from './remove-folder.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { armStallDump } from './stall-dump.mjs';
import { sealRelease } from './release-fixture.mjs';
import { prepareRecovery, recoverSourceIntent } from '../src/run-resume.mjs';
import { runWorkflow } from '../src/run-start.mjs';
import { prepareRun } from '../src/run-prepare.mjs';
import { COMMAND_LINE_LIMIT, RUN_MESSAGE_LIMIT, checkRunMessage, messagePointer, preflightRun, prepareMessage, recordedFullMessage, removeMessageFile, restoreMessageFile, runMessageRoute } from '../src/run-preflight.mjs';
import { buildBatch } from '../src/verdict-recording.mjs';
import { verifyRun } from '../src/run-verify.mjs';
import { launchDetached } from '../src/detach.mjs';
import { runMessage as taskRunMessage } from '../components/backlog/lib/format.mjs';
import { buildRelease, builderIdentity } from '../src/build.mjs';
import { install } from '../src/project.mjs';
import { skillsComponent, FIXTURE_SKILLS } from './skill-fixtures.mjs';
import { placeStandIn } from './stand-in-binary.mjs';
import { moment, stillRuns } from './started-pid.mjs';

// DH-906: a case still running after 120 s leaves a dump of what the test holds open (docs/testing.md, "Stalled supervisor tests").
armStallDump(import.meta.url, { folders: [TEST_TMP] });

const repoRoot = path.resolve(import.meta.dirname, '..');
const components = (c) => path.join(repoRoot, 'components', c);
const gate = components('workflows/.shared/gate.mjs');
const cli = path.join(repoRoot, 'bin/hb.mjs');
const detachScript = path.join(repoRoot, 'src/detach.mjs');
const PLAT = `${process.platform}-${process.arch}`;
const NODE_BASE = path.basename(process.execPath);
const ACTOR = 'claude:tester';
const VERSION = 'f'.repeat(64);
const FAST = { confirmMs: 60000, pollMs: 50, heartbeatMs: 100, spendMs: 100, readMs: 60000 };
const READ_ALL = 'Task: $ARTIFACTS_DIR/message.md is the task as hb passed it. Read all of it before you act. If one read is refused or cut short, read it in consecutive line ranges until you reach its last line. If a line is shown shortened, read that line in full another way, for example with a shell command. Do not work from part of it.';

const ROOT = fs.mkdtempSync(path.join(TEST_TMP, 'run-message-'));
const OS_TMP = path.join(ROOT, 'os-tmp');
const HOME = path.join(ROOT, 'home');
const STATE = path.join(ROOT, 'state');
const SHIM = path.join(ROOT, 'shim.cjs');
const BIN = path.join(HOME, '.dev-harness/tools/archon/test', NODE_BASE);
fs.mkdirSync(OS_TMP, { recursive: true });
fs.mkdirSync(STATE, { recursive: true });
fs.mkdirSync(path.dirname(BIN), { recursive: true });
placeStandIn(BIN);

const saved = Object.fromEntries(['HB_HOME', 'NODE_OPTIONS', 'TMPDIR', 'TMP', 'TEMP', 'HB59_STATE', 'HB59_WORKFLOW', 'HB59_STATUS', 'HB59_NODES',
  'HB59_USER_MESSAGE_BASE64', 'HB59_GATE_FILE', 'HB59_CRASH_FILE', 'HB59_RUN_EXIT', 'HB59_WORKING_PATH', 'HB59_CHECKOUT_BASELINE'].map((k) => [k, process.env[k]]));
const restore = () => {
  for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
};
after(() => { restore(); removeFolder(ROOT); });
process.env.HB_HOME = HOME;
process.env.TMPDIR = OS_TMP; process.env.TMP = OS_TMP; process.env.TEMP = OS_TMP;
process.env.HB59_STATE = STATE;

// The stand-in Archon records the run message and the file it names, answers run-list and status reads, and answers a
// get with the last recorded message. A `run` can wait for a gate file, so a detached test can watch the message file
// while the Archon process is still alive.
fs.writeFileSync(SHIM, `if (/[\\\\/]tools[\\\\/]archon[\\\\/]/.test(process.execPath)) {
  const fs = require('fs'), path = require('path'), crypto = require('crypto');
  const [sub] = process.argv.slice(2);
  const state = process.env.HB59_STATE || ${JSON.stringify(STATE)};
  const out = (o) => fs.writeSync(1, JSON.stringify(o));
  const uuid = () => crypto.randomUUID();
  const registration = path.join(state, 'registered-run.json');
  if (sub === 'runs' || sub === 'status') {
    const runs = fs.existsSync(registration) ? [JSON.parse(fs.readFileSync(registration, 'utf8'))] : [];
    out({ runs, total: runs.length });
    process.exit(0);
  }
  if (sub === 'get') {
    const id = process.argv[4];
    let user = process.env.HB59_USER_MESSAGE_BASE64 ? Buffer.from(process.env.HB59_USER_MESSAGE_BASE64, 'base64').toString('utf8') : null;
    if (user === null) { try { user = fs.readFileSync(path.join(state, 'last-message.json'), 'utf8'); } catch { user = ''; } }
    out({ id, workflow_name: process.env.HB59_WORKFLOW || 'hornbook-task', status: process.env.HB59_STATUS || 'completed',
      transcript_path: path.join(state, 'logs', id + '.jsonl'), user_message: user,
      working_path: process.env.HB59_WORKING_PATH || undefined,
      checkout_baseline: process.env.HB59_CHECKOUT_BASELINE ? { commit: process.env.HB59_CHECKOUT_BASELINE } : undefined,
      nodes: JSON.parse(process.env.HB59_NODES || '[]'), started_at: '2026-01-01T00:00:00.000Z', completed_at: '2026-01-01T00:01:00.000Z' });
    process.exit(0);
  }
  if (sub === 'run') {
    const argv = process.argv.slice(2);
    const message = argv[argv.length - 1];
    fs.writeFileSync(path.join(state, 'last-message.json'), message);
    const lines = message.trimEnd().split('\\n');
    const match = lines[lines.length - 1].match(/^Run message: sha256 ([0-9a-f]{64}) at (.+)$/);
    const record = { message, pointer: match ? { sha256: match[1], file: match[2] } : null };
    if (record.pointer) {
      try {
        const bytes = fs.readFileSync(record.pointer.file);
        record.exists = true;
        record.sha256 = crypto.createHash('sha256').update(bytes).digest('hex');
        record.length = bytes.toString('utf8').length;
        record.bytes = bytes.toString('base64');
      } catch { record.exists = false; }
    }
    fs.appendFileSync(path.join(state, 'runs.jsonl'), JSON.stringify(record) + '\\n');
    const id = uuid();
    const pending = registration + '.' + process.pid;
    fs.writeFileSync(pending, JSON.stringify({ id, workflow_name: argv[1], status: 'completed', user_message: message,
      metadata: { workflow_source: { origin: process.cwd() } } }));
    fs.renameSync(pending, registration);
    fs.writeSync(1, 'run log logs/' + id + '.jsonl\\n');
    if (process.env.HB59_GATE_FILE) {
      // Longer than the 60 s the launch has to be confirmed while this process is held.
      const until = Date.now() + 120000;
      while (!fs.existsSync(process.env.HB59_GATE_FILE) && Date.now() < until) {
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
      }
    }
    process.exit(Number(process.env.HB59_RUN_EXIT || 0));
  }
  process.exit(0);
}
// Ends the supervisor by an uncaught error, which runs its exit handlers as a signal would not.
if (process.argv.includes('--supervise') && process.env.HB59_CRASH_FILE) {
  setInterval(() => { if (require('fs').existsSync(process.env.HB59_CRASH_FILE)) throw new Error('an error outside a look'); }, 25).unref();
}`);
process.env.NODE_OPTIONS = `--require="${SHIM.replaceAll('\\', '/')}"`;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const waitFor = async (predicate, ms = 60000) => {
  const end = Date.now() + ms;
  while (!predicate() && Date.now() < end) await sleep(25);
  return predicate();
};
const sha = (data) => createHash('sha256').update(data).digest('hex');
const messageDirs = () => fs.readdirSync(OS_TMP).filter((n) => n.startsWith('hb-run-message-'));
const resetState = () => {
  process.env.HB59_STATE = STATE;
  fs.rmSync(path.join(STATE, 'runs.jsonl'), { force: true });
  fs.rmSync(path.join(STATE, 'last-message.json'), { force: true });
  fs.rmSync(path.join(STATE, 'registered-run.json'), { force: true });
};
const stateRuns = () => (fs.existsSync(path.join(STATE, 'runs.jsonl'))
  ? fs.readFileSync(path.join(STATE, 'runs.jsonl'), 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);

function sh(cwd, ...args) {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', windowsHide: true });
  assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
}

const WORKFLOWS = {
  'hornbook-task': `  - id: provenance # hb:gate
    bash: |
      set -euo pipefail
      node .archon/workflows/hornbook/.shared/gate.mjs provenance "$ARTIFACTS_DIR" "$WORKFLOW_ID" hornbook-task "$ARGUMENTS"
      node .archon/workflows/hornbook/.shared/gate.mjs run-message "$ARTIFACTS_DIR" "$ARGUMENTS"
`,
  'hornbook-selftest': `  - id: provenance # hb:gate
    bash: |
      set -euo pipefail
      node .archon/workflows/hornbook/.shared/gate.mjs run-message "$ARTIFACTS_DIR" "$ARGUMENTS"
`,
  w: `  - id: provenance
    bash: |
      node .archon/workflows/hornbook/.shared/gate.mjs run-message "$ARTIFACTS_DIR" "$ARGUMENTS"
`,
  cmd: `  - id: provenance
    bash: |
      node .archon/workflows/hornbook/.shared/gate.mjs provenance "$ARTIFACTS_DIR" "$WORKFLOW_ID" cmd "$ARGUMENTS"
`,
};

const OFF = { retrospective: 'off' };
// A disposable project with a test release, the workflow copies the route check reads, and (when asked) a stub task
// script whose show and status answer a claimed hornbook-task task.
function project(name, { workflow = [], task = false } = {}) {
  const dir = path.join(ROOT, name);
  const origin = path.join(ROOT, `${name}-origin.git`);
  fs.mkdirSync(dir, { recursive: true });
  fs.mkdirSync(origin, { recursive: true });
  sh(origin, 'init', '-q', '--bare', '-b', 'main');
  sh(dir, 'init', '-q', '-b', 'main');
  sh(dir, 'config', 'user.email', 't@t');
  sh(dir, 'config', 'user.name', 't');
  fs.mkdirSync(path.join(dir, '.harness/releases/test'), { recursive: true });
  // Built by this hb, as hb apply records it, so hb's release check stays silent.
  fs.writeFileSync(path.join(dir, '.harness/active.json'), JSON.stringify({ release: 'test', builder: builderIdentity() }));
  fs.writeFileSync(path.join(dir, '.harness/ledger.json'), JSON.stringify({ release: 'test', files: {}, preexisting: {}, reused: {} }));
  fs.writeFileSync(path.join(dir, '.harness/releases/test/release.json'), JSON.stringify({
    id: 'test', improvement: OFF,
    gates: { 'hornbook-task': ['provenance'], 'hornbook-selftest': ['provenance'], w: [], cmd: [] },
    tools: { archon: { version: 'test', bin: { [PLAT]: NODE_BASE } } },
  }));
  for (const w of workflow) {
    const text = `name: ${w}\nnodes:\n${WORKFLOWS[w]}`;
    fs.mkdirSync(path.join(dir, `.archon/workflows/hornbook/${w}`), { recursive: true });
    fs.writeFileSync(path.join(dir, `.archon/workflows/hornbook/${w}/${w}.yaml`), text);
    // The same workflow as the active release pins it, so a run's own route is readable from its release.
    fs.mkdirSync(path.join(dir, `.harness/releases/test/archon/hornbook/${w}`), { recursive: true });
    fs.writeFileSync(path.join(dir, `.harness/releases/test/archon/hornbook/${w}/${w}.yaml`), text);
  }
  fs.writeFileSync(path.join(dir, '.harness/releases/test/harness-settings.json'), JSON.stringify({ improvement: OFF, jev: false }));
  sealRelease(path.join(dir, '.harness/releases/test'));
  if (task) stubTask(dir);
  fs.writeFileSync(path.join(dir, 'AGENTS.md'), 'base\n');
  sh(dir, 'add', '-A');
  sh(dir, 'commit', '-qm', 'base');
  sh(dir, 'remote', 'add', 'origin', origin);
  sh(dir, 'push', '-q', 'origin', 'main');
  return dir;
}

// The stub task script answers `show` and `status`; both carry the derived claim and gate state a task run preflights.
function stubTask(dir, { title = 'Long task', description = 'description', meta = {} } = {}) {
  const derived = {
    version: VERSION, condition: null, batchBaseline: null, repairs: [], rejection: null,
    claim: { actor: { id: ACTOR }, baseline: 'a'.repeat(40), receipt: 'claim-r1', branch: 'hb/task/DH-59' },
    gates: [{ into: 'IMPLEMENTING', ok: true }],
  };
  const show = {
    id: 'DH-59', version: VERSION, file: 'backlog/tasks/dh-59.md', raw: 'raw', derived,
    meta: { title, integration: 'main', paths: ['src/archon.mjs'], permissions: 'Local edits only.', environment: 'Local Node 22.', dependencies: ['DH-1'], ...meta },
    sections: { description, scope: 'scope', excluded: 'excluded', acceptance: [{ text: 'Do a thing.' }], dod: [{ text: 'Everything passes.' }], plan: '1. step' },
  };
  fs.mkdirSync(path.join(dir, '.harness/bin'), { recursive: true });
  fs.writeFileSync(path.join(dir, '.harness/bin/stub.json'), JSON.stringify({ show, status: { ...derived, parallelMax: 3 } }));
  fs.writeFileSync(path.join(dir, '.harness/bin/task.mjs'), `import fs from 'node:fs';
const data = JSON.parse(fs.readFileSync(new URL('./stub.json', import.meta.url), 'utf8'));
const [cmd, id, ...args] = process.argv.slice(2);
if (Object.hasOwn(data, cmd) && (id !== data.show.id || !args.includes('--json'))) process.exit(1);
process.stdout.write(JSON.stringify(data[cmd] ?? {}));
`);
}

const runGate = (args, options = {}) => spawnSync(process.execPath, [gate, ...args], { encoding: 'utf8', ...options, windowsHide: true });
const pointerLine = (sha256, file) => `Run message: sha256 ${sha256} at ${file}`;
const pointerText = (first, sha256, file) => `${first}\n${pointerLine(sha256, file)}`;

test('#1 the file route gives Archon two lines and the full message from a file, at any length', async () => {
  resetState();
  const title = 'T'.repeat(300);
  const marker = 'LONG-RUN-MESSAGE-MARKER-0123456789';
  const p = project('one', { workflow: ['hornbook-task'], task: true });
  stubTask(p, { title, description: `${marker}\n${'x'.repeat(100000)}` });
  const result = await runWorkflow(p, 'hornbook-task', 'original words', { task: 'DH-59', actor: ACTOR, noWorktree: true, queryTimeout: 120000, pollMs: 50 });
  assert.equal(result.exitCode, 0);
  // DH-3102: a run hb follows in the foreground is watched for sleep as a detached one is.
  assert.deepEqual(result.sleeps, process.platform === 'linux' ? [] : undefined);
  const calls = stateRuns();
  assert.equal(calls.length, 1);
  const call = calls[0];
  const lines = call.message.split('\n');
  assert.equal(lines.length, 2, call.message.slice(0, 300));
  assert.equal(lines[0], `Backlog task DH-59 (version ${VERSION.slice(0, 12)}): ${title}`.slice(0, 200));
  assert.equal(lines[0].length, 200);
  const pointer = lines[1].match(/^Run message: sha256 ([0-9a-f]{64}) at (.+)$/);
  assert.ok(pointer, lines[1]);
  assert.ok(path.isAbsolute(pointer[2]));
  const dir = path.basename(path.dirname(pointer[2]));
  assert.match(dir, /^hb-run-message-[a-zA-Z0-9]{6}$/);
  const expected = path.resolve(OS_TMP, dir, 'message.md').split(path.sep).join('/');
  assert.equal(lines[1], pointerLine(pointer[1], expected));
  assert.equal(call.exists, true, 'the named file exists while Archon runs');
  assert.equal(call.sha256, pointer[1]);
  assert.ok(call.length >= 100000, `${call.length}`);
  const bytes = Buffer.from(call.bytes, 'base64').toString('utf8');
  assert.ok(bytes.includes(marker));
  for (const label of ['Paths (planning and ownership guidance):', 'Permissions (additional authority beyond ordinary local implementation):', 'Environment (where the acceptance checks run):', 'Dependencies:']) assert.ok(bytes.includes(label), label);
  const input = bytes.match(/\nRun input: (?:\d+ notes?, encoded for the workflow steps: )?([A-Za-z0-9+/=]+)(?=\n\nClaim baseline: )/);
  assert.ok(input, 'the full message carries the run input');
  assert.deepEqual(JSON.parse(Buffer.from(input[1], 'base64').toString('utf8')), ['original words']);
  assert.equal(fs.existsSync(pointer[2]), false, 'the folder is removed when the run ends');

  // A short message takes the same two-line shape; an exit 1 still removes the file.
  resetState();
  stubTask(p, { title, description: 'short description' });
  process.env.HB59_RUN_EXIT = '1';
  try {
    const short = await runWorkflow(p, 'hornbook-task', 'short run', { task: 'DH-59', actor: ACTOR, noWorktree: true, queryTimeout: 120000, pollMs: 50 });
    assert.equal(short.exitCode, 1);
    const again = stateRuns();
    assert.equal(again.length, 1);
    assert.equal(again[0].message.split('\n').length, 2);
    assert.equal(again[0].exists, true);
    assert.ok(again[0].length < 100000);
    assert.equal(fs.existsSync(again[0].pointer.file), false);
  } finally { delete process.env.HB59_RUN_EXIT; }
});

// DH-925: deliver keeps the project-wide lock until this hook fires, so it fires once and only when the run is named.
test('onNamed is called once with the run id when Archon names the run, and an error it throws ends the call', async () => {
  resetState();
  const p = project('named', { workflow: ['hornbook-task'], task: true });
  const names = [];
  const result = await runWorkflow(p, 'hornbook-task', 'words', { task: 'DH-59', actor: ACTOR, noWorktree: true, queryTimeout: 120000, pollMs: 50, onNamed: (id) => names.push(id) });
  assert.equal(result.exitCode, 0);
  assert.equal(names.length, 1);
  assert.match(names[0], /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
  assert.equal(result.run, names[0], 'the id it was called with is the run that was recorded');

  // A hook that throws is kept like a launch binding error: raised when the run ends, never inside the stream handler.
  resetState();
  await assert.rejects(runWorkflow(p, 'hornbook-task', 'words', { task: 'DH-59', actor: ACTOR, noWorktree: true, queryTimeout: 120000, pollMs: 50, onNamed: () => { throw new Error('the hook failed'); } }), /the hook failed/);
});

test('#2 a detached run keeps the file until Archon exits, and flushes it on startup failures', async (t) => {
  resetState();
  const p = project('two', { workflow: ['hornbook-task'], task: true });
  stubTask(p, { description: `DETACHED-MARKER\n${'y'.repeat(100000)}` });
  const gateFile = path.join(ROOT, 'release-the-fake');
  fs.rmSync(gateFile, { force: true });
  process.env.HB59_GATE_FILE = gateFile;
  const result = await launchDetached(p, 'hornbook-task', 'detached words', { task: 'DH-59', actor: ACTOR, noWorktree: true, timing: FAST });
  // The supervisor follows the gated Archon, so it runs now; null once the test has seen its end.
  let ranAt = moment();
  const alive = () => ranAt !== null && stillRuns(result.supervisorPid, ranAt);
  const settleSupervisor = async () => {
    assert.ok(await waitFor(() => !alive()), 'the supervisor must exit before the fixture is removed');
    ranAt = null;
  };
  t.after(async () => {
    fs.writeFileSync(gateFile, 'go');
    if (alive()) { try { process.kill(result.supervisorPid, 'SIGKILL'); } catch { /* gone */ } }
    await settleSupervisor().catch(() => {});
    delete process.env.HB59_GATE_FILE;
  });
  assert.ok(result.started, JSON.stringify(result));
  const calls = stateRuns();
  assert.equal(calls.length, 1);
  const call = calls[0];
  const lines = call.message.split('\n');
  assert.equal(lines.length, 2);
  assert.equal(call.exists, true);
  assert.equal(call.sha256, messagePointer(call.message).sha256);
  assert.ok(call.length >= 100000);
  assert.ok(Buffer.from(call.bytes, 'base64').toString('utf8').includes('DETACHED-MARKER'));
  // The launcher has returned, the fake Archon is still running, and the file is still there.
  assert.ok(fs.existsSync(call.pointer.file), 'the file remains after the detached launcher returns');
  fs.writeFileSync(gateFile, 'go');
  assert.ok(await waitFor(() => !fs.existsSync(call.pointer.file)), 'the supervisor removes the folder when Archon exits');
  await settleSupervisor();

  // A launcher whose supervisor cannot start removes the folder itself.
  const beforeDirs = messageDirs().length;
  const savedExec = process.execPath;
  try {
    Object.defineProperty(process, 'execPath', { value: path.join(ROOT, 'no-such-node'), writable: true, configurable: true });
    const w = project('two-launch', { workflow: ['w'] });
    resetState();
    const failed = await launchDetached(w, 'w', 'hello', { noWorktree: true, timing: FAST });
    assert.match(failed.error, /Archon exited before naming a run/);
  } finally {
    Object.defineProperty(process, 'execPath', { value: savedExec, writable: true, configurable: true });
  }
  assert.equal(messageDirs().length, beforeDirs, 'a failed supervisor start leaves no message folder');
  assert.deepEqual(stateRuns(), []);

  // An Archon process that cannot start makes the supervisor remove the folder it owns.
  const dir = fs.mkdtempSync(path.join(OS_TMP, 'hb-run-message-'));
  fs.writeFileSync(path.join(dir, 'message.md'), 'hello');
  const spec = {
    launch: 'L1', token: randomBytes(12).toString('hex'), host: os.hostname(), project: p, bin: path.join(ROOT, 'no-such-archon'),
    workflow: 'w', args: ['--no-worktree', 'hi'], limits: {}, dayBefore: 0, ledgerBefore: null,
    log: path.join(ROOT, 'supervisor.log'), timing: FAST, messageDir: dir,
  };
  const supervisor = spawnSync(process.execPath, [detachScript, '--supervise'], { input: JSON.stringify(spec), encoding: 'utf8', timeout: 120000, windowsHide: true });
  assert.equal(supervisor.status, 1, supervisor.stderr);
  assert.match(supervisor.stdout, /hb: cannot start Archon:/);
  assert.equal(fs.existsSync(dir), false, 'the supervisor removes the folder when Archon cannot start');
});

// DH-3140: the engine goes on when hb's supervisor ends, so its later steps must still get the assignment.
test('a later step reads the assignment from the artifacts copy when the supervisor has ended and the message file is gone', async (t) => {
  resetState();
  const p = project('copy', { workflow: ['hornbook-task'], task: true });
  const [gateFile, crashFile] = ['copy-go', 'copy-crash'].map((name) => path.join(ROOT, name));
  process.env.HB59_GATE_FILE = gateFile;
  process.env.HB59_CRASH_FILE = crashFile;
  const result = await launchDetached(p, 'hornbook-task', 'words', { task: 'DH-59', actor: ACTOR, noWorktree: true, timing: FAST });
  const alive = () => { try { process.kill(result.supervisorPid, 0); return true; } catch (e) { return e.code !== 'ESRCH'; } };
  t.after(async () => {
    fs.writeFileSync(gateFile, 'go');
    fs.writeFileSync(crashFile, '');
    await waitFor(() => !alive());
    delete process.env.HB59_GATE_FILE;
    delete process.env.HB59_CRASH_FILE;
  });
  assert.ok(result.started, JSON.stringify(result));
  const [call] = stateRuns();
  // What the run's first gate leaves in the artifacts while the message file exists.
  const out = path.join(ROOT, 'copy-artifacts');
  const first = runGate(['run-message', out, call.message]);
  assert.equal(first.status, 0, first.stderr);
  const [, source, digest] = Buffer.from(call.bytes, 'base64').toString('utf8').match(/^Task context: source (".*") \(SHA-256 ([0-9a-f]{64})\)\./m);
  fs.copyFileSync(JSON.parse(source), path.join(out, 'task-context.json'));
  assert.equal(sha(fs.readFileSync(path.join(out, 'task-context.json'))), digest);
  fs.writeFileSync(path.join(out, 'provenance.json'), JSON.stringify({ task: call.message }));

  fs.writeFileSync(crashFile, '');
  assert.ok(await waitFor(() => !alive()), 'the supervisor ends while the engine goes on');
  fs.rmSync(path.dirname(call.pointer.file), { recursive: true, force: true });
  const head = (n) => runGate(['head', out, n], { cwd: p, env: { ...process.env, WORKFLOW_ID: 'r1', ARCHON_NODE_EXECUTION: JSON.stringify({ runId: 'r1', path: `review-head-r${n}` }) } });
  const later = head('1');
  assert.equal(later.status, 0, later.stderr);
  // The copy was read, not skipped: a context that does not belong to this assignment is still refused.
  fs.appendFileSync(path.join(out, 'task-context.json'), ' ');
  assert.match(head('2').stderr, /cannot check task context artifact: digest mismatch/);
});

test('#3 gate run-message copies the named file byte for byte and names its size', () => {
  const dir = (name) => { const d = path.join(ROOT, name); fs.rmSync(d, { recursive: true, force: true }); return d; };
  // A short message the launcher wrote, with non-ASCII text and CRLF inside it.
  const body = 'héllo\r\nwörld\r\n';
  const pointer = prepareMessage(body);
  const out = dir('gate-copy');
  const copied = runGate(['run-message', out, pointer.text]);
  assert.equal(copied.status, 0, copied.stderr);
  assert.equal(copied.stdout.trim(), `run message sha256 ${pointer.sha256}, ${body.length} characters`);
  assert.deepEqual(fs.readFileSync(path.join(out, 'message.md')), fs.readFileSync(pointer.file));
  // A trailing CRLF on the argument itself is trimmed, as Archon may pass it.
  const out2 = dir('gate-copy-crlf');
  const crlf = runGate(['run-message', out2, `${pointer.text}\r\n`]);
  assert.equal(crlf.status, 0, crlf.stderr);
  assert.deepEqual(fs.readFileSync(path.join(out2, 'message.md')), fs.readFileSync(pointer.file));
  // No pointer: the message itself is written as UTF-8, with its trailing whitespace trimmed.
  const out3 = dir('gate-plain');
  const plain = runGate(['run-message', out3, 'plain message\r\n']);
  assert.equal(plain.status, 0, plain.stderr);
  assert.equal(plain.stdout.trim(), `run message ${'plain message'.length} characters`);
  assert.deepEqual(fs.readFileSync(path.join(out3, 'message.md')), Buffer.from('plain message'));
  // The three refusals name the exact problem and write nothing.
  const missing = path.join(ROOT, 'missing-message.md');
  const parse = dir('gate-parse');
  const bad = runGate(['run-message', parse, pointerText('first', 'a'.repeat(64), missing)]);
  assert.equal(bad.status, 1);
  assert.equal(bad.stderr.trim(), `GATE FAILED: run message file ${missing} is missing`);
  assert.equal(fs.existsSync(path.join(parse, 'message.md')), false);
  const changedFile = path.join(ROOT, 'changed-message.md');
  fs.writeFileSync(changedFile, 'actual bytes');
  const changedOut = dir('gate-changed');
  const changed = runGate(['run-message', changedOut, pointerText('first', 'b'.repeat(64), changedFile)]);
  assert.equal(changed.status, 1);
  assert.equal(changed.stderr.trim(), `GATE FAILED: run message file ${changedFile} changed: sha256 ${sha(fs.readFileSync(changedFile))}, expected ${'b'.repeat(64)}`);
  assert.equal(fs.existsSync(path.join(changedOut, 'message.md')), false);
  const unparsedOut = dir('gate-unparsed');
  for (const message of [pointerText('first', 'x', missing), `${pointerText('first', 'a'.repeat(64), missing)}\nextra line`, `${pointerLine('a'.repeat(64), missing)}\n${pointerLine('a'.repeat(64), missing)}`]) {
    const r = runGate(['run-message', unparsedOut, message]);
    assert.equal(r.status, 1);
    assert.equal(r.stderr.trim(), 'GATE FAILED: run message pointer does not parse');
    assert.equal(fs.existsSync(path.join(unparsedOut, 'message.md')), false);
  }
});

let built;

test('#4 the built workflows read the whole run message and keep their gates', async () => {
  const builderDir = path.join(ROOT, 'builder');
  fs.mkdirSync(builderDir, { recursive: true });
  fs.writeFileSync(path.join(builderDir, 'harness.json'), JSON.stringify({
    name: 'fixture', version: '1.0.0', agents: ['claude', 'codex'],
    archon: { provider: 'codex', model: 'm', effort: 'low', workflowSkills: FIXTURE_SKILLS },
    checks: { ok: 'node -e 0' },
    components: {
      core: { kind: 'plugin', source: { type: 'local', path: components('core') } },
      policy: { kind: 'policy', source: { type: 'local', path: components('policy') } },
      skills: skillsComponent(path.join(builderDir, 'skills')),
      workflows: { kind: 'workflows', source: { type: 'local', path: components('workflows') }, include: ['.shared', 'hornbook-task', 'hornbook-selftest'] },
    },
  }));
  built = await buildRelease(builderDir, { outDir: fs.mkdtempSync(path.join(TEST_TMP, 'release-')) });
  const target = path.join(ROOT, 'installed');
  fs.mkdirSync(target, { recursive: true });
  sh(target, 'init', '-q', '-b', 'main');
  sh(target, 'config', 'user.email', 't@t');
  sh(target, 'config', 'user.name', 't');
  fs.writeFileSync(path.join(target, 'AGENTS.md'), 'base\n');
  sh(target, 'add', '-A');
  sh(target, 'commit', '-qm', 'base');
  install(target, built.dir);
  const yaml = (w) => fs.readFileSync(path.join(target, `.archon/workflows/hornbook/${w}/${w}.yaml`), 'utf8');
  const task = yaml('hornbook-task');
  const self = yaml('hornbook-selftest');
  const blocks = (text) => [...text.matchAll(/^  - id: ([\w-]+)[^\n]*\n([\s\S]*?)(?=^  - id: |$(?![\s\S]))/gm)].map((m) => ({ id: m[1], text: m[0], at: m.index }));
  const block = (text, id) => blocks(text).find((b) => b.id === id)?.text ?? '';
  const provenance = block(task, 'provenance');
  assert.match(provenance, /gate\.mjs provenance "\$ARTIFACTS_DIR"/);
  assert.ok(provenance.indexOf('gate.mjs provenance') < provenance.indexOf('gate.mjs run-message'), 'run-message follows provenance');
  assert.match(provenance, /gate\.mjs run-message "\$ARTIFACTS_DIR" "\$ARGUMENTS"/);
  const selfProvenance = block(self, 'provenance');
  assert.match(selfProvenance, /gate\.mjs run-message "\$ARTIFACTS_DIR" "\$ARGUMENTS"/);
  // $ARGUMENTS reaches no node but the provenance gate.
  for (const [name, text] of [['hornbook-task', task], ['hornbook-selftest', self]]) {
    for (const b of blocks(text)) {
      const count = (b.text.match(/\$ARGUMENTS/g) ?? []).length;
      if (b.id !== 'provenance') assert.equal(count, 0, `${name} ${b.id}`);
    }
    assert.ok((text.match(/\$ARGUMENTS/g) ?? []).length > 0, `${name} reads $ARGUMENTS`);
  }
  // Every prompt that plans, designs, implements, reviews or fixes reads the whole message.
  const promptIds = blocks(task).map((b) => b.id).filter((id) => /^(plan|design-review|implement|review|fix)(-r\d+)?$/.test(id));
  for (const id of promptIds) assert.ok(block(task, id).includes(READ_ALL), `the ${id} prompt reads the whole task`);
  for (const id of ['implement', 'review-r1', 'review-r2', 'review-r3', 'fix-r1', 'fix-r2', 'fix-r3']) assert.ok(promptIds.includes(id), `${id} is a prompt node`);
  const implement = block(task, 'implement');
  const input = taskRunMessage({ id: 'DH-59', version: VERSION, title: 'T',
    sections: { description: 'D', scope: 'Keep scope', excluded: 'No publication', acceptance: [{ text: 'A' }], dod: [], plan: 'P' },
    meta: { paths: ['src/a.mjs'], permissions: 'none' } }, { batchBaseline: 'b'.repeat(40), integration: 'main' });
  assert.ok(input.includes('Paths (planning and ownership guidance):\n- src/a.mjs'));
  assert.ok(input.includes('Permissions (additional authority beyond ordinary local implementation): none'));
  assert.ok(input.includes('Scope:\nKeep scope'));
  assert.ok(input.includes('Excluded:\nNo publication'));
  assert.match(implement, /When additional touched paths become known[\s\S]*path-ownership[\s\S]*Proceed on clear or shared[\s\S]*blocked, unavailable or unknown/);
  assert.match(implement, /Scope, Excluded, read-only roles and restrictions on secrets/);
  assert.ok('Paths (planning and ownership guidance):'.length + 'Permissions (additional authority beyond ordinary local implementation):'.length <=
    'Paths (the only files and folders this task may change):'.length + "Permissions (what this task may do beyond editing its paths and running the project's checks):".length);
  // This release has no plan or design-review node (commit a4304ae7 removed them); if one returns, the check above covers it.
  for (const id of ['plan', 'design-review']) assert.equal(promptIds.includes(id), false, `${id} is not in this release`);
  // The selftest fails a required check and rejects a structured output when the message says so.
  const required = block(self, 'required-check');
  const structured = block(self, 'structured');
  assert.match(required, /message=\$\(cat "\$ARTIFACTS_DIR\/message\.md"\)/);
  assert.match(required, /\*FAIL\*/);
  assert.match(structured, /message=\$\(cat "\$ARTIFACTS_DIR\/message\.md"\)/);
  assert.match(structured, /\*REJECT\*/);
  const release = JSON.parse(fs.readFileSync(path.join(built.dir, 'release.json'), 'utf8'));
  assert.deepEqual(release.gates['hornbook-task'], ['provenance', 'verify', 'final-gate']);
  assert.deepEqual(release.gates['hornbook-selftest'], ['provenance', 'required-check', 'verdict-gate', 'final-gate']);
});

test('#5 verifyRun checks the recorded pointer and the run message.md', () => {
  resetState();
  const p = project('verify', { workflow: ['hornbook-selftest'] });
  const artifact = (run) => path.join(STATE, 'artifacts', 'runs', run);
  const message = 'the task as hb passed it';
  const pointer = prepareMessage(message);
  const detailEnv = { workflow: 'hornbook-selftest', status: 'completed', nodes: JSON.stringify([{ nodeId: 'provenance', state: 'completed' }]) };
  const setDetail = (recorded, nodes = detailEnv.nodes) => {
    process.env.HB59_WORKFLOW = detailEnv.workflow;
    process.env.HB59_STATUS = detailEnv.status;
    process.env.HB59_NODES = nodes;
    process.env.HB59_USER_MESSAGE_BASE64 = Buffer.from(recorded, 'utf8').toString('base64');
  };
  try {
    // Matching: no AC #5 problem, and the record passes.
    setDetail(pointer.text);
    fs.mkdirSync(artifact('match'), { recursive: true });
    fs.copyFileSync(pointer.file, path.join(artifact('match'), 'message.md'));
    const match = verifyRun(p, 'match', 'hornbook-selftest', { surfaces: false });
    for (const problem of ['run message pointer unreadable in run', 'run message missing in run: message.md', 'run message changed in run: message.md']) assert.ok(!match.problems.includes(problem), problem);
    assert.equal(match.verdict, 'passed');
    // Missing.
    setDetail(pointer.text);
    const missing = verifyRun(p, 'missing', 'hornbook-selftest', { surfaces: false });
    assert.equal(missing.verdict, 'blocked');
    assert.ok(missing.problems.includes('run message missing in run: message.md'));
    // Changed.
    setDetail(pointer.text);
    fs.mkdirSync(artifact('changed'), { recursive: true });
    fs.writeFileSync(path.join(artifact('changed'), 'message.md'), 'changed after the run');
    const changed = verifyRun(p, 'changed', 'hornbook-selftest', { surfaces: false });
    assert.equal(changed.verdict, 'blocked');
    assert.ok(changed.problems.includes('run message changed in run: message.md'));
    // A pointer that does not parse blocks the verdict.
    setDetail('Backlog task X\nRun message: not a pointer');
    const unreadable = verifyRun(p, 'unreadable', 'hornbook-selftest', { surfaces: false });
    assert.equal(unreadable.verdict, 'blocked');
    assert.ok(unreadable.problems.includes('run message pointer unreadable in run'));
    // No Run message: line: none of the three, even without message.md.
    setDetail('Backlog task X');
    const plain = verifyRun(p, 'plain', 'hornbook-selftest', { surfaces: false });
    for (const problem of ['run message pointer unreadable in run', 'run message missing in run: message.md', 'run message changed in run: message.md']) assert.ok(!plain.problems.includes(problem), problem);
    // Only a completed provenance node applies the check.
    setDetail(pointer.text, JSON.stringify([{ nodeId: 'provenance', state: 'failed' }]));
    const failed = verifyRun(p, 'failed-provenance', 'hornbook-selftest', { surfaces: false });
    for (const problem of ['run message pointer unreadable in run', 'run message missing in run: message.md', 'run message changed in run: message.md']) assert.ok(!failed.problems.includes(problem), problem);
  } finally {
    for (const k of ['HB59_WORKFLOW', 'HB59_STATUS', 'HB59_NODES', 'HB59_USER_MESSAGE_BASE64']) {
      if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k];
    }
  }
  resetState();
});

test('B1: restoreMessageFile puts the recorded message file back, and refuses a foreign path or changed text', () => {
  const text = 'Backlog task DH-59\nsecond line with CRLF\r\nand a non-ASCII ✓';
  const prepared = prepareMessage(text);
  try {
    fs.rmSync(prepared.dir, { recursive: true, force: true });
    const restored = restoreMessageFile(prepared.text, text);
    assert.equal(fs.readFileSync(prepared.file, 'utf8'), text);
    assert.equal(sha(fs.readFileSync(prepared.file)), prepared.sha256);
    assert.equal(path.resolve(restored.dir), path.resolve(prepared.dir));
    assert.throws(() => restoreMessageFile(pointerText('first', sha(text), path.join(ROOT, 'not-hb', 'message.md')), text), /not an hb run message file/);
    assert.throws(() => restoreMessageFile(prepared.text, 'changed'), /does not match the recorded pointer sha256/);
  } finally { removeMessageFile(prepared.dir); }
});

test('B1: recoverSourceIntent matches the launch proof against the full message behind a file-route pointer', () => {
  const text = 'Backlog task DH-59\nbody\nmore';
  const prepared = prepareMessage(text);
  const root = fs.mkdtempSync(path.join(ROOT, 'recover-source-'));
  try {
    const project = path.join(root, 'project');
    const artifacts = path.join(root, 'state/artifacts/runs/run-1');
    fs.mkdirSync(path.join(project, '.harness'), { recursive: true });
    fs.mkdirSync(artifacts, { recursive: true });
    fs.writeFileSync(path.join(artifacts, 'message.md'), text);
    const version = 'f'.repeat(64);
    const baseline = 'a'.repeat(40);
    const claimBaseline = 'b'.repeat(40);
    fs.writeFileSync(path.join(artifacts, 'task-context.json'), JSON.stringify({ id: 'DH-59', version, derived: { version } }));
    const proof = { task: 'DH-59', branch: 'hb/hornbook-task-1', actor: 'claude:tester', version, claimBaseline, baseline, release: 'test', messageHash: sha(text) };
    fs.writeFileSync(path.join(project, '.harness/runs.jsonl'), `${JSON.stringify({ workflow: 'hornbook-task', deliveryLaunch: proof })}\n`);
    const record = {
      run: 'run-1', workflow: 'hornbook-task', artifacts, baseline,
      provenance: { run: 'run-1', workflow: 'hornbook-task', task: prepared.text, branch: proof.branch, release: 'test', baseline, claimBaseline, criteriaSnapshot: { id: 'DH-59', version: version.slice(0, 12) } },
    };
    const status = { version, claim: { actor: { id: 'claude:tester' }, baseline: claimBaseline } };
    const list = () => ({ runs: [{ id: 'run-1', workflow_name: 'hornbook-task', user_message: prepared.text }], total: 1 });
    const lines = () => fs.readFileSync(path.join(project, '.harness/runs.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    assert.equal(recoverSourceIntent(project, record, 'claude:tester', prepared.text, status, list), true);
    assert.equal(lines().at(-1).run, 'run-1');
  } finally {
    removeMessageFile(prepared.dir);
    removeFolder(root);
  }
});

test('B1: prepareRecovery rebuilds and hashes the full message behind a file-route pointer', () => {
  resetState();
  const p = project('recover', { workflow: ['hornbook-task'], task: true });
  const full = `Backlog task DH-59 (version ${VERSION.slice(0, 12)}): Long task\n\nDescription\n\n${'body line\n'.repeat(20)}`;
  const prepared = prepareMessage(full);
  const keys = ['HB59_WORKFLOW', 'HB59_STATUS', 'HB59_NODES', 'HB59_USER_MESSAGE_BASE64', 'HB59_WORKING_PATH', 'HB59_CHECKOUT_BASELINE'];
  const before = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
  const runId = '00000000-0000-4000-8000-000000000059';
  const wt = path.join(ROOT, 'recover-wt');
  try {
    sh(p, 'worktree', 'add', '-q', '-b', 'hb/hornbook-task-1', wt);
    const baseline = sh(wt, 'rev-parse', 'HEAD');
    const art = path.join(STATE, 'artifacts', 'runs', runId);
    fs.mkdirSync(art, { recursive: true });
    fs.copyFileSync(prepared.file, path.join(art, 'message.md'));
    fs.writeFileSync(path.join(art, 'provenance.json'), JSON.stringify({
      run: runId, workflow: 'hornbook-task', task: prepared.text, branch: 'hb/hornbook-task-1', baseline,
      claimBaseline: 'a'.repeat(40), release: 'test', criteriaSnapshot: { id: 'DH-59', version: VERSION.slice(0, 12) },
    }));
    const proof = {
      task: 'DH-59', branch: 'hb/hornbook-task-1', taskBranch: 'hb/task/DH-59', actor: ACTOR, version: VERSION,
      claimBaseline: 'a'.repeat(40), claimReceipt: 'claim-r1', baseline, release: 'test', messageHash: sha(full),
    };
    fs.mkdirSync(path.join(p, '.harness'), { recursive: true });
    fs.writeFileSync(path.join(p, '.harness/runs.jsonl'), `${JSON.stringify({ run: runId, workflow: 'hornbook-task', deliveryLaunch: proof })}\n`);
    process.env.HB59_WORKFLOW = 'hornbook-task';
    process.env.HB59_STATUS = 'failed';
    process.env.HB59_NODES = '[]';
    process.env.HB59_USER_MESSAGE_BASE64 = Buffer.from(prepared.text, 'utf8').toString('base64');
    process.env.HB59_WORKING_PATH = wt;
    process.env.HB59_CHECKOUT_BASELINE = baseline;
    // The recorded message stays exactly what Archon saw; the full text is rebuilt from the gate's artifact copy.
    assert.equal(recordedFullMessage(art, prepared.text), full);
    const resume = prepareRecovery(p, { mode: 'resume', runId, actor: ACTOR });
    assert.equal(resume.message, prepared.text);
    assert.equal(resume.messageText, full);
    // An adoption hashes the full message, as the original launch proof did, not the recorded pointer.
    const adopt = prepareRecovery(p, { mode: 'adopt', runId, actor: ACTOR });
    assert.equal(adopt.adoptProof.messageHash, sha(full));
  } finally {
    for (const k of keys) if (before[k] === undefined) delete process.env[k]; else process.env[k] = before[k];
    removeMessageFile(prepared.dir);
    removeFolder(wt);
    resetState();
  }
});

test('#6 both routes refuse before any Archon process or file write', () => {
  resetState();
  const beforeDirs = messageDirs().length;
  const w = project('routes-file', { workflow: ['w'] });
  const cmd = project('routes-cmd', { workflow: ['cmd'] });
  assert.equal(runMessageRoute(w, 'w'), 'file');
  assert.equal(runMessageRoute(cmd, 'cmd'), 'command-line');
  assert.equal(runMessageRoute(cmd, 'absent'), 'command-line');
  // The pure checks give the exact text at both boundaries.
  assert.equal(checkRunMessage('w', 'file', 'x'.repeat(RUN_MESSAGE_LIMIT)), undefined);
  assert.throws(() => checkRunMessage('w', 'file', 'x'.repeat(RUN_MESSAGE_LIMIT + 1)), (e) => e.message === `the run message is ${RUN_MESSAGE_LIMIT + 1} characters, over the 200,000-character limit; split the task`);
  assert.equal(checkRunMessage('cmd', 'command-line', 'x'.repeat(COMMAND_LINE_LIMIT)), undefined);
  assert.throws(() => checkRunMessage('cmd', 'command-line', 'x'.repeat(COMMAND_LINE_LIMIT + 1)), (e) => e.message === `the run message is ${COMMAND_LINE_LIMIT + 1} characters, over the 24,000-character limit: cmd takes the message on the command line, which Windows caps near 32,000 characters, so shorten the message or activate a release whose workflow reads the run message from a file`);
  // File route: only the first line reaches Archon, so only it may not start with the label.
  assert.throws(() => checkRunMessage('w', 'file', 'Run message: hello\nbody'), (e) => e.message === 'a run message line may not start with "Run message:"; hb keeps that for its pointer to the message file');
  assert.equal(checkRunMessage('w', 'file', 'body\nRun message: inside the file is fine'), undefined);
  // Command-line route: the whole text reaches Archon, so a label on any line is refused.
  assert.throws(() => checkRunMessage('cmd', 'command-line', 'body\nRun message: hi'), (e) => e.message === 'a run message line may not start with "Run message:"; hb keeps that for its pointer to the message file');
  // prepareRun refuses through the installed route before any file or Archon process.
  assert.throws(() => prepareRun(w, 'w', 'x'.repeat(RUN_MESSAGE_LIMIT + 1), { noWorktree: true }), (e) => e.message.startsWith(`the run message is ${RUN_MESSAGE_LIMIT + 1} characters, over the 200,000-character limit; split the task`));
  assert.throws(() => prepareRun(cmd, 'cmd', 'x'.repeat(COMMAND_LINE_LIMIT + 1), { noWorktree: true }), (e) => e.message.startsWith(`the run message is ${COMMAND_LINE_LIMIT + 1} characters, over the 24,000-character limit: cmd`));
  // A name the release does not install is refused before its message is read (DH-1456).
  assert.throws(() => prepareRun(cmd, 'absent', 'x'.repeat(COMMAND_LINE_LIMIT + 1), { noWorktree: true }), (e) => e.message.startsWith('absent is not a workflow of the active release'));
  assert.throws(() => prepareRun(w, 'w', 'Run message: hello\nbody', { noWorktree: true }), (e) => e.message.startsWith('a run message line may not start with "Run message:"'));
  assert.throws(() => prepareRun(cmd, 'cmd', 'body\nRun message: hi', { noWorktree: true }), (e) => e.message.startsWith('a run message line may not start with "Run message:"'));
  // Nothing was written or started.
  assert.equal(messageDirs().length, beforeDirs);
  assert.deepEqual(stateRuns(), []);
});

test('#7 --message-file reads UTF-8, strips only a BOM and trailing line breaks, and refuses bad uses', () => {
  resetState();
  const p = project('cli', { workflow: ['cmd', 'w'] });
  const file = path.join(ROOT, 'message.txt');
  const cliHome = path.join(ROOT, 'cli-home');
  fs.mkdirSync(cliHome, { recursive: true });
  const run = (...args) => spawnSync(process.execPath, [cli, 'run', ...args, '--project', p], { encoding: 'utf8', windowsHide: true, env: { ...process.env, HB_PROC_ROOT: TEST_TMP, HB_PROC_START: '1', HOME: cliHome, XDG_CONFIG_HOME: path.join(cliHome, '.config') } });
  // 24000 characters with a BOM and trailing CRLFs is accepted: both are stripped, and nothing else.
  fs.writeFileSync(file, `﻿${'x'.repeat(24000)}\r\n\r\n`);
  const accepted = run('cmd', '--preflight', '--message-file', file);
  assert.equal(accepted.status, 0, accepted.stdout + accepted.stderr);
  assert.doesNotMatch(accepted.stdout + accepted.stderr, /24,000-character/);
  // 24001 plain characters is refused, so the BOM and the trailing breaks were not counted.
  fs.writeFileSync(file, 'x'.repeat(24001));
  const refused = run('cmd', '--preflight', '--message-file', file);
  assert.equal(refused.status, 1);
  assert.match(refused.stdout, /unmet: the run message is 24001 characters, over the 24,000-character limit: cmd takes the message on the command line/);
  // An interior CRLF is not stripped: 23999 + CRLF + one character is 24002.
  fs.writeFileSync(file, `${'x'.repeat(23999)}\r\nx`);
  const interior = run('cmd', '--preflight', '--message-file', file);
  assert.equal(interior.status, 1);
  assert.match(interior.stdout, /the run message is 24002 characters/);
  // The file text, not words, is what the file route checks: a first line naming the pointer is refused.
  fs.writeFileSync(file, 'Run message: hello\nbody');
  const reserved = run('w', '--preflight', '--message-file', file);
  assert.equal(reserved.status, 1);
  assert.match(reserved.stdout, /a run message line may not start with "Run message:"; hb keeps that for its pointer to the message file/);
  // Both words and the option; an unreadable file; and --check, each through hb's one-line handler.
  const both = run('cmd', 'words', '--message-file', file);
  assert.equal(both.status, 1);
  assert.equal(both.stderr.trim(), 'hb: give the message as words or with --message-file, not both');
  const missing = path.join(ROOT, 'no-such-message.txt');
  const unreadable = run('cmd', '--message-file', missing);
  assert.equal(unreadable.status, 1);
  assert.ok(unreadable.stderr.startsWith(`hb: cannot read --message-file ${missing}: `), unreadable.stderr);
  const check = run('--check', randomUUID(), '--message-file', file);
  assert.equal(check.status, 1);
  assert.equal(check.stderr.trim(), 'hb: --message-file goes with a new run; --check reads the message Archon recorded');
  // A hornbook-task run puts the file's text where the words would go: the coordinator's run input.
  const taskProject = project('cli-task', { workflow: ['hornbook-task'], task: true });
  const text = 'from the file\r\nwith its own line breaks';
  const pre = preflightRun(taskProject, 'hornbook-task', text, { task: 'DH-59', actor: ACTOR, noWorktree: true });
  assert.match(pre.message, /^Backlog task DH-59 /);
  const input = pre.message.match(/\nRun input: (?:\d+ notes?, encoded for the workflow steps: )?([A-Za-z0-9+/=]+)(?=\n\nClaim baseline: )/);
  assert.ok(input);
  assert.deepEqual(JSON.parse(Buffer.from(input[1], 'base64').toString('utf8')), [text]);
});

test('#8 the provenance gate keeps the short pointer in provenance.task and still names the task', () => {
  assert.ok(built, 'the release built for #4 is reused');
  const p = project('provenance');
  fs.cpSync(path.join(built.dir, 'archon/hornbook/.shared'), path.join(p, '.archon/workflows/hornbook/.shared'), { recursive: true });
  fs.mkdirSync(path.join(p, '.archon/workflows/hornbook/hornbook-task'), { recursive: true });
  fs.copyFileSync(path.join(built.dir, 'archon/hornbook/hornbook-task/hornbook-task.yaml'), path.join(p, '.archon/workflows/hornbook/hornbook-task/hornbook-task.yaml'));
  const identity = path.join(p, '.archon/workflows/hornbook/.shared/identity.json');
  fs.writeFileSync(identity, JSON.stringify({ release: 'rel-test', lockFingerprint: 'lf-test', provider: 'codex', model: 'm', effort: 'low' }));
  fs.writeFileSync(path.join(p, '.harness/active.json'), JSON.stringify({ release: 'rel-test', lockFingerprint: 'lf-test', builder: builderIdentity() }));
  sh(p, 'add', '-A');
  sh(p, 'commit', '-qm', 'provenance fixture');
  const full = `Backlog task DH-59 (version ${VERSION.slice(0, 12)}): Test task
Batch baseline: ${'b'.repeat(40)}
Review range: origin/main...HEAD

Outcome:
do the thing

Paths (planning and ownership guidance): none

Permissions (additional authority beyond ordinary local implementation): none

Environment (where the acceptance checks run): none

Dependencies: none

Acceptance criteria:
1. Do the thing.

Definition of done:
Everything passes.

Run input: ${Buffer.from(JSON.stringify(['hidden notes'])).toString('base64')}

Claim baseline: ${'a'.repeat(40)}`;
  const pointer = prepareMessage(full);
  const out = path.join(ROOT, 'provenance-out');
  fs.mkdirSync(out, { recursive: true });
  const r = spawnSync(process.execPath, [gate, 'provenance', out, 'run-8', 'hornbook-task', pointer.text], { cwd: p, encoding: 'utf8', windowsHide: true });
  assert.equal(r.status, 0, r.stderr);
  const record = JSON.parse(fs.readFileSync(path.join(out, 'provenance.json'), 'utf8'));
  assert.equal(record.task, pointer.text, 'provenance.task holds the short message hb passed');
  assert.equal(record.workflow, 'hornbook-task');
  assert.equal(record.run, 'run-8');
  assert.equal(record.criteriaSnapshot.id, 'DH-59');
  assert.equal(record.criteriaSnapshot.version, VERSION.slice(0, 12));
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(out, 'run-input.json'), 'utf8')), ['hidden notes']);
  // buildBatch still takes the task id from the first line of the short message.
  const artifacts = fs.mkdtempSync(path.join(ROOT, 'batch-'));
  const batch = buildBatch({
    workflow: 'hornbook-task', run: randomUUID(), provenance: { task: pointer.text, release: 'rel-test' }, baseline: 'a'.repeat(40),
    verdict: 'passed', problems: [], nodes: {}, tokens: { run: { input: 0, output: 0, costUsd: 0 } }, spend: { usd: 0, tokens: 0 },
  }, { actor: ACTOR, artifacts, status: { batchBaseline: null }, head: null, tree: null });
  assert.equal(batch.id, 'DH-59');
  assert.ok(batch.batch);
});

test('#12 the four new blocks sit between Excluded and Acceptance criteria, with none for empty fields', () => {
  const sections = { description: 'D', scope: 'S', excluded: 'E', acceptance: [{ text: 'A' }], dod: [{ text: 'B' }], plan: 'P' };
  const message = taskRunMessage({ id: 'DH-59', version: VERSION, title: 'T', sections,
    meta: { paths: ['src/a.mjs', 'docs/b.md'], permissions: 'Local edits only.', environment: 'Local Node 22.', dependencies: ['DH-1', 'DH-2'] } },
  { batchBaseline: 'b'.repeat(40), integration: 'main' });
  const start = message.indexOf('Excluded:\nE');
  const end = message.indexOf('Acceptance criteria:');
  assert.ok(start >= 0 && end > start);
  const middle = message.slice(start, end);
  assert.ok(middle.includes('Paths (planning and ownership guidance):\n- src/a.mjs\n- docs/b.md'));
  assert.ok(middle.includes("Permissions (additional authority beyond ordinary local implementation): Local edits only."));
  assert.ok(middle.includes('Environment (where the acceptance checks run): Local Node 22.'));
  assert.ok(middle.includes('Dependencies: DH-1, DH-2'));
  const order = ['Paths (', 'Permissions (', 'Environment (', 'Dependencies:'].map((l) => middle.indexOf(l));
  assert.deepEqual(order, [...order].sort((a, b) => a - b));
  // Every other block keeps its place: Outcome, Scope, Excluded before; Acceptance criteria, Definition of done, Plan after.
  const labels = ['Outcome:', 'Scope:', 'Excluded:', 'Paths (', 'Permissions (', 'Environment (', 'Dependencies:', 'Acceptance criteria:', 'Definition of done:', 'Plan (advisory):'];
  const at = labels.map((l) => message.indexOf(l));
  assert.deepEqual(at, [...at].sort((a, b) => a - b));
  for (const meta of [{}, { paths: [], permissions: '', environment: '', dependencies: [] }]) {
    const none = taskRunMessage({ id: 'DH-59', version: VERSION, title: 'T', sections, meta }, { batchBaseline: 'b'.repeat(40), integration: 'main' });
    assert.match(none, /Paths \(planning and ownership guidance\): none\n\nPermissions \(additional authority beyond ordinary local implementation\): none\n\nEnvironment \(where the acceptance checks run\): none\n\nDependencies: none/);
  }
});
