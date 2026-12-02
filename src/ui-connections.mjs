// DH-1234: the read-only Connections view of hb ui. Every task of the selected project is an inline-SVG node in a column
// for its stage, and the links the ledger records between tasks are the edges: parent-child (`parent_task_id`),
// dependency (`dependencies`) and related (`references`). One `list --all` read at the page's pinned ledger revision
// gives the nodes and edges; the Workflows view's live run list gives each node's run state. Open work is the default,
// `?show=all` adds DONE and CLOSED, and `?focus=<id>` keeps one task with its direct neighbours. DH-1310: an inline script pans, zooms and highlights.
import { errorView } from './ui-backlog.mjs';
import { STAGES, escapeHtml as esc, problems } from './ui-components.mjs';
import { fromMemory } from './ui-reads.mjs';
import { idleLine, isIdle, taskRunStates } from './ui-workflows.mjs';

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
    + `<defs>${markers}</defs><g class="edges">${edges.map((e) => edge(e, at)).join('')}</g>${cols.join('')}</svg></div>`
    + '<p class="conn-more" hidden>The diagram continues to the right: drag to pan.</p>';
}

// DH-1310: the controls the script shows; hidden, so a page without scripting is today's page.
const BAR = '<div class="conn-bar" hidden><button type="button" class="conn-zoom" data-zoom="in">Zoom in</button>'
  + '<button type="button" class="conn-zoom" data-zoom="out">Zoom out</button><button type="button" class="conn-zoom" data-zoom="fit">Fit</button>'
  + '<p class="conn-selection" aria-live="polite" hidden><span class="conn-name"></span> <a class="conn-open"></a></p></div>';

// DH-1310: the page's one inline script. A drag (mouse, pen, one finger) pans and the wheel, a pinch and the buttons zoom
// by rewriting the SVG viewBox, whose aspect stays the first one. DH-1379: the first view and Fit size the SVG to the box's
// inner width, never below half size, and the box clips the rest with a note that the diagram continues; the height is
// scaled alike, never fitted, so a project of hundreds of tasks stays readable. A click on a task without a drag selects it and
// fades what is not tied to it. The pure parts are top-level functions; a box is [x, y, width, height] in diagram units.
const SCRIPT = `
function tied(edges, id) {
  const own = edges.filter((e) => e.from === id || e.to === id);
  return { ids: new Set([id, ...own.flatMap((e) => [e.from, e.to])]), edges: own };
}
function zoomAbout(box, factor, px, py, base) {
  const w = Math.min(base[2] * 4, Math.max(base[2] / 4, box[2] / factor)), k = w / box[2];
  return [px - (px - box[0]) * k, py - (py - box[1]) * k, w, box[3] * k];
}
function pan(box, dx, dy, scale) {
  return [box[0] - dx * scale, box[1] - dy * scale, box[2], box[3]];
}
(() => {
  const q = (sel) => document.querySelector(sel);
  const scroll = q('.conn-scroll'), svg = q('.conn-graph'), bar = q('.conn-bar'), more = q('.conn-more'), selection = q('.conn-selection'), label = q('.conn-name'), open = q('.conn-open');
  if (!scroll || !svg || !bar || !more) return;
  const first = svg.getAttribute('viewBox'), base = first.split(' ').map(Number);
  const nodes = Array.from(svg.querySelectorAll('.node'));
  const links = Array.from(svg.querySelectorAll('.edge'), (el) => ({ el, from: el.getAttribute('data-from'), to: el.getAttribute('data-to') }));
  const box = () => svg.getAttribute('viewBox').split(' ').map(Number);
  const set = (b) => svg.setAttribute('viewBox', b.join(' '));
  // The natural size is the first viewBox's, never the attributes this rewrites; 34 is the box's padding and border.
  const fitSize = () => {
    const inner = scroll.getBoundingClientRect().width - 34, k = Math.min(1, Math.max(0.5, inner / base[2])), w = Math.round(base[2] * k);
    svg.setAttribute('width', w);
    svg.setAttribute('height', Math.round(base[3] * k));
    more.hidden = w <= inner;
  };
  // Diagram units per pixel, and the diagram point under a client point, as the default xMidYMid meet maps them.
  const scale = (b) => { const r = svg.getBoundingClientRect(); return Math.max(b[2] / r.width, b[3] / r.height); };
  const zoom = (factor, x, y) => {
    const b = box(), r = svg.getBoundingClientRect(), s = scale(b);
    set(zoomAbout(b, factor, b[0] + b[2] / 2 + (x - r.left - r.width / 2) * s, b[1] + b[3] / 2 + (y - r.top - r.height / 2) * s, base));
  };
  const down = new Map();
  let start = null, moved = false, spread = 0, chosen = null;
  const pair = () => { const [a, b] = [...down.values()]; return [Math.hypot(a.x - b.x, a.y - b.y), (a.x + b.x) / 2, (a.y + b.y) / 2]; };
  const restart = () => {
    const [p] = down.values();
    start = p ? { x: p.x, y: p.y, box: box() } : null;
    if (down.size === 2) spread = pair()[0];
  };
  scroll.addEventListener('pointerdown', (e) => {
    if (e.button > 0 || down.size >= 2) return;
    if (!down.size) moved = false;
    down.set(e.pointerId, { x: e.clientX, y: e.clientY });
    restart();
  });
  scroll.addEventListener('pointermove', (e) => {
    const p = down.get(e.pointerId);
    if (!p) return;
    p.x = e.clientX; p.y = e.clientY;
    if (down.size === 2) {
      const [d, x, y] = pair();
      moved = true;
      if (spread) zoom(d / spread, x, y);
      spread = d;
      return;
    }
    const dx = p.x - start.x, dy = p.y - start.y;
    if (!moved && Math.hypot(dx, dy) <= 4) return;
    if (!moved) { moved = true; scroll.setPointerCapture(e.pointerId); }
    set(pan(start.box, dx, dy, scale(start.box)));
  });
  const up = (e) => { if (down.delete(e.pointerId)) restart(); };
  scroll.addEventListener('pointerup', up);
  scroll.addEventListener('pointercancel', up);
  scroll.addEventListener('dragstart', (e) => e.preventDefault());
  scroll.addEventListener('wheel', (e) => {
    if (!e.deltaY) return;
    e.preventDefault();
    zoom(e.deltaY < 0 ? 1.2 : 1 / 1.2, e.clientX, e.clientY);
  }, { passive: false });
  for (const b of bar.querySelectorAll('.conn-zoom')) {
    b.addEventListener('click', () => {
      const v = b.getAttribute('data-zoom'), r = scroll.getBoundingClientRect();
      if (v === 'fit') { svg.setAttribute('viewBox', first); fitSize(); }
      else zoom(v === 'in' ? 1.2 : 1 / 1.2, r.left + r.width / 2, r.top + r.height / 2);
    });
  }
  // Selecting the chosen task again, or nothing, clears the highlight.
  const pick = (node) => {
    chosen = node && node !== chosen ? node : null;
    const t = chosen && tied(links, chosen.getAttribute('data-id'));
    svg.classList.toggle('has-selection', !!t);
    for (const n of nodes) { n.classList.toggle('faded', !!t && !t.ids.has(n.getAttribute('data-id'))); n.classList.toggle('selected', n === chosen); }
    for (const l of links) l.el.classList.toggle('faded', !!t && !t.edges.includes(l));
    selection.hidden = !t;
    if (!t) return;
    label.textContent = chosen.getAttribute('aria-label');
    open.setAttribute('href', chosen.getAttribute('href'));
    open.textContent = 'Open ' + chosen.getAttribute('data-id');
  };
  scroll.addEventListener('click', (e) => {
    const dragged = moved;
    moved = false;
    if (dragged) return e.preventDefault();
    const node = e.target.closest('.node');
    if (node && (e.ctrlKey || e.shiftKey || e.metaKey || e.button > 0)) return;
    if (node) e.preventDefault();
    pick(node);
  });
  scroll.classList.add('pannable');
  fitSize();
  bar.hidden = false;
})();
`;

const legend = () => `<ul class="conn-legend" aria-label="Link kinds">${KINDS.map(([kind, label]) => `<li data-kind="${kind}"><svg width="34" height="10" aria-hidden="true"><line class="edge-${kind}" x1="1" y1="5" x2="33" y2="5"/></svg>${label}</li>`).join('')}</ul>`;

// project: { key, name, ledger }; read: the pinned task read; runs: { states, unavailable } from the Workflows run read;
// show and focus: the query's filters.
export function connectionsView(project, { read, runs, show = null, focus = null }) {
  const tasks = read(['list', '--all', '--ref', project.ledger, '--no-fetch']).tasks ?? [];
  // Open work by default; ?show=all adds DONE and CLOSED, and a focused view keeps every neighbour unless ?show=open asks otherwise.
  const open = show === 'open' || (show !== 'all' && focus === null);
  const graph = connections(tasks, { show: open ? 'open' : null, focus });
  // DH-1387: no console started is the usual state; an idle read has an empty map, so cards carry no run text.
  const idle = isIdle(runs);
  const run = runs.unavailable.length && !idle ? null : runs.states;
  const base = `/p/${encodeURIComponent(project.key)}/connections`;
  const filter = (href, label, on) => `<a class="conn-filter${on ? ' on' : ''}" href="${esc(href)}"${on ? ' aria-current="page"' : ''}>${label}</a>`;
  const filters = `<nav class="conn-filters" aria-label="Filters">${filter(base, 'Open work', open && focus === null)}${filter(`${base}?show=all`, 'All tasks', !open && focus === null)}${focus !== null && !graph.problem.length ? `<span class="conn-filter on">Around ${esc(focus)}</span>` : ''}</nav>`;
  const runProblem = run === null ? [`the run source is unavailable: ${runs.unavailable.map((u) => `${u.source} (${u.reason})`).join('; ')}`] : [];
  return `<h1>Connections</h1>
<p class="lead">How tasks link and where each stands.</p>
<details class="ledger-more"><summary>Ledger</summary>Read at ledger revision ${esc(String(project.ledger).slice(0, 12))}, pinned until the page restarts.</details>
${filters}
${problems(graph.problem, 'Focus')}${problems(runProblem, 'Run states not shown')}${problems(graph.missing, 'Not drawn')}${idle ? idleLine(project.key, 'run states are not shown') : ''}
${legend()}
${graph.nodes.length ? BAR + diagram(project.key, project.name, graph.nodes, graph.edges, run) + `<script>${SCRIPT}</script>` : '<p class="empty">No tasks to show.</p>'}`;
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
.conn-graph .column-head{fill:var(--muted);font-size:12px;font-weight:650;letter-spacing:.06em}
.node-box{fill:var(--panel);stroke:var(--line)}
.node-mark,.node-stage{fill:var(--dot)}
.conn-graph .node-id{font-weight:700}
.conn-graph .node-stage{font-size:12px;font-weight:650;letter-spacing:.04em}
.conn-graph .node-condition{fill:var(--warn)}
.conn-graph .node-run{fill:var(--accent);font-weight:600}
.node:hover .node-box,.node:focus-visible .node-box{stroke:var(--accent);stroke-width:2}
.conn-graph .node,.conn-graph .edge{transition:opacity .15s}
.conn-graph.has-selection .faded{opacity:.12}
.node.selected .node-box{stroke:var(--accent);stroke-width:3}
.conn-scroll.pannable{overflow:hidden;touch-action:none;cursor:grab;user-select:none;-webkit-user-select:none;max-height:70vh}
.conn-scroll.pannable:active{cursor:grabbing}
.conn-scroll.pannable .conn-graph{overflow:visible}
.conn-more{margin:8px 0 0;font-size:13px;color:var(--muted)}.conn-more[hidden]{display:none}
.conn-bar{display:flex;flex-wrap:wrap;align-items:center;gap:8px;margin:0 0 10px}
.conn-bar[hidden],.conn-selection[hidden]{display:none}
.conn-zoom{padding:3px 12px;border:1px solid var(--line);border-radius:999px;background:var(--panel);color:var(--text);font:inherit;font-size:13px;font-weight:550;cursor:pointer}
.conn-zoom:hover{border-color:var(--accent);color:var(--accent)}
.conn-zoom:focus-visible,.conn-open:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
.conn-selection{margin:0 0 0 8px;font-size:13px;color:var(--muted)}
.conn-open{font-weight:600;color:var(--accent)}
.edge path,.conn-legend line{fill:none;stroke-width:1.6}
.edge-parent path,line.edge-parent{stroke:var(--muted)}
.edge-dependency path,line.edge-dependency{stroke:var(--warn);stroke-dasharray:7 4}
.edge-related path,line.edge-related{stroke:var(--accent);stroke-dasharray:2 4}
.arrow-parent{fill:var(--muted)}.arrow-dependency{fill:var(--warn)}.arrow-related{fill:var(--accent)}
.conn-graph .edge-end{fill:var(--warn);font-size:12px}
`;

// DH-1234: Connections draws the recorded links between tasks; it reads the ledger and the Workflows run list only.
export const CONNECTIONS_VIEW = {
  id: 'connections', label: 'Connections', keepOnSwitch: true, style: CONNECTIONS_STYLE,
  icon: '<svg class="icon connections" viewBox="0 0 16 16" width="15" height="15" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><circle cx="3.5" cy="4" r="1.75"/><circle cx="12.5" cy="4" r="1.75"/><circle cx="8" cy="12.5" r="1.75"/><path d="M5.25 4h5.5M4.4 5.5l2.7 5.4M11.6 5.5l-2.7 5.4"/></svg>',
  help: '<strong>Connections</strong> draws each task in its stage column with its condition, run state and parent, dependency and related links. Drag or swipe to pan, wheel or pinch to zoom, Fit to reset; click a task to highlight its links.',
  route: async ({ project, parts, query, ctx, read }) => {
    if (parts[2] !== 'connections' || parts.length !== 3) return null;
    if (project.error) return errorView(project, project.error);
    // The page's kept `list --all` read (the Improvements start read makes it); the script check runs before a read starts.
    const pinned = await fromMemory(project, read, [['list', '--all', '--ref', project.ledger, '--no-fetch']]);
    let runs;
    try { runs = await taskRunStates(project, ctx); } catch (e) { runs = { states: new Map(), unavailable: [{ source: 'Workflow runs', reason: e.message }] }; }
    return connectionsView(project, { read: pinned, runs, show: query.get('show'), focus: query.get('focus') || null });
  },
};
