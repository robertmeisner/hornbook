// DH-1937: a step's open bubble on the Overview, drawn in a real headless browser with motion allowed, in Light, Dark and
// Green at 1440 and 390 px. The last step's bubble hangs below the Running now panel, and no later panel may paint over
// it: in Light and Dark every panel runs the shared reveal animation, so each is its own stacking context. The page is
// the Overview over a fixture project with an installed definition and a fake run list; no network, console or Archon.
// Without a browser the drawn case is skipped with the lookup's reason.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import test, { after, before, describe } from 'node:test';
import { findBrowser, inPage, openBrowser } from './ui-drawn-browser.mjs';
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
  const ctx = { now: T0 + 10 * MIN, ownRuns: async () => ({ runs: [run] }) };
  const read = async (p, args) => (args?.[0] === 'history' ? { history: [] } : { tasks: [{ id: 'DH-1', title: 'Task 1' }] });
  const body = await OVERVIEW_VIEW.route({ project, parts: ['overview'], query: new URLSearchParams(), ctx, projects: [project], read, metrics: async () => { throw new Error('no metrics read expected'); } });
  const page = path.join(TEST_TMP, 'overview.html');
  fs.writeFileSync(page, shell([project], project, 'overview', body, { views: [OVERVIEW_VIEW], pagePort: 0, running: 1 }));
  return pathToFileURL(page).href;
}

// Runs in the drawn page: sets the theme, opens the last step's bubble, scrolls it to the window's middle and returns
// whether it reaches below its panel, each point of it that another element covers, and whether the top bar stays over
// that panel when it is scrolled under the bar.
function lastBubble(theme) {
  const frame = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  document.documentElement.dataset.theme = theme;
  const tips = [...document.querySelectorAll('.ov-tip')];
  const tip = tips.at(-1), box = tip.querySelector('.ov-tip-box');
  tip.open = true;
  return frame().then(() => { box.scrollIntoView({ block: 'center' }); return frame(); }).then(() => {
    const r = box.getBoundingClientRect(), panel = tip.closest('.panel').getBoundingClientRect();
    const covered = [];
    for (let y = r.top + 4; y < r.bottom - 2; y += 8) for (const x of [r.left + 6, (r.left + r.right) / 2, r.right - 6]) {
      const at = document.elementFromPoint(x, y);
      if (!box.contains(at)) covered.push(`${Math.round(x)},${Math.round(y)} under ${at?.localName}.${[...(at?.classList ?? [])].join('.')} in ${at?.closest('.panel')?.className ?? 'no panel'}`);
    }
    const seen = { steps: tips.length, open: tip.open, below: Math.round(r.bottom - panel.bottom), covered };
    // The open bubble's panel scrolled under the sticky top bar stays under it; a spacer lets the page scroll that far.
    const bar = document.querySelector('.topbar'), b = bar.getBoundingClientRect();
    document.querySelector('.main').append(Object.assign(document.createElement('div'), { style: 'height:200vh' }));
    scrollBy(0, tip.closest('.panel').getBoundingClientRect().top + 40 - b.bottom);
    return frame().then(() => ({ ...seen, barOnTop: bar.contains(document.elementFromPoint(b.left + 8, (b.top + b.bottom) / 2)) }));
  });
}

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
    for (const width of [1440, 390]) for (const theme of ['light', 'dark', 'green']) {
      const seen = await inPage(browser, url, { width, scheme: theme === 'light' ? 'light' : 'dark', motion: 'no-preference' }, lastBubble, theme);
      assert.equal(seen.steps, STEPS.length, `${width} ${theme}: the track shows every step`);
      assert.ok(seen.open, `${width} ${theme}: the bubble opened`);
      assert.ok(seen.below > 0, `${width} ${theme}: the bubble reaches ${seen.below} px below its panel, so a later panel could cover it`);
      assert.ok(seen.barOnTop, `${width} ${theme}: the top bar stays over the panel scrolled under it`);
      if (seen.covered.length) failures.push(`${width} ${theme}: ${seen.covered.length} points covered, first ${seen.covered[0]}`);
    }
    assert.deepEqual(failures, [], 'no later panel paints over an open bubble');
  });
});
