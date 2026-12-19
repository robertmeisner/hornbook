// DH-1972: hb pump releases a stale run (Archon shows it running, its owner process on this machine is gone) only after
// abandonAdvice saved its work. An unsafe run gets no `workflow abandon` and no journal line; a safe one gets one abandon
// and one interrupted line once Archon reports it settled. A temporary git repository, the Archon stand-in (its calls are
// in argv.jsonl) and a task script that answers one status call, as in test/stale-run-checkpoint.test.mjs.
import { after, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { TEST_TMP } from './temp-root.mjs';
import { publishStandInState, resetStandInDirectory, standInSource } from './archon-stand-in.mjs';
import { DEAD_PID, installDeadPid } from './dead-pid.mjs';
import { releaseStaleRun } from '../src/archon.mjs';
import { builderIdentity } from '../src/build.mjs';
import { importHost } from '../src/host.mjs';
import { installWorkflows, ledgerFiles, releaseContent, writeLock, writeWorkflows } from './release-fixture.mjs';
import { placeStandIn } from './stand-in-binary.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const UUID = 'fedcba01-2345-4789-abcd-ef0123456789';
const root = fs.mkdtempSync(path.join(TEST_TMP, 'stale-run-release-'));
const home = path.join(root, 'home');
const p = path.join(root, 'project');
const STATE = path.join(root, 'state');
const bin = path.join(home, '.dev-harness/tools/archon/0.14.0', path.basename(process.execPath));
const plat = `${process.platform}-${process.arch}`;
const RUNS_FILE = path.join(p, '.harness/runs.jsonl');

const sh = (cwd, ...args) => {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', windowsHide: true });
  assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
};
const write = (dir, rel, data) => { const f = path.join(dir, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, data); };

// The project: an active release with the stand-in Archon, and a task script that answers `status DH-7` with a claim of src/.
fs.mkdirSync(path.dirname(bin), { recursive: true });
placeStandIn(bin);
fs.mkdirSync(STATE, { recursive: true });
sh(root, 'init', '-q', '-b', 'main', p);
const rel = path.join(p, '.harness/releases/test');
fs.mkdirSync(rel, { recursive: true });
const facts = writeWorkflows(rel, { 'hornbook-selftest': ['x'] });
installWorkflows(p, rel);
const tools = { archon: { version: '0.14.0', bin: { [plat]: path.basename(process.execPath) } } };
const lockFingerprint = writeLock(rel, tools);
const content = releaseContent(rel);
const builder = builderIdentity();
fs.writeFileSync(path.join(p, '.harness/active.json'), JSON.stringify({ release: 'test', content, lockFingerprint, builder }));
fs.writeFileSync(path.join(p, '.harness/ledger.json'), JSON.stringify({ release: 'test', files: ledgerFiles(rel), preexisting: {}, reused: {} }));
fs.writeFileSync(path.join(rel, 'release.json'), JSON.stringify({ id: 'test', content, lockFingerprint, skills: {}, gates: facts.gates, sessions: facts.sessions, tools }));
importHost(ROOT, builder, { HB_HOME: home });
write(p, '.harness/bin/task.mjs', `process.stdout.write(${JSON.stringify(JSON.stringify({ claim: { paths: ['src/'], branch: 'hb/task/DH-7' } }))});\n`);
sh(p, 'config', 'user.name', 'Test');
sh(p, 'config', 'user.email', 'test@example.invalid');
write(p, 'src/a.txt', 'a\n');
sh(p, 'add', 'src');
sh(p, 'commit', '-qm', 'init');
const origin = path.join(root, 'origin.git');
sh(root, 'init', '-q', '--bare', origin);
sh(p, 'remote', 'add', 'origin', origin);
sh(p, 'push', '-q', 'origin', 'main');
sh(p, 'branch', 'hb/task/DH-7', 'main');
sh(p, 'push', '-q', 'origin', 'hb/task/DH-7');

const shim = path.join(root, 'shim.cjs');
fs.writeFileSync(shim, standInSource({ STATE, PIPE: path.join(root, 'ipc'), UUID, HELLO_GRANDCHILD: '' }));
const previous = Object.fromEntries(['HB_HOME', 'NODE_OPTIONS'].map((k) => [k, process.env[k]]));
Object.assign(process.env, { HB_HOME: home, NODE_OPTIONS: `--require="${shim.replaceAll('\\', '/')}"` });
after(() => { for (const [k, v] of Object.entries(previous)) if (v === undefined) delete process.env[k]; else process.env[k] = v; });
after(installDeadPid());

const subs = () => {
  const f = path.join(STATE, 'argv.jsonl');
  return fs.existsSync(f) ? fs.readFileSync(f, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)[0]) : [];
};
const interruptedLines = () => (fs.existsSync(RUNS_FILE) ? fs.readFileSync(RUNS_FILE, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [])
  .filter((r) => r.run === UUID && r.verdict === 'interrupted');
const taskRun = (wt) => ({ id: UUID, workflow_name: 'hornbook-task', status: 'running', user_message: 'Backlog task DH-7 build it', ...(wt && { working_path: wt }),
  metadata: { execution_owner: { host: os.hostname(), pid: DEAD_PID } } });
const status = () => JSON.parse(fs.readFileSync(path.join(STATE, 'state.json'), 'utf8')).runs.find((r) => r.id === UUID)?.status;

let counter = 0;
beforeEach(() => {
  resetStandInDirectory(fs, STATE);
  fs.rmSync(RUNS_FILE, { force: true });
});

test('an unsafe stale run gets no abandon call', async () => {
  counter += 1;
  const wt = path.join(root, `wt-${counter}`);
  sh(p, 'worktree', 'add', '-q', '-b', `hb/hornbook-task-${counter}`, wt);
  write(wt, 'notes.txt', 'outside the claim\n');
  publishStandInState(fs, STATE, { runs: [taskRun(wt)] });
  const out = await releaseStaleRun(p, UUID, 'claude:pump');
  assert.equal(out.released, false);
  assert.match(out.text, /notes\.txt/);
  assert.ok(!subs().includes('abandon'), subs().join(', '));
  assert.deepEqual(interruptedLines(), []);
  assert.equal(status(), 'running');
  assert.ok(fs.existsSync(path.join(wt, 'notes.txt')));
});

test('a safe stale run is abandoned once and recorded interrupted once', async () => {
  publishStandInState(fs, STATE, { runs: [taskRun(null)] });
  const out = await releaseStaleRun(p, UUID, 'claude:pump');
  assert.equal(out.released, true, out.text);
  assert.deepEqual(subs().filter((s) => s === 'abandon'), ['abandon']);
  assert.equal(status(), 'cancelled');
  const lines = interruptedLines();
  assert.equal(lines.length, 1);
  assert.equal(lines[0].by, 'claude:pump');
  assert.equal(lines[0].workflow, 'hornbook-task');
});

// DH-2439: a run Archon already shows settled, or one that settles while the release waits for its record lock, ended on its
// own: nothing is abandoned, checkpointed or recorded as interrupted over it.
const setStatus = (to) => {
  const f = path.join(STATE, 'state.json');
  const s = JSON.parse(fs.readFileSync(f, 'utf8'));
  s.runs.find((r) => r.id === UUID).status = to;
  publishStandInState(fs, STATE, s);
};

test('a run Archon already shows completed is left alone, not abandoned or recorded interrupted', async () => {
  publishStandInState(fs, STATE, { runs: [{ ...taskRun(null), status: 'completed' }] });
  const out = await releaseStaleRun(p, UUID, 'claude:pump');
  assert.equal(out.released, false);
  assert.equal(out.ended, true, out.text);
  assert.ok(!subs().includes('abandon'), subs().join(', '));
  assert.deepEqual(interruptedLines(), []);
});

test('a run that completes while the release waits for its record lock is not recorded interrupted', async () => {
  publishStandInState(fs, STATE, { runs: [taskRun(null)] });
  const holder = spawn(process.execPath, ['--input-type=module', '-e', `
    import { withRecordLock } from './src/archon.mjs';
    await withRecordLock(process.argv[1], process.argv[2], async () => {
      process.stdout.write('locked');
      for await (const chunk of process.stdin) {}
    });
  `, p, UUID], { cwd: ROOT, env: { ...process.env, NODE_OPTIONS: '' }, windowsHide: true, stdio: ['pipe', 'pipe', 'inherit'] });
  const closed = once(holder, 'close');
  const error = console.error;
  let out;
  try {
    await once(holder.stdout, 'readable');
    assert.equal(holder.stdout.read()?.toString(), 'locked');
    console.error = (message) => {
      if (!message.includes('waiting for the record lock')) return error(message);
      setStatus('completed');
      holder.stdin.end();
    };
    out = await releaseStaleRun(p, UUID, 'claude:pump');
  } finally {
    console.error = error;
    holder.stdin.end();
    assert.deepEqual(await closed, [0, null]);
  }
  assert.equal(status(), 'completed');
  assert.deepEqual(interruptedLines(), []);
  assert.equal(out.released, false, out.text);
  assert.equal(out.ended, true, out.text);
  assert.ok(!subs().includes('abandon'), subs().join(', '));
});

test('a paused run with a gone owner is neither abandoned nor reported as finished', async () => {
  publishStandInState(fs, STATE, { runs: [{ ...taskRun(null), status: 'paused' }] });
  const out = await releaseStaleRun(p, UUID, 'claude:pump');
  assert.equal(out.released, false, out.text);
  assert.ok(!out.ended);
  assert.ok(!subs().includes('abandon'), subs().join(', '));
  assert.deepEqual(interruptedLines(), []);
});
