// DH-994: scripts/profile-backlog.mjs runs a command with its git processes counted and prints where the time went.
// Counts only: wall times are unrepeatable under load.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeProject, tmp } from './backlog-helpers.mjs';
import { nodeProgram } from './runtime-fakes.cjs';

const SCRIPT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../scripts/profile-backlog.mjs');
const { project } = makeProject();

// Runs the helper in `folder` with its temporary folder under `temp`, so a left-over hb-profile- folder shows.
function profile(args, { env = {}, temp = tmp() } = {}) {
  const res = spawnSync(process.execPath, [SCRIPT, ...args], { cwd: project, encoding: 'utf8', env: { ...process.env, TMPDIR: temp, TEMP: temp, TMP: temp, ...env }, windowsHide: true });
  return { ...res, temp, json: res.stdout.trim() ? JSON.parse(res.stdout) : null };
}
// The command is Node under both runtimes: the counter reaches it through NODE_OPTIONS.
const node = (code) => [nodeProgram(), '-e', code];

describe('profile-backlog', () => {
  test('a command that starts a known set of git processes is counted by subcommand and as network (AC1)', () => {
    const code = `const { spawnSync } = require('node:child_process');
      for (const args of [['rev-parse', 'HEAD'], ['rev-parse', '--git-dir'], ['status', '-s'], ['ls-remote', 'origin'], ['fetch', '-q', 'origin'], ['fetch', '-q', 'origin']]) spawnSync('git', args, { windowsHide: true });`;
    const res = profile([project, '--', ...node(code)]);
    assert.equal(res.status, 0, res.stderr);
    const { wallMs, loadAverage, git, network, otherMs } = res.json;
    assert.deepEqual(Object.fromEntries(Object.entries(git.subcommands).map(([name, v]) => [name, v.count])), { 'rev-parse': 2, status: 1, 'ls-remote': 1, fetch: 2 });
    assert.equal(git.count, 6);
    assert.equal(network.count, 3);
    assert.equal(git.ms, Object.values(git.subcommands).reduce((t, v) => t + v.ms, 0));
    assert.equal(network.ms, git.subcommands['ls-remote'].ms + git.subcommands.fetch.ms);
    for (const n of [wallMs, loadAverage, git.ms, network.ms, otherMs]) assert.ok(Number.isFinite(n) && n >= 0, JSON.stringify(res.json));
    assert.equal(otherMs, Math.max(0, wallMs - git.ms));
    assert.deepEqual(fs.readdirSync(res.temp), []);
  });

  test('the command runs in the folder with its own exit code, its output on stderr and the counter added to NODE_OPTIONS', () => {
    const code = `console.log(process.cwd() + '|' + process.env.NODE_OPTIONS); process.exit(3);`;
    const res = profile([project, '--', ...node(code)], { env: { NODE_OPTIONS: '--no-warnings' } });
    assert.equal(res.status, 3, res.stderr);
    assert.equal(res.json.git.count, 0);
    assert.equal(res.json.network.count, 0);
    const [cwd, options] = res.stderr.trim().split('|');
    assert.equal(fs.realpathSync(cwd), fs.realpathSync(project));
    assert.match(options, /^--no-warnings --import file:\/\/.*\/test\/count-git\.mjs$/);
    assert.deepEqual(fs.readdirSync(res.temp), []);
  });

  test('a bad call or a command that cannot start fails without output and leaves no folder behind', () => {
    for (const args of [[], [project], [project, 'git'], [path.join(project, 'missing'), '--', 'git']]) {
      const res = profile(args);
      assert.equal(res.status, 2, args.join(' '));
      assert.equal(res.stdout, '');
      assert.match(res.stderr, /usage: node scripts\/profile-backlog\.mjs/);
    }
    const res = profile([project, '--', 'no-such-program-for-hb-profile']);
    assert.equal(res.status, 1);
    assert.equal(res.stdout, '');
    assert.match(res.stderr, /cannot run no-such-program-for-hb-profile/);
    assert.deepEqual(fs.readdirSync(res.temp), []);
  });
});
