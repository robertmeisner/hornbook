// DH-2354: every Archon workflow process hb starts, and everything it starts, runs 10 niceness steps below hb's own
// priority (capped at 19), so a landing check in hb's own process keeps its share of the processor. Every expected value
// is relative to this file's own starting niceness n, because a later build runs this file inside its lowered Archon.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { TEST_TMP } from './temp-root.mjs';
import { beginTaskAttempt, spawnTaskArchon } from '../src/task-launch.mjs';
import * as archon from '../src/archon.mjs';

const n = os.getPriority();
const lowered = (from) => Math.min(from + 10, 19);
const skip = process.platform === 'win32' ? 'Windows process priority is unchanged' : n >= 19 ? 'this process already runs at niceness 19' : false;

// The fake Archon prints its own niceness and that of a child it starts.
const bin = path.join(TEST_TMP, 'archon');
fs.writeFileSync(bin, '#!/bin/sh\nps -o ni= -p $$\nsh -c \'ps -o ni= -p $$\'\n', { mode: 0o755 });
const project = path.join(TEST_TMP, 'project');
fs.mkdirSync(path.join(project, '.git', 'hb'), { recursive: true });

async function report(child) {
  let out = '';
  child.stdout.on('data', (data) => { out += data; });
  let err = '';
  child.stderr.on('data', (data) => { err += data; });
  const [code] = await once(child, 'close');
  assert.equal(code, 0, `fake Archon exited ${code}: ${err}`);
  return out.trim().split(/\s+/).map(Number);
}

const opts = { cwd: project, env: process.env, engine: '0.19.0' };

test('AC 1: a build started without a launch attempt runs lower, and so does its child', { skip }, async () => {
  assert.deepEqual(await report(spawnTaskArchon(null, bin, ['workflow', 'run', 'hornbook-task', 'DH-1'], opts)), [lowered(n), lowered(n)]);
});

test('AC 1: a build started with a launch attempt runs lower, and so does its child', { skip }, async () => {
  const attempt = beginTaskAttempt(project, 'DH-1', 'hornbook-task', 'DH-1', [], path.join(TEST_TMP, 'launch.log'));
  assert.deepEqual(await report(spawnTaskArchon(attempt, bin, ['workflow', 'run', 'hornbook-task', 'DH-1'], opts)), [lowered(n), lowered(n)]);
});

test('AC 2: a run continued after a coordinator answer runs lower', { skip }, async () => {
  assert.equal(typeof archon.startAnswerProcess, 'function', "hb's answer start function is exported");
  const child = archon.startAnswerProcess(bin, ['workflow', 'answer'], { cwd: project, env: process.env, stdio: ['ignore', 'pipe', 'pipe'] });
  assert.deepEqual(await report(child), [lowered(n), lowered(n)]);
});

test('AC 3: hb itself keeps its niceness after the launches', () => {
  assert.equal(os.getPriority(), n);
});

const helperSkip = skip || (n + 5 >= 19 ? `the helper would start at niceness ${n + 5}, at or past the cap of 19` : false);
test('AC 3: a hb already running lower is lowered further, never raised', { skip: helperSkip }, async () => {
  const helper = path.join(TEST_TMP, 'helper.mjs');
  fs.writeFileSync(helper, `import os from 'node:os';
os.setPriority(os.getPriority() + 5);
const { spawnTaskArchon } = await import(${JSON.stringify(new URL('../src/task-launch.mjs', import.meta.url).href)});
const child = spawnTaskArchon(null, ${JSON.stringify(bin)}, ['workflow', 'run', 'hornbook-task', 'DH-1'], { cwd: process.cwd(), env: process.env, engine: '0.19.0' });
child.stdout.pipe(process.stdout);
child.stderr.pipe(process.stderr);
child.on('close', (code) => { process.exitCode = code; });
`);
  const child = spawn(process.execPath, [helper], { cwd: project, env: process.env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  assert.deepEqual(await report(child), [Math.min(n + 15, 19), Math.min(n + 15, 19)]);
});

test('Windows: a build keeps hb\'s own priority', { skip: process.platform !== 'win32' && 'only Windows keeps the priority unchanged' }, async () => {
  const child = spawnTaskArchon(null, process.execPath, ['-e', 'console.log(require("os").getPriority())'], opts);
  let out = '';
  child.stdout.on('data', (data) => { out += data; });
  assert.equal((await once(child, 'close'))[0], 0);
  assert.equal(Number(out.trim()), n);
});
