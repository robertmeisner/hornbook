// DH-2266: a step the agent pool carried from another run's conversation (its agent-pool.jsonl line reads
// `start: carried`) is its own origin in `hb metrics` and on the run page, beside fresh starts and apart from Archon's own
// `resumed`. Fixture run records, agent-pool.jsonl lines and a Claude transcript in the test's temporary folder; no
// provider, no network.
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
const FRONTIER = 'hornbook-task.fix=claude/claude-opus-5-5 high; hornbook-task.implement=claude/claude-opus-5-5 high; hornbook-task.review=claude/claude-opus-5-5 max';

const project = path.join(TEST_TMP, 'project');
const runsDir = path.join(process.env.ARCHON_HOME, 'workspaces', 'o', 'p', 'artifacts', 'runs');
const claudeDir = path.join(TEST_TMP, 'claude');
process.env.CODEX_HOME = path.join(TEST_TMP, 'codex');
const workingPath = path.join(TEST_TMP, 'worktree');
const transcripts = path.join(claudeDir, 'projects', workingPath.replace(/[^A-Za-z0-9]/g, '-'));

const place = (node, taken, start) => ({ role: 'build', node, provider: 'claude', taken, given: taken, waitMs: 1000, givenBack: 'exit 0', start,
  ...(start === 'carried' && { from: 'earlier-session' }) });
const claudeLog = (id, read, written) => write(path.join(transcripts, `${id}.jsonl`), jsonl([
  { type: 'assistant', sessionId: id, message: { content: [], usage: { input_tokens: 3, cache_read_input_tokens: read, cache_creation_input_tokens: written, output_tokens: 9 } } },
]));
const node = (name, input, cacheRead) => ({ node: name, use: 'reported', includedIn: null, input, cacheRead, output: 10 });
const none = (name) => ({ node: name, use: 'none', includedIn: null });

// Frontier cohort: c1 carried its implement (Archon calls it fresh), c2 started fresh, c3 had Archon resume implement and
// fix. Light cohort: l1 carried its implement and reported no USD.
function fixture() {
  const state = path.join(project, '.hornbook');
  retainRelease(state, 'rel-frontier', { 'hornbook-task': buildMapping('claude', 'claude-opus-5-5') });
  retainRelease(state, 'rel-light', { 'hornbook-task': buildMapping('claude', 'claude-haiku-5-5', { work: 'medium', review: 'medium' }) });
  const runs = [
    { run: 'c1', at: '2026-11-16T08:00:00Z', task: 'APP-1', usd: 2, release: 'rel-frontier', rounds: 1,
      steps: { implement: { provider: 'claude', sessionIds: ['k1'], origin: 'fresh' }, 'review-r1': { provider: 'claude', sessionIds: ['r1'], origin: 'fresh' } },
      nodes: [node('implement', 1000, 900), node('review-r1', 300, 0)],
      places: [place('implement', '2026-11-16T08:00:01Z', 'carried'), place('review', '2026-11-16T08:10:00Z', 'fresh')] },
    { run: 'c2', at: '2026-11-17T08:00:00Z', task: 'APP-2', usd: 6, release: 'rel-frontier', rounds: 2,
      steps: { implement: { provider: 'claude', sessionIds: ['k2'], origin: 'fresh' }, 'fix-r1': { provider: 'claude', sessionIds: ['k2'], origin: 'resumed' } },
      nodes: [node('implement', 500, 100), node('fix-r1', 800, 700)],
      places: [place('implement', '2026-11-17T08:00:01Z', 'fresh'), place('fix', '2026-11-17T08:20:00Z', 'resumed')] },
    { run: 'c3', at: '2026-11-17T10:00:00Z', task: 'APP-3', usd: 4, release: 'rel-frontier', rounds: 1,
      steps: { implement: { provider: 'claude', sessionIds: ['k3'], origin: 'resumed' } },
      nodes: [node('implement', 9000, 8000), none('verify')],
      places: [] },
    { run: 'l1', at: '2026-11-17T12:00:00Z', task: 'APP-4', usd: null, release: 'rel-light', rounds: 1,
      steps: { implement: { provider: 'claude', sessionIds: ['k4'], origin: 'fresh' } },
      nodes: [node('implement', 2000, 1500)],
      places: [place('implement', '2026-11-17T12:00:01Z', 'carried')] },
  ];
  // A carried session's transcript would give a first-request figure if it were counted as fresh.
  claudeLog('k1', 777, 1);
  claudeLog('k2', 50, 5000);
  claudeLog('r1', 0, 300);
  claudeLog('k4', 888, 2);
  const journal = [];
  for (const r of runs) {
    const artifacts = path.join(runsDir, r.run);
    const nodes = Object.fromEntries(Array.from({ length: r.rounds }, (_, i) => [`review-r${i + 1}`, 'completed']));
    write(path.join(artifacts, 'run-record.json'), JSON.stringify({ run: r.run, workflow: 'hornbook-task', startedAt: r.at,
      completedAt: new Date(Date.parse(r.at) + 3600000).toISOString(), nodes, ...(r.usd !== null && { costUsd: r.usd }), workingPath, steps: r.steps,
      tokens: { nodes: r.nodes }, provenance: { release: r.release, task: `Backlog task ${r.task} title` } }));
    write(path.join(artifacts, 'agent-pool.jsonl'), jsonl(r.places));
    journal.push({ run: r.run, workflow: 'hornbook-task', artifacts, verdict: 'passed', claudeConfig: { dir: claudeDir } });
  }
  write(path.join(state, 'runs.jsonl'), jsonl(journal));
}
fixture();

const windows = metricWindows({ since: '2026-11-15', until: '2026-11-22' });
const ledger = stubLedger(['APP-1', 'APP-2', 'APP-3', 'APP-4'].map((id) => ({ id, criteria: 1, doneAt: ns('2026-11-19') })));
function report() {
  let sources = readMetricSources(project, readMetricActivations(project));
  sources = { ...sources, ledger, cohorts: readCohorts(project, { runs: sources.runs, launches: sources.launches, ledger }) };
  return { sources, report: metricsReport([{ project, sources }], windows) };
}
const { sources, report: r } = report();
const p = r.projects[0];
const LIGHT = Object.keys(p.current.spendPerTask).find((k) => k !== FRONTIER);

test('a step whose pool line reads carried has the origin carried and gives no first-request figure', () => {
  const c1 = sources.runs.find((run) => run.run === 'c1').pool.steps;
  assert.equal(c1.implement.origin, 'carried', 'the pool line wins over the run record\'s fresh');
  assert.deepEqual(c1.implement.sessions, [], 'a carried step is not a fresh session');
  assert.equal(sources.runs.find((run) => run.run === 'c2').pool.steps['fix-r1'].origin, 'resumed', 'a resumed pool line leaves Archon\'s origin');
  const reads = p.current.rows.filter((row) => row.measureId === 'first_request.cache_read' && row.cohort === FRONTIER && row.dimensions.node === 'implement');
  assert.equal(reads.length, 1);
  assert.deepEqual([reads[0].value, reads[0].eligibleCount], [50, 1], 'only c2\'s fresh implement; c1\'s 777 is left out');
  assert.ok(!p.current.rows.some((row) => row.measureId.startsWith('first_request.') && row.cohort === LIGHT), 'the light cohort\'s only step was carried');
});

test('per cohort and step: count, cached and uncached input of carried and fresh starts, resumed in neither', () => {
  const starts = (cohort) => Object.fromEntries(p.current.rows
    .filter((row) => row.measureId.startsWith('pool.start.') && row.cohort === cohort && row.dimensions.node === 'implement')
    .map((row) => [`${row.dimensions.start} ${row.measureId}`, row.value]));
  assert.deepEqual(starts(FRONTIER), {
    'carried pool.start.count': 1, 'carried pool.start.cached_input': 900, 'carried pool.start.uncached_input': 100,
    'fresh pool.start.count': 1, 'fresh pool.start.cached_input': 100, 'fresh pool.start.uncached_input': 400,
  }, 'c3\'s resumed implement (8000 cached) is in neither');
  assert.deepEqual(starts(LIGHT), {
    'carried pool.start.count': 1, 'carried pool.start.cached_input': 1500, 'carried pool.start.uncached_input': 500,
    'fresh pool.start.count': 0, 'fresh pool.start.cached_input': null, 'fresh pool.start.uncached_input': null,
  }, 'the light cohort keeps its own figures');
  assert.ok(!p.current.rows.some((row) => row.measureId.startsWith('pool.start.') && row.dimensions.node === 'fix'), 'a step with only resumed starts has no start row');
  for (const id of ['pool.start.count', 'pool.start.cached_input', 'pool.start.uncached_input']) assert.ok(r.measures[id]?.definition, `${id} is defined`);
  const json = JSON.parse(JSON.stringify(r));
  assert.ok(json.projects[0].current.rows.some((row) => row.measureId === 'pool.start.count' && row.dimensions.start === 'carried'), 'the figures reach --json');
  assert.match(formatMetrics(r), /^pool\.start\.cached_input \| Step, Start \| hornbook-task implement, carried \| 900 \| 1 \| 1 \| complete$/m);
});

test('per cohort: completed tasks with a carried step beside those without, by spend, review rounds and first pass', () => {
  const front = p.current.carriedTasks[FRONTIER];
  assert.deepEqual(front.carried, { tasks: 1, runs: 1, usd: 2, unpricedRuns: 0, spendPerTask: 2, reviewRounds: 1, firstPass: 1, builds: 1 });
  assert.deepEqual(front.notCarried, { tasks: 2, runs: 2, usd: 10, unpricedRuns: 0, spendPerTask: 5, reviewRounds: 1.5, firstPass: 0.5, builds: 2 },
    'APP-3, whose only non-fresh step was resumed, is not carried');
  const light = p.current.carriedTasks[LIGHT];
  assert.deepEqual(light.carried, { tasks: 1, runs: 1, usd: null, unpricedRuns: 1, spendPerTask: null, reviewRounds: 1, firstPass: 1, builds: 1 }, 'no reported USD: no figure, and no mixing with the other cohort');
  assert.equal(light.notCarried.tasks, 0);
  const text = formatMetrics(r);
  assert.match(text, /^Tasks with a carried step \| 1 completed tasks \| spend per task 2 USD \| median review rounds 1 \| first-pass builds 1 of 1$/m);
  assert.match(text, /^Tasks without a carried step \| 2 completed tasks \| spend per task 5 USD \| median review rounds 1\.5 \| first-pass builds 1 of 2$/m);
  assert.match(text, /^Tasks with a carried step \| 1 completed tasks \| spend per task not reported \| median review rounds 1 \| first-pass builds 1 of 1$/m);
});

test('run page: a carried step reads carried from another run, an Archon-resumed one continued', () => {
  const html = (run) => runDetail({ key: 'shop', dir: project }, run, { row: { artifacts: path.join(runsDir, run), claudeConfig: { dir: claudeDir } }, readRecord: runRecordReader(project) }).html;
  const facts = (body, step) => {
    const at = body.indexOf(`<details class="step-detail" id="step-${step}"`);
    assert.ok(at >= 0, `${step} has a section`);
    return body.slice(at).match(/<p class="step-facts">([\s\S]*?)<\/p>/)?.[1].replace(/<[^>]+>/g, '');
  };
  assert.equal(facts(html('c1'), 'implement'), 'pool wait 1 s · carried from another run');
  assert.equal(facts(html('c3'), 'implement'), 'not pooled · continued');
  assert.equal(facts(html('c2'), 'implement'), 'pool wait 1 s · fresh · first request: cache read 50, cache write 5,000');
});
