// Provider-route holds: a route is a workflow step's provider/model, and a launch waits while one of its workflow's
// routes is known to be limited, instead of starting a run that fails within seconds. Three sources feed a hold: the
// project's Archon run list (a paused run waiting on a quota and its resume time), the failures this project already
// recorded (a blocked run record and its node errors), and a credits-exhausted failure, kept in the project state
// folder until the coordinator clears it with `hb run --clear-route-hold <route> --as <actor>`.
import fs from 'node:fs';
import path from 'node:path';
import { statePath } from './names.mjs';
import { readJson, writeJsonAtomic } from './util.mjs';

// A usage-limit or 429 failure holds its route for the "few minutes" the failures were seen in, unless its text names a
// later reset time.
export const HOLD_MS = 5 * 60 * 1000;
// The wordings this project's run records show for an empty provider balance. They stay held until cleared, because a
// balance does not refill on a timer. A broader match would also catch Codex's "purchase more credits" usage-limit text.
export const CREDITS_WORDINGS = ['Credit balance is too low', 'Insufficient Balance', 'prepayment credits are depleted'];
// A 429 is matched by its status wording, never by a bare number: a token count or a date that happens to contain 429
// holds nothing. A provider may quote the status in a JSON message, where the keyword's quotes are escaped (`\"code\": 429`).
const TOO_MANY = /\b(?:http|status|code|error)["'\\]{0,2}\s*[:=]?\s*429\b|\b429\s+(?:too many requests|resource exhausted|rate[ -]?limit(?:ed)?)\b/i;
// The wordings the recorded provider limits carry: Archon's wrapper names a usage or credit limit, and the providers name
// a weekly limit or an exceeded quota.
const USAGE_LIMIT = /\b(?:usage[ -]?limit|usage or credit limit|weekly limit|quota exceeded|insufficient quota|exceeded your (?:current )?quota|resource[ _]exhausted|resource has been exhausted)\b/i;
// The reset time an error text names: an ISO 8601 date and time, with or without a zone, or a month name with a year and
// an am/pm time. A text without a zone is read as UTC, as providers quote these limits.
const RESET = /\b(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2}(?::\d{2})?(?:\.\d+)?)(Z|[+-]\d{2}:?\d{2})?\b/;
const MONTHS = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11 };
const NAMED_RESET = /\b([a-z]{3})[a-z]*\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})\s+(\d{1,2})(?::(\d{2}))?\s*([ap])\.?m\.?\b/i;

export const routeKey = (provider, model) => (provider && model ? `${provider}/${model}` : null);

// The reset time a text names, or null.
function resetTime(text) {
  const m = text.match(RESET);
  if (m) {
    const at = Date.parse(`${m[1]}T${m[2]}${m[3] ?? 'Z'}`);
    if (Number.isFinite(at)) return new Date(at).toISOString();
  }
  const n = text.match(NAMED_RESET);
  if (!n) return null;
  const month = MONTHS[n[1].toLowerCase()];
  if (month === undefined) return null;
  const hour = (Number(n[4]) % 12) + (n[6].toLowerCase() === 'p' ? 12 : 0);
  const at = Date.UTC(Number(n[3]), month, Number(n[2]), hour, Number(n[5] ?? 0));
  return Number.isFinite(at) ? new Date(at).toISOString() : null;
}

// What one recorded failure says: a credits hold, or a limit with an optional reset time. null for any other error.
export function classifyFailure(text) {
  const t = String(text ?? '');
  if (CREDITS_WORDINGS.some((w) => t.includes(w))) return { kind: 'credits', reset: null };
  if (!TOO_MANY.test(t) && !USAGE_LIMIT.test(t)) return null;
  return { kind: 'limited', reset: resetTime(t) };
}

const holdsFile = (project) => statePath(project, 'route-holds.json');

function readStored(project) {
  let data;
  try { data = readJson(holdsFile(project)); } catch { return {}; }
  return data && typeof data === 'object' && !Array.isArray(data) ? data : {};
}

// The holds kept in the project state folder that have not expired. A credits hold has no `until` and stays until
// `clearHold` removes it.
export function storedHolds(project, now = Date.now()) {
  const out = new Map();
  for (const [route, hold] of Object.entries(readStored(project))) {
    if (!hold || hold.route !== route || typeof route !== 'string') continue;
    if (hold.until !== null && hold.until !== undefined) {
      const until = Date.parse(hold.until);
      if (!Number.isFinite(until) || until <= now) continue;
    }
    out.set(route, { route, credits: hold.until === null || hold.until === undefined, until: hold.until ?? null,
      at: hold.at ?? null, error: typeof hold.error === 'string' ? hold.error : '', run: hold.run ?? null, source: 'stored' });
  }
  return out;
}

// Keeps a credits hold, or a limit whose reset is later than the five-minute window, from the failed nodes of a run the
// check just recorded. A five-minute limit needs no stored entry: the journal row carries it while it lasts. Only the
// route, run id, times and the error line cut to 300 characters are kept.
export function recordHolds(project, { run, at, nodes = [] } = {}) {
  const stored = readStored(project);
  const atMs = Date.parse(at);
  let changed = false;
  for (const node of nodes) {
    if (node?.state !== 'failed' || typeof node?.error !== 'string') continue;
    const error = node.error.replace(/\s+/g, ' ').trim().slice(0, 300);
    if (!error) continue;
    const route = routeKey(node?.execution?.binding?.provider, node?.execution?.binding?.model?.requested);
    if (!route) continue;
    const failure = classifyFailure(error);
    if (!failure) continue;
    const reset = failure.reset ? Date.parse(failure.reset) : NaN;
    const until = failure.kind === 'credits' ? null : Number.isFinite(reset) && reset > (atMs || 0) + HOLD_MS ? failure.reset : null;
    if (failure.kind !== 'credits' && !until) continue;
    const prior = stored[route];
    if (prior && (prior.until === null || prior.until === undefined)) continue;
    if (prior?.until && until && Date.parse(prior.until) >= Date.parse(until)) continue;
    stored[route] = { route, run: run ?? null, at: at ?? null, until, error };
    changed = true;
  }
  if (changed) writeJsonAtomic(holdsFile(project), stored);
  return changed;
}

// Removes one route's stored hold. True when one was held.
export function clearHold(project, route) {
  const stored = readStored(project);
  if (!Object.hasOwn(stored, route)) return false;
  delete stored[route];
  writeJsonAtomic(holdsFile(project), stored);
  return true;
}

// The failures of the blocked runs this project recorded in the last five minutes, from the journal row and the run
// record it links. A later reset time in the error text wins over the window. A credits failure is left to the stored
// hold: its journal row must not keep a route held once the coordinator has cleared that hold.
function journalHolds(project, now) {
  let text;
  try { text = fs.readFileSync(statePath(project, 'runs.jsonl'), 'utf8'); } catch (e) { if (e.code === 'ENOENT') return []; throw e; }
  const latest = new Map();
  for (const line of text.split('\n')) {
    if (!line) continue;
    let row;
    try { row = JSON.parse(line); } catch { continue; }
    if (typeof row?.run === 'string' && row.verdict) latest.set(row.run, row);
  }
  const out = [];
  for (const row of latest.values()) {
    if (row.verdict !== 'blocked') continue;
    const recorded = Date.parse(row.at);
    if (typeof row.artifacts !== 'string' || !Number.isFinite(recorded) || recorded > now + 60000 || now - recorded > HOLD_MS) continue;
    let record;
    try { record = readJson(path.resolve(project, row.artifacts, 'run-record.json')); } catch { continue; }
    for (const [node, error] of Object.entries(record?.nodeErrors ?? {})) {
      if (typeof error !== 'string') continue;
      const binding = record.bindings?.[node] ?? record.steps?.[node];
      const route = routeKey(binding?.provider, binding?.requestedModel ?? binding?.model);
      if (!route) continue;
      const failure = classifyFailure(error);
      if (!failure || failure.kind === 'credits') continue;
      const reset = failure.reset ? Date.parse(failure.reset) : NaN;
      const untilMs = Math.max(recorded + HOLD_MS, Number.isFinite(reset) ? reset : 0);
      if (untilMs <= now) continue;
      out.push({ route, credits: false, until: new Date(untilMs).toISOString(),
        at: row.at ?? null, error: error.replace(/\s+/g, ' ').trim().slice(0, 300), run: row.run, source: 'journal' });
    }
  }
  return out;
}

// The routes of this project's paused runs whose quota wait resumes in the future, named by the waiting node's recorded
// provider binding. Archon keeps stale wait metadata on cancelled runs, so the status is checked here.
function quotaHolds(runs, readDetail, now) {
  const out = [];
  for (const row of runs ?? []) {
    if (row?.status !== 'paused' || row?.metadata?.wait?.kind !== 'quota') continue;
    const until = Date.parse(row.metadata.wait.resumeAt);
    if (!Number.isFinite(until) || until <= now) continue;
    let detail;
    try { detail = readDetail?.(row.id); } catch { continue; }
    const node = (detail?.nodes ?? []).find((n) => n.nodeId === row.metadata.wait.nodeId);
    const route = routeKey(node?.execution?.binding?.provider, node?.execution?.binding?.model?.requested);
    if (!route) continue;
    out.push({ route, credits: false, until: new Date(until).toISOString(), at: row.metadata.wait.waitingSince ?? null,
      error: `quota wait on ${row.metadata.wait.nodeId}`, run: row.id, source: 'quota' });
  }
  return out;
}

// Every route held now, from the stored holds, fresh recorded failures and paused quota waits. The later clear time wins
// for one route; an uncleared credits hold wins over both.
export function routeHolds(project, { now = Date.now(), runs = [], readDetail } = {}) {
  const byRoute = new Map();
  const add = (hold) => {
    const prior = byRoute.get(hold.route);
    if (!prior) return byRoute.set(hold.route, hold);
    if (prior.credits && !prior.until) return;
    if (hold.credits && !hold.until) return byRoute.set(hold.route, hold);
    const before = prior.until ? Date.parse(prior.until) : Infinity;
    const after = hold.until ? Date.parse(hold.until) : Infinity;
    if (after > before) byRoute.set(hold.route, hold);
  };
  for (const hold of storedHolds(project, now).values()) add(hold);
  for (const hold of journalHolds(project, now)) add(hold);
  for (const hold of quotaHolds(runs, readDetail, now)) add(hold);
  return [...byRoute.values()];
}

// The held routes one workflow uses: only a route a step of it runs on holds its launch.
export function holdsForWorkflow(project, workflow, { steps = [], ...options } = {}) {
  const routes = new Set(steps.map((step) => routeKey(step.provider, step.model)).filter(Boolean));
  return routes.size ? routeHolds(project, options).filter((hold) => routes.has(hold.route)) : [];
}

const failureText = (hold) => (hold.credits ? 'the provider credits are exhausted' : 'a provider usage limit');
const withError = (hold) => (hold.error ? ` (${hold.error})` : '');

// Why a held route waits, and how it clears: the stored credits hold names the clear command, any other hold its time.
export function holdLine(hold, actor) {
  return hold.credits && !hold.until
    ? `holding ${hold.route}: ${failureText(hold)}${withError(hold)}; clear it with hb run --clear-route-hold ${hold.route} --as ${actor || '<you>'}`
    : `holding ${hold.route}: ${failureText(hold)}${withError(hold)} until ${hold.until}`;
}

// The one refusal a launch gets for a held route: the route, the recorded failure and when it clears.
export function holdRefusal(hold, actor) {
  return hold.credits && !hold.until
    ? `nothing launched: ${hold.route} is held after ${failureText(hold)}${withError(hold)}; clear it with hb run --clear-route-hold ${hold.route} --as ${actor || '<you>'}; this launch uses that route`
    : `nothing launched: ${hold.route} is held after ${failureText(hold)}${withError(hold)} until ${hold.until}; this launch uses that route`;
}
