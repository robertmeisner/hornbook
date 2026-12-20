import { fork } from 'node:child_process';
import { subscribe } from 'node:diagnostics_channel';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// Run the test helper in its own process because importing it isolates the caller's home.
async function probe(binary) {
  const { openBrowser } = await import('../test/ui-drawn-browser.mjs');
  // The driver hides the exit status during cleanup. Observe its only child directly.
  let exit;
  subscribe('child_process', ({ process: child }) => {
    exit = once(child, 'exit');
    exit.catch(() => {}); // A spawn error also rejects openBrowser.
  });
  const browser = await openBrowser(binary);
  process.send('shutdown');
  await browser.send('Browser.close');
  const [code] = await exit;
  await browser.close();
  if (code !== 0) throw new Error('abnormal shutdown');
}

if (import.meta.main) {
  probe(process.argv[2]).catch(() => { process.exitCode = 1; });
}

export async function prepareBrowser(env, binary = '/opt/google/chrome/chrome', deadline = 30000) {
  if (env.GITHUB_ACTIONS !== 'true' || env.RUNNER_OS !== 'Linux') return;
  let stage = 'selection';
  let reason = 'missing or unusable executable';
  try {
    if (!path.isAbsolute(binary) || /[\r\n]/.test(binary) || !fs.statSync(binary).isFile()) throw new Error();
    fs.accessSync(binary, fs.constants.X_OK);
    stage = 'isolation';
    reason = 'cannot create temporary folders';
    const root = fs.mkdtempSync(path.join(env.TMPDIR || os.tmpdir(), 'hb-browser-'));
    try {
      stage = 'Browser.getVersion';
      reason = 'launch or pipe failure';
      const worker = fork(import.meta.filename, [binary], {
        detached: true, stdio: 'ignore', execArgv: [],
        env: {
          PATH: env.PATH, HOME: root, HB_TEST_TMP: root, TMPDIR: root, TMP: root, TEMP: root,
          XDG_CONFIG_HOME: root, XDG_CACHE_HOME: root, XDG_DATA_HOME: root, XDG_RUNTIME_DIR: root,
        },
      });
      worker.on('message', () => { stage = 'shutdown'; reason = 'abnormal browser exit'; });
      const stop = () => {
        if (!worker.pid) return;
        try { process.kill(-worker.pid, 'SIGKILL'); } catch (e) { if (e.code !== 'ESRCH') throw e; }
      };
      let expired = false;
      const timer = setTimeout(() => { expired = true; stop(); }, deadline);
      try {
        const [code] = await once(worker, 'exit');
        if (expired) reason = 'deadline exceeded';
        if (expired || code !== 0 || stage !== 'shutdown') throw new Error();
      } finally {
        clearTimeout(timer);
        stop();
      }
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
    stage = 'export';
    reason = 'cannot append to GITHUB_ENV';
    fs.appendFileSync(env.GITHUB_ENV, `HB_TEST_UI_BROWSER=${binary}\n`);
    console.log('ci-prepare: Browser.getVersion answered and Chrome shut down cleanly');
  } catch {
    throw new Error(`browser ${stage} failed (${reason})`);
  }
}
