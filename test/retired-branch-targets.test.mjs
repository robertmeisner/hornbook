// DH-1301: once legacyRetiredHead is recorded, a task naming the retired legacy branch is created, claimed, groomed and
// built on the project's integration branch, read at that time; its stored fields and receipts stay as they are. Without
// the retirement the legacy name is used as written, and a branch missing from origin keeps its refusal. Local bare-Git
// fixtures and the stand-in Archon of test/archon-stand-in.mjs; no network.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { git, makeReady, refine, run, setup, snapshot, task } from './backlog-helpers.mjs';
import { prepareRecovery } from '../src/run-resume.mjs';
import { prepareRun } from '../src/run-prepare.mjs';
import { preflightRun } from '../src/run-preflight.mjs';
import { builderIdentity } from '../src/build.mjs';
import { importHost } from '../src/host.mjs';
import { publishStandInState, resetStandInDirectory, standInSource } from './archon-stand-in.mjs';
import { releaseContent, writeLock, writeWorkflows } from './release-fixture.mjs';
import { placeStandIn } from './stand-in-binary.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const LEGACY = 'hb/task/DH-2';
const OWNER = 'human:robert';
const COORD = 'claude:coord';
const BUILDER = 'codex:w1';
const RELEASE = 'hornbook-1.2.0';
const RELEASE_FILE = 'release-file.txt';
const NOTE = /^note: /m;
const root = fs.mkdtempSync(path.join(TEST_TMP, 'retired-targets-'));
const slash = (p) => p.replaceAll('\\', '/');
const originHead = (project, branch) => git(project, 'ls-remote', '--heads', 'origin', `refs/heads/${branch}`).split(/\s/)[0];
const notes = (stderr) => stderr.split('\n').filter((l) => l.startsWith('note: '));
const show = (project, id) => task(project, ['show', id, '--json']);

// The stand-in Archon answers the run queries; its shim is shared by every case, as test/lfs-runs.test.mjs uses it.
const home = path.join(root, 'home');
const STATE = path.join(root, 'state');
const UUID = 'abcdef01-2345-4789-abcd-ef0123456789';
const plat = `${process.platform}-${process.arch}`;
const bin = path.join(home, '.dev-harness/tools/archon/test', path.basename(process.execPath));
fs.mkdirSync(path.dirname(bin), { recursive: true });
placeStandIn(bin);
const builder = builderIdentity();
importHost(ROOT, builder, { HB_HOME: home });
const shim = path.join(root, 'shim.cjs');
fs.writeFileSync(shim, standInSource({ STATE, PIPE: path.join(root, 'ipc'), UUID, HELLO_GRANDCHILD: '', HELPER: pathToFileURL(path.join(import.meta.dirname, 'started-pid.mjs')).href }));
const tools = { archon: { version: 'test', bin: { [plat]: path.basename(process.execPath) } } };
function withArchon(fn) {
  const before = { ...process.env };
  const error = console.error;
  const errs = [];
  Object.assign(process.env, { HB_HOME: home, NODE_OPTIONS: `--require="${slash(shim)}"` });
  console.error = (...args) => errs.push(args.join(' '));
  try { return { value: fn(), errs }; } finally {
    console.error = error;
    for (const k of Object.keys(process.env)) if (!(k in before)) delete process.env[k];
    Object.assign(process.env, before);
  }
}

// The active release: the stand-in Archon, a hornbook-task workflow, and one tracked file the run's tree must hold.
function activate(project) {
  const dir = path.join(project, '.harness/releases', RELEASE);
  fs.mkdirSync(dir, { recursive: true });
  const facts = writeWorkflows(dir, { 'hornbook-task': ['provenance', 'verify', 'final-gate'] });
  const lockFingerprint = writeLock(dir, tools);
  const content = releaseContent(dir);
  fs.writeFileSync(path.join(dir, 'release.json'), JSON.stringify({ id: RELEASE, skills: {}, content, lockFingerprint, gates: facts.gates, sessions: facts.sessions, tools, archon: { provider: 'claude' } }));
  fs.writeFileSync(path.join(project, '.harness/active.json'), JSON.stringify({ release: RELEASE, content, lockFingerprint, builder }));
  fs.writeFileSync(path.join(project, '.harness/ledger.json'), JSON.stringify({ release: RELEASE, files: { [RELEASE_FILE]: 'x' }, preexisting: {}, reused: {} }));
  return lockFingerprint;
}

// Origin's legacy branch sits on the first commit while main moves on with the release file; DH-1 names the legacy branch
// as its integration, DH-3 and DH-4 as baseline and integration. DH-1 and DH-4 are READY; DH-4 is claimed by BUILDER.
const retired = () => snapshot('retired branch targets', () => {
  const p = setup(4);
  const { project } = p;
  git(project, 'push', '-q', 'origin', `HEAD:refs/heads/${LEGACY}`);
  task(project, ['set', 'legacyIntegration', LEGACY], { as: OWNER });
  activate(project);
  task(project, ['set', 'maxRunChars', '50000'], { as: OWNER }); // a ledger write on the release the retirement needs
  const frozen = originHead(project, LEGACY);
  task(project, ['set', 'legacyRetiredHead', frozen, '--min-release', RELEASE], { as: OWNER });
  fs.writeFileSync(path.join(project, RELEASE_FILE), 'release\n');
  git(project, 'add', '-f', RELEASE_FILE, '.harness/active.json');
  git(project, 'commit', '-qm', 'main moves on with a release file');
  git(project, 'push', '-q', 'origin', 'HEAD:refs/heads/main');
  refine(project, 'DH-1', COORD, { integration: LEGACY });
  for (const id of ['DH-3', 'DH-4']) refine(project, id, COORD, { baseline: LEGACY, integration: LEGACY });
  makeReady(project, 'DH-1');
  makeReady(project, 'DH-4');
  task(project, ['claim', 'DH-4'], { as: BUILDER });
  return { ...p, frozen };
});

test('creation: new, lesson and improvement with --source-task take main for a source naming the retired branch', () => {
  const { project } = retired();
  const claim = show(project, 'DH-4').derived.claim;
  const plain = task(project, ['new', 'Copied task', '--source-task', 'DH-3'], { as: COORD });
  assert.ok(plain.includes(`DH-5 grooming baseline: main (project default replaces retired ${LEGACY} from DH-3)`), plain);
  assert.ok(plain.includes(`DH-5 integration branch: main (project default replaces retired ${LEGACY} from DH-3)`), plain);
  task(project, ['lesson', 'a lesson copied from DH-3', '--source-task', 'DH-3'], { as: COORD });
  const body = path.join(path.dirname(project), 'improvement-body.txt');
  fs.writeFileSync(body, 'an improvement copied from DH-3\n');
  task(project, ['improvement', '--title', 'Copied improvement', '--body', body, '--cause', 'retired copy', '--source-task', 'DH-3'], { as: COORD });
  for (const id of ['DH-5', 'DH-6', 'DH-7']) {
    const { meta } = show(project, id);
    assert.deepEqual([meta.baseline, meta.integration], ['main', 'main'], id);
  }
  assert.deepEqual([show(project, 'DH-3').meta.baseline, show(project, 'DH-3').meta.integration], [LEGACY, LEGACY], 'the source keeps its stored fields');
  const mixed = task(project, ['new', 'One retired field', '--source-task', 'DH-1', '--json'], { as: COORD });
  assert.deepEqual(mixed.targets, [{
    id: mixed.id, defaultBranch: 'main', sourceTask: 'DH-1',
    baseline: { value: 'main', origin: 'source' }, integration: { value: 'main', origin: 'retired', retiredValue: LEGACY },
  }]);
  assert.deepEqual(show(project, 'DH-4').derived.claim, claim);
});

test('claim: a READY task naming the retired branch records origin/main\'s tip with one note', () => {
  const { project, frozen } = retired();
  const res = run(project, ['claim', 'DH-1'], { as: BUILDER });
  assert.equal(res.status, 0, res.stderr);
  const main = originHead(project, 'main');
  assert.notEqual(main, frozen, 'the legacy tip is older than main');
  assert.equal(task(project, ['status', 'DH-1', '--json']).claim.baseline, main);
  assert.deepEqual(notes(res.stderr), [`note: DH-1 names the retired branch ${LEGACY} as integration; using main`]);
  const shown = show(project, 'DH-1');
  assert.equal(shown.meta.integration, LEGACY, 'the stored field stays');
  assert.equal(shown.liveIntegration, 'main');
  assert.equal('liveBaseline' in shown, false, 'a baseline that names main is not repeated');
  // Reading the task prints nothing.
  assert.doesNotMatch(run(project, ['show', 'DH-1', '--json']).stderr, NOTE);
});

test('groom: a task naming the retired branch is cut from origin/main and its gate baseline resolves there', () => {
  const { project } = retired();
  const { value: pre, errs } = withArchon(() => preflightRun(project, 'hornbook-groom', '', { task: 'DH-3', actor: COORD }));
  assert.equal(pre.base, 'main');
  assert.deepEqual(pre.warnings.filter((w) => NOTE.test(w)), [`note: DH-3 names the retired branch ${LEGACY} as baseline and integration; using main`]);
  assert.equal(errs.filter((e) => NOTE.test(e)).length, 0, 'the preflight returns the note for the launch to print once');

  // The groom's baseline gate reads the task as the groom loads it, and resolves the integration branch's tip.
  const art = path.join(root, `groom-${path.basename(path.dirname(project))}`, 'runs', 'g1');
  fs.mkdirSync(art, { recursive: true });
  const shown = run(project, ['show', 'DH-3', '--json']);
  assert.doesNotMatch(shown.stderr, NOTE);
  fs.writeFileSync(path.join(art, 'task.json'), shown.stdout);
  fs.writeFileSync(path.join(art, 'provenance.json'), JSON.stringify({ release: RELEASE }));
  fs.writeFileSync(path.join(art, 'run-input.json'), '[]');
  const shared = path.join(project, '.archon/workflows/hornbook/.shared');
  fs.mkdirSync(shared, { recursive: true });
  fs.writeFileSync(path.join(shared, 'checks.json'), '{}');
  fs.writeFileSync(path.join(shared, 'check-limit.json'), JSON.stringify({ seconds: 30 }));
  git(project, 'fetch', '-q', 'origin');
  const gate = spawnSync(process.execPath, [path.join(ROOT, 'components/workflows/.shared/gate.mjs'), 'groom-baseline', art], {
    cwd: project, encoding: 'utf8', windowsHide: true, env: { ...process.env, HB_HEAVY_CHECKS: '0', WORKFLOW_ID: 'g1', HB_TEST_GROOM_RETENTION_MS: '0' },
  });
  assert.equal(gate.status, 0, gate.stderr);
  const results = JSON.parse(fs.readFileSync(path.join(art, 'groom-baseline/results.json'), 'utf8'));
  assert.equal(results.contract.baseline, git(project, 'rev-parse', 'refs/remotes/origin/main'));
});

test('run: a build launch and a continued run of a task naming the retired branch use main', () => {
  const { project } = retired();
  const claimed = task(project, ['status', 'DH-4', '--json']).claim;
  // The build launch: its integration branch, review range and run environment name main, with one note.
  resetStandInDirectory(fs, STATE);
  publishStandInState(fs, STATE, { runs: [] });
  const { value: prep, errs } = withArchon(() => prepareRun(project, 'hornbook-task', '', { task: 'DH-4', actor: BUILDER, noWorktree: true }));
  assert.equal(prep.integration, 'main');
  assert.equal(prep.env.HB_INTEGRATION_BRANCH, 'main');
  assert.match(prep.message, /^Review range: origin\/main\.\.\.HEAD$/m);
  assert.deepEqual(errs.filter((e) => NOTE.test(e)), [`note: DH-4 names the retired branch ${LEGACY} as baseline and integration; using main`]);

  // A stopped run of DH-4 on a real worktree, recorded as launched on the active release; its continuation names main.
  const shown = show(project, 'DH-4');
  const runId = '00000000-0000-4000-8000-000000000001';
  const branch = 'hb/hornbook-task-retired-1';
  const wt = path.join(path.dirname(project), 'run-wt');
  git(project, 'fetch', '-q', 'origin');
  git(project, 'worktree', 'add', '-q', '-b', branch, wt, 'origin/hb/task/DH-4');
  const baseline = git(wt, 'rev-parse', 'HEAD');
  const text = `Backlog task DH-4 (version ${shown.version.slice(0, 12)}): Task 4\nHost launch branch: ${branch}`;
  const proof = { task: 'DH-4', branch, taskBranch: 'hb/task/DH-4', actor: BUILDER, version: shown.version,
    claimBaseline: claimed.baseline, claimReceipt: claimed.receipt, baseline, release: RELEASE, messageHash: createHash('sha256').update(text).digest('hex') };
  fs.appendFileSync(path.join(project, '.harness/runs.jsonl'), `${JSON.stringify({ run: runId, workflow: 'hornbook-task', deliveryLaunch: proof })}\n`);
  const art = path.join(path.dirname(project), 'arch/artifacts/runs', runId);
  fs.mkdirSync(art, { recursive: true });
  const lockFingerprint = JSON.parse(fs.readFileSync(path.join(project, '.harness/active.json'), 'utf8')).lockFingerprint;
  fs.writeFileSync(path.join(art, 'provenance.json'), JSON.stringify({ run: runId, workflow: 'hornbook-task', task: text, branch, baseline, claimBaseline: claimed.baseline,
    release: RELEASE, builder: { fingerprint: builder.fingerprint }, lockFingerprint, criteriaSnapshot: { id: 'DH-4', version: shown.version.slice(0, 12) } }));
  resetStandInDirectory(fs, STATE);
  publishStandInState(fs, STATE, { runs: [{ id: runId, workflow_name: 'hornbook-task', status: 'failed', user_message: text, working_path: wt,
    checkout_baseline: { commit: baseline }, transcript_path: path.join(path.dirname(project), 'arch/logs', `${runId}.jsonl`), started_at: '2026-11-10T00:00:00.000Z',
    completed_at: '2026-11-10T01:00:00.000Z', nodes: [{ nodeId: 'implement', state: 'failed' }] }] });
  const { value: recovery } = withArchon(() => prepareRecovery(project, { mode: 'resume', runId, actor: BUILDER }));
  assert.equal(recovery.envForRun.HB_INTEGRATION_BRANCH, 'main');
});

// Without the retirement: the legacy branch is claimed as named, and a branch origin lacks is refused as before.
test('unchanged: without a recorded retirement the legacy name keeps its own tip and a branch missing from origin is refused', () => {
  const { project } = snapshot('legacy not retired', () => {
    const p = setup(3);
    git(p.project, 'push', '-q', 'origin', `HEAD:refs/heads/${LEGACY}`);
    task(p.project, ['set', 'legacyIntegration', LEGACY], { as: OWNER });
    fs.writeFileSync(path.join(p.project, RELEASE_FILE), 'release\n');
    git(p.project, 'add', RELEASE_FILE);
    git(p.project, 'commit', '-qm', 'main moves on');
    git(p.project, 'push', '-q', 'origin', 'HEAD:refs/heads/main');
    refine(p.project, 'DH-1', COORD, { integration: LEGACY });
    refine(p.project, 'DH-3', COORD, { integration: 'gone/branch' });
    makeReady(p.project, 'DH-1');
    makeReady(p.project, 'DH-3');
    return p;
  });
  const legacyTip = originHead(project, LEGACY);
  assert.notEqual(legacyTip, originHead(project, 'main'));
  const claimed = run(project, ['claim', 'DH-1'], { as: BUILDER });
  assert.equal(claimed.status, 0, claimed.stderr);
  assert.equal(task(project, ['status', 'DH-1', '--json']).claim.baseline, legacyTip);
  assert.deepEqual(notes(claimed.stderr), []);
  assert.equal('liveIntegration' in show(project, 'DH-1'), false);
  const missing = run(project, ['claim', 'DH-3'], { as: BUILDER });
  assert.notEqual(missing.status, 0);
  assert.match(missing.stderr, /gone\/branch/);
  assert.deepEqual(notes(missing.stderr), []);
});
