// The Workflows view of hb ui (DH-1229): the selected project's runs and their step graphs, read-only.
// Recorded history comes from the project's own run journal (runs.jsonl, either folder name) and the run records its rows
// name; live status, workflow definitions and events come from the selected loopback Archon console through GETs only:
// /api/health, /api/codebases, /api/dashboard/runs (scoped to the checkout's codebase) and /api/workflows/runs/<id>, plus
// /api/workflows?cwd=<codebase path> for the definition. A run is drawn only when its workflow source origin proves it
// belongs to this checkout (src/report.mjs's rule); every request is bounded and stays on the console's own origin.
import fs from 'node:fs';
import { isLegacyEngine } from './archon-home.mjs';
import { checkoutOf, normPath, runOwner } from './report.mjs';
import { readRunJournal, runJournalRows, runRecordReader } from './runs.mjs';

export const escapeHtml = (text) => String(text).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const esc = escapeHtml;

export const LIMITS = { recent: 25, drawn: 5, list: 100, requests: 24, redirects: 3, timeoutMs: 4000, bytes: 16 << 20, taskRuns: 100 };
export const ACTIVE = new Set(['running', 'pending', 'queued', 'paused']);
export const NO_CODEBASE = 'no codebase is registered for this checkout';
const ID = /^[A-Za-z0-9][A-Za-z0-9-]{7,63}$/;
const TASK = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const ROUND = /^(.*)-r(\d+)$/;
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
  return {
    run: row.run, attempt: row.attempt ?? null, workflow: record?.workflow ?? row.workflow ?? null, verdict: row.verdict, at: row.at ?? null,
    task: journal.launches.get(row.run)?.task ?? record?.provenance?.criteriaSnapshot?.id ?? null,
    durationMs: start !== null && end !== null && end >= start ? end - start : null,
    usd: cost ?? null, record, recordStatus: found.status,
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
  if (!ctx.consoleUrl) { live.unavailable.push({ source: 'Archon console', reason: 'it did not answer when the page started' }); return live; }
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

// ---- the step graph, built from the definition and the events only ----

const objectMeta = (run) => { const m = run?.metadata; if (isObject(m)) return m; try { const p = JSON.parse(m); return isObject(p) ? p : {}; } catch { return {}; } };
const unknown = (x) => (isObject(x) && x.source === 'unavailable' ? undefined : x?.value ?? x);

function skipWhy(d) {
  const cause = d?.cause;
  if (cause?.kind === 'condition') return `its condition was false: ${cause.expr}`;
  if (cause?.kind === 'upstream_skipped') return `${cause.origin ?? 'an upstream step'} was skipped`;
  return d?.reason ? String(d.reason).replaceAll('_', ' ') : 'skipped';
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
  const settled = !ACTIVE.has(run?.status);
  const planned = Array.isArray(meta.terminal_graph?.node_ids) ? meta.terminal_graph.node_ids.filter((x) => typeof x === 'string') : null;
  const ids = [...new Set([...(planned ?? defined.map((n) => n.id)), ...steps.keys()])];
  const gates = new Set(Object.keys(isObject(record?.gates) ? record.gates : {}));
  const nodes = ids.map((id) => {
    const def = byId.get(id) ?? {};
    const s = steps.get(id) ?? { state: 'pending' };
    const d = s.d ?? {};
    let state = s.state;
    if (state === 'running' && settled) state = 'stopped';
    const tokens = unknown(d.spend?.tokens) ?? (isObject(d.tokens) ? d.tokens : null);
    const cost = unknown(d.spend?.costUsd) ?? (typeof d.cost_usd === 'number' ? d.cost_usd : undefined);
    const model = d.binding?.model;
    const started = stamp(d.timing?.startedAt ?? d.attempt?.startedAt ?? d.invocation?.startedAt);
    const duration = d.timing?.durationMs ?? d.duration_ms ?? (state === 'running' && started !== null && now ? Math.max(0, now - started) : null);
    const hot = ['failed', 'stopped', 'waiting'].includes(state);
    const reason = state === 'failed' ? String(d.error ?? 'failed, with no error reported')
      : state === 'stopped' ? `the run ${run?.status}${cancel ? ` (${cancel})` : ''} while this step was running`
        : state === 'waiting' ? `waiting for an answer${def.wait?.attention ? ` (${def.wait.attention})` : ''}`
          : state === 'skipped' ? skipWhy(d) : s.prior ? 'kept from an earlier attempt of this run' : null;
    return {
      id, state, hot, reason: reason === null ? null : reason.slice(0, 600),
      round: ROUND.test(id) ? Number(id.match(ROUND)[2]) : null,
      deps: (Array.isArray(def.depends_on) ? def.depends_on : []).filter((x) => typeof x === 'string'),
      trigger: def.trigger_rule ?? null, when: def.when ?? null, kind: d.node?.kind ?? def.kind ?? null,
      gate: gates.has(id) || def.kind === 'approval', pass: s.pass ?? null, max: s.max ?? def.loop?.max_iterations ?? null,
      provider: d.binding?.provider ?? d.provider ?? null,
      model: unknown(model?.resolved) ?? model?.requested ?? (typeof model === 'string' ? model : null) ?? d.model ?? null,
      effort: d.binding?.effort ?? d.effort ?? null, tokens: isObject(tokens) ? tokens : null,
      cost: typeof cost === 'number' ? cost : null, durationMs: Number.isFinite(duration) ? duration : null,
    };
  });
  return { nodes, differs: Boolean(planned && defined.length && defined.some((n) => !planned.includes(n.id))), fromEvents: !defined.length };
}

// Longest-path levels; round nodes (`<name>-r<N>`) are grouped by N. A new step or round needs no change here.
export function layout(nodes) {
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
    if (n.round === null) return items.push({ level: level.get(n.id), order, nodes: [n] });
    if (!rounds.has(n.round)) { rounds.set(n.round, { level: level.get(n.id), order, round: n.round, nodes: [] }); items.push(rounds.get(n.round)); }
    const g = rounds.get(n.round);
    g.nodes.push(n);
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

function stepCard(n, { consoleUrl, runId }) {
  const tok = n.tokens ? `in ${number(n.tokens.input ?? 0)}, out ${number(n.tokens.output ?? 0)}${n.tokens.cacheRead ? `, cache read ${number(n.tokens.cacheRead)}` : ''}` : 'not reported';
  const facts = [
    ['time', duration(n.durationMs) ?? 'not recorded'], ['provider', n.provider ?? 'none'], ['model', n.model ?? 'none'],
    ['effort', n.effort ?? 'none'], ['tokens', tok], ['cost', money(n.cost) ?? 'not reported'],
  ].map(([k, v]) => `<div><dt>${k}</dt><dd>${esc(v)}</dd></div>`).join('');
  const flow = [n.deps.length ? `after ${n.deps.join(', ')}` : null, n.trigger ? `trigger ${n.trigger}` : null, n.when ? `when ${n.when}` : null].filter(Boolean).join(' · ');
  const transcript = consoleUrl ? `<a class="transcript" href="${esc(new URL(`console/r/${encodeURIComponent(runId)}?node=${encodeURIComponent(n.id)}`, consoleUrl))}">transcript</a>` : '';
  const tags = [n.gate ? '<span class="tag gate">gate</span>' : '', n.kind === 'loop' || n.pass ? `<span class="tag loop">loop${n.pass ? ` pass ${n.pass}${n.max ? ` of ${n.max}` : ''}` : ''}</span>` : '',
    n.state === 'skipped' ? '<span class="tag skipped">skipped</span>' : ''].join('');
  return `<li class="step st-${n.state}${n.hot ? ' hot' : ''}" data-node="${esc(n.id)}" data-state="${n.state}"><div class="step-head"><span class="step-name">${esc(n.id)}</span><span class="step-state">${n.state}</span>${tags}</div>
<dl class="facts">${facts}</dl>${n.reason ? `<p class="reason">${esc(n.reason)}</p>` : ''}${flow ? `<p class="flow">${esc(flow)}</p>` : ''}${transcript}</li>`;
}

const lanes = (nodes, level, link) => {
  const rows = new Map();
  for (const n of nodes) rows.set(level.get(n.id), [...(rows.get(level.get(n.id)) ?? []), n]);
  return [...rows.entries()].sort((a, b) => a[0] - b[0]).map(([, row]) => `<ul class="lane">${row.map((n) => stepCard(n, link)).join('')}</ul>`).join('');
};

export function renderGraph(graph, link) {
  const { items, level } = layout(graph.nodes);
  const out = [];
  let run = [];
  const flush = () => { if (run.length) out.push(lanes(run, level, link)); run = []; };
  for (const item of items) {
    if (item.round === undefined) { run.push(...item.nodes); continue; }
    flush();
    const counts = {};
    for (const n of item.nodes) counts[n.state] = (counts[n.state] ?? 0) + 1;
    const open = item.nodes.some((n) => !['completed', 'skipped'].includes(n.state)) || item.round === Math.max(...graph.nodes.map((n) => n.round ?? 0));
    out.push(`<details class="round"${open ? ' open' : ''} data-round="${item.round}"><summary>Round ${item.round} <span class="muted">${Object.entries(counts).map(([k, v]) => `${v} ${k}`).join(', ')}</span></summary>${lanes(item.nodes, level, link)}</details>`);
  }
  flush();
  return `<div class="graph">${out.join('')}</div>`;
}

const taskLink = (project, id) => (typeof id === 'string' && TASK.test(id) ? `<a href="/p/${encodeURIComponent(project.key)}/task/${encodeURIComponent(id)}">${esc(id)}</a>` : '<span class="muted">no task recorded</span>');
const runLink = (project, id, text = id.slice(0, 8)) => `<a class="run-link" href="/p/${encodeURIComponent(project.key)}/workflows/run/${encodeURIComponent(id)}">${esc(text)}</a>`;

function notes(live) {
  const items = live.unavailable.map((u) => `<li class="unavailable">${esc(u.source)} is unavailable: ${esc(u.reason)}. Recorded history is shown.</li>`);
  if (live.omitted.length) items.push(`<li class="unavailable">${live.omitted.length} Archon run${live.omitted.length === 1 ? '' : 's'} could not be proved to belong to this checkout and ${live.omitted.length === 1 ? 'is' : 'are'} omitted: ${esc(live.omitted.map((id) => id.slice(0, 8)).join(', '))}.</li>`);
  return items.length ? `<ul class="notes">${items.join('')}</ul>` : '';
}

const archonLink = (ctx, text = 'Open Archon') => (ctx.consoleUrl ? `<a href="${esc(ctx.consoleUrl)}">${text}</a>` : '');

function activeCard(project, ctx, drawn, journal) {
  const { run } = drawn;
  const graph = buildGraph({ ...drawn, record: null, now: ctx.now });
  const running = graph.nodes.filter((n) => ['running', 'waiting'].includes(n.state));
  const round = Math.max(0, ...graph.nodes.filter((n) => n.round !== null && n.state !== 'pending').map((n) => n.round));
  const started = stamp(run.started_at);
  const task = journal.launches.get(run.id)?.task ?? /^Backlog task (\S+)/.exec(run.user_message ?? '')?.[1] ?? null;
  const link = { consoleUrl: ctx.consoleUrl, runId: run.id };
  return `<article class="run active" data-run="${esc(run.id)}"><h3>${esc(run.workflow_name)} ${runLink(project, run.id)} <span class="badge">Archon: ${esc(run.status)}</span></h3>
<p class="run-facts">Task ${taskLink(project, task)} · started ${esc(run.started_at ?? 'unknown')} · elapsed ${esc(started !== null ? duration(ctx.now - started) : 'not recorded')} · ${round ? `round ${round}` : 'no round yet'} · current step ${running.length ? esc(running.map((n) => n.id).join(', ')) : 'none running'}</p>
${drawn.errors.map((e) => `<p class="unavailable">${esc(e.source)} is unavailable: ${esc(e.reason)}.</p>`).join('')}${drawn.events.length || drawn.definition ? renderGraph(graph, link) : ''}</article>`;
}

function recentTable(project, ctx, rows, liveById) {
  if (!rows.length) return '<p class="empty">No recorded runs.</p>';
  const body = rows.map((r) => {
    const live = liveById.get(r.run);
    return `<tr data-run="${esc(r.run)}"><td>${esc(r.at ?? 'not recorded')}</td><td>${esc(r.workflow ?? 'not recorded')}</td><td>${taskLink(project, r.task)}</td>
<td class="verdict v-${esc(r.verdict)}">${esc(r.verdict)}</td><td>${esc(duration(r.durationMs) ?? (r.recordStatus === 'readable' ? 'not recorded' : `no run record (${r.recordStatus})`))}</td>
<td>${esc(money(r.usd) ?? 'cost not reported')}</td><td>${live ? esc(live.status) : '<span class="muted">not listed</span>'}</td><td>${runLink(project, r.run, `${r.run.slice(0, 8)}${r.attempt ? ` attempt ${r.attempt}` : ''}`)}</td></tr>`;
  }).join('');
  return `<table class="runs"><thead><tr><th>Settled</th><th>Workflow</th><th>Task</th><th>Hornbook verdict</th><th>Duration</th><th>Reported USD</th><th>Archon status</th><th>Run</th></tr></thead><tbody>${body}</tbody></table>`;
}

export async function workflowsView(project, ctx) {
  const journal = readJournal(project.dir);
  const readRecord = runRecordReader(project.dir);
  const rows = journal.verdicts.slice(0, limits(ctx).recent).map((v) => recordedRow(v, journal, readRecord));
  const live = await liveRuns(project, ctx, journal);
  const active = live.runs.filter((x) => ACTIVE.has(x.status)).sort((a, b) => (stamp(b.started_at) ?? 0) - (stamp(a.started_at) ?? 0));
  const cache = new Map();
  const drawn = live.reader ? await Promise.all(active.slice(0, limits(ctx).drawn).map((x) => drawRun(live, x, cache))) : [];
  const liveById = new Map(live.runs.map((x) => [x.id, x]));
  const sources = [journal.error ? `The run journal cannot be read: ${journal.error}` : journal.missing ? 'This project has no run journal yet.' : null,
    journal.unreadable ? `${journal.unreadable} unreadable journal line${journal.unreadable === 1 ? ' was' : 's were'} skipped.` : null].filter(Boolean);
  const activeBody = live.legacy ? `<p class="unavailable">Live runs and step graphs are unavailable: the console is a 0.14.0 console, which this page does not read. ${archonLink(ctx)}</p>`
    : live.unavailable.length && !live.runs.length ? '<p class="unavailable">Live runs are unavailable; see the notes above.</p>'
      : active.length ? `${drawn.map((d) => activeCard(project, ctx, d, journal)).join('')}${active.length > drawn.length ? `<p class="muted">${active.length - drawn.length} more active runs are not drawn; open them in Archon.</p>` : ''}`
        : '<p class="empty">No active runs.</p>';
  return `<h1>Workflows <span class="badge">${esc(project.name)}</span></h1>
<p class="lead">Runs of this checkout, read when you load the page; reload to refresh. Hornbook's verdict, duration and cost come from the project's run journal and run records; Archon's lifecycle status is shown apart. A value that was never recorded says so. For logs, tools and controls open the run in Archon. ${archonLink(ctx)}</p>
${sources.map((s) => `<p class="unavailable">${esc(s)}</p>`).join('')}${notes(live)}
<section><h2>Active runs</h2>${activeBody}</section>
<section><h2>Recent runs <span class="badge">${rows.length}</span></h2>${journal.verdicts.length > rows.length ? `<p class="muted">Newest ${rows.length} of ${journal.verdicts.length} recorded runs.</p>` : ''}${recentTable(project, ctx, rows, liveById)}</section>`;
}

export async function runView(project, ctx, id) {
  if (!ID.test(id)) return null;
  const journal = readJournal(project.dir);
  const readRecord = runRecordReader(project.dir);
  const settled = journal.verdicts.filter((v) => v.run === id).map((v) => recordedRow(v, journal, readRecord));
  const live = await liveRuns(project, ctx, journal);
  const found = live.runs.find((x) => x.id === id);
  let body;
  if (live.legacy) body = `<p class="unavailable">The step graph is unavailable: the console is a 0.14.0 console, which this page does not read. ${archonLink(ctx)}</p>`;
  else if (!found) body = live.unavailable.length ? '<p class="unavailable">The step graph is unavailable; see the notes above.</p>'
    : '<p class="unavailable">Archon does not list this run for this checkout, so no step graph is drawn.</p>';
  else {
    const drawn = await drawRun(live, found, new Map());
    const record = settled[0]?.record ?? null;
    body = `${drawn.errors.map((e) => `<p class="unavailable">${esc(e.source)} is unavailable: ${esc(e.reason)}.</p>`).join('')}${drawn.events.length || drawn.definition ? renderGraph(buildGraph({ ...drawn, record, now: ctx.now }), { consoleUrl: ctx.consoleUrl, runId: id }) : ''}
<p class="muted">Archon lifecycle status: ${esc(drawn.run.status)}</p>`;
  }
  if (!settled.length && !found && !journal.launched.has(id)) return null;
  const first = settled[0];
  return `<p class="crumb"><a href="/p/${encodeURIComponent(project.key)}/workflows">Workflows</a> / ${esc(id.slice(0, 8))}</p>
<h1>${esc(first?.workflow ?? found?.workflow_name ?? 'Workflow run')} <span class="badge">${esc(id.slice(0, 8))}</span></h1>
<p class="lead">Run ${esc(id)}. ${first ? `Hornbook verdict ${esc(first.verdict)}, duration ${esc(duration(first.durationMs) ?? 'not recorded')}, ${esc(money(first.usd) ?? 'cost not reported')}. Task ${taskLink(project, first.task)}.` : 'Hornbook has recorded no verdict for this run.'}</p>
${notes(live)}<section><h2>Step graph</h2>${body}</section>`;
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
  return `<section><h2>Workflow runs</h2><ul class="task-runs">${list}</ul><p class="muted"><a href="/p/${key}/workflows">All workflow runs</a></p></section>`;
}

export const WORKFLOW_STYLE = `
.notes{margin:0 0 16px;padding:0;list-style:none}
.unavailable{margin:6px 0;padding:8px 12px;background:var(--warn-bg);color:var(--warn);border-radius:10px;font-size:14px}
.muted{color:var(--muted);font-size:13px;font-weight:500}
table.runs{width:100%;border-collapse:collapse;background:var(--panel);border:1px solid var(--line);border-radius:var(--radius);font-size:14px}
table.runs th,table.runs td{padding:8px 10px;text-align:left;border-bottom:1px solid var(--line)}
.verdict{font-weight:650}.v-passed{color:#15803d}.v-blocked,.v-failed{color:#b91c1c}.v-paused,.v-interrupted{color:var(--warn)}
.run{margin:0 0 22px;padding:16px 18px;background:var(--panel);border:1px solid var(--line);border-radius:var(--radius)}
.run h3{margin:0 0 6px;font-size:16px}.run-facts{margin:0 0 12px;color:var(--muted);font-size:14px}
.graph{display:flex;flex-direction:column;gap:10px}
.lane{list-style:none;margin:0;padding:0;display:flex;flex-wrap:wrap;gap:10px;align-items:stretch}
.lane+.lane::before{content:"\\2193";flex-basis:100%;color:var(--muted);line-height:1}
details.round{border:1px solid var(--line);border-radius:12px;padding:8px 10px;background:var(--panel-2)}
details.round summary{cursor:pointer;font-weight:650}
details.round .lane{margin-top:10px}
.step{flex:1 1 230px;max-width:360px;padding:10px 12px;background:var(--panel);border:1px solid var(--line);border-left:4px solid var(--line);border-radius:10px;font-size:13px}
.step-head{display:flex;flex-wrap:wrap;gap:6px;align-items:center}.step-name{font-weight:700}.step-state{color:var(--muted)}
.tag{padding:0 7px;border-radius:999px;background:var(--accent-soft);color:var(--accent);font-size:11px;font-weight:650}
.tag.gate{background:var(--warn-bg);color:var(--warn)}
.st-completed{border-left-color:#15803d}.st-running{border-left-color:var(--accent)}.st-skipped{opacity:.65;border-left-style:dashed}
.step.hot{border-color:#b91c1c;border-left-color:#b91c1c;box-shadow:0 0 0 2px rgba(185,28,28,.18)}
.facts{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:2px 10px;margin:8px 0 0}.facts div{min-width:0}
.facts dt{font-size:11px;text-transform:uppercase;letter-spacing:.05em;color:var(--muted)}.facts dd{margin:0;overflow-wrap:anywhere}
.reason{margin:8px 0 0;font-weight:600}.flow{margin:6px 0 0;color:var(--muted);font-size:12px}
.task-runs{list-style:none;margin:0 0 8px;padding:0}.task-runs li{padding:4px 0}
`;
