// DH-1137: with "lfs": { "runs": "pointers" } in hornbook.json, the release built from it gives the Archon process of its
// runs, and its integration and lane host checks, GIT_LFS_SKIP_SMUDGE=1, so their worktrees hold Git LFS pointer files.
// The fixture repositories define their own lfs filter in their local config; the machine's global and system git config
// is shut out, and no git-lfs runs.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, test } from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { git, makeReady, setup, task } from './backlog-helpers.mjs';
import { prepareRecovery } from '../src/run-resume.mjs';
import { prepareRun } from '../src/run-prepare.mjs';
import { buildRelease, builderIdentity } from '../src/build.mjs';
import { doctor, printDoctor } from '../src/doctor.mjs';
import { importHost } from '../src/host.mjs';
import { runGitEnv } from '../src/integrate.mjs';
import { laneCheck, lanePrep, laneSplit } from '../src/lane.mjs';
import { loadManifest, validate } from '../src/manifest.mjs';
import { writeJson } from '../src/util.mjs';
import { publishStandInState, resetStandInDirectory, standInSource } from './archon-stand-in.mjs';
import { fixture as integrateFixture, integrate, useArchon } from './integrate-helpers.mjs';
import { fixture as laneFixture } from './lane-fixture.mjs';
import { releaseContent, writeLock, writeWorkflows, writeRelease, sealRelease } from './release-fixture.mjs';
import { placeStandIn } from './stand-in-binary.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const root = fs.mkdtempSync(path.join(TEST_TMP, 'lfs-runs-'));
const emptyConfig = path.join(root, 'empty.gitconfig');
fs.writeFileSync(emptyConfig, '');
Object.assign(process.env, { GIT_CONFIG_GLOBAL: emptyConfig, GIT_CONFIG_NOSYSTEM: '1' });
delete process.env.GIT_LFS_SKIP_SMUDGE;
// These cases check the LFS setting, not check admission or the stop path, so they take the documented test settings:
// no heavy-check slot and no post-check grace. The product's limit and defaults stay as they are (docs/testing.md,
// "Time limits on a busy machine").
Object.assign(process.env, { HB_HEAVY_CHECKS: '0', HB_TEST_CHECK_GRACE_MS: '0' });

const CONTENT = 'the LFS content\n';
const POINTER = `version https://git-lfs.github.com/spec/v1\noid sha256:${createHash('sha256').update(CONTENT).digest('hex')}\nsize ${CONTENT.length}\n`;
const slash = (p) => p.replaceAll('\\', '/');
// The test's lfs filter: smudge writes the content unless GIT_LFS_SKIP_SMUDGE=1 or --skip, as git-lfs does, and clean
// turns the content back into its pointer, so a worktree holding either is clean. The file LFS_MISSING names has no
// content to give: its smudge fails, except where it is skipped.
const FILTER = path.join(root, 'lfs-filter.cjs');
fs.writeFileSync(FILTER, `const input = require('fs').readFileSync(0, 'utf8');
const content = ${JSON.stringify(CONTENT)}, pointer = ${JSON.stringify(POINTER)};
const skip = process.env.GIT_LFS_SKIP_SMUDGE === '1' || process.argv.includes('--skip');
if (process.argv[2] === 'smudge' && !skip && process.argv.at(-1) === process.env.LFS_MISSING) process.exit(2);
process.stdout.write(process.argv[2] === 'smudge' ? (skip ? input : content) : input === content ? pointer : input);
`);
// The setup and check command: records what it sees in its worktree (a.bin) and its environment.
const PROBE = path.join(root, 'probe.cjs');
fs.writeFileSync(PROBE, `const fs = require('fs');
fs.appendFileSync(process.env.LFS_PROBE, JSON.stringify({ step: process.argv[2], bin: fs.readFileSync('a.bin', 'utf8'), skip: process.env.GIT_LFS_SKIP_SMUDGE ?? null }) + '\\n');
`);
const probeCheck = `"${slash(process.execPath)}" "${slash(PROBE)}" check`;
const probeSetup = [process.execPath, PROBE, 'setup'];
let probes = 0;
const newProbe = () => { process.env.LFS_PROBE = path.join(root, `probe-${++probes}.jsonl`); return process.env.LFS_PROBE; };
const probed = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : []);

// Commits .gitattributes and a.bin, which holds the pointer text, on the checked-out branch and pushes it to origin; then
// the local config gets the test filter, with `skips` as `git lfs install --skip-smudge` writes it.
function lfsFile(dir, skips = false) {
  fs.writeFileSync(path.join(dir, '.gitattributes'), '*.bin filter=lfs diff=lfs merge=lfs -text\n');
  fs.writeFileSync(path.join(dir, 'a.bin'), POINTER);
  git(dir, 'add', '.gitattributes', 'a.bin');
  git(dir, 'commit', '-qm', 'an LFS file');
  git(dir, 'push', '-q', 'origin', 'HEAD');
  git(dir, 'config', 'filter.lfs.smudge', `"${slash(process.execPath)}" "${slash(FILTER)}" smudge${skips ? ' --skip' : ''} -- %f`);
  git(dir, 'config', 'filter.lfs.required', 'true');
  git(dir, 'config', 'filter.lfs.clean', `"${slash(process.execPath)}" "${slash(FILTER)}" clean`);
}
const pointers = (release) => writeJson(path.join(release, 'archon/hornbook/.shared/lfs.json'), { runs: 'pointers' });

// Build the AC 3 fixtures once per file and let each case copy one: building them is fixture work, not a case's own
// time (docs/testing.md, "The helpers").
for (const release of [true, false]) integrateFixture({ checkSetup: probeSetup, hostCheck: probeCheck, ...(release && { lfs: { runs: 'pointers' } }) });
laneFixture();

describe('AC 1: the setting', () => {
  const m = { name: 'p', version: '1.0.0', components: {} };

  test('the manifest check refuses another value or key under lfs', () => {
    assert.throws(() => validate({ ...m, lfs: { runs: 'skip' } }), (e) => /lfs\.runs/.test(e.message) && /pointers/.test(e.message) && /content/.test(e.message));
    assert.throws(() => validate({ ...m, lfs: { mode: 'pointers' } }), /lfs\.mode is not a setting/);
    for (const lfs of [null, 'pointers', ['pointers']]) assert.throws(() => validate({ ...m, lfs }), /lfs must be an object/);
    for (const runs of ['pointers', 'content']) assert.doesNotThrow(() => validate({ ...m, lfs: { runs } }));
    assert.doesNotThrow(() => validate({ ...m, lfs: {} }));
    const dir = path.join(root, 'manifest');
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, 'hornbook.json'), JSON.stringify({ ...m, lfs: { runs: 'skip' } }));
    assert.throws(() => loadManifest(dir), /lfs\.runs must be pointers or content/);
  });

  test('hb build writes the setting into the release, and nothing without it', async () => {
    const dir = path.join(root, 'build');
    fs.mkdirSync(dir);
    const component = (name, kind) => ({ kind, source: { type: 'local', path: path.join(ROOT, 'components', name) } });
    const base = { ...m, agents: ['codex'], archon: { provider: 'codex', model: 'm', effort: 'low', workflowSkills: [] }, checks: { test: 'node -e 0' },
      components: { core: component('core', 'plugin'), policy: component('policy', 'policy'), workflows: { ...component('workflows', 'workflows'), include: ['.shared', 'hornbook-selftest'] } } };
    fs.writeFileSync(path.join(dir, 'hornbook.json'), JSON.stringify({ ...base, lfs: { runs: 'pointers' } }));
    const built = await buildRelease(dir, { outDir: path.join(dir, 'a') });
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(built.dir, 'archon/hornbook/.shared/lfs.json'), 'utf8')), { runs: 'pointers' });
    fs.writeFileSync(path.join(dir, 'hornbook.json'), JSON.stringify(base));
    const plain = await buildRelease(dir, { outDir: path.join(dir, 'b') });
    assert.equal(fs.existsSync(path.join(plain.dir, 'archon/hornbook/.shared/lfs.json')), false);
  });
});

// A project with a claimed DH-1, two releases that differ only in the setting, and the stand-in Archon of
// test/archon-stand-in.mjs, as test/claude-config-dir.test.mjs builds it.
describe('AC 2: the environment of a new and a resumed run', () => {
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
  // Linked, not copied: the stand-in Archon is only executed.
  placeStandIn(bin);
  const builder = builderIdentity();
  const tools = { archon: { version: 'test', bin: { [plat]: path.basename(process.execPath) } } };
  const releases = {};
  for (const id of ['plain', 'ptr']) {
    const dir = path.join(p, '.harness/releases', id);
    fs.mkdirSync(dir, { recursive: true });
    const facts = writeWorkflows(dir, { 'hornbook-task': ['provenance', 'verify', 'final-gate'], 'hornbook-selftest': ['x'] });
    if (id === 'ptr') pointers(dir);
    const lockFingerprint = writeLock(dir, tools);
    const content = releaseContent(dir);
    fs.writeFileSync(path.join(dir, 'release.json'), JSON.stringify({ id, skills: {}, content, lockFingerprint, gates: facts.gates, sessions: facts.sessions, tools, archon: { provider: 'claude' } }));
    releases[id] = { content, lockFingerprint };
  }
  const activate = (id) => {
    fs.writeFileSync(path.join(p, '.harness/active.json'), JSON.stringify({ release: id, ...releases[id], builder }));
    fs.writeFileSync(path.join(p, '.harness/ledger.json'), JSON.stringify({ release: id, files: {}, preexisting: {}, reused: {} }));
  };
  importHost(ROOT, builder, { HB_HOME: home });
  const shim = path.join(root, 'run-shim.cjs');
  fs.writeFileSync(shim, standInSource({ STATE, PIPE: path.join(root, 'run-ipc'), UUID, HELLO_GRANDCHILD: '', HELPER: pathToFileURL(path.join(import.meta.dirname, 'started-pid.mjs')).href }));
  const env = { HB_HOME: home, NODE_OPTIONS: `--require="${slash(shim)}"` };
  const withEnv = (extra, fn) => {
    const before = { ...process.env };
    Object.assign(process.env, env, extra);
    try { return fn(); } finally {
      for (const k of Object.keys(process.env)) if (!(k in before)) delete process.env[k];
      Object.assign(process.env, before);
    }
  };
  const quiet = (fn) => { const write = console.error; console.error = () => {}; try { return fn(); } finally { console.error = write; } };
  const journalFile = path.join(p, '.harness/runs.jsonl');
  // A stopped hornbook-task run of DH-1 on a real worktree, recorded as launched on the active release.
  let runs = 0;
  function sourceRun(release) {
    resetStandInDirectory(fs, STATE);
    runs += 1;
    const run = `00000000-0000-4000-8000-${String(runs).padStart(12, '0')}`;
    const branch = `hb/hornbook-task-lfs-${runs}`;
    const wt = path.join(root, `run-wt-${runs}`);
    git(p, 'fetch', '-q', 'origin');
    git(p, 'worktree', 'add', '-q', '-b', branch, wt, 'origin/hb/task/DH-1');
    const baseline = git(wt, 'rev-parse', 'HEAD');
    const text = `Backlog task DH-1 (version ${show.version.slice(0, 12)}): Task 1\nHost launch branch: ${branch}`;
    const proof = { task: 'DH-1', branch, taskBranch: 'hb/task/DH-1', actor: 'codex:w1', version: show.version,
      claimBaseline: claimed.claim.baseline, claimReceipt: claimed.claim.receipt, baseline, release, messageHash: createHash('sha256').update(text).digest('hex') };
    fs.appendFileSync(journalFile, JSON.stringify({ run, workflow: 'hornbook-task', deliveryLaunch: proof }) + '\n');
    const art = path.join(root, 'arch/artifacts/runs', run);
    fs.mkdirSync(art, { recursive: true });
    fs.writeFileSync(path.join(art, 'provenance.json'), JSON.stringify({ run, workflow: 'hornbook-task', task: text, branch, baseline, claimBaseline: claimed.claim.baseline,
      release, builder: { fingerprint: builder.fingerprint }, lockFingerprint: releases[release].lockFingerprint, criteriaSnapshot: { id: 'DH-1', version: show.version.slice(0, 12) } }));
    publishStandInState(fs, STATE, { runs: [{ id: run, workflow_name: 'hornbook-task', status: 'failed', user_message: text, working_path: wt,
      checkout_baseline: { commit: baseline }, transcript_path: path.join(root, 'arch/logs', `${run}.jsonl`), started_at: '2026-11-10T00:00:00.000Z',
      completed_at: '2026-11-10T01:00:00.000Z', nodes: [{ nodeId: 'implement', state: 'failed' }] }] });
    return run;
  }
  const launched = (extra = {}) => withEnv(extra, () => {
    resetStandInDirectory(fs, STATE);
    publishStandInState(fs, STATE, { runs: [] });
    return quiet(() => prepareRun(p, 'hornbook-selftest', 'x', { noWorktree: true })).env;
  });
  const resumed = (release, extra = {}) => withEnv(extra, () => quiet(() => prepareRecovery(p, { mode: 'resume', runId: sourceRun(release), actor: 'codex:w1' })).envForRun);

  test('a pointers release gives a new and a resumed run GIT_LFS_SKIP_SMUDGE=1', () => {
    activate('ptr');
    assert.equal(launched().GIT_LFS_SKIP_SMUDGE, '1');
    assert.equal(resumed('ptr').GIT_LFS_SKIP_SMUDGE, '1');
  });

  test('a release without the setting adds no GIT_LFS_SKIP_SMUDGE, and one from the caller passes through', () => {
    activate('plain');
    assert.equal('GIT_LFS_SKIP_SMUDGE' in launched(), false);
    assert.equal('GIT_LFS_SKIP_SMUDGE' in resumed('plain'), false);
    assert.equal(launched({ GIT_LFS_SKIP_SMUDGE: '1' }).GIT_LFS_SKIP_SMUDGE, '1');
    assert.equal(resumed('plain', { GIT_LFS_SKIP_SMUDGE: '1' }).GIT_LFS_SKIP_SMUDGE, '1');
  });
});

// Runs fn with one more variable in the shell's environment.
const withVar = (key, value, fn) => { process.env[key] = value; try { return fn(); } finally { delete process.env[key]; } };

describe('AC 3: the host-check worktrees', () => {
  // `skips`: the machine's Git settings skip the content (DH-2682).
  const CASES = [
    { name: 'a pointers release', release: true, bin: POINTER, skip: '1' },
    { name: 'a release without the setting', bin: CONTENT, skip: null },
    { name: 'a release without the setting on a machine that skips', skips: true, bin: CONTENT, skip: null },
  ];
  const got = (bin) => (bin === POINTER ? 'the pointer text' : 'the content');

  // The integration fixture's release runs the probe as its setup and its check; DH-1 merges onto a main that holds a.bin.
  for (const { name, release, skips, bin, skip } of CASES) {
    test(`integration host checks of ${name} get ${got(bin)}`, async () => {
      const p = integrateFixture({ checkSetup: probeSetup, hostCheck: probeCheck, ...(release && { lfs: { runs: 'pointers' } }) });
      useArchon(p);
      lfsFile(p.project, skips);
      const file = newProbe();
      const result = await integrate(p);
      assert.equal(result.verdict, 'passed', JSON.stringify(result.problems));
      assert.deepEqual(probed(file), [{ step: 'setup', bin, skip }, { step: 'check', bin, skip }]);
    });
  }

  function laneProject({ release, skips, adds } = {}) {
    const p = laneFixture(adds && { adds });
    lfsFile(p.project, skips);
    const rel = path.join(p.project, '.harness/releases/test/archon/hornbook/.shared');
    fs.writeFileSync(path.join(rel, 'checks.json'), JSON.stringify({ test: probeCheck }));
    writeJson(path.join(rel, 'check-setup.json'), probeSetup);
    if (release) pointers(path.join(p.project, '.harness/releases/test'));
    sealRelease(path.join(p.project, '.harness/releases/test'));
    return { p, file: newProbe() };
  }
  const laneSees = ({ bin, skip, ...options }) => {
    const { p, file } = laneProject(options);
    const prep = lanePrep(p.project, ['DH-1', 'DH-2']);
    assert.equal(prep.ok, true, prep.lines.join('\n'));
    const worktree = prep.lines[0].split('; worktree ')[1];
    assert.equal(fs.readFileSync(path.join(worktree, 'a.bin'), 'utf8'), bin);
    const checked = laneCheck(p.project);
    assert.equal(checked.ok, true, checked.lines.join('\n'));
    assert.deepEqual(probed(file), [{ step: 'setup', bin, skip }, { step: 'check', bin, skip }]);
    return p;
  };
  for (const c of [...CASES, { name: 'a pointers release on a machine that skips', release: true, skips: true, bin: POINTER, skip: '1' }]) {
    test(`hb lane prep and check worktrees of ${c.name} get ${got(c.bin)}`, () => laneSees(c));
  }

  const named = (missing, fn) => withVar('LFS_MISSING', missing, () => assert.throws(fn, (e) => e.message.includes(`${missing}: smudge filter lfs failed`)));
  const clip = { 'DH-1': { 'before.txt': 'checked out before the clip\n', 'clip.bin': POINTER } };
  for (const [whose, missing, adds] of [['the lane starts with', 'a.bin', undefined], ['a task brings', 'clip.bin', clip]]) {
    test(`an LFS file ${whose} and nobody can deliver stops hb lane prep by name on a machine that skips, before any check`, () => {
      const { p, file } = laneProject({ skips: true, adds });
      named(missing, () => lanePrep(p.project, ['DH-1', 'DH-2']));
      assert.deepEqual(probed(file), []);
    });
  }
  // Without the variable, the rebuilt lane first moves to the merge it already has, which stops on the clip after it wrote
  // before.txt.
  test('GIT_LFS_SKIP_SMUDGE=1 in the shell keeps the pointer text on a machine that skips, and a later hb lane split without it names a missing file', () => {
    const p = withVar('GIT_LFS_SKIP_SMUDGE', '1', () => laneSees({ skips: true, adds: clip, bin: POINTER, skip: '1' }));
    named('clip.bin', () => laneSplit(p.project, ['DH-2']));
  });
});

describe('DH-2682: the shared run environment on a machine that skips', () => {
  test('both filter commands reach the child without --skip, after the inherited entries and otherwise unchanged', () => {
    const dir = path.join(root, 'skips');
    git(root, 'init', '-q', dir);
    writeRelease(path.join(dir, '.harness/releases/plain'));
    const program = '"C:/Program Files/Git LFS/git-lfs.exe"';
    git(dir, 'config', 'filter.lfs.smudge', `${program} smudge --skip -- %f`);
    git(dir, 'config', 'filter.lfs.process', `${program} filter-process --skip`);
    const base = { ...process.env, GIT_CONFIG_COUNT: '2', GIT_CONFIG_KEY_0: 'a.b', GIT_CONFIG_VALUE_0: '1', GIT_CONFIG_KEY_1: 'c.d', GIT_CONFIG_VALUE_1: '2' };
    assert.deepEqual(runGitEnv(dir, 'plain', base, 'linux'), { ...base, GIT_CONFIG_COUNT: '4',
      GIT_CONFIG_KEY_2: 'filter.lfs.smudge', GIT_CONFIG_VALUE_2: `${program} smudge -- %f`,
      GIT_CONFIG_KEY_3: 'filter.lfs.process', GIT_CONFIG_VALUE_3: `${program} filter-process` });
  });
});

describe('AC 4: the doctor line', () => {
  const ENV = { ...process.env, HB_HOME: path.join(root, 'doctor-home'), HB_JEV_LAUNCHER: '', DEEPSEEK_API_KEY: '' };
  const EXTERNAL = { spend: () => ({ usd: 0, tokens: 0, runs: 0, dayUsd: 0, dayTokens: 0 }), projects: () => [] };
  const probe = {
    onPath: () => true, cli: () => ({ state: 'same' }), auth: () => ({ claude: true, codex: true }), plugins: () => [],
    codexTrusted: () => true, claudeHook: () => null, local: () => ({ entries: [], skipped: [] }), toolInstalled: () => true, jevLauncher: () => null,
  };
  let n = 0;
  // A git project with an active release; `lfs` puts one filter=lfs file in its index, `release` writes lfs.json.
  function world({ lfs, release }) {
    const dir = path.join(root, `doctor-${++n}`);
    const id = 'fixture-1.0.0';
    writeJson(path.join(dir, '.harness/active.json'), { release: id });
    writeJson(path.join(dir, `.harness/releases/${id}/release.json`), { id, components: {}, plugins: [], skills: {}, tools: {}, agents: ['claude'], archon: { provider: 'claude' } });
    writeJson(path.join(dir, `.harness/releases/${id}/archon/hornbook/.shared/checks.json`), { lint: 'x' });
    if (release) pointers(path.join(dir, `.harness/releases/${id}`));
    sealRelease(path.join(dir, `.harness/releases/${id}`));
    writeJson(path.join(dir, 'harness.json'), { name: 'fixture', version: '1.0.0', archon: { provider: 'claude' }, checks: { lint: 'x' } });
    git(dir, 'init', '-q');
    fs.writeFileSync(path.join(dir, '.gitattributes'), lfs ? '*.bin filter=lfs diff=lfs merge=lfs -text\n' : '');
    fs.writeFileSync(path.join(dir, 'a.bin'), POINTER);
    git(dir, 'add', '.gitattributes', 'a.bin');
    return dir;
  }
  const lfsLines = (dir) => {
    const out = [];
    const log = console.log;
    console.log = (...a) => out.push(a.join(' '));
    try { printDoctor(doctor(dir, { probe, env: ENV, external: EXTERNAL })); } finally { console.log = log; }
    return out.filter((l) => l.startsWith('lfs:'));
  };

  test('a project with one LFS file gets one lfs line naming the setting while the release keeps the content', () => {
    const lines = lfsLines(world({ lfs: true }));
    assert.equal(lines.length, 1, lines.join('\n'));
    assert.match(lines[0], /^lfs: 1 file tracked in Git LFS; .*get the LFS content/);
    assert.ok(lines[0].includes('"lfs": { "runs": "pointers" }'), lines[0]);
  });

  test('the line says runs get pointer files once the release has the setting', () => {
    const lines = lfsLines(world({ lfs: true, release: true }));
    assert.equal(lines.length, 1, lines.join('\n'));
    assert.match(lines[0], /^lfs: 1 file tracked in Git LFS; runs of fixture-1\.0\.0 get pointer files/);
  });

  test('a project with no LFS file gets no lfs line', () => {
    assert.deepEqual(lfsLines(world({ lfs: false })), []);
  });
});
