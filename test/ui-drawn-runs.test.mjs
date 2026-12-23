// DH-2219: the hb ui pages that show runs, drawn in a real headless browser at 1440 and 390 px in light and dark and checked
// with the rules of test/ui-drawn.test.mjs (hb ui inspect's and the helper's own four). The page serves the run fixture of
// test/ui-run-detail-helpers.mjs, whose failed run logs a long one-line command and whose cancelled run's problem opens
// with an unbreakable checks key (the DH-1739 fault), against a stub console: no network, no real Archon and no model call.
// Without a browser the drawn cases are skipped with the lookup's reason. DH-2760: "the failed attempts of the Overview fit
// their panel in a window 1280 px wide, so no reason is cut off" measures that list with a long outcome.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test, { after, before, describe } from 'node:test';
import { statePath } from '../src/names.mjs';
import { drawn, findBrowser, inPage, openBrowser } from './ui-drawn-browser.mjs';
import { ID, detailFixture } from './ui-run-detail-helpers.mjs';
import { T0, iso } from './ui-workflow-helpers.mjs';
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
  ['Overview', '/p/shop/overview'],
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

  test('the failed attempts of the Overview fit their panel in a window 1280 px wide, so no reason is cut off', async () => {
    // It shares the failed run's record, which fills its Step and Started cells.
    const run = ID(10), cause = 'the acceptance criteria changed while the run was building, so its result would not have counted for the task';
    fs.appendFileSync(statePath(f.dir, 'runs.jsonl'), [
      { launch: 'l10', run, workflow: 'hornbook-task', task: 'DH-1' },
      { run, workflow: 'hornbook-task', task: 'DH-1', verdict: 'failed', cause, cancelledBy: 'claude:shop-coordinator', at: iso(600000), artifacts: f.failed.art },
    ].map((row) => `${JSON.stringify(row)}\n`).join(''));
    const list = await inPage(browser, new URL('/p/shop/overview', f.url).toString(), { width: 1280, scheme: 'light' }, () => {
      const table = document.querySelector('tr.ov-failed').closest('table'), panel = table.parentElement;
      const hides = (el) => getComputedStyle(el).overflowX !== 'visible' && el.scrollWidth > el.clientWidth + 1;
      return { columns: table.querySelectorAll('th').length, needs: panel.scrollWidth, has: panel.clientWidth, text: table.innerText.replace(/\s+/g, ' '),
        cut: [...table.querySelectorAll('td, td *')].filter((el) => el.checkVisibility() && hides(el)).map((el) => el.textContent) };
    });
    assert.equal(list.columns, 6);
    assert.ok(list.text.includes('Stopped on purpose · claude:shop-coordinator') && list.text.includes(cause), `the added attempt is drawn: ${list.text}`);
    assert.ok(list.needs <= list.has, `the failed attempts need ${list.needs} px in a panel of ${list.has} px`);
    assert.deepEqual(list.cut, [], 'every cell shows its whole text');
  });
});
