// DH-1256: each hb ui view is a descriptor, so a new view adds one module and one list entry and never edits src/ui.mjs.
// A fixture view is passed through openUi's `views` option; the page, Help, load and refusal are read over loopback.
// Setup mirrors test/ui-page.test.mjs: a real harness project fixture, a fake console child and an injected health answer.
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { setup, refine, snapshot } from './backlog-helpers.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { noMetrics, noRuns, noSetup } from './ui-page-helpers.mjs';
import { stateName, statePath } from '../src/names.mjs';
import { REGISTERED } from '../src/ui-views.mjs';
import { toolPath } from '../src/tools.mjs';
import { openUi } from '../src/ui.mjs';
import { buildViews } from '../src/ui-views.mjs';
import { NAV_ORDER } from '../src/ui-components.mjs';
import { hashFile, walk, writeFile, writeJson } from '../src/util.mjs';

process.env.HB_HOME = path.join(TEST_TMP, 'home');
const PLATFORM = `${process.platform}-${process.arch}`;
const archonTool = (version) => ({ version, bin: { [PLATFORM]: 'archon' } });

const shopFixture = () => snapshot('ui-views-shop', () => {
  const p = setup(1);
  refine(p.project, 'DH-1', 'claude:coord', { description: 'Views-Description-Marker' });
  return p;
});

function install(project, { name = 'shop' } = {}) {
  const dir = project.project ?? project;
  const state = stateName(dir);
  fs.rmSync(path.join(dir, 'harness.json'), { force: true });
  writeJson(path.join(dir, 'harness.json'), { name, version: '1.0.0' });
  writeJson(statePath(dir, 'active.json'), { release: 'rel-1', content: 'rel-1-content', history: [] });
  writeJson(statePath(dir, 'releases', 'rel-1', 'release.json'), { id: 'rel-1', tools: { archon: archonTool('0.14.0') } });
  writeFile(toolPath('archon', archonTool('0.14.0')), 'fake archon');
  const files = {};
  for (const rel of walk(statePath(dir, 'bin'))) files[`${state}/bin/${rel}`] = hashFile(path.join(statePath(dir, 'bin'), rel));
  writeJson(statePath(dir, 'ledger.json'), { files, preexisting: {}, reused: {} });
  return dir;
}

function options(root, said, signals, views, extra = {}) {
  const child = () => { const c = new EventEmitter(); c.pid = 71000; setImmediate(() => c.emit('spawn')); return c; };
  return {
    port: 0, cwd: root, health: async () => ({ version: '0.14.0' }), consoleSpawn: child, signals, views,
    endImpl: (c) => { c.emit('exit', null); c.emit('close', 0); return Promise.resolve(); },
    consoleEnv: {}, archonHome: path.join(root, 'archon-home'), consolePort: async () => 6600,
    say: (line) => said.push(line), note: () => {}, consoleWaitMs: 20, pollMs: 5, metrics: noMetrics, setup: noSetup, runList: noRuns, ...extra,
  };
}

const ICON = '<svg class="icon fixture" viewBox="0 0 16 16" aria-hidden="true"><path d="M2 2h12"/></svg>';
const HELP = '<strong>Fixture</strong> shows the fixture view.';

function fixtureView(extra = {}) {
  const loaded = [];
  const view = {
    id: 'fixture', label: 'Fixture View', icon: ICON, help: HELP, style: '.fixture-mark{color:red}',
    load: (project) => { loaded.push(project.name); },
    route: ({ project, parts }) => (parts[2] === 'fixture' && parts.length === 3 ? `<h1>Fixture-Body-Marker ${project.name}</h1>` : null),
    ...extra,
  };
  return { view, loaded };
}

// Starts the page with the fixture view and returns what the tests read; the page stops after the test.
async function start(t, views, extra) {
  const root = fs.mkdtempSync(path.join(TEST_TMP, 'ui-views-'));
  const dir = install(shopFixture());
  const said = [];
  const signals = new EventEmitter();
  const run = openUi([dir], options(root, said, signals, views, extra));
  run.catch(() => {});
  // The page ends its task-script reader before it settles, so the test waits for it (DH-1324).
  t.after(() => { signals.emit('SIGTERM'); return run.catch(() => {}); });
  const end = Date.now() + 5000;
  while (!said.some((l) => l.startsWith('hb: ui: '))) {
    if (Date.now() > end) throw new Error('timed out waiting for the page URL');
    await new Promise((r) => setTimeout(r, 10));
  }
  const base = said.find((l) => l.startsWith('hb: ui: ')).slice('hb: ui: '.length);
  return { dir, get: (p) => fetch(new URL(p, base)).then(async (res) => ({ status: res.status, body: await res.text() })) };
}

test('a view passed to openUi gets its nav link, its route inside the shell and its style', async (t) => {
  const { view } = fixtureView();
  const page = await start(t, [view]);
  const home = await page.get('/p/shop/tasks');
  const nav = /<nav class="sections"[\s\S]*?<\/nav>/.exec(home.body)[0];
  assert.ok(nav.includes(`href="/p/shop/fixture">${ICON} Fixture View</a>`), 'the nav link carries the view icon and label');
  // DH-1259: the nav keeps the mockup order and lists any other view after it; Help is in the sidebar footer.
  const order = ['Documents</a>', 'Improvements</a>', 'Fixture View</a>'].map((x) => nav.indexOf(x));
  assert.ok(order[0] > 0 && order[0] < order[1] && order[1] < order[2], 'the link follows the fixed entries');
  assert.ok(!nav.includes('Help</a>'), 'Help is not in the nav');
  assert.ok(home.body.includes('.fixture-mark{color:red}'), 'the view style joins the page style');
  const own = await page.get('/p/shop/fixture');
  assert.equal(own.status, 200);
  assert.match(own.body, /<main class="main"><h1>Fixture-Body-Marker shop<\/h1><\/main>/, 'the body sits in the shell');
  assert.match(own.body, /<a class="section-link on" href="\/p\/shop\/fixture">/, 'the view link is marked on');
  assert.equal((await page.get('/p/shop/fixture/extra')).status, 404, 'a path the view does not own is not found');
});

// DH-1846: Help's cards follow the sidebar, then a view the sidebar does not list, then the Manual; Help has no card.
test('Help lists the view sentence after the sidebar views and before the Manual, and load ran once per project', async (t) => {
  const { view, loaded } = fixtureView();
  const page = await start(t, [view]);
  const help = (await page.get('/p/shop/help')).body;
  const at = (text) => help.indexOf(text);
  assert.ok(at('<strong>Tasks</strong> opens') > 0 && at('<strong>Tasks</strong> opens') < at('<strong>Documents</strong> lists'), 'built-in sentences keep their order');
  assert.ok(at('<strong>Documents</strong> lists') < at('<strong>Improvements</strong>') && at('<strong>Improvements</strong>') < at(HELP) && at(HELP) < at('<strong>Manual</strong> explains'), 'the fixture sentence sits after the sidebar views and before the Manual');
  assert.ok(!help.includes('<strong>Help</strong> is this view.'), 'Help draws no card about itself');
  assert.ok(help.includes("<strong>Documents</strong> lists the project's committed reference Markdown, leaving out task- and issue-bound documents, and searches all of it, read-only.</p>"), 'the Documents sentence is unchanged in its card (DH-1395 text, DH-1478)');
  assert.deepEqual(loaded, ['shop'], 'load ran once for the one project, at start');
  await page.get('/p/shop/fixture');
  await page.get('/p/shop/help');
  assert.equal(loaded.length, 1, 'a request does not load again');
});

test('Help leaves 16px between the view heading and its cards', () => {
  const help = buildViews().find((view) => view.id === 'help');
  assert.match(help.style, /\.help-inner>h2:has\(\+\.help-grid\)\{[^}]*margin-bottom:16px[;}]/);
});

// DH-1478: Help's "What each view shows" is a grid of one card per view; the other sections are `help-box` panels.
const cardsOf = (body) => [...body.matchAll(/<article class="help-card">([\s\S]*?)<\/article>/g)].map((m) => m[1]);
const wordsOf = (html) => html.replace(/<[^>]*>/g, ' ').split(/\s+/).filter(Boolean).length;
const outsideFold = (card) => card.replace(/<details[\s\S]*?<\/details>/g, '');
// The card of view `id`: the one whose title links the view.
const cardFor = (cards, id) => cards.find((c) => c.includes(`href="/p/shop/${id}"`)) ?? '';
// The views in Help's card order (DH-1846): the sidebar's, then any other by label, then the Manual; Help has none.
const helpOrder = (views) => [...NAV_ORDER.map((id) => views.find((v) => v.id === id)),
  ...views.filter((v) => ![...NAV_ORDER, 'manual', 'help'].includes(v.id)).sort((a, b) => a.label.localeCompare(b.label)),
  views.find((v) => v.id === 'manual')];

test('Help shows one card per view but Help, in sidebar order, with its icon, label and link (DH-1478, DH-1846)', async (t) => {
  const { view } = fixtureView();
  const page = await start(t, [view]);
  const cards = cardsOf((await page.get('/p/shop/help')).body);
  const views = helpOrder(buildViews([view]));
  assert.equal(cards.length, views.length, 'exactly one card per registered view but Help, plus the fixture');
  views.forEach((v, n) => {
    assert.ok(cards[n].includes(v.icon), `card ${n + 1} carries the ${v.id} icon`);
    assert.match(cards[n], new RegExp(`<h3>.*${v.label}`), `card ${n + 1} is headed by the ${v.id} label`);
    assert.ok(cards[n].includes(`href="/p/shop/${v.id}"`), `card ${n + 1} links /p/shop/${v.id}`);
  });
});

test('a view card shows help of at most 80 words whole and folds a longer one after its first sentence (DH-1478)', async (t) => {
  const first = '<strong>Long</strong> opens the long fixture, which holds many words so that its help runs past the limit.';
  const second = 'Second-Sentence-Marker: ' + Array(5).fill('every word here only fills the card so that it runs long and has to fold').join(' ') + '.';
  const third = 'Third-Sentence-Marker closes the long help.';
  const { view } = fixtureView({ id: 'long', label: 'Long View', help: `${first} ${second} ${third}` });
  assert.ok(wordsOf(view.help) > 80, 'the fixture help is over 80 words');
  const page = await start(t, [view]);
  const cards = cardsOf((await page.get('/p/shop/help')).body);
  const views = buildViews([view]);
  for (const card of cards) {
    for (const [, para] of outsideFold(card).matchAll(/<p>([\s\S]*?)<\/p>/g)) assert.ok(wordsOf(para) <= 80, `a card paragraph outside a fold has at most 80 words: ${para.slice(0, 60)}`);
  }
  const long = cardFor(cards, 'long');
  assert.ok(outsideFold(long).includes(`<p>${first}</p>`), 'the first sentence is in the card');
  const fold = /<details class="more"><summary>More<\/summary>([\s\S]*?)<\/details>/.exec(long)?.[1] ?? '';
  assert.ok(fold.includes(second) && fold.includes(third), 'the other two sentences are inside the fold');
  assert.ok(!outsideFold(long).includes('Second-Sentence-Marker') && !outsideFold(long).includes('Third-Sentence-Marker'), 'and not outside it');
  views.filter((v) => v.id !== 'help').forEach((v) => {
    const card = cardFor(cards, v.id);
    if (wordsOf(v.help) <= 80) assert.ok(!card.includes('<details') && card.includes(v.help), `the ${v.id} card shows its help whole, unfolded`);
  });
});

// DH-1884: the `help-box` sections are the shared panel, each under its own heading and in their order.
test('Help draws its other sections as the shared panel (DH-1884)', () => {
  const help = REGISTERED.find((v) => v.id === 'help');
  const body = help.route({ project: { key: 'shop' }, parts: ['p', 'shop', 'help'], named: [], views: [] });
  const boxes = [...body.matchAll(/<(\w+) class="([^"]*)"><h2>([^<]*)<\/h2>/g)].filter((m) => m[2].includes('help-box'));
  assert.deepEqual(boxes.map((m) => m[3]), ['Project selection and links', 'How to read the backlog', 'Who decides what',
    'When something looks wrong or stale', 'Commands for a project checkout'], 'the five help boxes keep their headings and order');
  for (const [open, , cls, title] of boxes) assert.ok(open.startsWith('<section class="panel') && cls.split(' ').includes('help-box'), `${title} is a panel: ${open}`);
});

test('a view card links the manual page its view declares, and the Manual card has no second manual link (DH-1478)', async (t) => {
  const { view } = fixtureView({ manual: 'index' });
  const page = await start(t, [view]);
  const cards = cardsOf((await page.get('/p/shop/help')).body);
  const fixture = cardFor(cards, 'fixture');
  // The link names the page's title heading (`# The hb ui manual`), so every How this works link names a heading.
  assert.match(fixture, /<a class="how-link" href="\/p\/shop\/manual\/index#the-hb-ui-manual" aria-label="How this works" title="How this works">\?<\/a>/, 'the fixture card links its manual page at its title');
  const manual = cardFor(cards, 'manual');
  assert.equal((manual.match(/href="\/p\/shop\/manual[/"]/g) ?? []).length, 1, 'the Manual card links only its own view');
  assert.ok(!manual.includes('how-link'), 'the Manual card carries no "?" link');
});

// Runs openUi with these views and returns the error it rejects with. A page that starts instead is stopped and
// reported by its announced URL, so a missing refusal fails here and never hangs the test.
async function refusal(views) {
  const root = fs.mkdtempSync(path.join(TEST_TMP, 'ui-views-dup-'));
  const dir = install(shopFixture());
  const said = [];
  const signals = new EventEmitter();
  const settled = openUi([dir], options(root, said, signals, views)).then(() => null, (e) => e);
  const watch = setInterval(() => { if (said.length) signals.emit('SIGTERM'); }, 20);
  const error = await settled;
  clearInterval(watch);
  assert.deepEqual(said, [], 'no page URL was announced');
  assert.ok(!fs.existsSync(statePath(dir, 'ui-page.json')), 'no page start record was written');
  return error;
}

test('openUi refuses two views with one id, naming it, before any server listens', async () => {
  const a = fixtureView().view;
  const b = fixtureView({ label: 'Other' }).view;
  assert.match((await refusal([a, b]))?.message ?? 'started', /"fixture"/);
});

test('openUi refuses an id the page already uses and a view without an id or a label', async () => {
  assert.match((await refusal([fixtureView({ id: 'docs' }).view]))?.message ?? 'started', /"docs"/, 'the registered Documents id is taken');
  assert.match((await refusal([fixtureView({ id: 'help' }).view]))?.message ?? 'started', /"help"/, 'Help is the page\'s own id');
  assert.match((await refusal([fixtureView({ id: '' }).view]))?.message ?? 'started', /needs an id/);
  assert.match((await refusal([fixtureView({ label: '' }).view]))?.message ?? 'started', /nonempty label/);
});

// DH-1471: what a lead used to say about its data sources, read times and read-only nature is in the view's Help
// sentence. DH-1846: the one-sentence purpose left too, into the view's manual page, so an index page has no lead at
// all. Metrics and Setup get readers that answer.
const INDEX = ['overview', 'tasks', 'workflows', 'docs', 'metrics', 'decisions', 'improvements', 'setup'];
const WORKING = {
  metrics: async () => ({ schemaVersion: 2, measures: {}, projects: [] }),
  setup: { doctor: async () => ({}), task: async () => ({}), settings: async () => ({}), env: {} },
};
const plain = (html) => html.replace(/<[^>]*>/g, '').replace(/&[#\w]+;/g, "'").trim();
const MOVED = {
  workflows: ['The run list and the strip above it update every 15 seconds while you look at the page', "A settled run's verdict, time, tokens and cost come from the project's run journal and run records; an active run's from Archon.",
    'A value that was never recorded is a dash; hover it for the reason.', 'Open a run for its steps, tools, log and artifacts; for controls open it in Archon.'],
  setup: ['kept until it restarts', 'a recent hb doctor result is reused across a restart', "changes no setting and never shows a key's value", 'How your work runs'],
  improvements: ['Everything here is recorded text shown as data; this view changes nothing and runs nothing.'],
  decisions: ["approvals and acceptances are on each task's page"],
};

test('no index page has a lead, what moved to Help is in its Help sentence, and no title names the project', async (t) => {
  const page = await start(t, [], WORKING);
  for (const id of INDEX) {
    const res = await page.get(`/p/shop/${id}`);
    assert.equal(res.status, 200, `${id} answers`);
    const main = /<main class="main">([\s\S]*)<\/main>/.exec(res.body)?.[1] ?? '';
    assert.ok(!main.includes('<p class="lead">'), `${id} has no lead`);
    const help = plain(REGISTERED.find((v) => v.id === id).help);
    for (const moved of MOVED[id] ?? []) assert.ok(help.includes(plain(moved)), `${id}: its Help sentence says "${moved}"`);
    const h1 = /<h1>[\s\S]*?<\/h1>/.exec(res.body)?.[0] ?? '';
    if (id === 'workflows' || id === 'decisions') assert.ok(h1 && !h1.includes('shop'), `${id}: the title does not name the project: ${h1}`);
  }
});

test('the text moved out of each lead is in that view\'s Help sentence, after the sentence it had', async (t) => {
  const byId = new Map(REGISTERED.map((v) => [v.id, v.help]));
  for (const [id, texts] of Object.entries(MOVED)) for (const text of texts) assert.ok(byId.get(id).includes(text), `${id} Help says "${text}"`);
  assert.ok(byId.get('docs').startsWith("<strong>Documents</strong> lists the project's committed reference Markdown, leaving out task- and issue-bound documents, and searches all of it, read-only."), 'the Documents sentence is kept as its prefix');
  const page = await start(t, []);
  const help = (await page.get('/p/shop/help')).body;
  for (const [id, texts] of Object.entries(MOVED)) for (const text of texts) assert.ok(help.includes(text), `the Help page shows the ${id} text "${text}"`);
});

// DH-1752: the Setup card defines the words the page is written in, each in a sentence of its own.
test('the Setup Help card defines provider, model, effort, account or key, profile and job', () => {
  const help = REGISTERED.find((v) => v.id === 'setup').help;
  for (const word of ['provider', 'model', 'effort', 'account or key', 'profile', 'job']) {
    assert.match(help, new RegExp(`<dfn>${word}</dfn> is [^.<]{12,}\\.`), `the Setup card defines "${word}"`);
  }
});
