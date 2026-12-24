// DH-2390: the top of a run's step graph. A round's heading sits in the row above the first step row with nothing over
// it, while its shade still lies under that round's steps; a chart with no rounds starts at its first step row, and the
// lines start where the rows start. Each graph is renderFlow's own output with FLOW_STYLE in a page drawn at 1440 px in
// headless Chromium, judged by `hb ui inspect`'s own rules. Without a browser the cases are skipped with the lookup's reason.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import test, { after, before, describe } from 'node:test';
import { FLOW_STYLE, renderFlow } from '../src/ui-flow.mjs';
import { rules, withPage } from '../src/ui-inspect.mjs';
import { findBrowser, openBrowser } from './ui-drawn-browser.mjs';
import { TEST_TMP } from './temp-root.mjs';

// A step as buildGraph gives it; its round comes from a `-r<N>` suffix.
const step = (id, deps = [], x = {}) => ({
  id, deps, kind: 'agent', state: 'completed', lane: null, round: /-r(\d+)$/.test(id) ? Number(id.match(/-r(\d+)$/)[1]) : null,
  durationMs: 60_000, cost: null, ...x,
});
// Two rounds of work and its check, then a finish; every step has a duration, so the Time chart is drawn too.
const rounds = { nodes: [step('start'), ...[1, 2].flatMap((r) => [
  step(`work-r${r}`, [r === 1 ? 'start' : `refine-cycle-check-r${r - 1}`]),
  step(`refine-cycle-check-r${r}`, [`work-r${r}`], { kind: 'exec', bookkeeping: true }),
]), step('finish', ['refine-cycle-check-r2'])] };
const chips = new Map([[1, { text: '1 blocker', state: 'blocked' }], [2, { text: 'approved', state: 'passed' }]]);
const plain = { nodes: [step('prepare'), step('build', ['prepare']), step('note', ['prepare']), step('finish', ['build', 'note'])] };

const pageOf = (name, graph, options) => {
  const file = path.join(TEST_TMP, `flow-heading-${name}.html`);
  fs.writeFileSync(file, `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><style>body{margin:16px}${FLOW_STYLE}</style></head><body><div class="graph-body">${renderFlow(graph, 'run', { runId: name, ...options })}</div></body></html>`);
  return pathToFileURL(file).href;
};
const pages = { rounds: pageOf('rounds', rounds, { chips }), plain: pageOf('plain', plain) };

// Runs inside the page: the boxes at the top of the chart shown now, `.flow-chart` or `.time-chart`.
function measure(box) {
  const chart = document.querySelector(box);
  const top = (sel) => chart.querySelector(sel).getBoundingClientRect().top;
  const lanes = top('.flow-lanes');
  const centre = (b) => [b.left + b.width / 2, b.top + b.height / 2];
  return {
    shown: chart.getBoundingClientRect().height > 0,
    chart: chart.getBoundingClientRect().top,
    lanes,
    edges: top('.flow-edges'),
    firstLane: top('.lane'),
    headings: [...chart.querySelectorAll('.band-label')].map((label) => {
      const b = label.getBoundingClientRect();
      return { text: label.textContent, top: b.top, bottom: b.bottom, ownCentre: !!document.elementFromPoint(...centre(b))?.closest('.band-label')?.isSameNode(label) };
    }),
    // A point of each round's step area just inside the first step row, above its bars: what lies there, top first.
    shades: [...chart.querySelectorAll('.band')].map((band) => {
      const b = band.getBoundingClientRect();
      return document.elementsFromPoint(b.left + b.width / 2, lanes + 3).includes(band);
    }),
  };
}

let lookup;
try { lookup = findBrowser(); } catch (e) { lookup = { error: e }; }
let browser;

// Draws `page` at 1440 px, shows Time when `time`, and gives back the chart's boxes and the covered findings of the rules.
const drawn = (page, time) => withPage(browser, pages[page], { width: 1440 }, async ({ evaluate }) => {
  if (time) await evaluate(`(() => { document.querySelector('.fm-time').checked = true; return new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))); })()`);
  const box = time ? '.time-chart' : '.flow-chart';
  const boxes = await evaluate(`(${measure})(${JSON.stringify(box)})`);
  assert.ok(boxes.shown, `${box} is drawn`);
  const covered = (await evaluate(`(${rules})()`)).findings.filter((f) => f.rule === 'covered');
  return { ...boxes, covered };
});

describe('the top of a run graph shows its round headings clear and wastes no rows', { skip: lookup.reason ?? false }, () => {
  before(async () => { if (lookup.error) throw lookup.error; browser = await openBrowser(lookup.binary); });
  after(async () => { await browser?.close(); });

  for (const [mode, time] of [['Flow', false], ['Time', true]]) {
    test(`${mode}: nothing covers a round heading`, async () => {
      assert.deepEqual((await drawn('rounds', time)).covered, [], 'the rules find nothing covered in the chart');
    });

    test(`${mode}: each round heading stays readable above the first step row, over its round's shade`, async () => {
      const got = await drawn('rounds', time);
      assert.deepEqual(got.headings.map((h) => h.text), ['Round 1 ✕1 blocker', 'Round 2 ✓approved'], 'a heading for each round');
      for (const h of got.headings) {
        assert.ok(h.top >= got.chart - 0.5 && h.bottom <= got.firstLane + 0.5, `${h.text} lies between the chart's top and the first lane's top`);
        assert.ok(h.ownCentre, `${h.text} is what is drawn at its centre`);
      }
      assert.deepEqual(got.shades, [true, true], "each round's shade lies under its step rows");
    });

    test(`${mode}: a chart with no rounds starts at its first step row`, async () => {
      const got = await drawn('plain', time);
      assert.ok(got.lanes - got.chart <= 1, `no empty rows above the first step row (gap ${got.lanes - got.chart} px)`);
    });

    test(`${mode}: the lines start where the step rows start, with and without rounds`, async () => {
      for (const page of ['rounds', 'plain']) {
        const got = await drawn(page, time);
        assert.ok(Math.abs(got.edges - got.lanes) <= 1, `${page}: lines at ${got.edges}, rows at ${got.lanes}`);
      }
    });
  }
});
