// A test file for test/profile-suite-setup.test.mjs, copied there under a .test.mjs name: it starts git and Node every way
// the profiler must count, and one Node child whose environment drops PATH and NODE_OPTIONS, which it cannot count.
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import path from 'node:path';
import test from 'node:test';

const child = path.join(import.meta.dirname, 'child.mjs');
const exit = (p) => new Promise((resolve, reject) => { p.once('error', reject); p.once('exit', resolve); });

test('starts git and Node every way', async () => {
  assert.match(execFileSync('git', ['version'], { encoding: 'utf8', windowsHide: true }), /git version/);
  const git = process.platform === 'win32' ? 'git.exe' : 'git';
  assert.equal(spawnSync(git, ['-C', import.meta.dirname, '-c', 'core.quotePath=false', 'hash-object', '--stdin'], { input: 'x', windowsHide: true }).status, 0);
  assert.equal(await exit(spawn('git', ['check-ref-format', 'refs/heads/x'], { stdio: 'ignore', windowsHide: true })), 0);
  assert.equal(spawnSync(process.execPath, ['-e', "require('node:child_process').execFileSync('git', ['stripspace'], { input: 'a', windowsHide: true })"], { windowsHide: true }).status, 0);
  assert.equal(spawnSync(process.execPath, [child], { windowsHide: true }).status, 0);
  assert.equal(await exit(spawn(process.execPath, [child], { stdio: 'ignore', windowsHide: true })), 0);
  assert.equal(spawnSync(process.execPath, ['-e', '0'], { env: {}, windowsHide: true }).status, 0);
});

test('a second test', () => {});
