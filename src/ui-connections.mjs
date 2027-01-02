import { mediaIcons } from './ui-media-icons.mjs';
// DH-1234: the links diagram of hb ui, drawn by the Tasks page's Links layout (`?links=1`, DH-1442). Every task of the
// selected project is an inline-SVG node in a column for its stage, and the links the ledger records between tasks are
// the edges: parent-child (`parent_task_id`), dependency (`dependencies`) and related (`references`). One `list --all`
// read at the page's ledger revision gives the nodes and edges; the Workflows view's live run list gives each node's run
// state. DH-1310: an inline script pans, zooms and highlights.
import { STAGES, escapeHtml as esc, problems } from './ui-components.mjs';
import { stageName } from './ui-assets/fun/stage-names.mjs';
import { nextSteps } from './ui-next.mjs';

const ORDER = [...STAGES, 'CLOSED'];
const ENDED = new Set(['DONE', 'CLOSED']);
const W = 230, H = 108, GAP_X = 90, GAP_Y = 14, HEAD = 34, LINE = 34, EH = 48;
const MARK = { DONE: '✓', CLOSED: '✕' };
const RUN = { running: 'run in progress', waiting: 'waits on a decision' };
const KINDS = [['parent', 'Parent and child'], ['dependency', 'Depends on / blocks'], ['related', 'Related (references)']];
// DH-1380: the link ends on one side of a card step down from its top in drawing order, so their labels never share a
// height there. shortcut: a seventh end shares the first's height, so its label may crowd; spread wider if that matters.
const END = (i) => 22 + (i % 6) * 13;

// DH-2879: how wide a letter is, in 12-unit ems, by the shapes common sans-serif fonts share; a letter not named here
// is as wide as a capital, one of the East Asian scripts or an emoji a whole em. Only the browser knows its font, so the
// page's script squeezes a line that still runs too far.
const WIDTHS = [[/[ijl'’|.,:;!·]/, .26], [/[ frtI()[\]/\\-]/, .33], [/[ckJsvxyz]/, .5], [/[abdeghnopqu\d_?“”"*+=<>~^#$]/, .56], [/[mM%—…]/, .87], [/[W@]/, 1.02], [/[\u2e80-\uffff]|[^\u0000-\uffff]/u, 1]];
const EM = 12, TEXT_X = 14;
const ROOM = W - 8 - TEXT_X;
const wide = new Map();
const letter = (c) => wide.get(c) ?? wide.set(c, (WIDTHS.find(([re]) => re.test(c))?.[1] ?? .76) * EM).get(c);
// How much of `text` fits `room` units and `max` letters; at least its first letter.
function fits(text, room = ROOM, max = LINE) {
  let used = 0, at = 0;
  for (const c of text) {
    used += letter(c);
    if (at && (used > room || at + c.length > max)) break;
    at += c.length;
  }
  return at;
}
// The start of `text` that fits with an ellipsis, broken at a word when `word` says so, or all of a text that fits.
function cut(text, room = ROOM, word = false) {
  if (fits(text, room) >= text.length) return text;
  const at = fits(text, room - letter('…'), LINE - 1), space = word ? text.lastIndexOf(' ', at) : 0;
  return `${text.slice(0, space > 0 ? space : at).trimEnd()}…`;
}
// DH-1842: up to two lines that fit, broken at a word; a word longer than a line is cut there, and text left after the
// second line ends it with "…".
function wrap(text, room = ROOM) {
  const rest = text.trim().replace(/\s+/g, ' ');
  const n = fits(rest, room);
  if (n >= rest.length) return rest ? [rest] : [];
  const space = rest.lastIndexOf(' ', n), end = space > 0 ? space : n;
  return [rest.slice(0, end), cut(rest.slice(end).trimStart(), room, true)];
}
// The room of a line beside the recorded-media icons at the right end of its card (mediaIcons), and its attribute.
const roomBeside = (kinds) => (kinds?.size ? ROOM - kinds.size * 18 - 8 : ROOM);
const roomAttr = (kinds) => (kinds?.size ? ` data-room="${roomBeside(kinds)}"` : '');

// The nodes and edges `show` and `focus` keep, with the link targets that are not on the ledger named. `tasks` are list
// rows; an edge runs from the task that records the link: child to parent, dependent to dependency, referrer to target.
// DH-1394: with `finished`, `ended` holds the hidden tasks a selection could light and `endedEdges` the links they add.
export function connections(tasks, { show = null, focus = null, finished = false, selected = null } = {}) {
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
  // The tasks left out that a shown task links to either way, then onward over parent and dependency links among them.
  // DH-2879: the chosen task is one of them even when no shown task leads to it.
  const pool = new Set(finished && byId.has(selected) && !shown.has(selected) ? [selected] : []);
  for (const todo = finished ? [...shown, ...pool] : []; todo.length;) {
    const id = todo.pop();
    for (const e of edges) {
      const other = e.from === id ? e.to : e.to === id ? e.from : null;
      if (other === null || shown.has(other) || pool.has(other) || (e.kind === 'related' && !shown.has(id))) continue;
      pool.add(other);
      todo.push(other);
    }
  }
  const drawn = (id) => shown.has(id) || pool.has(id);
  return {
    nodes: tasks.filter((t) => shown.has(t.id)),
    edges: edges.filter((e) => shown.has(e.from) && shown.has(e.to)),
    missing: missing.filter((m) => shown.has(m.from)).map((m) => m.text),
    problem,
    ended: tasks.filter((t) => pool.has(t.id)),
    endedEdges: edges.filter((e) => (pool.has(e.from) || pool.has(e.to)) && drawn(e.from) && drawn(e.to)),
  };
}

function recorded(kinds) {
  return kinds?.size ? ', Recorded ' + [...kinds].join(', ') : '';
}

// One node: an anchor to the task's stable address whose accessible name is the id and full title. DH-1842: its column
// names its stage, so the card does not; the run state sits at the right end of the id line. DH-2879: `step` is what comes
// next and who does it, on up to two lines, its whole text the lines' hover text.
function node(link, t, run, x, y, kinds, step) {
  const name = `${t.id}: ${t.title ?? ''}${recorded(kinds)}`;
  const condition = t.condition && String(t.condition).toUpperCase() !== 'PAUSED' ? String(t.condition).toLowerCase() : '';
  const next = [condition, step].filter(Boolean).join(' · '), lines = wrap(next, roomBeside(kinds));
  const runText = run === null ? 'run state unavailable' : RUN[run.get(t.id)] ?? '';
  return `<a class="node" href="${esc(link(t.id))}" data-id="${esc(t.id)}" data-stage="${esc(t.stage)}" aria-label="${esc(name)}" transform="translate(${x} ${y})"><title>${esc(name)}</title>`
    + `<rect class="node-box" width="${W}" height="${H}" rx="10"/><rect class="node-mark" width="4" height="${H}" rx="2"/>`
    + `<text class="node-id" x="14" y="21">${esc(t.id)}</text>`
    + (runText ? `<text class="node-run" x="${W - 12}" y="21" text-anchor="end">${esc(runText)}</text>` : '')
    + wrap(t.title ?? '').map((line, i) => `<text class="node-title" x="14" y="${43 + i * 18}">${esc(line)}</text>`).join('')
    + (next ? `<g class="node-next"><title>${esc(next)}</title>${lines.map((line, i) => `<text class="node-condition"${roomAttr(kinds)} x="14" y="${lines.length === 1 ? 87 : 80 + i * 18}">${esc(line)}</text>`).join('')}</g>` : '')
    + mediaIcons(kinds, 75) + '</a>';
}

// DH-1394: a finished task's compact card, hidden until a selection lights it; no data-stage, so no stage hook keys on it.
// DH-1566: its status, Done or Closed, sits right of the id and in its accessible name; DH-1681: after a check mark or
// a cross, on a muted card (LINKS_STYLE).
function endedCard(link, t, x, y, kinds) {
  const status = stageName(t.stage);
  const name = `${t.id}, ${status}: ${t.title ?? ''}${recorded(kinds)}`;
  return `<a class="node ended" href="${esc(link(t.id))}" data-id="${esc(t.id)}" data-ended="${esc(t.stage)}" aria-label="${esc(name)}" transform="translate(${x} ${y})"><title>${esc(name)}</title>`
    + `<rect class="node-box" width="${W}" height="${EH}" rx="8"/><text class="node-id" x="14" y="20">${esc(t.id)}</text><text class="node-stage" x="${W - 12}" y="20" text-anchor="end">${MARK[t.stage]} ${esc(status)}</text>`
    + `<text class="node-title"${roomAttr(kinds)} x="14" y="38">${esc(cut(t.title ?? '', roomBeside(kinds)))}</text>${mediaIcons(kinds, 26)}</a>`;
}

// One edge between two placed nodes: a curve from side to side, its end labels for a dependency, and a title. `slot`
// gives the next free height on one side of a card; `cls` adds a class.
function edge(e, at, slot, cls = '') {
  const a = at.get(e.from), b = at.get(e.to);
  const same = a.x === b.x;
  const right = same || b.x > a.x;
  const x1 = right ? a.x + W : a.x, y1 = a.y + slot(e.from, right);
  const x2 = same || !right ? b.x + W : b.x, y2 = b.y + slot(e.to, same || !right);
  const bend = same ? 60 : (x2 - x1) / 2;
  const d = `M${x1} ${y1} C${x1 + (right ? Math.abs(bend) : -Math.abs(bend))} ${y1} ${x2 + (same ? 60 : -bend)} ${y2} ${x2} ${y2}`;
  const title = e.kind === 'parent' ? `${e.to} is the parent of ${e.from}` : e.kind === 'dependency' ? `${e.from} depends on ${e.to}; ${e.to} blocks ${e.from}` : `${e.from} references ${e.to}`;
  const label = (x, y, out, text) => `<text class="edge-end" x="${x + (out ? 4 : -4)}" y="${y}" text-anchor="${out ? 'start' : 'end'}">${text}</text>`;
  // DH-2879: between two neighbouring columns the two words meet; at about one height the first then goes under the line.
  const meet = !same && Math.abs(x2 - x1) <= GAP_X && Math.abs(y2 - y1) < 18;
  const ends = e.kind === 'dependency' ? label(x1, meet ? Math.max(y1, y2) + 14 : y1 - 5, right, 'depends on') + label(x2, y2 - 5, same || !right, 'blocks') : '';
  return `<g class="edge edge-${e.kind}${cls}" data-from="${esc(e.from)}" data-to="${esc(e.to)}"><title>${esc(title)}</title><path d="${d}" marker-end="url(#arrow-${e.kind})"/>${ends}</g>`;
}

// A column's heading. SVG text has no hidden part, so the stage's own name stands in its title and its label; the script
// below writes `n` anew and keeps the rest.
const columnHead = (attrs, stage, x, n) => {
  const name = esc(stageName(stage));
  return `<text class="column-head${attrs} x="${x}" y="18" role="img" data-name="${name}" aria-label="${name} (${esc(stage)}) · ${n}"><title>${esc(stage)}</title><tspan class="head-words">${name} · ${n}</tspan></text>`;
};

// The diagram: one column per stage that holds a shown node, nodes in list order, edges under the nodes. `link(id)` is
// a card's address; the script selects the drawn task `selected` on load.
function diagram(link, name, nodes, edges, run, ended = [], endedEdges = [], selected = null, key = name, media, stepOf = () => null) {
  // DH-1681: DONE and CLOSED are the last two columns, as the finished cards' columns are without ?done=all.
  const stages = [...ORDER.filter((s) => !ENDED.has(s)), ...new Set(nodes.map((t) => t.stage).filter((s) => !ORDER.includes(s))), ...ENDED];
  const columns = stages.map((stage) => [stage, nodes.filter((t) => t.stage === stage)]).filter(([, list]) => list.length);
  const at = new Map();
  const cols = columns.map(([stage, list], c) => {
    const x = c * (W + GAP_X);
    const placed = list.map((t, r) => { const y = HEAD + r * (H + GAP_Y); at.set(t.id, { x, y, h: H }); return node(link, t, run, x, y, media?.get(t.id)?.kinds, stepOf(t)?.short); }).join('');
    return `<g class="stage-column" data-stage="${esc(stage)}">${columnHead('"', stage, x, list.length)}${placed}</g>`;
  });
  // DH-2879: with no open task the picture is one card in size, so a chosen finished task still has one to stand in.
  const width = Math.max(1, columns.length) * (W + GAP_X) - GAP_X + 70;
  const height = HEAD + Math.max(1, ...columns.map(([, list]) => list.length)) * (H + GAP_Y);
  // DH-1394: the finished cards, right of the last column and outside the width and height, are placed breadth-first
  // from the open cards, wanting the mean height of their open neighbours, else of the card that reached them, and take
  // the free height nearest that. DH-1442: in the column where the move plus one card step per column further right is
  // least, so a crowded height spreads into a next column instead of stacking far below. DH-1681: the columns of each
  // status, DONE then CLOSED, stand under one heading like a stage column's, which the script shows with its lit count
  // while a selection lights a card in it; their x is known once every card has its column.
  const ex = columns.length * (W + GAP_X), byId = new Map(ended.map((t) => [t.id, t])), queue = nodes.map((t) => t.id);
  const ends = [...ENDED].filter((s) => ended.some((t) => t.stage === s));
  const stacks = new Map(ends.map((s) => [s, []]));
  const reached = new Map(), placedIds = [], step = EH + GAP_Y, empty = new Map();
  // DH-1466: each card's linked tasks in link order, read once, and each finished column's tops keyed by slot (top / step),
  // so the placement probes slots instead of scanning every link and placed card. The tops are whole: a fractional mean
  // made stepping past a card measure just under one step, and the search below never ended.
  const links = new Map(), add = (id, other) => (links.get(id) ?? links.set(id, []).get(id)).push(other);
  for (const e of endedEdges) { add(e.from, e.to); if (e.to !== e.from) add(e.to, e.from); }
  // The tops less than a step from `at`: whole tops a step apart hold one slot each, so three slots cover them.
  const hit = (col, at) => [-1, 0, 1].map((d) => col.get(Math.floor(at / step) + d)).filter((top) => top !== undefined && Math.abs(top - at) < step);
  // The free top nearest `y` in a column, never above the column heads; up stops once it can no longer be nearer.
  // shortcut: a card wanting the middle of a long run of cards walks the run slot by slot; skip whole runs if a project
  // reaches tens of thousands of finished cards (6,000 render in about 3 s).
  const nearest = (col, y) => {
    let down = y, up = y;
    for (let h; (h = hit(col, down)).length;) down = Math.max(...h) + step;
    for (let h; up >= HEAD && y - up < down - y && (h = hit(col, up)).length;) up = Math.min(...h) - step;
    return up >= HEAD && y - up < down - y ? up : down;
  };
  // DH-2879: the chosen task that no open card leads to comes after all the others, at the top.
  const addChosen = () => { if (byId.has(selected) && !reached.has(selected)) { reached.set(selected, null); queue.push(selected); } };
  if (!queue.length) addChosen();
  for (const id of queue) { // the loop also visits the ids pushed while it runs
    if (byId.has(id)) {
      const near = (links.get(id) ?? []).filter((o) => !byId.has(o));
      const want = Math.round(Math.max(HEAD, near.length ? near.reduce((sum, o) => sum + at.get(o).y, 0) / near.length : at.get(reached.get(id))?.y ?? HEAD));
      const subs = stacks.get(byId.get(id).stage);
      let best = null;
      for (let c = 0; c <= subs.length && (!best || c * step < best.cost); c += 1) {
        const y = nearest(subs[c] ?? empty, want), cost = Math.abs(y - want) + c * step;
        if (!best || cost < best.cost) best = { c, y, cost };
      }
      (subs[best.c] ??= new Map()).set(Math.floor(best.y / step), best.y);
      at.set(id, { c: best.c, y: best.y, h: EH });
      placedIds.push(id);
    }
    for (const other of links.get(id) ?? []) if (byId.has(other) && !reached.has(other)) { reached.set(other, id); queue.push(other); }
    if (id === queue.at(-1)) addChosen();
  }
  let next = ex;
  const xs = new Map(ends.map((s) => { const x = next; next += stacks.get(s).length * (W + GAP_X); return [s, x]; }));
  const cards = placedIds.map((id) => { const t = byId.get(id), p = at.get(id); p.x = xs.get(t.stage) + p.c * (W + GAP_X); return endedCard(link, t, p.x, p.y, media?.get(id)?.kinds); });
  const heads = ends.filter((s) => stacks.get(s).length).map((s) => columnHead(` ended" data-ended="${esc(s)}"`, s, xs.get(s), ended.filter((t) => t.stage === s).length));
  const used = new Map();
  // A link end steps down the card's side, never below its last 8 units.
  const slot = (id, right) => { const k = `${id} ${right}`, i = used.get(k) ?? 0; used.set(k, i + 1); return Math.min(END(i), at.get(id).h - 8); };
  const markers = KINDS.map(([kind]) => `<marker id="arrow-${kind}" class="arrow-${kind}" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0 0L10 5L0 10z"/></marker>`).join('');
  return `<div class="conn-scroll"><svg class="conn-graph" role="group" aria-label="Connections of ${esc(name)}" data-project="${esc(key)}"${selected !== null && at.has(selected) ? ` data-selected="${esc(selected)}"` : ''} width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" xmlns="http://www.w3.org/2000/svg">`
    + `<defs>${markers}</defs><g class="edges">${edges.map((e) => edge(e, at, slot)).join('')}${endedEdges.map((e) => edge(e, at, slot, ' ended')).join('')}</g>${cols.join('')}${heads.join('')}${cards.join('')}</svg></div>`
    + '<p class="conn-more" hidden>The diagram continues past the box: drag to pan.</p>';
}

// DH-1310: the controls the script shows; hidden, so a page without scripting is today's page. DH-1481: one toolbar holds
// the legend and these. DH-2369: a visually hidden polite live region tells a screen reader which task is chosen.
const BAR = '<div class="conn-bar" hidden><button type="button" class="conn-zoom" data-zoom="in">Zoom in</button>'
  + '<button type="button" class="conn-zoom" data-zoom="out">Zoom out</button><button type="button" class="conn-zoom" data-zoom="fit">Fit</button>'
  + '<button type="button" class="conn-zoom" data-zoom="read">Read</button></div>'
  + '<p class="conn-chosen sr-only" aria-live="polite"></p>';

// DH-1310: the page's one inline script. A drag (mouse, pen, one finger) pans and the wheel, a pinch and the buttons zoom
// by rewriting the SVG viewBox, whose aspect stays the first one. DH-1379: the first view sizes the SVG to the box's
// inner width, never below 11/12 of natural size so 12-unit card text stays 11 px or more (DH-1481), and the box clips
// the rest with a note that the diagram continues; Fit with nothing selected widens the viewBox past that floor until the
// whole width shows (DH-1751). DH-2352: on a desktop window, wider than the page's 760-pixel phone breakpoint, the first
// view with no kept view and nothing chosen is that whole-width view, not kept for the tab, so every open stage column
// shows; a phone keeps the floor. The height is scaled alike, never fitted, so a project of hundreds of
// tasks stays readable. A click on a task without a drag selects it and fades what is not on its path (DH-1380) and leaves
// the view; Fit frames the lit tasks while a task is selected (DH-1680), all of them, below the floor when it must (DH-2368), beside a detail pane floating over the box (DH-2375). The view is kept per project in the tab's
// sessionStorage and restored on return to a drawing of the same size; a chosen task outside it, or on a first visit, gets
// its path framed (DH-2879). The box fills the window
// under its top. The pure parts are top-level functions; a box is [x, y, width, height] in diagram units.
// DH-2879: Enter on a card follows its link, as a pointer lights the path first. DH-2898: so does a
// plain click or touch on the chosen card.
const SCRIPT = `
function lit(edges, id) {
  const ids = new Set([id]), on = new Set();
  // Parent and dependency links followed from the task that records them (up) or back (down), to their end.
  for (const [near, far] of [['from', 'to'], ['to', 'from']]) {
    const todo = [id], seen = new Set(todo);
    while (todo.length) {
      const at = todo.pop();
      for (const e of edges) {
        if (e.related || e[near] !== at) continue;
        on.add(e); ids.add(e[far]);
        if (!seen.has(e[far])) { seen.add(e[far]); todo.push(e[far]); }
      }
    }
  }
  for (const e of edges) if (e.from === id || e.to === id) { on.add(e); ids.add(e.from); ids.add(e.to); }
  return { ids, edges: on };
}
// The viewBox that centres box \`lit\` in the client rect \`view\` at the largest scale up to full size (one pixel per unit, whatever size the first view has),
// never below 11/12 so 12-unit card text stays 11 px (DH-1481); a \`lit\` too big for that centres box \`focus\` instead.
// r is the SVG's client rect and base the first viewBox, whose aspect stays; \`most\` is the most units per pixel, so
// Infinity always shows the whole of \`lit\`.
function fitTo(lit, view, r, base, focus = lit, most = 12 / 11) {
  const s0 = Math.max(base[2] / r.width, base[3] / r.height), need = Math.max(1, lit[2] / view.width, lit[3] / view.height);
  const s = Math.min(most, need), c = need > s ? focus : lit, w = base[2] * s / s0, h = base[3] * s / s0;
  return [c[0] + c[2] / 2 - (view.left + view.width / 2 - r.left - r.width / 2) * s - w / 2,
    c[1] + c[3] / 2 - (view.top + view.height / 2 - r.top - r.height / 2) * s - h / 2, w, h];
}
// \`most\` is the widest viewBox zoom out reaches: four times the first, or the whole-width Fit view when wider (DH-1751).
function zoomAbout(box, factor, px, py, base, most = base[2] * 4) {
  const w = Math.min(most, Math.max(base[2] / 4, box[2] / factor)), k = w / box[2];
  return [px - (px - box[0]) * k, py - (py - box[1]) * k, w, box[3] * k];
}
function pan(box, dx, dy, scale) {
  return [box[0] - dx * scale, box[1] - dy * scale, box[2], box[3]];
}
(() => {
  const q = (sel) => document.querySelector(sel);
  const scroll = q('.conn-scroll'), svg = q('.conn-graph'), bar = q('.conn-bar'), more = q('.conn-more'), said = q('.conn-chosen');
  if (!scroll || !svg || !bar || !more) return;
  const first = svg.getAttribute('viewBox'), base = first.split(' ').map(Number);
  const nodes = Array.from(svg.querySelectorAll('.node'));
  const heads = Array.from(svg.querySelectorAll('.column-head')).filter((h) => h.getAttribute('data-ended'));
  const links = Array.from(svg.querySelectorAll('.edge'), (el) => ({ el, from: el.getAttribute('data-from'), to: el.getAttribute('data-to'), related: el.classList.contains('edge-related') }));
  const box = () => svg.getAttribute('viewBox').split(' ').map(Number);
  // DH-1680: each view is kept for the tab; storage can be missing or refuse a write, which only loses the keeping.
  const key = 'hb-links-view ' + svg.getAttribute('data-project');
  const keep = (v) => { try { sessionStorage.setItem(key, v); } catch {} };
  const kept = (() => { try { return sessionStorage.getItem(key); } catch { return null; } })();
  // The kept part names the size of its drawing, as it means nothing on another; only a move keeps one.
  const show = (b) => svg.setAttribute('viewBox', b.join(' '));
  const set = (b) => { show(b); keep([...b, base[2], base[3]].join(' ')); };
  // The natural size is the first viewBox's, never the attributes this rewrites; 34 is the box's padding and border.
  const fitSize = () => {
    const inner = scroll.getBoundingClientRect().width - 34, k = Math.min(1, Math.max(11 / 12, inner / base[2])), w = Math.ceil(base[2] * k);
    svg.setAttribute('width', w);
    svg.setAttribute('height', Math.ceil(base[3] * k));
    more.hidden = w <= inner;
  };
  // DH-1751: the viewBox that draws the whole diagram width inside the box's inner width from its left edge, below the
  // floor, at the SVG's own aspect so the width fills the box exactly; null when the SVG already fits the box.
  const whole = () => {
    const inner = scroll.getBoundingClientRect().width - 34, w = Number(svg.getAttribute('width')), u = base[2] / inner;
    return w > inner ? [0, 0, w * u, Number(svg.getAttribute('height')) * u] : null;
  };
  // DH-1481: the box reaches the window's bottom less a 16-pixel margin, at least 320 pixels high.
  const compact = !q('.conn-legend') && !svg.getAttribute('data-selected');
  const fill = () => { scroll.style.height = (compact ? 320 : Math.max(320, innerHeight - scroll.getBoundingClientRect().top - scrollY - 16)) + 'px'; };
  // Diagram units per pixel, and the diagram point under a client point, as the default xMidYMid meet maps them.
  const scale = (b) => { const r = svg.getBoundingClientRect(); return Math.max(b[2] / r.width, b[3] / r.height); };
  const zoom = (factor, x, y) => {
    const b = box(), r = svg.getBoundingClientRect(), s = scale(b), all = whole();
    set(zoomAbout(b, factor, b[0] + b[2] / 2 + (x - r.left - r.width / 2) * s, b[1] + b[3] / 2 + (y - r.top - r.height / 2) * s, base, Math.max(base[2] * 4, all ? all[2] : 0, widest)));
  };
  const down = new Map();
  // widest: the viewBox width of the last Fit on a chosen task, which zoom out reaches too.
  let start = null, moved = false, spread = 0, chosen = null, widest = 0;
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
      if (v === 'read') read();
      else if (v === 'fit') {
        set(base); fitSize();
        const all = whole();
        if (chosen) { frame(true); keep([...box(), base[2], base[3]].join(' ')); widest = box()[2]; }
        else if (all) { set(all); more.hidden = true; }
      }
      else zoom(v === 'in' ? 1.2 : 1 / 1.2, r.left + r.width / 2, r.top + r.height / 2);
    });
  }
  // The box's client rect, narrowed to the part left of a detail pane floating over its right side; a pane
  // above or below the box, as on a phone, leaves it whole.
  const seen = () => {
    const v = scroll.getBoundingClientRect(), p = document.querySelector('.task-pane')?.getBoundingClientRect();
    const over = p && p.left > v.left && p.left < v.left + v.width && p.top < v.top + v.height && p.top + p.height > v.top;
    return over ? { left: v.left, top: v.top, width: p.left - v.left, height: v.height } : v;
  };
  const place = (n) => n.getAttribute('transform').match(/-?[0-9.]+/g).map(Number);
  const card = (n) => [...place(n), ${W}, n.getAttribute('data-ended') ? ${EH} : ${H}];
  const read = () => {
    const v = seen(), r = svg.getBoundingClientRect();
    let target = chosen && card(chosen);
    if (!target) {
      const b = box(), s = scale(b);
      const { left, top, width, height } = v;
      const cx = b[0] + b[2] / 2 + (left + width / 2 - r.left - r.width / 2) * s;
      const cy = b[1] + b[3] / 2 + (top + height / 2 - r.top - r.height / 2) * s;
      let nearest = Infinity;
      for (const n of nodes) {
        if (n.getAttribute('data-ended')) continue;
        const c = card(n), dx = c[0] + c[2] / 2 - cx, dy = c[1] + c[3] / 2 - cy;
        if (2 * Math.abs(dx) >= width * s + c[2] || 2 * Math.abs(dy) >= height * s + c[3]) continue;
        const distance = Math.hypot(dx, dy);
        if (distance < nearest) { nearest = distance; target = c; }
      }
    }
    if (target) set(fitTo(target, v, r, base, target, 12 / 13));
  };
  // Whether the picture shows a card beside the detail pane: all of it, or its middle when it is larger than the box.
  const inPicture = (n) => {
    const b = box(), r = svg.getBoundingClientRect(), s = scale(b), v = seen(), c = card(n);
    const [w, h] = [c[2] / s, c[3] / s], x = r.left + r.width / 2 + (c[0] + c[2] / 2 - b[0] - b[2] / 2) / s, y = r.top + r.height / 2 + (c[1] + c[3] / 2 - b[1] - b[3] / 2) / s;
    const dx = w < v.width ? w / 2 : 0, dy = h < v.height ? h / 2 : 0;
    return x - dx >= v.left && x + dx <= v.left + v.width && y - dy >= v.top && y + dy <= v.top + v.height;
  };
  // A line the browser's font draws wider than its card is squeezed into it; a finished card has no width
  // until it shows, so each choice looks again.
  const squeeze = () => {
    for (const n of nodes) for (const cls of ['.node-title', '.node-condition']) for (const line of n.querySelectorAll(cls)) {
      const room = Number(line.getAttribute('data-room')) || ${ROOM};
      if (!line.getAttribute('textLength') && line.getComputedTextLength?.() > room) { line.setAttribute('textLength', room); line.setAttribute('lengthAdjust', 'spacingAndGlyphs'); }
    }
  };
  // The view framing the chosen task's lit path, with a margin; a path too big for the box at the floor centres the
  // chosen task and the note says the diagram continues, unless \`all\` (Fit) frames the whole path below the floor,
  // beside the detail pane.
  const frame = (all = false) => {
    const t = lit(links, chosen.getAttribute('data-id'));
    const at = nodes.filter((n) => t.ids.has(n.getAttribute('data-id'))).map(place), [cx, cy] = place(chosen);
    const x = Math.min(...at.map((p) => p[0])) - 40, y = Math.min(...at.map((p) => p[1])) - 40;
    const view = seen(), b = [x, y, Math.max(...at.map((p) => p[0])) + ${W} + 40 - x, Math.max(...at.map((p) => p[1])) + ${H} + 40 - y];
    if (all) more.hidden = true;
    else if (b[2] / view.width > 12 / 11 || b[3] / view.height > 12 / 11) more.hidden = false;
    show(fitTo(b, view, svg.getBoundingClientRect(), base, [cx, cy, ${W}, ${H}], all ? Infinity : 12 / 11));
  };
  // Selecting nothing clears the highlight and leaves the view.
  const pick = (node) => {
    chosen = node;
    const t = chosen && lit(links, chosen.getAttribute('data-id'));
    svg.classList.toggle('has-selection', !!t);
    for (const n of nodes) { n.classList.toggle('faded', !!t && !t.ids.has(n.getAttribute('data-id'))); n.classList.toggle('selected', n === chosen); }
    for (const l of links) l.el.classList.toggle('faded', !!t && !t.edges.has(l));
    // DH-1681: a finished column's heading counts its lit cards and hides when none is lit.
    for (const h of heads) {
      const s = h.getAttribute('data-ended'), n = nodes.filter((x) => x.getAttribute('data-ended') === s && !x.classList.contains('faded')).length;
      h.querySelector('.head-words').textContent = h.getAttribute('data-name') + ' · ' + n;
      h.setAttribute('aria-label', h.getAttribute('data-name') + ' (' + s + ') · ' + n);
      h.classList.toggle('faded', !n);
    }
    if (said) said.textContent = t ? chosen.getAttribute('aria-label') : '';
    squeeze();
  };
  scroll.addEventListener('click', (e) => {
    const dragged = moved;
    moved = false;
    const node = e.target.closest('.node');
    if (dragged && !(node && e.detail === 0)) return e.preventDefault();
    if (node && (e.ctrlKey || e.shiftKey || e.metaKey || e.button > 0)) return;
    // Enter clicks with detail 0; the keyboard has no other way to open a card, so it follows the card's address.
    if (node && e.detail === 0) return;
    // A second click or touch anywhere on the chosen card follows the card's own address.
    if (node && node === chosen) return;
    if (node) e.preventDefault();
    pick(node);
  });
  scroll.classList.add('pannable');
  fill();
  addEventListener('resize', fill);
  fitSize();
  // DH-1442: the page's selected task starts selected, its path lit; DH-1680: the kept view, else a chosen task's path.
  const preset = svg.getAttribute('data-selected');
  if (preset) pick(nodes.find((n) => n.getAttribute('data-id') === preset) ?? null);
  const back = (kept ?? '').split(' ').map(Number);
  const mine = back.length === 6 && back.every(Number.isFinite) && back[2] > 0 && back[3] > 0 && back[4] === base[2] && back[5] === base[3];
  if (mine) show(back.slice(0, 4));
  if (chosen && !(mine && inPicture(chosen))) frame();
  else if (!mine && innerWidth > 760) { const all = whole(); if (all) { svg.setAttribute('viewBox', all.join(' ')); more.hidden = true; } }
  squeeze();
  bar.hidden = false;
})();
`;

const legend = () => `<ul class="conn-legend" aria-label="Link kinds">${KINDS.map(([kind, label]) => `<li data-kind="${kind}"><svg width="34" height="10" aria-hidden="true"><line class="edge-${kind}" x1="1" y1="5" x2="33" y2="5"/></svg>${label}</li>`).join('')}</ul>`;

// DH-1442: the Links layout of the Tasks page (src/ui-tasks.mjs): the diagram of `tasks`, the `list --all` rows, with its
// notice, toolbar (legend and controls) and script. Open work and, hidden, the finished tasks a selection
// lights by default; `allDone` draws every task. `selected` starts selected with its path lit; `href(over)` is the Tasks address with some values
// replaced, which each card links; now: ms. runs: { states, unavailable } from the Workflows run read.
export function linksDiagram(project, { tasks, runs, media, allDone = false, selected = null, href, now = Date.now() }) {
  const graph = connections(tasks, { show: allDone ? null : 'open', finished: !allDone, selected });
  const left = allDone ? 0 : tasks.filter((t) => ENDED.has(t.stage)).length;
  // DH-2371: the run states come from hb's own run list, which needs no console; only an unreadable list leaves them out.
  const run = runs.unavailable.length ? null : runs.states;
  // DH-1481: the hidden finished tasks are named on one muted line.
  const notes = left ? [`${left} finished task${left === 1 ? ' is' : 's are'} hidden: select a task to show those on its path, or <a href="${esc(href({ allDone: true }))}">show all tasks</a>.`] : [];
  const runProblem = run === null ? [`the run source is unavailable: ${runs.unavailable.map((u) => `${u.source} (${u.reason})`).join('; ')}`] : [];
  const single = graph.nodes.length === 1 && !graph.ended.length && !graph.edges.length;
  const link = (id) => href({ task: id });
  return `${problems(runProblem, 'Run states not shown')}${problems(graph.missing, 'Not drawn')}${notes.length ? `<p class="muted conn-note">${notes.join(' ')}</p>` : ''}
${graph.nodes.length || graph.ended.length ? `<div class="conn-toolbar" id="links-diagram">${single ? '' : legend()}${BAR}</div>\n${diagram(link, project.name, graph.nodes, graph.edges, run, graph.ended, graph.endedEdges, selected, project.key, media, nextSteps(project, tasks, now))}<script>${SCRIPT}</script>` : '<p class="empty">No tasks to show.</p>'}`;
}

export const LINKS_STYLE = `
.links-view{min-width:0;max-width:100%;overflow-x:clip}
.conn-note{margin:0 0 8px}
.conn-toolbar{display:flex;flex-wrap:wrap;align-items:center;gap:8px 18px;margin:0 0 10px}
.conn-legend{list-style:none;display:flex;flex-wrap:wrap;gap:6px 18px;margin:0;padding:0;font-size:var(--text-sm);color:var(--muted)}
.conn-legend li{display:flex;align-items:center;gap:8px}
.conn-scroll{overflow:auto;padding:16px;background:var(--glass);border:1px solid var(--glass-line);border-radius:var(--radius);box-shadow:var(--shadow),var(--glass-hi)}
.conn-graph{display:block}
.conn-graph text{fill:var(--text);font-size:var(--text-xs)}
.conn-graph .column-head{fill:var(--muted);font-size:var(--text-xs);font-weight:var(--weight-strong);letter-spacing:.06em}
.node-box{fill:var(--panel);stroke:var(--line)}
.node-mark{fill:var(--dot)}
.conn-graph .node-id{font-weight:700}
.conn-graph .node-stage{font-size:var(--text-xs);font-weight:var(--weight-strong);letter-spacing:.04em}
.conn-graph .node-condition{fill:var(--muted)}
.conn-graph .node-run{fill:var(--accent);font-weight:600}
.node:hover .node-box,.node:focus-visible .node-box{stroke:var(--accent);stroke-width:2}
.conn-graph .node,.conn-graph .edge{transition:opacity .15s}
.conn-graph.has-selection .faded{opacity:.12}
.conn-graph .ended{display:none}
.conn-graph.has-selection .ended:not(.faded){display:inline}
.node.selected .node-box{stroke:var(--accent);stroke-width:3}
.conn-graph .node.selected .node-id{fill:var(--accent);text-decoration:underline}
.node.ended .node-box{fill:var(--panel-2)}
.conn-graph .node.ended .node-title,.conn-graph .node.ended .node-stage{fill:var(--muted)}
.conn-graph .node.ended[data-ended=DONE] .node-stage{fill:var(--done)}
.conn-scroll.pannable{overflow:hidden;touch-action:none;cursor:grab;user-select:none;-webkit-user-select:none}
.conn-scroll.pannable:active{cursor:grabbing}
.conn-scroll.pannable .conn-graph{overflow:visible}
.conn-more{margin:8px 0 0;font-size:var(--text-sm);color:var(--muted)}.conn-more[hidden]{display:none}
.conn-bar{display:flex;flex-wrap:wrap;align-items:center;gap:8px}
.conn-bar[hidden]{display:none}
.conn-zoom{padding:3px 12px;border:1px solid var(--glass-line);border-radius:var(--radius-pill);background:var(--glass-2);color:var(--text);font:inherit;font-size:var(--text-sm);font-weight:var(--weight-strong);cursor:pointer}
.conn-zoom:hover{border-color:var(--accent);color:var(--accent)}
.conn-zoom:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
.edge path,.conn-legend line{fill:none;stroke-width:1.6}
.edge-parent path,line.edge-parent{stroke:var(--muted)}
.edge-dependency path,line.edge-dependency{stroke:var(--text);stroke-dasharray:7 4}
.edge-related path,line.edge-related{stroke:var(--accent);stroke-dasharray:2 4}
.arrow-parent{fill:var(--muted)}.arrow-dependency{fill:var(--text)}.arrow-related{fill:var(--accent)}
.conn-graph .edge-end{fill:var(--text);font-size:var(--text-xs);paint-order:stroke;stroke:var(--panel);stroke-width:4;stroke-linejoin:round;display:none}
.conn-graph.has-selection .edge:not(.faded) .edge-end{display:inline}
`;
