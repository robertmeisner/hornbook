// DH-1682: the page frame's shared signs of work happening now: the pulsing dot, the attention highlight, the waiting
// bar, their reduced-motion rule, the running counter's dot and the counting clocks. The shell is rendered in-process
// and its clock script runs in node:vm against a stub document, a fixed clock and a captured timer. DH-2877's skip link and
// touch area are drawn from a file in a headless Chromium.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import vm from 'node:vm';
import { howLink } from '../src/ui-components.mjs';
import { withPage } from '../src/ui-inspect.mjs';
import { navCues, shell } from '../src/ui-shell.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { findBrowser, openBrowser } from './ui-drawn-browser.mjs';

const project = { key: 'shop', name: 'Shop' };
const page = (running, content = '') => shell([project], project, 'live', content, { views: [], pagePort: 4000, running });
const CLOCK = '<time class="ticking" datetime="2026-12-09T10:00:00.000Z">1 min 05 s</time>';
const clockScript = (html) => /<script id="live-clocks">([\s\S]*?)<\/script>/.exec(html)?.[1];
const style = /<style>([\s\S]*?)<\/style>/.exec(page(0))[1];
const rule = (selector) => new RegExp(`(?:^|[}\\s])${selector.replace(/[.()]/g, '\\$&')}\\{([^}]*)\\}`, 'm').exec(style)?.[1] ?? '';

test('the dot, the attention highlight and the waiting bar animate, and reduced motion stops all three', () => {
  for (const [sign, frames] of [['.live-dot', 'hb-pulse'], ['.attention', 'hb-attention'], ['.waiting-bar', 'hb-slide']]) {
    assert.match(rule(sign), new RegExp(`animation:${frames} `), `${sign} runs ${frames}`);
    assert.match(style, new RegExp(`@keyframes ${frames}\\{`), `${frames} is defined`);
  }
  assert.match(rule('.live-dot'), /infinite/, 'the dot keeps pulsing');
  assert.match(rule('.attention'), /ease-out 1$/, 'the highlight pulses once');
  const reduced = /@media \(prefers-reduced-motion: reduce\)\{([^{}]*)\{animation:none\}\}/.exec(style);
  assert.ok(reduced, 'a prefers-reduced-motion: reduce block sets the animation to none');
  for (const sign of ['.live-dot', '.attention', '.waiting-bar']) assert.ok(reduced[1].split(',').includes(sign), `reduced motion stops ${sign}`);
});

test('the top bar running counter shows the dot while something runs and not when nothing does', () => {
  const counter = (running) => /<span class="counter running">.*? runs<\/span>/.exec(page(running))?.[0];
  assert.equal(counter(2), '<span class="counter running"><span class="live-dot" aria-hidden="true"></span>2 runs</span>');
  assert.equal(counter(0), '<span class="counter running">0 runs</span>');
  assert.equal(counter({ count: 0, paused: 1 }), '<span class="counter running">0 runs</span>', 'a paused run alone is not moving');
  assert.match(rule('.counter:has(.live-dot)::before'), /content:none/, 'the dot replaces the counter\'s still dot');
  // DH-3077: a project in remote mode has no number, and beside others it is named as not counted.
  assert.equal(counter({ off: 'Runs are off <here>' }), undefined);
  assert.match(page({ off: 'Runs are off <here>' }), /<span class="counter running unread" title="Runs are off &lt;here&gt;">runs off<\/span>/);
  assert.match(page({ count: 1, away: ['Shelf'] }), /1 run <span class="dash" title="Not counted, in remote mode: Shelf">partial<\/span>/);
  // DH-3081: with a build on another computer there is a number, whatever is not known of the runs here.
  for (const running of [{ off: 'Runs are off', elsewhere: 2 }, { count: 1, elsewhere: 1 }]) assert.equal(counter(running), '<span class="counter running"><span class="live-dot" aria-hidden="true"></span>2 runs</span>');
  assert.match(page({ error: 'locked', elsewhere: 1 }), /1 run <span class="dash" title="[^"]*\(locked\)[^"]*">partial<\/span>/);
  // DH-3104: without the backlog of a project nobody knows whether another computer builds there, so no zero stands for it.
  const unread = page({ count: 0, unreadBacklogs: ['Shop <a>'] });
  assert.match(unread, /<span class="counter running unread" title="Builds on another computer are not counted: the backlog of Shop &lt;a&gt; cannot be read">runs not known<\/span>/);
  assert.doesNotMatch(unread, /0 runs/);
  assert.match(page({ count: 0, paused: 1, unreadBacklogs: ['Shop'] }), /runs not known[\s\S]*1 paused/);
  assert.match(page({ count: 2, unreadBacklogs: ['Shop'] }), /2 runs <span class="dash" title="Builds on another computer are not counted: the backlog of Shop cannot be read">partial<\/span>/);
});

// DH-3105: what waits for a person is in the backlog, so without it no zero stands there either.
test('need you is not known without the backlog, and partial beside a project whose backlog can be read', () => {
  const lost = { key: 'lost', name: 'Lost <a>', error: 'it is gone' }, needs = (projects, all = true) => /<a class="counter-link" href="[^"]*#part-first">([\s\S]*?)<\/a>/.exec(shell(projects, projects[0], 'live', '', { views: [], pagePort: 4000, running: 0, all }))[1];
  const why = 'What waits for a person is not known: the backlog of Lost &lt;a&gt; cannot be read', dark = `<span class="counter unread" title="${why}">need you not known</span>`;
  assert.equal(needs([lost], false), dark);
  assert.equal(needs([{ ...lost, backlog: 'one' }], false), dark, 'also where hb knows which backlog it is');
  assert.equal(needs([{ ...lost, backlog: 'one' }, { ...project, backlog: 'one' }]), '<span class="counter">0 need you</span>', 'another checkout of the same backlog tells it');
  assert.equal(needs([lost]), dark, 'all projects, and none can be read');
  const partial = (n) => `<span class="counter${n ? ' amber' : ''}">${n} need${n === 1 ? 's' : ''} you <span class="dash" title="${why}">partial</span></span>`;
  assert.equal(needs([lost, project]), partial(0));
  assert.equal(needs([lost, { ...project, needsYou: [{ id: 'DH-1' }] }]), partial(1));
  assert.equal(needs([project]), '<span class="counter">0 need you</span>');
});

test('the menu marks Workflows as off for a project in remote mode, with the reason as its title', () => {
  const off = { off: 'Landings are switched off' };
  const mark = navCues(project, off).workflows;
  assert.match(mark, /class="nav-cue off"/);
  assert.match(mark, /title="Landings are switched off"/);
  assert.match(mark.replace(/<[^>]*>/g, ' '), /\boff\b/);
  assert.equal(navCues(project, { count: 0, elsewhere: 1 }).workflows, undefined, 'a quiet project here has no mark, also with a build on another computer');
  assert.match(navCues(project, { count: 1, elsewhere: 1 }).workflows, /title="1 run in progress"/, 'the mark keeps to the runs of this computer');
  assert.match(rule('.nav-cue.off'), /color:var\(--muted\)/, 'the mark is quiet');
});

// The page's clock script in a stub document holding one `<time class="ticking">`, with `now` as the clock.
function clocks(datetime, now, textContent = 'as rendered') {
  const attrs = new Map([['datetime', datetime]]);
  const time = { textContent, getAttribute: (k) => attrs.get(k) ?? null, setAttribute: (k, v) => attrs.set(k, String(v)) };
  const timers = [];
  const clock = { now };
  const context = {
    document: { querySelectorAll: (sel) => (sel === 'time.ticking' ? [time] : []) },
    Date: { now: () => clock.now, parse: Date.parse },
    setInterval: (fn, ms) => timers.push({ fn, ms }),
  };
  vm.runInNewContext(clockScript(page(0, CLOCK)), context);
  return { time, attrs, timers, clock };
}

test('a ticking clock started 65 seconds ago shows 1 min 05 s, and one second later 1 min 06 s', () => {
  const start = Date.parse('2026-12-09T10:00:00.000Z');
  const c = clocks(new Date(start).toISOString(), start + 65_000);
  assert.equal(c.time.textContent, '1 min 05 s', 'the clock is set as soon as the page reads it, in the pages\' usual format');
  assert.deepEqual(c.timers.map((t) => t.ms), [1000], 'one timer ticks each second');
  c.clock.now += 1000;
  c.timers[0].fn();
  assert.equal(c.time.textContent, '1 min 06 s', 'one second later it counts on');
  assert.equal(c.attrs.get('aria-live'), 'off', 'the ticking text is not announced to screen readers');
});

test('a clock drawn with its units joined to their numbers keeps them joined', () => {
  const start = Date.parse('2026-12-09T10:00:00.000Z');
  const c = clocks(new Date(start).toISOString(), start + 65_000, '1\u00a0min 04\u00a0s');
  assert.equal(c.time.textContent, '1\u00a0min 05\u00a0s');
  c.clock.now += 1000;
  c.timers[0].fn();
  assert.equal(c.time.textContent, '1\u00a0min 06\u00a0s');
});

test('a clock with no readable start keeps its rendered text', () => {
  const c = clocks('not a time', Date.parse('2026-12-09T10:00:00.000Z'));
  assert.equal(c.time.textContent, 'as rendered');
});

test('only a page holding a ticking clock carries the clock script', () => {
  assert.equal(clockScript(page(0)), undefined, 'a page with no ticking clock keeps no timer');
  assert.ok(clockScript(page(0, '<p>Started <time class="when ticking" datetime="2026-12-09T10:00:00.000Z">5 s</time> ago</p>')), 'a ticking clock among other classes counts');
  assert.equal(clockScript(page(0, '<time class="ticking-off" datetime="2026-12-09T10:00:00.000Z">5 s</time>')), undefined, 'another class is not a ticking clock');
});

// DH-1686: the waiting place's countdown counts down from the page's load to its next look and stops at 0s.
test('a countdown of 5 seconds shows 5 s at load, 3 s two seconds later and 0 s once due', () => {
  const attrs = new Map([['datetime', 'PT5S']]);
  const time = { textContent: '5 s', getAttribute: (k) => attrs.get(k) ?? null, setAttribute: (k, v) => attrs.set(k, String(v)) };
  const timers = [];
  const clock = { now: Date.parse('2026-12-09T10:00:00.000Z') };
  const context = {
    document: { querySelectorAll: (sel) => (sel === 'time.countdown' ? [time] : []) },
    Date: { now: () => clock.now, parse: Date.parse },
    setInterval: (fn, ms) => timers.push({ fn, ms }),
  };
  const html = page(0, '<time class="countdown" datetime="PT5S">5 s</time>');
  vm.runInNewContext(clockScript(html), context);
  assert.equal(time.textContent, '5 s');
  clock.now += 2000;
  timers[0].fn();
  assert.equal(time.textContent, '3 s', 'it counts down each second');
  clock.now += 9000;
  timers[0].fn();
  assert.equal(time.textContent, '0 s', 'it stops at zero');
  assert.equal(attrs.get('aria-live'), 'off', 'the countdown is not announced each second');
});

test('section links clear the top bar and the reveal offset on wide screens and phones', () => {
  const padding = Number(/scroll-padding-top:(\d+)px/.exec(rule('html'))?.[1]);
  for (const height of [49, 52]) assert.ok(padding >= height + 22, 'allow for the bar and 22px of travel');
  assert.match(rule('@keyframes hb-reveal'), /from,to\{transform-origin:top\b/);
});

let lookup;
try { lookup = findBrowser(); } catch (e) { lookup = { error: e }; }
const features = [{ name: 'prefers-reduced-motion', value: 'reduce' }];
const drawnPage = (name, content) => { const file = path.join(TEST_TMP, name); fs.writeFileSync(file, page(1, content)); return pathToFileURL(file).href; };

test('the first keyboard stop is Skip to content, and it moves the keyboard past the menu', { skip: lookup.reason ?? false }, async (t) => {
  if (lookup.error) throw lookup.error;
  const browser = await openBrowser(lookup.binary);
  t.after(() => browser.close());
  const url = drawnPage('skip.html', '<h1>Tasks</h1><p><a id="first" href="#x">first link</a></p>');
  for (const width of [1440, 390]) await withPage(browser, url, { width, features }, async ({ sessionId, evaluate }) => {
    const press = async (key, windowsVirtualKeyCode, text) => { for (const type of ['keyDown', 'keyUp']) await browser.send('Input.dispatchKeyEvent', { type, key, code: key, windowsVirtualKeyCode, ...(text && type === 'keyDown' && { text }) }, sessionId); };
    const focus = () => evaluate(`(() => { const e = document.activeElement, b = e.getBoundingClientRect(); return { says: e.textContent.trim(), id: e.id, shown: b.top >= 0 && b.left >= 0 && b.height > 10 && document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2) === e }; })()`);
    const hidden = `(() => { const e = document.querySelector('.skip-link'); return !e || e.getBoundingClientRect().bottom <= 0; })()`;
    assert.equal(await evaluate(hidden), true, 'it is out of sight until the keyboard reaches it');
    await press('Tab', 9);
    assert.deepEqual(await focus(), { says: 'Skip to content', id: '', shown: true }, `${width}: the first stop`);
    await press('Enter', 13, '\r');
    assert.equal(await evaluate(hidden), true);
    await press('Tab', 9);
    assert.deepEqual(await focus(), { says: 'first link', id: 'first', shown: true }, `${width}: the next stop is in the content`);
  });
});

test('on a phone a question mark answers a touch in an area of at least 32 by 32 px', { skip: lookup.reason ?? false }, async (t) => {
  if (lookup.error) throw lookup.error;
  const browser = await openBrowser(lookup.binary);
  t.after(() => browser.close());
  const url = drawnPage('mark.html', `<h1>Tasks</h1>${howLink('shop', 'tasks', 'tasks')}<section class="panel"><h2>Running now</h2>${howLink('shop', 'tasks', 'running-now')}<p>text</p></section>`);
  const area = (width) => withPage(browser, url, { width, features }, ({ evaluate }) => evaluate(`[...document.querySelectorAll('.how-link')].map((e) => {
    const b = e.getBoundingClientRect(), x = b.left + b.width / 2, y = b.top + b.height / 2;
    return { mark: Math.round(b.width), corners: [[-15.5, -15.5], [15.5, -15.5], [-15.5, 15.5], [15.5, 15.5]].filter(([dx, dy]) => document.elementFromPoint(x + dx, y + dy) === e).length };
  })`));
  assert.deepEqual(await area(390), [{ mark: 19, corners: 4 }, { mark: 19, corners: 4 }], 'the mark stays small, its touch area does not');
  assert.deepEqual(await area(1440), [{ mark: 19, corners: 0 }, { mark: 19, corners: 0 }], 'with a mouse only the mark itself answers');
});

test('DH-2966: a figure of the top line that changes moves no word', { skip: lookup.reason ?? false }, async (t) => {
  if (lookup.error) throw lookup.error;
  const browser = await openBrowser(lookup.binary);
  t.after(() => browser.close());
  const GB = 2 ** 30, at = Date.now(), needs = (n) => Array.from({ length: n }, (_, i) => ({ id: `DH-${i}` }));
  const few = { needsYou: needs(1), running: { count: 0, paused: 1 }, hostLoad: { cpu: 5, gpu: 0, disk: 9, freeBytes: 9.5 * GB, at }, backlog: { ms: 3 * 60000, revision: 'a' } };
  const many = { needsYou: needs(12), running: { count: 12, paused: 11 }, hostLoad: { cpu: 100, gpu: 87, disk: 100, freeBytes: 364 * GB, at }, backlog: { ms: 50 * 60000, revision: 'a' } };
  // An old run list tells its age in the counter; it stands in a page of its own, as it shows no paused runs.
  const old = (count, ms) => ({ ...few, running: { count, old: [{ name: 'Shop', ms, error: 'no answer' }] } });
  const file = path.join(TEST_TMP, 'top-line.html');
  // Every word of the top line with its place; the clock of the page can be set forward.
  const words = `(() => { const out = []; for (const walk = document.createTreeWalker(document.querySelector('.topbar'), NodeFilter.SHOW_TEXT); walk.nextNode();) { const node = walk.currentNode;
    if (!node.parentElement.checkVisibility() || node.parentElement.closest('.load-info,.sr-only')) continue;
    for (const { 0: word, index } of node.data.matchAll(/[a-z]+/gi)) { const r = document.createRange(); r.setStart(node, index); r.setEnd(node, index + word.length); out.push(word + ' ' + r.getBoundingClientRect().left.toFixed(1)); } } return out; })()`;
  const preload = 'globalThis.ahead = 0; const now = Date.now; Date.now = () => now() + ahead;';
  // How far the counters stand from the menu button: under 0 they lie beneath it.
  const clear = `Math.min(...[...document.querySelectorAll('.counter')].map((e) => e.getBoundingClientRect().left)) - document.querySelector('.menu-button').getBoundingClientRect().right`;
  const seen = (width, { needsYou, error, ...more }, later = 0, read = words) => {
    const p = { ...project, needsYou, error };
    fs.writeFileSync(file, shell([p], p, 'live', '<div data-live="x"></div>', { views: [], pagePort: 4000, ...more }));
    return withPage(browser, pathToFileURL(file).href, { width, features, preload }, ({ evaluate }) => evaluate(`(async () => { ahead = ${later * 1000}; for (const end = Date.now() + 9000; Date.now() < end && !(parseInt(/\\d+/.exec(document.getElementById('live-status').textContent)) >= ${later});) await new Promise((ok) => setTimeout(ok, 20)); return ${read}; })()`));
  };
  // The browser lays out in 1/64 px, so half a pixel is the same place.
  const same = (a, b, message) => { const split = (list) => list.map((w) => w.split(' ')); const [now, then] = [split(a), split(b)];
    assert.deepEqual(now.map(([word, x], i) => Math.abs(x - then[i]?.[1]) < 0.5 ? [word, then[i][1]] : [word, x]), then, message); };
  // One thing "needs" and twelve "need": only this word changes with the number.
  const others = (list) => list.filter((w) => !/^needs? /.test(w));
  for (const width of [1440, 390]) {
    const first = await seen(width, few);
    for (const word of width === 1440 ? ['Updated', 'CPU', 'GB', 'runs', 'paused', 'Backlog', 'needs'] : ['runs', 'paused', 'Backlog', 'needs']) assert.ok(first.some((w) => w.startsWith(`${word} `)), `${width}: ${word} shows: ${first}`);
    same(others(await seen(width, many, 12)), others(first), `${width}: small and large figures`);
    same(await seen(width, old(12, 50 * 60000)), await seen(width, old(2, 3 * 60000)), `${width}: the age of an old run list`);
  }
  // Without the counter of an old backlog, which lets the row wrap by itself.
  const landing = { ...few, needsYou: needs(3), running: { count: 2, paused: 1, landings: 1 } };
  const lost = { ...few, error: 'gone', needsYou: [], running: { count: 0, unreadBacklogs: ['Shop'] } };
  for (const width of [390, 360]) for (const [name, state] of Object.entries({ few, many, landing, lost })) {
    const gap = await seen(width, { ...state, backlog: undefined }, 0, clear);
    assert.ok(gap >= 0, `${width}, ${name}: the counters stay clear of the menu button: ${gap}`);
  }
});

test('DH-2966: the figures of the top line have equal digits and a fixed smallest width', () => {
  for (const [selector, room] of [['.topbar .fig', /min-width:2ch/], ['.topbar .load-values .fig', /min-width:3ch/], ['.counter', /tabular-nums/], ['.counter.running', /min-width:/], ['.counter.paused', /min-width:/], ['.counter-link:last-child .counter', /min-width:/]]) {
    const body = style.split('}').findLast((r) => r.slice(0, r.indexOf('{')).trim().split(',').includes(selector) && room.test(r));
    assert.ok(body, `${selector} has ${room}`);
  }
});
