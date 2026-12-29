import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { builderIdentity } from '../src/build.mjs';
import { writeJson } from '../src/util.mjs';
import { git, task } from './backlog-helpers.mjs';
import { project as profileProject } from './profile-run-fixture.mjs';

export function activation(p, release) {
  writeJson(path.join(p, '.harness/active.json'), { release, builder: builderIdentity() });
  writeJson(path.join(p, '.harness/ledger.json'), { release, files: {}, preexisting: {}, reused: {} });
  git(p, 'add', '.harness/active.json', '.harness/ledger.json');
  git(p, 'commit', '-qm', 'Activate ' + release);
}

// The CLI sees the fixture's subscription, never a real login. Count all Git transfers including the ledger reads.
export function groomCli(p, id, { privateRoute = false } = {}) {
  const root = path.dirname(p);
  const profile = 'claude-subscription';
  const workflow = 'hornbook-groom';
  profileProject({ root, id, workflow, subId: profile });
  activation(p, id);
  const shim = path.join(root, 'auth.cjs');
  fs.writeFileSync(shim, `
const cp = require('node:child_process');
const original = cp.spawnSync;
cp.spawnSync = function spawnSync(file, args, opts) {
  if (file === 'claude' && args.join(' ') === 'auth status') return { status: 0, stdout: '{"loggedIn":true}', stderr: '' };
  if (file === 'codex' && args.join(' ') === 'login status') return { status: 1, stdout: '', stderr: '' };
  return original.call(this, file, args, opts);
};
require('node:module').syncBuiltinESMExports();
`);
  const log = path.join(root, 'git.jsonl');
  const env = { ...process.env, HB_HOME: path.join(root, 'home'), ARCHON_HOME: path.join(root, 'archon'),
    HB_INTEGRATION_BRANCH: undefined, HB_FETCH_WINDOW: '0', HB_TEST_GIT_LOG: log,
    // hb asks the program this names before the one on PATH, and the runner names Node (DH-3065).
    CLAUDE_BIN_PATH: undefined };
  const state = () => [git(p, 'status', '--porcelain', '-b'), git(p, 'show-ref', '--head')];
  return ({ json = false, ok = true } = {}) => {
    fs.writeFileSync(log, '');
    task(p, ['show', 'DH-1', '--json'], { env: { HB_FETCH_WINDOW: '0' } });
    const before = state();
    const args = ['--require', shim, '--import', new URL('./count-git.mjs', import.meta.url).href,
      path.resolve(import.meta.dirname, '../bin/hb.mjs'), 'run', workflow, '--preflight', '--task', 'DH-1',
      '--as', 'claude:coord', '--profile', profile, '--project', p, ...(json ? ['--json'] : [])];
    const { status, stdout, stderr } = spawnSync(process.execPath, args, { cwd: root, encoding: 'utf8', env, windowsHide: true });
    assert.equal(status, ok ? 0 : 1, [status, stdout, stderr].join('\n'));
    assert.deepEqual(state(), before);
    const calls = fs.readFileSync(log, 'utf8').trim().split('\n').map(line => JSON.parse(line).args)
      .filter(args => args.some(a => ['fetch', 'ls-remote', 'push'].includes(a)));
    const report = json ? JSON.parse(stdout) : { lines: stdout.trim().split(/\r?\n/) };
    if (json) assert.equal(report.ok, ok, stdout);
    assert.deepEqual(calls.map(args => args[0]), Array(privateRoute ? 4 : 3).fill('fetch'));
    return report.lines.join('\n');
  };
}
