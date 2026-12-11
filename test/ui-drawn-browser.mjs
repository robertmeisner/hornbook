// DH-1661: a headless Chrome or Chromium for test/ui-drawn.test.mjs, driven over the Chrome DevTools protocol through a
// pipe with Node's own modules. Not a test file; `npm test` runs only files named *.test.mjs.
// findBrowser looks a browser up, openBrowser starts it once with a profile in the test temp folder, measure draws a page
// at one width and colour scheme and returns the defects the three rules find, and close ends the browser by its pid.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { TEST_TMP } from './temp-root.mjs';

const NAMES = ['chrome-headless-shell', 'chromium', 'chromium-browser', 'google-chrome', 'google-chrome-stable'];
const EXE = process.platform === 'win32' ? '.exe' : '';
const executable = (file) => { try { fs.accessSync(file, fs.constants.X_OK); return fs.statSync(file).isFile(); } catch { return false; } };

// The browser to draw with: HB_TEST_UI_BROWSER, a known name on PATH, else the newest Playwright headless shell under the
// account's home. Returns { binary } or { binary: null, reason }; a HB_TEST_UI_BROWSER that names no file throws.
export function findBrowser(env = process.env) {
  const named = env.HB_TEST_UI_BROWSER;
  if (named) {
    if (!executable(named)) throw new Error(`HB_TEST_UI_BROWSER names ${named}, which is not an executable file`);
    return { binary: named };
  }
  const dirs = (env.PATH ?? '').split(path.delimiter).filter(Boolean);
  for (const name of NAMES) for (const dir of dirs) if (executable(path.join(dir, name + EXE))) return { binary: path.join(dir, name + EXE) };
  const cache = path.join(env.HB_TEST_REAL_HOME || env.HOME || '', '.cache', 'ms-playwright');
  const shells = (fs.existsSync(cache) ? fs.readdirSync(cache) : [])
    .map((name) => [name, /^chromium_headless_shell-(\d+)$/.exec(name)?.[1]]).filter(([, n]) => n).sort((a, b) => b[1] - a[1]);
  for (const [name] of shells) {
    const dir = path.join(cache, name);
    for (const sub of fs.readdirSync(dir).filter((s) => s.startsWith('chrome-headless-shell-'))) {
      const binary = path.join(dir, sub, `chrome-headless-shell${EXE}`);
      if (executable(binary)) return { binary };
    }
  }
  return { binary: null, reason: `none found: no HB_TEST_UI_BROWSER, no ${NAMES.join(', ')} on PATH and no chromium_headless_shell-* under ${cache}` };
}

// Starts the browser with a fresh profile and returns { pid, send, on, measure, close }. Every command fails at its deadline
// or when the browser exits, so a hung browser fails the case instead of the file's time budget.
export async function openBrowser(binary, { commandMs = 30000 } = {}) {
  const profile = fs.mkdtempSync(path.join(TEST_TMP, 'ui-drawn-profile-'));
  const child = spawn(binary, [
    '--headless', '--remote-debugging-pipe', '--no-first-run', '--no-default-browser-check', `--user-data-dir=${profile}`,
    '--disable-gpu', '--disable-extensions', '--disable-background-networking', '--disable-component-update', '--disable-sync',
    '--disable-default-apps', '--mute-audio', '--hide-scrollbars', '--no-proxy-server', 'about:blank',
  ], { stdio: ['ignore', 'ignore', 'pipe', 'pipe', 'pipe'], windowsHide: true });
  let stderr = '';
  child.stderr.on('data', (d) => { stderr = (stderr + d).slice(-4000); });
  const pending = new Map();
  const listeners = new Set();
  let exited = null;
  const failAll = (e) => { for (const { reject } of pending.values()) reject(e); pending.clear(); };
  const exit = new Promise((resolve) => child.on('exit', (code, signal) => {
    exited = new Error(`the browser exited (${signal ?? code}) ${stderr.trim().split('\n').at(-1) ?? ''}`.trim());
    failAll(exited);
    resolve();
  }));
  child.on('error', (e) => { exited = e; failAll(e); });
  // A crash of the test process still ends the browser it started.
  const onExit = () => { if (!exited) try { process.kill(child.pid, 'SIGKILL'); } catch {} };
  process.on('exit', onExit);
  let buffer = Buffer.alloc(0);
  child.stdio[4].on('data', (chunk) => {
    buffer = Buffer.concat([buffer, chunk]);
    for (let end = buffer.indexOf(0); end >= 0; end = buffer.indexOf(0)) {
      const message = JSON.parse(buffer.subarray(0, end).toString('utf8'));
      buffer = buffer.subarray(end + 1);
      if (message.id !== undefined) {
        const waiting = pending.get(message.id);
        pending.delete(message.id);
        if (message.error) waiting?.reject(new Error(`${waiting.method}: ${message.error.message}`));
        else waiting?.resolve(message.result);
      } else for (const listen of listeners) listen(message);
    }
  });
  let next = 0;
  const send = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
    if (exited) return reject(exited);
    const id = ++next;
    const timer = setTimeout(() => { pending.delete(id); reject(new Error(`${method}: no answer within ${commandMs} ms`)); }, commandMs);
    const done = (fn) => (v) => { clearTimeout(timer); fn(v); };
    pending.set(id, { method, resolve: done(resolve), reject: done(reject) });
    child.stdio[3].write(JSON.stringify({ id, method, params, ...(sessionId && { sessionId }) }) + '\0');
  });
  const on = (listen) => { listeners.add(listen); return () => listeners.delete(listen); };
  const close = async () => {
    process.off('exit', onExit);
    if (!exited) {
      try { process.kill(child.pid, 'SIGTERM'); } catch {}
      const late = setTimeout(() => { try { process.kill(child.pid, 'SIGKILL'); } catch {} }, 5000);
      await exit;
      clearTimeout(late);
    }
    fs.rmSync(profile, { recursive: true, force: true, maxRetries: 10 });
  };
  try { await send('Browser.getVersion'); } catch (e) { await close(); throw e; }
  const browser = { pid: child.pid, profile, send, on, close, commandMs };
  browser.measure = (url, options) => measure(browser, url, options);
  return browser;
}

// Draws url in a new tab at `width` (390 as a phone, else a desktop window) in the `scheme` colour scheme with reduced
// motion, waits for its load and fonts, and returns the defects the three rules find in the drawn page.
export const measure = (browser, url, { width, scheme }) => inPage(browser, url, { width, scheme }, defects);

// Draws url as measure does, with `motion` the prefers-reduced-motion value, and returns what `fn(arg)` gives inside the
// drawn page (its value must be JSON; a promise is awaited).
export async function inPage({ send, on, commandMs }, url, { width, scheme, motion = 'reduce' }, fn, arg = null) {
  const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
  try {
    const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
    const phone = width <= 480;
    await send('Emulation.setDeviceMetricsOverride', { width, height: phone ? 844 : 900, deviceScaleFactor: phone ? 3 : 1, mobile: phone }, sessionId);
    await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: scheme }, { name: 'prefers-reduced-motion', value: motion }] }, sessionId);
    await send('Page.enable', {}, sessionId);
    let off, timer;
    const loaded = new Promise((resolve, reject) => {
      off = on((m) => { if (m.sessionId === sessionId && m.method === 'Page.loadEventFired') resolve(); });
      timer = setTimeout(() => reject(new Error(`${url}: not loaded within ${commandMs} ms`)), commandMs);
    });
    loaded.catch(() => {});
    try {
      const { errorText } = await send('Page.navigate', { url }, sessionId);
      if (errorText) throw new Error(`${url}: ${errorText}`);
      await loaded;
    } finally { off(); clearTimeout(timer); }
    const expression = `document.fonts.ready.then(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))).then(() => (${fn})(${JSON.stringify(arg)}))`;
    const { result, exceptionDetails } = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, sessionId);
    if (exceptionDetails) throw new Error(`measuring ${url}: ${exceptionDetails.exception?.description ?? exceptionDetails.text}`);
    return result.value;
  } finally {
    await send('Target.closeTarget', { targetId }).catch(() => {});
  }
}

// The three rules, run inside the drawn page; each defect is { rule, selector, detail }, one per rule and selector.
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
  if (doc.scrollWidth > width + 1) add('sideways-scroll', doc, `the page is ${doc.scrollWidth} px wide in a ${width} px window`);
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
  return [...found.values()];
}
