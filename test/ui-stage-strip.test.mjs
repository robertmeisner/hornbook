// DH-1886: the style of the stage strip, which Live draws (test/ui-fun-projects.test.mjs), and the Tasks board opening at
// phone width on the column a tile's link names. The view is called in-process over a fake task list; the board's pick
// script runs in node:vm on the stub document of test/ui-live-dom.mjs. No server, network, browser or real Archon.
import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import { TEST_TMP } from './temp-root.mjs';
import { parse } from './ui-live-dom.mjs';
import { shell } from '../src/ui-shell.mjs';
import { STAGE_STRIP_STYLE } from '../src/ui-stage-strip.mjs';
import { TASKS_VIEW } from '../src/ui-tasks.mjs';

const COUNTS = { IDEA: 4, REFINING: 1, READY: 3, IMPLEMENTING: 3, REVIEW: 1, VERIFY: 2, ACCEPTANCE: 0, DONE: 5, CLOSED: 1 };
const TASKS = Object.entries(COUNTS).flatMap(([stage, k]) => Array.from({ length: k }, (_, i) => ({ id: `${stage}-${i + 1}`, title: `Title ${stage} ${i + 1}`, stage })));
const project = { key: 'shop', name: 'shop', ledger: 'abc', needsYou: [], done: [], dir: TEST_TMP };
// The style is read as served; each rule is `selectors{declarations}`.
const decl = (sel, prop) => [...STAGE_STRIP_STYLE.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
  .filter(([, sels]) => sels.split(',').map((s) => s.trim()).includes(sel))
  .map(([, , body]) => new RegExp(`(?:^|;)${prop}:([^;]+)`).exec(body)?.[1]).filter(Boolean);

// DH-1737, DH-1775: the strip holds the style.
test('a stage name never breaks inside itself, a tile is never narrower than its name, tiles wrap, and counts take the link colour', () => {
  assert.deepEqual(decl('.strip-name', 'white-space'), ['nowrap'], 'a stage name stays whole');
  assert.deepEqual(decl('.strip-name', 'overflow-wrap'), ['normal'], 'nor breaks anywhere, whatever the shell sets');
  assert.deepEqual(decl('.stage-strip>li', 'min-width'), ['max-content'], 'a tile is never narrower than its name');
  assert.deepEqual(decl('.stage-strip', 'flex-wrap'), ['wrap'], 'tiles wrap');
  assert.ok(!/grid-template-columns/.test(STAGE_STRIP_STYLE), 'no fixed column narrower than a stage name');
  assert.deepEqual(decl('.strip-count', 'color'), ['var(--accent)'], 'a count is drawn in the link colour');
  assert.deepEqual(decl('.strip-name::before', 'background'), ['var(--dot)'], 'each name is led by its stage-colour dot');
  const page = shell([], { key: 'shop', name: 'shop' }, 'tasks', '', { views: [TASKS_VIEW] });
  assert.equal(page.split(STAGE_STRIP_STYLE).length - 1, 1, 'every page holds the strip style once');
});

// The Tasks page at phone width over the same list, its board opening by default on Needs you (it holds an item), in the
// stub document with the address `hash`; returns the document, the window and the shown column and current tab. The
// creation-date read fails on the folder that is no repository, which leaves the cards without ages.
async function phoneBoard(hash) {
  const html = await TASKS_VIEW.route({ project: { ...project, needsYou: [{ id: 'IDEA-1', outcome: 'Decision' }] }, parts: ['p', 'shop', 'tasks'], query: new URLSearchParams('layout=board'), ctx: { now: 0 },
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
