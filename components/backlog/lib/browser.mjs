// The headless browser hb draws pages with: found on this machine, driven over the Chrome DevTools protocol through a pipe
// with Node's own modules, so no npm dependency is needed. `hb ui inspect` (src/ui-inspect.mjs), the drawn tests and the
// first look of a task's run (first-look-page.mjs) use it. Two copies are shipped, byte-identical: components/backlog/lib (hb
// itself) and components/workflows/.shared (a workflow step).
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const NAMES = ['chrome-headless-shell', 'chromium', 'chromium-browser', 'google-chrome', 'google-chrome-stable'];
const EXE = process.platform === 'win32' ? '.exe' : '';
const INSTALLED = {
  darwin: () => ['Google Chrome', 'Chromium'].map((name) => `/Applications/${name}.app/Contents/MacOS/${name}`),
  win32: (env) => [env.ProgramFiles, env['ProgramFiles(x86)'], env.LOCALAPPDATA].filter(Boolean)
    .flatMap((dir) => [['Google', 'Chrome'], ['Chromium']].map((name) => path.join(dir, ...name, 'Application', 'chrome.exe'))),
};
const executable = (file) => { try { fs.accessSync(file, fs.constants.X_OK); return fs.statSync(file).isFile(); } catch { return false; } };

// The browser to draw with: the `variable` setting, a known name on PATH, else the newest Playwright headless shell under
// `home`, and with `installed` last the usual places on macOS and Windows, where a browser is not on PATH. Returns { binary }
// or { binary: null, reason }; a `variable` that names no executable file throws.
export function findBrowser({ env = process.env, variable = 'HB_UI_BROWSER', home = env.HOME || '', installed = false } = {}) {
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
  if (installed) for (const file of INSTALLED[process.platform]?.(env) ?? []) if (executable(file)) return { binary: file };
  return { binary: null, reason: `none found: no ${variable}, no ${NAMES.join(', ')} on PATH and no chromium_headless_shell-* under ${cache}` };
}

// Chrome makes a folder and a socket in it under TMPDIR, and where that path is over the 107 bytes Linux allows a socket the
// full browser ends with SIGABRT (DH-3180). Returns a short folder for a browser whose path would be, counted with the longest
// name, that of Chrome for Testing; null where the given one does or no short one can be made. The browser uses TMPDIR as it is
// written, so `..` and repeated slashes count too. The folder names its maker as markTempOwner() in src/util.mjs does, for hb clean.
function shortTemp(env) {
  const socket = `${env.TMPDIR || '/tmp'}/.com.google.Chrome.for.Testing.XXXXXX/SingletonSocket`;
  if (process.platform !== 'linux' || Buffer.byteLength(socket) <= 107) return null;
  let dir;
  try { dir = fs.mkdtempSync('/tmp/hb-browser-'); } catch { return null; }
  // Without a record hb clean goes by the folder's age alone.
  try { fs.writeFileSync(path.join(dir, 'owner.json'), `${JSON.stringify({ pid: process.pid, host: os.hostname() })}\n`); } catch {}
  return dir;
}

// Starts the browser with a fresh profile folder made under `profileIn` and returns { pid, profile, send, on, close,
// commandMs, ended }. Every command fails at its deadline or when the browser exits, so a hung browser fails instead of
// hanging; `ended` resolves when it exits.
// close waits `helperMs` for the browser's helpers after the browser itself has ended. `software3d` lets pages draw 3D
// (WebGL) on the processor, for who asks for it; without it a page gets no 3D at all. `env` is the browser's environment;
// a TMPDIR too long for the browser's socket is replaced by a short folder, which close removes with the profile. It goes also
// when this process ends without close; one that a signal ends leaves it to hb clean (src/clean-browser-folders.mjs).
export async function openBrowser(binary, { profileIn = os.tmpdir(), prefix = 'hb-ui-inspect-profile-', commandMs = 30000, helperMs = 5000, software3d = false,
  isolateSites = false, env = process.env } = {}) {
  const profile = fs.mkdtempSync(path.join(profileIn, prefix));
  const temp = shortTemp(env);
  // --disable-gpu alone still starts Chrome's software 3D renderer, which loads the system's graphics drivers before the
  // first frame; --disable-software-rasterizer leaves it out (DH-2753). The software 3D is SwiftShader,
  // which comes with the browser and needs no graphics card (DH-2892).
  const drawing = software3d ? ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] : ['--disable-gpu', '--disable-software-rasterizer'];
  // With isolateSites a frame without an origin runs in a process of its own, so one that hangs does not stop the page (DH-2899).
  const processes = isolateSites ? ['--site-per-process'] : [];
  const child = spawn(binary, [
    '--headless', '--remote-debugging-pipe', '--no-first-run', '--no-default-browser-check', `--user-data-dir=${profile}`,
    ...drawing, ...processes, '--disable-extensions', '--disable-background-networking', '--disable-component-update', '--disable-sync',
    '--disable-default-apps', '--mute-audio', '--hide-scrollbars', '--no-proxy-server', 'about:blank',
  ], { env: temp ? { ...env, TMPDIR: temp } : env, stdio: ['ignore', 'ignore', 'pipe', 'pipe', 'pipe'], windowsHide: true });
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
  // A crash of this process still ends the browser it started and removes its short folder.
  const onExit = () => {
    if (!exited) try { process.kill(child.pid, 'SIGKILL'); } catch {}
    if (temp) try { fs.rmSync(temp, { recursive: true, force: true, maxRetries: 10 }); } catch {}
  };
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
        if (temp) fs.rmSync(temp, { recursive: true, force: true, maxRetries: 10 });
        fs.rmSync(profile, { recursive: true, force: true, maxRetries: 10 });
        await delay(100);
        if (![profile, temp].some((dir) => dir && fs.lstatSync(dir, { throwIfNoEntry: false }))) break;
        if (attempt === 2) throw new Error('browser profile reappeared after cleanup');
      }
    }
  };
  try { await send('Browser.getVersion'); } catch (e) { await close(); throw e; }
  return { pid: child.pid, profile, send, on, close, commandMs, ended };
}

// Two drawn frames, as an expression for `evaluate`.
export const FRAMES = 'new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))';

// Opens url in a new tab at `width` (480 or less as a phone, with `scale` 3, else a desktop window) with the emulated media
// `features`, runs `preload` before the page's own scripts, waits for its load, fonts and two frames, gives the tab's
// { sessionId, evaluate } to `use` and closes the tab after it.
export async function withPage({ send, on, commandMs, ended }, url, { width, scale = width <= 480 ? 3 : 1, features = [], preload }, use) {
  const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
  try {
    const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
    const phone = width <= 480;
    await send('Emulation.setDeviceMetricsOverride', { width, height: phone ? 844 : 900, deviceScaleFactor: scale, mobile: phone }, sessionId);
    if (phone) await send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 }, sessionId);
    await send('Emulation.setEmulatedMedia', { features }, sessionId);
    await send('Page.enable', {}, sessionId);
    if (preload) await send('Page.addScriptToEvaluateOnNewDocument', { source: preload }, sessionId);
    let off, timer;
    const loaded = new Promise((resolve, reject) => {
      off = on((m) => { if (m.sessionId === sessionId && m.method === 'Page.loadEventFired') resolve(); });
      timer = setTimeout(() => reject(new Error(`${url}: not loaded within ${commandMs} ms`)), commandMs);
      ended.then(() => reject(new Error(`${url}: the browser ended`)));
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
