// DH-2386: in a run's step graph, pointing at a flow line or a step, focusing a step or tapping either lights its lines and
// the steps at their ends and fades the other lines. The graph is renderFlow's own output with FLOW_STYLE in a page drawn
// in headless Chromium; the pointer and taps are the browser's own input events at points the page reports. Without a
// browser the cases are skipped with the lookup's reason.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import test, { after, before, describe } from 'node:test';
import { FLOW_STYLE, renderFlow } from '../src/ui-flow.mjs';
import { withPage } from '../src/ui-inspect.mjs';
import { findBrowser, openBrowser } from './ui-drawn-browser.mjs';
import { TEST_TMP } from './temp-root.mjs';

const step = (id, deps = []) => ({ id, deps, kind: 'agent', state: 'completed', lane: 'Build', round: null, durationMs: 60_000, cost: null });
// prepare leads to build and note, both lead to finish: build has exactly two lines, one in and one out.
const graph = { nodes: [step('prepare'), step('build', ['prepare']), step('note', ['prepare']), step('finish', ['build', 'note'])] };
const page = path.join(TEST_TMP, 'flow-highlight.html');
fs.writeFileSync(page, `<!doctype html><html><head><meta name="viewport" content="width=device-width"><style>body{margin:16px}${FLOW_STYLE}</style></head><body><div class="graph-body">${renderFlow(graph, 'run', { runId: 'lit', stepHref: (id) => `#card-${id}` })}</div></body></html>`);
const url = pathToFileURL(page).href;

// Runs inside the page: what is lit now, and a point on screen where the pointer meets `what` (a line `from>to`, a step's
// id, or 'empty' for graph space that holds neither).
function inspect(what) {
  const chart = document.querySelector('.flow-chart');
  const S = '.flow-chart g.edge,.flow-bar';
  const key = (g) => `${g.getAttribute('data-from')}>${g.getAttribute('data-to')}`;
  const state = {
    chart: chart.classList.contains('flow-lit'),
    lit: [...chart.querySelectorAll('g.edge.lit')].map(key).sort(),
    ends: [...chart.querySelectorAll('.flow-bar.lit-end')].map((b) => b.getAttribute('data-node')).sort(),
    opacity: Object.fromEntries([...chart.querySelectorAll('g.edge')].map((g) => [key(g), getComputedStyle(g.querySelector('path:not(.hit)')).opacity])),
    width: Object.fromEntries([...chart.querySelectorAll('g.edge')].map((g) => [key(g), getComputedStyle(g.querySelector('path:not(.hit)')).strokeWidth])),
  };
  if (!what) return { state };
  const hits = (x, y, el) => { const at = document.elementFromPoint(x, y); return el ? at?.closest(S) === el : chart.contains(at) && !at.closest(S); };
  let target = null;
  const box = chart.getBoundingClientRect();
  if (what === 'empty') {
    for (let y = box.top + 2; !target && y < box.bottom; y += 4) for (let x = box.left + 2; !target && x < box.right; x += 4) if (hits(x, y, null)) target = { x, y };
  } else if (what.includes('>')) {
    const g = [...chart.querySelectorAll('g.edge')].find((e) => key(e) === what), line = g.querySelector('.hit'), m = line.getScreenCTM();
    // Stay on the visible centreline, clear of the steps where the path starts and ends.
    const p = line.getPointAtLength(line.getTotalLength() / 2).matrixTransform(m);
    const { x, y } = p;
    if (hits(x, y, g)) {
      const interior = [-3, 0, 3].every(dx => [-3, 0, 3].every(dy => hits(x + dx, y + dy, g)));
      target = { x, y, interior };
    }
  } else {
    const bar = chart.querySelector(`.flow-bar[data-node="${what}"]`), b = bar.getBoundingClientRect();
    if (hits(b.left + b.width / 2, b.top + b.height / 2, bar)) target = { x: b.left + b.width / 2, y: b.top + b.height / 2 };
  }
  return { state, target };
}

// Draws the page at `width` and gives `use` { look(what), point(at), tap(at), evaluate } in it.
function drawnAt(browser, width, use) {
  return withPage(browser, url, { width }, async ({ sessionId, evaluate }) => {
    const send = (method, params) => browser.send(method, params, sessionId);
    const look = async (what = null) => {
      const got = await evaluate(`(${inspect})(${JSON.stringify(what)})`);
      if (what) assert.ok(got.target, `a point on screen where the pointer meets ${what}`);
      return got;
    };
    const settle = () => evaluate('new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))');
    const point = async ({ x, y }) => { await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y }); await settle(); };
    const tap = async ({ x, y }, expected) => {
      await evaluate(`window.tapTarget = null;
        document.addEventListener('click', event => {
          const el = event.target.closest('g.edge,.flow-bar');
          window.tapTarget = el ? el.dataset.node ?? el.dataset.from + '>' + el.dataset.to
            : event.target.closest('.flow-chart') ? 'empty' : 'outside graph';
        }, { capture: true, once: true })`);
      await send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
      await send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      await settle();
      assert.equal(await evaluate('window.tapTarget'), expected, `tap at (${x}, ${y}) should reach ${expected}`);
    };
    await send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
    return use({ look, point, tap, evaluate, settle });
  });
}

const EDGES = ['build>finish', 'note>finish', 'prepare>build', 'prepare>note'];
const none = { chart: false, lit: [], ends: [] };
const litOf = ({ state }) => ({ chart: state.chart, lit: state.lit, ends: state.ends });

let lookup;
try { lookup = findBrowser(); } catch (e) { lookup = { error: e }; }
let browser;

describe('a run graph lights the lines a person points at or taps', { skip: lookup.reason ?? false }, () => {
  before(async () => { if (lookup.error) throw lookup.error; browser = await openBrowser(lookup.binary); });
  after(async () => { await browser?.close(); });

  test('pointing at a line or a step at 1440 px lights its lines, marks their steps and fades the rest; moving away clears it', () => drawnAt(browser, 1440, async ({ look, point }) => {
    const start = await look('prepare>build');
    assert.deepEqual(litOf(start), none, 'nothing is lit before the pointer comes');
    assert.deepEqual(new Set(Object.keys(start.state.opacity)), new Set(EDGES), 'the graph draws its four lines');
    await point(start.target);
    const line = await look('build');
    assert.deepEqual(litOf(line), { chart: true, lit: ['prepare>build'], ends: ['build', 'prepare'] }, 'the line pointed at is lit and its two steps marked');
    for (const e of EDGES.filter((x) => x !== 'prepare>build')) assert.equal(line.state.opacity[e], '0.15', `${e} fades`);
    assert.equal(line.state.opacity['prepare>build'], '1', 'the lit line draws in full colour');
    assert.ok(parseFloat(line.state.width['prepare>build']) > parseFloat(line.state.width['note>finish']), 'the lit line draws thicker');
    await point(line.target);
    const bar = await look('empty');
    assert.deepEqual(litOf(bar), { chart: true, lit: ['build>finish', 'prepare>build'], ends: ['build', 'finish', 'prepare'] }, "a step's two lines are both lit");
    await point(bar.target);
    const away = await look();
    assert.deepEqual(litOf(away), none, 'moving away returns the graph to normal');
    assert.equal(new Set(Object.values(away.state.opacity)).has('0.15'), false, 'no line stays faded');
  }));

  test('focusing a step with the keyboard lights its lines', () => drawnAt(browser, 1440, async ({ look, evaluate, settle }) => {
    await evaluate(`document.querySelector('.flow-bar[data-node="note"]').focus()`);
    await settle();
    assert.deepEqual(litOf(await look()), { chart: true, lit: ['note>finish', 'prepare>note'], ends: ['finish', 'note', 'prepare'] });
  }));

  // The graph is drawn above 760 px (a tablet); a phone at 390 px lists the steps without lines.
  test('a tap lights a line and keeps it through a live update; a tap on empty graph space clears it', () => drawnAt(browser, 820, async ({ look, tap, evaluate, settle }) => {
    const { target } = await look('note>finish');
    assert.ok(target.interior, 'tablet line tap needs clearance from adjacent steps and other lines');
    await tap(target, 'note>finish');
    assert.deepEqual(litOf(await look()), { chart: true, lit: ['note>finish'], ends: ['finish', 'note'] }, 'the tapped line is lit');
    // The live update replaces the graph with a fresh copy of the same markup.
    await evaluate(`(() => { const b = document.querySelector('.graph-body'); b.replaceChildren(...[...b.cloneNode(true).childNodes].map((n) => { n.querySelectorAll?.('.flow-lit,.lit,.lit-end').forEach((x) => x.classList.remove('flow-lit', 'lit', 'lit-end')); return n; })); })()`);
    await settle();
    const swapped = await look('empty');
    assert.deepEqual(litOf(swapped), { chart: true, lit: ['note>finish'], ends: ['finish', 'note'] }, 'the tapped line stays lit after the graph is swapped');
    await tap(swapped.target, 'empty');
    const cleared = await look('note');
    assert.deepEqual(litOf(cleared), none, 'a tap on empty graph space clears it');
    await tap(cleared.target, 'note');
    assert.deepEqual(litOf(await look()), { chart: true, lit: ['note>finish', 'prepare>note'], ends: ['finish', 'note', 'prepare'] },
      'tapping the adjacent step lights both incident lines and all three steps');
  }));
});
