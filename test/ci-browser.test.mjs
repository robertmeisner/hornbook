import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { isolatedEnv } from './run-suite.mjs';
import { findBrowser } from './ui-drawn-browser.mjs';

import { prepareBrowser } from '../scripts/ci-browser.mjs';

const file = path.join(TEST_TMP, 'env');
const env = { GITHUB_ACTIONS: 'true', RUNNER_OS: 'Linux', GITHUB_ENV: file, TMPDIR: TEST_TMP,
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
    await prepareBrowser(env, binary);
    const values = Object.fromEntries(fs.readFileSync(file, 'utf8').trim().split('\n').map(line => line.split('=')));
    assert.equal(values.KEEP, 'yes');
    assert.equal(values.HB_TEST_UI_BROWSER, binary);
    assert.equal(findBrowser(isolatedEnv({ ...env, ...values }, TEST_TMP)).binary, binary);
    assert.deepEqual(fs.readdirSync(TEST_TMP).filter(name => name.startsWith('hb-browser-')), []);
    await assert.rejects(prepareBrowser({ ...env, GITHUB_ENV: TEST_TMP }, binary), /browser export failed/);
  });
}
