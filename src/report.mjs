// `hb report`: the status panel. The ledger command supplies the backlog facts; this file adds the run log, Archon's
// runs, the active release history and the DeepSeek balance, then renders Markdown or returns the JSON object.
// Provider spend stays provider-native: Anthropic's reported USD, DeepSeek's balance, Codex as tokens only.
import { runStep } from './run-step.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { checkText } from '../components/backlog/lib/after-landing-wait.mjs';
import { commonDir } from '../components/backlog/lib/cache.mjs';
import { settleLine } from '../components/backlog/lib/format.mjs';
import { goneAnswer, ownerGone } from './archon.mjs';
import { startRunsListing } from './run-listings.mjs';
import { taskReads } from './task-reads.mjs';
import { onDeepseek } from './models.mjs';
import { run, runAsync, writeJsonAtomic } from './util.mjs';
import { startEnv } from './identity.mjs';
import { cut } from './ui-next.mjs';
import { uiState as uiStateOf, uiStateText } from './ui-state.mjs';
import { currentWorkflow, statePath, WORKFLOW_RENAMES } from './names.mjs';
import { laneWaiting } from './lane.mjs';
import { releasePath } from './project.mjs';
import { isProfileSource } from './provider-profiles.mjs';
import { runRecordReader } from './runs.mjs';
import { pumpQueue, pumpRequests, shownInReport } from './pump-requests.mjs';

// hb report --flow: where the work stands in its flow, ready for a diagram or a table. One row per stage in order, with
// its count, its tasks and the tasks that moved since `since` (a receipt in the window), and what waits on a person.
const FLOW = ['IDEA', 'REFINING', 'READY', 'IMPLEMENTING', 'REVIEW', 'VERIFY', 'ACCEPTANCE', 'DONE', 'CLOSED'];
const FLOW_READS = [['list', '--all', '--json', '--no-fetch'], ['history', '--json', '--no-fetch'], ['brief', '--json', '--no-fetch']];
// The three reads come from one task-script process (DH-1369), each answering or failing as taskScript does.
const flowReads = (project) => {
  const answers = taskReads(project, FLOW_READS);
  return (args) => {
    const res = answers[FLOW_READS.indexOf(args)];
    if (res.status !== 0) throw new Error(`task ${args[0]}: ${res.stderr.trim() || (res.status === null ? 'stopped before it finished' : `exited ${res.status}`)}`);
    return JSON.parse(res.stdout);
  };
};
export function flowOf(project, { since, read = flowReads(project) } = {}) {
  const [list, history, briefRead] = FLOW_READS;
  const rows = read(list).tasks ?? [];
  const moved = new Set((read(history).history ?? []).filter((h) => h.at >= since).map((h) => h.task));
  const brief = read(briefRead);
  const stages = FLOW.map((stage) => {
    const tasks = rows.filter((t) => t.stage === stage).map((t) => t.id);
    return { stage, count: tasks.length, tasks, moved: tasks.filter((id) => moved.has(id)) };
  });
  return { since, stages, waitingOnPerson: brief.decisions ?? [] };
}
export const flowText = (f) => [
  `flow since ${f.since}: stage, count, moved`,
  ...f.stages.map((s) => `  ${s.stage.padEnd(12)} ${String(s.count).padStart(3)}${s.moved.length ? `  moved: ${s.moved.join(', ')}` : ''}`),
  f.waitingOnPerson.length ? `waiting on a person: ${f.waitingOnPerson.map((d) => `${d.task} ${d.kind}`).join(', ')}` : 'waiting on a person: none',
  ...f.waitingOnPerson.filter((d) => d.kind === 'owner-question').map((d) => `  ${d.task} owner-question: ${d.settle ?? settleLine(d.task)}`),
].join('\n');

const IN_FLIGHT = new Set(['running', 'pending', 'queued']);
const builtInWorkflows = new Set(Object.values(WORKFLOW_RENAMES));
const workflowOutcome = (name) => {
  const workflow = currentWorkflow(name);
  return builtInWorkflows.has(workflow) ? workflow.slice('hornbook-'.length) : String(workflow ?? '');
};
const TASK_ID = /^[A-Za-z][A-Za-z0-9]*-\d+$/;
const WINDOW_MS = 24 * 60 * 60 * 1000;

// Archon's run list, or { error }. Never throws: a report marks what it cannot read.
async function defaultRuns(project) {
  try {
    // Both known homes, each read by its engine; a home that cannot be read makes the whole list unavailable. Read by
    // children, so the ledger child runs at the same time (DH-1386).
    const list = await startRunsListing(project, { limit: 1000 }).wait();
    return Array.isArray(list?.runs) ? { runs: list.runs } : { error: "Archon's run list is unreadable" };
  } catch (e) {
    return { error: e.message };
  }
}

// The DeepSeek balance: one read-only GET, 3 seconds. Never prints or records the key.
async function defaultBalance(env = process.env) {
  const key = String(env.DEEPSEEK_API_KEY ?? '').trim();
  if (!key) return { error: 'DEEPSEEK_API_KEY is not set' };
  try {
    const res = await fetch('https://api.deepseek.com/user/balance', { headers: { Authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(3000) });
    if (!res.ok) return { error: `DeepSeek balance answered HTTP ${res.status}` };
    const body = await res.json();
    const first = Array.isArray(body?.balance_infos) ? body.balance_infos[0] : null;
    if (typeof first?.total_balance !== 'string' || !first.total_balance.trim() || !Number.isFinite(Number(first.total_balance)) || (typeof first.currency !== 'string' || !first.currency.trim())) return { error: 'DeepSeek balance is unreadable' };
    return { total: first.total_balance, currency: first.currency };
  } catch (e) {
    return { error: `DeepSeek balance failed: ${e.message}` };
  }
}

export const normPath = (p) => {
  const s = path.resolve(String(p)).replaceAll('\\', '/');
  return process.platform === 'win32' ? s.toLowerCase() : s;
};

export const checkoutOf = (project) => normPath(path.dirname(commonDir(project) ?? path.join(project, '.git')));

// Whose an Archon run is, by the origin of its workflow source: 'own' (the checkout), 'other' (another checkout) or
// 'unproven' (no origin, or a temporary source this project's log does not name). A hornbook-task run with a task card's
// effort reads its workflow from a temporary source (DH-1032), so its origin is that folder; the launch line in this
// project's log is what still makes it this checkout's run; so is a run launched with `--profile` (DH-1642), whose source
// is a hb-profile-source-* folder. A codebase or remote match is never proof.
export function runOwner(x, checkout, launched) {
  const origin = x?.metadata?.workflow_source?.origin;
  if (typeof origin !== 'string' || !origin) return 'unproven';
  if (normPath(origin) === checkout) return 'own';
  if (path.basename(origin).startsWith('hb-workflow-source-') || isProfileSource(origin)) return launched.has(x.id) ? 'own' : 'unproven';
  return 'other';
}

// `<m>m` under an hour, `<h>h <mm>m` from an hour on, 0m under a minute; an unknown start is said as such.
function elapsed(from, now) {
  const start = Date.parse(from);
  if (!Number.isFinite(start) || !Number.isFinite(now)) return 'elapsed unknown';
  const minutes = Math.floor(Math.max(0, now - start) / 60000);
  if (minutes < 1) return '0m';
  if (minutes < 60) return `${minutes}m`;
  return `${Math.floor(minutes / 60)}h ${String(minutes % 60).padStart(2, '0')}m`;
}

const tokenCount = (n) => (n >= 1e6 ? `${(n / 1e6).toFixed(2)}M` : n >= 1000 ? `${Math.round(n / 1000)}k` : String(n));
const whole = (v) => (Number.isFinite(v) && v > 0 ? v : 0);
const time = (at) => (Number.isFinite(Date.parse(at)) ? Date.parse(at) : -Infinity);

// The default model of each step of a release, from release.json's archon.models; none when it cannot be read.
function releasePicks(project, release) {
  if (!/^[\w.+-]+$/.test(String(release ?? ''))) return [];
  let models;
  try { models = JSON.parse(fs.readFileSync(path.join(releasePath(project, String(release)), 'release.json'), 'utf8'))?.archon?.models; } catch { return []; }
  return Object.values(models ?? {}).flatMap((w) => Object.values(w ?? {}));
}

// The provider group of these steps. Anything mixed or unreadable is Unknown.
function providerOf(picks) {
  if (!picks.length || picks.some((p) => !p || typeof p.provider !== 'string' || typeof p.model !== 'string' || !p.model.trim())) return 'Unknown';
  if (picks.every((p) => p && onDeepseek(p))) return 'DeepSeek';
  if (picks.every((p) => p?.provider === 'codex')) return 'Codex';
  if (picks.every((p) => p.provider === 'claude' && !onDeepseek(p))) return 'Anthropic';
  return 'Unknown';
}

const unavailable = (part, result) => ({ id: 'unavailable', outcome: part, result });

const live = (items) => (items ?? []).filter((i) => i.id !== 'unavailable').length;

// AC #2: the counts of Running, Needs you and Next; unavailable items are never counted, but any of them
// (in any block) keeps the line from claiming the project is quiet.
export function statusOf({ needsYou = [], done = [], running = [], next = [], numbers = [] } = {}) {
  // A claim row is ownership, not a run: only the runs Archon has in flight count as running (DH-383).
  // An item waiting on an agent is counted apart; an item without a person flag needs you (DH-1317).
  const agentCount = live(needsYou.filter((i) => i.person === false));
  const [runningCount, needsCount, readyCount] = [live(running.filter((i) => !String(i.outcome ?? '').startsWith('claim '))), live(needsYou) - agentCount, live(next)];
  if (runningCount || needsCount || readyCount || agentCount) return `${runningCount} running · ${needsCount} need${needsCount === 1 ? 's' : ''} you · ${readyCount} ready${agentCount ? ` · ${agentCount} with agents` : ''}`;
  return [needsYou, done, running, next, numbers].flat().some((i) => i.id === 'unavailable') ? '0 running · 0 need you · 0 ready' : 'All quiet — nothing needs you';
}

// Older scripts load the ledger again for a report or cannot batch at all. Keep their usual report.
function sharedReport(script) {
  try { return /^export const SHARED_REPORT = 1;\r?$/m.test(fs.readFileSync(script, 'utf8')); } catch { return false; }
}

export async function report(project, { since, now, runs = defaultRuns, balance = defaultBalance, env = process.env, ui = uiStateOf } = {}) {
  now ??= new Date().toISOString();
  since ??= new Date(Date.parse(now) - WINDOW_MS).toISOString();
  const nowMs = Date.parse(now), sinceMs = Date.parse(since);

  // The ledger command runs read-only; a failure makes only the ledger part unavailable. It and Archon's run list are
  // read at the same time (DH-1386).
  const script = statePath(project, 'bin/task.mjs');
  let data = null, ledgerError = null;
  const ledgerEnv = { ...env, HB_ACTOR: '', HB_SESSION: '', HB_TASK_CACHE: 'read', HB_REPORT_VIEW: '1' };
  const queue = pumpQueue(project), args = ['report', '--json', '--no-fetch', '--now', now, '--since', since];
  const batchRead = queue.reads.length && sharedReport(script);
  const ledgerRead = !batchRead && fs.existsSync(script)
    ? runAsync(process.execPath, [script, ...args], { cwd: project, env: ledgerEnv, ...startEnv(ledgerEnv) }) : null;
  const listing = Promise.resolve(runs(project, env));
  listing.catch(() => {}); // awaited below, after the ledger child: a rejection meanwhile is not unhandled
  const answers = new Map();
  if (!batchRead && !ledgerRead) ledgerError = 'no backlog in this project';
  else {
    let res;
    if (batchRead) {
      const batch = taskReads(project, [args], { env: ledgerEnv, batchOnly: queue.reads });
      [res] = batch;
      queue.reads.forEach((key, i) => { if (batch[i + 1]?.status === 0) answers.set(key, batch[i + 1].stdout); });
    } else res = await ledgerRead;
    if (res.status !== 0) ledgerError = (res.stderr ?? '').trim() || `the task script exited ${res.status}`;
    else {
      try { data = JSON.parse(res.stdout); } catch { ledgerError = "the task script's report is unreadable"; }
    }
  }
  const ledger = ledgerError ? null : (data?.ledger ?? null);
  const fromLedger = (items, pick = ({ id, outcome, result }) => ({ id, outcome, result })) => (ledgerError ? [unavailable('Ledger', ledgerError)] : (items ?? []).map(pick));
  const needsYou = fromLedger(data?.needsYou, ({ id, outcome, result, waitsOn, person, since, check }) => ({ id, outcome, result, waitsOn, person, since, ...(check && { check }) }));
  // DH-2984: delivered tasks whose check after the landing is not due yet. They ask nobody, so no count holds them.
  const waiting = (data?.waiting ?? []).map(({ id, outcome, result, since, line, until }) => ({ id, outcome, result, since, line, until }));
  // Keep local refusals unless the ledger confirms the task has finished.
  // A lane whose check is running waits on no one: it is listed under Running (DH-1546).
  let laneCheck = null;
  try {
    const { lane, refused } = laneWaiting(project);
    if (lane?.stage === 'checking') laneCheck = { id: lane.id, outcome: 'Lane check', result: `checking, ${elapsed(lane.since, nowMs)}; next: ${lane.next}` };
    else if (lane) needsYou.push({ id: lane.id, outcome: 'Lane', result: `${lane.stage}, waiting ${elapsed(lane.since, nowMs)}; next: ${lane.next}` });
    for (const r of refused) {
      if (data?.finished?.includes(r.task)) continue;
      needsYou.push({ id: r.task ?? '-', outcome: 'Landing refused', result: `${r.code ?? 'unknown'} (${r.kind ?? 'unknown'}), waiting ${elapsed(r.since, nowMs)}` });
    }
  } catch (e) { needsYou.push(unavailable('Lane', e.message)); }
  const done = fromLedger(data?.done);
  const next = fromLedger(data?.next);

  // The run log: launch lines name each run hb started, and verdict lines carry the window's numbers below.
  let lines = [], logError = null;
  try {
    lines = fs.readFileSync(statePath(project, 'runs.jsonl'), 'utf8').split('\n').filter((l) => l.trim())
      .map((l) => JSON.parse(l));
    if (lines.some((l) => !l || typeof l !== 'object' || Array.isArray(l))) { lines = []; logError = 'run log is unreadable'; }
  } catch (e) { logError = e.code === 'ENOENT' ? 'no run log in this project' : e instanceof SyntaxError ? 'run log is unreadable' : e.message; }
  const launched = new Set(lines.flatMap((l) => (typeof l?.run === 'string' ? [l.run] : [])));

  // Running: Archon's in-flight runs for this checkout first, newest start first, then the active claims.
  const running = [];
  let listed = await listing;
  if (!listed?.error && (!Array.isArray(listed?.runs) || listed.runs.some((r) => !r || typeof r !== 'object' || Array.isArray(r)))) listed = { error: "Archon's run list is unreadable" };
  if (listed?.error) running.push(unavailable('Runs', listed.error));
  else {
    const checkout = checkoutOf(project);
    const own = (x) => runOwner(x, checkout, launched) === 'own';
    const inFlight = (listed.runs ?? []).filter((x) => IN_FLIGHT.has(x?.status) && own(x))
      .sort((a, b) => time(b.started_at) - time(a.started_at));
    for (const x of inFlight) {
      const first = String(x.user_message ?? '').trim().split(/\s+/)[0];
      const id = TASK_ID.test(first) ? first : String(x.id ?? '').slice(0, 8);
      // Shown as running with its process gone: it waits on a person, who goes on with it or gives it up (DH-1969, DH-2801).
      if (x.status === 'running' && ownerGone(x)) { needsYou.push({ id, outcome: 'Run stopped', result: goneAnswer(x.id, currentWorkflow(x.workflow_name)) }); continue; }
      running.push({
        id,
        outcome: workflowOutcome(x.workflow_name),
        result: `${runStep(x) ?? x.status}, ${elapsed(x.started_at, nowMs)}`,
      });
    }
  }
  const current = (key) => {
    if (ledgerError) return null;
    if (!batchRead && key[0] === 'status' && data?.finished?.includes(key[1])) return { stage: 'DONE' };
    if (!answers.has(key)) return null;
    const row = JSON.parse(answers.get(key));
    return row?.ledger === ledger ? row : null;
  };
  needsYou.push(...pumpRequests(project, shownInReport([...needsYou, ...waiting]), current, queue));
  if (laneCheck) running.push(laneCheck);
  const today = Number.isFinite(nowMs) ? new Date(nowMs).toISOString().slice(0, 10) : '';
  if (ledgerError) running.push(unavailable('Ledger', ledgerError));
  else for (const c of data?.claims ?? []) {
    const at = Date.parse(c.at);
    const stamp = Number.isFinite(at) ? new Date(at).toISOString() : null;
    const sinceClaim = stamp ? stamp.slice(stamp.startsWith(today) ? 11 : 0, 16).replace('T', ' ') : c.at;
    running.push({ id: c.id, outcome: `claim ${c.actor}`, result: `${elapsed(c.at, nowMs)} since ${sinceClaim}` });
  }

  // Numbers: the windowed run log, then provider spend, the newest test count and the release activations.
  const numbers = [];
  const windowLines = lines.filter((l) => Date.parse(l.at) >= sinceMs);
  // One line per finished run, its newest with a verdict: a run also writes start lines, and a result each time it is checked.
  const windowRuns = [...new Map(windowLines.filter((l) => l.run && l.verdict).sort((a, b) => time(a.at) - time(b.at)).map((l) => [l.run, l])).values()];
  const verdict = (v) => windowRuns.filter((l) => l.verdict === v).length;
  numbers.push(logError ? unavailable('Runs', logError)
    : { id: 'Runs', outcome: String(windowRuns.length), result: `${verdict('passed')} passed, ${verdict('blocked')} blocked, ${verdict('paused')} paused, ${verdict('interrupted')} interrupted` });

  const list = listed?.error ? [] : (listed?.runs ?? []);
  const byId = new Map(list.map((x) => [x.id, x]));
  // The models a run really used are in its own record; one that names none (scripts only) has no provider.
  const readRecord = runRecordReader(project);
  const records = windowRuns.map((l) => readRecord(l.artifacts).record);
  const picks = records.map((r, i) => (r ? Object.values(r.steps ?? {}).filter((s) => s?.model) : releasePicks(project, windowRuns[i].release)));
  const groups = picks.map((p, i) => (records[i] && !p.length ? null : providerOf(p)));
  const ofGroup = (g) => groups.filter((x) => x === g).length;
  // The list may be short when its oldest run is still inside the window; then the joined totals may miss runs.
  const oldest = list.reduce((min, x) => Math.min(min, time(x.started_at)), Infinity);
  const short = !list.length || oldest >= sinceMs;
  const suffix = short ? ', partial' : '';

  const key = String(env.DEEPSEEK_API_KEY ?? '').trim();
  const common = commonDir(project);
  const balanceFile = common ? path.join(common, 'hb/report-balance.json') : null;
  const deepseekRuns = ofGroup('DeepSeek');
  const spend = [];
  let active = null, releasesError = null;
  try { active = JSON.parse(fs.readFileSync(statePath(project, 'active.json'), 'utf8')); } catch (e) { releasesError = e.code === 'ENOENT' ? 'no active release record' : e.message; }
  // The balance is asked only where DeepSeek is used; a start line says so for a run that has no record yet.
  const usesDeepseek = windowLines.some((l) => l.deepseek)
    || [...releasePicks(project, active?.release), ...picks.flat()].some((p) => typeof p?.model === 'string' && onDeepseek(p));
  if (key && usesDeepseek) {
    const read = await balance(env);
    if (read?.error) spend.push(unavailable('DeepSeek', read.error));
    else {
      let previous = null;
      if (balanceFile) { try { previous = JSON.parse(fs.readFileSync(balanceFile, 'utf8')); } catch {} }
      if (balanceFile) { try { writeJsonAtomic(balanceFile, { at: now, total: read.total, currency: read.currency }); } catch {} }
      let result;
      if (!previous || !Number.isFinite(Number(previous.total)) || typeof previous.currency !== 'string') result = `first report, ${deepseekRuns} run(s)`;
      else if (previous.currency !== read.currency) result = `currency changed, ${deepseekRuns} run(s)`;
      else {
        const change = Number(previous.total) - Number(read.total);
        const shown = change === 0 ? '0.00' : `${change > 0 ? '+' : ''}${change.toFixed(2)}`;
        result = `${shown} ${read.currency}, ${deepseekRuns} run(s)`;
      }
      spend.push({ id: 'DeepSeek', outcome: `${read.total} ${read.currency}`, result });
    }
  } else if (deepseekRuns) spend.push(unavailable('DeepSeek', 'DEEPSEEK_API_KEY is not set'));

  if (ofGroup('Anthropic')) {
    let sum = 0, partial = false, joined = 0;
    for (let i = 0; i < windowRuns.length; i++) {
      if (groups[i] !== 'Anthropic') continue;
      const x = byId.get(windowRuns[i].run);
      if (!x) { partial = true; continue; }
      joined += 1;
      const cost = x.metadata?.total_cost_usd;
      if (Number.isFinite(cost) && cost >= 0) sum += cost; else partial = true;
    }
    spend.push({ id: 'Anthropic', outcome: `$${sum.toFixed(2)}${partial ? ' partial' : ''}`, result: `${ofGroup('Anthropic')}${suffix}` });
  }
  for (const group of ['Codex', 'Unknown']) {
    if (!ofGroup(group)) continue;
    let input = 0, output = 0;
    for (let i = 0; i < windowRuns.length; i++) {
      if (groups[i] !== group) continue;
      const x = byId.get(windowRuns[i].run);
      input += whole(x?.metadata?.total_tokens_in);
      output += whole(x?.metadata?.total_tokens_out);
    }
    spend.push({ id: group, outcome: `${tokenCount(input)} in / ${tokenCount(output)} out`, result: `${ofGroup(group)}${suffix}` });
  }
  numbers.push(...spend);

  // The newest verify receipt names no count when pass and total are null; its completed checks are shown instead (DH-966).
  const testsOutcome = (t) => (t.pass === null ? `count not recorded (${(t.checks ?? []).map((c) => `${c.name} exit ${c.exitCode}`).join(', ')})` : `${t.pass}/${t.total}`);
  if (!ledgerError && data?.tests) numbers.push({ id: 'Tests', outcome: testsOutcome(data.tests), result: `${data.tests.task}, ${data.tests.release || 'release not recorded'}` });

  if (!releasesError && !active?.release) releasesError = 'no active release record';
  if (!releasesError && active.history != null && (!Array.isArray(active.history) || active.history.some((h) => !h || typeof h !== 'object' || Array.isArray(h)))) releasesError = 'active release history is unreadable';
  if (releasesError) numbers.push(unavailable('Releases', releasesError));
  else {
    const history = (Array.isArray(active.history) ? active.history : [])
      .filter((h) => (h.action === 'activate' || h.action === 'rollback') && Date.parse(h.at) >= sinceMs)
      .sort((a, b) => time(b.at) - time(a.at));
    const ids = [...new Set(history.map((h) => h.release))];
    numbers.push({ id: 'Releases', outcome: String(ids.length), result: [...ids.slice(0, 3), ...(ids.length > 3 ? [`+${ids.length - 3} more`] : [])].join(', ') });
  }

  let status = statusOf({ needsYou, done, running, next, numbers });
  const refining = (data?.refining ?? []).filter((task) => !needsYou.some((item) => item.id === task.id));
  const recent = verdict('blocked');
  // One otherwise quiet project may still need a coordinator. Keep the existing numbers for a busy one.
  const idle = status.startsWith('All quiet') || status === '0 running · 0 need you · 0 ready';
  if (idle && refining.length) {
    const { id, coordinator } = refining[0];
    numbers.splice(-1, 0, { id: 'Refinement', outcome: String(refining.length), result: `${id} with ${coordinator || 'no coordinator assigned'}. Inspect with hb task status ${id}` });
  }
  if (idle) {
    const activity = [refining.length && `${refining.length} in refinement`, recent && `${recent} recent block${recent === 1 ? '' : 's'}`].filter(Boolean);
    if (activity.length) status = ['0 running · 0 need you · 0 ready', ...activity].join(' · ');
  }
  return { ledger, now, since, status, needsYou, ...(waiting.length && { waiting }), done, running, next, numbers, uiState: await ui(project) };
}

// Markdown drops a placeholder such as <coordinator> as an unknown tag, so it stands in code (DH-2986). Text in code stays
// as it is, and a code mark without its pair is escaped, so it takes none of ours.
const cell = (v) => String(v ?? '').replaceAll('|', '\\|').replace(/\r?\n/g, ' ')
  .replace(/(?<!`)(`+)(?!`)[^]*?[^`]\1(?!`)|`+|<[a-z/!?][^<>]*>/gi, (part, code) => (code ? part : part[0] === '`' ? part.replaceAll('`', '\\`') : `\`${part}\``));

// AC #8: the status line, then the blocks in order. One or two items are lines, three or more a table, empty blocks are left out.
// DH-1317: Needs you holds what waits on a person; what waits on an agent goes to With agents, under its oldest wait.
export function render(data) {
  const lines = [`**${data.status}**`];
  const agents = (data.needsYou ?? []).filter((i) => i.person === false);
  const oldest = agents.filter((i) => Number.isFinite(Date.parse(i.since))).sort((a, b) => Date.parse(a.since) - Date.parse(b.since))[0];
  // DH-2984: a check after the landing is what such a task waits for, so it stands in place of a person or an agent,
  // cut as in the panel; the data keeps the whole check (DH-2990).
  const waitsFor = (i) => (i.check || i.until ? cut(checkText(i.check ?? i)) : i.waitsOn && `waits on ${i.waitsOn}`);
  const result = (i) => `${i.result}${waitsFor(i) ? ` (${waitsFor(i)})` : ''}`;
  for (const [title, items] of [['Needs you', (data.needsYou ?? []).filter((i) => i.person !== false)], ['With agents', agents], ['Waiting', data.waiting], ['Done', data.done], ['Running', data.running], ['Next', data.next], ['Numbers', data.numbers]]) {
    if (!items?.length) continue;
    lines.push(`### ${title}`);
    if (title === 'With agents' && oldest) lines.push(`Oldest wait: ${elapsed(oldest.since, Date.parse(data.now))} (${cell(oldest.id)})`);
    if (items.length < 3) for (const i of items) lines.push(`- ${cell(i.id)} — ${cell(i.outcome)}: ${cell(result(i))}`);
    else lines.push('| ID | Outcome | Result |', '|---|---|---|', ...items.map((i) => `| ${cell(i.id)} | ${cell(i.outcome)} | ${cell(result(i))} |`));
  }
  if (data.uiState) lines.push(uiStateText(data.uiState));
  return `${lines.join('\n')}\n`;
}
