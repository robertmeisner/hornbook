// DH-1924: a repeated metrics read reuses what an earlier read took from a finished run's transcripts and Archon log, while
// nothing that read depended on has changed, and the kept file never changes a number.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { metricsReport, metricWindows, readMetricSources } from '../src/metrics.mjs';

const AT = '2026-11-03T10:00:00.000Z';
const ENC = (wt) => wt.replace(/[^A-Za-z0-9]/g, '-');
const jsonl = (rows) => rows.map((r) => JSON.stringify(r)).join('\n') + '\n';
const write = (file, text) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); };
const assistant = (uuid, id, sessionId) => ({ type: 'assistant', uuid, sessionId, timestamp: AT, message: { content: [{ type: 'tool_use', id, name: 'Read', input: {} }] } });
const result = (uuid, id, sessionId) => ({ type: 'user', uuid, sessionId, timestamp: AT, message: { content: [{ type: 'tool_result', tool_use_id: id, is_error: false, content: '' }] } });
const subtask = (run, taskId, status, ts) => ({ type: 'provider_event', workflow_id: run, step: 'review', attemptId: 'a1', ts,
  event: { type: 'subtask', ...(status === 'started' ? { taskType: 'command_execution', description: 'git status' } : {}), taskId, status } });

// One project with one finished run: a Claude step `implement` (its transcripts) and a Codex step `review` (the Archon log).
// `late` names a second implement session whose transcript is not written yet.
function fixture(name, { late = null } = {}) {
  const root = fs.mkdtempSync(path.join(TEST_TMP, `${name}-`));
  const project = path.join(root, 'project');
  const workspace = path.join(root, 'workspace');
  const claudeDir = path.join(root, 'claude');
  const run = 'run-reuse-1';
  const workingPath = path.join(workspace, 'worktrees', run);
  const artifacts = path.join(workspace, 'artifacts', 'runs', run);
  fs.mkdirSync(project, { recursive: true });
  assert.equal(spawnSync('git', ['init', '-q', project], { windowsHide: true }).status, 0);
  write(path.join(project, '.hornbook', 'active.json'), JSON.stringify({ release: 'hornbook-0.12.271', history: [{ release: 'hornbook-0.12.271', at: '2026-10-01T00:00:00.000Z' }] }));
  const sessions = ['SID_A', ...(late ? [late] : [])];
  write(path.join(artifacts, 'run-record.json'), JSON.stringify({
    run, workflow: 'hornbook-task', verdict: 'passed', startedAt: AT, completedAt: '2026-11-03T10:01:00.000Z', workingPath,
    claudeConfig: { dir: claudeDir }, provenance: { run, workflow: 'hornbook-task', release: 'hornbook-0.12.271', task: 'Backlog task APP-1' },
    steps: {
      implement: { provider: 'claude', model: 'sonnet', state: 'completed', sessionIds: sessions, origin: 'fresh', resumeFrom: null },
      review: { provider: 'codex', model: 'gpt-6.2-sol', state: 'completed', sessionIds: [], origin: 'fresh', resumeFrom: null },
    },
    bindings: { implement: { provider: 'claude', requestedModel: 'sonnet', effort: 'high' }, review: { provider: 'codex', requestedModel: 'gpt-6.2-sol', effort: 'high' } },
  }));
  write(path.join(project, '.hornbook', 'runs.jsonl'), jsonl([
    { run, workflow: 'hornbook-task', deliveryLaunch: { task: 'APP-1', release: 'hornbook-0.12.271' }, at: AT },
    { run, workflow: 'hornbook-task', verdict: 'passed', release: 'hornbook-0.12.271', artifacts, at: '2026-11-03T10:01:00.000Z' },
  ]));
  const log = path.join(workspace, 'logs', `${run}.jsonl`);
  write(log, jsonl([{ type: 'workflow_start', workflow_id: run, workflow_name: 'hornbook-task' },
    subtask(run, 'c1', 'started', '2026-11-03T10:00:01.000Z'), subtask(run, 'c1', 'completed', '2026-11-03T10:00:01.100Z')]));
  const folder = path.join(claudeDir, 'projects', ENC(workingPath));
  const transcript = path.join(folder, 'SID_A.jsonl');
  write(transcript, jsonl([assistant('u1', 't1', 'SID_A'), result('u2', 't1', 'SID_A')]));
  return { project, transcript, log, lateFile: late && path.join(folder, `${late}.jsonl`), kept: path.join(project, '.git', 'hb', 'cache', 'metrics-runs-1.json') };
}

// The fs.readFileSync calls a read makes on the given files, by file.
function countReads(files, read) {
  const real = new Map(files.map((f) => [fs.realpathSync(f), f]));
  const counts = Object.fromEntries(files.map((f) => [f, 0]));
  const original = fs.readFileSync;
  fs.readFileSync = function counted(target, ...rest) {
    const hit = typeof target === 'string' && real.get(path.resolve(target));
    if (hit) counts[hit]++;
    return original.call(this, target, ...rest);
  };
  try { read(); } finally { fs.readFileSync = original; }
  return counts;
}

const calls = (sources) => sources.runs[0].toolEvidence.steps.map((s) => [s.step, s.sourceStatus, s.calls.length]);
// The sources without the cohort lookups, which are functions and never equal between two reads.
const plain = (s) => ({ ...s, cohorts: Object.fromEntries(Object.entries(s.cohorts).filter(([, v]) => typeof v !== 'function')) });
const cold = (f) => { fs.rmSync(f.kept, { force: true }); return readMetricSources(f.project); };

test('AC 1: a repeated read does not open a finished run\'s unchanged transcript or Archon log again', () => {
  const f = fixture('unchanged');
  const first = countReads([f.transcript, f.log], () => readMetricSources(f.project));
  assert.deepEqual(first, { [f.transcript]: 1, [f.log]: 1 }, 'the first read opens each run file once');
  const second = countReads([f.transcript, f.log], () => readMetricSources(f.project));
  assert.deepEqual(second, { [f.transcript]: 0, [f.log]: 0 });
});

test('AC 2: a transcript that gains a line is read again', () => {
  const f = fixture('changed');
  const warm = (readMetricSources(f.project), readMetricSources(f.project));
  assert.deepEqual(calls(warm), [['implement', 'complete', 1], ['review', 'complete', 1]]);
  fs.appendFileSync(f.transcript, jsonl([assistant('u3', 't2', 'SID_A')]));
  const next = readMetricSources(f.project);
  assert.deepEqual(calls(next), [['implement', 'complete', 2], ['review', 'complete', 1]]);
  assert.deepEqual(plain(next), plain(cold(f)));
});

test('AC 2: a transcript the run record names that appears after a read is read', () => {
  const f = fixture('appeared', { late: 'SID_B' });
  const warm = (readMetricSources(f.project), readMetricSources(f.project));
  assert.deepEqual(calls(warm), [['implement', 'partial', 1], ['review', 'complete', 1]]);
  write(f.lateFile, jsonl([assistant('u4', 't3', 'SID_B'), result('u5', 't3', 'SID_B')]));
  const next = readMetricSources(f.project);
  assert.deepEqual(calls(next), [['implement', 'complete', 2], ['review', 'complete', 1]]);
  assert.deepEqual(plain(next), plain(cold(f)));
});

test('AC 3: the report from a warm read equals the one from a read without the kept file and from a corrupt kept file', () => {
  const f = fixture('numbers');
  const windows = metricWindows({ since: '2026-11-01', until: '2026-11-08' });
  const report = (sources) => JSON.stringify(metricsReport([{ project: f.project, sources }], windows));
  readMetricSources(f.project);
  const warm = report(readMetricSources(f.project));
  assert.equal(report(cold(f)), warm);
  write(f.kept, '{"format": 1, "runs": {"run-reuse-1": {"key": ');
  assert.equal(report(readMetricSources(f.project)), warm);
  assert.equal(report(readMetricSources(f.project)), warm, 'the corrupt kept file was replaced by a usable one');
});

// DH-2885: two more finished runs beside the fixture's, each with a record of its own.
function moreRuns(f) {
  const journal = path.join(f.project, '.hornbook', 'runs.jsonl');
  const rows = fs.readFileSync(journal, 'utf8').trim().split('\n').map((row) => JSON.parse(row));
  const { artifacts } = rows[1];
  for (const n of [2, 3]) {
    const [run, dir] = [`run-reuse-${n}`, path.join(path.dirname(artifacts), `run-reuse-${n}`)];
    write(path.join(dir, 'run-record.json'), fs.readFileSync(path.join(artifacts, 'run-record.json'), 'utf8').replaceAll('"run-reuse-1"', JSON.stringify(run)));
    fs.appendFileSync(journal, jsonl(rows.map((row) => ({ ...row, run, ...(row.artifacts && { artifacts: dir }) }))));
  }
}

test('DH-2885: the readings of the runs already read are on disk before the last run is read', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const f = fixture('interval');
  moreRuns(f);
  let atLast = null;
  readMetricSources(f.project, undefined, { progress(read, total) {
    if (read === total - 1) atLast = fs.existsSync(f.kept) ? Object.keys(JSON.parse(fs.readFileSync(f.kept, 'utf8')).runs) : [];
    t.mock.timers.tick(11_000);
  } });
  assert.deepEqual(atLast, ['run-reuse-1', 'run-reuse-2']);
  assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(f.kept, 'utf8')).runs), ['run-reuse-1', 'run-reuse-2', 'run-reuse-3']);
});

test('DH-2885: a report in a linked worktree, which knows no run, leaves the kept readings alone while the run\'s files exist', () => {
  const f = fixture('linked');
  const git = (...args) => assert.equal(spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...args], { cwd: f.project, windowsHide: true }).status, 0);
  git('commit', '-q', '--allow-empty', '-m', 'base');
  const linked = path.join(path.dirname(f.project), 'linked');
  git('worktree', 'add', '-q', linked);
  readMetricSources(f.project);
  const kept = fs.readFileSync(f.kept, 'utf8');
  assert.equal(readMetricSources(linked).runs.length, 0, 'the worktree has no run records');
  assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(f.kept, 'utf8')).runs), ['run-reuse-1']);
  assert.equal(fs.readFileSync(f.kept, 'utf8'), kept);
  // Once the run's files are gone, a checkout that does not know it drops its reading.
  for (const file of [f.transcript, f.log]) fs.rmSync(file);
  readMetricSources(linked);
  assert.deepEqual(JSON.parse(fs.readFileSync(f.kept, 'utf8')).runs, {});
});
