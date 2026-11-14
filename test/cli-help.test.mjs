import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';

const CLI = path.resolve(import.meta.dirname, '../bin/hb.mjs');
const run = (...args) => spawnSync(process.execPath, [CLI, ...args], { cwd: TEST_TMP, encoding: 'utf8', env: { ...process.env }, windowsHide: true });
const lines = (text) => text.trim().split(/\r?\n/).filter(Boolean);
// A stack trace is a line that begins with the error name or an indented `at` frame naming a source location;
// help text may also wrap onto a line beginning with `at `, so the location is what marks a frame.
const noTrace = (result) => {
  const all = `${result.stdout}\n${result.stderr}`;
  assert.doesNotMatch(all, /ERR_PARSE_ARGS|TypeError|ReferenceError/);
  assert.doesNotMatch(all, /^\s+at\s+.*:\d+:\d+/m);
};

test('hb --help exits 0 and prints the command list without a stack trace', () => {
  const result = run('--help');
  assert.equal(result.status, 0);
  assert.equal(result.stderr, '');
  noTrace(result);
  for (const command of ['init', 'apply', 'build', 'install', 'doctor', 'tools', 'sync', 'run', 'brief', 'version']) {
    assert.match(result.stdout, new RegExp(`^\\s+${command}\\b`, 'm'), command);
  }
  assert.match(result.stdout, /run <workflow> --preflight/);
});

test('hb <command> --help exits 0 and names that command', () => {
  for (const command of ['run', 'doctor', 'tools', 'build', 'apply']) {
    const result = run(command, '--help');
    assert.equal(result.status, 0, command);
    assert.equal(result.stderr, '', command);
    noTrace(result);
    assert.match(result.stdout, new RegExp(`^usage: hb ${command}\\b`), command);
  }
});

test('an unknown option exits 2 with one hb: line naming hb --help, and no stack trace', () => {
  for (const args of [['--nope'], ['run', '--nope']]) {
    const result = run(...args);
    assert.equal(result.status, 2, args.join(' '));
    assert.equal(result.stdout, '', args.join(' '));
    const out = lines(result.stderr);
    assert.equal(out.length, 1, result.stderr);
    assert.match(out[0], /^hb: .*; run: hb --help$/);
    noTrace(result);
  }
});

test('a usage error exits 1 with one hb: line and no stack trace', () => {
  const result = run('diff', 'only-one-release');
  assert.equal(result.status, 1);
  const out = lines(result.stderr);
  assert.equal(out.length, 1, result.stderr);
  assert.match(out[0], /^hb: diff requires two release directories$/);
  noTrace(result);
});

test('an unknown command with --help exits 2 with one line', () => {
  const result = run('nope', '--help');
  assert.equal(result.status, 2);
  assert.equal(lines(result.stderr).length, 1);
  assert.match(result.stderr, /unknown command 'nope'.*hb --help/);
  noTrace(result);
});
