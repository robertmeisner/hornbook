import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import { removeFolder } from './remove-folder.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { parse } from './ui-live-dom.mjs';
import { statePath } from '../src/names.mjs';
import { landingOf } from '../src/ui-landing.mjs';
import { shell } from '../src/ui-shell.mjs';
import { REGISTERED } from '../src/ui-views.mjs';

const project = (waiting = [], more = {}) => ({ key: 'shop', name: 'Shop', needsYou: waiting.filter((i) => i.person !== false), agentQueue: waiting.filter((i) => i.person === false), ...more });
const page = (p, running = 0, { all = false, content = '', landing = null } = {}) => shell([p], p, 'overview', content, { views: REGISTERED, pagePort: 4000, running, all, landing });
const navOf = (html) => /<nav class="sections"[^>]*>([\s\S]*?)<\/nav>/.exec(html)[1];
// The nav entry linking `/p/shop/<id>`.
const entry = (html, id) => new RegExp(`<a class="section-link[^"]*" href="/p/shop/${id}">([\\s\\S]*?)</a>`).exec(navOf(html))?.[1] ?? '';
const cueOf = (inner) => /<span class="nav-cue([^"]*)" title="([^"]*)"><span aria-hidden="true">([\s\S]*?)<\/span><span class="sr-only">([^<]*)<\/span><\/span>$/.exec(inner);
const item = (id, outcome, person = true) => ({ id, outcome, person, title: `Task ${id}`, result: 'Which way? — write the decision' });

test('DH-1979 #1: Tasks counts only the tasks waiting for your approval or acceptance, in amber', () => {
  const html = page(project([item('DH-1', 'PO approval'), item('DH-2', 'Acceptance'), item('DH-2', 'PO approval'), item('DH-3', 'Acceptance', false)]));
  const cue = cueOf(entry(html, 'tasks'));
  assert.ok(cue, 'the Tasks entry ends with a cue');
  assert.match(cue[1], /\bamber\b/, 'in the amber tone of the need-you counter');
  assert.equal(cue[3], '2', 'the cue shows 2: your two tasks, not the agent\'s');
  assert.equal(cue[4], '2 tasks wait for your approval or acceptance', 'its screen-reader text says what it counts');
  assert.equal(cue[2], cue[4], 'and so does its hover title');
});

test('DH-1979 #1: Decisions counts only the tasks waiting for your decision, in amber', () => {
  const cue = cueOf(entry(page(project([item('DH-1', 'Decision'), item('DH-1', 'Decision', false), item('DH-2', 'Decision', false)])), 'decisions'));
  assert.ok(cue, 'the Decisions entry ends with a cue');
  assert.match(cue[1], /\bamber\b/);
  assert.equal(cue[3], '1');
  assert.equal(cue[4], '1 task waits for your decision');
  assert.equal(cue[2], cue[4]);
});

test('DH-1979 #1: what waits only for agents shows no number', () => {
  const html = page(project([item('DH-1', 'PO approval', false), item('DH-2', 'Acceptance', false), item('DH-3', 'Decision', false)]));
  assert.equal(entry(html, 'tasks').includes('nav-cue'), false, 'no number beside Tasks');
  assert.equal(entry(html, 'decisions').includes('nav-cue'), false, 'no number beside Decisions');
});

function liveCue(html, id, count, description) {
  const cue = cueOf(entry(html, id));
  assert.ok(cue, `${id} ends with a cue`);
  assert.doesNotMatch(cue[1], /amber/);
  assert.equal(cue[3], `<span class="live-dot"></span>${count}`);
  assert.equal(cue[4], description);
  assert.equal(cue[2], description);
}

test('DH-2277 #3: Workflows pulses while a landing is open, counts its runs and says how many distinct tasks are landing', () => {
  const workflows = (landing, running = 0) => page(project(), running, { landing });
  liveCue(workflows(['DH-1', 'DH-2']), 'workflows', '', '2 tasks are landing');
  liveCue(workflows(['DH-1', 'DH-1']), 'workflows', '', '1 task is landing');
  liveCue(workflows([]), 'workflows', '', 'A landing is open');
  liveCue(workflows(['DH-1', 'DH-2', 'DH-3'], 2), 'workflows', 2, '2 runs in progress · 3 tasks are landing');
  liveCue(workflows([], 1), 'workflows', 1, '1 run in progress · A landing is open');
  assert.equal(entry(workflows(null), 'workflows').includes('nav-cue'), false, 'no landing and no run, no cue');
  assert.equal(entry(workflows(['DH-1']), 'pipeline'), '', 'no Pipeline entry in the menu');
});

test('DH-1979 #2: the server reads the open landing\'s tasks from the lane state the landing page reads', (t) => {
  const dir = path.join(TEST_TMP, `ui-sidebar-cues-${process.pid}`);
  t.after(() => removeFolder(dir));
  assert.equal(landingOf({ dir }), null, 'no open landing: nothing');
  const file = statePath(dir, 'integration', 'lane', 'current.json');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const sha = (c) => c.repeat(40);
  fs.writeFileSync(file, JSON.stringify({ v: 1, id: 'lane-1', integration: 'main', remote: 'origin', base: sha('b'), worktree: dir, at: '2026-12-12T12:00:00.000Z', pushed: null, conflicts: [],
    steps: [{ task: 'DH-1', merge: sha('1'), how: 'merged', samePatch: true }, { task: 'DH-2', merge: sha('2'), how: 'merged', samePatch: true }] }));
  assert.deepEqual(landingOf({ dir }), ['DH-1', 'DH-2']);
  assert.equal(cueOf(entry(page(project(), 0, { landing: landingOf({ dir }) }), 'workflows'))?.[4], '2 tasks are landing');
  fs.writeFileSync(file, '{not json');
  assert.equal(landingOf({ dir }), null, 'an unreadable lane state: nothing');
});

test('DH-2099 #1: Workflows counts active runs and the shared dot respects reduced motion', () => {
  const html = page(project(), 1);
  liveCue(html, 'workflows', 1, '1 run in progress');
  liveCue(page(project(), { count: 5, paused: 2 }), 'workflows', 5, '5 runs in progress');
  assert.match(html, /\.live-dot\{[^}]*animation:hb-pulse/);
  assert.match(html, /@media \(prefers-reduced-motion: reduce\)\{[^{]*\.live-dot[^{]*\{animation:none/);
});

test('criterion 4: no cue where nothing waits or runs, none on All projects, and the top bar stays as it was', () => {
  const busy = project([item('DH-1', 'PO approval'), item('DH-2', 'Decision', false)]);
  for (const [name, html] of [
    ['nothing waits, nothing runs', page(project(), 0)],
    ['only a paused run', page(project(), { count: 0, paused: 1 })],
    ['the run list cannot be read', page(project(), { error: 'no answer' })],
    ['All projects', page(busy, 1, { all: true, landing: ['DH-1'] })],
  ]) assert.ok(!navOf(html).includes('nav-cue'), `${name}: no cue in the nav`);
  // DH-1737's counters for one person's wait and one run.
  assert.equal(/<div class="counters"[\s\S]*?<\/div>/.exec(page(busy, 1))[0],
    '<div class="counters" title="in Shop"><a class="counter-link" href="/p/shop/overview#running-now"><span class="counter running"><span class="live-dot" aria-hidden="true"></span>1 run</span></a><a class="counter-link" href="/p/shop/overview#needs-you"><span class="counter amber">1 need you</span></a></div>');
});

// The stub parses markup only: the page's scripts, styles and comments are dropped first.
const markup = (html) => parse(html.replace(/<(script|style)\b[\s\S]*?<\/\1>/g, '').replace(/<!--[\s\S]*?-->/g, ''));

test('criterion 5: a cue appears with the live update, and the focused menu link keeps its focus', async () => {
  const content = '<div data-live="overview"><h1>Overview</h1></div>';
  const html = page(project(), 0, { content });
  const doc = markup(html);
  const timers = [];
  const busy = project([item('DH-3', 'Decision')]);
  let next = page(busy, 1, { content, landing: ['DH-1'] });
  const win = {
    document: doc, scrollX: 0, scrollY: 0,
    location: { href: 'http://127.0.0.1:4000/p/shop/overview', reload: () => assert.fail('the page is not reloaded') },
    fetch: async () => ({ ok: true, status: 200, text: async () => next }),
    DOMParser: class { parseFromString(h) { return markup(h); } },
    setInterval: (fn, ms) => timers.push({ fn, ms }), clearInterval: () => {},
    Date: { now: () => 0, parse: Date.parse }, scrollTo: () => {}, getSelection: () => ({ toString: () => '' }),
  };
  vm.runInNewContext(/<script id="live-update">([\s\S]*?)<\/script>/.exec(html)[1], win);
  const link = (id) => doc.querySelectorAll('nav.sections a.section-link').find((a) => a.getAttribute('href') === `/p/shop/${id}`);
  const tasks = link('tasks');
  tasks.focus();
  assert.equal(link('decisions').querySelector('.nav-cue'), null, 'no cue before the update');
  const refresh = timers.find((t) => t.ms === 15000).fn;
  await refresh();
  const cue = link('decisions').querySelector('.nav-cue');
  assert.ok(cue, "the Decisions entry shows the answer's cue");
  assert.equal(cue.querySelector('.sr-only').textContent, '1 task waits for your decision');
  assert.equal(doc.activeElement, tasks, 'the same Tasks link still has focus');
  assert.equal(link('tasks'), tasks, 'the menu links stay in place');
  const visible = (id) => link(id).querySelector('.nav-cue')?.children[0].textContent;
  assert.equal(visible('workflows'), '1');
  assert.equal(link('workflows').querySelector('.sr-only').textContent, '1 run in progress · 1 task is landing');
  const workflows = link('workflows');
  workflows.focus();
  next = page(busy, 5, { content, landing: ['DH-1', 'DH-2'] });
  await refresh();
  assert.equal(visible('workflows'), '5');
  assert.equal(link('workflows').querySelector('.sr-only').textContent, '5 runs in progress · 2 tasks are landing');
  assert.equal(doc.activeElement, workflows);
  next = page(busy, 0, { content });
  await refresh();
  assert.equal(link('workflows').querySelector('.nav-cue'), null);
  assert.equal(link('workflows'), workflows);
  assert.equal(doc.activeElement, workflows);
  assert.equal(visible('decisions'), '1');
  assert.ok(link('decisions').querySelector('.amber'));
});
