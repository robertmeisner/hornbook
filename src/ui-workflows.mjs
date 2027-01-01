// The Workflows view of hb ui (DH-1229): the selected project's runs and their step graphs, read-only.
// Recorded history comes from the project's own run journal (runs.jsonl, either folder name) and the run records its rows
// name; live status, workflow definitions and events come from the selected Archon console, at the address it listens at, through GETs only:
// /api/health, /api/project/list (formerly /api/codebases), /api/dashboard/runs (scoped to the checkout's codebase) and /api/workflows/runs/<id>, plus
// /api/workflows?cwd=<codebase path> for the definition. A run is drawn only when its workflow source origin proves it
// belongs to this checkout (src/report.mjs's rule); every request is bounded and stays on the console's own origin.
import { featured, runMedia, runResults } from './ui-media.mjs';
import { completedBinding, runModel, stepName } from './ui-run-model.mjs';
import { runStep } from './run-step.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { operatorCli } from './archon-cli.mjs';
import { isLegacyEngine } from './archon-home.mjs';
import { checkoutOf, normPath, runOwner } from './report.mjs';
import { readRunJournal, runJournalRows, runRecordReader } from './runs.mjs';
import { journalNotes } from './journal-damage.mjs';
import { errorView, taskTitles } from './ui-backlog.mjs';
import { bar, chip, dash, dateText, details, escapeHtml as esc, howLink, newTab, panel, sign, signOf, stableLink, table, taskLink as taskPart } from './ui-components.mjs';
import { runUsage } from './metrics-costs.mjs';
import { readStepTiming } from './metrics-timing.mjs';
import { artifactHref, artifactView, DETAIL_STYLE, pictureLinks, runDetail, runSources, runStop } from './ui-run-detail.mjs';
import { NO_REASON, UNSUCCESSFUL, cancellation, namesTask, runReason, saysMore, stoppedStep, taskOfRun } from './ui-run-reason.mjs';
import { settledFacts } from './ui-run-head.mjs';
import { FOLD_AT, RUN_HEADERS, RUN_LIST_STYLE, RUN_TABLE_STYLE, chipGroup, counts, pagerLine, runCells, runHref, runList, settledRow, taskTitle, workflowName } from './ui-run-row.mjs';
import { roundResults } from './ui-round-results.mjs';
import { archonLogFile } from './metrics-tools.mjs';
import { nowNext } from './ui-run-now.mjs';
import { ONLY_THERE } from './ui-assets/fun/now.mjs';
import { ENDED, FAILED_STYLE, endedList } from './ui-workflows-failed.mjs';
import { TRACK_SCRIPT, TRACK_STYLE, definitionsOf, drawnSteps, trackRow } from './ui-run-tracks.mjs';
import { parseDefinition, readDefinition, readDefinitions } from './workflow-definitions.mjs';
import { closedLanes } from './lane.mjs';
import { landingPump } from './ui-pump.mjs';
import { LANDING_STYLE, closedLandings, findLanding, landingCells, landingHref, landingMatches, landingReads, landingView, openLanding, pictureView } from './ui-landing.mjs';
import { fromMemory } from './ui-reads.mjs';
import { landedPrefix } from './metrics-landings.mjs';
import { releasePath } from './project.mjs';
import { launchedText } from './run-effort.mjs';
import { runArtifactsOf } from './run-verify.mjs';
import { taskIdInRun } from './task-launch.mjs';
import { hashFile, sha256 } from './util.mjs';
import { variantFile, variantText } from './provider-profiles.mjs';
import { currentWorkflow } from './names.mjs';
import { withMergeRefusal } from './ui-merge-refusal.mjs';
import { percent, tokens as tokenCount, unitsJoined } from './ui-numbers.mjs';
import { FLOW_SCRIPT, FLOW_STYLE, SCRIPT, duration, lastRound, money, renderFlow, renderPlan, renderStepCard, renderStepPanel, renderTimeBlock, stateIcon } from './ui-flow.mjs';


export const LIMITS = { recent: 25, drawn: 5, list: 100, requests: 24, redirects: 3, timeoutMs: 4000, bytes: 16 << 20, taskRuns: 100, measured: 9 };
export const ACTIVE = new Set(['running', 'pending', 'queued', 'paused']);
export const NO_CODEBASE = 'no codebase is registered for this checkout';
const ID = /^[A-Za-z0-9][A-Za-z0-9-]{7,63}$/;
const TASK = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const ROUND = /^(.*)-r(\d+)$/;
const VERIFIED = Symbol('verified launch');
const isObject = (x) => x && typeof x === 'object' && !Array.isArray(x);
const stamp = (at) => (Number.isFinite(Date.parse(at)) ? Date.parse(at) : null);

// ---- the run journal and its records (recorded history, no console needed) ----

// DH-2372: the page's journal damage notes come from src/journal-damage.mjs.
export { journalNotes };

export function readJournal(dir) {
  const out = { verdicts: [], resumes: new Map(), adoptions: new Map(), profiles: new Map(), launches: new Map(), launched: new Set(), homes: new Set(), runHomes: new Map(), cancels: new Map(), unreadable: 0, zeroed: [], missing: false, error: null };
  let content;
  try { content = readRunJournal(dir); } catch (e) { out.error = e.message; return out; }
  if (content === null) { out.missing = true; return out; }
  const latest = new Map(), ended = new Map();
  for (const { row, invalid, zeroed, line } of runJournalRows(content)) {
    // DH-2372: a line of zeros left by an interrupted write, and whether the row after the zeros was read.
    if (invalid) { out.unreadable++; if (zeroed) out.zeroed.push({ line, bytes: zeroed, read: false }); continue; }
    if (out.zeroed.at(-1)?.line === line) out.zeroed.at(-1).read = true;
    if (!isObject(row) || typeof row.run !== 'string') continue;
    out.launched.add(row.run);
    if (row.recovery === 'resume' && Number.isSafeInteger(row.attempt) && row.attempt > (out.resumes.get(row.run) ?? 0)) {
      out.resumes.set(row.run, row.attempt);
    }
    // Only the new run's adoption receipts name a source run.
    if (row.recovery === 'adopt' && row.sourceRun && Number.isSafeInteger(row.attempt) && row.attempt > 0) {
      out.adoptions.set(row.run, row.attempt);
    }
    // The host can write the profile separately from the launch receipt.
    if (row.profile?.id && !out.profiles.has(row.run)) out.profiles.set(row.run, row.profile);
    // DH-1693: the Archon homes the project's runs ran under, read beside the default one.
    // DH-2358: and per run the last home its rows record, where the page reads that run's sources.
    if (typeof row.archonHome === 'string' && row.archonHome) { out.homes.add(row.archonHome); out.runHomes.set(row.run, row.archonHome); }
    // DH-2878: who asked for a run to be cancelled, for a page that opens before the verdict row is written.
    if (row.cancelLaunch) {
      out.cancels.set(row.run, row.cancelledBy);
      // DH-2932: a paused run whose supervisor has ended gets this line and no verdict when it is given up, so the pause
      // is over: nothing started the run again after it.
      const key = ended.get(row.run), pause = latest.get(key);
      if (pause?.verdict === 'paused') latest.set(key, { ...pause, verdict: 'cancelled', cancelledBy: row.cancelledBy, at: row.at ?? pause.at });
    }
    if (row.launch) ended.delete(row.run);
    if (row.verdict) {
      const key = `${row.run}#${row.attempt ?? 0}`;
      latest.set(key, row);
      ended.set(row.run, key);
    } else if (row.launch && !out.launches.has(row.run)) out.launches.set(row.run, row);
  }
  out.verdicts = [...latest.values()].sort((a, b) => (stamp(b.at) ?? -Infinity) - (stamp(a.at) ?? -Infinity))
    .map((row) => withMergeRefusal(dir, row, out.launches.get(row.run)));
  return out;
}

// One recorded row: the verdict row joined with the record its `artifacts` path names. Nothing is invented: a value the
// journal and record do not hold stays null and the page names it. DH-2878: a run someone cancelled has the verdict
// `cancelled`, and an unsuccessful one names the step it stopped at (src/ui-run-reason.mjs).
export function recordedRow(row, journal, readRecord) {
  const found = readRecord(row.artifacts);
  const record = found.record;
  const start = stamp(record?.startedAt), end = stamp(record?.completedAt);
  const cost = [row.usd, record?.costUsd].find((v) => typeof v === 'number' && v > 0);
  const run = record?.tokens?.run;
  const tokens = [(Number(run?.input) || 0) + (Number(run?.output) || 0), row.tokens].find((v) => typeof v === 'number' && v > 0);
  return {
    run: row.run, attempt: row.attempt ?? null, workflow: record?.workflow ?? row.workflow ?? null, verdict: cancellation(row, record) ? 'cancelled' : row.verdict, at: row.at ?? null,
    task: taskOfRun(journal.launches.get(row.run), row, record), step: UNSUCCESSFUL.has(row.verdict) ? stoppedStep(record) : null,
    durationMs: start !== null && end !== null && end >= start ? end - start : null,
    usd: cost ?? null, tokens: tokens ?? null, record, recordStatus: found.status, artifacts: typeof row.artifacts === 'string' ? row.artifacts : null,
    refusal: row.refusal ?? null,
  };
}

// DH-1426: a workflow's usual wall time and cost: the medians over its newest passed runs (at most LIMITS.measured each,
// so a page reads a bounded number of run records; a blocked or failed run stops early or late), each figure from at least
// 3 runs that recorded it. A cost of zero is no figure (recordedRow), as Archon records an unmetered step as zero.
export const median = (values) => {
  const v = values.filter((x) => typeof x === 'number').sort((a, b) => a - b);
  const m = v.length >> 1;
  return v.length < 3 ? null : v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2;
};
export function usualFigures(journal, readRecord, names, ctx) {
  const max = limits(ctx).measured ?? LIMITS.measured;
  const runs = new Map(names.map((n) => [currentWorkflow(n), []]));
  for (const v of journal.verdicts) {
    const list = v.verdict === 'passed' && runs.get(currentWorkflow(v.workflow ?? journal.launches.get(v.run)?.workflow ?? ''));
    if (list && list.length < max) list.push(recordedRow(v, journal, readRecord));
  }
  return new Map(names.map((n) => { const list = runs.get(currentWorkflow(n)); return [n, { durationMs: median(list.map((r) => r.durationMs)), usd: median(list.map((r) => r.usd)) }]; }));
}
const usualText = ({ durationMs, usd } = {}) => (durationMs == null && usd == null ? 'not measured yet'
  : durationMs == null ? `usual cost ${money(usd)}, time not measured yet` : `usual time ${duration(durationMs)}, ${usd == null ? 'cost not measured yet' : `cost ${money(usd)}`}`);
const noDescription = '<span class="muted">no description</span>';
// The workflow's description and, beside it, its usual time and cost: one line on a run page and a definition page.
const aboutLine = (about, figures) => `<p class="wf-about">${about ? esc(about) : noDescription} · <span class="wf-usual">${esc(usualText(figures))}</span></p>`;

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
  let projectList;
  try {
    const health = await reader.get('/api/health');
    projectList = operatorCli(health?.version);
    if (isLegacyEngine(health?.version) && health?.version) { live.legacy = true; return live; }
  } catch (e) { return fail('Archon health', e); }
  const checkout = checkoutOf(project.dir);
  try {
    const all = projectList ? (await reader.get('/api/project/list'))?.projects : await reader.get('/api/codebases');
    if (!Array.isArray(all)) throw new Error('its codebase list is unreadable');
    const rows = projectList ? all.map(p => ({ id: p?.id, default_cwd: p?.path })) : all;
    live.codebases = rows.filter((c) => isObject(c) && typeof c.id === 'string' && typeof c.default_cwd === 'string' && samePath(c.default_cwd, checkout));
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

export const objectMeta = (run) => { const m = run?.metadata; if (isObject(m)) return m; try { const p = JSON.parse(m); return isObject(p) ? p : {}; } catch { return {}; } };
const unknown = (x) => (isObject(x) && x.source === 'unavailable' ? undefined : x?.value ?? x);

function skipWhy(d) {
  const cause = d?.cause;
  if (cause?.kind === 'condition') return `its condition was false: ${cause.expr}`;
  if (cause?.kind === 'upstream_skipped') return `${cause.origin ?? 'an upstream step'} was skipped`;
  return d?.reason ? String(d.reason).replaceAll('_', ' ') : 'skipped';
}

// A settled or pending script step that is no gate is bookkeeping: a small mark in its lane of a run's Flow chart, left
// out of its Time chart (DH-1793, DH-1584).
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
  for (const timing of Array.isArray(record.stepTimings) ? record.stepTimings : []) {
    if (typeof timing?.node !== 'string') continue;
    const fact = at(timing.node), from = stamp(timing.startedAt);
    fact.attempt = timing.attempt;
    // DH-2878: when each attempt of the step ran, for the time a stopped run spent outside every step.
    if (from !== null && Number.isFinite(timing.durationMs)) (fact.spans ??= []).push([from, from + timing.durationMs]);
  }
  const steps = isObject(record.steps) ? record.steps : {};
  const bindings = isObject(record.bindings) ? record.bindings : {};
  for (const id of new Set([...Object.keys(steps), ...Object.keys(bindings)])) {
    const b = isObject(bindings[id]) ? bindings[id] : {}, s = isObject(steps[id]) ? steps[id] : {};
    // stepRecords copies the request even on releases without a bindings table.
    Object.assign(at(id), { provider: b.provider ?? s.provider ?? null,
      resolvedModel: b.resolvedModel, requestedModel: b.requestedModel ?? s.model, model: s.model, reportedEffort: s.effort, attempt: b.attempt ?? s.attempt ?? at(id).attempt, effort: b.effort ?? null });
  }
  return facts;
}

const QUOTA_REASON = 'the provider limit to reset';
const quotaWait = (status, wait) => status === 'paused' && wait?.kind === 'quota' ? wait : null;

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
      case 'node_started': Object.assign(s, { state: 'running', d, start: d, prior: false }); break;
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
  // DH-1763: Archon's run state (`workflow get`) gives each step's start time and duration where no console event does.
  const times = isObject(record?.nodeTimes) ? record.nodeTimes : {};
  const sameRun = (!record?.run || !run?.id || record.run === run.id)
    && (!record?.run || run?.attempt == null || run.attempt === (record.attempt ?? 0));
  const facts = recordFacts(sameRun ? record : null);
  const errors = isObject(record?.nodeErrors) ? record.nodeErrors : {};
  const settled = !ACTIVE.has(run?.status);
  const planned = Array.isArray(meta.terminal_graph?.node_ids) ? meta.terminal_graph.node_ids.filter((x) => typeof x === 'string') : null;
  const ids = [...new Set([...(planned ?? defined.map((n) => n.id)), ...steps.keys()])];
  const gates = new Set(Object.keys(isObject(record?.gates) ? record.gates : {}));
  const nodes = ids.map((id) => {
    const def = byId.get(id) ?? {};
    const s = steps.get(id) ?? { state: 'pending' };
    const d = s.d ?? {};
    const attempt = d.attempt?.id ?? s.start?.attempt?.id ?? record?.nodeAttempts?.[id];
    const start = s.start?.attempt?.id === attempt ? s.start?.binding : null;
    const binding = completedBinding(start, d.binding) ?? (sameRun ? record?.nodeBindings?.[id] : null);
    const f = facts.get(id) ?? {};
    let state = s.state;
    if (state === 'running' && settled) state = 'stopped';
    // DH-1739: a paused run runs nothing; its step that was running waits.
    else if (state === 'running' && run?.status === 'paused') state = 'waiting';
    const tokens = unknown(d.spend?.tokens) ?? (isObject(d.tokens) ? d.tokens : null);
    const cost = unknown(d.spend?.costUsd) ?? (typeof d.cost_usd === 'number' ? d.cost_usd : undefined);
    const evidence = runModel(binding, d, f, definition?.[VERIFIED] ? def : null, attempt);
    const t = isObject(times[id]) ? times[id] : {};
    const started = stamp(d.timing?.startedAt ?? d.attempt?.startedAt ?? d.invocation?.startedAt ?? t.startedAt);
    const duration = d.timing?.durationMs ?? d.duration_ms ?? (state === 'running' && started !== null && now ? Math.max(0, now - started) : t.durationMs ?? f.durationMs);
    const hot = ['failed', 'stopped', 'waiting'].includes(state);
    const kind = d.node?.kind ?? def.kind ?? (binding?.provider || f.provider || evidence.model || evidence.effort ? 'agent' : null);
    const ai = kind === 'agent' || kind === 'loop';
    const runner = !run && !record && !ordered.length ? { model: def.model ?? null, effort: def.effort ?? null }
      : ai && state !== 'skipped' && !s.prior ? evidence : { model: null, effort: null, label: '' };
    // DH-1839: the definition's `# hb:gate` makes a gate from the run's first second; the record's `gates` still count.
    const gate = gates.has(id) || def.gate === true || def.kind === 'approval';
    const reason = state === 'failed' ? String(d.error ?? errors[id] ?? 'failed, with no error reported')
      : state === 'stopped' ? `the run ${run?.status}${cancel ? ` (${cancel})` : ''} while this step was running`
        : state === 'waiting' ? quotaWait(run?.status, meta.wait) ? `waiting for ${QUOTA_REASON}` : `waiting for an answer${def.wait?.attention ? ` (${def.wait.attention})` : ''}`
          : state === 'skipped' ? skipWhy(d) : s.prior ? 'kept from an earlier attempt of this run' : null;
    return {
      id, state, hot, reason: reason === null ? null : reason.slice(0, 1000),
      round: ROUND.test(id) ? Number(id.match(ROUND)[2]) : null,
      deps: (Array.isArray(def.depends_on) ? def.depends_on : []).filter((x) => typeof x === 'string'),
      trigger: def.trigger_rule ?? null, when: def.when ?? null, kind, gate, bookkeeping: SCRIPT.has(kind) && !gate && QUIET.has(state), pass: s.pass ?? null, passDone: s.passDone ?? null, max: s.max ?? def.loop?.max_iterations ?? null,
      provider: binding?.provider ?? d.provider ?? f.provider ?? null,
      ...runner, tokens: isObject(tokens) ? tokens : f.tokens ?? null,
      cost: typeof cost === 'number' ? cost : f.cost ?? null, durationMs: Number.isFinite(duration) ? duration : null, startedAt: started, spans: f.spans ?? null,
      about: def.about ?? null, lane: def.lane ?? null, ...(def.startsAgent && { startsAgent: true }),
    };
  });
  return { nodes, live: !settled, differs: Boolean(planned && defined.length && defined.some((n) => !planned.includes(n.id))), fromEvents: !defined.length };
}

// ---- rendering ----

const number = (n) => Number(n).toLocaleString('en-US');
const word = (s) => String(s).charAt(0).toUpperCase() + String(s).slice(1);

const taskLink = (project, id) => (typeof id === 'string' && TASK.test(id) ? `<a href="/p/${encodeURIComponent(project.key)}/task/${encodeURIComponent(id)}">${esc(id)}</a>` : '<span class="muted">no task recorded</span>');
export { runHref };

// DH-1373: with no console started the pages say so in one quiet line, with the sidebar's link that starts it.
export const isIdle = (live) => live.unavailable.some((u) => u.idle);
export const idleLine = (key, what) => `<p class="muted idle">No console is running, so ${what}. The <a href="/p/${encodeURIComponent(key)}/open/console" ${newTab('Archon console')}>Archon console</a> link in the sidebar starts it.</p>`;

function notes(live) {
  const items = live.unavailable.filter((u) => !u.idle).map((u) => `<li class="unavailable">${esc(u.source)} is unavailable: ${esc(u.reason)}. Recorded history is shown.</li>`);
  if (live.omitted.length) items.push(`<li class="unavailable">${live.omitted.length} Archon run${live.omitted.length === 1 ? '' : 's'} could not be proved to belong to this checkout and ${live.omitted.length === 1 ? 'is' : 'are'} omitted: ${esc(live.omitted.map((id) => id.slice(0, 8)).join(', '))}.</li>`);
  return items.length ? `<ul class="notes">${items.join('')}</ul>` : '';
}

const archonLink = (ctx, text = 'Open Archon') => (ctx.consoleUrl ? `<a href="${esc(ctx.consoleUrl)}" ${newTab(text)}>${text}</a>` : '');
// DH-1765: a run's status as the shared sign (a running one's icon pulses, DH-1684).
const verdictChip = (status) => (status ? sign(status) : dash('no verdict recorded yet'));
// DH-1684: a clock that counts up each second from `ms` (src/ui-shell.mjs ticks it), showing `text` until the page's script runs.
const ticking = (ms, text) => `<time class="ticking" datetime="${new Date(ms).toISOString()}">${esc(text)}</time>`;
const sum = (values) => { const v = values.filter((x) => typeof x === 'number' && x > 0); return v.length ? v.reduce((a, b) => a + b, 0) : null; };

// What a drawn run's events say: its round, the steps it is on, and token and cost totals over its steps.
function summarize(drawn, ctx, record = null) {
  const graph = buildGraph({ ...drawn, record, now: ctx.now });
  const busy = graph.nodes.filter((n) => ['running', 'waiting'].includes(n.state));
  const current = busy.length ? busy : graph.nodes.filter((n) => ['failed', 'stopped'].includes(n.state));
  const round = lastRound(graph.nodes);
  const unread = drawn.errors.some((e) => e.source.startsWith('Archon run detail'));
  // DH-1763: a step that waits says so, so a paused run never reads as running it.
  const step = unread ? 'not read' : current.length ? current.map((n) => (n.state === 'waiting' ? `${n.id} (waiting)` : n.id)).join(', ') : 'none running';
  const labelled = !unread && busy.length ? busy.map(n => n.state === 'running' ? stepName(n) : n.id + ' (waiting)').join(', ') : step;
  // DH-2743: the name of the run page's live part: the steps at work and how many have ended, so the page is read anew when
  // either changes, also while no step is at work.
  const ended = graph.nodes.filter((n) => !['pending', 'running', 'waiting'].includes(n.state)).length;
  const liveKey = [encodeURIComponent(busy.map(stepName).join('|')), ended].filter((x) => x !== '').join('-');
  return {
    graph, step, activeStep: busy[0], liveKey, unread, roundStep: round && !unread ? `Round ${round} · ${labelled}` : labelled,
    tokens: sum(graph.nodes.map((n) => (n.tokens ? (n.tokens.input ?? 0) + (n.tokens.output ?? 0) : null))), usd: sum(graph.nodes.map((n) => n.cost)),
  };
}

// The task an Archon run is for: its launch row in the journal, else the task its message names.
const runTask = (run, journal) => taskOfRun(journal.launches.get(run.id)) ?? taskIdInRun(run.user_message);

// DH-1234: each task's newest active run as `running`, or `waiting` when Archon has paused it at its decision wait.
// DH-2371: from hb's own run list (`own`, the ctx.ownRuns answer the board, Workflows and the top bar read, or null while
// the page's start report runs), so no console is needed. `unavailable` names that list when it cannot be read.
export async function taskRunStates(project, own, journal = readJournal(project.dir)) {
  const answer = (await own) ?? { runs: [] };
  const states = new Map();
  if (answer.error) return { states, unavailable: [{ source: "Archon's run list", reason: answer.error }] };
  const active = (answer.runs ?? []).filter((x) => ACTIVE.has(x.status)).sort((a, b) => (stamp(b.started_at) ?? 0) - (stamp(a.started_at) ?? 0));
  for (const run of active) {
    const task = runTask(run, journal);
    if (task && !states.has(task)) states.set(task, run.status === 'paused' ? 'waiting' : 'running');
  }
  return { states, unavailable: [] };
}


// The table rows (src/ui-run-row.mjs): active runs first (newest start first), then the journal's verdict rows (newest
// settled first). DH-1683: an active row carries its workflow's usual time (Available workflows' figure) for its bar.
export function activeRows(project, ctx, active, drawnById, journal) {
  const names = [...new Set(active.map((run) => run.workflow_name).filter(Boolean))];
  const usual = names.length ? usualFigures(journal, runRecordReader(project.dir), names, ctx) : new Map();
  return active.map((run) => {
    const drawn = drawnById.get(run.id);
    const started = stamp(run.started_at);
    return {
      run: run.id, attempt: null, task: runTask(run, journal), status: run.status, at: run.started_at ?? null,
      // DH-1469: a run the console does not draw shows the step Archon's run list names.
      workflow: run.workflow_name ?? null, step: run.liveStep ?? drawn?.summary.roundStep ?? runStep(run) ?? 'not read', elapsed: started !== null ? duration(ctx.now - started) : null,
      elapsedWhy: 'Archon names no start time',
      unread: drawn ? 'not read: its Archon run detail could not be read' : run.codebase ? `not read: only the newest ${limits(ctx).drawn} active runs are read` : "not read: Archon's run list names no step",
      verdict: run.status, tokens: drawn ? drawn.summary.tokens : 'not read', usd: drawn ? drawn.summary.usd : 'not read',
      active: true, started, usualMs: usual.get(run.workflow_name)?.durationMs ?? null,
    };
  });
}
const settledRows = (rows, liveById) => rows.map((r) => (r.landing ? r : settledRow(r, liveById.get(r.run)?.status ?? null)));

// DH-3071: why a project opened by its address shows no run `what`: its backlog holds none, or could not be read yet.
export const noRun = ({ reading }, what) => reading.runs ?? (reading.runs === null ? `The backlog recorded no run ${what}.` : 'The runs the backlog recorded are still being read.');

// The first 8 rows, the rest hidden in the same table behind a "Show N more" toggle that is open when it holds the opened
// run (DH-1837, src/ui-run-row.mjs runList). DH-1472: one line per run. DH-1766: the shared run row's six cells, then
// Tokens, Cost and the Steps button. DH-2917: `opened` is the row the person opened, or null; `under(r)` is the table row
// that follows a run's row: its graph when open, else the strip of a run in progress, else ''.
const LIST_HEADERS = [...RUN_HEADERS, 'Tokens', 'Cost', 'Action'];
const rowKey = r => (r.landing ? `landing:${r.landing}` : `run:${r.run}:${r.attempt ?? 0}${r.superseded ? ':live' : ''}`);
function runsTable(project, journal, rows, opened, now, under) {
  if (!rows.length) return `<p class="empty">${esc(project.remote ? noRun(project, 'yet') : 'No recorded runs and no active runs.')}</p>`;
  // `html` answers the cell's markup (DH-1836: the token form carries its exact count on hover).
  const cell = (v, r, why, html) => (v === null || v === undefined ? dash(why) : v === 'not read' ? dash(r.unread) : html(v));
  // DH-2275: a landing's row is not selected beside the list: its Inspect opens its landing page.
  const landing = (r) => `<tr data-landing="${esc(r.landing)}" data-key="${esc(rowKey(r))}">${landingCells(project, r, now).join('')}
<td class="num">${dash('a landing records no tokens')}</td><td class="num">${dash('a landing records no cost')}</td>
<td><a class="run-pick" href="${landingHref(project, r.landing)}" aria-label="Inspect landing ${esc(r.landing)}">Inspect</a></td></tr>`;
  const results = runMedia(project, journal, rows.slice(0, FOLD_AT));
  const tr = (r, index) => r.landing ? landing(r) : `<tr data-run="${esc(r.run)}" data-key="${esc(rowKey(r))}"${r === opened ? ' class="selected" aria-selected="true"' : ''}>${runCells(project, { ...r, beside: index < FOLD_AT ? runResults(project, r.run, results.get(r.run)) : '' }, now).join('')}
<td class="num">${cell(r.tokens, r, 'no token count was recorded', tokenCount)}</td><td class="num">${cell(r.usd, r, 'no cost was recorded', (v) => esc(money(v)))}</td>
<td><button type="button" class="run-pick" aria-expanded="${r === opened}" aria-label="Steps of run ${esc(r.run)}${r.attempt ? ` attempt ${esc(r.attempt)}` : ''}">Steps</button></td></tr>${under(r)}`;
  // DH-1372: the table scrolls sideways in its own box on a wide window; on a phone its rows are two lines (DH-1837).
  return runList('runs', LIST_HEADERS, rows.map(tr), { box: 'runs-scroll', key: 'fold:runs', open: rows.indexOf(opened) >= FOLD_AT });
}

// The panel beside the table for the selected run, with one timing bar per step (width proportional to its duration).
function runPanel(project, { title, row, summary }) {
  const nodes = summary?.graph.nodes ?? [];
  const most = Math.max(0, ...nodes.map((n) => n.durationMs ?? 0));
  // DH-1473: the steps that ran get a bar; the skipped ones are one fold of their names.
  // DH-1739: the steps that never ran are one "n not reached" fold of their names.
  const skipped = nodes.filter((n) => n.state === 'skipped');
  const unreached = nodes.filter((n) => n.state === 'pending');
  const bars = nodes.filter((n) => n.state !== 'skipped' && n.state !== 'pending').map((n) => {
    const width = most > 0 && n.durationMs !== null ? (100 * n.durationMs) / most : 0;
    return `<li data-step="${esc(n.id)}"><span class="t-name">${stateIcon(n.state)}${esc(n.id)}</span>${bar(width, `sign-${signOf(n.state)}`)}<span class="t-time">${n.durationMs === null ? dash('the step reported no duration') : esc(duration(n.durationMs))}</span></li>`;
  }).join('');
  const names = (list, text) => (list.length ? details(`${list.length} ${text}`, `<ul>${list.map((n) => `<li>${esc(n.id)}</li>`).join('')}</ul>`) : '');
  const fold = `${names(skipped, 'skipped')}${names(unreached, 'not reached')}`;
  const facts = [['Workflow', row?.workflow ? esc(row.workflow) : dash('no workflow name recorded')], ['Current step', esc(summary ? summary.step : 'not read')],
    ['Elapsed', counts(row) ? ticking(row.started, row.elapsed) : row?.elapsed ? esc(row.elapsed) : dash(row?.elapsedWhy ?? 'no start or end time recorded')], ['Verdict', verdictChip(row?.verdict)], ['Task', TASK.test(row?.task ?? '') ? taskPart(project.key, row.task) : taskLink(project, row?.task)]];
  return panel(title, `${howLink(project.key, 'workflows', 'the-run-panel')}<dl class="panel-facts">${facts.map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join('')}</dl>
<h3>Step timings</h3>${nodes.length ? `${bars ? `<ul class="timings">${bars}</ul>` : ''}${fold}` : '<p class="muted">No step timings: the step graph was not read.</p>'}`, 'run-panel', { 'data-panel': row?.run ?? '' });
}

function runProvenance(sources, id) {
  if (!sources?.dir) return null;
  try {
    const file = path.join(sources.dir, 'provenance.json');
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.size > 1024 * 1024) return null;
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    return data?.run === id ? data : null;
  } catch { return null; }
}

// A resume reuses the artifacts directory until its own record replaces the previous attempt.
function currentSources(sources, journal, run) {
  if (!ACTIVE.has(run.status)) return sources;
  const attempt = run.attempt ?? journal.resumes.get(run.id);
  return sources?.record && attempt != null && (sources.record.attempt ?? 0) !== attempt
    ? { ...sources, record: null } : sources;
}

function launchPlan(project, journal, id, workflow, evidence, cache, verdictRelease) {
  const record = evidence?.record;
  const provenance = record?.provenance?.profile ? record.provenance : runProvenance(evidence, id);
  const launch = journal.profiles.get(id);
  const pinned = provenance?.profile ?? record?.profile ?? launch;
  const profile = pinned && { ...(launch?.id === pinned.id && launch), ...(record?.profile?.id === pinned.id && record.profile), ...pinned };
  const release = provenance?.release ?? record?.provenance?.release ?? verdictRelease ?? journal.launches.get(id)?.release;
  if (!profile || (profile.workflow && profile.workflow !== workflow)) return null;
  const key = JSON.stringify([workflow, release, profile.id, profile.variant, profile.source]);
  if (!cache.has(key)) cache.set(key, profileDefinition(project, workflow, release, profile, cache));
  return cache.get(key);
}

function profileDefinition(project, workflow, release, profile, cache) {
  const safe = (x) => typeof x === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(x);
  const { id, variant, source } = profile;
  if (safe(id) && safe(workflow) && (safe(release) || variant)) {
    let releases = [release];
    if (!release) {
      try {
        releases = cache.releases ??= fs.readdirSync(releasePath(project.dir, '.'), { withFileTypes: true })
          .filter((entry) => entry.isDirectory()).map((entry) => entry.name);
      } catch { releases = cache.releases = []; }
    }
    for (const name of releases.filter(safe)) {
      try {
        const dir = releasePath(project.dir, name);
        if (variant) {
          const file = variantFile(dir, id, workflow);
          if (!cache.has(file)) {
            try { cache.set(file, hashFile(file)); } catch { cache.set(file, null); }
          }
          if (cache.get(file) !== variant) continue;
        }
        const text = variantText(dir, id, workflow);
        // The variant predates any task override. Only the launched source proves effort.
        let verified = source === sha256(text) ? text : null;
        const from = text.match(/^effort:\s*(\S+)/m)?.[1];
        if (!verified && source && from) verified = launchedText(text, { from, source });
        const definition = parseDefinition(verified ?? text, workflow);
        if (!verified) for (const node of definition.nodes) node.effort = null;
        if (definition.nodes.length && (variant || verified)) return { ...definition, [VERIFIED]: true };
      } catch { /* Missing or unreadable variant. */ }
    }
  }
  return null;
}

// DH-1423: the project's installed definition is canonical; the console's is drawn only when that file cannot be read,
// and the missing file is named.
function withDefinition(project, drawn, workflow) {
  if (project.remote) return drawn;
  const found = readDefinition(project.dir, workflow);
  return found.definition ? { ...drawn, definition: found.definition, errors: drawn.errors.filter((e) => e.source !== 'Archon workflow definition') }
    : { ...drawn, errors: [...drawn.errors, { source: 'Workflow definition', reason: found.error }] };
}

// The runs in progress and the newest the console lists drawn, bounded by LIMITS.drawn; Live reads only this.
// DH-1469: the runs come from Archon's run list (ctx.ownRuns, src/ui-own-runs.mjs), which needs no console; a console
// adds the runs it lists in progress and their live step detail, and a run it lists as settled is not active. `own` is
// that list's answer ({ runs } or { error }).
export async function readActive(project, ctx, journal, visible = () => true) {
  const [live, own] = await Promise.all([liveRuns(project, ctx, journal), ctx.ownRuns ? ctx.ownRuns(project) : { runs: [] }]);
  const listed = new Map(live.runs.map((x) => [x.id, x]));
  const byId = new Map((own.runs ?? []).map(x => [x.id, x]));
  for (const x of live.runs) {
    if (ACTIVE.has(x.status)) byId.set(x.id, { ...byId.get(x.id), ...x });
    else byId.delete(x.id);
  }
  // DH-2896: the run list can be two minutes behind the step a running run is at; the run's own log is not.
  const atStep = (run) => {
    const log = run.status === 'running' ? ctx.runLog?.(run) : null;
    return log?.step && !log.ended ? { ...run, active_nodes: log.step.split(', ') } : run;
  };
  const active = [...byId.values()].map(atStep).sort((a, b) => (stamp(b.started_at) ?? 0) - (stamp(a.started_at) ?? 0));
  const cache = new Map();
  const drawable = active.filter((x) => listed.has(x.id) && visible(x, journal)).slice(0, limits(ctx).drawn);
  const drawn = live.reader ? await Promise.all(drawable.map(async (x) => withDefinition(project, await drawRun(live, x, cache), x.workflow_name))) : [];
  const installed = new Map(), plans = new Map();
  const drawnById = new Map(drawn.map(d => [d.run.id, d]));
  const readRecord = runRecordReader(project.dir);
  const labelled = active.map((run, index) => {
    const d = drawnById.get(run.id);
    const workflow = run.workflow_name;
    const artifacts = (d || index < limits(ctx).drawn) && (runArtifactsOf(d?.run, run.id) ?? runArtifactsOf(run, run.id));
    const sources = artifacts ? currentSources(runSources(project, run.id, withHome(journal, run.id, { artifacts }), readRecord), journal, run) : null;
    const plan = launchPlan(project, journal, run.id, workflow, sources, plans);
    if (d) {
      d.definition = plan ?? d.definition;
      d.summary = summarize(d, ctx, sources?.record);
      if (d.summary.activeStep) return { ...run, liveStep: d.summary.roundStep };
    }
    const ids = Array.isArray(run.active_nodes) && run.active_nodes.length ? run.active_nodes : [run.current_step_name].filter(Boolean);
    if (!ids.length || run.status === 'paused') return run;
    if (project.dir && !plan && !d?.definition && !installed.has(workflow)) installed.set(workflow, readDefinition(project.dir, workflow).definition);
    const definition = plan ?? d?.definition ?? installed.get(workflow);
    const nodes = archonNodes(run);
    const graph = buildGraph({ definition, run, events: [], now: ctx.now, record: { ...sources?.record, ...nodes,
      nodes: Object.fromEntries(ids.map(id => [id, 'running'])) } });
    const byId = new Map(graph.nodes.map(n => [n.id, n]));
    return { ...run, liveStep: ids.map(id => stepName(byId.get(id) ?? { id })).join(', ') };
  });
  return { live, own, active: labelled, cache, drawn, drawnById };
}

// The live reads both pages share: the journal rows, the console list, and the newest active runs drawn. `pick` chooses
// the verdict rows whose run records are read (the run page: the newest LIMITS.recent).
async function readRuns(project, ctx, pick = (journal) => journal.verdicts.slice(0, limits(ctx).recent), visible) {
  const journal = readJournal(project.dir);
  const readRecord = runRecordReader(project.dir);
  const recorded = pick(journal, readRecord).map((v) => (v.landing ? v : recordedRow(v, journal, readRecord)));
  const { live, own, active, cache, drawn, drawnById } = await readActive(project, ctx, journal, visible);
  const liveById = new Map(live.runs.map((x) => [x.id, x]));
  return { journal, readRecord, recorded, live, own, active, cache, drawn, drawnById, liveById };
}

// DH-1469: no console started needs no line here, as the runs in progress come from Archon's run list; a list that cannot
// be read is named.
function liveNote(ctx, live, own) {
  const list = own.error ? `<p class="unavailable">Archon's run list is unavailable: ${esc(own.error)}. Recorded history is shown.</p>` : '';
  if (live.legacy) return `${list}<p class="unavailable">Live runs and step graphs are unavailable: the console is a 0.14.0 console, which this page does not read. ${archonLink(ctx)}</p>`;
  return `${list}${live.unavailable.some((u) => !u.idle) && !live.runs.length ? '<p class="unavailable">Live runs are unavailable; see the notes above.</p>' : ''}`;
}

// The table and the details panel beside it (the Workflows list page).
const split = (table, panel) => `<div class="runs-split"><div class="runs-main">${table}</div>${panel}</div>`;
// DH-2917: the step graph of the opened run, or why there is none, in a row of its own under the run's row.
const openRow = (r, body) => `<tr class="run-open" data-key="${esc(`open:${rowKey(r)}`)}"><td colspan="${LIST_HEADERS.length}"><div class="run-open-in">${body}</div></td></tr>`;
// The strip of a run in progress, drawn by src/ui-run-tracks.mjs and from what is known
// already: the console's steps, the states the details panel just read (`chosen`), else the last reading.
// DH-2942: with `ask` the list starts that reading for the next answer; no strip while the steps are not known.
function runStrip(project, ctx, run, { drawn, chosen, definition, ask }) {
  const track = (states) => trackRow(project.key, run, drawn, definition(run.workflow_name), LIST_HEADERS.length, states);
  if (drawnSteps(drawn)) return track(null);
  if (chosen?.run?.id === run.id && chosen.run.nodes?.length) return track(Object.fromEntries(chosen.run.nodes.map((n) => [n?.nodeId, n?.state])));
  const states = ctx.stepStates?.known?.(project, run.id, run);
  if (ask) ctx.stepStates?.(project, run.id, run);
  return Object.keys(states ?? {}).length ? track(states) : '';
}
// The run's step graph as the lane chart (DH-1424), its bookkeeping steps small marks in place (DH-1793). On a run
// page (`page`) a bar opens its step's card in the pinned panel on the same page (DH-1794); its run facts are the header
// card's (DH-1838), so the Archon lifecycle line is drawn here on the list page only.
function graphSection(project, drawn, summary, ctx, id, { chips, note = '', page = null } = {}) {
  const links = { consoleUrl: ctx.consoleUrl, runId: id, stepHref: page?.stepHref ?? null };
  return panel('Step graph', `${howLink(project.key, 'workflows', 'the-step-graph')}${drawn.errors.map((e) => `<p class="unavailable">${esc(e.source)} is unavailable: ${esc(e.reason)}.</p>`).join('')}${note}<div class="graph-body">${renderFlow(summary.graph, 'run', { ...links, chips, current: page?.step ?? null })}</div>
${page ? renderStepPanel(summary.graph, { ...links, detail: page.detail, current: page.step }) : ''}
${!page ? lifecycle(drawn) : ''}`, 'graph-section');
}
const lifecycle = (drawn) => (drawn.run.status ? `<p class="muted">Archon lifecycle status: ${esc(drawn.run.status)}</p>` : '');

// DH-1400: the list page pages and filters the journal's verdict rows by the journal's own fields (its launch row's task,
// its workflow, its verdict), so only the shown page's run records are read. An invalid value is ignored. DH-2878: only the
// record tells a cancelled run apart from a blocked, failed or interrupted one, so with one of these four chosen the
// records of the unsuccessful runs that match the other filters are read too.
export const VERDICTS = ['passed', 'blocked', 'failed', 'paused', 'interrupted', 'cancelled', 'retired', 'running', 'queued', 'pending'];
const FILTERS = ['task', 'workflow', 'verdict'];
const journalWorkflows = (journal) => [...new Set([...journal.verdicts, ...journal.launches.values()].map((r) => r.workflow).filter((w) => typeof w === 'string' && w).map(currentWorkflow))].sort();
function listQuery(query, workflows) {
  const get = (k) => String(query?.get(k) ?? '').trim();
  const task = get('task');
  return {
    page: /^[1-9]\d{0,8}$/.test(get('page')) ? Number(get('page')) : 1, task: task.length <= 64 && TASK.test(task) ? task : null,
    workflow: workflows.includes(currentWorkflow(get('workflow'))) ? currentWorkflow(get('workflow')) : null, verdict: VERDICTS.includes(get('verdict')) ? get('verdict') : null,
  };
}
// DH-1733: a run recorded under a workflow's old name counts under its current name; its row keeps the old one.
const matches = (f, row) => FILTERS.every((k) => !f[k] || (k === 'task' ? namesTask(f.task, row.task) : (k === 'workflow' ? currentWorkflow(row[k]) : row[k]) === f[k]));
function listHref(project, f, page) {
  const q = new URLSearchParams([...FILTERS.filter((k) => f[k]).map((k) => [k, f[k]]), ...(page || f.first ? [['page', String(page || f.first)]] : [])]).toString();
  return esc(`/p/${encodeURIComponent(project.key)}/workflows${q ? `?${q}` : ''}`);
}
// DH-2275: closed landings (`landings`, newest first) join the verdict rows by their closing time before paging.
// DH-3077: `first` is the page every link of the list names, as in remote mode the bare address shows no list.
function listPage(journal, readRecord, query, size, { landings = [], open = null, first = null } = {}) {
  const workflows = [...journalWorkflows(journal), ...(landings.length || open ? ['landing'] : [])].sort();
  const f = { ...listQuery(query, workflows), first };
  const byRecord = UNSUCCESSFUL.has(f.verdict);
  const runs = journal.verdicts.filter((v) => {
    const launch = journal.launches.get(v.run);
    if (!matches({ ...f, verdict: byRecord ? null : f.verdict }, { task: taskOfRun(launch, v), workflow: v.workflow ?? launch?.workflow, verdict: v.verdict })) return false;
    return !byRecord || (UNSUCCESSFUL.has(v.verdict) && (cancellation(v, readRecord(v.artifacts).record) ? 'cancelled' : v.verdict) === f.verdict);
  });
  const shownLandings = landings.filter((l) => landingMatches(f, l));
  const filtered = shownLandings.length ? [...runs, ...shownLandings].sort((a, b) => (stamp(b.at) ?? -Infinity) - (stamp(a.at) ?? -Infinity)) : runs;
  const from = (f.page - 1) * size;
  return { f, workflows, filtered, from, shown: filtered.slice(from, from + size), filtering: FILTERS.some((k) => f[k]) };
}
// DH-1472: one chip per workflow and per verdict, each a link that keeps the other filters (page 1), plus `All` per group;
// and a task box whose hidden inputs carry the chosen workflow and verdict. DH-2959: `ended` chooses the list of what did not
// pass in the last 24 hours, a list of its own, so it goes with no other filter.
function filterForm(project, { f, workflows, filtering }, ended = null) {
  const base = listHref(project, { first: f.first }, null), plain = listHref(project, {}, null);
  const group = (key, title, values, name) => chipGroup(title, values, ended ? '' : f[key], (v) => listHref(project, { ...f, [key]: v }, null), name);
  const hidden = ['workflow', 'verdict'].filter((k) => f[k]).map((k) => `<input type="hidden" name="${k}" value="${esc(f[k])}" class="control">`).join('');
  return `<div class="run-filters"><form class="run-filter" method="get" action="${base}"><label>Task <input type="text" name="task" value="${esc(f.task ?? '')}" placeholder="task id" size="10" class="control"></label>${hidden}
<button type="submit" class="control">Filter</button>${filtering ? ` <a href="${base}">Clear filters</a>` : ''}</form>
${group('workflow', 'Workflow', workflows, workflowName)}${group('verdict', 'Status', VERDICTS, word)}${chipGroup('Last 24 hours', Object.keys(ENDED), ended ?? '', (v) => (v ? `${plain}?ended=${v}` : base), (v) => ENDED[v].name, 'All runs')}</div>`;
}

// DH-1472: today (the UTC day of the page clock) over recorded delivery runs, whatever the filters: the runs settled and the
// pass rate from the journal's verdict rows, and the median time and cost from the records of the newest LIMITS.list of them.
const middle = (values) => {
  const v = values.filter((x) => typeof x === 'number').sort((a, b) => a - b);
  const m = v.length >> 1;
  return { value: !v.length ? null : v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2, count: v.length };
};
function todayStrip(project, journal, readRecord, ctx) {
  const day = new Date(ctx.now).toISOString().slice(0, 10);
  const today = journal.verdicts.filter((v) => stamp(v.at) !== null && new Date(stamp(v.at)).toISOString().slice(0, 10) === day);
  const workflow = 'hornbook-selftest';
  const delivery = today.filter(v => v.workflow !== workflow);
  const count = today.length - delivery.length;
  const diagnostics = count ? `<a href="${listHref(project, { workflow })}">${number(count)} diagnostic self-test${count === 1 ? '' : 's'}</a>` : '';
  if (!delivery.length && project.remote) return project.reading.runs === null ? '<p class="today-none muted">The backlog recorded no run today UTC.</p>' : '';
  if (!delivery.length) return `<p class="today-none muted">No delivery runs today UTC.${diagnostics ? ` ${diagnostics}` : ''}</p>`;
  const read = delivery.slice(0, limits(ctx).list).map((v) => recordedRow(v, journal, readRecord));
  const runs = (n) => `${number(n)} run${n === 1 ? '' : 's'}`;
  const figure = ({ value, count }, show, label, why) => `<li><b>${value === null ? dash(why) : unitsJoined(esc(show(value)))}</b> ${label}${count ? ` <span class="muted">· ${runs(count)}</span>` : ''}</li>`;
  const passed = delivery.filter((v) => v.verdict === 'passed').length;
  return `<ul class="today" aria-label="Today"><li><b>${number(delivery.length)}</b> delivery run${delivery.length === 1 ? '' : 's'} today UTC</li><li><b>${percent((100 * passed) / delivery.length)}</b> passed</li>
${figure(middle(read.map((r) => r.durationMs)), duration, 'median time', 'no sampled delivery run recorded its start and end time')}${figure(middle(read.map((r) => r.usd)), money, 'median cost', 'no sampled delivery run recorded a cost')}${diagnostics ? `<li>${diagnostics}</li>` : ''}</ul>`;
}
// The range line with Previous and Next links that keep the filters, or, past the last page, an empty line with page 1.
// DH-1837: it counts the rows it shows: the `ahead` matching runs in progress are page 1's first rows and later pages shift
// by them; `total` counts recorded runs and runs in progress. No row, no line (the list says why).
function pager(project, list, total, ahead) {
  const { f, from, shown, filtering, filtered } = list;
  if (!shown.length && f.page > 1) return `<p class="empty">No runs on page ${f.page}: ${filtered.length} recorded run${filtered.length === 1 ? '' : 's'} match. <a href="${listHref(project, f, 1)}">Go to page 1</a></p>`;
  const of = filtering ? `, filtered from ${total}` : '';
  const first = f.page === 1 ? 1 : from + ahead + 1, last = from + ahead + shown.length;
  const range = last >= first ? `Runs ${first}–${last} of ${filtered.length + ahead}${of}` : '';
  return range ? pagerLine(range, f.page > 1 && listHref(project, f, f.page - 1), from + shown.length < filtered.length && listHref(project, f, f.page + 1)) : '';
}

// DH-1692: where a workflow comes from, as a person says it.
const SOURCE = { shipped: 'Hornbook', project: 'This project' };
const defHref = (project, name) => `/p/${encodeURIComponent(project.key)}/workflows/def/${encodeURIComponent(name)}`;
// DH-1426: every installed workflow, Hornbook's and the project's own, with no task or run needed.
// DH-1847: the list names only a project's own source and cuts a description to its first sentence; on a phone the
// labelled cells read as a card.
const firstSentence = (text) => /^[\s\S]*?[.!?](?=\s|$)/.exec(text)?.[0] ?? text;
function sharedTime(dir) {
  const lanes = new Map();
  for (const lane of closedLanes(dir)) {
    const steps = landedPrefix(lane);
    if (steps.length < 2 || !lane.id) continue;
    const given = new Set(lane.givenUp?.map(g => g?.task));
    const tasks = new Set(steps.map(s => s?.task).filter(t => t && !given.has(t)));
    const end = Date.parse(lane.recorded);
    if (tasks.size >= 2 && Number.isFinite(end)) lanes.set(lane.id, { end, ms: end - Date.parse(lane.at) });
  }
  return median([...lanes.values()].sort((a, b) => b.end - a.end).slice(0, LIMITS.measured)
    .filter(l => l.ms >= 0).map(l => l.ms));
}

export function catalogue(project, defs, figures) {
  if (project.remote) return `<section class="catalogue"><h2>Available workflows</h2><p class="empty">${ONLY_THERE}</p></section>`;
  const timing = name => {
    const usual = esc(usualText(figures.get(name)));
    if (currentWorkflow(name) !== 'hornbook-integrate') return usual;
    const shared = sharedTime(project.dir);
    return `Single-task · ${usual}<br>Shared · ${shared === null ? 'not measured yet' : duration(shared)}`;
  };
  const row = (d) => `<tr data-workflow="${esc(d.name)}"><td><a class="wf-link" href="${defHref(project, d.name)}">${esc(d.name)}</a>${d.source === 'project' ? ` ${chip(SOURCE.project, 'chip')}` : ''}</td>
<td>${d.definition ? (d.definition.about ? esc(firstSentence(d.definition.about)) : noDescription) : `<span class="muted">${esc(d.error)}</span>`}</td>
<td class="num" data-label="Steps">${d.definition ? d.definition.nodes.length : dash(d.error)}</td><td data-label="Usual time and cost">${timing(d.name)}</td></tr>`;
  const body = defs.length ? `<div class="runs-scroll">${table('workflows', ['Workflow', 'Description', 'Steps', 'Usual time and cost'], defs.map(row).join(''))}</div>`
    : '<p class="empty">No workflows are installed in this project.</p>';
  return `<section class="catalogue"><h2>Available workflows</h2>${howLink(project.key, 'workflows', 'available-workflows')}${body}</section>`;
}

// A recorded attempt can share its directory with a later resume. Never substitute the latest run for it. DH-2917: a run
// that cannot be read answers `{ refused }`, the reason the page says.
async function inspectRun(project, ctx, data, row) {
  const { journal, readRecord, active, drawnById, liveById, live, cache } = data;
  const { run: id, workflow } = row;
  if (!ID.test(id)) return { refused: 'its id is not a run id' };
  const run = row.active && active.find(r => r.id === id);
  const verdict = !run && journal.verdicts.find(v => v.run === id && (v.attempt ?? 0) === (row.attempt ?? 0));
  let drawn = run && drawnById.get(id);
  if (drawn) return drawn;
  if (run && liveById.has(id) && live.reader) drawn = withDefinition(project, await drawRun(live, liveById.get(id), cache), workflow);
  const state = run && !drawn ? await (ctx.inspectState ?? ctx.runState)?.(project, id) : null;
  const detail = state?.detail;
  if (detail && (detail.id !== id || runOwner(detail, checkoutOf(project.dir), journal.launched) === 'other')) return { refused: "Archon's run state belongs to another checkout" };
  const artifacts = run && (runArtifactsOf(drawn?.run ?? detail, id) ?? runArtifactsOf(run, id));
  const sources = runSources(project, id, withHome(journal, id, verdict || { artifacts }), readRecord);
  const evidence = run ? currentSources(sources, journal, run) : sources;
  const record = evidence.record;
  // DH-2358: a settled run whose sources are refused hands back why, for the panel to say.
  if (!run && sources.refused) return { refused: sources.refused };
  if (!run && !record) return { refused: `its run record is ${evidence.recordStatus ?? 'missing'}` };
  if (!run && (record.attempt ?? 0) !== (row.attempt ?? 0)) return { refused: 'its run record is of another attempt' };
  if (!drawn && !detail && !record) return { refused: state?.error ? `Archon's run state is unavailable: ${state.error}` : 'neither Archon nor a run record names its steps yet' };
  drawn ||= withDefinition(project, { run: detail ?? (run || { id, workflow_name: workflow, status: record.status }),
    events: [], errors: [], definition: null }, workflow);
  drawn.definition = launchPlan(project, journal, id, workflow, evidence, new Map(), verdict?.release) ?? drawn.definition;
  drawn.summary = summarize(drawn, ctx, detail ? { ...record, ...archonNodes(detail) } : record);
  return drawn;
}

// A selected run can pause or finish before the list cache expires.
function reconcileRun(row, { run, events, summary }) {
  if (events.length || run.nodes?.length) row.step = summary.roundStep;
  if (!run.status) return;
  row.status = row.verdict = run.status;
  row.active = ACTIVE.has(run.status);
  if (row.active) return;
  const start = stamp(run.started_at) ?? row.started;
  const end = stamp(run.completed_at);
  row.at = run.completed_at;
  row.elapsed = start !== null && end !== null && end >= start ? duration(end - start) : null;
  row.elapsedWhy = 'no valid start and end time recorded';
}

// DH-3077: what the list keeps of this computer is shown in remote mode only on request, by a link that says how much.
const ASKED = ['page', ...FILTERS, 'ended', 'inspect'];
async function remoteView(project, ctx) {
  const journal = readJournal(project.dir), defs = readDefinitions(project.dir), { runs = [] } = await ctx.ownRuns?.(project) ?? {};
  const all = [...journal.verdicts, ...closedLandings(project), ...runs.map((run) => ({ at: run.started_at }))], last = Math.max(...all.map((row) => stamp(row.at) ?? 0));
  const link = all.length ? `<p><a href="${listHref(project, {}, 1)}">${number(all.length)} ${all.length === 1 ? 'run' : 'runs'} of this computer${last > 0 ? `, the last on ${esc(dateText(new Date(last).toISOString()))}` : ''}</a></p>` : '';
  return `<h1>Workflows</h1>${howLink(project.key, 'workflows', 'the-run-list')}
<p>${esc(ctx.remote)}</p>${link}
${catalogue(project, defs, usualFigures(journal, runRecordReader(project.dir), defs.map((d) => d.name), ctx))}`;
}

async function workflowsView(project, ctx, query, titles, read) {
  const away = ctx?.remote && !project.remote;
  if (away && !ASKED.some((k) => query?.has(k))) return remoteView(project, ctx);
  const first = away ? 1 : null, off = ctx?.remote ? `<p>${esc(ctx.remote)}${away ? ' The list below holds the runs of this computer.' : ''}</p>` : '';
  const ended = query?.get('ended');
  if (Object.hasOwn(ENDED, ended ?? '')) {
    const journal = readJournal(project.dir);
    return `<h1>Workflows</h1>${howLink(project.key, 'workflows', 'what-failed-or-was-cancelled')}
${off}<div data-live="today">${todayStrip(project, journal, runRecordReader(project.dir), ctx)}</div>${filterForm(project, listPage(journal, null, null, 0, { first }), ended)}<div data-live="runs">${await endedList(project, ctx, ended, read)}</div>`;
  }
  let list;
  // DH-2275: the open landing heads the active runs; closed landings are recorded runs.
  const { record: open, problem } = openLanding(project, ctx?.now), landings = closedLandings(project);
  const visible = (run, journal) => matches(list.f, { task: runTask(run, journal), workflow: run.workflow_name, verdict: run.status });
  const data = await readRuns(project, ctx, (j, readRecord) => (list = listPage(j, readRecord, query, limits(ctx).recent, { landings, open, first })).shown,
    (run, journal) => list.f.page === 1 && visible(run, journal));
  const { journal, readRecord, recorded, live, own, active, drawn, drawnById, liveById } = data;
  const defs = readDefinitions(project.dir);
  const matching = active.filter(run => visible(run, journal));
  const shownActive = list.f.page === 1 ? matching : [];
  // The attempt keeps its identity when it moves from the live list into the journal.
  const running = activeRows(project, ctx, shownActive, drawnById, journal);
  const settledKeys = new Set(recorded.map(rowKey));
  for (const [i, row] of running.entries()) {
    row.attempt = shownActive[i].attempt ?? journal.resumes.get(row.run) ?? journal.adoptions.get(row.run);
    // If the cached list still contains a finished attempt, its journal row takes the stable key.
    row.superseded = settledKeys.has(rowKey(row));
  }
  const openLane = open && landingMatches(list.f, open) ? [open] : [];
  const rows = [...(list.f.page === 1 ? openLane : []), ...running, ...settledRows(recorded, liveById)];
  for (const r of rows) if (!r.landing) r.title = titles.get(r.task);
  const sources = [problem ? `The open landing's state cannot be read: ${problem}` : null, journal.error ? `The run journal cannot be read: ${journal.error}` : journal.missing && !project.remote ? 'This project has no run journal yet.' : null, project.remote && rows.length ? project.reading.runs : null].filter(Boolean);
  const damage = journalNotes(project.dir, journal).map((n) => `<p class="unavailable">${esc(n.text)}${n.guide ? ` ${esc(n.guide.text)}: hb guide ${path.basename(n.guide.file, '.md')}#${n.guide.anchor}` : ''}</p>`).join('');
  const explicit = rows.find(r => !r.landing && rowKey(r) === query?.get('inspect'));
  let row = explicit ?? rows.find(r => r.active && !r.landing);
  let chosen, refused = null;
  while (row) {
    chosen = await inspectRun(project, ctx, data, row);
    refused = chosen?.refused ?? null;
    if (refused) chosen = null;
    if (!row.active || !chosen || chosen.summary.unread) break;
    reconcileRun(row, chosen);
    if (!matches(list.f, row)) rows.splice(rows.indexOf(row), 1);
    else if (row === explicit || row.active) break;
    row = rows.find(r => r.active && !r.landing);
    chosen = null;
  }
  const summary = chosen?.summary;
  const title = row && (row.task ?? row.workflow ?? 'Run') + (row.attempt ? ` · attempt ${row.attempt}` : '');
  const because = refused ? `: ${esc(refused)}` : '';
  const facts = !row ? '' : !row.active && !chosen
    ? `<p class="unavailable">Details unavailable for run ${esc(row.run)}${because}.</p>`
    : runPanel(project, { title, row, summary: summary?.unread ? null : summary });
  // DH-2917: only a run the person opened has its graph drawn, in the list under its row.
  const opened = row && row === explicit ? row : null;
  const errors = (chosen?.errors ?? []).map(e => ` ${esc(e.source)} is unavailable: ${esc(e.reason)}.`).join('');
  const steps = !opened ? '' : summary?.graph.nodes.length && !summary.unread
    ? graphSection(project, chosen, summary, ctx, row.run)
    : `<p class="unavailable">Step graph unavailable for run ${esc(row.run)}${because || (project.remote ? ': its steps are known only on the computer that ran it' : errors ? '' : ': no step was recorded')}.${errors} <a href="${runHref(project, row.run)}">Open the run's page</a></p>`;
  const definition = definitionsOf(project.dir), activeById = new Map(active.map((run) => [run.id, run]));
  const asked = new Set(shownActive.slice(0, limits(ctx).drawn).map((run) => run.id));
  const under = (r) => (r === opened ? openRow(r, steps)
    : r.active && activeById.has(r.run) ? runStrip(project, ctx, activeById.get(r.run), { drawn: drawnById.get(r.run), chosen, definition, ask: asked.has(r.run) }) : '');
  const counts = [live.reader && shownActive.length > drawn.length ? `Round, step, tokens and cost are read for the newest ${drawn.length} active runs; the other ${shownActive.length - drawn.length} show a dash, open them in Archon.` : null].filter(Boolean);
  const outOfRange = list.f.page > 1 && !list.shown.length;
  const empty = list.filtering && !rows.length ? `<p class="empty">No runs match these filters. <a href="${listHref(project, { first }, null)}">Show all runs</a></p>` : runsTable(project, journal, rows, opened, ctx.now, under);
  // DH-1687: today's strip and the run list update themselves; the filter form between them stays as the person set it.
  const table = `<div data-live="today">${todayStrip(project, journal, readRecord, ctx)}</div>${filterForm(project, list)}<div data-live="runs">${counts.map((c) => `<p class="muted">${esc(c)}</p>`).join('')}${pager(project, list, journal.verdicts.length + landings.length + active.length + (open ? 1 : 0), list.f.page === 1 ? rows.length - recorded.length : matching.length + openLane.length)}${outOfRange ? '' : empty}</div>`;
  const archon = archonLink(ctx);
  const region = (key, body) => `<div data-live="${key}"><div data-key="${key}" style="display:contents">${body}</div></div>`;
  return `<h1>Workflows</h1>${howLink(project.key, 'workflows', 'the-run-list')}
${off}${archon ? `<p class="archon-open">${archon}</p>\n` : ''}${sources.map((s) => `<p class="unavailable">${esc(s)}</p>`).join('')}${damage}${notes(live)}${liveNote(ctx, live, own)}${drawn.filter((d) => !opened || d !== chosen).flatMap((d) => d.errors).map((e) => `<p class="unavailable">${esc(e.source)} is unavailable: ${esc(e.reason)}.</p>`).join('')}
${split(table, region('run-panel', facts))}
${catalogue(project, defs, usualFigures(journal, readRecord, defs.map((d) => d.name), ctx))}<script id="ov-tips">${TRACK_SCRIPT}${FLOW_SCRIPT}</script>`;
}

// DH-1426, DH-1688: one installed definition drawn as its plan, one column of step cards that say what each step does. It
// reads no console; its usual time and cost come from the journal.
function definitionView(project, ctx, name) {
  const found = readDefinitions(project.dir).find((d) => d.name === name);
  if (!found) return null;
  const figures = usualFigures(readJournal(project.dir), runRecordReader(project.dir), [name], ctx).get(name);
  const head = `<p class="crumb"><a href="/p/${encodeURIComponent(project.key)}/workflows">Workflows</a> / ${esc(name)}</p>
<h1>${esc(name)}</h1><p class="wf-source">Source: ${SOURCE[found.source]}</p>`;
  if (!found.definition) return `${head}<p class="unavailable">Workflow definition is unavailable: ${esc(found.error)}.</p>`;
  const graph = buildGraph({ definition: found.definition, events: [], run: null, record: null, now: ctx.now });
  return `${head}
${aboutLine(found.definition.about, figures)}
<p class="muted">Read from <code>${esc(found.file)}</code>. This is the plan, not a run.</p>
${panel('Step graph', `${howLink(project.key, 'workflows', 'reading-any-workflows-graph-and-describing-your-steps')}${renderPlan(graph)}`, 'graph-section')}`;
}

// The result chip of each drawn round, read once from the artifacts folder the run's journal row names (none: no chips).
const roundChips = (project, row, summary) => (row?.artifacts && summary
  ? roundResults(path.resolve(project.dir, row.artifacts), summary.graph.nodes.map((n) => n.round).filter((n) => n !== null)) : new Map());

// The shipped workflows as a person names them; any other workflow keeps its own name.
export const NOUN = { 'hornbook-task': 'Build', 'hornbook-groom': 'Groom', 'hornbook-recheck': 'Recheck', 'hornbook-adjudicate': 'Adjudication', 'hornbook-integrate': 'Landing', 'hornbook-selftest': 'Self-test', 'hornbook-tryout': 'Tryout' };

// One line on what the run is for (DH-1316, DH-1838): its noun and task as a link, then from a read step graph its round,
// for a run in progress its steps done, and the step that failed. The state is the title's badge, the running or waiting
// step Now and next's, and the failed step's reason the card's `Why it stopped` (DH-1739).
function runSummary(project, { workflow, task, title, id, going, summary }) {
  const head = `${esc(NOUN[workflow] ?? workflow)} of ${task ? `${taskLink(project, task)}${taskTitle(title)}` : esc(id.slice(0, 8))}`;
  const nodes = summary && !summary.unread ? summary.graph.nodes : [];
  if (!nodes.length) return head;
  const round = lastRound(nodes);
  const failed = nodes.find((n) => n.state === 'failed');
  return `${head}${round ? ` · round ${round}` : ''}${going ? ` · ${nodes.filter((n) => n.state === 'completed').length} of ${nodes.length} steps done` : ''}${failed ? ` · failed at ${esc(failed.id)}` : ''}`;
}

// DH-1838: a run's one state word, for its title badge, header card and Now and next: the recorded verdict; else
// `finishing` once Archon lists it as running, pending, queued or completed and every step read has ended; else Archon's
// status. A graph that was not read (`nodes` empty) keeps Archon's status. DH-2326: a `paused` verdict yields to a live
// running, pending or queued status, so a run answered and resumed reads as running.
const ENDING = new Set(['running', 'pending', 'queued', 'completed']);
function runStateWord(verdict, status, nodes) {
  if (verdict && !(verdict === 'paused' && ACTIVE.has(status) && status !== 'paused')) return verdict;
  if (ENDING.has(status) && nodes.length && nodes.every((n) => !['running', 'waiting', 'pending'].includes(n.state))) return 'finishing';
  return status ?? null;
}
// A finishing run is in progress: it keeps Now and next and is never drawn as stopped.
const inProgressState = (state) => ACTIVE.has(state) || state === 'finishing';

// DH-1739: a time as its UTC date and minute, the full time on hover.
const at = (ms) => (ms === null ? dash('no start time recorded') : `<time datetime="${new Date(ms).toISOString()}" title="${new Date(ms).toISOString()}">${new Date(ms).toISOString().slice(0, 16).replace('T', ' ')} UTC</time>`);
// A run that ended without a fault: no `Why it stopped` (`no-work` found nothing to do, `continued` went on in a new run).
const SETTLED_OK = new Set(['passed', 'completed', 'no-work', 'continued']);

// DH-1684: a run in progress's bar of steps done out of all of them, from its step graph; none when the graph was not read.
function stepsBar(summary) {
  const nodes = summary && !summary.unread ? summary.graph.nodes : [];
  if (!nodes.length) return '';
  const done = nodes.filter((n) => n.state === 'completed').length;
  return `<span class="run-steps" role="progressbar" aria-label="Steps done" aria-valuemin="0" aria-valuemax="${nodes.length}" aria-valuenow="${done}" title="${done} of ${nodes.length} steps done"><span style="width:${((100 * done) / nodes.length).toFixed(1)}%"></span></span>`;
}
// DH-1684: the time so far against the workflow's usual time (Available workflows' figure) as a bar and words, amber past
// it with by how much; none while the workflow has no usual time.
function usualLine(spent, usualMs) {
  if (!(usualMs > 0) || !(spent >= 0)) return '';
  const over = Math.max(0, spent - usualMs);
  return `<p class="run-usual${over ? ' over' : ''}"><span class="run-bar" aria-hidden="true"><span style="width:${Math.min(100, (100 * spent) / usualMs).toFixed(1)}%"></span></span>usual ${esc(duration(usualMs))}${over ? ` · <span class="run-over">over usual by ${esc(duration(over))}</span>` : ''}</p>`;
}

// DH-1739, DH-1838: the run page's one header card, under the title whose badge is the run's state: what the run was for,
// when it started, how long it took and what it cost; a paused run since when and for what; a stopped run why it stopped
// and what to do next, from its own records (runStop); then for a settled run where the time went (`wallMs`; DH-1885: a run
// in progress has only partial step times, so it leaves it out), and for a run in progress Now and next (`now`) as its lower part. DH-1684: a run in progress that is not paused shows its steps done, a counting clock
// and its time against the usual time (`usual`).
// DH-2878: `why`: why a stopped run stopped (runReason); `newer`: the task's newer run, which a stopped one links in place
// of its advice (DH-2897); `title`: the task's; `head`: the facts of what a settled run came to (settledFacts); `unread`: nothing is known of its steps.
function outcomeBlock(project, ctx, { id, first, found, inProgress, run, sources, state, summary, row, heading, usual, wallMs, now, items, quota, why, newer, title, head, unread }) {
  const nodes = summary?.graph.nodes ?? [];
  const start = stamp(first?.record?.startedAt) ?? stamp(found?.started_at) ?? stamp(inProgress?.started_at) ?? stamp(run?.started_at);
  const end = stamp(run?.completed_at) ?? stamp(found?.completed_at);
  const paused = state === 'paused';
  const going = inProgressState(state);
  const stopped = Boolean(state) && !SETTLED_OK.has(state) && !going;
  const live = !first && !paused && going && start !== null;
  const elapsed = first ? first.durationMs : start !== null && end !== null && end >= start ? end - start : null;
  // An address project has only what the backlog recorded, so its page names a missing value in words (DH-3071).
  const missing = project.remote ? [start === null && 'start', elapsed === null && 'time', first?.usd === null && 'cost'].filter(Boolean) : [];
  const lead = [state ? null : 'Hornbook has recorded no verdict for this run', missing.includes('start') ? null : `started ${at(start)}`,
    paused || missing.includes('time') ? null : first || stopped ? `took ${elapsed === null ? dash(row?.elapsedWhy ?? 'no start or end time recorded') : esc(duration(elapsed))}`
      : live ? `running for ${ticking(start, duration(ctx.now - start))}` : null,
    first && !missing.includes('cost') ? `cost ${first.usd === null ? dash('no cost was recorded') : esc(money(first.usd))}` : null,
    missing.length ? `${missing.join(', ').replace(/, (?=\w+$)/, ' and ')} not recorded` : null].filter(Boolean).join(', ');
  const task = row?.task ?? first?.task ?? null;
  const waiting = nodes.find((n) => n.state === 'waiting');
  const what = quota ? QUOTA_REASON : items.length ? `a decision on ${items.join('; ')}` : waiting ? `an answer at ${waiting.id}` : null;
  const pause = paused ? `<p class="outcome-paused">Paused since ${at(stamp(quota?.waitingSince) ?? waiting?.startedAt ?? stamp(first?.at))}, waiting for ${what ? esc(what) : dash('the run records nothing it waits for')}</p>` : '';
  const node = endNode(nodes);
  const linked = pictureLinks(sources, (rel) => artifactHref(project, id, rel), why?.full);
  const stop = stopped || (paused && !quota) ? runStop(sources, node ? `${node.state} at ${node.id}: ${node.reason}` : null, why?.messages, linked) : null;
  const facts = [stopped && !(unread && why.sentence === NO_REASON) && ['Why it stopped', `${linked(why.sentence)}${stop.why && saysMore(why.full, why.sentence) ? `<details class="more"><summary>Full message</summary>${stop.why}</details>` : ''}`],
    newer && ['Newer run', newer], !newer && stop?.next && ['What next', stop.next], ...head].filter(Boolean);
  return `<section class="run-outcome-box${stopped ? ' stopped' : ''}" id="outcome" aria-label="Run"${state === 'cancelled' ? ' data-state="cancelled"' : ''}>
<p class="run-summary">${runSummary(project, { workflow: heading, task, title, id, going, summary })}</p>${live ? stepsBar(summary) : ''}
<p class="lead">${word(lead)}.</p>${live ? usualLine(ctx.now - start, usual?.durationMs) : ''}${pause}${facts.length ? `<dl class="outcome-facts">${facts.map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join('')}</dl>` : ''}
${going || unread ? '' : renderTimeBlock(summary?.graph, { wallMs, stopped })}${now}</section>`;
}

// The step a run ended at: the failed one, else the one that was stopped at work.
const endNode = (nodes) => nodes.find((n) => n.state === 'failed') ?? nodes.find((n) => n.state === 'stopped');

// DH-2878: the task's newest run started after run `id`, of the same workflow where one is, as a link with its state; null
// without one.
function newerRun(project, { journal, readRecord, active }, id, task) {
  const launches = [...journal.launches.values()], from = launches.findIndex((l) => l.run === id);
  if (!task || from < 0) return null;
  const later = launches.slice(from + 1).filter((l) => taskOfRun(l) === task);
  const next = later.findLast((l) => currentWorkflow(l.workflow) === currentWorkflow(launches[from].workflow)) ?? later.at(-1);
  if (!next) return null;
  const settled = journal.verdicts.find((v) => v.run === next.run);
  const state = active.find((r) => r.id === next.run)?.status ?? (settled && recordedRow(settled, journal, readRecord).verdict);
  return `<a href="${runHref(project, next.run)}">${esc(NOUN[currentWorkflow(next.workflow)] ?? next.workflow ?? 'Run')} ${esc(next.run.slice(0, 8))}</a>${state ? ` ${sign(state)}` : ''}`;
}

// DH-1763: a `workflow get` answer's nodes as the run record's step states (`nodes`) and times (`nodeTimes`) buildGraph reads.
function archonNodes(detail) {
  const nodes = (Array.isArray(detail.nodes) ? detail.nodes : []).filter((n) => typeof n?.nodeId === 'string');
  return {
    nodes: Object.fromEntries(nodes.map((n) => [n.nodeId, n.state])),
    nodeTimes: Object.fromEntries(nodes.map((n) => [n.nodeId, { startedAt: n.startedAt, durationMs: n.durationMs }])),
    nodeAttempts: Object.fromEntries(nodes.map(n => [n.nodeId, n.execution?.attempt?.id])),
    nodeBindings: Object.fromEntries(nodes.map((n) => [n.nodeId, n.execution?.binding])),
  };
}

async function runView(project, ctx, id, q, query, titles) {
  if (!ID.test(id)) return null;
  const { journal, readRecord, live, active, cache, drawnById, liveById } = await readRuns(project, ctx, () => []);
  const settled = journal.verdicts.filter((v) => v.run === id).map((v) => recordedRow(v, journal, readRecord));
  const found = live.runs.find((x) => x.id === id);
  // DH-1469: a run in progress that only Archon's run list holds has its page too.
  const inProgress = active.find((x) => x.id === id);
  if (!settled.length && !found && !inProgress && !journal.launched.has(id)) return null;
  const first = settled[0];
  const workflow = first?.workflow ?? found?.workflow_name ?? inProgress?.workflow_name ?? journal.launches.get(id)?.workflow ?? null;
  // A refused record keeps only its gates. Live provenance uses the same run and checkout checks.
  const sources = first ? runSources(project, id, verdictRow(journal, id), readRecord) : null;
  const record = sources?.record ?? (first?.record ? { gates: first.record.gates } : null);
  const listed = drawnById.get(id) ?? (found && !live.legacy ? withDefinition(project, await drawRun(live, found, cache), workflow) : null);
  // A launch can leave Archon's active list before Hornbook records its verdict.
  const awaitingVerdict = !first && journal.launched.has(id);
  let state = !listed && (inProgress || awaitingVerdict) && ctx.runState ? await ctx.runState(project, id) : null;
  if (!inProgress && state?.detail && runOwner(state.detail, checkoutOf(project.dir), journal.launched) !== 'own') {
    state = { error: 'the run source does not identify this checkout' };
  }
  const detail = state?.detail;
  const errors = [...(sources?.refused ? [{ source: 'Run record', reason: sources.refused }] : []), ...(state?.error ? [{ source: "Archon's run state", reason: state.error }] : [])];
  const drawn = listed ?? withDefinition(project, { run: detail ? { ...detail, workflow_name: detail.workflow_name ?? workflow } : inProgress?.status === 'paused' ? inProgress : { id, status: sources?.record?.status ?? null, workflow_name: workflow }, events: [],
    definition: null, errors }, workflow);
  const artifacts = !first && (runArtifactsOf(drawn.run, id) ?? runArtifactsOf(found ?? inProgress, id));
  const evidence = currentSources(artifacts ? runSources(project, id, withHome(journal, id, { artifacts }), readRecord) : sources, journal, inProgress ?? drawn.run);
  drawn.definition = launchPlan(project, journal, id, workflow, evidence, new Map(), first && verdictRow(journal, id)?.release) ?? drawn.definition;
  const facts = evidence?.record ?? (sources?.refused ? record : null);
  const summary = summarize(drawn, ctx, detail ? { ...facts, ...archonNodes(detail) } : facts);
  // Between the active row and the first verdict, the launch still names the task.
  const row = [...activeRows(project, ctx, active.filter((x) => x.id === id), drawnById, journal), ...settledRows(settled, liveById)][0]
    ?? (journal.launches.has(id) ? { ...journal.launches.get(id), task: taskOfRun(journal.launches.get(id)) } : undefined);
  if (row && summary && row.step === 'not read' && ACTIVE.has(found?.status)) Object.assign(row, { step: summary.roundStep, tokens: summary.tokens, usd: summary.usd });
  // A run with no verdict that the console does not draw shows its defined steps as pending, and says why.
  const note = first || listed || state ? '' : isIdle(live) ? idleLine(project.key, 'live step states are not shown')
    : `<p class="muted">Archon does not list this run for this checkout, so live step states are not shown.</p>`;
  // The header's wall time is the recorded run's elapsed time, else an active run's time since its start.
  const since = ACTIVE.has(found?.status) ? stamp(found.started_at) : null;
  const runState = runStateWord(first?.verdict, drawn.run?.status ?? found?.status ?? inProgress?.status, summary && !summary.unread ? summary.graph.nodes : []);
  // DH-2897: nothing is known of the steps of an ended run with no readable record that Archon does not list. The panel of a
  // refused record says why; without a record here, one line says so.
  const unread = Boolean(first) && !inProgressState(runState) && (project.remote || (!sources.record && !listed)), elsewhere = unread && (project.remote || !first.record);
  const page = { detail: project.remote ? { reason: 'No artifacts here', html: '' } : runDetail(project, id, { row: verdictRow(journal, id) ?? (artifacts ? withHome(journal, id, { artifacts }) : undefined), readRecord, q, full: query?.get('log') === 'full',
    only: String(query?.get('logstep') ?? '').slice(0, 200), working: !first && inProgressState(runState), elsewhere, now: ctx.now }),
    step: String(query?.get('step') ?? '').slice(0, 200) || null, stepHref: (s) => `#card-${encodeURIComponent(s)}`,
    wallMs: first?.durationMs ?? (since !== null ? ctx.now - since : null) };
  const graph = unread ? '' : graphSection(project, drawn, summary, ctx, id, { chips: roundChips(project, first, summary), note, page });
  const card = !unread && page.step && !summary.graph?.nodes?.some((n) => n.id === page.step) ? renderStepCard(summary.graph, page.step) : '';
  const heading = workflow ?? 'Workflow run';
  const task = row?.task ?? first?.task;
  const usual = workflow ? usualFigures(journal, readRecord, [workflow], ctx).get(workflow) : undefined;
  const quota = quotaWait(runState, objectMeta(drawn.run).wait);
  const items = !quota && Array.isArray(record?.decisionWait?.items) ? record.decisionWait.items.filter((x) => typeof x === 'string' && x.trim()) : [];
  const now = inProgressState(runState) ? nowNext({ id, status: runState,
    logTime: evidence?.dir && !evidence.refused ? archonLogFile(evidence.dir, id).mtimeMs : undefined,
    workflow, drawn, summary, quota, hasDecisionItems: items.length > 0, journal, readRecord, ctx }) : '';
  // DH-2878: why the run stopped, from its own files; a run without a verdict row yet has Archon's state and its folder's.
  const own = first ? sources : evidence;
  const ended = Boolean(runState) && !SETTLED_OK.has(runState) && !inProgressState(runState);
  const verdict = { ...(first ? verdictRow(journal, id) : { cancelledBy: journal.cancels.get(id) }), verdict: runState };
  const why = ended ? runReason({ row: verdict, record: own?.record ?? null, dir: own?.dir ?? null, node: endNode(summary?.graph.nodes ?? []) ?? null, project: project.dir }) : null;
  const newer = ended ? newerRun(project, { journal, readRecord, active }, id, task) : null;
  const head = first && !project.remote && !inProgressState(runState) ? await settledFacts(project, { sources, workflow, git: ctx.changedFiles }) : [];
  // A finishing run is still in motion, so its badge takes the running sign.
  const badge = runState === 'finishing' ? sign('running', 'Finishing') : runState ? sign(runState) : '';
  const header = `<h1>${esc(heading)}${badge ? ` ${badge}` : ''}</h1>${howLink(project.key, 'workflows', 'a-runs-page')}
${elsewhere ? '<p class="run-elsewhere">The details of this run are not on this computer.</p>\n' : ''}${outcomeBlock(project, ctx, { id, first, found, inProgress, run: drawn.run, sources: own, state: runState, summary, row, heading, usual, wallMs: page.wallMs, now, items, quota, why, newer, title: titles.get(task), head, unread })}`;
  return `<p class="crumb"><a href="/p/${encodeURIComponent(project.key)}/workflows">Workflows</a> / ${esc(task ?? heading)}</p>
${now || awaitingVerdict ? `<div data-live="run-${summary.liveKey}"><div data-key="run-header" style="display:contents">${header}</div></div>` : header}
${project.remote ? '' : `<details class="wf-fold"><summary>About this workflow</summary>${aboutLine(drawn.definition?.about, usual)}</details>`}
<details class="run-id"><summary>Run id and stable link</summary><p>Run <code>${esc(id)}</code></p>${lifecycle(drawn)}${stableLink(runHref(project, id))}</details>
${notes(live)}${card}${graph}
${featured(project, journal, taskOfRun(journal.launches.get(id)), id)}
${page.detail.html}`;
}

// DH-2358: a run's row with the Archon home the run journal records for it, the row's own first.
const withHome = (journal, id, row) => ({ ...row, archonHome: row.archonHome || journal.runHomes?.get(id) });

// The run's newest verdict row, with the Claude configuration its launch row names when the verdict row has none, and its
// recorded Archon home.
function verdictRow(journal, id) {
  const row = journal.verdicts.find((v) => v.run === id);
  return row && withHome(journal, id, { ...row, claudeConfig: row.claudeConfig ?? journal.launches.get(id)?.claudeConfig });
}

// One artifact of a run the project's journal records; it reads no console. DH-2878: a run at work has no verdict row yet,
// so hb's own run list names its folder.
async function runArtifact(project, ctx, id, rel, q) {
  if (!ID.test(id)) return null;
  const journal = readJournal(project.dir);
  let row = verdictRow(journal, id);
  if (!row && ctx.ownRuns) {
    const artifacts = runArtifactsOf((await ctx.ownRuns(project)).runs?.find((r) => r.id === id), id);
    if (artifacts) row = withHome(journal, id, { artifacts });
  }
  return artifactView(project, id, rel, { row, readRecord: runRecordReader(project.dir), q, now: ctx.now });
}

// DH-1857: Chromatic Motion. Surfaces are glass over the page's backdrop; the summary tiles, bars and the outcome block
// carry the chroma; a run in progress has a slow light streak (the keyframes are in FLOW_STYLE), which reduced motion leaves out.
// DH-1936: a table row cannot clip, so the running row's streak moves its light across a 300%-wide background inside a
// fixed box instead of moving the box, which widened the runs table; the band keeps its 40% of the row and its path.
// DH-2917: the opened row and a strip hold running signs too, but the streak belongs to the run's own row. The opened graph
// and a strip never widen the list's columns; where the table is wider than the list's box, the graph keeps the visible
// width (the box's borders and the cell's padding are the 30px) and stays in sight.
const WORKFLOW_STYLE = `
.notes{margin:0 0 16px;padding:0;list-style:none}
.unavailable{margin:6px 0;padding:8px 12px;background:var(--warn-bg);color:var(--warn);border-radius:var(--radius);font-size:var(--text-md)}
.muted{color:var(--muted);font-size:var(--text-sm);font-weight:400}
.runs-split{display:flex;flex-wrap:wrap;gap:16px;align-items:flex-start;margin:0 0 20px}
.runs-main{flex:7 1 700px;min-width:0}
:is(.all-runs,.unavailable)+.all-runs{margin-top:24px}
@media (max-width:760px){.all-runs table.run-list td{vertical-align:baseline}}
.runs-scroll{overflow-x:auto;max-width:100%;background:var(--glass);border:1px solid var(--glass-line);border-radius:var(--radius-lg);box-shadow:var(--shadow),var(--glass-hi)}
:is(table.runs,table.workflows){width:100%;border-collapse:separate;border-spacing:0;font-size:var(--text-md)}
:is(table.runs,table.workflows) :is(th,td){padding:10px 14px;text-align:left;border-bottom:1px solid var(--glass-line);vertical-align:top}
:is(table.runs,table.workflows) th{padding-block:12px 9px;font-size:var(--text-xs);font-weight:600;color:var(--muted);white-space:nowrap}
table.runs td{white-space:nowrap}
:is(table.runs,table.workflows) tr:last-child td{border-bottom:0}
:is(table.runs,table.workflows) tbody tr{transition:background .2s}
:is(table.runs,table.workflows) tbody tr:not(.selected,.run-open,.ov-track):hover{background:var(--glass-2)}
table.runs td.num{font-variant-numeric:tabular-nums}
table.runs tr.selected{background:var(--chroma-soft)}
table.runs tr.selected td:first-child{box-shadow:inset 3px 0 0 var(--accent)}
table.runs tbody tr:has(.sign-running){position:relative}
table.runs tbody tr:is(.run-open,[data-key^="track:"]){position:static}
.run-link{font-weight:600}.sub{margin-top:2px;color:var(--muted);font-size:var(--text-xs)}
details.run-id{margin:2px 0 var(--space-2);color:var(--muted);font-size:var(--text-xs)}details.run-id>summary{cursor:pointer}details.run-id code{overflow-wrap:anywhere}
details.fold{margin:8px 0 0}
.when time[title],.dash{cursor:help}.dash{color:var(--muted)}
.run-step .live-dot{margin-right:6px;vertical-align:middle;color:var(--accent)}
.chip{display:inline-block;padding:1px 10px;border-radius:var(--radius-pill);font-size:var(--text-xs);font-weight:600;background:var(--glass-2);color:var(--muted);white-space:nowrap;box-shadow:inset 0 0 0 1px color-mix(in srgb,currentColor 18%,transparent)}
.run-panel{flex:1 1 220px;max-width:380px;min-width:0;overflow-wrap:anywhere;margin:0}
.runs-main tr[data-run]{cursor:pointer}
@media (min-width:761px){
.runs-main table.runs :is(th,td){padding-inline:4px;vertical-align:middle}
.runs-main table.runs{font-size:var(--text-sm)}
.runs-main table.runs td:last-child:not([colspan]){width:1%;padding-right:8px}
.runs-main .ov-over{max-width:10ch;white-space:normal}
.runs-main table.runs td:nth-child(2){white-space:normal}
.runs-main table.runs:has(.run-title) td:is(:nth-child(5),:nth-child(6)){white-space:normal}
.runs-main table.runs:has(.run-title) td:nth-child(5){min-width:7ch}
.runs-main table.runs:has(.run-title) :is(th,td):first-child:not([colspan]){width:36%}
.runs-main .ov-usual{display:grid;grid-template-columns:minmax(4em,max-content)}
}
.runs a.run-results{display:inline-block;white-space:nowrap;padding:3px 7px;border-radius:var(--radius-pill);background:var(--accent-soft);color:var(--text);font-weight:700;text-decoration:underline}
.runs a.run-results:focus-visible{outline:2px solid currentColor;outline-offset:1px}
.run-pick{padding:3px 8px;border:1px solid var(--glass-line);border-radius:var(--radius-pill);font:inherit;font-size:var(--text-xs);background:var(--glass-2);color:var(--text);cursor:pointer}
.run-pick[aria-expanded=true]{background:var(--accent-soft);border-color:var(--accent)}
.run-pick[aria-expanded]::after{content:"";display:inline-block;width:5px;height:5px;margin:0 1px 2px 6px;border:solid currentColor;border-width:0 1.5px 1.5px 0;rotate:45deg}
.run-pick[aria-expanded=true]::after{margin-bottom:-1px;rotate:225deg}
.runs-main{container-type:inline-size}.runs-main:has(tr[data-key^="track:"] details[open]){position:relative;z-index:1}
table.runs tr.selected:has(+.run-open)>td{border-bottom-color:transparent}
table.runs tr.run-open>td{padding:14px 14px 16px;white-space:normal;box-shadow:inset 3px 0 0 var(--accent)}
table.run-list tr.run-open.live-changed{outline:0;animation:none}
:is(.run-open-in,.runs-main tr[data-key^="track:"] ol){contain:inline-size}
.run-open-in{position:sticky;left:14px;width:calc(100cqw - 30px)}
.run-open-in>.graph-section{margin:0;padding:0;border:0;background:none;box-shadow:none;animation:none}
.run-open-in>p{margin:8px 0}
@media (max-width:760px){table.run-list tr.run-open{padding:14px;border-top:0;box-shadow:inset 3px 0 0 var(--accent)}table.run-list tr.run-open>td{display:block;padding:0;font-size:var(--text-md);color:var(--text);box-shadow:none}}
@media (min-width:1200px){.runs-split>[data-live] .run-panel{position:sticky;top:64px;max-height:calc(100vh - 80px);overflow:auto}}
@media (scripting:none){.runs-main table.runs :is(th,td):last-child:not([colspan]){display:none}.runs-main tr[data-run]{cursor:auto}}
@media (max-width:760px){.run-panel{max-width:100%;flex-basis:100%}}
.run-panel h3{margin:16px 0 10px;padding-top:14px;border-top:1px solid var(--glass-line)}
.panel-facts{display:grid;gap:6px;margin:0;font-size:var(--text-md)}.panel-facts div{display:grid;grid-template-columns:110px minmax(0,1fr)}.panel-facts dt{color:var(--muted)}.panel-facts dd{margin:0}
.timings{list-style:none;margin:0;padding:0;display:grid;gap:8px;font-size:var(--text-sm)}
.timings li{display:grid;grid-template-columns:minmax(0,1fr) minmax(6ch,auto);gap:3px 10px;align-items:center}.t-name{grid-column:1/-1;font-family:var(--font-mono);font-size:var(--text-xs)}.t-time{color:var(--muted);font-size:var(--text-xs);font-variant-numeric:tabular-nums;text-align:right}
.run-panel details.more{margin:8px 0 0}.run-panel details.more ul{margin:4px 0 0;padding-left:18px;font-size:var(--text-sm);overflow-wrap:anywhere}
.bar{height:8px;border-radius:var(--radius-pill);background:var(--panel-2);overflow:hidden;align-self:center}.bar .fill{display:block;height:100%;border-radius:var(--radius-pill);background:var(--chroma)}
:is(.timings,.lane-times) .bar{height:6px;background:color-mix(in srgb,var(--text) 9%,transparent)}
.timings .fill{background:var(--sign)}.bar .fill.sign-running{position:relative;overflow:hidden}
.run-title{color:var(--muted);font-size:var(--text-sm);font-weight:400}.run-elsewhere{margin:0 0 12px;color:var(--muted)}
@media (min-width:761px){.run-lead .run-title{display:block;white-space:normal}}
.run-summary{margin:0 0 8px;font-family:var(--font-title);font-size:var(--text-lg);font-weight:600;letter-spacing:-.01em}
.run-outcome-box{position:relative;overflow:hidden;margin:0 0 14px;padding:16px 20px;background:var(--glass);border:1px solid var(--glass-line);border-radius:var(--radius-lg);box-shadow:var(--shadow),var(--glass-hi)}
.run-outcome-box::before{content:"";position:absolute;inset:0 0 auto;height:2px;background:var(--chroma)}
.run-outcome-box:has(.outcome-paused)::before{background:var(--warn)}
.run-outcome-box.stopped{box-shadow:var(--shadow),var(--glass-hi),inset 4px 0 0 var(--bad)}.run-outcome-box.stopped::before{background:linear-gradient(90deg,var(--bad),transparent)}
.run-outcome-box.stopped[data-state=cancelled]{box-shadow:var(--shadow),var(--glass-hi),inset 4px 0 0 var(--muted)}.run-outcome-box.stopped[data-state=cancelled]::before{background:linear-gradient(90deg,var(--muted),transparent)}
.run-outcome-box .lead{margin:0 0 6px}.outcome-paused{margin:0 0 6px;font-weight:600;color:var(--warn)}
.outcome-facts{display:grid;gap:8px;margin:10px 0 0;padding-top:10px;border-top:1px solid var(--glass-line);font-size:var(--text-md)}.outcome-facts div{display:grid;grid-template-columns:120px minmax(0,1fr);gap:0 10px}
.run-steps{display:block;height:6px;margin:0 0 10px;border-radius:var(--radius-pill);background:color-mix(in srgb,var(--text) 9%,transparent);overflow:hidden}.run-steps>span{position:relative;display:block;height:100%;overflow:hidden;border-radius:inherit;background:var(--chroma)}
.run-usual{display:flex;flex-wrap:wrap;align-items:center;gap:2px 8px;margin:0 0 6px;font-size:var(--text-sm);color:var(--muted)}
.run-bar{display:block;flex:0 1 8em;height:4px;border-radius:var(--radius-pill);background:color-mix(in srgb,var(--text) 12%,transparent);overflow:hidden}.run-bar>span{display:block;height:100%;background:var(--chroma)}
.run-usual.over .run-bar>span{background:var(--warn)}.run-over{font-weight:600;color:var(--warn)}
.outcome-facts dt{color:var(--muted);font-weight:600}.outcome-facts dd{margin:0;overflow-wrap:anywhere}.outcome-facts p{margin:0}.outcome-facts details.more{margin:4px 0 0}
@media (max-width:760px){.outcome-facts div{grid-template-columns:minmax(0,1fr)}}
details.wf-fold{margin:0 0 4px;color:var(--muted);font-size:var(--text-sm)}details.wf-fold>summary{cursor:pointer}details.wf-fold .wf-about{margin:6px 0;color:var(--text)}
.run-filters{display:grid;gap:10px;margin:0 0 14px;padding:14px 16px;font-size:var(--text-md);background:var(--glass);border:1px solid var(--glass-line);border-radius:var(--radius-lg);box-shadow:var(--shadow),var(--glass-hi)}
.run-filter{display:flex;flex-wrap:wrap;gap:8px 14px;align-items:center;margin:0}.run-filter label{display:flex;gap:8px;align-items:center;color:var(--muted);font-size:var(--text-sm);font-weight:600}
.run-filter input.control{min-width:0;border-color:var(--glass-line);border-radius:var(--radius-pill);background:var(--glass-2);padding-inline:14px}
.run-filter button.control{border-radius:var(--radius-pill)}
.fchips{display:flex;flex-wrap:wrap;gap:6px;align-items:center}.fchips>.label{min-width:80px;margin:0}
@media (max-width:760px){.fchips{flex-wrap:nowrap;overflow-x:auto;min-width:0;padding-bottom:4px}.fchip[aria-current]{order:-1}.fchips>.label{order:-2;position:sticky;left:0;z-index:1;flex:none;min-width:0;padding:3px 10px 3px 0;background:linear-gradient(var(--glass),var(--glass)),var(--bg);box-shadow:8px 0 8px -4px var(--glass)}}
.fchip{padding:3px 12px;border:1px solid var(--glass-line);border-radius:var(--radius-pill);color:var(--text);background:var(--glass-2);font-size:var(--text-sm);text-decoration:none;white-space:nowrap;transition:border-color .2s,box-shadow .2s,background .2s}
.fchip:hover{border-color:color-mix(in srgb,var(--accent) 50%,transparent);box-shadow:var(--glow)}.fchip[aria-current]{background:var(--chroma-soft),var(--glass);border-color:color-mix(in srgb,var(--accent) 55%,transparent);color:var(--text);font-weight:600}
.today{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,150px),1fr));gap:12px;list-style:none;margin:0 0 16px;padding:0}
.today li{position:relative;overflow:hidden;padding:14px 16px 16px;background:var(--glass);border:1px solid var(--glass-line);border-radius:var(--radius-lg);box-shadow:var(--shadow),var(--glass-hi);font-size:var(--text-sm);color:var(--muted);--tile-a:var(--chroma-1);--tile-b:var(--chroma-2)}
.today li:nth-child(2){--tile-a:var(--chroma-2);--tile-b:var(--chroma-3)}.today li:nth-child(3){--tile-a:var(--chroma-3);--tile-b:var(--chroma-4)}.today li:nth-child(4){--tile-a:var(--chroma-4);--tile-b:var(--chroma-1)}
.today li::before{content:"";position:absolute;left:16px;right:16px;bottom:0;height:2px;border-radius:var(--radius-sm) var(--radius-sm) 0 0;background:linear-gradient(90deg,var(--tile-a),var(--tile-b))}
.today li::after{content:"";position:absolute;top:-48px;right:-40px;width:130px;height:130px;border-radius:50%;background:radial-gradient(closest-side,var(--tile-a),transparent);opacity:calc(var(--aura-opacity) * .45);pointer-events:none}
.today b{display:block;margin:0 0 3px;color:var(--text);font-family:var(--font-title);font-size:var(--text-xl);font-weight:700;line-height:1.15;letter-spacing:-.02em;font-variant-numeric:tabular-nums}.today-none{margin:0 0 12px}
.pager{display:flex;flex-wrap:wrap;gap:14px;align-items:baseline;margin:0 0 10px}.pager a{font-weight:600}
.catalogue{margin:28px 0 0}.catalogue h2{margin:0 0 10px;font-size:var(--text-lg)}
table.workflows td{overflow-wrap:normal}
table.workflows td:first-child,table.workflows td.num{white-space:nowrap}
table.workflows td:nth-child(2){min-width:260px}.wf-link{font-weight:600}
@media (max-width:760px){table.workflows thead{display:none}table.workflows,table.workflows tbody{display:block}table.workflows tbody tr{display:grid;grid-template-columns:auto minmax(0,1fr);gap:4px 14px;padding:12px 14px;border-bottom:1px solid var(--glass-line)}table.workflows tbody tr:last-child{border-bottom:0}table.workflows td{padding:0;border-bottom:0;min-width:0}table.workflows td:is(:first-child,:nth-child(2)){grid-column:1/-1;white-space:normal}table.workflows td[data-label]{color:var(--muted);font-size:var(--text-sm)}table.workflows td[data-label]::before{content:attr(data-label) ": "}}
.wf-about{margin:0 0 10px;font-size:var(--text-md)}.wf-usual{color:var(--muted)}

.run-outcome-box .time-block{margin:12px 0 0;padding-top:12px;border-top:1px solid var(--glass-line)}
@keyframes hb-wf-row-streak{0%{background-position:100% 0}60%,100%{background-position:0 0}}
@media (prefers-reduced-motion: no-preference){
table.runs tbody tr:has(.sign-running)::after{content:"";position:absolute;inset:0;pointer-events:none;opacity:0.2;background:linear-gradient(100deg,transparent 43.33%,var(--ca-2) 48.33%,var(--sheen) 50%,var(--ca-1) 51.67%,transparent 56.67%);background-size:300% 100%;animation:hb-wf-row-streak 4.5s steps(18) infinite}
table.runs tbody tr:is(.run-open,[data-key^="track:"])::after{content:none}
.bar .fill.sign-running::after,.run-steps>span::after{content:"";position:absolute;inset:0;pointer-events:none;background:linear-gradient(100deg,transparent 30%,var(--ca-2) 45%,var(--sheen) 50%,var(--ca-1) 55%,transparent 70%);animation:hb-wf-streak 4.5s steps(18) infinite}
:is(.timings,.lane-times) .fill{transform-origin:0 50%;animation:hb-wf-grow 1s var(--ease) both}
}
`;

// DH-1229's Workflows view (DH-1256): it reads the console and the journal through the page context. A run the listing
// does not hold throws `No such run.`, which the request handler answers with 404.
export const WORKFLOWS_VIEW = {
  id: 'workflows', label: 'Workflows', manual: 'workflows', keepOnSwitch: true, style: RUN_TABLE_STYLE + FAILED_STYLE + TRACK_STYLE + WORKFLOW_STYLE + FLOW_STYLE + DETAIL_STYLE + RUN_LIST_STYLE + LANDING_STYLE,
  icon: '<svg class="icon workflows" viewBox="0 0 16 16" width="15" height="15" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><rect x="1.75" y="2" width="4.5" height="4" rx="1"/><rect x="9.75" y="2" width="4.5" height="4" rx="1"/><rect x="5.75" y="10" width="4.5" height="4" rx="1"/><path d="M4 6v1.5c0 .8.6 1.5 1.5 1.5H8m4-3v1.5c0 .8-.6 1.5-1.5 1.5H8m0 0v1"/></svg>',
  help: '<strong>Workflows</strong> shows runs, step graphs and each run\'s steps, tools, log and artifacts, and every installed workflow with its description, usual time and cost and its steps drawn. With reports of your other systems connected, Workflows under All projects opens Runs on all systems: what runs now in every project and system, then the earlier runs. Click a row outside its links, or Steps at its end, to open the run\'s step graph right under it, with its facts and timings beside the list; do it again to close it. Back returns to what was open before. A run in progress shows a strip of its steps under its row, on a phone the number of steps done; without a strip its steps are not known here yet, or it is not among the newest five. A faint step\'s state is not known here. Task opens the task and Workflow opens the full run. Filter by task with its id in any case or its bare number; a run someone cancelled stands under Cancelled only. Under Last 24 hours, Failed or cancelled lists each run that did not pass, with its reason and what became of the task; Still open leaves only those that nothing has settled yet. The run list and the strip above it update every 15 seconds while you look at the page, along with the panel. An opened row stays open while it is on this page. With no row open the panel shows the newest matching active run, or nothing if there are no active runs. The title and header card of a run in progress update every 15 seconds too. The full run page reloads when the step changes, a step ends or Hornbook records the verdict. The strip shows delivery runs settled today UTC and their pass rate across all filters. Time and cost are medians of available measurements among the newest 100 delivery runs today. Only runs recorded as hornbook-selftest count separately as diagnostics. Follow their count to see all self-test results. To see the run id, hover a run\'s workflow for its run id. Each run is the same row here and on a task\'s page: Task with its title, Workflow, State, Step, When and Elapsed. A workflow shows without its leading hornbook-, as task; hover it for the full name. On a phone each row reads as two lines: the task first, then the other cells, muted and joined by \' · \', a dash-only cell left out. The first 8 rows show and the rest fold behind Show N more in the same table; it opens itself when it holds the opened run and stays open across the update. The range line counts the runs in progress as the first rows of page 1. When reads as \'9 min ago\', the start of a run in progress or the end of a settled one; hover it for the exact time. Durations read as \'9 min 35 s\'. A settled run\'s verdict, time, tokens and cost come from the project\'s run journal and run records; an active run\'s from Archon. A running run has a pulsing dot beside Running and a clock that keeps counting; on its page a bar shows its steps done, the running step pulses, and its time is set against the workflow\'s usual time, amber and saying by how much past it. Finished runs stay still. A value that was never recorded is a dash; hover it for the reason. Open a run for its steps, tools, log and artifacts; for controls open it in Archon. A stopped run says why in one sentence with the full message folded below it and links the newer run of its task, and a settled build says what was decided about it and which files changed. In the log, click a step\'s name to read only its lines. Featured results show selected images, audio and video kept after raw cleanup. Open an image or use the playback controls.',
  route: async ({ project, parts, query, ctx, read }) => {
    const picture = parts.length === 6 && parts[3] === 'landing' && parts[5] === 'picture';
    const landing = picture || (parts.length === 5 && parts[3] === 'landing');
    const artifact = parts.length >= 7 && parts[3] === 'run' && parts[5] === 'artifact';
    const def = parts.length === 5 && parts[3] === 'def';
    if (parts[2] !== 'workflows' || !(parts.length === 3 || (parts.length === 5 && parts[3] === 'run') || artifact || def || landing)) return null;
    if (project.error) return errorView(project, project.error);
    if (landing) {
      // DH-2275: the reads the page needs are warmed first, so the page reads nothing itself.
      const now = ctx?.now ?? Date.now();
      const record = findLanding(project, parts[4], now);
      const shown = record && picture && pictureView(project, record, { q: String(query?.get('q') ?? '').slice(0, 200), now });
      if (!record || (picture && !shown)) throw new Error('No such landing.');
      if (picture) return shown;
      const pump = record.state?.stage === 'checks passed' ? await landingPump(project.dir, now) : null;
      return landingView(project, record, { read: await fromMemory(project, read, landingReads(project, record)), now, pump });
    }
    if (def) {
      const body = definitionView(project, ctx, parts[4]);
      if (body === null) throw new Error('No such workflow.');
      return body;
    }
    const q = String(query?.get('q') ?? '').slice(0, 200);
    const titles = artifact ? null : await taskTitles(project, read);
    const body = parts.length === 3 ? await workflowsView(project, ctx, query, titles, read)
      : artifact ? await runArtifact(project, ctx, parts[4], parts.slice(6), q) : await runView(project, ctx, parts[4], q, query, titles);
    if (body === null) throw new Error('No such run.');
    return body;
  },
};
