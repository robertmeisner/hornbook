// DH-2219: the hb ui pages that show runs, drawn in a real headless browser at 1440 and 390 px in light and dark and checked
// with the rules of test/ui-drawn.test.mjs (hb ui inspect's and the helper's own four). The page serves the run fixture of
// test/ui-run-detail-helpers.mjs, whose failed run logs a long one-line command and whose cancelled run's problem opens
// with an unbreakable checks key (the DH-1739 fault), against a stub console: no network, no real Archon and no model call.
// Without a browser the drawn cases are skipped with the lookup's reason.
import assert from 'node:assert/strict';
import test, { after, before, describe } from 'node:test';
import { drawn, findBrowser, openBrowser } from './ui-drawn-browser.mjs';
import { ID, detailFixture } from './ui-run-detail-helpers.mjs';
// The page and the views it draws here, named so the changed tier selects this file whenever one of them changes
// (DH-1501): it selects only a module's direct importers.
import '../src/ui.mjs';
import '../src/ui-overview.mjs';
import '../src/ui-run-detail.mjs';
import '../src/ui-workflows.mjs';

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
});
