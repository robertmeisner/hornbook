// DH-1554: a release built with "lfs": { "runs": "pointers" } also gives its run and host-check processes the
// process-scoped Git setting checkout.workers=0 (GIT_CONFIG_COUNT, GIT_CONFIG_KEY_n, GIT_CONFIG_VALUE_n), appended after
// any inherited entries, unless the environment or a Git config the project reads already sets it. The machine's global
// and system Git config is shut out, as in test/lfs-runs.test.mjs; direct calls inject a Linux platform, so the Windows
// core.longpaths entry (DH-1551) never shifts the indexes.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, test } from 'node:test';
import { removeFolder } from './remove-folder.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { git, makeReady, setup, task } from './backlog-helpers.mjs';
import { prepareRecovery } from '../src/run-resume.mjs';
import { prepareRun } from '../src/run-prepare.mjs';
import { workflowBaseView } from '../src/archon-gitconfig.mjs';
import { builderIdentity } from '../src/build.mjs';
import { importHost } from '../src/host.mjs';
import { runGitEnv } from '../src/integrate.mjs';
import { laneCheck, lanePrep } from '../src/lane.mjs';
import { writeJson } from '../src/util.mjs';
import { publishStandInState, resetStandInDirectory, standInSource } from './archon-stand-in.mjs';
import { fixture as integrateFixture, integrate, useArchon } from './integrate-helpers.mjs';
import { fixture as laneFixture } from './lane-fixture.mjs';
import { releaseContent, writeLock, writeRelease, writeWorkflows, sealRelease } from './release-fixture.mjs';
import { placeStandIn } from './stand-in-binary.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const root = fs.mkdtempSync(path.join(TEST_TMP, 'lfs-parallel-'));
const emptyConfig = path.join(root, 'empty.gitconfig');
fs.writeFileSync(emptyConfig, '');
for (const k of Object.keys(process.env)) if (/^GIT_CONFIG_(COUNT|KEY_\d+|VALUE_\d+|PARAMETERS)$/.test(k)) delete process.env[k];
Object.assign(process.env, { GIT_CONFIG_GLOBAL: emptyConfig, GIT_CONFIG_NOSYSTEM: '1' });
delete process.env.GIT_LFS_SKIP_SMUDGE;
// These cases check the run environment, not check admission or the stop path (docs/testing.md, "Time limits on a busy machine").
Object.assign(process.env, { HB_HEAVY_CHECKS: '0', HB_TEST_CHECK_GRACE_MS: '0' });

const slash = (p) => p.replaceAll('\\', '/');
const pointers = (release) => writeJson(path.join(release, 'archon/hornbook/.shared/lfs.json'), { runs: 'pointers' });
const ENTRY0 = { GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'checkout.workers', GIT_CONFIG_VALUE_0: '0' };
const gitConfigKeys = (env) => Object.keys(env).filter((k) => k.startsWith('GIT_CONFIG_') && !['GIT_CONFIG_GLOBAL', 'GIT_CONFIG_NOSYSTEM'].includes(k));
// The process environment without GIT_CONFIG_* entries: the base a caller merges into.
const base = () => ({ ...process.env });
const two = () => ({ ...base(), GIT_CONFIG_COUNT: '2', GIT_CONFIG_KEY_0: 'a.b', GIT_CONFIG_VALUE_0: '1', GIT_CONFIG_KEY_1: 'c.d', GIT_CONFIG_VALUE_1: '2' });

// A git project with a pointers release `ptr` and a release `plain` without the setting.
function project(name) {
  const dir = path.join(root, name);
  git(root, 'init', '-q', dir);
  for (const id of ['ptr', 'plain']) fs.mkdirSync(path.join(dir, '.harness/releases', id, 'archon/hornbook/.shared'), { recursive: true });
  pointers(path.join(dir, '.harness/releases/ptr'));
  writeRelease(path.join(dir, '.harness/releases/plain'));
  return dir;
}

// The probe check: records what `git config --get checkout.workers` prints in its worktree under its environment.
const PROBE = path.join(root, 'probe.cjs');
fs.writeFileSync(PROBE, `const r = require('child_process').spawnSync('git', ['config', '--get', 'checkout.workers'], { encoding: 'utf8', windowsHide: true });
require('fs').appendFileSync(process.env.WORKERS_PROBE, JSON.stringify({ step: process.argv[2], workers: r.stdout.trim() }) + '\\n');
`);
const probeCheck = `"${slash(process.execPath)}" "${slash(PROBE)}" check`;
let probes = 0;
const newProbe = () => { process.env.WORKERS_PROBE = path.join(root, `probe-${++probes}.jsonl`); return process.env.WORKERS_PROBE; };
const probed = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : []);

// Built once per file; each case copies one (docs/testing.md, "The helpers").
integrateFixture({ hostCheck: probeCheck, lfs: { runs: 'pointers' } });
laneFixture();

describe('AC 1 to 3: the shared run environment', () => {
  const dir = project('shared');

  test('AC 1: a pointers release and an empty base get GIT_LFS_SKIP_SMUDGE=1 and checkout.workers=0 at index 0', () => {
    assert.deepEqual(runGitEnv(dir, 'ptr', base(), 'linux'), { ...base(), GIT_LFS_SKIP_SMUDGE: '1', ...ENTRY0 });
  });

  test('AC 2: the entry is appended after two inherited entries, which keep their index, key and value', () => {
    assert.deepEqual(runGitEnv(dir, 'ptr', two(), 'linux'), { ...two(), GIT_LFS_SKIP_SMUDGE: '1', GIT_CONFIG_COUNT: '3', GIT_CONFIG_KEY_2: 'checkout.workers', GIT_CONFIG_VALUE_2: '0' });
  });

  test('AC 3: no entry without the setting, nor when the environment names the key in any letter case', () => {
    assert.deepEqual(gitConfigKeys(runGitEnv(dir, 'plain', base(), 'linux')), []);
    assert.deepEqual(runGitEnv(dir, 'plain', two(), 'linux'), two());
    const keyed = { ...base(), GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'Checkout.Workers', GIT_CONFIG_VALUE_0: '2' };
    assert.deepEqual(runGitEnv(dir, 'ptr', keyed, 'linux'), { ...keyed, GIT_LFS_SKIP_SMUDGE: '1' });
    for (const params of ["'checkout.workers'='2'", "'user.name'='x' 'CHECKOUT.WORKERS=2'"]) {
      const env = { ...base(), GIT_CONFIG_PARAMETERS: params };
      assert.deepEqual(runGitEnv(dir, 'ptr', env, 'linux'), { ...env, GIT_LFS_SKIP_SMUDGE: '1' });
    }
  });

  test('AC 3: a checkout.workers in the project\'s local config is kept', () => {
    const own = project('own-config');
    git(own, 'config', 'checkout.workers', '4');
    const env = runGitEnv(own, 'ptr', base(), 'linux');
    assert.deepEqual(gitConfigKeys(env), []);
    assert.equal(env.GIT_LFS_SKIP_SMUDGE, '1');
    const r = spawnSync('git', ['config', '--get', 'checkout.workers'], { cwd: own, env, encoding: 'utf8', windowsHide: true });
    assert.equal(r.stdout, '4\n', `status ${r.status}\nstderr ${r.stderr}`);
  });
});

// A project with a claimed DH-1, a pointers release and the stand-in Archon of test/archon-stand-in.mjs, as
// test/lfs-runs.test.mjs builds it.
describe('AC 4: the environment of a new and a resumed run', () => {
  const home = path.join(root, 'run-home');
  const STATE = path.join(root, 'run-state');
  const UUID = 'abcdef01-2345-4789-abcd-ef0123456789';
  const bin = path.join(home, '.dev-harness/tools/archon/test', path.basename(process.execPath));
  const plat = `${process.platform}-${process.arch}`;
  const { project: p } = setup(1);
  makeReady(p, 'DH-1');
  task(p, ['claim', 'DH-1'], { as: 'codex:w1' });
  const show = task(p, ['show', 'DH-1', '--json']);
  const claimed = task(p, ['status', 'DH-1', '--json']);
  fs.mkdirSync(path.dirname(bin), { recursive: true });
  placeStandIn(bin);
  const builder = builderIdentity();
  const tools = { archon: { version: 'test', bin: { [plat]: path.basename(process.execPath) } } };
  const id = 'ptr';
  const dir = path.join(p, '.harness/releases', id);
  fs.mkdirSync(dir, { recursive: true });
  const facts = writeWorkflows(dir, { 'hornbook-task': ['provenance', 'verify', 'final-gate'], 'hornbook-selftest': ['x'] });
  pointers(dir);
  const lockFingerprint = writeLock(dir, tools);
  const content = releaseContent(dir);
  fs.writeFileSync(path.join(dir, 'release.json'), JSON.stringify({ id, skills: {}, content, lockFingerprint, gates: facts.gates, sessions: facts.sessions, tools, archon: { provider: 'claude' } }));
  fs.writeFileSync(path.join(p, '.harness/active.json'), JSON.stringify({ release: id, content, lockFingerprint, builder }));
  fs.writeFileSync(path.join(p, '.harness/ledger.json'), JSON.stringify({ release: id, files: {}, preexisting: {}, reused: {} }));
  importHost(ROOT, builder, { HB_HOME: home });
  const shim = path.join(root, 'run-shim.cjs');
  fs.writeFileSync(shim, standInSource({ STATE, PIPE: path.join(root, 'run-ipc'), UUID, HELLO_GRANDCHILD: '', HELPER: pathToFileURL(path.join(import.meta.dirname, 'started-pid.mjs')).href }));
  const env = { HB_HOME: home, NODE_OPTIONS: `--require="${slash(shim)}"` };
  const withEnv = (fn) => {
    const before = { ...process.env };
    Object.assign(process.env, env);
    try { return fn(); } finally {
      for (const k of Object.keys(process.env)) if (!(k in before)) delete process.env[k];
      Object.assign(process.env, before);
    }
  };
  const quiet = (fn) => { const write = console.error; console.error = () => {}; try { return fn(); } finally { console.error = write; } };
  // A stopped hornbook-task run of DH-1 on a real worktree, recorded as launched on the active release.
  function sourceRun() {
    resetStandInDirectory(fs, STATE);
    const run = '00000000-0000-4000-8000-000000000001';
    const branch = 'hb/hornbook-task-workers-1';
    const wt = path.join(root, 'run-wt-1');
    git(p, 'fetch', '-q', 'origin');
    git(p, 'worktree', 'add', '-q', '-b', branch, wt, 'origin/hb/task/DH-1');
    const baseline = git(wt, 'rev-parse', 'HEAD');
    const text = `Backlog task DH-1 (version ${show.version.slice(0, 12)}): Task 1\nHost launch branch: ${branch}`;
    const proof = { task: 'DH-1', branch, taskBranch: 'hb/task/DH-1', actor: 'codex:w1', version: show.version,
      claimBaseline: claimed.claim.baseline, claimReceipt: claimed.claim.receipt, baseline, release: id, messageHash: createHash('sha256').update(text).digest('hex') };
    fs.appendFileSync(path.join(p, '.harness/runs.jsonl'), JSON.stringify({ run, workflow: 'hornbook-task', deliveryLaunch: proof }) + '\n');
    const art = path.join(root, 'arch/artifacts/runs', run);
    fs.mkdirSync(art, { recursive: true });
    fs.writeFileSync(path.join(art, 'provenance.json'), JSON.stringify({ run, workflow: 'hornbook-task', task: text, branch, baseline, claimBaseline: claimed.claim.baseline,
      release: id, builder: { fingerprint: builder.fingerprint }, lockFingerprint, criteriaSnapshot: { id: 'DH-1', version: show.version.slice(0, 12) } }));
    publishStandInState(fs, STATE, { runs: [{ id: run, workflow_name: 'hornbook-task', status: 'failed', user_message: text, working_path: wt,
      checkout_baseline: { commit: baseline }, transcript_path: path.join(root, 'arch/logs', `${run}.jsonl`), started_at: '2026-11-10T00:00:00.000Z',
      completed_at: '2026-11-10T01:00:00.000Z', nodes: [{ nodeId: 'implement', state: 'failed' }] }] });
    return run;
  }
  const workers = (e) => Object.keys(e).filter((k) => /^GIT_CONFIG_KEY_\d+$/.test(k) && e[k] === 'checkout.workers').map((k) => [k, e[`GIT_CONFIG_VALUE_${k.slice(15)}`]]);

  test('a new and a resumed run of a pointers release carry checkout.workers=0', () => {
    const launched = withEnv(() => {
      resetStandInDirectory(fs, STATE);
      publishStandInState(fs, STATE, { runs: [] });
      return quiet(() => prepareRun(p, 'hornbook-selftest', 'x', { noWorktree: true })).env;
    });
    const n = Number(launched.GIT_CONFIG_COUNT) - 1;
    assert.deepEqual(workers(launched), [[`GIT_CONFIG_KEY_${n}`, '0']]);
    const resumed = withEnv(() => quiet(() => prepareRecovery(p, { mode: 'resume', runId: sourceRun(), actor: 'codex:w1' })).envForRun);
    assert.deepEqual(workers(resumed).map(([, v]) => v), ['0']);
    // The private-route view is built from the run environment, so its includeIf takes the next index and both reach Archon.
    const view = workflowBaseView(p, { fetchUrl: () => 'file:///private.git' }, 'main', null, launched);
    try {
      const merged = { ...launched, ...view.env };
      assert.equal(merged.GIT_CONFIG_COUNT, String(n + 2));
      assert.deepEqual(workers(merged), [[`GIT_CONFIG_KEY_${n}`, '0']]);
      assert.match(merged[`GIT_CONFIG_KEY_${n + 1}`], /^includeIf\.gitdir:.*\.path$/);
    } finally { removeFolder(view.dir); }
  });
});

describe('AC 5: the host-check and lane worktrees', () => {
  test('the integration host check of a pointers release reads checkout.workers as 0', async () => {
    const p = integrateFixture({ hostCheck: probeCheck, lfs: { runs: 'pointers' } });
    useArchon(p);
    const file = newProbe();
    const result = await integrate(p);
    assert.equal(result.verdict, 'passed', JSON.stringify(result.problems));
    assert.deepEqual(probed(file), [{ step: 'check', workers: '0' }]);
  });

  test('the hb lane prep worktree and check of a pointers release read checkout.workers as 0', () => {
    const p = laneFixture();
    const rel = path.join(p.project, '.harness/releases/test');
    fs.writeFileSync(path.join(rel, 'archon/hornbook/.shared/checks.json'), JSON.stringify({ test: probeCheck }));
    pointers(rel);
    sealRelease(rel);
    const file = newProbe();
    // A post-checkout hook sees the environment of the git process that checks the lane worktree out.
    const hook = path.join(git(p.project, 'rev-parse', '--git-common-dir'), 'hooks/post-checkout');
    fs.mkdirSync(path.dirname(path.resolve(p.project, hook)), { recursive: true });
    fs.writeFileSync(path.resolve(p.project, hook), `#!/bin/sh\n"${slash(process.execPath)}" "${slash(PROBE)}" prep\n`, { mode: 0o755 });
    const prep = lanePrep(p.project, ['DH-1', 'DH-2']);
    assert.equal(prep.ok, true, prep.lines.join('\n'));
    const checked = laneCheck(p.project);
    assert.equal(checked.ok, true, checked.lines.join('\n'));
    const seen = probed(file);
    assert.ok(seen.some((s) => s.step === 'prep'), JSON.stringify(seen));
    assert.deepEqual(seen.filter((s) => s.workers !== '0'), [], JSON.stringify(seen));
    assert.deepEqual(seen.filter((s) => s.step === 'check'), [{ step: 'check', workers: '0' }]);
  });
});
