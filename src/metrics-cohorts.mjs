// Model cohorts for `hb metrics` (DH-1176). A run's cohort is the provider, model, class and effort of each AI step its
// starting release maps for its workflow; ordinary measures are computed once per cohort, never pooled across cohorts, and
// the named views set cohorts side by side on purpose. Reads only: retained releases, run records and the pinned ledger.
import fs from 'node:fs';
import path from 'node:path';
import { SIZE_CLASSES, taskSize } from '../components/backlog/lib/format.mjs';
import { launchedText, rewriteEffort } from './run-effort.mjs';
import { usdSum } from './costs.mjs';
import { DAY, REPORT_SCHEMA, countWindow, floorDiv, iso, timestamp } from './metrics.mjs';
import { LATER_FIX_MEASURES, repairLinks } from './metrics-later-fixes.mjs';
import { qualityRows } from './metrics-quality.mjs';
import { mayFallIn } from './metrics-reliability.mjs';
import { MODEL_CLASSES, modelClassOf, readProjectModelClasses } from './model-classes.mjs';
import { parseNodes, providerProfileFacts } from './models.mjs';
import { workflowFile } from './names.mjs';
import { supportsSelection, variantText } from './provider-profiles.mjs';
import { releasePath } from './project.mjs';
import { firstTimeRound } from './runs.mjs';
import { bareFileName, sha256 } from './util.mjs';
import { parseDefinition } from './workflow-definitions.mjs';

export const SPECIAL_COHORTS = ['unknown', 'mixed', 'none'];
export const VIEWS = ['effort-ladder', 'class-ladder', 'provider'];
const BUILD = 'hornbook-task';
const label = (value) => (typeof value === 'string' && value.trim() ? value : null);
const object = (value) => value && typeof value === 'object' && !Array.isArray(value);
export const stepOf = (node) => node.replace(/-r\d+$/, '').replace(/-fresh$/, '');

// What each catalogue measure observes: a run, a step of a run, a task (its ledger history), a reviewer step's receipts
// (each in the cohort of its own run), or no model work at all.
const TASK_MEASURES = new Set(['quality.recheck_receipts', 'quality.findings', 'quality.owner_rejections', 'quality.returns', ...LATER_FIX_MEASURES]);
export function observedKind(id) {
  if (id.startsWith('flow.') || TASK_MEASURES.has(id)) return 'task';
  if (id === 'quality.lane_failures' || id.startsWith('landing.')) return 'none';
  if (id === 'quality.reviewer_findings') return 'reviewer';
  return id.startsWith('step.') || id.startsWith('model.') || id === 'timing.step.ms' ? 'step' : 'run';
}

// Read each retained release once. Verify its roster only if a run selected a profile.
function readMapping(project, release, cache) {
  if (cache.has(release)) return cache.get(release);
  let mapping = null;
  try {
    if (bareFileName(release)) {
      const dir = releasePath(project, release);
      const retained = JSON.parse(fs.readFileSync(path.join(dir, 'release.json'), 'utf8'));
      const { archon } = retained;
      mapping = { models: archon?.models, effort: label(archon?.effort), retained, dir };
    }
  } catch { /* not retained or unreadable */ }
  cache.set(release, mapping);
  return mapping;
}

// Conflicting or partial selections must never fall back to the release default.
export function recordedProfile(...records) {
  let selected = null;
  for (const p of records) {
    if (p == null) continue;
    if (!label(p.id) || !label(p.variant) || (p.workflow != null && !label(p.workflow))) return false;
    if (p.source != null && !label(p.source)) return false;
    if (selected && (p.id !== selected.id || p.variant !== selected.variant
      || (p.source && selected.source && p.source !== selected.source)
      || (p.workflow && selected.workflow && p.workflow !== selected.workflow))) return false;
    selected = { id: p.id, variant: p.variant, workflow: p.workflow ?? selected?.workflow, source: p.source ?? selected?.source };
  }
  return selected;
}

// The mapping with the level each step has in the text a run really started with (DH-2925).
function atLevels(models, text, name) {
  const levels = new Map(parseDefinition(text, name).nodes.map((n) => [stepOf(n.id), n.effort]));
  return Object.fromEntries(Object.entries(models).map(([step, b]) => [step, { ...b, effort: levels.get(step) ?? b.effort }]));
}
const topEffort = (text) => /^effort:\s*(\S+)/m.exec(text)?.[1];

// The mapping of a run without a profile whose card or Economy mode changed its effort: its launch kept no digest, so the
// level it recorded is applied to the retained workflow and its recorded step levels must agree with the result.
function changedModels(mapping, names, level) {
  const name = names.find((n) => object(mapping.models?.[n]));
  try {
    const text = fs.readFileSync(workflowFile(mapping.dir, name), 'utf8').replace(/\r\n/g, '\n');
    return { [name]: atLevels(mapping.models[name], rewriteEffort(text, { from: topEffort(text) ?? mapping.effort, to: level }), name) };
  } catch { return null; }
}

// `chosen` holds the profile and workflow names the project's runs and launches selected in this release: every variant is
// checked against its recorded bytes, and only those are parsed (DH-2885).
function profileModels(mapping, release, names, profile, chosen, recorded) {
  const { retained, dir } = mapping;
  if (retained.id !== release || !label(profile.variant)) return null;
  if (!Object.hasOwn(mapping, 'profiles')) {
    mapping.profiles = [];
    try {
      const safe = retained.providerProfiles?.profiles?.every(p => bareFileName(p.id)
        && Object.keys(p.variants ?? {}).every(bareFileName));
      if (safe) mapping.profiles = providerProfileFacts(retained, dir, { parseNodes }, (id, name) => chosen.has(`${id}/${name}`)).profiles;
    } catch { /* an unverifiable roster affects only profiled runs */ }
  }
  const matches = mapping.profiles.filter(p => p.id === profile.id);
  if (matches.length !== 1) return null;
  const [pick] = matches;
  const name = names.find(n => Object.hasOwn(pick.variants ?? {}, n));
  if (!name || (profile.workflow && profile.workflow !== name) || pick.variants[name] !== profile.variant) return null;
  const models = pick.models?.[name];
  // The launcher hashes UTF-8 text after effort overrides. The variant digest uses hashFile's byte encoding.
  if (profile.source != null) {
    try {
      const text = variantText(dir, pick.id, name), from = topEffort(text);
      if (sha256(text) !== profile.source) {
        // A text with only step levels proves no change; it stands when the run's recorded step levels all equal it.
        if (!from) return recorded ? { [name]: models } : null;
        const launched = launchedText(text, { from, source: profile.source });
        return launched && { [name]: atLevels(models, launched, name) };
      }
    } catch { return null; }
  }
  return { [name]: models };
}

// The cohorts of a project's runs and tasks: attached to the sources by readMetricSources.
export function readCohorts(project, { runs, launches, launchWorkflows, ledger }) {
  const classes = readProjectModelClasses(project);
  const mappings = new Map(), entries = new Map(), perWorkflow = new Map();
  const chosen = new Map();
  const choose = (release, names, profile) => {
    if (!release || !profile) return;
    if (!chosen.has(release)) chosen.set(release, new Set());
    for (const name of names) chosen.get(release).add(`${profile.id}/${name}`);
  };
  for (const l of launches) choose(l.release, [launchWorkflows?.get(l), l.workflow], l.profile);
  for (const run of runs) choose(run.release, [run.workflowRaw, run.workflow], run.profile);
  // `level` is the effort a card or Economy mode gave the run; `recorded` says its record holds step levels to compare.
  const mapped = (release, rawName, workflow, profile, { level = null, recorded = false } = {}) => {
    if (profile === false || (level && !profile?.source && !recorded)) return 'unknown';
    const id = JSON.stringify([release, rawName, workflow, profile?.id, profile?.variant, profile?.workflow, profile?.source, level, recorded]);
    if (perWorkflow.has(id)) return perWorkflow.get(id);
    const mapping = release && readMapping(project, release, mappings);
    const names = [rawName, workflow].filter(Boolean);
    const models = profile && mapping ? profileModels(mapping, release, names, profile, chosen.get(release), recorded)
      : level && mapping ? changedModels(mapping, names, level) : mapping?.models;
    const found = object(models) && names.find(name => Object.hasOwn(models, name) && object(models[name]));
    let result = 'unknown';
    const missingProof = !profile && supportsSelection(mapping?.retained?.providerProfiles);
    if (found && !(missingProof && Object.keys(models[found]).length)) {
      const steps = [];
      let valid = true;
      for (const [step, binding] of Object.entries(models[found]).sort(([a], [b]) => (a < b ? -1 : 1))) {
        if (!object(binding) || !label(binding.provider) || !label(binding.model)) { valid = false; break; }
        steps.push({ step, provider: binding.provider, model: binding.model, class: modelClassOf(binding.model, classes), effort: label(binding.effort) ?? mapping.effort });
      }
      if (valid && !steps.length) result = 'none';
      else if (valid) {
        const key = steps.map((s) => `${workflow}.${s.step}=${s.provider}/${s.model} ${s.effort ?? 'unset'}`).join('; ');
        entries.set(key, { key, workflow, steps });
        result = key;
      }
    }
    perWorkflow.set(id, result);
    return result;
  };
  // A recorded step binding that differs from the release mapping is evidence the run did not run that setup.
  const contradicted = (key, bindings) => {
    const steps = entries.get(key)?.steps ?? [];
    return object(bindings) && Object.entries(bindings).some(([node, b]) => {
      const want = steps.find((s) => s.step === stepOf(node));
      return want && object(b) && ((label(b.provider) && b.provider !== want.provider) || (label(b.requestedModel) && b.requestedModel !== want.model)
        || (label(b.effort) && want.effort && b.effort !== want.effort));
    });
  };
  const ofRun = new Map();
  for (const l of launches) {
    if (!l.release || (ofRun.has(l.run) && l.profile == null)) continue;
    const key = mapped(l.release, launchWorkflows?.get(l) ?? l.workflow, l.workflow, l.profile);
    ofRun.set(l.run, ofRun.has(l.run) && ofRun.get(l.run) !== key ? 'unknown' : key);
  }
  for (const run of runs) {
    const recorded = object(run.bindings) && Object.values(run.bindings).some((b) => label(b?.effort));
    const key = mapped(run.release, run.workflowRaw, run.workflow, run.profile, { level: run.changedEffort, recorded });
    run.cohort = key !== 'unknown' && key !== 'none' && contradicted(key, run.bindings) ? 'unknown' : key;
    ofRun.set(run.run, run.cohort);
  }
  const builds = new Map();
  for (const run of runs) if (run.workflow === BUILD && run.task) builds.set(run.task, [...(builds.get(run.task) ?? []), run.cohort]);
  const model = ledger?.tipModel ?? null;
  const sizes = new Map();
  const sizeOfTask = (id) => {
    if (!sizes.has(id)) {
      let size = 'unknown';
      const task = model?.tasks.get(id);
      if (task) { try { size = taskSize({ id, version: task.version, title: task.meta.title, sections: task.sections, meta: task.meta }, model.hb ?? {}).class; } catch { /* unreadable task text */ } }
      sizes.set(id, size);
    }
    return sizes.get(id);
  };
  const taskCohort = (id) => {
    const list = builds.get(id);
    return !list ? 'none' : new Set(list).size === 1 ? list[0] : 'mixed';
  };
  return { classes, entries, ofRun: (id) => ofRun.get(id) ?? 'unknown', taskCohort, taskSize: sizeOfTask };
}

const tagged = (list, extra) => list.map((item) => ({ ...item, ...extra }));
// Adds one partition's lists, tagged with its cohort, to the merged window; counts add up and flags join.
function merge(target, part, extra) {
  for (const [key, value] of Object.entries(part ?? {})) {
    if (Array.isArray(value)) (target[key] ??= []).push(...(extra ? tagged(value, extra) : value));
    else if (typeof value === 'number') target[key] = (target[key] ?? 0) + value;
    else if (typeof value === 'boolean') target[key] = (target[key] ?? false) || value;
    else if (object(value)) merge(target[key] ??= {}, value, extra);
  }
}

const cohortOfIncident = (c, incident) => c.ofRun(incident.run);
// The ledger restricted to some tasks; coverage gaps stay whole because they describe the history, not a task. A repair
// link counts for the task it repairs, though its receipt sits on the repair task, so the links are read before the cut.
export function ledgerOf(ledger, tasks) {
  const keep = (item) => tasks.has(item.task);
  const model = ledger.tipModel;
  const links = repairLinks(ledger);
  return { ...ledger, repairLinks: { ...links, links: links.links.filter(keep) }, completions: ledger.completions.filter(keep), regressions: (ledger.regressions ?? []).filter(keep),
    stageIntervals: ledger.stageIntervals.filter(keep), waitIntervals: ledger.waitIntervals.filter(keep),
    ...(model && { tipModel: { ...model, receipts: new Map([...model.receipts].filter(([task]) => tasks.has(task))) } }) };
}

// One window's report, computed once per cohort: runs by their cohort, tasks by their cohort and size class, and the
// measures with no model work once without a cohort.
export function cohortWindow(sources, window, by) {
  const [since, until] = window;
  const c = sources.cohorts;
  const placed = (at) => at !== null && since <= at && at < until;
  const seen = new Set([...sources.runs.filter((r) => placed(r.startedAt)).map((r) => r.cohort),
    ...sources.reliability.incidents.filter((i) => placed(i.at) || mayFallIn(i, window)).map((i) => cohortOfIncident(c, i))]);
  const out = { since: iso(since), until: iso(until), rows: [] };
  const noLedger = { ledger: null, lane: null };
  const noRuns = { runs: [], reliability: { ...sources.reliability, incidents: [] } };
  const part = (sub, keep, extra) => {
    const result = countWindow({ ...sub }, window, by);
    const { rows, since: _s, until: _u, ...rest } = result; // eslint-disable-line no-unused-vars
    out.rows.push(...tagged(rows.filter(keep), extra));
    return rest;
  };
  const cohorts = [...seen].sort();
  // Check, wait and rerun times with no model work: the host part below reports them once for cohort `none`.
  const HOST = new Set(['timing.suite.ms', 'timing.wait.ms', 'timing.rerun.ms']);
  // A window with no runs still reports its zero counts, under no cohort at all.
  for (const key of cohorts.length ? cohorts : ['none']) {
    const mine = (id) => id === key;
    const none = key === 'none';
    const rest = part({ ...sources, ...noLedger, hostTiming: null,
      runs: sources.runs.filter((r) => mine(r.cohort)),
      reliability: { ...sources.reliability, incidents: sources.reliability.incidents.filter((i) => mine(cohortOfIncident(c, i))) } },
    // A run partition has no host checks: its empty lane and integration wait entries would only shadow the real ones below.
    (row) => ['run', 'step'].includes(observedKind(row.measureId)) && !(row.measureId === 'timing.wait.ms' && !row.eligibleCount)
      && !(none && HOST.has(row.measureId)), { cohort: key });
    if (rest.timing?.waits) rest.timing.waits = rest.timing.waits.filter((w) => w.eligible);
    if (none && rest.timing) for (const detail of ['suite', 'files', 'waits', 'reruns']) delete rest.timing[detail];
    merge(out, rest, { cohort: key });
  }
  // Tasks: every task the ledger or a build names, in the cohort of its builds and the size class of its text.
  const ledger = sources.ledger;
  const readable = ledger?.coverage.status === 'readable';
  const ids = new Set([...sources.runs.filter((r) => r.workflow === BUILD && r.task).map((r) => r.task)]);
  if (readable) {
    for (const list of [ledger.completions, ledger.regressions ?? [], ledger.stageIntervals, ledger.waitIntervals]) for (const item of list) ids.add(item.task);
    for (const task of ledger.tipModel?.receipts.keys() ?? []) ids.add(task);
  }
  const groups = new Map();
  for (const id of ids) {
    const [cohort, size] = [c.taskCohort(id), c.taskSize(id)];
    const key = JSON.stringify([cohort, size]);
    groups.set(key, { cohort, size, tasks: new Set([...(groups.get(key)?.tasks ?? []), id]) });
  }
  const taskPartitions = readable ? [...groups.values()].sort((a, b) => JSON.stringify([a.cohort, a.size]).localeCompare(JSON.stringify([b.cohort, b.size])))
    : [{ cohort: 'unknown', size: 'unknown', tasks: new Set() }];
  if (readable && !taskPartitions.length) taskPartitions.push({ cohort: 'none', size: 'unknown', tasks: new Set() });
  for (const { cohort, size, tasks } of taskPartitions) {
    part({ ...sources, ...noRuns, lane: null, hostTiming: null, ledger: readable ? ledgerOf(ledger, tasks) : ledger },
      (row) => observedKind(row.measureId) === 'task', { cohort, size });
  }
  // Reviewer steps: the whole ledger once, each row keeping the cohort of its receipt's run that qualityRows gave it.
  out.rows.push(...qualityRows({ ...sources, ...noRuns, lane: null }, window, by, { DAY, floorDiv, iso, timestamp })
    .filter((row) => observedKind(row.measureId) === 'reviewer'));
  // No model work: lane failures, and the check times, slot waits and reruns of the lane and integration runs and of the runs
  // with no model work (such as a self-test) together. Those runs' builds, phases and steps come from their run partition alone.
  const { suite, files, waits, reruns, gaps, hostTimed } = part({ ...sources, ...noRuns, runs: sources.runs.filter((r) => r.cohort === 'none'), ledger: null },
    (row) => observedKind(row.measureId) === 'none' || HOST.has(row.measureId), { cohort: 'none' }).timing;
  merge(out, { timing: { suite, files, waits, reruns, gaps: { host: gaps.host }, hostTimed } }, { cohort: 'none' });
  out.cohorts = cohorts;
  return out;
}

// The project's cohort list and the cohorts seen in only one window: the part of a report both kinds of report share.
export function cohortSummary(sources, windows) {
  const keys = new Set();
  for (const w of windows) for (const k of w.cohorts) keys.add(k);
  const [before, after] = windows;
  return {
    cohorts: [...keys].sort().map((key) => {
      const entry = sources.cohorts.entries.get(key);
      return { key, ...(entry ? { workflow: entry.workflow, steps: entry.steps } : { steps: [] }) };
    }),
    cohortChange: { onlyCurrent: after.cohorts.filter((k) => !before.cohorts.includes(k)), onlyPrevious: before.cohorts.filter((k) => !after.cohorts.includes(k)) },
  };
}

// The part of a window that belongs to one cohort, for the text report; `undefined` is the measures with no model work.
export function sliceWindow(window, cohort) {
  const slice = (value) => (Array.isArray(value) ? value.filter((item) => item.cohort === cohort)
    : object(value) ? Object.fromEntries(Object.entries(value).map(([k, v]) => [k, slice(v)]))
      : typeof value === 'number' ? 0 : typeof value === 'boolean' ? false : value);
  return slice(window);
}

// --- The comparison views --------------------------------------------------------------------------------------------

const median = (list) => {
  const sorted = [...list].sort((a, b) => a - b), mid = sorted.length >> 1;
  return sorted.length ? (sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2) : null;
};
const sum = (list) => list.reduce((a, b) => a + b, 0);
const stat = (values) => ({ value: values.length ? median(values) : null, sampleSize: values.length });
const total = (values) => ({ value: values.length ? sum(values) : null, sampleSize: values.length });

const SIZES = [...SIZE_CLASSES.map((c) => c.name), 'XL'];
export function parseView(opts) {
  const { view, step, model, class: cls, size } = opts;
  if (view === undefined) {
    const stray = ['step', 'model', 'class', 'size'].find((key) => opts[key] !== undefined);
    if (stray) throw new Error(`--${stray} needs --view`);
    return null;
  }
  if (!VIEWS.includes(view)) throw new Error(`--view must be ${VIEWS.join(', ')}`);
  if (opts.by !== undefined || opts.change !== undefined || opts['window-days'] !== undefined) throw new Error('--by and --change cannot be combined with --view');
  if (step === undefined) throw new Error(`--view ${view} needs --step <workflow>.<step>`);
  const [workflow, ...rest] = String(step).split('.');
  if (!/^[a-z][a-z0-9-]*$/i.test(workflow) || !rest.length || !/^[a-z][a-z0-9-]*$/i.test(rest.join('.'))) throw new Error('--step must be <workflow>.<step>, such as hornbook-task.review');
  const need = { 'effort-ladder': ['model'], 'class-ladder': [], provider: ['class'] }[view];
  for (const key of ['model', 'class']) {
    if (need.includes(key) && opts[key] === undefined) throw new Error(`--view ${view} needs --${key}`);
    if (!need.includes(key) && opts[key] !== undefined) throw new Error(`--view ${view} does not take --${key}`);
  }
  if (model !== undefined && !/^[^/\s]+\/\S+$/.test(model)) throw new Error('--model must be <provider>/<model>, such as claude/claude-opus-5-5');
  if (cls !== undefined && !MODEL_CLASSES.includes(cls)) throw new Error(`--class must be ${MODEL_CLASSES.join(', ')}`);
  if (size !== undefined && !SIZES.includes(size)) throw new Error(`--size must be ${SIZES.join(', ')}`);
  return { view, workflow, step: rest.join('.'), ...(model !== undefined && { model }), ...(cls !== undefined && { class: cls }), ...(size !== undefined && { size }) };
}

// One project's view: the runs of the step's workflow started in the window, grouped into columns by the step's binding.
export function cohortView(sources, [since, until], spec) {
  const c = sources.cohorts;
  const columnOf = (run) => {
    if (run.cohort === 'unknown') return { skip: 'unknown' };
    const s = c.entries.get(run.cohort)?.steps.find((x) => x.step === spec.step);
    if (!s) return { skip: 'outside' };
    const id = `${s.provider}/${s.model}`;
    if (spec.view === 'effort-ladder') return id === spec.model ? { key: `effort ${s.effort ?? 'unset'}`, column: { effort: s.effort } } : { skip: 'outside' };
    if (spec.view === 'class-ladder') return { key: `class ${s.class}`, column: { class: s.class } };
    return s.class === spec.class ? { key: `${id} ${s.effort ?? 'unset'}`, column: { provider: s.provider, model: s.model, effort: s.effort } } : { skip: 'outside' };
  };
  const runs = sources.runs.filter((r) => r.workflow === spec.workflow);
  const sized = (r) => !spec.size || (r.task && c.taskSize(r.task) === spec.size);
  const classified = new Map(runs.map((r) => [r, columnOf(r)]));
  const started = runs.filter((r) => since <= r.startedAt && r.startedAt < until);
  const inWindow = started.filter(sized);
  const excluded = { unknownRuns: 0, outsideRuns: 0, unknownTasks: 0, mixedTasks: 0, ...(spec.size && { otherSizeRuns: started.length - inWindow.length }) };
  const columns = new Map();
  for (const run of inWindow) {
    const { key, column, skip } = classified.get(run);
    if (skip) { excluded[`${skip}Runs`]++; continue; }
    if (!columns.has(key)) columns.set(key, { column, runs: [], tasks: new Set() });
    columns.get(key).runs.push(run);
  }
  // A task joins a column only when every run of the workflow it has is in that column.
  const byTask = new Map();
  for (const run of runs) if (run.task) byTask.set(run.task, [...(byTask.get(run.task) ?? []), run]);
  for (const [task, list] of byTask) {
    if (!list.some((r) => inWindow.includes(r))) continue;
    const keys = new Set(list.map((r) => classified.get(r).key ?? classified.get(r).skip));
    const [only] = keys;
    if (keys.size === 1 && columns.has(only)) columns.get(only).tasks.add(task);
    else if (keys.has('unknown')) excluded.unknownTasks++;
    else if (keys.size > 1) excluded.mixedTasks++;
  }
  const helpers = { DAY, floorDiv, iso, timestamp };
  const ledger = sources.ledger?.coverage.status === 'readable' ? sources.ledger : null;
  const rowsOf = (tasks) => (ledger ? qualityRows({ ...sources, ledger: ledgerOf(ledger, tasks), runs: [], lane: null }, [since, until], undefined, helpers) : []);
  const valueOf = (rows, id, dims = {}) => rows.filter((r) => r.measureId === id && Object.keys(dims).every((k) => r.dimensions[k] === dims[k]) && !Object.hasOwn(r.dimensions, 'release') && r.value !== null);
  const nodes = (r) => (r.usage.nodes ?? []).filter((n) => stepOf(n.node) === spec.step);
  const known = (items, field) => items.map((i) => i[field]).filter((v) => v !== null && v !== undefined);
  const usd = (items) => { const v = known(items, 'usd'); return { value: v.length ? usdSum(v) : null, sampleSize: v.length }; };
  const tokens = (items) => Object.fromEntries(['input', 'cacheRead', 'output'].map((f) => [f, total(known(items, f))]));
  // What a finished task cost: every build it had, failed and repeated ones included, summed and divided by the tasks whose
  // last build passed. A task with a build that recorded no figure is left out of that figure's sample.
  const perTask = (tasks) => {
    const finished = spec.workflow !== BUILD ? [] : [...tasks].map((id) => byTask.get(id))
      .filter((list) => list.reduce((a, b) => (b.startedAt > a.startedAt ? b : a)).verdict === 'passed');
    const mean = (figure) => {
      const sums = finished.map((list) => list.map(figure)).filter((v) => v.every((n) => Number.isFinite(n))).map(sum);
      return { value: sums.length ? sum(sums) / sums.length : null, sampleSize: sums.length };
    };
    return { tasks: finished.length, tokens: Object.fromEntries(['input', 'cacheRead', 'output'].map((f) => [f, mean((r) => r.usage[f])])), minutes: mean((r) => r.wallMs === null ? null : r.wallMs / 60000) };
  };
  const result = [];
  for (const [key, { column, runs: members, tasks }] of [...columns].sort(([a], [b]) => a.localeCompare(b, 'en', { numeric: true }))) {
    const eligible = members.filter((r) => r.checkApplicable !== false);
    const quality = rowsOf(tasks);
    const blockers = valueOf(quality, 'quality.findings', { severity: 'blocker' });
    const rework = ['quality.owner_rejections', 'quality.returns'].map((id) => valueOf(quality, id, {})[0]?.value ?? null);
    const stepNodes = members.flatMap(nodes);
    result.push({
      column: key, ...column, cohorts: [...new Set(members.map((r) => r.cohort))].sort(), runs: members.length, tasks: [...tasks].sort(),
      firstPass: { value: eligible.length ? eligible.filter((r) => firstTimeRound(r.workflow, r.verdict, r.rounds)).length / eligible.length : null, sampleSize: eligible.length },
      reviewRounds: stat(members.map((r) => r.rounds).filter((n) => Number.isInteger(n) && n >= 1)),
      blockerFindings: { value: ledger ? sum(blockers.map((r) => r.value)) : null, sampleSize: tasks.size },
      rework: { value: ledger && rework.some((v) => v !== null) ? sum(rework.filter((v) => v !== null)) : null, sampleSize: tasks.size },
      // The step's own usage beside the whole runs': a ladder on one step costs the step, but the build costs the run.
      usd: { step: usd(stepNodes), run: usd(members.map((r) => r.usage)) },
      tokens: { step: tokens(stepNodes), run: tokens(members.map((r) => r.usage)) },
      wallMs: stat(members.map((r) => r.wallMs).filter((n) => n !== null)),
      perTask: perTask(tasks),
    });
  }
  return { since: iso(since), until: iso(until), columns: result, excluded };
}

export function viewReport(projects, windows, spec) {
  const { view, workflow, step, model, class: cls, size } = spec;
  return { schemaVersion: REPORT_SCHEMA, crossCohort: true, view, step: `${workflow}.${step}`, ...(model && { model }), ...(cls && { class: cls }), ...(size && { size }),
    projects: projects.map(({ project, sources }) => ({ project, coverage: sources.coverage, ...cohortView(sources, windows.current, spec) })) };
}

const cell = ({ value, sampleSize }) => `${value ?? 'unavailable'} (n=${sampleSize})`;
// A mean is written with at most one decimal; the JSON keeps the exact number.
const meanCell = ({ value, sampleSize }) => cell({ value: value === null ? null : Math.round(value * 10) / 10, sampleSize });
const tokenCell = (t, write = cell) => ['input', 'cacheRead', 'output'].map((f) => `${f} ${write(t[f])}`).join(', ');
const textLabel = (value) => String(value).replace(/[\\|\p{Cc}\p{Cf}]/gu, (char) => `\\u{${char.codePointAt(0).toString(16)}}`);
export function formatView(report) {
  const what = { 'effort-ladder': `effort ladder on ${report.model}`, 'class-ladder': 'class ladder', provider: `provider view within class ${report.class}` }[report.view];
  const lines = [`Cross-cohort comparison | ${what} of ${report.step}${report.size ? `, tasks of size ${report.size} only` : ''} | columns are different model setups, set side by side on purpose; observational, not causal`];
  for (const p of report.projects) {
    lines.push('', textLabel(p.project), `Period | [${p.since}, ${p.until})`,
      `Left out | ${p.excluded.unknownRuns} unknown runs, ${p.excluded.unknownTasks} unknown tasks, ${p.excluded.mixedTasks} mixed tasks, ${p.excluded.outsideRuns} runs outside the selection${report.size ? `, ${p.excluded.otherSizeRuns} runs of tasks of another or unknown size` : ''}`,
      'Column | Run cohorts | Runs | Tasks | First-pass rate | Median review rounds | Blocker findings | Rework | Step USD | Run USD | Step tokens | Run tokens | Median run ms | Finished tasks | Tokens per finished task | Active minutes per finished task');
    for (const col of p.columns) {
      lines.push([textLabel(col.column), col.cohorts.map(textLabel).join(' / '), col.runs, col.tasks.length, cell(col.firstPass), cell(col.reviewRounds), cell(col.blockerFindings),
        cell(col.rework), cell(col.usd.step), cell(col.usd.run), tokenCell(col.tokens.step), tokenCell(col.tokens.run), cell(col.wallMs),
        col.perTask.tasks, tokenCell(col.perTask.tokens, meanCell), meanCell(col.perTask.minutes)].join(' | '));
    }
  }
  return lines.join('\n');
}
