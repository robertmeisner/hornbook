// DH-156: which Archon processes get the harness Git config. A run's Archon child gets it, in the foreground and detached;
// hb's own queries and the detached supervisor's queries keep the person's GIT_CONFIG_GLOBAL; a refused run starts no
// Archon process. A stand-in Archon (a link to node under tools/archon) records every call with its Git environment.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { after, test } from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { runWorkflow } from '../src/run-start.mjs';
import { cancelDetached, launchDetached, runEnvOf } from '../src/detach.mjs';
import { harnessPath, personalSources } from '../src/archon-gitconfig.mjs';
import { placeStandIn } from './stand-in-binary.mjs';
import { sealRelease } from './release-fixture.mjs';

const UUID = 'abcdef01-2345-4789-abcd-ef0123456789';
const plat = `${process.platform}-${process.arch}`;
const root = fs.mkdtempSync(path.join(TEST_TMP, 'gitconfig-detach-'));
const home = path.join(root, 'hb-home');
const project = path.join(root, 'project');
const STATE = path.join(root, 'state');
const bin = path.join(home, '.dev-harness/tools/archon/test', path.basename(process.execPath));
// Short timings for the supervisor: it polls every 50 ms and writes every 100 ms.
const FAST = { confirmMs: 60000, pollMs: 50, heartbeatMs: 100, spendMs: 100, readMs: 30000 };

fs.mkdirSync(path.dirname(bin), { recursive: true });
placeStandIn(bin);
fs.mkdirSync(STATE, { recursive: true });
fs.mkdirSync(path.join(project, '.harness/releases/test'), { recursive: true });
spawnSync('git', ['init', '-q', '-b', 'main', project], { windowsHide: true });
fs.writeFileSync(path.join(project, '.harness/active.json'), JSON.stringify({ release: 'test' }));
fs.writeFileSync(path.join(project, '.harness/ledger.json'), JSON.stringify({ files: {}, preexisting: {}, reused: {} }));
fs.writeFileSync(path.join(project, '.harness/releases/test/release.json'), JSON.stringify({ id: 'test', gates: { 'hornbook-selftest': ['x'] }, tools: { archon: { version: 'test', bin: { [plat]: path.basename(process.execPath) } } } }));
sealRelease(path.join(project, '.harness/releases/test'));

// Every call is recorded with GIT_CONFIG_GLOBAL and the launch's helper name. `run` names a run only when DH156_RUN is set,
// which makes the launch confirmable; `get` answers a finished run of workflow w.
const shim = path.join(root, 'shim.cjs');
fs.writeFileSync(shim, `if (/[\\\\/]tools[\\\\/]archon[\\\\/]/.test(process.execPath)) {
  const fs = require('fs'), path = require('path');
  const [sub] = process.argv.slice(2);
  fs.appendFileSync(process.env.DH156_CALLS, JSON.stringify({ sub, git: process.env.GIT_CONFIG_GLOBAL ?? null, helper: process.env.HB_RUN_GIT_CONFIG_GLOBAL ?? null }) + '\\n');
  if (sub === 'runs') fs.writeSync(1, JSON.stringify({ runs: [] }));
  if (sub === 'get') fs.writeSync(1, JSON.stringify({ workflow_name: 'w', status: 'completed' }));
  if (sub === 'run' && process.env.DH156_RUN) fs.writeSync(1, 'run log logs/${UUID}.jsonl\\n');
  process.exit(0);
}`);

const saved = Object.fromEntries(['HB_HOME', 'NODE_OPTIONS', 'GIT_CONFIG_GLOBAL', 'DH156_RUN', 'DH156_CALLS'].map((k) => [k, process.env[k]]));
const restore = () => { for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k]; else process.env[k] = v; };
after(restore);
process.env.HB_HOME = home;
process.env.NODE_OPTIONS = `--require="${shim.replaceAll('\\', '/')}"`;

// Each test gets a calls file of its own: a supervisor that an earlier test left running writes to the file it started with.
let generation = 0;
const callsFile = () => path.join(STATE, `calls-${generation}.jsonl`);
const calls = () => (fs.existsSync(callsFile()) ? fs.readFileSync(callsFile(), 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
const reset = () => { generation += 1; process.env.DH156_CALLS = callsFile(); };

test('a run gives its Archon child the harness; hb queries keep the person\'s setting', async () => {
  reset();
  const harness = harnessPath(personalSources(process.env), process.env);
  const person = process.env.GIT_CONFIG_GLOBAL;
  // No run is listed, so runWorkflow ends by refusing to name it: the child has run and recorded its environment.
  await assert.rejects(runWorkflow(project, 'w', 'x', { noWorktree: true, queryTimeout: 20000 }), /cannot tell which run this was/);
  const run = calls().filter((c) => c.sub === 'run');
  assert.deepEqual(run, [{ sub: 'run', git: harness, helper: null }]);
  assert.ok(calls().filter((c) => c.sub !== 'run').every((c) => c.git === person && c.helper === null));
});

test('a detached run gives the harness to its run child only; the supervisor and hb keep the person\'s setting', async (t) => {
  reset();
  process.env.DH156_RUN = '1';
  const harness = harnessPath(personalSources(process.env), process.env);
  const person = process.env.GIT_CONFIG_GLOBAL;
  const result = await launchDetached(project, 'w', 'x', { noWorktree: true, timing: FAST });
  const alive = () => { try { process.kill(result.supervisorPid, 0); return true; } catch (e) { return e.code !== 'ESRCH'; } };
  const settled = async () => {
    const deadline = performance.now() + 60000;
    while (alive() && performance.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 20));
    assert.ok(!alive(), 'the owned supervisor must exit before fixture teardown');
  };
  t.after(async () => {
    if (!alive()) return;
    // Authenticated cancellation, rather than signalling a PID that could have been reused.
    if (result.started) await cancelDetached(project, result.started.run).catch(() => {});
    await settled();
  });
  assert.ok(result.started, JSON.stringify(result));
  const run = calls().filter((c) => c.sub === 'run');
  assert.deepEqual(run, [{ sub: 'run', git: harness, helper: null }]);
  assert.ok(calls().filter((c) => c.sub !== 'run').every((c) => c.git === person && c.helper === null));
  delete process.env.DH156_RUN;
  await settled();
});

test('runEnvOf gives the run child the harness the launch named, and drops that name', () => {
  assert.deepEqual(runEnvOf({ A: '1', GIT_CONFIG_GLOBAL: 'person', HB_RUN_GIT_CONFIG_GLOBAL: 'harness' }), { A: '1', GIT_CONFIG_GLOBAL: 'harness' });
  assert.deepEqual(runEnvOf({ A: '1', GIT_CONFIG_GLOBAL: 'person' }), { A: '1', GIT_CONFIG_GLOBAL: 'person' });
});

test('a personal file that refuses the run starts no Archon process, foreground or detached', async () => {
  const dup = path.join(root, 'dup', '.gitconfig');
  fs.mkdirSync(path.dirname(dup), { recursive: true });
  fs.writeFileSync(dup, '[safe]\n\tdirectory = C:/x/dup\n\tdirectory = C:/x/dup\n');
  process.env.GIT_CONFIG_GLOBAL = dup;
  reset();
  try {
    await assert.rejects(runWorkflow(project, 'w', 'x', { noWorktree: true }), (e) => e.message.includes(dup.replaceAll('\\', '/')) && e.message.includes('C:/x/dup'));
    await assert.rejects(launchDetached(project, 'w', 'x', { noWorktree: true, timing: FAST }), (e) => e.message.includes('C:/x/dup'));
    assert.deepEqual(calls(), []);
    fs.writeFileSync(dup, '[safe]\n\tdirectory =\n');
    await assert.rejects(runWorkflow(project, 'w', 'x', { noWorktree: true }), /empty safe\.directory line/);
    assert.deepEqual(calls(), []);
  } finally {
    process.env.GIT_CONFIG_GLOBAL = saved.GIT_CONFIG_GLOBAL;
  }
});
