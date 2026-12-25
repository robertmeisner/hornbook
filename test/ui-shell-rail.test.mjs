// DH-2370: on a desktop window hb ui's left menu folds to a strip of its logo mark and link icons with the button by the
// logo, and opens again; the choice stays in the browser and is applied before the body is parsed; the phone layout and
// its Menu button stay as they were. The page is rendered in-process and drawn from a file in a headless Chromium;
// no server, network or Archon. Without a browser the drawn cases are skipped with the lookup's reason.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import test, { after, before, describe } from 'node:test';
import { findBrowser, openBrowser } from './ui-drawn-browser.mjs';
import { withPage } from '../src/ui-inspect.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { shell } from '../src/ui-shell.mjs';
import { REGISTERED } from '../src/ui-views.mjs';

const project = { key: 'shop', name: 'shop', menu: [{ title: 'Wiki', url: 'https://example.invalid/wiki' }], needsYou: [] };
const render = () => shell([project], project, 'tasks', '<h1>Tasks</h1>', { views: REGISTERED, pagePort: 4000, running: 2, stop: { token: 'tok', command: 'hb ui' } });
const styleOf = (html) => html.slice(html.indexOf('<style>') + 7, html.indexOf('</style>'));
// The names every link of the menu should keep: the views in the nav and the footer links.
const LINKS = ['Overview', 'Live', 'Tasks', 'Workflows', 'Help', 'Manual', 'Archon console', 'Backlog.md'];

test('the fold button sits by the logo, named Fold the menu, and the head applies a stored fold before the body', () => {
  const html = render();
  const row = /<div class="brand-row">(<span class="brand">[\s\S]*?<\/span>)(<button [^>]*>[\s\S]*?<\/button>)<\/div>/.exec(html);
  assert.ok(row, 'the brand row holds the logo and then the fold button');
  for (const attr of ['class="fold-button"', 'type="button"', 'aria-expanded="true"', 'aria-label="Fold the menu"', 'title="Fold the menu"']) assert.ok(row[2].includes(attr), `the button has ${attr}: ${row[2]}`);
  const head = html.slice(0, html.indexOf('<body'));
  const script = /<script id="theme-switch">([\s\S]*?)<\/script>/.exec(head)?.[1] ?? '';
  assert.match(script, /localStorage\.getItem\(K\)==='folded'\)r\.setAttribute\('data-menu','folded'\)/, 'the head script marks the root from the stored choice');
  assert.match(script, /K='hb-menu'/, 'the choice is kept under one key');
  assert.ok(head.indexOf('id="theme-switch"') < head.indexOf('<style>'), 'it runs in the theme switch\'s script, before the style');
});

test('the folded rules apply only wider than the phone breakpoint, and the fold button shows only there', () => {
  const css = styleOf(render());
  const at = css.indexOf('@media (min-width:761px){.fold-button{display:inline-flex}');
  assert.ok(at >= 0, 'a desktop block shows the fold button');
  const block = css.slice(at, css.indexOf('}}', at) + 2);
  assert.match(css, /\n\.fold-button\{display:none;/, 'the fold button is hidden by default, so a phone never shows it');
  assert.ok(css.split(':root[data-menu=folded]').length - 1 === block.split(':root[data-menu=folded]').length - 1, 'every folded rule is in the desktop block');
  assert.match(block, /:root\[data-menu=folded\] \.app\{grid-template-columns:64px minmax\(0,1fr\)\}/, 'the grid gives the freed width to the content');
  for (const part of ['.project-switcher', '.side-body .host-load', '.sidebar .menu', '.theme-switch', '.foot-row']) assert.ok(new RegExp(`:is\\([^)]*${part.replace(/\./g, '\\.')}[^)]*\\)\\{display:none\\}`).test(block), `folded hides ${part}`);
});

// Runs in the drawn page: the sidebar's width, the main area's left edge, the fold button's state and, per menu link,
// its title, whether its icon shows and the widest box of the words it shows outside its count mark.
function layout() {
  const frame = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  return frame().then(() => {
    const words = (a) => {
      const out = [], walk = document.createTreeWalker(a, NodeFilter.SHOW_TEXT);
      for (let n = walk.nextNode(); n; n = walk.nextNode()) {
        if (!n.textContent.trim() || n.parentElement.closest('.nav-cue,.sr-only')) continue;
        const range = document.createRange();
        range.selectNodeContents(n);
        for (const r of range.getClientRects()) out.push(Math.max(r.width, r.height));
      }
      return Math.max(0, ...out);
    };
    const button = document.getElementById('fold-button');
    const links = [...document.querySelectorAll('.sidebar .section-link, .sidebar .foot-link, .sidebar .console-link')].map((a) => {
      const icon = a.querySelector('svg').getBoundingClientRect();
      return { href: a.getAttribute('href'), title: a.title, icon: icon.width >= 12 && icon.height >= 12 && a.querySelector('svg').checkVisibility(), words: Math.round(words(a)) };
    });
    const hidden = ['.project-switcher', '.theme-switch', '.foot-row', '.sidebar .menu'].filter((s) => !document.querySelector(s).checkVisibility());
    return {
      folded: document.documentElement.getAttribute('data-menu'), stored: localStorage.getItem('hb-menu'),
      sidebar: Math.round(document.querySelector('.sidebar').getBoundingClientRect().width), main: Math.round(document.querySelector('.main').getBoundingClientRect().left),
      button: { label: button.getAttribute('aria-label'), title: button.title, expanded: button.getAttribute('aria-expanded'), shown: button.checkVisibility() },
      links, hidden, cue: document.querySelector('.nav-cue')?.checkVisibility() ?? false,
    };
  });
}
const click = (sel) => `(() => { document.querySelector(${JSON.stringify(sel)}).click(); return (${layout})(); })()`;
// The names the accessibility tree gives the menu's links, so a hidden word still names its link.
async function linkNames(browser, sessionId) {
  const { nodes } = await browser.send('Accessibility.getFullAXTree', {}, sessionId);
  return nodes.filter((n) => n.role?.value === 'link' && !n.ignored).map((n) => n.name?.value ?? '');
}
const features = [{ name: 'prefers-color-scheme', value: 'light' }, { name: 'prefers-reduced-motion', value: 'reduce' }];
const motion = [{ name: 'prefers-color-scheme', value: 'light' }, { name: 'prefers-reduced-motion', value: 'no-preference' }];
const clear = `try{localStorage.removeItem('hb-menu')}catch(e){}`;
// DH-2379: runs in the drawn page: the finite animations on the grid and in the menu (a live dot's endless pulse and
// the backdrop's drift are not the fold's).
function menuAnimations() {
  const app = document.querySelector('.app');
  return document.getAnimations().filter((a) => { const t = a.effect?.target; return t && (t === app || t.closest?.('.sidebar')) && Number.isFinite(a.effect.getComputedTiming().endTime); });
}
// Clicks the fold button, holds every animation the click started at its middle and measures, then ends them; the
// sidebar's width and the button's box before, halfway and after, and whether the root is still marked as moving.
const glide = `(() => {
  const box = () => { const s = document.querySelector('.sidebar').getBoundingClientRect(), b = document.getElementById('fold-button').getBoundingClientRect(); return { sidebar: s.width, left: b.left, top: b.top }; };
  const start = box();
  document.getElementById('fold-button').click();
  const mine = (${menuAnimations})();
  for (const a of mine) { a.pause(); a.currentTime = a.effect.getComputedTiming().endTime / 2; }
  const mid = box(), moving = document.documentElement.hasAttribute('data-menu-moving');
  for (const a of mine) a.finish();
  return Promise.all(mine.map((a) => a.finished)).then(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))))
    .then(() => ({ start, mid, end: box(), count: mine.length, moving, after: document.documentElement.hasAttribute('data-menu-moving') }));
})()`;
const between = (v, a, b, what) => assert.ok(v > Math.min(a, b) && v < Math.max(a, b), `${what} ${v} lies strictly between ${a} and ${b}`);

let lookup;
try { lookup = findBrowser(); } catch (e) { lookup = { error: e }; }
let browser = null;

describe('the folding menu, drawn', { skip: lookup.reason ?? false }, () => {
  let url;
  before(async () => {
    if (lookup.binary) browser = await openBrowser(lookup.binary);
    const page = path.join(TEST_TMP, 'tasks.html');
    fs.writeFileSync(page, render());
    url = pathToFileURL(page).href;
  });
  after(async () => { await browser?.close(); });

  test('at 1440 px the button folds the menu to its icons, the page takes the width, and a second click opens it again', async () => {
    if (lookup.error) throw lookup.error;
    const seen = await withPage(browser, url, { width: 1440, features, preload: `try{localStorage.removeItem('hb-menu')}catch(e){}` }, async ({ sessionId, evaluate }) => {
      const open = await evaluate(`(${layout})()`);
      const folded = await evaluate(click('#fold-button'));
      const names = await linkNames(browser, sessionId);
      const reopened = await evaluate(click('#fold-button'));
      return { open, folded, names, reopened };
    });
    const { open, folded, names, reopened } = seen;
    assert.equal(open.folded, null, 'the page opens with the menu open');
    assert.ok(open.sidebar >= 200, `the open menu is wide: ${open.sidebar}`);
    assert.deepEqual(open.button, { label: 'Fold the menu', title: 'Fold the menu', expanded: 'true', shown: true });
    assert.equal(folded.folded, 'folded');
    assert.equal(folded.stored, 'folded', 'the choice is stored');
    assert.ok(folded.sidebar <= 72, `the folded menu is at most 72 px wide: ${folded.sidebar}`);
    assert.ok(open.main - folded.main >= 150, `the main area moves left by at least 150 px: ${open.main} to ${folded.main}`);
    assert.deepEqual(folded.button, { label: 'Open the menu', title: 'Open the menu', expanded: 'false', shown: true });
    assert.deepEqual(folded.hidden, ['.project-switcher', '.theme-switch', '.foot-row', '.sidebar .menu'], 'the picker, theme switch, address row and Links menu are hidden');
    assert.ok(folded.cue, 'the Workflows count shows as a mark on its icon');
    assert.ok(folded.links.length >= 12, `the eight views and four footer links stay: ${folded.links.length}`);
    for (const l of folded.links) {
      assert.ok(l.icon, `${l.href} keeps its icon`);
      assert.equal(l.words, 0, `${l.href} shows no words`);
      assert.ok(l.title, `${l.href} has a title`);
    }
    for (const name of LINKS) {
      assert.ok(folded.links.some((l) => l.title.startsWith(name)), `a link is titled ${name}`);
      assert.ok(names.some((n) => n.startsWith(name)), `a link is named ${name} for a screen reader: ${names.join(', ')}`);
    }
    assert.deepEqual({ ...reopened, links: reopened.links.map(({ title, ...l }) => l) }, { ...open, links: open.links.map(({ title, ...l }) => l) }, 'the second click restores the first layout');
    assert.ok(reopened.links.every((l, i) => l.title === open.links[i].title), 'the open menu keeps its links\' first titles');
  });

  test('a stored fold applies before the body is parsed, and at 390 px the Menu button still opens the whole menu', async () => {
    if (lookup.error) throw lookup.error;
    // The saved choice, and a record of the root's state at the moment the body element is inserted.
    const preload = `try{localStorage.setItem('hb-menu','folded')}catch(e){}
new MutationObserver((list, o) => { for (const m of list) for (const n of m.addedNodes) if (n.localName === 'body') { window.atBody = document.documentElement.getAttribute('data-menu'); o.disconnect(); } }).observe(document, { childList: true, subtree: true });`;
    const wide = await withPage(browser, url, { width: 1440, features, preload }, ({ evaluate }) => evaluate(`(${layout})().then((l) => ({ ...l, atBody: window.atBody }))`));
    assert.equal(wide.atBody, 'folded', 'the root carries the folded state before the body is parsed');
    assert.ok(wide.sidebar <= 72, `the page opens folded: ${wide.sidebar}`);
    assert.deepEqual(wide.button, { label: 'Open the menu', title: 'Open the menu', expanded: 'false', shown: true });
    const phone = await withPage(browser, url, { width: 390, features, preload }, async ({ evaluate }) => {
      const closed = await evaluate(`(${layout})()`);
      const opened = await evaluate(click('.menu-button'));
      const menu = await evaluate(`({ open: document.querySelector('.sidebar').classList.contains('open'), body: document.getElementById('side-body').checkVisibility(), switcher: document.querySelector('.project-switcher').checkVisibility(), label: document.querySelector('.menu-label').textContent })`);
      return { closed, opened, menu };
    });
    assert.equal(phone.closed.button.shown, false, 'the fold button is hidden on a phone');
    assert.equal(phone.opened.button.shown, false, 'and stays hidden with the menu open');
    assert.deepEqual(phone.menu, { open: true, body: true, switcher: true, label: 'Close' }, 'the Menu button opens the menu with its project picker');
    assert.ok(phone.opened.links.every((l) => l.words > 0), 'every link shows its words in the phone menu');
  });

  test('at 1440 px a long project name wraps beside the fold button, which stays inside the open menu', async () => {
    if (lookup.error) throw lookup.error;
    const named = { ...project, brand: { name: 'research-notes-of-a-long-project' } };
    const page = path.join(TEST_TMP, 'named.html');
    fs.writeFileSync(page, shell([named], named, 'tasks', '<h1>Tasks</h1>', { views: REGISTERED }));
    const fit = await withPage(browser, pathToFileURL(page).href, { width: 1440, features, preload: `try{localStorage.removeItem('hb-menu')}catch(e){}` }, ({ evaluate }) => evaluate(`(() => {
      const side = document.querySelector('.sidebar'), s = side.getBoundingClientRect(), b = document.getElementById('fold-button').getBoundingClientRect();
      return { inside: b.left >= s.left && b.right <= s.right, scrolls: side.scrollWidth > side.clientWidth };
    })()`));
    assert.deepEqual(fit, { inside: true, scrolls: false }, 'the fold button is inside the menu and the menu does not scroll sideways');
  });

  test('at 1440 px a click narrows the menu over its animation while the button glides under the logo, and opening reverses both', async () => {
    if (lookup.error) throw lookup.error;
    const seen = await withPage(browser, url, { width: 1440, features: motion, preload: clear }, async ({ evaluate }) => {
      const open = await evaluate(`(${layout})()`);
      const fold = await evaluate(glide);
      const folded = await evaluate(`(${layout})()`);
      const unfold = await evaluate(glide);
      const reopened = await evaluate(`(${layout})()`);
      return { open, fold, folded, unfold, reopened };
    });
    const instant = await withPage(browser, url, { width: 1440, features, preload: clear }, ({ evaluate }) => evaluate(click('#fold-button')));
    const { open, fold, folded, unfold, reopened } = seen;
    for (const [name, run] of [['folding', fold], ['opening', unfold]]) {
      assert.ok(run.count >= 3, `${name} runs the grid's, the button's and the names' animations: ${run.count}`);
      assert.ok(run.moving && !run.after, `the root is marked as moving only while ${name}`);
      between(run.mid.sidebar, run.start.sidebar, run.end.sidebar, `halfway through ${name}, the sidebar's width`);
      between(run.mid.left, run.start.left, run.end.left, `halfway through ${name}, the button's left`);
      between(run.mid.top, run.start.top, run.end.top, `halfway through ${name}, the button's top`);
    }
    assert.ok(fold.end.top > fold.start.top && fold.end.left < fold.start.left, 'folding moves the button from beside the logo to under it');
    assert.deepEqual(folded, instant, 'once folding ends, the layout equals the one an instant fold gives');
    assert.deepEqual(reopened, open, 'once opening ends, the layout equals the first one');
  });

  test('a page that opens folded runs no animation on the menu, and with reduced motion a click folds it at once', async () => {
    if (lookup.error) throw lookup.error;
    const preload = `try{localStorage.setItem('hb-menu','folded')}catch(e){}
document.addEventListener('DOMContentLoaded', () => { window.first = { width: document.querySelector('.sidebar').getBoundingClientRect().width, running: (${menuAnimations})().length }; });`;
    const stored = await withPage(browser, url, { width: 1440, features: motion, preload }, ({ evaluate }) => evaluate(`({ first: window.first, running: (${menuAnimations})().length })`));
    assert.ok(stored.first.width <= 72, `the menu is folded at first layout: ${stored.first.width}`);
    assert.deepEqual([stored.first.running, stored.running], [0, 0], 'no animation runs on the menu or the grid');
    const reduced = await withPage(browser, url, { width: 1440, features, preload: clear }, ({ evaluate }) => evaluate(`(() => {
      document.getElementById('fold-button').click();
      return { width: document.querySelector('.sidebar').getBoundingClientRect().width, running: (${menuAnimations})().length, moving: document.documentElement.hasAttribute('data-menu-moving') };
    })()`));
    assert.ok(reduced.width <= 72, `the sidebar has its folded width right after the click: ${reduced.width}`);
    assert.deepEqual([reduced.running, reduced.moving], [0, false], 'no animation runs and the root is not marked as moving');
  });
});

// DH-2877: under All projects the views belong to one project, so the menu names it; a project's own menu needs no line.
test('under All projects the menu names the project its entries open, above the first of them and in every folded name', () => {
  const lab = { key: 'lab', name: 'lab & co', menu: [], needsYou: [] };
  const menu = (all, extra = {}) => /<nav class="sections"[^>]*>([\s\S]*?)<\/nav>/.exec(shell([lab, project], lab, 'overview', '', { views: REGISTERED, pagePort: 4000, running: 0, all, ...extra }))[1];
  const says = 'The views below open lab &amp; co';
  const order = (html) => [...html.matchAll(/<p[^>]*>([^<]*)<\/p>|<a [^>]*href="([^"]*)"/g)].map((m) => m[1] ?? m[2]);
  const views = ['workflows', 'tasks', 'docs', 'decisions', 'metrics', 'setup', 'improvements'].map((v) => `/p/lab/${v}`);
  assert.deepEqual(order(menu(true)), ['/overview', '/live', says, ...views]);
  assert.deepEqual(order(menu(true, { reported: true })), ['/overview', '/live', '/combined-runs', says, ...views.slice(1)], 'Workflows of all systems is no page of that project');
  assert.deepEqual(order(menu(false)), ['/p/lab/overview', '/p/lab/live', ...views]);
  // The folded menu hides the line; each entry's title carries the project instead.
  const all = shell([lab, project], lab, 'overview', '', { views: REGISTERED, pagePort: 4000, running: 0, all: true });
  for (const link of all.matchAll(/<a class="(?:section|foot)-link[^"]*"[^>]*href="\/p\/lab\/[^>]*>/g)) assert.match(link[0], / title="Opens lab &amp; co"/, link[0]);
  assert.match(all, /<a class="section-link on" href="\/overview">/);
  assert.match(all, /<a class="console-link" title="Opens lab &amp; co\. Starts it if needed, opens a new tab"/);
});
