// DH-121 / DH-377: Archon projects that probe and scratch runs leave behind. verifyRun never reads the shared project
// list, so another job's registration cannot block a run or be attributed to it; hb doctor names leftovers by folder.
// temp-root keeps ARCHON_HOME in the test folder. The stand-in Archon is a linked node binary whose --require shim
// answers from STATE.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test, { after, before } from 'node:test';
import { fileURLToPath } from 'node:url';
import { TEST_TMP } from './temp-root.mjs';
import { archonProjects } from '../src/archon.mjs';
import { runWorkflow } from '../src/run-start.mjs';
import { verifyRun } from '../src/run-verify.mjs';
import { doctor, printDoctor, projectWarnings } from '../src/doctor.mjs';
import { writeFile, writeJson } from '../src/util.mjs';
import { guideText } from './guide-text.mjs';
import { placeStandIn } from './stand-in-binary.mjs';
import { sealRelease } from './release-fixture.mjs';

const REPO = fileURLToPath(new URL('..', import.meta.url));
const CLI = fileURLToPath(new URL('../bin/hb.mjs', import.meta.url));
const TEMP_ROOT = new URL('./temp-root.mjs', import.meta.url).href;
const RUN = '2c4d7e1a-5b8f-4a3e-9d2c-1f0e6b7a8c95';
const OWN = 'own-project';
const START = '2026-11-06T10:00:00.000Z';
const END = '2026-11-06T10:05:00.000Z';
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
    placeStandIn(bin);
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
    id: 'test', components: {}, plugins: [], skills: {}, gates: { 'hornbook-selftest': ['done'] }, tools: { archon: TOOL },
  });
  sealRelease(path.join(p, '.harness/releases/test'));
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
  id: RUN, workflow_name: 'hornbook-selftest', status: 'completed', codebase_id: OWN, started_at: START, completed_at: END,
  working_path: w.wt, transcript_path: path.join(w.root, 'logs', `${RUN}.jsonl`), user_message: 'probe',
  nodes: [{ nodeId: 'done', state: 'completed' }], ...change,
});

// One entry of `archon project list --json`, created at a UTC time of 2026-11-06 (Archon's created_at form).
const listed = (id, name, folder, time) => ({ id, name, default_cwd: folder, created_at: `2026-11-06 ${time}` });

function captured(fn) {
  const lines = [];
  const log = console.log;
  console.log = (s) => lines.push(s);
  try { fn(); } finally { console.log = log; }
  return lines;
}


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

// DH-377: another job registering a project in the shared Archon home while this run went is not evidence that this run
// registered it. The run passes, the project stays listed untouched, and neither its name nor its folder enters the record.
test('a project registered by another job during a run neither blocks it nor enters its record', async () => {
  const w = world();
  const other = path.join(w.root, 'other-job');
  const artifacts = path.join(w.root, 'artifacts', 'runs', RUN);
  fs.mkdirSync(artifacts, { recursive: true });
  answer({ 'detail.json': detailOf(w), 'project.json': { projects: [
    listed(OWN, 'mine', w.p, '09:00:00'),
    listed('other', 'other-job', other, '10:02:00'),
  ] } });
  const r = await runWorkflow(w.p, 'hornbook-selftest', 'probe', { noWorktree: true, pollMs: 600000 });
  assert.equal(r.run, RUN);
  assert.equal(r.verdict, 'passed');
  assert.deepEqual(r.problems, []);
  for (const file of [path.join(artifacts, 'run-record.json'), path.join(w.p, '.harness/runs.jsonl')]) {
    const text = fs.readFileSync(file, 'utf8');
    assert.equal(text.includes('other-job'), false, text);
    assert.equal(text.includes(other), false, text);
  }
  // The other job's project is never removed or changed, and stays visible to the listing hb doctor reads.
  assert.deepEqual(archonProjects(w.p).map((p) => p.name), ['mine', 'other-job']);
});

test('an unreadable shared project listing no longer blocks a run, and a paused run stays paused', () => {
  const w = world();
  answer({ 'detail.json': detailOf(w), 'project.fail': '' });
  const passed = verifyRun(w.p, RUN, 'hornbook-selftest');
  assert.equal(passed.verdict, 'passed');
  assert.deepEqual(passed.problems, []);
  const paused = world();
  answer({ 'detail.json': detailOf(paused, { status: 'paused', completed_at: null }), 'project.fail': '' });
  const stays = verifyRun(paused.p, RUN, 'hornbook-selftest');
  assert.equal(stays.verdict, 'paused');
  assert.deepEqual(stays.problems, []);
});

// Run verification itself still decides: a completed gate passes, and one that did not complete blocks the run.
test('a valid run passes and a gate that did not complete still blocks it', () => {
  const w = world();
  answer({ 'detail.json': detailOf(w), 'project.json': { projects: [] } });
  assert.equal(verifyRun(w.p, RUN, 'hornbook-selftest').verdict, 'passed');
  const failed = world();
  answer({ 'detail.json': detailOf(failed, { nodes: [{ nodeId: 'done', state: 'failed' }] }), 'project.json': { projects: [] } });
  const blocked = verifyRun(failed.p, RUN, 'hornbook-selftest');
  assert.equal(blocked.verdict, 'blocked');
  assert.deepEqual(blocked.problems, ['gate done is failed']);
});

test('temp-root sends ARCHON_HOME into this test folder, also over a value set before, and children inherit it', { skip: process.versions.bun && "under Bun: this case starts Node's test runner (node --test), which Bun's runner does not replace" }, () => {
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
  const hbHome = path.join(TEST_TMP, 'selected-hb-home');
  const hbRoot = path.join(hbHome, '.dev-harness', 'test-tmp', 'probe');
  const osRoot = path.join(osHome, '.dev-harness', 'test-tmp', 'probe');
  const hbSelected = path.join(hbHome, '.hornbook', 'test-tmp', 'probe');
  const osSelected = path.join(osHome, '.hornbook', 'test-tmp', 'probe');
  const envProbe = path.join(envRoot, 'probe');
  for (const dir of [hbRoot, osRoot, hbSelected, osSelected, envProbe]) fs.mkdirSync(dir, { recursive: true });
  const selectedBin = path.join(hbHome, '.hornbook/tools/archon/test', path.basename(process.execPath));
  fs.mkdirSync(path.dirname(selectedBin), { recursive: true });
  placeStandIn(selectedBin);
  // DH-1238: the file's four stand-ins are one Node inode wherever the filesystem links (BIN is the probe).
  const nodeStat = fs.statSync(process.execPath);
  if (fs.statSync(BIN).ino === nodeStat.ino) {
    for (const bin of [BIN, selectedBin, path.join(FAKE_BIN, `claude${EXE}`), path.join(FAKE_BIN, `codex${EXE}`)]) {
      assert.deepEqual([fs.statSync(bin).dev, fs.statSync(bin).ino], [nodeStat.dev, nodeStat.ino], `${bin} links the Node executable`);
    }
  }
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
    listed('hb-selected', 'hb-selected', hbSelected, '10:02:00'),
    listed('os-selected', 'os-selected', osSelected, '10:02:00'),
  ] } });
  const expected = [
    `Archon project gone at ${missing} has no folder${ACTION}`,
    `Archon project tmp at ${tmpDir} is in a temporary folder${ACTION}`,
    `Archon project env at ${envProbe} is in a temporary folder${ACTION}`,
    `Archon project os at ${osRoot} is in a temporary folder${ACTION}`,
    `Archon project hb at ${hbRoot} is in a temporary folder${ACTION}`,
    `Archon project hb-selected at ${hbSelected} is in a temporary folder${ACTION}`,
    `Archon project os-selected at ${osSelected} is in a temporary folder${ACTION}`,
  ];
  // The two homes are distinct, HB_TEST_TMP names a third root, and TMP, TEMP and TMPDIR make os.tmpdir() a fourth.
  const env = { ...process.env, HB_HOME: hbHome, USERPROFILE: osHome, HOME: osHome, HB_TEST_TMP: envRoot, TMP: tmpDir, TEMP: tmpDir, TMPDIR: tmpDir };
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
  const policy = text('components/policy/policy.md');
  assert.match(policy, /sets `ARCHON_HOME` to a new folder of its own and never uses the person's Archon home/);
  assert.match(policy, /A run's verdict never reads that shared list/);
  const skill = text('components/delivery/skills/hb-testing/SKILL.md');
  assert.match(skill, /sets `ARCHON_HOME` to a new folder under the project's test temporary folder, never the person's Archon home/);
  assert.match(skill, /run `archon provider add` in that folder, and remove the folder at the end/);
  const workflows = text('docs/workflows.md');
  assert.match(workflows, /^### Archon projects left by runs$/m);
  assert.match(workflows, /hb does not read that shared list when it decides a run's verdict/);
  assert.match(workflows, /another job registering a project while a run goes never blocks the run and is not named in its record/);
  assert.match(workflows, /That warning is scoped to the folder it can actually see, and it never changes a run's verdict/);
  assert.match(workflows, /foreground signal such as Ctrl\+C requests cancellation and reports Archon's actual status/);
  assert.match(workflows, /says `cancelled` only when Archon reports that status; an already failed run remains failed/);
  assert.match(workflows, /Process cleanup is reported as unconfirmed/);
  assert.doesNotMatch(workflows, /run registered Archon project/);
  assert.doesNotMatch(workflows, /projects registered during the run not checked/);
  assert.doesNotMatch(workflows, /Remove `<name>` in the Archon Web UI/);
  const guide = guideText();
  assert.match(guide, /^### Archon projects and probes$/m);
  assert.match(guide, /do not read the shared project list when they decide a run's verdict/);
  assert.match(guide, /it is not a recovery step for a run/);
  assert.match(guide, /`archon projects unavailable: <reason>`/);
  assert.match(text('docs/readme-reference.md'), /`hb run` never treats another job's project registration as this run's/);
  assert.match(text('docs/readme-reference.md'), /`hb doctor` also lists the Archon projects whose folder is missing or lies in a temporary folder/);
  assert.match(text('docs/testing.md'), /sets `ARCHON_HOME` to `archon-home` inside `TEST_TMP`/);
});
