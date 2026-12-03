// The Workflows view of hb ui (DH-1229): the selected project's runs and their step graphs, read-only.
// Recorded history comes from the project's own run journal (runs.jsonl, either folder name) and the run records its rows
// name; live status, workflow definitions and events come from the selected loopback Archon console through GETs only:
// /api/health, /api/codebases, /api/dashboard/runs (scoped to the checkout's codebase) and /api/workflows/runs/<id>, plus
// /api/workflows?cwd=<codebase path> for the definition. A run is drawn only when its workflow source origin proves it
// belongs to this checkout (src/report.mjs's rule); every request is bounded and stays on the console's own origin.
import fs from 'node:fs';
import path from 'node:path';
import { isLegacyEngine } from './archon-home.mjs';
import { checkoutOf, normPath, runOwner } from './report.mjs';
import { readRunJournal, runJournalRows, runRecordReader } from './runs.mjs';
import { errorView } from './ui-backlog.mjs';
import { badge, bar, chip, escapeHtml as esc, newTab, stableLink, table } from './ui-components.mjs';
import { runUsage } from './metrics-costs.mjs';
import { readStepTiming } from './metrics-timing.mjs';
import { ago, artifactView, dash, DETAIL_STYLE, runDetail, runSources } from './ui-run-detail.mjs';
import { roundResults } from './ui-round-results.mjs';
import { readDefinition } from './workflow-definitions.mjs';


export const LIMITS = { recent: 25, drawn: 5, list: 100, requests: 24, redirects: 3, timeoutMs: 4000, bytes: 16 << 20, taskRuns: 100 };
export const ACTIVE = new Set(['running', 'pending', 'queued', 'paused']);
export const NO_CODEBASE = 'no codebase is registered for this checkout';
const ID = /^[A-Za-z0-9][A-Za-z0-9-]{7,63}$/;
const TASK = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const ROUND = /^(.*)-r(\d+)$/;
const CHECK = /-check-r\d+$/;
const isObject = (x) => x && typeof x === 'object' && !Array.isArray(x);
const stamp = (at) => (Number.isFinite(Date.parse(at)) ? Date.parse(at) : null);

// ---- the run journal and its records (recorded history, no console needed) ----

export function readJournal(dir) {
  const out = { verdicts: [], launches: new Map(), launched: new Set(), unreadable: 0, missing: false, error: null };
  let content;
  try { content = readRunJournal(dir); } catch (e) { out.error = e.message; return out; }
  if (content === null) { out.missing = true; return out; }
  const latest = new Map();
  for (const { row, invalid } of runJournalRows(content)) {
    if (invalid) { out.unreadable++; continue; }
    if (!isObject(row) || typeof row.run !== 'string') continue;
    out.launched.add(row.run);
    if (row.verdict) latest.set(`${row.run}#${row.attempt ?? 0}`, row);
    else if (row.launch && !out.launches.has(row.run)) out.launches.set(row.run, row);
  }
  out.verdicts = [...latest.values()].sort((a, b) => (stamp(b.at) ?? -Infinity) - (stamp(a.at) ?? -Infinity));
  return out;
}

// One recorded row: the verdict row joined with the record its `artifacts` path names. Nothing is invented: a value the
// journal and record do not hold stays null and the page names it.
export function recordedRow(row, journal, readRecord) {
  const found = readRecord(row.artifacts);
  const record = found.record;
  const start = stamp(record?.startedAt), end = stamp(record?.completedAt);
  const cost = [row.usd, record?.costUsd].find((v) => typeof v === 'number' && v > 0);
  const run = record?.tokens?.run;
  const tokens = [(Number(run?.input) || 0) + (Number(run?.output) || 0), row.tokens].find((v) => typeof v === 'number' && v > 0);
  return {
    run: row.run, attempt: row.attempt ?? null, workflow: record?.workflow ?? row.workflow ?? null, verdict: row.verdict, at: row.at ?? null,
    task: journal.launches.get(row.run)?.task ?? record?.provenance?.criteriaSnapshot?.id ?? null,
    durationMs: start !== null && end !== null && end >= start ? end - start : null,
    usd: cost ?? null, tokens: tokens ?? null, record, recordStatus: found.status, artifacts: typeof row.artifacts === 'string' ? row.artifacts : null,
  };
}

// ---- the bounded, same-origin console reader ----

export function consoleReader(origin, { fetchImpl = globalThis.fetch, limits = LIMITS } = {}) {
  const root = new URL(origin);
  const state = { requests: 0 };
  async function get(target, { bytes = limits.bytes } = {}) {
    let url = new URL(target, root);
    for (let hop = 0; ; hop++) {
      if (url.origin !== root.origin) throw new Error(`a redirect left the console origin (${url.origin})`);
      if (state.requests >= limits.requests) throw new Error('the page request limit was reached');
      state.requests++;
      const res = await fetchImpl(url, { method: 'GET', redirect: 'manual', signal: AbortSignal.timeout(limits.timeoutMs), headers: { accept: 'application/json' } });
      if (res.status >= 300 && res.status < 400) {
        const next = res.headers.get('location');
        if (!next || hop >= limits.redirects) throw new Error('too many redirects');
        url = new URL(next, url);
        continue;
      }
      if (!res.ok) throw new Error(`answered ${res.status}`);
      const chunks = [];
      let size = 0;
      for await (const chunk of res.body) {
        size += chunk.length;
        if (size > bytes) throw new Error(`answered more than ${bytes} bytes`);
        chunks.push(chunk);
      }
      try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { throw new Error('answered something that is not JSON'); }
    }
  }
  return { get, state, origin: root.origin };
}

const samePath = (a, b) => {
  if (normPath(a) === normPath(b)) return true;
  try { return fs.realpathSync(a) === fs.realpathSync(b); } catch { return false; }
};

// What the console says about this checkout: its health version, the codebase for the checkout and the project-scoped run
// list, each proved or omitted by name. `unavailable` lists every failing source; recorded history is unaffected.
export async function liveRuns(project, ctx, journal) {
  const live = { runs: [], omitted: [], other: 0, unavailable: [], legacy: false, codebases: [], reader: null };
  if (ctx.legacy) { live.legacy = true; return live; }
  // DH-1373: `idle` marks no console started (DH-1335 starts it on its link); it stays unavailable, so counts read unknown.
  if (!ctx.consoleUrl) { live.unavailable.push({ source: 'Archon console', reason: "no console is running; the sidebar's Archon console link starts it", idle: true }); return live; }
  const reader = consoleReader(ctx.consoleUrl, ctx);
  live.reader = reader;
  const fail = (source, e) => { live.unavailable.push({ source, reason: e.message }); return live; };
  try {
    const health = await reader.get('/api/health');
    if (isLegacyEngine(health?.version) && health?.version) { live.legacy = true; return live; }
  } catch (e) { return fail('Archon health', e); }
  const checkout = checkoutOf(project.dir);
  try {
    const all = await reader.get('/api/codebases');
    if (!Array.isArray(all)) throw new Error('its codebase list is unreadable');
    live.codebases = all.filter((c) => isObject(c) && typeof c.id === 'string' && typeof c.default_cwd === 'string' && samePath(c.default_cwd, checkout));
  } catch (e) { return fail('Archon codebase list', e); }
  if (!live.codebases.length) { live.unavailable.push({ source: 'Archon codebase list', reason: NO_CODEBASE }); return live; }
  for (const codebase of live.codebases.slice(0, 3)) {
    try {
      const listed = await reader.get(`/api/dashboard/runs?codebaseId=${encodeURIComponent(codebase.id)}&limit=${limits(ctx).list}`);
      if (!Array.isArray(listed?.runs)) throw new Error('its run list is unreadable');
      for (const x of listed.runs) {
        if (!isObject(x) || typeof x.id !== 'string') continue;
        const owner = runOwner(x, checkout, journal.launched);
        if (owner === 'own') live.runs.push({ ...x, codebase });
        else if (owner === 'other') live.other++;
        else live.omitted.push(x.id);
      }
    } catch (e) { fail('Archon run list', e); }
  }
  return live;
}
const limits = (ctx) => ctx.limits ?? LIMITS;

// The definition of a run's workflow, read from the registered codebase (the only cwd the console accepts).
async function definitionOf(live, run, cache) {
  const codebase = run.codebase ?? live.codebases[0];
  if (!codebase) throw new Error(NO_CODEBASE);
  if (!cache.has(codebase.id)) cache.set(codebase.id, live.reader.get(`/api/workflows?cwd=${encodeURIComponent(codebase.default_cwd)}`));
  const listed = await cache.get(codebase.id);
  const found = (Array.isArray(listed?.workflows) ? listed.workflows : []).map((w) => w?.workflow ?? w).find((w) => w?.name === run.workflow_name);
  if (!found) throw new Error(`no definition named ${run.workflow_name}`);
  return found;
}

// One drawn run: its detail (events) and definition, each failure named and the run still shown from what was read.
export async function drawRun(live, run, cache) {
  const out = { run, events: [], definition: null, errors: [] };
  try {
    const detail = await live.reader.get(`/api/workflows/runs/${encodeURIComponent(run.id)}`);
    if (detail?.run?.id !== run.id) throw new Error('its detail names another run');
    out.run = { ...detail.run, codebase: run.codebase };
    out.events = Array.isArray(detail.events) ? detail.events : [];
  } catch (e) { out.errors.push({ source: `Archon run detail ${run.id.slice(0, 8)}`, reason: e.message }); return out; }
  try { out.definition = await definitionOf(live, out.run, cache); } catch (e) { out.errors.push({ source: 'Archon workflow definition', reason: e.message }); }
  return out;
}

// ---- the step graph: the definition, the recorded run's facts and the console's events ----

const objectMeta = (run) => { const m = run?.metadata; if (isObject(m)) return m; try { const p = JSON.parse(m); return isObject(p) ? p : {}; } catch { return {}; } };
const unknown = (x) => (isObject(x) && x.source === 'unavailable' ? undefined : x?.value ?? x);

function skipWhy(d) {
  const cause = d?.cause;
  if (cause?.kind === 'condition') return `its condition was false: ${cause.expr}`;
  if (cause?.kind === 'upstream_skipped') return `${cause.origin ?? 'an upstream step'} was skipped`;
  return d?.reason ? String(d.reason).replaceAll('_', ' ') : 'skipped';
}

// A settled or pending script step that is no gate is bookkeeping: hidden from the default graph (DH-1311).
const SCRIPT = new Set(['exec', 'script', 'bash']);
const QUIET = new Set(['completed', 'skipped', 'pending']);

// DH-1423: each step's facts from a run record: its duration (the last timing, readStepTiming), its tokens and cost (the
// record's accounted nodes) and its provider, model and effort (bindings, else steps). A value the record lacks stays absent.
function recordFacts(record) {
  const facts = new Map();
  if (!isObject(record)) return facts;
  const at = (id) => { if (!facts.has(id)) facts.set(id, {}); return facts.get(id); };
  const usage = runUsage(record, []).nodes ?? [];
  for (const t of readStepTiming(record, usage)) at(t.node).durationMs = t.durationMs;
  for (const u of usage) {
    if (u.input !== null || u.output !== null) at(u.node).tokens = { input: u.input ?? 0, output: u.output ?? 0, cacheRead: u.cacheRead ?? 0 };
    if (u.usd !== null) at(u.node).cost = u.usd;
  }
  const steps = isObject(record.steps) ? record.steps : {};
  const bindings = isObject(record.bindings) ? record.bindings : {};
  for (const id of new Set([...Object.keys(steps), ...Object.keys(bindings)])) {
    const b = isObject(bindings[id]) ? bindings[id] : {}, s = isObject(steps[id]) ? steps[id] : {};
    Object.assign(at(id), { provider: b.provider ?? s.provider ?? null, model: b.resolvedModel ?? b.requestedModel ?? s.model ?? null, effort: b.effort ?? null });
  }
  return facts;
}

export function buildGraph({ definition, events, run, record, now }) {
  const meta = objectMeta(run);
  const defined = (Array.isArray(definition?.nodes) ? definition.nodes : []).filter((n) => isObject(n) && typeof n.id === 'string');
  const byId = new Map(defined.map((n) => [n.id, n]));
  const ordered = [...(Array.isArray(events) ? events : [])].filter(isObject).sort((a, b) => (a.event_order ?? 0) - (b.event_order ?? 0));
  const steps = new Map();
  const at = (id) => { if (!steps.has(id)) steps.set(id, { id, state: 'pending' }); return steps.get(id); };
  let cancel = null;
  for (const e of ordered) {
    const id = typeof e.step_name === 'string' ? e.step_name : e.data?.node?.id;
    const d = isObject(e.data) ? e.data : {};
    if (e.event_type === 'workflow_cancelled') cancel = d.cancel_reason ?? 'cancelled';
    if (typeof id !== 'string') continue;
    const s = at(id);
    switch (e.event_type) {
      case 'node_started': Object.assign(s, { state: 'running', d }); break;
      case 'node_completed': Object.assign(s, { state: 'completed', d, prior: false }); break;
      case 'node_failed': Object.assign(s, { state: 'failed', d }); break;
      case 'node_skipped': Object.assign(s, { state: 'skipped', d }); break;
      case 'node_skipped_prior_success': Object.assign(s, { state: 'completed', d, prior: true }); break;
      case 'node_suspended': case 'wait_started': s.state = 'waiting'; s.d ??= d; break;
      case 'wait_completed': if (s.state === 'waiting') s.state = 'completed'; break;
      case 'loop_iteration_started': s.pass = Math.max(s.pass ?? 0, d.iteration ?? 0); s.max = d.maxIterations ?? s.max; break;
      case 'loop_iteration_completed': s.passDone = Math.max(s.passDone ?? 0, d.iteration ?? 0); break;
      default:
    }
  }
  const terminal = ordered.findLast((e) => isObject(e.data?.terminal_record))?.data.terminal_record ?? meta.terminal_record;
  for (const n of Array.isArray(terminal?.nodes) ? terminal.nodes : []) {
    if (typeof n?.node_id !== 'string') continue;
    const s = at(n.node_id);
    if (!s.d && ['completed', 'failed', 'skipped'].includes(n.state)) Object.assign(s, { state: n.state, d: { reason: n.reason, cause: n.cause } });
  }
  // A step the console's events do not settle takes its state from the run record.
  for (const [id, state] of Object.entries(isObject(record?.nodes) ? record.nodes : {})) {
    const s = at(id);
    if (!s.d && s.state === 'pending' && typeof state === 'string') s.state = state;
  }
  const facts = recordFacts(record);
  const errors = isObject(record?.nodeErrors) ? record.nodeErrors : {};
  const settled = !ACTIVE.has(run?.status);
  const planned = Array.isArray(meta.terminal_graph?.node_ids) ? meta.terminal_graph.node_ids.filter((x) => typeof x === 'string') : null;
  const ids = [...new Set([...(planned ?? defined.map((n) => n.id)), ...steps.keys()])];
  const gates = new Set(Object.keys(isObject(record?.gates) ? record.gates : {}));
  const nodes = ids.map((id) => {
    const def = byId.get(id) ?? {};
    const s = steps.get(id) ?? { state: 'pending' };
    const d = s.d ?? {};
    const f = facts.get(id) ?? {};
    let state = s.state;
    if (state === 'running' && settled) state = 'stopped';
    const tokens = unknown(d.spend?.tokens) ?? (isObject(d.tokens) ? d.tokens : null);
    const cost = unknown(d.spend?.costUsd) ?? (typeof d.cost_usd === 'number' ? d.cost_usd : undefined);
    const model = d.binding?.model;
    const started = stamp(d.timing?.startedAt ?? d.attempt?.startedAt ?? d.invocation?.startedAt);
    const duration = d.timing?.durationMs ?? d.duration_ms ?? (state === 'running' && started !== null && now ? Math.max(0, now - started) : f.durationMs);
    const hot = ['failed', 'stopped', 'waiting'].includes(state);
    const kind = d.node?.kind ?? def.kind ?? (f.provider ? 'agent' : null);
    const gate = gates.has(id) || def.kind === 'approval';
    const reason = state === 'failed' ? String(d.error ?? errors[id] ?? 'failed, with no error reported')
      : state === 'stopped' ? `the run ${run?.status}${cancel ? ` (${cancel})` : ''} while this step was running`
        : state === 'waiting' ? `waiting for an answer${def.wait?.attention ? ` (${def.wait.attention})` : ''}`
          : state === 'skipped' ? skipWhy(d) : s.prior ? 'kept from an earlier attempt of this run' : null;
    return {
      id, state, hot, reason: reason === null ? null : reason.slice(0, 600),
      round: ROUND.test(id) ? Number(id.match(ROUND)[2]) : null,
      deps: (Array.isArray(def.depends_on) ? def.depends_on : []).filter((x) => typeof x === 'string'),
      trigger: def.trigger_rule ?? null, when: def.when ?? null, kind, gate, bookkeeping: SCRIPT.has(kind) && !gate && QUIET.has(state), pass: s.pass ?? null, passDone: s.passDone ?? null, max: s.max ?? def.loop?.max_iterations ?? null,
      provider: d.binding?.provider ?? d.provider ?? f.provider ?? null,
      model: unknown(model?.resolved) ?? model?.requested ?? (typeof model === 'string' ? model : null) ?? d.model ?? f.model ?? null,
      effort: d.binding?.effort ?? d.effort ?? f.effort ?? null, tokens: isObject(tokens) ? tokens : f.tokens ?? null,
      cost: typeof cost === 'number' ? cost : f.cost ?? null, durationMs: Number.isFinite(duration) ? duration : null,
      about: def.about ?? null, lane: def.lane ?? null,
    };
  });
  return { nodes, differs: Boolean(planned && defined.length && defined.some((n) => !planned.includes(n.id))), fromEvents: !defined.length };
}

// Longest-path levels over every node, so hidden steps keep the order; round nodes (`<name>-r<N>`) are grouped by N,
// each group holding its shown `nodes` and `all` its nodes. A new step or round needs no change here.
export function layout(nodes, shown = () => true) {
  const ids = new Set(nodes.map((n) => n.id));
  const level = new Map(nodes.map((n) => [n.id, 0]));
  for (let i = 0; i < nodes.length; i++) {
    let changed = false;
    for (const n of nodes) for (const d of n.deps) if (ids.has(d) && level.get(d) + 1 > level.get(n.id)) { level.set(n.id, level.get(d) + 1); changed = true; }
    if (!changed) break;
  }
  const rounds = new Map();
  const items = [];
  nodes.forEach((n, order) => {
    if (n.round === null) return shown(n) && items.push({ level: level.get(n.id), order, nodes: [n] });
    if (!rounds.has(n.round)) { rounds.set(n.round, { level: level.get(n.id), order, round: n.round, nodes: [], all: [] }); items.push(rounds.get(n.round)); }
    const g = rounds.get(n.round);
    g.all.push(n);
    if (shown(n)) g.nodes.push(n);
    g.level = Math.min(g.level, level.get(n.id));
  });
  items.sort((a, b) => a.level - b.level || a.order - b.order);
  return { items, level };
}

// ---- rendering ----

const number = (n) => Number(n).toLocaleString('en-US');
export function duration(ms) {
  if (!Number.isFinite(ms) || ms < 0) return null;
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  return m < 60 ? `${m}m ${String(s % 60).padStart(2, '0')}s` : `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m`;
}
const money = (usd) => (typeof usd === 'number' ? `$${usd.toFixed(usd < 1 ? 4 : 2)}` : null);
const word = (s) => String(s).charAt(0).toUpperCase() + String(s).slice(1);

const ICON = { completed: '✓', running: '◌', waiting: '⏸', failed: '✕', stopped: '■', skipped: '⊘', pending: '○' };
const SHIELD = '<svg class="shield" viewBox="0 0 16 16" width="13" height="13" aria-label="gate" role="img" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"><path d="M8 1.75 2.75 3.6v3.9c0 3.1 2.2 5.4 5.25 6.75 3.05-1.35 5.25-3.65 5.25-6.75V3.6z"/></svg>';
const stateIcon = (state) => `<span class="s-icon i-${state}" title="${state}">${ICON[state] ?? '○'}</span>`;

// What kind of step a node is, in plain words, then why it was skipped, failed, stopped or waits (DH-1316).
const KIND = (n) => (n.kind === 'agent' ? `AI step${n.model ? `, ${n.model}` : ''}` : SCRIPT.has(n.kind) ? 'script'
  : n.kind === 'loop' ? `repeats${n.max ? `, up to ${n.max} passes` : ''}` : ['wait', 'approval'].includes(n.kind) ? "waits for a person's answer" : null);
const stepAbout = (n) => [KIND(n), n.gate ? 'gate: the run stops if it fails' : null, ['skipped', 'failed', 'stopped', 'waiting'].includes(n.state) ? n.reason : null].filter(Boolean).join(' · ');

// One node card, one line: status icon, name and gate shield, and the reason of a failed, stopped or waiting step.
// Duration, cost and the step's sentence (with a skip cause) are on hover and, with the rest of its facts, under `details`.
function stepCard(n, { consoleUrl, runId }) {
  const time = n.durationMs === null ? null : duration(n.durationMs);
  const usd = money(n.cost);
  const about = stepAbout(n);
  const quiet = n.hot || n.state === 'skipped' ? null : n.reason;
  const hover = [`duration ${time ?? 'not recorded'}`, `cost ${usd ?? 'not recorded'}`, about, quiet].filter(Boolean).join(' · ');
  const tok = n.tokens ? esc(`in ${number(n.tokens.input ?? 0)}, out ${number(n.tokens.output ?? 0)}${n.tokens.cacheRead ? `, cache read ${number(n.tokens.cacheRead)}` : ''}`) : dash('the step reported no token counts');
  const facts = [['duration', time ? esc(time) : dash('the step reported no duration')], ['cost', usd ? esc(usd) : dash('the step reported no cost')], ['provider', esc(n.provider ?? 'none')], ['model', esc(n.model ?? 'none')], ['effort', esc(n.effort ?? 'none')], ['tokens', tok]]
    .map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join('');
  const flow = [n.deps.length ? `after ${n.deps.join(', ')}` : null, n.trigger ? `trigger ${n.trigger}` : null, n.when ? `when ${n.when}` : null].filter(Boolean).join(' · ');
  const transcript = consoleUrl ? `<a class="transcript" href="${esc(new URL(`console/r/${encodeURIComponent(runId)}?node=${encodeURIComponent(n.id)}`, consoleUrl))}" ${newTab('transcript')}>transcript</a>` : '';
  const passes = n.pass ? `<p class="pass">pass ${n.pass}${n.max ? ` of ${n.max}` : ''}</p><div class="passes">${Array.from({ length: n.pass }, (_, i) => {
    const state = i + 1 <= (n.passDone ?? 0) ? 'completed' : n.state === 'running' ? 'running' : n.state;
    return `<span class="pass-row st-${state}">${stateIcon(state)} Pass ${i + 1}</span>`;
  }).join('')}</div>` : n.kind === 'loop' ? '<p class="pass">loop</p>' : '';
  return `<li class="step st-${n.state}${n.hot ? ' hot' : ''}${n.bookkeeping ? ' bookkeeping' : ''}" data-node="${esc(n.id)}" data-state="${n.state}" title="${esc(hover)}"><div class="step-head">${stateIcon(n.state)}<span class="step-name">${esc(n.id)}</span>${n.gate ? `<span class="gate" title="gate">${SHIELD}</span>` : ''}</div>
${passes}${n.hot ? `<p class="reason">${esc(n.reason)}</p>` : ''}
<details class="more"><summary>${esc(n.state)}</summary>${about ? `<p class="about">${esc(about)}</p>` : ''}<dl class="facts">${facts}</dl>${quiet ? `<p class="why">${esc(quiet)}</p>` : ''}${flow ? `<p class="flow">${esc(flow)}</p>` : ''}${transcript}</details></li>`;
}

// Steps of one dependency level are one column; columns read left to right with an arrow between them.
const ARROW = '<span class="arrow" aria-hidden="true">→</span>';
const columns = (nodes, level, link) => {
  const cols = new Map();
  for (const n of nodes) cols.set(level.get(n.id), [...(cols.get(level.get(n.id)) ?? []), n]);
  return [...cols.entries()].sort((a, b) => a[0] - b[0]).map(([at, col]) => `<ul class="level" data-level="${at}">${col.map((n) => stepCard(n, link)).join('')}</ul>`).join(ARROW);
};

// `chips` maps a round number to its result chip ({ text, state }), shown in that round's header. Bookkeeping steps are
// drawn only with `all`; a round header counts the drawn steps.
export function renderGraph(graph, link, chips = new Map(), all = false) {
  const { items, level } = layout(graph.nodes, all ? undefined : (n) => !n.bookkeeping);
  const out = [];
  let run = [];
  const flush = () => { if (run.length) out.push(columns(run, level, link)); run = []; };
  for (const item of items) {
    if (item.round === undefined) { run.push(...item.nodes); continue; }
    flush();
    const counts = {};
    for (const n of item.nodes) counts[n.state] = (counts[n.state] ?? 0) + 1;
    // A round did not run when all its steps were skipped but for a completed round check (`<loop>-check-r<N>`, all_done).
    const skipped = item.all.some((n) => n.state === 'skipped') && item.all.every((n) => n.state === 'skipped' || (n.state === 'completed' && CHECK.test(n.id)));
    out.push(`<details class="round${skipped ? ' all-skipped' : ''}"${skipped ? '' : ' open'} data-round="${item.round}"><summary>${skipped ? `Round ${item.round} skipped, not needed` : `Round ${item.round} ${chips.has(item.round) ? `${chip(chips.get(item.round).text, `chip round-chip v-${chips.get(item.round).state}`)} ` : ''}<span class="muted">${Object.entries(counts).map(([k, v]) => `${v} ${k}`).join(', ')}</span>`}</summary><div class="round-body">${columns(item.nodes, level, link)}</div></details>`);
  }
  flush();
  return `<div class="graph">${out.join(ARROW)}</div>`;
}

const taskLink = (project, id) => (typeof id === 'string' && TASK.test(id) ? `<a href="/p/${encodeURIComponent(project.key)}/task/${encodeURIComponent(id)}">${esc(id)}</a>` : '<span class="muted">no task recorded</span>');
const runHref = (project, id) => `/p/${encodeURIComponent(project.key)}/workflows/run/${encodeURIComponent(id)}`;
const runLink = (project, id, text = id.slice(0, 8)) => `<a class="run-link" href="${runHref(project, id)}">${esc(text)}</a>`;

// DH-1373: with no console started the pages say so in one quiet line, with the sidebar's link that starts it.
export const isIdle = (live) => live.unavailable.some((u) => u.idle);
export const idleLine = (key, what) => `<p class="muted idle">No console is running, so ${what}. The <a href="/p/${encodeURIComponent(key)}/open/console" ${newTab('Archon console')}>Archon console</a> link in the sidebar starts it.</p>`;

function notes(live) {
  const items = live.unavailable.filter((u) => !u.idle).map((u) => `<li class="unavailable">${esc(u.source)} is unavailable: ${esc(u.reason)}. Recorded history is shown.</li>`);
  if (live.omitted.length) items.push(`<li class="unavailable">${live.omitted.length} Archon run${live.omitted.length === 1 ? '' : 's'} could not be proved to belong to this checkout and ${live.omitted.length === 1 ? 'is' : 'are'} omitted: ${esc(live.omitted.map((id) => id.slice(0, 8)).join(', '))}.</li>`);
  return items.length ? `<ul class="notes">${items.join('')}</ul>` : '';
}

const archonLink = (ctx, text = 'Open Archon') => (ctx.consoleUrl ? `<a href="${esc(ctx.consoleUrl)}" ${newTab(text)}>${text}</a>` : '');
const verdictChip = (status) => (status ? chip(word(status), `chip v-${status}`) : dash('no verdict recorded yet'));
// The run id, its attempt and Archon's own status, folded away: a person reads the task, workflow and verdict first.
const idToggle = (id, attempt, status) => `<details class="run-id"><summary>Run id</summary><code>${esc(id)}</code>${attempt ? ` attempt ${esc(attempt)}` : ''} · ${status ? `Archon status: ${esc(status)}` : 'Archon does not list it'}</details>`;
const sum = (values) => { const v = values.filter((x) => typeof x === 'number' && x > 0); return v.length ? v.reduce((a, b) => a + b, 0) : null; };

// What a drawn run's events say: its round, the steps it is on, and token and cost totals over its steps.
function summarize(drawn, ctx, record = null) {
  const graph = buildGraph({ ...drawn, record, now: ctx.now });
  const busy = graph.nodes.filter((n) => ['running', 'waiting'].includes(n.state));
  const current = busy.length ? busy : graph.nodes.filter((n) => ['failed', 'stopped'].includes(n.state));
  const round = Math.max(0, ...graph.nodes.filter((n) => n.round !== null && n.state !== 'pending').map((n) => n.round));
  const unread = drawn.errors.some((e) => e.source.startsWith('Archon run detail'));
  const step = unread ? 'not read' : current.length ? current.map((n) => n.id).join(', ') : 'none running';
  return {
    graph, step, unread, roundStep: round && !unread ? `Round ${round} · ${step}` : step,
    tokens: sum(graph.nodes.map((n) => (n.tokens ? (n.tokens.input ?? 0) + (n.tokens.output ?? 0) : null))), usd: sum(graph.nodes.map((n) => n.cost)),
  };
}

// The task an Archon run is for: its launch row in the journal, else the task its message names.
const runTask = (run, journal) => journal.launches.get(run.id)?.task ?? /^Backlog task (\S+)/.exec(run.user_message ?? '')?.[1] ?? null;

// DH-1234: each task's newest active run as `running`, or `waiting` when Archon has paused it at its decision wait, from
// the journal and console list this view reads. `unavailable` names each failing source; then no state is known. A
// checkout with no registered codebase has no live runs, so that is not a failure.
export async function taskRunStates(project, ctx) {
  const journal = readJournal(project.dir);
  const live = await liveRuns(project, ctx, journal);
  const unavailable = live.legacy ? [{ source: 'Archon console', reason: 'it is a 0.14.0 console, which this page does not read' }]
    : live.unavailable.filter((u) => u.reason !== NO_CODEBASE);
  const states = new Map();
  if (unavailable.length) return { states, unavailable };
  const active = live.runs.filter((x) => ACTIVE.has(x.status)).sort((a, b) => (stamp(b.started_at) ?? 0) - (stamp(a.started_at) ?? 0));
  for (const run of active) {
    const task = runTask(run, journal);
    if (task && !states.has(task)) states.set(task, run.status === 'paused' ? 'waiting' : 'running');
  }
  return { states, unavailable };
}

// The table rows: active runs first (newest start first), then the journal's verdict rows (newest settled first).
export function activeRows(project, ctx, active, drawnById, journal) {
  return active.map((run) => {
    const drawn = drawnById.get(run.id);
    const started = stamp(run.started_at);
    return {
      run: run.id, attempt: null, task: runTask(run, journal),
      workflow: run.workflow_name ?? null, step: drawn?.summary.step ?? 'not read', roundStep: drawn?.summary.roundStep ?? 'not read', elapsed: started !== null ? duration(ctx.now - started) : null,
      elapsedWhy: 'Archon names no start time', unread: drawn ? 'not read: its Archon run detail could not be read' : `not read: only the newest ${limits(ctx).drawn} active runs are read`,
      verdict: run.status, tokens: drawn ? drawn.summary.tokens : 'not read', usd: drawn ? drawn.summary.usd : 'not read',
      sub: `started ${ago(run.started_at, ctx.now)}`, id: idToggle(run.id, null, run.status),
    };
  });
}
const settledRows = (rows, liveById, ctx) => rows.map((r) => ({
  run: r.run, attempt: r.attempt, task: r.task, workflow: r.workflow, roundStep: 'not read', unread: 'not read: Archon is read for active runs only',
  elapsed: duration(r.durationMs), elapsedWhy: r.recordStatus === 'readable' ? 'the run record holds no start or end time' : `no run record (${r.recordStatus})`,
  verdict: r.verdict, tokens: r.tokens, usd: r.usd,
  sub: `settled ${ago(r.at, ctx.now)}`, id: idToggle(r.run, r.attempt, liveById.get(r.run)?.status),
}));

const FOLD = 8;
const HEADERS = ['Task', 'Workflow', 'Round / step', 'Elapsed', 'Verdict', 'Tokens', 'Cost'];

// The first FOLD rows, the rest under a "Show N more" toggle that is open when it holds the selected run.
function runsTable(project, rows, selected) {
  if (!rows.length) return '<p class="empty">No recorded runs and no active runs.</p>';
  const cell = (v, r, why, show) => (v === null || v === undefined ? dash(why) : v === 'not read' ? dash(r.unread) : esc(show(v)));
  const tr = (r) => `<tr data-run="${esc(r.run)}"${r.run === selected ? ' class="selected" aria-selected="true"' : ''}><td>${taskLink(project, r.task)}</td>
<td><a class="run-link" href="${runHref(project, r.run)}">${esc(r.workflow ?? 'unnamed workflow')}</a><div class="sub">${r.sub}</div>${r.id}</td>
<td>${cell(r.roundStep, r, 'no step recorded', String)}</td><td>${cell(r.elapsed, r, r.elapsedWhy, String)}</td><td>${verdictChip(r.verdict)}</td>
<td class="num">${cell(r.tokens, r, 'no token count was recorded', number)}</td><td class="num">${cell(r.usd, r, 'no cost was recorded', money)}</td></tr>`;
  const rest = rows.slice(FOLD);
  // DH-1372: each table scrolls sideways in its own box, so a narrow screen never scrolls the page.
  const box = (part) => `<div class="runs-scroll">${table('runs', HEADERS, part.map(tr).join(''))}</div>`;
  const more = rest.length ? `<details class="fold"${rest.some((r) => r.run === selected) ? ' open' : ''}><summary>Show ${rest.length} more</summary>${box(rest)}</details>` : '';
  return `${box(rows.slice(0, FOLD))}${more}`;
}

// The panel beside the table for the selected run, with one timing bar per step (width proportional to its duration).
function runPanel(project, { title, row, summary }) {
  const nodes = summary?.graph.nodes ?? [];
  const most = Math.max(0, ...nodes.map((n) => n.durationMs ?? 0));
  const bars = nodes.map((n) => {
    const width = most > 0 && n.durationMs !== null ? (100 * n.durationMs) / most : 0;
    return `<li data-step="${esc(n.id)}"><span class="t-name">${esc(n.id)}</span>${bar(width, `st-${n.state}`)}<span class="t-time">${n.state === 'skipped' ? 'skipped' : n.durationMs === null ? dash('the step reported no duration') : esc(duration(n.durationMs))}</span></li>`;
  }).join('');
  const facts = [['Workflow', row?.workflow ? esc(row.workflow) : dash('no workflow name recorded')], ['Current step', esc(summary ? summary.step : 'not read')],
    ['Elapsed', row?.elapsed ? esc(row.elapsed) : dash(row?.elapsedWhy ?? 'no start or end time recorded')], ['Verdict', verdictChip(row?.verdict)], ['Task', taskLink(project, row?.task)]];
  return `<aside class="run-panel" data-panel="${esc(row?.run ?? '')}"><h2>${esc(title)}</h2><dl class="panel-facts">${facts.map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join('')}</dl>
<h3>Step timings</h3>${bars ? `<ul class="timings">${bars}</ul>` : '<p class="muted">No step timings: the step graph was not read.</p>'}</aside>`;
}

// DH-1423: the project's installed definition is canonical; the console's is drawn only when that file cannot be read,
// and the missing file is named.
function withDefinition(project, drawn, workflow) {
  const found = readDefinition(project.dir, workflow);
  return found.definition ? { ...drawn, definition: found.definition, errors: drawn.errors.filter((e) => e.source !== 'Archon workflow definition') }
    : { ...drawn, errors: [...drawn.errors, { source: 'Workflow definition', reason: found.error }] };
}

// The console's list and its newest active runs drawn, bounded by LIMITS.drawn; the Overview reads only this.
export async function readActive(project, ctx, journal) {
  const live = await liveRuns(project, ctx, journal);
  const active = live.runs.filter((x) => ACTIVE.has(x.status)).sort((a, b) => (stamp(b.started_at) ?? 0) - (stamp(a.started_at) ?? 0));
  const cache = new Map();
  const drawn = live.reader ? await Promise.all(active.slice(0, limits(ctx).drawn).map(async (x) => withDefinition(project, await drawRun(live, x, cache), x.workflow_name))) : [];
  const drawnById = new Map(drawn.map((d) => [d.run.id, { ...d, summary: summarize(d, ctx) }]));
  return { live, active, cache, drawn, drawnById };
}

// The live reads both pages share: the journal rows, the console list, and the newest active runs drawn. `pick` chooses
// the verdict rows whose run records are read (the run page: the newest LIMITS.recent).
async function readRuns(project, ctx, pick = (journal) => journal.verdicts.slice(0, limits(ctx).recent)) {
  const journal = readJournal(project.dir);
  const readRecord = runRecordReader(project.dir);
  const recorded = pick(journal).map((v) => recordedRow(v, journal, readRecord));
  const { live, active, cache, drawn, drawnById } = await readActive(project, ctx, journal);
  const liveById = new Map(live.runs.map((x) => [x.id, x]));
  return { journal, readRecord, recorded, live, active, cache, drawn, drawnById, liveById };
}

function liveNote(project, ctx, live) {
  if (isIdle(live)) return idleLine(project.key, 'live runs are not shown; recorded history is');
  if (live.legacy) return `<p class="unavailable">Live runs and step graphs are unavailable: the console is a 0.14.0 console, which this page does not read. ${archonLink(ctx)}</p>`;
  return live.unavailable.length && !live.runs.length ? '<p class="unavailable">Live runs are unavailable; see the notes above.</p>' : '';
}

// The table with one run selected, the panel beside it and the run's step graph under both (the Workflows list page).
function split(table, panel, graph) {
  return `<div class="runs-split"><div class="runs-main">${table}</div>${panel}</div>${graph}`;
}
// A run page: the run's step graph with its panel beside it first, then the runs table with the run selected.
const runSplit = (table, panel, graph) => `<div class="runs-split"><div class="runs-main">${graph}</div>${panel}</div><section class="runs-section"><h2>Runs</h2>${table}</section>`;
// `href` is the run's page; with `all` every step is drawn, else bookkeeping steps are hidden behind a link to `?steps=all`.
const graphSection = (drawn, summary, ctx, id, { href, all = false, chips, note = '' } = {}) => {
  const shown = summary.graph.nodes.length > 0;
  const hidden = summary.graph.nodes.filter((n) => n.bookkeeping).length;
  const line = !hidden ? '' : all ? `<p class="muted steps-line">All steps shown, the ${hidden} bookkeeping ${hidden === 1 ? 'step' : 'steps'} dashed · <a href="${href}">Hide bookkeeping steps</a></p>`
    : `<p class="muted steps-line">${hidden} bookkeeping ${hidden === 1 ? 'step' : 'steps'} hidden · <a href="${href}?steps=all">Show all steps</a></p>`;
  return `<section class="graph-section"><h2>Step graph</h2>${drawn.errors.map((e) => `<p class="unavailable">${esc(e.source)} is unavailable: ${esc(e.reason)}.</p>`).join('')}${note}${line}${shown ? renderGraph(summary.graph, { consoleUrl: ctx.consoleUrl, runId: id }, chips, all) : ''}
${drawn.run.status ? `<p class="muted">Archon lifecycle status: ${esc(drawn.run.status)}</p>` : ''}</section>`;
};

// DH-1400: the list page pages and filters the journal's verdict rows by the journal's own fields (its launch row's task,
// its workflow, its verdict), so only the shown page's run records are read. An invalid value is ignored.
export const VERDICTS = ['passed', 'blocked', 'failed', 'paused', 'interrupted', 'retired', 'running', 'queued', 'pending'];
const FILTERS = ['task', 'workflow', 'verdict'];
const journalWorkflows = (journal) => [...new Set([...journal.verdicts, ...journal.launches.values()].map((r) => r.workflow).filter((w) => typeof w === 'string' && w))].sort();
function listQuery(query, workflows) {
  const get = (k) => String(query?.get(k) ?? '').trim();
  const task = get('task');
  return {
    page: /^[1-9]\d{0,8}$/.test(get('page')) ? Number(get('page')) : 1, task: task.length <= 64 && TASK.test(task) ? task : null,
    workflow: workflows.includes(get('workflow')) ? get('workflow') : null, verdict: VERDICTS.includes(get('verdict')) ? get('verdict') : null,
  };
}
const matches = (f, row) => FILTERS.every((k) => !f[k] || row[k] === f[k]);
function listHref(project, f, page) {
  const q = new URLSearchParams([...FILTERS.filter((k) => f[k]).map((k) => [k, f[k]]), ...(page ? [['page', String(page)]] : [])]).toString();
  return esc(`/p/${encodeURIComponent(project.key)}/workflows${q ? `?${q}` : ''}`);
}
function listPage(journal, query, size) {
  const workflows = journalWorkflows(journal);
  const f = listQuery(query, workflows);
  const filtered = journal.verdicts.filter((v) => matches(f, { task: journal.launches.get(v.run)?.task, workflow: v.workflow ?? journal.launches.get(v.run)?.workflow, verdict: v.verdict }));
  const from = (f.page - 1) * size;
  return { f, workflows, filtered, from, shown: filtered.slice(from, from + size), filtering: FILTERS.some((k) => f[k]) };
}
function filterForm(project, { f, workflows }) {
  const opt = (v, cur, label = v) => `<option value="${esc(v)}"${v === (cur ?? '') ? ' selected' : ''}>${esc(label)}</option>`;
  const base = listHref(project, {}, null);
  return `<form class="run-filter" method="get" action="${base}"><label>Task <input type="text" name="task" value="${esc(f.task ?? '')}" placeholder="task id" size="10"></label>
<label>Workflow <select name="workflow">${opt('', f.workflow, 'any')}${workflows.map((w) => opt(w, f.workflow)).join('')}</select></label>
<label>Verdict <select name="verdict">${opt('', f.verdict, 'any')}${VERDICTS.map((v) => opt(v, f.verdict, word(v))).join('')}</select></label>
<button type="submit">Filter</button> <a href="${base}">Clear filters</a></form>`;
}
// The range line with Previous and Next links that keep the filters, or, past the last page, an empty line with page 1.
function pager(project, list, total) {
  const { f, from, shown, filtering, filtered } = list;
  if (!shown.length && f.page > 1) return `<p class="empty">No runs on page ${f.page}: ${filtered.length} recorded run${filtered.length === 1 ? '' : 's'} match. <a href="${listHref(project, f, 1)}">Go to page 1</a></p>`;
  const of = filtering ? `, filtered from ${total}` : '';
  const range = shown.length ? `Runs ${from + 1}–${from + shown.length} of ${filtered.length}${of}` : filtering ? `No recorded runs match these filters${of}` : '';
  const prev = f.page > 1 ? ` <a rel="prev" href="${listHref(project, f, f.page - 1)}">Previous</a>` : '';
  const next = from + shown.length < filtered.length ? ` <a rel="next" href="${listHref(project, f, f.page + 1)}">Next</a>` : '';
  return range ? `<nav class="pager"><span class="muted">${esc(range)}.</span>${prev}${next}</nav>` : '';
}

async function workflowsView(project, ctx, query) {
  let list;
  const { journal, recorded, live, active, drawn, drawnById, liveById } = await readRuns(project, ctx, (j) => (list = listPage(j, query, limits(ctx).recent)).shown);
  // Active runs sit above the recorded rows on page 1 only, under the same filters (the verdict is Archon's status).
  const shownActive = list.f.page === 1 ? active.filter((run) => matches(list.f, { task: runTask(run, journal), workflow: run.workflow_name, verdict: run.status })) : [];
  const rows = [...activeRows(project, ctx, shownActive, drawnById, journal), ...settledRows(recorded, liveById, ctx)];
  const sources = [journal.error ? `The run journal cannot be read: ${journal.error}` : journal.missing ? 'This project has no run journal yet.' : null,
    journal.unreadable ? `${journal.unreadable} unreadable journal line${journal.unreadable === 1 ? ' was' : 's were'} skipped.` : null].filter(Boolean);
  // The panel and graph follow the shown active rows: the newest drawn one among them, none on later pages.
  const first = shownActive.map((x) => drawnById.get(x.id)).find(Boolean);
  const row = first && rows.find((r) => r.run === first.run.id);
  const counts = [shownActive.length && active.length > drawn.length ? `Round, step, tokens and cost are read for the newest ${drawn.length} active runs; the other ${active.length - drawn.length} show a dash, open them in Archon.` : null].filter(Boolean);
  const outOfRange = list.f.page > 1 && !list.shown.length;
  const empty = list.filtering && !rows.length ? `<p class="empty">No runs match these filters. <a href="${listHref(project, {}, null)}">Show all runs</a></p>` : runsTable(project, rows, first?.run.id);
  const table = `${filterForm(project, list)}${counts.map((c) => `<p class="muted">${esc(c)}</p>`).join('')}${pager(project, list, journal.verdicts.length)}${outOfRange ? '' : empty}`;
  return `<h1>Workflows ${badge(project.name)}</h1>
<p class="lead">Run progress, verdicts and resource use of this checkout, read when you load the page; reload to refresh. A settled run's verdict, time, tokens and cost come from the project's run journal and run records; an active run's from Archon. A value that was never recorded is a dash; hover it for the reason. Open a run for its steps, tools, log and artifacts; for controls open it in Archon. ${archonLink(ctx)}</p>
${sources.map((s) => `<p class="unavailable">${esc(s)}</p>`).join('')}${notes(live)}${liveNote(project, ctx, live)}${drawn.filter((d) => drawnById.get(d.run.id) !== first).flatMap((d) => d.errors).map((e) => `<p class="unavailable">${esc(e.source)} is unavailable: ${esc(e.reason)}.</p>`).join('')}
${first ? split(table, runPanel(project, { title: row.task ?? row.workflow ?? 'Active run', row, summary: first.summary }), graphSection(first, first.summary, ctx, first.run.id, { href: runHref(project, first.run.id) })) : table}`;
}

// The result chip of each drawn round, read once from the artifacts folder the run's journal row names (none: no chips).
const roundChips = (project, row, summary) => (row?.artifacts && summary
  ? roundResults(path.resolve(project.dir, row.artifacts), summary.graph.nodes.map((n) => n.round).filter((n) => n !== null)) : new Map());

// The shipped workflows as a person names them; any other workflow keeps its own name.
const NOUN = { 'hornbook-task': 'Build', 'hornbook-groom': 'Groom', 'hornbook-recheck': 'Recheck', 'hornbook-adjudicate': 'Adjudication', 'hornbook-integrate': 'Landing', 'hornbook-selftest': 'Self-test' };

// One line on what the run is for and where it stands (DH-1316): the verdict, then from a read step graph its round, the
// steps done and the step that failed, waits or runs. With no graph read, the noun, task and verdict alone.
function runSummary({ workflow, task, verdict, summary }) {
  const head = `${NOUN[workflow] ?? workflow} of ${task}: ${verdict ?? 'no verdict recorded'}`;
  const nodes = summary && !summary.unread ? summary.graph.nodes : [];
  if (!nodes.length) return head;
  const round = Math.max(0, ...nodes.filter((n) => n.round !== null && !['skipped', 'pending'].includes(n.state)).map((n) => n.round));
  const failed = nodes.find((n) => n.state === 'failed');
  const waiting = nodes.find((n) => n.state === 'waiting');
  const running = nodes.filter((n) => n.state === 'running').map((n) => n.id);
  const where = failed ? ` · failed at ${failed.id}: ${failed.reason}` : waiting ? ` · waiting for an answer at ${waiting.id}` : running.length ? ` · running ${running.join(', ')}` : '';
  return `${head}${round ? ` · round ${round}` : ''} · ${nodes.filter((n) => n.state === 'completed').length} of ${nodes.length} steps done${where}`;
}

async function runView(project, ctx, id, q, all) {
  if (!ID.test(id)) return null;
  const { journal, readRecord, recorded, live, active, cache, drawnById, liveById } = await readRuns(project, ctx);
  const settled = journal.verdicts.filter((v) => v.run === id).map((v) => recordedRow(v, journal, readRecord));
  const found = live.runs.find((x) => x.id === id);
  if (!settled.length && !found && !journal.launched.has(id)) return null;
  const first = settled[0];
  const workflow = first?.workflow ?? found?.workflow_name ?? journal.launches.get(id)?.workflow ?? null;
  // DH-1423: the graph is the installed definition and the record runSources accepts, so it reads no console; a listed
  // run adds its live state. A refused record keeps only its gates, as the journal's record gave them before.
  const sources = first ? runSources(project, id, verdictRow(journal, id), readRecord) : null;
  const record = sources?.record ?? (first?.record ? { gates: first.record.gates } : null);
  const listed = drawnById.get(id) ?? (found && !live.legacy ? withDefinition(project, await drawRun(live, found, cache), workflow) : null);
  const drawn = listed ?? withDefinition(project, { run: { id, status: sources?.record?.status ?? null, workflow_name: workflow }, events: [],
    definition: null, errors: sources?.refused ? [{ source: 'Run record', reason: sources.refused }] : [] }, workflow);
  const summary = summarize(drawn, ctx, record);
  const rows = [...activeRows(project, ctx, active, drawnById, journal), ...settledRows(recorded, liveById, ctx)];
  if (!rows.some((r) => r.run === id)) rows.push(...settledRows(settled, liveById, ctx));
  const row = rows.find((r) => r.run === id);
  if (row && summary && row.roundStep === 'not read' && ACTIVE.has(found?.status)) Object.assign(row, { roundStep: summary.roundStep, tokens: summary.tokens, usd: summary.usd });
  // A run with no verdict that the console does not draw shows its defined steps as pending, and says why.
  const note = first || listed ? '' : isIdle(live) ? idleLine(project.key, 'live step states are not shown')
    : `<p class="muted">Archon does not list this run for this checkout, so live step states are not shown.</p>`;
  const graph = graphSection(drawn, summary, ctx, id, { href: runHref(project, id), all, chips: roundChips(project, first, summary), note });
  const heading = workflow ?? 'Workflow run';
  const title = row?.task ?? first?.task ?? heading;
  const status = first?.verdict ?? found?.status;
  return `<p class="crumb"><a href="/p/${encodeURIComponent(project.key)}/workflows">Workflows</a> / ${esc(title)}</p>
<h1>${esc(heading)}${status ? ` ${badge(word(status))}` : ''}</h1>
<p class="run-summary">${esc(runSummary({ workflow: heading, task: row?.task ?? id.slice(0, 8), verdict: status, summary }))}</p>
<p class="lead">${first ? `Verdict ${esc(word(first.verdict))}, took ${first.durationMs === null ? dash(row?.elapsedWhy ?? 'no start or end time recorded') : esc(duration(first.durationMs))}, cost ${first.usd === null ? dash('no cost was recorded') : esc(money(first.usd))}. Task ${taskLink(project, first.task)}.` : 'Hornbook has recorded no verdict for this run.'}</p>
<details class="run-id"><summary>Run id and stable link</summary><p>Run <code>${esc(id)}</code></p>${stableLink(runHref(project, id))}</details>
${notes(live)}${runSplit(runsTable(project, rows, id), runPanel(project, { title, row: row ?? { run: id, workflow: found?.workflow_name, verdict: found?.status }, summary }), graph)}
${runDetail(project, id, { row: verdictRow(journal, id), readRecord, q, now: ctx.now })}`;
}

// The run's newest verdict row, with the Claude configuration its launch row names when the verdict row has none.
function verdictRow(journal, id) {
  const row = journal.verdicts.find((v) => v.run === id);
  return row && { ...row, claudeConfig: row.claudeConfig ?? journal.launches.get(id)?.claudeConfig };
}

// One artifact of a run the project's journal records; it reads no console.
function runArtifact(project, id, rel, q, now) {
  if (!ID.test(id)) return null;
  const journal = readJournal(project.dir);
  return artifactView(project, id, rel, { row: verdictRow(journal, id), readRecord: runRecordReader(project.dir), q, now });
}

// The runs section of a task detail: recorded rows only (the journal), so it never waits on the console.
export function taskRuns(project, taskId, ctx) {
  const journal = readJournal(project.dir);
  const readRecord = runRecordReader(project.dir);
  const rows = [];
  let scanned = 0;
  for (const v of journal.verdicts) {
    if (rows.length >= limits(ctx).recent || scanned >= limits(ctx).taskRuns) break;
    scanned++;
    const row = recordedRow(v, journal, readRecord);
    if (row.task === taskId) rows.push(row);
  }
  const key = encodeURIComponent(project.key);
  const list = rows.length ? rows.map((r) => `<li>${runLink(project, r.run, `${r.run.slice(0, 8)}${r.attempt ? ` attempt ${r.attempt}` : ''}`)} ${esc(r.workflow ?? '')} <span class="verdict v-${esc(r.verdict)}">${esc(r.verdict)}</span> ${esc(r.at ?? '')}</li>`).join('')
    : '<li class="empty">No recorded runs for this task.</li>';
  return `<section><h2>Workflow runs</h2><ul class="task-runs">${list}</ul><p class="muted"><a href="/p/${key}/workflows?task=${esc(encodeURIComponent(taskId))}">All workflow runs</a></p></section>`;
}

const WORKFLOW_STYLE = `
.notes{margin:0 0 16px;padding:0;list-style:none}
.unavailable{margin:6px 0;padding:8px 12px;background:var(--warn-bg);color:var(--warn);border-radius:10px;font-size:14px}
.muted{color:var(--muted);font-size:13px;font-weight:500}
.runs-split{display:flex;flex-wrap:wrap;gap:16px;align-items:flex-start;margin:0 0 18px}
.runs-main{flex:3 1 560px;min-width:0}
.runs-scroll{overflow-x:auto;max-width:100%;background:var(--panel);border:1px solid var(--line);border-radius:var(--radius);box-shadow:var(--shadow)}
table.runs{width:100%;border-collapse:separate;border-spacing:0;font-size:14px}
table.runs th,table.runs td{padding:9px 12px;text-align:left;border-bottom:1px solid var(--line);vertical-align:top}
table.runs th{font-size:13px;font-weight:650;color:var(--muted);white-space:nowrap}table.runs td{white-space:nowrap}table.runs td:nth-child(2){white-space:normal;min-width:220px}
table.runs tr:last-child td{border-bottom:0}
table.runs td.num{font-variant-numeric:tabular-nums}
table.runs tr.selected td{background:var(--accent-soft);border-top:1px solid var(--accent);border-bottom:1px solid var(--accent)}
table.runs tr.selected td:first-child{border-left:1px solid var(--accent);border-radius:8px 0 0 8px}table.runs tr.selected td:last-child{border-right:1px solid var(--accent);border-radius:0 8px 8px 0}
.run-link{font-weight:600}.sub{margin-top:2px;color:var(--muted);font-size:12px}
details.run-id{margin-top:2px;color:var(--muted);font-size:12px}details.run-id>summary{cursor:pointer}details.run-id code{overflow-wrap:anywhere}
details.fold{margin:8px 0 0}details.fold>summary{cursor:pointer;color:var(--accent);font-weight:600;margin-bottom:8px}
.ago,.dash{cursor:help}.dash{color:var(--muted)}
.chip{display:inline-block;padding:1px 10px;border-radius:7px;font-size:12px;font-weight:650;background:var(--panel-2);color:var(--muted);white-space:nowrap}
.v-passed,.v-completed{background:var(--ok-bg);color:var(--ok)}.v-running,.v-pending,.v-queued{background:var(--accent-soft);color:var(--accent)}
.v-blocked,.v-failed{background:var(--bad-bg);color:var(--bad)}.v-paused,.v-interrupted{background:var(--warn-bg);color:var(--warn)}
.verdict{font-weight:650}
.run-panel{flex:1 1 260px;max-width:380px;padding:16px 18px;background:var(--panel);border:1px solid var(--line);border-radius:var(--radius);box-shadow:var(--shadow)}
.run-panel h2{margin:0 0 10px;font-size:20px}.run-panel h3{margin:16px 0 8px;padding-top:12px;border-top:1px solid var(--line);font-size:15px}
.panel-facts{display:grid;gap:4px;margin:0;font-size:14px}.panel-facts div{display:grid;grid-template-columns:110px 1fr}.panel-facts dt{color:var(--muted)}.panel-facts dd{margin:0}
.timings{list-style:none;margin:0;padding:0;display:grid;gap:6px;font-size:13px}
.timings li{display:grid;grid-template-columns:1fr auto;gap:0 10px}.t-name{grid-column:1/-1}.t-time{color:var(--muted);font-size:12px}
.bar{height:8px;border-radius:999px;background:var(--panel-2);overflow:hidden;align-self:center}.bar .fill{display:block;height:100%;border-radius:999px;background:var(--accent)}
.bar .fill.st-completed{background:#60a5fa}.bar .fill.st-failed{background:#ef4444}
.graph-section{padding:16px 18px;background:var(--panel);border:1px solid var(--line);border-radius:var(--radius);box-shadow:var(--shadow)}
.graph-section h2{margin:0 0 12px;font-size:17px}
.runs-section h2{margin:0 0 10px;font-size:17px}
.graph,.round-body{display:flex;flex-wrap:wrap;align-items:center;gap:10px}
.arrow{color:var(--muted);font-size:18px}
.level{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:8px}
details.round{border:1px solid var(--line);border-radius:12px;padding:8px 10px;background:var(--panel-2)}
details.round>summary{cursor:pointer;font-weight:650;margin-bottom:6px}
details.round.all-skipped{opacity:.55;border-style:dashed}details.round.all-skipped>summary{margin:0;font-weight:500}
.step{width:200px;padding:7px 10px;background:var(--panel);border:1px solid var(--line);border-radius:9px;font-size:12px}
.step-head{display:flex;gap:6px;align-items:center}.step-name{font-weight:700;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:12.5px;overflow-wrap:anywhere}
.s-icon{flex:none;width:14px;text-align:center;font-weight:700}.gate{margin-left:auto;display:inline-flex;color:var(--muted)}
.step.bookkeeping{border-style:dashed}.steps-line{margin:0 0 10px}
.st-completed.step{background:var(--ok-step);border-color:var(--ok-step-line)}.st-completed>.s-icon,.i-completed{color:#15803d}
.st-running.step,.st-waiting.step{background:var(--accent-soft);border-color:var(--accent)}.i-running,.i-waiting{color:var(--accent)}
.st-skipped.step,.st-pending.step{opacity:.7}.i-failed,.i-stopped{color:#b91c1c}
.step.hot{background:var(--bad-step);border-color:#b91c1c;box-shadow:0 0 0 2px rgba(185,28,28,.18)}
.pass{margin:4px 0 2px 20px;color:var(--accent);font-weight:650}
.passes{display:flex;flex-direction:column;gap:2px;margin:0 0 0 20px;padding:4px;border-radius:7px;background:var(--panel)}.pass-row{display:flex;gap:6px;padding:1px 4px;border-radius:5px}.pass-row.st-running{background:var(--accent-soft)}
.more{margin:4px 0 0 20px}.more summary{cursor:pointer;color:var(--muted)}
.facts{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:2px 10px;margin:6px 0 0}.facts div{min-width:0}
.facts dt{font-size:12px;text-transform:uppercase;letter-spacing:.05em;color:var(--muted)}.facts dd{margin:0;overflow-wrap:anywhere}
.run-summary{margin:0 0 8px;font-size:16px;font-weight:600}.about{margin:6px 0 0;font-weight:600;overflow-wrap:anywhere}
.reason{margin:5px 0 0;font-weight:600;overflow-wrap:anywhere}.flow,.why{margin:6px 0 0;color:var(--muted);font-size:12px}
.task-runs{list-style:none;margin:0 0 8px;padding:0}.task-runs li{padding:4px 0}
.run-filter{display:flex;flex-wrap:wrap;gap:8px 14px;align-items:center;margin:0 0 10px;font-size:14px}.run-filter label{display:flex;gap:6px;align-items:center}
.pager{display:flex;gap:14px;align-items:baseline;margin:0 0 10px}.pager a{font-weight:600}
`;

// DH-1229's Workflows view (DH-1256): it reads the console and the journal through the page context. A run the listing
// does not hold throws `No such run.`, which the request handler answers with 404.
export const WORKFLOWS_VIEW = {
  id: 'workflows', label: 'Workflows', keepOnSwitch: true, style: WORKFLOW_STYLE + DETAIL_STYLE,
  icon: '<svg class="icon workflows" viewBox="0 0 16 16" width="15" height="15" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><rect x="1.75" y="2" width="4.5" height="4" rx="1"/><rect x="9.75" y="2" width="4.5" height="4" rx="1"/><rect x="5.75" y="10" width="4.5" height="4" rx="1"/><path d="M4 6v1.5c0 .8.6 1.5 1.5 1.5H8m4-3v1.5c0 .8-.6 1.5-1.5 1.5H8m0 0v1"/></svg>',
  help: '<strong>Workflows</strong> shows runs, step graphs and each run\'s steps, tools, log and artifacts.',
  route: async ({ project, parts, query, ctx }) => {
    const artifact = parts.length >= 7 && parts[3] === 'run' && parts[5] === 'artifact';
    if (parts[2] !== 'workflows' || !(parts.length === 3 || (parts.length === 5 && parts[3] === 'run') || artifact)) return null;
    if (project.error) return errorView(project, project.error);
    const q = String(query?.get('q') ?? '').slice(0, 200);
    const body = parts.length === 3 ? await workflowsView(project, ctx, query)
      : artifact ? runArtifact(project, parts[4], parts.slice(6), q, ctx.now) : await runView(project, ctx, parts[4], q, query?.get('steps') === 'all');
    if (body === null) throw new Error('No such run.');
    return body;
  },
};
