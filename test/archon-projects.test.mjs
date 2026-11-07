// DH-121: Archon projects that probe and scratch runs leave behind. verifyRun blocks a run that registered a project while
// it went, for hb run and hb run --check alike; the same listing feeds hb doctor; temp-root keeps ARCHON_HOME in the test
// folder. The stand-in Archon is a copied node binary whose --require shim answers from STATE.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test, { after, before } from 'node:test';
import { fileURLToPath } from 'node:url';
import { TEST_TMP } from './temp-root.mjs';
import { archonProjects, checkRun, projectLeaks, runWorkflow, verifyRun } from '../src/archon.mjs';
import { doctor, printDoctor, projectWarnings } from '../src/doctor.mjs';
import { writeFile, writeJson } from '../src/util.mjs';

const REPO = fileURLToPath(new URL('..', import.meta.url));
const CLI = fileURLToPath(new URL('../bin/hb.mjs', import.meta.url));
const TEMP_ROOT = new URL('./temp-root.mjs', import.meta.url).href;
const RUN = '2c4d7e1a-5b8f-4a3e-9d2c-1f0e6b7a8c95';
const OWN = 'own-project';
const START = '2026-11-06T10:00:00.000Z';
const END = '2026-11-06T10:05:00.000Z';
const NOW = new Date('2026-11-06T10:10:00.000Z');
const ACTION = ': remove it in the Archon Web UI; agents: find the probe or scratch run that registered it and give it its own ARCHON_HOME';
const HOME = path.join(TEST_TMP, 'hb-home');
const STATE = path.join(TEST_TMP, 'stand-in-state');
const SHIM_FILE = path.join(TEST_TMP, 'stand-in.cjs');
const BIN = path.join(HOME, '.dev-harness/tools/archon/test', path.basename(process.execPath));
const TOOL = { version: 'test', bin: { [`${process.platform}-${process.arch}`]: path.basename(process.execPath) } };

// The stand-in Archon. `project list` answers project.json, exits 1 on project.fail or hangs on project.hang; `workflow get`
// answers detail.json; `workflow run` prints the log path of RUN and ends; other calls print an empty run list.
const SHIM = `if (/[\\\\/]tools[\\\\/]archon[\\\\/]/.test(process.execPath)) {
  const fs = require('fs'), path = require('path');
  const f = (n) => path.join(${JSON.stringify(STATE)}, n), has = (n) => fs.existsSync(f(n));
  const read = (n, d) => (has(n) ? fs.readFileSync(f(n), 'utf8') : d);
  if (path.basename(process.argv[1] ?? '') === 'project') {
    if (has('project.hang')) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 60000);
    if (has('project.fail')) { fs.writeSync(2, 'boom\\n'); process.exit(1); }
    fs.writeSync(1, read('project.json', '{"projects":[]}'));
    process.exit(0);
  }
  const sub = process.argv[2];
  if (sub === 'get') fs.writeSync(1, read('detail.json', '{}'));
  else if (sub === 'run') fs.writeSync(1, 'run log logs/${RUN}.jsonl\\n');
  else fs.writeSync(1, '{"runs":[]}');
  process.exit(0);
}
`;

// The doctor asks the person's `claude` and `codex` for their logins and plugins. Those answers vary by machine and are not
// asserted here, so a stand-in that exits at once is first on PATH: the doctor stays hermetic and quick.
const FAKE_BIN = path.join(TEST_TMP, 'fake-bin');
const EXE = process.platform === 'win32' ? '.exe' : '';

const saved = { HB_HOME: process.env.HB_HOME, NODE_OPTIONS: process.env.NODE_OPTIONS, PATH: process.env.PATH };

before(() => {
  writeFile(SHIM_FILE, SHIM);
  for (const bin of [BIN, path.join(FAKE_BIN, `claude${EXE}`), path.join(FAKE_BIN, `codex${EXE}`)]) {
    fs.mkdirSync(path.dirname(bin), { recursive: true });
    try { fs.linkSync(process.execPath, bin); } catch { fs.copyFileSync(process.execPath, bin); }
  }
  process.env.HB_HOME = HOME;
  process.env.NODE_OPTIONS = `--require="${SHIM_FILE.replaceAll('\\', '/')}"`;
  process.env.PATH = `${FAKE_BIN}${path.delimiter}${process.env.PATH ?? ''}`;
});

after(() => {
  for (const [key, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

let worlds = 0;
// A project with an active release whose one gate is `done`, and a run folder for its working path.
function world() {
  const root = path.join(TEST_TMP, `world-${++worlds}`);
  const p = path.join(root, 'project');
  writeJson(path.join(p, '.harness/active.json'), { release: 'test' });
  writeJson(path.join(p, '.harness/ledger.json'), { files: {}, preexisting: {}, reused: {} });
  writeJson(path.join(p, '.harness/releases/test/release.json'), {
    id: 'test', components: {}, plugins: [], skills: {}, gates: { 'harness-selftest': ['done'] }, tools: { archon: TOOL },
  });
  fs.mkdirSync(path.join(root, 'wt'), { recursive: true });
  return { root, p, wt: path.join(root, 'wt') };
}

// Replaces the stand-in's answers: one file per answer, as the shim reads them.
function answer(files) {
  fs.rmSync(STATE, { recursive: true, force: true });
  fs.mkdirSync(STATE, { recursive: true });
  for (const [name, value] of Object.entries(files)) {
    fs.writeFileSync(path.join(STATE, name), typeof value === 'string' ? value : JSON.stringify(value));
  }
}

// Archon's record of the run, as `workflow get` returns it: a completed run from START to END, in the project it names.
const detailOf = (w, change = {}) => ({
  id: RUN, workflow_name: 'harness-selftest', status: 'completed', codebase_id: OWN, started_at: START, completed_at: END,
  working_path: w.wt, transcript_path: path.join(w.root, 'logs', `${RUN}.jsonl`), user_message: 'probe',
  nodes: [{ nodeId: 'done', state: 'completed' }], ...change,
});

// One entry of `archon project list --json`, created at a UTC time of 2026-11-06 (Archon's created_at form).
const listed = (id, name, folder, time) => ({ id, name, default_cwd: folder, created_at: `2026-11-06 ${time}` });
const leakLine = (name, folder) => `run registered Archon project ${name} at ${folder}; probes must use their own ARCHON_HOME`;
const LISTING_FAILED = 'Archon project list unavailable: exited 1: boom; projects registered during the run not checked';

function captured(fn) {
  const lines = [];
  const log = console.log;
  console.log = (s) => lines.push(s);
  try { fn(); } finally { console.log = log; }
  return lines;
}

test('projectLeaks names a project registered inside the run window, and not one from before, after or the run itself', () => {
  const checkout = path.join(TEST_TMP, 'checkout');
  const folder = path.join(TEST_TMP, 'p1');
  const leaks = (projects, extra = {}) => projectLeaks(projects, { startedAt: START, completedAt: END, now: NOW, project: checkout, ...extra });
  assert.deepEqual(leaks([listed('p1', 'p1', folder, '10:02:00')]), [leakLine('p1', folder)]);
  assert.deepEqual(leaks([listed('a', 'a', folder, '09:59:59'), listed('b', 'b', folder, '10:05:01'), listed(OWN, 'mine', checkout, '10:02:00')]), []);
  // The folder hb runs in is the run's own, whatever its id; Windows compares folders case-insensitively.
  assert.deepEqual(leaks([listed('x', 'mine', checkout, '10:02:00')]), []);
  const upper = checkout.toUpperCase();
  assert.deepEqual(leaks([listed('x', 'mine', upper, '10:02:00')]), process.platform === 'win32' ? [] : [leakLine('mine', upper)]);
});

test('created_at is read at whole seconds, with both ends of the window included', () => {
  const leak = (createdAt, extra) => projectLeaks([listed('x', 'x', 'C:\\x', createdAt)], { project: 'C:\\y', ...extra }).length;
  // A start of 10:00:00.700 counts as 10:00:00.
  assert.equal(leak('10:00:00', { startedAt: '2026-11-06T10:00:00.700Z', completedAt: END }), 1);
  assert.equal(leak('09:59:59', { startedAt: '2026-11-06T10:00:00.700Z', completedAt: END }), 0);
  assert.equal(leak('10:05:00', { startedAt: START, completedAt: END }), 1);
  assert.equal(leak('10:05:01', { startedAt: START, completedAt: END }), 0);
  // Without completed_at the window ends at the check.
  assert.equal(leak('10:09:59', { startedAt: START, completedAt: null, now: NOW }), 1);
  assert.equal(leak('10:10:01', { startedAt: START, completedAt: null, now: NOW }), 0);
});

test('an unreadable run time or created_at is named, and an empty listing needs no times', () => {
  assert.deepEqual(projectLeaks([], { project: 'C:\\y' }), []);
  assert.deepEqual(projectLeaks([listed('x', 'x', 'C:\\x', '10:02:00')], { project: 'C:\\y', now: NOW }), [
    'run start or end time unreadable; projects registered during the run not checked',
  ]);
  assert.deepEqual(projectLeaks([{ ...listed('x', 'x', 'C:\\x', '10:02:00'), created_at: 'soon' }], { startedAt: START, completedAt: END, project: 'C:\\y' }), [
    'Archon project x has no readable created_at; projects registered during the run not checked',
  ]);
});

test('archonProjects returns the listing of the Archon home hb uses, and names each way the listing can fail', () => {
  const w = world();
  answer({ 'project.json': { projects: [listed('x', 'x', w.p, '10:02:00')] } });
  assert.deepEqual(archonProjects(w.p).map((x) => x.id), ['x']);
  answer({ 'project.fail': '' });
  assert.throws(() => archonProjects(w.p), { message: 'exited 1: boom' });
  answer({ 'project.json': 'not json' });
  assert.throws(() => archonProjects(w.p), { message: 'invalid JSON' });
  answer({ 'project.json': {} });
  assert.throws(() => archonProjects(w.p), { message: 'no projects array' });
  answer({ 'project.hang': '' });
  assert.throws(() => archonProjects(w.p, { timeout: 300 }), { message: 'no exit status (timed out, was killed or did not start)' });
});

test('a project registered while the run went blocks it, in verifyRun and in a later checkRun', async () => {
  const w = world();
  const folder = path.join(w.root, 'p1');
  answer({ 'detail.json': detailOf(w), 'project.json': { projects: [listed(OWN, 'mine', w.p, '09:00:00'), listed('p1', 'p1', folder, '10:02:00')] } });
  const r = verifyRun(w.p, RUN, 'harness-selftest', { now: NOW });
  assert.equal(r.verdict, 'blocked');
  assert.deepEqual(r.problems, [leakLine('p1', folder)]);
  const check = await checkRun(w.p, RUN, 'claude:test');
  assert.equal(check.verdict, 'blocked');
  assert.deepEqual(check.problems, [leakLine('p1', folder)]);
});

// Recheck after removal (review finding): a later check reads only Archon's current record, so once the leftover is removed
// in the Web UI it passes. runs.jsonl keeps the first verdict with the project named, as a record that nothing reads back.
test('a later check passes once the leftover is removed; runs.jsonl keeps the first blocked verdict with the project named', async () => {
  const w = world();
  const folder = path.join(w.root, 'p1');
  answer({ 'detail.json': detailOf(w), 'project.json': { projects: [listed('p1', 'p1', folder, '10:02:00')] } });
  assert.equal(verifyRun(w.p, RUN, 'harness-selftest', { now: NOW }).verdict, 'blocked');
  answer({ 'detail.json': detailOf(w), 'project.json': { projects: [] } });
  const later = await checkRun(w.p, RUN, 'claude:test');
  assert.equal(later.verdict, 'passed');
  assert.deepEqual(later.problems, []);
  const lines = fs.readFileSync(path.join(w.p, '.harness/runs.jsonl'), 'utf8').trim().split('\n').map((x) => JSON.parse(x)).filter((x) => x.run === RUN);
  assert.deepEqual(lines.map((x) => x.verdict), ['blocked', 'passed']);
  assert.deepEqual(lines[0].leaks, [leakLine('p1', folder)]);
  assert.equal(lines[1].leaks, undefined);
});

// A listing failure is not a leftover: a later check whose listing works and finds nothing passes, and a failed listing is
// never written to runs.jsonl as a leak.
test('a listing failure is not carried into a later check: the next check with a working listing passes', async () => {
  const w = world();
  answer({ 'detail.json': detailOf(w), 'project.fail': '' });
  assert.deepEqual(verifyRun(w.p, RUN, 'harness-selftest', { now: NOW }).problems, [LISTING_FAILED]);
  answer({ 'detail.json': detailOf(w), 'project.json': { projects: [] } });
  const next = await checkRun(w.p, RUN, 'claude:test');
  assert.equal(next.verdict, 'passed');
  assert.deepEqual(next.problems, []);
  const lines = fs.readFileSync(path.join(w.p, '.harness/runs.jsonl'), 'utf8').trim().split('\n').map((x) => JSON.parse(x)).filter((x) => x.run === RUN);
  assert.deepEqual(lines.map((x) => x.verdict), ['blocked', 'passed']);
  assert.equal(lines[0].leaks, undefined);
});

test('a run is blocked only by a project in its window: one from before or after, or its own project, leaves it passed', () => {
  const w = world();
  const folder = path.join(w.root, 'p1');
  answer({ 'detail.json': detailOf(w), 'project.json': { projects: [listed('p1', 'p1', folder, '10:02:00')] } });
  assert.equal(verifyRun(w.p, RUN, 'harness-selftest', { now: NOW }).verdict, 'blocked');
  // Each passing scenario has a world of its own: a leak recorded for a run is kept for it, so the scenarios cannot share one.
  const clean = world();
  answer({ 'detail.json': detailOf(clean), 'project.json': { projects: [
    listed('before', 'before', path.join(clean.root, 'b'), '09:59:59'),
    listed('after', 'after', path.join(clean.root, 'a'), '10:05:01'),
    listed(OWN, 'mine', clean.p, '10:02:00'),
  ] } });
  const passed = verifyRun(clean.p, RUN, 'harness-selftest', { now: NOW });
  assert.equal(passed.verdict, 'passed');
  assert.deepEqual(passed.problems, []);
});

test('the run\'s own project is the folder hb runs in, whatever id Archon gives it, and a run with no codebase_id is judged the same way', () => {
  const w = world();
  const ran = path.join(w.root, 'ran-here');
  // Conflicting ids: a project that carries the run's id at another folder is a leak; the folder hb runs in is not one, under any id.
  answer({ 'detail.json': detailOf(w), 'project.json': { projects: [listed(OWN, 'main', ran, '10:01:00'), listed('scratch', 'scratch', w.p, '10:02:00')] } });
  const conflicting = verifyRun(w.p, RUN, 'harness-selftest', { now: NOW });
  assert.equal(conflicting.verdict, 'blocked');
  assert.deepEqual(conflicting.problems, [leakLine('main', ran)]);
  // No codebase_id in Archon's record: the folder hb runs in still makes the project the run's own.
  const noIdWorld = world();
  answer({ 'detail.json': detailOf(noIdWorld, { codebase_id: undefined }), 'project.json': { projects: [listed('scratch', 'scratch', noIdWorld.p, '10:02:00')] } });
  const noId = verifyRun(noIdWorld.p, RUN, 'harness-selftest', { now: NOW });
  assert.equal(noId.verdict, 'passed');
  assert.deepEqual(noId.problems, []);
});

test('a listing that fails blocks the run and names the reason', () => {
  const w = world();
  answer({ 'detail.json': detailOf(w), 'project.fail': '' });
  const r = verifyRun(w.p, RUN, 'harness-selftest', { now: NOW });
  assert.equal(r.verdict, 'blocked');
  assert.deepEqual(r.problems, [LISTING_FAILED]);
});

test('a paused run is blocked by a leak or a failed listing, stays paused otherwise, and records nothing', async () => {
  const w = world();
  const folder = path.join(w.root, 'p1');
  const paused = detailOf(w, { status: 'paused', completed_at: null });
  answer({ 'detail.json': paused, 'project.json': { projects: [listed('p1', 'p1', folder, '10:02:00')] } });
  const leaked = verifyRun(w.p, RUN, 'harness-selftest', { now: NOW });
  assert.equal(leaked.verdict, 'blocked');
  assert.deepEqual(leaked.problems, [leakLine('p1', folder)]);
  const broken = world();
  answer({ 'detail.json': detailOf(broken, { status: 'paused', completed_at: null }), 'project.fail': '' });
  const failed = await checkRun(broken.p, RUN, 'claude:test');
  assert.equal(failed.verdict, 'blocked');
  assert.deepEqual(failed.problems, [LISTING_FAILED]);
  assert.equal(failed.recorded, null);
  const quiet = world();
  answer({ 'detail.json': detailOf(quiet, { status: 'paused', completed_at: null }), 'project.json': { projects: [listed('early', 'early', path.join(quiet.root, 'e'), '09:00:00')] } });
  const stays = verifyRun(quiet.p, RUN, 'harness-selftest', { now: NOW });
  assert.equal(stays.verdict, 'paused');
  assert.deepEqual(stays.problems, []);
});

test('hb run --check blocks a cancelled run that registered a project in its window', async () => {
  const w = world();
  const folder = path.join(w.root, 'p1');
  answer({ 'detail.json': detailOf(w, { status: 'cancelled' }), 'project.json': { projects: [listed('p1', 'p1', folder, '10:02:00')] } });
  const r = await checkRun(w.p, RUN, 'claude:test');
  assert.equal(r.verdict, 'blocked');
  assert.deepEqual(r.problems, [leakLine('p1', folder)]);
});

test('hb run blocks a run that registered a project while it went', async () => {
  const w = world();
  const folder = path.join(w.root, 'p1');
  answer({ 'detail.json': detailOf(w), 'project.json': { projects: [listed('p1', 'p1', folder, '10:02:00')] } });
  const r = await runWorkflow(w.p, 'harness-selftest', 'probe', { noWorktree: true, pollMs: 600000 });
  assert.equal(r.run, RUN);
  assert.equal(r.verdict, 'blocked');
  assert.deepEqual(r.problems, [leakLine('p1', folder)]);
});

test('temp-root sends ARCHON_HOME into this test folder, also over a value set before, and children inherit it', () => {
  const home = path.join(TEST_TMP, 'archon-home');
  assert.equal(process.env.ARCHON_HOME, home);
  const inherited = spawnSync(process.execPath, ['-e', 'process.stdout.write(process.env.ARCHON_HOME)'], { encoding: 'utf8', windowsHide: true });
  assert.equal(inherited.stdout, home);
  // A test file that starts with ARCHON_HOME set elsewhere: temp-root replaces it, and its folders go when its run ends.
  const probe = path.join(TEST_TMP, 'probe', 'home.test.mjs');
  const report = path.join(TEST_TMP, 'probe', 'report.json');
  writeFile(probe, `import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from '${TEMP_ROOT}';
test('writes into ARCHON_HOME', () => {
  fs.mkdirSync(process.env.ARCHON_HOME, { recursive: true });
  fs.writeFileSync(path.join(process.env.ARCHON_HOME, 'registry'), 'x');
  fs.writeFileSync(process.env.PROBE_REPORT, JSON.stringify({ tmp: TEST_TMP, home: process.env.ARCHON_HOME }));
});
`);
  const env = { ...process.env, ARCHON_HOME: path.join(TEST_TMP, 'elsewhere'), PROBE_REPORT: report };
  delete env.NODE_TEST_CONTEXT;
  const child = spawnSync(process.execPath, ['--test', probe], { encoding: 'utf8', env, windowsHide: true });
  assert.equal(child.status, 0, child.stdout + child.stderr);
  const seen = JSON.parse(fs.readFileSync(report, 'utf8'));
  assert.equal(seen.home, path.join(seen.tmp, 'archon-home'));
  assert.equal(fs.existsSync(seen.home), false);
  assert.equal(fs.existsSync(seen.tmp), false);
});

test('projectWarnings names a missing folder and a folder in a temporary root, and not the real project', () => {
  const tmp = path.join(TEST_TMP, 'tmp');
  const envRoot = path.join(TEST_TMP, 'env-test-tmp');
  const homeRoot = path.join(TEST_TMP, 'home', '.dev-harness', 'test-tmp');
  const missing = path.join(TEST_TMP, 'gone');
  const projects = [
    { name: 'real', default_cwd: path.join(TEST_TMP, 'real') },
    { name: 'gone', default_cwd: missing },
    { name: 'temp', default_cwd: path.join(tmp, 'scratch') },
    { name: 'env', default_cwd: path.join(envRoot, 'x') },
    { name: 'home', default_cwd: path.join(homeRoot, 'y') },
    { name: 'sibling', default_cwd: `${tmp}-other` },
    { name: 'upper', default_cwd: path.join(tmp, 'Upper').toUpperCase() },
  ];
  const warnings = projectWarnings(projects, { roots: [tmp, envRoot, homeRoot], exists: (p) => p !== missing });
  assert.deepEqual(warnings, [
    `Archon project gone at ${missing} has no folder${ACTION}`,
    `Archon project temp at ${path.join(tmp, 'scratch')} is in a temporary folder${ACTION}`,
    `Archon project env at ${path.join(envRoot, 'x')} is in a temporary folder${ACTION}`,
    `Archon project home at ${path.join(homeRoot, 'y')} is in a temporary folder${ACTION}`,
    ...(process.platform === 'win32' ? [`Archon project upper at ${path.join(tmp, 'Upper').toUpperCase()} is in a temporary folder${ACTION}`] : []),
  ]);
});

test('hb doctor lists the leftover projects in its text and in --json warnings, and leaves the real project alone', () => {
  const w = world();
  const osHome = path.join(TEST_TMP, 'os-home');
  const envRoot = path.join(TEST_TMP, 'env-test-tmp');
  const hbRoot = path.join(HOME, '.dev-harness', 'test-tmp', 'probe');
  const osRoot = path.join(osHome, '.dev-harness', 'test-tmp', 'probe');
  const envProbe = path.join(envRoot, 'probe');
  for (const dir of [hbRoot, osRoot, envProbe]) fs.mkdirSync(dir, { recursive: true });
  // Every root the CLI reads is a folder of this test, so the checkout's own location does not matter: os.tmpdir() is
  // pointed at tmpDir, and the real project is a folder of the test that no root holds.
  const tmpDir = path.join(TEST_TMP, 'os-tmp');
  const real = path.join(TEST_TMP, 'real-project');
  const missing = path.join(TEST_TMP, 'dh121-missing');
  for (const dir of [tmpDir, real]) fs.mkdirSync(dir, { recursive: true });
  answer({ 'project.json': { projects: [
    listed(OWN, 'dev-harness', real, '09:00:00'),
    listed('gone', 'gone', missing, '10:02:00'),
    listed('tmp', 'tmp', tmpDir, '10:02:00'),
    listed('env', 'env', envProbe, '10:02:00'),
    listed('os', 'os', osRoot, '10:02:00'),
    listed('hb', 'hb', hbRoot, '10:02:00'),
  ] } });
  const expected = [
    `Archon project gone at ${missing} has no folder${ACTION}`,
    `Archon project tmp at ${tmpDir} is in a temporary folder${ACTION}`,
    `Archon project env at ${envProbe} is in a temporary folder${ACTION}`,
    `Archon project os at ${osRoot} is in a temporary folder${ACTION}`,
    `Archon project hb at ${hbRoot} is in a temporary folder${ACTION}`,
  ];
  // The two homes are distinct, HB_TEST_TMP names a third root, and TMP, TEMP and TMPDIR make os.tmpdir() a fourth.
  const env = { ...process.env, USERPROFILE: osHome, HOME: osHome, HB_TEST_TMP: envRoot, TMP: tmpDir, TEMP: tmpDir, TMPDIR: tmpDir };
  // One CLI run, to keep the file within its time budget: the text output is printDoctor's, printed from the same report
  // that --json prints, so the text lines are checked against that report.
  const json = spawnSync(process.execPath, [CLI, 'doctor', '--project', w.p, '--json'], { encoding: 'utf8', env, windowsHide: true });
  const report = JSON.parse(json.stdout);
  assert.deepEqual(report.warnings.filter((x) => x.startsWith('Archon project')), expected);
  const lines = captured(() => printDoctor(report));
  for (const line of expected) assert.ok(lines.includes(`warn  ${line}`), lines.join('\n'));
});

test('hb doctor names a failed listing on its own line and otherwise reports as before', () => {
  const w = world();
  answer({ 'project.fail': '' });
  const report = doctor(w.p);
  assert.deepEqual(report.archonProjects, { unavailable: 'exited 1: boom' });
  assert.equal(report.warnings.some((x) => x.startsWith('Archon project')), false);
  assert.ok(captured(() => printDoctor(report)).includes('archon projects unavailable: exited 1: boom'));
  // The CLI exits as it always has: 1 when the report holds drift and 0 otherwise, so a failed listing adds a line and no failure.
  const cli = spawnSync(process.execPath, [CLI, 'doctor', '--project', w.p, '--json'], { encoding: 'utf8', windowsHide: true });
  const json = JSON.parse(cli.stdout);
  assert.deepEqual(json.archonProjects, { unavailable: 'exited 1: boom' });
  assert.equal(cli.status, json.drift.length ? 1 : 0);
});

test('the policy, the hb-testing skill, the workflow reference, the guide, the README and the testing notes say what this change does', () => {
  const text = (rel) => fs.readFileSync(path.join(REPO, rel), 'utf8');
  assert.match(text('components/policy/policy.md'), /sets `ARCHON_HOME` to a new folder of its own and never uses the person's Archon home/);
  const skill = text('components/delivery/skills/hb-testing/SKILL.md');
  assert.match(skill, /sets `ARCHON_HOME` to a new folder under the project's test temporary folder, never the person's Archon home/);
  assert.match(skill, /run `archon provider add` in that folder, and remove the folder at the end/);
  const workflows = text('docs/workflows.md');
  assert.match(workflows, /^### Archon projects left by runs$/m);
  assert.match(workflows, /^ {2}- `run registered Archon project <name> at <folder>; probes must use their own ARCHON_HOME`:/m);
  assert.match(workflows, /^ {2}- `Archon project list unavailable: <reason>; projects registered during the run not checked`:/m);
  assert.match(workflows, /^\| `run registered Archon project <name> at <folder>; probes must use their own ARCHON_HOME` \|/m);
  assert.match(workflows, /^\| `Archon project list unavailable: <reason>; projects registered during the run not checked`, where/m);
  assert.match(workflows, /A paused run is `blocked` instead when either Archon project problem below applies/);
  assert.match(workflows, /ends `cancelled` with no problems and records nothing, as before/);
  assert.match(text('docs/guide.md'), /^### Archon projects and probes$/m);
  assert.match(text('docs/guide.md'), /`archon projects unavailable: <reason>`/);
  assert.match(text('README.md'), /`hb doctor` also lists the Archon projects whose folder is missing or lies in a temporary folder/);
  assert.match(text('docs/testing.md'), /sets `ARCHON_HOME` to `archon-home` inside `TEST_TMP`/);
});
