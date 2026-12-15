// DH-2209: with the agent pool on, a step's wait for a place must not count against Archon's first-output limit
// (ARCHON_CLAUDE_FIRST_EVENT_TIMEOUT_MS). hb gives Archon a limit no wait reaches and hands the real one to the wrapper,
// which counts it from the agent's start. The fake agents are shell scripts, so their own start is quick; a silent one
// reports its start through a file. No assertion reads elapsed time.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { agentPoolEnv } from '../src/node-env.mjs';

const posixOnly = { skip: process.platform === 'win32' && 'the agent pool is offered on Linux and macOS only' };
const KEY = 'ARCHON_CLAUDE_FIRST_EVENT_TIMEOUT_MS';
const HANDED = 'HB_AGENT_POOL_FIRST_OUTPUT_MS';
const WAIT_MS = 60000;
let seq = 0;
const scratch = (name) => fs.mkdtempSync(path.join(TEST_TMP, `${name}-`));
function script(name, body) {
  const file = path.join(scratch('agent'), name);
  fs.writeFileSync(file, `#!/bin/sh\n${body}`, { mode: 0o755 });
  return file;
}
// Holds its place until a line arrives on its input.
const HOLDER = script('holder', 'echo started\nread line\nexit 0\n');
// Writes a long output, the limit it sees and a last piece without a newline just before it exits with 7.
const TALKER = script('talker', `echo "started $*"\necho "limit=$${KEY}"\ni=0\nwhile [ $i -lt 2000 ]; do echo "line $i of the agent's long answer"; i=$((i+1)); done\nprintf last\nexit 7\n`);
const talkerOutput = (node) => `started ${node}\nlimit=5000\n${Array.from({ length: 2000 }, (_, i) => `line ${i} of the agent's long answer\n`).join('')}last`;
// Says through a file that it started, then writes nothing.
const SILENT = script('silent', 'echo "$$" > "$SILENT_STARTED"\nexec sleep 600\n');

function project(pool) {
  const dir = scratch('project');
  const r = spawnSync('git', ['-c', 'gc.auto=0', '-c', 'maintenance.auto=false', 'init', '-q', '-b', 'main'], { cwd: dir, encoding: 'utf8', windowsHide: true });
  assert.equal(r.status, 0, r.stderr);
  fs.writeFileSync(path.join(dir, 'hornbook.json'), JSON.stringify({ name: 'scratch', version: '0.0.1', agentPool: pool }));
  return dir;
}
const poolEnv = (dir, claude, limit) => agentPoolEnv(dir, { ...process.env, HB_HOME: path.join(TEST_TMP, 'hb-home'), CLAUDE_BIN_PATH: claude, [KEY]: String(limit) },
  { workflow: 'hornbook-groom', fastLane: false, artifacts: path.join(TEST_TMP, 'artifacts') });

const started = [];
// Starts one Claude step through the shim, as Archon would.
function step(env, node, extra = {}) {
  const run = `run-first-output-${++seq}`;
  const child = spawn(env.CLAUDE_BIN_PATH, [node], { env: { ...env, ...extra, WORKFLOW_ID: run, ARCHON_NODE_EXECUTION: JSON.stringify({ runId: run, path: node }) }, stdio: 'pipe', windowsHide: true });
  const out = { stdout: '', stderr: '' };
  for (const name of ['stdout', 'stderr']) child[name].on('data', (d) => { out[name] += d; child.emit('text'); });
  const closed = new Promise((resolve) => child.once('close', (code, signal) => resolve({ code, signal })));
  const until = (name, pattern) => new Promise((resolve, reject) => {
    const check = () => { if (pattern.test(out[name])) { clearTimeout(timer); child.off('text', check); resolve(); } };
    const timer = setTimeout(() => { child.off('text', check); reject(new Error(`${node}: no ${pattern} on ${name} within ${WAIT_MS} ms; stdout ${JSON.stringify(out.stdout.slice(0, 300))}, stderr ${JSON.stringify(out.stderr)}`)); }, WAIT_MS);
    child.on('text', check);
    check();
  });
  const s = { child, out, closed, until };
  started.push(s);
  return s;
}
test.afterEach(async () => {
  for (const s of started.splice(0)) {
    s.child.stdin.end();
    if (s.child.exitCode === null && s.child.signalCode === null) s.child.kill('SIGTERM');
    await s.closed;
  }
});
const within = (promise, ms, what) => Promise.race([promise, new Promise((_, reject) => setTimeout(() => reject(new Error(`${what} within ${ms} ms`)), ms).unref())]);

test('pool on: Archon gets a first-output limit no wait reaches, and the wrapper gets the limit hb would give Archon', posixOnly, () => {
  const env = poolEnv(project({ total: 1 }), HOLDER, 1500);
  assert.equal(env[KEY], '2147483647');
  assert.equal(env[HANDED], '1500');
});

test('a step that waits for a place longer than the limit starts its agent once the place frees and ends as the agent ends', posixOnly, async () => {
  const limit = 5000;
  const dir = project({ total: 1 });
  const holder = step(poolEnv(dir, HOLDER, limit), 'grill-risk');
  await holder.until('stdout', /^started\n/);
  const waiter = step(poolEnv(dir, TALKER, limit), 'grill-structure');
  await waiter.until('stderr', /hb agent pool: waiting for a refine place/);
  // The place frees only after the waiter has waited longer than the limit.
  await new Promise((resolve) => setTimeout(resolve, limit + 500));
  holder.child.stdin.write('done\n');
  assert.deepEqual(await holder.closed, { code: 0, signal: null });
  assert.deepEqual(await within(waiter.closed, WAIT_MS, 'the waiting step ended'), { code: 7, signal: null });
  assert.equal(waiter.out.stdout, talkerOutput('grill-structure'), 'the agent sees the limit hb gave and its output arrives whole');
  assert.doesNotMatch(waiter.out.stderr, /within/);
});

test('an agent that starts and writes nothing is stopped after the limit and the step fails with one line naming it', posixOnly, async () => {
  const limit = 1000;
  const marker = path.join(scratch('silent'), 'started');
  const s = step(poolEnv(project({ total: 1 }), SILENT, limit), 'grill-risk', { SILENT_STARTED: marker });
  const { code, signal } = await within(s.closed, limit + 30000, 'the silent agent was not stopped');
  assert.ok(fs.existsSync(marker), `the agent started; stderr ${JSON.stringify(s.out.stderr)}`);
  assert.equal(signal, null);
  assert.notEqual(code, 0);
  assert.equal(s.out.stdout, '');
  const lines = s.out.stderr.split('\n').filter((l) => l.startsWith('hb agent pool:'));
  assert.equal(lines.length, 1, s.out.stderr);
  assert.match(lines[0], /\b1000 ms\b/);
});
