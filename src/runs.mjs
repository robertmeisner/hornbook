import fs from 'node:fs';
import path from 'node:path';
import { readJson, writeJsonAtomic } from './util.mjs';
import { stepTotalsOf } from './costs.mjs';
import { activeWallMs } from './run-wall.mjs';
import { statePath, stateRel, currentWorkflow } from './names.mjs';
import { lineItems } from './journal-damage.mjs';

export function calculateReport(content, records, { days = '7', end, now = new Date(), readReceipts } = {}, { latest, unreadableLines } = latestVerdicts(content)) {
  end ??= now.toISOString().slice(0, 10);
  if (!/^\d+$/.test(days) || !Number.isSafeInteger(Number(days)) || Number(days) < 1) throw new Error(`invalid days: ${days}`);
  const last = new Date(`${end}T00:00:00Z`);
  if (!/^\d{4}-\d\d-\d\d$/.test(end) || !Number.isFinite(+last) || last.toISOString().slice(0, 10) !== end) throw new Error(`invalid end: ${end}`);
  const firstDate = new Date(+last - (Number(days) - 1) * 86400000);
  if (!Number.isFinite(+firstDate)) throw new Error(`invalid days: ${days}`);
  const first = firstDate.toISOString().slice(0, 10);
  let notReported = 0, sleepUnknown = 0;
  const recorded = new Set();
  const groups = new Map(), bindings = new Map(), cache = new Map(), byRelease = new Map(), byProfile = new Map(), conflicts = new Map();
  const launched = launchProfiles(content);
  for (const entry of latest.values()) {
    const record = records.get(entry.run);
    if (!record || typeof record !== 'object' || Array.isArray(record)) { notReported++; continue; }
    // A record that names another run (two journal ids reading one record file) is no record of this one: it adds no measurement.
    if (Object.hasOwn(record, 'run') && record.run !== entry.run) { notReported++; continue; }
    recorded.add(entry.run);
    const day = dayOf(record.startedAt);
    if (!day || day < first || day > end) continue;
    if (!Array.isArray(record.sleeps)) sleepUnknown++;
    const workflow = currentWorkflow(typeof record.workflow === 'string' ? record.workflow : typeof entry.workflow === 'string' ? entry.workflow : '(unknown)');
    const key = JSON.stringify([day, workflow]);
    const rows = groups.get(key) ?? []; rows.push({ record, verdict: entry.verdict }); groups.set(key, rows);
    const profileKey = JSON.stringify([day, workflow, profileOf(entry.run, record, launched)]);
    const profileRows = byProfile.get(profileKey) ?? []; profileRows.push({ record, verdict: entry.verdict }); byProfile.set(profileKey, profileRows);
    const release = [entry.release, record.provenance?.release].find((r) => typeof r === 'string' && r) ?? UNRECORDED;
    // DH-1921: conflict repairs per release they started on, JSON only, so the retrospective can set them beside activations.
    if (workflow === 'hornbook-conflict') conflicts.set(release, (conflicts.get(release) ?? 0) + 1);
    if (workflow === 'hornbook-task' || workflow === 'hornbook-selftest') {
      const row = releaseRow(byRelease, release);
      if (workflow === 'hornbook-selftest') row.selftest[selftestKind(record, entry.verdict)]++;
      else countBuild(row, { verdict: entry.verdict, cause: stopCause(record, entry.verdict), fastLaneStop: isFastLaneStop(record, entry.verdict),
        notApplicable: record.checksNotApplicable?.state === 'not-applicable', firstTime: firstTime(workflow, { record, verdict: entry.verdict }) });
    }
    const seen = new Set();
    for (const [node, b] of Object.entries(record.bindings && typeof record.bindings === 'object' ? record.bindings : {})) {
      const k = JSON.stringify([day, workflow, node.replace(/-r\d+$/, ''), b?.provider ?? null, b?.requestedModel ?? null, b?.effort ?? null]); seen.add(k);
    }
    if (!seen.size) seen.add(JSON.stringify([day, workflow, 'no binding recorded', null, null, null]));
    for (const k of seen) bindings.set(k, (bindings.get(k) ?? 0) + 1);
    // Cache use per step over the whole window. An aggregate node is skipped because the steps inside it are counted;
    // cache writes come from the binding, the only place the run record keeps them.
    const nodes = Array.isArray(record.tokens?.nodes) ? record.tokens.nodes : [];
    const outer = new Set(nodes.map((n) => n?.includedIn).filter((x) => typeof x === 'string'));
    // Tool calls a run recorded (DH-1053): a step row reads its own count, the (all steps) row the run's total.
    const usage = Object.fromEntries(Object.entries(objectOf(record.stepUsage)).filter(([, s]) => Number.isInteger(s?.toolCalls) && s.toolCalls >= 0));
    const runToolCalls = Object.values(usage).reduce((sum, s) => sum + s.toolCalls, 0);
    const counted = new Set();
    for (const n of nodes) {
      if (typeof n?.node !== 'string' || n.use === 'none' || outer.has(n.node)) continue;
      const reported = n.use === 'reported' && Number.isInteger(n.input) && Number.isInteger(n.cacheRead) && n.cacheRead >= 0 && n.input >= n.cacheRead;
      const write = record.bindings?.[n.node]?.tokens?.cacheWrite;
      for (const step of [ALL_STEPS, n.node]) {
        const k = JSON.stringify([workflow, step]);
        const c = cache.get(k) ?? { workflow, step, runs: 0, steps: 0, input: 0, cacheRead: 0, cacheWrite: 0, writeReported: 0, unknown: 0, toolCalls: [] };
        if (!counted.has(k)) {
          counted.add(k); c.runs++;
          const value = step === ALL_STEPS ? (Object.keys(usage).length ? runToolCalls : null) : usage[n.node]?.toolCalls ?? null;
          if (value !== null) c.toolCalls.push(value);
        }
        if (!reported) c.unknown++;
        else {
          c.steps++; c.input += n.input; c.cacheRead += n.cacheRead;
          if (Number.isInteger(write) && write >= 0) { c.cacheWrite += write; c.writeReported++; }
        }
        cache.set(k, c);
      }
    }
  }
  // DH-2863: the Builds table also counts the builds without a readable record here, each once, from its newest receipt.
  const ledger = readReceipts?.(first);
  let fromReceipts = 0;
  for (const receipt of ledger?.receipts ?? []) {
    const day = dayOf(receipt.startedAt) ?? dayOf(receipt.at);
    if (recorded.has(receipt.run) || !day || day < first || day > end) continue;
    fromReceipts++;
    countBuild(releaseRow(byRelease, typeof receipt.release === 'string' && receipt.release ? receipt.release : UNRECORDED), receiptBuild(receipt));
  }
  const metric = (values, median = false) => {
    const v = values.filter((n) => typeof n === 'number' && Number.isFinite(n) && n >= 0).sort((a, b) => a - b);
    return { value: v.length ? median ? (v[Math.floor((v.length - 1) / 2)] + v[Math.floor(v.length / 2)]) / 2 : Number(v.reduce((a, b) => a + b, 0).toPrecision(15)) : null, count: v.length };
  };
  const summary = (workflow, entries) => {
    const vals = (f, med = false) => metric(entries.map(({ record }) => f(record)), med);
    // A run Archon marks token-unknown takes its complete step sum, for tokens and, when the sum has a number, for USD.
    const totalsOf = (r) => {
      const step = stepTotalsOf(r.tokens);
      return step ? { input: step.input, cacheRead: step.cacheRead, output: step.output, usd: step.costUsd ?? r.costUsd } : { ...r.tokens?.run, usd: r.costUsd };
    };
    return { runs: entries.length, passed: entries.filter(e => e.verdict === 'passed').length, passedFirstTime: entries.filter(e => firstTime(workflow, e)).length,
      probeBlocks: workflow === 'hornbook-selftest' ? entries.filter(({ record, verdict }) => isProbeBlock(record, verdict)).length : 0,
      fastLaneStops: workflow === 'hornbook-task' ? entries.filter(({ record, verdict }) => isFastLaneStop(record, verdict)).length : 0,
      wallMs: vals(activeWallMs, true), rounds: vals(r => rounds(workflow, r), true), usd: vals(r => totalsOf(r).usd), input: vals(r => totalsOf(r).input), cached: vals(r => totalsOf(r).cacheRead), nonCached: vals(r => { const t = totalsOf(r); return Number.isInteger(t?.input) && Number.isInteger(t?.cacheRead) && t.cacheRead >= 0 && t.input >= t.cacheRead ? t.input - t.cacheRead : null; }), output: vals(r => totalsOf(r).output) };
  };
  const rows = [...groups].map(([key, entries]) => {
    const [day, workflow] = JSON.parse(key);
    return { day, workflow, ...summary(workflow, entries) };
  }).sort((a, b) => a.day.localeCompare(b.day) || a.workflow.localeCompare(b.workflow));
  // The recorded-profile table: the same measures per UTC day, workflow and profile; no profile evidence is `unknown`.
  const profiles = [...byProfile].map(([key, entries]) => {
    const [day, workflow, profile] = JSON.parse(key);
    const { runs, passed, wallMs, usd, input, cached, nonCached, output } = summary(workflow, entries);
    return { day, workflow, profile, runs, passed, wallMs, usd, input, cached, nonCached, output };
  }).sort((a, b) => a.day.localeCompare(b.day) || a.workflow.localeCompare(b.workflow) || a.profile.localeCompare(b.profile));
  const steps = [...bindings].map(([k, runs]) => { const [day, workflow, step, provider, model, effort] = JSON.parse(k); return { day, workflow, step, provider, model, effort, runs }; }).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
  const caching = [...cache.values()].map(({ toolCalls, ...c }) => ({ ...c, share: c.input ? Number((c.cacheRead / c.input).toFixed(4)) : null, toolCalls: metric(toolCalls, true) }))
    .sort((a, b) => a.workflow.localeCompare(b.workflow) || (b.step === ALL_STEPS) - (a.step === ALL_STEPS) || a.step.localeCompare(b.step, 'en', { numeric: true }));
  const byName = (a, b) => (a.release === UNRECORDED) - (b.release === UNRECORDED) || a.release.localeCompare(b.release, 'en', { numeric: true });
  const releases = [...byRelease.values()].sort(byName);
  const conflictsByRelease = [...conflicts].map(([release, runs]) => ({ release, runs })).sort(byName);
  return { first, last: end, missing: content === null, notReported, unreadableLines, sleepUnknown, rows, steps, caching, releases, conflictsByRelease, profiles,
    ...(ledger && { receipts: { builds: fromReceipts, ...(ledger.unavailable && { unavailable: ledger.unavailable }) } }) };
}

const dayOf = (at) => (typeof at === 'string' && Number.isFinite(Date.parse(at)) ? new Date(at).toISOString().slice(0, 10) : null);

function releaseRow(byRelease, release) {
  if (!byRelease.has(release)) byRelease.set(release, { release, builds: 0, passed: 0, passedFirstTime: 0, paused: 0, blocked: 0, interrupted: 0, fastLaneStops: 0, notApplicable: 0,
    causes: { harness: 0, provider: 0, task: 0, unclassified: 0 }, taskCauses: Object.fromEntries(TASK_CAUSES.map((c) => [c, 0])), notRecorded: 0, selftest: { passed: 0, probeBlocks: 0, other: 0 } });
  return byRelease.get(release);
}

// Counts one build in its release's row, by the same rules for a run record and a receipt.
function countBuild(row, { verdict, cause, fastLaneStop, notApplicable, firstTime }) {
  // A fast-lane stop is planned (the task goes on by the full route) and a run stopped from outside is no result: each is
  // counted apart and left out of builds, so neither can lower the release's pass rate.
  if (fastLaneStop) { row.fastLaneStops++; return; }
  if (cause === 'interrupted') { row.interrupted++; return; }
  row.builds++;
  // A build on a release that declares checks: none is counted apart rather than as a pass: no check ran, so its
  // checks evidence cannot be claimed. A paused or blocked build keeps its own count.
  if (verdict === 'paused') row.paused++;
  else if (verdict !== 'passed') {
    row.blocked++;
    if (TASK_CAUSES.includes(cause)) { row.causes.task++; row.taskCauses[cause]++; }
    else if (OTHER_CAUSES.includes(cause)) row.causes[cause]++;
    else row.notRecorded++;
  } else if (notApplicable) row.notApplicable++;
  else { row.passed++; if (firstTime) row.passedFirstTime++; }
}

const ALL_STEPS = '(all steps)';
const UNRECORDED = '(unrecorded)';
const UNKNOWN_PROFILE = 'unknown';

// The profile ids the journal's host launch lines name, by full run id.
function launchProfiles(content) {
  const found = new Map();
  for (const { row } of runJournalRows(content)) {
    if (typeof row?.run === 'string' && typeof row.profile?.id === 'string' && row.profile.id) found.set(row.run, [...(found.get(row.run) ?? []), row.profile.id]);
  }
  return found;
}

// The provider profile a run was admitted on (DH-1170): the one id its record, its provenance and its host launch lines agree on.
// No evidence, or two ids, is unknown: a profile is never guessed.
function profileOf(run, record, launched) {
  const named = [record.profile?.id, record.provenance?.profile?.id, ...(launched.get(run) ?? [])].filter((id) => typeof id === 'string' && id);
  return new Set(named).size === 1 ? named[0] : UNKNOWN_PROFILE;
}

// The completed review (task) or draft (groom) round a run reached; null for other workflows or when none completed.
export function rounds(workflow, record) {
  const prefix = workflow === 'hornbook-task' ? 'review' : workflow === 'hornbook-groom' ? 'draft' : null;
  if (!prefix) return null;
  const ns = Object.entries(record.nodes && typeof record.nodes === 'object' ? record.nodes : {}).filter(([n, s]) => s === 'completed' && new RegExp(`^${prefix}-r\\d+$`).test(n)).map(([n]) => Number(n.match(/\d+$/)[0]));
  return ns.length ? Math.max(...ns) : null;
}

// A passed run; a task or groom run is first time only with one completed round. Shared by the day rows, the release rows and metrics.
export const firstTimeRound = (workflow, verdict, round) => verdict === 'passed' && (!['hornbook-task', 'hornbook-groom'].includes(workflow) || round === 1);
export const firstTime = (workflow, { record, verdict }) => firstTimeRound(workflow, verdict, rounds(workflow, record));

// The problem lines of a record, empty when the record has none.
const problemsOf = (record) => (Array.isArray(record?.problems) ? record.problems : []).filter((p) => typeof p === 'string');
const objectOf = (value) => (value && typeof value === 'object' ? value : {});
const PROVIDER_WORDINGS = ['failed: provider reported ', "failed: the provider's configuration must be fixed", "failed: the provider's usage or credit limit"];

const nodeErrorTexts = (record) => Object.values(objectOf(record?.nodeErrors)).filter((e) => typeof e === 'string');
export const isUsageLimit = (record) => nodeErrorTexts(record).some((e) => /usage or credit limit|exceeded your current quota/i.test(e));
// DH-3016: a provider or a Git host that could not be reached, in the words of the failed step or of git itself. A check's
// output may quote a lost connection, so a bare network word never counts, nor a provider text inside a Bash step's error.
// shortcut: knows Claude's and git's texts only, so another provider's outage stays unclassified; add its text once a record holds one.
const UNREACHABLE = [/^(?!Bash node ).*failed: provider reported [^:]+: (?:API Error: )?(?:Can't reach the API server|Unable to connect to API|Connection error)/,
  /exited 128: fatal: unable to access '[^']*': (?:Could not resolve host|Failed to connect to|Connection timed out)/];
export const isUnreachable = (record) => !isUsageLimit(record) && nodeErrorTexts(record).some((e) => UNREACHABLE.some((shape) => shape.test(e)));

// Why a blocked build was blocked: harness, provider, task or unclassified. The first matching rule wins. A record made before
// `nodeErrors` existed cannot show a provider failure, so it is classified by the later rules only.
export function blockCause(record) {
  if (Object.values(objectOf(record?.nodeErrors)).some((e) => typeof e === 'string' && PROVIDER_WORDINGS.some((w) => e.includes(w)))) return 'provider';
  const problems = problemsOf(record);
  if (problems.some((p) => /^(?:gate provenance is|checks mismatch:|surface changed in run:)/.test(p) || (p.startsWith('worktree ') && p.includes(' is gone')))) return 'harness';
  if ((Array.isArray(record?.failedChecks) && record.failedChecks.length) || record?.stopped || problems.some((p) => p.startsWith('implement did not finish'))
    || Object.entries(objectOf(record?.nodes)).some(([n, s]) => s === 'failed' && /^(?:implement|implement-result|review-cycle|review-r\d+)$/.test(n))) return 'task';
  return 'unclassified';
}

// The words for why a build did not pass (DH-2863): the five kinds of blockCause's `task`, first match first, then the rest.
const TASK_CAUSES = ['question', 'limit', 'checks', 'findings', 'unfinished'];
const OTHER_CAUSES = ['harness', 'provider', 'unclassified'];
export const STOP_CAUSES = [...TASK_CAUSES, ...OTHER_CAUSES, 'interrupted'];
const isGone = (problem) => problem.startsWith('worktree ') && problem.includes(' is gone');
const REVIEW_PART = /^(?:(?:review|review-head|save-review|fix|fix-check|review-cycle-check)-r\d+|review-cycle|final-gate)$/;
const reviewCompleted = (nodes) => Object.entries(nodes).some(([n, s]) => s === 'completed' && /^review-r\d+$/.test(n));
const failedNodes = (nodes) => Object.keys(nodes).filter((n) => nodes[n] === 'failed');

// The word for a build that did not pass, from its run record; null for one that passed or is paused. A removed worktree
// makes a build `harness` only when nothing else in its record names a reason.
export function stopCause(record, verdict) {
  if (verdict === 'passed' || verdict === 'paused') return null;
  const fastLane = isFastLaneStop(record, verdict);
  if (verdict === 'interrupted' || (!fastLane && isCleanCancel(record, verdict))) return 'interrupted';
  const problems = problemsOf(record).filter((p) => !isGone(p));
  const cause = blockCause({ ...record, problems });
  if (cause !== 'task' && !(fastLane && cause === 'unclassified')) return blockCause(record);
  if (problems.some((p) => p.startsWith('review not started: ') && !p.startsWith('review not started: fast lane check failed;'))) return 'question';
  if (record.stopped) return 'limit';
  if ((Array.isArray(record.failedChecks) && record.failedChecks.length) || record.implementChecks === 'failed'
    || problems.some((p) => /^(?:checks cannot start at |review not started: fast lane check failed;)/.test(p))) return 'checks';
  const nodes = objectOf(record.nodes);
  return reviewCompleted(nodes) && failedNodes(nodes).every((n) => REVIEW_PART.test(n)) ? 'findings' : 'unfinished';
}

// What a run receipt tells of its build. One without the word gives a reason only where its fields and step states leave no
// doubt; an unknown word, from a newer release, is no reason either.
function receiptBuild(receipt) {
  const nodes = Object.fromEntries((Array.isArray(receipt.tokens?.nodes) ? receipt.tokens.nodes : []).map((n) => [n?.node, n?.state]));
  const { verdict } = receipt;
  const failed = failedNodes(nodes);
  const cause = verdict === 'passed' ? null
    : receipt.stopCause !== undefined ? receipt.stopCause
    : receipt.stopped ? 'limit'
    : !failed.length && Object.values(nodes).includes('running') ? 'interrupted'
    // A failed step inside a round can be the provider's, a check's or the fast lane's own stop, so only the cycle itself counts.
    : reviewCompleted(nodes) && failed.includes('review-cycle') && failed.every((n) => n === 'review-cycle' || n === 'final-gate') ? 'findings' : null;
  return { verdict, cause, fastLaneStop: verdict !== 'passed' && receipt.fastLaneStop === true, notApplicable: receipt.checksNotApplicable === true,
    firstTime: firstTimeRound('hornbook-task', verdict, rounds('hornbook-task', { nodes })) };
}

// A selftest run's probe block: blocked as designed, its probe gate failed and nothing else did. Shared by the report and metrics.
export function isProbeBlock(record, verdict) {
  const gates = objectOf(record?.gates);
  return verdict !== 'passed' && verdict !== 'paused' && gates.provenance === 'completed' && (gates['required-check'] === 'failed' || gates['verdict-gate'] === 'failed')
    && problemsOf(record).every((p) => /^gate \S+ is (?:failed|skipped)$/.test(p));
}

// A fast-lane run stopped as designed (DH-2218): blocked, with the gate's check stop as a problem line or its review stop in a
// save-review node's error. Only those texts in those places count, so a record that quotes them elsewhere is no stop.
export function isFastLaneStop(record, verdict) {
  if (verdict === 'passed' || verdict === 'paused' || verdict === 'interrupted') return false;
  return problemsOf(record).some((p) => p.startsWith('review not started: fast lane check failed;'))
    || Object.entries(objectOf(record?.nodeErrors)).some(([n, e]) => /^save-review-r\d+$/.test(n) && typeof e === 'string' && e.includes('GATE FAILED: fast lane stopped by review'));
}

// A build cancelled before anything failed (DH-2835): no failed step, and no cause once the lines a cancel itself can leave are
// set aside: a removed worktree, gates never reached, and reused checks with no final commit to compare their key with.
function isCleanCancel(record, verdict) {
  if (record.status !== 'cancelled' || verdict === 'passed' || verdict === 'paused') return false;
  const nodes = objectOf(record.nodes);
  const problems = problemsOf(record).filter((p) => !/^gate \S+ is (?!failed)/.test(p) && !isGone(p)
    && !(nodes['final-gate'] !== 'completed' && p.startsWith('checks mismatch: the reused checks are for key ')));
  return !Object.values(nodes).includes('failed') && blockCause({ ...record, problems }) === 'unclassified';
}

// A selftest run is passed, a probe block or other.
const selftestKind = (record, verdict) => verdict === 'passed' ? 'passed' : isProbeBlock(record, verdict) ? 'probeBlocks' : 'other';

export function readRunJournal(project) {
  try { return fs.readFileSync(statePath(project, 'runs.jsonl'), 'utf8'); }
  catch (e) { if (e.code !== 'ENOENT') throw e; return null; }
}

// Each item carries its physical line number in runs.jsonl, empty lines counted, as the delivery refusal names it.
// DH-2372: a line starting with zero bytes gives a lost-row item, then the row after the zeros (src/journal-damage.mjs).
export function* runJournalRows(content) {
  let line = 0;
  for (const text of (content ?? '').split('\n')) {
    line++;
    if (text) yield* lineItems(text, line);
  }
}

export function runRecordReader(project) {
  const cache = new Map();
  return (artifacts) => {
    if (typeof artifacts !== 'string') return { status: 'missing' };
    const file = path.resolve(project, artifacts, 'run-record.json');
    try {
      const { dev, ino } = fs.statSync(file, { bigint: true });
      const key = ino ? `${dev}:${ino}` : fs.realpathSync.native(file);
      if (!cache.has(key)) {
        const record = readJson(file);
        cache.set(key, record && typeof record === 'object' && !Array.isArray(record)
          ? { status: 'readable', record } : { status: 'invalid' });
      }
      return cache.get(key);
    } catch (e) {
      return { status: e.code === 'ENOENT' ? 'missing' : 'invalid' };
    }
  };
}

function latestVerdicts(content) {
  const latest = new Map();
  let unreadableLines = 0;
  for (const { row, invalid } of runJournalRows(content)) {
    if (invalid) unreadableLines++;
    if (typeof row?.run === 'string' && row.verdict) latest.set(row.run, row);
  }
  return { latest, unreadableLines };
}

// DH-1503: what runAttribution takes from each run record, by the record's file, with its size and modification time, so
// a record that has not changed is not read again. A missing or torn cache is an empty one; a failed write only loses it.
const ATTRIBUTION_CACHE = 'run-attribution.json';
const attributed = (r) => ({ ...(Object.hasOwn(r, 'run') && { run: r.run }), provenance: { release: r.provenance?.release, profile: { id: r.provenance?.profile?.id } }, profile: { id: r.profile?.id } });

function cachedRecords(project, readRecord) {
  let cached;
  try { cached = readJson(statePath(project, ATTRIBUTION_CACHE)); } catch { /* an empty cache */ }
  if (!cached || typeof cached !== 'object' || Array.isArray(cached)) cached = {};
  const seen = {};
  let changed = false;
  const recordOf = (artifacts) => {
    if (typeof artifacts !== 'string') return null;
    const file = path.resolve(project, artifacts, 'run-record.json');
    if (Object.hasOwn(seen, file)) return seen[file].record;
    let stat;
    try { stat = fs.statSync(file); } catch { return null; }
    const hit = cached[file];
    if (hit?.size === stat.size && hit.mtimeMs === stat.mtimeMs) seen[file] = hit;
    else {
      const { record } = readRecord(artifacts);
      seen[file] = { size: stat.size, mtimeMs: stat.mtimeMs, record: record ? attributed(record) : null };
      changed = true;
    }
    return seen[file].record;
  };
  const save = () => {
    if (!changed && Object.keys(seen).length === Object.keys(cached).length) return;
    try { writeJsonAtomic(statePath(project, ATTRIBUTION_CACHE), seen); } catch { /* the next call reads the records again */ }
  };
  return { recordOf, save };
}

// The release a run started on and the provider profile it was admitted on, by full run id, for the cost page: the one id the
// run's journal lines and its identity-verified run record agree on (a record that names another run is not read). No
// evidence, or two ids, is `unknown`: neither is ever guessed.
export function runAttribution(project, { readRecord = runRecordReader(project) } = {}) {
  const records = cachedRecords(project, readRecord);
  const named = new Map();
  const add = (run, key, id) => {
    if (typeof id !== 'string' || !id) return;
    if (!named.has(run)) named.set(run, { release: new Set(), profile: new Set() });
    named.get(run)[key].add(id);
  };
  for (const { row } of runJournalRows(readRunJournal(project))) {
    if (typeof row?.run !== 'string' || !row.run) continue;
    add(row.run, 'release', row.release);
    add(row.run, 'profile', row.profile?.id);
    const record = records.recordOf(row.artifacts);
    if (record && (!Object.hasOwn(record, 'run') || record.run === row.run)) {
      add(row.run, 'release', record.provenance?.release);
      add(row.run, 'profile', record.profile?.id);
      add(row.run, 'profile', record.provenance?.profile?.id);
    }
  }
  records.save();
  const one = (ids) => (ids.size === 1 ? [...ids][0] : UNKNOWN_PROFILE);
  return new Map([...named].map(([run, { release, profile }]) => [run, { release: one(release), profile: one(profile) }]));
}

export function report(project, options = {}) {
  const content = readRunJournal(project);
  const verdicts = latestVerdicts(content);
  const readRecord = runRecordReader(project);
  const records = new Map();
  for (const entry of verdicts.latest.values()) records.set(entry.run, readRecord(entry.artifacts).record);
  return { ...calculateReport(content, records, options, verdicts), file: stateRel(project, 'runs.jsonl') };
}

const receiptsText = (receipts) => (!receipts ? '' : receipts.unavailable ? `; ${receipts.unavailable}` : `; ${receipts.builds} builds from receipts`);

export function formatReport(r) {
  const cell = (v, runs) => v.value === null ? '–' : `${v.value}${v.count < runs ? ` (${v.count} of ${runs} runs)` : ''}`;
  const lines = [`Runs ${r.first} to ${r.last} UTC; ${r.notReported} not reported; ${r.unreadableLines} unreadable lines${r.missing ? `; ${r.file ?? 'runs.jsonl'} missing` : ''}${receiptsText(r.receipts)}`, 'Day | Workflow | Runs | Passed | Passed first time | Probe blocks | Fast-lane stops | Median wall ms | Median rounds | USD | Input (all) | Cached | Non-cached | Output'];
  for (const x of r.rows) lines.push([x.day, x.workflow, x.runs, x.passed, x.passedFirstTime, x.probeBlocks, x.fastLaneStops, ...['wallMs', 'rounds', 'usd', 'input', 'cached', 'nonCached', 'output'].map(k => cell(x[k], x.runs))].join(' | '));
  // DH-3102: said only where it matters, so a report without such runs stays as it was.
  if (r.sleepUnknown) lines.push(`Sleep not known for ${r.sleepUnknown} of ${r.rows.reduce((n, x) => n + x.runs, 0)} runs: any time the computer slept is still in their wall time`);
  lines.push('', 'Day | Workflow | Step | Provider | Requested model | Effort | Runs');
  for (const x of r.steps) lines.push([x.day, x.workflow, x.step, x.provider ?? '–', x.model ?? '–', x.effort ?? '–', x.runs].join(' | '));
  lines.push('', 'Workflow | Step | Runs | Input (all) | Cache read | Cache write | Cached share | Median tool calls | Steps without counts');
  for (const x of r.caching) {
    const write = x.writeReported ? `${x.cacheWrite}${x.writeReported < x.steps ? ` (${x.writeReported} of ${x.steps} steps)` : ''}` : '–';
    lines.push([x.workflow, x.step, x.runs, x.steps ? x.input : '–', x.steps ? x.cacheRead : '–', write, x.share === null ? '–' : `${(x.share * 100).toFixed(1)}%`, cell(x.toolCalls, x.runs), x.unknown].join(' | '));
  }
  lines.push('', 'Release | Builds | Passed | Passed first time | Paused | Blocked | Interrupted | Fast-lane stops | Not applicable | Harness | Provider | Question | Checks | Findings | Unfinished | Limit | Unclassified | Not recorded');
  for (const x of r.releases.filter((x) => x.builds || x.interrupted || x.fastLaneStops)) lines.push([x.release, x.builds, x.passed, x.passedFirstTime, x.paused, x.blocked, x.interrupted, x.fastLaneStops, x.notApplicable, x.causes.harness, x.causes.provider, ...['question', 'checks', 'findings', 'unfinished', 'limit'].map(k => x.taskCauses[k]), x.causes.unclassified, x.notRecorded].join(' | '));
  lines.push('', 'Release | Passed | Probe blocks | Other');
  for (const x of r.releases.filter((x) => x.selftest.passed + x.selftest.probeBlocks + x.selftest.other)) lines.push([x.release, x.selftest.passed, x.selftest.probeBlocks, x.selftest.other].join(' | '));
  lines.push('', 'Day | Workflow | Profile | Runs | Passed | Median wall ms | USD | Input (all) | Cached | Non-cached | Output');
  for (const x of r.profiles ?? []) lines.push([x.day, x.workflow, x.profile, x.runs, x.passed, ...['wallMs', 'usd', 'input', 'cached', 'nonCached', 'output'].map(k => cell(x[k], x.runs))].join(' | '));
  return lines.join('\n');
}
