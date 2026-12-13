// DH-1851: a cohort's name on the Metrics page is the work it ran and its models (`Builds · claude-opus-5-5 high`), so two
// cohorts on the same setups but different workflows read apart; hovering the name lists each step's setup. The view's route
// is called in-process with a fixture report (no hb metrics child, no server, no network).
import assert from 'node:assert/strict';
import test from 'node:test';
import { METRICS_VIEW } from '../src/ui-metrics.mjs';

const NOW = Date.parse('2026-12-09T15:00:00Z');
const MEASURES = { 'runs.count': { name: 'Runs', definition: 'd', unit: 'runs', source: 's' } };
const step = (name, effort = 'high', model = 'claude-opus-5-5') => ({ step: name, provider: 'claude', model, class: 'frontier', effort });
const COHORTS = [
  { key: 'task', workflow: 'hornbook-task', steps: [step('implement'), step('review')], runs: 9 },
  { key: 'groom', workflow: 'hornbook-groom', steps: [step('draft')], runs: 5 },
  { key: 'own', workflow: 'my-flow', steps: [step('write', null, 'claude-sonnet-5-5')], runs: 2 },
];
const windowOf = (cohorts, since, until) => ({ since, until, rows: cohorts.map((c) => ({ measureId: 'runs.count', cohort: c.key, dimensions: {}, value: c.runs, sampleSize: c.runs, eligibleCount: c.runs, sourceCoverage: 'complete' })) });
const reportOf = (cohorts) => ({
  schemaVersion: 2, measures: MEASURES,
  projects: [{
    project: '/p', coverage: {}, cohortChange: { onlyCurrent: [], onlyPrevious: [] },
    cohorts: cohorts.map(({ key, workflow, steps }) => ({ key, workflow, steps })),
    current: windowOf(cohorts, '2026-12-02T00:00:00.000Z', '2026-12-09T00:00:00.000Z'),
    previous: windowOf(cohorts, '2026-11-25T00:00:00.000Z', '2026-12-02T00:00:00.000Z'),
  }],
});
const readOf = (report) => async (project, args) => (args.includes('--view')
  ? { schemaVersion: 2, projects: [{ project: '/p', coverage: {}, since: '2026-12-02T00:00:00.000Z', until: '2026-12-09T00:00:00.000Z', columns: [] }] }
  : report);

// Each fixture is its own project key, so the view's cached report of one never answers another.
async function render(cohorts = COHORTS, key = 'shop') {
  const project = { key, dir: `/nowhere/${key}` };
  const read = readOf(reportOf(cohorts));
  for (let i = 0; i < 100; i++) {
    const html = await METRICS_VIEW.route({ project, parts: ['p', key, 'metrics'], query: new URLSearchParams(), ctx: { now: NOW }, metrics: read });
    if (!html.includes(' data-pending>')) return html;
    await new Promise((resolve) => setImmediate(resolve));
  }
  throw new Error('/p/shop/metrics still has a read pending');
}
const between = (html, start, end) => {
  const at = html.indexOf(start);
  assert.ok(at >= 0, `the page has ${start}`);
  return html.slice(at, html.indexOf(end, at));
};

test('cohorts that differ only in their workflow get different names in the picker, the other cohorts and the chart', async () => {
  const html = await render();
  const picker = between(html, '<span class="label">Cohort</span>', '<details class="more">');
  const others = between(html, '<div class="cohort-links">', '</div>');
  const chart = between(html, '<ol class="cohort-chart"', '</ol>');
  assert.match(picker, />Builds · claude-opus-5-5 high<\/a>/, 'the picker names the busiest cohort by its work and setup');
  assert.match(others, />Grooms · claude-opus-5-5 high<\/a>/, 'the other cohorts name the groom cohort apart');
  assert.match(others, />my-flow · claude-sonnet-5-5<\/a>/, 'another workflow keeps its own name; an unset effort leaves the model alone');
  for (const name of ['Builds · claude-opus-5-5 high', 'Grooms · claude-opus-5-5 high', 'my-flow · claude-sonnet-5-5']) {
    assert.ok(chart.includes(`>${name}</span>`), `the chart names a bar ${name}`);
  }
  assert.ok(!chart.includes('cohort-setup'), 'each bar has one name line');
  assert.match(html, /Most runs: <span title="[^"]*">Builds · claude-opus-5-5 high<\/span> \(9\)/);
  assert.ok(!html.includes('claude/claude-opus-5-5 · effort high'), 'the old setup name is gone');
});

test('hovering a cohort name lists each step as workflow.step provider/model effort', async () => {
  const html = await render();
  const picker = between(html, '<span class="label">Cohort</span>', '<details class="more">');
  const title = picker.match(/<a [^>]*title="([^"]*)"[^>]*>Builds/)?.[1];
  assert.ok(title, 'the picker name has a title');
  assert.ok(title.includes('hornbook-task.implement claude/claude-opus-5-5 effort high'));
  assert.ok(title.includes('hornbook-task.review claude/claude-opus-5-5 effort high'));
  assert.match(between(html, '<div class="cohort-links">', '</div>'), /title="my-flow\.write claude\/claude-sonnet-5-5 effort unset"[^>]*>my-flow/);
  assert.match(between(html, '<ol class="cohort-chart"', '</ol>'), /title="hornbook-groom\.draft claude\/claude-opus-5-5 effort high"[^>]*>Grooms/);
});

// DH-1855: cohorts of the same work and setups that differ only in which step runs which setup share a base name; each then
// ends in the steps that tell them apart, `<step> <model> <effort>` or `no <step>`.
const namesIn = (html) => between(html, '<span class="label">Cohort</span>', '</details>');

test('build cohorts whose fix step differs in effort are named apart by their fix step', async () => {
  const html = await render([
    { key: 'fix-high', workflow: 'hornbook-task', steps: [step('implement'), step('review', 'max'), step('fix')], runs: 9 },
    { key: 'fix-max', workflow: 'hornbook-task', steps: [step('implement'), step('review', 'max'), step('fix', 'max')], runs: 5 },
  ], 'fixes');
  const names = namesIn(html);
  assert.match(names, />Builds · claude-opus-5-5 high \+ claude-opus-5-5 max · fix claude-opus-5-5 high<\/a>/, 'the picker names the cohort with fix at high');
  assert.match(names, />Builds · claude-opus-5-5 high \+ claude-opus-5-5 max · fix claude-opus-5-5 max<\/a>/, 'Other cohorts names the cohort with fix at max');
  const chart = between(html, '<ol class="cohort-chart"', '</ol>');
  assert.ok(chart.includes('>Builds · claude-opus-5-5 high + claude-opus-5-5 max · fix claude-opus-5-5 max</span>'), 'the chart uses the same name');
});

test('conflict cohorts where only one has a repair step are named apart, the other ending in no repair', async () => {
  const sonnet = (name) => step(name, 'high', 'claude-sonnet-5-5');
  const html = await render([
    { key: 'repaired', workflow: 'hornbook-conflict', steps: [sonnet('resolve'), sonnet('repair')], runs: 4 },
    { key: 'plain', workflow: 'hornbook-conflict', steps: [sonnet('resolve')], runs: 3 },
  ], 'conflicts');
  const names = namesIn(html);
  assert.match(names, />hornbook-conflict · claude-sonnet-5-5 high · repair claude-sonnet-5-5 high<\/a>/);
  assert.match(names, />hornbook-conflict · claude-sonnet-5-5 high · no repair<\/a>/);
});

test('Codex builds show the provider and Astra efforts in the chooser and each step on hover', async () => {
  const codex = (name, effort) => ({ ...step(name, effort, 'gpt-6.3-astra'), provider: 'codex' });
  const names = namesIn(await render([...COHORTS, { key: 'astra', workflow: 'hornbook-task',
    steps: [codex('implement', 'low'), codex('review', 'high')], runs: 4 }], 'astra'));
  assert.match(names, />Builds · Codex gpt-6\.3-astra low \+ Codex gpt-6\.3-astra high<\/a>/);
  assert.match(names, /hornbook-task\.implement codex\/gpt-6\.3-astra effort low/);
  assert.match(names, /hornbook-task\.review codex\/gpt-6\.3-astra effort high/);
});
