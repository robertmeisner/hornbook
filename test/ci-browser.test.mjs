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
  // A program that stands in for Chrome and adds a line per start to its record. 'late-crash' answers and then ends badly at
  // every start, 'hang' never answers, 'late-hang' answers and never ends, and with '-once' only the first start does so.
  const standIn = (mode) => {
    const executable = path.join(TEST_TMP, mode);
    const record = executable + '.jsonl';
    fs.writeFileSync(executable, `#!${process.execPath}
const fs = require('node:fs');
const profile = process.argv.find(arg => arg.startsWith('--user-data-dir=')).split('=')[1];
const again = fs.existsSync(${JSON.stringify(record)});
fs.appendFileSync(${JSON.stringify(record)}, JSON.stringify({ pid: process.pid, profile, home: process.env.HOME,
  tmp: process.env.TMPDIR, xdg: process.env.XDG_CONFIG_HOME }) + '\\n');
console.error('private browser diagnostic');
if ('${mode}' === 'crash') process.exit(2);
const pipe = new (require('node:net').Socket)({ fd: 3 });
pipe.on('data', data => {
  const { id, method } = JSON.parse(data.toString().slice(0, -1));
  if (method === 'Browser.getVersion' && ('${mode}' === 'hang' || !again && '${mode}' === 'hang-once')) return;
  if (method !== 'Browser.getVersion' && method !== 'Browser.close') process.exit(3);
  fs.writeSync(4, JSON.stringify({ id, result: {} }) + '\\0');
  if (method === 'Browser.close' && '${mode}' !== 'late-hang') process.exit(again && '${mode}'.endsWith('-once') ? 0 : 4);
});
`, { mode: 0o755 });
    return { executable, starts: () => fs.readFileSync(record, 'utf8').trim().split('\n').map(line => JSON.parse(line)) };
  };
  const expectNothingLeft = async (starts) => {
    for (const { pid, profile, home, tmp, xdg } of starts) {
      await expectBrowserGone(pid);
      // Linux sockaddr_un needs room for Chrome’s socket name and the terminating NUL.
      const socket = path.join(tmp, '.com.google.Chrome.for.Testing.XXXXXX', 'SingletonSocket');
      assert.ok(Buffer.byteLength(socket) < 108, `Chrome socket exceeds Linux limit: ${socket}`);
      for (const dir of [profile, home, tmp, xdg]) {
        assert.ok(dir.startsWith(path.join(BROWSER_TMP, 'p-')));
        assert.equal(fs.existsSync(dir), false);
      }
    }
  };

  for (const [mode, error, count] of [
    ['missing', 'selection failed (missing or unusable executable)'],
    ['crash', 'Browser.getVersion failed (launch or pipe failure)', 1],
    ['hang', 'Browser.getVersion failed (deadline exceeded)', 2],
    ['late-crash', 'shutdown failed (abnormal browser exit)', 2],
    ['late-hang', 'shutdown failed (deadline exceeded)', 1],
  ]) test(`hosted preparation rejects ${mode} without exposing output or leaving a browser`, async () => {
    const { executable, starts } = mode === 'missing' ? { executable: path.join(TEST_TMP, mode) } : standIn(mode);
    const destination = executable + '.env';
    await assert.rejects(prepareBrowser({ ...env, GITHUB_ENV: destination }, executable, mode === 'hang' ? 3000 : 10000), { message: 'browser ' + error });
    assert.equal(fs.existsSync(destination), false);
    if (!starts) return;
    await expectNothingLeft(starts());
    assert.equal(starts().length, count, 'only a browser that ended badly after its answer, or gave none in time, is started once more');
  });

  for (const [mode, what] of [
    ['late-crash-once', 'answered and then ended badly'],
    ['hang-once', 'did not answer in time'],
  ]) test(`hosted preparation starts a browser that ${what} once more`, async (t) => {
    const { executable, starts } = standIn(mode);
    const destination = executable + '.env';
    const log = t.mock.method(console, 'log', () => {});
    await prepareBrowser({ ...env, GITHUB_ENV: destination }, executable, 10000);
    assert.equal(fs.readFileSync(destination, 'utf8'), `HB_TEST_UI_BROWSER=${executable}\n`);
    assert.deepEqual(log.mock.calls.map(call => call.arguments), [['ci-prepare: Browser.getVersion answered and Chrome shut down cleanly at the second try']]);
    await expectNothingLeft(starts());
    assert.equal(new Set(starts().map(start => start.home)).size, 2, 'each try has a temporary folder of its own');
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
