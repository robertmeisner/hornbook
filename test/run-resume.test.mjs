// DH-123: hb run --resume and --adopt continue an eligible stopped hornbook-task run on the run and worktree it already
// has, keep the original release, claim and provenance authoritative, and record the continuing actor under a durable
// attempt. The stand-in Archon resumes the same run or adopts a new one on the old worktree; the tests also show every
// refusal landing before anything is written or started, the worktree and its uncommitted files staying put, a recorded
// failure followed by a successful attempt, and a check racing a recovery through the run's record lock.
import { after, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { TEST_TMP } from './temp-root.mjs';
import { DEAD_PID } from './dead-pid.mjs';
import { noteFile, noteOf, noteOwner, playLaterProgram } from './later-program.mjs';
import { ownerGone } from '../src/archon.mjs';
import { prepareRecovery } from '../src/run-resume.mjs';
import { runRoute } from '../src/task-branch.mjs';
import { checkRun, journalLines, lastAttemptOf } from '../src/verdict-recording.mjs';
import { recoverRun } from '../src/detach.mjs';
import { cleanRemove } from '../src/clean.mjs';
import { engineHome } from '../src/archon-home.mjs';
import { builderIdentity, checkSessionRules } from '../src/build.mjs';
import { profileRecord, resolveRunProfile, variantFile } from '../src/provider-profiles.mjs';
import { hashFile, sha256 } from '../src/util.mjs';
import { importHost } from '../src/host.mjs';
import { endRecordedPid } from './started-pid.mjs';
import { alive, clearRecordLocks, recordHolders, removeLeftLockFiles } from './run-detach-helpers.mjs';
import { gateWorkflow, ledgerFiles, releaseContent, writeLock, writeWorkflows } from './release-fixture.mjs';
import { clearStandInFlags, publishStandInState, resetStandInDirectory, standInAdoptedId, standInSource } from './archon-stand-in.mjs';
import { git, makeReady, setup, task, tmp, writeJsonFile } from './backlog-helpers.mjs';
import { placeStandIn } from './stand-in-binary.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const UUID = 'abcdef01-2345-4789-abcd-ef0123456789';
const ADOPTED = standInAdoptedId(UUID);
const root = fs.mkdtempSync(path.join(TEST_TMP, 'run-resume-'));
const home = path.join(root, 'home');
const STATE = path.join(root, 'state');
const PIPE = process.platform === 'win32' ? `\\\\.\\pipe\\${path.basename(root)}-${process.pid}` : path.join(root, 'ipc');
const HELPER = pathToFileURL(path.join(import.meta.dirname, 'started-pid.mjs')).href;
const HELLO_GRANDCHILD = '';
const bin = path.join(home, '.dev-harness/tools/archon/test', path.basename(process.execPath));
const plat = `${process.platform}-${process.arch}`;

// A real project with DH-1 claimed by codex:w1, its task branch on origin, and an active test release pinned to the
// linked node the stand-in loads. Recovery reads this release, claim and task version, so they are the real ones.
const { project: p } = setup(1);
makeReady(p, 'DH-1');
task(p, ['claim', 'DH-1'], { as: 'codex:w1' });
const show = task(p, ['show', 'DH-1', '--json']);
const claimed = task(p, ['status', 'DH-1', '--json']);

fs.mkdirSync(path.dirname(bin), { recursive: true });
placeStandIn(bin);
const relDir = path.join(p, '.harness/releases/test');
fs.mkdirSync(relDir, { recursive: true });
const facts = writeWorkflows(relDir, { 'hornbook-task': ['provenance', 'verify', 'final-gate'] });
// One provider profile, whose compiled workflow differs from the release's own in one AI step.
const PROFILE_MODEL = { provider: 'claude', model: 'sonnet', effort: 'high' };
const PROFILE_TEXT = gateWorkflow(['provenance', 'verify', 'final-gate'], { name: 'hornbook-task', body: '  - id: implement\n    provider: claude\n    model: sonnet\n    context: fresh\n    prompt: build\n' });
const profileFile = variantFile(relDir, 'work', 'hornbook-task');
fs.mkdirSync(path.dirname(profileFile), { recursive: true });
fs.writeFileSync(profileFile, PROFILE_TEXT);
const providerProfiles = { runtime: 'profile-selection', failover: false, profiles: [{ id: 'work', modelClass: 'work', providers: ['claude'],
  accounts: { claude: { apiKeyEnv: { anthropic: { child: 'ANTHROPIC_API_KEY', source: 'WORK_CLAUDE_KEY' } } } }, stepCaps: {},
  efforts: { 'hornbook-task': { implement: 'high' } }, models: { 'hornbook-task': { implement: PROFILE_MODEL } },
  gates: { 'hornbook-task': facts.gates['hornbook-task'] }, sessions: { 'hornbook-task': checkSessionRules('hornbook-task', PROFILE_TEXT) },
  variants: { 'hornbook-task': hashFile(profileFile) } }] };
fs.writeFileSync(path.join(relDir, 'provider-profiles.json'), JSON.stringify(providerProfiles));
const tools = { archon: { version: 'test', bin: { [plat]: path.basename(process.execPath) } } };
const lockFingerprint = writeLock(relDir, tools);
const content = releaseContent(relDir);
const builder = builderIdentity();
fs.writeFileSync(path.join(relDir, 'release.json'), JSON.stringify({ id: 'test', skills: {}, content, lockFingerprint, gates: facts.gates, sessions: facts.sessions, tools, providerProfiles }));
fs.writeFileSync(path.join(p, '.harness/active.json'), JSON.stringify({ release: 'test', content, lockFingerprint, builder }));
fs.writeFileSync(path.join(p, '.harness/ledger.json'), JSON.stringify({ release: 'test', files: {}, preexisting: {}, reused: {} }));
importHost(ROOT, builder, { HB_HOME: home });

const SHIM = standInSource({ STATE, PIPE, UUID, HELLO_GRANDCHILD, HELPER });
const shim = path.join(root, 'shim.cjs');
fs.writeFileSync(shim, SHIM);
// One case cleans up its own temporary project, which hb refuses inside a workflow run, so the file must not inherit that.
delete process.env.HB_READONLY;
const env = { HB_HOME: home, ARCHON_HOME: path.join(root, 'arch'), NODE_OPTIONS: `--require="${shim.replaceAll('\\', '/')}"` };
const previous = Object.fromEntries(Object.keys(env).map((k) => [k, process.env[k]]));
Object.assign(process.env, env);
after(() => { for (const [k, v] of Object.entries(previous)) if (v === undefined) delete process.env[k]; else process.env[k] = v; });

const journalFile = path.join(p, '.harness/runs.jsonl');
const FAST = { confirmMs: 60000, pollMs: 20, heartbeatMs: 1000, spendMs: 3000, readMs: 30000 };
const flag = (...names) => { for (const n of names) fs.writeFileSync(path.join(STATE, n), ''); };
const unflag = () => clearStandInFlags(fs, STATE);
const state = () => JSON.parse(fs.readFileSync(path.join(STATE, 'state.json'), 'utf8'));
const writeState = (runs) => publishStandInState(fs, STATE, { runs });
const calls = (sub) => {
  const f = path.join(STATE, 'argv.jsonl');
  const all = fs.existsSync(f) ? fs.readFileSync(f, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
  return sub ? all.filter((a) => a[0] === sub) : all;
};
// The attempt lifecycle lines of a run: starting/started/failed. A recovery also writes a launch line and a check a
// verdict line, and neither is an attempt state, so they stay out of these counts.
const attempts = (run) => journalLines(p).filter((r) => r.run === run && r.recovery && r.state);
// The receipts the task ledger holds for a run, in the order they were recorded.
const receipts = (run) => {
  const history = task(p, ['history', '--task', 'DH-1', '--json']);
  return history.history.map((h) => JSON.parse(git(p, 'show', `${history.ledger}:${h.receipt}`))).filter((x) => x.type === 'run' && x.run === run);
};

// Every test starts from an empty Archon state and run journal; the project, claim and release stay as they are.
// A supervisor from an earlier test may still hold a run record lock (refs/hb/record/<run>), so first end whatever an
// earlier test recorded and then clear the locks: an ended holder's at once, a live one's within waitMs or fail naming it.
// A lock still held by a live process a failed wait named fails at once rather than costing every later test the wait.
let stuck = null;
async function fresh({ waitMs = 60000 } = {}) {
  const ended = [];
  for (const f of fs.existsSync(STATE) ? fs.readdirSync(STATE).filter((n) => /\.pid$/.test(n)) : []) {
    try { const record = JSON.parse(fs.readFileSync(path.join(STATE, f), 'utf8')); if (await endRecordedPid(record.pid, record.startTime, { graceMs: 0 })) ended.push(record.pid); } catch { /* ended already */ }
  }
  // SIGKILL is sent, not waited for: give each process a moment to go, so its lock reads as an ended holder's.
  for (const end = Date.now() + 5000; ended.some(alive) && Date.now() < end;) await new Promise((resolve) => setTimeout(resolve, 20));
  const mine = ({ holder }) => holder?.host === os.hostname() && Number.isInteger(holder.pid) && alive(holder.pid);
  const again = stuck && recordHolders(p).find((h) => mine(h) && stuck.pids.includes(h.holder.pid));
  if (again) throw new Error(`${again.ref} is still held by process ${again.holder.pid}; an earlier fresh() already waited for it and failed: ${stuck.message}`);
  stuck = null;
  removeLeftLockFiles(p);
  try { await clearRecordLocks(p, { waitMs }); } catch (err) {
    stuck = { pids: recordHolders(p).filter(mine).map((h) => h.holder.pid), message: err.message };
    throw err;
  }
  resetStandInDirectory(fs, STATE);
  fs.rmSync(journalFile, { force: true });
  writeState([]);
}

let runs = 0;
// A stopped hornbook-task run of DH-1: a real worktree on its own branch with one uncommitted file, the host launch proof
// hb writes, the provenance.json the run writes, and Archon's record of it. Overrides change exactly one fact per test.
function sourceRun({ status = 'failed', proofOver = {}, omitProof = [], provenanceOver = {}, detailOver = {}, mutate } = {}) {
  runs += 1;
  const run = `00000000-0000-4000-8000-${String(runs).padStart(12, '0')}`;
  const branch = `hb/hornbook-task-${runs}`;
  const wt = path.join(root, `wt-${runs}`);
  git(p, 'fetch', '-q', 'origin');
  git(p, 'worktree', 'add', '-q', '-b', branch, wt, 'origin/hb/task/DH-1');
  fs.writeFileSync(path.join(wt, 'uncommitted.txt'), `keep ${runs}\n`);
  const baseline = git(wt, 'rev-parse', 'HEAD');
  const text = `Backlog task DH-1 (version ${show.version.slice(0, 12)}): Task 1\nHost launch branch: ${branch}`;
  const proof = { task: 'DH-1', branch, taskBranch: 'hb/task/DH-1', actor: 'codex:w1', version: show.version,
    claimBaseline: claimed.claim.baseline, claimReceipt: claimed.claim.receipt, baseline, release: 'test',
    messageHash: createHash('sha256').update(text).digest('hex'), ...proofOver };
  for (const k of omitProof) delete proof[k];
  fs.appendFileSync(journalFile, JSON.stringify({ run, workflow: 'hornbook-task', deliveryLaunch: proof }) + '\n');
  const art = path.join(root, 'arch/artifacts/runs', run);
  fs.mkdirSync(art, { recursive: true });
  fs.writeFileSync(path.join(art, 'provenance.json'), JSON.stringify({ run, workflow: 'hornbook-task', task: text, branch,
    baseline, claimBaseline: claimed.claim.baseline, release: 'test', builder: { fingerprint: builder.fingerprint },
    lockFingerprint, criteriaSnapshot: { id: 'DH-1', version: show.version.slice(0, 12) }, ...provenanceOver }));
  writeState([{ id: run, workflow_name: 'hornbook-task', status, user_message: text, working_path: wt,
    checkout_baseline: { commit: baseline }, transcript_path: path.join(root, 'arch/logs', `${run}.jsonl`),
    started_at: '2026-11-10T00:00:00.000Z', completed_at: status === 'failed' ? '2026-11-10T01:00:00.000Z' : null,
    nodes: [{ nodeId: 'implement', state: status === 'completed' ? 'completed' : 'failed' }], ...detailOver }]);
  if (mutate) mutate({ run, branch, wt, art, baseline, text, proof });
  return { run, branch, wt, art, baseline, text };
}

// The source run as Archon leaves it at a pause: on a provider usage limit whose reset is far off, or for a decision.
const QUOTA_WAIT = { kind: 'quota', pauseId: 'pause-1', nodeId: 'implement', waitingSince: '2026-11-10T01:00:00Z', resumeAt: '2099-01-01T00:00:00Z' };
const DECISION_WAIT = { kind: 'attention', pauseId: 'pause-1', nodeId: 'implement-decision-wait', form: 'message' };
const pausedSource = (wait) => ({ status: 'paused', detailOver: { metadata: { wait } } });
// A build cut off by a restart: Archon still shows it running, a step was going, and its owner process is gone.
const cutOff = (pid = DEAD_PID) => ({ status: 'running', detailOver: { metadata: { execution_owner: { host: os.hostname(), pid } },
  nodes: [{ nodeId: 'provenance', state: 'completed' }, { nodeId: 'implement', state: 'running' }] } });
const giveUp = (run) => new RegExp(`hb run --wait ${run} --as codex:w1`);
const recover = (mode, run, { actor = 'codex:w1', timing = FAST } = {}) => recoverRun(p, { mode, runId: run, actor, timing });
const within = async (check, what, ms = 60000) => {
  const end = Date.now() + ms;
  while (!check()) { if (Date.now() > end) throw new Error(`timed out waiting for ${what}`); await new Promise((r) => setTimeout(r, 20)); }
};
const uncommitted = (wt) => ({ file: fs.readFileSync(path.join(wt, 'uncommitted.txt'), 'utf8'), head: git(wt, 'rev-parse', 'HEAD'), status: git(wt, 'status', '--porcelain') });

after(async () => {
  if (!fs.existsSync(STATE)) return;
  const files = fs.readdirSync(STATE).filter((f) => /^(supervisor-.*\.pid|run\.pid|resume\.pid)$/.test(f)).map((f) => path.join(STATE, f));
  for (const file of files) {
    try { const record = JSON.parse(fs.readFileSync(file, 'utf8')); await endRecordedPid(record.pid, record.startTime, { graceMs: 0 }); } catch { /* ended already */ }
  }
});

describe('continuing a stopped task run', () => {
  test('--resume continues the same run through the CLI, keeps the worktree and its uncommitted file, and records the actor and attempt', async () => {
    await fresh();
    flag('resume.completes');
    const r = sourceRun();
    const before = uncommitted(r.wt);
    const res = spawnSync(process.execPath, [path.join(ROOT, 'bin/hb.mjs'), 'run', '--resume', r.run, '--as', 'codex:w1', '--project', p], {
      encoding: 'utf8', env: { ...process.env, HB_ACTOR: '', HB_RESUME_ATTEMPT: '7' }, windowsHide: true, timeout: 120000,
    });
    assert.equal(res.status, 0, res.stderr);
    const started = JSON.parse(res.stdout);
    assert.deepEqual([started.run, started.mode, started.attempt, started.actor, started.originalActor, started.status], [r.run, 'resume', 1, 'codex:w1', 'codex:w1', 'completed']);
    assert.deepEqual(calls('resume'), [['resume', r.run]]);
    // The resumed run is told its own attempt, not one inherited from the shell, so its gate knows it was resumed (a
    // retried node in one run is not).
    assert.equal(fs.readFileSync(path.join(STATE, 'resume.attempt'), 'utf8'), '1');
    const rows = attempts(r.run);
    assert.deepEqual(rows.map((x) => [x.attempt, x.state]), [[1, 'starting'], [1, 'started']]);
    assert.equal(rows.at(-1).actor, 'codex:w1');
    assert.deepEqual(uncommitted(r.wt), before, 'the uncommitted file and checkout are untouched');
    assert.equal(state().runs[0].status, 'completed');
  });

  test('--resume goes on at once with a run paused on a usage limit', async () => {
    await fresh();
    flag('resume.completes');
    const r = sourceRun(pausedSource(QUOTA_WAIT));
    const before = uncommitted(r.wt);
    const result = await recover('resume', r.run);
    assert.deepEqual([result.started?.run, result.started?.mode, result.started?.status], [r.run, 'resume', 'completed'], result.error);
    assert.deepEqual(calls('resume'), [['resume', r.run]]);
    assert.deepEqual(uncommitted(r.wt), before, 'the uncommitted file and checkout are untouched');
  });

  test('--resume of a run whose usage limit still holds is reported as started and paused again', async () => {
    await fresh();
    flag('resume.repauses');
    const r = sourceRun(pausedSource(QUOTA_WAIT));
    const before = uncommitted(r.wt);
    const result = await recover('resume', r.run);
    assert.deepEqual([result.started?.run, result.started?.status], [r.run, 'paused'], result.error);
    assert.deepEqual(attempts(r.run).map((x) => [x.attempt, x.state]), [[1, 'starting'], [1, 'started']]);
    assert.deepEqual(uncommitted(r.wt), before, 'the uncommitted file and checkout are untouched');
  });

  test('--adopt starts a new run on the original worktree, and the source now reports its continuation instead of recording again', async () => {
    await fresh();
    flag('adopt.completes');
    const r = sourceRun();
    const before = uncommitted(r.wt);
    // A resume attempt inherited from the shell never reaches a run, and an adoption sets none of its own.
    process.env.HB_RESUME_ATTEMPT = '7';
    let result;
    try { result = await recover('adopt', r.run); } finally { delete process.env.HB_RESUME_ATTEMPT; }
    assert.equal(fs.readFileSync(path.join(STATE, 'adopt.attempt'), 'utf8'), '(none)');
    assert.deepEqual([result.started.run, result.started.mode, result.started.attempt, result.started.sourceRun], [ADOPTED, 'adopt', 1, r.run]);
    await within(() => state().runs.find((x) => x.id === ADOPTED)?.status === 'completed', 'the adopted run to finish publishing');
    const adopted = state().runs.find((x) => x.id === ADOPTED);
    assert.deepEqual([adopted.working_path, adopted.user_message, adopted.adopted_from_run_id], [r.wt, r.text, r.run]);
    const argv = calls('run').at(-1);
    assert.deepEqual([...argv.slice(0, 4), argv[5]], ['run', 'hornbook-task', r.text, '--config', '--adopt']);
    const source = attempts(r.run);
    assert.deepEqual([source.at(-1).state, source.at(-1).continuedBy], ['started', ADOPTED]);
    const fresh_ = attempts(ADOPTED);
    assert.deepEqual([fresh_.at(-1).recovery, fresh_.at(-1).attempt, fresh_.at(-1).sourceRun], ['adopt', 1, r.run]);
    assert.deepEqual(uncommitted(r.wt), before, 'the adopted run works in the same tree, uncommitted file included');
    const check = await checkRun(p, r.run, 'claude:coord');
    assert.deepEqual([check.verdict, check.continuedBy, check.recorded], ['continued', ADOPTED, null]);
    assert.match(check.message, new RegExp(`check that run with: hb run --check ${ADOPTED}`));
    await assert.rejects(recover('adopt', r.run), new RegExp(`was already adopted as run ${ADOPTED}; a source is adopted once; continue run ${ADOPTED} instead: hb run --check ${ADOPTED}`));
    assert.equal(attempts(r.run).length, 2, 'the refused second adoption wrote no attempt');
  });

  const given = () => JSON.parse(fs.readFileSync(path.join(STATE, 'adopt.given'), 'utf8'));

  test('--adopt runs the profile its source was started with', async () => {
    await fresh();
    flag('adopt.completes');
    process.env.WORK_CLAUDE_KEY = 'synthetic-key';
    try {
      const release = JSON.parse(fs.readFileSync(path.join(relDir, 'release.json'), 'utf8'));
      const recorded = profileRecord(resolveRunProfile(release, relDir, { workflow: 'hornbook-task', requested: 'work', steps: ['implement'] }), 'digest-of-the-source-run');
      const r = sourceRun({ mutate: ({ run }) => fs.appendFileSync(journalFile, JSON.stringify({ run, workflow: 'hornbook-task', profile: recorded }) + '\n') });
      const result = await recover('adopt', r.run);
      assert.equal(result.started?.run, ADOPTED, result.error);
      const { dir, files, effort } = given();
      assert.deepEqual([files, effort], [[PROFILE_TEXT], 'high (profile work)']);
      await within(() => !fs.existsSync(dir), 'the workflow folder to go with the run');
      const named = journalLines(p).filter((x) => x.run === ADOPTED && x.profile).map((x) => x.profile);
      assert.ok(named.length >= 2, 'the launch line and the started line name the profile');
      for (const profile of named) assert.deepEqual(profile, { ...recorded, source: sha256(PROFILE_TEXT) });
    } finally { delete process.env.WORK_CLAUDE_KEY; }
  });

  test('--adopt applies the effort on the task card', async () => {
    const card = path.join(p, 'backlog/tasks', fs.readdirSync(path.join(p, 'backlog/tasks')).find((n) => /^dh-1 /i.test(n)));
    const text = fs.readFileSync(card, 'utf8');
    const save = (content) => { fs.writeFileSync(card, content); task(p, ['save', 'DH-1'], { as: 'claude:coord' }); };
    save(text.replace(/^---\n/, '---\neffort: medium\n'));
    try {
      for (const refused of [false, true]) {
        await fresh();
        flag(refused ? 'adopt.refuse' : 'adopt.completes');
        const r = sourceRun();
        const result = await recover('adopt', r.run);
        assert.equal(result.started?.run, refused ? undefined : ADOPTED, result.error);
        const { dir, files, effort } = given();
        assert.deepEqual([files.length, files[0]?.match(/^effort: .*$/m)[0], effort], [1, 'effort: medium', 'medium (task DH-1)']);
        await within(() => !fs.existsSync(dir), 'the workflow folder to go');
      }
    } finally { save(text); }
  });

  test('--adopt waits for the folder of a run Archon names while it is pending', async () => {
    for (const elsewhere of [false, true]) {
      await fresh();
      flag('adopt.pending', ...(elsewhere ? ['adopt.wrongpath'] : []));
      const r = sourceRun();
      const result = await recover('adopt', r.run);
      if (elsewhere) assert.match(result.error, /^the adopted run works at .*elsewhere, not the original worktree /);
      else assert.equal(result.started?.run, ADOPTED, result.error);
      assert.deepEqual(attempts(r.run).map((x) => [x.state, x.continuedBy]), elsewhere ? [['starting', undefined], ['failed', undefined]] : [['starting', undefined], ['started', ADOPTED]]);
    }
  });

  test('an adopted source is not resumed while the adopting run works in its worktree', async () => {
    await fresh();
    const r = sourceRun();
    const result = await recover('adopt', r.run);
    assert.deepEqual([result.started.run, result.started.mode, state().runs.find((x) => x.id === ADOPTED).status], [ADOPTED, 'adopt', 'running']);
    const journalBefore = fs.readFileSync(journalFile, 'utf8');
    const stateBefore = state();
    await assert.rejects(recover('resume', r.run), new RegExp(`was already adopted as run ${ADOPTED}; an adopted source is not resumed; continue run ${ADOPTED} instead: hb run --check ${ADOPTED}`));
    assert.equal(fs.readFileSync(journalFile, 'utf8'), journalBefore, 'the refused resume wrote no attempt');
    assert.deepEqual(state(), stateBefore, 'the refused resume started nothing in Archon');
    assert.equal(calls('resume').length, 0, 'Archon resume was never launched');
    assert.equal(fs.existsSync(path.join(r.wt, 'uncommitted.txt')), true);
  });
});

// The active release while `fn` runs: its record with `over` changed, under another id when `over` names one.
async function withRelease(over, fn) {
  const activeFile = path.join(p, '.harness/active.json');
  const dir = path.join(p, '.harness/releases', over.id ?? 'test');
  const file = path.join(dir, 'release.json');
  const release = JSON.parse(fs.readFileSync(path.join(relDir, 'release.json'), 'utf8'));
  const saved = [activeFile, path.join(relDir, 'release.json')].map((name) => [name, fs.readFileSync(name, 'utf8')]);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ ...release, ...over }));
  if (over.id) fs.writeFileSync(activeFile, JSON.stringify({ ...JSON.parse(saved[0][1]), release: over.id }));
  try { return await fn(); } finally { for (const [name, text] of saved) fs.writeFileSync(name, text); }
}
// The same release on Archon 0.20, whose command line hb calls through its follower and which refuses with exit code 2.
const onArchon020 = (fn) => {
  const bin020 = path.join(home, '.dev-harness/tools/archon/0.20.2', path.basename(process.execPath));
  if (!fs.existsSync(bin020)) { fs.mkdirSync(path.dirname(bin020), { recursive: true }); placeStandIn(bin020); }
  return withRelease({ tools: { archon: { ...tools.archon, version: '0.20.2' } } }, fn);
};

// DH-2801: after a restart Archon still shows a build as running, and one command goes on with it.
describe('continuing a build whose process is gone', () => {
  test('--resume goes on with a run that is still marked running after its process is gone', async () => {
    await fresh();
    flag('resume.owner');
    const r = sourceRun(cutOff());
    const before = { ...uncommitted(r.wt), branch: git(r.wt, 'branch', '--show-current') };
    const source = state().runs[0];
    noteOwner(r.run, DEAD_PID);
    const startedAt = Date.now();
    await onArchon020(async () => {
      const result = await recover('resume', r.run);
      assert.notEqual(noteOf(r.run)?.pid, DEAD_PID, "hb's note on the old owner is gone once Archon took the resume");
      assert.deepEqual([result.started?.run, result.started?.mode, result.started?.status], [r.run, 'resume', 'running'], result.error);
      assert.deepEqual(calls('resume'), [['resume', '--run', r.run, '--json']]);
      assert.deepEqual(calls('abandon'), []);
      assert.deepEqual({ ...state().runs[0], metadata: null }, { ...source, metadata: null }, 'only the owner is new');
    });
    assert.deepEqual(attempts(r.run).map((x) => [x.attempt, x.state]), [[1, 'starting'], [1, 'started']]);
    assert.deepEqual({ ...uncommitted(r.wt), branch: git(r.wt, 'branch', '--show-current') }, before);
    await within(() => noteOf(r.run), 'the supervisor to note the new owner');
    assert.equal(noteOf(r.run).pid, state().runs[0].metadata.execution_owner.pid);
    assert.ok(Date.parse(noteOf(r.run).at) >= startedAt);
  });

  test('of two resumes of a cut-off run started together one starts and the other is refused', async () => {
    await fresh();
    flag('resume.owner');
    const r = sourceRun(cutOff());
    const settled = await Promise.allSettled([recover('resume', r.run), recover('resume', r.run)]);
    const started = settled.filter((s) => s.value?.started);
    const refused = settled.filter((s) => s.status === 'rejected').map((s) => s.reason.message);
    assert.deepEqual([started.length, refused.length], [1, 1], JSON.stringify(settled.map((s) => s.value ?? String(s.reason))));
    assert.match(refused[0], /still has a live owner process \(pid \d+\)/);
    assert.equal(calls('resume').length, 1);
    assert.deepEqual(attempts(r.run).map((x) => [x.attempt, x.state]), [[1, 'starting'], [1, 'started']]);
  });

  test('a cut-off run is not resumed while a process still works in its folder', { skip: process.platform !== 'linux' && 'hb sees working folders on Linux only' }, async () => {
    await fresh();
    flag('resume.owner');
    const r = sourceRun(cutOff());
    const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 60000)'], { cwd: r.wt, stdio: 'ignore', windowsHide: true, env: { ...process.env, NODE_OPTIONS: '' } });
    try {
      await once(child, 'spawn');
      await assert.rejects(recover('resume', r.run), (e) => {
        assert.match(e.message, new RegExp(`working folder \\(pid ${child.pid}\\)`));
        assert.match(e.message, giveUp(r.run));
        return true;
      });
    } finally { const ended = once(child, 'exit'); child.kill('SIGKILL'); await ended; }
    assert.deepEqual([calls('resume').length, attempts(r.run).length], [0, 0]);
  });

  test('a cut-off run of another release is refused with both releases and the way to give it up', async () => {
    await fresh();
    const r = sourceRun(cutOff());
    await withRelease({ id: 'other' }, () => assert.rejects(recover('resume', r.run), (e) => {
      assert.match(e.message, /the active release is other, but run \S+ started on test/);
      assert.match(e.message, /its process is gone/);
      assert.match(e.message, giveUp(r.run));
      return true;
    }));
    assert.equal(calls('resume').length, 0);
  });

  for (const [name, taker] of [['Archon refuses', ''], ['another process took first', String(process.pid)]]) {
    test(`a cut-off run whose resume ${name} is reported as not accepted`, async () => {
      await fresh();
      fs.writeFileSync(path.join(STATE, 'resume.live-owner'), taker);
      const r = sourceRun(cutOff());
      const result = await onArchon020(() => recover('resume', r.run));
      assert.equal(result.started, undefined);
      assert.match(result.error, /live_owner/);
      assert.match(result.error, /Archon did not accept the resume/);
      assert.match(result.error, giveUp(r.run));
      assert.deepEqual(attempts(r.run).map((x) => x.state), ['starting', 'failed']);
    });
  }

  // DH-3205: a later program has the old owner's number on Windows; the refused resume must leave the note that says so.
  test('a refused resume leaves the note on the old owner, so the run stays cut off', async (t) => {
    await fresh();
    fs.writeFileSync(path.join(STATE, 'resume.live-owner'), '');
    const r = sourceRun(cutOff(process.pid));
    playLaterProgram(t);
    await assert.rejects(recover('resume', r.run), /still has a live owner process/, 'without a note');
    noteOwner(r.run, process.pid);
    const note = fs.readFileSync(noteFile(r.run), 'utf8');
    const result = await onArchon020(() => recover('resume', r.run));
    assert.match(result.error, /Archon did not accept the resume/);
    assert.equal(fs.readFileSync(noteFile(r.run), 'utf8'), note);
    assert.equal(ownerGone(state().runs[0]), true);
  });

  // The step that applies the answer was itself cut off, so the resume runs it again.
  test('a cut-off run goes on although its question was answered by a criterion interpretation', async () => {
    await fresh();
    flag('resume.owner');
    const r = sourceRun(cutOff());
    answer(r, 'coordinator: which shape?', 'criterion');
    const result = await recover('resume', r.run);
    assert.equal(result.started?.run, r.run, result.error);
  });
});

// DH-1122: a resume reruns the gates only, so a criterion interpretation of the pending item sends the stop to a fresh run.
const stopItem = (r, item) => {
  // The stop evidence hb task interpret reads: the recorded run, its pinned task version and its exact item.
  fs.appendFileSync(journalFile, JSON.stringify({ run: r.run, workflow: 'hornbook-task', artifacts: r.art }) + '\n');
  fs.writeFileSync(path.join(r.art, 'run-record.json'), JSON.stringify({ run: r.run, status: 'failed', verdict: 'blocked', completedAt: '2026-11-10T01:00:00.000Z', provenance: { criteriaSnapshot: { id: 'DH-1', version: show.version.slice(0, 12) } } }));
  fs.writeFileSync(path.join(r.art, 'task-context.json'), JSON.stringify({ id: 'DH-1', version: show.version }));
  fs.writeFileSync(path.join(r.art, 'implement-diagnostic.json'), JSON.stringify({ blocked: true, message: `coordinator-owned work stops retries; ${item}`, coordinatorItems: [item] }));
};
const answer = (r, item, kind, run = r.run) => {
  stopItem(r, item);
  task(p, ['interpret', 'DH-1', '--run', run, '--question', item, ...(kind === 'done' ? ['--done', 'Done in the named checkout.'] : ['--criterion', '1', '--answer', 'Keep the approved behaviour.', '--widen-scope', 'no'])], { as: 'human:robert' });
};

describe('refusals land before anything is written or started', () => {
  const refusal = (name, opts, expect) => test(`${name}`, async () => {
    await fresh();
    const r = sourceRun(opts.source ?? {});
    if (opts.prepare) opts.prepare(r);
    const journalBefore = fs.existsSync(journalFile) ? fs.readFileSync(journalFile, 'utf8') : '';
    const stateBefore = state();
    await assert.rejects(recover(opts.mode ?? 'resume', opts.runId ?? r.run, { actor: opts.actor ?? 'codex:w1' }), expect);
    assert.equal(fs.existsSync(journalFile) ? fs.readFileSync(journalFile, 'utf8') : '', journalBefore, 'the run journal is unchanged');
    assert.deepEqual(state(), stateBefore, 'Archon state is unchanged');
    assert.equal(calls().filter((a) => a[0] === 'resume' || a[0] === 'run').length, 0, 'nothing was launched');
  });

  refusal('an unknown run', { runId: 'ffffffff-ffff-4fff-8fff-ffffffffffff' }, /is an unknown workflow, not hornbook-task/);
  refusal('a short run id', { runId: 'abcd' }, /recovery needs the full run id/);
  refusal('an unknown recovery mode', { mode: 'restart' }, /recovery mode must be resume or adopt/);
  refusal('a run of another workflow', { source: { detailOver: { workflow_name: 'harness-other' } } }, /is harness-other, not hornbook-task/);
  refusal('a run with no provenance', { prepare: (r) => fs.rmSync(path.join(r.art, 'provenance.json')) }, /has no readable provenance.json/);
  refusal('a run with no host launch proof', { prepare: () => fs.rmSync(journalFile) }, /has no host launch proof/);
  refusal('a launch proof for another task', { source: { proofOver: { task: 'DH-2' } } }, /carries task DH-1, but its host launch proof names DH-2/);
  refusal('another actor than the claimant', { actor: 'codex:w2' }, /was launched as codex:w1, but --as names codex:w2; recovery must be run by the active claimant/);
  refusal('a launch proof without its claim receipt', { source: { omitProof: ['claimReceipt'] } }, /launched before its claim receipt was recorded/);
  refusal('a claim receipt that changed', { source: { proofOver: { claimReceipt: 'receipts/DH-1/other.json' } } }, /the claim changed, so the run cannot be continued/);
  refusal('a claim baseline that changed', { source: { proofOver: { claimBaseline: '0'.repeat(40) } } }, /the claim changed, so the run cannot be continued/);
  refusal('a task version that changed', { source: { proofOver: { version: '1'.repeat(64) } } }, /the task changed after the run started/);
  refusal('provenance naming another branch', { source: { provenanceOver: { branch: 'hb/hornbook-task-other' } } }, /provenance branch is hb\/hornbook-task-other, but its launch proof records/);
  refusal('another run baseline in Archon', { source: { detailOver: { checkout_baseline: { commit: '2'.repeat(40) } } } }, /Archon records run .* baseline as 2222/);
  refusal('a live owner', { source: { detailOver: { metadata: { execution_owner: { host: os.hostname(), pid: process.pid } } } } }, /still has a live owner process/);
  refusal('resuming a run that is not failed', { source: { detailOver: { status: 'running' } } }, /is running; --resume continues only a failed run or one paused on a usage limit/);
  refusal('resuming a run paused for a decision', { source: pausedSource(DECISION_WAIT) }, /is paused, not failed/);
  test('the refusal of a pause names the step that fits it', async () => {
    await fresh();
    for (const [wait, step] of [[DECISION_WAIT, '--answer'], [{ ...DECISION_WAIT, nodeId: 'other' }, '--check']]) {
      const r = sourceRun(pausedSource(wait));
      assert.throws(() => prepareRecovery(p, { mode: 'resume', runId: r.run, actor: 'codex:w1' }), new RegExp(`is paused, not failed.*hb run ${step} ${r.run} --as `));
    }
  });
  refusal('adopting a run that is still running', { mode: 'adopt', source: { detailOver: { status: 'running' } } }, /is still running; --adopt takes only a terminal, ownerless run/);
  refusal('adopting a completed run whose verdict passed', {
    mode: 'adopt',
    source: { detailOver: { status: 'completed' } },
    prepare: (r) => fs.writeFileSync(path.join(r.art, 'run-record.json'), JSON.stringify({ verdict: 'passed' })),
  }, /completed and its recorded verdict passed; there is no stopped work to adopt/);
  refusal('a deleted worktree', { prepare: (r) => fs.rmSync(r.wt, { recursive: true, force: true }) }, /has no worktree at .*a deleted one is not recoverable/);
  refusal('a worktree on another branch', { prepare: (r) => git(r.wt, 'checkout', '-q', '--detach') }, /is on a detached HEAD, not its recorded branch/);

  refusal('a pending item answered by a criterion interpretation', { prepare: (r) => answer(r, 'coordinator: which shape?', 'criterion') },
    /answered by a criterion interpretation.*--resume does not run it again.*hb run hornbook-task --task DH-1 --as codex:w1/);
  test('a pending item answered only by --done resumes as before', async () => {
    await fresh();
    flag('resume.completes');
    const r = sourceRun();
    git(r.wt, 'add', 'uncommitted.txt');
    git(r.wt, 'commit', '-qm', 'Save the migration');
    const saved = uncommitted(r.wt);
    assert.equal(saved.status, '');
    const item = 'coordinator: run the migration';
    answer(r, item, 'done');
    writeJsonFile(r.art, 'implement-stop.json', { coordinatorItems: [item], remaining: [item] });
    const record = JSON.parse(fs.readFileSync(path.join(r.art, 'run-record.json')));
    writeJsonFile(r.art, 'run-record.json', { ...record, workingPath: r.wt, provenance: JSON.parse(fs.readFileSync(path.join(r.art, 'provenance.json'))) });
    fs.appendFileSync(journalFile, JSON.stringify({ run: r.run, workflow: 'hornbook-task', artifacts: r.art, verdict: 'blocked', at: record.completedAt }) + '\n');
    const cleaned = cleanRemove(p, { only: i => i.path === r.wt || i.name === r.branch });
    assert.deepEqual(calls('abandon'), [], 'cleanup must leave the answered source available for resume');
    assert.ok(cleaned.keep.some(i => i.path === r.wt));
    const result = await recover('resume', r.run);
    assert.deepEqual([result.started.mode, result.started.status], ['resume', 'completed']);
    assert.deepEqual(calls('resume'), [['resume', r.run]]);
    assert.equal(git(r.wt, 'branch', '--show-current'), r.branch);
    assert.deepEqual(uncommitted(r.wt), saved);
  });

  // DH-1190: an adoption rebuilds the source's starting instructions, which pin no answer, so any answer recorded for a
  // stop item refuses it toward a fresh run, which pins every current-version answer.
  refusal('adopting a run whose pending item has a criterion interpretation', { mode: 'adopt', prepare: (r) => answer(r, 'coordinator: which shape?', 'criterion') },
    /answered for this run and task version.*start a fresh run.*hb run hornbook-task --task DH-1 --as codex:w1/);
  refusal('adopting a run whose pending item is answered only by --done', { mode: 'adopt', prepare: (r) => answer(r, 'coordinator: run the migration', 'done') },
    /answered for this run and task version.*start a fresh run.*hb run hornbook-task --task DH-1 --as codex:w1/);

  // A recorded answer only refuses the run it answered; an answer for another run leaves the adoption eligible.
  test('an interpretation recorded for another run leaves adopt eligible', async () => {
    await fresh();
    flag('adopt.completes');
    const r = sourceRun();
    // Another run of the task holds the stop, and its recorded answer names that run.
    const other = { run: '00000000-0000-4000-8000-0000000000ff' };
    other.art = path.join(root, 'arch/artifacts/runs', other.run);
    fs.mkdirSync(other.art, { recursive: true });
    answer(other, 'coordinator: which shape?', 'criterion');
    const result = await recover('adopt', r.run);
    assert.deepEqual([result.started.run, result.started.mode], [ADOPTED, 'adopt']);
  });

  test('a changed active release is refused rather than migrated', async () => {
    await fresh();
    const r = sourceRun();
    // The other release is installed, so the run can be read through it; only its identity differs from the launch's.
    await withRelease({ id: 'other' }, async () => {
      await assert.rejects(recover('resume', r.run), /the active release is other, but run .* started on test; activate that release .* recovery never migrates a run across releases/);
      // DH-2312: the refusal names the start-over command for both routes.
      for (const mode of ['resume', 'adopt']) await assert.rejects(recover(mode, r.run), /start over with hb run hornbook-task --task DH-1 --as /);
    });
    assert.equal(attempts(r.run).length, 0);
    assert.equal(calls('resume').length, 0);
    assert.equal(fs.existsSync(path.join(r.wt, 'uncommitted.txt')), true);
  });

  test('a spend-stopped run is refused with its reason and keeps its limit record', async () => {
    await fresh();
    const r = sourceRun();
    const reason = 'run limit $5.00 of $5.00 reached after step build';
    fs.appendFileSync(journalFile, JSON.stringify({ run: r.run, workflow: 'hornbook-task', stopped: reason, at: '2026-11-10T02:00:00.000Z' }) + '\n');
    await assert.rejects(recover('resume', r.run), new RegExp(`is spend-stopped: ${reason.replace(/[$.]/g, '\\$&')}; a stopped run cannot be resumed or adopted and its limit record is kept`));
    await assert.rejects(recover('adopt', r.run), /is spend-stopped: run limit/);
    assert.equal(journalLines(p).filter((x) => x.run === r.run && x.stopped === reason).length, 1, 'the limit record is retained');
    assert.equal(attempts(r.run).length, 0);
    assert.equal(fs.existsSync(path.join(r.wt, 'uncommitted.txt')), true);
  });
});

// Each case is its own top-level test: the group is not a test, and its sum hid the individual cases from a report.
{
  test('a recorded failure is followed by a successful attempt; the receipts name that attempt and a repeated check records nothing', async () => {
    await fresh();
    flag('resume.refuse');
    const r = sourceRun();
    const failed = await recover('resume', r.run);
    assert.match(failed.error, /the resume of run .* was not accepted: Archon exited/);
    assert.match(failed.error, /the worktree and its uncommitted files are kept/);
    assert.deepEqual(attempts(r.run).map((x) => [x.attempt, x.state]), [[1, 'starting'], [1, 'failed']]);
    assert.equal(lastAttemptOf(p, r.run), 1);
    assert.equal(fs.existsSync(path.join(r.wt, 'uncommitted.txt')), true, 'the failed attempt kept the worktree');

    unflag();
    flag('resume.completes');
    const second = await recover('resume', r.run);
    assert.deepEqual([second.started.attempt, second.started.status], [2, 'completed']);
    assert.deepEqual(attempts(r.run).map((x) => [x.attempt, x.state]), [[1, 'starting'], [1, 'failed'], [2, 'starting'], [2, 'started']]);
    assert.equal(lastAttemptOf(p, r.run), 2);

    // The resumed attempt's own supervisor records it when it ends. A count would not name it: the original run and
    // attempt 1 are recorded too, before the attempt after them starts.
    await within(() => receipts(r.run).some((x) => x.attempt === 2), 'the resumed attempt to be recorded by its supervisor');
    const before = task(p, ['history', '--task', 'DH-1', '--json']);
    const check = await checkRun(p, r.run, 'claude:coord');
    assert.equal(check.verdict, 'blocked');
    assert.equal(check.recorded.unchanged, true, 'the supervisor recorded the attempt before this check');
    const record = JSON.parse(fs.readFileSync(path.join(r.art, 'run-record.json'), 'utf8'));
    assert.deepEqual([record.attempt, record.continuation.mode, record.continuation.actor, record.continuation.originalActor], [2, 'resume', 'codex:w1', 'codex:w1']);
    // The original run and every attempt have their own result, in the order they ran, and a check adds nothing.
    assert.deepEqual(receipts(r.run).map((x) => [x.attempt, x.recovery, x.originalActor]), [[undefined, undefined, undefined], [1, 'resume', 'codex:w1'], [2, 'resume', 'codex:w1']]);
    const again = await checkRun(p, r.run, 'claude:coord');
    assert.equal(again.recorded.unchanged, true, 'repeating the check records no second receipt');
    const after_ = task(p, ['history', '--task', 'DH-1', '--json']);
    assert.equal(after_.history.length, before.history.length);
  });

  // The supervisor of an attempt records it only after Archon ended, so a resume can come first.
  test('an attempt its supervisor has not recorded yet is recorded before the next one starts', async () => {
    await fresh();
    flag('resume.completes');
    const r = sourceRun();
    const row = { run: r.run, workflow: 'hornbook-task', recovery: 'resume', attempt: 1, actor: 'codex:w1', originalActor: 'codex:w1', at: '2026-11-10T00:30:00.000Z' };
    for (const state of ['starting', 'started']) fs.appendFileSync(journalFile, JSON.stringify({ ...row, state }) + '\n');
    const second = await recover('resume', r.run);
    assert.equal(second.started?.attempt, 2, second.error);
    await within(() => receipts(r.run).some((x) => x.attempt === 2), 'the resumed attempt to be recorded by its supervisor');
    assert.deepEqual(receipts(r.run).map((x) => x.attempt), [1, 2]);
  });

  test('a status read that returns the pre-resume snapshot while the resumed run starts is not reported as a failed resume', async () => {
    await fresh();
    flag('resume.completes', 'resume.stale');
    const r = sourceRun();
    // The status a read may see while Archon's state write is still on its way: the run exactly as it was before the
    // resume. The stand-in answers one status read with it, after the supervisor wrote its exit line.
    fs.writeFileSync(path.join(STATE, 'get.stale'), JSON.stringify(state().runs.find((x) => x.id === r.run)));
    // The supervisor's spend poll is not this case's subject and must not take the stale read.
    const result = await recover('resume', r.run, { timing: { ...FAST, spendMs: 60000 } });
    assert.ok(result.started, result.error);
    assert.deepEqual([result.started.mode, result.started.status], ['resume', 'completed']);
    assert.deepEqual(attempts(r.run).map((x) => [x.attempt, x.state]), [[1, 'starting'], [1, 'started']]);
    assert.equal(fs.existsSync(path.join(r.wt, 'uncommitted.txt')), true, 'the worktree and its uncommitted file are kept');
  });

  test('a run whose resumed attempt stopped stays adoptable, and the adoption becomes its next attempt', async () => {
    await fresh();
    const r = sourceRun();
    const first = await recover('resume', r.run);
    assert.deepEqual([first.started.attempt, first.started.status], [1, 'running']);
    // The resumed attempt ends without a passing verdict and Archon reports the run failed again; its resume row stays a
    // started continuation, which must not be mistaken for an adoption.
    await within(() => fs.existsSync(path.join(STATE, 'resume.pid')), 'the resumed run pid record');
    const pid = JSON.parse(fs.readFileSync(path.join(STATE, 'resume.pid'), 'utf8'));
    await endRecordedPid(pid.pid, pid.startTime, { graceMs: 0 });
    writeState(state().runs.map((x) => (x.id === r.run ? { ...x, status: 'failed', completed_at: '2026-11-10T03:00:00.000Z' } : x)));
    flag('adopt.completes');
    const adopted = await recover('adopt', r.run);
    assert.deepEqual([adopted.started.run, adopted.started.mode, adopted.started.attempt], [ADOPTED, 'adopt', 2]);
    await within(() => state().runs.find((x) => x.id === ADOPTED)?.status === 'completed', 'the adopted run to finish publishing');
    assert.deepEqual(attempts(r.run).map((x) => [x.attempt, x.state]), [[1, 'starting'], [1, 'started'], [2, 'starting'], [2, 'started']]);
    assert.equal(attempts(r.run).at(-1).continuedBy, ADOPTED);
    assert.equal(fs.existsSync(path.join(r.wt, 'uncommitted.txt')), true, 'the adoption kept the worktree and its uncommitted file');
    const check = await checkRun(p, r.run, 'claude:coord');
    assert.deepEqual([check.verdict, check.continuedBy, check.recorded], ['continued', ADOPTED, null]);
  });

  test('a check racing a failing recovery waits for the lock and records the failed attempt once', async () => {
    await fresh();
    flag('resume.keep');
    const r = sourceRun();
    const recovery = recover('resume', r.run);
    await within(() => attempts(r.run).some((x) => x.state === 'starting'), 'the starting row');
    const check = checkRun(p, r.run, 'claude:coord');
    const [rec, chk] = await Promise.all([recovery, check]);
    assert.match(rec.error, /was not accepted: Archon exited/);
    assert.equal(chk.status, 'failed', 'the check saw the settled run, not the starting one');
    // The supervisor now records the ended run itself, so whichever recorder takes the lock first, one receipt is written.
    assert.ok(chk.recorded?.receipts >= 1 || chk.recorded?.unchanged === true, JSON.stringify(chk.recorded));
    const record = JSON.parse(fs.readFileSync(path.join(r.art, 'run-record.json'), 'utf8'));
    assert.deepEqual([record.attempt, record.continuation.mode], [1, 'resume']);
    assert.deepEqual(attempts(r.run).map((x) => x.state), ['starting', 'failed'], 'the failed attempt and the check did not add each other');
    const again = await checkRun(p, r.run, 'claude:coord');
    assert.equal(again.recorded.unchanged, true);
  });

  test('two recoveries of one run started together cannot both start', async () => {
    await fresh();
    flag('resume.completes');
    const r = sourceRun();
    const settled = await Promise.allSettled([recover('resume', r.run), recover('resume', r.run)]);
    const started = settled.filter((s) => s.status === 'fulfilled' && s.value.started).map((s) => s.value.started);
    const refused = settled.filter((s) => s.status === 'rejected').map((s) => s.reason.message);
    assert.equal(started.length, 1, JSON.stringify(settled.map((s) => (s.status === 'fulfilled' ? s.value : String(s.reason)))));
    assert.equal(refused.length, 1);
    assert.match(refused[0], /--resume continues only a failed run|completed; there is no stopped work|still running/);
    assert.deepEqual(started[0].attempt, 1);
    assert.deepEqual(attempts(r.run).map((x) => [x.attempt, x.state]), [[1, 'starting'], [1, 'started']]);
    assert.equal(lastAttemptOf(p, r.run), 1);
  });

  // DH-1524: a resume appends to files that already exist, so the home's run-start marks may not move and a saved
  // listing of it would keep showing the run as failed once the home is unselected again.
  test("--resume removes the active engine home's saved listing before Archon starts and keeps the other homes'", async () => {
    await fresh();
    flag('resume.completes');
    const r = sourceRun();
    const listings = path.join(p, '.harness/engine-listings.json');
    const other = path.join(root, 'other-home');
    const entry = { marks: [], limit: 1000, listing: { runs: [{ id: r.run, status: 'failed' }], total: 1 } };
    fs.writeFileSync(listings, JSON.stringify({ [engineHome('test')]: entry, [other]: entry }));
    fs.writeFileSync(path.join(STATE, 'resume.copy'), listings);
    try {
      await recover('resume', r.run);
      await within(() => fs.existsSync(path.join(STATE, 'resume.copied')), 'the resumed Archon to copy the saved listings');
      assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(path.join(STATE, 'resume.copied'), 'utf8'))), [other], 'Archon starts after the entry is gone');
      assert.deepEqual(JSON.parse(fs.readFileSync(listings, 'utf8')), { [other]: entry });
    } finally { fs.rmSync(listings, { force: true }); }
  });
}

test('record-batch keeps each attempt of a run receipt and skips a repeated attempt', () => {
  const run = '00000000-0000-4000-8000-00000000f00d';
  const head = git(p, 'rev-parse', 'HEAD');
  const actor = { id: 'codex:w1', kind: 'agent', host: 'codex', session: 's-run', model: 'unknown' };
  const receipt = (attempt, verdict) => ({ task: 'DH-1', type: 'run', node: 'run', ...(attempt !== undefined && { attempt }), actor, role: 'coordinator', run, head, verdict });
  const dir = tmp();
  const batch = (name, receipts) => writeJsonFile(dir, name, { message: `record ${name}`, receipts });
  const recorded = () => {
    const history = task(p, ['history', '--task', 'DH-1', '--json']);
    return history.history.map((h) => JSON.parse(git(p, 'show', `${history.ledger}:${h.receipt}`))).filter((x) => x.type === 'run' && x.run === run);
  };
  // A legacy receipt without an attempt is attempt zero; a new attempt of the same run and node is recorded beside it.
  task(p, ['record-batch', '--file', batch('a.json', [receipt(undefined, 'blocked')]), '--as', 'codex:w1', '--json']);
  task(p, ['record-batch', '--file', batch('b.json', [receipt(1, 'blocked'), receipt(2, 'pass')]), '--as', 'codex:w1', '--json']);
  assert.deepEqual(recorded().map((x) => [x.attempt ?? 0, x.verdict]), [[0, 'blocked'], [1, 'blocked'], [2, 'pass']]);
  // Recording attempt 2 again with the same evidence adds nothing and leaves every earlier receipt in place.
  const repeated = task(p, ['record-batch', '--file', batch('c.json', [receipt(2, 'pass')]), '--as', 'codex:w1', '--json']);
  assert.equal(repeated.unchanged, true);
  assert.deepEqual(recorded().map((x) => x.attempt ?? 0), [0, 1, 2]);
});

// DH-1074: a launch on a private workflow route records the route's opaque key. A retry after the private remote was
// repointed at another repository refuses: no continuation starts, and nothing is delivered or recorded.
test('changed route on retry: a resume or check of a run bound to a private route refuses once its endpoint was repointed', async () => {
  await fresh();
  const privateRepo = path.join(root, 'private.git');
  const moved = path.join(root, 'moved.git');
  git(root, 'init', '-q', '--bare', '-b', 'main', privateRepo);
  git(p, 'fetch', '-q', 'origin');
  // The private remote holds the same ledger and task branch; the project now routes to it.
  git(p, 'remote', 'add', 'hb-private', privateRepo);
  git(p, 'push', '-q', 'hb-private', 'refs/remotes/origin/main:refs/heads/main', 'refs/remotes/origin/hb/backlog:refs/heads/hb/backlog', 'refs/remotes/origin/hb/task/DH-1:refs/heads/hb/task/DH-1');
  const manifest = writeJsonFile(p, 'hornbook.json', { name: 'routing-fixture', version: '1.0.0', checks: 'none', workflowRemote: 'hb-private' });
  try {
    const bound = runRoute(p).key;
    assert.ok(bound);
    const r = sourceRun({ proofOver: { route: bound } });
    git(root, 'clone', '-q', '--bare', privateRepo, moved);
    git(p, 'remote', 'set-url', 'hb-private', moved);
    assert.notEqual(runRoute(p).key, bound, 'the repointed endpoint is another route');
    const tips = () => [privateRepo, moved].map((repo) => git(repo, 'for-each-ref', '--format=%(refname) %(objectname)', 'refs/heads'));
    const before = { tips: tips(), journal: fs.readFileSync(journalFile, 'utf8'), wt: uncommitted(r.wt) };
    await assert.rejects(recover('resume', r.run), /workflow route changed since the run was launched/);
    await assert.rejects(recover('adopt', r.run), /workflow route changed since the run was launched/);
    assert.equal(calls('resume').length + calls('run').length, 0, 'Archon was never started');
    const check = await checkRun(p, r.run, 'claude:coord');
    assert.match(check.recorded?.refused ?? '', /workflow route changed since the run was launched.*nothing was delivered or recorded/);
    assert.equal(check.recorded.delivery, undefined);
    assert.deepEqual({ tips: tips(), journal: fs.readFileSync(journalFile, 'utf8').split('\n').filter((l) => !l.includes('"verdict"')).join('\n'), wt: uncommitted(r.wt) },
      { ...before, journal: before.journal.split('\n').filter((l) => !l.includes('"verdict"')).join('\n') }, 'no branch, ledger, attempt or worktree change');
  } finally {
    fs.rmSync(manifest);
    git(p, 'remote', 'remove', 'hb-private');
  }
});

test('a released claim cannot be continued, and recovery does not create one', async () => {
  await fresh();
  const r = sourceRun();
  task(p, ['release', 'DH-1', '--reason', 'stop'], { as: 'codex:w1' });
  await assert.rejects(recover('resume', r.run), /DH-1 is not claimed; recovery does not create or transfer a claim/);
  assert.equal(attempts(r.run).length, 0);
  assert.equal(calls('resume').length, 0);
});

// DH-2173: before each case fresh() ends the processes earlier cases recorded and clears their record locks at once, and a
// lock that another live process keeps fails one case and then fails the next at once instead of waiting for it again.
describe('fresh() clears the record locks earlier cases left', () => {
  const RECORD = 'refs/hb/record/00000000-0000-4000-8000-0000000000fe';
  // The holder blob in the form withRecordLock in src/verdict-recording.mjs writes it.
  const plant = (pid) => {
    const sha = spawnSync('git', ['hash-object', '-w', '--stdin'], { cwd: p, encoding: 'utf8', windowsHide: true, input: `${JSON.stringify({ host: os.hostname(), pid, token: 't', at: new Date().toISOString() })}\n` }).stdout.trim();
    git(p, 'update-ref', RECORD, sha);
  };
  const held = () => git(p, 'for-each-ref', '--format=%(refname)', 'refs/hb/record');
  const drop = () => { try { git(p, 'update-ref', '-d', RECORD); } catch { /* gone already */ } };
  // A live process that holds nothing itself; given a file, it records its own pid and start time there as a supervisor does.
  const holder = (file) => spawn(process.execPath, ['-e', `const [file] = process.argv.slice(1);
if (file) import(${JSON.stringify(HELPER)}).then(({ startTimeOf }) => require('fs').writeFileSync(file, JSON.stringify({ pid: process.pid, startTime: startTimeOf(process.pid) })));
setInterval(() => {}, 60000);`, ...(file ? [file] : [])], { stdio: 'ignore', windowsHide: true, env: { ...process.env, NODE_OPTIONS: '' } });
  const running = (pid) => { try { process.kill(pid, 0); return true; } catch (err) { return err.code !== 'ESRCH'; } };
  const end = async (child) => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    const exited = once(child, 'exit');
    child.kill('SIGKILL');
    await exited;
  };

  test('a lock whose holder has ended is cleared at once, with the git lock files it left', async () => {
    await fresh();
    const locks = [`${RECORD}.lock`, 'packed-refs.lock'].map((f) => path.join(p, '.git', f));
    try {
      plant(DEAD_PID);
      for (const f of locks) fs.writeFileSync(f, '');
      await fresh({ waitMs: 0 });
      assert.equal(held(), '');
      assert.deepEqual(locks.filter((f) => fs.existsSync(f)), []);
    } finally { for (const f of locks) fs.rmSync(f, { force: true }); drop(); }
  });

  test('a lock held by a process an earlier case recorded is cleared once fresh() has ended that process', async () => {
    await fresh();
    const file = path.join(STATE, 'supervisor-holder.pid');
    const child = holder(file);
    try {
      await within(() => { try { return JSON.parse(fs.readFileSync(file, 'utf8')).pid === child.pid; } catch { return false; } }, 'the holder to record itself');
      plant(child.pid);
      await fresh({ waitMs: 0 });
      assert.equal(running(child.pid), false, 'the recorded holder was ended');
      assert.equal(held(), '');
    } finally { await end(child); drop(); }
  });

  test('a lock another live process keeps fails one case, and the next case fails at once naming the earlier wait', async () => {
    await fresh();
    const child = holder();
    try {
      plant(child.pid);
      await assert.rejects(fresh({ waitMs: 0 }), new RegExp(`process ${child.pid}\\b`));
      await assert.rejects(fresh(), (err) => {
        assert.match(err.message, new RegExp(`process ${child.pid}\\b`));
        assert.match(err.message, /an earlier fresh\(\) already waited for it and failed: record lock still held/);
        return true;
      });
      assert.equal(running(child.pid), true, 'a holder no case recorded is left running');
    } finally { await end(child); }
    // Once that holder has ended, the next fresh() clears its lock as usual, so the cases after this one start clean.
    await fresh({ waitMs: 0 });
    assert.equal(held(), '');
  });
});
