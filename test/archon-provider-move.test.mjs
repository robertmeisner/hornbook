// DH-1152: Archon engines and their compatible providers side by side. The 0.14.0 legacy engine keeps the effective
// ARCHON_HOME; another pinned engine (the lock's, 0.21.2 now) gets its own versioned home under it, with its own receipts, executables
// and run state. Reads of today's spend, project inventories and a run's own route use both known homes.
//
// The ordinary cases below drive fake engines in-process. The rehearsal cases run the real checksum-verified engines and
// are opt-in with HB_DH1131_REAL_ARCHON_TEST=1; they use test-created homes only and no credentials or model calls.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { removeFolder } from './remove-folder.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { activeRelease, archonEnv, archonJson, launchEnv, runHomeFor } from '../src/archon.mjs';
import { cancelDetached } from '../src/detach.mjs';
import { staleReport } from '../src/run-wait.mjs';
import { homeDay, updateCostRecord } from '../src/run-costs.mjs';
import { retireSettledRun } from '../src/run-cancel.mjs';
import { allRunsJson, engineListings, runsReader } from '../src/run-listings.mjs';
import { builderIdentity } from '../src/build.mjs';
import { engineCommand } from '../src/engine-command.mjs';
import { SETTINGS_FILE } from '../src/project.mjs';
import { installWorkflows, ledgerFiles, releaseContent, writeLock, writeWorkflows } from './release-fixture.mjs';
import { archonBase, engineHome, engineHomes, PROVIDER_RECEIPTS } from '../src/archon-home.mjs';
import { dayRefusal, daySpend } from '../src/limits.mjs';
import { storeDir, writeFile, writeJson } from '../src/util.mjs';
import { pinnedEngine } from './archon-fixtures.mjs';
import { placeStandIn, standInBytes } from './stand-in-binary.mjs';

const PLATFORM = `${process.platform}-${process.arch}`;
const EXE = path.basename(process.execPath);
const HB = path.resolve(import.meta.dirname, '../bin/hb.mjs');
const TODAY = new Date().toISOString();
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: 'pipe', windowsHide: true });
const sha256 = (file) => createHash('sha256').update(fs.readFileSync(file)).digest('hex');

const SELECTED = [{ id: 'new-1', workflow_name: 'hornbook-task', status: 'completed', started_at: TODAY,
  metadata: { total_tokens_in: 100, total_tokens_out: 10, total_cost_usd: 9.5 } }];
const LEGACY = [{ id: 'legacy-1', workflow_name: 'hornbook-task', status: 'completed', started_at: TODAY }];
const LEGACY_DETAIL = { id: 'legacy-1', workflow_name: 'hornbook-task', status: 'completed', nodes: [
  { nodeId: 'plan', state: 'completed', execution: { node: { kind: 'agent' }, spend: {
    costUsd: { source: 'provider', value: 0.6 }, tokens: { source: 'provider', value: { input: 40, output: 10 } } } } },
] };
const LIMITS = { dayUsd: 10, dayTokens: 1000000000 };

// A fake engine for each version: the linked node binary answers runs, a run detail and the project list from files in
// PM_ROOT, distinguishes versions by the tool folder it was started from, and like Archon only answers for the home its
// own engine uses: the legacy base for 0.14.0, its versioned folder for the others.
const SHIM = `const fs = require('fs'), path = require('path');
// Only the copied Archon stand-in is shimmed; a real node process (the test runner, hb itself) runs unchanged.
if (/[\\\\/]tools[\\\\/]archon[\\\\/]/.test(process.execPath)) {
  // The linked node binary is started as \`node workflow runs ...\`, so Node takes the first word as the script path.
  const cmd = path.basename(process.argv[1] || '');
  const sub = process.argv[2];
  const root = process.env.PM_ROOT;
  const base = process.env.PM_BASE || path.join(root, 'archon-base');
  const version = (/[\\\\/]tools[\\\\/]archon[\\\\/]([^\\\\/]+)[\\\\/]/.exec(process.execPath) || [])[1];
  const expected = version === '0.14.0' ? base : path.join(base, 'hornbook-engines', version);
  if (path.resolve(process.env.ARCHON_HOME ?? '') !== path.resolve(expected)) process.exit(1);
  const read = (name) => JSON.parse(fs.readFileSync(path.join(root, name), 'utf8'));
  if (cmd === 'project' && sub === 'list') { process.stdout.write('{"projects":[]}'); process.exit(0); }
  if (cmd === 'workflow' && (sub === 'runs' || sub === 'status')) {
    const data = read(version === '0.14.0' ? 'legacy.json' : 'selected.json');
    if (data.error) process.exit(1);
    process.stdout.write(JSON.stringify(data)); process.exit(0);
  }
  if (cmd === 'workflow' && sub === 'get') {
    const file = version === '0.14.0' ? 'detail.json' : 'detail-' + version + '.json';
    if (!fs.existsSync(path.join(root, file))) process.exit(1);
    process.stdout.write(JSON.stringify(read(file))); process.exit(0);
  }
  // Only the engine that holds the run ends it, and only in the command form of 0.20 and 0.21.
  if (cmd === 'workflow' && sub === 'cancel') {
    const file = 'detail-' + version + '.json', run = read(file);
    if (process.argv.slice(3).join(' ') !== '--run ' + run.id + ' --json') process.exit(1);
    fs.writeFileSync(path.join(root, file), JSON.stringify({ ...run, status: 'cancelled' }));
    process.stdout.write(JSON.stringify({ ok: true })); process.exit(0);
  }
  process.exit(1);
}
`;

// A project whose active release pins `version`, with fake engines for it and 0.14.0 in the tool store.
function fixture({ selected = SELECTED, legacy = LEGACY, detail = LEGACY_DETAIL, legacyBin = true, version = '0.17.1' } = {}) {
  const previous = { HB_HOME: process.env.HB_HOME, ARCHON_HOME: process.env.ARCHON_HOME, NODE_OPTIONS: process.env.NODE_OPTIONS, PM_ROOT: process.env.PM_ROOT };
  const root = fs.mkdtempSync(path.join(TEST_TMP, 'provider-move-'));
  const home = path.join(root, 'hb-home');
  const base = path.join(root, 'archon-base');
  const project = path.join(root, 'p');
  const store = path.join(home, '.dev-harness');
  process.env.HB_HOME = home;
  process.env.ARCHON_HOME = base;
  fs.mkdirSync(base, { recursive: true });
  fs.mkdirSync(engineHome(version, { ARCHON_HOME: base }), { recursive: true });
  const release = 'project-1.0.0';
  const tool = { version, bin: { [PLATFORM]: EXE }, assets: { [PLATFORM]: { name: 'unused', sha256: 'x' } } };
  writeJson(path.join(project, '.harness/active.json'), { release, history: [] });
  writeJson(path.join(project, '.harness/releases', release, 'release.json'), { id: release, gates: {}, tools: { archon: tool }, archon: { provider: 'claude' }, components: { archon: { enabled: true } } });
  writeJson(path.join(project, '.harness/ledger.json'), { files: {}, preexisting: {}, reused: {} });
  writeJson(path.join(project, '.harness/releases', release, 'archon/hornbook/.shared/limits.json'), LIMITS);
  const shim = path.join(root, 'shim.cjs');
  writeFile(shim, SHIM);
  process.env.NODE_OPTIONS = `${previous.NODE_OPTIONS ?? ''} --require=${JSON.stringify(shim)}`.trim();
  process.env.PM_ROOT = root;
  // One copy per engine: the legacy selected engine needs no second copy under the same path.
  const copies = new Set([version]);
  if (legacyBin) copies.add('0.14.0');
  for (const v of copies) {
    const bin = path.join(store, 'tools/archon', v, EXE);
    fs.mkdirSync(path.dirname(bin), { recursive: true });
    placeStandIn(bin);
  }
  writeFile(path.join(root, 'selected.json'), JSON.stringify(selected ? { runs: selected, total: selected.length } : { error: true }));
  // The project's own run log records the legacy run, evidence that the older home is used by it.
  if (legacy) writeFile(path.join(project, '.harness/runs.jsonl'), legacy.map((r) => `${JSON.stringify({ run: r.id, workflow: r.workflow_name })}\n`).join(''));
  // A row the legacy engine holds names this project's checkout, the evidence that the older home is used by it.
  const legacyRows = legacy ? legacy.map((r) => ({ ...r, metadata: { ...r.metadata, workflow_source: { origin: project } } })) : null;
  writeFile(path.join(root, 'legacy.json'), JSON.stringify(legacyRows ? { runs: legacyRows, total: legacyRows.length } : { error: true }));
  writeFile(path.join(root, 'detail.json'), JSON.stringify(detail));
  const restore = () => { for (const [k, v] of Object.entries(previous)) if (v === undefined) delete process.env[k]; else process.env[k] = v; };
  return { root, base, home, project, release, version, restore };
}

test('each pinned engine resolves to its home: 0.14.0 keeps the base, 0.17.1 gets a versioned folder inside it', () => {
  const base = path.join(TEST_TMP, 'layout-base');
  const env = { ARCHON_HOME: base };
  assert.equal(engineHome('0.14.0', env), base);
  assert.equal(engineHome(undefined, env), base);
  assert.equal(engineHome('0.17.1', env), path.join(base, 'hornbook-engines', '0.17.1'));
  assert.deepEqual(engineHomes(env), [{ home: base, version: '0.14.0' }], 'a versioned home that was never created holds no rows');
  fs.mkdirSync(path.join(base, 'hornbook-engines', '0.17.1'), { recursive: true });
  assert.deepEqual(engineHomes(env).map((h) => h.version), ['0.14.0', '0.17.1']);
});

// DH-1152 recheck B1: a launch on another engine takes the caller's base and applies the engine home once. An env that
// already holds the engine home (a nested hb call or a step environment) keeps it instead of appending it again.
test('the engine home is applied once when a nested environment already holds it', () => {
  const previous = { ARCHON_HOME: process.env.ARCHON_HOME };
  const base = path.join(TEST_TMP, 'nested-engine-base');
  process.env.ARCHON_HOME = base;
  try {
    const home = path.join(base, 'hornbook-engines', '0.17.1');
    const release = { tools: { archon: { version: '0.17.1' } }, archon: {} };
    assert.equal(engineHome('0.17.1'), home);
    assert.equal(engineHome('0.17.1', { ARCHON_HOME: home }), home, 'a nested environment keeps the engine home it already holds');
    const launched = launchEnv(release, archonEnv(release), false).env;
    assert.equal(launched.ARCHON_HOME, home, 'the launch environment points at the engine home, not a second one below it');
  } finally {
    if (previous.ARCHON_HOME === undefined) delete process.env.ARCHON_HOME; else process.env.ARCHON_HOME = previous.ARCHON_HOME;
  }
});

// DH-1152 recheck R1: a step environment (a nested hb call on a non-baseline engine) holds the engine home in
// ARCHON_HOME. The legacy base must still be derived from it, so the other engine's store is never mistaken for it.
test('an environment that already holds an engine home still derives the legacy base from it', () => {
  const base = path.join(TEST_TMP, 'nested-engine-derive');
  const home = engineHome('0.17.1', { ARCHON_HOME: base });
  fs.mkdirSync(home, { recursive: true });
  const env = { ARCHON_HOME: home };
  assert.equal(archonBase(env), base);
  assert.equal(engineHome('0.14.0', env), base, 'the legacy engine keeps the base, not the other engine home');
  assert.equal(engineHome('0.17.1', env), home);
  assert.deepEqual(engineHomes(env), [{ home: base, version: '0.14.0' }, { home, version: '0.17.1' }]);
});

test("today's spend counts both homes, and a legacy row's detail, so launch admission refuses at the combined cap", () => {
  const f = fixture();
  try {
    const release = activeRelease(f.project);
    const listings = engineListings(f.project, { limit: 1000, release });
    assert.deepEqual(listings.map((l) => l.version), ['0.17.1', '0.14.0']);
    assert.ok(Array.isArray(listings[0].listing?.runs), JSON.stringify(listings));
    const day = homeDay(f.project, listings);
    assert.equal(day.runs, 2);
    assert.ok(Math.abs(day.usd - 10.1) < 1e-9, `combined spend ${day.usd}`);
    assert.equal(day.tokens, 160);
    assert.match(dayRefusal(day, LIMITS), /daily limit reached: today's spend for this project is \$10\.10/);
    // The selected home alone misses the legacy row (the baseline's behavior): 9.50 does not reach the cap.
    const single = daySpend([listings.find((l) => l.selected).listing], () => { throw new Error('no detail read from one home'); });
    assert.equal(single.usd, 9.5);
    assert.equal(dayRefusal(single, LIMITS), null);
    // Project-scoped rows from both homes carry the home that owns them.
    const all = allRunsJson(f.project, ['workflow', 'runs', '--limit', '1000']);
    assert.deepEqual(all.runs.map((r) => r._home).sort(), [f.base, engineHome('0.17.1', { ARCHON_HOME: f.base })].sort());
  } finally { f.restore(); }
});

test('an uncreated other home adds no rows, and a required home that cannot be read makes the day unavailable', () => {
  const unused = fixture({ legacyBin: false });
  try {
    const listings = engineListings(unused.project, { limit: 1000, release: activeRelease(unused.project) });
    assert.deepEqual(listings.map((l) => l.version), ['0.17.1'], 'the legacy home has no engine binary here, so it is not a known store');
    assert.equal(homeDay(unused.project, listings).usd, 9.5);
  } finally { unused.restore(); }
  const broken = fixture({ selected: null });
  try {
    const listings = engineListings(broken.project, { limit: 1000, release: activeRelease(broken.project) });
    const day = homeDay(broken.project, listings);
    assert.match(day.unavailable, /an Archon home could not be read/);
    assert.match(dayRefusal(day, LIMITS), /daily spend unavailable/);
  } finally { broken.restore(); }
});

// DH-1152 recheck N2: after a switch the selected engine's binary is paired with the selected engine's home, so the
// reads that name no release (the integration run guard, --recover-launch and the post-check cost record) see the
// home that engine actually writes, not the legacy base the 0.14.0 engine used.
test("a read that names no release uses the selected engine's home after a switch", () => {
  const selected = fixture();
  try {
    const listing = archonJson(selected.project, ['workflow', 'runs', '--limit', '1000']);
    assert.deepEqual(listing.runs.map((r) => r.id), ['new-1'], 'the selected home answers, not the legacy base');
  } finally { selected.restore(); }
  const legacy = fixture({ version: '0.14.0' });
  try {
    const listing = archonJson(legacy.project, ['workflow', 'runs', '--limit', '1000']);
    assert.deepEqual(listing.runs.map((r) => r.id), ['legacy-1'], 'the legacy engine still reads its base');
  } finally { legacy.restore(); }
});

// A run's detail is read from the home that owns it: deliver's stale-evidence read and --retire would otherwise query
// the selected home for a legacy run and never record its verdict.
test("a run's detail is read from its owning home, and --retire records it there", () => {
  const f = fixture();
  const transcript = path.join(f.root, 'logs', 'legacy-1.jsonl');
  const detail = { ...LEGACY_DETAIL, transcript_path: transcript };
  writeFile(path.join(f.root, 'detail.json'), JSON.stringify(detail));
  try {
    const read = runsReader(f.project, ['workflow', 'get', 'legacy-1', '--verbose']);
    assert.deepEqual([read.id, read.workflow_name, read.status], ['legacy-1', 'hornbook-task', 'completed']);
    const line = retireSettledRun(f.project, { runId: 'legacy-1', actor: 'claude:tester', reason: 'its result cannot be inspected', runs: LEGACY });
    assert.equal(line.run, 'legacy-1');
    assert.equal(line.retired, true);
  } finally { f.restore(); }
});

// DH-1152 recheck R3: a stale run in another engine's home is released through the route that owns it. The abandon
// advice reads the run with that engine and home, and the printed command names the home, so a person's shell does not
// target the legacy base (which would fail and could not read the run or save its uncommitted work).
test('a stale run in another engine home is released there, and the command names that home', () => {
  const f = fixture({ version: '0.14.0' });
  const newHome = engineHome('0.17.1', { ARCHON_HOME: f.base });
  fs.mkdirSync(newHome, { recursive: true });
  const newBin = path.join(f.home, '.dev-harness/tools/archon/0.17.1', EXE);
  fs.mkdirSync(path.dirname(newBin), { recursive: true });
  placeStandIn(newBin);
  const run = '0e7e1a2c-0000-4000-8000-000000000002';
  const detail = { id: run, workflow_name: 'hornbook-task', status: 'running',
    metadata: { execution_owner: { host: os.hostname(), pid: 2147483647 } }, working_path: path.join(f.root, 'no-longer-here') };
  writeFile(path.join(f.root, 'detail-0.17.1.json'), JSON.stringify(detail));
  try {
    const report = staleReport(f.project, run, detail);
    assert.ok(report.includes(`${engineCommand(newBin, newHome)} workflow abandon ${run}`), report);
    assert.ok(report.includes(path.join('tools', 'archon', '0.17.1', EXE)), report);
  } finally { f.restore(); }
});

// DH-3107: after the move to 0.21.2 a run is read and stopped by the engine, and in the home, it started on. The supervisor
// of both runs has ended after a cancel Archon refused, so hb itself asks Archon.
test('a project on 0.21.2 reads and stops a run in the engine and home it began on', async () => {
  const f = fixture({ version: '0.21.2', legacy: null });
  try {
    placeStandIn(path.join(f.home, '.dev-harness/tools/archon/0.20.2', EXE));
    for (const [n, version] of ['0.20.2', '0.21.2'].entries()) {
      const home = engineHome(version, { ARCHON_HOME: f.base });
      fs.mkdirSync(home, { recursive: true });
      const run = `0e7e1a2c-0000-4000-8000-00000000001${n}`;
      const file = path.join(f.root, `detail-${version}.json`);
      writeJson(file, { id: run, workflow_name: 'hornbook-task', status: 'running', metadata: { execution_owner: { host: os.hostname(), pid: process.pid } } });
      writeFile(path.join(f.project, '.harness/runs.jsonl'), [
        { launch: 'l1', run, host: os.hostname(), token: String(n).repeat(24) }, { run, cancelLaunch: 'l1' },
      ].map((line) => `${JSON.stringify(line)}\n`).join(''));
      const found = runHomeFor(f.project, run);
      assert.deepEqual([found?.home, found?.version, found?.detail.status], [home, version, 'running']);
      const stopped = await cancelDetached(f.project, run, { actor: 'claude:tester' });
      assert.equal(stopped.status, 'cancelled', version);
      assert.equal(JSON.parse(fs.readFileSync(file)).status, 'cancelled', version);
    }
  } finally { f.restore(); }
});

// The post-check cost record is a project inventory, so it counts both homes: a run on each makes two rows.
test('the cost record lists the runs of both homes after a switch', () => {
  const f = fixture();
  writeFile(path.join(f.project, 'docs/costs.md'), 'before\n<!-- hb:costs:begin -->\nold\n<!-- hb:costs:end -->\nafter\n');
  try {
    const result = updateCostRecord(f.project);
    assert.equal(result.updated, 2, JSON.stringify(result));
  } finally { f.restore(); }
});

// DH-1152 recheck N1: the documented command itself settles a run that stays in the legacy home. A model-free run is
// started on a verified 0.14.0 release before the scratch cutover; after the project moves to 0.17.1, hb run --wait must
// discover the run's owning home before reading it and record the run's original id, baseline, release and verdict.
test('hb run --wait settles a pre-cutover run found in the legacy home after a switch', () => {
  const root = fs.mkdtempSync(path.join(TEST_TMP, 'provider-move-wait-'));
  const home = path.join(root, 'hb-home');
  const base = path.join(root, 'archon-base');
  const project = path.join(root, 'p');
  const previous = { HB_HOME: process.env.HB_HOME, ARCHON_HOME: process.env.ARCHON_HOME, NODE_OPTIONS: process.env.NODE_OPTIONS, PM_ROOT: process.env.PM_ROOT, PM_BASE: process.env.PM_BASE };
  const builder = builderIdentity();
  // A release whose release.json facts are derived from the files it records, as a build writes them.
  const install = (id, version) => {
    const dir = path.join(project, '.harness/releases', id);
    fs.mkdirSync(dir, { recursive: true });
    const facts = writeWorkflows(dir, { pm: ['ok'] }, { pm: 'name: pm\nprovider: claude\nnodes:\n  - id: ok # hb:gate\n    bash: "true"\n' });
    writeJson(path.join(dir, SETTINGS_FILE), { improvement: {}, jev: false });
    const tool = { version, bin: { [PLATFORM]: EXE }, assets: { [PLATFORM]: { name: EXE, sha256: createHash('sha256').update(standInBytes()).digest('hex') } } };
    const lockFingerprint = writeLock(dir, { archon: tool });
    const content = releaseContent(dir);
    writeJson(path.join(dir, 'release.json'), { id, content, lockFingerprint, skills: {}, gates: facts.gates, sessions: facts.sessions, improvement: {}, jev: false, tools: { archon: tool }, archon: { provider: 'claude' } });
    installWorkflows(project, dir);
    const active = { release: id, content, lockFingerprint, builder, history: [] };
    writeJson(path.join(project, '.harness/active.json'), active);
    writeJson(path.join(project, '.harness/ledger.json'), { release: id, files: ledgerFiles(dir), preexisting: {}, reused: {} });
    return { id, dir, active };
  };
  try {
    process.env.HB_HOME = home;
    process.env.ARCHON_HOME = base;
    process.env.PM_ROOT = root;
    process.env.PM_BASE = base;
    fs.mkdirSync(base, { recursive: true });
    fs.mkdirSync(project, { recursive: true });
    git(project, 'init', '-q', '-b', 'main');
    git(project, 'config', 'user.email', 'tests@example.invalid');
    git(project, 'config', 'user.name', 'hb tests');
    const legacy = install('legacy-1.0.0', '0.14.0');
    writeFile(path.join(project, 'a.txt'), 'x\n');
    git(project, 'add', '-A');
    git(project, 'commit', '-qm', 'legacy release');
    const baseline = git(project, 'rev-parse', 'HEAD').trim();
    const run = '4b0e1a2c-0000-4000-8000-000000000001';
    // The model-free run the pre-routing 0.14.0 host started: its provenance, worktree and detail are those of the run.
    const wt = path.join(root, 'wt');
    fs.mkdirSync(wt);
    installWorkflows(wt, legacy.dir);
    const artifacts = path.join(root, 'artifacts/runs', run);
    writeJson(path.join(artifacts, 'provenance.json'), { run, workflow: 'pm', task: '', release: legacy.id, lockFingerprint: legacy.active.lockFingerprint, builder, baseline });
    writeFile(path.join(root, 'detail.json'), JSON.stringify({
      id: run, workflow_name: 'pm', status: 'completed', user_message: 'legacy run', working_path: wt,
      transcript_path: path.join(root, 'logs', `${run}.jsonl`), started_at: '2026-11-29T10:00:00.000Z',
      completed_at: '2026-11-29T10:01:00.000Z', checkout_baseline: { commit: baseline }, nodes: [{ nodeId: 'ok', state: 'completed', outputPreview: 'ok' }],
    }));
    writeFile(path.join(root, 'legacy.json'), JSON.stringify({ runs: [{ id: run, workflow_name: 'pm', status: 'completed', user_message: 'legacy run', started_at: '2026-11-29T10:00:00.000Z' }], total: 1 }));
    writeFile(path.join(root, 'selected.json'), JSON.stringify({ runs: [], total: 0 }));
    const shim = path.join(root, 'shim.cjs');
    writeFile(shim, SHIM);
    process.env.NODE_OPTIONS = `${previous.NODE_OPTIONS ?? ''} --require=${JSON.stringify(shim)}`.trim();
    // The scratch cutover: the project now pins 0.17.1, and each engine has its own home.
    install('candidate-1.0.0', '0.17.1');
    git(project, 'add', '-A');
    git(project, 'commit', '-qm', 'candidate release');
    for (const version of ['0.14.0', '0.17.1']) {
      const bin = path.join(home, '.dev-harness/tools/archon', version, EXE);
      fs.mkdirSync(path.dirname(bin), { recursive: true });
      placeStandIn(bin);
    }
    const waited = spawnSync(process.execPath, [HB, 'run', '--wait', run, '--as', 'fixture:actor', '--project', project, '--json'], {
      cwd: project, encoding: 'utf8', env: process.env, windowsHide: true, timeout: 120000,
    });
    assert.equal(waited.status, 0, `${waited.stdout}\n${waited.stderr}`);
    const summary = JSON.parse(waited.stdout);
    assert.deepEqual([summary.run, summary.status, summary.verdict], [run, 'completed', 'passed']);
    // The run keeps its original identity: id, baseline and the release it started on.
    const record = JSON.parse(fs.readFileSync(path.join(artifacts, 'run-record.json'), 'utf8'));
    assert.deepEqual([record.run, record.baseline, record.verdict], [run, baseline, 'passed']);
    assert.equal(record.provenance.release, legacy.id);
    const lines = fs.readFileSync(path.join(project, '.harness/runs.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    assert.ok(lines.some((l) => l.run === run && l.verdict === 'passed' && l.release === legacy.id), lines.join('\n'));
  } finally {
    for (const [k, v] of Object.entries(previous)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
    removeFolder(root);
  }
});

// The real rehearsal. Both engines come from the read-only source store and are verified by digest; every Archon home is
// a fresh folder under TEST_TMP, and no model or credential is used.
const REAL = process.env.HB_DH1131_REAL_ARCHON_TEST === '1';
const PIN = pinnedEngine().version; // the lock's engine; no real 0.17.1 bytes are retained
const ASSET = { 'linux-x64': 'archon-linux-x64', 'darwin-arm64': 'archon-darwin-arm64', 'win32-x64': 'archon-windows-x64.exe' }[PLATFORM];
const SOURCE = process.env.HB_TEST_SOURCE_STORE ?? storeDir();
const sourceBin = (version) => (ASSET ? path.join(SOURCE, 'tools/archon', version, ASSET) : null);
const have = (version) => Boolean(sourceBin(version) && fs.existsSync(sourceBin(version)) && fs.statSync(sourceBin(version)).size > 0);

// The prepared protocol-8 provider receipts the pinned Archon ships beside its binary, and a protocol-3 0.14.0 receipt built
// from the repository's offline fixture. No executable or credential is needed: validation reads the receipt.
function installProviders(home, version) {
  const dir = path.join(home, ...PROVIDER_RECEIPTS, 'provider-claude');
  fs.mkdirSync(dir, { recursive: true });
  if (version === PIN) {
    const bundled = path.join(SOURCE, `tools/archon/${PIN}/plugins/installed/coleam00/Archon/plugins/provider-claude/receipt.json`);
    fs.copyFileSync(bundled, path.join(dir, 'receipt.json'));
    return JSON.parse(fs.readFileSync(path.join(dir, 'receipt.json'), 'utf8'));
  }
  const receipt = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, 'fixtures/archon/provider-claude/receipt.json'), 'utf8'));
  receipt.tag = 'v0.14.0';
  receipt.commit = '8def159a6b2c23e832a5283b4131cfffd9af9344';
  receipt.descriptor.version = '0.14.0';
  receipt.files[0].path = 'archon-provider-claude';
  writeJson(path.join(dir, 'receipt.json'), receipt);
  return receipt;
}

function realProject(root, step = 'bash: echo ok') {
  const project = path.join(root, 'project');
  fs.mkdirSync(path.join(project, '.archon/workflows/pm'), { recursive: true });
  writeFile(path.join(project, '.archon/workflows/pm/pm.yaml'),
    `name: pm\ndescription: provider round trip fixture\nprovider: claude\nnodes:\n  - id: ok\n    ${step}\n`);
  git(project, 'init', '-q', '-b', 'main');
  git(project, 'config', 'user.email', 'tests@example.invalid');
  git(project, 'config', 'user.name', 'hb tests');
  writeFile(path.join(project, 'a.txt'), 'x\n');
  git(project, 'add', '-A');
  git(project, 'commit', '-qm', 'fixture');
  return project;
}

function validate(bin, home, project) {
  const res = spawnSync(bin, ['validate', 'workflows', 'pm', '--cwd', project, '--workflow-source', project], {
    encoding: 'utf8', env: { ...process.env, ARCHON_HOME: home, DO_NOT_TRACK: '1', ARCHON_TELEMETRY_DISABLED: '1' }, windowsHide: true, timeout: 120000,
  });
  // Match hb validate (src/validate.mjs). Archon 0.19 reports an unavailable provider as a warning.
  const output = `${res.stdout ?? ''}${res.stderr ?? ''}`;
  return { ok: res.status === 0 && !/\bWARN(ING)?\b/.test(output), output };
}

test('real engines: a shared home fails workflow validation on the provider protocol; each matching home passes across rollback', { skip: !REAL || !have('0.14.0') || !have(PIN) }, () => {
  const root = fs.mkdtempSync(path.join(TEST_TMP, 'provider-move-real-'));
  const base = path.join(root, 'archon-base');
  const newHome = engineHome(PIN, { ARCHON_HOME: base });
  fs.mkdirSync(newHome, { recursive: true });
  // 0.19 validates Bash-only workflows without the provider. Only validate this prompt, never run it.
  const project = realProject(root, 'prompt: Say ok');
  const legacy = installProviders(base, '0.14.0');
  const candidate = installProviders(newHome, PIN);
  assert.deepEqual([legacy.tag, legacy.descriptor.protocol], ['v0.14.0', 3]);
  assert.deepEqual([candidate.tag, candidate.descriptor.protocol], [`v${PIN}`, 8]);
  const before = [sha256(sourceBin('0.14.0')), sha256(sourceBin(PIN))];
  // Each engine validates against its own home.
  const legacyOk = validate(sourceBin('0.14.0'), base, project);
  assert.ok(legacyOk.ok, legacyOk.output);
  const separate = validate(sourceBin(PIN), newHome, project);
  assert.ok(separate.ok, separate.output);
  // On the shared (legacy) home the protocol-3 receipt is not compatible with the pinned engine: the red case.
  const shared = validate(sourceBin(PIN), base, project);
  assert.equal(shared.ok, false, shared.output);
  assert.match(shared.output, /uses protocol 3, but this Archon requires protocol 8/i);
  assert.match(shared.output, /WARNING \[provider\].*not installed/i);
  // Rollback selects 0.14.0 again; both stores keep their verified receipt and neither binary changed.
  const rolledBack = validate(sourceBin('0.14.0'), base, project);
  assert.ok(rolledBack.ok, rolledBack.output);
  assert.ok(validate(sourceBin(PIN), newHome, project).ok);
  assert.equal(JSON.parse(fs.readFileSync(path.join(newHome, ...PROVIDER_RECEIPTS, 'provider-claude/receipt.json'), 'utf8')).descriptor.protocol, 8);
  assert.deepEqual(before, [sha256(sourceBin('0.14.0')), sha256(sourceBin(PIN))]);
  removeFolder(root);
});

test('real engines: a pre-routing 0.14.0 run stays in the legacy home, and a post-cutover read finds it there by id', { skip: !REAL || !have('0.14.0') || !have(PIN) }, () => {
  const root = fs.mkdtempSync(path.join(TEST_TMP, 'provider-move-legacy-'));
  const home = path.join(root, 'hb-home');
  const base = path.join(root, 'archon-base');
  const newHome = engineHome(PIN, { ARCHON_HOME: base });
  fs.mkdirSync(newHome, { recursive: true });
  const project = realProject(root);
  // The pre-routing host's legacy home carries its own protocol-3 receipt; the candidate home stays untouched.
  installProviders(base, '0.14.0');
  const previous = { HB_HOME: process.env.HB_HOME, ARCHON_HOME: process.env.ARCHON_HOME };
  try {
    process.env.HB_HOME = home;
    process.env.ARCHON_HOME = base;
    for (const version of ['0.14.0', PIN]) {
      const bin = path.join(home, '.dev-harness/tools/archon', version, ASSET);
      fs.mkdirSync(path.dirname(bin), { recursive: true });
      fs.copyFileSync(sourceBin(version), bin);
      fs.chmodSync(bin, 0o755);
    }
    // The verified pre-routing host starts the model-free run on 0.14.0 in the legacy home.
    const env = { ...process.env, ARCHON_HOME: base, DO_NOT_TRACK: '1', ARCHON_TELEMETRY_DISABLED: '1' };
    const launched = spawnSync(path.join(home, '.dev-harness/tools/archon/0.14.0', ASSET), ['workflow', 'run', 'pm', '--folder', '--cwd', project], { cwd: project, encoding: 'utf8', env, windowsHide: true, timeout: 120000 });
    assert.equal(launched.status, 0, `${launched.stdout}\n${launched.stderr}`);
    const listing = JSON.parse(spawnSync(path.join(home, '.dev-harness/tools/archon/0.14.0', ASSET), ['workflow', 'runs', '--json'], { env, cwd: project, encoding: 'utf8', windowsHide: true }).stdout);
    const original = listing.runs.find((r) => r.workflow_name === 'pm');
    assert.ok(original, 'the legacy run is recorded');
    assert.equal(original.status, 'completed');
    // The project now pins the lock's engine. A read of the new home alone cannot see the original; the owning route finds it in
    // the legacy home, with its original run id and workflow.
    writeJson(path.join(project, '.harness/active.json'), { release: 'project-1.0.0', history: [] });
    const tool = { version: PIN, bin: { [PLATFORM]: ASSET }, assets: { [PLATFORM]: { name: ASSET, sha256: sha256(sourceBin(PIN)) } } };
    writeJson(path.join(project, '.harness/releases/project-1.0.0/release.json'), { id: 'project-1.0.0', gates: {}, tools: { archon: tool }, archon: { provider: 'claude' } });
    writeJson(path.join(project, '.harness/ledger.json'), { files: {}, preexisting: {}, reused: {} });
    const found = runHomeFor(project, original.id);
    assert.ok(found, 'the owning route is resolved');
    assert.equal(found.version, '0.14.0');
    assert.equal(found.home, base);
    assert.deepEqual([found.detail.id, found.detail.workflow_name, found.detail.status], [original.id, 'pm', 'completed']);
    const newListing = JSON.parse(spawnSync(path.join(home, `.dev-harness/tools/archon/${PIN}`, ASSET), ['workflow', 'runs', '--json'], { env: { ...env, ARCHON_HOME: newHome }, cwd: project, encoding: 'utf8', windowsHide: true }).stdout);
    assert.ok(!newListing.runs.some((r) => r.id === original.id), 'the post-cutover home does not hold the legacy run');
    // Recorded evidence for the build record: original run id, launch baseline and verdict.
    const evidence = { run: original.id, workflow: original.workflow_name, status: original.status, baseline: original.checkout_baseline?.commit ?? null, legacyHome: base };
    writeFile(path.join(TEST_TMP, 'provider-move-legacy-run.json'), JSON.stringify(evidence));
    console.error(`provider-move legacy run: ${JSON.stringify(evidence)}`);
  } finally {
    for (const [k, v] of Object.entries(previous)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
    removeFolder(root);
  }
});
