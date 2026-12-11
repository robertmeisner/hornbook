// DH-1732: hb shape. Which of a project's own files keep many agents from working at once, read from the last 30 days of
// local evidence: lane conflicts, git history and recorded check times. Read only; each problem names the hb-project-shape
// rule it breaks and one action a coordinator can file as a project task.
import fs from 'node:fs';
import path from 'node:path';
import { git, readJson } from './util.mjs';
import { statePath } from './names.mjs';
import { computeTiming } from './metrics-timing.mjs';
import { NS_PER_MS, readMetricActivations, readMetricSources } from './metrics.mjs';

const WINDOW_MS = 30 * 24 * 60 * 60 * 1000;
const LONG_LINES = 1500;
const MIN_TASKS = 3;
const LIST_LIMIT = 10;
const RULES = {
  central: { rule: 'One file per unit of work', action: 'split it by unit of work, leaving at most a one-line link per unit in it, or list it in `parallel.additive` if its edits are keyed entries' },
  long: { rule: 'A file past about 1,500 lines that several tasks touch is split by unit', action: 'split it by unit of work into files of its own' },
  check: { rule: "Where a project has automated checks, each unit's checks sit in a file of their own that runs alone", action: 'split it by concern or build its fixtures once, so it runs alone within the time limit' },
};

// One count per lane, task and file: the closed lanes the pump acts on (landed, or dropped with no step, as
// closedLaneConflicts in src/lane.mjs reads them) and the open lane, each conflict dated within the window; `last` is
// the time of the file's newest counted conflict, so a file a fix calmed shows it.
export function conflictHotspots(project, { now = Date.now() } = {}) {
  const home = statePath(project, 'integration/lane');
  // An unreadable lane record counts as nothing.
  const read = (file) => { try { return readJson(file, null); } catch { return null; } };
  let names = [];
  try { names = fs.readdirSync(home, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name); } catch { /* no lane yet */ }
  const lanes = [...names.map((n) => read(path.join(home, n, 'lane.json'))).filter((l) => l?.outcome === 'landed' || (l?.outcome === 'dropped' && !l.steps?.length)),
    read(path.join(home, 'current.json'))].filter(Boolean);
  const counts = new Map();
  for (const lane of lanes) {
    const seen = new Set();
    for (const c of Array.isArray(lane.conflicts) ? lane.conflicts : []) {
      const at = Date.parse(c?.at);
      if (!(now - at <= WINDOW_MS && at <= now) || !Array.isArray(c.files)) continue;
      for (const file of c.files) {
        const key = `${c.task}\0${file}`;
        if (typeof file !== 'string' || seen.has(key)) continue;
        seen.add(key);
        const was = counts.get(file);
        counts.set(file, { conflicts: (was?.conflicts ?? 0) + 1, last: Math.max(was?.last ?? at, at) });
      }
    }
  }
  return [...counts].map(([file, { conflicts, last }]) => ({ file, conflicts, last: new Date(last).toISOString() })).sort((a, b) => b.conflicts - a.conflicts || a.file.localeCompare(b.file));
}

// Files over 1,500 lines that three or more distinct tasks changed, from the first-parent history of HEAD: an
// `Integrate <ID>` merge counts with its own files; a `Merge ...` commit (main merged into a task branch) is skipped.
export function longSharedFiles(project, { now = Date.now() } = {}) {
  const since = new Date(now - WINDOW_MS).toISOString().replace(/\.\d+Z$/, 'Z');
  const log = git(project, 'log', `--since=${since}`, '--first-parent', '-m', '--name-only', '--format=%x1e%s');
  if (!log.ok) return { files: [], error: log.stderr.trim().split('\n')[0] || 'git log failed' };
  const commits = log.stdout.split('\x1e').slice(1).map((c) => c.split('\n')).filter(([s]) => !s.startsWith('Merge '))
    .map(([subject, ...files]) => ({ ids: [...subject.matchAll(/\b([A-Z][A-Z0-9]*)-(\d+)\b/g)].map((m) => m[0]), files: files.filter(Boolean) }));
  // The task-ID prefix is the one most subjects carry, so words such as UTF-8 or SHA-256 are not counted as tasks.
  const prefixes = new Map();
  for (const c of commits) for (const p of new Set(c.ids.map((id) => id.split('-')[0]))) prefixes.set(p, (prefixes.get(p) ?? 0) + 1);
  const prefix = [...prefixes].sort((a, b) => b[1] - a[1])[0]?.[0];
  const tasks = new Map();
  for (const c of commits) {
    const ids = c.ids.filter((id) => id.startsWith(`${prefix}-`));
    for (const file of ids.length ? c.files : []) tasks.set(file, new Set([...(tasks.get(file) ?? []), ...ids]));
  }
  const files = [];
  for (const [file, ids] of tasks) {
    if (ids.size < MIN_TASKS) continue;
    let lines;
    try { lines = fs.readFileSync(path.join(project, file), 'utf8').split('\n').length - 1; } catch { continue; }
    if (lines > LONG_LINES) files.push({ file, lines, tasks: ids.size });
  }
  return { files: files.sort((a, b) => b.tasks - a.tasks || b.lines - a.lines || a.file.localeCompare(b.file)) };
}

// The slowest test files and the whole suite's median from the figures hb metrics computes: the full tier where it has
// figures, else the quick tier, then afterFix; a file's gate-reporter time before its durations-sidecar subtotal (partial).
export function slowChecks(sources, { now = Date.now() } = {}) {
  const until = BigInt(now) * NS_PER_MS, since = until - BigInt(WINDOW_MS) * NS_PER_MS;
  const t = computeTiming(sources, [since, until], undefined, {});
  const timed = t.files.filter((f) => f.medianMs !== null && f.source !== 'status-only');
  const tier = ['full', 'quick', 'afterFix'].find((x) => timed.some((f) => f.tier === x) || t.suite.some((s) => s.tier === x)) ?? null;
  const byFile = new Map();
  for (const f of timed.filter((x) => x.tier === tier).sort((a, b) => (a.source === 'reporter' ? -1 : 1) - (b.source === 'reporter' ? -1 : 1))) {
    if (!byFile.has(f.file)) byFile.set(f.file, { file: f.file, medianMs: f.medianMs, partial: f.partial, samples: f.timedSamples });
  }
  const files = [...byFile.values()].sort((a, b) => b.medianMs - a.medianMs || a.file.localeCompare(b.file)).slice(0, 3);
  const suite = t.suite.filter((s) => s.tier === tier && s.medianMs !== null).map((s) => ({ check: s.check, medianMs: s.medianMs, samples: s.samples }));
  return { tier, files, suite };
}

// `progress(read, total)` is passed to readMetricSources, as hb metrics passes it.
export function shapeReport(project, { now = Date.now(), sources, progress } = {}) {
  const since = (BigInt(now) - BigInt(WINDOW_MS)) * NS_PER_MS;
  const timing = sources ?? readMetricSources(project, readMetricActivations(project), { since, progress });
  return { since: new Date(now - WINDOW_MS).toISOString(), conflicts: conflictHotspots(project, { now }), long: longSharedFiles(project, { now }), checks: slowChecks(timing, { now }) };
}

const time = (ms) => (ms < 60000 ? `${(ms / 1000).toFixed(1)} s` : `${(ms / 60000).toFixed(1)} min`);
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const problem = (head, kind) => [`  ${head}`, `    rule (hb-project-shape): "${RULES[kind].rule}"`, `    action: ${RULES[kind].action}`];
const capped = (list, line) => [...list.slice(0, LIST_LIMIT).flatMap(line), ...(list.length > LIST_LIMIT ? [`  and ${list.length - LIST_LIMIT} more`] : [])];

export function formatShape(r) {
  const lines = [`hb shape: what keeps agents from working at once here, from the last 30 days (since ${r.since.slice(0, 10)})`, ''];
  lines.push(r.conflicts.length ? 'Conflict hotspots (files named in lane conflicts):' : 'Conflict hotspots: no lane conflict in the last 30 days.');
  lines.push(...capped(r.conflicts, (c) => problem(`${c.file}: ${plural(c.conflicts, 'conflict')}, the last on ${c.last.slice(0, 10)}`, 'central')));
  lines.push('');
  if (r.long.error) lines.push(`Long shared files: git history unreadable (${r.long.error}).`);
  else if (!r.long.files.length) lines.push(`Long shared files: no file over 1,500 lines changed by ${MIN_TASKS} or more tasks in the last 30 days.`);
  else lines.push('Long shared files (over 1,500 lines, changed by 3 or more tasks):', ...capped(r.long.files, (f) => problem(`${f.file}: ${f.lines} lines, ${plural(f.tasks, 'task')}`, 'long')));
  lines.push('');
  const { tier, files, suite } = r.checks;
  const whole = suite.map((s) => `${s.check} ${time(s.medianMs)} median over ${plural(s.samples, 'run')}`).join(', ');
  if (!files.length) lines.push(`Slow checks: no test-file times recorded in the last 30 days${whole ? ` (whole suite, ${tier} tier: ${whole})` : ''}; set \`testBudget.fileSeconds\` in hornbook.json to record them.`);
  else {
    lines.push(`Slow checks (${tier} tier, slowest test files first):`, ...files.flatMap((f) => problem(`${f.file}: ${time(f.medianMs)} median${f.partial ? ' (partial: sidecar subtotal)' : ''}`, 'check')));
    lines.push(`  whole suite: ${whole || 'no time recorded'}`);
  }
  return lines.join('\n');
}
