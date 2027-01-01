// Provider-route holds: a route is a workflow step's provider/model, and a launch waits while one of its workflow's
// routes is known to be limited, instead of starting a run that fails within seconds. Three sources feed a hold: the
// project's Archon run list (a paused run waiting on a quota and its resume time), the failures this project already
// recorded (a blocked run record and its node errors), and a stored hold in the project state folder: a credits-exhausted
// failure, kept until the coordinator clears it with `hb run --clear-route-hold <route> --as <actor>`, or a limit with a
// later reset time, kept until then or until it is cleared the same way.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { CREDITS_WORDINGS, creditsWording } from '../components/backlog/lib/provider-credits.mjs';
import { claudeConfig, claudeEnv } from './claude-config.mjs';
import { chargeMode } from './limits.mjs';
import { deepseekRelease, keyNeeds, parsedModels, parseNodes } from './models.mjs';
import { readRelease, releasePath } from './project.mjs';
import { currentWorkflow, statePath, workflowFile, workflowLayout } from './names.mjs';
import { readJson, writeJsonAtomic } from './util.mjs';

// A usage-limit or 429 failure holds its route for the "few minutes" the failures were seen in, unless its text names a
// later reset time.
export const HOLD_MS = 5 * 60 * 1000;
// The wordings for an empty provider balance live in the one recogniser the run check, continuation and retrospective share.
export { CREDITS_WORDINGS };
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

// The words Claude Code prints for a reached session, weekly, model or plan limit. Its own message ends there or goes on
// with a mark, so a test title or a quoted text that only speaks of a limit is not one; nor is its fast mode's own limit.
const YOU_HIT = /(?<!["'`“‘/\\])\byou(?:['’]ve| have) (?:hit|reached) your /.source;
const CLAUDE_LIMIT = new RegExp(`${YOU_HIT}(?:(?:session|weekly|usage|plan|5-hour|opus|sonnet|haiku|fable) )*limit(?=\\s*(?:$|[·∙•.,;:|]|resets?\\b|for this week\\b))|\\bclaude(?: ai)? usage limit reached\\b`, 'i');
// A reached spend limit is about money: no renewal of the plan is named for it, so it is held like empty credits.
const SPEND_LIMIT = new RegExp(`${YOU_HIT}(?:[a-z]+['’]s )?(?:monthly )?spend limit\\b`, 'i');
const SPEND_WORDING = "You've hit your monthly spend limit";
// The renewal time Claude Code prints: `resets 3pm`, `resets Dec 28, 10pm` or `resets Jan 2, 2027, 9:30am`, mostly with
// its time zone in brackets.
const CLOCK = /\bresets?\s+(?:(?:at|on)\s+)?(?:([a-z]{3})[a-z]*\.?\s+(\d{1,2})(?:,?\s+(\d{4}))?(?:,|\s+at)?\s+)?(\d{1,2})(?::(\d{2}))?\s*([ap])\.?m\b\.?(?:\s*(\([^)]*\)?))?/i;
// No plan limit renews later than a week, so a time further ahead was misread.
const MAX_AHEAD_MS = 8 * 24 * 60 * 60 * 1000;

export const routeKey = (provider, model) => (provider && model ? `${provider}/${model}` : null);

const knownDomain = (value) => value === 'charged' || value === 'subscription' ? value : null;

export function domainOf(billing, providers = []) {
  if (!providers.length || !providers.every((provider) => provider === 'claude')) return null;
  return billing === 'charged' ? 'charged' : billing === 'estimate' ? 'subscription' : null;
}

const knownAccount = (value) => typeof value === 'string' && value ? value : null;

// The account digest of a launch's one Claude login folder, as its profile resolution records it; null for an API key,
// no Claude account or two of them, so nothing unproven narrows a hold.
export function claudeAccount(accounts) {
  const claude = Array.isArray(accounts) ? accounts.filter((a) => a?.provider === 'claude') : [];
  return claude.length === 1 && claude[0].mode === 'config-dir' ? knownAccount(claude[0].accountId) : null;
}

// The account digest of a launch's one Codex account, sign-in or API key, as its profile resolution records it; null
// for no Codex account or two of them (DH-2397).
export function codexAccount(accounts) {
  const codex = Array.isArray(accounts) ? accounts.filter((a) => a?.provider === 'codex') : [];
  return codex.length === 1 ? knownAccount(codex[0].accountId) : null;
}

const onClaude = (route) => typeof route === 'string' && route.startsWith('claude/');
const onCodex = (route) => typeof route === 'string' && route.startsWith('codex/');
// The account a run's launch evidence names for one route: its Claude login on a Claude route, its Codex account on a
// Codex route, none on any other.
const accountOn = (route, launch) => (onClaude(route) ? launch?.account : onCodex(route) ? launch?.codex : null) ?? null;

// A hold is skipped only for a launch proved to be on another billing domain, or on another account of the hold's
// provider: another Claude login for a Claude-route hold, another Codex account for a Codex-route hold.
export function holdApplies(hold, launchDomain, launchAccount = null, launchCodex = null) {
  const held = knownDomain(hold.domain), launching = knownDomain(launchDomain);
  const heldOn = knownAccount(hold.account), launchedOn = knownAccount(onCodex(hold.route) ? launchCodex : launchAccount);
  return (!held || !launching || held === launching) && (!heldOn || !launchedOn || heldOn === launchedOn);
}

export function launchHoldDomain(steps, env) {
  const providers = steps.map((step) => step.provider);
  return domainOf(chargeMode(providers, env), providers);
}

const boundProviders = (nodes) => nodes.map((n) => n?.execution?.binding?.provider).filter((p) => p != null);
const unboundAI = (node) => ['agent', 'loop'].includes(node?.execution?.node?.kind) && node.execution.binding?.provider == null;

// What the clocks of a zone show at a moment, as if it were UTC. No zone is the machine's own.
function wallTime(ms, timeZone) {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' }).formatToParts(ms);
  const at = Object.fromEntries(parts.map((p) => [p.type, Number(p.value)]));
  return Date.UTC(at.year, at.month - 1, at.day, at.hour, at.minute, at.second);
}

// The moment the clocks of a zone show `wall`. The second pass takes the offset of that moment, across a clock change.
function momentOf(wall, timeZone) {
  const near = wall - (wallTime(wall, timeZone) - wall);
  return wall - (wallTime(near, timeZone) - near);
}

// The next moment after the failure that a Claude Code time names, or null for one that cannot be read.
function clockReset([, name, day, year, hour12, minute = '0', half, bracket], failedAt) {
  const zone = bracket?.match(/^\((.+)\)$/)?.[1];
  const month = name && MONTHS[name.toLowerCase()];
  if (!Number.isFinite(failedAt) || (bracket && !zone) || (name && month === undefined) || hour12 < 1 || hour12 > 12 || minute > 59) return null;
  const hour = (hour12 % 12) + (half.toLowerCase() === 'p' ? 12 : 0);
  try {
    const now = new Date(wallTime(failedAt, zone));
    for (const later of [0, 1]) {
      const wall = day ? Date.UTC(year ?? now.getUTCFullYear() + later, month, day, hour, minute)
        : Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + later, hour, minute);
      if (day && new Date(wall).getUTCDate() !== Number(day)) return null;
      const at = momentOf(wall, zone);
      if (at > failedAt) return at - failedAt <= MAX_AHEAD_MS ? new Date(at).toISOString() : null;
    }
  } catch (e) { if (!(e instanceof RangeError)) throw e; } // a zone this machine does not know
  return null;
}

// The reset time a text names, or null.
function resetTime(text, failedAt) {
  const m = text.match(RESET);
  if (m) {
    const at = Date.parse(`${m[1]}T${m[2]}${m[3] ?? 'Z'}`);
    if (Number.isFinite(at)) return new Date(at).toISOString();
  }
  const clock = CLAUDE_LIMIT.test(text) && text.match(CLOCK);
  if (clock) return clockReset(clock, failedAt);
  const n = text.match(NAMED_RESET);
  if (!n) return null;
  const month = MONTHS[n[1].toLowerCase()];
  if (month === undefined) return null;
  const hour = (Number(n[4]) % 12) + (n[6].toLowerCase() === 'p' ? 12 : 0);
  const at = Date.UTC(Number(n[3]), month, Number(n[2]), hour, Number(n[5] ?? 0));
  return Number.isFinite(at) ? new Date(at).toISOString() : null;
}

// What one recorded failure says: a credits hold, which a reached spend limit is too, or a limit with an optional reset
// time. null for any other error. `failedAt` is the moment of the failure in milliseconds: a short time such as
// `resets 3pm` is read against it, and stays unknown without it.
export function classifyFailure(text, failedAt) {
  const t = String(text ?? '');
  if (creditsWording(t) || SPEND_LIMIT.test(t)) return { kind: 'credits', reset: null };
  if (!TOO_MANY.test(t) && !USAGE_LIMIT.test(t) && !CLAUDE_LIMIT.test(t)) return null;
  return { kind: 'limited', reset: resetTime(t, failedAt) };
}

// When a step ended: a run can go on for long after the step that met the limit, so its own end is only the fallback.
const endOf = (step, runEnd) => {
  const end = Date.parse(step?.startedAt) + step?.durationMs;
  return Number.isFinite(end) ? end : runEnd;
};

// Provider errors may echo credentials or paths; keep only the recognised failure wording.
function failureLabel(error, kind) {
  if (kind === 'credits') return creditsWording(error) ?? (SPEND_LIMIT.test(error) ? SPEND_WORDING : '');
  return TOO_MANY.test(error) ? 'HTTP 429' : '';
}

const holdsFile = (project) => statePath(project, 'route-holds.json');

function journalRows(project) {
  let text;
  try { text = fs.readFileSync(statePath(project, 'runs.jsonl'), 'utf8'); } catch (e) { if (e.code === 'ENOENT') return []; throw e; }
  return text.split('\n').flatMap((line) => {
    try { const row = JSON.parse(line); return typeof row?.run === 'string' ? [row] : []; } catch { return []; }
  });
}

// Only named launches provide proof. Foreground launch lines carry the domain without claiming a detached supervisor.
function launchEvidence(rows) {
  const out = new Map();
  for (const row of rows) {
    const recorded = Object.hasOwn(row, 'quotaDomain') && typeof row.workflow === 'string' && !row.recovery;
    if (row.verdict || (!recorded && (typeof row.launch !== 'string' || !row.launch))) continue;
    const billing = row.billing === 'charged' || row.billing === 'estimate' ? row.billing : null;
    const prior = out.get(row.run);
    // A continuation alone cannot supply proof of how the original run was launched.
    if (row.recovery && !prior) continue;
    const domain = recorded ? knownDomain(row.quotaDomain) : undefined;
    const quotaDomain = prior && row.recovery ? (prior.billing === billing ? prior.quotaDomain : null)
      : prior && prior.quotaDomain !== domain ? null : domain;
    // Every line of the run must name the same one Claude login and the same one Codex account, a recovery line included.
    const account = claudeAccount(row.profile?.accounts), codex = codexAccount(row.profile?.accounts);
    out.set(row.run, { billing: prior && prior.billing !== billing ? null : billing, quotaDomain,
      account: prior && prior.account !== account ? null : account, codex: prior && prior.codex !== codex ? null : codex, launch: prior?.launch ?? row });
  }
  return out;
}

function launchEvidenceOf(project, run) {
  try { return launchEvidence(journalRows(project)).get(run); } catch { return undefined; }
}

function readStored(project) {
  let data;
  try { data = readJson(holdsFile(project)); } catch { return {}; }
  return data && typeof data === 'object' && !Array.isArray(data) ? data : {};
}

// The holds kept in the project state folder that have not expired. A credits hold has no `until` and stays until
// `clearHold` removes it.
// An entry's account counts only when the run it names was launched on that account (its Claude login on a Claude
// route, its Codex account on a Codex route): an older release may have kept another account's field when it widened the entry.
export function storedHolds(project, now = Date.now(), evidence = undefined) {
  const out = new Map();
  let launches = evidence;
  for (const [route, hold] of Object.entries(readStored(project))) {
    if (!hold || hold.route !== route || typeof route !== 'string') continue;
    if (hold.until !== null && hold.until !== undefined) {
      const until = Date.parse(hold.until);
      if (!Number.isFinite(until) || until <= now) continue;
    }
    const credits = hold.until === null || hold.until === undefined;
    let account = knownAccount(hold.account);
    if (account) {
      try { launches ??= launchEvidence(journalRows(project)); } catch { launches = new Map(); }
      if (accountOn(route, launches.get(hold.run)) !== account) account = null;
    }
    out.set(route, { route, credits, until: hold.until ?? null, domain: knownDomain(hold.domain), ...(account && { account }),
      at: hold.at ?? null, error: failureLabel(typeof hold.error === 'string' ? hold.error : '', credits ? 'credits' : 'limited'), run: hold.run ?? null, source: 'stored' });
  }
  return out;
}

// Keeps a credits hold, or a limit whose reset is later than the five-minute window, from the failed nodes of a run the
// check just recorded. A five-minute limit needs no stored entry: the journal row carries it while it lasts. Only the
// route, run id, times, proven domain, the account digest of the run's Claude login (Codex account on a Codex route) and
// recognised failure wording are kept; a limit from another account on the same route widens the entry to every account.
export function recordHolds(project, { run, at, nodes = [], billing, quotaDomain } = {}) {
  const stored = readStored(project);
  const atMs = Date.parse(at);
  const domain = quotaDomain === undefined ? domainOf(billing, nodes.some(unboundAI) ? [] : boundProviders(nodes)) : knownDomain(quotaDomain);
  const launch = launchEvidenceOf(project, run);
  let changed = false;
  for (const node of nodes) {
    if (node?.state !== 'failed' || typeof node?.error !== 'string') continue;
    const error = node.error.replace(/\s+/g, ' ').trim().slice(0, 300);
    if (!error) continue;
    const route = routeKey(node?.execution?.binding?.provider, node?.execution?.binding?.model?.requested);
    if (!route) continue;
    const failure = classifyFailure(error, endOf(node, atMs));
    if (!failure) continue;
    const reset = failure.reset ? Date.parse(failure.reset) : NaN;
    const until = failure.kind === 'credits' ? null : Number.isFinite(reset) && reset > (atMs || 0) + HOLD_MS ? failure.reset : null;
    if (failure.kind !== 'credits' && !until) continue;
    const previous = stored[route], expiry = Date.parse(previous?.until);
    const prior = previous?.until != null && (!Number.isFinite(expiry) || expiry <= atMs) ? null : previous;
    const combined = prior && knownDomain(prior.domain) !== domain ? null : domain;
    const account = accountOn(route, launch);
    const scoped = prior && knownAccount(prior.account) !== account ? null : account;
    if (prior && (prior.until == null || (until && Date.parse(prior.until) >= Date.parse(until)))) {
      if (knownDomain(prior.domain) !== combined || knownAccount(prior.account) !== scoped) {
        const { account: _, ...kept } = prior;
        stored[route] = { ...kept, domain: combined, ...(scoped && { account: scoped }), error: failureLabel(typeof prior.error === 'string' ? prior.error : '', prior.until == null ? 'credits' : 'limited') };
        changed = true;
      }
      continue;
    }
    stored[route] = { route, run: run ?? null, at: at ?? null, until, error: failureLabel(error, failure.kind), domain: combined, ...(scoped && { account: scoped }) };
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
function journalHolds(project, now, rows, evidence) {
  const latest = new Map();
  for (const row of rows) if (row.verdict) latest.set(row.run, row);
  const out = [];
  for (const row of latest.values()) {
    if (row.verdict !== 'blocked') continue;
    const recorded = Date.parse(row.at);
    if (typeof row.artifacts !== 'string' || !Number.isFinite(recorded) || recorded > now + 60000 || now - recorded > HOLD_MS) continue;
    let record;
    try { record = readJson(path.resolve(project, row.artifacts, 'run-record.json')); } catch { continue; }
    // Both records must agree with the host's proof. Old step bindings may omit unrun AI nodes.
    const proved = knownDomain(row.quotaDomain);
    const source = evidence.get(row.run);
    const launchDomain = source?.quotaDomain === undefined ? domainOf(source?.billing, ['claude']) : source.quotaDomain;
    const domain = proved && record?.run === row.run && record.quotaDomain === proved && launchDomain === proved ? proved : null;
    const proven = record?.run === row.run;
    for (const [node, error] of Object.entries(record?.nodeErrors ?? {})) {
      if (typeof error !== 'string') continue;
      const binding = record.bindings?.[node] ?? record.steps?.[node];
      const route = routeKey(binding?.provider, binding?.requestedModel ?? binding?.model);
      if (!route) continue;
      const account = proven ? accountOn(route, source) : null;
      const timing = Array.isArray(record.stepTimings) ? record.stepTimings.findLast((t) => t?.node === node && t.state === 'failed') : null;
      const failure = classifyFailure(error, endOf(timing, recorded));
      if (!failure || failure.kind === 'credits') continue;
      const reset = failure.reset ? Date.parse(failure.reset) : NaN;
      const untilMs = Math.max(recorded + HOLD_MS, Number.isFinite(reset) ? reset : 0);
      if (untilMs <= now) continue;
      out.push({ route, credits: false, until: new Date(untilMs).toISOString(), domain, ...(account && { account }),
        at: row.at ?? null, error: failureLabel(error, failure.kind), run: row.run, source: 'journal' });
    }
  }
  return out;
}

// Archon 0.14 records the launch workflow-source digest separately from its archived files. Its manifest names the Archon
// version that captured them, which must be the version the run's release pinned (`pin`; no pin trusts no archive).
export function trustedWorkflowSource(detail, runId, releaseYaml, pin, layout) {
  const meta = detail.metadata?.workflow_source;
  if (meta?.version !== 1 || detail.metadata?.dispatch?.source !== 'project' ||
      detail.metadata?.dispatch?.pack !== layout.pack || !/^[0-9a-f]{64}$/.test(meta.digest ?? '') ||
      typeof meta.root !== 'string' || path.basename(meta.root) !== runId) return false;
  const root = meta.root;
  if (!fs.lstatSync(root).isDirectory() || fs.realpathSync(root) !== path.resolve(root)) return false;
  const manifestFile = path.join(root, 'manifest.json');
  if (!fs.lstatSync(manifestFile).isFile()) return false;
  const manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
  if (manifest.version !== 1 || !pin || manifest.engine_version !== pin || manifest.workflow_name !== detail.workflow_name) return false;
  for (const key of ['origin', 'captured_at', 'digest', 'file_count', 'byte_count']) if (manifest[key] !== meta[key]) return false;
  if (JSON.stringify(manifest.source_config) !== JSON.stringify(meta.source_config)) return false;
  const files = [];
  const visit = (relative) => {
    for (const e of fs.readdirSync(path.join(root, relative), { withFileTypes: true })) {
      const rel = relative ? relative + '/' + e.name : e.name;
      if (rel === 'manifest.json') continue;
      if (e.isDirectory()) visit(rel);
      else if (e.isFile() && fs.lstatSync(path.join(root, rel)).isFile()) files.push(rel);
      else throw new Error('non-regular workflow source');
    }
  };
  visit('');
  files.sort();
  let size = 0;
  const hash = createHash('sha256');
  for (const file of files) {
    const bytes = fs.readFileSync(path.join(root, file)); size += bytes.length;
    hash.update(file + '\0' + createHash('sha256').update(bytes).digest('hex') + '\n');
  }
  if (files.length !== meta.file_count || size !== meta.byte_count || hash.digest('hex') !== meta.digest) return false;
  const name = detail.workflow_name;
  const workflow = `project/${layout.installed}/${name}/${name}.yaml`;
  return files.includes(workflow) && fs.readFileSync(path.join(root, workflow)).equals(releaseYaml);
}

// Legacy accounting could fall back to another provider. Verify the archived workflow and the historical billing
// cohort even when every observed binding is Claude, so a charged default cannot mislabel a subscription run.
function legacyProviders(project, detail, row, observed) {
  const workflow = detail.workflow_name, launch = row?.deliveryLaunch;
  if (!launch?.release || !launch.baseline || launch.baseline !== detail.checkout_baseline?.commit || row.profile ||
      row.run !== detail.id || row.workflow !== workflow || !/^[A-Za-z0-9][\w-]*$/.test(workflow ?? '')) return [];
  const metadata = detail.metadata, bindings = metadata?.model_bindings, ai = metadata?.ai_configuration;
  if (Object.keys(bindings?.overrides ?? {}).length || Object.keys(bindings?.effective?.aliases ?? {}).length ||
      Object.keys(ai?.modelOverrides ?? {}).length || Object.keys(ai?.baseAiProfile?.aliases ?? {}).length ||
      Object.values(ai?.assistants ?? {}).some((settings) => Object.keys(settings ?? {}).length)) return [];
  try {
    const { release, dir } = readRelease(project, launch.release);
    if (!release || release.id !== launch.release) return [];
    const yaml = fs.readFileSync(workflowFile(dir, workflow));
    if (!trustedWorkflowSource(detail, row.run, yaml, release.tools?.archon?.version, workflowLayout(dir))) return [];
    const text = yaml.toString('utf8'), models = parsedModels(parseNodes, text);
    const expected = parseNodes(text).nodes.filter((node) => node.ai).map((node) => models[node.id.replace(/-r\d+$/, '').replace(/-fresh$/, '')]?.provider);
    const billed = Object.values(release.archon?.models?.[currentWorkflow(workflow)] ?? {}).map((p) => p?.provider);
    if (!domainOf('estimate', billed.length ? billed : [release.archon?.provider])) return [];
    return [...observed, ...expected];
  } catch { return []; }
}

function provedQuotaDomain(project, run, detail, evidence) {
  if (!evidence || detail?.id !== run || !Array.isArray(detail.nodes)) return null;
  const observed = boundProviders(detail.nodes);
  if (!domainOf('estimate', observed)) return null;
  if (evidence.quotaDomain !== undefined) return evidence.quotaDomain;
  if (!evidence.billing) return null;
  return domainOf(evidence.billing, legacyProviders(project, detail, evidence.launch, observed));
}

// The verdict records proof while it has Archon's full run detail. The journal reader cannot recover it from step receipts.
export function recordedQuotaDomain(project, run, detail) {
  if (!(detail?.nodes ?? []).some((node) => node?.state === 'failed' && classifyFailure(node.error))) return null;
  return provedQuotaDomain(project, run, detail, launchEvidenceOf(project, run));
}

// The routes of this project's paused runs whose quota wait resumes in the future, named by the waiting node's recorded
// provider binding. Archon keeps stale wait metadata on cancelled runs, so the status is checked here.
const plainId = (id) => typeof id === 'string' && /^[A-Za-z0-9._-]+$/.test(id) ? id : null;

function quotaHolds(project, runs, readDetail, now, evidence) {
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
    const domain = provedQuotaDomain(project, row.id, detail, evidence.get(row.id));
    const account = detail?.id === row.id ? accountOn(route, evidence.get(row.id)) : null;
    const nodeId = plainId(row.metadata.wait.nodeId);
    out.push({ route, credits: false, until: new Date(until).toISOString(), domain, ...(account && { account }), at: row.metadata.wait.waitingSince ?? null,
      error: nodeId ? `quota wait on ${nodeId}` : 'quota wait', run: row.id, source: 'quota' });
  }
  return out;
}

// Every route held now, from the stored holds, fresh recorded failures and paused quota waits. The later clear time wins
// for one route; an uncleared credits hold wins over both.
export function routeHolds(project, { now = Date.now(), runs = [], readDetail, domain = null, account = null, codexAccount: codex = null } = {}) {
  const rows = journalRows(project), evidence = launchEvidence(rows);
  const byRoute = new Map();
  const add = (hold) => {
    if (!holdApplies(hold, domain, account, codex)) return;
    const prior = byRoute.get(hold.route);
    if (!prior) return byRoute.set(hold.route, hold);
    if (prior.credits && !prior.until) return;
    if (hold.credits && !hold.until) return byRoute.set(hold.route, hold);
    const before = prior.until ? Date.parse(prior.until) : Infinity;
    const after = hold.until ? Date.parse(hold.until) : Infinity;
    if (after > before) byRoute.set(hold.route, hold);
  };
  for (const hold of storedHolds(project, now, evidence).values()) add(hold);
  for (const hold of journalHolds(project, now, rows, evidence)) add(hold);
  for (const hold of quotaHolds(project, runs, readDetail, now, evidence)) add(hold);
  return [...byRoute.values()];
}

// The pump checks before choosing a variant. Only the ordinary Claude route can be proven at this point.
function unprofiledDomain(project, steps, env) {
  const providers = steps.map((step) => step.provider);
  if (!domainOf('estimate', providers)) return null;
  try {
    const { release } = readJson(statePath(project, 'active.json'));
    if (!release) return null;
    const { archon, providerProfiles } = readJson(path.join(releasePath(project, release), 'release.json'));
    if (!archon || providerProfiles || deepseekRelease(archon.models)) return null;
    const prepared = claudeEnv(claudeConfig(archon, env), env).env;
    if ([...keyNeeds(archon.models, archon.modelSource).keys()].some((key) => !String(prepared[key] ?? '').trim())) return null;
    return launchHoldDomain(steps, prepared);
  } catch { return null; }
}

// The held routes one workflow uses: only a route a step of it runs on holds its launch. `account` is the launch's own
// Claude login digest (claudeAccount) and `codexAccount` its Codex account digest (codexAccount), each null when
// unknown, which every account's hold holds.
export function holdsForWorkflow(project, workflow, { steps = [], domain, env = process.env, ...options } = {}) {
  const routes = new Set(steps.map((step) => routeKey(step.provider, step.model)).filter(Boolean));
  if (!routes.size) return [];
  const launch = domain === undefined ? unprofiledDomain(project, steps, env)
    : steps.every((step) => step.provider === 'claude') ? domain : null;
  return routeHolds(project, { ...options, domain: launch }).filter((hold) => routes.has(hold.route));
}

const onSpend = (hold) => hold.credits && hold.error === SPEND_WORDING;
const failureText = (hold) => (onSpend(hold) ? 'a spend limit, which waiting does not lift' : hold.credits ? 'the provider credits are exhausted' : 'a provider usage limit');
// The clear time, and the same moment on the reader's own clock.
const untilText = (hold) => {
  const own = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
  return `until ${hold.until}; that is ${own.format(new Date(hold.until))} in ${own.resolvedOptions().timeZone}`;
};
const withError = (hold) => (hold.error ? ` (${hold.error})` : '');
// An account-scoped hold names the first 12 characters of the login's digest, never its folder or account uuid.
const scopeText = (hold) => knownAccount(hold.account)
  ? `${knownDomain(hold.domain) ? `${hold.domain} domain, ` : ''}account ${hold.account.slice(0, 12)}`
  : knownDomain(hold.domain) ? `${hold.domain} domain` : 'scope unknown, holds every launch on the route';
const withRun = (hold) => plainId(hold.run) ? `; run ${hold.run}` : '';

const clearCommand = (hold, actor) => `hb run --clear-route-hold ${hold.route} --as ${actor || '<you>'}`;
const clearStep = (hold, actor) => `${onSpend(hold) ? 'raise it under Usage in the Claude settings, then ' : ''}clear it with ${clearCommand(hold, actor)}`;
// Only a stored hold ends with the clear command; a paused run or a fresh failure would hold the route again.
const earlyReset = (hold, actor) => hold.source === 'stored'
  ? `; if the provider lifted the limit early, first go on with the runs it paused or give them up, then clear the hold with ${clearCommand(hold, actor)}` : '';

// Why a held route waits, and how it clears: a credits hold names the clear command, any other hold its time and its run,
// and a stored one also the clear command for a limit the provider lifted early.
export function holdLine(hold, actor) {
  return hold.credits && !hold.until
    ? `holding ${hold.route}: ${failureText(hold)}${withError(hold)}; ${scopeText(hold)}; ${clearStep(hold, actor)}`
    : `holding ${hold.route}: ${failureText(hold)}${withError(hold)} ${untilText(hold)}; ${scopeText(hold)}${withRun(hold)}${earlyReset(hold, actor)}`;
}

// The one refusal a launch gets for a held route: the route, the recorded failure and when it clears.
export function holdRefusal(hold, actor) {
  return hold.credits && !hold.until
    ? `nothing launched: ${hold.route} is held after ${failureText(hold)}${withError(hold)}; ${clearStep(hold, actor)}; this launch uses that route; ${scopeText(hold)}${withRun(hold)}`
    : `nothing launched: ${hold.route} is held after ${failureText(hold)}${withError(hold)} ${untilText(hold)}; this launch uses that route; ${scopeText(hold)}${withRun(hold)}${earlyReset(hold, actor)}`;
}
