// DH-1233: the read-only Metrics view of hb ui. It renders what `hb metrics --json` reports for the selected project and
// computes nothing: every value, sample size, coverage and source is shown as the report gives it. Measures are grouped by
// model cohort (provider, model, class and thinking effort) and never pooled across cohorts; the current window sits beside
// the previous one. The three cross-cohort comparisons (`hb metrics --view ...`, DH-1176) are separate, labelled addresses.
// A missing measure is named as missing with its coverage, never shown as zero. DH-1258: the default report is read in the
// background when the page starts, which fixes its period; another period is read on its first request. Each report is
// kept until the page restarts, and a page whose read is pending answers at once with a notice that refreshes itself.
// A measure table shows at most five rows, with a link to the address that shows the whole table.
import { spawn } from 'node:child_process';
import path from 'node:path';
import { MODEL_CLASSES } from './model-classes.mjs';
import { chip, details, escapeHtml as esc, problems, table } from './ui-components.mjs';

const HB = path.resolve(import.meta.dirname, '../bin/hb.mjs');
const READ_MS = 15 * 60 * 1000;
const lastLine = (text) => String(text ?? '').trim().split('\n').at(-1) ?? '';

// The default reader: `hb metrics <args> --json` for the project's checkout, in a child process so the page keeps serving.
export function readMetrics(project, args, signal) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [HB, 'metrics', ...args, '--project', project.dir, '--json'], {
      cwd: project.dir, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], timeout: READ_MS, signal,
      env: { ...process.env, HB_PROJECT: project.dir, HB_ACTOR: '', HB_SESSION: '' },
    });
    let out = '', err = '';
    child.stdout.setEncoding('utf8').on('data', (d) => { out += d; });
    child.stderr.setEncoding('utf8').on('data', (d) => { err += d; });
    child.once('error', reject);
    child.once('close', (code, signal) => {
      if (code !== 0) return reject(new Error(lastLine(err || out) || `hb metrics ${signal ? `was stopped by ${signal}` : `exited ${code}`}`));
      try { resolve(JSON.parse(out)); } catch { reject(new Error('hb metrics answered no JSON report')); }
    });
  });
}

const reads = new WeakMap();
// One read per project and address, started at most once and never rejecting: `done` is set when it settles.
function cached(project, read, args, signal) {
  const mine = reads.get(project) ?? reads.set(project, new Map()).get(project);
  const key = JSON.stringify(args);
  if (!mine.has(key)) {
    const entry = { done: false };
    entry.settled = Promise.resolve().then(() => read(project, args, signal))
      .then((value) => { entry.value = value; }, (error) => { entry.error = error ?? new Error('unreadable'); })
      .finally(() => { entry.done = true; });
    mine.set(key, Object.assign(entry, { forget: () => { if (mine.get(key) === entry) mine.delete(key); } }));
  }
  return mine.get(key);
}
// A settled read's outcome; a failure is named once and then dropped, so the next request tries again.
function outcome(entry) {
  if (!entry.error) return { value: entry.value };
  entry.forget();
  return { problem: `hb metrics could not be read: ${lastLine(entry.error.message ?? entry.error) || 'unreadable'}` };
}
async function attempt(project, read, args, signal) {
  const entry = cached(project, read, args, signal);
  await entry.settled;
  return outcome(entry);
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

// The period the address names (`since`, `until`: UTC dates or ISO timestamps), else the command's default window.
function periodOf(query) {
  const args = [], params = [], problems = [];
  for (const key of ['since', 'until']) {
    const value = query.get(key);
    if (!value) continue;
    if (!DATE.test(value)) problems.push(`${key} must be a UTC date such as 2026-11-01 or an ISO timestamp with a zone, not "${value}"`);
    else { args.push(`--${key}`, value); params.push([key, value]); }
  }
  return { args, params, problems };
}
const addr = (key, tail, params) => {
  const q = new URLSearchParams(params.filter(([, v]) => v)).toString();
  return `/p/${encodeURIComponent(key)}/metrics${tail}${q ? `?${q}` : ''}`;
};

// ---- rendering ------------------------------------------------------------------------------------------------------

const period = (label, w) => `<div class="period"><span class="period-name">${label}</span><span class="period-range">${esc(w?.since)} to ${esc(w?.until)}</span><span class="period-note">UTC, from the start up to the end</span></div>`;

function tabs(key, params, current) {
  const links = [['', 'By model cohort'], ...Object.entries(VIEWS).map(([id, v]) => [`/${id}`, v.label])];
  return `<nav class="metric-tabs" aria-label="Metrics views">${links.map(([tail, label]) => `<a href="${esc(addr(key, tail, params))}"${tail === current ? ' class="on" aria-current="page"' : ''}>${esc(label)}</a>`).join('')}</nav>`;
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

const scopeOf = (row) => {
  const dims = Object.entries(row.dimensions ?? {}).map(([k, v]) => `${k} ${v ?? 'unattributed'}`);
  if (row.size !== undefined) dims.push(`size ${row.size}`);
  return dims.length ? dims.join(', ') : 'whole cohort';
};
const rowKey = (row) => JSON.stringify([row.measureId, Object.entries(row.dimensions ?? {}).sort(([a], [b]) => (a < b ? -1 : 1)), row.size ?? null]);

// One value as the report gives it, with its sample, eligible count and coverage. A null or absent value is a named gap.
function cellOf(row, unit) {
  if (!row) return '<span class="gap">missing</span> <span class="meta">this window reports no row for it</span>';
  const facts = `coverage ${esc(row.sourceCoverage ?? 'unknown')}, sample ${esc(row.sampleSize ?? 'unknown')} of ${esc(row.eligibleCount ?? 'unknown')}`;
  if (row.value === null || row.value === undefined) return `<span class="gap">missing</span> <span class="meta">${facts}</span>`;
  return `<strong>${esc(typeof row.value === 'object' ? JSON.stringify(row.value) : row.value)}</strong> <span class="unit">${esc(unit ?? '')}</span> <span class="meta">${facts}</span>`;
}

function cohortLabel(key, entry) {
  if (key === 'none') return { title: 'No model cohort', note: 'Lane and integration checks, and tasks no build touched. This is not a total of the cohorts and never combines them.' };
  if (key === 'unknown') return { title: 'Unknown setup', note: 'Runs whose release no longer records the model setup. Kept apart; it is not a total.' };
  if (key === 'mixed') return { title: 'Mixed setups', note: 'Tasks built under more than one model setup. Kept apart; it is not a total.' };
  const steps = (entry?.steps ?? []).map((s) => `<li><code>${esc(entry.workflow ?? '')}.${esc(s.step)}</code> ${esc(s.provider)}/${esc(s.model)} ${chip(s.class)} ${chip(`effort ${s.effort ?? 'unset'}`)}</li>`).join('');
  const setups = [...new Set((entry?.steps ?? []).map((s) => `${s.provider}/${s.model} · effort ${s.effort ?? 'unset'}`))];
  return { title: setups.join(' + ') || key, key, steps };
}

const COLUMNS = '<colgroup><col style="width:26%"><col style="width:13%"><col style="width:22%"><col style="width:22%"><col style="width:17%"></colgroup>';

const ROWS = 5;
const whole = (k) => { const [, dims, size] = JSON.parse(k); return !dims.length && size === null; };

// One cohort's measure tables, each cut to ROWS rows (whole-cohort rows first) with a link to `full(cohort, group)`, the
// address of that whole table; `group` names the one table shown in full.
function cohortSection(report, project, key, full, group) {
  const label = cohortLabel(key, project.cohorts?.find((c) => c.key === key));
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
      return `<tr><th scope="row"><span title="${esc(m.definition)}">${esc(m.name)}</span> <code>${esc(row.measureId)}</code></th><td>${esc(scopeOf(row))}</td><td>${cellOf(now.get(k), m.unit)}</td><td>${cellOf(before.get(k), m.unit)}</td><td class="source">${esc(m.source)}</td></tr>`;
    }).join('');
    return `<h3>${name}</h3><div class="table-wrap">${table('metrics', ['Measure', 'Scope', 'Current', 'Previous', 'Source'], body, COLUMNS)}</div>${more}`;
  }).join('');
  return `<section class="cohort" data-cohort="${esc(key)}"><h2>${esc(label.title)}</h2>${label.key ? `<p class="cohort-key"><code>${esc(label.key)}</code></p>` : ''}${label.steps ? `<ul class="cohort-steps">${label.steps}</ul>` : `<p class="cohort-note">${esc(label.note)}</p>`}${tables || '<p class="empty">The report holds no measures for this cohort.</p>'}</section>`;
}

const sourcesLine = (coverage) => {
  const parts = Object.entries(coverage ?? {}).filter(([, v]) => v && typeof v.status === 'string').map(([k, v]) => `${esc(k)} ${esc(v.status)}`);
  return parts.length ? `<p class="stable">Sources: ${parts.join(', ')}.</p>` : '';
};

// `params` is the address's period; with `only` ({ cohort, group }) the view shows that one table in full.
function defaultView(project, report, params, only) {
  const p = report.projects?.[0];
  if (!p || !report.measures) return problems(['the report names no project or no measures']);
  const keys = [...new Set([...(p.current?.rows ?? []), ...(p.previous?.rows ?? [])].map((r) => r.cohort).filter((k) => k !== undefined))];
  const full = (cohort, group) => addr(project.key, '', [...params, ['cohort', cohort], ['group', group]]);
  if (only) {
    if (!keys.includes(only.cohort) || !GROUPS.some(([name]) => name === only.group)) return problems([`the report holds no ${only.group} table for cohort ${only.cohort}`]);
    return `<div class="periods">${period('Current period', p.current)}${period('Previous period', p.previous)}</div>${cohortSection(report, p, only.cohort, full, only.group)}`;
  }
  const special = ['unknown', 'mixed', 'none'];
  keys.sort((a, b) => special.includes(a) - special.includes(b) || special.indexOf(a) - special.indexOf(b) || (a < b ? -1 : 1));
  const change = p.cohortChange ?? {};
  const list = (items) => (items?.length ? items.map((k) => `<code>${esc(k)}</code>`).join(', ') : 'none');
  return `<div class="periods">${period('Current period', p.current)}${period('Previous period', p.previous)}</div>
<p class="stable">Cohorts only in the current period: ${list(change.onlyCurrent)}. Only in the previous period: ${list(change.onlyPrevious)}.</p>
${sourcesLine(p.coverage)}
${keys.map((k) => cohortSection(report, p, k, full)).join('') || '<p class="empty">Neither period holds a measure.</p>'}
<p class="chat-note">Tool-call and component measures are left to <code>hb metrics</code>.</p>`;
}

// What the cross-cohort views offer: the steps present in the report, and for a step its models and classes.
function choices(p) {
  const steps = new Map();
  for (const c of p?.cohorts ?? []) {
    for (const s of c.steps ?? []) {
      const id = `${c.workflow}.${s.step}`;
      const at = steps.get(id) ?? { models: new Set(), classes: new Set() };
      at.models.add(`${s.provider}/${s.model}`);
      if (MODEL_CLASSES.includes(s.class)) at.classes.add(s.class);
      steps.set(id, at);
    }
  }
  return new Map([...steps].sort(([a], [b]) => (a < b ? -1 : 1)));
}

const stat = ({ value, sampleSize } = {}, unit) => (value === null || value === undefined
  ? `<span class="gap">missing</span> <span class="meta">sample ${esc(sampleSize ?? 0)}</span>`
  : `<strong>${esc(value)}</strong> <span class="unit">${esc(unit)}</span> <span class="meta">sample ${esc(sampleSize ?? 0)}</span>`);
const tokens = (t = {}) => ['input', 'cacheRead', 'output'].map((f) => `<span class="tok">${f} ${stat(t[f], '')}</span>`).join('');

function ladderTable(p) {
  const rows = p.columns.map((c) => `<tr><th scope="row">${esc(c.column)}<span class="meta">${c.cohorts.map(esc).join(' / ')}; ${esc(c.runs)} runs, ${esc(c.tasks.length)} tasks</span></th>
<td>${stat(c.firstPass, 'rate')}</td><td>${stat(c.reviewRounds, 'rounds')}</td><td>${stat(c.blockerFindings, 'findings')}</td><td>${stat(c.rework, 'tasks')}</td>
<td>${stat(c.usd.step, 'USD')}</td><td>${stat(c.usd.run, 'USD')}</td><td>${tokens(c.tokens.step)}</td><td>${tokens(c.tokens.run)}</td>
<td>${stat(c.wallMs, 'ms')}</td></tr>`).join('');
  const x = p.excluded ?? {};
  return `<div class="periods">${period('Period', p)}</div>
<p class="stable">Left out of every column: ${esc(x.unknownRuns ?? 0)} unknown runs, ${esc(x.unknownTasks ?? 0)} unknown tasks, ${esc(x.mixedTasks ?? 0)} mixed tasks and ${esc(x.outsideRuns ?? 0)} runs outside the selection. This view covers one period; it has no previous one.</p>
${sourcesLine(p.coverage)}
${rows ? `<div class="table-wrap"><table class="metrics ladder"><thead><tr><th rowspan="2">Setup</th><th colspan="4">Quality</th><th colspan="4">Cost</th><th>Time</th></tr>
<tr><th>First-pass build rate</th><th>Median review rounds</th><th>Blocker findings</th><th>Rework</th><th>Step USD</th><th>Run USD</th><th>Step tokens</th><th>Run tokens</th><th>Median run wall time</th></tr></thead><tbody>${rows}</tbody></table></div>
<p class="source">Source: hb metrics --view, from runs.jsonl, each run-record.json and the pinned ledger history.</p>` : '<p class="empty">No run of this step in the period falls in the selection.</p>'}`;
}

async function ladderView(project, id, query, read, signal) {
  const view = VIEWS[id];
  const when = periodOf(query);
  const head = (body) => `<h1>Metrics: ${esc(view.label)}</h1>${tabs(project.key, when.params, `/${id}`)}${body}`;
  if (when.problems.length) return head(problems(when.problems));
  const base = await attempt(project, read, when.args, signal);
  if (base.problem) return head(problems([base.problem]));
  const options = choices(base.value.projects?.[0]);
  if (!options.size) return head('<p class="empty">The report records no model step in this period, so there is nothing to compare. Try an earlier period with <code>?since=</code> and <code>?until=</code>.</p>');
  const asked = query.get('step');
  const sel = { step: STEP.test(asked ?? '') ? asked : [...options.keys()][0] };
  const here = options.get(sel.step);
  if (view.needs === 'model') sel.model = MODEL.test(query.get('model') ?? '') ? query.get('model') : [...(here?.models ?? [])].sort()[0];
  if (view.needs === 'class') sel.class = MODEL_CLASSES.includes(query.get('class')) ? query.get('class') : MODEL_CLASSES.find((c) => here?.classes.has(c));
  const pick = (name, items, current) => `<div class="picker"><span class="picker-name">${name}</span>${items.map(([value, extra]) => `<a href="${esc(addr(project.key, `/${id}`, [...when.params, ['step', sel.step], ...extra]))}"${value === current ? ' class="on"' : ''}>${esc(value)}</a>`).join('')}</div>`;
  // Choosing another step drops the model or class, so the new step starts on its own default.
  const pickers = pick('Step', [...options.keys()].map((s) => [s, []]), sel.step)
    + (view.needs === 'model' ? pick('Model', [...(here?.models ?? [])].sort().map((m) => [m, [['model', m]]]), sel.model) : '')
    + (view.needs === 'class' ? pick('Class', MODEL_CLASSES.filter((c) => here?.classes.has(c)).map((c) => [c, [['class', c]]]), sel.class) : '');
  if (view.needs && !sel[view.needs]) return head(`<p class="cross-banner">${esc(view.label)}: ${esc(view.what(sel))}</p>${pickers}<p class="empty">This step has no ${view.needs} to compare.</p>`);
  const args = ['--view', id, '--step', sel.step, ...(sel.model ? ['--model', sel.model] : []), ...(sel.class ? ['--class', sel.class] : []), ...when.args];
  const got = await attempt(project, read, args, signal);
  const named = `${view.what(sel)}${sel.model ? ` for ${sel.model}` : ''}${sel.class ? ` in class ${sel.class}` : ''}`;
  const banner = `<p class="cross-banner"><strong>Cross-cohort comparison.</strong> ${esc(named)}. The columns are different model setups, set side by side on purpose. It is observational: cost or time alone says nothing about quality.</p>`;
  if (got.problem) return head(`${banner}${pickers}${problems([got.problem])}`);
  const p = got.value.projects?.[0];
  return head(`${banner}${pickers}${p && Array.isArray(p.columns) ? ladderTable(p) : problems(['the report names no project or columns'])}`);
}

async function metricsPage(project, query, read, signal) {
  const when = periodOf(query);
  const head = (body) => `<h1>Metrics</h1>
<p class="lead">What the project's work costs, how fast it moves and where it fails, by model cohort, beside the previous period.</p>
${details('About this page', `<p>Read-only: this page shows what <code>hb metrics</code> reports and computes nothing.</p>
<p class="stable">Stable link: <a class="stable-link" href="${esc(addr(project.key, '', when.params))}">${esc(addr(project.key, '', when.params))}</a>. The period is <code>?since=</code> and <code>?until=</code> (UTC); without them the last seven days, fixed when the page starts. A report is read once and kept until the page restarts.</p>`)}
${tabs(project.key, when.params, '')}${body}`;
  if (when.problems.length) return head(problems(when.problems));
  const entry = cached(project, read, when.args, signal);
  if (!entry.done) return head('<meta http-equiv="refresh" content="5"><p class="empty">The report is being computed; this page refreshes itself.</p>');
  const got = outcome(entry);
  const only = query.get('cohort') && query.get('group') ? { cohort: query.get('cohort'), group: query.get('group') } : null;
  return head(got.problem ? problems([got.problem]) : defaultView(project, got.value, when.params, only));
}

const STYLE = `
.metric-tabs{display:flex;flex-wrap:wrap;gap:6px;margin:0 0 20px}
.metric-tabs a,.picker a{padding:6px 14px;border:1px solid var(--line);border-radius:999px;background:var(--panel);color:var(--muted);text-decoration:none;font-weight:550;font-size:14px}
.metric-tabs a:hover,.picker a:hover{background:var(--panel-2);color:var(--text)}
.metric-tabs a.on,.picker a.on{background:var(--accent-soft);color:var(--accent);border-color:transparent;font-weight:650}
.picker{display:flex;flex-wrap:wrap;align-items:center;gap:6px;margin:0 0 10px}
.picker-name{min-width:56px;font-size:12px;text-transform:uppercase;letter-spacing:.06em;color:var(--muted)}
.periods{display:grid;grid-template-columns:repeat(auto-fit,minmax(280px,1fr));gap:14px;margin:0 0 14px}
.period{display:flex;flex-direction:column;gap:2px;padding:14px 18px;background:var(--panel);border:1px solid var(--line);border-radius:var(--radius);box-shadow:var(--shadow)}
.period-name{font-size:12px;text-transform:uppercase;letter-spacing:.07em;color:var(--muted)}
.period-range{font-size:16px;font-weight:650;font-variant-numeric:tabular-nums}
.period-note{font-size:12px;color:var(--muted)}
.cohort{margin:0 0 28px;padding:18px 20px;background:var(--panel);border:1px solid var(--line);border-radius:var(--radius);box-shadow:var(--shadow)}
.cohort h2{margin:0 0 8px;font-size:20px;overflow-wrap:anywhere}
.cohort h3{margin:18px 0 8px;font-size:13px;text-transform:uppercase;letter-spacing:.07em;color:var(--muted)}
.cohort-steps{list-style:none;margin:0 0 6px;padding:0;display:flex;flex-direction:column;gap:4px;font-size:14px}
.cohort-note{margin:0 0 6px;color:var(--muted);font-size:14px}
.table-wrap{overflow-x:auto;border:1px solid var(--line);border-radius:12px}
table.metrics{width:100%;min-width:760px;table-layout:fixed;border-collapse:collapse;font-size:14px}
table.metrics.ladder{table-layout:auto;min-width:1500px}
.cohort-key{margin:0 0 8px;font-size:12px;color:var(--muted)}
.cohort-key code{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;overflow-wrap:anywhere}
table.metrics th,table.metrics td{padding:9px 12px;text-align:left;vertical-align:top;border-bottom:1px solid var(--line)}
table.metrics thead th{background:var(--panel-2);font-size:12px;text-transform:uppercase;letter-spacing:.05em;color:var(--muted)}
table.metrics tbody tr:last-child>*{border-bottom:0}
table.metrics tbody th{font-weight:600}
table.metrics code{font-size:12px;color:var(--muted);font-family:ui-monospace,SFMono-Regular,Menlo,monospace}
table.metrics .source{color:var(--muted);font-size:12px}
.metrics .meta{display:block;font-size:12px;color:var(--muted)}
.metrics .unit{color:var(--muted);font-size:12px}
.metrics .tok{display:block;white-space:nowrap}
.metrics .tok .meta{display:inline;margin-left:6px}
.gap{display:inline-block;white-space:nowrap;padding:0 8px;border-radius:999px;background:var(--warn-bg);color:var(--warn);font-size:12px;font-weight:650}
.more{margin:6px 0 0;font-size:13px;color:var(--muted)}
.cross-banner{margin:0 0 14px;padding:12px 16px;background:var(--accent-soft);color:var(--text);border-radius:12px}
p.source{margin:10px 0 0;font-size:12px;color:var(--muted)}
`;

const ICON = '<svg class="icon metrics" viewBox="0 0 16 16" width="15" height="15" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="M2.5 13.5v-4M6.2 13.5v-8M9.9 13.5V7.5M13.5 13.5v-10"/></svg>';

export const METRICS_VIEW = {
  id: 'metrics',
  label: 'Metrics',
  icon: ICON,
  help: '<strong>Metrics</strong> shows what <code>hb metrics</code> reports, by model cohort, with the previous period beside the current one; comparisons across model setups are separate, labelled views. It is read-only and computes nothing.',
  style: STYLE,
  keepOnSwitch: true,
  // The default report is read in the background from the start, with the reader the page hands over; a project whose
  // ledger did not load is not read.
  load(project, { metrics, signal } = {}) {
    if (metrics && !project.error) cached(project, metrics, [], signal);
  },
  route({ project, parts, query, metrics = readMetrics, signal }) {
    if (parts[2] !== 'metrics') return null;
    if (parts.length === 3) return metricsPage(project, query, metrics, signal);
    if (parts.length === 4 && Object.hasOwn(VIEWS, parts[3])) return ladderView(project, parts[3], query, metrics, signal);
    return null;
  },
};
