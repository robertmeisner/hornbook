// hb optimise review (DH-1742): measures each due optimisation-log entry from the project's own run records, settles it
// (works, fails or unclear) with one `hb task optimise confirm`, and turns a newly failed entry into an action: an
// improvement task, or an hb issue draft when the entry changed something hb ships. No network: a draft stays local.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { emptyReview } from '../components/backlog/lib/optimisation.mjs';
import { activeRelease } from './archon.mjs';
import { taskScript } from './task-branch.mjs';
import { readMetricActivations, readMetricSources } from './metrics.mjs';
import { compareReport, parseChange } from './metrics-compare.mjs';
import { statePath } from './names.mjs';
import { checkPublic, projectNames } from './public-text.mjs';
import { improvementConfig } from './retrospect.mjs';
import { ownCheckout } from './source-release.mjs';

const DAY_MS = 86400000;
const MAX_DAYS = 28;
const MIN_SAMPLE = 3;
const DUE_WEIGHT = 0.5;
// [measure id, evidence name, value text, whether a higher value is better (null: shown, never settles)]
// Cycle time moves with how much work is in flight, so a slower period would fail every entry it spans (DH-1874).
const MEASURES = [
  ['quality.first_pass_builds', 'first-pass rate', (v) => v.toFixed(2), true],
  ['flow.cycle_time', 'cycle time', (v) => `${(v / 3600000).toFixed(1)}h`, null],
];
const FULL = `(${MAX_DAYS} days each side)`;
const oneLine = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
const dayMs = (day) => Date.parse(`${day}T00:00:00Z`);

// An entry measured on its full windows decays to the list's `re-test or archive` flag instead of being measured again. A
// review that measured nothing does not count (DH-3017).
const fullyMeasured = (e) => {
  const latest = String(e.evidence?.findLast((x) => !emptyReview(x.text))?.text ?? '');
  return latest.startsWith('review ') && latest.endsWith(FULL);
};
export const dueEntries = (entries) => entries.filter((e) => e.weight <= DUE_WEIGHT && !fullyMeasured(e));

export const windowDays = (firstSeen, today) => Math.min(MAX_DAYS, Math.max(1, Math.floor((dayMs(today) - dayMs(firstSeen)) / DAY_MS)));

const sample = (side) => (typeof side?.eligibleCount === 'number' ? side.eligibleCount : side?.sampleSize ?? 0);
// A cohort key names provider/model pairs; a `/` would read as a path in a public draft, so it becomes a space.
const label = (c) => [c.cohort, c.size].filter((x) => x !== undefined && x !== 'none').join(' ').replaceAll('/', ' ').replaceAll('; ', ', ');

const wholeWindow = (comparisons, id) => (comparisons ?? []).filter((c) => c.measureId === id && c.dimensions && !Object.keys(c.dimensions).length);
const enough = (c) => sample(c.before) >= MIN_SAMPLE && sample(c.after) >= MIN_SAMPLE;

// { status, line, counted } for one entry's comparisons; only the whole-window rows of the two measures are read.
export function settle(comparisons, today, days) {
  let better = 0, worse = 0;
  const parts = MEASURES.map(([id, name, text, higher]) => {
    const counted = wholeWindow(comparisons, id).filter((c) => typeof c.difference === 'number' && enough(c));
    for (const c of higher === null ? [] : counted) {
      // Moved 10% or more of its before value; the small margin keeps an exact 10% from losing to rounding.
      if (c.difference === 0 || Math.abs(c.difference) < Math.abs(c.before.value) / 10 - 1e-12) continue;
      if ((c.difference > 0) === higher) better++; else worse++;
    }
    const ab = counted.map((c) => `${counted.length > 1 ? `${label(c)} ` : ''}${text(c.before.value)} -> ${text(c.after.value)}`);
    return { name, ab, n: counted.length };
  });
  const status = better && !worse ? 'works' : worse && !better ? 'fails' : 'unclear';
  const line = `review ${today}: ${parts.map((p) => `${p.name} ${p.ab.length ? p.ab.join(', ') : 'n/a'}`).join('; ')} (${days} days each side)`;
  return { status, line, counted: parts.reduce((a, p) => a + p.n, 0) };
}

// Why a project's comparison counted nothing: the anchor's reason, or each different reason of its rows once.
function notMeasured(report) {
  if (report?.anchor?.reason) return report.anchor.reason;
  const reasons = MEASURES.flatMap(([id]) => wholeWindow(report?.comparisons, id))
    .map((c) => (typeof c.difference === 'number' ? `fewer than ${MIN_SAMPLE} builds or tasks on a side` : c.reason));
  return [...new Set(reasons.filter(Boolean))].join('; ') || 'no build or task was recorded around the change';
}

// The first thing hb ships that the entry names: a `hornbook-<name>` workflow, an `hb-<name>` skill or an `hb <command>`.
export function shippedThing(entry) {
  const m = /(?<![\w-])(hornbook-[a-z0-9]+(?:-[a-z0-9]+)*|hb-[a-z0-9]+(?:-[a-z0-9]+)*|hb [a-z][a-z0-9-]*[a-z0-9])/.exec(`${entry.option} ${entry.effect}`);
  return m?.[1] ?? null;
}

export function draftText(thing, line, days) {
  return [
    `# ${thing}: an experiment with it made delivery worse`, '',
    '## What happened', '', `A project changed how it uses ${thing} and measured delivery before and after.`, '',
    // `n/a` holds a `/`, which checkPublic reads as a path, so the draft spells it out; the ledger line keeps `n/a`.
    '## Evidence', '', line.replace(/^review \d{4}-\d{2}-\d{2}: /, '').replaceAll(' n/a', ' not measured'), '',
    '## Reproduction', '', `Use ${thing} as the project did for ${days} days, then compare first-pass rate and cycle time before and after with hb metrics.`, '',
  ].join('\n');
}

const improvementBody = (e, line) => [
  `The optimisation log entry ${e.id} settled as fails in hb optimise review: delivery got worse after the change.`, '',
  `Option: ${oneLine(e.option)}`, `Effect: ${oneLine(e.effect)}`, `Evidence: ${line}`, '',
  `Decide whether to undo or adjust the change, then confirm or archive ${e.id} with hb task optimise.`, '',
].join('\n');

const readRecords = (project) => {
  const activation = readMetricActivations(project);
  return { activation, sources: readMetricSources(project, activation) };
};
const defaultCompare = (project, id, days, nowMs, records) => compareReport([{ project, ...records() }],
  parseChange(`optimisation:${id}`, String(days)), undefined, nowMs);

const defaultFileTo = (project) => {
  // shortcut: no readable active release means the default routing; a test or a bare ledger has none.
  try { return improvementConfig(activeRelease(project)).file_to; } catch { return improvementConfig(null).file_to; }
};

// Seams: task(project, args) runs the task script and parses --json; compare(project, id, days, nowMs, records) is the
// before-and-after report, records() the project's metric records, read once per review at the first call (DH-1878); now() is milliseconds since the epoch; own(project) says whether this is hb's own checkout.
// skip: the ids the pump's reviews found not measured earlier that day, which are not compared again; found(id) is told each new
// one at once (DH-3017). A person's review has neither and looks at every due entry.
export function optimiseReview(project, { actor, env = process.env, task = taskScript, compare = defaultCompare, now = Date.now, own = ownCheckout, fileTo = defaultFileTo, skip = [], found = () => {} } = {}) {
  if (env.HB_READONLY) throw new Error('optimise review writes the backlog, which a workflow run may not (HB_READONLY is set); nothing was written');
  if (!actor) throw new Error('optimise review: name the actor with --as <host:name>');
  const nowMs = now();
  const nowIso = new Date(nowMs).toISOString();
  const today = nowIso.slice(0, 10);
  const counts = { measured: 0, kept: 0, dropped: 0, stillMeasuring: 0, notMeasured: 0, improvementsFiled: 0, draftsWritten: 0 };
  const entries = [], needsCoordinator = [];
  let read;
  const records = () => (read ??= readRecords(project));
  for (const e of dueEntries(task(project, ['optimise', 'list', '--json', '--now', nowIso]).entries)) {
    const days = windowDays(e.firstSeen, today);
    // Nothing is recorded for an entry that was not measured, so it stays due.
    const unmeasured = (reason) => { counts.notMeasured++; entries.push({ id: e.id, before: e.status, status: 'not measured', reason, days }); };
    if (skip.includes(e.id)) { unmeasured('found earlier today; looked at again tomorrow'); continue; }
    const report = compare(project, e.id, days, nowMs, records);
    const { status, line, counted } = settle(report?.projects?.[0]?.comparisons, today, days);
    if (!counted) { unmeasured(notMeasured(report?.projects?.[0])); found(e.id); continue; }
    counts.measured++;
    counts[{ works: 'kept', fails: 'dropped', unclear: 'stillMeasuring' }[status]]++;
    const row = { id: e.id, before: e.status, status, evidence: line, days };
    entries.push(row);
    if (status === 'fails' && e.status !== 'fails') fileDrop(e, row, line, days);
    // Confirm last so an interrupted review retries any unfinished filing.
    task(project, ['optimise', 'confirm', e.id, '--status', status, '--evidence', line, '--now', nowIso, '--json', '--as', actor]);
  }
  return { entries, needsCoordinator, counts };

  function fileDrop(e, row, line, days) {
    const thing = shippedThing(e);
    const hb = thing !== null && !own(project);
    const target = hb ? fileTo(project) : null;
    // Routed as src/suggestions.mjs routes a `harness` item: a draft unless `project`, an improvement too under `both` or `project`.
    if (!hb || target === 'both' || target === 'project') {
      // The body goes to a temporary folder, removed after filing: a file in the checkout would leave it dirty.
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hb-optimise-review-'));
      let out;
      try {
        const body = path.join(dir, `optimisation-${e.id}.md`);
        fs.writeFileSync(body, improvementBody(e, line));
        const title = `Optimisation ${e.id} made delivery worse: ${oneLine(e.option)}`;
        out = task(project, ['improvement', '--title', title.length > 100 ? `${title.slice(0, 97)}...` : title, '--body', body,
          '--cause', `optimisation:${e.id}`, '--json', '--as', actor]);
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
      row.improvement = { filed: !!out?.filed, task: out?.task ?? null };
      if (out?.filed) counts.improvementsFiled++;
    }
    if (hb && target !== 'project') {
      const text = draftText(thing, line, days);
      const check = checkPublic({ change: text }, projectNames(project));
      if (!check.public) {
        row.draft = { written: false, blocked: check.blocked };
        needsCoordinator.push(`NEEDS COORDINATOR: no hb draft for ${e.id} (${thing}): its text did not pass the public check (${check.blocked.join(', ')})`);
        return;
      }
      const file = statePath(project, 'upstream', `optimisation-${e.id}.md`);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      let written = true;
      try { fs.writeFileSync(file, text, { flag: 'wx' }); } catch (err) { if (err.code !== 'EEXIST') throw err; written = false; }
      if (written) counts.draftsWritten++;
      row.draft = { written, file };
      needsCoordinator.push(`NEEDS COORDINATOR: review the hb draft ${file} for ${e.id} (${thing}); it is not published`);
    }
  }
}

export function reviewText({ entries, needsCoordinator, counts }) {
  const c = counts;
  return [
    ...entries.flatMap((r) => [`${r.id} ${r.status}: ${r.evidence ?? r.reason}`,
      ...(r.improvement ? [r.improvement.filed ? `  filed ${r.improvement.task}` : `  already open as ${r.improvement.task}`] : [])]),
    ...needsCoordinator,
    `measured ${c.measured}, kept ${c.kept}, dropped ${c.dropped}, still measuring ${c.stillMeasuring}, not measured ${c.notMeasured}, improvements filed ${c.improvementsFiled}, hb drafts written ${c.draftsWritten}`,
  ].join('\n');
}
