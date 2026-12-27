// DH-1687: a page that shows live work updates itself. The page frame is rendered in-process around a small live part,
// and its live-update script runs in node:vm against a stub document (test/ui-live-dom.mjs), a stub fetch, a fixed clock
// and captured timers.
import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import { shell } from '../src/ui-shell.mjs';
import { allDoneLink, boardView } from '../src/ui-board.mjs';
import { hostLoadHtml } from '../src/host-load.mjs';
import { parse } from './ui-live-dom.mjs';
import { clock, serve } from './ui-fun-fixture.mjs';
import { remoteSources } from './ui-remote-fixture.mjs';

const project = { key: 'shop', name: 'Shop', needsYou: [{ id: 'DH-1' }] };
const page = (content, running = 1, hostLoad = null) => shell([project], project, 'tasks', content, { views: [], pagePort: 4000, running, hostLoad });
const scriptOf = (html) => /<script id="live-update">([\s\S]*?)<\/script>/.exec(html)?.[1];
const style = /<style>([\s\S]*?)<\/style>/.exec(page('<div data-live="x"></div>'))[1];
// The stub parses markup only: the page's scripts, styles and comments are dropped first.
const markup = (html) => parse(html.replace(/<(script|style)\b[\s\S]*?<\/\1>/g, '').replace(/<!--[\s\S]*?-->/g, ''));

// The page of `content` with its live script running; `answer` is what the fetch answers (an HTML page), `status` its
// HTTP status, `fail` makes it reject and `hostLoad` is the page's own reading. Returns the document, the captured timers
// and calls, `reply` (whose `answer` a test may change between updates) and `tick`, which fires the 15-second timer and
// waits for its update.
function live(content, { answer = '', status = 200, fail = false, href = 'http://127.0.0.1:4000/p/shop/tasks', hostLoad = null } = {}) {
  const html = page(content, 1, hostLoad);
  const reply = { answer };
  const doc = markup(html);
  const timers = [], calls = { fetched: [], reloads: 0, cleared: [], scrolled: [], replaced: [] };
  const clock = { now: Date.parse('2026-12-10T10:00:00.000Z') };
  const win = {
    document: doc, selection: '', scrollX: 0, scrollY: 120,
    location: { href, reload: () => { calls.reloads += 1; } },
    fetch: async (url) => { calls.fetched.push(url); if (fail) throw new TypeError('fetch failed'); return { ok: status < 400, status, text: async () => reply.answer }; },
    DOMParser: class { parseFromString(h) { return markup(h); } },
    setInterval: (fn, ms) => timers.push({ fn, ms }),
    clearInterval: (id) => calls.cleared.push(id),
    Date: { now: () => clock.now, parse: Date.parse },
    scrollTo: (x, y) => calls.scrolled.push([x, y]),
    getSelection: () => ({ toString: () => win.selection }),
    history: { replaceState: (state, title, url) => { calls.replaced.push(url); win.location.href = new URL(url, win.location.href).href; } },
  };
  vm.runInNewContext(scriptOf(html), win);
  const every = (ms) => timers.find((t) => t.ms === ms);
  const tick = () => every(15000).fn();
  const line = () => doc.getElementById('live-status').textContent;
  const counters = () => doc.querySelector('.counters').textContent;
  // A click on `target` with `opts` (button, modifier keys) through the document's click listener; returns the event.
  const click = (target, opts = {}) => {
    const e = { target, button: 0, ctrlKey: false, metaKey: false, shiftKey: false, altKey: false, defaultPrevented: false, ...opts, preventDefault() { e.defaultPrevented = true; } };
    doc.listeners.click?.(e);
    return e;
  };
  return { doc, win, timers, calls, clock, every, tick, click, reply, status: line, counters };
}

const NEEDS = (cards) => `<div data-live="board"><h1>Tasks</h1><ul>${cards}</ul></div>`;
const card = (id, text, extra = '') => `<li class="stage-card attention" data-key="need:shop:${id}">${id} ${text}${extra}</li>`;
// A whole answer page: the frame around `content`, `running` builds counted in its top bar and `hostLoad` its reading.
const answer = (content, running, hostLoad) => page(content, running, hostLoad);
const keyed = (doc, key) => doc.querySelectorAll('[data-key]').find((e) => e.getAttribute('data-key') === key);

test('criterion 1: 15 seconds after load the page asks for its current address, the one the pane pushed included, and shows the answer and its counters', async t => {
  const p = live(NEEDS(card('DH-1', 'Accept result')), { answer: answer(NEEDS(card('DH-1', 'Accept result') + card('DH-2', 'Approve READY')), 3) });
  assert.deepEqual(p.calls.fetched, [], 'nothing is asked at load');
  assert.deepEqual(p.timers.map((t) => t.ms).filter((ms) => ms > 1000), [15000], 'one update every 15 seconds');
  assert.match(p.counters(), /1 run/);
  // The Tasks pane pushed another address after load: the update asks for it.
  p.win.location.href = 'http://127.0.0.1:4000/p/shop/tasks?task=DH-5';
  await p.tick();
  assert.deepEqual(p.calls.fetched, ['http://127.0.0.1:4000/p/shop/tasks?task=DH-5'], 'the address the page shows now is asked for');
  assert.ok(keyed(p.doc, 'need:shop:DH-2'), "the answer's live part is shown");
  assert.match(p.counters(), /3 runs/, "the answer's top-bar counters are shown");
  assert.equal(p.status(), 'Updated 0 s ago');
  p.clock.now += 65_000;
  p.every(1000).fn();
  assert.equal(p.status(), 'Updated 1 min 05 s ago', 'the status line counts from the last update');
  p.clock.now -= 90_000;
  p.every(1000).fn();
  assert.equal(p.status(), 'Updated 0 s ago', 'a clock set back stops nothing');

  const time = clock(), { workers: [worker], options } = remoteSources('ssh://example.invalid/team/shop.git');
  const server = await serve(t, time, [], options);
  const path = (await server.get('/')).location.replace(/tasks$/, 'task/DH-1');
  const href = new URL(path, server.url).href;
  const body = async () => /<main [^>]+>([\s\S]*?)<\/main>/.exec((await server.get(path)).body)[1];
  const remote = live(await body(), { href });
  for (const [title, stage] of [['Old', 'READY'], ['New', 'REVIEW']]) {
    worker.publish(title, stage);
    remote.reply.answer = answer(await body());
    await remote.tick();
    assert.equal(remote.calls.fetched.at(-1), href);
    assert.equal(remote.doc.querySelector('.row-title').textContent, title);
    assert.equal(remote.doc.querySelector('.stage-chip').textContent, stage);
    assert.equal(remote.doc.querySelector('.task-text').textContent.trim(), 'Discuss ' + title);
    assert.equal(remote.calls.reloads, 0);
    time.forward(301);
    await server.get(path);
  }
});

const BOARD = (shown, fold = '') => `<div class="stage-scroll"><div data-live="board"><div class="stage-board">${['needs-you', 'READY'].map((s) => `<section class="stage-col${s === shown ? ' shown' : ''}" data-stage="${s}" data-key="col:${s}"><ul class="stage-cards"><li class="stage-card" data-key="${s}:DH-1">DH-1</li><li class="stage-more"><details class="fold"${fold}><summary>Show 2 more</summary></details></li></ul></section>`).join('')}</div></div></div>`;

test('criterion 2: an update keeps an open section open and the stage picked on a phone shown', async () => {
  const p = live(BOARD('needs-you'), { answer: answer(BOARD('needs-you')) });
  // The person picks READY and opens its column's fold; the answer has both as the server renders them.
  for (const c of p.doc.querySelectorAll('.stage-col')) c.classList.toggle('shown', c.getAttribute('data-stage') === 'READY');
  p.doc.querySelector('[data-stage="READY"]').querySelector('details').open = true;
  await p.tick();
  const col = (s) => p.doc.querySelector(`[data-stage="${s}"]`);
  assert.ok(col('READY').classList.contains('shown') && !col('needs-you').classList.contains('shown'), 'the picked stage stays shown');
  assert.equal(col('READY').querySelector('details').open, true, 'the open fold stays open');
  assert.equal(col('needs-you').querySelector('details').open, false, 'a closed fold stays closed');
  assert.deepEqual(p.calls.scrolled, [[0, 120]], 'the window keeps its scroll');
});

test('criterion 2: an update waits while text is selected or a field in the live part has focus', async () => {
  const p = live(`<div data-live="runs"><input class="control"></div>`, { answer: answer('<div data-live="runs"></div>') });
  p.win.selection = 'DH-1';
  await p.tick();
  p.win.selection = '';
  p.doc.activeElement = p.doc.querySelector('input');
  await p.tick();
  assert.deepEqual(p.calls.fetched, [], 'nothing is asked while the person selects or types');
  p.doc.activeElement = null;
  await p.tick();
  assert.equal(p.calls.fetched.length, 1, 'the next turn updates');
});

test('criterion 2: a focused link or summary in the live part does not hold the update, and keeps its focus across it', async () => {
  const item = (id) => `<li class="stage-card" data-key="IMPLEMENTING:${id}"><a class="task-link" href="?task=${id}">${id}</a><details><summary>More</summary></details></li>`;
  const board = `<div data-live="board"><ul>${item('DH-1')}${item('DH-2')}</ul></div>`;
  const p = live(board, { answer: answer(board) });
  const old = p.doc.querySelectorAll('.task-link')[1];
  p.doc.activeElement = old;
  await p.tick();
  assert.equal(p.calls.fetched.length, 1, 'a focused link (a card the person clicked) does not hold the update');
  assert.notEqual(p.doc.activeElement, old, 'the link was replaced');
  assert.equal(p.doc.activeElement.getAttribute('href'), '?task=DH-2', "the same card's link has the focus again");
  p.doc.activeElement = p.doc.querySelectorAll('summary')[0];
  await p.tick();
  assert.equal(p.calls.fetched.length, 2, 'a focused summary (a fold the person opened) does not hold it either');
  assert.equal(p.doc.activeElement.closest('[data-key]').getAttribute('data-key'), 'IMPLEMENTING:DH-1');
  assert.equal(p.doc.activeElement.tag, 'summary');
});

test('criterion 3: a changed and a new item are highlighted, an unchanged one is not and does not pulse again', async () => {
  const clockA = (text) => ` <time class="ticking" datetime="2026-12-10T09:00:00.000Z">${text}</time>`;
  const before = NEEDS(card('DH-1', 'Accept result', clockA('1h 00m')) + card('DH-2', 'Approve READY'));
  const after = NEEDS(`${card('DH-1', 'Accept result', clockA('1h 01m'))}${card('DH-2', 'Answer groom question')}${card('DH-3', 'Approve READY')}<script>ran = true</script>`);
  const p = live(before, { answer: answer(after) });
  await p.tick();
  const changed = (id) => keyed(p.doc, `need:shop:${id}`).classList.contains('live-changed');
  assert.equal(changed('DH-2'), true, 'the item whose text changed is highlighted');
  assert.equal(changed('DH-3'), true, 'the new item is highlighted');
  assert.equal(changed('DH-1'), false, 'the unchanged item is not, though its clock moved');
  assert.ok(p.doc.querySelector('[data-live]').classList.contains('live-updated'), 'the part is marked updated');
  assert.equal(p.doc.querySelector('[data-live]').querySelector('script'), null, 'no script of the answer is brought in');
  assert.equal(p.win.ran, undefined, 'and none ran');
  // The page style: the highlight fades over two seconds, the page-open pulse stops on unchanged items of an updated part,
  // and reduced motion leaves a static outline.
  assert.match(style, /\.live-changed\{[^}]*animation:hb-live 2s ease-out 1\}/);
  assert.match(style, /@keyframes hb-live\{from\{[^}]*\}to\{[^}]*\}\}/);
  assert.match(style, /\.live-updated \.attention:not\(\.live-changed\),\.live-updated \.stage-card:not\(\.live-changed\)\{animation:none\}/, 'an unchanged Needs you card does not pulse again');
  assert.match(style, /@media \(prefers-reduced-motion: reduce\)\{\.live-changed\{animation:none;outline-color:var\(--accent\)\}\}/, 'reduced motion: a static outline');
});

// DH-1941: while the page rests its animations stand still, so a highlight lit during the rest must outlast the next
// update in which the item does not change, and fade only once the page is awake.
test('a highlight added while the page rests stays through a later unchanged update until the page wakes', async () => {
  const p = live(NEEDS(card('DH-2', 'Approve READY')), { answer: answer(NEEDS(card('DH-2', 'Answer groom question'))) });
  const lit = () => keyed(p.doc, 'need:shop:DH-2').classList.contains('live-changed');
  p.doc.documentElement.setAttribute('data-rest', '');
  await p.tick();
  assert.equal(lit(), true, 'the item changed during the rest is highlighted');
  await p.tick();
  assert.equal(lit(), true, 'an update in which it did not change keeps it lit while the page rests');
  p.doc.documentElement.removeAttribute('data-rest');
  await p.tick();
  assert.equal(lit(), false, 'once awake, an unchanged update leaves it unlit as before');
});

test('criterion 4: the status line says Paused with nothing asked while hidden, and Not updated after a failed answer, keeping the page', async () => {
  const p = live(NEEDS(card('DH-1', 'Accept result')), { status: 503, answer: 'down' });
  p.doc.hidden = true;
  await p.tick();
  assert.deepEqual(p.calls.fetched, [], 'nothing is asked while the tab is hidden');
  assert.equal(p.status(), 'Paused');
  p.doc.hidden = false;
  await p.tick();
  assert.equal(p.status(), 'Not updated: 503');
  assert.ok(keyed(p.doc, 'need:shop:DH-1'), 'the content is kept');
  const gone = live(NEEDS(''), { fail: true });
  await gone.tick();
  assert.equal(gone.status(), 'Not updated: no answer');
});

test('an answer without the live part reloads the page once and stops updating', async () => {
  const p = live(NEEDS(''), { answer: answer('<h1>Something else</h1>') });
  await p.tick();
  assert.equal(p.calls.reloads, 1);
  assert.equal(p.calls.cleared.length, 1, 'the update timer is stopped');
});

test('only a page holding a live part carries the live script, its style and status line; it ticks clocks too', () => {
  const plain = page('<p>still</p>');
  assert.equal(scriptOf(plain), undefined);
  assert.ok(!plain.includes('id="live-status"') && !plain.includes('hb-live'));
  const html = page('<div data-live="x"></div>');
  assert.ok(scriptOf(html) && html.includes('<span class="live-status" id="live-status"></span>'));
  assert.ok(html.includes('<script id="live-clocks">'), 'clocks an update brings in tick');
});

// DH-1900: below 760 px the status pill hangs over scrolled page text, so its background is a theme colour every theme
// defines without transparency (a hex colour of 3 or 6 digits, or another such variable), never the see-through glass.
test('DH-1900 criterion 1: on a phone the status pill has an opaque theme background in every theme', () => {
  const rule = /@media \(max-width:760px\)\{\.live-status\{([^}]*)\}\}/.exec(style)?.[1];
  assert.ok(rule, 'the 760 px rule places the status pill');
  const name = /(?:^|;)background:var\((--[\w-]+)\)(?:;|$)/.exec(rule)?.[1];
  assert.ok(name && name !== '--glass', `the pill's background is a theme variable, not the glass: ${rule}`);
  const values = (v) => [...style.matchAll(new RegExp(`(?:^|[;{\\s])${v}:([^;}]+)`, 'g'))].map((m) => m[1].trim());
  const opaque = (v, seen = new Set()) => {
    const defs = values(v);
    return !seen.has(v) && defs.length > 0 && defs.every((d) => /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i.test(d)
      || (/^var\((--[\w-]+)\)$/.test(d) && opaque(/^var\((--[\w-]+)\)$/.exec(d)[1], new Set([...seen, v]))));
  };
  assert.ok(values(name).length >= 4, `${name} is defined by the light, dark and green themes`);
  assert.ok(opaque(name), `every definition of ${name} is opaque: ${values(name).join(', ')}`);
});

// DH-2898: the pill lies over the text of a phone, so it stands there only while it says something is wrong.
test('on a phone the pill about the last update shows only while the page is paused or could not be updated', async () => {
  const quiet = /@media \(max-width:760px\)\{\.live-status\.([\w-]+)\{display:none\}\}/.exec(style)?.[1];
  assert.ok(quiet, 'a phone hides the pill in one state');
  const p = live('<div data-live="x">old</div>', { answer: page('<div data-live="x">new</div>') });
  const hidden = () => p.doc.getElementById('live-status').classList.contains(quiet);
  assert.equal(hidden(), true, 'just loaded');
  p.doc.hidden = true;
  p.doc.listeners.visibilitychange?.();
  assert.deepEqual([p.status(), hidden()], ['Paused', false]);
  p.doc.hidden = false;
  await p.tick();
  assert.match(p.status(), /^Updated /);
  assert.equal(hidden(), true, 'updated again');
  const failing = live('<div data-live="x">old</div>', { status: 500 });
  await failing.tick();
  assert.match(failing.status(), /^Not updated: /);
  assert.equal(failing.doc.getElementById('live-status').classList.contains(quiet), false);
});

// DH-1940: a plain click on Show all N done tasks fills the Done column in place from the link's address.
const TASKS = 'http://127.0.0.1:4000/p/shop/tasks';
const DONE_BOARD = (ids, link = '') => `<div class="stage-scroll"><div data-live="board"><div class="stage-board"><section class="stage-col" data-stage="DONE" data-key="col:DONE"><ul class="stage-cards">${ids.map((id) => `<li class="stage-card" data-key="DONE:${id}">${id}</li>`).join('')}${link}</ul></section></div></div></div>`;
const EIGHT = Array.from({ length: 8 }, (_, i) => `DH-${20 - i}`), ALL = Array.from({ length: 20 }, (_, i) => `DH-${20 - i}`);
const flush = () => new Promise((resolve) => setImmediate(resolve));

test('DH-1940 criterion 1: a plain click on Show all done tasks fills the Done column in place from its address', async () => {
  const p = live(DONE_BOARD(EIGHT, allDoneLink('?done=all', 20)), { href: TASKS, answer: answer(DONE_BOARD(ALL)) });
  const link = p.doc.querySelector('a.stage-all');
  const e = p.click(link);
  assert.equal(e.defaultPrevented, true, 'the page is not loaded anew');
  assert.deepEqual(p.calls.replaced, ['?done=all'], "the address bar takes the link's address");
  assert.equal(p.win.location.href, `${TASKS}?done=all`);
  assert.equal(link.textContent, 'Loading all done tasks…', 'the link says it is loading until the answer comes');
  assert.deepEqual(p.calls.fetched, [`${TASKS}?done=all`], 'that address is asked for at once');
  await flush();
  assert.deepEqual(p.calls.fetched, [`${TASKS}?done=all`], 'once');
  assert.equal(p.doc.querySelectorAll('.stage-card').length, 20, 'the Done column holds every done task');
  assert.equal(p.doc.querySelector('a.stage-all'), null);
  assert.deepEqual(p.calls.scrolled, [[0, 120]], 'the window keeps its scroll');
  assert.equal(p.calls.reloads, 0);
});

test('DH-1940 criterion 1: the click updates even while text is selected, and right after an update in flight', async () => {
  const p = live(DONE_BOARD(EIGHT, allDoneLink('?done=all', 20)), { href: TASKS, answer: answer(DONE_BOARD(EIGHT, allDoneLink('?done=all', 20))) });
  p.win.selection = 'DH-1';
  p.click(p.doc.querySelector('a.stage-all'));
  await flush();
  assert.deepEqual(p.calls.fetched, [`${TASKS}?done=all`], 'a selection holds the timed update only');
  p.win.selection = '';
  p.win.location.href = TASKS;
  const inFlight = p.tick();
  p.click(p.doc.querySelector('a.stage-all'));
  assert.deepEqual(p.calls.fetched.slice(1), [TASKS], 'the update in flight is not asked twice');
  await inFlight;
  await flush();
  assert.deepEqual(p.calls.fetched.slice(1), [TASKS, `${TASKS}?done=all`], "the click's address is asked for as soon as it ends");
});

test('DH-1940 criterion 2: a click with a modifier key or the middle button opens the link the browser way', async () => {
  for (const opts of [{ ctrlKey: true }, { metaKey: true }, { shiftKey: true }, { altKey: true }, { button: 1 }]) {
    const p = live(DONE_BOARD(EIGHT, allDoneLink('?done=all', 20)), { href: TASKS, answer: answer(DONE_BOARD(ALL)) });
    const e = p.click(p.doc.querySelector('a.stage-all'), opts);
    await flush();
    assert.equal(e.defaultPrevented, false, JSON.stringify(opts));
    assert.deepEqual(p.calls.fetched, [], JSON.stringify(opts));
    assert.deepEqual(p.calls.replaced, [], JSON.stringify(opts));
    assert.equal(p.win.location.href, TASKS);
  }
});

// DH-1989: an open page takes over the answer's computer readout, in the top bar and in the left menu.
const reading = (cpu, at) => ({ cpu, freeBytes: 364 * 2 ** 30, at: Date.parse(at) });
const readout = (r) => markup(hostLoadHtml(r)).querySelector('.host-load');
const nextElement = (el) => { const kids = el.parentNode.children; return kids[kids.indexOf(el) + 1]; };

test('DH-1989 criterion 1: an open page shows the newest reading in the top bar and the menu, gets a first one and loses a gone one', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-12T18:19:30Z') });
  const p = live(NEEDS(''), { hostLoad: reading(73, '2026-12-12T18:18:00.000Z'), answer: answer(NEEDS(''), 1, reading(98, '2026-12-12T18:19:00.000Z')) });
  const want = readout(reading(98, '2026-12-12T18:19:00.000Z'));
  p.doc.querySelector('.side-body .host-load').open = true;
  await p.tick();
  assert.deepEqual(p.calls.fetched, [p.win.location.href]);
  assert.equal(p.doc.querySelector('.side-body .host-load').open, true);
  assert.equal(p.doc.querySelector('.topbar .host-load').open, false);
  for (const box of ['.topbar', '.side-body']) {
    const shown = p.doc.querySelectorAll(`${box} .host-load`);
    assert.equal(shown.length, 1, `${box}: one readout`);
    assert.equal(shown[0].textContent, want.textContent, `${box}: the answer's numbers`);
    assert.match(shown[0].textContent, /30 s ago/, 'the new sample age survives a page update');
  }

  const q = live(NEEDS(''), { answer: answer(NEEDS(''), 1, reading(5, '2026-12-12T18:20:00.000Z')) });
  assert.equal(q.doc.querySelector('.host-load'), null, 'a page opened before the first reading has no readout');
  await q.tick();
  const bar = q.doc.querySelector('.topbar .host-load'), side = q.doc.querySelector('.side-body .host-load');
  assert.equal(bar?.querySelector('.load-values').textContent, 'CPU 5% · 364 GB free', 'the first reading shows in the top bar');
  assert.ok(bar.parentNode.classList.contains('bar-leading'));
  assert.equal(nextElement(bar), undefined, 'last in the space before the counters');
  assert.ok(nextElement(bar.parentNode).classList.contains('counters'), 'beside the counters');
  assert.equal(side?.querySelector('.load-values').textContent, 'CPU 5% · 364 GB free', 'and in the menu');
  assert.ok(nextElement(side).classList.contains('side-foot'), 'above Help');
  q.reply.answer = answer(NEEDS(''), 1, null);
  await q.tick();
  assert.equal(q.doc.querySelector('.host-load'), null, 'an answer without a reading takes it away');
  assert.ok(q.doc.querySelector('.counters') && q.doc.querySelector('.side-foot'), 'and leaves the counters and the footer');
});

test('each live part remembers its own open and closed sections across a missing update', async () => {
  const sections = '<div data-live="a"><details data-key="same"></details></div>'
    + '<div data-live="b"><details data-key="same" open></details></div>';
  const p = live(sections, { answer: answer('<div data-live="a"></div><div data-live="b"></div>') });
  const states = () => p.doc.querySelectorAll('details').map((d) => d.open);
  assert.deepEqual(states(), [false, true]);
  const [a, b] = p.doc.querySelectorAll('details');
  a.open = true;
  b.open = false;
  await p.tick();
  assert.deepEqual(states(), []);
  p.reply.answer = answer(sections);
  await p.tick();
  assert.deepEqual(states(), [true, false]);
});

// DH-2743: the Tasks board as the page draws it, with `ideas` tasks in IDEA, one READY task and `needsYou` waiting items.
const realBoard = (ideas, needsYou = []) => boardView({ key: 'shop', name: 'Shop', ledger: 'abc', needsYou, agentQueue: [] }, {
  read: () => ({ tasks: [...Array.from({ length: ideas }, (_, i) => ({ id: `DH-${i + 1}`, title: `Idea ${i + 1}`, stage: 'IDEA' })), { id: 'DH-90', title: 'Ready', stage: 'READY' }] }),
  now: Date.parse('2026-12-10T10:00:00.000Z'), dates: () => new Map(),
});
const WAITING = [{ id: 'DH-90', result: 'Approve READY', waitsOn: 'human:robert' }];
const stageTab = (p, stage) => p.doc.querySelector('.stage-tabs').querySelector(`[data-stage="${stage}"]`);
const stageCol = (p, stage) => p.doc.querySelectorAll('.stage-col').find((c) => c.getAttribute('data-stage') === stage);

test('the stage row above the board refreshes with its columns', async () => {
  const p = live(realBoard(3), { answer: answer(realBoard(4, WAITING)) });
  assert.equal(stageTab(p, 'IDEA').textContent, 'IDEA 3');
  await p.tick();
  assert.equal(stageCol(p, 'IDEA').querySelector('h2').textContent, 'IDEA 4', 'the column has the new number');
  assert.equal(stageTab(p, 'IDEA').textContent, 'IDEA 4', 'and the row above it the same');
  assert.equal(stageTab(p, 'needs-you')?.textContent, 'Needs you 1', 'a column that appears brings its button');
  assert.equal(p.calls.reloads, 0, 'without a reload');
});

test('a refresh keeps the picked stage and the focus of the stage row', async () => {
  const p = live(realBoard(3), { answer: answer(realBoard(4, WAITING)) });
  // As a tap on READY leaves the page: its button marked and focused, its column shown.
  for (const a of p.doc.querySelector('.stage-tabs').querySelectorAll('a')) a.removeAttribute('aria-current');
  stageTab(p, 'READY').setAttribute('aria-current', 'true');
  for (const c of p.doc.querySelectorAll('.stage-col')) c.classList.toggle('shown', c.getAttribute('data-stage') === 'READY');
  stageTab(p, 'READY').focus();
  await p.tick();
  assert.equal(stageTab(p, 'IDEA').textContent, 'IDEA 4', 'the row has the new numbers');
  assert.deepEqual(p.doc.querySelector('.stage-tabs').querySelectorAll('[aria-current]').map((a) => a.getAttribute('data-stage')), ['READY'], 'READY alone stays picked');
  assert.equal(p.doc.activeElement, stageTab(p, 'READY'), 'and its new button has the focus');
  assert.ok(stageCol(p, 'READY').classList.contains('shown'), 'the picked column stays shown');
});
