// DH-1929: hb ui's menu shows small cues where something waits or runs: a count beside Tasks and Decisions, the live dot
// beside Workflows. The page frame is rendered in-process with the registered views; the live-update script runs in
// node:vm against the stub document (test/ui-live-dom.mjs), a stub fetch and captured timers.
import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import { TEST_TMP } from './temp-root.mjs';
import { parse } from './ui-live-dom.mjs';
import { DECISIONS_VIEW } from '../src/ui-decisions.mjs';
import { shell } from '../src/ui-shell.mjs';
import { REGISTERED } from '../src/ui-views.mjs';

const project = (waiting = [], more = {}) => ({ key: 'shop', name: 'Shop', needsYou: waiting.filter((i) => i.person !== false), agentQueue: waiting.filter((i) => i.person === false), ...more });
const page = (p, running = 0, { all = false, content = '' } = {}) => shell([p], p, 'overview', content, { views: REGISTERED, pagePort: 4000, running, all });
const navOf = (html) => /<nav class="sections"[^>]*>([\s\S]*?)<\/nav>/.exec(html)[1];
// The nav entry linking `/p/shop/<id>`.
const entry = (html, id) => new RegExp(`<a class="section-link[^"]*" href="/p/shop/${id}">([\\s\\S]*?)</a>`).exec(navOf(html))?.[1] ?? '';
const cueOf = (inner) => /<span class="nav-cue[^"]*" title="([^"]*)"><span aria-hidden="true">([\s\S]*?)<\/span><span class="sr-only">([^<]*)<\/span><\/span>$/.exec(inner);
const item = (id, outcome, person = true) => ({ id, outcome, person, title: `Task ${id}`, result: 'Which way? — write the decision' });

test('criterion 1: Tasks shows how many tasks wait for approval or acceptance, a person\'s and an agent\'s', () => {
  const html = page(project([item('DH-1', 'PO approval'), item('DH-2', 'Acceptance', false)]));
  const cue = cueOf(entry(html, 'tasks'));
  assert.ok(cue, 'the Tasks entry ends with a cue');
  assert.equal(cue[2], '2', 'the cue shows 2');
  assert.equal(cue[3], '2 tasks wait for approval or acceptance', 'its screen-reader text says what it counts');
  assert.equal(cue[1], cue[3], 'and so does its hover title');
});

test('criterion 2: the Decisions cue counts the tasks the Decisions view lists as waiting for a decision', async () => {
  const waiting = [item('DH-1', 'Decision'), item('DH-1', 'Decision', false), item('DH-2', 'Decision', false)];
  const p = project(waiting);
  const cue = cueOf(entry(page(p), 'decisions'));
  assert.ok(cue, 'the Decisions entry ends with a cue');
  assert.equal(cue[3], '2 tasks wait for a decision');
  const view = await DECISIONS_VIEW.route({ project: { ...p, ledger: 'abc123def4567890', dir: path.join(TEST_TMP, 'ui-sidebar-cues-no-project'), decisionData: { decisions: [], unavailable: [], taskIds: new Set() } }, parts: ['p', 'shop', 'decisions'], ctx: {} });
  const lines = view.split('<li class="waiting">').length - 1;
  assert.equal(Number(cue[2]), lines, 'the cue equals the Waiting for a decision lines');
  assert.equal(lines, 2);
});

test('criterion 3: Workflows shows the pulsing dot while a run is in progress', () => {
  const cue = cueOf(entry(page(project(), 1), 'workflows'));
  assert.ok(cue, 'the Workflows entry ends with a cue');
  assert.equal(cue[2], '<span class="live-dot"></span>', 'the shared live dot, hidden from screen readers with its holder');
  assert.equal(cue[3], 'Runs in progress');
});

test('criterion 4: no cue where nothing waits or runs, none on All projects, and the top bar stays as it was', () => {
  const busy = project([item('DH-1', 'PO approval'), item('DH-2', 'Decision', false)]);
  for (const [name, html] of [
    ['nothing waits, nothing runs', page(project(), 0)],
    ['only a paused run', page(project(), { count: 0, paused: 1 })],
    ['the run list cannot be read', page(project(), { error: 'no answer' })],
    ['All projects', page(busy, 1, { all: true })],
  ]) assert.ok(!navOf(html).includes('nav-cue'), `${name}: no cue in the nav`);
  // DH-1737's counters for one person's wait and one run.
  assert.equal(/<div class="counters"[\s\S]*?<\/div>/.exec(page(busy, 1))[0],
    '<div class="counters" title="in Shop"><a class="counter-link" href="/p/shop/overview#running-now"><span class="counter running"><span class="live-dot" aria-hidden="true"></span>1 running</span></a><a class="counter-link" href="/p/shop/overview#needs-you"><span class="counter amber">1 need you</span></a></div>');
});

// The stub parses markup only: the page's scripts, styles and comments are dropped first.
const markup = (html) => parse(html.replace(/<(script|style)\b[\s\S]*?<\/\1>/g, '').replace(/<!--[\s\S]*?-->/g, ''));

test('criterion 5: a cue appears with the live update, and the focused menu link keeps its focus', async () => {
  const content = '<div data-live="overview"><h1>Overview</h1></div>';
  const html = page(project(), 0, { content });
  const doc = markup(html);
  const timers = [];
  const win = {
    document: doc, scrollX: 0, scrollY: 0,
    location: { href: 'http://127.0.0.1:4000/p/shop/overview', reload: () => assert.fail('the page is not reloaded') },
    fetch: async () => ({ ok: true, status: 200, text: async () => page(project([item('DH-3', 'Decision')]), 0, { content }) }),
    DOMParser: class { parseFromString(h) { return markup(h); } },
    setInterval: (fn, ms) => timers.push({ fn, ms }), clearInterval: () => {},
    Date: { now: () => 0, parse: Date.parse }, scrollTo: () => {}, getSelection: () => ({ toString: () => '' }),
  };
  vm.runInNewContext(/<script id="live-update">([\s\S]*?)<\/script>/.exec(html)[1], win);
  const link = (id) => doc.querySelectorAll('nav.sections a.section-link').find((a) => a.getAttribute('href') === `/p/shop/${id}`);
  const tasks = link('tasks');
  tasks.focus();
  assert.equal(link('decisions').querySelector('.nav-cue'), null, 'no cue before the update');
  await timers.find((t) => t.ms === 15000).fn();
  const cue = link('decisions').querySelector('.nav-cue');
  assert.ok(cue, "the Decisions entry shows the answer's cue");
  assert.equal(cue.querySelector('.sr-only').textContent, '1 task waits for a decision');
  assert.equal(doc.activeElement, tasks, 'the same Tasks link still has focus');
  assert.equal(link('tasks'), tasks, 'the menu links stay in place');
});
