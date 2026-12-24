// DH-2220: All projects draws each project's stage strip, IDEA to ACCEPTANCE, in one Tasks per stage panel. DH-2876: it
// comes after Running now, one compact row per project with the pile-up mark once the history has been read. The view is called in-process over fake task lists and run lists; the page clock is
// fixed. No server, network, browser or real Archon.
import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { T0, runObject } from './ui-workflow-helpers.mjs';
import { OVERVIEW_VIEW } from '../src/ui-overview.mjs';
import { ledgerHistory } from '../src/flow-pace.mjs';
import { STAGE_STRIP_STYLE } from '../src/ui-stage-strip.mjs';

const STAGES = ['IDEA', 'REFINING', 'READY', 'IMPLEMENTING', 'REVIEW', 'VERIFY', 'ACCEPTANCE'];
const project = (key, extra = {}) => ({ key, name: key, ledger: 'abc', needsYou: [], done: [], dir: path.join(TEST_TMP, 'ui-overview-all-stages-none'), ...extra });
const task = (id, stage) => ({ id, title: `Title ${id}`, stage });
const LISTS = {
  shop: [task('DH-1', 'IDEA'), task('DH-2', 'REFINING'), task('DH-3', 'READY'), task('DH-4', 'READY'), task('DH-5', 'VERIFY'), task('DH-6', 'DONE')],
  lab: [task('DH-7', 'READY'), task('DH-8', 'ACCEPTANCE')],
};
// The page's task-list read, per project; one named project's read fails with the marker.
const reader = (fail = '') => async (p) => { if (p.key === fail) throw new Error('list-failure-marker'); return { tasks: LISTS[p.key] ?? [] }; };
// One running build in shop, so Running now is drawn as a panel of its own.
const RUN = { ...runObject({ id: 'run-1', workflow: 'hornbook-task', status: 'running', codebase: { id: 'cb1' }, message: 'Backlog task DH-4 (version x): Task 4' }), current_step_name: 'implement' };

// `history` stands in for the background reading behind the pile-up mark: a project's receipt rows, or null before it answered.
function render(projects, read = reader(), history) {
  const ctx = { now: T0, ...(history && { history }), ownRuns: async (p) => ({ runs: p.key === 'shop' ? [RUN] : [] }) };
  return OVERVIEW_VIEW.route({ project: projects[0], parts: ['overview'], query: new URLSearchParams(), ctx, projects, read, metrics: async () => ({}) });
}

const panel = (body) => {
  const all = body.match(/<section class="panel ov-stages">[\s\S]*?<\/section>/g) ?? [];
  assert.equal(all.length, 1, 'one Tasks per stage panel');
  return all[0];
};
// Each project in the panel: its heading's link and name, then its strip (tiles or the missing line).
const strips = (html) => [...html.matchAll(/<h3><a class="ov-stages-project" href="([^"]*)">([^<]*)<\/a><\/h3>([\s\S]*?)(?=<h3>|<\/section>)/g)].map((m) => ({ href: m[1], name: m[2], strip: m[3] }));
const tiles = (strip) => [...strip.matchAll(/<li data-stage="(\w+)" data-key="([^"]*)"><a class="strip-tile[^"]*" href="([^"]*)"><span class="strip-name">\w+<\/span><span class="strip-count">(\d+)<\/span>/g)]
  .map((m) => ({ stage: m[1], key: m[2], href: m[3], count: Number(m[4]) }));
const counts = (key) => STAGES.map((s) => LISTS[key].filter((t) => t.stage === s).length);

test('All projects draws one strip per project, headed by its name, after the summary table and Running now', async () => {
  const body = await render([project('shop'), project('lab')]);
  const at = ['ov-summary', '<section class="panel ov-running"', '<section class="panel ov-stages">', '<section class="panel ov-done"'].map((s) => body.indexOf(s));
  assert.ok(at.every((i) => i >= 0), `every section is drawn: ${at}`);
  assert.deepEqual([...at].sort((a, b) => a - b), at, 'summary, then what runs, then the stage panel, then Done');
  const html = panel(body);
  assert.match(html, /^<section class="panel ov-stages"><h2>Tasks per stage<\/h2>/);
  const found = strips(html);
  assert.deepEqual(found.map((s) => [s.name, s.href]), [['shop', '/p/shop/overview'], ['lab', '/p/lab/overview']], 'each name links its own Overview');
  for (const s of found) {
    assert.deepEqual(tiles(s.strip).map((t) => t.stage), STAGES, `${s.name}: the seven tiles IDEA to ACCEPTANCE`);
    assert.deepEqual(tiles(s.strip).map((t) => t.count), counts(s.name), `${s.name}: its own counts`);
    assert.ok(!s.strip.includes('strip-pile'), `${s.name}: no pile-up mark before the history is read`);
  }
});

test('every tile on All projects links its project\'s tasks at that stage and carries its live key', async () => {
  for (const s of strips(panel(await render([project('shop'), project('lab')])))) {
    assert.deepEqual(tiles(s.strip).map((t) => [t.href, t.key]), STAGES.map((st) => [`/p/${s.name}/tasks?layout=board#stage-${st}`, `stage:${s.name}:${st}`]));
  }
});

test('a project whose task list cannot be read says missing with the error once, and the other still shows its counts', async () => {
  const body = await render([project('shop'), project('lab')], reader('shop'));
  const [shop, lab] = strips(panel(body));
  assert.equal(shop.name, 'shop');
  assert.deepEqual(tiles(shop.strip), [], 'no tiles, never zeros');
  assert.match(shop.strip, /missing[\s\S]*list-failure-marker/, 'the strip says missing with the reason');
  assert.equal(body.split('list-failure-marker').length - 1, 1, 'the error text appears once on the page');
  assert.ok(!body.includes('task titles cannot be read'), 'no separate problems line');
  assert.deepEqual(tiles(lab.strip).map((t) => t.count), counts('lab'), 'the other project keeps its counts');
});

test('two checkouts that read one backlog draw one strip, from the first named checkout', async () => {
  const body = await render([project('shop', { backlog: 'same' }), project('shop-2', { backlog: 'same' }), project('lab')]);
  assert.deepEqual(strips(panel(body)).map((s) => s.name), ['shop', 'lab']);
  assert.ok(!body.includes('stage:shop-2:'), 'no tile of the second checkout');
});

// DH-2876: shop has three tasks at VERIFY and none landed in three days; lab holds no pile.
const PILED = (...a) => reader()(...a).then((l) => (a[0].key === 'shop' ? { tasks: [...l.tasks, task('DH-8', 'VERIFY'), task('DH-9', 'VERIFY')] } : l));

test('each project is one compact row: zeros are quiet, and the stage where work piles up is marked with its reason', async () => {
  const asked = [];
  const found = strips(panel(await render([project('shop'), project('lab')], PILED, (p) => { asked.push(p.key); return []; })));
  const [shop, lab] = found;
  assert.deepEqual(asked, ['shop', 'lab']);
  for (const s of found) {
    assert.match(s.strip, /^<ol class="stage-strip strip-compact" /, `${s.name}: the compact form of the one stage strip`);
    assert.ok(!s.strip.includes('strip-bar'), `${s.name}: no bars`);
    const quiet = [...s.strip.matchAll(/<li data-stage="(\w+)"[^>]*><a class="strip-tile[^"]*\bstrip-zero\b/g)].map((m) => m[1]);
    assert.deepEqual(quiet, tiles(s.strip).filter((t) => t.count === 0).map((t) => t.stage), `${s.name}: every zero and nothing else is quiet`);
  }
  assert.deepEqual([...shop.strip.matchAll(/<li data-stage="(\w+)"[^>]*><a class="strip-tile strip-pile"/g)].map((m) => m[1]), ['VERIFY']);
  assert.match(shop.strip, /<span class="strip-note" title="3 waiting, none moved on in 3 days">piles up here<\/span>/);
  assert.ok(!lab.strip.includes('strip-pile'), 'a project where nothing piles up has no mark');
  assert.match(STAGE_STRIP_STYLE, /^\.strip-zero [^{]*\{[^}]*color:var\(--muted\)/m, 'a quiet zero is muted');
  assert.match(OVERVIEW_VIEW.style, /^@media \(min-width:761px\)\{\.ov-stage-row\{display:grid/m, 'on a wide window the name and its stages share a row');
});

test('the page never waits for the history: it is drawn without the mark, which a later page shows', async () => {
  const { historyReader } = await import('../src/ui-overview-history.mjs').catch((e) => assert.fail(`the Overview reads the history beside its own reads: ${e.message}`));
  let clock = 0;
  const calls = [];
  const history = historyReader({ now: () => clock, read: (p, args) => new Promise((resolve, reject) => { calls.push({ key: p.key, args, resolve, reject }); }) });
  const queued = [];
  const read = (p, args) => { queued.push(args[0]); return PILED(p); };
  const marks = async () => strips(panel(await render([project('shop'), project('lab')], read, history))).filter((s) => s.strip.includes('strip-pile')).map((s) => s.name);
  assert.deepEqual(await marks(), [], 'drawn at once, without a mark');
  await marks();
  assert.deepEqual(calls.map((c) => [c.key, c.args]), [['shop', ledgerHistory({ ledger: 'abc' })]], 'one history is read at a time, at the page\'s revision');
  calls[0].resolve({ history: [] });
  for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r));
  assert.deepEqual(await marks(), ['shop'], 'a later page has the mark');
  assert.deepEqual(calls.map((c) => c.key), ['shop', 'lab'], 'then the next project\'s');
  calls[1].reject(new Error('history unreadable'));
  for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r));
  clock += 60000;
  assert.deepEqual(await marks(), ['shop'], 'a history that cannot be read leaves its project without a mark');
  assert.equal(calls.length, 2, 'and is not read again at once');
  assert.ok(!queued.includes('history'), 'the reader that serves tasks and the board is never asked for it');
});
