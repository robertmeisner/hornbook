// DH-1167: time spent on checks, test files, slot waits, named reruns and workflow steps for hb metrics. It reads only
// retained local evidence: a run's bound artifacts folder (timing.jsonl, checks.json, post-fix and baseline results,
// run-record.json) and the project's own host-check records. Only validated identifiers and numbers leave here.
import fs from 'node:fs';
import path from 'node:path';
import { usdSum } from './costs.mjs';
import { statePath } from './names.mjs';
import { outside, sleepSpans } from './run-wall.mjs';

const SOURCE = 'timing.jsonl, checks.json and run-record.json of each run; host-check records of lane and integration checks';
export const timingCatalogue = {
  'timing.suite.ms': { name: 'Check execution time', definition: 'Elapsed ms of actual check executions, one sample per execution of one configured command, by tier and check; a copied or reused result counts once at its source and an afterFix result that owes the whole suite is its own tier, never a full execution. The value is the median', unit: 'ms', source: SOURCE },
  'timing.build.share': { name: 'Build check share', definition: "Median over builds of the observed primary check execution time as a share of the build's positive recorded wall time; builds without a positive wall time or with unaccounted executions are partial", unit: '%', source: SOURCE },
  'timing.wait.ms': { name: 'Slot admission wait', definition: "Median measured wait of a heavy-check admission by source; an admission whose wait was not measured is eligible but not measured", unit: 'ms', source: SOURCE },
  'timing.rerun.ms': { name: 'Named-test rerun time', definition: 'Elapsed ms of actual reruns of one named test (classification at the head and the claim baseline, and lane reruns alone) by source and observed outcome; the value is the total', unit: 'ms', source: SOURCE },
  'timing.wait.holders': { name: 'Slot holders while builds waited', definition: "Build check waits that found every slot held, by the holder's kind and project value: the number of waits and their total measured wait. A wait counts once with its full wait in each kind and project it names, so the rows of one wait can add up to more than it lasted; the `all` row counts each wait once. A wait recorded before holders were kept is eligible but not measured", unit: 'ms', source: SOURCE },
  'timing.check.busy': { name: 'Machine busy at build check start', definition: 'Median number of slots held besides its own (holders) and of test runs outside a slot (outside) and inside one (inSlots) when a build check was admitted; a check recorded before these figures were kept, or whose figures could not be read, is eligible but not measured', unit: 'count', source: SOURCE },
  'timing.step.ms': { name: 'Workflow step time', definition: 'Recorded wall ms of each named workflow step without the time the computer is recorded to have slept, review rounds and separately identified attempts kept apart; sleep is measured on Linux and WSL only, and a run without that measurement keeps its full step times; the value is the median of observed samples', unit: 'ms', source: SOURCE },
};

// `report` is the short route of a lane check: the named commands of checkTiers.reportOnly.
const TIERS = ['quick', 'full', 'afterFix', 'report'];
const PHASES = ['stop-quick', 'stop-verify', 'verify', 'post-fix', 'final-gate', 'required-check'];
const OUTCOMES = ['passed', 'failed', 'timed-out'];
const WAITS = ['measured', 'timed-out', 'unmeasured'];
// The holder kinds and projects DH-2304 records; anything else reads as unknown, so no other text leaves here.
// shortcut: the kind list is also in heavy-checks.mjs (not exported there); upgrade: export it once that module changes again.
const HOLDER_KINDS = new Set(['build', 'groom', 'rerun', 'conflict', 'lane', 'landing', 'acceptance', 'test-command', 'unknown']);
const PROJECTS = new Set(['this', 'other', 'unknown']);
const NAME = /^[\w.:@+-]{1,80}$/;
const FILE = /^[\w./@+-]{1,200}$/;
const HEX32 = /^[0-9a-f]{32}$/;
const ID = /^[\w:.-]{1,80}$/;
const MAX_LINES = 20000;
const object = (v) => v && typeof v === 'object' && !Array.isArray(v);
const ms = (v) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null);
const text = (v, re) => (typeof v === 'string' && re.test(v) ? v : null);
const label = (v) => (typeof v === 'string' && v.trim() && v.length <= 200 ? v : null);

// A regular file read without following a link out of the bound folder; null when missing or not a plain file.
function plainText(file) {
  try {
    if (!fs.lstatSync(file).isFile()) return undefined;
    return fs.readFileSync(file, 'utf8');
  } catch (e) { return e.code === 'ENOENT' ? null : undefined; }
}
function jsonFile(file) {
  const content = plainText(file);
  if (!content) return content;
  try { return JSON.parse(content); } catch { return undefined; }
}
const numberMap = (value, re, limit = 5000) => {
  const out = {};
  if (!object(value)) return out;
  for (const [key, v] of Object.entries(value).slice(0, limit)) if (re.test(key) && ms(v) !== null) out[key] = v;
  return out;
};

// A wait observation: only a known state with its elapsed time, or the unmeasured state.
function waitOf(value) {
  if (!object(value) || !WAITS.includes(value.state)) return null;
  if (value.state === 'unmeasured') return { state: 'unmeasured', ms: null };
  if (ms(value.ms) === null) return null;
  const heldBy = holdersOf(value.heldBy);
  return { state: value.state, ms: value.ms, ...(heldBy && { heldBy }) };
}
const holdersOf = (list) => (!Array.isArray(list) ? null : list.slice(0, 1000).map((h) => ({
  kind: HOLDER_KINDS.has(h?.kind) ? h.kind : 'unknown', project: PROJECTS.has(h?.project) ? h.project : 'unknown' })));
const count = (v) => (Number.isInteger(v) && v >= 0 ? v : null);
// The machine at a check's admission (DH-2304): undefined before it was recorded, null when it could not be read or is malformed.
function machineOf(row) {
  if (!Object.hasOwn(row, 'machine')) return undefined;
  const m = row.machine, holders = holdersOf(m?.holders), outside = count(m?.suites?.outside), inSlots = count(m?.suites?.inSlots);
  return holders && outside !== null && inSlots !== null ? { holders: holders.length, outside, inSlots } : null;
}

// The check and rerun observations of one run, read from its bound artifacts folder. `gaps` counts what the report cannot
// account for: lines it could not read, a reused copy whose executing snapshot is gone and a legacy entry without a time.
export function readBuildTiming(dir, run) {
  const executions = new Map(), reruns = new Map();
  const gaps = { invalid: 0, replaced: 0, untimed: 0 };
  if (typeof dir !== 'string') return { executions: [], reruns: [], gaps, available: false };
  const content = plainText(path.join(dir, 'timing.jsonl'));
  if (content === undefined) gaps.invalid++;
  for (const line of (content ?? '').split('\n').slice(0, MAX_LINES)) {
    if (!line.trim()) continue;
    let row;
    try { row = JSON.parse(line); } catch { gaps.invalid++; continue; }
    const id = text(row?.id, ID);
    if (row?.v !== 1 || !id || ms(row.durationMs) === null || (row.run != null && row.run !== run)) { gaps.invalid++; continue; }
    const check = text(row.check, NAME);
    if (row.kind === 'check' && check && TIERS.includes(row.tier) && PHASES.includes(row.phase)) {
      const files = numberMap(row.files, FILE), sub = numberMap(row.sub, FILE);
      executions.set(id, { id, phase: row.phase, tier: row.tier, check, durationMs: row.durationMs, owes: row.owesSuite === true, wait: waitOf(row.wait), machine: machineOf(row), files, sub,
        ids: Array.isArray(row.ids) ? row.ids.filter((x) => text(x, FILE)).slice(0, 5000) : [], legacy: false });
    } else if (row.kind === 'rerun' && ['head', 'baseline'].includes(row.source) && OUTCOMES.includes(row.outcome)) {
      reruns.set(id, { id, source: row.source, outcome: row.outcome, durationMs: row.durationMs });
    } else gaps.invalid++;
  }
  // Legacy evidence: a snapshot of checks.json is replaced by the next phase, so only what it still holds can be counted.
  const snapshots = [path.join(dir, 'checks.json')];
  try { for (const n of fs.readdirSync(path.join(dir, 'post-fix')).filter((f) => /^\d+$/.test(f))) snapshots.push(path.join(dir, 'post-fix', n, 'checks.json')); } catch { /* no fix rounds */ }
  const reusedCopies = [];
  for (const file of snapshots) {
    const list = jsonFile(file);
    if (list === undefined) { gaps.invalid++; continue; }
    if (!Array.isArray(list)) continue;
    for (const e of list) {
      if (!object(e)) continue;
      if (e.reused === true) { reusedCopies.push(e); continue; }
      const id = text(e.executionId, ID);
      const check = text(e.name, NAME), step = e.step;
      if (id && executions.has(id)) continue;
      if (!check || typeof step !== 'string') continue;
      if (ms(e.durationMs) === null) { gaps.untimed++; continue; }
      const phase = step === 'implement' ? 'stop-quick' : PHASES.includes(step) ? step : null;
      // The tier of a legacy entry is only known where the entry says it: the quick step, the owed marker or the final gate.
      const tier = step === 'implement' ? 'quick' : e.wholeSuiteOwed === true ? 'afterFix' : step === 'final-gate' ? 'full' : null;
      const key = id ?? `legacy\0${step}\0${check}\0${e.head}\0${e.durationMs}`;
      if (phase && !executions.has(key)) executions.set(key, { id: key, phase, tier, check, durationMs: e.durationMs, owes: e.wholeSuiteOwed === true, wait: null, files: numberMap(e.fileMs, FILE), sub: {}, ids: [], legacy: true });
    }
  }
  // A reused copy is no execution; it only shows a gap when the execution it copied is not retained anywhere.
  for (const e of reusedCopies) {
    const id = text(e.executionId, ID);
    if (!id || !executions.has(id)) gaps.replaced++;
  }
  const baseline = jsonFile(path.join(dir, 'baseline', 'results.json'));
  if (object(baseline) && Array.isArray(baseline.identities)) {
    baseline.identities.forEach((x, i) => {
      const id = text(x?.executionId, ID);
      if (id && reruns.has(id)) return;
      if (ms(x?.durationMs) === null) { gaps.untimed++; return; }
      const key = id ?? `legacy\0baseline\0${baseline.key}\0${i}`;
      reruns.set(key, { id: key, source: 'baseline', outcome: x.timedOut ? 'timed-out' : x.exitCode === 0 ? 'passed' : 'failed', durationMs: x.durationMs });
    });
  }
  const classification = jsonFile(path.join(dir, 'classification', 'results.json'));
  if (object(classification) && Array.isArray(classification.evidence)) {
    for (const x of classification.evidence) {
      if (!object(x?.isolated)) continue;
      const id = text(x.isolated.executionId, ID);
      if (id && reruns.has(id)) continue;
      gaps.untimed++;
    }
  }
  return { executions: [...executions.values()], reruns: [...reruns.values()], gaps, available: true };
}

// Host checks of lanes and integrations: each record the host kept under integration/host-checks/<run>/<id>.json that names
// its own timing. A record without one (written before this change) has no day, release or tier and is only counted.
export function readHostTiming(project, { timestamp }) {
  const checks = [];
  const gaps = { legacy: 0, invalid: 0 };
  const root = statePath(project, 'integration/host-checks');
  let runs = [];
  try { runs = fs.readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory() && /^[\w-]+$/.test(d.name)).map((d) => d.name).sort(); } catch { return { checks, gaps }; }
  for (const run of runs) {
    const folder = path.join(root, run);
    let names = [];
    try { names = fs.readdirSync(folder).filter((n) => /^[0-9a-f]{32}\.json$/.test(n)).sort(); } catch { gaps.invalid++; continue; }
    for (const name of names) {
      const record = jsonFile(path.join(folder, name));
      if (record === undefined) { gaps.invalid++; continue; }
      // Setup records and other files have no check name.
      if (!object(record) || typeof record.name !== 'string' || !Number.isInteger(record.exitCode)) continue;
      const t = record.timing;
      const at = timestamp(t?.at), id = text(t?.id, HEX32), release = label(t?.release);
      if (!id || at === null || !['lane', 'integration'].includes(t?.source) || !TIERS.includes(t?.tier) || ms(record.durationMs) === null) {
        if (t === undefined) gaps.legacy++; else gaps.invalid++;
        continue;
      }
      const check = text(record.name, NAME);
      if (!check) { gaps.invalid++; continue; }
      let files = {}, sub = {}, ids = [];
      const results = text(t.results, /^results-[0-9a-f]{16}\.json$/);
      if (results) {
        const list = jsonFile(path.join(folder, results));
        ids = Array.isArray(list) ? list.map((x) => x?.id).filter((x) => text(x, FILE)).slice(0, 5000) : [];
        const rows = jsonFile(path.join(folder, `${results.slice(0, -5)}-durations.json`));
        if (Array.isArray(rows)) for (const x of rows) if (x?.nesting === 0 && text(x.file, FILE) && ms(x.durationMs) !== null) sub[x.file] = (sub[x.file] ?? 0) + x.durationMs;
      }
      const reruns = (Array.isArray(record.reruns) ? record.reruns : []).filter((x) => text(x?.id, HEX32) && OUTCOMES.includes(x.outcome) && ms(x.durationMs) !== null)
        .map((x) => ({ id: x.id, source: 'lane', outcome: x.outcome, durationMs: x.durationMs }));
      checks.push({ id, source: t.source, at, release, tier: t.tier, check, durationMs: record.durationMs, wait: waitOf(t.wait), files, sub, ids, reruns });
    }
  }
  return { checks, gaps };
}

// The timed steps of one run: stepTimings where the record has them, else the legacy stepUsage duration. `nodes` is the run's
// outermost accounted nodes (runUsage); a step takes the tokens and USD of the one entry of its ID, and a node timed more than
// once cannot be matched to one entry, so its usage stays unknown. `sleeps` is the recorded sleep to leave out; the run pages
// of hb ui pass none and show the times as Archon measured them.
export function readStepTiming(record, nodes, sleeps) {
  const spans = sleepSpans(sleeps);
  const awake = (startedAt, durationMs) => { const from = Date.parse(startedAt); return Number.isFinite(from) ? outside([from, from + durationMs], spans) : durationMs; };
  const out = [];
  const seen = new Set();
  for (const t of Array.isArray(record.stepTimings) ? record.stepTimings : []) {
    const node = text(t?.node, ID), key = `${t?.node}\0${t?.attempt ?? t?.startedAt ?? ''}`;
    if (!node || ms(t.durationMs) === null || seen.has(key)) continue;
    seen.add(key);
    out.push({ node, durationMs: awake(t.startedAt, t.durationMs), state: typeof t.state === 'string' ? t.state : null });
  }
  const timed = new Set(out.map((x) => x.node));
  for (const [node, u] of Object.entries(object(record.stepUsage) ? record.stepUsage : {})) {
    if (text(node, ID) && !timed.has(node) && ms(u?.durationMs) !== null) out.push({ node, durationMs: awake(u.at, u.durationMs), state: 'completed' });
  }
  const counts = new Map();
  for (const x of out) counts.set(x.node, (counts.get(x.node) ?? 0) + 1);
  return out.map((x) => {
    const matches = (nodes ?? []).filter((n) => n.node === x.node);
    const n = counts.get(x.node) === 1 && matches.length === 1 ? matches[0] : null;
    return { ...x, usage: n ? { input: n.input, cacheRead: n.cacheRead, output: n.output, usd: n.usd } : null };
  });
}

const median = (v) => { const s = [...v].sort((a, b) => a - b), m = s.length >> 1; return s.length ? (s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2) : null; };
const sum = (v) => v.reduce((a, b) => a + b, 0);
const spread = (v) => ({ medianMs: median(v), minMs: v.length ? Math.min(...v) : null, maxMs: v.length ? Math.max(...v) : null });
const percent = (a, b) => Math.round(a / b * 1000) / 10;
const orderKeys = (a, b) => (a === b ? 0 : a === null ? 1 : b === null ? -1 : a < b ? -1 : 1);
// Adds v to the list under key in place: copying the list for every added item made a large report quadratic (DH-1923).
const addTo = (map, key, v) => { const list = map.get(key); if (list) list.push(v); else map.set(key, [v]); };
const sortBy = (list, ...fns) => list.sort((a, b) => { for (const f of fns) { const r = orderKeys(f(a), f(b)); if (r) return r; } return 0; });

// The same window, grouping and release attribution as the run counts: a build or step follows its run's start and starting
// release, a host check its own finish time and pinned release.
export function computeTiming(sources, [since, until], by, { groupKeyOf, groupDimensionsOf }) {
  const runs = sources.runs.filter((r) => since <= r.startedAt && r.startedAt < until);
  const host = (sources.hostTiming?.checks ?? []).filter((c) => since <= c.at && c.at < until);
  const gaps = { build: sum(runs.map((r) => sum(Object.values(r.timing.gaps)))), host: (sources.hostTiming?.gaps.legacy ?? 0) + (sources.hostTiming?.gaps.invalid ?? 0) };
  const holder = (item) => ({ startedAt: item.at ?? item.startedAt, release: item.release });
  const scopeOf = (item) => (by ? groupKeyOf(holder(item)) : undefined);
  const scopes = (items) => {
    const keys = [...new Set(items.map(scopeOf))].filter((k) => k !== undefined);
    sortBy(keys, (k) => k);
    return [[{}, items], ...keys.map((k) => [groupDimensionsOf(k), items.filter((i) => scopeOf(i) === k)])];
  };
  // One observation per actual execution: builds and host checks together.
  const checks = [
    ...runs.flatMap((r) => r.timing.executions.map((e) => ({ ...e, source: 'build', startedAt: r.startedAt, release: r.release }))),
    ...host.map((c) => ({ ...c, startedAt: c.at })),
  ];
  const suite = [];
  const cohorts = new Map();
  for (const c of checks.filter((x) => x.tier)) {
    const key = `${c.tier}\0${c.check}`;
    addTo(cohorts, key, c);
  }
  for (const key of [...cohorts.keys()].sort()) {
    const [tier, check] = key.split('\0');
    for (const [dimensions, items] of scopes(cohorts.get(key))) {
      const sources_ = { build: 0, lane: 0, integration: 0 };
      for (const i of items) sources_[i.source]++;
      suite.push({ tier, check, dimensions, samples: items.length, totalMs: sum(items.map(i => i.durationMs)), ...spread(items.map((i) => i.durationMs)), sources: sources_ });
    }
  }
  const buildGap = gaps.build > 0;
  const builds = runs.filter((r) => r.timing.available && (r.timing.executions.length || r.timing.reruns.length)).map((r) => {
    const primary = r.timing.executions.filter((e) => e.tier || e.legacy === false);
    const phases = {};
    for (const e of primary) phases[e.phase] = (phases[e.phase] ?? 0) + e.durationMs;
    const checkMs = sum(primary.map((e) => e.durationMs));
    const unaccounted = sum(Object.values(r.timing.gaps));
    const waits = r.timing.executions.map((e) => e.wait).filter((w) => w && w.ms !== null);
    return { run: r.run, workflow: r.workflow, task: r.task ?? null, release: r.release,
      wallMs: r.wallMs, checkMs, sharePercent: r.wallMs ? percent(checkMs, r.wallMs) : null, phases, executions: primary.length, unaccounted,
      waitMs: sum(waits.map((w) => w.ms)), rerunMs: sum(r.timing.reruns.map((x) => x.durationMs)),
      coverage: r.wallMs && !unaccounted ? 'complete' : 'partial' };
  });
  const phases = [];
  for (const [dimensions, items] of scopes(runs)) {
    const byPhase = new Map();
    for (const r of items) for (const e of r.timing.executions) addTo(byPhase, `${e.phase}\0${e.tier ?? ''}`, e.durationMs);
    for (const key of [...byPhase.keys()].sort()) {
      const [phase, tier] = key.split('\0');
      phases.push({ phase, tier: tier || null, dimensions, executions: byPhase.get(key).length, totalMs: sum(byPhase.get(key)), medianMs: median(byPhase.get(key)) });
    }
  }
  // Test files: each execution names a file once, timed by the gate reporter, by the durations sidecar's partial subtotal, or only by identity.
  const fileObs = [];
  for (const c of checks.filter((x) => x.tier)) {
    const seen = new Set();
    for (const [file, value] of Object.entries(c.files)) { seen.add(file); fileObs.push({ tier: c.tier, source: 'reporter', file, value, startedAt: c.startedAt, release: c.release }); }
    for (const [file, value] of Object.entries(c.sub)) if (!seen.has(file)) { seen.add(file); fileObs.push({ tier: c.tier, source: 'sidecar-subtotal', file, value, startedAt: c.startedAt, release: c.release }); }
    for (const file of c.ids) if (!seen.has(file)) { seen.add(file); fileObs.push({ tier: c.tier, source: 'status-only', file, value: null, startedAt: c.startedAt, release: c.release }); }
  }
  const files = [];
  const FILE_LIMIT = 50;
  const fileCohorts = new Map();
  for (const o of fileObs) addTo(fileCohorts, `${o.tier}\0${o.source}`, o);
  for (const key of [...fileCohorts.keys()].sort()) {
    const [tier, source] = key.split('\0');
    const byFile = new Map();
    for (const o of fileCohorts.get(key)) addTo(byFile, o.file, o);
    const ranked = [...byFile].map(([file, list]) => {
      const timed = list.filter((o) => o.value !== null).map((o) => o.value);
      const trend = by ? scopes(list).slice(1).map(([dimensions, items]) => ({ dimensions, samples: items.length, medianMs: median(items.filter((o) => o.value !== null).map((o) => o.value)) })) : [];
      return { tier, source, file, partial: source === 'sidecar-subtotal', samples: list.length, timedSamples: timed.length, medianMs: median(timed), trend };
    });
    sortBy(ranked, (f) => (f.medianMs === null ? null : -f.medianMs), (f) => f.file);
    for (const f of ranked.slice(0, FILE_LIMIT)) files.push({ ...f, omitted: ranked.length - FILE_LIMIT > 0 ? ranked.length - FILE_LIMIT : 0 });
  }
  // Slot waits per admission: eligible when the holder reported one, measured when it also reported an elapsed time.
  const waits = [];
  for (const source of ['build', 'lane', 'integration']) {
    for (const [dimensions, items] of scopes(checks.filter((c) => c.source === source && c.wait))) {
      const measured = items.filter((c) => c.wait.ms !== null).map((c) => c.wait.ms);
      waits.push({ source, dimensions, eligible: items.length, measured: measured.length, totalMs: sum(measured), medianMs: median(measured) });
    }
  }
  // Who held the slots while a build check waited (DH-2304). An entry with a `machine` key is new: its wait without holders
  // found a free slot and is no holder wait. An older entry's wait is eligible but not recorded.
  const holders = [];
  const holderWaits = checks.filter((c) => c.source === 'build' && c.wait?.ms != null && (c.wait.heldBy || c.machine === undefined));
  for (const [dimensions, items] of scopes(holderWaits)) {
    if (!items.length) continue;
    const recorded = items.filter((c) => c.wait.heldBy);
    const eligible = items.length, notRecorded = eligible - recorded.length;
    const byHolder = new Map();
    for (const c of recorded) for (const key of new Set(c.wait.heldBy.map((h) => `${h.kind}\0${h.project}`))) addTo(byHolder, key, c.wait.ms);
    holders.push({ kind: 'all', project: 'all', dimensions, waits: recorded.length, totalMs: sum(recorded.map((c) => c.wait.ms)), eligible, notRecorded });
    for (const key of [...byHolder.keys()].sort()) {
      const [kind, project] = key.split('\0');
      holders.push({ kind, project, dimensions, waits: byHolder.get(key).length, totalMs: sum(byHolder.get(key)), eligible, notRecorded });
    }
  }
  // Other held slots and test runs at each build check's admission; an older entry or an unreadable snapshot is not measured.
  const busy = [];
  for (const [dimensions, items] of scopes(checks.filter((c) => c.source === 'build'))) {
    if (!items.length) continue;
    const seen = items.map((c) => c.machine).filter(Boolean);
    busy.push({ dimensions, eligible: items.length, measured: seen.length,
      holders: median(seen.map((m) => m.holders)), outside: median(seen.map((m) => m.outside)), inSlots: median(seen.map((m) => m.inSlots)) });
  }
  // Named reruns, each actual one once, by source and observed outcome.
  const rerunObs = [
    ...runs.flatMap((r) => r.timing.reruns.map((x) => ({ ...x, startedAt: r.startedAt, release: r.release }))),
    ...host.flatMap((c) => c.reruns.map((x) => ({ ...x, startedAt: c.at, release: c.release }))),
  ];
  const reruns = [];
  for (const [dimensions, items] of scopes(rerunObs)) {
    for (const source of ['head', 'baseline', 'lane']) for (const outcome of OUTCOMES) {
      const list = items.filter((x) => x.source === source && x.outcome === outcome).map((x) => x.durationMs);
      if (list.length) reruns.push({ source, outcome, dimensions, count: list.length, totalMs: sum(list), medianMs: median(list) });
    }
  }
  // Workflow steps: wall time and its share of the run's positive wall time, with the usage matched to the same step.
  const stepObs = runs.flatMap((r) => r.steps.map((s) => ({ ...s, workflow: r.workflow, wallMs: r.wallMs, startedAt: r.startedAt, release: r.release })));
  const steps = [];
  const byStep = new Map();
  for (const o of stepObs) addTo(byStep, `${o.workflow}\0${o.node}`, o);
  for (const key of [...byStep.keys()].sort((a, b) => a.localeCompare(b, 'en', { numeric: true }))) {
    const [workflow, node] = key.split('\0');
    for (const [dimensions, items] of scopes(byStep.get(key))) {
      const shares = items.filter((o) => o.wallMs > 0).map((o) => percent(o.durationMs, o.wallMs));
      const field = (name) => {
        const known = items.filter((o) => o.usage && o.usage[name] !== null).map((o) => o.usage[name]);
        return { value: known.length ? (name === 'usd' ? usdSum(known) : sum(known)) : null, known: known.length, eligible: items.length };
      };
      steps.push({ workflow, node, dimensions, samples: items.length, ...spread(items.map((o) => o.durationMs)), shareSamples: shares.length, medianSharePercent: median(shares),
        usage: { input: field('input'), cacheRead: field('cacheRead'), output: field('output'), usd: field('usd') } });
    }
  }
  return { suite, phases, builds, files, waits, holders, busy, reruns, steps, gaps, buildGap, hostTimed: host.length };
}

// Catalogue rows of the headline measures, in the shape of the other measures.
export function timingRows({ suite, builds, waits, holders = [], busy = [], reruns, steps, gaps }) {
  const coverage = (n, partial) => (!n ? 'unavailable' : partial ? 'partial' : 'complete');
  const partial = gaps.build > 0 || gaps.host > 0;
  const rows = [];
  for (const s of suite) rows.push({ measureId: 'timing.suite.ms', dimensions: { tier: s.tier, check: s.check, ...s.dimensions }, value: s.medianMs, sampleSize: s.samples, eligibleCount: partial ? null : s.samples, sourceCoverage: coverage(s.samples, partial) });
  const shares = builds.filter((b) => b.sharePercent !== null);
  if (builds.length) rows.push({ measureId: 'timing.build.share', dimensions: {}, value: median(shares.map((b) => b.sharePercent)), sampleSize: shares.length, eligibleCount: builds.length, sourceCoverage: coverage(shares.length, shares.length < builds.length || builds.some((b) => b.coverage === 'partial')) });
  for (const w of waits) rows.push({ measureId: 'timing.wait.ms', dimensions: { source: w.source, ...w.dimensions }, value: w.medianMs, sampleSize: w.measured, eligibleCount: w.eligible, sourceCoverage: coverage(w.measured, w.measured < w.eligible) });
  for (const h of holders) {
    const part = h.notRecorded > 0 || gaps.build > 0;
    rows.push({ measureId: 'timing.wait.holders', dimensions: { kind: h.kind, project: h.project, ...h.dimensions }, value: h.totalMs, sampleSize: h.waits,
      eligibleCount: h.kind === 'all' ? h.eligible : part ? null : h.waits, sourceCoverage: coverage(h.waits, part) });
  }
  for (const b of busy) for (const figure of ['holders', 'outside', 'inSlots']) {
    rows.push({ measureId: 'timing.check.busy', dimensions: { figure, ...b.dimensions }, value: b[figure], sampleSize: b.measured, eligibleCount: b.eligible,
      sourceCoverage: coverage(b.measured, b.measured < b.eligible || gaps.build > 0) });
  }
  for (const r of reruns) rows.push({ measureId: 'timing.rerun.ms', dimensions: { source: r.source, outcome: r.outcome, ...r.dimensions }, value: r.totalMs, sampleSize: r.count, eligibleCount: partial ? null : r.count, sourceCoverage: coverage(r.count, partial) });
  for (const s of steps) rows.push({ measureId: 'timing.step.ms', dimensions: { workflow: s.workflow, node: s.node, ...s.dimensions }, value: s.medianMs, sampleSize: s.samples, eligibleCount: gaps.build > 0 ? null : s.samples, sourceCoverage: coverage(s.samples, gaps.build > 0) });
  return rows;
}

// Text tables of one window's timing, every figure copied from the same object the JSON carries.
export function formatTiming(t, textLabel) {
  const na = (v) => (v === null || v === undefined ? 'unavailable' : String(v));
  const bucket = (d) => (Object.hasOwn(d, 'release') ? `release ${textLabel(d.release ?? 'unattributed')}` : d.since ? `${d.since} to ${d.until}` : 'all');
  const lines = [];
  const table = (title, head, rows) => { if (rows.length) lines.push(title, head, ...rows.map((r) => r.join(' | '))); };
  table('Check execution time', 'Tier | Check | Scope | Samples | Median ms | Min ms | Max ms | Build | Lane | Integration | Total ms',
    t.suite.map((s) => [s.tier, textLabel(s.check), bucket(s.dimensions), s.samples, na(s.medianMs), na(s.minMs), na(s.maxMs), s.sources.build, s.sources.lane, s.sources.integration, s.totalMs]));
  table('Build phases', 'Phase | Tier | Scope | Executions | Total ms | Median ms',
    t.phases.map((p) => [p.phase, p.tier ?? 'unavailable', bucket(p.dimensions), p.executions, p.totalMs, na(p.medianMs)]));
  table('Build check time', 'Run | Workflow | Task | Release | Wall ms | Check ms | Share % | Executions | Wait ms | Rerun ms | Unaccounted | Coverage',
    t.builds.map((b) => [textLabel(b.run), textLabel(b.workflow), textLabel(b.task ?? 'unattributed'), textLabel(b.release ?? 'unattributed'), na(b.wallMs), b.checkMs, na(b.sharePercent), b.executions, b.waitMs, b.rerunMs, b.unaccounted, b.coverage]));
  table('Test files', 'Tier | Source | File | Samples | Timed samples | Median ms | Partial | Omitted | Trend',
    t.files.map((f) => [f.tier, f.source, textLabel(f.file), f.samples, f.timedSamples, na(f.medianMs), f.partial, f.omitted,
      f.trend.length ? f.trend.map((x) => `${bucket(x.dimensions)}: ${na(x.medianMs)}`).join('; ') : '–']));
  table('Slot admission waits', 'Source | Scope | Eligible | Measured | Total ms | Median ms',
    t.waits.map((w) => [w.source, bucket(w.dimensions), w.eligible, w.measured, w.totalMs, na(w.medianMs)]));
  table('Slot holders while builds waited', 'Kind | Project | Scope | Waits | Total wait ms | Not recorded',
    (t.holders ?? []).map((h) => [h.kind, h.project, bucket(h.dimensions), h.waits, h.totalMs, h.notRecorded]));
  table('Machine at build check start', 'Scope | Checks | Measured | Median holders | Median runs outside | Median runs in slots',
    (t.busy ?? []).map((b) => [bucket(b.dimensions), b.eligible, b.measured, na(b.holders), na(b.outside), na(b.inSlots)]));
  table('Named-test reruns', 'Source | Outcome | Scope | Count | Total ms | Median ms',
    t.reruns.map((r) => [r.source, r.outcome, bucket(r.dimensions), r.count, r.totalMs, na(r.medianMs)]));
  const usage = (u) => (u.known ? `${u.value} (${u.known} of ${u.eligible})` : `unavailable (0 of ${u.eligible})`);
  table('Workflow step time', 'Workflow | Step | Scope | Samples | Median ms | Min ms | Max ms | Median share % | Share samples | Input | Cache reads | Output | USD',
    t.steps.map((s) => [textLabel(s.workflow), textLabel(s.node), bucket(s.dimensions), s.samples, na(s.medianMs), na(s.minMs), na(s.maxMs), na(s.medianSharePercent), s.shareSamples,
      usage(s.usage.input), usage(s.usage.cacheRead), usage(s.usage.output), usage(s.usage.usd)]));
  if (t.gaps.build || t.gaps.host) lines.push(`Timing gaps | build evidence ${t.gaps.build} | host records ${t.gaps.host}`);
  return lines;
}
