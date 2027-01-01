import { fork } from 'node:child_process';
import { subscribe } from 'node:diagnostics_channel';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// The worker already has a private TMPDIR. Use the driver without nesting another test home.
async function probe(binary) {
  const { openBrowser } = await import('../src/ui-inspect.mjs');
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

export async function prepareBrowser(env, binary = '/opt/google/chrome/chrome', deadline = 30000, second = false) {
  if (env.GITHUB_ACTIONS !== 'true' || env.RUNNER_OS !== 'Linux') return;
  let stage = 'selection';
  let reason = 'missing or unusable executable';
  try {
    if (!path.isAbsolute(binary) || /[\r\n]/.test(binary) || !fs.statSync(binary).isFile()) throw new Error();
    fs.accessSync(binary, fs.constants.X_OK);
    stage = 'isolation';
    reason = 'cannot create temporary folders';
    const root = fs.mkdtempSync(path.join(env.TMPDIR || os.tmpdir(), 'p-'));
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
    console.log('ci-prepare: Browser.getVersion answered and Chrome shut down cleanly' + (second ? ' at the second try' : ''));
  } catch {
    // On a busy machine a browser can by chance end badly after its answer or not answer in time, so it gets one more full try.
    const chance = ['shutdown: abnormal browser exit', 'Browser.getVersion: deadline exceeded'].includes(`${stage}: ${reason}`);
    if (!second && chance) return prepareBrowser(env, binary, deadline, true);
    throw new Error(`browser ${stage} failed (${reason})`);
  }
}
