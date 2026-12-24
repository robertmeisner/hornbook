import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { statePath } from './names.mjs';
import { readRunJournal, runJournalRows } from './runs.mjs';
import { ALL_RUNS, ago, escapeHtml as escape, howLink, sign } from './ui-components.mjs';
import { chipGroup, pagerLine, runHref, runList, taskCell, workflowLink } from './ui-run-row.mjs';
import { runHash, verdicts, workflows } from './ui-run-snapshot.mjs';
import { ACTIVE, LIMITS } from './ui-workflows.mjs';

const dimensions = ['machine', 'system', 'project'];
// DH-2881: how long a report counts as current: a job that writes one every minute may be late once.
const CURRENT_MS = 3 * 60000;
export const SYSTEMS = { windows: 'Windows', wsl: 'WSL' };
// Whether a connected report names this panel's project: a report cannot name a dot, so a hyphen stands for it.
export const reports = (source, project) => source.project.toLowerCase() === project.key.replaceAll('.', '-').toLowerCase();
const matches = (value, pattern) => typeof value === 'string' && pattern.test(value);
const timestamp = value => matches(value, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/)
  && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;
const id = value => matches(value, /^[a-f0-9]{64}$/);

function localFile(dir, file) {
  if (typeof file !== 'string' || !file.trim() || /^[\\/]{2}/.test(file)
      || /[\0-\x1f:]/.test(process.platform === 'win32' ? file.replace(/^[a-z]:(?=[\\/])/i, '') : file)) throw Error();
  return path.resolve(dir, file);
}

function readJson(file, identify) {
  if (!fs.lstatSync(file).isFile()) throw Error();
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  try {
    const stat = fs.fstatSync(fd, { bigint: true });
    if (!stat.isFile() || stat.size > 128 * 1024) throw Error();
    identify?.(stat.dev, stat.ino);
    const size = Number(stat.size);
    const bytes = Buffer.alloc(size + 1);
    if (fs.readSync(fd, bytes) !== size) throw Error();
    return JSON.parse(bytes.toString('utf8', 0, size));
  } finally { fs.closeSync(fd); }
}

function bindings(manifest, read) {
  const file = localFile(process.cwd(), manifest);
  const entries = read(file);
  if (!Array.isArray(entries) || !entries.length || entries.length > 32) throw Error();
  const files = new Set(), keys = new Set();
  return entries.map(({ machine, system, project, file: name }, index) => {
    machine = machine.normalize('NFC');
    if (!/^[\p{L}\p{N}][\p{L}\p{M}\p{N} _-]{0,63}$/u.test(machine) || machine !== machine.trim()
        || machine.includes('  ') || !['windows', 'wsl'].includes(system)
        || !matches(project, /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/)) throw Error();
    const source = localFile(path.dirname(file), name);
    const windows = process.platform === 'win32' || /^\/mnt\/[a-z]\//i.test(source);
    const location = windows ? source.toLowerCase() : source;
    const key = JSON.stringify([machine, system, project]);
    if (files.has(location) || keys.has(key)) throw Error();
    files.add(location);
    keys.add(key);
    return { machine, system, project, index, file: source, history: new Map() };
  });
}

function refresh(source, report, now) {
  const { version, system, project, observedAt, warnings, runs } = report;
  if (version !== 1 || system !== source.system || project !== source.project || !timestamp(observedAt)
      || Date.parse(observedAt) > now || (source.latest && observedAt < source.latest)
      || !Array.isArray(warnings) || warnings.length > 1 || warnings.some(w => w !== 'journal-damage')
      || !Array.isArray(runs) || runs.length > 100) throw Error();
  const rows = new Map();
  for (const { run, attempt, at, status, task, workflow } of runs) {
    if (!id(run) || !id(attempt) || !timestamp(at) || rows.has(run + attempt)
        || !(verdicts.has(status) || ACTIVE.has(status) || status === 'unknown')) throw Error();
    rows.set(run + attempt, { run, attempt, at, status, observedAt,
      task: matches(task, /^[A-Z]{1,10}-[1-9]\d{0,8}$/) ? task : '',
      workflow: workflows.has(workflow) ? workflow : '' });
  }
  if (observedAt === source.latest) return;
  source.latest = observedAt;
  source.warning = warnings.length > 0;
  source.failed = false;
  for (const [key, row] of rows) source.history.set(key, row);
}

// The system this dashboard runs on, as a report names it (src/ui-run-snapshot.mjs); null for any other.
const hostSystem = () => (process.platform === 'win32' ? 'windows'
  : process.platform === 'linux' && /microsoft|wsl/i.test(os.release()) ? 'wsl' : null);

// DH-2881: the run numbers a project's journal holds, by the hash a report names them with; read again when it changed.
const journals = new Map();
function runsOf({ dir }) {
  try {
    const { mtimeMs, size } = fs.statSync(statePath(dir, 'runs.jsonl'));
    const known = journals.get(dir);
    if (known?.mtimeMs === mtimeMs && known.size === size) return known.runs;
    const runs = new Map();
    for (const { row } of runJournalRows(readRunJournal(dir))) if (typeof row?.run === 'string') runs.set(runHash(row.run), row.run);
    journals.set(dir, { mtimeMs, size, runs });
    return runs;
  } catch { return new Map(); }
}

const STATES = { running: 'In progress', failed: 'Failed', passed: 'Passed', other: 'Other' };
const FAILED = new Set(['blocked', 'failed', 'launch-failed']);
// The words of a state where they are not the recorded word itself.
const WORDS = { unknown: 'No result', 'launch-failed': 'Not started' };
const FILTERS = ['task', 'state', ...dimensions];

// The filters an address names. A value the page does not know matches no run (`unknown`) and is kept nowhere.
function filtersOf(query, sources) {
  const chosen = {};
  let unknown = false;
  for (const field of FILTERS) {
    const value = String(query.get(field) ?? '').trim();
    if (!value) continue;
    const known = field === 'task' ? /^(?:[a-z]{1,10}-)?[1-9]\d{0,8}$/i.test(value)
      : field === 'state' ? Object.hasOwn(STATES, value) : sources.some((s) => s[field] === value);
    if (known) chosen[field] = field === 'task' ? value.toUpperCase() : value;
    else unknown = true;
  }
  const page = query.get('page') ?? '';
  return { chosen, unknown, filtering: unknown || Object.keys(chosen).length > 0, page: /^[1-9]\d{0,8}$/.test(page) ? Number(page) : 1 };
}
const address = (chosen, page) => {
  const query = new URLSearchParams([...FILTERS.filter((k) => chosen[k]).map((k) => [k, chosen[k]]), ...(page ? [['page', page]] : [])]).toString();
  return escape(ALL_RUNS.href + (query && `?${query}`));
};
const distinct = (values) => [...new Set(values)];

// The folded control: a task field and one chip group per filter that has more than one value to choose from.
function filterControl({ chosen, filtering }, rows) {
  const values = {
    state: Object.keys(STATES).filter((state) => state === chosen.state || rows.some((r) => r.state === state)),
    ...Object.fromEntries(dimensions.map((field) => [field, distinct([...rows.map((r) => r.source[field]), chosen[field]].filter(Boolean)).sort()])),
  };
  const group = (title, field, name) => (values[field].length > 1 ? chipGroup(title, values[field], chosen[field], (v) => address({ ...chosen, [field]: v }), name) : '');
  const hidden = FILTERS.slice(1).filter((k) => chosen[k]).map((k) => `<input type="hidden" name="${k}" value="${escape(chosen[k])}" class="control">`).join('');
  return `<details class="more"${filtering ? ' open' : ''}><summary>Find a task or filter the runs</summary>
<div class="run-filters"><form class="run-filter" method="get" action="${ALL_RUNS.href}"><label>Task <input type="text" name="task" value="${escape(chosen.task)}" placeholder="task number" size="12" class="control"></label>${hidden}
<button type="submit" class="control">Filter</button>${filtering ? ` <a href="${ALL_RUNS.href}">Clear filters</a>` : ''}</form>
${group('State', 'state', (v) => STATES[v])}${group('Project', 'project')}${group('System', 'system', (v) => SYSTEMS[v])}${group('Machine', 'machine')}</div></details>`;
}

// Answers the page Runs on all systems for the panel's `projects`. DH-2637: its `inProgress(now)` answers the overview from
// the same reading and history. DH-2881: `count(now)` is the top bar's count of the reading the last page drew.
export function runSources(manifest, read = readJson, host = hostSystem()) {
  const head = (projects) => `<h1>${ALL_RUNS.title}</h1>${projects.length ? howLink(projects[0].key, 'workflows', 'runs-on-all-systems') : ''}`;
  const unavailable = (projects) => `${head(projects)}<p class="unavailable">Source list unavailable. Check HB_UI_SOURCES.</p>`;
  const uncounted = { why: 'Runs are not counted: the list of connected reports cannot be used' };
  let sources;
  try { sources = bindings(manifest, read); }
  catch { return Object.assign((query, now, projects = []) => unavailable(projects), { inProgress: () => null, count: () => uncounted }); }
  let usable = true;
  // Reads every report into its source's history; false when two sources opened one file.
  const observe = now => {
    // Check the opened files again after atomic replacements, before changing any history.
    const identities = new Set();
    let duplicate = false;
    const found = sources.map(source => {
      try {
        return read(source.file, (dev, ino) => {
          const key = dev + ':' + ino;
          if (identities.has(key)) duplicate = true;
          identities.add(key);
        });
      } catch { return null; }
    });
    usable = !duplicate;
    if (duplicate) return false;
    for (const source of sources) {
      try { refresh(source, found[source.index], now); } catch { source.failed = true; }
    }
    return true;
  };
  const problemOf = (source, now) => {
    const age = now - Date.parse(source.latest);
    return source.failed ? 'missing' : age >= 0 && age <= CURRENT_MS ? null : 'outdated';
  };
  // The runs a source's current report says are in progress.
  const active = (source, now) => (problemOf(source, now) ? [] : [...source.history.values()].filter(r => r.observedAt === source.latest && ACTIVE.has(r.status)));
  const severalMachines = distinct(sources.map((s) => s.machine)).length > 1;
  const systemOf = (s) => `${SYSTEMS[s.system]}${severalMachines ? ` (${s.machine})` : ''}`;
  const nameOf = (s) => `${escape(s.project)} on ${escape(systemOf(s))}`;

  // Every reported run, newest first: `state` is its filter group, `live` whether a current report has it in progress.
  function allRows(now) {
    return sources.flatMap((source) => {
      const going = new Set(active(source, now));
      return [...source.history].map(([key, row]) => {
        const live = going.has(row), unfinished = ACTIVE.has(row.status);
        return { ...row, key: `${source.index}-${key}`, source, live, ended: !unfinished && row.status !== 'unknown',
          state: live ? 'running' : FAILED.has(row.status) ? 'failed' : row.status === 'passed' ? 'passed' : 'other',
          sign: live || !unfinished ? sign(row.status, WORDS[row.status]) : sign('unknown', 'Last seen running') };
      });
    }).sort((a, b) => b.at.localeCompare(a.at));
  }

  function notes(shown, projects, now) {
    const problems = shown.flatMap((s) => {
      const problem = problemOf(s, now);
      if (!problem) return [];
      const age = s.latest && ago(s.latest, now, '');
      return [`<p class="unavailable">${problem === 'outdated' ? `${nameOf(s)} last reported ${age}; check that the job that writes its report still runs there.`
        : `The report of ${nameOf(s)} is missing or cannot be used; check that its file is in place and that the job that writes it still runs.${age ? ` The last good report came ${age}.` : ''}`}</p>`];
    });
    const workflowsOf = (p, words) => `<a href="/p/${encodeURIComponent(p.key)}/workflows">${words}</a>`;
    // The panel's project a report was made in: its journal holds one of the runs, or the report of this system has its name.
    const madeIn = (s, p) => { const runs = runsOf(p); return [...s.history.values()].some((r) => runs.has(r.run)) || (s.system === host && reports(s, p)); };
    const damaged = shown.filter((s) => s.warning && !s.failed).map((s) => { const p = projects.find((q) => madeIn(s, q)); return p ? workflowsOf(p, nameOf(s)) : nameOf(s); });
    const absent = projects.filter((p) => runsOf(p).size && !sources.some((s) => madeIn(s, p))).map((p) => workflowsOf(p, escape(p.name)));
    return { problems: problems.join(''),
      below: `${damaged.length ? `<p class="muted">Damaged entries were skipped in the runs of ${damaged.join(', ')}. The project's Workflows view says when one matters; without a note there, nothing needs doing.</p>` : ''}${
        absent.length ? `<p class="muted">No connected report holds the runs of ${absent.join(', ')}.</p>` : ''}` };
  }

  // DH-2897: `titles`: the task titles by id of each of the panel's projects, where they are there (taskTitles).
  const combined = (query, now, projects = [], titles = new Map()) => {
    if (!observe(now)) return unavailable(projects);
    const filters = filtersOf(query, sources);
    const { chosen, unknown, filtering, page } = filters;
    const rows = allRows(now);
    const shown = unknown ? [] : sources.filter((s) => dimensions.every((k) => !chosen[k] || s[k] === chosen[k]));
    const found = rows.filter((r) => shown.includes(r.source) && (!chosen.state || r.state === chosen.state)
      && (!chosen.task || (chosen.task.includes('-') ? r.task === chosen.task : r.task.endsWith(`-${chosen.task}`))));
    const live = found.filter((r) => r.live), past = found.filter((r) => !r.live);
    const from = (page - 1) * LIMITS.recent, part = past.slice(from, from + LIMITS.recent);

    // A column that would repeat one value in every row is left out.
    const byProject = distinct(shown.map((s) => s.project)).length > 1, bySystem = distinct(shown.map(systemOf)).length > 1;
    const headers = ['Task', byProject && 'Project', 'Workflow', 'State', 'When', bySystem && 'System'].filter(Boolean);
    const tr = (r) => {
      const holder = projects.find((p) => runsOf(p).has(r.run));
      const known = holder ?? projects.find((p) => reports(r.source, p));
      return `<tr data-key="${r.key}">${taskCell(known?.key, r.task, titles.get(known)?.get(r.task))}${byProject ? `<td class="run-lead">${escape(r.source.project)}</td>` : ''}<td class="ov-nowrap">${workflowLink(holder && runHref(holder, runsOf(holder).get(r.run)), r.workflow || null)}</td><td>${r.sign}</td><td class="when">${ago(r.at, now, r.ended ? 'Ended' : 'Started')}</td>${bySystem ? `<td class="ov-nowrap">${escape(systemOf(r.source))}</td>` : ''}</tr>`;
    };
    const list = (some, key) => runList('runs', headers, some.map(tr), { box: 'runs-scroll', key, limit: Infinity });

    // Running now heads the first page; with a filter a list without a run is left out.
    const running = page > 1 || (filtering && !live.length) ? ''
      : `<section class="all-runs" id="running-now"><h2>Running now</h2>${live.length ? list(live, 'fold:all-running') : '<p class="empty">Nothing is running in the current reports.</p>'}</section>`;
    const range = part.length ? pagerLine(`Runs ${from + 1}–${from + part.length} of ${past.length}`, page > 1 && address(chosen, page - 1), from + part.length < past.length && address(chosen, page + 1)) : '';
    const earlier = filtering && !past.length ? ''
      : `<section class="all-runs" id="earlier-runs"><h2>Earlier runs</h2>${part.length ? list(part, 'fold:all-earlier') + range
        : past.length ? `<p class="empty">No runs on page ${page}. <a href="${address(chosen, 1)}">Go to page 1</a></p>` : '<p class="empty">No earlier runs.</p>'}</section>`;
    const { problems, below } = notes(shown, projects, now);
    return `${head(projects)}<p class="muted">What runs now and what ran earlier, in every project and system that sends its reports to this panel.</p>
${filterControl(filters, rows)}
<div data-live="all-runs">${problems}${found.length || !filtering ? running + earlier : `<p class="empty">No run matches this filter. <a href="${ALL_RUNS.href}">Show all runs</a></p>`}${below}</div>`;
  };
  // Each source's runs in progress (a paused one is not) and the age of its report in ms, or `problem` in their place;
  // null when the source list cannot be used.
  const inProgress = now => (!observe(now) ? null : sources.map((source) => {
    const { machine, system, project, latest } = source;
    const problem = problemOf(source, now);
    const running = active(source, now).filter(r => r.status !== 'paused').length;
    return { machine, system, project, own: system === host, ...(problem ? { problem } : { running, ageMs: now - Date.parse(latest) }) };
  }));
  const count = now => {
    if (!usable) return uncounted;
    const runs = sources.flatMap((s) => active(s, now));
    const paused = runs.filter((r) => r.status === 'paused').length;
    return { count: runs.length - paused, paused };
  };
  return Object.assign(combined, { inProgress, count });
}
