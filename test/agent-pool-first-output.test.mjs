// DH-2209: with the agent pool on, a step's wait for a place must not count against Archon's first-output limit
// (ARCHON_CLAUDE_FIRST_EVENT_TIMEOUT_MS). hb gives Archon a limit no wait reaches and hands the real one to the wrapper,
// which counts it from the agent's start. The fake agents are shell scripts, so their own start is quick; a silent one
// reports its start through a file. No assertion reads elapsed time.
// DH-3157: Archon also gives up on a first request (`initialize`) nobody answers and on a step without activity. So a
// Claude step whose input begins with that request has its program running while it waits: the answer passes at once,
// the prompt only with the place, and Archon gets a sign of activity, here on an injected clock.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { processStart } from '../components/backlog/lib/heavy-checks.mjs';
import { placeForClaude } from '../src/agent-pool-wait.mjs';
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
// Stands in for Claude Code's stream of JSON lines: says through a file that it started, answers its first line, then
// shows every input byte it gets on its output and exits with 7 at the end of its input. AGENT_MODE makes it say nothing
// (silent), exit with 9 after its first answer (leaves) or ignore SIGTERM (deaf).
const CLAUDE = script('claude', `echo "$$" > "$AGENT_DIR/pid"
[ "$AGENT_MODE" = deaf ] && trap '' TERM
[ "$AGENT_MODE" = silent ] && exec sleep 600
read -r first
printf '%s\\n' "$first" > "$AGENT_DIR/received"
echo '{"type":"control_response","response":{"subtype":"success","request_id":"req-1","response":{}}}'
[ "$AGENT_MODE" = leaves ] && exit 9
tee -a "$AGENT_DIR/received"
exit 7
`);
const line = (value) => `${JSON.stringify(value)}\n`;
const INITIALIZE = line({ request_id: 'req-1', type: 'control_request', request: { subtype: 'initialize', settings: { model: 'm' } } });
const STATUS = line({ request_id: 'req-2', type: 'control_request', request: { subtype: 'mcp_status' } });
const PROMPT = line({ type: 'user', message: { role: 'user', content: 'the prompt' } });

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
  const s = { child, out, run, closed, until };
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

const poolFiles = (env, kind) => fs.readdirSync(env.HB_AGENT_POOL_DIR).filter((name) => name.startsWith(`${kind}-`));
const poolLine = (s) => path.join(TEST_TMP, 'artifacts', s.run, 'agent-pool.jsonl');
const gone = (pid) => { try { process.kill(pid, 0); return false; } catch (e) { return e.code === 'ESRCH'; } };
// A holder in the only place and a stand-in for Claude Code that waits behind it, with `input` already sent.
async function waitingClaude(input, { mode = '', limit = 60000 } = {}) {
  const dir = project({ total: 1 });
  const holder = step(poolEnv(dir, HOLDER, limit), 'grill-risk');
  await holder.until('stdout', /^started\n/);
  const env = poolEnv(dir, CLAUDE, limit);
  const files = scratch('claude-says');
  const s = step(env, 'grill-structure', { AGENT_DIR: files, AGENT_MODE: mode });
  s.child.stdin.write(input);
  await s.until('stderr', /hb agent pool: waiting for a refine place/);
  const read = (name) => fs.readFileSync(path.join(files, name), 'utf8');
  return { holder, env, s, read, answered: () => within(s.until('stdout', /"control_response"/), 10000, 'no answer to the first request while the place was taken') };
}
// The step left the queue and never took a place: the holder's is the only one, and no line says otherwise.
function assertLeftTheQueue({ env, s }) {
  assert.deepEqual(poolFiles(env, 'wait'), []);
  assert.equal(poolFiles(env, 'place').length, 1);
  assert.equal(fs.existsSync(poolLine(s)), false, 'no place was taken, so no line');
}

test('a waiting Claude step gets the answer to its first request, and its prompt reaches the program only with a place', posixOnly, async () => {
  const w = await waitingClaude(INITIALIZE);
  await w.answered();
  // The request behind the prompt arrives, so the prompt before it was held back.
  w.s.child.stdin.end(PROMPT + STATUS);
  await w.s.until('stdout', /mcp_status/);
  assert.equal(w.read('received'), INITIALIZE + STATUS);
  assert.equal(poolFiles(w.env, 'place').length, 1);
  assert.equal(poolFiles(w.env, 'wait').length, 1, 'a program that only waits counts as a waiter');
  const freed = Date.now();
  w.holder.child.stdin.write('done\n');
  assert.deepEqual(await within(w.s.closed, WAIT_MS, 'the step did not end'), { code: 7, signal: null });
  assert.equal(w.read('received'), INITIALIZE + STATUS + PROMPT);
  const record = JSON.parse(fs.readFileSync(poolLine(w.s), 'utf8'));
  assert.equal(record.givenBack, 'exit 7');
  assert.ok(Date.parse(record.taken) >= freed, 'taken is the moment the step got its place, not the start of its program');
  assert.ok(Date.parse(record.taken) - record.waitMs <= freed, 'waitMs is the time before it');
});

test('a waiting Claude step that is cancelled leaves no program, no waiting file and no line', posixOnly, async () => {
  // A program that ignores the signal ends by itself, because its input ends without a prompt.
  for (const [mode, end] of [['', { code: null, signal: 'SIGTERM' }], ['deaf', { code: 7, signal: null }]]) {
    const w = await waitingClaude(INITIALIZE + PROMPT, { mode });
    await w.answered();
    w.s.child.kill('SIGTERM');
    assert.deepEqual(await within(w.s.closed, 10000, 'the cancelled step did not end'), end);
    assert.ok(gone(Number(w.read('pid'))), 'the program is gone');
    assert.equal(w.read('received'), INITIALIZE);
    assertLeftTheQueue(w);
  }
});

test('a waiting Claude step whose program ends by itself ends with that status', posixOnly, async () => {
  const w = await waitingClaude(INITIALIZE, { mode: 'leaves' });
  assert.deepEqual(await within(w.s.closed, 10000, 'the step went on waiting for a program that ended'), { code: 9, signal: null });
  assertLeftTheQueue(w);
});

test('a waiting Claude step whose program never answers is stopped after the first-output limit', posixOnly, async () => {
  const w = await waitingClaude(INITIALIZE, { mode: 'silent', limit: 1000 });
  assert.deepEqual(await within(w.s.closed, 10000, 'the step went on waiting for a silent program'), { code: 1, signal: null });
  assert.equal(w.s.out.stderr.match(/wrote nothing on its standard output within 1000 ms/g)?.length, 1, w.s.out.stderr);
  assert.ok(gone(Number(w.read('pid'))), 'the program is gone');
  assertLeftTheQueue(w);
});

// Waits in this process on an injected clock behind a place that is taken. `at` holds what happens at each minute, given
// the fake program's output and a function that frees the place. Resolves with the result, the minute the program was
// launched and what Archon saw: each whole line with the minute it was complete.
async function waitOnClock(input, at) {
  const dir = scratch('pool'), record = { version: 1, pid: process.pid, start: processStart(process.pid), role: 'refine' };
  const place = path.join(dir, 'place-1.json');
  fs.writeFileSync(place, JSON.stringify(record));
  const stdin = new PassThrough(), program = new PassThrough(), seen = [];
  let minute = 0, launched = null, text = '';
  const launch = ({ output = [new PassThrough()] }) => {
    launched = minute;
    program.pipe(output[0]).on('data', (d) => {
      const lines = (text + d).split('\n');
      text = lines.pop();
      for (const l of lines) seen.push({ minute, ...JSON.parse(l) });
    });
    return 'the program';
  };
  const settle = () => new Promise((resolve) => setImmediate(resolve));
  const sleep = async () => { minute++; at[minute]?.(program, () => fs.rmSync(place)); await settle(); };
  stdin.write(input);
  await settle();
  const result = await placeForClaude(dir, { total: 1 }, record, launch, { stdin, sleep, now: () => minute * 60000, stderr: { write() {} } });
  assert.deepEqual(result, { place, program: 'the program' });
  return { launched, seen, program, settle };
}

test('a Claude call that sends its prompt first starts its program with the place and gets the prompt whole', posixOnly, async () => {
  assert.equal((await waitOnClock(PROMPT, { 3: (_program, free) => free() })).launched, 3, 'the program waits for the place');
  const input = `${PROMPT}${line({ type: 'user', message: { role: 'user', content: 'x'.repeat(200000) } })}a last line without its end`;
  const w = await waitingClaude(input);
  w.s.child.stdin.end();
  await within(new Promise((resolve) => w.s.child.stdin.once('finish', resolve)), 10000, 'the wrapper did not read its input');
  w.holder.child.stdin.write('done\n');
  assert.deepEqual(await within(w.s.closed, WAIT_MS, 'the step did not end'), { code: 7, signal: null });
  assert.equal(w.read('received'), input);
});

test('a wait of more than 30 minutes gives Archon a sign of activity, never before the first answer, inside a line or with the place', posixOnly, async () => {
  // A sign is due every 5 minutes.
  const { launched, seen, program, settle } = await waitOnClock(INITIALIZE, {
    1: (p) => p.write(line({ type: 'before the answer' })),
    7: (p) => p.write(line({ type: 'control_response' })),
    14: (p) => p.write('{"type":"written in '),
    17: (p) => p.write('two parts"}\n'),
    34: (p) => p.write('{"type":"ended with '),
    36: (_program, free) => free(),
  });
  program.write('the place"}\n');
  await settle();
  assert.ok(launched < 36, 'the program runs while the step waits');
  const sign = (when) => [when, 'task_progress'];
  assert.deepEqual(seen.map((m) => [m.minute, m.subtype ?? m.type]), [
    [1, 'before the answer'], [7, 'control_response'], [10, 'task_started'], sign(10), [17, 'written in two parts'], sign(17), sign(20), sign(25), sign(30), [36, 'ended with the place'],
  ]);
  // Archon's Claude provider counts a progress message as plain activity only for a task announced as ambient.
  const signs = seen.filter((m) => m.type === 'system');
  assert.equal(signs[0].ambient, true);
  assert.ok(signs[0].task_id && signs.every((m) => m.task_id === signs[0].task_id));
});
