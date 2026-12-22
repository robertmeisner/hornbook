import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { escapeHtml as escape } from './ui-components.mjs';
import { verdicts, workflows } from './ui-run-snapshot.mjs';
import { ACTIVE } from './ui-workflows.mjs';

const dimensions = ['machine', 'system', 'project'];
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

// Answers the Combined runs page. DH-2637: its `inProgress(now)` answers the overview from the same reading and history.
export function runSources(manifest, read = readJson, host = hostSystem()) {
  const unavailable = '<h1>Combined runs</h1><a href="/overview">All projects</a><p>Source list unavailable. Check HB_UI_SOURCES.</p>';
  let sources;
  try { sources = bindings(manifest, read); }
  catch { return Object.assign(() => unavailable, { inProgress: () => null }); }
  // Reads every report into its source's history; false when two sources opened one file.
  const observe = now => {
    // Check the opened files again after atomic replacements, before changing any history.
    const identities = new Set();
    let duplicate = false;
    const reports = sources.map(source => {
      try {
        return read(source.file, (dev, ino) => {
          const key = dev + ':' + ino;
          if (identities.has(key)) duplicate = true;
          identities.add(key);
        });
      } catch { return null; }
    });
    if (duplicate) return false;
    for (const source of sources) {
      try { refresh(source, reports[source.index], now); } catch { source.failed = true; }
    }
    return true;
  };
  const combined = (query, now) => {
    if (!observe(now)) return unavailable;
    const filters = dimensions.map(field => {
      const options = [...new Set(sources.map(s => s[field]))].map(value =>
        `<option${query.get(field) === value ? ' selected' : ''}>${escape(value)}</option>`);
      return `<label>${field[0].toUpperCase() + field.slice(1)} <select name="${field}"><option value="">All</option>${options.join('')}</select></label>`;
    });
    const notices = [], rows = [];
    for (const source of sources) {
      if (!dimensions.every(field => !query.get(field) || query.get(field) === source[field])) continue;
      const labels = dimensions.map(field => escape(source[field]));
      if (source.failed || source.warning) notices.push(`<p>${labels.join(' · ')} — ${source.failed ? 'unavailable' : 'journal-damage (some entries skipped)'}</p>`);
      for (const [key, row] of source.history) {
        const age = now - Date.parse(row.observedAt);
        const stale = source.failed || source.latest !== row.observedAt || age < 0 || age > 60000;
        const cells = [...labels, row.at, row.observedAt, stale ? 'Stale · last seen ' + row.status : row.status,
          row.task, row.workflow, row.run, row.attempt];
        rows.push({ at: row.at, html: `<tr data-key="${source.index}-${key}"><td>${cells.join('</td><td>')}</td></tr>` });
      }
    }
    rows.sort((a, b) => b.at.localeCompare(a.at));
    return `<h1>Combined runs</h1><p><a href="/overview">All projects</a></p>
      <form class="panel" method="get" action="/combined-runs">${filters.join(' ')} <button>Filter</button> <a href="/combined-runs">Clear filters</a></form>
      <section data-live="runs">${notices.join('')}${rows.length ? `<div class="runs-scroll"><table class="runs">
      <thead><tr><th>Machine</th><th>System</th><th>Project</th><th>Event (UTC)</th><th>Observed (UTC)</th><th>Status</th><th>Task</th><th>Workflow</th><th>Run</th><th>Attempt</th></tr></thead>
      <tbody>${rows.map(r => r.html).join('')}</tbody></table></div>` : '<p>No matching runs.</p>'}</section>`;
  };
  // Each source's runs in progress (a paused one is not) and the age of its report in ms, or `problem` in their place;
  // null when the source list cannot be used.
  const inProgress = now => (!observe(now) ? null : sources.map(({ machine, system, project, failed, latest, history }) => {
    const ageMs = now - Date.parse(latest);
    const problem = failed ? 'missing' : ageMs >= 0 && ageMs <= 60000 ? null : 'outdated';
    const running = [...history.values()].filter(r => r.observedAt === latest && r.status !== 'paused' && ACTIVE.has(r.status)).length;
    return { machine, system, project, own: system === host, ...(problem ? { problem } : { running, ageMs }) };
  }));
  return Object.assign(combined, { inProgress });
}
