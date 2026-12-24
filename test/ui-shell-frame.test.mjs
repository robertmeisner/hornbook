// DH-1844: hb ui's frame gets quieter: a calm sidebar footer, one header row on a phone with a menu that opens over the
// page, one breadcrumb per page and a tab title that names the page. The shell is rendered in-process; the drawn
// cases at the end open it from a file, or from a loopback server where a page has to answer late.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import test, { after, before, describe } from 'node:test';
import { statePath } from '../src/names.mjs';
import { withPage } from '../src/ui-inspect.mjs';
import { shell } from '../src/ui-shell.mjs';
import { REGISTERED } from '../src/ui-views.mjs';
import { writeJson } from '../src/util.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { findBrowser, openBrowser } from './ui-drawn-browser.mjs';

const project = { key: 'shop', name: 'shop', menu: [], needsYou: [] };
const render = (view, content = '', extra = {}) => shell([project], project, view, content, { views: REGISTERED, pagePort: 4000, running: 0, ...extra });
const styleOf = (html) => html.slice(html.indexOf('<style>') + 7, html.indexOf('</style>'));
const barOf = (html) => /<header class="topbar">([\s\S]*?)<\/header>/.exec(html)?.[1] ?? '';
const titleOf = (html) => /<title>([\s\S]*?)<\/title>/.exec(html)?.[1];
const textOf = (html) => html.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();

// The bodies of every `@media (max-width:760px){...}` block, joined; braces are balanced, so nested rules stay inside.
function narrow(css) {
  const out = [];
  for (let at = css.indexOf('@media (max-width:760px){'); at >= 0; at = css.indexOf('@media (max-width:760px){', at + 1)) {
    let depth = 0;
    const start = css.indexOf('{', at);
    for (let i = start; i < css.length; i += 1) {
      if (css[i] === '{') depth += 1;
      else if (css[i] === '}' && (depth -= 1) === 0) { out.push(css.slice(start + 1, i)); break; }
    }
  }
  return out.join('\n');
}
const rules = (block) => [...block.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(([, sel, body]) => [sel.split(',').map((s) => s.trim()), body]);

test('the sidebar footer is quiet: its last row holds the address and a text Turn off button, and no hint line shows', () => {
  const html = render('tasks', '', { stop: { token: 'tok', command: 'hb ui' } });
  const foot = /<footer class="side-foot">([\s\S]*?)<\/footer>/.exec(html)?.[1] ?? '';
  assert.ok(foot, 'the page has a sidebar footer');
  assert.ok(!/class="[^"]*\blink-hint\b/.test(foot), 'no visible hint line remains under the console and board links');
  const at = foot.lastIndexOf('<div class="foot-row">');
  assert.ok(at >= 0, 'the footer has a row');
  const row = /^<div class="foot-row">([\s\S]*?)<\/div>/.exec(foot.slice(at));
  assert.match(row[1], /<span class="address">127\.0\.0\.1:4000<\/span>/, 'the last row holds the page address');
  const button = /<button [^>]*id="stop-button"[^>]*>Turn off<\/button>/.exec(row[1])?.[0] ?? '';
  assert.ok(button, 'the last row holds the Turn off button');
  assert.match(button, /class="stop-button"/, button);
  assert.ok(!/class="[^"]*\bcontrol\b/.test(button), `Turn off is not a filled control: ${button}`);
  const rest = foot.slice(at + row[0].length).replace(/<span id="stop-status"[^>]*><\/span>/, '').replace(/<script id="stop-page">[\s\S]*?<\/script>/, '').trim();
  assert.equal(rest, '', 'nothing shows after the last row but the empty status line and the button script');
  // The hint stays the link's words, visually hidden, and its hover title; the link shows a ↗ mark.
  const hint = 'Starts it if needed, opens a new tab';
  for (const href of ['/p/shop/open/console', '/p/shop/open/board']) {
    const link = new RegExp(`<a [^>]*href="${href}"[^>]*>([\\s\\S]*?)</a>`).exec(foot);
    assert.ok(link && link[0].includes(`title="${hint}"`), `${href} has the hint as its hover title`);
    assert.ok(!link[0].includes('aria-label'), `${href} needs no aria-label`);
    assert.ok(link[1].includes('↗') && textOf(link[1]).endsWith(hint), `${href} shows ↗ and keeps the hint in its text: ${textOf(link[1])}`);
  }
});

test('on a phone the menu opens over the page and its button reads Close, then Menu, keeping its icon', () => {
  const html = render('tasks');
  const menu = /<div class="side-body" id="side-body">([\s\S]*?)<\/footer>/.exec(html)[1];
  assert.match(menu, /href="\/p\/shop\/open\/board"[^>]*>.*glyph-board.* Backlog\.md <span class="ext" aria-hidden="true">↗<\/span>/);
  const fixed = rules(narrow(styleOf(html))).filter(([sels, decl]) => sels.some((s) => /(?:^|\s)\.side-body$/.test(s)) && /(?:^|;)position:fixed(?:;|$)/.test(decl));
  assert.ok(fixed.length, 'below 760px the menu content is position:fixed, so it opens over the page');
  const tag = /<button class="menu-button"[^>]*>([\s\S]*?)<\/button>/.exec(html);
  assert.ok(tag, 'the page has a menu button');
  assert.match(tag[1], /^<svg class="icon glyph-menu"[\s\S]*<\/svg> <span class="menu-label">Menu<\/span>$/, 'the button shows its icon and the word Menu');
  const handler = /onclick="([^"]*)"/.exec(tag[0])[1];
  const classes = new Set();
  const label = { textContent: 'Menu' };
  const attrs = new Map();
  const written = [];
  const button = {
    parentNode: { classList: { toggle: (c) => (classes.has(c) ? (classes.delete(c), false) : (classes.add(c), true)) } },
    setAttribute: (k, v) => attrs.set(k, String(v)),
    querySelector: (sel) => (sel === '.menu-label' ? label : null),
    set textContent(v) { written.push(v); },
    set innerHTML(v) { written.push(v); },
  };
  const click = new Function(handler);
  click.call(button);
  assert.deepEqual([label.textContent, attrs.get('aria-expanded'), classes.has('open')], ['Close', 'true', true], 'the first press opens the menu and the word reads Close');
  click.call(button);
  assert.deepEqual([label.textContent, attrs.get('aria-expanded'), classes.has('open')], ['Menu', 'false', false], 'the second press closes it and the word reads Menu');
  assert.deepEqual(written, [], 'the handler leaves the icon in place');
});

test('a record page keeps its crumb line as its one breadcrumb and its tab names the record; a view page names the project', () => {
  const record = render('workflows', '<p class="crumb"><a href="/p/shop/workflows">Workflows</a> / my-flow</p><h1>my-flow</h1>');
  assert.ok(!barOf(record).includes('breadcrumb'), 'the top bar holds no breadcrumb on a record page');
  assert.equal(record.split('class="crumb"').length, 2, 'the crumb line stays, the only one');
  assert.equal(titleOf(record), 'my-flow · Workflows · shop — Hornbook');
  // A Documents crumb ends in a How this works link, which is not the record.
  const doc = render('docs', '<p class="crumb"><a href="/p/shop/docs">Documents</a> / docs/guide.md<a class="how-link" href="/p/shop/manual/documents#a-document" aria-label="How this works: a document" title="How this works: a document">?</a></p>');
  assert.equal(titleOf(doc), 'docs/guide.md · Documents · shop — Hornbook');
  const view = render('workflows', '<h1>Workflows</h1>');
  const trail = /<p class="breadcrumb">([\s\S]*?)<\/p>/.exec(barOf(view))?.[1] ?? '';
  assert.equal(textOf(trail), 'shop', 'a view page trail names only the project');
  assert.match(trail, /^<a href="\/p\/shop\/overview">shop<\/a>$/, 'and its project link opens the Overview');
  assert.equal(titleOf(view), 'Workflows · shop — Hornbook');
  const every = render('overview', '', { all: true });
  assert.equal(textOf(/<p class="breadcrumb">([\s\S]*?)<\/p>/.exec(barOf(every))?.[1] ?? ''), 'All projects');
  assert.equal(titleOf(every), 'Overview · All projects — Hornbook');
});

// DH-1999: in a low window the whole menu fits: windows at most 760 px high and wider than 760 px get tighter entries,
// and the sticky footer has an opaque ground of the glass tint without a blur, so no entry shows through it.
test('a low window tightens the menu, and nothing shows through the sticky menu footer', () => {
  const css = styleOf(render('tasks'));
  const head = '@media (max-height:760px) and (min-width:761px){';
  const at = css.indexOf(head);
  assert.ok(at >= 0, `the style has a rule for low, wide windows: ${head}`);
  const low = rules(css.slice(at + head.length, css.indexOf('}}', at) + 1));
  const decl = (sel, prop) => low.filter(([sels]) => sels.includes(sel)).map(([, body]) => new RegExp(`(?:^|;)${prop}:([^;]*)`).exec(body)?.[1]).filter(Boolean).at(-1);
  const px = (v) => parseFloat(v);
  assert.ok(px(decl('.section-link', 'padding-block')) < 7, `the menu entries are tighter than their 7px: ${decl('.section-link', 'padding-block')}`);
  assert.ok(px(decl('.foot-link', 'padding-block')) < 6 && px(decl('.console-link', 'padding-block')) < 6, 'the footer links are tighter than their 6px');
  assert.ok(px(decl('.sidebar', 'gap')) < 18, `the menu's gaps are tighter than 18px: ${decl('.sidebar', 'gap')}`);
  const foot = /\n\.side-foot\{([^}]*)\}/.exec(css)?.[1] ?? '';
  assert.match(foot, /(?:^|;)background:linear-gradient\(var\(--glass\),var\(--glass\)\),var\(--bg\)(?:;|$)/, 'the footer lays its glass tint on the opaque ground');
  assert.ok(!/backdrop-filter:(?!none)/.test(foot) && !/\.side-foot\{[^}]*backdrop-filter:blur/.test(css), `the footer has no blur: ${foot}`);
});

let lookup;
try { lookup = findBrowser(); } catch (e) { lookup = { error: e }; }
const features = (scheme = 'light', motion = 'reduce') => [{ name: 'prefers-color-scheme', value: scheme }, { name: 'prefers-reduced-motion', value: motion }];
const until = async (read, what) => { for (const end = Date.now() + 20000; Date.now() < end;) { if (await read()) return; await new Promise((r) => setTimeout(r, 25)); } assert.fail(what); };

// DH-2877.
describe('the frame, drawn', { skip: lookup.reason ?? false }, () => {
  let browser;
  before(async () => { if (lookup.error) throw lookup.error; browser = await openBrowser(lookup.binary); });
  after(async () => { await browser?.close(); });

  test('a phone shows the project beside every counter, and a tap on it opens the menu at the project list', async () => {
    const dir = path.join(TEST_TMP, 'frame-shop');
    writeJson(statePath(dir, 'upgrade-building.json'), { pid: process.pid });
    const needsYou = Array.from({ length: 12 }, (_, i) => ({ id: `DH-${i}`, outcome: 'Decision' }));
    const cases = [['spring-catalogue-2027-ab', false], ['spring-catalogue-print-run-2027-ab', false], ['shop', true]];
    for (const [name, all] of cases) for (const scheme of ['light', 'dark']) {
      const p = { key: 'shop', name, dir, needsYou };
      const file = path.join(TEST_TMP, 'phone-name.html');
      fs.writeFileSync(file, shell([p, { key: 'lab', name: 'lab' }], p, 'overview', '<h1>Overview</h1>', { views: REGISTERED, pagePort: 4000, all, running: { count: 12, paused: 3, landings: 1 }, backlog: { ms: 3e6, revision: 'abc' } }));
      const shown = all ? 'All projects' : name;
      await withPage(browser, pathToFileURL(file).href, { width: 390, features: features(scheme) }, async ({ sessionId, evaluate }) => {
        const seen = await evaluate(`(() => {
          const counters = document.querySelector('.counters').textContent;
          const lines = [...document.querySelectorAll('.app *')].filter((e) => e.checkVisibility() && [...e.childNodes].some((n) => n.nodeType === 3 && n.nodeValue.trim() === ${JSON.stringify(shown)}) && !e.closest('select'));
          const el = lines[0];
          if (!el) return { counters, count: 0 };
          const box = el.getBoundingClientRect(), text = [...el.childNodes].find((n) => n.nodeType === 3 && n.nodeValue.trim());
          const range = document.createRange();
          range.setStart(text, 0); range.setEnd(text, Math.min(12, text.length));
          const tap = el.closest('button,a')?.getBoundingClientRect();
          return { counters, count: lines.length, whole: el.scrollWidth <= el.clientWidth, twelve: range.getBoundingClientRect().right <= box.right - (text.length > 12 ? 13 : 0), top: box.top, bottom: box.bottom,
            tap: tap && tap.height, x: box.left + 20, y: box.top + box.height / 2, onTop: el.contains(document.elementFromPoint(box.left + 20, box.top + box.height / 2)), sideways: document.documentElement.scrollWidth - innerWidth };
        })()`);
        const what = `${shown} ${scheme}`;
        for (const word of ['12 runs', '1 landing', '3 paused', 'Upgrading', 'Backlog 50 min old', '12 need you']) assert.ok(seen.counters.includes(word), `${what}: the header shows ${word}`);
        assert.equal(seen.count, 1, `${what}: the header names it once`);
        assert.ok(seen.top >= 0 && seen.bottom <= 200 && seen.onTop, `${what}: it is readable without scrolling: ${JSON.stringify(seen)}`);
        assert.equal(seen.whole, shown.length <= 24, `${what}: up to 24 characters are whole`);
        assert.ok(seen.twelve, `${what}: at least twelve characters show`);
        assert.ok(seen.sideways <= 0, `${what}: nothing scrolls sideways`);
        assert.ok(seen.tap >= 32, `${what}: the name is a ${seen.tap} px high target`);
        for (const type of ['mousePressed', 'mouseReleased']) await browser.send('Input.dispatchMouseEvent', { type, x: seen.x, y: seen.y, button: 'left', clickCount: 1 }, sessionId);
        assert.deepEqual(await evaluate(`(() => { const s = document.getElementById('project-switcher'), b = s.getBoundingClientRect(); return { focus: document.activeElement === s, shown: s.checkVisibility() && b.top >= 0 && b.bottom <= innerHeight, says: document.querySelector('.menu-button').textContent.trim() }; })()`),
          { focus: true, shown: true, says: 'Close' }, `${what}: the menu is open with the project list focused`);
      });
    }
    const wide = path.join(TEST_TMP, 'wide-name.html');
    fs.writeFileSync(wide, render('tasks', '<h1>Tasks</h1>'));
    assert.equal(await withPage(browser, pathToFileURL(wide).href, { width: 1440, features: features() }, ({ evaluate }) => evaluate(`document.querySelector('.phone-place')?.checkVisibility()`)), false, 'a wide window names the project in its breadcrumb alone');
  });

  test('leaving the page shows a thin line at once; a click answered in place, a new tab and a jump show none, and none stays', async (t) => {
    const held = [];
    const lab = { key: 'lab', name: 'lab', menu: [], needsYou: [] };
    const body = shell([project, lab], project, 'tasks', `<h1>Tasks</h1><p><a id="next" href="/slow">next</a> <a id="tab" href="/quick" target="_blank">tab</a> <a id="jump" href="#there">jump</a>
      <a id="in-place" href="/slow">in place</a> <a id="none" href="/none">none</a></p><h2 id="there">There</h2><script>addEventListener('click', (e) => { if (e.target.id === 'in-place') e.preventDefault(); });</script>`, { views: REGISTERED, pagePort: 4000, running: 0 });
    const server = http.createServer((req, res) => {
      const answer = () => { res.writeHead(200, { 'content-type': 'text/html' }); res.end(body); };
      if (req.url === '/none') { res.writeHead(204); res.end(); } else if (req.url === '/slow' || req.url.startsWith('/p/lab/')) held.push(answer); else answer();
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    t.after(() => { server.closeAllConnections(); server.close(); });
    const base = `http://127.0.0.1:${server.address().port}`;
    const LINE = `(() => { const e = document.getElementById('page-loading'); if (!e || !e.checkVisibility()) return null; const b = e.getBoundingClientRect(); return { top: b.top, thin: b.height > 0 && b.height <= 4, wide: b.width >= innerWidth - 1, moves: getComputedStyle(e).animationName !== 'none' }; })()`;
    for (const [width, motion] of [[1440, 'reduce'], [390, 'no-preference']]) {
      await withPage(browser, `${base}/page`, { width, features: features('light', motion) }, async ({ evaluate }) => {
        const line = () => evaluate(LINE);
        // A question that meets the change of page gets no answer; the next one does.
        const arrived = (there, what) => until(() => evaluate(there).catch(() => false), what);
        // Read inside the page: the browser answers no question from outside while the next page is awaited.
        const after = (act) => evaluate(`new Promise((done) => { ${act}; setTimeout(() => done(${LINE}), 60); })`);
        const click = (id) => after(`document.getElementById('${id}').click()`);
        const drawn = { top: 0, thin: true, wide: true, moves: motion !== 'reduce' };
        assert.equal(await line(), null, 'a page that has loaded shows no line');
        for (const id of ['in-place', 'tab', 'jump']) assert.equal(await click(id), null, `${id} shows no line`);
        assert.deepEqual(await click('next'), drawn, 'the line shows while the next page is awaited');
        await until(() => held.length, 'the next page is asked for');
        held.shift()();
        await arrived(`location.pathname === '/slow' && document.readyState === 'complete'`, 'the next page comes');
        assert.equal(await line(), null, 'the next page has no line');
        await evaluate(`history.back()`);
        await arrived(`location.pathname === '/page' && document.readyState === 'complete'`, 'Back returns');
        assert.equal(await line(), null, 'Back returns to a page without the line');
        assert.deepEqual(await after(`const s = document.getElementById('project-switcher'); s.value = [...s.options].find((o) => o.text === 'lab').value; s.dispatchEvent(new Event('change'))`), drawn, 'choosing another project shows the line');
        await until(() => held.length, 'the project is asked for');
        held.shift()();
        await arrived(`location.pathname.startsWith('/p/lab/') && document.readyState === 'complete'`, 'the project comes');
      });
    }
    // An address that answers no page leaves this one on the screen: its line goes by its own timer, here made short.
    const preload = 'const later = window.setTimeout; window.setTimeout = (fn, ms, ...rest) => later(fn, ms >= 10000 ? 400 : ms, ...rest);';
    await withPage(browser, `${base}/page`, { width: 1440, features: features(), preload }, async ({ evaluate }) => {
      assert.ok(await evaluate(`new Promise((done) => { document.getElementById('none').click(); setTimeout(() => done(${LINE}), 60); })`), 'the line shows');
      await until(async () => await evaluate(LINE) === null, 'the line goes from a page that stays');
      assert.equal(await evaluate('location.pathname'), '/page');
    });
  });
});
