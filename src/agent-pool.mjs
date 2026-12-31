// The agent pool (DH-2142): a project's fixed number of places in which Claude Code and Codex processes may work at once,
// with an optional cap per role. hb points CLAUDE_BIN_PATH and CODEX_BIN_PATH of the Archon process at wrapper shims
// (`hb __agent-pool <provider> <real> ...`); the wrapper takes a place before the agent gets any work and gives it back
// when that process ends. The real executable starts with the place, except a Claude Code whose input begins with
// Archon's first request: that one starts at once and waits without its prompt (agent-pool-wait.mjs). The places sit
// under <git common dir>/hb/agent-pool/, so all worktrees share them, and a place or a waiter whose process is gone is
// reclaimed by the next waiter. Node built-ins and a few small helpers only: the wrapper starts once per agent process.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { processStart, withSlotGuard } from '../components/backlog/lib/heavy-checks.mjs';
import { argsResume, codexAccount, codexSession, continueProblem } from './agent-pool-continue.mjs';

export const POOL_ROLES = ['build', 'small-fix', 'review', 'refine'];
export const POOL_ENV = {
  economy: 'HB_AGENT_POOL_ECONOMY', setting: 'HB_AGENT_POOL', dir: 'HB_AGENT_POOL_DIR', workflow: 'HB_AGENT_POOL_WORKFLOW',
  fastLane: 'HB_AGENT_POOL_FAST_LANE', artifacts: 'HB_AGENT_POOL_ARTIFACTS', firstOutput: 'HB_AGENT_POOL_FIRST_OUTPUT_MS',
};
// Archon's first-output limit for a Claude step, and the largest delay a timer takes (a larger one fires at once).
export const FIRST_OUTPUT = 'ARCHON_CLAUDE_FIRST_EVENT_TIMEOUT_MS';
export const MAX_TIMER_MS = 2147483647;
const KILL_GRACE_MS = 5000;
export const POLL_MS = 200;
export const REPORT_MS = 5 * 60 * 1000;

// The largest size class whose economy builds start one thinking level lower (DH-2925, src/economy-savings.mjs).
const LESS_THINKING = ['S', 'M', 'off'];

// Why an agentPool value is refused, or null. Each message names agentPool.
export function agentPoolProblem(value) {
  if (value === undefined) return null;
  if (!value || typeof value !== 'object' || Array.isArray(value)) return 'agentPool must be an object such as { "total": 5, "roles": { "build": 2 } }';
  const extra = Object.keys(value).filter((k) => !['total', 'roles', 'continue', 'lessThinking'].includes(k));
  if (extra.length) return `agentPool has unknown key ${extra[0]}; it takes total, roles, continue and lessThinking`;
  const { total, roles } = value;
  if (!Number.isInteger(total) || total < 1 || total > 64) return 'agentPool.total must be a whole number from 1 to 64';
  const carry = continueProblem(value.continue);
  if (carry) return carry;
  if (value.lessThinking !== undefined && !LESS_THINKING.includes(value.lessThinking)) return 'agentPool.lessThinking must be "S", "M" or "off"';
  if (roles === undefined) return null;
  if (!roles || typeof roles !== 'object' || Array.isArray(roles)) return 'agentPool.roles must be an object of role to number';
  for (const [role, n] of Object.entries(roles)) {
    if (!POOL_ROLES.includes(role)) return `agentPool.roles has unknown role ${role}; the roles are ${POOL_ROLES.join(', ')}`;
    if (!Number.isInteger(n) || n < 1 || n > total) return `agentPool.roles.${role} must be a whole number from 1 to total (${total})`;
  }
  return null;
}

// The default role map. A build step of a fast-lane task is a small fix; an unknown workflow or node is `other`.
const BUILD = { 'hornbook-task': ['implement', 'implement-continue', 'fix'], 'hornbook-conflict': ['resolve', 'repair'] };
const REVIEW = { 'hornbook-task': ['review'], 'hornbook-recheck': ['review'], 'hornbook-adjudicate': ['propose'], 'hornbook-judge': ['judge'],
  'hornbook-tryout': ['choose', 'search-1', 'search-2', 'search-3', 'refute'] };
export function roleOf(workflow, node, fastLane) {
  if (!workflow || !node) return 'other';
  const step = node.replace(/-r\d+$/, '');
  if (BUILD[workflow]?.includes(step)) return fastLane ? 'small-fix' : 'build';
  if (REVIEW[workflow]?.includes(step)) return 'review';
  return workflow === 'hornbook-groom' ? 'refine' : 'other';
}

const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code !== 'ESRCH'; } };
// A record's process is gone when its pid is not alive, or on Linux when that pid now has another start time. Off Linux
// there is no start time, so liveness alone decides. shortcut: a reused pid off Linux keeps a place, upgrade if seen.
export function recordGone(record) {
  if (!Number.isInteger(record?.pid) || record.pid <= 0) return true;
  if (!alive(record.pid)) return true;
  if (!Number.isFinite(record.start)) return false;
  const now = processStart(record.pid);
  return Number.isFinite(now) && now !== record.start;
}

const readRecord = (file) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } };
function writeNew(file, record) {
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(record));
  try { fs.linkSync(tmp, file); } finally { fs.rmSync(tmp, { force: true }); }
}

// One look at the pool under its guard: reclaim places and drop waiters whose process is gone, then serve waiters in
// arrival order across roles. A freed place goes to the earliest waiter whose own role still has room; a waiter held
// back by its role cap is skipped and never blocks later waiters. Returns the place file taken for `me`, or false when it
// must wait (also when another process holds the guard). shortcut: a guard left by a process killed inside this short
// section is reclaimed on Linux only (heavy-checks.mjs), upgrade if seen elsewhere.
export function tryTake(dir, setting, me, log = () => {}) {
  return withSlotGuard(path.join(dir, 'queue'), () => {
    const places = [], waiters = [];
    for (const name of fs.readdirSync(dir).sort()) {
      const kind = /^place-\d+\.json$/.test(name) ? places : /^wait-.+\.json$/.test(name) ? waiters : null;
      if (!kind) continue;
      const file = path.join(dir, name);
      const record = readRecord(file);
      // Records are written whole (writeNew), so one that cannot be read is damaged and counts as gone.
      if (!record || recordGone(record)) {
        fs.rmSync(file, { force: true });
        if (kind === places) log(`reclaimed ${name} of process ${record?.pid ?? 'unknown'} (run ${record?.run ?? 'unknown'}, ${record?.role ?? 'unknown'})`);
        continue;
      }
      kind.push({ name, role: record.role });
    }
    const held = {};
    for (const p of places) held[p.role] = (held[p.role] ?? 0) + 1;
    let free = setting.total - places.length;
    for (const w of waiters) {
      if (free <= 0) return false;
      const cap = setting.roles?.[w.role];
      if (cap !== undefined && (held[w.role] ?? 0) >= cap) continue;
      if (w.name === me.wait) {
        const used = new Set(places.map((p) => p.name));
        for (let n = 1; n <= setting.total + places.length; n++) {
          const name = `place-${n}.json`;
          if (used.has(name)) continue;
          writeNew(path.join(dir, name), me.record);
          fs.rmSync(path.join(dir, me.wait), { force: true });
          return path.join(dir, name);
        }
      }
      free--;
      held[w.role] = (held[w.role] ?? 0) + 1;
    }
    return false;
  }) || false;
}

const SIGNALS = ['SIGTERM', 'SIGINT', 'SIGHUP', 'SIGQUIT'];
const pad = (n, w) => String(n).padStart(w, '0');

// Waits for a place: writes the waiting record, looks again every POLL_MS and reports on stderr at once and every
// REPORT_MS. Resolves with the place file, or with null once the step left the queue. `onWait` is called when the first
// look found no place, with the function that leaves the queue, and `onReport` with each waiting line. A signal while
// waiting drops the waiting record and ends the process, unless `onSignal` returns true and sees to the end itself.
export async function waitForPlace(dir, setting, record, { now = Date.now, stderr = process.stderr, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), onWait, onReport, onSignal } = {}) {
  fs.mkdirSync(dir, { recursive: true });
  const wait = `wait-${pad(now(), 15)}-${pad(process.pid, 10)}.json`;
  writeNew(path.join(dir, wait), record);
  let left = false, waiting = false;
  const leave = () => { left = true; fs.rmSync(path.join(dir, wait), { force: true }); };
  const drop = (signal) => { leave(); if (!onSignal?.()) process.kill(process.pid, signal); };
  const handlers = SIGNALS.map((s) => { const h = () => { for (const [n, f] of handlers) process.off(n, f); drop(s); }; process.on(s, h); return [s, h]; });
  const log = (line) => stderr.write(`hb agent pool: ${line}\n`);
  let reported = -Infinity;
  try {
    while (!left) {
      const taken = tryTake(dir, setting, { wait, record }, log);
      if (taken) return taken;
      if (!waiting) { waiting = true; onWait?.(leave); }
      if (now() - reported >= REPORT_MS) {
        reported = now();
        log(`waiting for a ${record.role} place (total ${setting.total}${setting.roles?.[record.role] ? `, ${record.role} ${setting.roles[record.role]}` : ''}), run ${record.run ?? 'unknown'} node ${record.node ?? 'unknown'}`);
        onReport?.();
      }
      await sleep(POLL_MS);
    }
    return null;
  } finally {
    for (const [s, h] of handlers) process.off(s, h);
  }
}

// A helper call starts no agent session, so it takes no place and writes no line: Archon's Claude provider runs
// `claude plugin list --json` before every step, and a helper that waited would hold that step behind a full role.
const HELPERS = { claude: ['plugin', 'mcp', 'config', 'doctor', 'update'], codex: ['version', 'help', 'login', 'mcp', 'features'] };
export function isHelperCall(provider, args) {
  return HELPERS[provider]?.includes(args[0]) || args.some((a) => a === '--version' || a === '--help' || a === '-h');
}

function nodeOf(env) {
  try {
    const n = JSON.parse(env.ARCHON_NODE_EXECUTION);
    return { run: typeof n?.runId === 'string' ? n.runId : env.WORKFLOW_ID ?? null, node: typeof n?.path === 'string' ? n.path.replace(/-r\d+$/, '') : null };
  } catch { return { run: env.WORKFLOW_ID ?? null, node: null }; }
}

// Starts the real executable with this process's arguments and standard streams, forwards signals, and resolves with
// how it ended. A JavaScript file is started with node, as the Claude Agent SDK would. With `limit` (a pooled Claude
// step, DH-2209) its standard output is passed through a pipe, and an agent that writes nothing on it within `limit` ms
// of its start is stopped (SIGTERM, then SIGKILL) with one line on standard error; the result then has `timedOut`.
// shortcut: the first byte stops the timer, while Archon waits for the first SDK message; upgrade if agents hang between.
// Standard input and output pass through the streams in `input` and `output`, in that order (a Codex app-server, DH-2265).
// `stdin` is read in place of this process's own, and `onEnd` is called as soon as the executable has ended (DH-3157).
function runReal(real, args, env, { limit = 0, stdin = null, input = [], output = [], onEnd } = {}) {
  return new Promise((resolve) => {
    const [cmd, argv] = /\.[cm]?js$/.test(real) ? ['node', [real, ...args]] : [real, args];
    const piped = limit || output.length;
    const fed = stdin || input.length;
    const child = spawn(cmd, argv, { stdio: [fed ? 'pipe' : 'inherit', piped ? 'pipe' : 'inherit', 'inherit'], env, windowsHide: true });
    if (fed) {
      // An agent that stopped reading is no reason to fail the wrapper; its exit says how it ended.
      child.stdin.on('error', () => {});
      [stdin ?? process.stdin, ...input, child.stdin].reduce((from, to) => from.pipe(to));
    }
    const forward = SIGNALS.map((s) => { const h = () => { try { child.kill(s); } catch { /* gone */ } }; process.on(s, h); return [s, h]; });
    const timers = [];
    let timedOut = false;
    const done = (result) => { for (const t of timers) clearTimeout(t); for (const [s, h] of forward) process.off(s, h); resolve({ ...result, ...(timedOut && { timedOut }) }); };
    if (onEnd) for (const event of ['error', 'exit']) child.once(event, onEnd);
    child.once('error', (e) => done({ error: e }));
    if (!piped) { child.once('exit', (code, signal) => done({ code, signal })); return; }
    if (limit) timers.push(setTimeout(() => {
      timedOut = true;
      process.stderr.write(`hb agent pool: the agent wrote nothing on its standard output within ${limit} ms of its start (ARCHON_CLAUDE_FIRST_EVENT_TIMEOUT_MS), so it was stopped\n`);
      child.kill('SIGTERM');
      timers.push(setTimeout(() => child.kill('SIGKILL'), KILL_GRACE_MS));
    }, limit));
    if (limit) child.stdout.once('data', () => clearTimeout(timers[0]));
    // A reader that went away reaches the agent as it would without the pipe.
    process.stdout.on('error', () => child.stdout.destroy());
    const written = [child.stdout, ...output].reduce((from, to) => from.pipe(to));
    written.pipe(process.stdout);
    // Ends once the agent has exited and its output has ended and been written on; a process the agent left holding its
    // output gets 5 s. The output's own end is awaited, not the agent's close: a stream between them may still hold bytes,
    // and a piped input stays open until Archon ends it.
    let exited = null, drained = false, ended = false;
    const end = () => { if (exited && drained && !ended) { ended = true; process.stdout.write('', () => done(exited)); } };
    written.once('end', () => { drained = true; end(); });
    child.once('exit', (code, signal) => {
      exited = { code, signal };
      end();
      timers.push(setTimeout(() => { drained = true; end(); }, KILL_GRACE_MS));
    });
  });
}

function finish({ code, signal, error, timedOut }, real) {
  if (error) { process.stderr.write(`hb agent pool: cannot start ${real}: ${error.message}\n`); process.exit(127); }
  if (timedOut) process.exit(1);
  if (signal) {
    // Ends this process by the same signal; the timer only covers a signal the platform does not deliver.
    process.kill(process.pid, signal);
    setTimeout(() => process.exit(1), 5000);
    return new Promise(() => {});
  }
  process.exit(code ?? 1);
}

// The wrapper: `hb __agent-pool <provider> <real executable> [args...]`. With no pool in its environment (a nested
// process, a test, a helper call such as a version probe) it runs the real executable straight through, without a place and
// without a line. With or without a pool the sessions of a Codex app-server stay out of the chat list (codex-chat-list.mjs).
export async function agentPoolMain([provider, real, ...args], env = process.env) {
  // The agent gets neither the pool's settings, so a process it starts through a shim runs straight through, nor a
  // BUN_BE_BUN the hb shim set for hb itself, which would turn a Bun-built agent CLI into Bun.
  // It gets back the first-output limit hb handed over in place of Archon's, so a nested Archon call keeps that limit.
  const own = Object.fromEntries(Object.entries(env).filter(([k]) => !Object.values(POOL_ENV).includes(k) && k !== 'BUN_BE_BUN'));
  if (env[POOL_ENV.firstOutput]) own[FIRST_OUTPUT] = env[POOL_ENV.firstOutput];
  // Codex and its tools see the Codex they had without the wrapper.
  if (provider === 'codex' && real && env.CODEX_BIN_PATH) own.CODEX_BIN_PATH = real;
  const appServer = provider === 'codex' && args[0] === 'app-server' && !isHelperCall(provider, args);
  // Loaded here, because hb's other commands load this module too and never need the filter.
  const hidden = appServer ? (await import('./codex-chat-list.mjs')).hideFromChatList((line) => process.stderr.write(`${line}\n`)) : null;
  let setting = null;
  try { setting = JSON.parse(env[POOL_ENV.setting] ?? 'null'); } catch { /* no pool */ }
  if (!real || !setting || agentPoolProblem(setting) || !env[POOL_ENV.dir] || isHelperCall(provider, args)) {
    return finish(await runReal(real, args, own, hidden ? { input: [hidden.input], output: [hidden.output] } : {}), real);
  }
  const dir = env[POOL_ENV.dir];
  const { run, node } = nodeOf(env);
  const role = roleOf(env[POOL_ENV.workflow], node, env[POOL_ENV.fastLane] === '1');
  const record = { version: 1, pid: process.pid, start: processStart(process.pid), run, node, role, provider };
  const asked = Date.now();
  const handed = Number(env[POOL_ENV.firstOutput]);
  const limit = Number.isInteger(handed) && handed > 0 ? Math.min(handed, MAX_TIMER_MS) : 180000;
  const { place, program } = provider === 'claude'
    ? await (await import('./agent-pool-wait.mjs')).placeForClaude(dir, setting, record, (io) => runReal(real, args, own, { limit, ...io }))
    : { place: await waitForPlace(dir, setting, record) };
  if (!place) return finish(await program ?? {}, real); // it left the queue, so there is no place to give back and no line
  const takenAt = Date.now();
  // DH-2265: a Codex app-server's session request is read (and, with agentPool.continue.codex, may be rewritten into a
  // fork of another run's idle session); every other agent's start is read from its command line.
  const carry = setting.continue?.codex;
  // Admission still defaults to build when the task lookup failed. Reuse requires a known lane.
  const key = { workflow: env[POOL_ENV.workflow] ?? '', step: node, run, account: codexAccount(own),
    role: role === 'build' && env[POOL_ENV.fastLane] !== '' ? null : role };
  const session = appServer
    ? codexSession({ dir, limits: carry, economy: env[POOL_ENV.economy] === '1', key, takenAt })
    : null;
  const result = await (program ?? runReal(real, args, own, {
    // Hiding comes last on the way in and first on the way out, so the pool sees Archon's requests and Codex's answers to them.
    ...(session && { input: [session.input, hidden.input], output: [hidden.output, ...(carry ? [session.output] : [])] }),
  }));
  fs.rmSync(place, { force: true });
  const givenAt = Date.now();
  if (session && !result.error && !result.timedOut && !result.signal && result.code === 0) session.idle();
  const start = session?.state.start ?? argsResume(provider, args) ?? 'fresh';
  const freshBecause = !carry || start !== 'fresh' ? null : session?.state.freshBecause
    ?? (session ? 'the agent asked for no session' : provider === 'codex' ? 'only a Codex app-server session can be continued' : 'agentPool.continue covers Codex only');
  const artifacts = env[POOL_ENV.artifacts];
  if (artifacts && run && /^[\w-]+$/.test(run)) {
    const how = result.error ? 'start failed' : result.timedOut ? 'no output in time' : result.signal ? `signal ${result.signal}` : `exit ${result.code}`;
    const line = { role, node, provider, taken: new Date(takenAt).toISOString(), given: new Date(givenAt).toISOString(), waitMs: takenAt - asked, givenBack: how,
      start, ...(start === 'carried' && { from: session.state.from }), ...(freshBecause && { freshBecause }) };
    try { fs.mkdirSync(path.join(artifacts, run), { recursive: true }); fs.appendFileSync(path.join(artifacts, run, 'agent-pool.jsonl'), `${JSON.stringify(line)}\n`); } catch { /* the line is evidence, never a reason to fail the step */ }
  }
  return finish(result, real);
}
