// DH-32: hb run --check runs the retrospective with a stand-in Archon, and a refused run start is recorded.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { preflightRun, runWorkflow } from '../src/archon.mjs';
import { treeHash, writeJson } from '../src/util.mjs';

const HB = path.resolve(import.meta.dirname, '../bin/hb.mjs');
const RUN = '0a1b2c3d-0000-4000-8000-000000000001';
const MIN = 60_000;
const platform = `${process.platform}-${process.arch}`;
const exe = path.basename(process.execPath);

// The stand-in task script: logs each call and answers improvement from .harness/stub.json; exit 1 when it says so.
const TASK_STUB = `import fs from 'node:fs';
const stub = JSON.parse(fs.readFileSync(new URL('../stub.json', import.meta.url), 'utf8'));
fs.appendFileSync(new URL('../calls.jsonl', import.meta.url), JSON.stringify(process.argv.slice(2)) + '\\n');
const answer = stub[process.argv[2]];
if (answer === 'exit1') { process.stderr.write('task: refused by the stub\\n'); process.exit(1); }
process.stdout.write(JSON.stringify(answer ?? {}));
`;

// A project with an installed release whose content hash matches its folder, and the stand-in task script.
function project(root, improvement, stub) {
  const p = path.join(root, 'p');
  const dir = path.join(p, '.harness/releases/rel-1');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'marker.txt'), 'x\n');
  writeJson(path.join(dir, 'release.json'), {
    id: 'rel-1', content: treeHash(dir), gates: { 'harness-task': ['final-gate'] }, improvement, jev: false,
    tools: { archon: { version: 'test', bin: { [platform]: exe } } },
  });
  writeJson(path.join(p, '.harness/active.json'), { release: 'rel-1', history: [] });
  writeJson(path.join(p, '.harness/ledger.json'), { release: 'rel-1', files: {}, preexisting: {}, reused: {} });
  fs.mkdirSync(path.join(p, '.harness/bin'), { recursive: true });
  fs.writeFileSync(path.join(p, '.harness/bin/task.mjs'), TASK_STUB);
  writeJson(path.join(p, '.harness/stub.json'), stub);
  return p;
}
const calls = (p) => (fs.existsSync(path.join(p, '.harness/calls.jsonl')) ? fs.readFileSync(path.join(p, '.harness/calls.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : []);

// One copied node binary is the stand-in Archon for every check; its --require shim prints each project's run detail.
let home;
function archonHome() {
  if (home) return home;
  home = fs.mkdtempSync(path.join(TEST_TMP, 'run-retro-home-'));
  const tool = path.join(home, '.dev-harness/tools/archon/test', exe);
  fs.mkdirSync(path.dirname(tool), { recursive: true });
  fs.copyFileSync(process.execPath, tool);
  return home;
}

// hb run --check against the stand-in Archon.
function check({ improvement, stub = { improvement: { filed: true, task: 'DH-9' } }, implementMs = 40 * MIN, gate = 'completed', seed = true, projectSetting } = {}) {
  const root = fs.mkdtempSync(path.join(TEST_TMP, 'run-retro-'));
  const p = project(root, improvement, stub);
  if (projectSetting) writeJson(path.join(p, 'harness.json'), { name: 'p', version: '1.0.0', improvement: projectSetting });
  const wt = path.join(root, 'wt');
  fs.mkdirSync(wt);
  const artifacts = path.join(root, 'artifacts/runs', RUN);
  fs.mkdirSync(artifacts, { recursive: true });
  const node = (nodeId, state, durationMs, input) => ({ nodeId, state, durationMs, startedAt: '2026-11-05T10:00:00.000Z', outputPreview: `${nodeId} done`,
    execution: { node: { kind: 'agent' }, spend: { tokens: { source: 'provider', value: { input, output: 10 } } } } });
  const detail = path.join(root, 'detail.json');
  writeJson(detail, {
    status: 'completed', workflow_name: 'harness-task', user_message: 'Backlog task DH-1 v', working_path: wt, transcript_path: path.join(root, 'logs', `${RUN}.jsonl`),
    started_at: '2026-11-05T10:00:00.000Z', completed_at: '2026-11-05T11:00:00.000Z',
    nodes: [node('implement', 'completed', implementMs, 200_000), node('final-gate', gate, 1000, 0)],
  });
  if (seed) {
    // Three earlier implement steps of 10 minutes, and one earlier run that saw the same slow step.
    const rows = [0, 1, 2].map((i) => ({ run: `old-${i}`, workflow: 'harness-task', node: 'implement', durationMs: 10 * MIN, inputTokens: 200_000, at: `2026-11-0${i + 1}T00:00:00.000Z` }));
    fs.writeFileSync(path.join(p, '.harness/steps.jsonl'), rows.map((r) => `${JSON.stringify(r)}\n`).join(''));
    fs.writeFileSync(path.join(p, '.harness/friction.jsonl'), `${JSON.stringify({ kind: 'run', cause: 'slow-step:harness-task:implement', evidence: 'old-2', at: '2026-11-03T00:00:00.000Z', detail: '40 min' })}\n`);
  }
  const shim = path.join(root, 'shim.cjs');
  fs.writeFileSync(shim, `if (/[\\\\/]tools[\\\\/]archon[\\\\/]/.test(process.execPath)) {
  const fs = require('fs');
  const [sub] = process.argv.slice(2);
  fs.writeSync(1, sub === 'get' ? fs.readFileSync(${JSON.stringify(detail)}, 'utf8') : JSON.stringify({ runs: [] }));
  process.exit(0);
}`);
  const res = spawnSync(process.execPath, [HB, 'run', '--check', RUN, '--as', 'claude:tester', '--project', p], {
    cwd: p, encoding: 'utf8', env: { ...process.env, HB_HOME: archonHome(), NODE_OPTIONS: `--require="${shim.replaceAll('\\', '/')}"`, HB_ACTOR: '' },
  });
  let summary = null;
  try { summary = JSON.parse(res.stdout); } catch { /* reported by the assertion that reads it */ }
  return { p, artifacts, res, summary };
}

test('hb run --check writes retrospective.json, files a repeated cause and prints the summary field', () => {
  const { p, artifacts, res, summary } = check({ improvement: { retrospective: 'always', file_to: 'project' } });
  assert.equal(res.status, 0, res.stderr);
  assert.equal(summary.verdict, 'passed');
  assert.match(summary.retrospective.line, /^retrospective: 1 finding\(s\): slow-step:harness-task:implement; filed DH-9/);
  assert.deepEqual(summary.retrospective.filed, [{ cause: 'slow-step:harness-task:implement', task: 'DH-9' }]);
  assert.ok(res.stderr.includes(summary.retrospective.line));
  const saved = JSON.parse(fs.readFileSync(path.join(artifacts, 'retrospective.json'), 'utf8'));
  assert.equal(saved.line, summary.retrospective.line);
  const [args] = calls(p);
  assert.equal(args[0], 'improvement');
  assert.equal(args[args.indexOf('--run') + 1], `old-2,${RUN}`);
  assert.equal(args[args.indexOf('--as') + 1], 'hb:retrospective');
});

test('a task script that exits 1 leaves the verdict and exit code and prints retrospective: failed', () => {
  const passed = check({ improvement: { retrospective: 'always', file_to: 'project' }, stub: { improvement: 'exit1' } });
  assert.equal(passed.res.status, 0, passed.res.stderr);
  assert.equal(passed.summary.verdict, 'passed');
  assert.match(passed.res.stderr, /retrospective: failed: slow-step:harness-task:implement: task improvement: task: refused by the stub/);
  assert.ok(fs.existsSync(path.join(passed.artifacts, 'retrospective.json')));
  const blocked = check({ improvement: { retrospective: 'always', file_to: 'project' }, stub: { improvement: 'exit1' }, gate: 'failed' });
  assert.equal(blocked.res.status, 1);
  assert.equal(blocked.summary.verdict, 'blocked');
  assert.match(blocked.res.stderr, /retrospective: failed:/);
});

test('the release the run started on decides, not the project setting', () => {
  const off = check({ improvement: { retrospective: 'off' }, projectSetting: { retrospective: 'always' }, seed: false });
  assert.equal(off.res.status, 0, off.res.stderr);
  assert.equal(off.summary.retrospective.line, 'retrospective: off');
  for (const f of ['steps.jsonl', 'friction.jsonl']) assert.ok(!fs.existsSync(path.join(off.p, '.harness', f)), f);
  assert.ok(!fs.existsSync(path.join(off.artifacts, 'retrospective.json')));
  const always = check({ improvement: { retrospective: 'always' }, projectSetting: { retrospective: 'off' }, seed: false });
  assert.match(always.summary.retrospective.line, /^retrospective: 0 finding\(s\)$/);
  assert.ok(fs.existsSync(path.join(always.p, '.harness/steps.jsonl')));
  assert.ok(fs.existsSync(path.join(always.artifacts, 'retrospective.json')));
  // A release without the setting uses blocked-only: steps are kept, a passing run gets no retrospective.json.
  const plain = check({ seed: false });
  assert.equal(plain.summary.retrospective.skipped, undefined);
  assert.match(plain.summary.retrospective.line, /blocked-only/);
  assert.ok(fs.existsSync(path.join(plain.p, '.harness/steps.jsonl')));
  assert.ok(!fs.existsSync(path.join(plain.artifacts, 'retrospective.json')));
});

const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

// Origin's task branch holds rel-old while main and the project hold rel-1, the active release.
function staleProject() {
  const root = fs.mkdtempSync(path.join(TEST_TMP, 'run-retro-stale-'));
  const remote = path.join(root, 'remote.git');
  git(root, 'init', '-q', '--bare', '-b', 'main', remote);
  git(root, 'clone', '-q', remote, path.join(root, 'p'));
  const p = project(root, { retrospective: 'blocked-only', file_to: 'project' }, {
    status: { id: 'DH-1', claim: { actor: { id: 'claude:tester' } }, batchBaseline: null },
    show: { id: 'DH-1', version: 'f'.repeat(64), meta: { title: 'Stub', integration: '' }, sections: {} },
    improvement: { filed: true, task: 'DH-9' },
  });
  for (const [k, v] of [['user.name', 't'], ['user.email', 't@t'], ['commit.gpgsign', 'false'], ['core.autocrlf', 'false']]) git(p, 'config', k, v);
  const commitLedger = (release) => {
    writeJson(path.join(p, '.harness/ledger.json'), { release, files: {}, preexisting: {}, reused: {} });
    git(p, 'add', '.harness/ledger.json');
    git(p, 'commit', '-qm', release);
  };
  commitLedger('rel-old');
  git(p, 'push', '-q', 'origin', 'HEAD:main', 'HEAD:refs/heads/hb/task/DH-1');
  commitLedger('rel-1');
  git(p, 'push', '-q', 'origin', 'HEAD:main');
  return p;
}
const thrown = async (fn) => { try { await fn(); } catch (e) { return e; } assert.fail('expected a refusal'); };

test('preflight refusals carry their code and runWorkflow records them, rethrowing the same message', async () => {
  const p = staleProject();
  const opts = { task: 'DH-1', actor: 'claude:tester' };
  assert.equal((await thrown(() => preflightRun(p, 'harness-task', '', { task: 'DH-1' }))).refusal, 'actor-missing');
  assert.equal((await thrown(() => preflightRun(p, 'harness-groom', 'x'.repeat(24001), {}))).refusal, 'message-too-long');
  // runWorkflow rethrows the preflight error itself: today's message, tagged with its code.
  const first = await thrown(() => runWorkflow(p, 'harness-task', '', opts));
  assert.equal(first.refusal, 'stale-task-branch');
  assert.match(first.message, /^origin's hb\/task\/DH-1 holds harness rel-old, but this project's active harness is rel-1; the run's provenance check would fail\.\n/);
  const events = fs.readFileSync(path.join(p, '.harness/friction.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.deepEqual(events.map((e) => [e.kind, e.cause]), [['refusal', 'refusal:stale-task-branch']]);
  assert.equal(calls(p).filter((a) => a[0] === 'improvement').length, 0);
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5);
  const second = await thrown(() => runWorkflow(p, 'harness-task', '', opts));
  assert.equal(second.message, first.message);
  const filed = calls(p).filter((a) => a[0] === 'improvement');
  assert.equal(filed.length, 1);
  assert.equal(filed[0][filed[0].indexOf('--cause') + 1], 'refusal:stale-task-branch');
  // An unclaimed task is refused and recorded as claim-missing.
  writeJson(path.join(p, '.harness/stub.json'), { status: { id: 'DH-1', claim: null }, improvement: { filed: true, task: 'DH-9' } });
  assert.equal((await thrown(() => runWorkflow(p, 'harness-task', '', opts))).refusal, 'claim-missing');
  assert.ok(fs.readFileSync(path.join(p, '.harness/friction.jsonl'), 'utf8').includes('refusal:claim-missing'));
});
