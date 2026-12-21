import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { isolatedEnv } from './run-suite.mjs';
import { BROWSER_TMP, findBrowser } from './ui-drawn-browser.mjs';

import { prepareBrowser } from '../scripts/ci-browser.mjs';

const file = path.join(TEST_TMP, 'env');
const env = { GITHUB_ACTIONS: 'true', RUNNER_OS: 'Linux', GITHUB_ENV: file, TMPDIR: BROWSER_TMP,
  PATH: TEST_TMP + path.delimiter + process.env.PATH };
const decoy = path.join(TEST_TMP, 'chrome-headless-shell');
fs.writeFileSync(decoy, '#!/bin/sh\nexit 1\n', { mode: 0o755 });
fs.writeFileSync(file, 'KEEP=yes\n');

test('local and other hosted platforms leave browser lookup alone', async () => {
  for (const settings of [{ GITHUB_ACTIONS: undefined }, { RUNNER_OS: 'Windows' }, { RUNNER_OS: 'macOS' }]) {
    await prepareBrowser({ ...env, ...settings }, '/missing');
  }
  assert.equal(fs.readFileSync(file, 'utf8'), 'KEEP=yes\n');
});

if (process.platform === 'linux') {
  const { binary } = findBrowser();
  if (binary) test('hosted Linux passes the probed browser to the suite ahead of PATH', async () => {
    assert.equal(findBrowser(env).binary, decoy);
    // Keep the real entry point and default selection. Map only the trusted Chrome path.
    const preload = `
      import { registerHooks } from 'node:module';
      registerHooks({
        load(url, context, next) {
          if (url.endsWith('/src/tools.mjs')) return {
            format: 'module', shortCircuit: true,
            source: "export const installTool = async () => '/bin/true';",
          };
          const loaded = next(url, context);
          if (!url.endsWith('/scripts/ci-browser.mjs')) return loaded;
          const source = loaded.source.toString().replace("'/opt/google/chrome/chrome'", () => JSON.stringify(process.env.FIXTURE_CHROME));
          return { ...loaded, source };
        },
      });
    `;
    const result = spawnSync(process.execPath, ['--import', 'data:text/javascript,' + encodeURIComponent(preload), 'scripts/ci-prepare.mjs'], {
      env: { ...env, HOME: TEST_TMP, FIXTURE_CHROME: binary, HB_TEST_UI_BROWSER: decoy }, encoding: 'utf8', windowsHide: true,
    });
    assert.equal(result.status, 0, result.error?.message ?? result.stderr);
    const values = Object.fromEntries(fs.readFileSync(file, 'utf8').trim().split('\n').map(line => line.split('=')));
    assert.equal(values.KEEP, 'yes');
    assert.equal(values.HB_TEST_UI_BROWSER, binary);
    assert.match(result.stdout, /Browser.getVersion answered and Chrome shut down cleanly/);
    assert.equal(findBrowser(isolatedEnv({ ...env, ...values }, TEST_TMP)).binary, binary);
    assert.deepEqual(fs.readdirSync(BROWSER_TMP), []);
    await assert.rejects(prepareBrowser({ ...env, GITHUB_ENV: TEST_TMP }, binary), /browser export failed/);
  });
}

if (process.platform === 'linux') {
  for (const [mode, error] of [
    ['missing', 'selection failed (missing or unusable executable)'],
    ['crash', 'Browser.getVersion failed (launch or pipe failure)'],
    ['hang', 'Browser.getVersion failed (deadline exceeded)'],
    ['late-crash', 'shutdown failed (abnormal browser exit)'],
  ]) test(`hosted preparation rejects ${mode} without exposing output or leaving a browser`, async () => {
    const executable = path.join(TEST_TMP, mode);
    const record = executable + '.json';
    if (mode !== 'missing') fs.writeFileSync(executable, `#!${process.execPath}
const fs = require('node:fs');
const profile = process.argv.find(arg => arg.startsWith('--user-data-dir=')).split('=')[1];
fs.writeFileSync(${JSON.stringify(record)}, JSON.stringify({ pid: process.pid, profile, home: process.env.HOME,
  tmp: process.env.TMPDIR, xdg: process.env.XDG_CONFIG_HOME }));
console.error('private browser diagnostic');
if ('${mode}' === 'crash') process.exit(2);
const pipe = new (require('node:net').Socket)({ fd: 3 });
pipe.on('data', data => {
  const { id, method } = JSON.parse(data.toString().slice(0, -1));
  if (method === 'Browser.getVersion' && '${mode}' === 'hang') return;
  if (method !== 'Browser.getVersion' && method !== 'Browser.close') process.exit(3);
  fs.writeSync(4, JSON.stringify({ id, result: {} }) + '\\0');
  if (method === 'Browser.close') process.exit(4);
});
`, { mode: 0o755 });
    const destination = executable + '.env';
    await assert.rejects(prepareBrowser({ ...env, GITHUB_ENV: destination }, executable, mode === 'hang' ? 3000 : 10000), { message: 'browser ' + error });
    assert.equal(fs.existsSync(destination), false);
    if (mode !== 'missing') {
      const { pid, profile, home, tmp, xdg } = JSON.parse(fs.readFileSync(record));
      await expectBrowserGone(pid);
      // Linux sockaddr_un needs room for Chrome’s socket name and the terminating NUL.
      const socket = path.join('/dev/shm/hb-test-tmp-1001', path.relative(process.env.HB_TEST_TMP, tmp),
        '.com.google.Chrome.for.Testing.XXXXXX', 'SingletonSocket');
      assert.ok(Buffer.byteLength(socket) < 108, `Chrome socket exceeds Linux limit: ${socket}`);
      for (const dir of [profile, home, tmp, xdg]) {
        assert.ok(dir.startsWith(path.join(BROWSER_TMP, 'p-')));
        assert.equal(fs.existsSync(dir), false);
      }
    }
  });
}

async function expectBrowserGone(pid, kill = process.kill) {
  // The worker can exit before the OS reaps its browser.
  const deadline = Date.now() + 5000;
  for (;;) {
    try { kill(pid, 0); } catch (error) {
      if (error.code === 'ESRCH') return;
      throw error;
    }
    if (Date.now() >= deadline) assert.fail(`browser ${pid} still visible after 5000 ms`);
    await new Promise(resolve => setTimeout(resolve, 10));
  }
}

test('browser disappearance requires ESRCH even when reaping is delayed', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] });
  let calls = 0;
  const probe = (pid, signal) => {
    assert.equal(pid, 123);
    assert.equal(signal, 0);
    if (++calls === 1) return true;
    throw Object.assign(new Error('gone'), { code: 'ESRCH' });
  };
  const delayed = expectBrowserGone(123, probe);
  t.mock.timers.tick(10);
  await delayed;
  assert.equal(calls, 2);

  await expectBrowserGone(123, probe);
  assert.equal(calls, 3);
  await assert.rejects(expectBrowserGone(123, () => {
    throw Object.assign(new Error('denied'), { code: 'EPERM' });
  }), { code: 'EPERM' });

  const live = expectBrowserGone(process.pid);
  t.mock.timers.tick(5000);
  await assert.rejects(live, new RegExp(`browser ${process.pid} still visible`));
});
