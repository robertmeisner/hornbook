// DH-2265: with agentPool.continue.codex a pooled Codex agent continues another run's idle conversation of the same
// workflow step, model, effort and account folder. Archon starts Codex as `codex app-server` and asks for a session on its
// standard input (`thread/start`, or `thread/resume` for its own continuation); the wrapper rewrites a start into a fork
// of the newest idle session when it qualifies, so the earlier run's own thread is never written by another run. The agent here is a fake app-server that logs its arguments and every
// request it receives, answers the session request and reports a context size, so no provider is called. Idle time is set
// through the idle record's end time, never by waiting.
import assert from 'node:assert/strict';
import { ChildProcess, spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { agentPoolProblem } from '../src/agent-pool.mjs';
import { codexSession } from '../src/agent-pool-continue.mjs';
import { PassThrough } from 'node:stream';
import { isDeepStrictEqual } from 'node:util';
import { projectIo } from '../src/pump.mjs';
import { agentPoolEnv } from '../src/node-env.mjs';
import { validate } from '../src/manifest.mjs';

const posixOnly = { skip: process.platform === 'win32' && 'the agent pool is offered on Linux and macOS only' };
const WAIT_MS = 60000;
let seq = 0;
const scratch = (name) => fs.mkdtempSync(path.join(TEST_TMP, `${name}-`));
const ARTIFACTS = path.join(TEST_TMP, 'artifacts');
// ThreadForkParams of `codex app-server generate-json-schema` (codex-cli 0.177.3).
const FORK_KEYS = ['approvalPolicy', 'approvalsReviewer', 'attachToSource', 'baseInstructions', 'config', 'cwd', 'developerInstructions', 'ephemeral', 'excludeTurns', 'lastTurnId', 'model', 'modelProvider', 'sandbox', 'serviceTier', 'threadId', 'threadSource'];
const LIMITS = { idleSeconds: 600, contextTokens: 20000 };

// The fake app-server: thread/start and thread/fork make a new thread, thread/resume attaches to the one it names; a
// resume or fork of an unknown thread, or a fork parameter Codex's thread/fork does not take, is answered with an error
// as Codex does. Each thread is a file under CODEX_HOME/threads listing the folders that attached to it, so a test sees
// whose turns a thread would hold. It reports FAKE_CONTEXT tokens for the thread and exits 0 at the end of its input.
// FAKE_REFUSE ([method, 'error' or 'no id']) refuses the requests hb adds to hide a session (DH-3063), never Archon's own.
const CODEX = path.join(scratch('agent'), 'fake-codex');
fs.writeFileSync(CODEX, `#!${process.execPath}
const fs = require('fs');
const path = require('path');
const FORK_KEYS = ${JSON.stringify(FORK_KEYS)};
const log = (x) => fs.appendFileSync(process.env.FAKE_LOG, JSON.stringify(x) + '\\n');
const send = (x) => process.stdout.write(JSON.stringify(x) + '\\n');
log({ argv: process.argv.slice(2) });
const [refuse, how] = JSON.parse(process.env.FAKE_REFUSE ?? '[]');
const added = (m) => ({ initialize: m.params?.capabilities?.experimentalApi, 'thread/start': typeof m.id !== 'number', 'thread/name/set': true, 'thread/fork': m.params?.attachToSource })[m.method];
let rest = '', experimental = false, made = 0;
process.stdin.on('data', (d) => {
  rest += d;
  for (let i; (i = rest.indexOf('\\n')) >= 0; rest = rest.slice(i + 1)) {
    const m = JSON.parse(rest.slice(0, i));
    log({ request: m });
    if (m.method === refuse && added(m)) { send({ id: m.id, ...(how === 'error' ? { error: { code: -32600, message: 'PRIVATE DETAIL' } } : { result: {} }) }); continue; }
    if (m.method === 'initialize') experimental = m.params.capabilities?.experimentalApi === true;
    if (m.params?.attachToSource && !experimental) { send({ id: m.id, error: { code: -32600, message: 'attachToSource requires experimentalApi capability' } }); continue; }
    if (!['thread/start', 'thread/resume', 'thread/fork'].includes(m.method)) { send({ id: m.id, result: {} }); continue; }
    const file = (t) => path.join(process.env.CODEX_HOME, 'threads', t + '.json');
    const bad = m.method === 'thread/fork' && Object.keys(m.params).find((k) => !FORK_KEYS.includes(k));
    if (bad || (m.method !== 'thread/start' && !fs.existsSync(file(m.params.threadId)))) { send({ id: m.id, error: { code: -32600, message: bad ? 'unknown field ' + bad : 'no rollout found for thread id ' + m.params.threadId } }); continue; }
    const id = m.method === 'thread/resume' ? m.params.threadId : 'thread-' + process.pid + '-' + Date.now() + '-' + ++made;
    const thread = fs.existsSync(file(id)) ? JSON.parse(fs.readFileSync(file(id), 'utf8')) : { forkedFrom: m.method === 'thread/fork' ? m.params.threadId : null, folders: [] };
    thread.folders.push(m.params.cwd);
    fs.mkdirSync(path.dirname(file(id)), { recursive: true });
    fs.writeFileSync(file(id), JSON.stringify(thread));
    send({ id: m.id, result: { thread: { id }, model: m.params.model } });
    const n = Number(process.env.FAKE_CONTEXT);
    send({ method: 'thread/tokenUsage/updated', params: { threadId: id, turnId: 't1', tokenUsage: { last: { totalTokens: n, inputTokens: n - 100, cachedInputTokens: 0, outputTokens: 100, reasoningOutputTokens: 0 }, total: { totalTokens: n, inputTokens: n - 100, cachedInputTokens: 0, outputTokens: 100, reasoningOutputTokens: 0 } } } });
  }
});
process.stdin.on('end', () => process.exit(0));
`, { mode: 0o755 });

function project(pool) {
  const dir = scratch('project');
  const r = spawnSync('git', ['-c', 'gc.auto=0', '-c', 'maintenance.auto=false', 'init', '-q', '-b', 'main'], { cwd: dir, encoding: 'utf8', windowsHide: true });
  assert.equal(r.status, 0, r.stderr);
  fs.writeFileSync(path.join(dir, 'hornbook.json'), JSON.stringify({ name: 'scratch', version: '0.0.1', agentPool: pool }));
  return dir;
}
const poolEnv = (dir, workflow = 'hornbook-task') => agentPoolEnv(dir, { ...process.env, HB_HOME: path.join(TEST_TMP, 'hb-home'), CODEX_BIN_PATH: CODEX, CLAUDE_BIN_PATH: CODEX },
  { workflow, fastLane: false, artifacts: ARTIFACTS });
const idleDir = (env) => path.join(env.HB_AGENT_POOL_DIR, 'idle');
const records = (env) => fs.readdirSync(idleDir(env)).sort().map((name) => ({ file: path.join(idleDir(env), name), ...JSON.parse(fs.readFileSync(path.join(idleDir(env), name), 'utf8')) }));
const thread = (id) => JSON.parse(fs.readFileSync(path.join(TEST_TMP, 'codex-home', 'threads', `${id}.json`), 'utf8'));
const parseLine = (l) => { try { return JSON.parse(l); } catch { return null; } };

const ARGV = ['app-server', '-c', 'cli_auth_credentials_store="ephemeral"'];
const startParams = (cwd, effort = 'low') => ({ cwd, sandbox: 'danger-full-access', approvalPolicy: 'never', model: 'gpt-test', config: { model_reasoning_effort: effort, web_search: 'disabled' } });

// Starts one Codex step through the pool's shim as Archon would and writes `requests` (JSON-RPC, one per line) on its
// input; `release` ends the input, so the agent exits 0. Resolves the step's pool line and the fake's log.
function step(env, node, requests, { context = 5000, account, provider = 'codex', argv = ARGV, run = `run-continue-${++seq}`, refuse = [] } = {}) {
  const log = path.join(scratch('log'), 'log.jsonl');
  const child = spawn(provider === 'claude' ? env.CLAUDE_BIN_PATH : env.CODEX_BIN_PATH, argv, {
    env: { ...env, WORKFLOW_ID: run, ARCHON_NODE_EXECUTION: JSON.stringify({ runId: run, path: node }), FAKE_LOG: log, FAKE_CONTEXT: String(context), FAKE_REFUSE: JSON.stringify(refuse), CODEX_HOME: account ?? path.join(TEST_TMP, 'codex-home') },
    stdio: 'pipe', windowsHide: true,
  });
  let stdout = '', stderr = '';
  child.stdout.on('data', (d) => { stdout += d; child.emit('text'); });
  child.stderr.on('data', (d) => { stderr += d; });
  const exited = new Promise((resolve) => child.once('close', (code) => resolve(code)));
  for (const r of requests) child.stdin.write(`${JSON.stringify(r)}\n`);
  // Answered once every request has its reply, so the session is known before the input ends.
  const answered = () => new Promise((resolve, reject) => {
    const check = () => { const replies = stdout.split('\n').map((l) => parseLine(l)?.id); if (requests.every((r) => replies.includes(r.id))) { clearTimeout(timer); child.off('text', check); resolve(); } };
    const timer = setTimeout(() => reject(new Error(`${node}: no answer within ${WAIT_MS} ms; stdout ${JSON.stringify(stdout)}, stderr ${JSON.stringify(stderr)}`)), WAIT_MS);
    child.on('text', check);
    check();
  });
  const release = async () => {
    child.stdin.end();
    assert.equal(await exited, 0, `${node} exits 0; stderr ${JSON.stringify(stderr)}`);
    const read = (f) => fs.readFileSync(f, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    const line = read(path.join(ARTIFACTS, run, 'agent-pool.jsonl')).at(-1);
    const logged = read(log);
    const session = stdout.split('\n').map(parseLine).find((m) => m?.result?.thread)?.result.thread.id;
    return { run, line, argv: logged[0].argv, requests: logged.slice(1).map((l) => l.request), session, stdout, stderr };
  };
  return { run, answered, release, sendTurn() { const request = turn(stdout.split('\n').map(parseLine).find((m) => m?.result?.thread).result.thread.id); requests.push(request); child.stdin.write(JSON.stringify(request) + '\n'); } };
}
const once = async (env, node, requests, opts) => { const s = step(env, node, requests, opts); await s.answered(); return s.release(); };
// Archon's requests as Codex gets them when hb hides the session (DH-3063): the handshake names the experimental API, and
// a fresh start becomes a holder session, its name, and Archon's own request as a fork attached to that holder.
const EXPERIMENTAL = { capabilities: { requestAttestation: false, experimentalApi: true } };
const attached = (request) => ({ ...request, params: { ...request.params, attachToSource: true } });
function assertHidden(got, [init, start, ...later]) {
  const one = (method) => { const all = got.filter((r) => r.method === method); assert.equal(all.length, 1, method); return all[0]; };
  const [first, holder, name, fork] = ['initialize', 'thread/start', 'thread/name/set', 'thread/fork'].map(one);
  assert.deepEqual(first, { ...init, params: EXPERIMENTAL });
  assert.deepEqual(holder, { ...start, id: holder.id });
  assert.equal(typeof holder.id, 'string', 'never one of Archon\'s own request ids');
  assert.deepEqual(fork, attached({ ...start, method: 'thread/fork', params: { ...start.params, threadId: name.params.threadId, excludeTurns: true } }));
  assert.deepEqual(got.filter((r) => ![first, holder, name, fork].includes(r)), later);
  return name.params.threadId;
}
const startReq = (cwd, effort) => [{ id: 0, method: 'initialize', params: {} }, { id: 1, method: 'thread/start', params: startParams(cwd, effort) }];

test('setting: continue takes codex only, with both limits as whole numbers in range', () => {
  const ok = { total: 2, continue: { codex: { idleSeconds: 240, contextTokens: 20000 } } };
  assert.equal(agentPoolProblem(ok), null);
  assert.doesNotThrow(() => validate({ name: 'x', version: '0.0.1', components: {}, agentPool: ok }));
  const refused = [
    [{ claude: { idleSeconds: 240, contextTokens: 20000 } }, /^agentPool\.continue\.claude is refused: .*costs more than a fresh start/],
    [{ pi: { idleSeconds: 240, contextTokens: 20000 } }, /^agentPool\.continue has unknown provider pi; it takes codex only/],
    [{ codex: { idleSeconds: 0, contextTokens: 20000 } }, /^agentPool\.continue\.codex\.idleSeconds must be a whole number from 1 to 3600/],
    [{ codex: { idleSeconds: 240, contextTokens: 2000000 } }, /^agentPool\.continue\.codex\.contextTokens must be a whole number from 1000 to 1000000/],
    [{ codex: { idleSeconds: 240 } }, /^agentPool\.continue\.codex\.contextTokens must be/],
  ];
  for (const [value, why] of refused) {
    assert.match(agentPoolProblem({ total: 2, continue: value }), why);
    assert.throws(() => validate({ name: 'x', version: '0.0.1', components: {}, agentPool: { total: 2, continue: value } }), new RegExp(why.source.slice(1)));
  }
});

test('setting: lessThinking takes S, M or off, and another value is refused with the allowed ones', () => {
  for (const lessThinking of ['S', 'M', 'off']) assert.equal(agentPoolProblem({ total: 2, lessThinking }), null, lessThinking);
  for (const lessThinking of ['L', 's', '', true, null]) {
    assert.match(agentPoolProblem({ total: 2, lessThinking }), /^agentPool\.lessThinking must be "S", "M" or "off"$/);
    assert.throws(() => validate({ name: 'x', version: '0.0.1', components: {}, agentPool: { total: 2, lessThinking } }), /agentPool\.lessThinking must be "S", "M" or "off"/);
  }
});

test('carried: the next implement agent of another run continues the idle session in its own folder', posixOnly, async () => {
  const env = poolEnv(project({ total: 2, continue: { codex: LIMITS } }));
  const first = await once(env, 'implement', startReq('/work/run-a'));
  assert.deepEqual({ start: first.line.start, freshBecause: first.line.freshBecause }, { start: 'fresh', freshBecause: 'no idle session of hornbook-task implement with this model, effort and account folder' });
  const { session } = first;
  const [{ file, end, ...record }] = records(env);
  assert.match(path.basename(file), new RegExp(`^idle-\\d{15}-${session}\\.json$`));
  assert.ok(Number.isInteger(end) && end <= Date.now());
  assert.deepEqual(record, { version: 1, session, workflow: 'hornbook-task', step: 'implement', model: 'gpt-test', effort: 'low', account: path.join(TEST_TMP, 'codex-home'), run: first.run, context: 5000 });
  // A round suffix is dropped: implement-r2 of another run is the same step.
  const second = await once(env, 'implement-r2', startReq('/work/run-b'));
  assert.deepEqual(second.argv, ARGV, 'the command line is unchanged');
  assert.deepEqual(second.requests, [{ ...startReq()[0], params: EXPERIMENTAL },
    attached({ id: 1, method: 'thread/fork', params: { ...startParams('/work/run-b'), threadId: session, excludeTurns: true } })]);
  assert.deepEqual({ start: second.line.start, from: second.line.from, freshBecause: second.line.freshBecause }, { start: 'carried', from: session, freshBecause: undefined });
  assert.deepEqual(thread(second.session), { forkedFrom: session, folders: ['/work/run-b'] });
  // The fork is idle after the second agent; the record it was carried from is gone.
  assert.deepEqual(records(env).map((r) => [r.session, r.run]), [[second.session, second.run]]);
});

test('fresh: another step, an idle time past idleSeconds, a context past contextTokens, another effort or account', posixOnly, async () => {
  const env = poolEnv(project({ total: 2, continue: { codex: LIMITS } }));
  await once(env, 'implement', startReq('/work/a'));
  const review = await once(env, 'review', startReq('/work/b'));
  assert.equal(review.requests[1].method, 'thread/start');
  assert.deepEqual([review.line.start, review.line.freshBecause], ['fresh', 'no idle session of hornbook-task review with this model, effort and account folder']);
  const other = await once(env, 'implement', startReq('/work/c', 'high'));
  assert.match(other.line.freshBecause, /^no idle session of hornbook-task implement/);
  const elsewhere = await once(env, 'implement', startReq('/work/c'), { account: path.join(TEST_TMP, 'other-account') });
  assert.match(elsewhere.line.freshBecause, /^no idle session/);

  // The newest idle implement session ended idleSeconds + 5 s before this agent took its place.
  const { file, ...aged } = records(env).filter((r) => r.step === 'implement' && r.effort === 'low' && r.account === path.join(TEST_TMP, 'codex-home')).at(-1);
  fs.writeFileSync(file, JSON.stringify({ ...aged, end: Date.now() - (LIMITS.idleSeconds + 5) * 1000 }));
  const late = await once(env, 'implement', startReq('/work/d'));
  assert.equal(late.requests[1].method, 'thread/start');
  assert.match(late.line.freshBecause, /^the newest idle session was idle 60\d s, over idleSeconds 600$/);

  // An idle session whose last reported context is over contextTokens.
  const big = poolEnv(project({ total: 2, continue: { codex: LIMITS } }));
  await once(big, 'implement', startReq('/work/e'), { context: 50000 });
  const full = await once(big, 'implement', startReq('/work/f'));
  assert.equal(full.requests[1].method, 'thread/start');
  assert.equal(full.line.freshBecause, 'the newest idle session holds 50000 tokens, over contextTokens 20000');
});

test('one conversation is continued once: two agents of the same step at once leave one carried and one fresh line', posixOnly, async () => {
  const env = poolEnv(project({ total: 3, continue: { codex: LIMITS } }));
  const first = await once(env, 'implement', startReq('/work/a'));
  const { session } = first;
  const both = [step(env, 'implement', startReq('/work/b')), step(env, 'implement', startReq('/work/c'))];
  await Promise.all(both.map((s) => s.answered()));
  const lines = (await Promise.all(both.map((s) => s.release()))).map((r) => r.line);
  assert.deepEqual(lines.map((l) => l.start).sort(), ['carried', 'fresh']);
  assert.equal(lines.find((l) => l.start === 'carried').from, session);
  assert.match(lines.find((l) => l.start === 'fresh').freshBecause, /^(another agent took the newest idle session first|no idle session of hornbook-task implement)/);
});

test('resumed: Archon\'s own continuation passes unchanged and its session is never carried elsewhere', posixOnly, async () => {
  const env = poolEnv(project({ total: 2, continue: { codex: LIMITS } }));
  const first = await once(env, 'implement', startReq('/work/a'));
  const { session } = first;
  const resume = [{ id: 0, method: 'initialize', params: {} }, { id: 1, method: 'thread/resume', params: { threadId: session, cwd: '/work/a', excludeTurns: true } }];
  const own = await once(env, 'implement-continue', resume);
  assert.deepEqual(own.requests, [{ ...resume[0], params: EXPERIMENTAL }, resume[1]]);
  assert.deepEqual(own.argv, ARGV);
  assert.deepEqual([own.line.start, own.line.from, own.line.freshBecause], ['resumed', undefined, undefined]);
  // Its earlier idle record is gone, so the next implement agent cannot take it as well.
  const next = await once(env, 'implement', startReq('/work/b'));
  assert.equal(next.line.start, 'fresh');
});

test('carried, then the owner resumes: the earlier run\'s thread holds only its own turns and the fork stays idle', posixOnly, async () => {
  const env = poolEnv(project({ total: 2, continue: { codex: LIMITS } }));
  const first = await once(env, 'implement', startReq('/work/a'));
  const { session } = first;
  const other = await once(env, 'implement', startReq('/work/b'));
  assert.deepEqual([other.line.start, other.line.from], ['carried', session]);
  // Run A's own next try resumes its thread after run B carried it.
  const resume = [{ id: 0, method: 'initialize', params: {} }, { id: 1, method: 'thread/resume', params: { threadId: session, cwd: '/work/a', excludeTurns: true } }];
  const own = await once(env, 'implement-continue', resume, { run: first.run });
  assert.deepEqual(own.requests, [{ ...resume[0], params: EXPERIMENTAL }, resume[1]]);
  assert.equal(own.line.start, 'resumed');
  assert.deepEqual(thread(session), { forkedFrom: assertHidden(first.requests, startReq('/work/a')), folders: ['/work/a', '/work/a'] });
  assert.deepEqual(thread(other.session), { forkedFrom: session, folders: ['/work/b'] });
  // Both are idle now, each once: run B's fork and run A's thread as its resume left it.
  assert.deepEqual(records(env).map((r) => [r.session, r.run]), [[other.session, other.run], [session, first.run]]);
});

test('lines without the setting: a Codex session starts fresh and the start is named, Claude too', posixOnly, async () => {
  const env = poolEnv(project({ total: 2 }));
  const first = await once(env, 'implement', startReq('/work/a'));
  const second = await once(env, 'implement', startReq('/work/b'));
  assertHidden(second.requests, startReq('/work/b'));
  assert.deepEqual([first.line.start, second.line.start, second.line.freshBecause], ['fresh', 'fresh', undefined]);
  assert.ok(!fs.existsSync(idleDir(env)), 'no idle record is kept without the setting');
  const resumed = await once(env, 'implement', [{ id: 1, method: 'thread/resume', params: { threadId: 'x', cwd: '/work/a' } }]);
  assert.equal(resumed.line.start, 'resumed');
  // Claude Code's start is read from its command line; with the setting on a fresh Claude start names why.
  const on = poolEnv(project({ total: 2, continue: { codex: LIMITS } }));
  const claude = await once(on, 'review', [], { provider: 'claude', argv: ['--resume', 'abc', '-p'] });
  assert.equal(claude.line.start, 'resumed');
  const fresh = await once(on, 'review', [], { provider: 'claude', argv: ['-p'] });
  assert.deepEqual([fresh.line.start, fresh.line.freshBecause], ['fresh', 'agentPool.continue covers Codex only']);
});

// DH-3063: where Codex does not hide a session, the step starts as it did before and one line says the session is listed.
const forkReq = (threadId) => [startReq()[0], { id: 1, method: 'thread/fork', params: { ...startParams('/work/b'), threadId, excludeTurns: true } }];
for (const [what, kind, refuse] of [
  ['the handshake', 'fresh', ['initialize', 'error']],
  ['the holder', 'fresh', ['thread/start', 'error']], ['the holder', 'fresh', ['thread/start', 'no id']],
  ['the holder\'s name', 'fresh', ['thread/name/set', 'error']],
  ['the attached fork', 'fresh', ['thread/fork', 'error']], ['the attached fork', 'fresh', ['thread/fork', 'no id']],
  ['a fork Archon asks for', 'fork', ['thread/fork', 'error']], ['a fork Archon asks for', 'fork', ['thread/fork', 'no id']],
  ['a carried fork', 'carried', ['thread/fork', 'error']], ['a carried fork', 'carried', ['thread/fork', 'no id']],
  ['a start with a setting no fork takes', 'other', []],
]) {
  test(`not hidden: ${what}${refuse.length ? ` is answered with ${refuse[1]}` : ''}, so the original request reaches Codex once and one line names the listed session`, posixOnly, async () => {
    const env = poolEnv(project({ total: 2, ...(kind === 'carried' && { continue: { codex: LIMITS } }) }));
    const first = ['fork', 'carried'].includes(kind) ? await once(env, 'implement', startReq('/work/a')) : null;
    const requests = kind === 'fork' ? forkReq(first.session) : startReq('/work/b');
    if (kind === 'other') requests[1].params.newSetting = true;
    const s = await once(env, 'implement', requests, { refuse });
    const original = kind === 'carried' ? forkReq(first.session)[1] : requests[1];
    assert.equal(s.requests.filter((r) => isDeepStrictEqual(r, original)).length, 1, JSON.stringify(s.requests));
    assert.equal(s.line.start, { fork: 'resumed', carried: 'carried' }[kind] ?? 'fresh');
    const answers = s.stdout.split('\n').map(parseLine).filter((m) => m && 'id' in m);
    assert.deepEqual(answers.map((m) => [m.id, m.error]), [[0, undefined], [1, undefined]], 'Archon gets one good answer to each request');
    assert.deepEqual(thread(s.session).folders, ['/work/b']);
    const said = s.stderr.split('\n').filter(Boolean);
    assert.equal(said.length, 1, s.stderr);
    assert.match(said[0], /^hb: .*chat list/);
    assert.ok(said[0].includes(s.session), said[0]);
    assert.doesNotMatch(said[0], /PRIVATE/);
  });
}

test('a session Codex never saves is left as it is, without a line', posixOnly, async () => {
  const requests = startReq('/work/a');
  requests[1].params.ephemeral = true;
  const s = await once(poolEnv(project({ total: 2 })), 'implement', requests);
  assert.deepEqual(s.requests[1], requests[1]);
  assert.equal(s.stderr, '');
});

const economy = (workflow) => ({ ...poolEnv(project({ total: 3, continue: { codex: LIMITS } }), workflow), HB_AGENT_POOL_ECONOMY: '1' });
const turn = (threadId) => ({ id: 2, method: 'turn/start', params: { threadId, input: [{ type: 'text', text: 'Do this task.' }] } });

test('economy contenders take the older short conversation only once', posixOnly, async () => {
  const env = economy();
  const first = await once(env, 'implement', startReq('/a'));
  const [record] = records(env);
  fs.writeFileSync(path.join(idleDir(env), 'idle-big.json'), JSON.stringify({ ...record, session: 'big', context: 50000 }));
  fs.writeFileSync(record.file, JSON.stringify({ ...record, end: record.end - 1000 }));
  const both = ['/b', '/c'].map((cwd) => step(env, 'implement', startReq(cwd)));
  await Promise.all(both.map((s) => s.answered()));
  const lines = (await Promise.all(both.map((s) => s.release()))).map((s) => s.line);
  assert.deepEqual(lines.map((l) => l.start).sort(), ['carried', 'fresh']);
  assert.equal(lines.find((l) => l.start === 'carried').from, first.session);
});

for (const [workflow, node] of [['task', 'review'], ['recheck', 'review'], ['groom', 'grill-risk'],
  ['groom', 'grill-structure'], ['adjudicate', 'propose'], ['judge', 'judge']]) {
  test(`economy keeps ${workflow} ${node} independent`, posixOnly, async () => {
    const env = economy('hornbook-' + workflow);
    await once(env, node, startReq('/a'));
    const requests = [...startReq('/b'), turn('other')];
    const next = await once(env, node + '-r2', requests);
    assertHidden(next.requests, requests);
    assert.equal(next.line.start, 'fresh');
  });
}

function exchange(changes = {}, params = startParams('/new'), elsewhere = false) {
  const dir = scratch('exchange');
  const key = { workflow: 'hornbook-task', step: 'implement', run: 'new', role: 'build', account: '/account' };
  const now = () => 1000000;
  const record = { version: 1, ...key, run: 'old', model: 'gpt-test', effort: 'low', session: 'original', end: now() - 1000, context: 5000, ...changes };
  fs.mkdirSync(path.join(dir, 'idle'));
  fs.writeFileSync(path.join(dir, 'idle', 'idle-old.json'), JSON.stringify(record));
  const { input, output } = codexSession({ dir: elsewhere ? scratch('other') : dir, key, economy: true, limits: LIMITS, now, takenAt: now() });
  function send(msg, stream = input) {
    const line = JSON.stringify(msg) + '\n';
    stream.write(line.slice(0, 7));
    stream.write(line.slice(7));
    // One read() returns everything buffered on Node 24 and one part on newer versions.
    let text = '';
    for (let part; (part = stream.read()) !== null;) text += part;
    return JSON.parse(text);
  }
  const start = send({ id: 1, method: 'thread/start', params });
  return { start, send, reply: (msg) => send(msg, output) };
}

test('economy requires verified identity, age and size within the project', () => {
  for (const [changes, params, elsewhere] of [
    [{ model: null }, { ...startParams('/new'), model: undefined }], [{ effort: null }, { ...startParams('/new'), config: {} }],
    [{ role: undefined }], [{ role: 'small-fix' }], [{ end: 399999 }], [{ context: null }], [{ context: -1 }],
    [{ account: '/other' }], [{ model: 'other' }], [{ effort: 'high' }], [{ workflow: 'other' }],
    [{ step: 'fix' }], [{ run: 'new' }], [{ run: undefined }], [{}, undefined, true],
  ]) assert.equal(exchange(changes, params, elsewhere).start.method, 'thread/start', JSON.stringify(changes));
});

test('economy adds one notice after the matching fork succeeds', () => {
  const { start, send, reply } = exchange();
  assert.deepEqual(start, { id: 1, method: 'thread/fork', params: { ...startParams('/new'), threadId: 'original', excludeTurns: true } });
  const result = { thread: { id: 'fork' } };
  reply({ id: 9, result });
  assert.deepEqual(send(turn('fork')), turn('fork'));
  reply({ id: 1, result });
  assert.deepEqual(send(turn('other')), turn('other'));
  const first = send(turn('fork'));
  const notice = first.params.input.shift();
  assert.match(notice.text, /Only the current assignment and its permissions apply/);
  assert.deepEqual(first, turn('fork'));
  assert.deepEqual(send(turn('fork')), turn('fork'));
  const failed = exchange();
  failed.reply({ id: 1, error: { code: -32600, message: 'no rollout' } });
  assert.deepEqual(failed.send(turn('fork')), turn('fork'));
});

test('economy wrapper delivers the notice in the existing turn only on carry', posixOnly, async () => {
  const env = economy();
  for (const cwd of ['/a', '/b']) {
    const s = step(env, 'implement', startReq(cwd));
    await s.answered();
    s.sendTurn();
    await s.answered();
    const { requests, session } = await s.release();
    if (cwd === '/a') { assertHidden(requests, [...startReq(cwd), turn(session)]); continue; }
    assert.equal(requests.length, 3);
    assert.match(requests[2].params.input.shift().text, /Only the current assignment/);
    assert.deepEqual(requests[2], turn(session));
  }
});

test('economy cannot borrow a build when the fast-lane lookup fails', posixOnly, async () => {
  const dir = project({ total: 2, continue: { codex: LIMITS } });
  const env = { ...poolEnv(dir), HB_AGENT_POOL_ECONOMY: '1' };
  await once(env, 'implement', startReq('/a'));
  const unknown = agentPoolEnv(dir, { ...env, CODEX_BIN_PATH: CODEX, CLAUDE_BIN_PATH: CODEX },
    { workflow: 'hornbook-task', fastLane: () => null, artifacts: ARTIFACTS });
  assert.equal((await once(unknown, 'implement', startReq('/b'))).line.start, 'fresh');
});

for (const action of ['answer', 'resume']) {
  test(`economy pump keeps reviews fresh after --${action}`, posixOnly, async (t) => {
    const dir = project({ total: 2, continue: { codex: LIMITS } });
    const env = poolEnv(dir);
    await once(env, 'review', startReq('/other'));
    const actor = 'codex:coordinator';
    const io = projectIo(dir, actor, { total: 2 });
    const run = 'continued-' + action;
    let marker;
    t.mock.method(ChildProcess.prototype, 'spawn', function ({ args, envPairs }) {
      assert.deepEqual(args.slice(2), ['run', '--' + action, run, '--as', actor,
        ...(action === 'answer' ? ['--json'] : []), '--project', dir]);
      marker = envPairs.find((pair) => pair.startsWith('HB_AGENT_POOL_ECONOMY='))?.split('=')[1];
      this.stdout = new PassThrough();
      this.stderr = new PassThrough();
      queueMicrotask(() => {
        this.stdout.end('{}');
        this.stderr.end();
        this.emit('exit', 0, null);
        this.emit('close', 0, null);
      });
      return 0;
    }, { times: 1 });
    await io[action](run);
    const continued = { ...env, HB_AGENT_POOL_ECONOMY: marker };
    const review = await once(continued, 'review-r1', startReq('/current'), { run });
    assert.equal(review.line.start, 'fresh');
    assertHidden(review.requests, startReq('/current'));
    const requests = [{ id: 1, method: 'thread/resume', params: { threadId: review.session, cwd: '/current' } }];
    const own = await once(continued, 'review-r2', requests, { run });
    assert.equal(own.line.start, 'resumed');
    assert.deepEqual(own.requests, requests);
  });
}
