// The retrospective: after a verified run or a refused one, hb looks for problems it already knows how to spot,
// keeps a local record of them and files a problem seen twice as an improvement idea. It runs in the hb process,
// never changes a run's verdict and never throws to its caller.
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { taskIdOf } from './suggestions.mjs';
import { oneLine } from '../components/backlog/lib/jev.mjs';
import { creditsOf } from '../components/backlog/lib/provider-credits.mjs';
import { readActive, readRelease, releaseJev } from './project.mjs';
import { exists, readJson, writeFile, writeJson } from './util.mjs';
import { statePath, currentWorkflow } from './names.mjs';

export const DEFAULT_IMPROVEMENT = { retrospective: 'blocked-only', file_to: 'split', suggestions: 'keep' };
export const MODES = ['off', 'blocked-only', 'always'];
export const TARGETS = ['project', 'upstream', 'both', 'split'];
export const ALLOWED = { retrospective: MODES, file_to: TARGETS, suggestions: ['file', 'keep'] };

// The hornbook-task review cycle runs this many rounds: hb_rounds max in components/workflows/hornbook-task/hornbook-task.yaml.
// A test reads that file and fails when the two differ.
export const REVIEW_ROUNDS = 3;
const FINISHED = ['completed', 'failed', 'cancelled'];
const HISTORY = 20;
const MIN_HISTORY = 3;
const FACTOR = 3;
const SLOW_MS = 15 * 60_000;
const HEAVY_TOKENS = 1_000_000;

const FRICTION = (p) => statePath(p, 'friction.jsonl');
const STEPS = (p) => statePath(p, 'steps.jsonl');

export function improvementConfig(release) {
  const own = release?.improvement ?? {};
  // A missing or unknown value takes its default, so step suggestions are kept unless the release names "file".
  return Object.fromEntries(Object.entries(DEFAULT_IMPROVEMENT).map(([k, d]) => [k, ALLOWED[k].includes(own[k]) ? own[k] : d]));
}

export const normalizeCause = (s) => String(s ?? '').toLowerCase().replace(/[0-9]/g, 'n').replace(/[^a-z]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 120).replace(/-+$/, '');
export const safeCause = (c) => c.replaceAll(':', '-');

const lines = (file) => (exists(file) ? fs.readFileSync(file, 'utf8').split('\n').flatMap((l) => { try { return l.trim() ? [JSON.parse(l)] : []; } catch { return []; } }) : []);
const append = (file, rows) => {
  if (!rows.length) return;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.appendFileSync(file, rows.map((r) => `${JSON.stringify(r)}\n`).join(''));
};
const median = (xs) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

// --- detectors ---

// The reproduction a draft gives for each finding: the steps that make it appear again and what the record then shows.
const REPRO = {
  'final-gate-failed': 'Run hornbook-task on a task whose final-gate command fails, for example a task whose tests fail at the final gate. The run record then has nodes["final-gate"] set to "failed", and hb reports the verdict "blocked".',
  'provider-error': 'Start a hornbook-task run whose review-r1 node stops on a provider problem: a usage or credit limit, an HTTP 429 rate limit, a content filter or a cost cap. The run record then lists that node in nodeErrors with the provider wording, and retrospective.json lists provider-error:<class> instead of final-gate-failed.',
  'review-cycle-limit': 'Run hornbook-task on a task whose review-r1, review-r2 and review-r3 nodes all complete with findings. The run record then has review-cycle set to "failed".',
  'slow-step': 'Add three earlier rows for the same workflow and exact step in the evidence to steps.jsonl in the state folder of the project, each with a 10-minute duration, 200000 input tokens and an earlier start time. Then check a run of that workflow in which that node takes 40 minutes. retrospective.json then lists the cause.',
};
const REFUSAL_REPRO = {
  'stale-task-branch': 'Claim a task whose hb/task/<id> branch on origin holds an older harness release than the active one, then start a run of that task with --task. hb refuses the run before any paid work.',
  'message-too-long': 'Start a run whose message is longer than its installed workflow accepts: over 24000 characters on the command-line route, or over 200000 through a message file. hb refuses the run before any paid work.',
  'stop-unanswered': 'Let a managed hornbook-task run stop on a coordinator: item, then start the same task again without answering it in the task notes or in the rerun message. hb refuses the rerun before any paid work.',
};

// A provider problem a failed node's error names, if any: a provider limit, a rate limit, a content filter or a cost
// cap. The first class in this order that matches wins; these are the same errors the runs report counts as provider
// causes. A failed node with no error text names none, so the receipt-based final-gate-failed finding stays.
const PROVIDER_ERRORS = [
  ['provider-limit', /usage or credit limit/i],
  ['rate-limit', /429 Too Many Requests/i],
  ['content-filter', /400 Content Exists Risk/i],
  ['cost-cap', /exceeded cost cap/i],
];
function providerError(record) {
  // An account with no credits comes first; only its recognised wording is kept, as the route hold keeps it (DH-2421).
  const credits = creditsOf(record.nodeErrors);
  if (credits) return { cls: 'credits', error: `${credits.step}: ${credits.wording}` };
  const errors = Object.values(record.nodeErrors ?? {}).filter((e) => typeof e === 'string');
  for (const [cls, pattern] of PROVIDER_ERRORS) {
    const error = errors.find((e) => pattern.test(e));
    if (error) return { cls, error };
  }
  return null;
}

function workflowPluginsRepro(name) {
  const plugin = name ? `${oneLine(name)}@skills-dir` : 'a configured workflow plugin';
  return `With a release configured to load plugins in a Claude AI step, disable or omit ${plugin} in the run Claude folder, or leave its folder off origin/<base>. hb run and --preflight refuse before Archon starts, naming the plugin, folder and fixes.`;
}

const ID = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const PI_MODEL = /^[A-Za-z0-9][A-Za-z0-9._-]*(?:[/:][A-Za-z0-9][A-Za-z0-9._-]*)*$/;

// Reject the whole value if it would need scrubbing or shortening. A prefix could name another model or run.
function identifier(value, pattern = ID) {
  return typeof value === 'string' && value.length <= 128 && pattern.test(value) && oneLine(value) === value ? value : null;
}

function cacheReads(nodes, node, input) {
  if (!Array.isArray(nodes) || !Number.isSafeInteger(input) || input < 0) return null;
  const matches = nodes.filter((n) => n?.node === node && n.state === 'completed' && n.input === input);
  if (matches.length !== 1 || matches[0].use !== 'reported') return null;
  const { cacheRead, nonCached } = matches[0];
  if (!Number.isSafeInteger(cacheRead) || cacheRead < 0 || cacheRead > input) return null;
  return nonCached == null || nonCached === input - cacheRead ? cacheRead : null;
}

// Match the writer's attempt identity, including failed attempts retained from earlier snapshots.
function recordedAttempts(timings, node) {
  const seen = new Set();
  for (const t of Array.isArray(timings) ? timings : []) {
    if (t?.node !== node || !Number.isFinite(t.durationMs) || t.durationMs < 0) continue;
    if (typeof t.attempt === 'string' && t.attempt.trim()) seen.add(t.attempt);
    else if (typeof t.startedAt === 'string' && Number.isFinite(Date.parse(t.startedAt))) seen.add(t.startedAt);
  }
  return seen.size || 'unknown';
}

function slowStepDetail(record, node, comparison) {
  const input = record.stepUsage?.[node]?.inputTokens;
  const cached = cacheReads(record.tokens?.nodes, node, input);
  const attempts = recordedAttempts(record.stepTimings, node);
  const binding = record.bindings?.[node];
  const model = binding?.provider === 'pi' ? PI_MODEL : ID;
  const requested = identifier(binding?.requestedModel, model) ?? 'unknown';
  const resolved = identifier(binding?.resolvedModel, model) ?? 'unknown';
  const effort = identifier(binding?.effort) ?? 'unknown';
  const run = identifier(record.run);
  return `Step ${oneLine(node) || 'unknown'} — ${comparison}. Cached ${cached ?? 'unknown'}, uncached ${cached === null ? 'unknown' : input - cached}. `
    + `Recorded attempts ${attempts}. Requested ${requested}, resolved ${resolved}, effort ${effort}. `
    + (run ? `Inspect with \`archon workflow get ${run} --verbose --json\`` : 'Inspection command unknown.');
}

// The plain name of a step where a person has a clear one, by workflow and step without its round. Each name is used once:
// an open idea is found by its cause or its title, so two causes must never share a title.
export const STEP_NAMES = {
  'hornbook-task/implement': 'Building a task',
  'hornbook-task/review': 'Reviewing a task',
  'hornbook-task/fix': 'Repairing a task after a review',
  'hornbook-groom/draft': 'Drafting a task',
  'hornbook-groom/grill-structure': 'Questioning the structure of a task',
  'hornbook-groom/grill-risk': 'Questioning the risks of a task',
};

// A whole number from 10 on, one decimal below.
const figure = (n) => (n >= 10 ? Math.round(n) : Math.round(n * 10) / 10).toLocaleString('en-US');
const minutes = (ms) => { const n = figure(ms / 60_000); return n === '0' ? 'under 0.1' : n; };
const tokenFigure = (n) => (n >= 1e6 ? `${figure(n / 1e6)} million` : figure(n));

// time and tokens are { now, usual } for a measure that passed its limit, else null. The larger factor is named.
function slowStepTitle(workflow, step, time, tokens) {
  const [, base, round] = /^(.*?)(?:-r(\d+))?$/.exec(step);
  const plain = STEP_NAMES[`${workflow}/${base}`];
  const name = plain ? `${plain}${round ? ` in round ${round}` : ''}` : `Step ${step} of ${workflow}`;
  // A usual figure of 0 counts as 1, so the factor stays a number.
  const factor = (m) => (m ? m.now / Math.max(m.usual, 1) : 0);
  return factor(time) >= factor(tokens)
    ? `${name} took ${figure(factor(time))} times as long as usual (${minutes(time.now)} min, usually ${minutes(time.usual)})`
    : `${name} read ${figure(factor(tokens))} times as many tokens as usual (${tokenFigure(tokens.now)}, usually ${tokenFigure(tokens.usual)})`;
}

// [{ detector, cause, title, summary, detail, repro }] for one finished run. Every free-text value passes oneLine first,
// so no finding, event, file or model request carries a secret, an absolute path or an e-mail address.
// history(workflow, node) returns the earlier steps of that workflow and node, never the run itself.
export function detect(record, { artifacts = record.artifacts, history = () => [] } = {}) {
  const found = [];
  const nodes = record.nodes ?? {};
  const add = (detector, cause, title, summary, detail, repro = REPRO[detector]) => found.push({ detector, cause, title, summary, detail, repro });
  // A provider stop is its own cause, not a generic final-gate failure: the failed step's error says the provider refused
  // or could not take the work. The final-gate finding is skipped when it fires.
  const provider = providerError(record);
  if (provider) {
    add('provider-error', `provider-error:${provider.cls}`, `A run stopped on a provider problem: ${provider.cls}`,
      'A failed step reports that the provider refused or could not take the work, so the run did not finish.',
      oneLine(provider.error));
  }
  if (nodes['final-gate'] === 'failed' && !provider) {
    add('final-gate-failed', 'final-gate-failed', 'The final gate of a run failed', 'A run ended with its final gate failed, so its result was not delivered.',
      oneLine(record.outputs?.['final-gate']) || 'final-gate failed');
  }
  // The limit is reached only when every configured round completed and the cycle then failed.
  const roundsDone = Array.from({ length: REVIEW_ROUNDS }, (_, i) => nodes[`review-r${i + 1}`] === 'completed').every(Boolean);
  if (currentWorkflow(record.workflow) === 'hornbook-task' && nodes['review-cycle'] === 'failed' && roundsDone) {
    add('review-cycle-limit', 'review-cycle-limit', 'A review cycle hit its round limit', 'A task run used every review round and the review still had findings.',
      `${REVIEW_ROUNDS} review rounds completed without approval`);
  }
  if (artifacts) {
    let route = null;
    try { route = readJson(path.join(artifacts, 'jev/route.json'), null); } catch { /* unreadable: no finding */ }
    if (route?.route === 'agent') {
      const raw = oneLine(route.cause ?? 'unknown') || 'unknown';
      const why = normalizeCause(raw) || 'unknown';
      const repro = `Set "jev": true in the manifest and rebuild. Run an adjudication whose Jev call fails with the message "${raw}", for example with HB_JEV_LAUNCHER set to a launcher that exits 1 with that message. jev/route.json then records route "agent" and the same cause.`;
      add('jev-fallback', `jev-fallback:${why}`, `Jev fell back to the agent: ${why}`, 'A Jev decision could not be made, so the agent decided instead.', raw, repro);
    }
  }
  for (const [node, s] of Object.entries(record.stepUsage ?? {})) {
    // Each median needs MIN_HISTORY finite measurements of its own kind; a row missing one measure does not count for the other.
    const past = history(record.workflow, node);
    const durations = past.map((e) => e.durationMs).filter(Number.isFinite);
    const tokens = past.map((e) => e.inputTokens).filter(Number.isFinite);
    const md = durations.length >= MIN_HISTORY ? median(durations) : null;
    const mt = tokens.length >= MIN_HISTORY ? median(tokens) : null;
    const slow = Number.isFinite(s.durationMs) && md !== null && s.durationMs >= Math.max(SLOW_MS, FACTOR * md);
    const heavy = Number.isFinite(s.inputTokens) && mt !== null && s.inputTokens >= Math.max(HEAVY_TOKENS, FACTOR * mt);
    if (!slow && !heavy) continue;
    const parts = [slow && `${Math.round(s.durationMs / 60000)} min against a median of ${Math.round(md / 60000)} min`,
      heavy && `${s.inputTokens} input tokens against a median of ${mt}`].filter(Boolean);
    const workflow = oneLine(record.workflow);
    const step = oneLine(node);
    add('slow-step', `slow-step:${normalizeCause(workflow)}:${normalizeCause(step)}`,
      slowStepTitle(workflow, step, slow && { now: s.durationMs, usual: md }, heavy && { now: s.inputTokens, usual: mt }),
      'One workflow step took far longer or read far more than it usually does.', slowStepDetail(record, node, parts.join('; ')));
  }
  return found;
}

// --- local stores ---

// Test seam, unset in every real run: HB_RETRO_HOLD=steps stops this process after it has read the step rows and before it
// appends its own, and says so on stderr. It then waits for a newline on stdin, so a test can start a second check that must
// wait for the record lock. The process goes on when stdin ends.
function holdAt(point) {
  if (process.env.HB_RETRO_HOLD !== point) return;
  fs.writeSync(2, `hold: ${point}\n`);
  const one = Buffer.alloc(1);
  for (;;) {
    let n = 0;
    try { n = fs.readSync(0, one, 0, 1, null); } catch { return; }
    if (n === 0 || one[0] === 10) return;
  }
}

// The one writer of step rows. A run and node already there are skipped. It refuses a run whose record lock this process
// does not hold, so a row can only be written by a check inside that lock.
export function appendSteps(project, record) {
  if (!recordLocks.has(record.run)) throw new Error('steps are written only under the record lock');
  const have = new Set(lines(STEPS(project)).map((e) => `${e.run}\0${e.node}`));
  holdAt('steps');
  append(STEPS(project), Object.entries(record.stepUsage ?? {}).filter(([node]) => !have.has(`${record.run}\0${node}`)).map(([node, s]) => ({
    run: record.run, workflow: record.workflow, node, durationMs: s.durationMs ?? null, inputTokens: s.inputTokens ?? null, at: s.at ?? record.startedAt ?? null,
  })));
}

// The runs whose record lock this process holds. appendSteps refuses a run that is not in it, so a write outside the lock fails
// in any test instead of racing another check.
const recordLocks = new Set();
export async function underRecordLock(runId, fn) {
  recordLocks.add(runId);
  try { return await fn(); } finally { recordLocks.delete(runId); }
}
export function underRecordLockSync(runId, fn) {
  recordLocks.add(runId);
  try { return fn(); } finally { recordLocks.delete(runId); }
}

// hb calls this under the run's record lock, inside the verdict and receipts, so two checks of one run cannot both see a step
// absent and add it. afterRun writes no rows: it runs after the lock is released. Without a readable starting release the
// setting is unknown, so nothing is written.
export function recordSteps(project, record) {
  const setting = record.settings?.improvement?.retrospective;
  if (!setting || setting === 'off' || !FINISHED.includes(record.status)) return;
  appendSteps(project, record);
}

// The result of a retrospective that could not run to its end: the run stands, and the line says why.
export const failedRetrospective = (err) => ({ line: `retrospective: failed: ${oneLine(err.message)}`, error: oneLine(err.message), ...none() });

// The last 20 steps of workflow and node that started before excludeRun's own step, by time, never excludeRun itself.
// Without that step's start time nothing can be called earlier, so there is no history.
export function history(project, workflow, node, excludeRun) {
  const name = currentWorkflow(workflow);
  const all = lines(STEPS(project)).filter((e) => currentWorkflow(e.workflow) === name && e.node === node);
  const cutoff = all.find((e) => e.run === excludeRun)?.at;
  if (typeof cutoff !== 'string') return [];
  return all.filter((e) => e.run !== excludeRun && typeof e.at === 'string' && e.at < cutoff)
    .sort((a, b) => a.at.localeCompare(b.at)).slice(-HISTORY);
}

export const readFriction = (project) => lines(FRICTION(project));

// Events { kind: run|refusal|judged|filed, cause, evidence, at, detail }; one with the same kind, cause and evidence is skipped.
export function appendFriction(project, events) {
  const have = new Set(readFriction(project).map((e) => `${e.kind}\0${e.cause}\0${e.evidence}`));
  const fresh = [];
  for (const e of events) {
    const key = `${e.kind}\0${e.cause}\0${e.evidence}`;
    if (have.has(key)) continue;
    have.add(key);
    fresh.push(e);
  }
  append(FRICTION(project), fresh);
}

// cause -> { evidence: [{ evidence, at, detail }], judged, filed }; only run and refusal events count as evidence.
export function groups(events) {
  const out = new Map();
  for (const e of events) {
    if (!out.has(e.cause)) out.set(e.cause, { evidence: [], judged: null, filed: null });
    const g = out.get(e.cause);
    if (e.kind === 'run' || e.kind === 'refusal') {
      if (g.evidence.some((x) => x.evidence === e.evidence)) continue;
      // Older slow-step events hold just the numeric comparison. The normalized cause cannot recover the round.
      const legacy = e.kind === 'run' && /^slow-step:/.test(e.cause) && /^\d/.test(e.detail);
      const detail = legacy ? slowStepDetail({ run: e.evidence }, null, oneLine(e.detail)) : e.detail;
      g.evidence.push({ evidence: e.evidence, at: e.at, detail });
    } else if (e.kind === 'judged') g.judged ??= e;
    else if (e.kind === 'filed') g.filed ??= e;
  }
  return out;
}

// --- filing ---

const readText = (file) => { try { return fs.readFileSync(file, 'utf8'); } catch { return null; } };
const holderOf = (text) => { try { const h = JSON.parse(text ?? ''); return Number.isInteger(h?.pid) ? h : null; } catch { return null; } };
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };

// Keep all seven fractional digits from .NET. Date only validates the calendar portion.
export function windowsCreation(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{7}Z$/.test(value) || value <= '1601-01-01T00:00:00.0000000Z') return false;
  const ms = value.slice(0, 23) + 'Z';
  return Number.isFinite(Date.parse(ms)) && new Date(ms).toISOString() === ms;
}

const runWindowsProbe = (shell, args, options) => spawnSync(shell, args, { ...options, windowsHide: true });
const selfCreation = new WeakMap();
export function windowsStart(pid, { systemRoot = process.env.SystemRoot, probe = runWindowsProbe, timeout = 30000 } = {}) {
  if (!Number.isInteger(pid) || pid <= 0 || pid > 0x7fffffff || !/^[A-Za-z]:[\\/]/.test(systemRoot)) return null;
  if (pid === process.pid && selfCreation.has(probe)) return selfCreation.get(probe);
  if (!(timeout >= 1)) return null;
  const cwd = path.win32.join(systemRoot, 'System32');
  const shell = path.win32.join(cwd, 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const script = `$ErrorActionPreference='Stop'; $p=[System.Diagnostics.Process]::GetProcessById(${pid}); [Console]::WriteLine(('{0} {1}' -f $p.Id,$p.StartTime.ToUniversalTime().ToString('o')))`;
  const r = probe(shell, ['-NoProfile', '-NonInteractive', '-Command', script], {
    cwd, encoding: 'utf8', windowsHide: true, timeout: Math.min(30000, Math.floor(timeout)),
  });
  if (r.error || r.signal || r.status !== 0 || r.stderr || typeof r.stdout !== 'string') return null;
  const [, id, identity] = /^(\d+) (\S+)\r?\n?$/.exec(r.stdout) ?? [];
  if (id !== String(pid) || !windowsCreation(identity)) return null;
  if (pid === process.pid) selfCreation.set(probe, identity);
  return identity;
}

// A process identity, or null when it cannot be read. Linux uses boot ID and kernel start ticks; other platforms retain
// the previous start-time representation. A changed identity lets a reused PID be distinguished from its former holder.
export function processStart(pid) {
  if (process.platform === 'linux') {
    const boot = readText('/proc/sys/kernel/random/boot_id')?.trim();
    const stat = readText(`/proc/${pid}/stat`);
    const end = stat?.lastIndexOf(')') ?? -1;
    const ticks = end < 0 ? null : stat.slice(end + 1).trim().split(/\s+/)[19];
    return /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(boot ?? '') && /^\d+$/.test(ticks ?? '')
      ? `linux:${boot.toLowerCase()}:${ticks}` : null;
  }
  if (process.platform === 'win32') return windowsStart(pid);
  const r = spawnSync('ps', ['-o', 'lstart=', '-p', String(pid)], { encoding: 'utf8', timeout: 30_000, windowsHide: true });
  return (r.status === 0 && r.stdout.trim()) || null;
}
let own; // this process's identity, read once: the claims it writes carry it
const selfStart = () => (own === undefined ? (own = processStart(process.pid)) : own);

// A claim is live while its holder is alive and still the process that wrote it. A claim whose holder is this process was
// left by a call that did not finish (hb is synchronous): it is not live. A claim without a start time, or a platform that
// cannot read one, counts by pid alone; that never displaces a holder that may still be running.
const liveHolder = (text) => liveOwner(holderOf(text));
// The same rule for a parsed holder ({ pid, identity, start }); hb lane status reads a lane check's owner with it.
export const liveOwner = (h) => {
  if (!Number.isInteger(h?.pid) || h.pid === process.pid || !alive(h.pid)) return null;
  if (process.platform === 'linux') {
    // Legacy and unreadable identities cannot prove PID reuse. Older readers see start:null and also keep live claims.
    if (typeof h.identity !== 'string' || !/^linux:[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}:\d+$/.test(h.identity)) return h;
    const now = processStart(h.pid);
    return now == null || now === h.identity ? h : null;
  }
  const now = h.start == null ? null : processStart(h.pid);
  return h.start == null || now == null || now === h.start ? h : null;
};

// Claims are numbered files, <cause>.<n>.claim. They are never deleted or rewritten, so a live claim cannot be displaced.
// A filing takes claim n+1 by publishing it whole: the pid is written to a temporary file that is then hard-linked to the
// claim name, and the link fails when that name exists. So a reader never sees an empty or partial claim, and of two
// processes that want one cause, one takes the claim and the other reports it busy. A claim whose holder has exited, or
// whose pid now belongs to another process, was interrupted, and the next filing takes the following number. No age limit
// applies: a holder still in a long Jev call keeps its claim however long the call takes.
const claimFile = (project, cause, n) => statePath(project, 'retrospective', `${safeCause(cause)}.${n}.claim`);

// The number of the newest claim of a cause; 0 when there is none.
function newestClaim(project, cause) {
  let n = 0;
  while (exists(claimFile(project, cause, n + 1))) n += 1;
  return n;
}

// Publishes claim n: false when claim n already exists.
function takeClaim(project, cause, n) {
  const file = claimFile(project, cause, n);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${crypto.randomUUID()}.tmp`;
  const identity = selfStart();
  const owner = process.platform === 'linux' ? { start: null, identity } : { start: identity };
  fs.writeFileSync(tmp, `${JSON.stringify({ pid: process.pid, ...owner, at: new Date().toISOString() })}\n`, { flag: 'wx' });
  try {
    fs.linkSync(tmp, file);
    return true;
  } catch (e) {
    if (e.code === 'EEXIST') return false;
    throw e;
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

const evidenceLines = (g) => g.evidence.map((e) => `- ${e.evidence} ${String(e.at ?? '').slice(0, 10) || 'unknown date'} ${e.detail ?? ''}`.trimEnd());

function body(f, g) {
  return [`${f.summary} The harness saw this in ${g.evidence.length} runs or refusals, so it is filed for the product owner to triage.`, '',
    'Evidence:', ...evidenceLines(g), '', `Cause: ${f.cause}`, ''].join('\n');
}

function draft(f, g) {
  return [`# ${f.title}`, '', '## Summary', '', f.summary, '', '## Evidence', '', ...evidenceLines(g), '', '## Minimal reproduction', '', f.repro ?? 'See the evidence above.', ''].join('\n');
}

// Files each finding's cause that has two or more pieces of evidence. Never throws: a failure goes to errors, and a cause
// another live process is filing goes to busy. Every attempt passes --judge when Jev is on; the task script decides whether Jev is asked,
// and saves each attempt before the call, so an attempt interrupted during the call is never judged again.
// beforeClaim exists so a test can interleave.
export function fileImprovements(project, { findings, config, jev = false, runTask, sourceTask, beforeClaim = () => {} }) {
  const res = { filed: [], alreadyOpen: [], upstream: [], busy: [], errors: [] };
  const seen = new Set();
  for (const f of findings) {
    if (seen.has(f.cause)) continue;
    seen.add(f.cause);
    try {
      const g = groups(readFriction(project)).get(f.cause);
      if ((g?.evidence.length ?? 0) < 2) continue;
      // The draft is written once, with an exclusive create, and changes no ledger, so it needs no claim.
      if (config.file_to === 'upstream' || config.file_to === 'both') {
        const file = statePath(project, 'upstream', `${safeCause(f.cause)}.md`);
        fs.mkdirSync(path.dirname(file), { recursive: true });
        try { fs.writeFileSync(file, draft(f, g), { flag: 'wx' }); } catch (e) { if (e.code !== 'EEXIST') throw e; }
        res.upstream.push(file);
      }
      if (config.file_to === 'upstream') continue;
      if (g.filed) { res.alreadyOpen.push({ cause: f.cause, task: g.filed.evidence }); continue; }
      if (g.judged) continue;
      const n = newestClaim(project, f.cause);
      if (liveHolder(readText(claimFile(project, f.cause, n)))) { res.busy.push(f.cause); continue; }
      beforeClaim();
      if (!takeClaim(project, f.cause, n + 1)) { res.busy.push(f.cause); continue; }
      // Read again under the claim: a filing that finished meanwhile is the record to report.
      const now = groups(readFriction(project)).get(f.cause);
      if (now.filed) { res.alreadyOpen.push({ cause: f.cause, task: now.filed.evidence }); continue; }
      if (now.judged) continue;
      const file = statePath(project, 'retrospective', `${safeCause(f.cause)}.md`);
      writeFile(file, body(f, now));
      const out = runTask(['improvement', '--title', f.title, '--body', file, '--cause', f.cause, '--run', now.evidence.map((e) => e.evidence).join(','),
        ...(sourceTask ? ['--source-task', sourceTask] : []), '--as', 'hb:retrospective', '--json', ...(jev ? ['--judge'] : [])]);
      const at = new Date().toISOString();
      if (out?.filed || out?.reason === 'duplicate') {
        appendFriction(project, [{ kind: 'filed', cause: f.cause, evidence: out.task, at, detail: out.filed ? 'filed' : 'duplicate' }]);
        (out.filed ? res.filed : res.alreadyOpen).push({ cause: f.cause, task: out.task, ...(out.jevFallbackCause && { jevFallbackCause: out.jevFallbackCause }) });
        if (out.jevFallback) appendFriction(project, [{ kind: 'judged', cause: f.cause, evidence: f.cause, at, detail: 'jev-fallback:retrospective' }]);
      } else if (out?.reason === 'judged-task') {
        appendFriction(project, [{ kind: 'judged', cause: f.cause, evidence: f.cause, at, detail: `task:${out.task ?? 'none'}` }]);
      } else if (out?.reason === 'judging') {
        // Another process is asking Jev about this cause: it records the answer, so nothing is recorded here.
        res.busy.push(f.cause);
      } else throw new Error(`unexpected answer from task improvement: ${JSON.stringify(out)}`);
    } catch (e) {
      res.errors.push(`${f.cause}: ${oneLine(e.message)}`);
    }
  }
  return res;
}

// --- entry points ---

const none = () => ({ findings: [], filed: [], alreadyOpen: [], upstream: [], busy: [] });

function summaryLine(findings, res) {
  const head = res.errors.length ? `retrospective: failed: ${res.errors[0]}`
    : `retrospective: ${findings.length} finding(s)${findings.length ? `: ${findings.map((f) => f.cause).join(', ')}` : ''}`;
  return [head,
    ...res.filed.map((x) => `filed ${x.task} for ${x.cause}${x.jevFallbackCause ? ` (${x.jevFallbackCause})` : ''}`),
    ...res.alreadyOpen.map((x) => `already open as ${x.task} (${x.cause})`),
    ...res.busy.map((c) => `${c} is being filed by another process`),
    ...res.upstream.map((p) => `upstream draft ${p}`)].join('; ');
}

// Runs after a run is verified. Returns { line, findings, filed, alreadyOpen, upstream, busy } and, when nothing ran, skipped.
// A run whose starting release cannot be read has no setting, so nothing is written for it.
export function afterRun(project, { record, runTask }) {
  try {
    if (!record.settings?.improvement) return { line: 'retrospective: skipped; the starting release of this run is not readable', skipped: 'no-release', ...none() };
    const config = improvementConfig({ improvement: record.settings.improvement });
    if (config.retrospective === 'off') return { line: 'retrospective: off', skipped: 'off', ...none() };
    // A paused or still active run is looked at only when it has finished, so no partial step joins the history.
    if (!FINISHED.includes(record.status)) return { line: `retrospective: skipped; run is ${record.status}`, skipped: record.status, ...none() };
    if (config.retrospective === 'blocked-only' && record.verdict !== 'blocked') {
      return { line: `retrospective: skipped for a ${record.verdict} run (blocked-only)`, skipped: record.verdict, ...none() };
    }
    const findings = detect(record, { history: (wf, node) => history(project, wf, node, record.run) });
    const at = record.completedAt ?? new Date().toISOString();
    // Review rounds share a cause. Keep every comparison together before the store deduplicates by run.
    const byCause = Map.groupBy(findings, (f) => f.cause);
    appendFriction(project, [...byCause].map(([cause, matches]) => ({
      kind: 'run', cause, evidence: record.run, at, detail: matches.map((f) => f.detail).join('\n  '),
    })));
    const res = fileImprovements(project, { findings, config, jev: record.settings.jev === true, runTask, sourceTask: taskIdOf(record) });
    const out = { line: summaryLine(findings, res), findings, filed: res.filed, alreadyOpen: res.alreadyOpen, upstream: res.upstream, busy: res.busy, ...(res.errors.length && { errors: res.errors }) };
    if (record.artifacts && exists(record.artifacts)) writeJson(path.join(record.artifacts, 'retrospective.json'), out);
    return out;
  } catch (e) {
    return failedRetrospective(e);
  }
}

// Records a refused run start under the active release's setting. Never throws, so the caller rethrows the original error.
export function recordRefusal(project, err, { workflow, task, runTask, now = () => new Date() } = {}) {
  try {
    const code = err?.refusal;
    if (!code) return { skipped: 'no-cause' };
    // A setup nobody has committed yet is the person's next step, not a defect of a release (DH-3065).
    if (code === 'claim-missing' || code === 'actor-missing' || err.setupStep) return { skipped: 'caller-step' };
    const id = readActive(project).release;
    const found = id ? readRelease(project, id) : { missing: true };
    if (!found.release) return { skipped: 'no-release' };
    const config = improvementConfig(found.release);
    if (config.retrospective === 'off') return { skipped: 'off' };
    const at = now().toISOString();
    const cause = `refusal:${code}`;
    const detail = oneLine(err.message);
    appendFriction(project, [{ kind: 'refusal', cause, evidence: `${oneLine(task ?? workflow)}@${at}`, at, detail }]);
    const finding = { detector: 'refusal', cause, title: `A run was refused before it started: ${code}`, summary: `hb run refused to start a run with ${code}.`, detail,
      repro: code === 'workflow-plugins' ? workflowPluginsRepro(err.workflowPluginName) : REFUSAL_REPRO[code] };
    const res = fileImprovements(project, { findings: [finding], config, jev: releaseJev(found.dir, found.release), runTask });
    return { line: summaryLine([finding], res), findings: [finding], filed: res.filed, alreadyOpen: res.alreadyOpen, upstream: res.upstream, busy: res.busy, ...(res.errors.length && { errors: res.errors }) };
  } catch (e) {
    return failedRetrospective(e);
  }
}
