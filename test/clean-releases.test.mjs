// DH-2317: hb clean lists old release and build folders with their size, keeps what a rollback, a staged or newer
// release, a tracked folder or an unfinished run needs, trims a release to the records hb metrics reads, and leaves
// everything alone when it cannot tell what is safe or when a run's retirement calls it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { git, makeProject } from './backlog-helpers.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { cleanPlan, cleanRemove, formatClean } from '../src/clean.mjs';
import { RECORDS, releasePlan } from '../src/clean-releases.mjs';
import { readCohorts } from '../src/metrics-cohorts.mjs';
import { hashFile, sha256, walk } from '../src/util.mjs';
import { placeStandIn } from './stand-in-binary.mjs';

const EXE = path.basename(process.execPath);
const HOME = path.join(TEST_TMP, 'home');
const RUNS = path.join(TEST_TMP, 'runs.json');
const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

// The fake Archon: a link to node under tools/archon that prints this test's run list.
fs.mkdirSync(path.join(HOME, '.dev-harness/tools/archon/test'), { recursive: true });
placeStandIn(path.join(HOME, '.dev-harness/tools/archon/test', EXE));
const SHIM = path.join(TEST_TMP, 'archon-shim.cjs');
fs.writeFileSync(SHIM, `if (/[\\\\/]tools[\\\\/]archon[\\\\/]/.test(process.execPath)) {
  process.stdout.write(require('fs').readFileSync(${JSON.stringify(RUNS)}, 'utf8'));
  process.exit(0);
}\n`);
Object.assign(process.env, { HB_HOME: HOME, NODE_OPTIONS: `--require="${SHIM.replaceAll('\\', '/')}"` });
delete process.env.HB_READONLY;

const REL = (n) => `hb-1.0.${n}`;
// REL(n) was activated on day n of November 2026.
const DAY = (n, hour = 0) => new Date(Date.UTC(2026, 10, n, hour)).toISOString();
const write = (file, value) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value)); };
const WORKFLOW = 'hornbook-task';
const steps = { implement: { provider: 'codex', model: 'gpt-6.3-astra', effort: 'low' }, review: { provider: 'codex', model: 'gpt-6.3-astra', effort: 'high' } };

// A release folder as hb builds it: release.json with a verified profile roster, provider-profiles.json and
// provider-profiles/, plus the bulk a trim removes.
function release(state, rid, { trimmed = false } = {}) {
  const dir = path.join(state, 'releases', rid);
  const yaml = path.join(dir, 'provider-profiles', 'codex-builds', `${WORKFLOW}.yaml`);
  write(yaml, 'nodes:\n' + Object.entries(steps).map(([name, b]) => `  - id: ${name}\n    provider: ${b.provider}\n    model: ${b.model}\n    effort: ${b.effort}\n    prompt: work\n`).join(''));
  const providerProfiles = { runtime: 'profile-selection', profiles: [{ id: 'codex-builds', variants: { [WORKFLOW]: hashFile(yaml) }, models: { [WORKFLOW]: steps } }] };
  write(path.join(dir, 'provider-profiles.json'), providerProfiles);
  write(path.join(dir, 'release.json'), { id: rid, tools: { archon: { version: 'test', bin: { [`${process.platform}-${process.arch}`]: EXE } } }, archon: { models: { [WORKFLOW]: steps } }, providerProfiles });
  if (!trimmed) {
    write(path.join(dir, 'bin', 'hb.mjs'), 'x'.repeat(4096));
    write(path.join(dir, 'policy.md'), 'policy\n');
  }
  return { id: 'codex-builds', workflow: WORKFLOW, variant: hashFile(yaml), source: sha256(fs.readFileSync(yaml, 'utf8')) };
}

// Releases 0 to 12 and their builds. 0 is already trimmed; 1 and 2 may go; 3 is the ledger's, 4 holds a tracked file, 5 a
// paused run's, 6 an unchecked run's by its start time, 7 to 9 rollback targets, 10 active, 11 staged, 12 newer.
// R3 is checked and started on 1; R4 is unchecked and started on a release whose folder is gone.
function fixture(n, runs = null) {
  const { project } = makeProject();
  const state = path.join(project, '.harness');
  const archon = path.join(TEST_TMP, `archon-${n}`);
  let profile;
  for (let i = 0; i <= 12; i++) {
    profile = release(state, REL(i), { trimmed: i === 0 });
    write(path.join(state, 'build', REL(i), 'payload', 'hb.tgz'), 'y'.repeat(8192));
  }
  write(path.join(state, 'build', '.rebuild-1', 'x'), 'x');
  write(path.join(state, 'build', 'hb-restore.abc', 'x'), 'x');
  const history = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((i) => ({ release: REL(i), action: 'activate', from: i > 1 ? REL(i - 1) : null, at: DAY(i) }));
  write(path.join(state, 'active.json'), { release: REL(10), previous: REL(9), history: [...history, { release: REL(10), action: 'sync', from: REL(10), at: DAY(11) }] });
  write(path.join(state, 'pending.json'), { target: REL(11) });
  write(path.join(state, 'ledger.json'), { release: REL(3), files: {} });
  git(project, 'add', '-f', '.harness/releases/hb-1.0.4/policy.md');
  git(project, 'commit', '-q', '-m', 'track a release file');
  const provenance = (n2, rid) => write(path.join(archon, 'artifacts', 'runs', id(n2), 'provenance.json'), { release: rid });
  provenance(1, REL(5));
  provenance(3, REL(1));
  provenance(4, 'hb-0.9.0');
  fs.writeFileSync(path.join(state, 'runs.jsonl'), `${JSON.stringify({ run: id(3), verdict: 'passed' })}\n`);
  const rows = runs ?? [
    { id: id(1), status: 'paused', started_at: DAY(12) },
    { id: id(2), status: 'completed', started_at: DAY(6, 5) },
    { id: id(3), status: 'completed', started_at: DAY(2, 5) },
    { id: id(4), status: 'failed', started_at: DAY(1, 5) },
  ];
  fs.writeFileSync(RUNS, JSON.stringify({ runs: rows.map((r) => ({ workflow_name: WORKFLOW, output_root: archon, ...r })), total: rows.length, scopeFallback: false }));
  return { project, state, profile };
}

const ours = (items) => items.filter((i) => i.kind === 'release' || i.kind === 'build').map((i) => `${i.kind} ${i.name}: ${i.reason}`);
const snapshot = (state) => ['releases', 'build'].flatMap((d) => walk(path.join(state, d)).map((f) => `${d}/${f} ${hashFile(path.join(state, d, f))}`)).sort();
const ROLLBACK = 'one of the 3 releases active before the active one (a rollback target)';
const KEPT = {
  3: 'the release ledger.json names', 4: 'holds files Git tracks', 5: `run ${id(1)} started on it and is paused`,
  6: `run ${id(2)} started on it and is unchecked`, 7: ROLLBACK, 8: ROLLBACK, 9: ROLLBACK, 10: 'the active release',
  11: 'the release pending.json stages', 12: 'newer than the active release',
};

test('hb clean lists old releases and builds with their size and keeps every folder something still needs, with its reason', () => {
  const f = fixture(1);
  const progress = [];
  const plan = cleanPlan(f.project, { progress: (l) => progress.push(l) });
  assert.deepEqual(ours(plan.remove).map((l) => l.replace(/[\d.]+ MB/, 'N MB')), [
    'release hb-1.0.1: old release; trimming it to its records frees N MB',
    'release hb-1.0.2: old release; trimming it to its records frees N MB',
    'build hb-1.0.0: build folder of an old release; N MB',
    'build hb-1.0.1: build folder of an old release; N MB',
    'build hb-1.0.2: build folder of an old release; N MB',
  ]);
  const kept = Object.entries(KEPT);
  assert.deepEqual(ours(plan.keep), [...kept.map(([i, why]) => `release ${REL(i)}: ${why}`), ...kept.map(([i, why]) => `build ${REL(i)}: ${why}`)]);
  // The bytes are what goes: the bulk of a release, the whole build.
  const rel1 = plan.remove.find((i) => i.kind === 'release' && i.name === REL(1));
  assert.equal(rel1.bytes, fs.lstatSync(path.join(f.state, 'releases', REL(1), 'bin')).size + 4096 + 'policy\n'.length);
  assert.match(formatClean(plan), /^total: remove 0 worktrees \(0\.0 MB\), 0 branches, 0 origin branches, 2 releases \([\d.]+ MB\), 3 builds \([\d.]+ MB\); keep 20 items$/m);
  assert.ok(progress.some((l) => /^clean: releases \d+\.\d+s$/.test(l)), progress.join('\n'));
});

test('nothing is removed when hb cannot tell what is safe, and a run whose release folder is gone blocks nothing', () => {
  const allKept = (plan, why) => {
    assert.deepEqual(ours(plan.remove), []);
    assert.equal(ours(plan.keep).length, 12 + 13);
    for (const i of plan.keep.filter((x) => x.kind === 'release' || x.kind === 'build')) assert.match(i.reason, why);
  };
  const f = fixture(2);
  fs.writeFileSync(path.join(f.state, 'active.json'), '{');
  // hb clean's own plan stops earlier, as the run list needs the active release; the module keeps everything itself.
  assert.throws(() => cleanPlan(f.project), /JSON/);
  allKept(releasePlan(f.project, { runs: [], verdicts: new Map() }), /^\.harness\/active\.json cannot be read \(.+\), so every release is kept$/);

  // An unchecked run with no provenance and no start time.
  const g = fixture(3, [{ id: id(7), status: 'completed', output_root: undefined }]);
  allKept(cleanPlan(g.project), new RegExp(`^the release of run ${id(7)} \\(completed, unchecked\\) cannot be worked out, so every release is kept$`));

  // R4 (failed, unchecked) started on hb-0.9.0, whose folder is gone: the ordinary removals stand.
  const h = fixture(4, [{ id: id(4), status: 'failed', started_at: DAY(1, 5) }]);
  assert.deepEqual(ours(cleanPlan(h.project).remove).map((l) => l.split(':')[0]), ['release hb-1.0.1', 'release hb-1.0.2', 'release hb-1.0.5', 'release hb-1.0.6',
    'build hb-1.0.0', 'build hb-1.0.1', 'build hb-1.0.2', 'build hb-1.0.5', 'build hb-1.0.6']);
});

test('after hb clean --yes a run on a trimmed release keeps its model cohort, and the listed builds are gone', () => {
  const f = fixture(5);
  const records = (rid) => RECORDS.flatMap((r) => walk(path.join(f.state, 'releases', rid)).filter((p) => p === r || p.startsWith(`${r}/`))).map((p) => `${p} ${hashFile(path.join(f.state, 'releases', rid, p))}`);
  const cohort = () => readCohorts(f.project, { runs: [{ run: id(3), release: REL(1), workflow: WORKFLOW, workflowRaw: WORKFLOW, profile: f.profile }], launches: [] }).ofRun(id(3));
  const before = cohort();
  const kept = records(REL(1));
  assert.notEqual(before, 'unknown');

  const r = cleanRemove(f.project);
  assert.deepEqual(r.failed, []);
  assert.deepEqual(ours(r.removed).map((l) => l.split(':')[0]), ours(r.remove).map((l) => l.split(':')[0]));
  assert.equal(cohort(), before);
  assert.deepEqual(fs.readdirSync(path.join(f.state, 'releases', REL(1))).sort(), [...RECORDS].sort());
  assert.deepEqual(records(REL(1)), kept);
  for (const i of [0, 1, 2]) assert.ok(!fs.existsSync(path.join(f.state, 'build', REL(i))), REL(i));
  assert.ok(fs.existsSync(path.join(f.state, 'build', '.rebuild-1')) && fs.existsSync(path.join(f.state, 'build', 'hb-restore.abc')));
  assert.ok(fs.existsSync(path.join(f.state, 'releases', REL(3), 'bin')));
  // A trimmed folder is not listed again.
  assert.deepEqual(ours(cleanPlan(f.project).remove), []);
});

test('a release activated after the listing stays and is reported failed; a run retirement leaves releases and builds alone', () => {
  const f = fixture(6);
  const r = cleanRemove(f.project, {
    beforeRemove: () => write(path.join(f.state, 'active.json'), { ...JSON.parse(fs.readFileSync(path.join(f.state, 'active.json'), 'utf8')), release: REL(2) }),
  });
  assert.deepEqual(ours(r.failed), [`release ${REL(2)}: the active release since the listing`, `build ${REL(2)}: the active release since the listing`]);
  assert.ok(fs.existsSync(path.join(f.state, 'releases', REL(2), 'bin')) && fs.existsSync(path.join(f.state, 'build', REL(2))));
  assert.ok(!fs.existsSync(path.join(f.state, 'releases', REL(1), 'bin')));

  const g = fixture(7);
  const untouched = snapshot(g.state);
  assert.ok(untouched.length > 0);
  const progress = [];
  const own = cleanRemove(g.project, { only: () => true, progress: (l) => progress.push(l) });
  assert.deepEqual([...ours(own.remove), ...ours(own.keep), ...ours(own.removed), ...ours(own.failed)], []);
  assert.deepEqual(snapshot(g.state), untouched);
  assert.ok(!progress.some((l) => l.startsWith('clean: releases')), progress.join('\n'));
});

test('only a restore folder older than a day is listed, then removed whole', () => {
  const { project, state } = fixture(8);
  const old = path.join(state, 'releases', '.restore-abcdef');
  const young = path.join(state, 'releases', '.restore-123456');
  write(path.join(old, 'one'), 'partial');
  write(path.join(young, 'release.json'), '{}');
  write(path.join(young, 'started'), 'partial');
  const past = new Date(Date.now() - 2 * 86400000);
  fs.utimesSync(old, past, past);
  const plan = cleanPlan(project);
  assert.deepEqual(plan.remove.filter((i) => i.name.startsWith('.restore-')).map((i) => i.path), [old]);
  assert.ok(!plan.keep.some((i) => i.path === young));
  assert.deepEqual(cleanRemove(project).failed, []);
  assert.equal(fs.existsSync(old), false);
  assert.ok(fs.existsSync(path.join(young, 'started')));
});
