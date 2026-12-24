// DH-2884: the fold under the Metrics tiles leads to the builds of the shown group that did not pass at first, by the reason
// their run records give. The view's route is called in-process with a fixture report over a throwaway project that holds
// a run journal and run records: no hb metrics child, server or network.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { METRICS_VIEW } from '../src/ui-metrics.mjs';
import { statePath } from '../src/names.mjs';

const NOW = Date.parse('2026-12-09T15:00:00Z');
const KEY = 'hornbook-task.implement=claude/claude-opus-5-5 high';
const OTHER = 'hornbook-task.implement=claude/claude-sonnet-5-5 medium';
const BUILD = 'hornbook-task';

// Run records as hb writes them: a pass in the given review round, or a build stopped for one reason.
const passed = (round) => ({ verdict: 'passed', nodes: Object.fromEntries(Array.from({ length: round }, (_, i) => [`review-r${i + 1}`, 'completed'])) });
const checks = { verdict: 'blocked', failedChecks: ['test'], nodes: {} };
const question = { verdict: 'blocked', problems: ['review not started: a question is open'], nodes: { 'implement-result': 'failed' } };
const limit = { verdict: 'blocked', stopped: { reason: 'cost' }, nodes: {} };
const unclear = { verdict: 'blocked', nodes: {} };

// A project whose journal names one run per entry { id, record, cohort, workflow, artifacts, journal: more fields of its row }, and its report: `first` and
// `builds` are the first-time passes and the builds its first-pass rate counts.
function projectOf(entries, { first, builds }) {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'reasons-'));
  const rows = entries.map(({ id, record, workflow = BUILD, artifacts = `artifacts/${id}`, journal }, i) => {
    if (record) {
      fs.mkdirSync(path.join(dir, 'artifacts', id), { recursive: true });
      fs.writeFileSync(path.join(dir, 'artifacts', id, 'run-record.json'), JSON.stringify({ run: id, workflow, ...record }));
    }
    return { run: id, workflow, verdict: record?.verdict ?? 'blocked', at: new Date(NOW - (i + 1) * 3600000).toISOString(), ...(artifacts && { artifacts }), ...journal };
  });
  fs.mkdirSync(path.dirname(statePath(dir, 'runs.jsonl')), { recursive: true });
  fs.writeFileSync(statePath(dir, 'runs.jsonl'), rows.map((r) => `${JSON.stringify(r)}\n`).join(''));
  const row = (measureId, cohort, value, extra) => ({ measureId, cohort, dimensions: {}, value, sampleSize: 4, eligibleCount: 4, sourceCoverage: 'complete', ...extra });
  const window = (rows) => ({ since: '2026-12-02T00:00:00.000Z', until: '2026-12-09T00:00:00.000Z', rows, headline: {} });
  const report = {
    schemaVersion: 2, measures: {},
    projects: [{
      project: '/p', coverage: {}, cohorts: [KEY, OTHER].map((key) => ({ key, workflow: BUILD, steps: [] })), cohortChange: {},
      current: {
        ...window([row('runs.count', KEY, 90), row('runs.count', OTHER, 2), row('quality.first_pass_builds', KEY, first / builds, { sampleSize: first, eligibleCount: builds })]),
        rollups: { runs: entries.map(({ id, cohort = KEY, workflow = BUILD }, i) => ({ run: id, workflow, task: `DH-${i + 1}`, cohort })) },
      },
      previous: window([]),
    }],
  };
  return { project: { key: 'shop', dir }, report };
}
const render = ({ project, report }) => METRICS_VIEW.route({ project, parts: ['p', 'shop', 'metrics'], query: new URLSearchParams(), ctx: { now: NOW },
  metrics: async (_, args) => (args.length ? { schemaVersion: 2, measures: {}, projects: [{ columns: [], current: { rows: [] }, previous: { rows: [] } }] } : report) });
async function settled(of) {
  for (let i = 0; i < 1000; i++) {
    const html = await render(of);
    if (!html.includes(' data-pending>')) return html;
    await new Promise((r) => setImmediate(r));
  }
  throw new Error('the page still has a part pending');
}
const text = (html) => html.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
// The fold as { summary, body, runs }: the runs its links lead to.
function foldOf(html) {
  const got = [...html.matchAll(/<details[^>]*><summary>([\s\S]*?)<\/summary>([\s\S]*?)<\/details>/g)].find((m) => m[1].includes('did not pass at first'));
  assert.ok(got, 'a fold leads to the builds that did not pass at first');
  assert.ok(!/\bopen\b/.test(got[0].slice(0, got[0].indexOf('>'))), 'it is closed');
  assert.ok(html.lastIndexOf('class="tile"') < got.index && got.index < html.indexOf('<span class="label">Period</span>'), 'directly under the tiles');
  return { summary: text(got[1]), body: got[2], runs: [...got[2].matchAll(/href="\/p\/shop\/workflows\/run\/([^"]+)"/g)].map((m) => m[1]).sort() };
}

test('four reasons: the fold names the three most frequent with their numbers and lists every build under its reason', async () => {
  const late = ['repair-1', 'repair-2', 'repair-3', 'repair-4'].map((id, i) => ({ id, record: passed(2 + (i % 2)) }));
  const misses = [...late, ...['checks-1', 'checks-2', 'checks-3'].map((id) => ({ id, record: checks })),
    ...['question-1', 'question-2'].map((id) => ({ id, record: question })), { id: 'limit-1', record: limit }];
  const of = projectOf([...misses,
    { id: 'first-time', record: passed(1) },
    { id: 'no-checks', record: { ...checks, checksNotApplicable: { state: 'not-applicable' } } },
    { id: 'other-group', record: checks, cohort: OTHER },
    { id: 'a-groom', record: checks, workflow: 'hornbook-groom' }], { first: 1, builds: 12 });
  const { summary, body, runs } = foldOf(await settled(of));
  assert.equal(summary, '11 builds did not pass at first: passed after a repair round (4), checks failed (3), stopped at a question (2) and 2 others');
  assert.deepEqual(runs, misses.map((m) => m.id).sort(), 'every build that did not pass at first links its run, and no other');
  const order = ['Passed after a repair round', 'repair-1', 'Checks failed', 'checks-1', 'Stopped at a question', 'question-1', 'Reached a limit', 'limit-1'].map((part) => body.indexOf(part));
  assert.ok(order.every((at, i) => at >= 0 && at > (order[i - 1] ?? -1)), `by reason, the most frequent first: ${order}`);
  assert.match(text(body), /\b1 more build cannot be listed\b/, 'the build the rate counts and no record shows is named');
});

// DH-2897: src/ui-run-reason.mjs alone says whether somebody cancelled a run.
test('a build somebody cancelled counts as cancelled, with and without a name, and one other group reads as one', async () => {
  const cancelled = { verdict: 'blocked', status: 'cancelled', problems: ['run status is cancelled'], nodes: { implement: 'stopped' } };
  const of = projectOf([{ id: 'named-1', record: checks, journal: { cancelledBy: 'human:sam' } }, { id: 'bare-1', record: { ...cancelled, verdict: 'cancelled' } },
    { id: 'named-2', record: cancelled, journal: { cancelledBy: 'human:sam' } }, { id: 'checks-1', record: checks }, { id: 'checks-2', record: checks }, { id: 'findings-1', record: limit },
    { id: 'question-1', record: question }], { first: 1, builds: 8 });
  const { summary, body } = foldOf(await settled(of));
  assert.equal(summary, '7 builds did not pass at first: cancelled (3), checks failed (2), stopped at a question (1) and 1 other');
  assert.ok(body.indexOf('<h3>Cancelled</h3>') < body.indexOf('run/named-1"') && body.indexOf('run/bare-1"') < body.indexOf('<h3>Checks failed</h3>'));
});

test('no reason recorded: the fold gives the number and the links and guesses nothing', async () => {
  const of = projectOf([{ id: 'unclear-1', record: unclear }, { id: 'gone-1' }, { id: 'old-1', artifacts: null }, { id: 'first-time', record: passed(1) }], { first: 1, builds: 4 });
  const { summary, body, runs } = foldOf(await settled(of));
  assert.equal(summary, '3 builds did not pass at first');
  assert.deepEqual(runs, ['gone-1', 'old-1', 'unclear-1']);
  assert.equal(text(body).replace(/DH-\d+/g, '').trim(), '', 'nothing but the links');
});

test('the first answer has the numbers and waits for no run record', async () => {
  const of = projectOf([{ id: 'checks-1', record: checks }], { first: 1, builds: 2 });
  await render(of);
  let html = '';
  for (let i = 0; i < 100 && !html.includes('class="tile"'); i++) { await Promise.resolve(); html = await render(of); }
  assert.match(html, /<span class="tile-value">50%<\/span>/);
  assert.match(html, /<div id="metrics-misses" data-pending>/, 'the builds fill in afterwards');
  assert.deepEqual(foldOf(await settled(of)).runs, ['checks-1']);
});

test('a project without run records or a journal shows the numbers and leaves the reasons out', async () => {
  const of = projectOf([], { first: 1, builds: 3 });
  fs.rmSync(statePath(of.project.dir, 'runs.jsonl'));
  const html = await settled(of);
  assert.match(html, /<span class="tile-value">33%<\/span>/);
  assert.match(html, /<p class="missed-line">2 builds did not pass at first<\/p>/, 'a plain line, no fold without a build to list');
});
