// DH-1551: on Windows every Git process a run or host check starts gets core.longpaths=true as a process-scoped setting,
// so repositories a check creates deep in a run worktree inherit it. The platform is injected, so Linux proves it too.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import './temp-root.mjs';
import { longPathsState, withLongPaths } from '../src/git-longpaths.mjs';
import { runGitEnv } from '../src/integrate.mjs';
import { workflowBaseView } from '../src/archon-gitconfig.mjs';
import { printDoctor } from '../src/doctor.mjs';

const ENTRY = { GIT_CONFIG_KEY_2: 'core.longpaths', GIT_CONFIG_VALUE_2: 'true' };
const two = { PATH: '/bin', GIT_CONFIG_COUNT: '2', GIT_CONFIG_KEY_0: 'a.b', GIT_CONFIG_VALUE_0: '1', GIT_CONFIG_KEY_1: 'c.d', GIT_CONFIG_VALUE_1: '2' };

test('on win32 the entry is appended at the next free index and earlier entries are kept', () => {
  assert.deepEqual(withLongPaths(two, 'win32'), { ...two, GIT_CONFIG_COUNT: '3', ...ENTRY });
  assert.deepEqual(withLongPaths({ PATH: '/bin' }, 'win32'), { PATH: '/bin', GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'core.longpaths', GIT_CONFIG_VALUE_0: 'true' });
});

test('an inherited core.longpaths of any value is kept, and other platforms are unchanged', () => {
  const off = { GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'Core.LongPaths', GIT_CONFIG_VALUE_0: 'false' };
  assert.deepEqual(withLongPaths(off, 'win32'), off);
  const param = { GIT_CONFIG_PARAMETERS: "'user.name'='x' 'core.longPaths'='false'" };
  assert.deepEqual(withLongPaths(param, 'win32'), param);
  for (const platform of ['linux', 'darwin']) for (const env of [two, off, {}]) assert.deepEqual(withLongPaths(env, platform), env);
});

test('a nested repository created under the win32 environment reads core.longpaths=true; without it nothing', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hb-longpaths-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const global = path.join(dir, 'empty.gitconfig');
  fs.writeFileSync(global, '');
  const base = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^GIT_CONFIG_(COUNT|KEY_\d+|VALUE_\d+|PARAMETERS)$/.test(k)));
  Object.assign(base, { GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: global });
  // A Node child, as a check would be, starts the Git processes and inherits only its environment.
  const child = `const { execFileSync, spawnSync } = require('node:child_process');
execFileSync('git', ['init', '-q', 'nested'], { windowsHide: true });
const r = spawnSync('git', ['-C', 'nested', 'config', '--get', 'core.longpaths'], { encoding: 'utf8', windowsHide: true });
process.stdout.write(JSON.stringify({ status: r.status, out: r.stdout }));`;
  const read = (env, name) => {
    fs.mkdirSync(path.join(dir, name));
    const r = spawnSync(process.execPath, ['-e', child], { cwd: path.join(dir, name), env, encoding: 'utf8', windowsHide: true });
    assert.equal(r.status, 0, `status ${r.status}\nstdout ${r.stdout}\nstderr ${r.stderr}`);
    return JSON.parse(r.stdout);
  };
  assert.deepEqual(read(withLongPaths(base, 'win32'), 'with'), { status: 0, out: 'true\n' });
  assert.deepEqual(read(base, 'without'), { status: 1, out: '' });
});

test('the shared run environment carries the entry and the base view numbers its includeIf after it', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hb-longpaths-view-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  spawnSync('git', ['init', '-q', dir], { windowsHide: true });
  spawnSync('git', ['-C', dir, 'remote', 'add', 'origin', 'https://example.invalid/repo.git'], { windowsHide: true });
  const runEnv = runGitEnv(dir, 'no-release', two, 'win32');
  assert.equal(runEnv.GIT_CONFIG_COUNT, '3');
  assert.equal(runEnv.GIT_CONFIG_KEY_2, 'core.longpaths');
  assert.deepEqual(runGitEnv(dir, 'no-release', two, 'linux'), two);
  const view = workflowBaseView(dir, { fetchUrl: () => 'file:///private.git' }, 'main', null, runEnv);
  t.after(() => fs.rmSync(view.dir, { recursive: true, force: true }));
  const merged = { ...runEnv, ...view.env };
  assert.equal(merged.GIT_CONFIG_COUNT, '4');
  assert.deepEqual([merged.GIT_CONFIG_KEY_2, merged.GIT_CONFIG_VALUE_2], ['core.longpaths', 'true']);
  assert.match(merged.GIT_CONFIG_KEY_3, /^includeIf\.gitdir:.*\.path$/);
});

test('hb doctor prints one longpaths line on Windows and none for a Linux report', () => {
  const lines = (report) => {
    const out = [];
    const say = console.log;
    console.log = (...a) => out.push(...a.join(' ').split('\n'));
    try { printDoctor({ project: '/p', spend: { unavailable: 'none' }, backlog: { state: 'absent' }, claimReleases: { guidance: '', claims: [] }, components: [], warnings: [], drift: [], ...report }); } finally { console.log = say; }
    return out.filter((l) => l.startsWith('longpaths'));
  };
  assert.deepEqual(longPathsState({}, 'win32-x64'), { source: 'hb', value: 'true' });
  assert.deepEqual(longPathsState({ GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'core.longpaths', GIT_CONFIG_VALUE_0: 'false' }, 'win32'), { source: 'environment', value: 'false' });
  assert.equal(longPathsState({}, 'linux-x64'), null);
  const hb = lines({ longpaths: longPathsState({}, 'win32-x64') });
  assert.equal(hb.length, 1);
  assert.ok(hb[0].startsWith('longpaths: runs get core.longpaths=true'), hb[0]);
  assert.deepEqual(lines({ longpaths: { source: 'environment', value: 'false' } }), ['longpaths: core.longpaths=false from the environment is kept for runs']);
  assert.deepEqual(lines({ longpaths: longPathsState({}, 'linux-x64') }), []);
});
