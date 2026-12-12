// DH-1661: a headless Chrome or Chromium for test/ui-drawn.test.mjs. Not a test file; `npm test` runs only files named
// *.test.mjs. The lookup, the DevTools-protocol driver and the rules are hb ui inspect's (src/ui-inspect.mjs, DH-1943,
// DH-1977); this helper reads HB_TEST_UI_BROWSER and HB_TEST_REAL_HOME, keeps the browser profile in the test temp folder,
// and measure draws a page at one width and colour scheme and returns the defects hb ui inspect's rules and its own three
// rules find.
import * as shared from '../src/ui-inspect.mjs';
import { TEST_TMP } from './temp-root.mjs';

// The browser to draw with: HB_TEST_UI_BROWSER, a known name on PATH, else the newest Playwright headless shell under the
// account's home. Returns { binary } or { binary: null, reason }; a HB_TEST_UI_BROWSER that names no file throws.
export const findBrowser = (env = process.env) => shared.findBrowser({ env, variable: 'HB_TEST_UI_BROWSER', home: env.HB_TEST_REAL_HOME || env.HOME || '' });

// Starts the browser with a fresh profile in the test temp folder and returns { pid, profile, send, on, measure, close }.
export async function openBrowser(binary, { commandMs = 30000 } = {}) {
  const browser = await shared.openBrowser(binary, { profileIn: TEST_TMP, prefix: 'ui-drawn-profile-', commandMs });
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
const features = (scheme, motion = 'reduce') => [{ name: 'prefers-color-scheme', value: scheme }, { name: 'prefers-reduced-motion', value: motion }];

// Draws url as measure does, with `motion` the prefers-reduced-motion value, and returns what `fn(arg)` gives inside the
// drawn page (its value must be JSON; a promise is awaited).
export function inPage(browser, url, { width, scheme, motion = 'reduce' }, fn, arg = null) {
  return shared.withPage(browser, url, { width, features: features(scheme, motion) }, ({ evaluate }) => evaluate(`(${fn})(${JSON.stringify(arg)})`));
}

// This file's three rules beside hb ui inspect's, run inside the drawn page: small text, an element off-screen and a
// cramped title. Each defect is { rule, selector, detail }, one per rule and selector.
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
  return [...found.values()];
}
