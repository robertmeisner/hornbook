// DH-256 and DH-626: what a run's steps are given. hb is a command on their PATH that runs the installation that
// started the run, their agent CLI does not update itself, and a CLI that does not run is named before a run starts.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { agentCliProblem, stepEnv } from '../src/node-env.mjs';

const root = fs.mkdtempSync(path.join(TEST_TMP, 'hb on path '));
const key = Object.keys(process.env).find((k) => k.toUpperCase() === 'PATH') ?? 'PATH';

test('a step finds hb on PATH, ahead of another hb, and it is the installation that started the run', () => {
  // A stand-in CLI in a path with spaces and a quote, and a competing hb later on PATH.
  const cli = path.join(root, "it's here", 'hb.mjs');
  fs.mkdirSync(path.dirname(cli), { recursive: true });
  fs.writeFileSync(cli, 'console.log(JSON.stringify(["launching installation", ...process.argv.slice(2)]));\n');
  const other = path.join(root, 'other');
  fs.mkdirSync(other);
  fs.writeFileSync(path.join(other, 'hb'), '#!/bin/sh\necho competing\n', { mode: 0o755 });
  if (process.platform === 'win32') fs.writeFileSync(path.join(other, 'hb.cmd'), '@echo competing\r\n');
  const base = { ...process.env, HB_HOME: path.join(root, 'home'), [key]: [other, process.env[key]].join(path.delimiter) };
  const env = stepEnv(base, { cli });
  assert.equal(env.DISABLE_AUTOUPDATER, '1');
  // The folder follows the environment it was given, not this process's home.
  assert.notEqual(process.env.HB_HOME, base.HB_HOME);
  assert.ok(env[key].startsWith(path.join(base.HB_HOME, '.hornbook', 'run-bin') + path.sep), env[key]);
  assert.ok(fs.existsSync(path.join(env[key].split(path.delimiter)[0], 'hb')));
  assert.ok(env[key].endsWith(base[key]), 'the PATH the run had stays, after the hb folder');
  const r = spawnSync('hb task show "A 1"', { shell: true, env, encoding: 'utf8', windowsHide: true });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(JSON.parse(r.stdout), ['launching installation', 'task', 'show', 'A 1']);
  // A second launch reuses the same folder and leaves the file as it is.
  assert.equal(stepEnv(base, { cli })[key], env[key]);
});

test('a home that cannot hold the hb folder never stops a run', (t) => {
  // The given home is a file, so no folder can be made under it whatever this process's own home is.
  const file = path.join(root, 'a-file');
  fs.writeFileSync(file, '');
  const said = t.mock.method(console, 'error', () => {});
  const env = stepEnv({ HB_HOME: file, PATH: '/usr/bin' });
  assert.equal(env.PATH, '/usr/bin');
  assert.equal(env.DISABLE_AUTOUPDATER, '1');
  assert.equal(said.mock.calls.length, 1);
  assert.match(said.mock.calls[0].arguments[0], /hb was not put on the PATH .*HB_CLI/);
  assert.ok(fs.statSync(file).isFile(), 'the file is left as it was');
});

const STEPS = [{ node: 'implement', provider: 'claude', model: 'm' }];
// Archon reads no PATH (DH-1626): each check names its executable in CLAUDE_BIN_PATH, with a home and Archon home of its own.
const checkEnv = (extra) => ({ PATH: '/usr/bin:/bin', HOME: path.join(root, 'empty home'), ARCHON_HOME: path.join(root, 'empty archon home'), ...extra });

test('the Claude Code CLI check refuses only a CLI that cannot start or exits non-zero; anything less clear warns and the run starts', () => {
  const target = process.platform === 'win32' ? 'C:\\bin\\claude.exe' : '/bin/claude';
  const check = (version) => {
    const warned = [];
    const problem = agentCliProblem(STEPS, { env: checkEnv({ CLAUDE_BIN_PATH: target }), warn: (line) => warned.push(line), spawn: (cmd, args) => (cmd === target && args[0] === '--version' ? version : assert.fail(`${cmd} must not be started`)) });
    return { problem, warned };
  };
  const cannotStart = check({ status: null, signal: null, error: Object.assign(new Error('spawnSync claude EACCES'), { code: 'EACCES' }), stdout: '', stderr: '' });
  assert.match(cannotStart.problem, /cannot be started \(EACCES\)/);
  assert.match(cannotStart.problem, /nothing launched/);
  assert.match(cannotStart.problem, /npm install -g @anthropic-ai\/claude-code/);
  assert.match(check({ status: 1, signal: null, stdout: '', stderr: 'native binary not installed\n' }).problem, /does not run \(exit status 1: native binary not installed\)/);
  const unclear = [
    { status: null, signal: 'SIGKILL', error: Object.assign(new Error('spawnSync claude ETIMEDOUT'), { code: 'ETIMEDOUT' }), stdout: '', stderr: '' },
    { status: null, signal: 'SIGSEGV', stdout: '', stderr: '' },
    { status: 0, signal: null, stdout: 'hello\n', stderr: '' },
  ];
  for (const answer of unclear) {
    const r = check(answer);
    assert.equal(r.problem, null);
    assert.equal(r.warned.length, 1);
    assert.match(r.warned[0], /^hb: warning: could not confirm that the Claude Code CLI at .* runs \(.+\); the run starts anyway, and if that CLI does not run, every model step of this run fails\. .*Repair it: npm install -g @anthropic-ai\/claude-code/);
  }
  assert.deepEqual(check({ status: 0, signal: null, stdout: '2.1.319 (Claude Code)\n', stderr: '' }), { problem: null, warned: [] });
  // With nothing where Archon looks the run is refused naming CLAUDE_BIN_PATH, and a run with no Claude Code step asks nothing.
  assert.match(agentCliProblem(STEPS, { env: checkEnv(), spawn: () => ({ status: 1, stdout: '', stderr: '' }) }), /CLAUDE_BIN_PATH is not set.*nothing launched/);
  assert.equal(agentCliProblem([{ node: 'x', provider: 'codex', model: 'm' }], { spawn: () => { throw new Error('not asked'); } }), null);
});

test('a <HOME>/.local/bin/claude that links to a file that is gone, as a cut-off update leaves it, refuses the run and says how to repair it', { skip: process.platform === 'win32' }, () => {
  const home = path.join(root, 'dangling home');
  const link = path.join(home, '.local', 'bin', 'claude');
  fs.mkdirSync(path.dirname(link), { recursive: true });
  fs.symlinkSync(path.join(root, 'versions', '2.1.320'), link);
  const env = checkEnv({ HOME: home });
  const problem = agentCliProblem(STEPS, { env, spawn: (cmd) => assert.fail(`${cmd} must not be started`) });
  assert.match(problem, new RegExp(`^the Claude Code CLI at ${link.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} cannot be started \\(it is a link to .*2\\.1\\.320, which does not exist\\), so every model step of this run would fail; nothing launched\\.`));
  assert.match(problem, /Repair it: npm install -g @anthropic-ai\/claude-code/);
  // A link that resolves is probed like any other executable.
  fs.mkdirSync(path.join(root, 'versions'));
  fs.writeFileSync(path.join(root, 'versions', '2.1.320'), '');
  assert.equal(agentCliProblem(STEPS, { env, spawn: (cmd) => (cmd === link ? { status: 0, stdout: '2.1.320 (Claude Code)\n', stderr: '' } : assert.fail(`${cmd} must not be started`)) }), null);
});

test('a failed check is not remembered: a repaired CLI is seen by the next launch of the same process', { skip: process.platform === 'win32' }, () => {
  const claude = path.join(root, 'cli bin', 'claude');
  fs.mkdirSync(path.dirname(claude));
  const env = checkEnv({ CLAUDE_BIN_PATH: claude });
  fs.writeFileSync(claude, '#!/bin/sh\necho "native binary not installed" >&2\nexit 1\n', { mode: 0o755 });
  assert.match(agentCliProblem(STEPS, { env }), /does not run \(exit status 1: native binary not installed\)/);
  assert.match(agentCliProblem(STEPS, { env }), /does not run/, 'asked again, not answered from memory');
  fs.writeFileSync(claude, '#!/bin/sh\necho "2.1.319 (Claude Code)"\n', { mode: 0o755 });
  assert.equal(agentCliProblem(STEPS, { env }), null);
  // A passed probe is remembered for that executable only: another one is still probed.
  const other = path.join(root, 'cli bin', 'other-claude');
  fs.writeFileSync(other, '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  assert.match(agentCliProblem(STEPS, { env: checkEnv({ CLAUDE_BIN_PATH: other }) }), /does not run \(exit status 1\)/);
});
