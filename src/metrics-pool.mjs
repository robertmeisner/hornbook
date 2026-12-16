// DH-2143: what the agent pool (DH-2142) costs and what fresh starts cost. Per finished run: each place its
// agent-pool.jsonl records, each AI step's start (fresh, resumed or unknown, as the run record's `origin` says, or carried
// when its pool line reads `start: carried`, DH-2266) and the
// cache read and write of each fresh session's first request, from the step's own Claude transcript or Codex session
// log. Only numbers are kept; no message, prompt or tool text leaves this module. Per cohort: the wait by role, the
// first-request figures by workflow and step, carried beside fresh starts by step, and spend per completed task, also
// split into tasks with a carried step and those without.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { usdSum } from './costs.mjs';
import { firstTimeRound } from './runs.mjs';
import { readTranscript } from './evidence.mjs';
import { claudeSources } from './metrics-tools.mjs';
import { codexSessionsDir } from './quota.mjs';
import { bareFileName } from './util.mjs';

const object = (x) => x && typeof x === 'object' && !Array.isArray(x);
const label = (x) => (typeof x === 'string' && x.trim() ? x : null);
const count = (x) => (Number.isFinite(x) && x >= 0 ? x : null);
const DAY_MS = 86400000;
// shortcut: a run's Codex logs are looked for in the day folders of its own span, at most this many; a longer run reads unknown.
const MAX_DAYS = 14;
const NOT_REPORTED = 'not reported', UNKNOWN = 'unknown';

// Each line of the run's agent-pool.jsonl, counted as recorded; a line that does not parse or names no role and wait is
// counted as unreadable. `pooled` is false when the run has no such file.
function readPlaces(artifacts, onPath) {
  const file = artifacts && path.join(artifacts, 'agent-pool.jsonl');
  if (!file) return { pooled: false, places: [], unreadable: 0 };
  onPath?.(file);
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch { return { pooled: false, places: [], unreadable: 0 }; }
  const places = [];
  let unreadable = 0;
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    let row = null;
    try { row = JSON.parse(line); } catch { /* counted below */ }
    if (!object(row) || !label(row.role) || count(row.waitMs) === null) { unreadable++; continue; }
    places.push({ role: row.role, node: label(row.node), provider: label(row.provider), waitMs: row.waitMs, taken: label(row.taken),
      start: label(row.start), from: label(row.from) });
  }
  return { pooled: true, places, unreadable };
}

// The step each place belongs to: the one AI step of its name (round suffix dropped, as the pool writes it), else the one
// whose recorded timing holds the moment the place was taken; a place matching no single step is left out.
function stepPlaces(record, nodes, places) {
  const base = (n) => n.replace(/-r\d+$/, '');
  const timings = Array.isArray(record?.stepTimings) ? record.stepTimings : [];
  const holds = (node, at) => timings.some((t) => {
    const start = Date.parse(t?.startedAt);
    // Recorded starts keep whole seconds, so a second of slack each side.
    return t?.node === node && Number.isFinite(start) && start - 1000 <= at && at <= start + (count(t.durationMs) ?? Infinity) + 1000;
  });
  const out = new Map(nodes.map((n) => [n, []]));
  for (const place of places) {
    const named = nodes.filter((n) => base(n) === place.node);
    const at = Date.parse(place.taken);
    const timed = named.length > 1 && Number.isFinite(at) ? named.filter((n) => holds(n, at)) : named;
    if (timed.length === 1) out.get(timed[0]).push(place);
  }
  return out;
}

// The cache read and write of a Claude session's first request: the first assistant row with usage in its own transcript.
function claudeFirst(folder, id, onPath) {
  const read = readTranscript(folder, id, { validateSession: true, onPath });
  if (read.problem) return { read: UNKNOWN, write: UNKNOWN };
  const row = read.rows.find((r) => r?.type === 'assistant' && object(r.message?.usage));
  if (!row) return { read: UNKNOWN, write: UNKNOWN };
  const { cache_read_input_tokens: r, cache_creation_input_tokens: w } = row.message.usage;
  return { read: count(r) ?? NOT_REPORTED, write: count(w) ?? NOT_REPORTED };
}

// The Codex session log named by the id, looked for only in the day folders the run's span touches (Codex names its
// folders by local date, so a day of slack each side); null when none is found.
function codexLog(root, id, span) {
  if (!root || !bareFileName(id)) return null;
  const [from, to] = span;
  if (!Number.isFinite(from)) return null;
  const last = Math.min(Number.isFinite(to) && to > from ? to : from, from + MAX_DAYS * DAY_MS) + DAY_MS;
  const suffix = `-${id}.jsonl`;
  for (let t = Math.floor(from / DAY_MS) * DAY_MS - DAY_MS; t <= last; t += DAY_MS) {
    const day = new Date(t).toISOString().slice(0, 10).split('-');
    const dir = path.join(root, ...day);
    let names;
    try { names = fs.readdirSync(dir); } catch { continue; }
    const name = names.find((n) => n.startsWith('rollout-') && n.endsWith(suffix));
    if (name) return path.join(dir, name);
  }
  return null;
}

// The usage of the first token_count event that carries usage, read in pieces and stopped there. Only lines naming
// token_count are parsed, so no message line is.
function codexFirstUsage(file) {
  const fd = fs.openSync(file, 'r');
  try {
    const buf = Buffer.alloc(1 << 16), decoder = new StringDecoder('utf8');
    let rest = '';
    for (;;) {
      const n = fs.readSync(fd, buf, 0, buf.length, null);
      const text = rest + (n ? decoder.write(buf.subarray(0, n)) : decoder.end());
      const lines = text.split('\n');
      rest = n ? lines.pop() : '';
      for (const line of lines) {
        if (!line.includes('"token_count"')) continue;
        let row = null;
        try { row = JSON.parse(line); } catch { continue; }
        const info = row?.payload?.type === 'token_count' ? row.payload.info : null;
        const usage = object(info?.last_token_usage) ? info.last_token_usage : object(info?.total_token_usage) ? info.total_token_usage : null;
        if (usage) return usage;
      }
      if (!n) return null;
    }
  } finally { fs.closeSync(fd); }
}

function codexFirst(root, id, span, onPath) {
  const file = codexLog(root, id, span);
  if (!file) return { read: UNKNOWN, write: UNKNOWN };
  onPath?.(file);
  let usage = null;
  try { usage = codexFirstUsage(file); } catch { /* unreadable: unknown */ }
  if (!usage) return { read: UNKNOWN, write: UNKNOWN };
  return { read: count(usage.cached_input_tokens) ?? NOT_REPORTED, write: Object.hasOwn(usage, 'cache_write_input_tokens') ? count(usage.cache_write_input_tokens) ?? NOT_REPORTED : NOT_REPORTED };
}

export const originOf = (step) => (step?.origin === 'fresh' || step?.origin === 'resumed' ? step.origin : 'unknown');
// DH-2266: Archon calls a step the pool carried from another run fresh, so its pool line decides; a `resumed` line leaves Archon's origin.
const startOf = (step, places) => (places.some((p) => p.start === 'carried') ? 'carried' : originOf(step));

// One finished run's pool and first-request reading: `{ pooled, places, unreadable, steps }`, where `steps` maps each AI
// step of the run record to `{ provider, origin, waitMs (null when it took no place), places, sessions }` and `sessions`
// holds the first-request `{ id, read, write }` of each session of a fresh step. `onPath` is told each file read.
export function readRunPool({ artifacts, record, claudeConfig, home = os.homedir(), codexSessions = codexSessionsDir(process.env, home), onPath } = {}) {
  const pool = readPlaces(artifacts, onPath);
  const recorded = object(record?.steps) ? record.steps : {};
  const nodes = Object.keys(recorded).filter((n) => object(recorded[n]) && label(recorded[n].provider));
  const byStep = stepPlaces(record, nodes, pool.places);
  const folder = claudeSources(record, claudeConfig, home).folder;
  const span = [Date.parse(record?.startedAt), Date.parse(record?.completedAt)];
  const steps = {};
  for (const node of nodes) {
    const s = recorded[node], mine = byStep.get(node), origin = startOf(s, mine);
    const ids = origin === 'fresh' && Array.isArray(s.sessionIds) ? s.sessionIds.filter(label) : [];
    const sessions = ids.map((id) => ({ id, ...(s.provider === 'claude' ? claudeFirst(folder, id, onPath)
      : s.provider === 'codex' ? codexFirst(codexSessions, id, span, onPath) : { read: UNKNOWN, write: UNKNOWN }) }));
    steps[node] = { provider: s.provider, origin, waitMs: mine.length ? mine.reduce((a, p) => a + p.waitMs, 0) : null, places: mine.length, sessions };
  }
  return { ...pool, steps };
}

// ---- the measures ----

const SOURCE = 'agent-pool.jsonl and run-record.json steps';
const STARTS = 'agent-pool.jsonl start, run-record.json steps and tokens.nodes';
const FIRST = 'run-record.json steps, the fresh session\'s own Claude transcript or Codex session log';
export const poolCatalogue = {
  'pool.places': { name: 'Pool places', definition: 'Places the agent pool gave out, by role, every agent-pool.jsonl line counted as recorded', unit: 'places', source: SOURCE },
  'pool.wait_ms.median': { name: 'Median pool wait', definition: 'Median milliseconds an agent waited for a pool place, by role', unit: 'ms', source: SOURCE },
  'pool.wait_ms.total': { name: 'Total pool wait', definition: 'Sum of milliseconds agents waited for pool places, by role', unit: 'ms', source: SOURCE },
  'first_request.cache_read': { name: 'First-request cache read', definition: 'Input tokens the first request of each fresh session read from the cache, summed by workflow and step; samples count sessions with a figure, eligible counts every fresh session', unit: 'tokens', source: FIRST },
  'first_request.cache_write': { name: 'First-request cache write', definition: 'Input tokens the first request of each fresh session wrote to the cache, summed by workflow and step; a Codex log without the field is not reported and left out of the sample', unit: 'tokens', source: FIRST },
  'pool.start.count': { name: 'Starts by kind', definition: 'AI steps that started carried from an earlier run\'s conversation (their agent-pool.jsonl line reads start: carried) or fresh, by workflow, step and start; Archon\'s resumed steps are in neither', unit: 'steps', source: STARTS },
  'pool.start.cached_input': { name: 'Cached input by start', definition: 'Input tokens the carried or the fresh steps read from the cache over the whole step, summed by workflow, step and start; samples count steps with a reported figure', unit: 'tokens', source: STARTS },
  'pool.start.uncached_input': { name: 'Uncached input by start', definition: 'Input tokens the carried or the fresh steps did not read from the cache over the whole step, summed by workflow, step and start; samples count steps with a reported figure', unit: 'tokens', source: STARTS },
};

const median = (xs) => { const s = [...xs].sort((a, b) => a - b), m = s.length >> 1; return s.length ? (s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2) : null; };
const sum = (xs) => xs.reduce((a, b) => a + b, 0);
const coverageOf = (n, of) => (n === of ? 'complete' : n ? 'partial' : 'unavailable');

// The pool and first-request rows of a set of runs (one cohort's runs of one window).
export function poolRows(runs) {
  const rows = [];
  const roles = new Map();
  let unreadable = 0;
  for (const run of runs) {
    unreadable += run.pool?.unreadable ?? 0;
    for (const p of run.pool?.places ?? []) roles.set(p.role, [...(roles.get(p.role) ?? []), p.waitMs]);
  }
  for (const role of [...roles.keys()].sort()) {
    const waits = roles.get(role);
    const row = (measureId, value) => ({ measureId, dimensions: { role }, value, sampleSize: waits.length, eligibleCount: unreadable ? null : waits.length, sourceCoverage: unreadable ? 'partial' : 'complete' });
    rows.push(row('pool.places', waits.length), row('pool.wait_ms.median', median(waits)), row('pool.wait_ms.total', sum(waits)));
  }
  const steps = new Map(), starts = new Map();
  for (const run of runs) {
    for (const [node, s] of Object.entries(run.pool?.steps ?? {})) {
      if (s.origin !== 'fresh' && s.origin !== 'carried') continue;
      const key = JSON.stringify([run.workflow, node.replace(/-r\d+$/, '').replace(/-fresh$/, '')]);
      const used = (run.usage?.nodes ?? []).find((n) => n.node === node);
      const kinds = starts.get(key) ?? { carried: [], fresh: [] };
      kinds[s.origin].push({ cacheRead: used?.cacheRead ?? null, nonCached: used?.nonCached ?? null });
      starts.set(key, kinds);
      if (s.origin === 'fresh') steps.set(key, [...(steps.get(key) ?? []), ...s.sessions]);
    }
  }
  for (const key of [...steps.keys()].sort()) {
    const [workflow, node] = JSON.parse(key), sessions = steps.get(key);
    for (const [measureId, field] of [['first_request.cache_read', 'read'], ['first_request.cache_write', 'write']]) {
      const values = sessions.map((s) => s[field]).filter((v) => typeof v === 'number');
      rows.push({ measureId, dimensions: { workflow, node }, value: values.length ? sum(values) : null, sampleSize: values.length, eligibleCount: sessions.length, sourceCoverage: coverageOf(values.length, sessions.length) });
    }
  }
  // DH-2266: carried beside fresh starts of each step, both kinds even when one has none.
  for (const key of [...starts.keys()].sort()) {
    const [workflow, node] = JSON.parse(key);
    for (const start of ['carried', 'fresh']) {
      const list = starts.get(key)[start], dimensions = { workflow, node, start };
      rows.push({ measureId: 'pool.start.count', dimensions, value: list.length, sampleSize: list.length, eligibleCount: list.length, sourceCoverage: 'complete' });
      for (const [measureId, field] of [['pool.start.cached_input', 'cacheRead'], ['pool.start.uncached_input', 'nonCached']]) {
        const values = list.map((s) => s[field]).filter((v) => typeof v === 'number');
        rows.push({ measureId, dimensions, value: values.length ? sum(values) : null, sampleSize: values.length, eligibleCount: list.length, sourceCoverage: coverageOf(values.length, list.length) });
      }
    }
  }
  return rows;
}

// Spend per completed task, per cohort: the reported USD of the cohort's runs started in the window over the cohort's
// tasks completed in it, each task in the cohort of its builds. A cohort with no completed task gets no figure.
export function spendPerTask(sources, [since, until], keys) {
  const runs = sources.runs.filter((r) => since <= r.startedAt && r.startedAt < until);
  const completed = (sources.ledger?.completions ?? []).filter((c) => since <= c.at && c.at < until);
  return Object.fromEntries(keys.map((key) => {
    const mine = runs.filter((r) => r.cohort === key);
    const tasks = new Set(completed.filter((c) => sources.cohorts.taskCohort(c.task) === key).map((c) => c.task)).size;
    const known = mine.map((r) => r.usage?.usd).filter((v) => typeof v === 'number');
    const usd = known.length ? usdSum(known) : null;
    return [key, { value: tasks && usd !== null ? Number((usd / tasks).toFixed(6)) : null, usd, tasks, runs: mine.length, unpricedRuns: mine.length - known.length,
      sourceCoverage: !tasks || usd === null ? 'unavailable' : known.length === mine.length ? 'complete' : 'partial' }];
  }));
}

// The text line of one cohort's spend per completed task.
export function spendLine(s) {
  if (!s) return null;
  if (!s.tasks) return 'Spend per completed task | no figure: no task of this cohort completed in the window';
  if (s.value === null) return `Spend per completed task | no figure: no run of this cohort reported USD | ${s.tasks} completed tasks`;
  return `Spend per completed task | ${s.value} USD | ${s.usd} USD over ${s.tasks} completed tasks, ${s.runs} runs${s.unpricedRuns ? `, ${s.unpricedRuns} without USD` : ''} | ${s.sourceCoverage}`;
}

// DH-2266: per cohort, the cohort's tasks completed in the window with at least one carried step beside those with none
// (a resumed step does not count), each with the USD of its runs in this cohort per completed task, the median review
// rounds and the first-pass share of its builds. A group without reported USD gets no spend figure.
const BUILD = 'hornbook-task';
export function carriedTasks(sources, [since, until], keys) {
  const completed = (sources.ledger?.completions ?? []).filter((c) => since <= c.at && c.at < until);
  const carried = new Set(sources.runs.filter((r) => r.task && Object.values(r.pool?.steps ?? {}).some((s) => s.origin === 'carried')).map((r) => r.task));
  const group = (key, tasks) => {
    const runs = sources.runs.filter((r) => r.cohort === key && tasks.has(r.task));
    const known = runs.map((r) => r.usage?.usd).filter((v) => typeof v === 'number');
    const usd = known.length ? usdSum(known) : null;
    const builds = runs.filter((r) => r.workflow === BUILD && r.checkApplicable !== false);
    const passes = builds.filter((r) => firstTimeRound(r.workflow, r.verdict, r.rounds)).length;
    return { tasks: tasks.size, runs: runs.length, usd, unpricedRuns: runs.length - known.length,
      spendPerTask: tasks.size && usd !== null ? Number((usd / tasks.size).toFixed(6)) : null,
      reviewRounds: median(builds.map((r) => r.rounds).filter((n) => Number.isInteger(n) && n >= 1)),
      firstPass: builds.length ? passes / builds.length : null, builds: builds.length };
  };
  return Object.fromEntries(keys.map((key) => {
    const tasks = [...new Set(completed.filter((c) => sources.cohorts.taskCohort(c.task) === key).map((c) => c.task))];
    return [key, { carried: group(key, new Set(tasks.filter((t) => carried.has(t)))), notCarried: group(key, new Set(tasks.filter((t) => !carried.has(t)))) }];
  }));
}

// The text lines of one cohort's carried and other completed tasks; none when the cohort completed no task.
export function carriedLines(c) {
  if (!c || !(c.carried.tasks + c.notCarried.tasks)) return [];
  const line = (name, g) => `${name} | ${g.tasks} completed tasks | spend per task ${g.spendPerTask === null ? (g.tasks && g.runs ? NOT_REPORTED : 'no figure') : `${g.spendPerTask} USD`}`
    + ` | median review rounds ${g.reviewRounds ?? 'no figure'} | first-pass builds ${g.builds ? `${Math.round(g.firstPass * g.builds)} of ${g.builds}` : 'no figure'}`;
  return [line('Tasks with a carried step', c.carried), line('Tasks without a carried step', c.notCarried)];
}
