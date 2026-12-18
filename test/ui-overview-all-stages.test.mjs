// DH-2220: All projects draws each project's stage strip, IDEA to ACCEPTANCE, under the summary table and before Running
// now, in one Tasks per stage panel. The view is called in-process over fake task lists and run lists; the page clock is
// fixed. No server, network, browser or real Archon.
import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { T0, runObject } from './ui-workflow-helpers.mjs';
import { OVERVIEW_VIEW } from '../src/ui-overview.mjs';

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

function render(projects, read = reader()) {
  const ctx = { now: T0, ownRuns: async (p) => ({ runs: p.key === 'shop' ? [RUN] : [] }) };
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

test('All projects draws one strip per project, headed by its name, after the summary table and before Running now', async () => {
  const body = await render([project('shop'), project('lab')]);
  const at = ['ov-summary', '<section class="panel ov-stages">', '<section class="panel ov-running"'].map((s) => body.indexOf(s));
  assert.ok(at.every((i) => i >= 0), `every section is drawn: ${at}`);
  assert.deepEqual([...at].sort((a, b) => a - b), at, 'summary, then the stage panel, then Running now');
  const html = panel(body);
  assert.match(html, /^<section class="panel ov-stages"><h2>Tasks per stage<\/h2>/);
  const found = strips(html);
  assert.deepEqual(found.map((s) => [s.name, s.href]), [['shop', '/p/shop/overview'], ['lab', '/p/lab/overview']], 'each name links its own Overview');
  for (const s of found) {
    assert.deepEqual(tiles(s.strip).map((t) => t.stage), STAGES, `${s.name}: the seven tiles IDEA to ACCEPTANCE`);
    assert.deepEqual(tiles(s.strip).map((t) => t.count), counts(s.name), `${s.name}: its own counts`);
    assert.ok(!s.strip.includes('strip-pile'), `${s.name}: no pile-up mark`);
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
