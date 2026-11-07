// npm test for this repository: node --test on the test files, with the cap for the active builds (DH-143). Each test
// process gets an isolated home, XDG and hb folders and an empty global Git config (DH-156), so no test reads the person's.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { activeBuilds, testConcurrency } from '../components/workflows/.shared/test-concurrency.mjs';

// One build keeps the arguments Node has always had; several builds add the cap before the file pattern.
export function suiteArgs({ cores, active }) {
  const cap = testConcurrency({ cores, active });
  return ['--test', ...(cap === null ? [] : [`--test-concurrency=${cap}`]), 'test/**/*.test.mjs'];
}

// A suite killed by a signal, or one that cannot start, fails the run.
export const exitCodeOf = (result) => (result.error || result.status === null ? 1 : result.status);

export const testRoot = (env, home) => (env.HB_TEST_TMP ? path.resolve(env.HB_TEST_TMP) : path.join(home, '.dev-harness', 'test-tmp'));

const IDENTITY = { GIT_AUTHOR_NAME: 'hb tests', GIT_AUTHOR_EMAIL: 'tests@example.invalid', GIT_COMMITTER_NAME: 'hb tests', GIT_COMMITTER_EMAIL: 'tests@example.invalid' };

// The environment of a test process: its own home, XDG and hb folders and an empty global Git config, all under dir.
// HB_TEST_REAL_HOME is the account's profile: os.homedir() follows an overridden HOME, the account's home does not.
export function isolatedEnv(env, dir) {
  const home = path.join(dir, 'iso-home');
  const xdg = path.join(dir, 'iso-xdg');
  const hbHome = path.join(dir, 'iso-hb-home');
  const gitConfig = path.join(dir, 'iso-gitconfig');
  for (const d of [home, xdg, hbHome]) fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(gitConfig, '');
  return {
    ...env,
    HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: xdg, HB_HOME: hbHome, GIT_CONFIG_GLOBAL: gitConfig, GIT_CONFIG_NOSYSTEM: '1',
    // The runner gives no global identity, so commits a test makes take this one, not the person's (the tests that need a name set it).
    ...IDENTITY,
    HB_TEST_TMP: path.dirname(dir), HB_TEST_REAL_HOME: env.HB_TEST_REAL_HOME || realHome(),
  };
}

function realHome() {
  try { return os.userInfo().homedir; } catch { return os.homedir(); }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  let active;
  try {
    active = activeBuilds(process.env, '.');
  } catch (e) {
    console.error(e.message);
    process.exitCode = 1;
  }
  if (active !== undefined) {
    const root = testRoot(process.env, os.homedir());
    fs.mkdirSync(root, { recursive: true });
    const dir = fs.mkdtempSync(path.join(root, 'run-'));
    try {
      const res = spawnSync(process.execPath, suiteArgs({ cores: os.availableParallelism(), active }), { stdio: 'inherit', env: isolatedEnv(process.env, dir) });
      process.exitCode = exitCodeOf(res);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10 });
    }
  }
}
