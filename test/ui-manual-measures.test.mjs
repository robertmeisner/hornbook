// DH-1464: the hb ui manual's pages for Workflows, Metrics, Improvements, Connections (the Tasks Links layout) and
// Setup, and the "How this works" links those views carry. The pages test reads the Markdown shipped under
// docs/guide/manual/; the links test serves the run-detail fixture project (a recorded build run with its artifacts,
// against a stub console) with a fake `hb metrics` reader, and follows every link to the manual page it names.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { ID, detailFixture } from './ui-run-detail-helpers.mjs';
import { page } from './ui-workflow-helpers.mjs';
import { MANUAL_DIR } from '../src/ui-manual.mjs';

const PARTS = ['What it shows', 'The rule', 'How to use it'];
// Each page and the panel headings it must explain, as Scope lists them.
const PAGES = {
  workflows: ['The run list', 'The run panel', 'The step graph', "A run's page", "A run's steps"],
  metrics: ['The model cohort', 'The headline tiles', 'The six-week trend and release ticks', 'The build-time chart', 'The measure tables'],
  improvements: ['The optimisation log', 'Suggestions from runs', 'Lessons on tasks'],
  connections: ['The links diagram'],
  setup: ['How your work runs', 'Accounts and keys', 'Models', 'Run profiles', 'Release and builder', 'Components', 'Settings', 'Roles and delegations'],
};
const READING = "Reading any workflow's graph and describing your steps";
const sentence = /[A-Za-z][^.]*\.(\s|$)/;
const split = (text, level) => text.split(new RegExp(`^${level} `, 'm')).slice(1).map((s) => ({ head: s.slice(0, s.indexOf('\n')).trim(), body: s.slice(s.indexOf('\n')) }));

test('each page has a section per panel, each with what it shows, the rule and how to use it, and Workflows explains any graph', () => {
  for (const [name, panels] of Object.entries(PAGES)) {
    const file = path.join(MANUAL_DIR, `${name}.md`);
    assert.ok(fs.existsSync(file), `docs/guide/manual/${name}.md exists`);
    const sections = split(fs.readFileSync(file, 'utf8'), '##');
    for (const panel of panels) assert.ok(sections.some((s) => s.head === panel), `${name}.md has a section "${panel}"`);
    for (const { head, body } of sections.filter((s) => s.head !== READING)) {
      const parts = split(body, '###');
      assert.deepEqual(parts.map((p) => p.head), PARTS, `${name}.md "${head}" has the three parts in order`);
      for (const p of parts) assert.match(p.body, sentence, `${name}.md "${head}" has a sentence under "${p.head}"`);
    }
  }
  const reading = split(fs.readFileSync(path.join(MANUAL_DIR, 'workflows.md'), 'utf8'), '##').find((s) => s.head === READING);
  assert.ok(reading, `workflows.md has the section "${READING}"`);
  const parts = split(reading.body, '###');
  assert.ok(parts.length >= 2 && parts.every((p) => sentence.test(p.body)), 'it reads in parts, each with a sentence');
  for (const term of ['# hb:about', '# hb:lane', 'depends_on', 'Flow', 'Time']) assert.ok(reading.body.includes(term), `it explains ${term}`);
});

// One cohort that ran three builds in each window the page reads; the comparison view holds no columns.
const COHORT = 'hornbook-task.implement=claude/claude-opus-5-5 high';
const window = { since: '2026-11-24T00:00:00.000Z', until: '2026-12-01T00:00:00.000Z', rows: [{ measureId: 'runs.count', dimensions: {}, value: 3, sampleSize: 3, cohort: COHORT }] };
const REPORT = { schemaVersion: 2, measures: { 'runs.count': { name: 'Runs', definition: 'Runs', unit: 'runs', source: 'runs.jsonl', observed: 'run' } },
  projects: [{ project: '/p', coverage: {}, releases: [{ release: 'hornbook-0.12.299', at: '2026-11-26T10:00:00.000Z' }], cohorts: [{ key: COHORT, workflow: 'hornbook-task', steps: [{ step: 'implement', provider: 'claude', model: 'claude-opus-5-5', class: 'frontier', effort: 'high' }] }],
    cohortChange: { onlyCurrent: [], onlyPrevious: [] }, current: window, previous: window }] };
const metrics = async (project, args) => (args.includes('--view') ? { schemaVersion: 2, projects: [{ project: '/p', columns: [] }] } : REPORT);

// Every "How this works" link of a body as `page#anchor`, and the one that sits right after `close` (an end tag).
const links = (html) => [...html.matchAll(/<a class="how-link" href="\/p\/shop\/manual\/([^"#]+)(?:#([^"]*))?" aria-label="(How this works: [^"]+)" title="\3">\?<\/a>/g)].map((m) => `${m[1]}#${m[2] ?? ''}`);
const after = (html, close) => {
  const m = new RegExp(`${close}\\s*<a class="how-link" href="/p/shop/manual/([^"#]+)(?:#([^"]*))?" aria-label="(How this works: [^"]+)" title="\\3">\\?</a>`).exec(html);
  return m && `${m[1]}#${m[2] ?? ''}`;
};

test('Workflows, a run, Metrics, Improvements, the Links layout and Setup link their title and panels to existing manual sections', async (t) => {
  const f = await detailFixture({ metrics });
  t.after(() => f.close());
  const at = (route) => page(f.url, route);
  // DH-1571: the first request reads the Metrics reports; its dashboard shows once they have settled. The class
  // attribute is matched, as the page style names `.dash-tiles` too.
  const tiles = 'class="dash-tiles"';
  let dash = '';
  for (let i = 0; i < 500 && !dash.includes(tiles); i++) { dash = await at('/p/shop/metrics'); if (!dash.includes(tiles)) await new Promise((r) => setImmediate(r)); }
  // [address, the title's closing tag, the title link, the panels' [closing tag, link], links that sit without a heading]
  const views = [
    ['/p/shop/workflows', '<h1>Workflows</h1>', 'workflows#the-run-list', [['<h2>Available workflows</h2>', 'workflows#available-workflows']], []],
    [`/p/shop/workflows/run/${ID(1)}`, '<h1>hornbook-task <span class="sign sign-done"><span class="sign-icon" aria-hidden="true">✓</span>Passed</span></h1>', 'workflows#a-runs-page',
      [['<h2>Step graph</h2>', 'workflows#the-step-graph'], ['<h2>Steps</h2>', 'workflows#a-runs-steps']], []],
    ['/p/shop/metrics', '<h1>Metrics</h1>', 'metrics#metrics',
      [['<span class="label">Cohort</span>', 'metrics#the-model-cohort'], ['<h2>Median build time per day</h2>', 'metrics#the-build-time-chart'], ['<h2 class="all-measures">Measures</h2>', 'metrics#the-measure-tables']],
      ['metrics#the-six-week-trend-and-release-ticks']],
    ['/p/shop/improvements', '<h1>Improvements</h1>', 'improvements#improvements',
      [['<h2>Optimisation log</h2>', 'improvements#the-optimisation-log'], ['<h2>Suggestions from runs</h2>', 'improvements#suggestions-from-runs'], ['<h2>Lessons on tasks</h2>', 'improvements#lessons-on-tasks']], []],
    ['/p/shop/tasks?links=1', '<h1>Tasks</h1>', 'connections#the-links-diagram', [], []],
    ['/p/shop/setup', '<h1>Setup</h1>', 'setup#setup', [['work', 'How your work runs'], ['accounts', 'Accounts and keys'], ['models', 'Models'], ['profiles', 'Run profiles'], ['release', 'Release and builder'], ['components', 'Components'], ['settings', 'Settings'], ['roles', 'Roles and delegations']]
      .map(([id, title]) => [`<h2 id="${id}-title">${title}</h2>`, `setup#${title.toLowerCase().replaceAll(' ', '-')}`]), []],
  ];
  const manual = new Map();
  for (const [address, title, titleLink, panels, loose] of views) {
    const body = address === '/p/shop/metrics' ? dash : await at(address);
    assert.equal(after(body, title), titleLink, `${address}: the title carries its "How this works" link`);
    for (const [heading, link] of panels) assert.equal(after(body, heading), link, `${address}: ${heading} carries its "How this works" link`);
    for (const link of loose) assert.ok(links(body).includes(link), `${address}: the page links ${link}`);
    for (const link of links(body)) {
      const [name, anchor] = link.split('#');
      if (!manual.has(name)) manual.set(name, await at(`/p/shop/manual/${name}`));
      assert.ok(manual.get(name).includes(`id="${anchor}"`), `${address}: ${link} names a heading of the manual page ${name}`);
    }
  }
});
