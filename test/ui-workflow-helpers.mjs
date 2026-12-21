// Helpers for test/ui-workflows.test.mjs (DH-1229); not a test file. A stub Archon console serves the pinned 0.17.1 local
// HTTP contract on loopback (health, codebases, project-scoped run list, run detail with events, workflow definitions), and
// builders make run, event, definition and journal shapes. No model call, no real Archon and not the person's Archon home.
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { stateName, statePath } from '../src/names.mjs';
import { toolPath } from '../src/tools.mjs';
import { HARNESS_GITIGNORE, hashFile, walk, writeFile, writeJson } from '../src/util.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { noMetrics, noRuns, noSetup } from './ui-page-helpers.mjs';

export const PLATFORM = `${process.platform}-${process.arch}`;
export { EventEmitter, HARNESS_GITIGNORE };

// An installed, verified task script and an active release that pins `pin` (null: no Archon pin at all).
export function install(project, { name = 'shop', release = 'rel-1', pin = '0.17.1', binary = 'archon' } = {}) {
  const dir = project.project ?? project;
  const state = stateName(dir);
  fs.rmSync(path.join(dir, 'harness.json'), { force: true });
  writeJson(path.join(dir, 'harness.json'), { name, version: '1.0.0' });
  writeJson(statePath(dir, 'active.json'), { release, content: `${release}-content`, history: [] });
  const tool = pin ? { version: pin, bin: { [PLATFORM]: binary } } : null;
  writeJson(statePath(dir, 'releases', release, 'release.json'), { id: release, tools: tool ? { archon: tool } : {} });
  if (tool) writeFile(toolPath('archon', tool), 'fake archon');
  const files = {};
  for (const rel of walk(statePath(dir, 'bin'))) files[`${state}/bin/${rel}`] = hashFile(path.join(statePath(dir, 'bin'), rel));
  writeJson(statePath(dir, 'ledger.json'), { files, preexisting: {}, reused: {} });
  return dir;
}

export function spacedProject(dir) {
  const spaced = dir + ' & shop';
  fs.renameSync(dir, spaced);
  return spaced;
}

export const projectArg = (dir) => /^[\w@%+=:,./-]+$/.test(dir) ? dir : "'" + dir.replaceAll("'", "'\\''") + "'";

export const box = (name) => ({ root: fs.mkdtempSync(path.join(TEST_TMP, `ui-wf-${name}-`)) });
export const output = () => { const said = [], noted = []; return { said, noted, say: (l) => said.push(l), note: (l) => noted.push(l) }; };

export function fakeConsole() {
  const calls = [];
  const spawn = (cmd, args, opts) => {
    const child = new EventEmitter();
    child.pid = 71000 + calls.length;
    calls.push({ cmd, args, opts, child });
    setImmediate(() => child.emit('spawn'));
    return child;
  };
  return { calls, spawn };
}

const fakeEnd = (child) => { child.emit('exit', null); child.emit('close', 0); return Promise.resolve(); };

// DH-1763: Archon's run state answers no run unless a test names its own read.
export const noRunState = async () => null;

// `port`: the console port the page is told about; `version`: what /api/health answers there (null: nothing answers).
export function optionsFor(b, out, { signals, port, version = '0.17.1', extra = {} } = {}) {
  return {
    port: 0, cwd: b.root, health: async (p) => (p === port && version ? { version } : null), consoleSpawn: fakeConsole().spawn, endImpl: fakeEnd, signals,
    consoleEnv: {}, archonHome: path.join(b.root, 'archon-home'), consolePort: async () => port, say: out.say, note: out.note, consoleWaitMs: 20, pollMs: 5, metrics: noMetrics, setup: noSetup, runList: noRuns, runRead: noRunState, ...extra,
  };
}

export async function until(condition, what, ms = 5000) {
  const end = Date.now() + ms;
  while (!condition()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 10));
  }
}
export async function pageUrl(out) {
  await until(() => out.said.some((l) => l.startsWith('hb: ui: ')), 'the page URL');
  return out.said.find((l) => l.startsWith('hb: ui: ')).slice('hb: ui: '.length);
}
export async function get(url) {
  const res = await fetch(url);
  return { status: res.status, body: await res.text() };
}
export const page = async (url, rel) => { const r = await get(new URL(rel, url)); if (r.status !== 200) throw new Error(`${rel} answered ${r.status}: ${r.body.slice(0, 300)}`); return r.body; };

// ---- the stub Archon console ----

// Serves what `state` holds. `state.requests` records every request; `state.failing` maps a path prefix to a status; `state.redirects`
// maps a path prefix to a Location; `state.big` makes the run list longer than any cap; `state.delayMs` answers each request
// that much later; `state.silent` drops each connection without an answer.
export async function stubArchon(state = {}) {
  state.requests = [];
  state.codebases ??= [];
  state.runs ??= new Map();
  state.definitions ??= [];
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    state.requests.push({ method: req.method, path: url.pathname, query: url.search });
    if (state.silent) return req.socket.destroy();
    if (state.delayMs) await new Promise((resolve) => setTimeout(resolve, state.delayMs));
    const reply = (status, body, headers = {}) => { res.writeHead(status, { 'content-type': 'application/json', ...headers }); res.end(typeof body === 'string' ? body : JSON.stringify(body)); };
    const hit = (table) => Object.entries(table ?? {}).find(([prefix]) => url.pathname.startsWith(prefix));
    if (hit(state.redirects) && !url.searchParams.has('via')) return reply(302, '', { location: hit(state.redirects)[1] });
    if (hit(state.failing)) return reply(hit(state.failing)[1], { error: 'down' });
    if (url.pathname === '/api/health') return reply(200, { status: 'ok', version: state.version ?? '0.17.1' });
    if (url.pathname === '/api/codebases') return reply(200, state.codebases);
    if (url.pathname === '/api/dashboard/runs') {
      const id = url.searchParams.get('codebaseId');
      const runs = [...state.runs.values()].filter((r) => r.run.codebase_id === id).map((r) => r.run);
      return reply(200, { runs: state.big ? Array.from({ length: 5000 }, () => runs[0] ?? {}) : runs, total: runs.length, counts: {} });
    }
    const detail = url.pathname.match(/^\/api\/workflows\/runs\/([^/]+)$/);
    if (detail) return state.runs.has(detail[1]) ? reply(200, { run: state.runs.get(detail[1]).run, events: state.runs.get(detail[1]).events }) : reply(404, { error: 'no run' });
    if (url.pathname === '/api/workflows') {
      const cwd = url.searchParams.get('cwd');
      if (!state.codebases.some((c) => c.default_cwd === cwd)) return reply(400, { error: 'Invalid cwd: must match a registered codebase path' });
      return reply(200, { workflows: state.definitions.map((workflow) => ({ workflow, source: 'project' })), recommended: [] });
    }
    return reply(404, { error: 'not found' });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  state.port = server.address().port;
  state.url = `http://127.0.0.1:${state.port}/`;
  state.close = () => new Promise((resolve) => { server.closeAllConnections?.(); server.close(resolve); });
  return state;
}

// ---- builders ----

export const T0 = Date.parse('2026-12-01T10:00:00.000Z');
export const iso = (offsetMs) => new Date(T0 + offsetMs).toISOString();
export const MIN = 60000;

export const definition = (name, rows) => ({ name, nodes: rows.map(([id, deps = [], extra = {}]) => ({ id, depends_on: deps, ...extra })) });

// One step's events from a compact spec: { state, ms, provider, model, effort, tokens, cost, error, reason, cause, passes }.
export function eventsFor(steps) {
  const events = [];
  let order = 100;
  const push = (event_type, step_name, data) => events.push({ id: `ev-${order}`, workflow_run_id: 'x', event_order: order++, event_type, step_name, data, created_at: '2026-12-01 10:00:00' });
  let at = 0;
  for (const [id, s] of Object.entries(steps)) {
    const kind = s.kind ?? (s.provider ? 'agent' : 'exec');
    const node = { id, kind };
    const timing = { startedAt: iso(at), durationMs: s.ms ?? 0 };
    const binding = s.provider ? { provider: s.provider, model: { requested: s.model, resolved: { source: 'provider', value: `${s.model}-resolved` } }, effort: s.effort } : {};
    const spend = {
      tokens: s.tokens ? { source: 'provider', value: s.tokens } : { source: 'unavailable', reason: 'not_applicable' },
      costUsd: typeof s.cost === 'number' ? { source: 'provider', value: s.cost } : { source: 'unavailable', reason: 'not_reported' },
    };
    at += s.ms ?? 0;
    if (s.state === 'skipped') { push('node_skipped', id, { node, timing, binding: {}, spend, reason: s.reason ?? 'when_condition', cause: s.cause ?? { kind: 'condition', expr: s.expr ?? '$x.output == 1' } }); continue; }
    if (s.state === 'pending') continue;
    push('node_started', id, { node, timing, binding, spend });
    for (let i = 1; i <= (s.passes ?? 0); i++) { push('loop_iteration_started', id, { iteration: i, maxIterations: s.max ?? 15, nodeId: id }); push('loop_iteration_completed', id, { iteration: i, nodeId: id }); }
    if (s.state === 'running') continue;
    if (s.state === 'waiting') { push('wait_started', id, { kind: 'attention' }); push('node_suspended', id, { node, timing, binding, spend }); continue; }
    push(s.state === 'failed' ? 'node_failed' : 'node_completed', id, { node, timing, binding, spend, ...(s.error ? { error: s.error } : {}) });
  }
  return events;
}

// A run object as the dashboard list and run detail carry it.
export function runObject({ id, workflow = 'hornbook-task', status = 'completed', origin, codebase, startedAt = 0, endedAt = null, message = 'Backlog task DH-1 (version abc): Task', nodeIds }) {
  return {
    id, workflow_name: workflow, status, codebase_id: codebase.id, user_message: message, started_at: iso(startedAt), completed_at: endedAt === null ? null : iso(endedAt),
    metadata: { workflow_source: origin === undefined ? undefined : { version: 1, origin }, ...(nodeIds ? { terminal_graph: { node_ids: nodeIds } } : {}) },
  };
}

// Writes runs.jsonl rows (launch rows and verdict rows) under the project's state folder, and a run record per verdict.
// `tokens` ({ input, output, cacheRead }) is the record's `tokens.run`; `rowTokens` is the journal row's `tokens` number.
// `files` maps a path inside the run's artifacts folder to JSON (an object), raw text (a string) or `{ link: target }` (a
// symlink); `artifacts: false` leaves the folder off the verdict row; `rowExtra` adds fields to the verdict row.
export function writeJournal(dir, b, rows) {
  const lines = [];
  for (const r of rows) {
    if (r.launch !== false) lines.push({ launch: `l-${r.run.slice(0, 6)}`, run: r.run, workflow: r.workflow ?? 'hornbook-task', host: 'h', ...(r.task ? { task: r.task } : {}), ...(r.archonHome ? { archonHome: r.archonHome } : {}) });
    if (!r.verdict) continue;
    const artifacts = path.join(b.root, 'artifacts', r.run);
    for (const [rel, body] of Object.entries(r.files ?? {})) {
      const file = path.join(artifacts, rel);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      if (typeof body === 'string') fs.writeFileSync(file, body);
      else if (body.link) fs.symlinkSync(body.link, file);
      else fs.writeFileSync(file, JSON.stringify(body));
    }
    if (r.record !== false) writeJson(path.join(artifacts, 'run-record.json'), { run: r.run, workflow: r.workflow ?? 'hornbook-task', verdict: r.verdict, startedAt: r.startedAt, completedAt: r.completedAt, costUsd: r.cost, gates: r.gates ?? {}, ...(r.tokens ? { tokens: { run: r.tokens } } : {}), ...(r.recordExtra ?? {}) });
    lines.push({ run: r.run, workflow: r.workflow ?? 'hornbook-task', verdict: r.verdict, release: 'rel-1', ...(r.artifacts === false ? {} : { artifacts }), at: r.at, usd: r.usd ?? 0, tokens: r.rowTokens ?? 0, stopped: null, ...(r.attempt ? { attempt: r.attempt } : {}), ...(r.rowExtra ?? {}) });
  }
  fs.mkdirSync(path.dirname(statePath(dir, 'runs.jsonl')), { recursive: true });
  fs.writeFileSync(statePath(dir, 'runs.jsonl'), `${lines.map((l) => JSON.stringify(l)).join('\n')}\n`);
}

// DH-1335: the page starts no console by itself. A test that reads live runs opens the console route as the sidebar link
// would: the first GET starts the console, a later GET redirects once it answers. Returns the console address.
export async function openConsole(url, key = 'shop') {
  for (let n = 0; n < 5; n++) {
    const res = await fetch(new URL(`/p/${encodeURIComponent(key)}/open/console`, url), { redirect: 'manual' });
    const body = await res.text();
    if (res.status === 302) return res.headers.get('location');
    if (res.status !== 200) throw new Error(`the console route answered ${res.status}: ${body.slice(0, 300)}`);
  }
  throw new Error('the console route never redirected to a console that answers');
}
