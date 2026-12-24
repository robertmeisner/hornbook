// DH-1846: each hb ui page explains itself through one Help entry. A section's manual link is one quiet "?" whose
// accessible name is "How this works: <section>"; the sentences that only said what a page is moved into the manual; Help and the
// Manual list the views in the sidebar's order; the Tasks Links layout's manual page is called Links. Every page is
// rendered in-process from its view's route with stubbed reads: no server, console or browser.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { noMetrics } from './ui-page-helpers.mjs';
import { DECISIONS_VIEW } from '../src/ui-decisions.mjs';
import { DOCUMENTS_VIEW } from '../src/ui-documents.mjs';
import { renderFlow } from '../src/ui-flow.mjs';
import { HELP_VIEW } from '../src/ui-help.mjs';
import { improvementsView } from '../src/ui-improvements.mjs';
import { MANUAL_DIR, MANUAL_VIEW } from '../src/ui-manual.mjs';
import { METRICS_VIEW } from '../src/ui-metrics.mjs';
import { OVERVIEW_VIEW } from '../src/ui-overview.mjs';
import { SETUP_VIEW } from '../src/ui-setup.mjs';
import { shell } from '../src/ui-shell.mjs';
import { TASKS_VIEW } from '../src/ui-tasks.mjs';
import { REGISTERED } from '../src/ui-views.mjs';
import { WORKFLOWS_VIEW } from '../src/ui-workflows.mjs';

const NOW = Date.parse('2026-12-11T10:00:00.000Z');
const MIN = 60_000;
const iso = (ms) => new Date(ms).toISOString();
const RUN = '00000001-0000-4000-8000-000000000001';

// A project folder with one settled run in its journal, so Workflows has a run page to draw.
function projectDir() {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'help-entry-'));
  fs.mkdirSync(path.join(dir, '.hornbook'));
  const artifacts = path.join(dir, 'artifacts', RUN);
  fs.mkdirSync(artifacts, { recursive: true });
  fs.writeFileSync(path.join(artifacts, 'run-record.json'), JSON.stringify({ run: RUN, workflow: 'hornbook-task', verdict: 'passed', startedAt: iso(NOW - 10 * MIN), completedAt: iso(NOW - 5 * MIN) }));
  const rows = [{ launch: 'l1', run: RUN, workflow: 'hornbook-task', task: 'DH-1' }, { run: RUN, workflow: 'hornbook-task', verdict: 'passed', at: iso(NOW - 5 * MIN), artifacts, usd: 1, tokens: 10 }];
  fs.writeFileSync(path.join(dir, '.hornbook', 'runs.jsonl'), rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
  return dir;
}

// Metrics answers its reads in the background; the route is asked again until no read is pending.
async function settled(render) {
  for (let i = 0; i < 100; i++) {
    const html = await render();
    if (!html.includes(' data-pending>')) return html;
    await new Promise((resolve) => setImmediate(resolve));
  }
  throw new Error('a read stayed pending');
}

// Every page this task changes, rendered once per file: the six pages of criterion 1 and the other views with a lead.
let rendered;
async function pages() {
  if (rendered) return rendered;
  const dir = projectDir();
  const project = { key: 'shop', name: 'shop', ledger: 'abc', needsYou: [], agentQueue: [], done: [], dir };
  const ctx = { now: NOW, ownRuns: async () => ({ runs: [] }) };
  const read = async () => ({ tasks: [{ id: 'DH-1', title: 'One task', stage: 'READY', ordinal: 1 }] });
  const query = new URLSearchParams();
  const unread = async () => { throw new Error('not read in this test'); };
  rendered = {
    overview: await OVERVIEW_VIEW.route({ project, parts: ['p', 'shop', 'overview'], query, ctx, projects: [project], read, metrics: noMetrics }),
    tasks: await TASKS_VIEW.route({ project, parts: ['p', 'shop', 'tasks'], query, ctx, read }),
    metrics: await settled(() => METRICS_VIEW.route({ project, parts: ['p', 'shop', 'metrics'], query, ctx, metrics: unread })),
    setup: await settled(() => SETUP_VIEW.route({ project, parts: ['p', 'shop', 'setup'], ctx, setup: { doctor: unread, task: unread, settings: unread, release: unread, manifest: unread, profiles: unread, journal: unread, env: {} } })),
    run: await WORKFLOWS_VIEW.route({ project, parts: ['p', 'shop', 'workflows', 'run', RUN], query, ctx }),
    workflows: await WORKFLOWS_VIEW.route({ project, parts: ['p', 'shop', 'workflows'], query, ctx }),
    decisions: await DECISIONS_VIEW.route({ project: { ...project, decisionData: { decisions: [], unavailable: [], taskIds: new Set() } }, parts: ['p', 'shop', 'decisions'], ctx }),
    docs: DOCUMENTS_VIEW.route({ project: { ...project, docs: { dir, commit: 'a'.repeat(40), files: new Map(), images: new Map(), omitted: 0 } }, parts: ['p', 'shop', 'docs'], query }),
    improvements: improvementsView(project, { read: (args) => (args[0] === 'optimise' ? { halfLifeDays: 7, entries: [] } : { tasks: [] }), now: NOW }),
  };
  return rendered;
}

const manual = (page) => fs.readFileSync(path.join(MANUAL_DIR, `${page}.md`), 'utf8');
const anchors = (html) => html.match(/<a class="how-link"[^>]*>[\s\S]*?<\/a>/g) ?? [];

test('criterion 1: every manual link shows a quiet "?" and says How this works and what it explains', async () => {
  const all = await pages();
  for (const id of ['overview', 'tasks', 'metrics', 'setup', 'run']) {
    const html = all[id];
    const links = anchors(html);
    assert.ok(links.length >= 1, `${id} has a manual link`);
    for (const a of links) {
      assert.match(a, />\?<\/a>$/, `${id}: the link shows "?": ${a}`);
      assert.match(a, / aria-label="How this works: [^"]+"/, `${id}: a screen reader hears How this works: ${a}`);
      assert.match(a, / title="How this works: [^"]+"/, `${id}: hovering it says How this works: ${a}`);
    }
    assert.ok(!html.includes('>How this works<'), `${id} shows no visible How this works text`);
  }
});

// Each removed sentence: the view whose page showed it, its fixed words, and the manual page that now says them.
const MOVED = [
  ['overview', 'active runs and work done in the last 24 hours', 'overview'],
  ['tasks', 'in a column for its stage, newest Done first; decisions happen in chat', 'tasks'],
  ['tasks', 'Scroll sideways for more stages', 'tasks'],
  ['decisions', 'What waits for a decision, then what the project has decided; decisions are made in chat, not on this page.', 'decisions'],
  ['docs', "The project's committed Markdown, read-only.", 'documents'],
  ['workflows', 'Run progress, verdicts and resource use of this checkout.', 'workflows'],
  ['metrics', 'How fast and how well delivery goes for one model cohort, beside the previous period and over six weeks.', 'metrics'],
  ['setup', 'How the harness is set up for', 'setup'],
  ['improvements', 'What the harness tried, measured and suggested.', 'improvements'],
];
// The manual's own text, its links reduced to their words, so a sentence that links a glossary term still matches.
const plain = (md) => md.replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/\s+/g, ' ').toLowerCase();

test('criterion 2: pages open with their content, and each sentence that only explained a page is in its manual page', async () => {
  const all = await pages();
  for (const [id, words, page] of MOVED) {
    assert.ok(!all[id].includes(words.replace(/'/g, '&#39;')) && !all[id].includes(words), `${id} no longer shows "${words}"`);
    assert.ok(plain(manual(page)).includes(words.toLowerCase()), `${page}.md says "${words}"`);
  }
  for (const [id, html] of Object.entries(all)) assert.ok(!/<p class="lead">(?:Every task of|How the harness|Decisions, )/.test(html), `${id} has no describing lead`);
  assert.ok(!all.tasks.includes('stage-hint'), 'the board has no scroll hint');
  assert.ok(!all.improvements.includes('<dt>Change it</dt>'), 'the retrospective has no Change it row');
  assert.ok(plain(manual('improvements')).includes('start one by hand with `hb run hornbook-retro --as <host>:<name>`'), 'improvements.md says how to change and start the retrospective');
  // A run whose steps recorded their durations: the Flow note keeps its wall time as one fact, without the explanation.
  const step = (id, deps, at) => ({ id, deps, state: 'completed', hot: false, reason: null, round: null, kind: 'agent', gate: false, bookkeeping: false, pass: null, max: null, durationMs: 5 * MIN, startedAt: at, cost: null, model: null, lane: 'Work' });
  const flow = renderFlow({ nodes: [step('prepare', [], 0), step('build', ['prepare'], 5 * MIN)] }, 'run');
  assert.ok(!flow.includes('each column is one dependency level') && !flow.includes('each step starts when'), 'the Flow note explains nothing');
  assert.match(flow, /<p class="muted flow-note">Wall time 10 min 00 s<\/p>/, 'the wall time stays as one fact');
  for (const words of ['each column is one dependency level', 'each step starts when the steps it waited for end']) {
    assert.ok(plain(manual('workflows')).includes(words), `workflows.md says "${words}"`);
  }
});

// The sidebar's links in order, read from the page the shell draws.
const SIDEBAR = (() => {
  const p = { key: 'shop', name: 'shop', ledger: 'abc', needsYou: [], agentQueue: [] };
  const html = shell([p], p, 'overview', '', { views: REGISTERED, pagePort: 1, running: 0 });
  return [...html.matchAll(/<a class="section-link[^"]*" href="\/p\/shop\/([^"]+)"/g)].map((m) => m[1]);
})();

test('criterion 3: Help lists its view cards in the sidebar order, then the Manual, with no card about Help', () => {
  assert.deepEqual(SIDEBAR, ['overview', 'workflows', 'tasks', 'docs', 'decisions', 'metrics', 'setup', 'improvements']);
  const help = HELP_VIEW.route({ project: { key: 'shop' }, parts: ['p', 'shop', 'help'], named: [], views: REGISTERED });
  const cards = [...help.matchAll(/<article class="help-card"><h3><a href="\/p\/shop\/([^"]+)">/g)].map((m) => m[1]);
  assert.deepEqual(cards, [...SIDEBAR, 'fun', 'manual'], 'one card per sidebar view in its order, then Fun mode and the Manual');
  assert.ok(!help.includes('Help</strong> is this view'), 'no card describes Help itself');
});

const sideList = (html) => [...html.match(/<nav class="doc-nav" aria-label="Manual">([\s\S]*?)<\/nav>/)[1].matchAll(/<a [^>]*>([^<]*)<\/a>/g)].map((m) => m[1]);
const ORDER = ['The hb ui manual', 'Overview', 'Workflows', 'Tasks', 'Links', 'Documents', 'Decisions', 'Metrics', 'Setup', 'Improvements', 'Help', 'Glossary', 'Fun mode'];

test('criterion 3: the Manual side list reads the index, the views in sidebar order with Links after Tasks, then Help and the Glossary', () => {
  const html = MANUAL_VIEW.route({ project: { key: 'shop' }, parts: ['p', 'shop', 'manual'] });
  assert.deepEqual(sideList(html), ORDER);
  const pages = [...manual('index').split(/^## Pages$/m)[1].matchAll(/^- \[([^\]]+)\]/gm)].map((m) => m[1]);
  assert.deepEqual(pages, ORDER.slice(1), 'the index lists its pages in the same order');
});

test('criterion 4: the Links layout has one name, Links, at its old address', () => {
  const html = MANUAL_VIEW.route({ project: { key: 'shop' }, parts: ['p', 'shop', 'manual', 'connections'] });
  assert.ok(sideList(html).includes('Links') && !sideList(html).includes('Connections'), 'the side list names the page Links');
  assert.match(html, /<h1 id="links">Links<\/h1>/, '/manual/connections opens the page titled Links');
  assert.ok(!manual('index').includes('Connections'), 'index.md never says Connections');
  assert.match(manual('index'), /^- \[Links\]\(connections\.md\)/m, 'index.md names the page Links');
});

// DH-1915: on a phone a heading that takes two lines kept the whole width of its wrapping flex line, so its "?" dropped
// to a line of its own. The shell style caps such a heading's width below the line's by at least the mark (1.6em of
// 12px text), the margin before it (8px) and the widest flex gap it sits in (Overview's 12px).
const PAGE = (() => {
  const p = { key: 'shop', name: 'shop', ledger: 'abc', needsYou: [], agentQueue: [] };
  return shell([p], p, 'overview', '', { views: REGISTERED, pagePort: 1, running: 0 });
})();
// A rule's declarations by its exact selector, comments left out.
const rule = (css, selector) => [...css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter((m) => m[1].trim() === selector).map((m) => m[2]).join(';');

test('DH-1915 criterion 1: a heading a "?" follows leaves room on its line for the mark', () => {
  const body = rule(PAGE, ':is(h1,h2,h3):not(.pane-title):has(+.how-link)');
  assert.ok(body, 'the shell style has the rule for a heading a mark follows');
  const room = body.match(/max-width:calc\(100% - (\d+(?:\.\d+)?)px\)/);
  assert.ok(room, `the heading's max-width is below 100%: ${body}`);
  assert.ok(Number(room[1]) >= 1.6 * 12 + 8 + 12, `the room left (${room[1]}px) holds the mark, its margin and the gap`);
});

// A Metrics report of one cohort with no measures, enough for the dashboard to draw its tiles and their how line.
const KEY = 'hornbook-task.implement=claude/claude-opus-5-5 high';
const windowOf = (since, until) => ({ since, until, rows: [{ measureId: 'runs.count', cohort: KEY, dimensions: {}, value: 5, sampleSize: 5, eligibleCount: 5, sourceCoverage: 'complete' }], headline: {} });
const report = () => ({
  schemaVersion: 2, measures: { 'runs.count': { name: 'Runs', definition: 'd', unit: 'runs', source: 's' } },
  projects: [{
    project: '/p', coverage: {}, cohortChange: { onlyCurrent: [], onlyPrevious: [] },
    cohorts: [{ key: KEY, workflow: 'hornbook-task', steps: [{ step: 'implement', provider: 'claude', model: 'claude-opus-5-5', class: 'frontier', effort: 'high' }] }],
    current: windowOf('2026-12-04T00:00:00.000Z', '2026-12-11T00:00:00.000Z'), previous: windowOf('2026-11-27T00:00:00.000Z', '2026-12-04T00:00:00.000Z'),
  }],
});

test('DH-2897: above the Metrics tiles stands only the sign of an activated release with the "?" of the trend, and only where a release was activated', async () => {
  // Each case has its own project key, so the view's kept report of another never answers it.
  const top = async (key, releases) => {
    const project = { key, name: key, dir: '/nowhere' }, data = report();
    data.projects[0].releases = releases;
    const body = await settled(() => METRICS_VIEW.route({ project, parts: ['p', key, 'metrics'], query: new URLSearchParams(), ctx: { now: NOW }, metrics: async () => data }));
    const at = body.indexOf('<div class="dash-tiles">');
    assert.ok(at > 0, 'Metrics draws its tiles');
    // What stands between the opening of the tiles' part and the tiles.
    return body.slice(body.indexOf('<div id="metrics-trend"'), at);
  };
  assert.equal(anchors(await top('quiet', [])).length, 0, 'no line without a release');
  const marked = await top('tiles', [{ release: 'hornbook-0.12.299', at: '2026-12-08T10:00:00.000Z' }]);
  assert.doesNotMatch(marked, /Headline tiles|Six-week trend</);
  assert.match(marked, /Release activated<\/span><a class="how-link" href="[^"]*#the-six-week-trend-and-release-ticks"/);
  assert.equal(anchors(marked).length, 1);
});

// DH-2880: a card's first line is one sentence on what the view is for; a longer help text stays whole under More.
test('DH-2880: every Help card opens with one sentence on what its view is for, the longer texts whole under More', () => {
  const help = HELP_VIEW.route({ project: { key: 'shop' }, parts: ['p', 'shop', 'help'], named: [], views: REGISTERED });
  const cards = Object.fromEntries([...help.matchAll(/<article class="help-card"><h3><a href="\/p\/shop\/([^"]+)">([\s\S]*?)<\/article>/g)].map((m) => [m[1], m[2]]));
  assert.deepEqual(Object.keys(cards), [...SIDEBAR, 'fun', 'manual']);
  const words = (html) => html.replace(/<[^>]*>/g, '').trim();
  const openings = Object.entries(cards).map(([id, card]) => {
    const first = words(/<\/h3>\s*<p>([\s\S]*?)<\/p>/.exec(card)[1]);
    const label = REGISTERED.find((v) => v.id === id).label;
    assert.match(first, /^[A-Z][^.!?]*\.$/, `${id}: one sentence: ${first}`);
    assert.ok(first.split(' ').length <= 25, `${id}: a short one: ${first}`);
    assert.ok(!first.startsWith(label), `${id}: it says what the view is for, not again its name: ${first}`);
    return first;
  });
  assert.equal(new Set(openings).size, openings.length, 'each its own');
  for (const [id, old] of [['overview', 'Overview links to the last 24 hours of open failed attempts'], ['tasks', 'Tasks opens on Links, which draws each task']]) {
    const more = cards[id].indexOf('<details class="more"><summary>More</summary>');
    assert.ok(more > 0 && !words(cards[id].slice(0, more)).includes(old), `${id}: the old opening no longer leads`);
    assert.ok(words(cards[id].slice(more)).includes(old), `${id}: it stays under More`);
  }
});
