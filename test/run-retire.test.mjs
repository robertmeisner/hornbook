// DH-1532: hb run --retire settles two stale runs the brief could not clear: a paused run whose task is DONE or CLOSED
// (retired without the Archon read, since its supervisor may be gone), and a settled run whose provenance.json names a
// release hb run --check cannot verify. The brief marks the first kind stale and drops it once retired.
// retireSettledRun and brief() are called in-process; the task script is a fixture script, and the Archon of the release
// case is the stand-in under tools/archon/.
import { after, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { TEST_TMP } from './temp-root.mjs';
import { publishStandInState, standInSource } from './archon-stand-in.mjs';
import { retireSettledRun } from '../src/run-cancel.mjs';
import { brief, briefText, toRecordOf } from '../src/brief.mjs';
import { projectRuns } from '../src/pump.mjs';
import { builderIdentity } from '../src/build.mjs';
import { installWorkflows, ledgerFiles, releaseContent, writeLock, writeWorkflows } from './release-fixture.mjs';
import { placeStandIn } from './stand-in-binary.mjs';
import { makeProject, snapshot } from './backlog-helpers.mjs';

const NOW = '2000-01-01T00:00:00.000Z';
const BY = 'claude:retire';
const lines = (project) => {
  const file = path.join(project, '.harness/runs.jsonl');
  return fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : [];
};

// A project whose task script answers list (CLOSED only with --all, as the real one), show <id> --json and the brief
// from the stages in stages.json, which a test changes between calls.
function taskProject(stages) {
  const { project } = snapshot('run-retire project', makeProject);
  fs.mkdirSync(path.join(project, '.harness/bin'), { recursive: true });
  fs.writeFileSync(path.join(project, '.harness/stages.json'), JSON.stringify(stages));
  fs.writeFileSync(path.join(project, '.harness/bin/task.mjs'), `
    import fs from 'node:fs';
    import path from 'node:path';
    const stages = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, '../stages.json'), 'utf8'));
    const [cmd, id] = process.argv.slice(2);
    if (cmd === 'show') { if (!stages[id]) { console.error('no task ' + id); process.exit(1); } console.log(JSON.stringify({ id, derived: { stage: stages[id] } })); }
    else if (cmd === 'list') console.log(JSON.stringify({ tasks: Object.entries(stages).filter(([, s]) => s !== 'CLOSED' || process.argv.includes('--all')).map(([id, stage]) => ({ id, stage })) }));
    else console.log(JSON.stringify({ text: 'backlog', runs: [], next: [], claims: [], delegations: [] }));
  `.replace(/^ {4}/gm, ''));
  return project;
}

const waitMeta = { wait: { kind: 'attention', nodeId: 'implement-decision-wait', form: 'message', pauseId: 'occ', waitingSince: NOW } };
const pausedRow = (id, task) => ({ id, workflow_name: 'hornbook-task', user_message: `Backlog task ${task} - do it`, status: 'paused', started_at: NOW, metadata: waitMeta });
// The brief's Archon client: the run list, and a detail read that fails as an unreachable supervisor's does.
const archon = (rows) => ({ runs: () => ({ runs: rows }), get: () => { throw new Error('connect ECONNREFUSED'); } });

describe('a paused run of a finished task', () => {
  const RUN = 'aaaaaaaa-1111-4111-8111-111111111111';

  test('is retired with one journal line without the Archon read, and refused while its task is open', () => {
    const project = taskProject({ 'DH-1': 'IMPLEMENTING' });
    const runs = [pausedRow(RUN, 'DH-1')];
    // The project has no active release, so any Archon detail read for the run fails.
    assert.throws(() => retireSettledRun(project, { runId: RUN, actor: BY, reason: 'its task is finished', runs }), /not settled/);
    assert.deepEqual(lines(project), [], 'nothing is written');
    fs.writeFileSync(path.join(project, '.harness/stages.json'), JSON.stringify({ 'DH-1': 'DONE' }));
    const line = retireSettledRun(project, { runId: RUN, actor: BY, reason: 'its task is finished', runs });
    assert.equal(line.retired, true);
    const [written, ...rest] = lines(project);
    assert.equal(rest.length, 0, 'exactly one line');
    assert.deepEqual([written.run, written.retired, written.reason, written.by, written.workflow], [RUN, true, 'its task is finished', BY, 'hornbook-task']);
    assert.ok(!('verdict' in written), 'no verdict is invented');
    assert.throws(() => retireSettledRun(project, { runId: RUN, actor: BY, reason: 'again', runs }), /already retired/);
    assert.equal(lines(project).length, 1);
  });

  // hb run --retire passes listRuns rows (projectRuns): the task is `task`, with no user_message (issue #189).
  test('retires a paused run of a finished task from a listRuns row', () => {
    const project = taskProject({ 'DH-4': 'DONE' });
    const runs = projectRuns([pausedRow(RUN, 'DH-4')], project);
    const line = retireSettledRun(project, { runId: RUN, actor: BY, reason: 'its task is done', runs });
    assert.equal(line.retired, true);
    assert.deepEqual(lines(project), [line], 'runs.jsonl holds exactly that one line');
  });

  test('refuses a paused run of an open task from a listRuns row, naming its task', () => {
    const project = taskProject({ 'DH-5': 'IMPLEMENTING' });
    const runs = projectRuns([pausedRow(RUN, 'DH-5')], project);
    assert.throws(() => retireSettledRun(project, { runId: RUN, actor: BY, reason: 'its task is done', runs }), /its task DH-5 is IMPLEMENTING/);
    assert.deepEqual(lines(project), [], 'nothing is written');
  });

  test('reads as stale in the brief naming hb run --retire, while an open task keeps its decision, and leaves once retired', () => {
    const project = taskProject({ 'DH-2': 'CLOSED', 'DH-3': 'IMPLEMENTING' });
    const OPEN = 'bbbbbbbb-2222-4222-8222-222222222222';
    const rows = [pausedRow(RUN, 'DH-2'), pausedRow(OPEN, 'DH-3')];
    const before = brief(project, { fetch: false, now: NOW, archon: archon(rows) });
    const [stale, open] = before.runs.active;
    assert.equal(stale.stale, true);
    assert.ok(!stale.decision, 'no decision is owed');
    assert.equal(stale.next, `hb run --retire ${RUN} --as <you> --reason "<why>"`);
    assert.equal(open.decision, true);
    const text = briefText(before, NOW);
    const staleLine = text.split('\n').find((l) => l.startsWith(`  ${RUN.slice(0, 8)} `));
    assert.match(staleLine, new RegExp(`hb run --retire ${RUN} --as <you>`));
    assert.ok(!staleLine.includes('decision:'), staleLine);
    assert.match(text, new RegExp(`\\n {2}${OPEN.slice(0, 8)} hornbook-task DH-3 paused decision: `));

    retireSettledRun(project, { runId: RUN, actor: BY, reason: 'its task is closed', runs: rows });
    const after = brief(project, { fetch: false, now: NOW, archon: archon(rows) });
    assert.deepEqual(after.runs.active.map((r) => r.id), [OPEN.slice(0, 8)], 'the retired run leaves runs in progress');
  });
});

// The release case: a project with the installed release `test` committed as its baseline ledger, and the stand-in
// Archon answering the run's detail with that baseline, as test/run-wait.test.mjs sets it up.
describe('a settled run whose provenance names a release hb cannot verify', () => {
  const root = fs.mkdtempSync(path.join(TEST_TMP, 'run-retire-'));
  const home = path.join(root, 'home');
  const p = path.join(root, 'project');
  const STATE = path.join(root, 'state');
  const RUN = 'cccccccc-3333-4333-8333-333333333333';
  const plat = `${process.platform}-${process.arch}`;
  placeStandIn(path.join(home, '.dev-harness/tools/archon/0.14.0', path.basename(process.execPath)));
  const rel = path.join(p, '.harness/releases/test');
  fs.mkdirSync(rel, { recursive: true });
  fs.mkdirSync(STATE, { recursive: true });
  spawnSync('git', ['init', '-q', '-b', 'main', p], { windowsHide: true });
  const gates = { 'hornbook-selftest': ['x'] };
  writeWorkflows(rel, gates);
  installWorkflows(p, rel);
  const tools = { archon: { version: '0.14.0', bin: { [plat]: path.basename(process.execPath) } } };
  const lockFingerprint = writeLock(rel, tools);
  const content = releaseContent(rel);
  const builder = builderIdentity();
  fs.writeFileSync(path.join(p, '.harness/active.json'), JSON.stringify({ release: 'test', content, lockFingerprint, builder }));
  fs.writeFileSync(path.join(p, '.harness/ledger.json'), JSON.stringify({ release: 'test', files: ledgerFiles(rel), preexisting: {}, reused: {} }));
  fs.writeFileSync(path.join(rel, 'release.json'), JSON.stringify({ id: 'test', content, lockFingerprint, skills: {}, gates, tools }));
  spawnSync('git', ['add', '-f', '.harness/active.json', '.harness/ledger.json'], { cwd: p, windowsHide: true });
  spawnSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'release'], { cwd: p, windowsHide: true });
  const baseline = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: p, encoding: 'utf8', windowsHide: true }).stdout.trim();
  const row = { id: RUN, workflow_name: 'hornbook-selftest', status: 'completed', metadata: {}, nodes: [],
    transcript_path: path.join(root, 'logs', `${RUN}.jsonl`), checkout_baseline: { commit: baseline } };
  publishStandInState(fs, STATE, { runs: [row] });
  const shim = path.join(root, 'shim.cjs');
  fs.writeFileSync(shim, standInSource({ STATE, PIPE: path.join(root, 'ipc'), UUID: RUN, HELLO_GRANDCHILD: '' }));
  const previous = Object.fromEntries(['HB_HOME', 'NODE_OPTIONS'].map((k) => [k, process.env[k]]));
  Object.assign(process.env, { HB_HOME: home, NODE_OPTIONS: `--require="${shim.replaceAll('\\', '/')}"` });
  after(() => { for (const [k, v] of Object.entries(previous)) if (v === undefined) delete process.env[k]; else process.env[k] = v; });
  const provenance = (data) => {
    const dir = path.join(root, 'artifacts/runs', RUN);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'provenance.json'), JSON.stringify(data));
  };
  const retire = () => retireSettledRun(p, { runId: RUN, actor: BY, reason: 'too old to check', runs: [row] });

  test('is retired quoting the problem, while a provenance naming the active release still goes to hb run --check', () => {
    provenance({ release: 'test', lockFingerprint, builder, baseline });
    assert.throws(retire, new RegExp(`hb run --check ${RUN} --as ${BY}`));
    assert.deepEqual(lines(p), [], 'nothing is written');
    provenance({ release: 'gone-1.0.0', lockFingerprint, builder, baseline });
    const line = retire();
    assert.equal(line.retired, true);
    const [written, ...rest] = lines(p);
    assert.equal(rest.length, 0, 'exactly one line');
    assert.ok(written.reason.startsWith('too old to check'), written.reason);
    assert.match(written.reason, /release gone-1\.0\.0 named in provenance\.json is not installed/);
  });

  test('a failed run whose release folder holds files but no release.json is retired and leaves the brief', () => {
    const REMNANT = 'eeeeeeee-5555-4555-8555-555555555555';
    const remnant = path.join(p, '.harness/releases/remnant-0.1.7');
    fs.mkdirSync(remnant, { recursive: true });
    fs.writeFileSync(path.join(remnant, 'harness.lock.json'), '{}');
    fs.writeFileSync(path.join(remnant, 'harness-settings.json'), '{}');
    const failed = { ...row, id: REMNANT, workflow_name: 'hornbook-task', status: 'failed', transcript_path: path.join(root, 'logs', `${REMNANT}.jsonl`) };
    publishStandInState(fs, STATE, { runs: [row, failed] });
    const dir = path.join(root, 'artifacts/runs', REMNANT);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'provenance.json'), JSON.stringify({ release: 'remnant-0.1.7', lockFingerprint, builder, baseline }));
    const listed = () => toRecordOf({ project: p, listing: [failed], backlog: { runs: [] } }).map((r) => r.run);
    assert.deepEqual(listed(), [REMNANT], 'the brief lists it before the retirement');
    const line = retireSettledRun(p, { runId: REMNANT, actor: BY, reason: 'too old to check', runs: [failed] });
    assert.equal(line.retired, true);
    const mine = lines(p).filter((l) => l.run === REMNANT);
    assert.equal(mine.length, 1, 'exactly one line');
    assert.match(mine[0].reason, /release remnant-0\.1\.7 named in provenance\.json is not installed/);
    assert.deepEqual(listed(), [], 'the brief no longer lists it');
  });
});
