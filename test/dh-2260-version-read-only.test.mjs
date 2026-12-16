// DH-2260: checking the version and reading help read hb's identity cache but never write it, outside a project and
// inside one with an active release. Every run gets a fresh HB_HOME and a PATH holding only git, so no other hb runs.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';

const CLI = path.resolve(import.meta.dirname, '../bin/hb.mjs');
const which = spawnSync('git', ['--exec-path'], { encoding: 'utf8', windowsHide: true });
assert.equal(which.status, 0, which.stderr);
const gitBin = path.join(TEST_TMP, 'path');
fs.mkdirSync(gitBin);
fs.symlinkSync(path.join(which.stdout.trim(), 'git'), path.join(gitBin, 'git'));

let n = 0;
const folder = (name) => { const dir = path.join(TEST_TMP, `${name}-${n++}`); fs.mkdirSync(dir, { recursive: true }); return dir; };
const cachePath = (home) => path.join(home, '.hornbook', 'identity-cache.json');

function hb(cwd, home, ...args) {
  const run = spawnSync(process.execPath, [CLI, ...args], { cwd, encoding: 'utf8', windowsHide: true, env: { ...process.env, HB_HOME: home, PATH: gitBin } });
  assert.equal(run.error, undefined);
  assert.equal(run.status, 0, `hb ${args.join(' ')}: ${run.stderr}`);
  return run;
}

test('outside a project, hb --version, hb version and hb --help leave a fresh hb folder without an identity cache', () => {
  const cwd = folder('plain');
  for (const args of [['--version'], ['version'], ['--help']]) {
    const home = folder('home');
    hb(cwd, home, ...args);
    assert.equal(fs.existsSync(cachePath(home)), false, `hb ${args.join(' ')} wrote ${cachePath(home)}`);
  }
});

test('inside a project with an active release, version and help leave a fresh hb folder without an identity cache', () => {
  const cwd = folder('project');
  fs.mkdirSync(path.join(cwd, '.hornbook'));
  fs.writeFileSync(path.join(cwd, '.hornbook', 'active.json'), JSON.stringify({ release: 'hornbook-0.0.1' }));
  for (const args of [['version'], ['version', '--help'], ['help', 'version'], ['run', '--help']]) {
    const home = folder('home');
    hb(cwd, home, ...args);
    assert.equal(fs.existsSync(cachePath(home)), false, `hb ${args.join(' ')} wrote ${cachePath(home)}`);
  }
});

test('an identity cache already there stays byte for byte the same after hb --version and hb version', () => {
  const cwd = folder('plain');
  const home = folder('home');
  fs.mkdirSync(path.dirname(cachePath(home)));
  const seeded = JSON.stringify({ [path.join(TEST_TMP, 'gone')]: { stamp: 'x', identity: { version: '0.0.1' } } }, null, 2);
  fs.writeFileSync(cachePath(home), seeded);
  for (const args of [['--version'], ['version']]) {
    hb(cwd, home, ...args);
    assert.equal(fs.readFileSync(cachePath(home), 'utf8'), seeded, `hb ${args.join(' ')} changed the cache`);
  }
});
