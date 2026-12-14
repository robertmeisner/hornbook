// DH-2143: what the agent pool costs and what fresh starts cost, in `hb metrics` and on a run's page. Fixture run records,
// agent-pool.jsonl lines, a Claude transcript and Codex session logs in the test's temporary folder; no provider, no network.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { readCohorts } from '../src/metrics-cohorts.mjs';
import { formatMetrics, metricsReport, metricWindows, readMetricActivations, readMetricSources } from '../src/metrics.mjs';
import { runRecordReader } from '../src/runs.mjs';
import { runDetail } from '../src/ui-run-detail.mjs';
import { buildMapping, retainRelease, stubLedger } from './metrics-cohort-fixture.mjs';
import { TEST_TMP } from './temp-root.mjs';

const ns = (value) => BigInt(Date.parse(value)) * 1000000n;
const write = (file, text) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); };
const jsonl = (rows) => rows.map((r) => JSON.stringify(r)).join('\n') + '\n';
const MARKER = 'SECRET-MESSAGE-MARKER-7c1';
const FRONTIER = 'hornbook-task.fix=claude/claude-opus-5-5 high; hornbook-task.implement=claude/claude-opus-5-5 high; hornbook-task.review=claude/claude-opus-5-5 max';

// Artifacts sit under the Archon home, as the run page requires; Codex logs under CODEX_HOME, Claude transcripts under
// the journal's Claude folder.
const project = path.join(TEST_TMP, 'project');
const runsDir = path.join(process.env.ARCHON_HOME, 'workspaces', 'o', 'p', 'artifacts', 'runs');
const claudeDir = path.join(TEST_TMP, 'claude');
process.env.CODEX_HOME = path.join(TEST_TMP, 'codex');
const workingPath = path.join(TEST_TMP, 'worktree');
const transcripts = path.join(claudeDir, 'projects', workingPath.replace(/[^A-Za-z0-9]/g, '-'));

const place = (role, node, waitMs, taken) => ({ role, node, provider: 'claude', taken, given: taken, waitMs, givenBack: 'exit 0' });
const claudeLog = (id, read, written) => write(path.join(transcripts, `${id}.jsonl`), jsonl([
  { type: 'user', sessionId: id, message: { role: 'user', content: `do it ${MARKER}` } },
  { type: 'assistant', sessionId: id, message: { content: [{ type: 'text', text: `done ${MARKER}` }], usage: { input_tokens: 3, cache_read_input_tokens: read, cache_creation_input_tokens: written, output_tokens: 9 } } },
  { type: 'assistant', sessionId: id, message: { content: [{ type: 'text', text: 'later' }], usage: { input_tokens: 1, cache_read_input_tokens: 99999, cache_creation_input_tokens: 1, output_tokens: 1 } } },
]));
const codexLog = (day, id, usage) => write(path.join(process.env.CODEX_HOME, 'sessions', ...day.split('-'), `rollout-${day}T09-00-00-${id}.jsonl`), jsonl([
  { type: 'response_item', payload: { type: 'message', content: [{ type: 'input_text', text: `${MARKER} "token_count"` }] } },
  { type: 'event_msg', payload: { type: 'token_count', info: null } },
  { type: 'event_msg', payload: { type: 'token_count', info: { last_token_usage: usage, total_token_usage: usage } } },
  { type: 'event_msg', payload: { type: 'token_count', info: { last_token_usage: { ...usage, cached_input_tokens: 77777 } } } },
]));

// Two build runs of one cohort (b1, b2) and one of another (l1). implement and fix run on Claude, review on Codex.
function fixture() {
  const state = path.join(project, '.hornbook');
  retainRelease(state, 'rel-frontier', { 'hornbook-task': buildMapping('claude', 'claude-opus-5-5') });
  retainRelease(state, 'rel-light', { 'hornbook-task': buildMapping('claude', 'claude-haiku-5-5', { work: 'medium', review: 'medium' }) });
  const runs = [
    { run: 'b1', at: '2026-11-16T08:00:00Z', task: 'APP-1', usd: 2, release: 'rel-frontier', steps: {
      implement: { provider: 'claude', sessionIds: ['c1'], origin: 'fresh' }, review: { provider: 'codex', sessionIds: ['x1'], origin: 'fresh' },
      fix: { provider: 'claude', sessionIds: ['c9'], origin: 'resumed' }, judge: { provider: 'codex', sessionIds: [], origin: 'unrecorded' },
    }, places: [place('build', 'implement', 1000, '2026-11-16T08:00:01Z'), place('review', 'review', 300, '2026-11-16T08:05:00Z')] },
    { run: 'b2', at: '2026-11-17T08:00:00Z', task: 'APP-2', usd: 4, release: 'rel-frontier', steps: {
      'implement': { provider: 'claude', sessionIds: ['c3'], origin: 'fresh' }, 'review-r1': { provider: 'codex', sessionIds: ['x2'], origin: 'fresh' },
      'fix': { provider: 'claude', sessionIds: ['c4'], origin: 'resumed' },
    }, places: [place('build', 'implement', 3000, '2026-11-17T08:00:01Z'), place('build', 'fix', 5000, '2026-11-17T08:20:00Z'), place('review', 'review', 100, '2026-11-17T08:10:00Z')] },
    { run: 'l1', at: '2026-11-17T09:00:00Z', task: 'APP-3', usd: 5, release: 'rel-light', steps: {}, places: [place('build', 'implement', 60000, '2026-11-17T09:00:01Z')] },
  ];
  claudeLog('c1', 0, 34000);
  claudeLog('c3', 500, 100);
  codexLog('2026-11-16', 'x1', { input_tokens: 4000, cached_input_tokens: 1200, cache_write_input_tokens: 800, output_tokens: 10 });
  codexLog('2026-11-17', 'x2', { input_tokens: 4000, cached_input_tokens: 64, output_tokens: 10 });
  const journal = [];
  for (const r of runs) {
    const artifacts = path.join(runsDir, r.run);
    write(path.join(artifacts, 'run-record.json'), JSON.stringify({ run: r.run, workflow: 'hornbook-task', startedAt: r.at,
      completedAt: new Date(Date.parse(r.at) + 3600000).toISOString(), nodes: { 'review-r1': 'completed' }, costUsd: r.usd, workingPath, steps: r.steps,
      provenance: { release: r.release, task: `Backlog task ${r.task} title` } }));
    write(path.join(artifacts, 'agent-pool.jsonl'), jsonl(r.places));
    journal.push({ run: r.run, workflow: 'hornbook-task', artifacts, verdict: 'passed', claudeConfig: { dir: claudeDir } });
  }
  write(path.join(state, 'runs.jsonl'), jsonl(journal));
}
fixture();

const windows = metricWindows({ since: '2026-11-15', until: '2026-11-22' });
function report(ledger) {
  let sources = readMetricSources(project, readMetricActivations(project));
  if (ledger) sources = { ...sources, ledger, cohorts: readCohorts(project, { runs: sources.runs, launches: sources.launches, ledger }) };
  return { sources, report: metricsReport([{ project, sources }], windows) };
}
const rowsOf = (p, id, cohort = FRONTIER) => p.current.rows.filter((r) => r.measureId === id && r.cohort === cohort);
const valueBy = (rows, dim) => Object.fromEntries(rows.map((r) => [r.dimensions[dim], r.value]));

test('wait: each role\'s places, median and total wait per cohort, labelled by role in the text report', () => {
  const { report: r } = report();
  const p = r.projects[0];
  assert.deepEqual(valueBy(rowsOf(p, 'pool.places'), 'role'), { build: 3, review: 2 });
  assert.deepEqual(valueBy(rowsOf(p, 'pool.wait_ms.median'), 'role'), { build: 3000, review: 200 });
  assert.deepEqual(valueBy(rowsOf(p, 'pool.wait_ms.total'), 'role'), { build: 9000, review: 400 });
  const light = p.current.rows.find((row) => row.measureId === 'pool.wait_ms.total' && row.cohort !== FRONTIER);
  assert.equal(light.value, 60000, 'the other cohort keeps its own wait');
  const text = formatMetrics(r);
  assert.match(text, /^pool\.wait_ms\.median \| Role \| build \| 3000 \| 3 \| 3 \| complete$/m);
  assert.ok(!/^pool\.\S+ \| Total/m.test(text), 'no pool row is labelled Total');
});

test('first request: Claude and Codex cache read and write of fresh steps, not reported where a Codex log lacks the field', () => {
  const { sources, report: r } = report();
  const b1 = sources.runs.find((run) => run.run === 'b1').pool.steps;
  const b2 = sources.runs.find((run) => run.run === 'b2').pool.steps;
  assert.deepEqual(b1.implement.sessions, [{ id: 'c1', read: 0, write: 34000 }], 'the Claude transcript\'s first assistant usage');
  assert.deepEqual(b1.review.sessions, [{ id: 'x1', read: 1200, write: 800 }], 'the first Codex token_count event with usage');
  assert.deepEqual(b2['review-r1'].sessions, [{ id: 'x2', read: 64, write: 'not reported' }]);
  assert.deepEqual(b1.fix.sessions, [], 'a continued step gives no first-request figure');
  assert.equal(b1.judge.origin, 'unknown');
  const p = r.projects[0];
  const reads = rowsOf(p, 'first_request.cache_read'), writes = rowsOf(p, 'first_request.cache_write');
  assert.deepEqual(valueBy(reads, 'node'), { implement: 500, review: 1264 });
  assert.deepEqual(valueBy(writes, 'node'), { implement: 34100, review: 800 });
  const reviewWrite = writes.find((row) => row.dimensions.node === 'review');
  assert.deepEqual([reviewWrite.sampleSize, reviewWrite.eligibleCount, reviewWrite.sourceCoverage], [1, 2, 'partial']);
  assert.ok(!JSON.stringify(r).includes(MARKER), 'no message text reaches the report');
});

test('cost per task: each cohort\'s run USD over its own completed tasks, and no figure for a cohort with none', () => {
  const ledger = stubLedger([{ id: 'APP-1', criteria: 1, doneAt: ns('2026-11-18') }, { id: 'APP-2', criteria: 1, doneAt: ns('2026-11-19') }]);
  const { report: r } = report(ledger);
  const spend = r.projects[0].current.spendPerTask;
  assert.equal(spend[FRONTIER].value, 3, '2 + 4 USD over APP-1 and APP-2; the other cohort\'s 5 USD is not mixed in');
  assert.equal(spend[FRONTIER].tasks, 2);
  const [light] = Object.keys(spend).filter((k) => k !== FRONTIER);
  assert.equal(spend[light].value, null, 'no completed task: no figure, not zero');
  assert.equal(spend[light].tasks, 0);
  const text = formatMetrics(r);
  assert.match(text, /^Spend per completed task \| 3 USD \| 6 USD over 2 completed tasks, 2 runs \| complete$/m);
  assert.match(text, /^Spend per completed task \| no figure: no task of this cohort completed in the window$/m);
});

test('run page: each AI step names its wait or not pooled, its start and its first-request figures, and no message text', () => {
  const html = (run) => runDetail({ key: 'shop', dir: project }, run, { row: { artifacts: path.join(runsDir, run), claudeConfig: { dir: claudeDir } }, readRecord: runRecordReader(project) }).html;
  const section = (body, step) => {
    const at = body.indexOf(`<details class="step-detail" id="step-${step}"`);
    assert.ok(at >= 0, `${step} has a section`);
    const next = body.indexOf('<details class="step-detail"', at + 1);
    return body.slice(at, next < 0 ? body.indexOf('</section>', at) : next);
  };
  const b1 = html('b1'), b2 = html('b2');
  const facts = (body, step) => section(body, step).match(/<p class="step-facts">([\s\S]*?)<\/p>/)?.[1].replace(/<[^>]+>/g, '');
  assert.equal(facts(b1, 'implement'), 'pool wait 1 s · fresh · first request: cache read 0, cache write 34,000');
  assert.equal(facts(b1, 'review'), 'pool wait under 1 s · fresh · first request: cache read 1,200, cache write 800');
  assert.equal(facts(b1, 'fix'), 'not pooled · continued');
  assert.equal(facts(b1, 'judge'), 'not pooled · unknown');
  assert.equal(facts(b2, 'review-r1'), 'pool wait under 1 s · fresh · first request: cache read 64, cache write not reported');
  assert.equal(facts(b2, 'fix'), 'pool wait 5 s · continued');
  for (const [body, steps] of [[b1, ['implement', 'review', 'fix', 'judge']], [b2, ['implement', 'review-r1', 'fix']]]) {
    for (const step of steps) assert.ok(!section(body, step).includes(MARKER), `${step}'s section holds no message text`);
  }
});
