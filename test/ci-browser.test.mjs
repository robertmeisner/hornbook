import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { registerHooks } from 'node:module';
import { TEST_TMP } from './temp-root.mjs';
import { isolatedEnv } from './run-suite.mjs';
import { findBrowser } from './ui-drawn-browser.mjs';

// Exercise preparation without downloading or installing any tools.
const hook = registerHooks({
  load(url, context, next) {
    if (url.endsWith('/src/tools.mjs')) return {
      format: 'module', shortCircuit: true,
      source: "export const installTool = async () => '/bin/true';",
    };
    return next(url, context);
  },
});
const env = { ...process.env, GITHUB_ACTIONS: 'true', RUNNER_OS: 'Linux', GITHUB_ENV: path.join(TEST_TMP, 'env') };
const decoy = path.join(TEST_TMP, 'chrome-headless-shell');
fs.writeFileSync(decoy, '#!/bin/sh\nexit 1\n', { mode: 0o755 });
env.PATH = TEST_TMP + path.delimiter + env.PATH;
delete env.HB_TEST_UI_BROWSER;
fs.writeFileSync(env.GITHUB_ENV, 'KEEP=yes\n');
Object.assign(process.env, env);
await import('../scripts/ci-prepare.mjs');
hook.deregister();

test('hosted Linux passes the probed browser to the suite ahead of PATH', () => {
  const values = Object.fromEntries(fs.readFileSync(env.GITHUB_ENV, 'utf8').trim().split('\n').map(line => line.split('=')));
  assert.equal(values.KEEP, 'yes');
  assert.ok(values.HB_TEST_UI_BROWSER, 'preparation did not export a verified browser');
  assert.equal(findBrowser(isolatedEnv({ ...env, ...values }, TEST_TMP)).binary, values.HB_TEST_UI_BROWSER);
});
