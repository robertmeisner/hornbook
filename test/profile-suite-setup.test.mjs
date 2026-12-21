// DH-2293: scripts/profile-suite-setup.mjs counts git and Node processes however a test starts them, per test file,
// with the file's test counts, and names a child it cannot count. The fixture runs through the real test runner.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { defaultSample, gitSubcommand, isWindowsGit, profile } from '../scripts/profile-suite-setup.mjs';

const FIXTURE = path.join(import.meta.dirname, 'fixtures/profile-suite-setup');

test('counts git and Node by every start route, per test file, and names what it cannot count', () => {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'profile starts '));
  const file = path.join(dir, 'starts.test.mjs');
  fs.copyFileSync(path.join(FIXTURE, 'starts.mjs'), file);
  fs.copyFileSync(path.join(FIXTURE, 'child.mjs'), path.join(dir, 'child.mjs'));
  let output = '';
  // A nested run takes a test root of its own and no heavy-check slot (docs/testing.md, "Nested test runs").
  const env = { ...process.env, HB_TEST_TMP: path.join(dir, 'tmp'), HB_HEAVY_CHECKS: '0' };
  const before = { ...env };
  const out = profile(['--files', file], { env, stderr: { write: (t) => { output += t; } } });
  assert.deepEqual(env, before);
  const row = out.files[file];
  for (const kind of ['git', 'node']) assert.equal(out.total[kind].count, row[kind].count + out.unattributed[kind].count);
  assert.ok(row, output);
  assert.deepEqual({ tests: row.tests, pass: row.pass, fail: row.fail }, { tests: 2, pass: 2, fail: 0 }, output);
  assert.deepEqual(row.git, { count: 4, subcommands: { 'check-ref-format': 1, 'hash-object': 1, stripspace: 1, version: 1 } });
  assert.deepEqual(row.node, { count: 4, scripts: { '…/child.mjs': 2, '(eval)': 1, '(test file)': 1 } });
  assert.deepEqual(out.sample.files, [file]);
  assert.equal(out.total.tests, 2);
  assert.equal(typeof row.loadStart, 'number');
  assert.ok(out.uncounted.some((u) => u.command === path.basename(process.execPath) && u.starts === 1 && u.kinds.join() === 'git,node'), JSON.stringify(out.uncounted));
});

test('the default sample is every 20th suite file in sorted order', () => {
  const sample = defaultSample();
  const eligible = fs.globSync('test/**/*.test.mjs', { cwd: path.join(import.meta.dirname, '..') })
    .map((file) => file.replaceAll('\\', '/')).filter((file) => !/(^|\/)(node_modules\/|\.)/.test(file)).sort();
  assert.deepEqual(sample, eligible.filter((_, index) => index % 20 === 0));
  assert.ok(sample.length >= 40, `${sample.length}`);
  assert.deepEqual(sample, [...sample].sort());
  assert.ok(sample.every((f) => /^test\/.*\.test\.mjs$/.test(f)));
});

test('missing Git is diagnosed before running the fixture', () => {
  const env = { PATH: fs.mkdtempSync(path.join(TEST_TMP, 'empty-')) };
  assert.throws(() => profile(['--files', path.join(FIXTURE, 'starts.mjs')], { env }), /git is not on PATH/);
});

test('Windows discovers git.exe in a spaced Path entry', (t) => {
  const scratch = fs.mkdtempSync(path.join(TEST_TMP, 'scratch space '));
  t.mock.method(os, 'tmpdir', () => scratch);
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'Git bin '));
  fs.writeFileSync(path.join(dir, 'git.exe'), '', { mode: 0o755 });
  const from = path.join(TEST_TMP, 'sample.json');
  fs.writeFileSync(from, JSON.stringify({ sample: { files: [] } }));
  const env = { Path: `${TEST_TMP};${dir}` };
  const before = { ...env };
  const run = () => profile(['--files-from', from], { env, platform: 'win32' });
  assert.doesNotThrow(run);
  assert.deepEqual(fs.readdirSync(scratch), []);
  const mkdir = t.mock.method(fs, 'mkdirSync', () => { throw new Error('log creation failed'); });
  assert.throws(run, /log creation failed/);
  mkdir.mock.restore();
  assert.deepEqual(env, before);
  assert.deepEqual(fs.readdirSync(scratch), []);

  const selected = path.join(dir, 'git.exe');
  for (const command of ['git', 'git.exe', 'GIT.EXE', selected]) {
    assert.equal(isWindowsGit(selected, command, env, scratch), true, command);
  }
  assert.equal(isWindowsGit(selected, 'other.exe', env, scratch), false);
  fs.writeFileSync(path.join(scratch, 'git.exe'), '', { mode: 0o755 });
  assert.equal(isWindowsGit(selected, 'git', env, scratch), false);
  assert.equal(isWindowsGit(selected, 'git.exe', { PATH: scratch }, TEST_TMP), false);
  assert.equal(isWindowsGit(selected, selected, { PATH: scratch }, scratch), true);
  assert.equal(gitSubcommand(['-C', 'some dir', '-c', 'key=value', '--no-pager', 'status']), 'status');
});
