import { statePath } from '../src/names.mjs';
import { writeJson } from '../src/util.mjs';
// DH-1604: the hb ui top bar counts the project in view: a project's own page counts that project, All projects every
// named project, and the counters' hover names which. Paused runs are counted apart from running ones. The shell and the
// running count are called in-process over plain folders with an injected run list: no Archon, network or browser.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { clock, project, row, serve } from './ui-fun-fixture.mjs';
import { T0, runObject } from './ui-workflow-helpers.mjs';
import { ownRunsReader, runningCount } from '../src/ui-own-runs.mjs';
import { shell } from '../src/ui-shell.mjs';
import { aboutThing } from '../src/ui-assets/fun/world-card.mjs';
import { REGISTERED } from '../src/ui-views.mjs';

// A plain folder is its own checkout, so a run whose origin is that folder is the project's own.
const folder = () => fs.mkdtempSync(path.join(TEST_TMP, 'topbar-scope-'));
const shop = { dir: folder(), key: 'shop', name: 'Shop', needsYou: [{ id: 'DH-1' }, { id: 'DH-2' }], agentQueue: [] };
const lab = { dir: folder(), key: 'lab', name: 'Lab', needsYou: [{ id: 'DH-7' }], agentQueue: [] };
const projects = [shop, lab];
const topBar = (html) => /<header class="topbar">[\s\S]*?<\/header>/.exec(html)[0];
// The top bar of `/p/shop/<view>`, or of `/live` with `all`.
const bar = (view, running, all = false) => topBar(shell(projects, all ? projects[0] : shop, view, '', { views: REGISTERED, pagePort: 1, running, all }));
// The counters group: its title and what it holds. HTML gives an element without a title of its own the title of its
// nearest ancestor that has one, so the group's title is each counter's.
const counters = (html) => {
  const m = /<div class="counters" title="([^"]*)">([\s\S]*?)<\/div>/.exec(html);
  assert.ok(m, `the counters carry a title: ${html}`);
  return { title: m[1], inner: m[2] };
};

test('need you counts the project in view on its own page and every named project on All projects', () => {
  assert.ok(bar('tasks', 0).includes('<span class="counter amber">2 need you</span>'), 'Shop\'s Tasks counts Shop only');
  assert.ok(bar('live', 0, true).includes('<span class="counter amber">3 need you</span>'), 'All projects counts both');
});

// DH-1737: each counter is a link to the part that lists what it counts, on the page's project or on All projects. DH-3004:
// those are parts of Live; what waits for a person and what stands still are listed together.
test('each counter links the part of Live that lists what it counts; need you is amber only above 0', () => {
  const links = (html) => Object.fromEntries([...counters(html).inner.matchAll(/<a class="counter-link" href="([^"]*)">([\s\S]*?)<\/a>/g)].map(([, href, inner]) => [inner.replace(/<[^>]*>/g, '').replace(/\d+/g, 'N'), href]));
  const every = { count: 2, paused: 1, landings: 1 };
  for (const [at, all] of [['/p/shop/live', false], ['/live', true]]) for (const view of ['live', 'metrics']) {
    assert.deepEqual(links(bar(view, every, all)), { 'N runs': `${at}#part-agents`, 'N landing': `${at}#part-landing`, 'N paused': `${at}#part-first`, 'N need you': `${at}#part-first` }, at);
  }
  assert.deepEqual(links(bar('workflows', every, true)), { 'N runs': '/combined-runs#running-now', 'N landing': '/live#part-landing', 'N paused': '/live#part-first', 'N need you': '/live#part-first' }, 'Runs on all systems lists its runs itself');
  const none = { ...shop, needsYou: [] };
  const zero = topBar(shell([none], none, 'tasks', '', { views: REGISTERED, pagePort: 1, running: 0 }));
  assert.ok(zero.includes('<span class="counter">0 need you</span>'), `0 need you takes the neutral style: ${zero}`);
  assert.ok(bar('tasks', 0).includes('<span class="counter amber">2 need you</span>'), '2 need you stays amber');
});

test('the counters\' title names their scope: the project on its page, all projects on All projects', () => {
  const own = counters(bar('tasks', 0));
  assert.equal(own.title, 'in Shop');
  const every = counters(bar('live', 0, true));
  assert.equal(every.title, 'across all projects');
  for (const { inner } of [own, every]) {
    assert.match(inner, /<span class="counter running">0 runs<\/span>/, 'the running counter is in the group');
    assert.match(inner, /<a class="counter-link" href="[^"]*#part-first"><span class="counter amber">\d need you<\/span><\/a>/, 'the need-you counter is in the group, a link');
  }
});

test('a paused run is counted apart: 1 run and 1 paused; with none paused there is no paused counter', async () => {
  const ID = (n) => `${String(n).padStart(8, '0')}-0000-4000-8000-${String(n).padStart(12, '0')}`;
  const run = (n, status) => runObject({ id: ID(n), status, origin: shop.dir, codebase: { id: 'cb1' } });
  const withPaused = ownRunsReader({ list: async () => ({ runs: [run(1, 'running'), run(2, 'paused')] }), now: () => T0 });
  const html = bar('tasks', await runningCount([shop], withPaused));
  assert.ok(html.includes('<span class="counter running"><span class="live-dot" aria-hidden="true"></span>1 run</span>'), html);
  assert.ok(html.includes('<span class="counter paused">1 paused</span>'), html);
  const noPaused = ownRunsReader({ list: async () => ({ runs: [run(1, 'running'), run(3, 'queued'), run(4, 'pending')] }), now: () => T0 });
  const quiet = bar('tasks', await runningCount([shop], noPaused));
  assert.ok(quiet.includes('<span class="counter running"><span class="live-dot" aria-hidden="true"></span>3 runs</span>'), `running, queued and pending count as running: ${quiet}`);
  assert.ok(!quiet.includes('paused'), `no paused counter: ${quiet}`);
});

test('three runs and one overlapping landing have separate units in the project header', async () => {
  const p = { ...shop, dir: folder() };
  const steps = [2, 3, 4, 5].map((n) => ({ task: `DH-${n}`, merge: `a${n}` }));
  writeJson(statePath(p.dir, 'integration/lane', 'current.json'), { id: 'lane-1', steps });
  const runs = [1, 2, 3].map((n) => ({ status: 'running', user_message: `Backlog task DH-${n} (version x): Task ${n}` }));
  const running = await runningCount([p], async () => ({ runs }));
  assert.match(counters(bar('tasks', running)).inner, />3 runs<\/span><\/a>\s*<a [^>]*><span class="counter running">1 landing<\/span>/);
});

// DH-3004: an old address still leads on, and no link of the panel takes that detour.
test('no view, no page not found, no help and no card of a 3D world links an old address of Live', async (t) => {
  const time = clock(), p = project('shop', time, { tasks: [row('DH-1', 'Clear prices', 'VERIFY')], needsYou: [{ id: 'DH-1', outcome: 'Acceptance', waitsOn: 'the owner' }] });
  p.worlds(true);
  const page = await serve(t, time, [p, project('mill', time)]), ids = REGISTERED.map((v) => v.id);
  const views = ['/live', '/combined-runs', '/nothing-here', '/p/shop/nothing-here', '/p/shop/task/DH-999', ...ids.map((id) => `/p/shop/${id}`)];
  const old = (html) => [...html.matchAll(/(?:href|value|action)="([^"]*)"/g)].map((m) => m[1]).filter((href) => /(?:^|\/)overview(?:[?#/]|$)/.test(href));
  const seen = new Set(views);
  for (const at of seen) {
    const { body, status } = await page.get(at);
    assert.ok([200, 404].includes(status) && body.includes('<main class="main">'), at);
    assert.deepEqual(old(body), [], at);
    for (const [, manual] of body.matchAll(/href="(\/p\/shop\/manual\/[\w-]+)/g)) seen.add(manual);
  }
  assert.ok(seen.size > views.length + 5, 'the pages of the manual are among them');
  const day = { day: '2026-12-20', items: [{ key: 'shop:DH-1', time: time.ms() }] };
  const state = { project: { needsYou: 1, release: 'rel-1' }, stations: [{ key: 'build', name: 'Building', count: 1, known: true, tasks: [] }, { key: 'version', name: 'Versions', tasks: [] }], agents: [], tasks: [], others: [], landing: null };
  const lead = { needs: ['/live?world=plain#part-first', '/p/shop/live?world=plain#part-first'], 'station:build': ['/live?world=plain#part-projects', '/p/shop/tasks?layout=board#stage-IMPLEMENTING'], 'way:build>version': ['/live?world=plain#part-projects', null],
    'station:version': ['/live?world=plain', '/p/shop/setup'], 'version:rel-1': ['/live?world=plain', '/p/shop/setup'], 'day:2026-12-20': ['/live?world=plain#part-done', '/p/shop/tasks?layout=board#stage-DONE'] };
  // With the thing known, one that waits leads to its own task, which for all projects begins with the project.
  for (const [key, task] of [[null, 'shop:DH-7'], ['shop', 'DH-7']]) assert.equal(aboutThing('needs', { state: { ...state, alarms: [{ kind: 'needs', target: 'needs', words: '', task, title: null, action: 'Accept' }] }, flows: [], finished: { days: [] }, project: key, world: 'city' }).href, '/p/shop/task/DH-7');
  for (const [id, [all, one]] of Object.entries(lead)) for (const [key, to] of [[null, all], ['shop', one]]) {
    const { href } = aboutThing(id, { state, flows: [], finished: { days: [day] }, project: key, world: 'city' });
    if (to) assert.equal(href, to, `${id} of ${key ?? 'all projects'}`); else assert.deepEqual(old(`href="${href}"`), []);
  }
});
