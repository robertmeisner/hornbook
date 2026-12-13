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
  for (const command of ['init', 'apply', 'build', 'install', 'doctor', 'tools', 'sync', 'run', 'brief', 'metrics', 'version']) {
    assert.match(result.stdout, new RegExp(`^\\s+${command}\\b`, 'm'), command);
  }
  assert.match(result.stdout, /run <workflow> --preflight/);
});

test('hb <command> --help exits 0 and names that command', () => {
  for (const command of ['run', 'doctor', 'tools', 'build', 'apply', 'metrics']) {
    const result = run(command, '--help');
    assert.equal(result.status, 0, command);
    assert.equal(result.stderr, '', command);
    noTrace(result);
    assert.match(result.stdout, new RegExp(`^usage: hb ${command}\\b`), command);
  }
  const metrics = run('metrics', '--help').stdout;
  for (const flag of ['--change <release:ID|optimisation:O<n>|date:UTC-date-or-timestamp>', '--window-days <n>']) assert.ok(metrics.includes(flag), flag);
});

test('hb help run shows a required subject for recheck and an optional subject for adjudicate', () => {
  const result = run('help', 'run');
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /^  run hornbook-adjudicate --task ID \[--subject task\|code\] --as host:name\r?$/m);
  assert.match(result.stdout, /^  run hornbook-recheck --task ID --subject task\|code \[--head SHA\] --as host:name\r?$/m);
});

test('hb run with a positional task ID still honors global --version', () => {
  const version = run('--version');
  assert.equal(version.status, 0, version.stderr);
  for (const mode of [['--preflight'], []]) {
    const result = run('run', 'hornbook-task', 'APP-7', ...mode, '--version');
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.equal(result.stdout, version.stdout);
    assert.doesNotMatch(result.stdout + result.stderr, /cannot identify the project Git common directory/);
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

test('metrics options are rejected before other commands dispatch', () => {
  for (const [command, option, value] of [['help', '--by', 'day'], ['version', '--until', '2026-11-04'], ['help', '--change', 'date:2026-11-04'], ['version', '--window-days', '3']]) {
    const result = run(command, option, value);
    assert.equal(result.status, 2);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, new RegExp(`unknown option '${option}'`));
  }
});
