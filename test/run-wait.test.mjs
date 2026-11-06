// hb run --wait and --check on a run that is still going: progress with bounded reads, pause, stale and unsupervised
// reports, interruption that cancels nothing, and one record lock per run, reclaimed only from a dead local holder.
import { after, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { TEST_TMP } from './temp-root.mjs';
import { standInSource } from './archon-stand-in.mjs';
import { checkRun, waitRun, withRecordLock } from '../src/archon.mjs';

const UUID = 'abcdef01-2345-4789-abcd-ef0123456789';
const root = fs.mkdtempSync(path.join(TEST_TMP, 'run-wait-'));
const home = path.join(root, 'home');
const p = path.join(root, 'project');
const STATE = path.join(root, 'state');
const bin = path.join(home, '.dev-harness/tools/archon/test', path.basename(process.execPath));
const plat = `${process.platform}-${process.arch}`;
const RECORD_REFS = () => spawnSync('git', ['for-each-ref', '--format=%(refname)', 'refs/hb/record'], { cwd: p, encoding: 'utf8' }).stdout.trim();

fs.mkdirSync(path.dirname(bin), { recursive: true });
fs.copyFileSync(process.execPath, bin);
fs.mkdirSync(path.join(p, '.harness/releases/test'), { recursive: true });
fs.mkdirSync(STATE, { recursive: true });
spawnSync('git', ['init', '-q', '-b', 'main', p]);
fs.writeFileSync(path.join(p, '.harness/active.json'), JSON.stringify({ release: 'test' }));
fs.writeFileSync(path.join(p, '.harness/ledger.json'), JSON.stringify({ files: {}, preexisting: {}, reused: {} }));
fs.writeFileSync(path.join(p, '.harness/releases/test/release.json'), JSON.stringify({ id: 'test', gates: { 'harness-selftest': ['x'] }, tools: { archon: { version: 'test', bin: { [plat]: path.basename(process.execPath) } } } }));
const shim = path.join(root, 'shim.cjs');
fs.writeFileSync(shim, standInSource({ STATE, PIPE: path.join(root, 'ipc'), UUID, HELLO_GRANDCHILD: '' }));
const previous = Object.fromEntries(['HB_HOME', 'NODE_OPTIONS'].map((k) => [k, process.env[k]]));
Object.assign(process.env, { HB_HOME: home, NODE_OPTIONS: `--require="${shim.replaceAll('\\', '/')}"` });
after(() => { for (const [k, v] of Object.entries(previous)) if (v === undefined) delete process.env[k]; else process.env[k] = v; });

const flag = (...names) => { for (const n of names) fs.writeFileSync(path.join(STATE, n), ''); };
const runs = (list) => fs.writeFileSync(path.join(STATE, 'state.json'), JSON.stringify({ runs: list }));
const run = (status, extra = {}) => ({ id: UUID, workflow_name: 'harness-selftest', status, metadata: {}, ...extra });
const calls = (sub) => {
  const f = path.join(STATE, 'argv.jsonl');
  const all = fs.existsSync(f) ? fs.readFileSync(f, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
  return sub ? all.filter((a) => a[0] === sub) : all;
};
const deadPid = () => spawnSync(process.execPath, ['-e', '']).pid;
const runsLines = () => (fs.existsSync(path.join(p, '.harness/runs.jsonl')) ? fs.readFileSync(path.join(p, '.harness/runs.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : []);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// A status read takes about a second on Windows, so the read bound is well above a stand-in's start.
const FAST = { readMs: 3000, sleepMs: 50 };

beforeEach(() => {
  fs.rmSync(STATE, { recursive: true, force: true });
  fs.mkdirSync(STATE, { recursive: true });
  runs([run('running')]);
  fs.rmSync(path.join(p, '.harness/runs.jsonl'), { force: true });
  for (const ref of RECORD_REFS().split('\n').filter(Boolean)) spawnSync('git', ['update-ref', '-d', ref], { cwd: p });
});

// Signals for waitRun come from an emitter, so a test sends SIGINT without signalling this process.
const signals = () => new EventEmitter();

describe('hb run --wait reports progress and ends when the run pauses or ends', () => {
  test('progress lines come while the run goes, then the run is recorded as --check does', async () => {
    const said = [];
    const sig = signals();
    const wait = waitRun(p, UUID, 'claude:wait', { signals: sig, ...FAST, say: (m) => said.push(m) });
    await sleep(200);
    runs([run('completed')]);
    const r = await wait;
    assert.ok(said.length >= 2, said.join('\n'));
    assert.match(said[0], /^hb: run abcdef01-.* running; UNSUPERVISED \(no detached supervisor started this run\); its spend limit is not enforced here; nothing is cancelled$/);
    assert.equal(r.status, 'completed');
    assert.equal(r.verdict, 'blocked');
    assert.equal(calls('cancel').length, 0, 'a wait cancels nothing');
    assert.equal(RECORD_REFS(), '', 'the record lock is released');
  });

  test('a hung status read keeps progress going; SIGINT ends the wait within the read bound, cancels nothing and says the run continues', async () => {
    flag('get.hang');
    const said = [];
    const sig = signals();
    const started = Date.now();
    const wait = waitRun(p, UUID, 'claude:wait', { signals: sig, ...FAST, say: (m) => said.push(m) });
    await sleep(3500);
    sig.emit('SIGINT');
    const r = await wait;
    assert.ok(Date.now() - started < 12000, 'the wait ends within the bound of the status read in progress');
    assert.ok(said.some((m) => /status not read/.test(m)), said.join('\n'));
    assert.equal(r.verdict, 'interrupted');
    assert.equal(r.exitCode, 130);
    assert.match(r.message, new RegExp(`^hb: SIGINT received; run ${UUID} is not reported and keeps going; nothing cancelled; wait again with: hb run --wait ${UUID} --as claude:wait$`));
    assert.equal(calls('cancel').length, 0);
    assert.equal(calls('abandon').length, 0);
  });

  test('a pause ends the wait on the next status read with status paused, and records nothing', async () => {
    runs([run('paused')]);
    const r = await waitRun(p, UUID, 'claude:wait', { signals: signals(), ...FAST, say: () => {} });
    assert.equal(r.status, 'paused');
    assert.equal(r.verdict, 'paused');
    assert.equal(r.recorded, null);
    assert.equal(calls('cancel').length, 0);
  });

  test('a run whose owner process on this machine has gone is reported stale, with the abandon command', async () => {
    runs([run('running', { metadata: { execution_owner: { host: os.hostname(), pid: deadPid() } } })]);
    const r = await waitRun(p, UUID, 'claude:wait', { signals: signals(), ...FAST, say: () => {} });
    assert.equal(r.verdict, 'stale');
    assert.equal(r.exitCode, 1);
    assert.match(r.message, /is marked running but its owner, process \d+ on this machine, has gone; release it with: ".*" workflow abandon abcdef01-/);
  });

  test('check on a run still going reports running at once and records nothing', async () => {
    const started = Date.now();
    const r = await checkRun(p, UUID, 'claude:check');
    assert.equal(r.verdict, 'running');
    assert.equal(r.recorded, null);
    assert.ok(Date.now() - started < 5000, 'no settle wait');
    assert.ok(!fs.existsSync(path.join(p, '.harness/runs.jsonl')));
  });
});

describe('one record lock per run', () => {
  const holder = (pid, host = os.hostname()) => {
    const blob = spawnSync('git', ['hash-object', '-w', '--stdin'], { cwd: p, input: JSON.stringify({ host, pid, token: 'x', at: new Date().toISOString() }) + '\n', encoding: 'utf8' }).stdout.trim();
    const ok = spawnSync('git', ['update-ref', `refs/hb/record/${UUID}`, blob, '0'.repeat(40)], { cwd: p }).status === 0;
    assert.ok(ok, 'the test made its holder');
    return blob;
  };
  const finished = () => runs([run('completed')]);

  test('a lock left by a process that is gone is reclaimed, the run is recorded once and no lock remains', async () => {
    holder(deadPid());
    finished();
    const r = await checkRun(p, UUID, 'claude:check', { lock: { waitMs: 3000, pollMs: 20, say: () => {} } });
    assert.equal(r.verdict, 'blocked');
    assert.equal(runsLines().filter((l) => l.run === UUID && l.verdict).length, 1);
    assert.equal(RECORD_REFS(), '');
  });

  test('a lock held by a live process on this machine is never removed; the caller refuses with nothing recorded', async () => {
    const blob = holder(process.pid);
    finished();
    await assert.rejects(checkRun(p, UUID, 'claude:check', { lock: { waitMs: 200, pollMs: 20, say: () => {} } }), /is being recorded by process \d+ on .*; waited 60 seconds; nothing recorded/);
    assert.ok(RECORD_REFS().includes(`refs/hb/record/${UUID}`), 'the lock is still there');
    assert.equal(spawnSync('git', ['cat-file', '-t', blob], { cwd: p, encoding: 'utf8' }).stdout.trim(), 'blob');
    assert.ok(!fs.existsSync(path.join(p, '.harness/runs.jsonl')), 'nothing recorded');
  });

  test('a lock held by another host, or whose blob cannot be read, is never removed', async () => {
    holder(deadPid(), 'another-host');
    finished();
    await assert.rejects(checkRun(p, UUID, 'claude:check', { lock: { waitMs: 150, pollMs: 20, say: () => {} } }), /nothing recorded/);
    assert.ok(RECORD_REFS().includes(`refs/hb/record/${UUID}`));
    spawnSync('git', ['update-ref', '-d', `refs/hb/record/${UUID}`], { cwd: p });
    // A blob that is not JSON: the ref holds it, and no holder can be read from it.
    const junk = spawnSync('git', ['hash-object', '-w', '--stdin'], { cwd: p, input: 'not json\n', encoding: 'utf8' }).stdout.trim();
    spawnSync('git', ['update-ref', `refs/hb/record/${UUID}`, junk, '0'.repeat(40)], { cwd: p });
    await assert.rejects(checkRun(p, UUID, 'claude:check', { lock: { waitMs: 150, pollMs: 20, say: () => {} } }), /nothing recorded/);
    assert.ok(RECORD_REFS().includes(`refs/hb/record/${UUID}`));
  });

  test('two callers on one run are serialised: the second waits for the first, and says so', async () => {
    const order = [];
    const said = [];
    const first = withRecordLock(p, UUID, async () => { order.push('first in'); await sleep(300); order.push('first out'); }, { pollMs: 20, say: (m) => said.push(m) });
    await sleep(50);
    const second = withRecordLock(p, UUID, async () => { order.push('second in'); }, { pollMs: 20, say: (m) => said.push(m) });
    await Promise.all([first, second]);
    assert.deepEqual(order, ['first in', 'first out', 'second in']);
    assert.equal(said.length, 1);
    assert.match(said[0], /^hb: waiting for the record lock of run abcdef01-/);
    assert.equal(RECORD_REFS(), '');
  });
});
