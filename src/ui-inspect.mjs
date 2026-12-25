// DH-1943: `hb ui inspect <address>` and the headless browser it drives. A view of a running hb ui is drawn at 1440 x 900
// and as a 390 x 844 phone, each in Light, Dark and Green; each shot saves a screenshot of the window and lists what five
// rules find in the drawn page. The browser is driven over the Chrome DevTools protocol through a pipe with Node's own
// modules (moved from the DH-1661 test helper, test/ui-drawn-browser.mjs, which imports it), so no npm dependency is needed.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const NAMES = ['chrome-headless-shell', 'chromium', 'chromium-browser', 'google-chrome', 'google-chrome-stable'];
const EXE = process.platform === 'win32' ? '.exe' : '';
const executable = (file) => { try { fs.accessSync(file, fs.constants.X_OK); return fs.statSync(file).isFile(); } catch { return false; } };

// The browser to draw with: the `variable` setting, a known name on PATH, else the newest Playwright headless shell under
// `home`. Returns { binary } or { binary: null, reason }; a `variable` that names no executable file throws.
export function findBrowser({ env = process.env, variable = 'HB_UI_BROWSER', home = env.HOME || '' } = {}) {
  const named = env[variable];
  if (named) {
    if (!executable(named)) throw new Error(`${variable} names ${named}, which is not an executable file`);
    return { binary: named };
  }
  const dirs = (env.PATH ?? '').split(path.delimiter).filter(Boolean);
  for (const name of NAMES) for (const dir of dirs) if (executable(path.join(dir, name + EXE))) return { binary: path.join(dir, name + EXE) };
  const cache = path.join(home, '.cache', 'ms-playwright');
  const shells = (fs.existsSync(cache) ? fs.readdirSync(cache) : [])
    .map((name) => [name, /^chromium_headless_shell-(\d+)$/.exec(name)?.[1]]).filter(([, n]) => n).sort((a, b) => b[1] - a[1]);
  for (const [name] of shells) {
    const dir = path.join(cache, name);
    for (const sub of fs.readdirSync(dir).filter((s) => s.startsWith('chrome-headless-shell-'))) {
      const binary = path.join(dir, sub, `chrome-headless-shell${EXE}`);
      if (executable(binary)) return { binary };
    }
  }
  return { binary: null, reason: `none found: no ${variable}, no ${NAMES.join(', ')} on PATH and no chromium_headless_shell-* under ${cache}` };
}

// Starts the browser with a fresh profile folder made under `profileIn` and returns { pid, profile, send, on, close,
// commandMs }. Every command fails at its deadline or when the browser exits, so a hung browser fails instead of hanging.
// close waits `helperMs` for the browser's helpers after the browser itself has ended. `software3d` lets pages draw 3D
// (WebGL) on the processor, for a test that asks for it; without it a page gets no 3D at all.
export async function openBrowser(binary, { profileIn = os.tmpdir(), prefix = 'hb-ui-inspect-profile-', commandMs = 30000, helperMs = 5000, software3d = false,
  isolateSites = false } = {}) {
  const profile = fs.mkdtempSync(path.join(profileIn, prefix));
  // --disable-gpu alone still starts Chrome's software 3D renderer, which loads the system's graphics drivers before the
  // first frame; --disable-software-rasterizer leaves it out (DH-2753). The software 3D a test asks for is SwiftShader,
  // which comes with the browser and needs no graphics card (DH-2892).
  const drawing = software3d ? ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] : ['--disable-gpu', '--disable-software-rasterizer'];
  // With isolateSites a frame without an origin runs in a process of its own, so one that hangs does not stop the page (DH-2899).
  const processes = isolateSites ? ['--site-per-process'] : [];
  const child = spawn(binary, [
    '--headless', '--remote-debugging-pipe', '--no-first-run', '--no-default-browser-check', `--user-data-dir=${profile}`,
    ...drawing, ...processes, '--disable-extensions', '--disable-background-networking', '--disable-component-update', '--disable-sync',
    '--disable-default-apps', '--mute-audio', '--hide-scrollbars', '--no-proxy-server', 'about:blank',
  ], { stdio: ['ignore', 'ignore', 'pipe', 'pipe', 'pipe'], windowsHide: true });
  let stderr = '';
  child.stderr.on('data', (d) => { stderr = (stderr + d).slice(-4000); });
  const pending = new Map();
  const listeners = new Set();
  let exited = null;
  const failAll = (e) => { for (const { reject } of pending.values()) reject(e); pending.clear(); };
  const closed = new Promise(resolve => child.once('close', resolve));
  // A browser that could not start has no process id and sends no exit event, only its error.
  const ended = new Promise(resolve => child.once(child.pid === undefined ? 'error' : 'exit', resolve));
  child.on('exit', (code, signal) => {
    exited = new Error(`the browser exited (${signal ?? code}) ${stderr.trim().split('\n').at(-1) ?? ''}`.trim());
    failAll(exited);
  });
  child.on('error', (e) => { exited = e; failAll(e); });
  // A crash of this process still ends the browser it started.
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
  child.stdio[3].on('error', () => {});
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
    if (!exited) send('Browser.close').catch(() => { if (!exited) child.kill(); });
    const kill = setTimeout(() => child.kill('SIGKILL'), 5000);
    let deadline, helpers;
    try {
      await Promise.race([ended, new Promise((_, reject) => {
        deadline = setTimeout(() => {
          const error = new Error('browser shutdown timed out');
          failAll(error);
          reject(error);
        }, 60000);
      })]);
      // Chrome helpers can still hold the pipes, and write into the profile, after the main process exits.
      await Promise.race([closed, new Promise(resolve => { helpers = setTimeout(resolve, helperMs); })]);
    } finally {
      clearTimeout(kill);
      clearTimeout(deadline);
      clearTimeout(helpers);
      for (const pipe of child.stdio) pipe?.destroy();
      child.unref();
      process.off('exit', onExit);
      // rm retries busy entries, but cannot detect a late write after success.
      for (let attempt = 0; attempt < 3; attempt++) {
        fs.rmSync(profile, { recursive: true, force: true, maxRetries: 10 });
        await delay(100);
        if (!fs.lstatSync(profile, { throwIfNoEntry: false })) break;
        if (attempt === 2) throw new Error('browser profile reappeared after cleanup');
      }
    }
  };
  try { await send('Browser.getVersion'); } catch (e) { await close(); throw e; }
  return { pid: child.pid, profile, send, on, close, commandMs };
}

const FRAMES = 'new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))';

// Opens url in a new tab at `width` (480 or less as a phone at scale 3, else a desktop window) with the emulated media
// `features`, runs `preload` before the page's own scripts, waits for its load, fonts and two frames, gives the tab's
// { sessionId, evaluate } to `use` and closes the tab after it.
export async function withPage({ send, on, commandMs }, url, { width, features = [], preload }, use) {
  const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
  try {
    const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
    const phone = width <= 480;
    await send('Emulation.setDeviceMetricsOverride', { width, height: phone ? 844 : 900, deviceScaleFactor: phone ? 3 : 1, mobile: phone }, sessionId);
    if (phone) await send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 }, sessionId);
    await send('Emulation.setEmulatedMedia', { features }, sessionId);
    await send('Page.enable', {}, sessionId);
    if (preload) await send('Page.addScriptToEvaluateOnNewDocument', { source: preload }, sessionId);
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
    const evaluate = async (expression) => {
      const { result, exceptionDetails } = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, sessionId);
      if (exceptionDetails) throw new Error(`${url}: ${exceptionDetails.exception?.description ?? exceptionDetails.text}`);
      return result.value;
    };
    await evaluate(`document.fonts.ready.then(() => ${FRAMES})`);
    return await use({ sessionId, evaluate });
  } finally {
    await send('Target.closeTarget', { targetId }).catch(() => {});
  }
}

export const SHOTS = [1440, 390].flatMap((width) => ['light', 'dark', 'green'].map((theme) => ({ shot: `${width}-${theme}`, width, theme })));

const READING = 'hb ui is still reading the project';
const MOVED = 'the page moved on while it was being drawn';

// The browser for one drawing of one tab: every command to the tab fails with MOVED once its page, after it loaded, is
// replaced by another. The page's own event tells, because the browser answers a command cut off by a move in many ways,
// or not at all. `off` ends the watch.
function watchPage(browser) {
  let session, move;
  let loaded = false;
  const moved = new Promise((_, reject) => { move = () => reject(new Error(MOVED)); });
  moved.catch(() => {});
  const off = browser.on((m) => {
    if (!session || m.sessionId !== session) return;
    if (m.method === 'Page.loadEventFired') loaded = true;
    else if (loaded && m.method === 'Page.frameNavigated' && !m.params.frame.parentId) move();
  });
  const send = async (method, params, sessionId) => {
    if (!sessionId) return browser.send(method, params);
    session = sessionId;
    try { return await Promise.race([browser.send(method, params, sessionId), moved]); } catch (e) {
      // A failure can arrive before the event of the move that caused it; the new page's first answer comes after it.
      await Promise.race([browser.send('Runtime.evaluate', { expression: '1' }, sessionId).catch(() => {}), moved]);
      throw e;
    }
  };
  return { tab: { ...browser, send }, off };
}

// Draws url in each of the six shots, taps `tap` first when given, saves `<shot>.png` into `out` and returns one row per
// shot: { shot, width, theme, dataTheme, animations, file, findings }, each finding { shot, rule, element, detail }.
// DH-2633: while hb ui still reads the project, its notice (src/ui.mjs) stands in for the page, and it reloads itself, on a
// busy computer before it is drawn. Neither the notice nor a page that moved on counts as drawn: the page is opened again
// each second until it is drawn, `waiting` is told once, and after `waitMs` it throws with what happened last.
export async function inspect(browser, url, { out, tap, waitMs = 120000, waiting = () => {} }) {
  const rows = [];
  let until;
  const notDrawn = async (why) => {
    if (until === undefined) { until = performance.now() + waitMs; waiting(`${why}; waiting up to ${waitMs / 1000} s for the page`); }
    const left = until - performance.now();
    if (left <= 0) throw new Error(`not ready: ${why}, so the page was not checked after a wait of ${waitMs / 1000} s; try again once it is there`);
    await delay(Math.min(1000, left));
  };
  for (const { shot, width, theme } of SHOTS) {
    // The stored choice hb ui's theme switch reads (src/ui-shell.mjs), with Green on its light colour scheme.
    const preload = `try{localStorage.setItem('hb-theme',${JSON.stringify(theme)})}catch(e){}`;
    const features = [{ name: 'prefers-color-scheme', value: theme === 'dark' ? 'dark' : 'light' }];
    const draw = (tab) => withPage(tab, url, { width, features, preload }, async ({ sessionId, evaluate }) => {
      if (await evaluate("document.querySelector('p.start-loading') !== null")) return READING;
      if (tap) {
        const at = await evaluate(`(() => { const el = document.querySelector(${JSON.stringify(tap)}); if (!el) return null;
          el.scrollIntoView({ block: 'center', inline: 'center' }); const b = el.getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2 }; })()`);
        if (!at) throw new Error(`no element matches --tap ${tap} in ${url}`);
        // A phone gets a touch: Input.synthesizeTapGesture gives no click there. A desktop window gets a mouse click.
        if (width <= 480) {
          for (const type of ['touchStart', 'touchEnd']) await tab.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x: at.x, y: at.y }] }, sessionId);
        } else {
          for (const type of ['mousePressed', 'mouseReleased']) await tab.send('Input.dispatchMouseEvent', { type, x: at.x, y: at.y, button: 'left', clickCount: 1 }, sessionId);
        }
        await evaluate(FRAMES);
      }
      const { data } = await tab.send('Page.captureScreenshot', { format: 'png' }, sessionId);
      // Read before the picture is saved: this answer says the page is still the one in the picture.
      const page = await evaluate(`(${rules})()`);
      const file = path.join(out, `${shot}.png`);
      fs.writeFileSync(file, Buffer.from(data, 'base64'));
      return { shot, width, theme, dataTheme: page.dataTheme, animations: page.animations, file, findings: page.findings.map((f) => ({ shot, ...f })) };
    });
    const drawn = async () => {
      const { tab, off } = watchPage(browser);
      try { return await draw(tab); } catch (e) { if (e.message === MOVED) return MOVED; throw e; } finally { off(); }
    };
    let row;
    while (typeof (row = await drawn()) === 'string') await notDrawn(row);
    rows.push(row);
  }
  return rows;
}

// The five rules, run inside the drawn page; each finding is { rule, element, detail }, one per rule and element. Exported
// for test/ui-drawn.test.mjs, which runs them on every view (DH-1977).
// Only visible elements count: a box larger than 2 x 2 px, not hidden, transparent or inside a closed details element.
// DH-2783: they judge the whole page, so the animations that follow the scroll, which keep a panel below the window
// transparent, are ended once the running ones are counted. Take the picture first.
export function rules() {
  const doc = document.documentElement;
  const animations = document.getAnimations().filter((a) => a.playState === 'running').length;
  for (const a of document.getAnimations()) if (a.timeline !== document.timeline) a.cancel();
  const width = doc.clientWidth;
  const height = doc.clientHeight;
  const found = new Map();
  const add = (rule, el, detail) => { const element = name(el); if (!found.has(`${rule} ${element}`)) found.set(`${rule} ${element}`, { rule, element, detail }); };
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
  // The number of lines a list of rectangles is drawn on: rectangles whose tops differ by less than half a line share one.
  const lines = (rects) => rects.map((b) => b.top).sort((a, b) => a - b)
    .filter((top, i, tops) => i === 0 || top - tops[i - 1] > Math.min(...rects.map((b) => b.height)) / 2).length;
  const quote = (el) => `"${el.textContent.replace(/\s+/g, ' ').trim().slice(0, 40)}"`;
  if (doc.scrollWidth > width + 1) add('sideways-scroll', doc, `the page is ${doc.scrollWidth} px wide in a ${width} px window`);
  // DH-2345: the floating sheet an element lies on: its nearest absolute or fixed box (itself included) with an opaque or
  // frosted background, which hides the page under it. The covered rule below checks that nothing lies over the sheet.
  const sheetOf = (el) => {
    for (let e = el; e && e !== doc; e = e.parentElement) {
      const s = getComputedStyle(e);
      if ((s.position === 'absolute' || s.position === 'fixed') && (s.backdropFilter !== 'none' || /^rgb\(/.test(s.backgroundColor))) return e;
    }
    return null;
  };
  // Each visible element with text of its own, with the rectangles its own text is drawn in.
  const texts = [];
  for (const el of document.body.querySelectorAll('*')) {
    if (['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE'].includes(el.tagName)) continue;
    // A closed details element draws only its summary, not the text directly inside it.
    const nodes = el.matches('details:not([open])') ? [] : [...el.childNodes].filter((n) => n.nodeType === 3 && n.textContent.trim());
    if (!nodes.length || !visible(el)) continue;
    // The text as drawn: a box that does not show its overflow clips it (that box is judged on its own below), so the
    // lines a line clamp or a short box hides are not drawn text.
    const clip = { left: -Infinity, right: Infinity, top: -Infinity, bottom: Infinity };
    for (let e = el; e && e !== doc; e = e.parentElement) {
      const { overflowX, overflowY } = getComputedStyle(e);
      const box = e.getBoundingClientRect();
      if (overflowX !== 'visible') { clip.left = Math.max(clip.left, box.left); clip.right = Math.min(clip.right, box.right); }
      if (overflowY !== 'visible') { clip.top = Math.max(clip.top, box.top); clip.bottom = Math.min(clip.bottom, box.bottom); }
    }
    const rects = nodes.flatMap((n) => { const r = document.createRange(); r.selectNodeContents(n); return [...r.getClientRects()]; })
      .map((r) => ({ left: Math.max(r.left, clip.left), right: Math.min(r.right, clip.right), top: Math.max(r.top, clip.top), bottom: Math.min(r.bottom, clip.bottom) }))
      .filter((r) => r.right > r.left && r.bottom > r.top);
    if (!rects.length) continue;
    texts.push({ el, rects, sheet: sheetOf(el) });
    // broken-word: a word of up to 20 letters, alone or in a hyphenated name (DH-2783), or a task id whose drawn rectangles
    // lie on more than one line. Only a text node drawn on several lines can hold one; a path or other long run with no
    // spaces may break where it must, and a name after its hyphens.
    for (const n of nodes) {
      const r = document.createRange();
      r.selectNodeContents(n);
      if (lines([...r.getClientRects()]) < 2) continue;
      for (const m of n.textContent.matchAll(/\S+/g)) {
        const run = m[0].replace(/^[("'\u2018\u201c[]+|[)"'\u2019\u201d\].,:;!?]+$/g, '');
        const words = /^[A-Z][A-Z0-9]*-\d+$/.test(run) ? [run]
          : /^(\p{L}+|\d+)(-(\p{L}+|\d+))*$/u.test(run) ? run.split('-').filter((w) => /^\p{L}{2,20}$/u.test(w)) : [];
        let at = m.index + m[0].indexOf(run);
        for (const word of words) {
          at = n.textContent.indexOf(word, at);
          r.setStart(n, at);
          r.setEnd(n, at += word.length);
          const drawn = [...r.getClientRects()].filter((b) => b.width > 0 && b.left < clip.right && b.right > clip.left && b.top < clip.bottom && b.bottom > clip.top);
          const count = lines(drawn);
          if (count > 1) add('broken-word', el, `"${word}" is drawn on ${count} lines`);
        }
      }
    }
    const left = Math.min(...rects.map((r) => r.left));
    const right = Math.max(...rects.map((r) => r.right));
    if ((right > width + 1 || left < -1) && !scrollsSideways(el)) add('cut-off', el, `${quote(el)} spans ${Math.round(left)} to ${Math.round(right)} px in a ${width} px window`);
    // hb ui shortens some text with an ellipsis on purpose, so only a box that hides its overflow without one counts.
    const style = getComputedStyle(el);
    const hides = (v) => v === 'hidden' || v === 'clip';
    // The scroll size also counts a positioned decoration such as a ::after glow, which no range holds, so the
    // contents themselves must reach past the box's padding edge.
    let across = hides(style.overflowX) && el.scrollWidth > el.clientWidth + 1 && style.textOverflow !== 'ellipsis';
    let down = hides(style.overflowY) && el.scrollHeight > el.clientHeight + 1 && style.webkitLineClamp === 'none';
    if (across || down) {
      const range = document.createRange();
      range.selectNodeContents(el);
      const c = range.getBoundingClientRect();
      const box = el.getBoundingClientRect();
      const [padLeft, padTop] = [box.left + el.clientLeft, box.top + el.clientTop];
      across &&= c.right > padLeft + el.clientWidth + 1 || c.left < padLeft - 1;
      down &&= c.bottom > padTop + el.clientHeight + 1 || c.top < padTop - 1;
    }
    if (across || down) add('cut-off', el, `${quote(el)} needs ${el.scrollWidth} x ${el.scrollHeight} px in a box of ${el.clientWidth} x ${el.clientHeight} that hides the rest`);
  }
  // DH-2783: a table wider than the nearest box around it that does not show its overflow has columns out of view. On a
  // phone a person swipes a box that scrolls, and a written document's table is as wide as its author made it.
  for (const table of document.querySelectorAll('table')) {
    if (table.closest('.doc-table') || !visible(table)) continue;
    let box = table.parentElement;
    while (box && box !== document.body && getComputedStyle(box).overflowX === 'visible') box = box.parentElement;
    if (!box || box === document.body || !visible(box)) continue;
    if (width <= 480 && ['auto', 'scroll'].includes(getComputedStyle(box).overflowX)) continue;
    const t = table.getBoundingClientRect();
    // The room from the table's start to the box's far padding edge.
    const start = box.getBoundingClientRect().left + box.clientLeft;
    const room = start + box.clientWidth - Math.max(t.left, start);
    if (t.width > room + 1) add('cut-off', table, `the table needs ${Math.round(t.width)} px in a box of ${Math.round(room)} px`);
  }
  // overlap: text rectangles bucketed by 40 px bands of the page, so a long page stays quick. Text of the page under a
  // floating sheet is hidden by it, so a pair of which exactly one lies on a sheet is not drawn text over text.
  const bands = new Map();
  for (const t of texts) for (const r of t.rects) {
    for (let b = Math.floor(r.top / 40); b <= Math.floor(r.bottom / 40); b += 1) {
      if (!bands.has(b)) bands.set(b, []);
      bands.get(b).push({ t, r });
    }
  }
  for (const list of bands.values()) {
    for (let i = 0; i < list.length; i += 1) for (let j = i + 1; j < list.length; j += 1) {
      const [a, b] = [list[i], list[j]];
      if (a.t === b.t || a.t.el.contains(b.t.el) || b.t.el.contains(a.t.el) || (a.t.sheet !== b.t.sheet && !(a.t.sheet && b.t.sheet))) continue;
      const x = Math.min(a.r.right, b.r.right) - Math.max(a.r.left, b.r.left);
      const y = Math.min(a.r.bottom, b.r.bottom) - Math.max(a.r.top, b.r.top);
      if (x > 2 && y > 2) add('overlap', a.t.el, `${quote(a.t.el)} crosses ${quote(b.t.el)} (${name(b.t.el)}) by ${Math.round(x)} x ${Math.round(y)} px`);
    }
  }
  // covered: a floating element with text where, at its centre or an inset corner, an element neither inside it nor one of
  // its ancestors comes first in elementsFromPoint. That answers only inside the window, so (DH-2783) the page is scrolled
  // to bring a point above or below it to the middle, and back. A click-through (pointer-events: none) element is
  // left out of hit testing, so it and its subtree take pointer events for the probe and lose them after.
  const probe = document.createElement('style');
  probe.textContent = '[data-hb-inspect-probe],[data-hb-inspect-probe] *{pointer-events:auto!important}';
  document.head.append(probe);
  const [fromX, fromY] = [scrollX, scrollY];
  const scrollDown = (by) => scrollTo({ left: fromX, top: fromY + by, behavior: 'instant' });
  try {
    for (const el of document.body.querySelectorAll('*')) {
      const style = getComputedStyle(el);
      const floating = style.position === 'absolute' || style.position === 'fixed' || el.matches(':popover-open, dialog[open], [role=tooltip]');
      if (!floating || !el.textContent.trim() || !visible(el)) continue;
      el.setAttribute('data-hb-inspect-probe', '');
      try {
        const b = el.getBoundingClientRect();
        const inset = Math.min(4, b.width / 4, b.height / 4);
        const points = [[b.left + b.width / 2, b.top + b.height / 2], [b.left + inset, b.top + inset], [b.right - inset, b.top + inset], [b.left + inset, b.bottom - inset], [b.right - inset, b.bottom - inset]]
          .filter(([x]) => x >= 0 && x < width);
        for (const [x, y] of points) {
          if (y < 0 || y >= height) scrollDown(y - height / 2);
          const stack = document.elementsFromPoint(x, y - (scrollY - fromY));
          if (scrollY !== fromY) scrollDown(0);
          const own = stack.findIndex((e) => el.contains(e));
          const over = stack.slice(0, own < 0 ? 0 : own).find((e) => !e.contains(el));
          if (over) { add('covered', el, `${quote(el)} lies under ${name(over)} at ${Math.round(x)}, ${Math.round(y)}`); break; }
        }
      } finally { el.removeAttribute('data-hb-inspect-probe'); }
    }
  } finally { probe.remove(); }
  return { dataTheme: doc.getAttribute('data-theme'), animations, findings: [...found.values()] };
}

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]']);

// `hb ui inspect`: reads the address (a path goes against http://127.0.0.1:<port>), refuses one off this machine before a
// browser starts, finds the browser, makes the output folder, prints the shots and findings and returns the exit code:
// 0 with no findings, 1 with any or when it cannot run. `print` and `fail` take one line or text each; `waitMs` bounds the
// wait for a page that is not there yet.
export async function inspectCommand(address, { port = 3090, out, tap, json = false, waitMs, env = process.env, print = console.log, fail = console.error } = {}) {
  let url;
  try { url = new URL(address.startsWith('/') ? `http://127.0.0.1:${port}${address}` : address); } catch { url = null; }
  if (!url || !['http:', 'https:'].includes(url.protocol) || !LOOPBACK.has(url.hostname)) {
    fail(`hb: ui inspect refuses ${address}: it opens only pages on this machine (http or https on 127.0.0.1, localhost or ::1)`);
    return 1;
  }
  let lookup;
  try { lookup = findBrowser({ env }); } catch (e) { lookup = { binary: null, reason: e.message }; }
  if (!lookup.binary) { fail(`hb: ui inspect has no browser: ${lookup.reason}`); return 1; }
  let browser;
  try {
    browser = await openBrowser(lookup.binary);
    const folder = out === undefined ? fs.mkdtempSync(path.join(os.tmpdir(), 'hb-ui-inspect-')) : (fs.mkdirSync(out, { recursive: true }), path.resolve(out));
    const shots = await inspect(browser, url.href, { out: folder, tap, waitMs, waiting: (line) => fail(`hb: ui inspect ${url.href}: ${line}`) });
    const findings = shots.flatMap((s) => s.findings);
    if (json) print(JSON.stringify({ address: url.href, out: folder, findings: findings.length, shots }, null, 2));
    else {
      print(`${url.href}: ${shots.length} shots in ${folder}, ${findings.length ? `${findings.length} finding${findings.length === 1 ? '' : 's'}` : 'no findings'}`);
      for (const s of shots) {
        print(`${s.shot}: ${s.file} (data-theme ${s.dataTheme ?? 'none'}, ${s.animations} running animation${s.animations === 1 ? '' : 's'})`);
        for (const f of s.findings) print(`  ${f.rule}: ${f.element}: ${f.detail}`);
      }
    }
    return findings.length ? 1 : 0;
  } catch (e) {
    fail(`hb: ui inspect ${url.href}: ${e.message}`);
    return 1;
  } finally {
    await browser?.close();
  }
}
