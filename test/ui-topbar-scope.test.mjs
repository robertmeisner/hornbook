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
import { T0, runObject } from './ui-workflow-helpers.mjs';
import { ownRunsReader, runningCount } from '../src/ui-own-runs.mjs';
import { shell } from '../src/ui-shell.mjs';
import { REGISTERED } from '../src/ui-views.mjs';

// A plain folder is its own checkout, so a run whose origin is that folder is the project's own.
const folder = () => fs.mkdtempSync(path.join(TEST_TMP, 'topbar-scope-'));
const shop = { dir: folder(), key: 'shop', name: 'Shop', needsYou: [{ id: 'DH-1' }, { id: 'DH-2' }], agentQueue: [] };
const lab = { dir: folder(), key: 'lab', name: 'Lab', needsYou: [{ id: 'DH-7' }], agentQueue: [] };
const projects = [shop, lab];
const topBar = (html) => /<header class="topbar">[\s\S]*?<\/header>/.exec(html)[0];
// The top bar of `/p/shop/<view>`, or of `/overview` with `all`.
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
  assert.ok(bar('overview', 0, true).includes('<span class="counter amber">3 need you</span>'), 'All projects counts both');
});

// DH-1737: each counter is a link to the Overview panel behind it, on the page's project or on All projects.
test('need you and running link the Overview\'s Needs you and Running now panels; need you is amber only above 0', () => {
  const link = (html, re) => re.exec(html)?.[1];
  const needs = /<a class="counter-link" href="([^"]*)"><span class="counter(?: amber)?">\d+ need you<\/span><\/a>/;
  const runs = /<a class="counter-link" href="([^"]*)"><span class="counter running">(?:<span class="live-dot" aria-hidden="true"><\/span>)?\d+ runs?<\/span><\/a>/;
  assert.equal(link(bar('tasks', 0), needs), '/p/shop/overview#needs-you', 'need you links Shop\'s Needs you panel');
  assert.equal(link(bar('tasks', 2), runs), '/p/shop/overview#running-now', 'running links Shop\'s Running now panel');
  assert.equal(link(bar('overview', 0, true), needs), '/overview#needs-you', 'All projects links its own Overview');
  assert.equal(link(bar('overview', 0, true), runs), '/overview#running-now');
  assert.ok(bar('tasks', { count: 1, paused: 1 }).includes('<a class="counter-link" href="/p/shop/overview#running-now"><span class="counter paused">1 paused</span></a>'), 'paused links Running now too');
  const none = { ...shop, needsYou: [] };
  const zero = topBar(shell([none], none, 'tasks', '', { views: REGISTERED, pagePort: 1, running: 0 }));
  assert.ok(zero.includes('<span class="counter">0 need you</span>'), `0 need you takes the neutral style: ${zero}`);
  assert.ok(bar('tasks', 0).includes('<span class="counter amber">2 need you</span>'), '2 need you stays amber');
});

test('the counters\' title names their scope: the project on its page, all projects on All projects', () => {
  const own = counters(bar('tasks', 0));
  assert.equal(own.title, 'in Shop');
  const every = counters(bar('overview', 0, true));
  assert.equal(every.title, 'across all projects');
  for (const { inner } of [own, every]) {
    assert.match(inner, /<span class="counter running">0 runs<\/span>/, 'the running counter is in the group');
    assert.match(inner, /<a class="counter-link" href="[^"]*#needs-you"><span class="counter amber">\d need you<\/span><\/a>/, 'the need-you counter is in the group, a link');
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
  assert.match(counters(bar('tasks', running)).inner, />3 runs · 1 landing<\/span>/);
});
