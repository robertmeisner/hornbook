// DH-1234: the read-only Connections view of hb ui. Every task of the selected project is an inline-SVG node in a column
// for its stage, and the links the ledger records between tasks are the edges: parent-child (`parent_task_id`),
// dependency (`dependencies`) and related (`references`). One `list --all` read at the page's pinned ledger revision
// gives the nodes and edges; the Workflows view's live run list gives each node's run state. Open work shows by default
// (DONE and CLOSED hidden), `?show=all` adds them, and `?focus=<id>` keeps one task with all its direct neighbours.
import { errorView } from './ui-backlog.mjs';
import { STAGES, escapeHtml as esc, problems } from './ui-components.mjs';
import { taskJson, verifyScript } from './ui-project.mjs';
import { taskRunStates } from './ui-workflows.mjs';

const ORDER = [...STAGES, 'CLOSED'];
const ENDED = new Set(['DONE', 'CLOSED']);
const W = 230, H = 96, GAP_X = 90, GAP_Y = 14, HEAD = 34, LINE = 34;
const RUN = { running: 'run in progress', waiting: 'waits on a decision' };
const KINDS = [['parent', 'Parent and child'], ['dependency', 'Depends on / blocks'], ['related', 'Related (references)']];
// Each kind leaves and meets a node at its own height, so two links between the same tasks stay apart.
const LANE = { parent: H / 2 - 16, dependency: H / 2, related: H / 2 + 16 };

const cut = (text, max = LINE) => (text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text);

// The nodes and edges `show` and `focus` keep, with the link targets that are not on the ledger named. `tasks` are list
// rows; an edge runs from the task that records the link: child to parent, dependent to dependency, referrer to target.
export function connections(tasks, { show = null, focus = null } = {}) {
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const edges = [];
  const missing = [];
  for (const t of tasks) {
    const links = [['parent', t.parent_task_id ? [t.parent_task_id] : [], 'names parent'],
      ['dependency', t.dependencies ?? [], 'depends on'], ['related', t.references ?? [], 'references']];
    for (const [kind, targets, says] of links) {
      for (const to of targets) {
        if (byId.has(to)) edges.push({ kind, from: t.id, to });
        else missing.push({ from: t.id, text: `${t.id} ${says} ${to}, which is not on the ledger` });
      }
    }
  }
  let shown = new Set(tasks.filter((t) => show !== 'open' || !ENDED.has(t.stage)).map((t) => t.id));
  const problem = [];
  if (focus !== null && !byId.has(focus)) problem.push(`${focus} is not on the ledger, so every task is shown`);
  else if (focus !== null) {
    const near = new Set([focus]);
    for (const e of edges) if (e.from === focus || e.to === focus) near.add(e.from === focus ? e.to : e.from);
    shown = new Set([...near].filter((id) => shown.has(id) || id === focus));
  }
  return {
    nodes: tasks.filter((t) => shown.has(t.id)),
    edges: edges.filter((e) => shown.has(e.from) && shown.has(e.to)),
    missing: missing.filter((m) => shown.has(m.from)).map((m) => m.text),
    problem,
  };
}

// One node: an anchor to the task's stable address whose accessible name is the id and full title.
function node(key, t, run, x, y) {
  const name = `${t.id}: ${t.title ?? ''}`;
  const condition = [t.condition ? String(t.condition).toLowerCase() : '', t.claimant ? `claimed by ${t.claimant}` : ''].filter(Boolean).join(' · ');
  const runText = run === null ? 'run state unavailable' : RUN[run.get(t.id)] ?? '';
  return `<a class="node" href="/p/${encodeURIComponent(key)}/task/${encodeURIComponent(t.id)}" data-id="${esc(t.id)}" data-stage="${esc(t.stage)}" aria-label="${esc(name)}" transform="translate(${x} ${y})"><title>${esc(name)}</title>`
    + `<rect class="node-box" width="${W}" height="${H}" rx="10"/><rect class="node-mark" width="4" height="${H}" rx="2"/>`
    + `<text class="node-id" x="14" y="21">${esc(t.id)}</text><text class="node-stage" x="${W - 12}" y="21" text-anchor="end">${esc(t.stage)}</text>`
    + `<text class="node-title" x="14" y="43">${esc(cut(t.title ?? ''))}</text>`
    + (condition ? `<text class="node-condition" x="14" y="64">${esc(cut(condition))}</text>` : '')
    + (runText ? `<text class="node-run" x="14" y="84">${esc(runText)}</text>` : '')
    + '</a>';
}

// One edge between two placed nodes: a curve from side to side, its end labels for a dependency, and a title.
function edge(e, at) {
  const a = at.get(e.from), b = at.get(e.to);
  const same = a.x === b.x;
  const right = same || b.x > a.x;
  const [x1, y1] = [right ? a.x + W : a.x, a.y + LANE[e.kind]];
  const [x2, y2] = [same || !right ? b.x + W : b.x, b.y + LANE[e.kind]];
  const bend = same ? 60 : (x2 - x1) / 2;
  const d = `M${x1} ${y1} C${x1 + (right ? Math.abs(bend) : -Math.abs(bend))} ${y1} ${x2 + (same ? 60 : -bend)} ${y2} ${x2} ${y2}`;
  const title = e.kind === 'parent' ? `${e.to} is the parent of ${e.from}` : e.kind === 'dependency' ? `${e.from} depends on ${e.to}; ${e.to} blocks ${e.from}` : `${e.from} references ${e.to}`;
  const label = (x, y, out, text) => `<text class="edge-end" x="${x + (out ? 4 : -4)}" y="${y - 5}" text-anchor="${out ? 'start' : 'end'}">${text}</text>`;
  const ends = e.kind === 'dependency' ? label(x1, y1, right, 'depends on') + label(x2, y2, same || !right, 'blocks') : '';
  return `<g class="edge edge-${e.kind}" data-from="${esc(e.from)}" data-to="${esc(e.to)}"><title>${esc(title)}</title><path d="${d}" marker-end="url(#arrow-${e.kind})"/>${ends}</g>`;
}

// The diagram: one column per stage that holds a shown node, nodes in list order, edges under the nodes.
function diagram(key, name, nodes, edges, run) {
  const stages = [...ORDER, ...new Set(nodes.map((t) => t.stage).filter((s) => !ORDER.includes(s)))];
  const columns = stages.map((stage) => [stage, nodes.filter((t) => t.stage === stage)]).filter(([, list]) => list.length);
  const at = new Map();
  const cols = columns.map(([stage, list], c) => {
    const x = c * (W + GAP_X);
    const placed = list.map((t, r) => { const y = HEAD + r * (H + GAP_Y); at.set(t.id, { x, y }); return node(key, t, run, x, y); }).join('');
    return `<g class="stage-column" data-stage="${esc(stage)}"><text class="column-head" x="${x}" y="18">${esc(stage)} · ${list.length}</text>${placed}</g>`;
  });
  const width = columns.length * (W + GAP_X) - GAP_X + 70;
  const height = HEAD + Math.max(...columns.map(([, list]) => list.length)) * (H + GAP_Y);
  const markers = KINDS.map(([kind]) => `<marker id="arrow-${kind}" class="arrow-${kind}" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0 0L10 5L0 10z"/></marker>`).join('');
  return `<div class="conn-scroll"><svg class="conn-graph" role="group" aria-label="Connections of ${esc(name)}" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" xmlns="http://www.w3.org/2000/svg">`
    + `<defs>${markers}</defs><g class="edges">${edges.map((e) => edge(e, at)).join('')}</g>${cols.join('')}</svg></div>`;
}

const legend = () => `<ul class="conn-legend" aria-label="Link kinds">${KINDS.map(([kind, label]) => `<li data-kind="${kind}"><svg width="34" height="10" aria-hidden="true"><line class="edge-${kind}" x1="1" y1="5" x2="33" y2="5"/></svg>${label}</li>`).join('')}</ul>`;

// project: { key, name, ledger }; read: the pinned task read; runs: { states, unavailable } from the Workflows run read;
// show and focus: the query's filters.
export function connectionsView(project, { read, runs, show = null, focus = null }) {
  const tasks = read(['list', '--all', '--ref', project.ledger, '--no-fetch']).tasks ?? [];
  // A focused view keeps every neighbour unless ?show=open asks otherwise.
  const open = show === 'open' || (show !== 'all' && focus === null);
  const graph = connections(tasks, { show: open ? 'open' : null, focus });
  const run = runs.unavailable.length ? null : runs.states;
  const base = `/p/${encodeURIComponent(project.key)}/connections`;
  const filter = (href, label, on) => `<a class="conn-filter${on ? ' on' : ''}" href="${esc(href)}"${on ? ' aria-current="page"' : ''}>${label}</a>`;
  const filters = `<nav class="conn-filters" aria-label="Filters">${filter(base, 'Open work', open && focus === null)}${filter(`${base}?show=all`, 'All tasks', !open && focus === null)}${focus !== null && !graph.problem.length ? `<span class="conn-filter on">Around ${esc(focus)}</span>` : ''}</nav>`;
  const runProblem = run === null ? [`the run source is unavailable: ${runs.unavailable.map((u) => `${u.source} (${u.reason})`).join('; ')}`] : [];
  return `<h1>Connections</h1>
<p class="lead">How tasks link and where each stands.</p>
<details class="ledger-more"><summary>Ledger</summary>Read at ledger revision ${esc(String(project.ledger).slice(0, 12))}, pinned until the page restarts.</details>
${filters}
${problems(graph.problem, 'Focus')}${problems(runProblem, 'Run states not shown')}${problems(graph.missing, 'Not drawn')}
${legend()}
${graph.nodes.length ? diagram(project.key, project.name, graph.nodes, graph.edges, run) : '<p class="empty">No tasks to show.</p>'}`;
}

const CONNECTIONS_STYLE = `
.ledger-more{margin:-6px 0 14px;color:var(--muted);font-size:12px}.ledger-more summary{cursor:pointer}
.conn-filters{display:flex;flex-wrap:wrap;gap:8px;margin:0 0 14px}
.conn-filter{padding:3px 12px;border:1px solid var(--line);border-radius:999px;background:var(--panel);font-size:13px;font-weight:550;color:var(--muted);text-decoration:none}
.conn-filter.on{background:var(--accent-soft);border-color:transparent;color:var(--accent)}
.conn-legend{list-style:none;display:flex;flex-wrap:wrap;gap:18px;margin:0 0 14px;padding:0;font-size:13px;color:var(--muted)}
.conn-legend li{display:flex;align-items:center;gap:8px}
.conn-scroll{overflow:auto;padding:16px;background:var(--panel);border:1px solid var(--line);border-radius:var(--radius);box-shadow:var(--shadow)}
.conn-graph{display:block}
.conn-graph text{fill:var(--text);font-size:12px}
.conn-graph .column-head{fill:var(--muted);font-size:11px;font-weight:650;letter-spacing:.06em}
.node-box{fill:var(--panel);stroke:var(--line)}
.node-mark,.node-stage{fill:var(--dot)}
.conn-graph .node-id{font-weight:700}
.conn-graph .node-stage{font-size:10.5px;font-weight:650;letter-spacing:.04em}
.conn-graph .node-condition{fill:var(--warn)}
.conn-graph .node-run{fill:var(--accent);font-weight:600}
.node:hover .node-box,.node:focus-visible .node-box{stroke:var(--accent);stroke-width:2}
.edge path,.conn-legend line{fill:none;stroke-width:1.6}
.edge-parent path,line.edge-parent{stroke:var(--muted)}
.edge-dependency path,line.edge-dependency{stroke:var(--warn);stroke-dasharray:7 4}
.edge-related path,line.edge-related{stroke:var(--accent);stroke-dasharray:2 4}
.arrow-parent{fill:var(--muted)}.arrow-dependency{fill:var(--warn)}.arrow-related{fill:var(--accent)}
.conn-graph .edge-end{fill:var(--warn);font-size:10px}
`;

// DH-1234: Connections draws the recorded links between tasks; it reads the ledger and the Workflows run list only.
export const CONNECTIONS_VIEW = {
  id: 'connections', label: 'Connections', keepOnSwitch: true, style: CONNECTIONS_STYLE,
  icon: '<svg class="icon connections" viewBox="0 0 16 16" width="15" height="15" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><circle cx="3.5" cy="4" r="1.75"/><circle cx="12.5" cy="4" r="1.75"/><circle cx="8" cy="12.5" r="1.75"/><path d="M5.25 4h5.5M4.4 5.5l2.7 5.4M11.6 5.5l-2.7 5.4"/></svg>',
  help: '<strong>Connections</strong> draws each task in its stage column with its condition and run state, and the recorded parent, dependency and related links.',
  route: async ({ project, parts, query, ctx }) => {
    if (parts[2] !== 'connections' || parts.length !== 3) return null;
    if (project.error) return errorView(project, project.error);
    verifyScript(project);
    let runs;
    try { runs = await taskRunStates(project, ctx); } catch (e) { runs = { states: new Map(), unavailable: [{ source: 'Workflow runs', reason: e.message }] }; }
    return connectionsView(project, { read: (args) => taskJson(project, args), runs, show: query.get('show'), focus: query.get('focus') || null });
  },
};
