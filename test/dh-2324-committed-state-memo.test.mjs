// DH-2324: during one `hb run` command each hb process asks git for the release state committed at HEAD or at a commit id
// (active.json and ledger.json) once per folder, until a git command that can move HEAD empties the memo; a commit the
// process makes is seen by the next read, and with no memo open every read runs as before.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { TEST_TMP } from './temp-root.mjs';
import { resetStandInDirectory, publishStandInState, standInSource } from './archon-stand-in.mjs';
import { placeStandIn } from './stand-in-binary.mjs';
import { endRecordedPid } from './started-pid.mjs';
import { installWorkflows, ledgerFiles, releaseContent, writeLock, writeWorkflows } from './release-fixture.mjs';
import { builderIdentity } from '../src/build.mjs';
import { importHost } from '../src/host.mjs';
import { run } from '../src/util.mjs';
import runtimeFakes from './runtime-fakes.cjs';

const { preloadEnv } = runtimeFakes;
const ROOT = path.resolve(import.meta.dirname, '..');
const COUNTER = path.join(import.meta.dirname, 'count-git.mjs');
const UUID = 'abcdef01-2345-4789-abcd-ef0123456789';
const root = fs.mkdtempSync(path.join(TEST_TMP, 'dh-2324-'));
const home = path.join(root, 'home');
const p = path.join(root, 'project');
const STATE = path.join(root, 'state');
const IDENTITY = { GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 'test@example.invalid', GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 'test@example.invalid' };
const fixtureGit = (cwd, ...args) => {
  const res = spawnSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, ...IDENTITY }, windowsHide: true });
  assert.equal(res.status, 0, `git ${args.join(' ')}: ${res.stderr}`);
  return res.stdout.trim();
};

// The release fixture of test/run-detach.test.mjs: an active release under the old state folder, committed at HEAD, the
// stand-in Archon, and the host imported from this checkout, so both hb processes of a launch run this checkout's code.
const bin = path.join(home, '.dev-harness/tools/archon/test', path.basename(process.execPath));
fs.mkdirSync(path.dirname(bin), { recursive: true });
placeStandIn(bin);
const relDir = path.join(p, '.harness/releases/test');
fs.mkdirSync(relDir, { recursive: true });
resetStandInDirectory(fs, STATE);
publishStandInState(fs, STATE, { runs: [] });
fixtureGit(root, 'init', '-q', '-b', 'main', p);
const facts = writeWorkflows(relDir, { 'hornbook-selftest': ['x'] });
installWorkflows(p, relDir);
const tools = { archon: { version: 'test', bin: { [`${process.platform}-${process.arch}`]: path.basename(process.execPath) } } };
const lockFingerprint = writeLock(relDir, tools);
const content = releaseContent(relDir);
const builder = builderIdentity();
fs.writeFileSync(path.join(p, '.harness/active.json'), JSON.stringify({ release: 'test', content, lockFingerprint, builder }));
fs.writeFileSync(path.join(p, '.harness/ledger.json'), JSON.stringify({ release: 'test', files: ledgerFiles(relDir), preexisting: {}, reused: {} }));
fs.writeFileSync(path.join(relDir, 'release.json'), JSON.stringify({ id: 'test', content, lockFingerprint, skills: {}, gates: facts.gates, sessions: facts.sessions, tools }));
fixtureGit(p, 'add', '-f', '.harness/active.json', '.harness/ledger.json');
fixtureGit(p, 'commit', '-qm', 'release');
importHost(ROOT, builder, { HB_HOME: home });
const shim = path.join(root, 'shim.cjs');
fs.writeFileSync(shim, standInSource({ STATE, PIPE: path.join(root, 'no-pipe'), UUID, HELLO_GRANDCHILD: '' }));

// Every process a case started that recorded itself (the run supervisor) is ended at the end of the file.
after(async () => {
  for (const file of fs.readdirSync(STATE).filter((f) => f.endsWith('.pid'))) {
    try { const r = JSON.parse(fs.readFileSync(path.join(STATE, file), 'utf8')); await endRecordedPid(r.pid, r.startTime, { graceMs: 0 }); } catch { /* it ended */ }
  }
});

const lines = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
// A read of the committed release state at HEAD or at a full commit id, in either state folder.
const stateRead = (args) => args.length === 2 && args[0] === 'show' && /^(?:HEAD|[0-9a-f]{40}|[0-9a-f]{64}):\.(?:hornbook|harness)\/(?:active|ledger)\.json$/.test(args[1]);
// The task's read list: every other git command can move HEAD, so it empties the memo.
const READS = new Set(['show', 'rev-parse', 'cat-file', 'ls-files', 'ls-tree', 'ls-remote', 'for-each-ref', 'show-ref', 'merge-base', 'rev-list', 'log', 'diff', 'status', 'config', 'fetch', 'push']);
function empties([sub, ...rest]) {
  if (READS.has(sub) || (sub === 'worktree' && rest[0] === 'list')) return false;
  if (sub === 'symbolic-ref') return rest.some((a) => ['-d', '--delete'].includes(a)) || rest.filter((a) => !a.startsWith('-')).length > 1;
  if (sub === 'update-ref') {
    if (rest.includes('--stdin')) return true;
    let i = 0;
    while (rest[i]?.startsWith('-')) i += rest[i] === '-m' ? 2 : 1;
    return !rest[i] || rest[i] === 'HEAD' || rest[i].startsWith('refs/heads/');
  }
  return true;
}
// The state reads one process asked again in the same folder with no emptying git command of that process between.
function repeats(log) {
  const seen = new Map();
  const found = [];
  for (const { pid, cwd, args } of log) {
    if (!seen.has(pid)) seen.set(pid, new Set());
    const asked = seen.get(pid);
    if (empties(args)) asked.clear();
    else if (stateRead(args)) {
      const key = `${path.resolve(cwd)} ${args[1]}`;
      if (asked.has(key)) found.push(`process ${pid}: git show ${args[1]} in ${cwd}`);
      asked.add(key);
    }
  }
  return found;
}

test('each hb process of one hb run launch asks git for each committed release-state file once', async () => {
  const log = path.join(root, 'launch-git.jsonl');
  fs.writeFileSync(path.join(STATE, 'run.completes'), '');
  const env = { ...process.env, HB_HOME: home, HB_ACTOR: '', HB_TEST_GIT_LOG: log, ...preloadEnv(COUNTER, { NODE_OPTIONS: `--require="${shim.replaceAll('\\', '/')}"` }) };
  // Not spawnSync: the detached supervisor may keep an inherited pipe open after hb itself exits.
  const child = spawn(process.execPath, [path.join(ROOT, 'bin/hb.mjs'), 'run', 'hornbook-selftest', 'x', '--no-worktree', '--project', p], { env, windowsHide: true });
  let stdout = '', stderr = '';
  child.stdout.on('data', (d) => { stdout += d; });
  child.stderr.on('data', (d) => { stderr += d; });
  const code = await new Promise((resolve) => child.once('exit', resolve));
  assert.equal(code, 0, `${stdout}\n${stderr}`);
  const started = JSON.parse(stdout);
  assert.equal(started.run, UUID, stdout);
  // The supervisor outlives the launch and is no part of hb run's command: its lines are left out.
  const supervisor = Number(fs.readFileSync(started.log, 'utf8').match(/supervisor-pid (\d+)/)?.[1]);
  assert.ok(supervisor, 'the launch log names its supervisor');
  const supervisors = new Set([supervisor, ...fs.readdirSync(STATE).filter((f) => /^supervisor-\d+\.pid$/.test(f)).map((f) => Number(f.match(/\d+/)[0]))]);
  const launch = lines(log).filter((l) => !supervisors.has(l.pid));
  const processes = new Set(launch.filter((l) => stateRead(l.args)).map((l) => l.pid));
  assert.ok(processes.size >= 2, `the checkout's hb and the host's hb both read the release state: ${[...processes].join(', ')}`);
  // A failure lists every git start of the launch, so the repeated read can be placed.
  assert.deepEqual(repeats(launch), [], launch.map((l) => `${l.pid} ${l.args.slice(0, 3).join(' ')}`).join('\n'));
});

test('a commit the process makes is seen by the next read while the memo is open', async () => {
  const { closeCommittedMemo, committedState, openCommittedMemo } = await import('../src/committed-state.mjs');
  const repo = path.join(root, 'fresh');
  fixtureGit(root, 'init', '-q', '-b', 'main', repo);
  const file = path.join(repo, '.hornbook/active.json');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ release: 'one' }));
  fixtureGit(repo, 'add', '-f', '.hornbook/active.json');
  fixtureGit(repo, 'commit', '-qm', 'one');
  openCommittedMemo();
  try {
    assert.equal(JSON.parse(committedState(repo, 'HEAD', 'active.json').stdout).release, 'one');
    fs.writeFileSync(file, JSON.stringify({ release: 'two' }));
    run('git', ['commit', '-qam', 'two'], { cwd: repo, env: { ...process.env, ...IDENTITY } });
    assert.equal(JSON.parse(committedState(repo, 'HEAD', 'active.json').stdout).release, 'two');
  } finally { closeCommittedMemo(); }
});

test('without an open memo hostRelease asks git every time', () => {
  const log = path.join(root, 'closed-git.jsonl');
  const script = `const { hostRelease } = await import(${JSON.stringify(pathToFileURL(path.join(ROOT, 'src/host.mjs')).href)});
for (let i = 0; i < 2; i++) try { hostRelease(${JSON.stringify(p)}); } catch (e) { console.error(e.message); }`;
  const res = spawnSync(process.execPath, ['--input-type=module', '-e', script], { env: { ...process.env, HB_HOME: home, HB_TEST_GIT_LOG: log, ...preloadEnv(COUNTER) }, encoding: 'utf8', windowsHide: true });
  assert.equal(res.status, 0, res.stderr);
  const reads = lines(log).filter((l) => stateRead(l.args)).map((l) => l.args[1]);
  for (const spec of ['HEAD:.harness/active.json', 'HEAD:.harness/ledger.json']) assert.equal(reads.filter((s) => s === spec).length, 2, `${spec}: ${reads.join(', ')}`);
});
