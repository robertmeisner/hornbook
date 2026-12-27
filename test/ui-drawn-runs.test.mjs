// DH-2219: the hb ui pages that show runs, drawn in a real headless browser at 1440 and 390 px in light and dark and checked
// with the rules of test/ui-drawn.test.mjs (hb ui inspect's and the helper's own four). The page serves the run fixture of
// test/ui-run-detail-helpers.mjs, whose failed run logs a long one-line command and whose cancelled run's problem opens
// with an unbreakable checks key (the DH-1739 fault), against a stub console: no network, no real Archon and no model call.
// Without a browser the drawn cases are skipped with the lookup's reason. DH-2760: "the failed runs of Workflows fit
// their panel in a window 1280 px wide, so no reason is cut off" measures that list with a long outcome. DH-2743: a step
// name in the lists of running work stays in whole words, on a page of its own project, and the tables of a run page show
// each fact on a narrow window without a sideways scroll.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test, { after, before, describe } from 'node:test';
import { statePath } from '../src/names.mjs';
import { drawn, findBrowser, inPage, openBrowser } from './ui-drawn-browser.mjs';
import { refine, setup } from './backlog-helpers.mjs';
import { readyUrl, startUi } from './ui-page-helpers.mjs';
import { ID, detailFixture } from './ui-run-detail-helpers.mjs';
import { EventEmitter, MIN, T0, box, install, iso, optionsFor, output, runObject, writeJournal } from './ui-workflow-helpers.mjs';
// Named here, not only through the helper, so the changed tier selects this file whenever a view module changes (DH-1501).
import '../src/ui.mjs';

// Defects a current page has that a small style change in its view cannot mend: { view, rule, reason }, each listed for a
// follow-up task. Empty while every page passes.
const EXCEPTIONS = [];

const PAGES = [
  ['Workflows list', '/p/shop/workflows'],
  ['Main run page', `/p/shop/workflows/run/${ID(1)}`],
  ['Failed run page', `/p/shop/workflows/run/${ID(6)}`],
  ['Cancelled run page', `/p/shop/workflows/run/${ID(7)}`],
  ['Paused run page', `/p/shop/workflows/run/${ID(8)}`],
  ['Finished run page', `/p/shop/workflows/run/${ID(9)}`],
  ['fixture-build definition page', '/p/shop/workflows/def/fixture-build'],
  ['Workflows, its failed runs', '/p/shop/workflows?ended=failed'],
];

// One browser and one page for the file. A missing browser skips the drawn cases with its reason; a HB_TEST_UI_BROWSER
// that names no file fails them.
let lookup;
try { lookup = findBrowser(); } catch (e) { lookup = { error: e }; }
const skip = lookup.reason ?? false;
let browser = null;
let f = null;

// The hooks sit in the suite, so they end the page and the browser before the file's leak check runs.
describe('the pages that show runs, drawn', { skip }, () => {
  before(async () => {
    if (lookup.error) throw lookup.error;
    browser = await openBrowser(lookup.binary);
    f = await detailFixture();
  });
  after(async () => {
    await f?.close();
    await browser?.close();
  });

  for (const [view, address] of PAGES) {
    test(`${view} is drawn at 1440 and 390 px in light and dark without breaking a drawn-page rule`, async () => {
      const found = await drawn(browser, view, new URL(address, f.url).toString());
      const open = found.filter((d) => !EXCEPTIONS.some((x) => x.view === view && x.rule === d.rule));
      assert.deepEqual(open.map((d) => d.line), [], `${view} breaks the drawn-page rules`);
    });
  }

  test('the failed runs of Workflows fit their panel in a window 1280 px wide, so no reason is cut off', async () => {
    // It shares the failed run's record, which fills its Step and Started cells.
    const run = ID(10), cause = 'the acceptance criteria changed while the run was building, so its result would not have counted for the task';
    fs.appendFileSync(statePath(f.dir, 'runs.jsonl'), [
      { launch: 'l10', run, workflow: 'hornbook-task', task: 'DH-1' },
      { run, workflow: 'hornbook-task', task: 'DH-1', verdict: 'failed', cause, cancelledBy: 'claude:shop-coordinator', at: iso(600000), artifacts: f.failed.art },
    ].map((row) => `${JSON.stringify(row)}\n`).join(''));
    const list = await inPage(browser, new URL('/p/shop/workflows?ended=failed', f.url).toString(), { width: 1280, scheme: 'light' }, () => {
      const table = document.querySelector('tr.ov-failed').closest('table'), panel = table.parentElement;
      const hides = (el) => getComputedStyle(el).overflowX !== 'visible' && el.scrollWidth > el.clientWidth + 1;
      return { columns: table.querySelectorAll('th').length, needs: panel.scrollWidth, has: panel.clientWidth, text: table.innerText.replace(/\s+/g, ' '),
        cut: [...table.querySelectorAll('td, td *')].filter((el) => el.checkVisibility() && hides(el)).map((el) => el.textContent) };
    });
    assert.equal(list.columns, 6);
    assert.ok(list.text.includes('Cancelled · claude:shop-coordinator') && list.text.includes('Cancelled by claude:shop-coordinator after the step implement had failed: '), `the added attempt is drawn: ${list.text}`);
    assert.ok(list.needs <= list.has, `the failed attempts need ${list.needs} px in a panel of ${list.has} px`);
    assert.deepEqual(list.cut, [], 'every cell shows its whole text');
  });

  test('a step name breaks only after its hyphens in the list of running work, and the list fits its panel', async (t) => {
    const b = box('names'), p = setup(2);
    const titles = ['Every page of the shop shows its prices in the currency of the visitor', 'The nightly stock report names each article that runs short'];
    titles.forEach((title, i) => refine(p.project, `DH-${i + 1}`, 'claude:coord', { title }));
    const dir = install(p);
    // The page's script counts a running time by the real clock, so the fixture's times stand before now.
    const now = Date.now(), ago = (minutes) => iso(now - T0 - minutes * MIN);
    const running = (n, workflow, step) => ({ ...runObject({ id: ID(n), workflow, status: 'running', origin: fs.realpathSync(dir), codebase: { id: 'cb1' }, startedAt: now - T0 - 200 * MIN, message: `Backlog task DH-${n - 20} (version abc): ${titles[n - 21]}` }), current_step_name: step });
    const settled = (n, verdict, end) => ({ run: ID(n), task: 'DH-1', verdict, startedAt: ago(end + 25), completedAt: ago(end), at: ago(end), cost: 12.34, tokens: { input: 98765432, output: 1234567 } });
    writeJournal(dir, b, [{ run: ID(21), task: 'DH-1' }, { run: ID(22), task: 'DH-2', workflow: 'nightly-stock-report' },
      ...[900, 800, 700].map((end, i) => settled(23 + i, 'passed', end)), settled(26, 'interrupted', 600)]);
    const out = output();
    startUi(t, [dir], optionsFor(b, out, { signals: new EventEmitter(), port: 1, version: null, extra: { now: () => new Date(now),
      runList: async () => ({ runs: [running(21, 'hornbook-task', 'implement-iteration-1'), running(22, 'nightly-stock-report', 'independent-review')] }) } }));
    const url = await readyUrl(out);
    const problems = [];
    for (const view of ['workflows']) for (const width of [1280, 1366, 1440]) {
      const found = await inPage(browser, new URL(`/p/shop/${view}`, url).toString(), { width, scheme: 'light' }, () => {
        const steps = ['implement-iteration-1', 'independent-review'], bad = [];
        for (const step of steps) {
          const cell = [...document.querySelectorAll('table.run-list td.run-step')].find((c) => c.innerText.trim() === step);
          if (!cell) { bad.push(`${step} is not drawn`); continue; }
          // The words of the name, by the spaces and hyphens between them, and the lines each is drawn on.
          const text = [...cell.childNodes].find((n) => n.nodeType === 3);
          for (const m of text.data.matchAll(/[^\s-]+/g)) {
            const r = document.createRange();
            r.setStart(text, m.index);
            r.setEnd(text, m.index + m[0].length);
            if (new Set([...r.getClientRects()].map((x) => Math.round(x.top))).size > 1) bad.push(`"${m[0]}" of ${step} is broken`);
          }
          if (getComputedStyle(cell).overflowX !== 'visible' && cell.scrollWidth > cell.clientWidth) bad.push(`${step} is cut`);
        }
        for (const { parentElement: panel } of document.querySelectorAll('table.run-list')) if (panel.scrollWidth > panel.clientWidth) bad.push(`the list needs ${panel.scrollWidth} px in ${panel.clientWidth}`);
        return bad;
      });
      problems.push(...found.map((line) => `${view} ${width}: ${line}`));
    }
    assert.deepEqual(problems, []);
  });

  test('the bars of Where the time went share both edges, and the chosen filter of Workflows lies in the window', async () => {
    // A run of three lanes, whose times and shares are of different widths.
    const run = ID(33), took = { prepare: 9_000, build: 4_000_000, review: 62_000 }, steps = Object.keys(took);
    const file = path.join(f.dir, '.archon', 'workflows', 'hornbook', 'laned-build', 'laned-build.yaml'), art = path.join(f.ws, 'artifacts', 'runs', run);
    for (const folder of [path.dirname(file), art]) fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(file, `name: laned-build\nnodes:\n${steps.map((id, i) => `  - id: ${id}\n    # hb:lane ${['Prepare', 'Builder', 'Independent reviewer'][i]}\n${i ? `    depends_on: [${steps[i - 1]}]\n` : ''}    bash: |\n      true\n`).join('')}`);
    fs.writeFileSync(path.join(art, 'run-record.json'), JSON.stringify({ run, workflow: 'laned-build', status: 'completed', verdict: 'passed', startedAt: iso(0), completedAt: iso(4_100_000),
      nodes: Object.fromEntries(steps.map((id) => [id, 'completed'])), stepUsage: Object.fromEntries(steps.map((id) => [id, { durationMs: took[id] }])) }));
    fs.appendFileSync(statePath(f.dir, 'runs.jsonl'), [{ launch: 'l33', run, workflow: 'laned-build' }, { run, workflow: 'laned-build', verdict: 'passed', at: iso(4_100_000), artifacts: art }]
      .map((row) => `${JSON.stringify(row)}\n`).join(''));
    const wide = new URL(`/p/shop/workflows/run/${run}`, f.url).toString(), chosen = new URL('/p/shop/workflows?verdict=cancelled', f.url).toString();
    for (const width of [390, 1440]) {
      const bars = await inPage(browser, wide, { width, scheme: 'light' }, () => [...document.querySelectorAll('.lane-times .bar')].map((el) => {
        const r = el.getBoundingClientRect();
        return `${r.left.toFixed(1)} to ${r.right.toFixed(1)}`;
      }));
      const [left, right] = bars[0].split(' to ');
      assert.ok(right - left >= 80, `at ${width} px a bar is wide enough to compare: ${bars[0]}`);
      assert.equal(bars.length, 3, 'one bar for each lane');
      assert.equal(new Set(bars).size, 1, `at ${width} px the bars run from ${bars.join(', ')}`);
      const chips = await inPage(browser, chosen, { width, scheme: 'light' }, () => [...document.querySelectorAll('.fchip[aria-current]')].map((el) => {
        const r = el.getBoundingClientRect();
        return { name: el.textContent, inside: r.left >= 0 && r.right <= document.documentElement.clientWidth };
      }));
      assert.deepEqual(chips, [{ name: 'All', inside: true }, { name: 'Cancelled', inside: true }], `at ${width} px`);
    }
  });

  test('on a narrow window every table of a run page shows each fact with its name and nothing scrolls sideways', async () => {
    for (const width of [390, 768, 860, 1440]) {
      const problems = await inPage(browser, new URL(`/p/shop/workflows/run/${ID(1)}`, f.url).toString(), { width, scheme: 'light' }, (narrow) => {
        const bad = [], page = document.documentElement;
        for (const d of document.querySelectorAll('details')) d.open = true;
        if (page.scrollWidth > page.clientWidth) bad.push(`the page is ${page.scrollWidth} px wide`);
        for (const el of document.querySelectorAll('.run-detail')) if (el.scrollWidth > el.clientWidth) bad.push(`the section ${el.id || el.querySelector('h2')?.textContent} holds ${el.scrollWidth} px in ${el.clientWidth} px`);
        const tables = [...document.querySelectorAll('.run-detail table')];
        for (const kind of ['detail-steps', 'detail-tools', 'detail-components', 'detail-artifacts']) if (!tables.some((x) => x.classList.contains(kind))) bad.push(`no table ${kind}`);
        for (const table of tables) {
          const heads = [...table.querySelectorAll('thead th')], names = heads.map((h) => h.textContent);
          if (heads.some((h) => h.checkVisibility()) === narrow) bad.push(`the header row of ${table.className} is ${narrow ? 'shown' : 'hidden'}`);
          for (const row of table.querySelectorAll('tbody tr')) for (const [i, cell] of [...row.children].entries()) {
            const value = cell.textContent.trim(), at = `${names[i]} of ${row.children[0].textContent} in ${table.className}`;
            const empty = value === '' || value === '—';
            if (!empty && !cell.checkVisibility()) bad.push(`${at} is hidden`);
            if (narrow && empty && cell.checkVisibility()) bad.push(`${at} is drawn without a value`);
            const label = getComputedStyle(cell, '::before').content, named = !['none', 'normal'].includes(label);
            if (!narrow && named) bad.push(`${at} has the label ${label}`);
            if (narrow && !empty && cell.classList.contains('num') && !table.classList.contains('detail-artifacts') && !(named && label.includes(cell.dataset.label ?? '?') && cell.dataset.label === names[i])) bad.push(`${at} has no name`);
          }
        }
        const walk = document.createTreeWalker(document.querySelector('table.detail-steps'), NodeFilter.SHOW_TEXT), lines = [];
        for (let n = walk.nextNode(); n; n = walk.nextNode()) if (n.data.includes('claude-opus-5-5')) {
          const r = document.createRange();
          r.selectNodeContents(n);
          lines.push(new Set([...r.getClientRects()].map((x) => Math.round(x.top))).size);
        }
        if (lines.length !== 1 || lines[0] !== 1) bad.push(`the resolved model stands on ${lines} lines`);
        return bad;
      }, width < 1000);
      assert.deepEqual(problems, [], `at ${width} px`);
    }
  });
});
