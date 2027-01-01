// DH-1233: the read-only Metrics view of hb ui. It renders what `hb metrics --json` reports for the selected project and
// computes no measure: every value, sample size, coverage and source is shown as the report gives it. The one comparison it
// makes (DH-1390) sets two reported values side by side for one direction word: lower, higher or same. Measures are grouped by
// model cohort (provider, model, class and thinking effort) and never pooled across cohorts; the current window sits beside
// the previous one. The three cross-cohort comparisons (`hb metrics --view ...`, DH-1176) are separate, labelled addresses.
// A missing measure is named as missing with its coverage, never shown as zero. DH-1258: a page whose read is pending
// answers at once with a notice; DH-1748: the notice is a marked part the page script fills in place, with no reload.
// DH-1474: a request answers from the kept reads of the report, the model comparison and the three trend reports. DH-1571: nothing is read at page start or on a timer; each request
// queues the reads it needs, and a kept read is served and read again ten minutes after its last try ended. DH-2885: two
// reads run at a time, never two of one project; the last finished reports are kept on disk too, so a restarted page shows
// them at once, with their age.
// A measure table shows at most five rows, with a link to the address that shows the whole table. DH-1264: the page opens
// with a dashboard of one model cohort (six headline tiles (DH-1747: Spend added, ahead of the pickers), a Period selector, a build-time line chart, a step-time bar
// chart and a model comparison) read from the same default report and `headline`. DH-1390: the dashboard answers five
// questions (faster, cheaper, passing first time, where the time goes, which cohort did the work), and the measure tables
// below it sit in one closed fold for the shown cohort only; a cohort with no runs in the period is left out. DH-1431: each
// tile also carries a trend line of six weekly values of the shown cohort, read from three 7-day reports (each giving two
// weeks), with its first-to-last change as a direction word and a percent of the first value, and a tick per release.
// DH-2884: one line above the tiles names the group whose runs the numbers cover and its share of all runs; ranCohorts and
// dashCohort are the one place that says which groups ran and which one is shown.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { keptReports } from '../components/backlog/lib/cache.mjs';
import { REPORT_SCHEMA } from './metrics.mjs';
import { stepOf } from './metrics-cohorts.mjs';
import { MODEL_CLASSES } from './model-classes.mjs';
import { ago, chip, details, escapeHtml as esc, howLink, label, panel, problems, stageLabel, table, tabs } from './ui-components.mjs';
import { duration, money, percent, tokenText, tokens as tokenCount, unitsJoined } from './ui-numbers.mjs';
import { SIDE_STYLE, sideBySide } from './ui-metrics-projects.mjs';
import { recordedMetrics } from './ui-metrics-recorded.mjs';
import { missedBuilds, runRecorded } from './ui-metrics-reasons.mjs';
import { waitingFor } from './ui-shell.mjs';
import { NOUN } from './ui-workflows.mjs';

const HB = path.resolve(import.meta.dirname, '../bin/hb.mjs');
// The hb a report is made by, read again for each: an hb updated in place answers with its new version at once.
const hbVersion = () => { try { return JSON.parse(fs.readFileSync(path.resolve(import.meta.dirname, '../package.json'), 'utf8')).version ?? null; } catch { return null; } };
// DH-2885: a report that says nothing for this long is stopped, however long it takes in all.
const SILENCE_MS = 15 * 60 * 1000;
const PROGRESS = /^hb metrics: read(?:ing)? (?:(\d+) of )?(\d+) (runs|ledger changes)\b/;
const GOES_ON = 'the next look goes on from what was read';
const lastLine = (text) => String(text ?? '').trim().split('\n').at(-1) ?? '';

// The default reader: `hb metrics <args> --json` for the project's checkout, in a child process so the page keeps serving.
// `progress(read, total, what)` is called for each progress line. `silenceMs` and `program` are there for its test.
export function readMetrics(project, args, signal, { silenceMs = SILENCE_MS, program = HB, progress } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [program, 'metrics', ...args, '--project', project.dir, '--json'], {
      cwd: project.dir, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], signal,
      env: { ...process.env, HB_PROJECT: project.dir, HB_ACTOR: '', HB_SESSION: '' },
    });
    let out = '', rest = '', err = '', silent = false, timer;
    const heard = () => { clearTimeout(timer); timer = setTimeout(() => { silent = true; child.kill(); }, silenceMs); };
    heard();
    child.stdout.setEncoding('utf8').on('data', (d) => { out += d; });
    child.stderr.setEncoding('utf8').on('data', (d) => {
      const lines = (rest + d).split('\n');
      rest = lines.pop();
      for (const line of lines) {
        heard();
        const told = PROGRESS.exec(line);
        if (told) progress?.(Number(told[1] ?? 0), Number(told[2]), told[3]);
        else if (line.trim()) err = line;
      }
    });
    child.once('error', (error) => { clearTimeout(timer); reject(error); });
    child.once('close', (code, stopped) => {
      clearTimeout(timer);
      if (silent) return reject(new Error(`it made no progress for ${Math.round(silenceMs / 60000)} min and was stopped; ${GOES_ON}`));
      if (stopped) return reject(new Error(`it was stopped before it was done; ${GOES_ON}`));
      if (code !== 0) return reject(new Error(lastLine(rest) || err || lastLine(out) || `hb metrics exited ${code}`));
      try { resolve(JSON.parse(out)); } catch { reject(new Error('hb metrics answered no JSON report')); }
    });
  });
}

const reads = new WeakMap();
const readsOf = (project) => reads.get(project) ?? reads.set(project, new Map()).get(project);
// DH-1571: one demand queue per page (its abort signal), or per project for a caller with no signal, in demand order; a
// queued read of a page that stopped is dropped. DH-2885: two reads run at a time and never two of one project, so a big
// project holds no small one up and no two processes replay one ledger.
const AT_A_TIME = 2;
const queues = new WeakMap();
function pump(queue) {
  for (let i = 0; i < queue.jobs.length;) {
    const job = queue.jobs[i];
    if (!job.signal?.aborted && (queue.busy.size >= AT_A_TIME || queue.busy.has(job.project))) { i += 1; continue; }
    queue.jobs.splice(i, 1);
    if (job.signal?.aborted) { job.drop(); continue; }
    queue.busy.add(job.project);
    job.run().finally(() => { queue.busy.delete(job.project); pump(queue); });
  }
}
// DH-1748: per project, how long its newest good read took, from the read's start to its end on the process clock (a
// read settles outside any request, so the request clock cannot time it).
const took = new WeakMap();
// DH-2885: per project with a read outstanding, how many are and the entries asked for since the first of them. None of
// these is read again before all have ended, and the ten minutes to the next read count from that end: reports slower
// than ten minutes would otherwise be due again as fast as they come, for as long as a page is open.
const rounds = new WeakMap();
// A read that never rejects: `done` is set when it settles. By the request clock, `at` is when a request asked for it,
// `from` when its reading started and `ended` when that ended; `by` is the hb that reads it and `progress` how far it is.
function begin(project, read, args, signal, at) {
  const entry = { project, done: false, at }, asked = Date.now(), clock = () => at + Date.now() - asked;
  const round = rounds.get(project) ?? rounds.set(project, { left: 0, asked: [] }).get(project);
  round.left += 1;
  round.asked.push(entry);
  entry.settled = new Promise((resolve) => {
    const end = () => {
      entry.done = true;
      entry.ended = clock();
      round.left -= 1;
      if (!round.left) { rounds.delete(project); for (const e of round.asked) e.ended = entry.ended; }
      resolve();
    };
    const key = signal ?? project;
    const queue = queues.get(key) ?? queues.set(key, { busy: new Set(), jobs: [] }).get(key);
    queue.jobs.push({
      project,
      signal,
      run: () => {
        const start = Date.now(), from = clock(), by = hbVersion();
        Object.assign(entry, { running: true, from, by });
        const progress = (...told) => { entry.progress = told; };
        return Promise.resolve().then(() => read(project, args, signal, { progress })).then((value) => {
          entry.value = value;
          took.set(project, Date.now() - start);
          keptReports(project.dir).save(args, { hb: by, at: from, ended: clock(), value });
        }).catch((error) => { entry.error = error ?? new Error('unreadable'); }).finally(end);
      },
      drop: () => { entry.error = new Error('the page stopped'); entry.forget?.(); end(); },
    });
    pump(queue);
  });
  return entry;
}
function keep(project, args, entry) {
  const mine = readsOf(project), key = JSON.stringify(args);
  mine.set(key, Object.assign(entry, { forget: () => { if (mine.get(key) === entry) mine.delete(key); } }));
  return entry;
}
// DH-2885: the last finished report of this checkout and question, from the disk, or null; one of another hb version
// counts when it has the shape this one draws. `spoiled` holds the projects of which a view could not draw one.
const spoiled = new WeakSet();
function lastKept(project, args, now) {
  const kept = spoiled.has(project) ? null : keptReports(project.dir).load(args);
  const value = kept?.value, p = value?.projects?.[0];
  const whole = value?.schemaVersion === REPORT_SCHEMA && (args.includes('--view') ? Array.isArray(p?.columns) : value.measures && p?.current && p.previous);
  if (!whole || !Number.isFinite(kept.at) || !Number.isFinite(kept.ended)) return null;
  if (!took.has(project)) took.set(project, Math.max(0, kept.ended - kept.at));
  const from = Math.min(kept.at, now);
  return keep(project, args, { project, disk: true, done: true, at: from, from, ended: Math.min(kept.ended, now), by: kept.hb, value });
}
// Draws a view; when that fails over reports from the disk they count as none, and it is drawn once more.
function drawn(project, draw) {
  try { return draw(); } catch (error) {
    const mine = readsOf(project), old = [...mine].filter(([, e]) => e.disk);
    if (!old.length) throw error;
    spoiled.add(project);
    for (const [key, e] of old) { if (e.renewing) keep(project, JSON.parse(key), e.renewing); else mine.delete(key); }
    return draw();
  }
}
// DH-1571: a good kept read is served as it is and renewed once when it is due: this long after the last try for it
// ended, well or badly, or at once when another hb version made it.
const STALE_MS = 10 * 60 * 1000;
const due = (entry, now) => entry.done && !entry.error && !entry.renewing && !rounds.get(entry.project)?.asked.includes(entry)
  && (now - entry.ended >= STALE_MS || (!entry.failed && entry.by !== hbVersion()));
// One kept read per project and address; a request starts one only when none is kept, in memory or on the disk.
function cached(project, read, args, signal, now) {
  const kept = readsOf(project).get(JSON.stringify(args)) ?? lastKept(project, args, now);
  if (!kept) return keep(project, args, begin(project, read, args, signal, now));
  if (due(kept, now)) renew(project, read, args, signal, now, kept);
  return kept;
}
// The renewal replaces the kept read when it settles good; a failed one leaves it, with the reason.
function renew(project, read, args, signal, now, old) {
  const entry = old.renewing = begin(project, read, args, signal, now);
  rounds.get(project).asked.push(old);
  entry.settled.then(() => {
    old.renewing = null;
    if (entry.error) old.failed = reason(entry);
    else if (readsOf(project).get(JSON.stringify(args)) === old) keep(project, args, entry);
  });
}
const reason = (entry) => lastLine(entry.error.message ?? entry.error) || 'unreadable';
// A settled read's outcome; a failure is named and then dropped, so the next request tries again, but not while other
// reads of the project run: a page that looks on for those would start it over and over (DH-2885).
function outcome(entry) {
  if (!entry.error) return { value: entry.value };
  if (!rounds.has(entry.project)) entry.forget();
  return { problem: `hb metrics could not be read: ${reason(entry)}` };
}
// DH-2885: how old the oldest of the shown reports is, counted from the start of its reading, which other hb made one of
// them, and whether a new one is being made or the last try failed: `{ ms, html }`, or null when none is shown.
function ageOf(shown, now) {
  const good = shown.filter((e) => e?.done && !e.error);
  if (!good.length) return null;
  const from = Math.min(...good.map((e) => e.from)), version = hbVersion();
  const other = good.find((e) => e.by && e.by !== version), failed = good.find((e) => e.failed);
  const next = good.some((e) => e.renewing) ? ' · a new report is being made' : failed ? ` · the last try for a new report failed: ${esc(failed.failed)}` : '';
  return { ms: now - from, html: `Read ${ago(new Date(from).toISOString(), now)}${other ? ` · made by hb ${esc(other.by)}` : ''}${next}` };
}
// The age line of a Metrics view, empty while it shows no report. For the page script, `data-shown` names each shown
// report by its place and start, and `data-renewing` says that a new one is being made.
function ageLine(shown, now) {
  const names = shown.flatMap((e, i) => (e?.done && !e.error ? [`${i}-${e.from}`] : []));
  return `<p id="metrics-age" class="metrics-age" data-shown="${names.join(' ')}"${shown.some((e) => e?.renewing) ? ' data-renewing' : ''}>${ageOf(shown, now)?.html ?? ''}</p>`;
}

// ---- the address ----------------------------------------------------------------------------------------------------

const DATE = /^(?:\d{4}|\+\d{6})-\d\d-\d\d(?:T[0-9:.]+(?:Z|[+-]\d\d:\d\d))?$/;
const STEP = /^[a-z][a-z0-9-]*\.[a-z][a-z0-9-]*$/i;
const MODEL = /^[^/\s]+\/\S+$/;
const VIEWS = {
  'effort-ladder': { label: 'Effort ladder', what: (sel) => `One model, its thinking efforts side by side, on ${sel.step}`, needs: 'model' },
  'class-ladder': { label: 'Class ladder', what: (sel) => `The model classes side by side on ${sel.step}`, needs: null },
  provider: { label: 'Provider within a class', what: (sel) => `The providers and models of one class side by side on ${sel.step}`, needs: 'class' },
};

const DAY_MS = 86400000;
const PERIODS = ['7', '14', '30'];
const utcDate = (ms) => new Date(ms).toISOString().slice(0, 10);

// The period the address names: `days` (7 is the command's default window; 14 and 30 end at tomorrow's UTC date, so the
// arguments hold for a whole UTC day), else `since` and `until` (UTC dates or ISO timestamps), else the default window.
// A wrong `days` is a note and the selector reads custom; a wrong `since` or `until` is a problem that stops the page.
function periodOf(query, now) {
  const days = query.get('days');
  if (PERIODS.includes(days)) {
    const until = (Math.floor(now / DAY_MS) + 1) * DAY_MS;
    return { args: days === '7' ? [] : ['--since', utcDate(until - days * DAY_MS), '--until', utcDate(until)], params: [['days', days]], problems: [], notes: [], days };
  }
  const args = [], params = [], problems = [];
  const notes = days === null ? [] : [`days must be 7, 14 or 30, not "${days}"`];
  for (const key of ['since', 'until']) {
    const value = query.get(key);
    if (!value) continue;
    if (!DATE.test(value)) problems.push(`${key} must be a UTC date such as 2026-11-01 or an ISO timestamp with a zone, not "${value}"`);
    else { args.push(`--${key}`, value); params.push([key, value]); }
  }
  return { args, params, problems, notes, days: params.length || notes.length ? 'custom' : '7' };
}
const addr = (key, tail, params) => {
  const q = new URLSearchParams(params.filter(([, v]) => v)).toString();
  return `/p/${encodeURIComponent(key)}/metrics${tail}${q ? `?${q}` : ''}`;
};

// ---- rendering ------------------------------------------------------------------------------------------------------

const period = (name, w) => `<div class="period">${label(name)}<span class="period-range">${esc(w?.since)} to ${esc(w?.until)}</span><span class="period-note">UTC, from the start up to the end</span></div>`;

function metricTabs(key, params, current) {
  const links = [['', 'By model cohort'], ...Object.entries(VIEWS).map(([id, v]) => [`/${id}`, v.label])];
  return tabs('Metrics views', links.map(([tail, text]) => [addr(key, tail, params), text]), addr(key, current, params));
}

// The measures the page shows, in the order a person reads them; tool-call and component measures stay in `hb metrics`.
const GROUPS = [
  ['Flow', (id) => id.startsWith('flow.')],
  ['Quality', (id) => id.startsWith('quality.')],
  ['Test time', (id) => ['timing.suite.ms', 'timing.build.share', 'timing.wait.ms', 'timing.rerun.ms'].includes(id)],
  ['Time per step', (id) => id === 'timing.step.ms'],
  ['Cost', (id) => /^(task|step|model)\./.test(id)],
  ['Reliability', (id) => id.startsWith('reliability.')],
  ['Runs', (id) => id === 'runs.count'],
];

const SPECIAL = ['unknown', 'mixed', 'none'];
// The markup of a row's scope; a stage reads as in every other view (DH-3182).
const scopeOf = (row) => {
  const dims = Object.entries(row.dimensions ?? {}).map(([k, v]) => `${esc(k)} ${k === 'stage' && v ? stageLabel(v) : esc(v ?? 'unattributed')}`);
  if (row.size !== undefined) dims.push(`size ${esc(row.size)}`);
  return dims.length ? dims.join(', ') : 'whole cohort';
};
const rowKey = (row) => JSON.stringify([row.measureId, Object.entries(row.dimensions ?? {}).sort(([a], [b]) => (a < b ? -1 : 1)), row.size ?? null]);

// One value as the report gives it, with its sample, eligible count and coverage. A null or absent value is a named gap.
const measureFormats = new Map([['ms', 'duration'], ['rate', 'rate'], ['USD', 'usd'], ['tokens', 'tokens']]);

function cellOf(row, unit) {
  if (!row) return '<span class="gap">missing</span> <span class="meta">this window reports no row for it</span>';
  const facts = `coverage ${esc(row.sourceCoverage ?? 'unknown')}, sample ${esc(row.sampleSize ?? 'unknown')} of ${esc(row.eligibleCount ?? 'unknown')}${'missingCount' in row ? `, missing ${esc(row.missingCount ?? 'unknown')}` : ''}`;
  if (row.value === null || row.value === undefined) return `<span class="gap">missing</span> <span class="meta">${facts}</span>`;
  const format = measureFormats.get(unit);
  if (format && known(row.value)) return `<strong title="${row.value} ${unit}">${esc(FORMATS[format](row.value))}</strong> <span class="meta">${facts}</span>`;
  return `<strong>${esc(typeof row.value === 'object' ? JSON.stringify(row.value) : row.value)}</strong> <span class="unit">${esc(unit ?? '')}</span> <span class="meta">${facts}</span>`;
}

const setupOf = (s) => [s.provider === 'codex' && 'Codex', s.model, s.effort].filter(Boolean).join(' ');
// DH-1855: `all` is the report's cohort list. A cohort sharing its name with others there gets ` · ` and the fewest steps,
// from the front, on which the group's setups differ (its own step order first, then steps only others have) that tell it
// from every other: `<step> <model> <effort>`, or `no <step>` for a step it lacks.
function apart(entry, title, all) {
  const twins = (all ?? []).filter((c) => c.key !== entry.key && cohortLabel(c.key, c).title === title);
  if (!twins.length) return title;
  const setups = (c) => new Map((c.steps ?? []).map((s) => [s.step, setupOf(s)]));
  const mine = setups(entry), theirs = twins.map(setups);
  const differ = [...new Set([...mine.keys(), ...theirs.flatMap((m) => [...m.keys()])])]
    .filter((step) => new Set([mine, ...theirs].map((m) => m.get(step))).size > 1);
  const told = [];
  for (const step of differ) {
    if (theirs.every((m) => told.some((t) => m.get(t) !== mine.get(t)))) break;
    told.push(step);
  }
  return told.length ? `${title} · ${told.map((t) => (mine.has(t) ? `${t} ${mine.get(t)}` : `no ${t}`)).join(', ')}` : title;
}

function cohortLabel(key, entry, all) {
  if (key === 'none') return { title: 'No model cohort', note: 'Lane and integration checks, and tasks no build touched. This is not a total of the cohorts and never combines them.' };
  if (key === 'unknown') return { title: 'Model setup unknown', note: 'Runs whose records do not show which models they used. Kept apart; it is not a total.' };
  if (key === 'mixed') return { title: 'Mixed setups', note: 'Tasks built under more than one model setup. Kept apart; it is not a total.' };
  const steps = (entry?.steps ?? []).map((s) => `<li><code>${esc(entry.workflow ?? '')}.${esc(s.step)}</code> ${esc(s.provider)}/${esc(s.model)} ${chip(s.class)} ${chip(`effort ${s.effort ?? 'unset'}`)}</li>`).join('');
  // DH-1851: the work it ran (the Workflows view's noun, plural) and each distinct setup once; the hover lists every step.
  const setups = [...new Set((entry?.steps ?? []).map(setupOf))];
  const work = entry?.workflow ? (NOUN[entry.workflow] ? `${NOUN[entry.workflow]}s` : entry.workflow) : null;
  const hover = (entry?.steps ?? []).map((s) => `${entry.workflow ?? ''}.${s.step} ${s.provider}/${s.model} effort ${s.effort ?? 'unset'}`).join('\n');
  const title = setups.length ? [work, setups.join(' + ')].filter(Boolean).join(' · ') : key;
  return { title: all ? apart(entry ?? { key }, title, all) : title, hover, key, steps };
}
// The hover attribute of a cohort's name: its steps' setups, none for a group with no steps.
const hoverOf = (label) => (label.hover ? ` title="${esc(label.hover)}"` : '');
// A cohort's name with its hover.
const nameOf = (key, entry, all) => { const label = cohortLabel(key, entry, all); return `<span${hoverOf(label)}>${esc(label.title)}</span>`; };

const COLUMNS = '<colgroup><col style="width:26%"><col style="width:13%"><col style="width:22%"><col style="width:22%"><col style="width:17%"></colgroup>';

const ROWS = 5;
const whole = (k) => { const [, dims, size] = JSON.parse(k); return !dims.length && size === null; };

// One cohort's measure tables, each cut to ROWS rows (whole-cohort rows first) with a link to `full(cohort, group)`, the
// address of that whole table; `group` names the one table shown in full.
function cohortSection(report, project, key, full, group) {
  const label = cohortLabel(key, project.cohorts?.find((c) => c.key === key), project.cohorts ?? []);
  const mine = (w) => new Map((w?.rows ?? []).filter((r) => r.cohort === key && report.measures?.[r.measureId]).map((r) => [rowKey(r), r]));
  const [now, before] = [mine(project.current), mine(project.previous)];
  const tables = GROUPS.filter(([name]) => !group || name === group).map(([name, wanted]) => {
    const keys = [...new Set([...now.keys(), ...before.keys()])].filter((k) => wanted(JSON.parse(k)[0]));
    if (!keys.length) return '';
    const order = Object.keys(report.measures);
    keys.sort((a, b) => whole(b) - whole(a) || order.indexOf(JSON.parse(a)[0]) - order.indexOf(JSON.parse(b)[0]) || (a < b ? -1 : 1));
    const shown = group ? keys : keys.slice(0, ROWS);
    const more = shown.length < keys.length ? `<p class="more">showing ${shown.length} of ${keys.length} · <a href="${esc(full(key, name))}">the whole table</a></p>` : '';
    const body = shown.map((k) => {
      const row = now.get(k) ?? before.get(k);
      const m = report.measures[row.measureId];
      return `<tr><th scope="row"><span title="${esc(m.definition)}">${esc(m.name)}</span> <code>${esc(row.measureId)}</code></th><td data-label="Scope">${scopeOf(row)}</td><td data-label="Current">${cellOf(now.get(k), m.unit)}</td><td data-label="Previous">${cellOf(before.get(k), m.unit)}</td><td class="source" data-label="Source">${esc(m.source)}</td></tr>`;
    }).join('');
    return `<h3>${name}</h3><div class="table-wrap">${table('metrics', ['Measure', 'Scope', 'Current', 'Previous', 'Source'], body, COLUMNS)}</div>${more}`;
  }).join('');
  return `<section class="cohort" data-cohort="${esc(key)}"><h2${hoverOf(label)}>${esc(label.title)}</h2>${label.key ? `<p class="cohort-key"><code>${esc(label.key)}</code></p>` : ''}${label.steps ? `<ul class="cohort-steps">${label.steps}</ul>` : `<p class="cohort-note">${esc(label.note)}</p>`}${tables || '<p class="empty">The report holds no measures for this cohort.</p>'}</section>`;
}

const sourcesLine = (coverage) => {
  const parts = Object.entries(coverage ?? {}).filter(([, v]) => v && typeof v.status === 'string').map(([k, v]) => `${esc(k)} ${esc(v.status)}`);
  return parts.length ? `<p class="stable">Sources: ${parts.join(', ')}.</p>` : '';
};

// `params` is the address's period; with `only` ({ cohort, group }) the view shows that one table in full. `dashboard` is
// the markup that opens the page above every measure table.
export function defaultView(project, report, params, only, dashboard = () => '', asked = null) {
  const p = report.projects?.[0];
  if (!p || !report.measures) return problems(['the report names no project or no measures']);
  const keys = [...new Set([...(p.current?.rows ?? []), ...(p.previous?.rows ?? [])].map((r) => r.cohort).filter((k) => k !== undefined))];
  const full = (cohort, group) => addr(project.key, '', [...params, ['cohort', cohort], ['group', group]]);
  if (only) {
    if (!keys.includes(only.cohort) || !GROUPS.some(([name]) => name === only.group)) return problems([`the report holds no ${only.group} table for cohort ${only.cohort}`]);
    return `<div class="periods">${period('Current period', p.current)}${period('Previous period', p.previous)}</div>${cohortSection(report, p, only.cohort, full, only.group)}`;
  }
  // The fold shows the dashboard's cohort, or a group (none, unknown, mixed) the address asks for and the report holds.
  const shown = SPECIAL.includes(asked) && keys.includes(asked) ? asked : dashCohort(p, asked);
  const completed = new Set([...(p.current?.rows ?? []), ...(p.previous?.rows ?? [])]
    .filter(r => r.measureId === 'flow.landing.wait' && (r.eligibleCount || r.sampleSize || r.missingCount)).map(r => r.cohort));
  const links = [...completed].map(key => {
    const title = cohortLabel(key, p.cohorts?.find(c => c.key === key), p.cohorts).title;
    return `<a href="${esc(full(key, 'Flow'))}">${esc(title)}</a>`;
  });
  const change = p.cohortChange ?? {};
  const list = (items) => (items?.length ? items.map((k) => `<code>${esc(k)}</code>`).join(', ') : 'none');
  const title = shown ? nameOf(shown, p.cohorts?.find((c) => c.key === shown), p.cohorts ?? []) : null;
  return `${dashboard(p)}<h2 class="all-measures">Measures</h2>${howLink(project.key, 'metrics', 'the-measure-tables')}${links.length ? details('Flow by completion cohort', `<div class="cohort-links">${links.join('')}</div>`) : ''}<details class="measures-fold"><summary>${title ? `Measure tables for ${title}` : 'Measure tables'}</summary><div class="periods">${period('Current period', p.current)}${period('Previous period', p.previous)}</div>
<p class="stable">Cohorts only in the current period: ${list(change.onlyCurrent)}. Only in the previous period: ${list(change.onlyPrevious)}.</p>
${sourcesLine(p.coverage)}
${shown ? cohortSection(report, p, shown, full) : ''}</details>
<p class="chat-note">Tool-call and component measures are left to <code>hb metrics</code>.</p>`;
}

// What the cross-cohort views offer: the steps present in the report, and for a step its models and classes. DH-1786: each
// also counts its current-period runs (the summed sample size of its `timing.step.ms` rows), and per model and class, only
// for rows whose cohort the report lists with that step bound, so unknown, mixed and none rows never count. The counts only
// choose the defaults; they are never shown.
function choices(p) {
  const steps = new Map();
  const add = (map, key, n) => map.set(key, (map.get(key) ?? 0) + n);
  for (const c of p?.cohorts ?? []) {
    for (const s of c.steps ?? []) {
      const id = `${c.workflow}.${s.step}`;
      const at = steps.get(id) ?? { models: new Set(), classes: new Set(), runs: 0, modelRuns: new Map(), classRuns: new Map() };
      at.models.add(`${s.provider}/${s.model}`);
      if (MODEL_CLASSES.includes(s.class)) at.classes.add(s.class);
      steps.set(id, at);
    }
  }
  for (const r of p?.current?.rows ?? []) {
    const d = r.dimensions ?? {};
    if (r.measureId !== 'timing.step.ms' || typeof d.node !== 'string' || Object.keys(d).length !== 2 || !(r.sampleSize > 0)) continue;
    const c = p.cohorts?.find((e) => e.key === r.cohort && e.workflow === d.workflow);
    const s = c?.steps?.find((x) => x.step === stepOf(d.node));
    const at = s && steps.get(`${c.workflow}.${s.step}`);
    if (!at) continue;
    at.runs += r.sampleSize;
    add(at.modelRuns, `${s.provider}/${s.model}`, r.sampleSize);
    add(at.classRuns, s.class, r.sampleSize);
  }
  return new Map([...steps].sort(([a], [b]) => (a < b ? -1 : 1)));
}
// The item that ran most, the first in the given order on a tie or when none ran.
const most = (items, runs) => items.reduce((best, x) => (runs(x) > runs(best) ? x : best), items[0]);
// The ladder's period as the UTC days it covers, its last day the one before the end; the exact bounds in the title.
const utcDay = (ms) => (Number.isFinite(ms) ? dayLabel(utcDate(ms)) : 'unknown');
const ladderPeriod = (p) => `<div class="period" title="${esc(p.since)} to ${esc(p.until)}">${label('Period')}<span class="period-range">${esc(utcDay(Date.parse(p.since)))} to ${esc(utcDay(Date.parse(p.until) - 1))}</span><span class="period-note">UTC days, from the start up to the end</span></div>`;
const counted = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

// DH-1808: a known value in the dashboard's form (FORMATS), with the unit word only where the form does not carry it.
const stat = ({ value, sampleSize } = {}, format, unit = '') => (value === null || value === undefined
  ? `<span class="gap">missing</span> <span class="meta">sample ${esc(sampleSize ?? 0)}</span>`
  : `<strong>${format && known(value) ? html(value, format) : esc(value)}</strong>${unit ? ` <span class="unit">${esc(unit)}</span>` : ''} <span class="meta">sample ${esc(sampleSize ?? 0)}</span>`);
const tokens = (t = {}) => ['input', 'cacheRead', 'output'].map((f) => `<span class="tok">${f} ${stat(t[f], 'tokens')}</span>`).join('');

function ladderTable(p) {
  const rows = p.columns.map((c) => `<tr><th scope="row">${esc(c.column)}<span class="meta">${c.cohorts.map(esc).join(' / ')}; ${esc(counted(c.runs, 'run'))}, ${esc(counted(c.tasks.length, 'task'))}</span></th>
<td>${stat(c.firstPass, 'rate')}</td><td>${stat(c.reviewRounds, 'rounds', 'rounds')}</td><td>${stat(c.blockerFindings, null, 'findings')}</td><td>${stat(c.rework, null, 'tasks')}</td>
<td>${stat(c.usd.step, 'usd')}</td><td>${stat(c.usd.run, 'usd')}</td><td>${tokens(c.tokens.step)}</td><td>${tokens(c.tokens.run)}</td>
<td>${stat(c.wallMs, 'duration')}</td></tr>`).join('');
  const x = p.excluded ?? {};
  // DH-1786: the comparison comes first, then what it leaves out and its sources.
  return `<div class="periods">${ladderPeriod(p)}</div>
${rows ? `<div class="table-wrap"><table class="metrics ladder"><thead><tr><th rowspan="2">Setup</th><th colspan="4">Quality</th><th colspan="4">Cost</th><th>Time</th></tr>
<tr><th>First-pass build rate</th><th>Median review rounds</th><th>Blocker findings</th><th>Rework</th><th>Step USD</th><th>Run USD</th><th>Step tokens</th><th>Run tokens</th><th>Median run wall time</th></tr></thead><tbody>${rows}</tbody></table></div>
<p class="source">Source: hb metrics --view, from runs.jsonl, each run-record.json and the pinned ledger history.</p>` : '<p class="empty">No run of this step in the period falls in the selection.</p>'}
<p class="stable">Left out of every column: ${esc(counted(x.unknownRuns ?? 0, 'unknown run'))}, ${esc(counted(x.unknownTasks ?? 0, 'unknown task'))}, ${esc(counted(x.mixedTasks ?? 0, 'mixed task'))} and ${esc(counted(x.outsideRuns ?? 0, 'run'))} outside the selection. This view covers one period; it has no previous one.</p>
${sourcesLine(p.coverage)}`;
}

// DH-1571: both reads (the default report, then the `--view` read) go through the queue, and the view answers the
// pending notice at once while either is queued or running.
function ladderView(project, id, query, read, signal, now) {
  const view = VIEWS[id];
  const when = periodOf(query, now);
  const head = (body, pending = false, shown = []) => live(`<h1>Metrics: ${esc(view.label)}</h1>${metricTabs(project.key, when.params, `/${id}`)}${problems(when.notes)}${ageLine(shown, now)}${part('metrics-report', pending, body)}`);
  if (when.problems.length) return head(problems(when.problems));
  const first = cached(project, read, when.args, signal, now);
  if (!first.done) return head(computing('report', first, now, project), true);
  const base = outcome(first);
  if (base.problem) return head(problems([base.problem]));
  const options = choices(base.value.projects?.[0]);
  if (!options.size) return head('<p class="empty">The report records no model step in this period, so there is nothing to compare. Try an earlier period with <code>?since=</code> and <code>?until=</code>.</p>', false, [first]);
  const asked = query.get('step');
  // DH-1786: without an address value, the step, then its model or class, that ran most in the period; ties keep the order.
  const sel = { step: STEP.test(asked ?? '') ? asked : most([...options.keys()], (s) => options.get(s).runs) };
  const here = options.get(sel.step);
  if (view.needs === 'model') sel.model = MODEL.test(query.get('model') ?? '') ? query.get('model') : most([...(here?.models ?? [])].sort(), (m) => here.modelRuns.get(m) ?? 0);
  if (view.needs === 'class') sel.class = MODEL_CLASSES.includes(query.get('class')) ? query.get('class') : most(MODEL_CLASSES.filter((c) => here?.classes.has(c)), (c) => here.classRuns.get(c) ?? 0);
  const pick = (name, items, current) => `<div class="picker">${label(name)}${items.map(([value, extra]) => `<a href="${esc(addr(project.key, `/${id}`, [...when.params, ...extra]))}"${value === current ? ' class="on"' : ''}>${esc(value)}</a>`).join('')}</div>`;
  // Each link carries the choice it names. Choosing another step drops the model or class, so it starts on its own default.
  // DH-1786: the pickers sit in one closed fold at every width, its summary naming the choice, so the comparison leads.
  const chosen = [sel.step, sel.model ?? sel.class].filter(Boolean).join(' · ');
  const pickers = `<details class="ladder-choices"><summary>${esc(chosen)}</summary>${pick('Step', [...options.keys()].map((s) => [s, [['step', s]]]), sel.step)
    + (view.needs === 'model' ? pick('Model', [...(here?.models ?? [])].sort().map((m) => [m, [['step', sel.step], ['model', m]]]), sel.model) : '')
    + (view.needs === 'class' ? pick('Class', MODEL_CLASSES.filter((c) => here?.classes.has(c)).map((c) => [c, [['step', sel.step], ['class', c]]]), sel.class) : '')}</details>`;
  if (view.needs && !sel[view.needs]) return head(`<p class="cross-banner">${esc(view.label)}: ${esc(view.what(sel))}</p>${pickers}<p class="empty">This step has no ${view.needs} to compare.</p>`, false, [first]);
  const args = ['--view', id, '--step', sel.step, ...(sel.model ? ['--model', sel.model] : []), ...(sel.class ? ['--class', sel.class] : []), ...when.args];
  const entry = cached(project, read, args, signal, now);
  const named = `${view.what(sel)}${sel.model ? ` for ${sel.model}` : ''}${sel.class ? ` in class ${sel.class}` : ''}`;
  const banner = `<p class="cross-banner"><strong>Cross-cohort comparison.</strong> ${esc(named)}. The columns are different model setups, set side by side on purpose. It is observational: cost or time alone says nothing about quality.</p>`;
  // The view read is a part of its own inside the report's, so an open pickers fold stays open while it fills in.
  const result = (body, pending = false) => head(`${banner}${pickers}${part('metrics-view', pending, body)}`, false, [first, entry]);
  if (!entry.done) return result(computing('report', entry, now, project), true);
  const got = outcome(entry);
  if (got.problem) return result(problems([got.problem]));
  const p = got.value.projects?.[0];
  return result(p && Array.isArray(p.columns) ? ladderTable(p) : problems(['the report names no project or columns']));
}

// ---- the dashboard (DH-1264) ----------------------------------------------------------------------------------------

// DH-1836: the shared forms of src/ui-numbers.mjs, as text; `html` gives a token count its exact count on hover.
const FORMATS = {
  duration,
  rate: (v) => percent(v * 100),
  rounds: (v) => String(Math.round(v * 10) / 10),
  usd: money,
  tokens: tokenText,
};
const known = (v) => typeof v === 'number' && Number.isFinite(v);
const html = (v, format) => (format === 'tokens' ? tokenCount(v) : esc(FORMATS[format](v)));
const shown = (v, format) => (known(v) ? html(v, format) : '<span class="gap">missing</span>');
// DH-1905: a headline figure joins each number to the unit after it with a no-break space, so it wraps only between parts.
const figure = (v, format) => unitsJoined(shown(v, format));
const isWhole = (r) => !Object.keys(r.dimensions ?? {}).length && r.size === undefined;
const dayLabel = (day) => new Date(`${day}T00:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
// `how` is the panel's manual link, its "?" right after its heading (DH-1464, DH-1846).

// The groups that had runs in the current window, unknown and none among them, most runs first, ties by key order, each
// with its whole-cohort `runs.count` value. In a report that counts runs a group without a count above 0 ran nothing; in
// one that counts none, every listed real cohort with a row counts as having run, its runs null.
function ranCohorts(p) {
  const rows = p.current?.rows ?? [];
  const counts = rows.filter((r) => r.measureId === 'runs.count' && isWhole(r));
  const ran = counts.length ? counts.filter((r) => r.value > 0).map((r) => ({ key: r.cohort, runs: r.value }))
    : (p.cohorts ?? []).filter((c) => !SPECIAL.includes(c.key) && rows.some((r) => r.cohort === c.key)).map((c) => ({ key: c.key, runs: null }));
  return ran.sort((a, b) => b.runs - a.runs || (a.key < b.key ? -1 : 1));
}

// The address's group when it ran, else the known setup that ran most, else the runs of an unknown setup, else those
// without model work; null when nothing ran.
function dashCohort(p, asked) {
  const ran = ranCohorts(p);
  return (ran.find((c) => c.key === asked) ?? ran.find((c) => !SPECIAL.includes(c.key)) ?? ran.find((c) => c.key === 'unknown') ?? ran[0])?.key ?? null;
}

// The one direction word the page gives for two reported values: `a` set against `b`.
const direction = (a, b) => (a < b ? 'lower' : a > b ? 'higher' : 'same');
// DH-1747: whether a direction is good for a tile whose `better` direction is lower or higher; same is neither.
const good = (word, better) => (word === better ? 'better' : 'worse');
const verdict = (word, better) => (word === 'same' ? '' : `, <span class="${good(word, better)}">${good(word, better)}</span>`);
// Text a person reads in a hover title: the HTML's tags dropped, its escapes kept, so it stays safe in an attribute.
const plain = (html) => html.replace(/<[^>]*>/g, '');

// The one comparison of a tile: two reported values set side by side for one direction word and whether it is better.
// DH-1852: answers the visible change line (`was <before> · better|worse|same`) and the full finding as plain text.
function finding(now, before, format, better) {
  const [a, b] = [now?.value, before?.value];
  const word = known(a) && known(b) ? direction(a, b) : null;
  const was = known(b) ? `was ${figure(b, format)}` : '';
  // DH-1474: no earlier value is a fact of the period, not a fault, so it is muted text and not the warning badge.
  const line = `<span class="tile-change">${was || '<span class="meta">no earlier data</span>'}${word ? ` · ${word === 'same' ? 'same' : `<span class="${good(word, better)}">${good(word, better)}</span>`}` : ''}</span>`;
  const detail = `${shown(a, format)} now, ${known(b) ? `${esc(FORMATS[format](b))} before` : 'no earlier data'}${word ? ` · ${word}${verdict(word, better)}` : ''}`;
  return { line, detail: plain(detail) };
}

const wholeRow = (w, id, key) => (w?.rows ?? []).find((r) => r.measureId === id && r.cohort === key && isWhole(r));
// The project's own full-suite row (lane and integration runs and runs with no model work), never a model cohort's build-side row.
const suiteRow = (w) => (w?.rows ?? []).find((r) => r.measureId === 'timing.suite.ms' && r.cohort === 'none' && r.dimensions?.tier === 'full' && r.dimensions?.check === 'test' && Object.keys(r.dimensions).length === 2);
// Whether landing got cheaper (DH-2970), for the whole project; `landings` tiles are left out of a project that landed nothing.
const landingRow = (w, id, scale = 1) => { const r = wholeRow(w, id, 'none'); return r && { ...r, value: known(r.value) ? r.value * scale : null }; };
// The tiles, each reading its figure from one window for the shown cohort; three answer a question against the
// previous period, and Spend (DH-1747, the cohort's whole task.usd row, never a sum across cohorts) is compared with it too.
// `better` is the direction that is good; `project` marks the tile that reads the project's own row rather than the cohort's.
// DH-2884: `own` marks the two sums of money whose label says they are the cohort's, not the project's.
const TILES = [
  { label: 'Median lead time', get: (w, key) => w?.headline?.[key]?.leadTime, format: 'duration', question: 'Are tasks done sooner?', better: 'lower' },
  { label: 'First-pass build rate', get: (w, key) => wholeRow(w, 'quality.first_pass_builds', key), format: 'rate', question: 'Do more pass first time?', better: 'higher' },
  { label: 'Median review rounds', get: (w, key) => wholeRow(w, 'quality.review_rounds', key), format: 'rounds', better: 'lower' },
  { label: 'Cost per task', get: (w, key) => w?.headline?.[key]?.usdPerTask, format: 'usd', question: 'Are they cheaper?', better: 'lower', own: true },
  { label: 'Spend', get: (w, key) => wholeRow(w, 'task.usd', key), format: 'usd', compare: true, better: 'lower', own: true },
  { label: 'Suite time', get: suiteRow, format: 'duration', project: true, better: 'lower' },
  { label: 'Tasks per landing', get: (w) => landingRow(w, 'landing.tasks_per_landing'), format: 'rounds', compare: true, project: true, landings: true, better: 'higher' },
  { label: 'Check time per landed task', get: (w) => landingRow(w, 'landing.check_minutes_per_task', 60000), format: 'duration', compare: true, project: true, landings: true, better: 'lower' },
];

// DH-2884: what the marks of activated releases are, with the mark itself, drawn once beside the marks and only with them.
// Its style is its own, so it looks the same beside each project of All projects side by side.
const releaseKey = (marks) => (marks.length ? '<span class="release-key"><svg style="width:2px;height:10px;margin-right:6px;background:var(--warn)" aria-hidden="true"></svg>Release activated</span>' : '');

// how: the manual link for an anchor. DH-2897: above the tiles stands only what their trend's marks are, with its "?".
function tiles(p, key, trend, how) {
  return part('metrics-trend', trend.pending, `${trend.read && trend.marks.length ? `<p class="dash-how">${releaseKey(trend.marks)}${how('the-six-week-trend-and-release-ticks')}</p>` : ''}<div class="dash-tiles">${TILES.filter((t) => !t.landings || t.get(p.current) || t.get(p.previous)).map((t) => {
    const stat = t.get(p.current, key);
    const note = t.landings ? `the whole project, ${stat?.sampleSize ?? 0} landings` : t.project ? (stat ? "the project's full-suite time" : 'no full-suite run was recorded') : `sample ${stat?.sampleSize ?? 0}`;
    const compared = t.question || t.compare ? finding(stat, t.get(p.previous, key), t.format, t.better) : null;
    // DH-1852: the question, finding, sample and six-week caption are the tile's hover text, one per line.
    const title = [t.question && esc(t.question), compared?.detail, esc(note), trend.read && plain(trendFinding(trendValues(t, trend, key), t.better))].filter(Boolean).join('\n');
    return `<div class="tile" title="${title}">${label(t.own ? `${t.label} of this cohort` : t.label)}<span class="tile-value">${figure(stat?.value, t.format)}</span>${compared?.line ?? ''}${trend.read ? trendLine(t, trend, key, false) : ''}</div>`;
  }).join('')}</div>${trend.note}`);
}

// A series as path segments; a day without a value breaks the line.
const series = (points) => points.map((pt, i) => (pt ? `${points[i - 1] ? 'L' : 'M'}${pt[0]},${pt[1]}` : '')).filter(Boolean).join(' ');

// ---- the trend (DH-1431) --------------------------------------------------------------------------------------------

const WEEKS = 6;
const WEEK_MS = 7 * DAY_MS;
// The ends of the three reads of the six weeks ending at tomorrow's UTC date, newest first; a report's current window is
// the later week of its pair and its previous window the earlier one.
const trendEnds = (now) => { const until = (Math.floor(now / DAY_MS) + 1) * DAY_MS; return [0, 2, 4].map((k) => until - k * WEEK_MS); };
const weekArgs = (end) => ['--since', utcDate(end - WEEK_MS), '--until', utcDate(end)];
// DH-1571: the weeks end at the request clock's tomorrow, each read demanded through the queue.
function trendReads(project, read, now, signal) {
  return trendEnds(now).map((end) => ({ end, entry: cached(project, read, weekArgs(end), signal, now) }));
}

// The six weeks, oldest first, each `{ since, window }` with a null window while its read is pending or failed; the
// releases of the settled reads, each once, as ticks on their weeks; and one note naming each pending or failed read.
// `wait(names, reads)` is the waiting place of the pending reads; none without it.
function weeks(reads, wait = () => '') {
  const list = [], releases = new Map(), pending = [], failed = [], waits = [];
  for (const { end, entry } of [...reads].reverse()) {
    const name = `${dayLabel(utcDate(end - 2 * WEEK_MS))} to ${dayLabel(utcDate(end - DAY_MS))}`;
    let p = null;
    if (!entry.done) { pending.push(name); waits.push(entry); }
    else {
      const got = outcome(entry);
      if (got.problem) failed.push(`<p class="trend-note"><span class="gap">missing</span> The trend for the weeks ${esc(name)}: ${esc(got.problem)}</p>`);
      else p = got.value?.projects?.[0] ?? null;
    }
    for (const r of p?.releases ?? []) if (typeof r?.release === 'string' && !releases.has(r.release)) releases.set(r.release, r);
    list.push({ since: end - 2 * WEEK_MS, window: p?.previous ?? null }, { since: end - WEEK_MS, window: p?.current ?? null });
  }
  const weekOf = (at) => list.findIndex((w) => at >= w.since && at < w.since + WEEK_MS);
  const marks = [...releases.values()].map((r) => ({ r, at: Date.parse(r.at) })).sort((a, b) => a.at - b.at)
    .map(({ r, at }) => ({ r, at, week: weekOf(at) })).filter((m) => m.week >= 0);
  const names = pending.length > 1 ? `${pending.slice(0, -1).join(', ')} and ${pending.at(-1)}` : pending[0];
  const waiting = pending.length ? wait(names, waits) : '';
  return { list, marks, read: list.some((w) => w.window), note: waiting + failed.join(''), pending: pending.length > 0, failed: failed.join('') };
}

// The first-to-last change of the weeks with a value: a direction word, its size in percent of the first value and whether
// it is better or worse for a tile whose good direction is `better`. Answers HTML of numbers and fixed words.
function trendFinding(values, better) {
  const have = values.filter(known);
  const count = `${have.length} of ${WEEKS} weeks with a value`;
  if (have.length < 2) return `Six weeks: fewer than two weeks with a value, so no direction · ${count}`;
  const [first, last] = [have[0], have.at(-1)];
  const word = direction(last, first);
  const size = first === 0 ? (word === 'same' ? '' : ' (from zero)') : ` (${last > first ? '+' : ''}${percent(((last - first) / Math.abs(first)) * 100)})`;
  return `Six weeks: ${word}${size}${verdict(word, better)}, first to last week with a value · ${count}`;
}

// One tile's six weekly values: a week whose read is pending or failed, in which the cohort has no row, or whose value is
// null is a gap, never a zero.
const trendValues = (t, { list }, key) => list.map(({ window: w }) => (w && (t.project || (w.rows ?? []).some((r) => r.cohort === key)) ? t.get(w, key)?.value : null));

// The six weekly values as a small line, with its caption unless `caption` is false (the Metrics tiles put it in their
// hover title). DH-1852: the line is as wide as its box at a fixed height: x is in percent of the width, y in pixels, so
// the points stay round; only the series stretches, in a nested SVG, its stroke kept unscaled. Release ticks are short
// marks at the foot, below the lowest point.
function trendLine(t, trend, key, caption = true) {
  const { list, marks } = trend;
  const values = trendValues(t, trend, key);
  const [H, R, TICK] = [40, 3, 7];
  const x = (i) => (3 + (i * 94) / (WEEKS - 1)).toFixed(1);
  const max = Math.max(0, ...values.filter(known)) || 1;
  const low = H - TICK - R - 2;
  const pts = values.map((v, i) => (known(v) ? [x(i), (R + 1 + (low - R - 1) * (1 - v / max)).toFixed(1)] : null));
  const week = (i) => `${dayLabel(utcDate(list[i].since))} to ${dayLabel(utcDate(list[i].since + WEEK_MS - DAY_MS))}`;
  const ticks = marks.map(({ r, at, week: i }) => `<line class="trend-release" data-week="${i}" x1="${x(i)}%" x2="${x(i)}%" y1="${H - TICK}" y2="${H}"><title>Release ${esc(r.release.replace(/^hornbook-/, ''))} · ${esc(dayLabel(utcDate(at)))}</title></line>`).join('');
  const dots = pts.map((pt, i) => (pt ? `<circle class="trend-point" data-week="${i}" data-value="${values[i]}" cx="${pt[0]}%" cy="${pt[1]}" r="${R}"><title>${esc(week(i))}: ${esc(FORMATS[t.format](values[i]))}</title></circle>` : '')).join('');
  const line = `<svg viewBox="0 0 100 ${H}" preserveAspectRatio="none" width="100%" height="100%"><path class="trend-series" d="${series(pts)}" vector-effect="non-scaling-stroke"/></svg>`;
  return `<figure class="trend"><svg class="trend-line" width="100%" height="${H}" overflow="visible" role="img" aria-label="${esc(t.label)} per week, six weeks">${ticks}${line}${dots}</svg>${caption ? `<figcaption class="trend-finding">${trendFinding(values, t.better)}</figcaption>` : ''}</figure>`;
}

// DH-1438: one project's six-week trend for All projects side by side, from the reads the Metrics view keeps. The cohort is the one the
// dashboard opens on in the default report; the three weekly reads are demanded once it is read (DH-1571). Answers `{ title, figures: [{ label, html }], note }`, or `{ line }` when no figure can be drawn.
// DH-1470: `pending` marks a 7-day report or a weekly read still running; that table then draws a placeholder, so the
// answer carries only the refresh tag and no sentence (the Metrics view keeps its own note).
const SIDE_TILES = TILES.filter((t) => t.label === 'Median lead time' || t.label === 'First-pass build rate');
export const overviewTrend = (project, read, now, signal) => drawn(project, () => trendOf(project, read, now, signal));
function trendOf(project, read, now, signal) {
  const entry = cached(project, read, [], signal, now);
  if (!entry.done) return { pending: true, line: REFRESH };
  const got = outcome(entry);
  const p = got.value?.projects?.[0];
  const key = p ? dashCohort(p) : null;
  if (!key) return { line: `<p class="trend-note"><span class="gap">missing</span> ${esc(got.problem ?? 'No model cohort ran in the last 7 days, so there is no trend to draw.')}</p>` };
  const weekly = trendReads(project, read, now, signal), trend = weeks(weekly);
  // DH-2885: reports ten minutes old or more are shown with their age.
  const age = ageOf([entry, ...weekly.map((w) => w.entry)], now);
  const aged = age.ms >= STALE_MS ? `<p class="trend-note">${age.html}</p>` : '';
  const title = cohortLabel(key, p.cohorts?.find((c) => c.key === key), p.cohorts ?? []).title;
  if (trend.pending) return { pending: true, title, figures: [], note: REFRESH + trend.failed + aged };
  const figures = trend.read ? SIDE_TILES.map((t) => ({ label: t.label, html: trendLine(t, trend, key) })) : [];
  const marksKey = figures.length && trend.marks.length ? `<p class="trend-note">${releaseKey(trend.marks)}</p>` : '';
  return { title, figures, note: marksKey + trend.note + aged };
}

// DH-1470: the first-pass build rate and cost per task of the same table for the last 7 days, from the default report the trend
// reads, for the cohort the dashboard opens on. Leave failed reads cached for the trend to explain.
const HEADLINE_TILES = ['First-pass build rate', 'Cost per task'].map((label) => TILES.find((t) => t.label === label));
export const overviewHeadline = (project, read, now, signal) => drawn(project, () => headlineOf(project, read, now, signal));
function headlineOf(project, read, now, signal) {
  const entry = cached(project, read, [], signal, now);
  if (!entry.done) return { pending: true };
  const p = entry.error ? null : entry.value?.projects?.[0];
  // Workflow counts include unknown models. Task rows can outlive the runs that created them.
  const rows = p?.current?.rows;
  const counts = rows?.filter((r) => r.measureId === 'runs.count') ?? [];
  const noBuilds = rows?.length === 0 || (counts.some((r) => r.value === 0 || r.dimensions?.workflow)
    && counts.every((r) => known(r.value) && (!r.sourceCoverage || r.sourceCoverage === 'complete')
      && !(r.dimensions?.workflow === 'hornbook-task' && r.value > 0)));
  const key = p && !noBuilds ? dashCohort(p) : null;
  const [rate, cost] = HEADLINE_TILES.map((t) => figure(key ? t.get(p.current, key)?.value : null, t.format));
  return { rate, cost, noBuilds };
}

function lineChart(p, key, how = '') {
  const days = p.current?.headline?.[key]?.buildDays ?? [];
  const before = p.previous?.headline?.[key]?.buildDays ?? [];
  // DH-1747: the count, the legend and the axis all come from the drawn days, the UTC days the window touches; a window
  // the report lists no days for falls back to its length and its own UTC dates, its last day the one before `until`.
  const n = days.length || Math.round((Date.parse(p.current?.until) - Date.parse(p.current?.since)) / DAY_MS);
  const dates = (list, w) => (list.length ? `, ${dayLabel(list[0].day)} to ${dayLabel(list.at(-1).day)}`
    : w?.since && w?.until ? `, ${dayLabel(w.since.slice(0, 10))} to ${dayLabel(new Date(Date.parse(w.until) - DAY_MS).toISOString().slice(0, 10))}` : '');
  const drawnBefore = days.length ? before.slice(0, days.length) : before;
  const hadBuilds = drawnBefore.some((d) => known(d.value));
  const built = days.filter((d) => known(d.value)).length;
  const legend = (marks) => `<p class="legend"><span class="solid">Last ${esc(n)} days${esc(dates(days, p.current))}</span><span class="dashed">Previous ${esc(drawnBefore.length || n)} days${esc(dates(drawnBefore, p.previous))}${hadBuilds ? '' : ': no builds of this cohort'}</span>${releaseKey(marks)}</p><p class="meta">Builds on ${esc(built)} of ${esc(n)} days</p>`;
  const values = [...days, ...before.slice(0, days.length)].map((d) => d.value).filter(known);
  if (!values.length) return panel('Median build time per day', `${how}<p class="empty">No build in this period</p>`, 'line');
  const [W, H, L, R, T, B] = [560, 230, 64, 28, 14, 28];
  const max = Math.max(...values);
  const x = (i) => L + (days.length > 1 ? (i * (W - L - R)) / (days.length - 1) : (W - L - R) / 2);
  const y = (v) => T + (H - T - B) * (1 - v / max);
  const pts = (list) => days.map((_, i) => (known(list[i]?.value) ? [x(i).toFixed(1), y(list[i].value).toFixed(1)] : null));
  // A previous day is a larger ring, so a day with no neighbour (no line segment) is still seen.
  const dots = (list, cls, r) => pts(list).filter(Boolean).map(([cx, cy]) => `<circle class="${cls}" cx="${cx}" cy="${cy}" r="${r}"/>`).join('');
  // DH-1483: axis labels are HTML placed by percentage over the plot, so they keep their CSS size as the plot scales.
  const pct = (v, of) => `${((100 * v) / of).toFixed(2)}%`;
  const every = Math.ceil(days.length / 8);
  // Every second drawn day label is `alt`, hidden on a narrow screen so the labels never overlap.
  const xLabels = days.map((d, i) => (i % every ? '' : `<span class="axis x${(i / every) % 2 ? ' alt' : ''}" style="left:${pct(x(i), W)};top:${pct(H - B, H)}">${esc(dayLabel(d.day))}</span>`)).join('');
  const yLabels = [0, max / 2, max].map((v) => `<span class="axis y" style="right:${pct(W - L + 6, W)};top:${pct(y(v), H)}">${esc(duration(v))}</span>`).join('');
  const grid = [0, max / 2, max].map((v) => `<line class="grid" x1="${L}" x2="${W - R}" y1="${y(v).toFixed(1)}" y2="${y(v).toFixed(1)}"/>`).join('');
  // DH-1939: releases of the current window, grouped by drawn day: one marker line per release day, its title naming the
  // releases, its count an HTML label over the line where it fits (see `fit`), and the names by day in one closed fold
  // under the chart (in-chart names collide).
  const [since, until] = [Date.parse(p.current.since), Date.parse(p.current.until)];
  const releases = (p.releases ?? []).filter((r) => Date.parse(r.at) >= since && Date.parse(r.at) < until);
  const first = days.length ? Date.parse(`${days[0].day}T00:00:00Z`) : since;
  const byDay = new Map();
  for (const r of releases) {
    const i = Math.min(days.length - 1, Math.floor((Date.parse(r.at) - first) / DAY_MS));
    byDay.set(i, [...(byDay.get(i) ?? []), r.release.replace(/^hornbook-/, '')]);
  }
  const plural = (n, one) => `${n} ${one}${n === 1 ? '' : 's'}`;
  const groups = [...byDay].sort((a, b) => a[0] - b[0]).map(([i, names]) => ({ i, names, day: dayLabel(utcDate(first + i * DAY_MS)) }));
  const marks = groups.map(({ i, names, day }) => `<line class="release" x1="${x(i).toFixed(1)}" x2="${x(i).toFixed(1)}" y1="${T}" y2="${H - B}" stroke-dasharray="3 3"><title>${esc(`${day} · ${plural(names.length, 'release')}: ${names.join(', ')}`)}</title></line>`).join('');
  // From the left, a count is shown only when it clears the top axis label and the last count shown, at 9 px a digit and
  // 4 px apart, on a chart `px` wide; the first day's count starts at its line, so it never reaches the axis label.
  // shortcut: fixed widths for 12 px type, on a chart of 400 px (`wide`: hidden below that) and of 250 px (a 360 px phone).
  const fit = (list, px) => {
    let edge = ((L - 6) * px) / W + 2;
    return list.filter(({ i, names }) => {
      const w = 9 * String(names.length).length, left = (x(i) * px) / W - (i ? w / 2 : 0);
      if (left < edge) return false;
      edge = left + w + 4;
      return true;
    });
  };
  const wide = fit(groups, 400), narrow = new Set(fit(wide, 250));
  const counts = wide.map((g) => `<span class="axis count${g.i ? '' : ' start'}${narrow.has(g) ? '' : ' wide'}" style="left:${pct(x(g.i), W)};top:${pct(T, H)}">${esc(g.names.length)}</span>`).join('');
  const list = groups.length ? details(`${plural(releases.length, 'release')} on ${plural(groups.length, 'day')}`, `<ul class="release-days">${groups.map(({ names, day }) => `<li>${esc(`${day} · ${names.join(', ')}`)}</li>`).join('')}</ul>`) : '';
  const svg = `<div class="line-plot"><svg class="line-chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="Median build time per day">${grid}${marks}${hadBuilds ? `<path class="series previous" d="${series(pts(before))}" stroke-dasharray="6 4"/>` : ''}<path class="series current" d="${series(pts(days))}"/>${dots(before, 'previous', 4)}${dots(days, 'current', 2.5)}</svg><div class="axes" aria-hidden="true">${yLabels}${xLabels}${counts}</div></div>`;
  return panel('Median build time per day', `${how}${legend(groups)}${svg}${list}`, 'line');
}

// DH-1483: a bar is HTML whose width is its share of the row less the value's room, so its text keeps its CSS size.
const barRow = (cls, share, value) => `<span class="bar-row"><span class="${cls}" style="--w:${share.toFixed(3)}"></span><span class="value">${value}</span></span>`;

function barChart(p, key, how = '') {
  const rows = (p.current?.rows ?? []).filter((r) => r.measureId === 'timing.step.ms' && r.cohort === key && known(r.value) && r.dimensions?.workflow === 'hornbook-task'
    && Object.keys(r.dimensions).length === 2 && Object.hasOwn(r.dimensions, 'node')).sort((a, b) => b.value - a.value).slice(0, 6);
  const question = '<p class="question">Where does the time go?</p>';
  if (!rows.length) return panel('Median wall time per workflow step', `${how}${question}<p class="empty">No step time reported</p>`, 'bars');
  // Each step name on its own line above its bar, so a long name is never cut by a fixed label column.
  const max = rows[0].value || 1;
  const bars = rows.map((r) => `<li><span class="axis">${esc(r.dimensions.node)}</span>${barRow('bar', r.value / max, esc(duration(r.value)))}</li>`).join('');
  const longest = `<p class="finding">Longest step: ${esc(rows[0].dimensions.node)}, ${esc(duration(rows[0].value))}.</p>`;
  return panel('Median wall time per workflow step', `${how}${question}${longest}<ol class="bar-chart" aria-label="Median wall time per workflow step">${bars}</ol>`, 'bars');
}

const BARS = 8;
const runsText = (runs) => (runs === null ? 'no run count' : `${runs} run${runs === 1 ? '' : 's'}`);
// One bar per cohort that ran, each its own run count, for the BARS busiest; the rest are named with their run counts in
// one closed fold. They are the groups the line above the tiles counts, so the bars add up to its number.
function cohortChart(p, how = '') {
  const ran = ranCohorts(p);
  const entryOf = (key) => p.cohorts?.find((c) => c.key === key);
  const name = (key) => nameOf(key, entryOf(key), p.cohorts ?? []);
  const drawn = ran.slice(0, BARS), rest = ran.slice(BARS);
  const max = Math.max(1, ...drawn.map((c) => c.runs ?? 0));
  const bars = drawn.map((c) => {
    const label = cohortLabel(c.key, entryOf(c.key), p.cohorts ?? []);
    return `<li><span class="cohort-model"${hoverOf(label)}>${esc(label.title)}</span>${barRow('cohort-bar', (c.runs ?? 0) / max, c.runs === null ? 'missing' : esc(c.runs))}</li>`;
  }).join('');
  const top = ran[0];
  const line = known(top?.runs) ? `<p class="finding">Most runs: ${name(top.key)} (${esc(top.runs)}).</p>` : '<p class="finding">The report gives no run count.</p>';
  const fold = rest.length ? details(`${rest.length} more cohorts`, `<ul class="cohort-rest">${rest.map((c) => `<li>${name(c.key)} <span class="meta">${esc(runsText(c.runs))}</span></li>`).join('')}</ul>`) : '';
  return panel('Which cohort did the work?', `${how}${line}<ol class="cohort-chart" aria-label="Runs per cohort">${bars}</ol>${fold}`, 'cohorts');
}

// The `provider` view of the build's implement step in the frontier class, one table per effort, at most five rows each.
const COMPARE = ['--view', 'provider', '--step', 'hornbook-task.implement', '--class', 'frontier'];
// The pending places of All projects side by side still reload the page (DH-1748 leaves them as they are).
const REFRESH = '<meta http-equiv="refresh" content="5">';
// DH-1748: the usual time of a read, from the project's newest good read; none before one finished.
const usual = (project) => (took.has(project) ? ` (usually about ${Math.max(1, Math.round(took.get(project) / 60000))} min)` : '');
// DH-2885: how far a running read says it is.
const soFar = (entry) => (entry.progress ? `, ${esc(entry.progress[0])} of ${esc(entry.progress[1])} ${esc(entry.progress[2])} read` : '');
// DH-1686: a read not yet done shows the sliding bar, a clock from when it was asked for (`at`) and the countdown to the
// page script's next look; DH-1748 adds the usual time and DH-2885 how far it is, or that it waits for reads before it.
const computing = (what, entry, now, project) => waitingFor(entry.running ? `The ${what} is being computed${soFar(entry)}${usual(project)}` : `The ${what} waits its turn`, { since: entry.at, now });
// DH-1748: a part of the page the script below fills in; `data-pending` while its read runs. The id stays when it is done.
const part = (id, pending, body) => `<div id="${id}"${pending ? ' data-pending' : ''}>${body}</div>`;
// Every 5 seconds while a part is pending or a new report is being made, the script fetches this address. While the answer
// still has every report the page shows, it swaps each pending part for the part of the same id, and the age line. Once
// one of them is replaced (DH-2885) it waits until all new ones are there and then changes the whole report and its age
// together, so no old number is ever called new; an open fold is found again by its title without its counts and what follows a colon. The clock
// script counts every countdown from the page's load, so a new countdown is moved on by the time since then.
const LIVE = `(function(){var start=Date.now(),all=[].slice;
function waits(d){return d.querySelector('[data-pending]')||d.querySelector('[data-renewing]')}
function shown(d){var a=d.getElementById('metrics-age');return (a&&a.getAttribute('data-shown')||'').split(' ').filter(Boolean)}
function title(f){var s=f.querySelector('summary');return s?s.textContent.replace(/\\d+|:.*/g,''):''}
function put(old,n){if(!old||!n)return;
all.call(n.querySelectorAll('time.countdown')).forEach(function(c){c.setAttribute('datetime','PT'+(Math.round((Date.now()-start)/1000)+5)+'S')});
var open=all.call(old.querySelectorAll('details')).filter(function(f){return f.open}).map(title);
all.call(n.querySelectorAll('details')).forEach(function(f){if(open.indexOf(title(f))>=0)f.open=true});
old.replaceWith(document.importNode(n,true))}
function change(d){var now=shown(d),same=shown(document).every(function(r){return now.indexOf(r)>=0}),hold=!same&&waits(d);
if(!same&&!hold)put(document.getElementById('metrics-report'),d.getElementById('metrics-report'));
else all.call(document.querySelectorAll('[data-pending]')).forEach(function(old){var n=old.id&&d.getElementById(old.id);if(n&&(!hold||n.hasAttribute('data-pending')))put(old,n)});
if(!hold)put(document.getElementById('metrics-age'),d.getElementById('metrics-age'))}
function look(){fetch(location.href,{headers:{accept:'text/html'}}).then(function(r){return r.ok?r.text():null}).then(function(text){if(!text)return true;
var d=new DOMParser().parseFromString(text,'text/html');change(d);return waits(d)},function(){return true}).then(next)}
function next(more){if(more)setTimeout(look,5000)}
next(waits(document))})();`;
const live = (page) => (/ data-(?:pending|renewing)>/.test(page) ? `${page}<script id="metrics-live">${LIVE}</script>` : page);
function comparison(project, entry, now) {
  const block = (body, pending = false) => part('metrics-compare', pending, panel('Model comparison', body, 'compare'));
  if (!entry.done) return block(computing('comparison', entry, now, project), true);
  const got = outcome(entry);
  const columns = got.value?.projects?.[0]?.columns;
  if (got.problem || !Array.isArray(columns) || !columns.length) return block(`<p class="empty"><span class="gap">missing</span> ${esc(got.problem ?? 'the provider view holds no columns for this period')}</p>`);
  const efforts = [...new Set(columns.map((c) => c.effort ?? null))];
  const cap = (t) => t.charAt(0).toUpperCase() + t.slice(1);
  return block(efforts.map((effort) => {
    const body = columns.filter((c) => (c.effort ?? null) === effort).slice(0, 5).map((c) => {
      const t = c.tokens?.step ?? {};
      const tokens = known(t.input?.value) && known(t.output?.value) ? t.input.value + t.output.value : null;
      return `<tr><th scope="row">${esc(`${c.provider}/${c.model}`)}</th><td>${shown(c.firstPass?.value, 'rate')}</td><td>${shown(c.reviewRounds?.value, 'rounds')}</td><td>${shown(c.wallMs?.value, 'duration')}</td><td>${shown(tokens, 'tokens')}</td></tr>`;
    }).join('');
    return `<p class="subtitle">Frontier class · ${effort ? `${esc(cap(effort))} effort` : 'effort not set'}</p><div class="table-wrap">${table('metrics compare', ['Model', 'Pass rate', 'Review rounds', 'Time', 'Tokens'], body)}</div>`;
  }).join(''));
}

function periodPicker(key, when) {
  const links = PERIODS.map((d) => `<a href="${esc(addr(key, '', [['days', d]]))}"${when.days === d ? ' class="on" aria-current="true"' : ''}>Last ${d} days</a>`).join('');
  return `<div class="picker">${label('Period')}${links}${when.days === 'custom' ? '<span class="on custom">Custom</span>' : ''}${when.recorded ? '' : '<span class="meta">vs the previous period</span>'}</div>`;
}

// DH-1747: `picker` is the Period picker, drawn after the tiles so they lead the first screen at every width. DH-2884: only
// the line that says whose numbers they are stands above them.
function dashboard(project, p, when, asked, compare, trend, picker) {
  const key = dashCohort(p, asked);
  // DH-2897: without a run journal every count is null as well, and there no run is recorded at all.
  if (!key && p.coverage?.journal?.status === 'missing') return `${picker}<p class="empty">No run is recorded on this computer yet.</p>`;
  // DH-2897: any gap, whenever it was, makes every count null, so the journal says whether this period has runs without a readable record.
  if (!key && (p.current?.rows ?? []).some((r) => r.measureId === 'runs.count' && isWhole(r) && r.value === null) && runRecorded(project.dir, p.current)) {
    return `${picker}<p class="empty">Runs of this period are recorded, but their records cannot be read on this computer. <a href="/p/${encodeURIComponent(project.key)}/workflows">See them on Workflows</a></p>`;
  }
  if (!key) return `${picker}<p class="empty">Nothing ran in this period</p>${compare}`;
  // The cohort shown is named; the other groups that ran, and the raw key, wait behind a closed toggle.
  const link = (c) => { const label = cohortLabel(c.key, c, p.cohorts ?? []); return `<a href="${esc(addr(project.key, '', [...when.params, ['cohort', c.key]]))}"${c.key === key ? ' class="on" aria-current="true"' : ''}${hoverOf(label)}>${esc(label.title)}</a>`; };
  const ran = ranCohorts(p), entryOf = (k) => p.cohorts?.find((c) => c.key === k) ?? { key: k };
  const others = ran.filter((c) => c.key !== key).map((c) => entryOf(c.key));
  const { runs } = ran.find((c) => c.key === key);
  const share = runs === null ? '' : `<span class="cohort-share">${esc(runs)} of ${esc(counted(ran.reduce((sum, c) => sum + c.runs, 0), 'run'))}</span>`;
  const keyLine = `<p class="cohort-key"><code>${esc(key)}</code></p>`;
  const more = others.length
    ? details(`Other cohorts (${others.length})`, `<div class="cohort-links">${others.map(link).join('')}</div>${keyLine}`)
    : details('Cohort key', keyLine);
  const how = (anchor) => howLink(project.key, 'metrics', anchor);
  const missed = missedBuilds(project, p, key, wholeRow(p.current, 'quality.first_pass_builds', key));
  return `<div class="picker dash-cohort">${label('Cohort')}${how('the-model-cohort')}${link(entryOf(key))}${share}${more}</div>${tiles(p, key, trend, how)}${part('metrics-misses', missed.pending, missed.html)}${picker}<div class="dash-charts">${lineChart(p, key, how('the-build-time-chart'))}${barChart(p, key, how('the-build-time-chart'))}</div>${cohortChart(p, how('the-model-cohort'))}${compare}`;
}

// DH-2959: every project of the panel side by side. Another project is read only once somebody opens it.
function allProjects(project, projects, query, when, read, signal, now) {
  if (projects.length < 2) return '';
  const how = howLink(project.key, 'metrics', 'all-projects-side-by-side'), asked = [...when.params, ['cohort', query.get('cohort')]];
  const at = (params) => `${esc(addr(project.key, '', params))}#metrics-projects`;
  if (query.get('projects') !== '1') return part('metrics-projects', false, `<p class="ov-line metrics-projects"><a href="${at([['projects', '1'], ...asked])}">All projects side by side</a>${how}</p>`);
  const sides = sideBySide(projects.filter((p) => !p.error), read, now, signal), unread = projects.filter((p) => p.error).map((p) => p.name);
  return part('metrics-projects', sides.includes('aria-busy'), `<section class="panel ov-quality metrics-projects"><div class="ov-line"><h2>All projects side by side</h2>${how}<a href="${at(asked)}">Close</a></div>${sides}${unread.length ? `<p class="meta">Cannot be read: ${esc(unread.join(', '))}.</p>` : ''}</section>`);
}

// DH-3071: a project opened by its address has no report, only the runs its backlog recorded.
function recordedPage(project, query, now, line) {
  const days = PERIODS.includes(query.get('days')) ? query.get('days') : '7';
  return live(`<h1>Metrics</h1>${howLink(project.key, 'metrics', 'metrics')}<p>${esc(line)}</p>${periodPicker(project.key, { days, recorded: true })}${recordedMetrics(project, Number(days), now)}`);
}

function metricsPage(project, query, read, signal, now, projects) {
  const when = periodOf(query, now);
  const picker = periodPicker(project.key, when);
  // The Period picker sits in the head unless the dashboard draws it after its tiles.
  const head = (body, withPicker = true, pending = false, shown = []) => live(`<h1>Metrics</h1>${howLink(project.key, 'metrics', 'metrics')}
${details('About this page', `<p>Read-only: this page shows what <code>hb metrics</code> reports and computes no measure; it only sets a reported value beside the previous period's to say lower, higher or same and whether that is better or worse, and gives each tile's change over six weekly reports the same way, with its percent of the first week. The Cohort line names the runs the numbers cover and counts them among all runs of the period; runs without a readable record are not counted.</p>
<p class="stable">Stable link: <a class="stable-link" href="${esc(addr(project.key, '', when.params))}">${esc(addr(project.key, '', when.params))}</a>. The period is <code>?days=</code> (7, 14 or 30) or <code>?since=</code> and <code>?until=</code> (UTC); without them the last seven days. Each report is read on the first request that needs it and kept, also for the next start of <code>hb ui</code>. Two reports are read at a time, never two of one project; the others say that they wait. A request that comes ${esc(STALE_MS / 60000)} minutes or more after the last read ended gets the kept report at once, with its age, and has a new one made; this page then changes the numbers and their age together. A report that makes no progress for ${esc(SILENCE_MS / 60000)} minutes is stopped, and the next one goes on from what was read.</p>`)}
${metricTabs(project.key, when.params, '')}${problems(when.notes)}${ageLine(shown, now)}${part('metrics-report', pending, `${withPicker ? picker : ''}${body}${allProjects(project, projects, query, when, read, signal, now)}`)}`);
  if (when.problems.length) return head(problems(when.problems));
  const only = query.get('cohort') && query.get('group') ? { cohort: query.get('cohort'), group: query.get('group') } : null;
  // DH-1571: the request demands its reads, the report first, then the comparison and the trend; each is kept.
  const entry = cached(project, read, when.args, signal, now);
  const compare = only ? null : cached(project, read, [...COMPARE, ...when.args], signal, now);
  const trend = only ? null : trendReads(project, read, now, signal);
  if (!entry.done) return head(computing('report', entry, now, project), true, true);
  const got = outcome(entry);
  if (got.problem) return head(problems([got.problem]));
  let dashed = false;
  const wait = (names, waits) => {
    const running = waits.find((e) => e.running);
    return waitingFor(running ? `The trend is being read for the weeks ${esc(names)}${soFar(running)}${usual(project)}` : `The trend waits its turn for the weeks ${esc(names)}`, { since: Math.min(...waits.map((e) => e.at)), now, cls: 'trend-note' });
  };
  const board = (p) => { dashed = true; return dashboard(project, p, when, query.get('cohort'), comparison(project, compare, now), weeks(trend, wait), picker); };
  const body = defaultView(project, got.value, when.params, only, board, query.get('cohort'));
  return head(body, !dashed, false, [entry, ...(dashed ? [compare, ...trend.map((w) => w.entry)] : [])]);
}

// DH-1857: Chromatic Motion. Every surface is glass with a light streak along its top edge in its own hue (--ink): the
// tiles split the chroma spectrum from magenta through violet to cyan, as a prism splits light, and each chart panel
// takes one hue for its series. The better and worse marks keep their done and trouble colours; series and bars, whose
// colour says nothing good or bad, are chroma. The bars sweep in once on load; where scroll timelines exist, the periods
// below the first screen come into focus as they enter, done 200 px in or once fully in, whichever comes first, so a
// block at the page's end finishes too; the panels do so through the shell's shared rule (DH-1938). Both stop under
// reduced motion.
const STYLE = `
.picker a:not(.how-link){padding:6px 14px;border:1px solid var(--glass-line);border-radius:var(--radius-pill);background:var(--glass);box-shadow:var(--glass-hi);color:var(--muted);text-decoration:none;font-weight:600;font-size:var(--text-md);transition:background .25s var(--ease),color .25s,box-shadow .25s var(--ease)}
.picker a:not(.how-link):hover{background:var(--glass-2);color:var(--text);box-shadow:var(--glow)}
.picker a.on{background:var(--chroma-soft),var(--glass);color:var(--text);border-color:color-mix(in srgb,var(--chroma-2) 50%,transparent);font-weight:600}
.picker{display:flex;flex-wrap:wrap;align-items:center;gap:6px;margin:0 0 10px}
.picker>.label{min-width:56px;margin:0}
.ladder-choices{margin:0 0 14px;padding:10px 16px;background:var(--glass);border:1px solid var(--glass-line);border-radius:var(--radius);box-shadow:var(--glass-hi)}
.ladder-choices>summary{cursor:pointer;font-weight:600;overflow-wrap:anywhere}
.ladder-choices[open]>summary{margin:0 0 10px}
.ladder-choices .picker:last-child{margin-bottom:2px}
.dash-cohort>details.more{margin:0}.dash-cohort>details.more[open]{flex-basis:100%}
.cohort-share{margin-right:6px;font-weight:600;font-variant-numeric:tabular-nums}
.missed-line{margin:0 0 12px;font-size:var(--text-sm);color:var(--muted)}
#metrics-misses>details.more{margin:0 0 14px}#metrics-misses summary{width:auto;max-width:max-content}#metrics-misses .meta{margin:12px 0 0;font-size:var(--text-sm)}
#metrics-misses h3{margin:12px 0 4px;font-size:var(--text-sm)}
.missed-builds{display:flex;flex-wrap:wrap;gap:4px 14px;margin:6px 0 0;font-size:var(--text-sm);overflow-wrap:anywhere}
.release-key{display:inline-flex;align-items:center;white-space:nowrap}
.cohort-links{display:flex;flex-wrap:wrap;gap:6px;margin:8px 0}
.periods{display:grid;grid-template-columns:repeat(auto-fit,minmax(280px,1fr));gap:14px;margin:0 0 14px}
.period{position:relative;display:flex;flex-direction:column;gap:2px;padding:14px 18px 14px 20px;background:var(--glass);border:1px solid var(--glass-line);border-radius:var(--radius);box-shadow:var(--shadow),var(--glass-hi)}
.period::before{content:"";position:absolute;left:-1px;top:14px;bottom:14px;width:3px;border-radius:0 var(--radius-sm) var(--radius-sm) 0;background:linear-gradient(180deg,var(--chroma-1),var(--chroma-2),var(--chroma-3))}
.period+.period::before{width:0;border-left:2px dashed var(--muted);background:none}
.period>.label{margin:0}
.period-range{font:600 var(--text-lg)/1.35 var(--font-title);letter-spacing:-.01em;font-variant-numeric:tabular-nums}
.period-note{font-size:var(--text-xs);color:var(--muted)}
.cohort{margin:0 0 28px;padding:20px 22px;background:var(--glass);border:1px solid var(--glass-line);border-radius:var(--radius-lg);box-shadow:var(--shadow),var(--glass-hi)}
.cohort h2{margin:0 0 8px;font-size:var(--text-xl);overflow-wrap:anywhere}
.cohort h3{margin:20px 0 8px;font-size:var(--text-xs);font-weight:600;text-transform:uppercase;letter-spacing:.08em;color:var(--muted)}
.cohort-steps{list-style:none;margin:0 0 6px;padding:0;display:flex;flex-direction:column;gap:4px;font-size:var(--text-md)}
.cohort-note{margin:0 0 6px;color:var(--muted);font-size:var(--text-md)}
.table-wrap{overflow-x:auto;border:1px solid var(--glass-line);border-radius:var(--radius);background:var(--glass)}
table.metrics{width:100%;min-width:760px;table-layout:fixed;border-collapse:collapse;font-size:var(--text-md)}
table.metrics.ladder{table-layout:auto;min-width:1500px}
.cohort-key{margin:0 0 8px;font-size:var(--text-xs);color:var(--muted)}
.cohort-key code{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;overflow-wrap:anywhere}
.cohort-key code,#metrics-report .chat-note code,#metrics-report .empty code{padding:1px 6px;border:1px solid var(--glass-line);border-radius:var(--radius-sm);background:var(--glass-2)}
table.metrics th,table.metrics td{padding:10px 14px;text-align:left;vertical-align:top;border-bottom:1px solid var(--glass-line)}
table.metrics thead th{font-size:var(--text-xs);font-weight:600;color:var(--muted);vertical-align:bottom}
table.metrics.ladder thead tr:first-child th:nth-child(2){border-bottom:2px solid var(--chroma-1)}
table.metrics.ladder thead tr:first-child th:nth-child(3){border-bottom:2px solid var(--chroma-2)}
table.metrics.ladder thead tr:first-child th:nth-child(4){border-bottom:2px solid var(--chroma-3)}
table.metrics tbody tr{transition:background .2s}
table.metrics tbody tr:hover{background:var(--glass-2)}
table.metrics tbody tr:last-child>*{border-bottom:0}
table.metrics tbody th{font-weight:600}
table.metrics strong{font-variant-numeric:tabular-nums}
table.metrics code{font-size:var(--text-xs);color:var(--muted);font-family:ui-monospace,SFMono-Regular,Menlo,monospace}
table.metrics .source{color:var(--muted);font-size:var(--text-xs)}
@media (max-width:760px){
.cohort table.metrics{display:block;min-width:0}
.cohort table.metrics :is(colgroup,thead){display:none}
.cohort table.metrics tbody{display:block}
.cohort table.metrics tbody tr{display:grid;grid-template-columns:minmax(0,1fr);gap:8px;padding:12px 14px;border-bottom:1px solid var(--glass-line)}
.cohort table.metrics tbody tr:last-child{border-bottom:0}
.cohort table.metrics :is(th,td){padding:0;border-bottom:0;overflow-wrap:anywhere}
.cohort table.metrics td[data-label]::before{content:attr(data-label);display:block;font-size:var(--text-xs);font-weight:600;color:var(--muted)}
}
.metrics .meta{display:block;font-size:var(--text-xs);color:var(--muted)}
.metrics .unit{color:var(--muted);font-size:var(--text-xs)}
.metrics .tok{display:block;white-space:nowrap}
.metrics .tok .meta{display:inline;margin-left:6px}
.gap{display:inline-block;white-space:nowrap;padding:0 8px;border-radius:var(--radius-pill);background:var(--warn-bg);color:var(--warn);font-size:var(--text-xs);font-weight:600}
p.more{margin:6px 0 0;font-size:var(--text-sm);color:var(--muted)}
.cross-banner{margin:0 0 14px;padding:12px 16px;background:var(--chroma-soft),var(--glass);color:var(--text);border:1px solid var(--glass-line);border-radius:var(--radius);box-shadow:var(--glass-hi)}
p.source{margin:10px 0 0;font-size:var(--text-xs);color:var(--muted)}
.picker .custom{padding:6px 14px;border:1px solid color-mix(in srgb,var(--chroma-2) 50%,transparent);border-radius:var(--radius-pill);background:var(--chroma-soft),var(--glass);color:var(--text);font-weight:600;font-size:var(--text-md)}
.picker .meta{margin-left:6px;font-size:var(--text-sm);color:var(--muted)}
.dash-tiles{display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:0 14px;margin:0}
@media (min-width:1200px){.dash-tiles:has(> :nth-child(8)){grid-template-columns:repeat(4,minmax(0,1fr))}} /* two even rows, not six and two */
.tile,.panel{--ink:var(--chroma-2);--ink-line:color-mix(in srgb,var(--ink) 76%,var(--text));display:flex;flex-direction:column;gap:4px;min-width:0}
.tile{position:relative;padding:14px 18px;background:linear-gradient(180deg,color-mix(in srgb,var(--ink) 9%,transparent),transparent 96px),var(--glass);border:1px solid var(--glass-line);border-radius:var(--radius);box-shadow:var(--shadow),var(--glass-hi)}
.tile::before{content:"";position:absolute;top:-1px;left:18px;right:18px;height:2px;border-radius:var(--radius-sm);background:linear-gradient(90deg,transparent,var(--ink) 24%,var(--ink) 76%,transparent);pointer-events:none}
.tile:nth-child(6n+1){--ink:var(--chroma-1)}
.tile:nth-child(6n+2){--ink:color-mix(in srgb,var(--chroma-1) 60%,var(--chroma-2))}
.tile:nth-child(6n+3){--ink:color-mix(in srgb,var(--chroma-1) 20%,var(--chroma-2))}
.tile:nth-child(6n+4){--ink:color-mix(in srgb,var(--chroma-2) 80%,var(--chroma-3))}
.tile:nth-child(6n+5){--ink:color-mix(in srgb,var(--chroma-2) 40%,var(--chroma-3))}
.tile:nth-child(6n){--ink:var(--chroma-3)}
.tile-value{font:700 var(--text-xl)/1.15 var(--font-title);letter-spacing:-.02em;font-variant-numeric:tabular-nums;text-shadow:-.6px 0 var(--ca-1),.6px 0 var(--ca-2)}
.tile{display:grid;grid-row:span 4;grid-template-rows:subgrid;row-gap:4px;align-content:start;margin:0 0 14px;padding:16px 18px 14px;cursor:default;transition:box-shadow .3s var(--ease),border-color .3s,transform .3s var(--ease)}
.tile:hover{box-shadow:var(--lift),var(--glow);border-color:color-mix(in srgb,var(--ink) 50%,transparent);transform:translateY(-1px)}
.tile>.label{grid-row:1;margin:0}.tile-value{grid-row:2}.tile-change{grid-row:3;font-size:var(--text-sm);color:var(--muted)}.tile .trend{grid-row:4}
.tile-change .better,.tile-change .worse{display:inline-block;padding:0 8px;border-radius:var(--radius-pill);font-size:var(--text-xs);line-height:1.6}
.tile-change .better{background:var(--done-bg)}
.tile-change .worse{background:var(--trouble-bg)}
.tile .meta,.panel .meta{font-size:var(--text-xs);color:var(--muted)}
.dash-charts{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(420px,100%),1fr));gap:14px;margin:0 0 14px}
.panel.line{--ink:var(--chroma-1)}.panel.bars{--ink:var(--chroma-2)}.panel.cohorts{--ink:var(--chroma-3)}.panel.compare{--ink:var(--chroma-4)}
.dash-charts .panel{margin:0}
.picker .how-link{margin:0 4px 0 0}
.dash-how{display:flex;align-items:center;gap:8px;margin:0 0 10px;font-size:var(--text-sm);color:var(--muted)}
.panel:is(.line,.bars,.cohorts,.compare) svg{width:100%;height:auto}
.line-plot{position:relative;margin:0 0 14px 1.5em;container-type:inline-size}
.line-plot svg{display:block}
.line-plot .axis{position:absolute;font-size:var(--text-xs);line-height:1.2;white-space:nowrap;color:var(--muted)}
.line-plot .axis.x{margin-top:8px;transform:translateX(-50%)}
.line-plot .axis.y{transform:translateY(-50%)}
@media (max-width:600px){.line-plot .axis.alt{display:none}}
.bar-chart,.cohort-chart{display:flex;flex-direction:column;gap:10px;margin:8px 0 0;padding:0;list-style:none}
.bar-chart li,.cohort-chart li{display:flex;flex-direction:column;gap:3px;min-width:0}
.bar-chart .axis{font-size:var(--text-sm);color:var(--muted);overflow-wrap:anywhere}
.bar-row{display:flex;align-items:center;gap:8px}
.bar-chart .bar,.cohort-chart .cohort-bar{flex:none;align-self:auto;overflow:visible;width:calc((100% - 6em) * var(--w));min-width:1px;height:12px;border-radius:var(--radius-pill);background:linear-gradient(90deg,var(--chroma-1),var(--chroma-2) 55%,var(--chroma-3));box-shadow:0 0 14px -4px var(--ca-1)}
.cohort-chart .cohort-bar{background:linear-gradient(90deg,var(--chroma-2),var(--chroma-3));box-shadow:0 0 14px -4px var(--ca-2)}
.bar-row .value{font-size:var(--text-xs);font-weight:600;color:var(--text);white-space:nowrap;font-variant-numeric:tabular-nums}
.panel .subtitle{margin:4px 0 8px;font-size:var(--text-sm);color:var(--muted)}
.legend{display:flex;flex-wrap:wrap;gap:4px 16px;margin:0;font-size:var(--text-xs);color:var(--muted)}
.legend .solid::before,.legend .dashed::before{content:"";display:inline-block;width:18px;margin-right:6px;vertical-align:middle;border-top:2px solid var(--ink-line,var(--accent))}
.legend .dashed::before{border-top-style:dashed;border-color:var(--muted)}
.line-chart .series{fill:none;stroke-width:2.25;stroke-linecap:round;stroke-linejoin:round}
.line-chart .series.current,.line-chart circle.current{stroke:var(--ink-line,var(--accent));fill:var(--ink-line,var(--accent))}
.line-chart path.series.current{fill:none;filter:drop-shadow(0 0 4px var(--ca-1))}
.line-chart .series.previous,.line-chart circle.previous{stroke:var(--muted);fill:var(--muted)}
.line-chart circle.previous{fill:none;stroke-width:2}
.line-chart path.series.previous{fill:none}
.line-chart .grid{stroke:var(--glass-line)}
.line-chart .release{stroke:var(--warn)}
.line-plot .axis.count{transform:translate(-50%,-100%);font-weight:600;color:var(--warn);font-variant-numeric:tabular-nums}
.line-plot .axis.count.start{transform:translateY(-100%)}
@container (max-width:399px){.line-plot .axis.count.wide{display:none}}
.release-days{display:flex;flex-direction:column;gap:4px;margin:6px 0 0;padding:0;list-style:none;font-size:var(--text-xs);color:var(--muted);overflow-wrap:anywhere}
.all-measures{margin:28px 0 12px;font-size:var(--text-lg)}
.measures-fold>.stable{margin:0 0 14px;padding:12px 16px;background:var(--glass);border:1px solid var(--glass-line);border-radius:var(--radius)}
.measures-fold>summary{cursor:pointer;margin:0 0 12px;padding:10px 16px;background:var(--glass);border:1px solid var(--glass-line);border-radius:var(--radius);box-shadow:var(--glass-hi);font-weight:600;transition:box-shadow .25s var(--ease)}
.measures-fold>summary:hover{box-shadow:var(--glow)}
.panel .question{margin:0;font-size:var(--text-md);font-weight:600}
.finding{margin:0;font-size:var(--text-sm);color:var(--muted)}
.panel .finding{margin:6px 0 2px;border-left:2px solid var(--ink);border-radius:0 var(--radius) var(--radius) 0}
.finding .better,.tile-change .better,.trend-finding .better{color:var(--ok);font-weight:600}
.finding .worse,.tile-change .worse,.trend-finding .worse{color:var(--bad);font-weight:600}
.cohort-chart .cohort-model{font-size:var(--text-md);font-weight:600;color:var(--text);overflow-wrap:anywhere}
.cohort-rest{margin:6px 0 0;padding:0 0 0 18px;font-size:var(--text-sm)}
table.metrics.compare{min-width:0;table-layout:auto}
table.metrics.compare td{white-space:nowrap;font-variant-numeric:tabular-nums}
.panel .table-wrap{background:var(--glass-2)}
.tile .trend{margin:4px 0 0}
.trend-line{display:block;width:100%;height:auto}
.trend-series{fill:none;stroke:var(--accent);stroke-width:2}
.trend-point{fill:var(--accent)}
.tile .trend-series{stroke:var(--ink-line);stroke-linecap:round;stroke-linejoin:round}
.tile .trend-point{fill:var(--ink-line)}
.trend-release{stroke:var(--warn);stroke-width:2}
.trend-finding{font-size:var(--text-xs);color:var(--muted)}
.metrics-age{margin:0 0 10px;font-size:var(--text-sm);color:var(--muted);overflow-wrap:anywhere}
.metrics-age:empty{display:none}
.metrics-projects{margin:var(--space-4) 0 0}
.trend-note{margin:0 0 14px;font-size:var(--text-sm);color:var(--muted)}
@keyframes cm-bar{from{transform:scaleX(0)}}
@keyframes cm-split{from{opacity:0;transform:translate3d(0,12px,0);filter:blur(4px);text-shadow:-6px 0 var(--ca-1),6px 0 var(--ca-2)}}
@media (prefers-reduced-motion: no-preference){
.bar-chart .bar,.cohort-chart .cohort-bar{transform-origin:0 50%;animation:cm-bar 1.1s var(--ease) both}
.bar-chart li:nth-child(2) .bar,.cohort-chart li:nth-child(2) .cohort-bar{animation-delay:.07s}
.bar-chart li:nth-child(3) .bar,.cohort-chart li:nth-child(3) .cohort-bar{animation-delay:.14s}
.bar-chart li:nth-child(4) .bar,.cohort-chart li:nth-child(4) .cohort-bar{animation-delay:.21s}
.bar-chart li:nth-child(5) .bar,.cohort-chart li:nth-child(5) .cohort-bar{animation-delay:.28s}
.bar-chart li:nth-child(n+6) .bar,.cohort-chart li:nth-child(n+6) .cohort-bar{animation-delay:.35s}
@supports (animation-timeline: scroll()){
.periods .period{animation:hb-reveal linear both;animation-timeline:view();animation-range:entry 0% entry min(200px,100%)}
.panel.compare{animation:cm-split linear both;animation-timeline:view();animation-range:entry 0% entry min(200px,100%)}
}}
@media (prefers-reduced-motion: reduce){.tile{transition:none}.tile:hover{transform:none}}
`;

const ICON = '<svg class="icon metrics" viewBox="0 0 16 16" width="15" height="15" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="M2.5 13.5v-4M6.2 13.5v-8M9.9 13.5V7.5M13.5 13.5v-10"/></svg>';

export const METRICS_VIEW = {
  id: 'metrics',
  label: 'Metrics',
  manual: 'metrics',
  icon: ICON,
  help: '<strong>Metrics</strong> shows what <code>hb metrics</code> reports, by model cohort, with the previous period beside the current one and a six-week trend on each dashboard tile; comparisons across model setups are separate, labelled views. It is read-only and computes nothing. The line above the numbers says how old they are and whether a new report is being made. The Cohort line says which runs they cover and how many of all runs of the period; runs without a readable record are not counted. A model setup is unknown when a run names no release, when its release is no longer kept or does not show its models, when the profile it ran with is not recorded, or when a step ran another model or effort than its release sets. All projects side by side, at the end, compares the first-pass rate, the cost per task and the six-week trend of every project; it is read only when you open it.',
  style: SIDE_STYLE + STYLE,
  keepOnSwitch: true,
  route({ project, projects = [project], parts, query, ctx, metrics = readMetrics, signal }) {
    if (parts[2] !== 'metrics') return null;
    const now = ctx?.now ?? Date.now();
    if (project.remote) return parts.length === 3 || (parts.length === 4 && Object.hasOwn(VIEWS, parts[3])) ? recordedPage(project, query, now, ctx.remote) : null;
    if (parts.length === 3) return drawn(project, () => metricsPage(project, query, metrics, signal, now, projects.filter((p) => !p.remote)));
    if (parts.length === 4 && Object.hasOwn(VIEWS, parts[3])) return drawn(project, () => ladderView(project, parts[3], query, metrics, signal, now));
    return null;
  },
};
