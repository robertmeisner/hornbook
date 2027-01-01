// DH-1424: a run's step graph in hb ui as lanes, one per `# hb:lane` role, with one bar per step, one fork or join line per
// dependency edge, a shaded band per round that ran, one bracket per cycle and a CSS-only Flow and Time switch (DH-1793: a
// run's Flow as one chart, its bookkeeping steps small marks in place; DH-1584: its Time as one chart of its own when the
// steps recorded their timings). DH-1688: a plan (a
// definition page) is one column of step cards instead (renderPlan). It reads the step model buildGraph returns
// (src/ui-workflows.mjs) and imports nothing from that file, which imports its helpers from here.
import { bar as fillBar, escapeHtml as esc, label, newTab, sign, signIcon, signOf } from './ui-components.mjs';
import { duration, money, percent, tokens as tokenCount } from './ui-numbers.mjs';

// DH-1836: the shared number forms (src/ui-numbers.mjs), re-exported so this file's importers keep their imports.
export { duration, money };

export const SCRIPT = new Set(['exec', 'script', 'bash']);
export const SHIELD = '<svg class="shield" viewBox="0 0 16 16" width="13" height="13" aria-label="gate" role="img" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"><path d="M8 1.75 2.75 3.6v3.9c0 3.1 2.2 5.4 5.25 6.75 3.05-1.35 5.25-3.65 5.25-6.75V3.6z"/></svg>';
// DH-1794: each state in plain words, on a Flow bar, a phone item, the step card and an icon's hover text.
const WORD = { completed: 'done', running: 'running now', waiting: 'waiting', failed: 'failed', stopped: 'stopped', skipped: 'skipped', pending: 'not yet' };
export const stateWord = (state) => WORD[state] ?? String(state);
// DH-1765: a step's icon and its bar's class come from the shared sign (src/ui-components.mjs); waiting is paused's.
export const stateIcon = (state) => signIcon(state, stateWord(state));

// DH-1767: each kind of step has one face on a plan and on a run: its kind class, and the AI model and effort from buildGraph.
const isAgent = (n) => n.kind === 'agent' || n.kind === 'loop';
const isPerson = (n) => ['wait', 'approval'].includes(n.kind);
const kindOf = (n) => (SCRIPT.has(n.kind) ? 'kind-script' : isAgent(n) ? 'kind-ai' : isPerson(n) ? 'kind-person' : 'kind-other');
const modelOf = (n) => { const { model, effort } = n; return isAgent(n) ? n.label ?? [model, effort && `effort ${effort}`].filter(Boolean).join(', ') : ''; };

// DH-3182: what runs a script step: an agent when the workflow marks it `# hb:agent`, else a fixed check.
const scriptWho = (n) => (n.startsAgent ? 'an AI agent, started by a script' : 'automatic check');

// What kind of step a node is, in plain words, then why it was skipped, failed, stopped or waits (DH-1316).
const KIND = (n) => (n.kind === 'agent' ? `AI step${n.model ? `, ${n.model}` : ''}` : SCRIPT.has(n.kind) ? scriptWho(n)
  : n.kind === 'loop' ? `repeats${n.max ? `, up to ${n.max} passes` : ''}` : ['wait', 'approval'].includes(n.kind) ? "waits for a person's answer" : null);
export const stepAbout = (n) => [KIND(n), n.gate ? 'gate: the run stops if it fails' : null, ['skipped', 'failed', 'stopped', 'waiting'].includes(n.state) ? n.reason : null].filter(Boolean).join(' · ');

// A step's hover text: its duration, cost, kind sentence and any other reason.
const hoverOf = (n) => {
  const quiet = n.hot || n.state === 'skipped' ? null : n.reason;
  return [`duration ${duration(n.durationMs ?? NaN) ?? 'not recorded'}`, `cost ${money(n.cost) ?? 'not recorded'}`, stepAbout(n), quiet].filter(Boolean).join(' · ');
};

const CHECK = /^(.*)-check-r\d+$/;
// DH-1882: a bar's text is --text-xs, 12 px, so the widths per character stay as they were.
export const CHAR_WIDTH = 7.2; // px, one character of a bar's --text-xs monospace name
const TEXT_WIDTH = 6.7; // px, one character of the --text-xs text beside it (pass, duration)
const up2 = (x) => Math.ceil(x * 100 + 1e-6) / 100; // up to the next hundredth, so a rounded width never falls short
const passOf = (n) => (n.pass ? `pass ${n.pass}${n.max ? ` of ${n.max}` : ''}` : n.kind === 'loop' ? 'loop' : '');
const MARK = 20; // px, a bookkeeping step's mark, which shows no name (DH-1793)
// DH-1839: a step drawn small: a bookkeeping step, or a skipped step of any kind. Flow marks it, Time leaves it out.
const small = (n) => n.bookkeeping || n.state === 'skipped';
const GAP = 24; // px, between two Flow columns, where the lines turn
// DH-2897: a finished step's box shows its name, time and result; its model and effort stand under Steps.
const FINISHED = new Set(['completed', 'failed', 'stopped', 'skipped']);
const boxModel = (n) => (FINISHED.has(n.state) ? '' : modelOf(n));
// The px a bar needs to show its name in full: padding, border (an AI or person step's left edge 3 px wider), icon,
// name, then a 4 px gap and each other part (with `words`, a Flow bar's model and state word, DH-1767, DH-1794).
const minOf = (n, squeezed, words) => (small(n) ? MARK : Math.ceil((words && boxModel(n) ? 40 : 32) + (isAgent(n) || isPerson(n) ? 3 : 0) + n.id.length * CHAR_WIDTH + (n.gate ? 17 : 0) + (n.id === squeezed ? 12 : 0)
  + [words && n.state !== 'running' ? boxModel(n) : '', passOf(n), words ? stateWord(n.state) : '', duration(n.durationMs ?? NaN) ?? ''].filter(Boolean).reduce((w, t) => w + 4 + t.length * TEXT_WIDTH, 0)));
const round2 = (x) => Math.round(x * 100) / 100;
const pct = (x) => `${round2(x)}%`;

// Longest-path dependency levels; a cycle stops after one pass per node.
function levels(nodes) {
  const ids = new Set(nodes.map((n) => n.id));
  const level = new Map(nodes.map((n) => [n.id, 0]));
  for (let i = 0; i < nodes.length; i++) {
    let changed = false;
    for (const n of nodes) for (const d of n.deps) if (ids.has(d) && level.get(d) + 1 > level.get(n.id)) { level.set(n.id, level.get(d) + 1); changed = true; }
    if (!changed) break;
  }
  return level;
}

// The model has no start times, so each step starts at the latest end of its dependencies; `span` gives its length.
function schedule(nodes, level, length) {
  const start = new Map(), end = new Map();
  for (const n of [...nodes].sort((a, b) => level.get(a.id) - level.get(b.id))) {
    const at = Math.max(0, ...n.deps.map((d) => end.get(d) ?? 0));
    start.set(n.id, at);
    end.set(n.id, at + length(n));
  }
  return { start, end, wall: Math.max(0, ...end.values()) };
}

// Where each step sits in both modes, and the one step over half the wall time drawn shorter (`squeezed`); `fixed` sets
// the box (px) of a run's Time chart, whose bars show no state word, instead of the Flow columns' sum. DH-1793: a Flow
// column is as wide as its widest step needs, plus GAP, so a column of bookkeeping marks only is narrow. DH-1795: a Time
// bar is laid out in px, as wide as its time on one scale across the box or its name needs, starting one connector gap after the bars it
// waits for; the track grows past the box instead of clamping a bar.
function place(nodes, level = levels(nodes), fixed = null) {
  const real = (n) => (n.state === 'pending' ? 0 : n.durationMs ?? 0); // a step that has not started has no time
  const first = schedule(nodes, level, real);
  const long = nodes.filter((n) => real(n) > first.wall / 2);
  let plan = first, squeezed = null, cap = Infinity;
  if (long.length === 1) {
    const other = Math.max(0, ...nodes.filter((n) => n !== long[0]).map(real));
    const rest = Math.max(first.wall - real(long[0]), other);
    // At least the rest's length and twice the longest other step, never past its own time.
    const cut = Math.min(real(long[0]), Math.max(rest, 2 * other));
    if (rest > 0) { squeezed = long[0].id; plan = schedule(nodes, level, (n) => (n.id === squeezed ? cut : real(n))); }
    else cap = fixed / 2; // the only timed step leaves half the box to the steps waiting after it
  }
  const cols = Math.max(0, ...level.values()) + 1;
  const min = new Map(nodes.map((n) => [n.id, minOf(n, squeezed, fixed === null)]));
  // Each Flow column's bar width (px) and where it starts.
  const bar = Array(cols).fill(0);
  for (const n of nodes) bar[level.get(n.id)] = Math.max(bar[level.get(n.id)], min.get(n.id));
  const at = bar.map((_, l) => bar.slice(0, l).reduce((x, w) => x + w + GAP, 0));
  // Each Time bar's start and width (px).
  const tx = new Map(), tw = new Map(), scale = fixed / (plan.wall || 1);
  if (fixed !== null) {
    for (const n of [...nodes].sort((a, b) => level.get(a.id) - level.get(b.id))) {
      tx.set(n.id, Math.max(0, ...n.deps.map((d) => tx.has(d) ? tx.get(d) + tw.get(d) + GAP : 0)));
      tw.set(n.id, Math.max(min.get(n.id), Math.min(cap, scale * (plan.end.get(n.id) - plan.start.get(n.id)))));
    }
  }
  const track = fixed === null ? at[cols - 1] + bar[cols - 1] + GAP : Math.max(fixed, ...nodes.map((n) => tx.get(n.id) + tw.get(n.id) + GAP));
  const pos = new Map(nodes.map((n) => {
    const l = level.get(n.id);
    const time = fixed === null ? {} : { tx: (100 * tx.get(n.id)) / track, tw: up2((100 * tw.get(n.id)) / track) };
    return [n.id, { fx: (100 * at[l]) / track, fw: up2((100 * bar[l]) / track), ...time, level: l, min: min.get(n.id) }];
  }));
  return { pos, cols, squeezed, wall: first.wall, track };
}

const TIME = 960; // px, a run's Time box: with its 120 px lane label within the 1,098 px chart box at a 1440 px window

// Leave room for turns even between independent Time bars sharing a row.
const overlap = (a, b, x, w, gap) => a[x] < b[x] + b[w] + gap && b[x] < a[x] + a[w] + gap;
// Per mode: its position and width keys, its row key and its connector class.
const MODE = { f: { x: 'fx', w: 'fw', edge: 'e-flow' }, t: { x: 'tx', w: 'tw', edge: 'e-time' } };
const posStyle = (p, modes) => modes.map((m) => `--${MODE[m].x}:${pct(p[MODE[m].x])};--${MODE[m].w}:${pct(p[MODE[m].w])}`).join(';');
const span = (list) => {
  const box = (x, w) => { const from = Math.min(...list.map((p) => p[x])); return [from, Math.max(...list.map((p) => p[x] + p[w])) - from]; };
  const [fx, fw] = box('fx', 'fw'), [tx, tw] = box('tx', 'tw');
  return { fx, fw, tx, tw };
};

// DH-2878: a round ran once a step of it other than its bookkeeping (`<cycle>-check-r<N>`, `<cycle>-head-r<N>`) did.
const COUNTS = /^.*-(?:check|head)-r\d+$/;
const worked = (n) => n.round !== null && !COUNTS.test(n.id) && !['skipped', 'pending'].includes(n.state);
// The last round that ran, 0 before the first.
export const lastRound = (nodes) => Math.max(0, ...nodes.filter(worked).map((n) => n.round));

// Rounds by number: whether each ran or was not needed (every step skipped but for a completed `<cycle>-check-r<N>`).
function roundsOf(nodes) {
  const rounds = new Map();
  for (const n of nodes) if (n.round !== null) rounds.set(n.round, [...(rounds.get(n.round) ?? []), n]);
  return [...rounds.entries()].sort((a, b) => a[0] - b[0]).map(([round, steps]) => {
    const skipped = steps.some((n) => n.state === 'skipped') && steps.every((n) => n.state === 'skipped' || (n.state === 'completed' && CHECK.test(n.id)));
    return { round, steps, skipped, ran: !skipped && steps.some(worked) };
  });
}

const reached = n => ['completed', 'running', 'waiting', 'failed', 'stopped'].includes(n.state);

// DH-2136: while a run is in progress (`live`), a round after the first in which no step has started is folded out of the
// Flow chart, as a skipped one is, and listed in a disclosure; it is drawn once a step of it starts.
const futureOf = (all, live) => {
  const rounds = roundsOf(all);
  return new Map(live ? rounds.filter((r) => r.round > rounds[0].round && r.steps.every((n) => n.state === 'pending')).flatMap((r) => r.steps.map((n) => [n.id, n])) : []);
};

// A round that was not needed draws no step; with `fold` (a run's Time chart, DH-1584) neither does a small step, and
// `future` steps (DH-2136) are not drawn. An edge through them runs from their nearest drawn ancestors.
function drawnOf(all, { fold = false, future = new Map() } = {}) {
  const rounds = roundsOf(all);
  const hidden = new Map([...rounds.filter((r) => r.skipped).flatMap((r) => r.steps.map((n) => [n.id, n])), ...future]);
  if (fold) for (const n of all) if (small(n) && !hidden.has(n.id)) hidden.set(n.id, n);
  const drawnDeps = (deps, seen = new Set(), taken = false) => [...new Set(deps.flatMap((d) => {
    if (!hidden.has(d)) return [d];
    if (seen.has(d) || (taken && !reached(hidden.get(d)))) return [];
    seen.add(d);
    return drawnDeps(hidden.get(d).deps, seen, taken);
  }))];
  return { rounds, nodes: all.filter((n) => !hidden.has(n.id)).map((n) => ({ ...n, deps: drawnDeps(n.deps), taken: new Set(drawnDeps(n.deps, new Set(), true)) })) };
}
const wordOf = (n) => `<span class="st-word">${esc(stateWord(n.state))}</span>`;
const laneOf = (n) => n.lane || 'Steps';
// DH-1839: the lanes in the run's step order, each with its index, which gives its one hue on the page.
const laneOrder = (all) => new Map([...new Set(all.map(laneOf))].map((name, i) => [name, i]));
const hue = (i) => `--lane:var(--chroma-${(i % 4) + 1})`;
const modelSpan = (n) => (modelOf(n) ? `<span class="model">${esc(modelOf(n))}</span>` : '');
const transcriptOf = (consoleUrl, runId, id) => (consoleUrl && runId ? new URL(`console/r/${encodeURIComponent(runId)}?node=${encodeURIComponent(id)}`, consoleUrl) : null);
// A link to a step: its card when `stepHref` is given (the run page), else its transcript in a new tab, else none.
const linkTo = (n, attrs, body, { consoleUrl, runId, stepHref, current }) => {
  const mark = n.id === current ? ' aria-current="step"' : '';
  if (stepHref) return `<a ${attrs} href="${esc(stepHref(n.id))}"${mark}>${body}</a>`;
  const href = transcriptOf(consoleUrl, runId, n.id);
  return href ? `<a ${attrs} href="${esc(href)}" ${newTab(`${n.id}, ${n.state}: transcript`)}${mark}>${body}</a>` : `<div ${attrs}${mark}>${body}</div>`;
};

// Coordinates match the SVG: percentages across, row units down. Cross each intervening
// row in a free column, changing columns only in the gutters between bars.
function connectors(list, pos, row, track, m, data) {
  const { x, w, edge } = MODE[m];
  const px = 100 / track;
  const boxes = new Map(list.map(n => {
    const p = pos.get(n.id), r = row.get(n.id);
    return [n.id, { left: round2(p[x]), right: round2(p[x]) + p[w], y: r.lane + r[m] + 0.5,
      reached: reached(n), incoming: [], outgoing: [] }];
  }));
  const vertical = new Map(), horizontal = new Map();
  function column(y, candidates, through = false) {
    const bars = [...boxes.values()].filter(b => b.y === y);
    const used = vertical.get(y) ?? [];
    const clear = v => bars.every(b => v < b.left - 2 * px || v > b.right + 2 * px);
    const free = v => v > 0 && v < 100 && clear(v) && used.every(u => Math.abs(u - v) >= 3 * px);
    let v = candidates.find(free);
    if (through) {
      for (let d = 4 * px; v === undefined && d < 100; d += 4 * px) {
        v = [candidates[0] + d, candidates[0] - d].find(free);
      }
    }
    if (v === undefined) {
      const nearby = [...(vertical.get(y - 1) ?? []), ...(vertical.get(y + 1) ?? [])];
      v = candidates.find(c => clear(c) && nearby.every(u => Math.abs(u - c) >= 3 * px))
        ?? candidates.find(clear) ?? 100 - 8 * px;
    }
    vertical.set(y, [...used, v]);
    return v;
  }
  let rowHeight = 40;
  function gutter(y, a, b) {
    const lo = Math.min(a, b), hi = Math.max(a, b);
    const used = horizontal.get(y) ?? [];
    const busy = new Set(used.filter(s => s.hi >= lo && s.lo <= hi).map(s => s.slot));
    let slot = 0;
    while (busy.has(slot)) slot++;
    horizontal.set(y, [...used, { lo, hi, slot }]);
    // Alternate above and below the divider. Leave 12px for each half-bar and 3px clearance.
    const offset = Math.ceil(slot / 2) * (slot % 2 ? -3 : 3);
    rowHeight = Math.max(rowHeight, 30 + 2 * Math.abs(offset));
    return () => `V${y + offset / rowHeight}H${round2(b)}`;
  }
  const ports = (end, sign) => [12, 8, 4, 16].map(d => end + sign * d * px);
  function route({ a, b, start, end }) {
    if (a.y === b.y && Math.abs(b.left - a.right - GAP * px) < px) {
      return () => `M${round2(a.right)} ${a.y}H${round2((a.right + b.left) / 2)}V${b.y}H${b.left}`;
    }
    const dir = Math.sign(b.y - a.y) || 1;
    const startPath = `M${round2(a.right)} ${a.y}H${round2(start)}`;
    const turns = [];
    let last = start;
    for (let y = a.y + dir; (b.y - y) * dir > 0; y += dir) {
      const next = column(y, [last], true);
      if (next !== last) turns.push(gutter(y - dir / 2, last, next));
      last = next;
    }
    if (Math.abs(end - last) > px) turns.push(gutter(b.y - dir / 2, last, end));
    return () => startPath + turns.map(turn => turn()).join('') + `V${b.y}H${b.left}`;
  }
  // Reserve the short, straight connections before routing longer forks around them.
  const links = list.flatMap(n => n.deps.filter(d => boxes.has(d)).map(d => ({
    n, d, a: boxes.get(d), b: boxes.get(n.id),
  })));
  const length = link => link.b.left - link.a.right;
  const ordered = [...links].sort((a, b) => length(a) - length(b));
  // Turns at the ends need the space beside their bars. Through traffic can turn elsewhere.
  for (const link of ordered) {
    link.start = column(link.a.y, ports(link.a.right, 1));
    link.end = column(link.b.y, ports(link.b.left, -1));
  }
  for (const link of ordered) link.path = route(link);
  const edges = links.map(({ n, d, a, b, path }) => {
    const palette = [3, 1, 2, 4];
    const available = palette.filter(i => !b.incoming.includes(i));
    const choices = available.length ? available : palette;
    const color = choices.find(i => !a.outgoing.includes(i)) ?? choices[a.outgoing.length % choices.length];
    a.outgoing.push(color);
    b.incoming.push(color);
    const quiet = a.reached && b.reached && n.taken.has(d) ? '' : ' stroke-dasharray="4 4" opacity="0.62"';
    // DH-2386: a wide transparent copy of the line takes the pointer, so a 1.75 px line is easy to point at or tap.
    const line = path();
    return `<g class="edge" ${data}from="${esc(d)}" ${data}to="${esc(n.id)}"><path class="${edge}" d="${line}" stroke="color-mix(in srgb,var(--chroma-${color}) 78%,var(--text))"${quiet}/><path class="hit" d="${line}"/></g>`;
  }).join('');
  return { edges, rowHeight };
}

// A run's step graph (a plan is drawn by renderPlan, DH-1688); `consoleUrl` and `runId` link each step to its transcript,
// `stepHref(id)` links it to its card instead and `current` marks the selected step; `chips` maps a round number to its
// result chip ({ text, state }).
export function renderFlow(graph, mode = 'run', { consoleUrl = null, runId = null, chips = new Map(), stepHref = null, current = null } = {}) {
  const all = graph?.nodes ?? [];
  if (!all.length) return '';
  // DH-1793: Flow draws every step of a round that ran, its small steps as marks; Time leaves them out (DH-1584).
  const future = futureOf(all, graph.live === true);
  const { rounds, nodes } = drawnOf(all, { future });
  const order = laneOrder(all);
  const quiet = drawnOf(all, { fold: true }).nodes;
  const links = { consoleUrl, runId, stepHref, current };
  const level = levels(nodes);
  const timeLayout = place(quiet, levels(quiet), TIME);
  // DH-1584: a run offers Time only when a drawn step ran for a recorded time and every finished one recorded its time.
  const finished = quiet.filter((n) => ['completed', 'failed', 'stopped'].includes(n.state));
  const blank = finished.filter((n) => !Number.isFinite(n.durationMs)).length;
  const timed = !blank && quiet.some((n) => n.durationMs > 0);
  const key = String(runId ?? 'steps').replace(/[^A-Za-z0-9-]/g, '');
  // One chart of `list`, placed by `layout`, in `kind` 'flow' (a run's Flow chart) or 'time' (its Time chart, whose marks
  // say data-time-* so a step keeps one flow-bar).
  const chart = (list, layout, kind) => {
    const { pos, cols, squeezed, track } = layout;
    const modes = [kind === 'time' ? 't' : 'f'];
    const data = kind === 'time' ? 'data-time-' : 'data-';
    const lanes = [...order.keys()].map((name) => ({ name, steps: list.filter((n) => laneOf(n) === name) })).filter((l) => l.steps.length);
    // Each lane stacks a step, per mode, on the first row where it overlaps no other step in that mode.
    const row = new Map();
    let total = 0;
    for (const lane of lanes) {
      const taken = { f: [], t: [] };
      for (const n of lane.steps) {
        const p = pos.get(n.id), at = { lane: total };
        for (const m of modes) {
          let r = taken[m].findIndex((group) => !group.some((q) => overlap(p, q, MODE[m].x, MODE[m].w, 20 * 100 / track)));
          if (r < 0) { r = taken[m].length; taken[m].push([]); }
          taken[m][r].push(p);
          at[m] = r;
        }
        row.set(n.id, at);
      }
      lane.rows = Math.max(...modes.map((m) => taken[m].length));
      total += lane.rows;
    }
    const bar = (n) => {
      const p = pos.get(n.id);
      const time = duration(n.durationMs ?? NaN);
      const pass = passOf(n) ? `<span class="pass">${passOf(n)}</span>` : '';
      const cut = n.id === squeezed && kind !== 'flow' ? '<span class="axis-break" title="drawn shorter than it ran: the time axis is broken here">≈</span>' : '';
      const rows = modes.map((m) => `--r${m}:${row.get(n.id)[m]}`).join(';');
      // DH-1793: a small step is a small box showing its state's sign, its name and state in its hover text.
      const mark = small(n) && kind === 'flow';
      const title = mark ? `${n.id}, ${stateWord(n.state)} · ${hoverOf(n)}` : hoverOf(n);
      const attrs = `class="${kind === 'time' ? 'time' : 'flow'}-bar pos w ${kindOf(n)} sign-${signOf(n.state)}${n.hot ? ' hot' : ''}${mark ? ' mark' : ''}" ${data}node="${esc(n.id)}" data-state="${n.state}" data-lane="${esc(laneOf(n))}" data-level="${layout.pos.get(n.id).level}" title="${esc(title)}" style="${rows};--min:${p.min}px;${posStyle(p, modes)}"${n.durationMs === null ? ' data-duration="none"' : ''}${cut ? ' data-compressed' : ''}${mark && (stepHref || !transcriptOf(consoleUrl, runId, n.id)) ? ` aria-label="${esc(`${n.id}, ${stateWord(n.state)}`)}"` : ''}`;
      const word = kind === 'flow' ? wordOf(n) : '';
      const body = mark ? stateIcon(n.state) : `${stateIcon(n.state)}<span class="name">${esc(n.id)}</span>${n.gate ? `<span class="gate" title="gate">${SHIELD}</span>` : ''}${kind === 'flow' && n.state !== 'running' && boxModel(n) ? modelSpan(n) : ''}${pass}${word}${cut}${time ? `<span class="dur">${time}</span>` : ''}`;
      return linkTo(n, attrs, body, links);
    };
    const laneHtml = lanes.map((l) => `<div class="lane" data-lane="${esc(l.name)}" style="--rows:${l.rows};${hue(order.get(l.name))}"><span class="lane-name">${esc(l.name)}</span><div class="lane-track">${l.steps.map(bar).join('')}</div></div>`).join('');
    // One connector per dependency edge: from the end of the step waited for to the start of the step that waited.
    const { edges, rowHeight } = connectors(list, pos, row, track, modes[0], data);
    // A round's band covers its drawn steps in this chart; a chart holding none of them draws no band for it.
    const bands = rounds.filter((r) => r.ran && r.steps.some((n) => pos.has(n.id))).map((r) => {
      const c = chips.get(r.round);
      return `<div class="band pos w" ${data}round="${r.round}" style="${posStyle(span(r.steps.filter((n) => pos.has(n.id)).map((n) => pos.get(n.id))), modes)}"><span class="band-label">Round ${r.round}${c ? ` ${sign(c.state, c.text)}` : ''}</span></div>`;
    }).join('');
    // One bracket per cycle: its name (from its round check, else `rounds`), its limit and the last round that ran.
    const brackets = (names.length ? names : ['rounds']).map((name) => {
      const numbers = new Set(all.filter((n) => n.round !== null && ((name === 'rounds' && !names.length) || n.id.match(CHECK)?.[1] === name)).map((n) => n.round));
      const ran = rounds.filter((r) => numbers.has(r.round) && r.ran);
      const drawn = ran.flatMap((r) => r.steps.filter((n) => pos.has(n.id)).map((n) => pos.get(n.id)));
      if (!drawn.length) return '';
      const last = ran.at(-1), inCycle = rounds.filter((r) => numbers.has(r.round));
      const running = inCycle.findLast((r) => r.steps.some((n) => n.state === 'running'));
      // DH-2878: a cycle whose own step completed settled; one cut off in its last round, or at the count after it, did not.
      const own = all.find((n) => n.id === name), cut = (n) => ['failed', 'stopped'].includes(n.state);
      const stopped = own?.state !== 'completed' && ((own && cut(own)) || inCycle.some((r) => r.round >= last.round && r.steps.some(cut)));
      const status = running ? `round ${running.round} running` : `${stopped ? 'stopped' : 'settled'} in round ${last.round}`;
      return `<div class="cycle pos w" ${data}cycle="${esc(name)}" style="${posStyle(span(drawn), modes)}">${esc(name)} · limit ${Math.max(...numbers)} · ${status}</div>`;
    }).join('');
    const box = kind === 'time' ? 'time' : 'flow';
    // DH-2390: the bracket row and the heading row are drawn only when the chart holds a bracket or a band.
    const head = brackets || bands ? `<div class="flow-cycles">${brackets}</div><div class="flow-over">${bands}</div>` : '';
    return `<div class="${box}-scroll"><div class="${box}-chart" style="--cols:${cols};--rows:${total};--track:${track}px;--row:${rowHeight}px;--head:${head ? 2 : 0}">${head}<div class="flow-lanes">${laneHtml}</div><svg class="flow-edges" viewBox="0 0 100 ${total}" preserveAspectRatio="none" aria-hidden="true">${edges}</svg></div></div>`;
  };
  const checks = [...new Set(all.filter((n) => n.round !== null).map((n) => n.id.match(CHECK)?.[1]).filter(Boolean))];
  // DH-1584: a run's cycle ends in a step named after it (src/build.mjs), so a round's own `fix-check-rN` draws no bracket.
  const ended = checks.filter((c) => all.some((n) => n.id === c));
  const names = ended.length ? ended : checks;
  // A run's Time chart is one chart in its own box, its track fixed, so short steps keep a readable width.
  // The active pair belongs outside the scrolling track in both modes.
  const pairs = nodes.filter(n => modelOf(n) && ['running', 'completed', 'failed', 'stopped'].includes(n.state))
    .map(n => `<div class="step-pair${n.state === 'running' ? '' : ' timed-pair'}">${stateIcon(n.state)} <strong>${esc(n.id)}</strong> · ${modelSpan(n)}</div>`).join('');
  const drawing = `${chart(nodes, place(nodes, level), 'flow')}${timed && quiet.length ? `\n${chart(quiet, timeLayout, 'time')}` : ''}`;
  const skipped = rounds.filter((r) => r.skipped).map((r) => `<p class="muted round-skip" data-round="${r.round}">Round ${r.round} skipped, not needed (${r.steps.length} step${r.steps.length === 1 ? '' : 's'} not drawn)</p>`).join('');
  // Below 760 px: one item per Flow level, the steps of a level side by side under one bracket; a bookkeeping step is a
  // small item (DH-1793).
  const byLevel = new Map();
  for (const n of nodes) byLevel.set(level.get(n.id), [...(byLevel.get(level.get(n.id)) ?? []), n]);
  const face = (n) => `${stateIcon(n.state)}<span class="name">${esc(n.id)}</span>${boxModel(n) ? modelSpan(n) : ''}${wordOf(n)}${duration(n.durationMs ?? NaN) ? `<span class="dur">${duration(n.durationMs)}</span>` : ''}`;
  const item = (n) => linkTo(n, `class="fl-step ${kindOf(n)} sign-${signOf(n.state)}${n.hot ? ' hot' : ''}${n.bookkeeping ? ' fl-quiet' : ''}" data-phone="${esc(n.id)}" title="${esc(hoverOf(n))}"`, face(n), links);
  const phone = `<ol class="flow-list">${[...byLevel.entries()].sort((a, b) => a[0] - b[0]).map(([l, list]) => `<li class="fl-level${list.length > 1 ? ' fl-bracket' : ''}" data-level="${l}">${list.length > 1 ? '<span class="fl-note">side by side</span>' : ''}<div class="fl-beside">${list.map(item).join('')}</div></li>`).join('')}</ol>`;
  // DH-2136: the folded later rounds, each step a link as in the list above, its state `not yet` (a skipped round says so above).
  const later = [...new Set([...future.values()].map((n) => n.round))].map((r) => {
    const steps = [...future.values()].filter((n) => n.round === r);
    return `<div class="fl-level" data-round="${r}"><p class="muted">Round ${r}</p><div class="fl-beside">${steps.map(item).join('')}</div></div>`;
  });
  const ahead = later.length ? `<details class="flow-later"><summary>${future.size} step${future.size === 1 ? '' : 's'} in later rounds not started yet</summary>${later.join('')}</details>` : '';
  const id = (m) => `flow-${key}-${m}`;
  const wall = timeLayout.wall;
  const time = timed ? `<input type="radio" class="flow-mode fm-time" name="flow-${key}" id="${id('time')}"><label class="fm-label" for="${id('time')}">Time</label>` : '';
  // DH-1846: the manual explains Flow and Time; the page keeps the run's wall time as one fact.
  const note = timed && wall ? `<p class="muted flow-note">Wall time ${duration(wall)}</p>\n` : '';
  const off = timed ? '' : `<p class="muted time-off">Time unavailable: ${blank ? `${blank} of ${finished.length} finished steps recorded no duration` : 'no step recorded a duration'}</p>\n`;
  return `<div class="flow">
<input type="radio" class="flow-mode fm-flow" name="flow-${key}" id="${id('flow')}" checked><label class="fm-label" for="${id('flow')}">Flow</label>${time}
${note}${off}${pairs}${drawing}
${phone}${skipped}${ahead}<script id="flow-lit">${FLOW_SCRIPT}</script></div>`;
}

// DH-2386: pointing at a line or a step (or focusing a step) lights it: the chart gets `flow-lit`, each lit line `lit`,
// each step at a lit line's end `lit-end`; a tap or click pins it until the same thing or anything else is tapped. A
// pin survives the live update that swaps the chart. Listeners sit on the document, so one run of this script serves.
// DH-2878: a chart wider than its box fades out at the right edge (`goes-on`) until it is scrolled to its end.
export const FLOW_SCRIPT = `(function(){if(window.hbFlowLit)return;window.hbFlowLit=1;var d=document,pin=null,S='.flow-chart g.edge,.time-chart g.edge,.flow-bar,.time-bar';
function of(t){return t&&t.closest?t.closest(S):null}
function light(el){
for(var x of d.querySelectorAll('.flow-lit,.lit,.lit-end'))x.classList.remove('flow-lit','lit','lit-end');
if(!el||!el.isConnected)return;
var c=el.closest('.flow-chart,.time-chart'),p=c.matches('.time-chart')?'data-time-':'data-',id=el.getAttribute(p+'node'),bars=c.querySelectorAll('['+p+'node]');
var mark=function(v){for(var b of bars)if(b.getAttribute(p+'node')===v)b.classList.add('lit-end')};
c.classList.add('flow-lit');if(id!==null)mark(id);
for(var g of c.querySelectorAll('g.edge'))if(g===el||(id!==null&&(g.getAttribute(p+'from')===id||g.getAttribute(p+'to')===id))){g.classList.add('lit');mark(g.getAttribute(p+'from'));mark(g.getAttribute(p+'to'))}}
function same(a,b){return a.matches('g.edge')===b.matches('g.edge')&&!!a.closest('.time-chart')===!!b.closest('.time-chart')&&['data-from','data-to','data-node','data-time-from','data-time-to','data-time-node'].every(function(k){return a.getAttribute(k)===b.getAttribute(k)})}
d.addEventListener('pointerover',function(e){if(e.pointerType!=='touch')light(of(e.target)||pin)});
d.addEventListener('pointerout',function(e){if(!e.relatedTarget)light(pin)});
d.addEventListener('focusin',function(e){light(of(e.target)||pin)});
d.addEventListener('click',function(e){var el=of(e.target);pin=el&&el!==pin?el:null;light(pin)});
new MutationObserver(function(){if(pin&&!pin.isConnected){pin=[].find.call(d.querySelectorAll(S),function(x){return same(pin,x)})||null;light(pin)}}).observe(d.body||d.documentElement,{childList:true,subtree:true});
function more(){for(var s of d.querySelectorAll('.flow-scroll,.time-scroll'))s.classList.toggle('goes-on',s.scrollLeft+s.clientWidth<s.scrollWidth-1)}
new MutationObserver(more).observe(d.body||d.documentElement,{childList:true,subtree:true});
d.addEventListener('scroll',more,true);d.addEventListener('change',more);window.addEventListener('resize',more);more();
})();`;

// DH-1688: a plan (a definition page) as one column of step cards in the order the steps run, an arrow to the next and
// no lines or Time view, so nothing is drawn over text. A round step is one card under its name without `-r<N>`, with its
// first round's facts. The round steps are framed under their cycle with its limit: the cycle whose round check no step of
// its round waits for frames them all, any other cycle (such as `fix`) the steps named after it, as a frame inside.
// Steps of one level sit side by side.
const whoOf = (n) => (SCRIPT.has(n.kind) ? scriptWho(n) : isPerson(n) ? "waits for a person's answer" : !isAgent(n) ? ''
  : [`AI step${modelOf(n) ? `: ${modelOf(n)}` : ''}`, n.kind === 'loop' && n.max && `repeats, up to ${n.max} passes`].filter(Boolean).join(' · '));

export function renderPlan(graph) {
  const all = graph?.nodes ?? [];
  if (!all.length) return '';
  const plain = new Set(all.filter((n) => n.round === null).map((n) => n.id));
  const keyOf = (n) => { const k = n.id.replace(/-r\d+$/, ''); return n.round === null || plain.has(k) ? n.id : k; };
  const byId = new Map(all.map((n) => [n.id, n]));
  const steps = new Map();
  for (const n of all) {
    const key = keyOf(n);
    if (!steps.has(key)) steps.set(key, { ...n, id: key, deps: [], ids: [] });
    const s = steps.get(key);
    s.ids.push(n.id);
    // A wait on an earlier round is the cycle repeating, not an order.
    for (const x of n.deps.map((d) => byId.get(d)).filter(Boolean)) {
      if (n.round !== null && x.round !== null && x.round < n.round) continue;
      if (keyOf(x) !== key && !s.deps.includes(keyOf(x))) s.deps.push(keyOf(x));
    }
  }
  const rounds = all.filter((n) => n.round !== null);
  const start = Math.min(...rounds.map((n) => n.round));
  const limits = new Map();
  for (const n of rounds) { const c = n.id.match(CHECK)?.[1]; if (c) limits.set(c, Math.max(limits.get(c) ?? 0, n.round)); }
  if (rounds.length && !limits.size) limits.set('rounds', Math.max(...rounds.map((n) => n.round)));
  const names = [...limits.keys()];
  const last = (name) => rounds.filter((c) => c.id.match(CHECK)?.[1] === name).every((c) => !rounds.some((n) => n.round === c.round && n.deps.includes(c.id)));
  const outer = names.find(last) ?? names[0];
  const members = new Set(rounds.map(keyOf));
  const frames = [outer, ...names.filter((x) => x !== outer)].filter(Boolean)
    .map((name) => ({ name, max: limits.get(name), has: name === outer ? members : new Set([...members].filter((k) => k === name || k.startsWith(`${name}-`))) }));
  const list = [...steps.values()];
  const level = levels(list);
  const index = new Map(list.map((n, i) => [n.id, i]));
  list.sort((a, b) => level.get(a.id) - level.get(b.id) || index.get(a.id) - index.get(b.id));
  // One sequence: the first frame's steps are one unit, the other steps one each; a unit follows the units it waits for.
  const block = (nodes, [f, ...inner]) => {
    const inside = f ? nodes.filter((n) => f.has.has(n.id)) : [];
    if (f && !inside.length) return block(nodes, inner);
    const units = [];
    for (const n of nodes) {
      if (!inside.includes(n)) units.push({ step: n, ids: new Set([n.id]), deps: n.deps });
      else if (n === inside[0]) units.push({ frame: f, items: block(inside, inner), ids: new Set(inside.map((x) => x.id)), deps: inside.flatMap((x) => x.deps) });
    }
    const out = [], done = new Set();
    const known = new Set(nodes.map((n) => n.id));
    while (out.length < units.length) {
      const left = units.filter((u) => !out.includes(u));
      // A loop the folding left keeps the level order.
      const u = left.find((x) => x.deps.every((d) => x.ids.has(d) || done.has(d) || !known.has(d))) ?? left[0];
      out.push(u);
      for (const id of u.ids) done.add(id);
    }
    return out;
  };
  const card = (n) => {
    const who = whoOf(n), lane = n.lane || 'Steps';
    const cond = n.when ? `runs only if: ${n.when}` : n.round > start ? `runs from round ${n.round} on` : null;
    return `<div class="pf-card ${kindOf(n)}" data-node="${esc(n.id)}" data-lane="${esc(lane)}"${n.ids.length > 1 ? ` title="${esc(`one card for ${n.ids.join(', ')}`)}"` : ''}><p class="pf-head"><span class="pf-name">${esc(n.id)}</span>${n.gate ? `<span class="gate" title="gate">${SHIELD}</span>` : ''}<span class="pf-lane">${esc(lane)}</span>${who ? `<span class="pf-who">${esc(who)}</span>` : ''}${cond ? `<span class="pf-if" title="${esc(cond)}">only in some cases</span>` : ''}</p><p class="pf-about">${n.about ? esc(n.about) : '<span class="muted">no description</span>'}</p></div>`;
  };
  const seq = (units) => {
    const rows = [];
    for (const u of units) {
      const prev = rows.at(-1);
      if (u.step && prev?.[0].step && level.get(prev[0].step.id) === level.get(u.step.id)) prev.push(u); else rows.push([u]);
    }
    return `<ol class="pf-flow">${rows.map(([u, ...more]) => (u.frame
      ? `<li class="pf-frame" data-cycle="${esc(u.frame.name)}">${label(`${u.frame.name} · repeats up to ${u.frame.max} times`)}${seq(u.items)}</li>`
      : `<li class="pf-row${more.length ? ' pf-beside' : ''}">${[u, ...more].map((x) => card(x.step)).join('')}</li>`)).join('')}</ol>`;
  };
  return `<div class="plan">${seq(block(list, frames))}</div>`;
}

const total = (values) => values.reduce((a, b) => a + (Number.isFinite(b) ? b : 0), 0);
const isAi = (n) => !SCRIPT.has(n.kind) && (n.kind === 'agent' || Boolean(n.model));
const facts = (rows, cls) => `<dl class="${cls}">${rows.filter(Boolean).map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join('')}</dl>`;
// A missing value is a dash with its reason on hover, as on the rest of the page.
const unknown = (why = 'not recorded') => `<span class="dash" title="${esc(why)}">—</span>`;

// DH-1425: a step's card: what it is, who ran it, when and for how long, its cost and tokens, the steps it waited for,
// ran beside (its Flow level) and led to, and its transcript and run-detail links. DH-1794: it is `card-<id>`, the link
// target of its bar, with a close link; `open` shows it while no element on the page is targeted (an old `?step=` address).
export function renderStepCard(graph, id, { consoleUrl = null, runId = null, stepHref = null, detail, open = false } = {}) {
  const all = graph?.nodes ?? [];
  const n = all.find((x) => x.id === id);
  if (!n) return `<p class="muted step-missing">No step named ${esc(id)} in this run.</p>`;
  const drawn = drawnOf(all).nodes;
  const pool = drawn.some((x) => x.id === id) ? drawn : all;
  const level = levels(pool);
  const list = (key, ids) => (ids.length ? `<ul class="card-steps" data-list="${key}">${ids.map((s) => `<li>${stepHref ? `<a href="${esc(stepHref(s))}">${esc(s)}</a>` : esc(s)}</li>`).join('')}</ul>` : '<span class="muted">none</span>');
  const runner = modelOf(n) || KIND(n);
  const start = Number.isFinite(n.startedAt) ? new Date(n.startedAt).toISOString() : null;
  const t = n.tokens;
  const tokens = t ? `${tokenCount((t.input ?? 0) + (t.output ?? 0))} (${tokenCount(t.input ?? 0)} in, ${tokenCount(t.output ?? 0)} out)` : null;
  const transcript = transcriptOf(consoleUrl, runId, id);
  return `<aside class="step-card" data-card="${esc(id)}" id="card-${esc(id)}"${open ? ' data-open' : ''}><a class="card-close" href="#close">Close</a><h3>${stateIcon(n.state)}<span class="name">${esc(id)}</span>${n.gate ? `<span class="gate" title="gate">${SHIELD}</span>` : ''}</h3>
<p class="card-about">${n.about ? esc(n.about) : `${esc(id)}: <span class="muted">no description</span>`}</p>${facts([
    ['State', `${esc(stateWord(n.state))}${n.reason ? `: ${esc(n.reason)}` : ''}`], ['Runner', runner ? esc(runner) : unknown()],
    ['Start', start ? `<time datetime="${start}">${start.slice(0, 19).replace('T', ' ')} UTC</time>` : unknown()],
    ['Duration', esc(duration(n.durationMs ?? NaN) ?? '') || unknown()], ['Cost', esc(money(n.cost) ?? '') || unknown()], ['Tokens', tokens ?? unknown()],
    ['Waited for', list('waited', n.deps)], ['Ran beside', list('beside', pool.filter((x) => x.id !== id && level.get(x.id) === level.get(id)).map((x) => x.id))],
    ['Led to', list('led', all.filter((x) => x.deps.includes(id)).map((x) => x.id))],
  ], 'card-facts')}
<p class="card-links">${transcript ? `<a href="${esc(transcript)}" ${newTab(`${id}: transcript`)}>Transcript in Archon</a>` : `Transcript ${unknown('no console address is known, so no transcript link')}`} ${detail?.steps?.has(id) ? `<a href="#step-${esc(id)}">Step detail below</a>` : `<span class="muted">${esc(detail?.reason ?? 'No details for this step')}</span>`}</p></aside>`;
}

// DH-1794: every step's card on a run's page, hidden until its bar's `#card-<id>` link targets it, then pinned to the
// window (CSS :target), so a click neither loads nor scrolls the page. The close link targets `close`, an element with no
// box, which clears the open card and scrolls nothing (an empty `#` scrolls to the top). One rule per step outlines its
// Flow and Time bars and phone item (a drawn step's) while its card is open; `current` (`?step=`) opens its card while no
// element on the page is targeted.
const cssId = (s) => String(s).replace(/[^\w-]/g, (c) => `\\${c.codePointAt(0).toString(16)} `);
export function renderStepPanel(graph, { current = null, ...links } = {}) {
  const all = graph?.nodes ?? [];
  if (!all.length) return '';
  const rules = drawnOf(all).nodes.map((n) => { const k = cssId(n.id); return `body:has([id="card-${k}"]:target) :is(.flow-bar[data-node="${k}"],.time-bar[data-time-node="${k}"],.fl-step[data-phone="${k}"])`; }).join(',');
  return `<div class="step-panel"><i id="close" hidden></i>${all.map((n) => renderStepCard(graph, n.id, { ...links, open: n.id === current })).join('\n')}
<style>${rules}{outline:2px solid var(--accent);outline-offset:1px}</style></div><!--step-panel-->`;
}

// DH-2878: the part of a run's wall time in which no step it recorded ran, steps side by side counted once; 0 when a step
// with a duration names no start, or when what is left is only the moments between steps.
function idleTime(nodes, wallMs) {
  if (!(wallMs > 0)) return 0;
  const spans = [];
  for (const n of nodes) {
    if (n.spans) spans.push(...n.spans);
    else if (n.durationMs > 0) {
      if (n.startedAt === null || n.startedAt === undefined) return 0;
      spans.push([n.startedAt, n.startedAt + n.durationMs]);
    }
  }
  let ran = 0, reach = -Infinity;
  for (const [from, to] of spans.sort((a, b) => a[0] - b[0])) {
    if (to > reach) ran += to - Math.max(from, reach);
    reach = Math.max(reach, to);
  }
  const idle = wallMs - ran;
  return idle >= wallMs / 100 ? idle : 0;
}

// DH-1425: the time per lane (its steps' durations added up) and the lane with the largest share of all step time; DH-1838:
// only lanes whose steps ran more than 0 s, then the time its AI steps took and the time its parallel steps saved against
// the run's wall time (`wallMs`, its recorded elapsed time, else the chart's). DH-2878: a `stopped` run also shows the time
// in which no recorded step ran, counted in every share, and the step that was at work when it stopped.
export function renderTimeBlock(graph, { wallMs = null, stopped = false } = {}) {
  const all = graph?.nodes ?? [];
  if (!all.length) return '';
  const idle = stopped ? idleTime(all, wallMs) : 0;
  const spent = (n) => (idle && n.spans ? total(n.spans.map(([from, to]) => to - from)) : n.durationMs);
  const lanes = [...laneOrder(all)].map(([name, i]) => ({ name, i, ms: total(all.filter((n) => laneOf(n) === name).map(spent)) })).filter((l) => l.ms > 0);
  const sum = total(lanes.map((l) => l.ms));
  const head = '<div class="time-block"><h3>Where the time went</h3>';
  if (!sum) return `${head}<p class="muted">No step reported a duration.</p></div>`;
  const { nodes } = drawnOf(all);
  const wall = Number.isFinite(wallMs) ? wallMs : schedule(nodes, levels(nodes), (n) => n.durationMs ?? 0).wall;
  const whole = sum + idle;
  const share = (ms) => percent((100 * ms) / whole);
  const top = lanes.reduce((a, b) => (b.ms > a.ms ? b : a));
  const figures = facts([['Model time', esc(duration(total(all.filter(isAi).map(spent))))],
    sum > wall && ['Time saved', `<span title="the step durations added up, less the wall time: what parallel steps saved">${esc(duration(sum - wall))}</span>`]], 'run-figures');
  const busy = all.filter((n) => n.state === 'stopped').map((n) => n.id);
  const lead = idle ? `No step recorded ${duration(idle)} of the run's ${duration(wallMs)}${busy.length ? `; ${esc(busy.join(' and '))} ${busy.length === 1 ? 'was' : 'were'} at work when it stopped` : ''}.`
    : `${esc(top.name)} took ${share(top.ms)} of the ${duration(sum)} the steps ran.`;
  const rows = [...lanes, ...(idle ? [{ name: 'No step recorded', ms: idle }] : [])];
  return `${head}<p class="time-lead">${lead}</p>${figures}<ul class="lane-times">${rows.map((l) => `<li data-lane="${esc(l.name)}" style="${l.i === undefined ? '--lane:var(--muted)' : hue(l.i)}"><span class="lt-name">${esc(l.name)}</span>${fillBar((100 * l.ms) / whole, 'lt-fill')}<span class="lt-time">${duration(l.ms)}</span><span class="lt-share">${share(l.ms)}</span></li>`).join('')}</ul></div>`;
}

// Theme tokens only (`var(--...)`), so the light, dark, system and green themes all apply. DH-1857: Chromatic Motion.
// Each lane has its own hue (--lane, set per lane from its place in the run's step order, DH-1839), on its name, its bars'
// edge and its share in Where the time went; a lane's name stays at the chart's left edge as it scrolls; the connectors are
// soft light trails; a running step carries a slow light streak (hb-wf-streak, also used by the Workflows style), and the
// plan's cards and the time shares come into view as they scroll in. Reduced motion leaves every animation out. An AI or
// person step's left edge (DH-1767) comes after the state colours, so it stays on a run.
export const FLOW_STYLE = `
.flow{--label:120px}
.flow-mode{position:absolute;opacity:0;width:1px;height:1px}
.fm-label{display:inline-block;padding:3px 14px;border:1px solid var(--glass-line);background:var(--glass-2);font-size:var(--text-sm);font-weight:600;cursor:pointer;color:var(--muted);transition:background .2s,color .2s}
.fm-label:first-of-type{border-radius:var(--radius-pill) 0 0 var(--radius-pill)}.fm-label:last-of-type{border-radius:0 var(--radius-pill) var(--radius-pill) 0;margin-left:-1px}.fm-label:only-of-type{border-radius:var(--radius-pill);margin-left:0}
.fm-label:hover{color:var(--text)}
.flow-mode:checked+.fm-label{background:var(--chroma-soft),var(--glass);color:var(--text);border-color:color-mix(in srgb,var(--accent) 55%,transparent)}
.flow-mode:focus-visible+.fm-label{outline:2px solid var(--accent);outline-offset:1px}
.flow-note{margin:6px 0 8px}.time-off{margin:0 0 8px}
.flow-scroll{overflow-x:auto;max-width:100%}
.time-scroll{display:none;overflow-x:auto;max-width:100%}
.goes-on{mask-image:linear-gradient(90deg,var(--text) calc(100% - 56px),transparent)}
.fm-time:checked~.time-scroll{display:block}.fm-time:checked~.flow-scroll{display:none}
.flow-chart,.time-chart{position:relative;min-width:calc(var(--label) + var(--track));padding-top:calc(var(--head) * var(--row))}
.flow-cycles{position:absolute;top:0;left:var(--label);right:0;height:var(--row)}
.flow-over{position:absolute;top:var(--row);left:var(--label);right:0;height:var(--row)}
.flow-lanes{position:relative}
.lane{display:flex;height:calc(var(--rows) * var(--row));box-shadow:inset 0 1px 0 var(--glass-line)}
.lane-name{position:sticky;left:0;z-index:2;background:linear-gradient(var(--glass),var(--glass)),var(--bg);box-shadow:inset 0 1px 0 var(--glass-line);flex:none;width:var(--label);padding:6px 8px 0 0;box-sizing:border-box;font-size:var(--text-xs);font-weight:600;color:var(--muted);overflow-wrap:anywhere}
.lane-name::before,.lt-name::before{content:"";display:inline-block;width:7px;height:7px;margin-right:6px;border-radius:50%;background:var(--lane);vertical-align:1px}
.lane-track{position:relative;flex:1}
.flow .pos{position:absolute;left:var(--fx)}.flow .w{width:var(--fw)}
.time-chart .pos{left:var(--tx)}.time-chart .w{width:var(--tw)}
:is(.flow-bar,.time-bar){top:calc(var(--rf) * var(--row) + var(--row) / 2 - 12px);min-width:var(--min);height:24px;display:flex;align-items:center;gap:4px;padding:0 6px;box-sizing:border-box;overflow:hidden;white-space:nowrap;border:1px solid var(--glass-line);border-radius:var(--radius-sm);background:var(--glass-2);color:var(--text);font-size:var(--text-xs);text-decoration:none;z-index:1;box-shadow:inset 2px 0 0 var(--lane);transition:border-color .2s,box-shadow .2s}
.time-bar{top:calc(var(--rt) * var(--row) + var(--row) / 2 - 12px)}
:is(a.flow-bar,a.time-bar):hover{border-color:color-mix(in srgb,var(--accent) 55%,transparent);box-shadow:inset 2px 0 0 var(--lane),var(--glow)}
:is(.flow-bar,.time-bar) .name{font-family:var(--font-mono);font-weight:600}
:is(.flow-bar,.time-bar) .pass{color:var(--accent);font-weight:600}:is(.flow-bar,.time-bar) .dur{margin-left:auto;color:var(--muted);font-variant-numeric:tabular-nums}
:is(.flow-bar,.time-bar) .gate{display:inline-flex;color:var(--muted)}
.step-pair{font-size:var(--text-sm);overflow-wrap:anywhere;margin:6px 0}
.timed-pair{display:none}
@media (min-width:761px){.fm-time:checked~.timed-pair{display:block}}
@media (max-width:760px){.step-pair{display:none}}
.fl-step,.fl-step .model{max-width:100%;box-sizing:border-box;overflow-wrap:anywhere}
.step-pair .model,.fl-step .model,.flow-bar .model{color:var(--muted)}
:is(.pf-card,.flow-bar,.time-bar,.fl-step).kind-script{background:var(--panel-2)}
:is(.flow-bar,.time-bar,.fl-step):is(.sign-done,.sign-running){background:var(--ok-step);border-color:var(--ok-step-line)}
:is(.flow-bar,.time-bar,.fl-step).sign-paused{background:var(--warn-bg);border-color:var(--warn)}
:is(.flow-bar,.time-bar):is(.sign-skipped,.sign-not-yet){color:var(--muted)}
:is(.flow-bar,.time-bar).hot{background:var(--bad-step);border-color:var(--bad);box-shadow:0 0 0 2px var(--bad-bg)}
.flow-bar.mark{padding:0;justify-content:center}
.axis-break{display:none;color:var(--bad);font-weight:700}.time-chart .axis-break{display:inline}
.band{top:0;height:var(--row)}
.band::before{content:"";position:absolute;top:0;left:0;right:-2px;bottom:calc(-1 * var(--rows) * var(--row));background:var(--chroma-soft);border-left:1px dashed var(--glass-line);border-right:1px dashed var(--glass-line)}
.band-label{position:absolute;top:4px;left:7px;font-size:var(--text-xs);font-weight:600;white-space:nowrap}
.cycle{top:4px;height:calc(var(--row) - 8px);box-sizing:border-box;border:1px solid;border-bottom:0;border-image:var(--chroma) 1;font-size:var(--text-xs);text-align:center;color:var(--muted);white-space:nowrap}
.flow-edges{position:absolute;left:var(--label);top:calc(var(--head) * var(--row));width:calc(100% - var(--label));height:calc(var(--rows) * var(--row));overflow:visible;pointer-events:none;z-index:0;filter:drop-shadow(0 0 3px var(--ca-1))}
.flow-edges path{fill:none;stroke-width:1.75;stroke-linecap:round;stroke-linejoin:round;vector-effect:non-scaling-stroke}
.flow-edges .e-time{display:none}.time-chart .e-time{display:inline}
.flow-edges .hit{stroke:transparent;stroke-width:12;pointer-events:stroke}
.flow-lit .flow-edges g:not(.lit) path{opacity:.15}.flow-edges .lit path:not(.hit){opacity:1;stroke-width:3.5}
:is(.flow-bar,.time-bar).lit-end{border-color:var(--accent);box-shadow:inset 2px 0 0 var(--lane),0 0 0 2px var(--accent)}
.round-skip{margin:6px 0 0}
.flow-later{margin:8px 0 0}.flow-later summary{cursor:pointer;color:var(--muted)}.flow-later p{margin:6px 0 2px}.fm-time:checked~.flow-later{display:none}
:is(.flow-bar,.time-bar,.fl-step)[aria-current]{outline:2px solid var(--accent);outline-offset:1px}
body:has(.step-panel :target) :is(.flow-bar,.time-bar,.fl-step)[aria-current]{outline:none}
.st-word{color:var(--muted)}
.flow-list{display:none;list-style:none;margin:8px 0 0;padding:0}
.fl-level{margin:0 0 8px}.fl-bracket{padding:2px 0 2px 10px;border-left:2px solid;border-image:linear-gradient(to bottom,var(--chroma-1),var(--chroma-3)) 1}
.fl-note{display:block;margin:0 0 2px;font-size:var(--text-xs);color:var(--muted)}
.fl-beside{display:flex;flex-wrap:wrap;gap:6px}
.fl-step{position:relative;overflow:hidden;display:inline-flex;flex-wrap:wrap;align-items:center;gap:2px 4px;padding:4px 10px;border:1px solid var(--glass-line);border-radius:var(--radius-sm);background:var(--glass-2);color:var(--text);font-size:var(--text-sm);text-decoration:none}
.fl-step.hot{background:var(--bad-step);border-color:var(--bad)}
.fl-step .name{font-family:var(--font-mono);font-weight:600}.fl-step .dur{color:var(--muted);font-variant-numeric:tabular-nums}
.fl-step .st-word,.fl-step .dur{white-space:nowrap}
.fl-step.fl-quiet{padding:1px 8px;font-size:var(--text-xs);background:none;color:var(--muted)}.fl-quiet .name{font-weight:400}
:is(.pf-card,.flow-bar,.time-bar,.fl-step).kind-ai{border-left:4px solid var(--accent)}
:is(.pf-card,.flow-bar,.time-bar,.fl-step).kind-person{border-left:4px solid var(--warn)}
.kind-ai :is(.pf-who,.model){color:var(--accent)}
@media (max-width:760px){.flow-scroll,.time-scroll,.fm-label,.flow-note{display:none}.fm-time:checked~.time-scroll{display:none}.flow-list{display:block}}
.pf-flow{display:grid;gap:26px;list-style:none;margin:0;padding:0}
.pf-flow>li{position:relative;min-width:0}
.pf-flow>li+li::before{content:"";position:absolute;top:-24px;left:50%;width:2px;height:17px;margin-left:-1px;border-radius:var(--radius-sm);background:linear-gradient(to bottom,transparent,var(--chroma-2) 55%,var(--chroma-3));box-shadow:0 0 8px var(--ca-2)}
.pf-flow>li+li::after{content:"";position:absolute;top:-8px;left:50%;margin-left:-4px;border:4px solid transparent;border-top:5px solid var(--chroma-3);border-bottom:0}
.pf-row{display:flex;flex-wrap:wrap;gap:12px}
.pf-card{position:relative;flex:1 1 240px;min-width:0;padding:10px 14px;box-sizing:border-box;border:1px solid var(--glass-line);border-radius:var(--radius);background:var(--glass);color:var(--text);overflow-wrap:anywhere;box-shadow:var(--shadow),var(--glass-hi)}
.pf-head{display:flex;flex-wrap:wrap;align-items:baseline;gap:2px 10px;margin:0 0 4px;font-size:var(--text-sm)}
.pf-name{font-family:var(--font-mono);font-size:var(--text-md);font-weight:600}.pf-lane{font-weight:600}.pf-who{color:var(--muted)}
.pf-head .gate{display:inline-flex;color:var(--muted)}
.pf-if{color:var(--muted);cursor:help}
.pf-about{margin:0;font-size:var(--text-md)}
.pf-frame{padding:10px 12px 14px;border:1px solid var(--glass-line);border-radius:var(--radius-lg);background:var(--chroma-soft)}.pf-frame .pf-frame{border-style:dashed;background:none}
.pf-frame>.label{margin:0 0 12px}
@media (max-width:760px){.pf-frame{padding:8px 8px 10px}}
.run-figures{display:flex;flex-wrap:wrap;gap:8px;margin:0 0 10px;font-size:var(--text-md)}.run-figures div{display:flex;align-items:baseline;gap:8px;padding:6px 12px;border:1px solid var(--glass-line);border-radius:var(--radius);background:var(--glass-2)}.run-figures dt{color:var(--muted);font-size:var(--text-sm)}.run-figures dd{margin:0;font-weight:600;font-variant-numeric:tabular-nums}
.time-block{margin:0 0 16px}.time-block h3{margin:0 0 6px;font-size:var(--text-md)}.time-lead{margin:0 0 8px;font-size:var(--text-md)}
.lane-times{list-style:none;margin:0;padding:0;display:grid;grid-template-columns:fit-content(160px) 1fr auto auto;gap:6px 10px;font-size:var(--text-sm)}
.lane-times li{grid-column:1/-1;display:grid;grid-template-columns:subgrid;align-items:center}.lt-time,.lt-share{color:var(--muted);font-variant-numeric:tabular-nums}
@media (max-width:760px){.lane-times{grid-template-columns:fit-content(96px) 1fr auto auto}}
.lane-times .fill{background:linear-gradient(90deg,color-mix(in srgb,var(--lane) 35%,transparent),var(--lane))}
.graph-body{display:flex;flex-wrap:wrap;gap:16px;align-items:flex-start}.graph-body>.flow{flex:1 1 480px;min-width:0}
.step-card{flex:0 1 300px;padding:14px 16px;border:1px solid transparent;border-radius:var(--radius-lg);background:linear-gradient(var(--panel),var(--panel)) padding-box,var(--chroma) border-box}
.step-card h3{display:flex;gap:6px;align-items:center;margin:0 0 6px;font-size:var(--text-md)}.step-card .name{font-family:var(--font-mono)}.card-about{margin:0 0 10px;font-size:var(--text-md)}
.card-facts{display:grid;gap:4px;margin:0 0 10px;font-size:var(--text-sm)}.card-facts div{display:grid;grid-template-columns:90px 1fr;gap:6px}.card-facts dt{color:var(--muted)}.card-facts dd{margin:0;overflow-wrap:anywhere}
.card-steps{list-style:none;margin:0;padding:0}
.card-links{display:flex;flex-wrap:wrap;gap:12px;margin:0;font-size:var(--text-sm);font-weight:600}
.card-close{float:right;margin:0 0 4px 12px;font-size:var(--text-sm);font-weight:600}
.step-panel>.step-card{display:none;position:fixed;z-index:30;top:72px;right:16px;width:min(380px,calc(100vw - 32px));max-height:calc(100vh - 88px);overflow:auto;box-sizing:border-box;box-shadow:var(--elev-3),var(--glow)}
.step-panel>.step-card:target,body:not(:has(:target)) .step-panel>.step-card[data-open]{display:block}
@media (max-width:760px){.step-panel>.step-card{top:auto;left:0;right:0;bottom:0;width:auto;max-height:60vh;border-radius:var(--radius-lg) var(--radius-lg) 0 0}}
@keyframes hb-wf-streak{0%{transform:translate3d(-100%,0,0)}60%,100%{transform:translate3d(100%,0,0)}}
@keyframes hb-wf-grow{from{transform:scaleX(0)}}
@keyframes hb-wf-drift-in{from{opacity:0;transform:translate3d(-26px,0,0);filter:blur(5px)}}
@keyframes hb-wf-drift-in-r{from{opacity:0;transform:translate3d(26px,0,0);filter:blur(5px)}}
@keyframes hb-wf-focus{from{opacity:.15;filter:blur(6px) saturate(1.6);letter-spacing:.04em}}
@media (prefers-reduced-motion: no-preference){
:is(.flow-bar,.time-bar,.fl-step).sign-running::after{content:"";position:absolute;inset:0;pointer-events:none;background:linear-gradient(100deg,transparent 30%,var(--ca-2) 45%,var(--sheen) 50%,var(--ca-1) 55%,transparent 70%);animation:hb-wf-streak 4.5s steps(18) infinite}
@supports (animation-timeline: view()){
.pf-card{animation:hb-wf-drift-in linear both;animation-timeline:view();animation-range:entry 0% entry 100%}
.pf-row>.pf-card:nth-child(even){animation-name:hb-wf-drift-in-r}
.lane-times .fill{animation:hb-wf-grow linear both;animation-timeline:view();animation-range:entry 0% entry 100%}
.run-figures div{animation:hb-wf-focus linear both;animation-timeline:view();animation-range:entry 0% entry 100%}
}}
`;
