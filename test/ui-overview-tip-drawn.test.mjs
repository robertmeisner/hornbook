// DH-1937: a step's open bubble on the Overview, drawn in a real headless browser with motion allowed, in Light, Dark and
// Green at 1440 and 800 px; a phone draws one short line in place of the steps (DH-2876). The last step's bubble hangs below the Running now panel, and no later panel may paint over
// it: in Light and Dark every panel runs the shared reveal animation, so each is its own stacking context. The page is
// the Overview over a fixture project with an installed definition and a fake run list; no network, console or Archon.
// Without a browser the drawn case is skipped with the lookup's reason.
import assert from 'node:assert/strict';
import vm from 'node:vm';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import test, { after, before, describe } from 'node:test';
import { findBrowser, inPage, openBrowser } from './ui-drawn-browser.mjs';
import { withPage } from '../src/ui-inspect.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { MIN, T0, runObject } from './ui-workflow-helpers.mjs';
import { OVERVIEW_VIEW } from '../src/ui-overview.mjs';
import { shell } from '../src/ui-shell.mjs';

const ABOUT = 'Reads the task, writes the change it asks for with its tests, and commits each step on the task branch.';
const STEPS = ['prepare', 'implement', 'review', 'finish'];

// The Overview page of one project whose one running run is read from its installed definition, written to a file.
async function overviewFile() {
  const dir = path.join(TEST_TMP, 'project');
  const file = path.join(dir, '.archon', 'workflows', 'hornbook', 'hornbook-task', 'hornbook-task.yaml');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `name: hornbook-task\nnodes:\n${STEPS.map((id) => `  - id: ${id}\n    # hb:about ${ABOUT}\n    bash: |\n      true\n`).join('')}`);
  const project = { key: 'shop', name: 'shop', ledger: 'abc', needsYou: [], done: [], dir };
  const run = { ...runObject({ id: '00000001-0000-4000-8000-000000000001', workflow: 'hornbook-task', status: 'running', codebase: { id: 'cb1' }, startedAt: 0, message: 'Backlog task DH-1 (version x): Task 1' }), current_step_name: 'implement' };
  const ctx = { now: T0 + 10 * MIN, ownRuns: async () => ({ runs: [run] }), stepStates: () => ({ prepare: 'completed', implement: 'running' }) };
  const read = async (p, args) => (args?.[0] === 'history' ? { history: [] } : { tasks: [{ id: 'DH-1', title: 'Task 1' }] });
  const body = await OVERVIEW_VIEW.route({ project, parts: ['overview'], query: new URLSearchParams(), ctx, projects: [project], read, metrics: async () => { throw new Error('no metrics read expected'); } });
  const page = path.join(TEST_TMP, 'overview.html');
  fs.writeFileSync(page, shell([project], project, 'overview', body, { views: [OVERVIEW_VIEW], pagePort: 0, running: 1 }));
  return pathToFileURL(page).href;
}

// Runs in the drawn page: sets the theme, opens the last step's bubble, scrolls it to the window's middle and returns
// whether it reaches below its panel, each point of it that another element covers, and whether the top bar stays over
// that panel when it is scrolled under the bar.
async function lastBubble(theme) {
  const frame = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  document.documentElement.dataset.theme = theme;
  const tips = [...document.querySelectorAll('.ov-tip')];
  const tip = tips.at(-1), box = tip.querySelector('.ov-tip-box');
  // Give both the bubble and the sticky bar check room to scroll on mobile.
  document.querySelector('.main').append(Object.assign(document.createElement('div'), { style: 'height:200vh' }));
  tip.open = true;
  await frame();
  let r, points;
  for (let attempt = 1; ; attempt++) {
    const before = box.getBoundingClientRect();
    scrollBy({ top: (before.top + before.bottom - document.documentElement.clientHeight) / 2, behavior: 'instant' });
    await new Promise((resolve) => requestAnimationFrame(resolve));
    r = box.getBoundingClientRect();
    points = [];
    for (let y = r.top + 4; y < r.bottom - 2; y += 8) for (const x of [r.left + 6, (r.left + r.right) / 2, r.right - 6]) {
      points.push([x, y]);
    }
    const { clientWidth: w, clientHeight: h } = document.documentElement;
    // Mobile Chrome can hit layout coordinates beyond the visible screen.
    const { offsetLeft: left, offsetTop: top, width, height } = visualViewport;
    const outside = points.find(([x, y]) => x < left || x >= Math.min(w, left + width) || y < top || y >= Math.min(h, top + height));
    if (points.length && !outside) break;
    if (attempt === 30) throw new Error(`${theme} bubble ${outside ? 'offscreen at ' + outside : 'has no samples'} in ${w}x${h} after 30 frames`);
  }
  const panel = tip.closest('.panel').getBoundingClientRect();
  const covered = [];
  for (const [x, y] of points) {
    const at = document.elementFromPoint(x, y);
    if (!box.contains(at)) covered.push(`${Math.round(x)},${Math.round(y)} under ${at?.localName}.${[...(at?.classList ?? [])].join('.')} in ${at?.closest('.panel')?.className ?? 'no panel'}`);
  }
  const seen = { steps: tips.length, open: tip.open, below: Math.round(r.bottom - panel.bottom), covered };
  // The open bubble's panel scrolled under the sticky top bar stays under it.
  const bar = document.querySelector('.topbar'), b = bar.getBoundingClientRect();
  scrollBy(0, tip.closest('.panel').getBoundingClientRect().top + 40 - b.bottom);
  return frame().then(() => ({ ...seen, barOnTop: bar.contains(document.elementFromPoint(b.left + 8, (b.top + b.bottom) / 2)) }));
}

// DH-1983: the page's short timers (under a second) are held until the test fires them, so the rest before a pointed
// bubble opens or closes passes without waiting on the clock; longer timers run as usual.
const HELD_TIMERS = `(() => {
  const real = setTimeout, clear = clearTimeout, held = new Map();
  let n = 0;
  window.setTimeout = (fn, ms, ...a) => (ms >= 1000 ? real(fn, ms, ...a) : (held.set(--n, () => fn(...a)), n));
  window.clearTimeout = (id) => (held.has(id) ? held.delete(id) : clear(id));
  window.fireTimers = () => { const due = [...held.values()]; held.clear(); for (const f of due) f(); };
})();`;

// Runs in the drawn page: the centre of the second step's dot, scrolled to the window's middle, and a point away from
// every step and bubble.
function spots() {
  const dot = document.querySelectorAll('.ov-tip > summary')[1];
  dot.scrollIntoView({ block: 'center' });
  const r = dot.getBoundingClientRect(), away = { x: Math.round(r.left + r.width / 2), y: Math.round(r.top - 80) };
  return { dot: { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }, away, awayClear: !document.elementFromPoint(away.x, away.y)?.closest('.ov-tip') };
}

// Runs in the drawn page: fires the held timers, waits two frames and returns whether the second step's bubble is open
// and drawn, and how many bubbles are open.
function tipState() {
  window.fireTimers();
  return new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))).then(() => {
    const tips = [...document.querySelectorAll('.ov-tip')], box = tips[1].querySelector('.ov-tip-box'), b = box.getBoundingClientRect();
    return { open: tips[1].open, shown: box.checkVisibility() && b.width > 0 && b.height > 0, opened: tips.filter((d) => d.open).length };
  });
}

test('wait for delayed bubble geometry and fail before sampling permanent offscreen points', async () => {
  const probe = async (settles) => {
    let frames = 0, hits = 0;
    const box = {
      getBoundingClientRect() {
        const top = frames >= 6 && settles ? 352 : 952;
        return { left: 33, right: 333, top, bottom: top + 112 };
      },
      contains: (at) => at === box,
    };
    const tip = { querySelector: () => box, closest: () => box };
    const document = {
      documentElement: { dataset: {}, clientWidth: 390, clientHeight: 844 },
      querySelectorAll: () => [tip],
      querySelector: (selector) => selector === '.topbar' ? box : { append() {} },
      createElement: () => ({}),
      elementFromPoint(x, y) {
        assert.ok(x >= 0 && x < 390 && y >= 0 && y < 844, `premature hit at ${x},${y}`);
        hits++;
        return box;
      },
    };
    await vm.runInNewContext(`(${lastBubble})('light')`, {
      document, scrollBy() {},
      visualViewport: { offsetLeft: 0, offsetTop: 0, width: 390, height: 844 },
      requestAnimationFrame(callback) {
        assert.ok(++frames <= 60, 'position wait exceeded 60 frames');
        queueMicrotask(() => callback(frames * 16));
      },
    });
    assert.equal(hits, 42 + 1); // Full grid and sticky bar.
  };
  await probe(true);
  await assert.rejects(probe(false), /offscreen.*39,956.*390x844/);
});

let lookup;
try { lookup = findBrowser(); } catch (e) { lookup = { error: e }; }
let browser = null;

// The suite's own hooks end the browser before the file's leak check runs, which a top-level after hook would follow.
describe('a step bubble, drawn', { skip: lookup.reason ?? false }, () => {
  before(async () => { if (lookup.binary) browser = await openBrowser(lookup.binary); });
  after(async () => { await browser?.close(); });

  test('an open bubble below the Running now panel is drawn over the panels after it in Light, Dark and Green', async () => {
    if (lookup.error) throw lookup.error;
    const url = await overviewFile();
    const failures = [];
    for (const width of [1440, 800]) for (const theme of ['light', 'dark', 'green']) {
      const seen = await inPage(browser, url, { width, scheme: theme === 'light' ? 'light' : 'dark', motion: 'no-preference' }, lastBubble, theme);
      assert.equal(seen.steps, STEPS.length, `${width} ${theme}: the track shows every step`);
      assert.ok(seen.open, `${width} ${theme}: the bubble opened`);
      assert.ok(seen.below > 0, `${width} ${theme}: the bubble reaches ${seen.below} px below its panel, so a later panel could cover it`);
      assert.ok(seen.barOnTop, `${width} ${theme}: the top bar stays over the panel scrolled under it`);
      if (seen.covered.length) failures.push(`${width} ${theme}: ${seen.covered.length} points covered, first ${seen.covered[0]}`);
    }
    assert.deepEqual(failures, [], 'no later panel paints over an open bubble');
  });

  test('a phone shows the track as one short line and no step sign, a wide window the signs alone', async () => {
    if (lookup.error) throw lookup.error;
    const url = await overviewFile();
    const seen = () => {
      const shown = (el) => Boolean(el?.checkVisibility()) && el.getBoundingClientRect().height > 0;
      const line = document.querySelector('.ov-steps-short');
      return { line: shown(line) ? line.textContent : null, signs: [...document.querySelectorAll('.ov-tip > summary')].filter(shown).length, wider: document.documentElement.scrollWidth - document.documentElement.clientWidth };
    };
    assert.deepEqual(await inPage(browser, url, { width: 390, scheme: 'light', motion: 'reduce' }, seen), { line: '1 of 4 steps done', signs: 0, wider: 0 });
    assert.deepEqual(await inPage(browser, url, { width: 1440, scheme: 'light', motion: 'reduce' }, seen), { line: null, signs: STEPS.length, wider: 0 });
  });

  test('a real overlay obstructs the bubble', async () => {
    if (lookup.error) throw lookup.error;
    const url = await overviewFile();
    const blocked = await withPage(browser, url, { width: 800 }, ({ evaluate }) => evaluate(`(() => {
      const cover = document.createElement('div');
      cover.className = 'obstruction';
      cover.style = 'position:fixed;inset:0;z-index:2147483647;background:black';
      document.body.append(cover);
      return (${lastBubble})('light');
    })()`));
    assert.match(blocked.covered[0], /under div\.obstruction/);
  });

  test('resting the mouse on a step shows its bubble, leaving hides it, and after a click it stays open', async () => {
    if (lookup.error) throw lookup.error;
    const url = await overviewFile();
    const features = [{ name: 'prefers-color-scheme', value: 'light' }, { name: 'prefers-reduced-motion', value: 'reduce' }];
    const seen = await withPage(browser, url, { width: 1440, features, preload: HELD_TIMERS }, async ({ sessionId, evaluate }) => {
      const at = await evaluate(`(${spots})()`);
      const mouse = (type, p, extra = {}) => browser.send('Input.dispatchMouseEvent', { type, x: p.x, y: p.y, ...extra }, sessionId);
      const state = () => evaluate(`(${tipState})()`);
      const out = { awayClear: at.awayClear };
      await mouse('mouseMoved', at.dot);
      out.pointed = await state();
      const box = await evaluate(`(() => { const b = document.querySelectorAll('.ov-tip-box')[1].getBoundingClientRect(); return { x: Math.round(b.left + b.width / 2), y: Math.round(b.top + b.height / 2) }; })()`);
      await mouse('mouseMoved', box);
      out.onBox = await state();
      await mouse('mouseMoved', at.away);
      out.left = await state();
      await mouse('mouseMoved', at.dot);
      await state();
      for (const type of ['mousePressed', 'mouseReleased']) await mouse(type, at.dot, { button: 'left', clickCount: 1 });
      await mouse('mouseMoved', at.away);
      out.clicked = await state();
      return out;
    });
    assert.ok(seen.awayClear, 'the point the mouse leaves to is away from every step');
    assert.deepEqual(seen.pointed, { open: true, shown: true, opened: 1 }, 'resting on the dot shows its bubble, and only that one');
    assert.deepEqual(seen.onBox, { open: true, shown: true, opened: 1 }, 'moving from the dot onto its bubble keeps it open');
    assert.deepEqual(seen.left, { open: false, shown: false, opened: 0 }, 'leaving the dot hides it');
    assert.deepEqual(seen.clicked, { open: true, shown: true, opened: 1 }, 'a click keeps it open with the mouse away');
  });
});
