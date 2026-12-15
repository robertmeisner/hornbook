// DH-1886: one stage strip on a project's Overview and in Pipeline's Stages panel, each tile linking its column on the
// Tasks board, and the board opening at phone width on the column such a link names. Both views are called in-process
// over one fake task list; the board's pick script runs in node:vm on the stub document of test/ui-live-dom.mjs. No
// server, network, browser or real Archon.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import { TEST_TMP } from './temp-root.mjs';
import { parse } from './ui-live-dom.mjs';
import { OVERVIEW_VIEW } from '../src/ui-overview.mjs';
import { PIPELINE_VIEW } from '../src/ui-pipeline.mjs';
import { shell } from '../src/ui-shell.mjs';
import { STAGE_STRIP_STYLE } from '../src/ui-stage-strip.mjs';
import { TASKS_VIEW } from '../src/ui-tasks.mjs';

const OPEN = ['IDEA', 'REFINING', 'READY', 'IMPLEMENTING', 'REVIEW', 'VERIFY', 'ACCEPTANCE'];
// With no history, READY and IMPLEMENTING each hold 3 waiting tasks none of which moved on, so the later piles up; IDEA and
// DONE hold more but are not in flight.
const COUNTS = { IDEA: 4, REFINING: 1, READY: 3, IMPLEMENTING: 3, REVIEW: 1, VERIFY: 2, ACCEPTANCE: 0, DONE: 5, CLOSED: 1 };
const TASKS = Object.entries(COUNTS).flatMap(([stage, k]) => Array.from({ length: k }, (_, i) => ({ id: `${stage}-${i + 1}`, title: `Title ${stage} ${i + 1}`, stage })));
const project = { key: 'shop', name: 'shop', ledger: 'abc', needsYou: [], done: [], dir: path.join(TEST_TMP, 'ui-stage-strip-none') };
const read = async (_, args) => (args[0] === 'history' ? { history: [] } : { tasks: TASKS });
const overview = () => OVERVIEW_VIEW.route({ project, parts: ['p', 'shop', 'overview'], query: new URLSearchParams(), ctx: { now: Date.parse('2026-12-10T12:00:00Z'), ownRuns: async () => ({ runs: [] }) }, projects: [project], read, metrics: async () => ({}) });
const pipeline = () => PIPELINE_VIEW.route({ project, parts: ['p', 'shop', 'pipeline'], query: new URLSearchParams(), ctx: { now: Date.parse('2026-12-10T12:00:00Z') }, read });
const strips = (html) => html.match(/<ol class="stage-strip"[\s\S]*?<\/ol>/g) ?? [];
const tiles = (strip) => [...strip.matchAll(/<li data-stage="([A-Z]+)"[^>]*><a class="strip-tile[^"]*" href="([^"]*)">([\s\S]*?)<\/a><\/li>/g)].map(([, stage, href, inner]) => ({ stage, href, inner }));

test('a person sees the same stage strip on the Overview and on Pipeline: seven tiles with their counts, the stage where work waits piling up with its reason', async () => {
  const pages = [await overview(), await pipeline()];
  const [a, b] = pages.map(strips);
  assert.equal(a.length, 1, 'the Overview draws one strip');
  assert.equal(b.length, 1, 'Pipeline draws one strip');
  assert.equal(a[0], b[0], 'the same strip markup on both pages');
  const drawn = tiles(a[0]);
  assert.deepEqual(drawn.map((t) => t.stage), OPEN, 'IDEA to ACCEPTANCE, no DONE or CLOSED');
  for (const t of drawn) assert.match(t.inner, new RegExp(`<span class="strip-count">${COUNTS[t.stage]}</span>`), `${t.stage} shows its count`);
  assert.deepEqual(drawn.filter((t) => t.inner.includes('piles up here')).map((t) => t.stage), ['IMPLEMENTING'], 'of two stages where work waits alike, the later');
  assert.match(drawn.find((t) => t.stage === 'IMPLEMENTING').inner, /3 waiting, none moved on in 3 days/, 'with its reason');
  for (const page of pages) assert.equal(page.split('piles up here').length - 1, 1, 'said once on each page');
  assert.match(pages[1], /<h2>Stages<\/h2>[\s\S]*?<ol class="stage-strip"/, 'Pipeline keeps its Stages heading over the strip');
  assert.ok(!/class="(?:pl|ov)-stage[ "-]/.test(pages.join('')), 'neither page draws its own stage markup');
});

test('every stage count is a link to that stage on the Tasks board, and keeps its live key', async () => {
  for (const page of [await overview(), await pipeline()]) {
    const drawn = tiles(strips(page)[0]);
    assert.deepEqual(drawn.map((t) => t.href), OPEN.map((s) => `/p/shop/tasks#stage-${s}`));
    for (const s of OPEN) assert.match(page, new RegExp(`<li data-stage="${s}" data-key="stage:shop:${s}">`), `${s} keeps its live key`);
  }
});

test('an unreadable task list on the Overview says missing with the reason, never zeros', async () => {
  const html = await OVERVIEW_VIEW.route({ project, parts: ['p', 'shop', 'overview'], query: new URLSearchParams(), ctx: { now: 0, ownRuns: async () => ({ runs: [] }) }, projects: [project], read: async (_, args) => { if (args[0] === 'list') throw new Error('list-failure-marker'); return { history: [] }; }, metrics: async () => ({}) });
  assert.deepEqual(strips(html), [], 'no tiles');
  assert.match(html, /<section class="panel ov-stages">[\s\S]*?missing[\s\S]*?list-failure-marker[\s\S]*?<\/section>/);
});

// DH-2196: both pages over one task list and one ledger history (`history` the rows, or an Error the read throws); the
// tiles each page marks, with the text of the mark.
const NOW = Date.parse('2026-12-10T12:00:00Z');
const hoursAgo = (h) => new Date(NOW - h * 3600_000).toISOString();
const rows = (k, type, extra = {}, prefix = type) => Array.from({ length: k }, (_, i) => ({ task: `${prefix}-${i + 1}`, type, at: hoursAgo(1 + (i % 60)), ...extra }));
const at = (stage, k, extra = {}) => Array.from({ length: k }, (_, i) => ({ id: `${stage}-${i + 1}`, title: `Title ${stage} ${i + 1}`, stage, ...extra }));
async function marked(tasks, history) {
  const answer = async (_, args) => {
    if (args[0] !== 'history') return { tasks };
    if (history instanceof Error) throw history;
    return { history };
  };
  const ctx = { now: NOW, ownRuns: async () => ({ runs: [] }) };
  const pages = [await OVERVIEW_VIEW.route({ project, parts: ['p', 'shop', 'overview'], query: new URLSearchParams(), ctx, projects: [project], read: answer, metrics: async () => ({}) }),
    await PIPELINE_VIEW.route({ project, parts: ['p', 'shop', 'pipeline'], query: new URLSearchParams(), ctx, read: answer })];
  const [a, b] = pages.map((p) => strips(p));
  assert.equal(a.length, 1, 'the Overview draws one strip');
  assert.equal(b.length, 1, 'Pipeline draws one strip');
  assert.equal(a[0], b[0], 'both pages draw the same strip');
  return { tiles: tiles(a[0]), marks: tiles(a[0]).filter((t) => t.inner.includes('piles up here')).map((t) => ({ stage: t.stage, text: t.inner.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim() })) };
}

test('a busy stage that keeps moving is not marked', async () => {
  const history = [...rows(40, 'po-decision', { outcome: 'approve' }), ...rows(40, 'verify')];
  const { marks } = await marked([...at('REFINING', 12), ...at('VERIFY', 12)], history);
  assert.deepEqual(marks, [], '12 waiting at 40 moved on in 3 days is under a day of work: no stage piles up');
});

test('a stage where work waits is marked with its reason', async () => {
  const { marks } = await marked(at('VERIFY', 8), rows(2, 'verify'));
  assert.deepEqual(marks, [{ stage: 'VERIFY', text: 'VERIFY 8 piles up here 8 waiting, about 12 days at this pace' }]);
});

test('paused tasks and parents do not make a stage pile up, and fewer than 3 waiting tasks never do', async () => {
  const tasks = [...at('VERIFY', 2), ...at('VERIFY', 2, { condition: 'PAUSED' }).map((t, i) => ({ ...t, id: `P-${i}` })), { ...at('VERIFY', 1, { children: ['C-1'] })[0], id: 'PARENT-1' }];
  const { marks, tiles: drawn } = await marked(tasks, []);
  assert.match(drawn.find((t) => t.stage === 'VERIFY').inner, /<span class="strip-count">5<\/span>/, 'VERIFY still counts all 5');
  assert.deepEqual(marks, [], '2 waiting tasks, nothing landed: no mark');
});

test('the strip agrees with the flow line when it names landing the bottleneck', async () => {
  // Claimed and not landed two days running, with VERIFY over a day's landings: flowFacts names landing the bottleneck.
  const claims = [...rows(3, 'claim', {}, 'A'), ...rows(3, 'claim', {}, 'B').map((r) => ({ ...r, at: hoursAgo(30) }))];
  const { marks } = await marked([...at('REFINING', 9), ...at('VERIFY', 4)], claims);
  assert.deepEqual(marks.map((m) => m.stage), ['VERIFY'], 'VERIFY, not the larger REFINING');
  assert.match(marks[0].text, /4 waiting, none moved on in 3 days$/);
});

test('when the history cannot be read, both pages keep every count and bar and mark nothing', async () => {
  const { marks, tiles: drawn } = await marked(TASKS, new Error('history-failure-marker'));
  assert.deepEqual(drawn.map((t) => t.stage), OPEN);
  for (const t of drawn) assert.match(t.inner, new RegExp(`<span class="strip-count">${COUNTS[t.stage]}</span>`), `${t.stage} shows its count`);
  assert.equal(drawn.filter((t) => t.inner.includes('strip-bar')).length, 6, 'REFINING to ACCEPTANCE keep their bars');
  assert.deepEqual(marks, []);
});

test('Pipeline\'s Help and its guide page say a stage piles up only when its work waits more than about a day', () => {
  const rule = /piles up only when its work waits more than about a day/;
  assert.match(PIPELINE_VIEW.help, rule);
  assert.match(fs.readFileSync(new URL('../docs/guide/ui-pipeline.md', import.meta.url), 'utf8'), rule);
});

// The style is read as served; each rule is `selectors{declarations}`.
const decl = (sel, prop) => [...STAGE_STRIP_STYLE.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
  .filter(([, sels]) => sels.split(',').map((s) => s.trim()).includes(sel))
  .map(([, , body]) => new RegExp(`(?:^|;)${prop}:([^;]+)`).exec(body)?.[1]).filter(Boolean);

// Moved from test/ui-pipeline.test.mjs and test/ui-overview-dashboard.test.mjs (DH-1737, DH-1775): the strip holds the style.
test('a stage name never breaks inside itself, a tile is never narrower than its name, tiles wrap, and counts take the link colour', () => {
  assert.deepEqual(decl('.strip-name', 'white-space'), ['nowrap'], 'a stage name stays whole');
  assert.deepEqual(decl('.strip-name', 'overflow-wrap'), ['normal'], 'nor breaks anywhere, whatever the shell sets');
  assert.deepEqual(decl('.stage-strip>li', 'min-width'), ['max-content'], 'a tile is never narrower than its name');
  assert.deepEqual(decl('.stage-strip', 'flex-wrap'), ['wrap'], 'tiles wrap');
  assert.ok(!/grid-template-columns/.test(STAGE_STRIP_STYLE), 'no fixed column narrower than a stage name');
  assert.deepEqual(decl('.strip-count', 'color'), ['var(--accent)'], 'a count is drawn in the link colour');
  assert.deepEqual(decl('.strip-name::before', 'background'), ['var(--dot)'], 'each name is led by its stage-colour dot');
  const page = shell([], { key: 'shop', name: 'shop' }, 'overview', '', { views: [OVERVIEW_VIEW, PIPELINE_VIEW] });
  assert.equal(page.split(STAGE_STRIP_STYLE).length - 1, 1, 'every page holds the strip style once');
});

// The Tasks page at phone width over the same list, its board opening by default on Needs you (it holds an item), in the
// stub document with the address `hash`; returns the document, the window and the shown column and current tab. The
// creation-date read fails on the folder that is no repository, which leaves the cards without ages.
async function phoneBoard(hash) {
  const html = await TASKS_VIEW.route({ project: { ...project, dir: TEST_TMP, needsYou: [{ id: 'IDEA-1', outcome: 'Decision' }] }, parts: ['p', 'shop', 'tasks'], query: new URLSearchParams(), ctx: { now: 0 },
    read: async (_, args) => (args[0] === 'list' ? { tasks: TASKS } : {}) });
  const script = /<script id="stage-pick">([\s\S]*?)<\/script>/.exec(html)?.[1];
  assert.ok(script, 'the board page has its pick script');
  const document = parse(html.replace(/<script[\s\S]*?<\/script>/g, ''));
  const win = { document, location: { hash }, matchMedia: (q) => ({ matches: q === '(max-width:760px)' }), history: { replaceState: (_, __, url) => { win.location.hash = url; } } };
  vm.runInNewContext(script, win);
  const state = () => ({
    shown: document.querySelectorAll('.stage-col').filter((c) => c.classList.contains('shown')).map((c) => c.getAttribute('data-stage')),
    current: document.querySelectorAll('.stage-tabs a').filter((a) => a.getAttribute('aria-current') === 'true').map((a) => a.getAttribute('data-stage')),
  });
  return { document, win, state };
}

test('on a phone the board opens on the stage a link names, and its stage tabs keep working after that', async () => {
  assert.deepEqual((await phoneBoard('')).state(), { shown: ['needs-you'], current: ['needs-you'] }, 'with no address the default column stays');
  const { document, win, state } = await phoneBoard('#stage-VERIFY');
  assert.deepEqual(state(), { shown: ['VERIFY'], current: ['VERIFY'] }, 'only the VERIFY column shown and its tab current');
  const nav = document.querySelector('.stage-tabs');
  const ready = nav.querySelector('a[data-stage="READY"]');
  let prevented = false;
  nav.listeners.click({ target: ready, preventDefault: () => { prevented = true; } });
  assert.ok(prevented, 'a tap does not jump');
  assert.deepEqual(state(), { shown: ['READY'], current: ['READY'] }, 'the tapped column shown and its tab current');
  assert.equal(win.location.hash, '#stage-READY', 'the address names the tapped stage');
});

test('the live outline on a stage list item follows the tile corners', () => {
  const radius = decl('.strip-tile', 'border-radius');
  assert.ok(radius.length);
  assert.deepEqual(decl('.stage-strip>li', 'border-radius'), radius);
});
