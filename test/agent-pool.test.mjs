// DH-2142: the agent pool. A project's agentPool setting caps how many Claude Code and Codex processes work at once,
// per role, across every worktree of the project; the wrapper hb points CLAUDE_BIN_PATH and CODEX_BIN_PATH at takes a
// place before the real executable starts and gives it back when that ends. The agent here is a fake program that says
// when it started and exits with the status written to its input, so no provider is called.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { agentPoolProblem, roleOf } from '../src/agent-pool.mjs';
import { agentPoolEnv } from '../src/node-env.mjs';
import { validate } from '../src/manifest.mjs';

const posixOnly = { skip: process.platform === 'win32' && 'the agent pool is offered on Linux and macOS only' };
const WAIT_MS = 60000;
let seq = 0;
const scratch = (name) => fs.mkdtempSync(path.join(TEST_TMP, `${name}-`));

// The fake agent: prints its arguments and input lines, and exits with N on the input line `exit N` or at end of input.
const AGENT = path.join(scratch('agent'), 'fake-agent');
fs.writeFileSync(AGENT, `#!${process.execPath}
process.stdout.write('started ' + process.argv.slice(2).join(' ') + '\\n');
let text = '';
process.stdin.on('data', (d) => { text += d; const m = text.match(/exit (\\d+)\\n/); if (m) process.exit(Number(m[1])); });
process.stdin.on('end', () => process.exit(0));
`, { mode: 0o755 });

const git = (cwd, ...args) => {
  const r = spawnSync('git', ['-c', 'gc.auto=0', '-c', 'maintenance.auto=false', ...args], { cwd, encoding: 'utf8', windowsHide: true });
  assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
};
// A scratch repository whose hornbook.json holds `pool` (none when undefined); with `worktree` also a second worktree.
function project(pool, { worktree } = {}) {
  const dir = scratch('project');
  git(dir, 'init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(dir, 'hornbook.json'), JSON.stringify({ name: 'scratch', version: '0.0.1', ...(pool && { agentPool: pool }) }));
  git(dir, 'add', '.');
  git(dir, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'init');
  if (!worktree) return [dir];
  const other = path.join(scratch('worktree'), 'wt');
  git(dir, 'worktree', 'add', '-q', '-b', 'other', other);
  return [dir, other];
}

const baseEnv = () => ({ ...process.env, HB_HOME: path.join(TEST_TMP, 'hb-home'), CLAUDE_BIN_PATH: AGENT, CODEX_BIN_PATH: AGENT });
const poolEnv = (dir, workflow, opts = {}) => agentPoolEnv(dir, baseEnv(), { workflow, fastLane: false, artifacts: path.join(TEST_TMP, 'artifacts'), ...opts });

const started = [];
// Starts one agent step through the shim of `provider` in env, as Archon would, with the node identity Archon sets.
function step(env, provider, node, run = `run-${++seq}`) {
  const shim = provider === 'claude' ? env.CLAUDE_BIN_PATH : env.CODEX_BIN_PATH;
  const child = spawn(shim, [node], { env: { ...env, WORKFLOW_ID: run, ARCHON_NODE_EXECUTION: JSON.stringify({ runId: run, path: node }) }, stdio: 'pipe', windowsHide: true });
  const out = { stdout: '', stderr: '' };
  for (const name of ['stdout', 'stderr']) child[name].on('data', (d) => { out[name] += d; child.emit('text'); });
  const exited = new Promise((resolve) => child.once('exit', (code, signal) => resolve({ code, signal })));
  const until = (name, pattern) => new Promise((resolve, reject) => {
    const check = () => { if (pattern.test(out[name])) { clearTimeout(timer); child.off('text', check); resolve(); } };
    const timer = setTimeout(() => { child.off('text', check); reject(new Error(`${node}: no ${pattern} on ${name} within ${WAIT_MS} ms; stdout ${JSON.stringify(out.stdout)}, stderr ${JSON.stringify(out.stderr)}`)); }, WAIT_MS);
    child.on('text', check);
    check();
  });
  const s = { child, out, run, exited, started: () => until('stdout', /^started /m), waiting: () => until('stderr', /hb agent pool: waiting for a/), exit: (n) => child.stdin.write(`exit ${n}\n`) };
  started.push(s);
  return s;
}
test.afterEach(async () => {
  for (const s of started.splice(0)) {
    s.child.stdin.end();
    if (s.child.exitCode === null && s.child.signalCode === null) s.child.kill('SIGTERM');
    await s.exited;
  }
});
const lines = (run) => fs.readFileSync(path.join(TEST_TMP, 'artifacts', run, 'agent-pool.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));

test('pool off: a project without agentPool changes only the Codex launcher in the Archon environment (DH-3063)', () => {
  const [dir] = project(undefined);
  const env = baseEnv();
  const out = agentPoolEnv(dir, env, { workflow: 'hornbook-task', fastLane: () => assert.fail('the lane is not read with the pool off') });
  assert.deepEqual({ ...out, CODEX_BIN_PATH: AGENT }, env);
  assert.match(path.basename(out.CODEX_BIN_PATH), process.platform === 'win32' ? /^hb-agent-codex-[0-9a-f]{12}\.exe$/ : /^hb-agent-codex-[0-9a-f]{12}$/);
  // Without a Codex, or where the launcher cannot be written, the launch keeps what it has; the second says so once.
  const { CODEX_BIN_PATH: _none, ...withoutCodex } = env;
  assert.equal(agentPoolEnv(dir, withoutCodex), withoutCodex);
  const file = path.join(scratch('no-home'), 'file'), warned = [];
  fs.writeFileSync(file, '');
  const blocked = { ...env, HB_HOME: file };
  assert.equal(agentPoolEnv(dir, blocked, { warn: (l) => warned.push(l) }), blocked);
  assert.equal(warned.length, 1);
  assert.match(warned[0], /^hb: warning: .*Codex.*chat list/);
});

test('pool on: the launch points both agent executables at wrapper shims that name the real ones', posixOnly, () => {
  const [dir] = project({ total: 2 });
  const env = poolEnv(dir, 'hornbook-task', { fastLane: () => true });
  for (const key of ['CLAUDE_BIN_PATH', 'CODEX_BIN_PATH']) {
    assert.match(path.basename(env[key]), /^hb-agent-(claude|codex)-[0-9a-f]{12}$/);
    assert.ok(fs.readFileSync(env[key], 'utf8').includes(AGENT), `${key} names the real executable`);
  }
  assert.equal(env.HB_AGENT_POOL_FAST_LANE, '1');
  assert.equal(env.HB_AGENT_POOL_WORKFLOW, 'hornbook-task');
  assert.equal(fs.realpathSync(path.dirname(path.dirname(env.HB_AGENT_POOL_DIR))), fs.realpathSync(path.join(dir, '.git')));
  // A Claude Code executable named only in Archon's own files cannot be wrapped, and Windows keeps the pool off.
  const archonEnvFile = path.join(scratch('archon-home'), '.env');
  fs.writeFileSync(archonEnvFile, 'CLAUDE_BIN_PATH=/opt/claude\n');
  const { CLAUDE_BIN_PATH: _unset, ...withoutClaude } = baseEnv();
  assert.throws(() => agentPoolEnv(dir, withoutClaude, { configFiles: [archonEnvFile] }), /named only in Archon's own files.*CLAUDE_BIN_PATH .*environment that starts hb/);
  // Windows still gets its Codex launcher: a program, since Archon starts Codex there without a shell.
  const warned = [];
  const build = (source, exe) => fs.writeFileSync(exe, source);
  const onWindows = agentPoolEnv(dir, withoutClaude, { platform: 'win32', warn: (l) => warned.push(l), shimOptions: { build } });
  assert.deepEqual({ ...onWindows, CODEX_BIN_PATH: AGENT }, withoutClaude);
  assert.match(path.basename(onWindows.CODEX_BIN_PATH), /^hb-agent-codex-[0-9a-f]{12}\.exe$/);
  assert.equal(fs.existsSync(path.join(path.dirname(onWindows.CODEX_BIN_PATH), 'hb')), false, 'the launcher lies outside the folder on a step\'s PATH');
  assert.equal(warned.length, 1);
  assert.match(warned[0], /not offered on Windows \(win32\)/);
});

test('roles: the default map, a dropped round suffix and the fast lane', () => {
  assert.equal(roleOf('hornbook-task', 'implement', false), 'build');
  assert.equal(roleOf('hornbook-task', 'fix', true), 'small-fix');
  assert.equal(roleOf('hornbook-conflict', 'repair', false), 'build');
  assert.equal(roleOf('hornbook-recheck', 'review', false), 'review');
  assert.equal(roleOf('hornbook-adjudicate', 'propose', true), 'review');
  assert.equal(roleOf('hornbook-judge', 'judge', false), 'review');
  for (const step of ['choose', 'search-1', 'search-2', 'search-3', 'refute']) assert.equal(roleOf('hornbook-tryout', step, false), 'review', step);
  assert.equal(roleOf('hornbook-groom', 'grill-risk-r2', false), 'refine');
  assert.equal(roleOf('hornbook-task', 'review-r3', false), 'review');
  assert.equal(roleOf('hornbook-maintain', 'report', false), 'other');
  assert.equal(roleOf('', 'implement', false), 'other');
});

test('caps: a full role waits across worktrees, a full pool holds every role, and results come back unchanged', posixOnly, async () => {
  const [main, other] = project({ total: 3, roles: { build: 2 } }, { worktree: true });
  const taskA = poolEnv(main, 'hornbook-task');
  const taskB = poolEnv(other, 'hornbook-task');
  const groomB = poolEnv(other, 'hornbook-groom');
  assert.equal(taskA.HB_AGENT_POOL_DIR, taskB.HB_AGENT_POOL_DIR);
  const b1 = step(taskA, 'claude', 'implement');
  const b2 = step(taskB, 'claude', 'fix-r2');
  await Promise.all([b1.started(), b2.started()]);
  // A third place is free, but build holds its two.
  const b3 = step(taskA, 'claude', 'implement-continue');
  await b3.waiting();
  // The build waiter ahead does not hold back a step of another role.
  const g1 = step(groomB, 'codex', 'draft-r1');
  await g1.started();
  const r1 = step(taskB, 'claude', 'review');
  await r1.waiting();
  // A version probe takes no place.
  const probe = spawnSync(taskA.CLAUDE_BIN_PATH, ['--version'], { env: taskA, encoding: 'utf8', input: '', windowsHide: true });
  assert.equal(probe.status, 0);
  assert.match(probe.stdout, /^started --version/);
  assert.doesNotMatch(b3.out.stdout + r1.out.stdout, /started/);
  b1.exit(1);
  assert.deepEqual(await b1.exited, { code: 1, signal: null });
  await b3.started();
  assert.doesNotMatch(r1.out.stdout, /started/, 'the freed place went to the earlier build waiter, so the pool is full again');
  g1.exit(0);
  assert.deepEqual(await g1.exited, { code: 0, signal: null });
  await r1.started();
  assert.match(r1.out.stdout, /^started review\n$/);
  for (const s of [b2, b3, r1]) s.exit(0);
  await Promise.all([b2, b3, r1].map((s) => s.exited));
  const [build] = lines(b1.run), [refine] = lines(g1.run), [review] = lines(r1.run);
  assert.deepEqual({ role: build.role, node: build.node, provider: build.provider, givenBack: build.givenBack }, { role: 'build', node: 'implement', provider: 'claude', givenBack: 'exit 1' });
  assert.deepEqual({ role: refine.role, node: refine.node, provider: refine.provider }, { role: 'refine', node: 'draft', provider: 'codex' });
  assert.equal(review.role, 'review');
  assert.ok(review.waitMs >= 0 && Date.parse(review.taken) <= Date.parse(review.given));
});

test('reclaim: a killed holder gives its place back and a killed waiter never blocks the queue', posixOnly, async () => {
  const [dir] = project({ total: 1 });
  const env = poolEnv(dir, 'hornbook-task');
  const holder = step(env, 'claude', 'implement');
  await holder.started();
  const w1 = step(env, 'claude', 'fix');
  await w1.waiting();
  holder.child.kill('SIGKILL');
  await holder.exited;
  holder.child.stdin.end();
  await w1.started();
  const w2 = step(env, 'claude', 'implement');
  await w2.waiting();
  const w3 = step(env, 'codex', 'fix');
  await w3.waiting();
  w2.child.kill('SIGKILL');
  await w2.exited;
  w1.exit(0);
  await w1.exited;
  await w3.started();
});

test('projects and settings: separate projects keep separate pools, and a bad setting is refused', posixOnly, async () => {
  const [one] = project({ total: 1 });
  const [two] = project({ total: 1 });
  const a = step(poolEnv(one, 'hornbook-task'), 'claude', 'implement');
  const b = step(poolEnv(two, 'hornbook-task'), 'claude', 'implement');
  await Promise.all([a.started(), b.started()]);
  for (const [pool, why] of [[{ total: 0 }, /agentPool\.total must be a whole number from 1 to 64/], [{ total: 2, roles: { other: 1 } }, /agentPool\.roles has unknown role other/]]) {
    const [bad] = project(pool);
    assert.throws(() => poolEnv(bad, 'hornbook-task'), (e) => why.test(e.message) && /nothing launched/.test(e.message));
    assert.throws(() => validate({ name: 'x', version: '0.0.1', components: {}, agentPool: pool }), why);
    assert.match(agentPoolProblem(pool), /^agentPool/);
  }
});

// Archon's Claude provider runs `claude plugin list --json` through CLAUDE_BIN_PATH before every agent step; a helper
// call like that starts no session, so it must not wait for a place (the owner's rejection of 2026-12-14).
function helperCall(env, provider, args) {
  const shim = provider === 'claude' ? env.CLAUDE_BIN_PATH : env.CODEX_BIN_PATH;
  const child = spawn(shim, args, { env: { ...env, WORKFLOW_ID: 'run-helper', ARCHON_NODE_EXECUTION: JSON.stringify({ runId: 'run-helper', path: 'implement' }) }, stdio: 'pipe', windowsHide: true });
  const out = { stdout: '', stderr: '' };
  child.stdout.on('data', (d) => { out.stdout += d; });
  child.stdin.write('exit 3\n');
  return new Promise((resolve) => {
    child.stderr.on('data', (d) => { out.stderr += d; if (/hb agent pool: waiting for a/.test(out.stderr)) { child.kill('SIGKILL'); resolve({ waited: true, ...out }); } });
    child.once('exit', (code) => resolve({ waited: false, code, ...out }));
  });
}

test('caps: helper calls that start no session run straight through while every place is held', posixOnly, async () => {
  const [dir] = project({ total: 1, roles: { build: 1 } });
  const env = poolEnv(dir, 'hornbook-task');
  const holder = step(env, 'claude', 'implement');
  await holder.started();
  const helpers = [['claude', ['plugin', 'list', '--json']], ['claude', ['mcp', 'list']], ['claude', ['config', 'get', 'x']], ['claude', ['doctor']], ['claude', ['update']], ['claude', ['--help']],
    ['codex', ['--version']], ['codex', ['version']], ['codex', ['help']], ['codex', ['login', 'status']], ['codex', ['mcp', 'list']], ['codex', ['features', 'list']]];
  for (const [provider, args] of helpers) {
    const r = await helperCall(env, provider, args);
    assert.deepEqual({ waited: r.waited, code: r.code, stdout: r.stdout }, { waited: false, code: 3, stdout: `started ${args.join(' ')}\n` }, `${provider} ${args.join(' ')}`);
  }
  assert.ok(!fs.existsSync(path.join(TEST_TMP, 'artifacts', 'run-helper')), 'a helper call writes no agent-pool.jsonl line');
  // A session call of the same role still waits.
  const session = step(env, 'claude', 'fix');
  await session.waiting();
  holder.exit(0);
  await session.started();
});
