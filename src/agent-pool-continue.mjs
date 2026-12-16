// DH-2265: a pooled Codex agent may continue another run's idle conversation of the same workflow step, model, effort
// and account folder while the provider most likely still holds it in its cache (agentPool.continue). Archon starts Codex
// as `codex app-server` and asks for a session on its standard input: `thread/start` for a fresh one, `thread/resume`
// for its own continuation inside a run. The wrapper reads that stream line by line until the first session request,
// and rewrites a `thread/start` into a `thread/fork` of the newest idle session when it qualifies: a fork is a new
// thread holding a copy of the history, so the earlier run can still resume its own thread untouched. Idle records sit
// in <pool folder>/idle/; taking one is a rename within that folder, so one idle record is carried by at most one agent.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Transform } from 'node:stream';

const LIMITS = { idleSeconds: [1, 3600], contextTokens: [1000, 1000000] };
const CLAUDE_WHY = 'a Claude Code conversation names its working folder, so continued in another run\'s worktree it would read none of its history from the cache';
// The thread/start parameters a thread/fork also takes; a start that sets any other one starts fresh.
const FORK_KEYS = ['approvalPolicy', 'approvalsReviewer', 'baseInstructions', 'config', 'cwd', 'developerInstructions', 'ephemeral', 'model', 'modelProvider', 'sandbox', 'serviceTier', 'threadSource'];

// Why an agentPool.continue value is refused, or null. Each message names agentPool.continue.
export function continueProblem(value) {
  if (value === undefined) return null;
  if (!value || typeof value !== 'object' || Array.isArray(value)) return 'agentPool.continue must be an object such as { "codex": { "idleSeconds": 240, "contextTokens": 20000 } }';
  for (const [provider, limits] of Object.entries(value)) {
    if (provider === 'claude') return `agentPool.continue.claude is refused: ${CLAUDE_WHY}; agentPool.continue takes codex only`;
    if (provider !== 'codex') return `agentPool.continue has unknown provider ${provider}; it takes codex only`;
    if (!limits || typeof limits !== 'object' || Array.isArray(limits)) return 'agentPool.continue.codex must be an object of idleSeconds and contextTokens';
    const extra = Object.keys(limits).filter((k) => !LIMITS[k]);
    if (extra.length) return `agentPool.continue.codex has unknown key ${extra[0]}; it takes idleSeconds and contextTokens`;
    for (const [key, [lo, hi]] of Object.entries(LIMITS)) {
      const n = limits[key];
      if (!Number.isInteger(n) || n < lo || n > hi) return `agentPool.continue.codex.${key} must be a whole number from ${lo} to ${hi}`;
    }
  }
  return null;
}

// `resumed` when the command line carries a resume of its own (Claude Code's --resume or --continue, `codex exec
// resume`), else null.
export function argsResume(provider, args) {
  if (provider === 'claude') return args.some((a) => ['--resume', '-r', '--continue', '-c'].includes(a) || a.startsWith('--resume=')) ? 'resumed' : null;
  return args[0] === 'exec' && args.includes('resume') ? 'resumed' : null;
}

const readJson = (file) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } };
const parse = (line) => { try { return JSON.parse(line); } catch { return null; } };
const safeId = (id) => typeof id === 'string' && /^[\w-]{1,200}$/.test(id);

// Splits a byte stream into lines and hands each whole line to `fn` until it returns false; the rest passes as is.
// `rewrite` may return a replacement line. shortcut: a line is held until its newline, which every JSON-RPC message has.
function lineStream(fn, rewrite) {
  let rest = Buffer.alloc(0), watching = true;
  return new Transform({
    transform(chunk, _enc, done) {
      if (!watching) return done(null, chunk);
      let buf = rest.length ? Buffer.concat([rest, chunk]) : chunk;
      const out = [];
      for (let i; watching && (i = buf.indexOf(10)) >= 0; buf = buf.subarray(i + 1)) {
        const line = buf.subarray(0, i);
        const r = fn(line.toString('utf8'));
        watching = r.watching;
        out.push(rewrite && r.line !== undefined ? Buffer.from(`${r.line}\n`) : buf.subarray(0, i + 1));
      }
      if (watching) rest = Buffer.from(buf); else { out.push(buf); rest = Buffer.alloc(0); }
      done(null, Buffer.concat(out));
    },
    flush(done) { done(null, rest); },
  });
}

// One pooled Codex app-server agent. `limits` is agentPool.continue.codex or undefined (continuation off: the input
// is only read). `key` = { workflow, step, run, account }. `state` holds what the pool line and the idle record need.
export function codexSession({ dir, limits, key, takenAt, now = Date.now }) {
  const idleDir = path.join(dir, 'idle');
  const state = { start: null, from: null, freshBecause: null, session: null, model: null, effort: null, context: null, requestId: undefined };
  const fresh = (why) => { state.start = 'fresh'; if (limits) state.freshBecause = why; };

  // The newest idle record of this step, model, effort and account folder from another run; records too old for any
  // setting are removed on the way.
  function newest() {
    let names = [];
    try { names = fs.readdirSync(idleDir).filter((n) => /^idle-.+\.json$/.test(n)); } catch { return null; }
    let best = null;
    for (const name of names) {
      const file = path.join(idleDir, name);
      const r = readJson(file);
      if (!r || !(now() - r.end <= LIMITS.idleSeconds[1] * 1000)) { fs.rmSync(file, { force: true }); continue; }
      if (r.workflow !== key.workflow || r.step !== key.step || r.model !== state.model || r.effort !== state.effort || r.account !== key.account || r.run === key.run) continue;
      if (!best || r.end > best.record.end) best = { file, record: r };
    }
    return best;
  }

  // Drops the idle records of a session its own run resumes or forks again: the context size they hold no longer holds.
  function forget(session) {
    let names = [];
    try { names = fs.readdirSync(idleDir); } catch { return; }
    for (const name of names) if (name.endsWith(`-${session}.json`)) fs.rmSync(path.join(idleDir, name), { force: true });
  }

  function decide(msg) {
    const params = msg.params && typeof msg.params === 'object' ? msg.params : {};
    state.model = typeof params.model === 'string' ? params.model : null;
    const effort = params.config?.model_reasoning_effort;
    state.effort = typeof effort === 'string' ? effort : null;
    if (!limits) return fresh(null);
    const extra = Object.keys(params).filter((k) => !FORK_KEYS.includes(k) && params[k] !== null && params[k] !== undefined);
    if (extra.length) return fresh(`thread/start sets ${extra.join(', ')}, which thread/fork does not take`);
    const found = newest();
    if (!found) return fresh(`no idle session of ${key.workflow} ${key.step} with this model, effort and account folder`);
    const { record } = found;
    const idle = Math.max(0, Math.round((takenAt - record.end) / 1000));
    if (idle > limits.idleSeconds) return fresh(`the newest idle session was idle ${idle} s, over idleSeconds ${limits.idleSeconds}`);
    if (!Number.isFinite(record.context)) return fresh('the newest idle session reported no context size');
    if (record.context > limits.contextTokens) return fresh(`the newest idle session holds ${record.context} tokens, over contextTokens ${limits.contextTokens}`);
    const taken = `${found.file}.taken-${process.pid}`;
    try { fs.renameSync(found.file, taken); } catch { return fresh('another agent took the newest idle session first'); }
    fs.rmSync(taken, { force: true });
    state.start = 'carried';
    state.from = record.session;
    const kept = Object.fromEntries(FORK_KEYS.filter((k) => k in params).map((k) => [k, params[k]]));
    return JSON.stringify({ ...msg, method: 'thread/fork', params: { ...kept, threadId: record.session, excludeTurns: true } });
  }

  // Archon's requests: the first session request decides how this agent starts, and nothing after it is read.
  const input = lineStream((line) => {
    if (!line.includes('"thread/')) return { watching: true };
    const msg = parse(line);
    if (msg?.method === 'thread/resume' || msg?.method === 'thread/fork') {
      state.start = 'resumed';
      state.requestId = msg.id;
      if (safeId(msg.params?.threadId)) forget(msg.params.threadId);
      return { watching: false };
    }
    if (msg?.method !== 'thread/start') return { watching: true };
    state.requestId = msg.id;
    const line2 = decide(msg);
    return { watching: false, line: typeof line2 === 'string' ? line2 : undefined };
  }, true);

  // The agent's replies: the session id the session request answers with, and the last context size it reports.
  const output = lineStream((line) => {
    if (state.session === null && state.requestId !== undefined && line.includes('"thread"')) {
      const msg = parse(line);
      if (msg && msg.id === state.requestId && safeId(msg.result?.thread?.id)) state.session = msg.result.thread.id;
    } else if (state.session !== null && line.includes('"thread/tokenUsage/updated"')) {
      const msg = parse(line);
      const total = msg?.params?.tokenUsage?.last?.totalTokens;
      if (msg?.params?.threadId === state.session && Number.isFinite(total)) state.context = total;
    }
    return { watching: true };
  });

  // After a clean exit, leaves the session for the next agent of this step in another run.
  function idle() {
    if (!limits || !state.session || !key.step || !key.run) return;
    const end = now();
    const record = { version: 1, session: state.session, workflow: key.workflow, step: key.step, model: state.model, effort: state.effort, account: key.account, run: key.run, end, context: state.context };
    try {
      fs.mkdirSync(idleDir, { recursive: true });
      const file = path.join(idleDir, `idle-${String(end).padStart(15, '0')}-${state.session}.json`);
      fs.writeFileSync(`${file}.${process.pid}.tmp`, JSON.stringify(record));
      fs.renameSync(`${file}.${process.pid}.tmp`, file);
    } catch { /* a record that cannot be written only means the next agent starts fresh */ }
  }

  return { state, input, output, idle };
}

// The account folder a Codex agent works in: CODEX_HOME, else ~/.codex.
export const codexAccount = (env) => path.resolve(env.CODEX_HOME || path.join(os.homedir(), '.codex'));
