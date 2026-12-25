// DH-1661: a headless Chrome or Chromium for test/ui-drawn.test.mjs and (DH-2219) test/ui-drawn-runs.test.mjs. Not a
// test file; `npm test` runs only files named *.test.mjs. The lookup, the DevTools-protocol driver and the rules are hb ui
// inspect's (src/ui-inspect.mjs, DH-1943, DH-1977); this helper reads HB_TEST_UI_BROWSER and HB_TEST_REAL_HOME, keeps the
// browser profile in the test temp folder, measure draws a page at one width and colour scheme and returns the defects hb
// ui inspect's rules and its own four rules find, and drawn does so at every width and scheme.
import fs from 'node:fs';
import path from 'node:path';
import * as shared from '../src/ui-inspect.mjs';
import { TEST_TMP } from './temp-root.mjs';

// Chrome adds its own directory and SingletonSocket to TMPDIR on Linux.
export const BROWSER_TMP = fs.mkdtempSync(path.join(process.env.HB_TEST_TMP, 'b'));
process.on('exit', () => fs.rmSync(BROWSER_TMP, { recursive: true, force: true, maxRetries: 10 }));

// The browser to draw with: HB_TEST_UI_BROWSER, a known name on PATH, else the newest Playwright headless shell under the
// account's home. Returns { binary } or { binary: null, reason }; a HB_TEST_UI_BROWSER that names no file throws.
export const findBrowser = (env = process.env) => shared.findBrowser({ env, variable: 'HB_TEST_UI_BROWSER', home: env.HB_TEST_REAL_HOME || env.HOME || '' });

// The browser people use, for what the headless shell lacks, such as links that open a page before anyone asks for it (DH-2899): the one findBrowser
// finds if it is no headless shell, else the newest Chromium of the Playwright cache. Returns { binary }, which is null when there is only the shell.
export function findFullBrowser(env = process.env) {
  const { binary } = findBrowser(env);
  if (binary && !/headless.shell/.test(path.basename(binary))) return { binary };
  const cache = path.join(env.HB_TEST_REAL_HOME || env.HOME || '', '.cache', 'ms-playwright'), inside = { win32: ['chrome.exe'],
    darwin: ['Chromium.app/Contents/MacOS/Chromium', 'Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing'] }[process.platform] ?? ['chrome'];
  const builds = (fs.existsSync(cache) ? fs.readdirSync(cache) : []).filter((name) => /^chromium-\d+$/.test(name)).sort((a, b) => b.slice(9) - a.slice(9));
  for (const build of builds) for (const folder of fs.readdirSync(path.join(cache, build))) for (const name of inside) {
    const file = path.join(cache, build, folder, name); if (folder.startsWith('chrome-') && fs.existsSync(file)) return { binary: file };
  }
  return { binary: null };
}

// Starts the browser with a fresh profile in the test temp folder and returns { pid, profile, send, on, measure, close }.
// `software3d` lets its pages draw 3D without a graphics card (DH-2892); `isolateSites` gives a frame from elsewhere a process of its own (DH-2899).
export async function openBrowser(binary, { commandMs = 30000, software3d = false, isolateSites = false } = {}) {
  // The driver spawns synchronously. Restore the test environment before yielding.
  const tmp = fs.mkdtempSync(path.join(BROWSER_TMP, 'd-'));
  const cleanup = () => fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10 });
  const previous = process.env.TMPDIR;
  let opening;
  try {
    process.env.TMPDIR = tmp;
    opening = shared.openBrowser(binary, { profileIn: TEST_TMP, prefix: 'ui-drawn-profile-', commandMs, software3d, isolateSites });
  } finally {
    process.env.TMPDIR = previous;
  }
  const browser = await opening.catch(error => {
    cleanup();
    throw error;
  });
  const close = browser.close;
  browser.close = () => close().finally(cleanup);
  browser.measure = (url, options) => measure(browser, url, options);
  return browser;
}

// Draws url in a new tab at `width` (390 as a phone, else a desktop window) in the `scheme` colour scheme with reduced
// motion, waits for its load and fonts, and returns the defects hb ui inspect's rules and this file's rules find in the
// drawn page, each { rule, selector, detail }.
export const measure = (browser, url, { width, scheme }) => shared.withPage(browser, url, { width, features: features(scheme) }, async ({ evaluate }) => [
  ...(await evaluate(`(${shared.rules})()`)).findings.map(({ rule, element, detail }) => ({ rule, selector: element, detail })),
  ...await evaluate(`(${defects})()`),
]);

// Draws url at every width in every colour scheme and returns each defect as { view, rule, selector, detail, line }, the
// line `<view> <width> <scheme> <rule>: <selector> <detail>`.
export async function drawn(browser, view, url, { widths = [1440, 390], schemes = ['light', 'dark'] } = {}) {
  const lines = [];
  for (const width of widths) for (const scheme of schemes) {
    for (const d of await measure(browser, url, { width, scheme })) lines.push({ view, ...d, line: `${view} ${width} ${scheme} ${d.rule}: ${d.selector} ${d.detail}` });
  }
  return lines;
}
const features = (scheme, motion = 'reduce') => [{ name: 'prefers-color-scheme', value: scheme }, { name: 'prefers-reduced-motion', value: motion }];

// Draws url as measure does, with `motion` the prefers-reduced-motion value, and returns what `fn(arg)` gives inside the
// drawn page (its value must be JSON; a promise is awaited).
export function inPage(browser, url, { width, scheme, motion = 'reduce' }, fn, arg = null) {
  return shared.withPage(browser, url, { width, features: features(scheme, motion) }, ({ evaluate }) => evaluate(`(${fn})(${JSON.stringify(arg)})`));
}

// This file's four rules beside hb ui inspect's, run inside the drawn page: small text, an element off-screen, a
// cramped title and (DH-1985) a line cramped above a box. Each defect is { rule, selector, detail }, one per rule and
// selector.
// Only visible elements count: a box larger than 2 x 2 px, not hidden, transparent or inside a closed details element.
function defects() {
  const doc = document.documentElement;
  const width = doc.clientWidth;
  const found = new Map();
  const add = (rule, el, detail) => { const selector = name(el); if (!found.has(`${rule} ${selector}`)) found.set(`${rule} ${selector}`, { rule, selector, detail }); };
  function name(el) {
    const part = (e) => e.localName + (e.id ? `#${e.id}` : '') + [...e.classList].slice(0, 2).map((c) => `.${c}`).join('');
    if (el === doc) return 'html';
    const parts = [];
    for (let e = el; e && e !== doc && parts.length < 3; e = e.parentElement) parts.unshift(part(e));
    return parts.join(' > ');
  }
  const visible = (el) => {
    const box = el.getBoundingClientRect();
    if (box.width <= 2 || box.height <= 2) return false;
    if (!el.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return false;
    return !el.closest('details:not([open]) > :not(summary)');
  };
  const scrollsSideways = (el) => {
    for (let e = el.parentElement; e && e !== doc && e !== document.body; e = e.parentElement) {
      const x = getComputedStyle(e).overflowX;
      if ((x === 'auto' || x === 'scroll') && e.scrollWidth > e.clientWidth) return true;
    }
    return false;
  };
  const text = (el) => [...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join(' ').replace(/\s+/g, ' ').trim();
  for (const el of document.body.querySelectorAll('*')) {
    const words = text(el);
    if (!words || ['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE'].includes(el.tagName) || !visible(el)) continue;
    let size = parseFloat(getComputedStyle(el).fontSize);
    if (el instanceof SVGGraphicsElement) { const m = el.getScreenCTM(); if (m) size *= Math.sqrt(Math.abs(m.a * m.d - m.b * m.c)); }
    const quote = `"${words.slice(0, 40)}"`;
    if (size < 11.95) add('small-text', el, `${quote} is drawn at ${Math.round(size * 10) / 10} px`);
    const box = el.getBoundingClientRect();
    if ((box.right > width + 1 || box.left < -1) && !scrollsSideways(el)) add('off-screen', el, `${quote} spans ${Math.round(box.left)} to ${Math.round(box.right)} px in a ${width} px window`);
  }
  // title-gap: the first visible h1 and the first visible element after it in the page that lies under it, not beside it.
  const title = [...document.body.querySelectorAll('h1')].find(visible);
  if (title) {
    const t = title.getBoundingClientRect();
    const under = [...document.body.querySelectorAll('*')].find((el) => !title.contains(el) && (title.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING)
      && !['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE'].includes(el.tagName) && visible(el)
      && ((b) => b.left < t.right && b.right > t.left && b.bottom > t.top)(el.getBoundingClientRect()));
    const gap = under ? under.getBoundingClientRect().top - t.bottom : Infinity;
    if (gap < 7.95) add('title-gap', under, `"${title.textContent.replace(/\s+/g, ' ').trim().slice(0, 40)}" is ${Math.round(gap * 10) / 10} px above it`);
  }
  // text-gap (DH-1985): the title-gap rule for any line of text outside tables, code and drawings that stands 0 to 8 px
  // above the top border of a box under it. A line is an element with text of its own, no top border and no heading (a
  // heading leads what is under it); a box is a block, neither inside the line's element nor holding it, and neither a
  // pill in running text nor a form control nor an item of the same flex or grid row as the line, which a label sits
  // close to by design.
  // Both are measured where their scrolling boxes show them, so a card scrolled out of its column under a pane is not.
  const shown = (el) => {
    let { left, right, top, bottom } = el.getBoundingClientRect();
    for (let e = el.parentElement; e && e !== doc && e !== document.body; e = e.parentElement) {
      const s = getComputedStyle(e);
      if (s.overflowX === 'visible' && s.overflowY === 'visible') continue;
      const c = e.getBoundingClientRect();
      left = Math.max(left, c.left); right = Math.min(right, c.right); top = Math.max(top, c.top); bottom = Math.min(bottom, c.bottom);
    }
    return right - left > 2 && bottom - top > 2 ? { left, right, top, bottom } : null;
  };
  // DH-2345: as in hb ui inspect's overlap rule, a line and a box of which exactly one lies on a floating sheet (an
  // absolute or fixed box with an opaque or frosted background) are in different layers, so neither crowds the other.
  const sheetOf = (el) => {
    for (let e = el; e && e !== doc; e = e.parentElement) {
      const s = getComputedStyle(e);
      if ((s.position === 'absolute' || s.position === 'fixed') && (s.backdropFilter !== 'none' || /^rgb\(/.test(s.backgroundColor))) return e;
    }
    return null;
  };
  const apart = (a, b) => { const [x, y] = [sheetOf(a), sheetOf(b)]; return x !== y && !(x && y); };
  const lines = [];
  const boxes = [];
  for (const el of document.body.querySelectorAll('*')) {
    if (['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE'].includes(el.tagName) || !visible(el)) continue;
    const s = getComputedStyle(el);
    const bordered = parseFloat(s.borderTopWidth) >= 1 && !['none', 'hidden'].includes(s.borderTopStyle);
    const r = shown(el);
    if (!r) continue;
    if (bordered && !s.display.startsWith('inline') && !['INPUT', 'SELECT', 'TEXTAREA', 'BUTTON'].includes(el.tagName) && r.top === el.getBoundingClientRect().top) boxes.push([el, r]);
    if (!bordered && text(el) && !/^H[1-6]$/.test(el.tagName) && !el.closest('table, pre, code, svg')) lines.push([el, r]);
  }
  for (const [el, t] of lines) {
    const hit = boxes.find(([box, b]) => b.top - t.bottom < 7.95 && b.top - t.bottom > -1 && b.left < t.right && b.right > t.left && !el.contains(box) && !box.contains(el) && !apart(el, box)
      && !(box.parentElement === el.parentElement && /flex|grid/.test(getComputedStyle(el.parentElement).display)));
    if (hit) add('text-gap', el, `"${text(el).slice(0, 40)}" is ${Math.round((hit[1].top - t.bottom) * 10) / 10} px above ${name(hit[0])}`);
  }
  return [...found.values()];
}
