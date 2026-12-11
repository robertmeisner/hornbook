// DH-32: hb run --check runs the retrospective with a stand-in Archon, and a refused run start is recorded.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { BRIEF_POINTER, checkRun as recheckRun, checkTaskBranch, filingTimeout, preflightRun, runWorkflow, verifyRun, withRecordLock } from '../src/archon.mjs';
import { launchDetached } from '../src/detach.mjs';
import { afterRun, recordSteps, underRecordLockSync } from '../src/retrospect.mjs';
import { treeHash, walk, writeJson } from '../src/util.mjs';
import { importHost } from '../src/host.mjs';
import { HB, MIN, RUN, archon, calls, checkRun, git, node, project, stage, useArchon } from './run-retrospective-helpers.mjs';

test('groom run summaries show red baseline checks without blocking', () => {
  for (const json of [false, true]) {
    const fixture = stage({ workflow: 'hornbook-groom', seed: false });
    const dir = path.join(fixture.artifacts, 'groom-baseline');
    fs.mkdirSync(dir);
    const log = path.join(dir, '0123456789abcdef.log');
    fs.writeFileSync(log, 'failed');
    const hash = (f) => createHash('sha256').update(fs.readFileSync(f)).digest('hex');
    const manifest = path.join(dir, 'results.json');
    writeJson(manifest, { contract: { project: fs.realpathSync(path.dirname(fixture.artifacts)), baseline: 'abc' }, checks: [{ name: 'test', exitCode: 1, log: path.basename(log), sha256: hash(log) }] });
    const detail = JSON.parse(fs.readFileSync(fixture.detail));
    detail.nodes.push({ ...node('baseline-check', 'completed', 1, 0), outputPreview: `baseline evidence ${hash(manifest)}` });
    writeJson(fixture.detail, detail);
    const args = [HB, 'run', '--check', RUN, '--as', 'claude:tester', '--project', fixture.p, ...(json ? ['--json'] : [])];
    const res = spawnSync(process.execPath, args, { cwd: fixture.p, encoding: 'utf8', env: { ...process.env, ...archon(), HB_TEST_DETAIL: fixture.detail, HB_ACTOR: '' }, windowsHide: true });
    const summary = JSON.parse(res.stdout);
    assert.equal(summary.verdict, 'passed', JSON.stringify(summary.problems));
    assert.deepEqual(summary.baselineFailures.map((x) => x.name), ['test']);
    assert.deepEqual(summary.problems, []);
  }
});

test('a blocked run from the CLI keeps its blocked verdict and exit status when the task script exits 1, and the failure is printed', () => {
  const failing = checkRun(stage({ improvement: { retrospective: 'always', file_to: 'project' }, stub: { improvement: 'exit1' }, gate: 'failed' }));
  const fixture = stage({ improvement: { retrospective: 'always', file_to: 'project' }, gate: 'failed', taskGates: ['verify', 'final-gate'], extraNodes: [node('verify', 'failed', 1, 0)] });
  writeJson(path.join(fixture.artifacts, 'failure-source.json'), { step: 'verify', file: 'checks.json' });
  writeJson(path.join(fixture.artifacts, 'checks.json'), [{ name: 'test', exitCode: 1, log: '/saved/check.log', failureDetail: 'failing test: a late failure' }]);
  const working = checkRun(fixture, { CHANGED_CREDENTIAL: 'new environment' });
  assert.deepEqual(JSON.parse(working.stdout).failedChecks, ['check test failed (log: /saved/check.log): failing test: a late failure']);
  assert.equal(JSON.parse(failing.stdout).verdict, 'blocked', failing.stderr);
  assert.equal(failing.status, working.status, failing.stderr);
  assert.ok(failing.status !== 0);
  assert.match(failing.stderr, /retrospective: failed:/);
  assert.match(JSON.parse(working.stdout).retrospective.line, /^retrospective: /);
  assert.ok(!/retrospective: failed:/.test(working.stderr));
});

test('hb run --check writes retrospective.json and prints the summary field; a task script that exits 1 changes neither verdict nor exit code', () => {
  // The fixture is not a git checkout, so this passed task run's delivery is refused and both runs exit 1 alike; the claim
  // is that a failing retrospective leaves that exit code as it is.
  const { p, artifacts, detail } = stage({ improvement: { retrospective: 'always', file_to: 'project' }, stub: { improvement: 'exit1' } });
  const res = checkRun({ p, detail });
  const filed = checkRun(stage({ improvement: { retrospective: 'always', file_to: 'project' } }));
  assert.equal(filed.status, res.status, res.stderr);
  assert.match(JSON.parse(filed.stdout).retrospective.line, /^retrospective: 1 finding\(s\): slow-step:hornbook-task:implement; filed DH-9 for slow-step:hornbook-task:implement$/);
  const summary = JSON.parse(res.stdout);
  assert.equal(summary.verdict, 'passed');
  assert.match(summary.retrospective.line, /^retrospective: failed: slow-step:hornbook-task:implement: task improvement: task: refused by the stub/);
  assert.deepEqual(summary.retrospective.findings.map((f) => f.cause), ['slow-step:hornbook-task:implement']);
  assert.ok(res.stderr.includes(summary.retrospective.line));
  const saved = JSON.parse(fs.readFileSync(path.join(artifacts, 'retrospective.json'), 'utf8'));
  assert.equal(saved.line, summary.retrospective.line);
  // The retrospective called the task script as the host, with both runs as evidence.
  const args = calls(p).find((a) => a[0] === 'improvement');
  assert.equal(args[0], 'improvement');
  assert.equal(args[args.indexOf('--run') + 1], `old-2,${RUN}`);
  assert.equal(args[args.indexOf('--as') + 1], 'hb:retrospective');
});

test('a passed run exits 0 whether or not its task script exits 1, and the failure is printed (the exit-0 proof for AC 13)', () => {
  // A passed run of a workflow other than hornbook-task delivers no task branch, so the stand-in is the only thing that differs.
  const passed = (stub) => stage({ workflow: 'harness-check', improvement: { retrospective: 'always', file_to: 'project' }, stub });
  const failing = checkRun(passed({ improvement: 'exit1' }));
  const working = checkRun(passed({ improvement: { filed: true, task: 'DH-9' } }));
  assert.equal(JSON.parse(working.stdout).verdict, 'passed', working.stderr);
  assert.equal(JSON.parse(failing.stdout).verdict, 'passed', failing.stderr);
  assert.equal(working.status, 0, working.stderr);
  assert.equal(failing.status, 0, failing.stderr);
  assert.match(failing.stderr, /retrospective: failed: slow-step:harness-check:implement: task improvement: task: refused by the stub/);
});

test('upstream writes its draft from the check alone: upstream starts no task script, and both starts the one that files', () => {
  // The retrospective opens no connection itself; the task script's ledger write is the only step that can reach the network,
  // and it is started only for project or both. The stub logs every call, the run's own ledger writes included, so the filing
  // calls are those whose first argument is improvement.
  const filings = (p) => calls(p).filter((a) => a[0] === 'improvement');
  const up = stage({ improvement: { retrospective: 'always', file_to: 'upstream' } });
  const res = JSON.parse(checkRun(up).stdout);
  assert.deepEqual(res.retrospective.upstream.map((f) => path.basename(f)), ['slow-step-hornbook-task-implement.md']);
  assert.ok(fs.existsSync(path.join(up.p, '.harness/upstream/slow-step-hornbook-task-implement.md')));
  assert.deepEqual(filings(up.p), []);
  const both = stage({ improvement: { retrospective: 'always', file_to: 'both' } });
  assert.equal(JSON.parse(checkRun(both).stdout).retrospective.filed.length, 1);
  assert.ok(fs.existsSync(path.join(both.p, '.harness/upstream/slow-step-hornbook-task-implement.md')));
  assert.equal(filings(both.p).length, 1);
});

test('a stalled task script ends its filing through the production filer: the bound is passed, the record lock is free during the call, and the verdict stands', async () => {
  // The process seam answers as a stopped call does (no exit status), so the filer's own check ends the filing. No process is
  // started and no clock runs; the test reads the timeout the filer passed.
  const s = stage({ workflow: 'harness-check', improvement: { retrospective: 'always', file_to: 'project' } });
  const seen = {};
  const filingExec = (cmd, args, opts) => {
    seen.timeout = opts.timeout;
    seen.task = args[1];
    try { execFileSync('git', ['rev-parse', '-q', '--verify', `refs/hb/record/${RUN}`], { cwd: s.p, stdio: 'ignore', windowsHide: true }); seen.lock = 'held'; } catch { seen.lock = 'free'; }
    return { ok: false, status: null, stdout: '', stderr: '' };
  };
  const restore = useArchon(s.detail);
  let out;
  try { out = await recheckRun(s.p, RUN, 'claude:tester', { filingExec }); } finally { restore(); }
  assert.equal(out.verdict, 'passed');
  assert.equal(seen.timeout, filingTimeout());
  assert.equal(seen.task, 'improvement', 'the seam saw the filing call, not a record call');
  assert.equal(seen.lock, 'free');
  assert.equal(out.retrospective.line, 'retrospective: failed: slow-step:harness-check:implement: task improvement: stopped before it finished');
});

test('a stopped task script ends the filing in the CLI too: the passed run keeps its verdict and exit status 0, and the stop is printed', { skip: (!!process.env.HB_TEST_BIN && 'fakes a process through a Node --require preload, which a compiled hb does not load') || (process.versions.bun && 'under Bun: the case stops hb\'s filing call through a NODE_OPTIONS preload, which Bun does not read (DH-1912)') }, () => {
  // The stand-in Archon's shim stops the filing call (no clock, no timer); the production filer and hb run's exit code do the rest.
  const s = stage({ workflow: 'harness-check', improvement: { retrospective: 'always', file_to: 'project' } });
  const stalled = checkRun(s, { HB_TEST_STOP_TASK: '1' });
  const summary = JSON.parse(stalled.stdout);
  assert.equal(summary.verdict, 'passed', stalled.stderr);
  assert.equal(stalled.status, 0, stalled.stderr);
  assert.equal(summary.retrospective.line, 'retrospective: failed: slow-step:harness-check:implement: task improvement: stopped before it finished');
  assert.ok(stalled.stderr.includes(summary.retrospective.line));
  assert.deepEqual(calls(s.p).filter((a) => a[0] === 'improvement'), []); // the stop came from the filer's process result, not the stub
});

test('the filing bound is the Jev timeout plus five minutes, or HB_RETRO_TIMEOUT_MS when it is set', () => {
  assert.equal(filingTimeout({}), 120_000 + 5 * MIN);
  assert.equal(filingTimeout({ HB_JEV_TIMEOUT_MS: '600000' }), 600_000 + 5 * MIN);
  assert.equal(filingTimeout({ HB_RETRO_TIMEOUT_MS: '3000' }), 3000);
  assert.throws(() => filingTimeout({ HB_RETRO_TIMEOUT_MS: '0' }), /HB_RETRO_TIMEOUT_MS must be a positive whole number/);
});


test('a blocked run keeps its verdict when the task script exits 1, and the failure is reported', async () => {
  const { p, detail } = stage({ improvement: { retrospective: 'always', file_to: 'project' }, stub: { improvement: 'exit1' }, gate: 'failed' });
  const restore = useArchon(detail);
  let out;
  try { out = await recheckRun(p, RUN, 'claude:tester'); } finally { restore(); }
  assert.equal(out.verdict, 'blocked');
  assert.match(out.retrospective.line, /^retrospective: failed: slow-step:hornbook-task:implement: task improvement: task: refused by the stub/);
});

// verifyRun against the stand-in Archon, in this process, then the retrospective with a recording task runner.
function verified(opts) {
  const { p, artifacts, detail } = stage({ seed: false, ...opts });
  const restore = useArchon(detail);
  try {
    const record = verifyRun(p, RUN, 'hornbook-task');
    underRecordLockSync(RUN, () => recordSteps(p, record)); // the real path writes the rows inside the lock, then calls afterRun
    return { p, artifacts, record, out: afterRun(p, { record, runTask: () => assert.fail('nothing is filed') }) };
  } finally { restore(); }
}

test('the release the run started on decides, not the project setting', () => {
  const off = verified({ improvement: { retrospective: 'off' }, projectSetting: { retrospective: 'always' } });
  assert.deepEqual(off.record.settings, { improvement: { retrospective: 'off', file_to: 'split', suggestions: 'keep' }, jev: false });
  assert.deepEqual(off.record.stepUsage.implement, { durationMs: 40 * MIN, inputTokens: 200_000, at: '2026-11-05T10:00:00.000Z' });
  assert.equal(off.out.line, 'retrospective: off');
  for (const f of ['steps.jsonl', 'friction.jsonl']) assert.ok(!fs.existsSync(path.join(off.p, '.harness', f)), f);
  assert.ok(!fs.existsSync(path.join(off.artifacts, 'retrospective.json')));
  const always = verified({ improvement: { retrospective: 'always' }, projectSetting: { retrospective: 'off' } });
  assert.match(always.out.line, /^retrospective: 0 finding\(s\)$/);
  assert.ok(fs.existsSync(path.join(always.p, '.harness/steps.jsonl')));
  assert.ok(fs.existsSync(path.join(always.artifacts, 'retrospective.json')));
  // A release without the setting uses blocked-only: steps are kept, a passing run gets no retrospective.json.
  const plain = verified({});
  assert.deepEqual(plain.record.settings.improvement, { retrospective: 'blocked-only', file_to: 'split', suggestions: 'keep' });
  assert.match(plain.out.line, /blocked-only/);
  assert.ok(fs.existsSync(path.join(plain.p, '.harness/steps.jsonl')));
  assert.ok(!fs.existsSync(path.join(plain.artifacts, 'retrospective.json')));
});

test('a run whose provenance names a release that is missing or does not match writes nothing, whatever the project setting', () => {
  // The baseline commit is valid, so each refusal below is the release check itself, not an unreadable baseline.
  const cases = [['rel-missing', 'is not installed in .harness/releases'], ['rel-tampered', 'does not match its content hash']];
  for (const [release, why] of cases) {
    const v = verified({ release, improvement: { retrospective: 'always' }, projectSetting: { retrospective: 'always' } });
    assert.equal(v.record.settings, null, release);
    assert.ok(v.record.problems.some((m) => m.includes(release)), release);
    assert.ok(v.record.problems.some((m) => m.includes(why)), `${release}: ${v.record.problems}`);
    assert.ok(!v.record.problems.some((m) => m.includes('baseline')), `${release}: ${v.record.problems}`);
    assert.equal(v.out.skipped, 'no-release', release);
    for (const f of ['steps.jsonl', 'friction.jsonl']) assert.ok(!fs.existsSync(path.join(v.p, '.harness', f)), `${release} ${f}`);
    assert.ok(!fs.existsSync(path.join(v.artifacts, 'retrospective.json')), release);
  }
});

// The stale history is built once per file and copied for each test; each copy points its origin at its own remote.
let staleRoot = null;
// Origin's task branch holds rel-old while main and the project hold rel-1, the active release.
function staleTemplate() {
  if (staleRoot) return staleRoot;
  const root = fs.mkdtempSync(path.join(TEST_TMP, 'run-retro-stale-base-'));
  const remote = path.join(root, 'remote.git');
  git(root, 'init', '-q', '--bare', '-b', 'main', remote);
  git(root, 'clone', '-q', remote, path.join(root, 'p'));
  const p = project(root, { retrospective: 'blocked-only', file_to: 'project' }, {
    show: { id: 'DH-1', version: 'f'.repeat(64), meta: { title: 'Stub', integration: '' }, sections: {},
      derived: { version: 'f'.repeat(64), claim: { actor: { id: 'claude:tester' } }, batchBaseline: null, gates: [{ into: 'IMPLEMENTING', ok: true }] } },
    improvement: { filed: true, task: 'DH-9' },
  });
  // Each git process costs about a second on a busy Windows machine, so the history is made in as few as possible.
  const commit = (release) => {
    writeJson(path.join(p, '.harness/ledger.json'), { release, files: {}, preexisting: {}, reused: {} });
    git(p, '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', '-c', 'core.autocrlf=false', 'commit', '-q', '-m', release, '--', '.harness/ledger.json');
  };
  git(p, 'add', '.harness/ledger.json');
  commit('rel-old');
  git(p, 'push', '-q', 'origin', 'HEAD:main', 'HEAD:refs/heads/hb/task/DH-1');
  commit('rel-1');
  git(p, 'push', '-q', 'origin', 'HEAD:main');
  staleRoot = root;
  return root;
}

// A project for one test: a copy of the stale history, with its origin pointed at the copy's own remote.
function staleProject() {
  const root = fs.mkdtempSync(path.join(TEST_TMP, 'run-retro-stale-'));
  fs.cpSync(staleTemplate(), root, { recursive: true });
  const p = path.join(root, 'p');
  git(p, 'remote', 'set-url', 'origin', path.join(root, 'remote.git'));
  return p;
}

const thrown = async (fn) => { try { await fn(); } catch (e) { return e; } assert.fail('expected a refusal'); };

test('preflight refusals carry their code and runWorkflow records them, rethrowing the same message', async () => {
  const p = staleProject();
  const opts = { task: 'DH-1', actor: 'claude:tester' };
  assert.equal((await thrown(() => preflightRun(p, 'hornbook-task', '', { task: 'DH-1' }))).refusal, 'actor-missing');
  assert.equal((await thrown(() => preflightRun(p, 'hornbook-groom', 'x'.repeat(24001), {}))).refusal, 'message-too-long');
  // One earlier stale-branch refusal is on record, so this one is the second and files an idea.
  const earlier = { kind: 'refusal', cause: 'refusal:stale-task-branch', evidence: 'DH-1@2026-11-05T09:00:00.000Z', at: '2026-11-05T09:00:00.000Z', detail: 'earlier' };
  fs.writeFileSync(path.join(p, '.harness/friction.jsonl'), `${JSON.stringify(earlier)}\n`);
  // runWorkflow rethrows the preflight error itself: today's message, tagged with its code.
  const stale = await thrown(() => runWorkflow(p, 'hornbook-task', '', opts));
  assert.equal(stale.refusal, 'stale-task-branch');
  assert.match(stale.message, /^origin's hb\/task\/DH-1 holds harness rel-old, but this project's active harness is rel-1; the run's provenance check would fail\.\n/);
  const events = fs.readFileSync(path.join(p, '.harness/friction.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.deepEqual(events.map((e) => [e.kind, e.cause]), [['refusal', 'refusal:stale-task-branch'], ['refusal', 'refusal:stale-task-branch'], ['filed', 'refusal:stale-task-branch']]);
  assert.equal(events[1].detail, stale.message.split('\n')[0]);
  const filed = calls(p).filter((a) => a[0] === 'improvement');
  assert.equal(filed.length, 1);
  assert.equal(filed[0][filed[0].indexOf('--cause') + 1], 'refusal:stale-task-branch');
  // An unclaimed task is refused without recording caller friction.
  writeJson(path.join(p, '.harness/stub.json'), { show: { id: 'DH-1', version: 'f'.repeat(64), derived: { version: 'f'.repeat(64), claim: null } }, improvement: { filed: true, task: 'DH-9' } });
  const unclaimed = await thrown(() => runWorkflow(p, 'hornbook-task', '', opts));
  assert.equal(unclaimed.refusal, 'claim-missing');
  assert.equal(unclaimed.message, `DH-1 must be claimed by claude:tester before a run (claim: none)\n${BRIEF_POINTER}`);
  assert.ok(!fs.readFileSync(path.join(p, '.harness/friction.jsonl'), 'utf8').includes('refusal:claim-missing'));
});

test('a run whose active release has no release.json throws the read error untagged and records nothing', async () => {
  const p = staleProject();
  fs.rmSync(path.join(p, '.harness/releases/rel-1/release.json'));
  const err = await thrown(() => runWorkflow(p, 'hornbook-groom', 'x', {}));
  assert.equal(err.refusal, undefined);
  assert.match(err.message, /^ENOENT: .*release.json/);
  assert.ok(!fs.existsSync(path.join(p, '.harness/friction.jsonl')));
});

test('checkTaskBranch tags only its release-mismatch refusal: a project with no active harness throws untagged', () => {
  // No active release: the first check throws before any git call, so the refusal carries no code.
  const p = fs.mkdtempSync(path.join(TEST_TMP, 'untagged-'));
  let err = null;
  try { checkTaskBranch(p, 'DH-1'); } catch (e) { err = e; }
  assert.equal(err?.message, 'no active harness in this project');
  assert.equal(err.refusal, undefined);
});

test('a refused detached start records nothing and starts no run', async () => {
  const p = staleProject();
  const err = await thrown(() => launchDetached(p, 'hornbook-task', '', { task: 'DH-1' }));
  assert.equal(err.refusal, 'actor-missing');
  assert.equal(err.message, `name who runs this with --as <host>:<name> (or set HB_ACTOR); a --task run records its receipts as that actor\n${BRIEF_POINTER}`);
  assert.ok(!fs.existsSync(path.join(p, '.harness/friction.jsonl')));
  assert.deepEqual(calls(p), []);
  assert.deepEqual(fs.readdirSync(path.join(p, '.harness')).filter((f) => f.startsWith('last-run-')), []);
});

test('hb run --wait prints the retrospective line, matching the summary field, after the run is checked', () => {
  const s = stage({ improvement: { retrospective: 'always', file_to: 'project' }, gate: 'skipped', taskGates: ['verify', 'final-gate'], extraNodes: [node('verify', 'failed', 1, 0)] });
  writeJson(path.join(s.artifacts, 'failure-source.json'), { step: 'verify', file: 'checks.json' });
  writeJson(path.join(s.artifacts, 'checks.json'), [{ name: 'test', exitCode: 1, log: '/saved/check.log', failureDetail: 'failing test: a late failure' }]);
  const res = spawnSync(process.execPath, [HB, 'run', '--wait', RUN, '--as', 'claude:tester', '--project', s.p], {
    cwd: s.p, encoding: 'utf8', env: { ...process.env, ...archon(), HB_TEST_DETAIL: s.detail, HB_ACTOR: '' }, windowsHide: true,
  });
  const summary = JSON.parse(res.stdout);
  assert.match(summary.retrospective.line, /^retrospective: 1 finding\(s\): slow-step:hornbook-task:implement; filed DH-9/);
  assert.deepEqual(summary.failedChecks, ['check test failed (log: /saved/check.log): failing test: a late failure']);
  // Waiting may print other lines first, so the check is for a line of its own that matches the summary.
  const lines = res.stderr.split('\n').filter((l) => l.startsWith('retrospective:'));
  assert.deepEqual(lines, [summary.retrospective.line], res.stderr);
});

// The nodes of one run's step rows, sorted, so a duplicate row shows as a repeated node.
const runRows = (p) => (fs.existsSync(path.join(p, '.harness/steps.jsonl')) ? fs.readFileSync(path.join(p, '.harness/steps.jsonl'), 'utf8').trim().split('\n')
  .map((l) => JSON.parse(l)).filter((r) => r.run === RUN).map((r) => r.node).sort() : []);

test('the real check path writes step rows only under the record lock: a row written outside it is refused, and checks in turn add each row once', async () => {
  const s = stage({ workflow: 'harness-check', improvement: { retrospective: 'always', file_to: 'project' }, seed: false });
  const restore = useArchon(s.detail);
  const outs = [];
  try {
    const record = verifyRun(s.p, RUN, 'harness-check');
    // The one writer refuses a row outside the lock, so nothing can be written there.
    assert.throws(() => recordSteps(s.p, record), /steps are written only under the record lock/);
    assert.deepEqual(runRows(s.p), []);
    // The rows start absent. The real check path writes them inside the lock; a second check finds them and adds nothing.
    outs.push(await recheckRun(s.p, RUN, 'claude:tester'));
    assert.deepEqual(runRows(s.p), ['final-gate', 'implement']);
    outs.push(await recheckRun(s.p, RUN, 'claude:tester'));
  } finally { restore(); }
  assert.deepEqual(outs.map((o) => o.verdict), ['passed', 'passed']);
  // A row refused outside the lock would surface here as the retrospective failure, so none may be reported.
  for (const o of outs) assert.ok(!o.retrospective.line.startsWith('retrospective: failed:'), o.retrospective.line);
  assert.deepEqual(runRows(s.p), ['final-gate', 'implement']);
});

test('a step row that cannot be written is reported as the retrospective failure; the run keeps its verdict and exit status', () => {
  const s = stage({ workflow: 'harness-check', improvement: { retrospective: 'always', file_to: 'project' }, seed: false });
  // steps.jsonl is a folder, so reading it fails: the write can neither be read back nor appended.
  fs.mkdirSync(path.join(s.p, '.harness/steps.jsonl'));
  const res = checkRun(s);
  assert.equal(res.status, 0, res.stderr);
  const summary = JSON.parse(res.stdout);
  assert.equal(summary.verdict, 'passed');
  assert.match(summary.retrospective.line, /^retrospective: failed: /);
  assert.ok(res.stderr.includes(summary.retrospective.line));
});

test('a run whose starting release cannot be read writes no step rows, through a check as well', async () => {
  for (const release of ['rel-missing', 'rel-tampered']) {
    const s = stage({ workflow: 'harness-check', release, improvement: { retrospective: 'always', file_to: 'project' }, seed: false });
    const restore = useArchon(s.detail);
    let out;
    try { out = await recheckRun(s.p, RUN, 'claude:tester'); } finally { restore(); }
    assert.equal(out.retrospective.skipped, 'no-release', release);
    assert.deepEqual(runRows(s.p), [], release);
    assert.ok(!fs.existsSync(path.join(s.artifacts, 'retrospective.json')), release);
  }
});

// Starts one hb run --check of the staged run as its own process. HB_RETRO_HOLD is removed unless the env names it.
function startCheck(s, env = {}, hb = HB) {
  const vars = { ...process.env, ...archon(), HB_TEST_DETAIL: s.detail, HB_ACTOR: '' };
  delete vars.HB_RETRO_HOLD;
  const child = spawn(process.execPath, [hb, 'run', '--check', RUN, '--as', 'claude:tester', '--project', s.p], {
    cwd: s.p, env: { ...vars, ...env }, stdio: [env.HB_RETRO_HOLD ? 'pipe' : 'ignore', 'pipe', 'pipe'], windowsHide: true,
  });
  child.stdin?.on('error', () => {});
  const run = { child, stdout: '', stderr: '', done: false, status: null, events: new EventEmitter() };
  child.stdout.on('data', (d) => { run.stdout += d; });
  child.stderr.on('data', (d) => { run.stderr += d; run.events.emit('change'); });
  run.exited = new Promise((resolve) => child.on('close', (code) => { run.done = true; run.status = code; run.events.emit('change'); resolve(); }));
  return run;
}

// Resolves once the process's stderr matches re; rejects if the process ends first. Each wait is driven by an event.
function stderrMatches(run, re) {
  return new Promise((resolve, reject) => {
    const look = () => {
      if (re.test(run.stderr)) { run.events.off('change', look); resolve(); } else if (run.done) {
        run.events.off('change', look);
        reject(new Error(`exited with ${run.status} before ${re}: ${run.stderr}`));
      }
    };
    run.events.on('change', look);
    look();
  });
}

const holdsRecordLock = (p) => { try { git(p, 'rev-parse', '-q', '--verify', `refs/hb/record/${RUN}`); return true; } catch { return false; } };

// The same code with withRecordLock returning at once. Built once per file; the signature must match, so a changed
// signature fails here instead of silently testing the real lock.
let unlocked = null;
function unlockedHb() {
  if (unlocked) return unlocked;
  const root = fs.mkdtempSync(path.join(TEST_TMP, 'run-retro-unlocked-'));
  const repo = path.resolve(import.meta.dirname, '..');
  for (const d of ['bin', 'src', 'components', 'profiles', 'model-sets']) fs.cpSync(path.join(repo, d), path.join(root, d), { recursive: true });
  fs.copyFileSync(path.join(repo, 'package.json'), path.join(root, 'package.json'));
  fs.copyFileSync(path.join(repo, 'hornbook.json'), path.join(root, 'harness.json'));
  const file = path.join(root, 'src/archon.mjs');
  const src = fs.readFileSync(file, 'utf8');
  const head = 'export async function withRecordLock(project, runId, fn, { waitMs = 60000, patient = null, patientMs = PATIENT_MS, pollMs = 250, say = (m) => console.error(m) } = {}) {\n';
  assert.ok(src.includes(head), 'withRecordLock has the signature this copy expects');
  fs.writeFileSync(file, src.replace(head, `${head}  return underRecordLock(runId, fn);\n`));
  const files = walk(root).filter((f) => /^(bin|src|components\/backlog\/lib)\/|^package\.json$/.test(f));
  const builder = { hostFingerprint: treeHash(root, files) };
  importHost(root, builder, { HB_HOME: archon().HB_HOME });
  unlocked = { hb: path.join(root, 'bin/hb.mjs'), builder };
  return unlocked;
}

// Check A is held at the seam while it holds the record lock; check B starts and must wait for that lock. Then A is released.
async function raceChecks(s, hb) {
  const a = startCheck(s, { HB_RETRO_HOLD: 'steps' }, hb);
  let b = null;
  try {
    await stderrMatches(a, /hold: steps/);
    b = startCheck(s, {}, hb);
    await stderrMatches(b, /waiting for the record lock of run/);
    assert.ok(holdsRecordLock(s.p), 'the first check holds the record lock at the seam');
    assert.deepEqual(runRows(s.p), [], 'the second check has written no rows while the first holds the lock');
  } finally {
    a.child.stdin.end('\n');
    await Promise.all([a, b].filter(Boolean).map((r) => r.exited));
  }
  assert.equal(a.status, 0, a.stderr);
  assert.equal(b.status, 0, b.stderr);
  for (const r of [a, b]) {
    assert.equal(JSON.parse(r.stdout).verdict, 'passed', r.stderr);
    assert.ok(!/retrospective: failed:/.test(r.stderr), r.stderr);
  }
  assert.deepEqual(runRows(s.p), ['final-gate', 'implement']);
}

test('two real checks of one run share the record lock: the second waits while the first writes its rows, and each row is written once', async () => {
  await raceChecks(stage({ workflow: 'harness-check', improvement: { retrospective: 'always', file_to: 'project' }, seed: false }), HB);
});

test('the same two checks without the record lock race: the second writes while the first holds, so the lock is what the test above relies on', async () => {
  const unlocked = unlockedHb();
  await assert.rejects(raceChecks(stage({ workflow: 'harness-check', improvement: { retrospective: 'always', file_to: 'project' }, seed: false, builder: unlocked.builder }), unlocked.hb),
    /before \/waiting for the record lock of run\//);
});

test('a release built before the settings file is judged by its Jev marker: its verified run files through Jev', () => {
  const s = stage({ seed: false, legacy: true, gate: 'failed' });
  fs.writeFileSync(path.join(s.p, '.harness/friction.jsonl'), `${JSON.stringify({ kind: 'run', cause: 'final-gate-failed', evidence: 'old-1', at: '2026-11-03T00:00:00.000Z', detail: 'older' })}\n`);
  const restore = useArchon(s.detail);
  let record;
  try { record = verifyRun(s.p, RUN, 'hornbook-task'); } finally { restore(); }
  assert.deepEqual(record.settings, { improvement: { retrospective: 'blocked-only', file_to: 'split', suggestions: 'keep' }, jev: true }, record.problems.join('; '));
  record.provenance = { ...record.provenance, task: 'Backlog task DH-7 version' };
  const calls = [];
  const out = afterRun(s.p, { record, runTask: (args) => { calls.push(args); return { filed: true, task: 'DH-9' }; } });
  assert.equal(calls.length, 1);
  assert.equal(calls[0][calls[0].indexOf('--source-task') + 1], 'DH-7');
  assert.match(calls[0][calls[0].indexOf('--run') + 1], /old-1/);
  assert.ok(calls[0].includes('--judge'), calls[0].join(' '));
  assert.match(out.line, /filed DH-9 for final-gate-failed/);
});
