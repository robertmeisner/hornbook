// The hb ui Overview (DH-1284), the page's landing view for one project (`/p/<key>/overview`) or All projects
// (`/overview`): what needs a person, what runs now and what landed today. Needs you and Landed today come from the
// `hb task report` read the page makes at start; Running now from Archon's run list (DH-1469, no console needed) with a
// console's live step detail, as the Workflows view reads them. It shows no question text and offers no action: decisions are made in chat. DH-1438: each
// readable project's six-week trend of Median lead time and First-pass build rate, from the Metrics view's kept reads.
import { errorView, fold, listArgs } from './ui-backlog.mjs';
import { badge, chip, escapeHtml as esc, howLink, problems, table, taskLink } from './ui-components.mjs';
import { overviewHeadline, overviewTrend } from './ui-metrics.mjs';
import { fromMemory } from './ui-reads.mjs';
import { NO_CODEBASE, activeRows, readActive, readJournal, runHref } from './ui-workflows.mjs';

// The report's Needs you kinds as one short action line.
const ACTIONS = { Acceptance: 'Accept result', Decision: 'Answer groom question', 'PO approval': 'Approve READY' };

// DH-1388: each table scrolls sideways in its own box, as the Workflows table does (DH-1372), never the page.
const scroll = (html) => `<div class="ov-scroll">${html}</div>`;

const needsCard = (p, item) => `<li class="ov-card">${chip(p.name, 'ov-tag')}${taskLink(p.key, item.id)}<span class="ov-action">${esc(ACTIONS[item.outcome] ?? item.outcome)}</span></li>`;

// One project's runs in progress as rows (a paused one marked), or the reason a source could not say. DH-1469: the rows
// come from Archon's run list, so no console started (DH-1373) is no note; a console adds its live step detail.
async function running(p, ctx) {
  const journal = readJournal(p.dir);
  const { live, own, active, drawnById } = await readActive(p, ctx, journal);
  const notes = [...(own.error ? [`${p.name}: Archon's run list is unavailable (${own.error})`] : []),
    ...(live.legacy ? [`${p.name}: the console is a 0.14.0 console, which this page does not read`]
      : live.unavailable.filter((u) => !u.idle && u.reason !== NO_CODEBASE).map((u) => `${p.name}: ${u.source} is unavailable (${u.reason})`))];
  const paused = (r) => (r.verdict === 'paused' ? ` ${chip('Paused', 'chip v-paused')}` : '');
  const rows = activeRows(p, ctx, active, drawnById, journal).map((r) => `<tr><td>${r.task ? taskLink(p.key, r.task) : 'none recorded'}</td><td><a class="run-link" href="${runHref(p, r.run)}">${esc(r.workflow ?? 'unnamed workflow')}</a>${paused(r)}</td><td>${esc(r.step)}</td><td>${esc(r.elapsed ?? 'not recorded')}</td></tr>`);
  return { rows, notes, unknown: Boolean(own.error) };
}

// The report's accepted tasks, titled from the page's kept task list (the Backlog's start read); the list is read
// only when one landed.
async function landed(p, read) {
  if (!p.done?.length) return [];
  const list = await fromMemory(p, read, [listArgs(p)]);
  const titles = new Map((list(listArgs(p)).tasks ?? []).map((t) => [t.id, t.title]));
  return p.done.map((d) => `<tr><td>${taskLink(p.key, d.id)}</td><td class="ov-nowrap">${esc(titles.get(d.id) ?? '')}</td></tr>`);
}

// DH-1470: a read in progress keeps the place of what it will show, so the page does not jump when it lands.
const WAIT = '<span class="ov-figure-value ov-wait" aria-busy="true"></span>';
const TREND_WAIT = '<div class="ov-trend-wait ov-wait" aria-busy="true"></div>';

// DH-1523: a figure whose value cannot be read, as the 7-day report's missing rate and cost draw it.
const MISSING = '<span class="gap">missing</span>';

// DH-1470: one project's key figures, each linking the view behind it; on All projects the project's tag leads the row.
function figuresRow(p, runCount, metrics, now, signal, all) {
  const view = (name) => `/p/${encodeURIComponent(p.key)}/${name}`;
  const h = overviewHeadline(p, metrics, now, signal);
  const fig = (href, value, label) => `<a class="ov-figure" href="${href}">${value === null ? WAIT : `<span class="ov-figure-value">${value}</span>`}<span class="ov-figure-label">${label}</span></a>`;
  return `<div class="ov-figures">${all ? chip(p.name, 'ov-tag') : ''}${fig(view('tasks'), new Set((p.needsYou ?? []).map((i) => i.id)).size, 'waiting on you')}${fig(view('workflows'), runCount, 'running')}${fig('#landed', p.done?.length ?? 0, 'landed today')}${fig(view('metrics'), h.pending ? null : h.rate, 'first-pass, 7 days')}${fig(view('metrics'), h.pending ? null : h.cost, 'per task, 7 days')}</div>`;
}

// DH-1470: an empty panel is its heading and one line beside it.
const oneLine = (title, how, text) => `<div class="ov-line"><h2>${title}</h2>${how}<span class="ov-none">${text}</span></div>`;

// One project's trend block; a pending or failed read leaves a note and a gap, and never holds the page.
function trendBlock(p, metrics, ctx, signal) {
  const t = overviewTrend(p, metrics, ctx.now, signal);
  const head = `<h3>${esc(p.name)}</h3>`;
  if (t.line) return `<div class="ov-trend">${head}${t.line}${t.pending ? TREND_WAIT : ''}</div>`;
  const figures = t.figures.map((f) => `<div class="ov-trend-figure"><span class="ov-trend-label">${esc(f.label)}</span>${f.html}</div>`).join('');
  return `<div class="ov-trend">${head}<p class="ov-trend-cohort">${esc(t.title)}</p>${t.pending ? TREND_WAIT : figures ? `<div class="ov-trend-figures">${figures}</div>` : ''}${t.note}</div>`;
}

async function overviewView(projects, ctx, all, read, metrics, signal) {
  const readable = projects.filter((p) => !p.error);
  const unread = projects.filter((p) => p.error).map((p) => `${p.name} cannot be read (${p.error})`);
  const runs = await Promise.all(readable.map((p) => running(p, ctx)));
  const runRows = runs.flatMap((r) => r.rows);
  const done = (await Promise.all(readable.map((p) => landed(p, read)))).flat();
  const needs = readable.flatMap((p) => (p.needsYou ?? []).map((item) => needsCard(p, item)));
  // All projects links the manual through the first named project's address, as its idle line does.
  const how = (anchor) => howLink(projects[0].key, 'overview', anchor);
  // The figures read the 7-day report before the trend, which drops a failed read once it has named it.
  const figures = readable.map((p, i) => figuresRow(p, runs[i].unknown ? MISSING : runs[i].rows.length, metrics, ctx.now, signal, all)).join('');
  const notes = runs.flatMap((r) => r.notes);
  return `<h1>Overview</h1>${how('overview')}
<p class="lead">Decisions, active runs and landed work${all ? ' across projects' : ''}.</p>
${problems(unread)}${figures}<section class="ov-panel ov-needs">${needs.length ? `<h2>Needs you</h2>${how('needs-you')}<ul class="ov-cards">${needs.join('')}</ul>` : oneLine('Needs you', how('needs-you'), 'Nothing needs you.')}</section>
<section class="ov-panel ov-running">${runRows.length || notes.length ? `<h2>Running now</h2>${how('running-now')}${problems(notes)}${runRows.length ? scroll(table('ov-table', ['Task', 'Workflow', 'Step', 'Elapsed'], runRows.join(''))) : ''}`
    : oneLine('Running now', how('running-now'), 'Nothing running.')}</section>
<section class="ov-panel ov-landed" id="landed"><h2>Landed today ${badge(done.length)}</h2>${how('landed-today')}${done.length ? fold(done, (html) => scroll(table('ov-table', ['Task', 'Title'], html))) : '<p class="empty">Nothing landed today.</p>'}</section>
<section class="ov-panel ov-trends"><h2>Trend, last six weeks</h2>${how('trend-last-six-weeks')}${readable.map((p) => trendBlock(p, metrics, ctx, signal)).join('')}</section>`;
}

const OVERVIEW_STYLE = `
.ov-panel{margin:0 0 18px;padding:16px 18px;background:var(--panel);border:1px solid var(--line);border-radius:var(--radius);box-shadow:var(--shadow)}
.ov-panel h2{font-size:18px;margin:0 0 12px}
.ov-figures{display:flex;flex-wrap:wrap;align-items:center;gap:8px 10px;margin:0 0 14px}
.ov-figure{display:flex;flex-direction:column;min-width:96px;padding:8px 12px;border:1px solid var(--line);border-radius:10px;background:var(--panel);color:inherit;text-decoration:none}
.ov-figure:hover{border-color:var(--accent)}
.ov-figure-value{font-size:22px;font-weight:700;line-height:1.2;min-height:26px}
.ov-figure-label{font-size:12px;color:var(--muted)}
.ov-wait{background:var(--line);border-radius:6px;opacity:.6}
.ov-figure-value.ov-wait{display:block;width:3.5em;height:26px;margin:0 0 2px}
.ov-trend-wait{height:96px;margin:0 0 8px}
.ov-line{display:flex;flex-wrap:wrap;align-items:baseline;gap:4px 12px}
.ov-line h2{margin:0}
.ov-none{color:var(--muted)}
.ov-nowrap{white-space:nowrap}
.ov-cards{list-style:none;margin:0;padding:0;display:grid;grid-template-columns:repeat(auto-fill,minmax(240px,1fr));gap:12px}
.ov-card{display:flex;flex-direction:column;align-items:flex-start;gap:4px;padding:12px 14px;border:1px solid var(--line);border-radius:10px;background:var(--panel)}
.ov-tag{padding:1px 8px;border-radius:6px;background:var(--accent-soft);color:var(--accent);font-size:12px;font-weight:600}
.ov-card .task-link{font-size:15px;font-weight:700;text-decoration:none}
.ov-scroll{overflow-x:auto;max-width:100%}
table.ov-table{width:100%;border-collapse:collapse;font-size:14px}
table.ov-table th,table.ov-table td{padding:6px 8px;text-align:left;border-bottom:1px solid var(--line)}
table.ov-table th{font-size:13px;font-weight:600;color:var(--muted)}
table.ov-table .task-link{font-weight:650;text-decoration:none}
.ov-trend{margin:0 0 14px}
.ov-trend h3{margin:0 0 2px;font-size:15px}
.ov-trend-cohort{margin:0 0 8px;font-size:13px;color:var(--muted);overflow-wrap:anywhere}
.ov-trend-figures{display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:12px;margin:0 0 8px}
.ov-trend-figure{display:flex;flex-direction:column;gap:2px;min-width:0}
.ov-trend-label{font-size:12px;text-transform:uppercase;letter-spacing:.06em;color:var(--muted)}
.ov-trend .trend{margin:0;display:flex;flex-direction:column;gap:2px}
.ov-trend .trend-line{width:100%;height:auto;max-height:56px}
.ov-trend .trend-series{fill:none;stroke:var(--accent);stroke-width:2}
.ov-trend .trend-point{fill:var(--accent)}
.ov-trend .trend-release{stroke:var(--warn);stroke-dasharray:2 2}
.ov-trend .trend-finding{font-size:12px;color:var(--muted)}
.ov-trend .trend-note{margin:0 0 6px;font-size:13px;color:var(--muted)}
`;

export const OVERVIEW_VIEW = {
  id: 'overview', label: 'Overview', manual: 'overview', keepOnSwitch: true, style: OVERVIEW_STYLE,
  icon: '<svg class="icon overview" viewBox="0 0 16 16" width="15" height="15" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><rect x="1.75" y="1.75" width="5.25" height="5.25" rx="1.2"/><rect x="9" y="1.75" width="5.25" height="5.25" rx="1.2"/><rect x="1.75" y="9" width="5.25" height="5.25" rx="1.2"/><rect x="9" y="9" width="5.25" height="5.25" rx="1.2"/></svg>',
  help: '<strong>Overview</strong> opens on a row of figures per project (tasks waiting on you, runs in progress, tasks landed today, and the first-pass build rate and cost per task of the last 7 days), each linking its view. Below it are waiting decisions, the runs in progress (from Archon\'s run list, with or without a console), each one line when empty, and tasks landed today, one line each, the first 8 shown and the rest folded. <strong>Trend, last six weeks</strong> draws each project\'s weekly Median lead time and First-pass build rate for the cohort its Metrics dashboard opens on; a figure or trend still being read shows a grey placeholder of its size.',
  // `/overview` is All projects: the handler passes every named project; `/p/<key>/overview` is one project.
  route: ({ project, parts, ctx, projects, read, metrics, signal }) => {
    if (parts.length === 1 && parts[0] === 'overview') return overviewView(projects, ctx, true, read, metrics, signal);
    if (parts[2] !== 'overview' || parts.length !== 3) return null;
    return project.error ? errorView(project, project.error) : overviewView([project], ctx, false, read, metrics, signal);
  },
};
