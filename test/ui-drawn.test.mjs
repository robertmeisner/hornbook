// DH-1661: every hb ui view drawn in a real headless browser at 390 and 1440 px, in light and dark, and checked in the
// drawn page against (DH-1977) the rules of `hb ui inspect` (src/ui-inspect.mjs: sideways-scroll, cut-off, overlap,
// covered and broken-word) and four of its own: visible text is drawn under 12 px, a visible element with text ends past
// the window's edge outside any box that scrolls sideways, (DH-1981) the view's title is less than 8 px above the next
// visible thing under it, or (DH-1985) a line of text outside tables, code and drawings is less than 8 px above the top
// border of a box under it. The page is a real one over a fixture project
// with long titles and many rows; the console is a fake child process and the metrics and doctor readers are injected,
// so no network or real Archon is used. Without a browser the drawn cases are skipped with the lookup's reason.
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import { closeServer } from './ui-server-cleanup.mjs';
import path from 'node:path';
import test, { after, before, describe } from 'node:test';
import { makeReady, refine, setup, snapshot, task } from './backlog-helpers.mjs';
import { drawn, findBrowser, openBrowser } from './ui-drawn-browser.mjs';
import { bigLedger, boxFor, install, optionsFor, output, readPage, readyUrl, startUi } from './ui-page-helpers.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { statePath } from '../src/names.mjs';
import { openUi } from '../src/ui.mjs';
import { withPage } from '../src/ui-inspect.mjs';
import { runScript } from '../src/ui-reads.mjs';
import { writeJson } from '../src/util.mjs';
import { REGISTERED } from '../src/ui-views.mjs';

const WIDTHS = [1440, 390];
const SCHEMES = ['light', 'dark'];

// Defects a current view has that a small style change in that view cannot mend: { view, rule, reason }, each listed for a
// follow-up task. Empty while every view passes.
const EXCEPTIONS = [];

// Every view in the page's route table at its address; Tasks is drawn as its board, its list and one task's detail beside the
// board. DH-2344: the Links layout the page opens on is a diagram a person pans and zooms, whose 11 px card text and
// off-window columns are its design, so these rules leave it out.
const ROUTES = REGISTERED.flatMap(({ id, label }) => (id === 'tasks'
  ? [['Tasks board', '/p/shop/tasks?layout=board'], ['Tasks list', '/p/shop/tasks?layout=list'], ["One task's detail", '/p/shop/task/DH-1?layout=board']]
  : [[label, `/p/shop/${id}`]]));

const LONG = 'keep every read-only page of the selected project small, fast to open and easy to read for a person on a phone or a wide window';
// DH-2219: a path-like run of letters and digits with no space, hyphen, slash or dot, so the browser has no place to break it.
const UNBROKEN = 'NodeModulesHornbookDrawnPathSegment'.repeat(3);
// DH-1 waits on a question, DH-2 is READY and claimed, DH-3 READY and DH-4 an idea; every title and description is long,
// and DH-1's title and its note each hold the unbreakable run.
const fixture = () => snapshot('ui-drawn-shop', () => {
  const p = setup(0);
  for (let i = 1; i <= 4; i += 1) task(p.project, ['new', `Drawn task ${i}: ${LONG}${i === 1 ? ` ${UNBROKEN}` : ''}`], { as: 'claude:coord' });
  for (const id of ['DH-1', 'DH-2', 'DH-3']) refine(p.project, id, 'claude:coord', { description: `${id} should ${LONG}. `.repeat(6) });
  makeReady(p.project, 'DH-2');
  makeReady(p.project, 'DH-3');
  task(p.project, ['claim', 'DH-2'], { as: 'codex:dh-worker-with-a-long-name' });
  task(p.project, ['lesson', `A long note: ${LONG} ${UNBROKEN}`, '--task', 'DH-1'], { as: 'claude:coord' });
  return p;
});

// Every list read also carries the 1,300 synthetic tasks with long titles, so the board and the list draw many rows.
const manyRows = (project, args, opts) => runScript(project, args, opts).then((answer) => (args[0] !== 'list' || !Array.isArray(answer?.tasks) ? answer : {
  ...answer, tasks: [...answer.tasks, ...bigLedger().filter((row) => !answer.tasks.some((own) => own.id === row.id))],
}));

// The hb metrics reports the Metrics view reads: two cohorts with a few measures, and a provider comparison.
const OPUS = 'hornbook-task.review=claude/claude-opus-5-5 high';
const SONNET = 'hornbook-task.review=claude/claude-sonnet-5-5 medium';
const MEASURES = {
  'quality.first_pass_builds': { name: 'First-pass build rate', definition: 'Builds that passed review the first time', unit: 'rate', source: 'runs.jsonl', observed: 'run' },
  'step.usd': { name: 'USD by workflow step', definition: 'Cost of a step', unit: 'USD', source: 'run-record.json tokens.nodes', observed: 'step' },
  'timing.suite.ms': { name: 'Check execution time', definition: 'Time the checks ran', unit: 'ms', source: 'timing.jsonl and checks.json', observed: 'run' },
};
const row = (measureId, cohort, value) => ({ measureId, dimensions: {}, value, sampleSize: 4, eligibleCount: 4, sourceCoverage: 'complete', cohort });
const steps = (model, effort, cls) => [{ step: 'review', provider: 'claude', model, class: cls, effort }];
const window = (since, until, rows) => ({ since, until, rows });
// DH-2884: builds that did not pass at first, for three reasons, so the fold under the tiles has its longest line.
const MISSED = [
  { verdict: 'passed', nodes: { 'review-r1': 'completed', 'review-r2': 'completed' } },
  { verdict: 'blocked', failedChecks: ['test'], nodes: {} },
  { verdict: 'blocked', problems: ['review not started: a question is open'], nodes: { 'implement-result': 'failed' } },
].map((record, i) => ({ run: `0000000${i}-0000-4000-8000-000000000001`, workflow: 'hornbook-task', ...record }));
function withMissed(dir) {
  const rows = MISSED.map(({ run, workflow, verdict }) => ({ run, workflow, task: 'DH-3', verdict, at: '2026-11-28T10:00:00.000Z', artifacts: path.join(dir, 'artifacts', run) }));
  for (const [i, { artifacts }] of rows.entries()) writeJson(path.join(artifacts, 'run-record.json'), MISSED[i]);
  fs.writeFileSync(statePath(dir, 'runs.jsonl'), rows.map((r) => `${JSON.stringify(r)}\n`).join(''));
  return dir;
}
const report = () => ({
  schemaVersion: 2, measures: MEASURES,
  projects: [{
    project: '/p', coverage: { journal: { status: 'readable', invalid: 0 }, ledger: { status: 'readable', commits: 9 } },
    cohorts: [{ key: OPUS, workflow: 'hornbook-task', steps: steps('claude-opus-5-5', 'high', 'frontier') }, { key: SONNET, workflow: 'hornbook-task', steps: steps('claude-sonnet-5-5', 'medium', 'mid') }],
    cohortChange: { onlyCurrent: [], onlyPrevious: [] },
    current: {
      ...window('2026-11-24T00:00:00.000Z', '2026-12-01T00:00:00.000Z', [row('runs.count', OPUS, 6), { ...row('quality.first_pass_builds', OPUS, 0.5), sampleSize: 3, eligibleCount: 6 }, row('step.usd', OPUS, 12.5), row('timing.suite.ms', 'none', 61000)]),
      rollups: { runs: MISSED.map(({ run, workflow }) => ({ run, workflow, task: 'DH-3', cohort: OPUS })) },
    },
    previous: window('2026-11-17T00:00:00.000Z', '2026-11-24T00:00:00.000Z', [row('quality.first_pass_builds', OPUS, 0.75)]),
  }],
});
const column = (name, base) => ({
  column: name, cohorts: [name], runs: 5, tasks: ['DH-1', 'DH-2'],
  firstPass: { value: base, sampleSize: 5 }, reviewRounds: { value: 2, sampleSize: 5 }, blockerFindings: { value: 3, sampleSize: 2 }, rework: { value: null, sampleSize: 2 },
  usd: { step: { value: 1.25 + base, sampleSize: 5 }, run: { value: 9.5, sampleSize: 5 } },
  tokens: { step: { input: { value: 1000, sampleSize: 5 }, cacheRead: { value: 400, sampleSize: 5 }, output: { value: 80, sampleSize: 5 } }, run: { input: { value: 5000, sampleSize: 5 }, cacheRead: { value: 2000, sampleSize: 5 }, output: { value: 600, sampleSize: 5 } } },
  wallMs: { value: 120000 + base * 1000, sampleSize: 5 },
});
const metrics = async (project, args) => (!args.includes('--view') ? report() : {
  schemaVersion: 2, crossCohort: true, view: 'provider', step: 'hornbook-task.implement',
  projects: [{ project: '/p', coverage: {}, since: '2026-11-24T00:00:00.000Z', until: '2026-12-01T00:00:00.000Z', columns: [column(OPUS, 0.5), column(SONNET, 0.25)], excluded: { unknownRuns: 1, outsideRuns: 2, unknownTasks: 0, mixedTasks: 3 } }],
});

// The doctor report Setup reads: the active release, components with long states and one account at its limit.
const doctor = async () => ({
  project: '/x/shop', active: 'rel-1', previous: null, versions: { hb: '0.17.2' },
  components: [
    { id: 'archon', installed: true, authenticated: 'codex false, claude true (/home/a-person-with-a-long-name/.claude-work)', active: 'n/a' },
    { id: 'rtk', installed: true, authenticated: 'n/a', active: 'claude: hook current 1.3.0, codex: hook installed, pi: hook installed' },
  ],
  quota: { rows: [{ account: 'claude', window: 'five_hour', reset: '2026-12-01T18:00:00.000Z', atLimit: true, usedPercent: null, remainingPercent: 0, observedAt: '2026-12-01T13:00:00.000Z' }] },
  warnings: [],
});

// One browser and one page for the file. A missing browser skips the drawn cases with its reason; a HB_TEST_UI_BROWSER
// that names no file fails them.
let lookup;
try { lookup = findBrowser(); } catch (e) { lookup = { error: e }; }
const skip = lookup.reason ?? false;
let browser = null;
let page = null;
// Draws url at both widths in both schemes and returns each defect as `<view> <width> <scheme> <rule>: <selector> <detail>`.
const draw = (view, url) => { if (lookup.error) throw lookup.error; return drawn(browser, view, url, { widths: WIDTHS, schemes: SCHEMES }); };

// The suite's own hooks end the page and the browser when its cases end, failed ones included, before the file's
// leak check runs.
describe('every view, drawn', { skip }, () => {
  before(async () => {
    if (!lookup.binary) return;
    browser = await openBrowser(lookup.binary);
    const out = output();
    const signals = new EventEmitter();
    const options = optionsFor(boxFor('drawn'), out, { signals, extra: { taskRead: manyRows, metrics, setup: { doctor, env: {} } } });
    const done = openUi([withMissed(install(fixture(), { name: 'shop' }))], options);
    done.catch((e) => { out.failed = e; });
    page = { signals, done, url: await readyUrl(out) };
    // The reports and the run records are read behind the page; the drawn page has them all.
    const metricsAt = new URL('/p/shop/metrics', page.url).toString();
    for (let tries = 0; !(await readPage(metricsAt)).includes('did not pass at first: '); tries += 1) assert.ok(tries < 2000, 'Metrics fills in its fold of builds');
  });
  after(async () => {
    if (page) { page.signals.emit('SIGTERM'); await page.done.catch(() => {}); }
    await browser?.close();
  });

  for (const [view, address] of ROUTES) {
    test(`${view} is drawn at 1440 and 390 px in light and dark without a sideways scroll, cut-off, overlapping or broken words, a covered bubble, small text, a column off-screen, a cramped title or a line cramped above a box`, async () => {
      const found = await draw(view, new URL(address, page.url).toString());
      const open = found.filter((d) => !EXCEPTIONS.some((x) => x.view === view && x.rule === d.rule));
      assert.deepEqual(open.map((d) => d.line), [], `${view} breaks the drawn-page rules`);
    });
  }

  // DH-1951: below 760 px the Updated label hangs under the top bar; with the newer-release banner shown it sits clear of
  // the banner in Light, Dark and Green. The banner page is its own hb ui with an injected clock past the release reuse.
  test('on a 390 px page with the release banner the Updated label and the banner do not overlap, in every theme', async (t) => {
    const clock = { at: Date.parse('2026-12-11T23:39:00.000Z') };
    const out = output();
    const signals = new EventEmitter();
    const dir = install(fixture(), { name: 'shop' });
    startUi(t, [dir], optionsFor(boxFor('drawn-banner'), out, { signals, extra: { now: () => new Date(clock.at), metrics, setup: { doctor, env: {} } } }));
    const url = new URL('/p/shop/workflows', await readyUrl(out)).toString();
    writeJson(statePath(dir, 'releases', 'rel-2', 'release.json'), { id: 'rel-2', tools: {} });
    writeJson(statePath(dir, 'active.json'), { release: 'rel-2', content: 'rel-2-content', history: [] });
    clock.at += 6000;
    const boxes = () => Object.fromEntries(['live-status', 'release-banner'].map((id) => {
      const el = document.getElementById(id);
      if (!el) return [id, null];
      el.classList.remove('live-fine'); // as it stands while the page is paused (DH-2898)
      const b = el.getBoundingClientRect();
      return [id, { top: b.top, bottom: b.bottom, left: b.left, right: b.right }];
    }));
    for (const theme of ['light', 'dark', 'green']) {
      const preload = `try{localStorage.setItem('hb-theme',${JSON.stringify(theme)})}catch(e){}`;
      const features = [{ name: 'prefers-color-scheme', value: theme === 'dark' ? 'dark' : 'light' }, { name: 'prefers-reduced-motion', value: 'reduce' }];
      const got = await withPage(browser, url, { width: 390, features, preload }, ({ evaluate }) => evaluate(`(${boxes})()`));
      const label = got['live-status'];
      const banner = got['release-banner'];
      assert.ok(label && banner, `${theme}: the page draws the Updated label and the release banner`);
      const apart = label.bottom <= banner.top || banner.bottom <= label.top || label.right <= banner.left || banner.right <= label.left;
      assert.ok(apart, `${theme}: the Updated label ${JSON.stringify(label)} is clear of the release banner ${JSON.stringify(banner)}`);
    }
  });

  test('a planted page that breaks every rule is reported for each rule, naming its view, width, theme and element', async (t) => {
    const planted = `<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"></head><body style="margin:0">
  <h1 style="margin:0">Planted title</h1><p id="under" style="margin:0">A line set right under the title</p>
  <div id="wide-row" style="width:2000px;height:20px"></div><p id="small" style="font-size:10px">Ten pixel words</p>
  <svg width="100" height="40" viewBox="0 0 400 160"><text id="tiny" x="0" y="100" font-size="12">Scaled to three pixels</text></svg>
  <div id="column" style="position:absolute;top:200px;left:calc(100vw - 40px);width:200px">A column past the right edge</div>
  <div style="overflow-x:auto;width:200px"><div id="scrolled" style="width:600px">A wide row in a box that scrolls sideways</div></div>
  <p id="above" style="margin:0">A line 2 px above a box</p><div id="boxed" style="margin-top:2px;height:20px;border:1px solid"></div>
  <details><summary>Folded</summary><p id="folded" style="font-size:8px">Closed text</p></details>
  <p id="first">First line of text</p><p id="second" style="margin-top:-1.6em">Second line drawn over it</p>
  <p id="beside" style="margin:0">A line 2 px above a floating panel</p><div style="position:relative"><p id="hidden" style="margin:2px 0 0">Words a floating panel hides</p>
  <div id="sheet" style="position:absolute;top:2px;left:0;width:300px;border:1px solid;background:#fff;color:#000">A floating panel over them</div></div>
  <div id="cut" style="width:100px;overflow:hidden;white-space:nowrap">Words that run on past the edge of their box</div>
  <div id="narrow" style="width:90px;overflow-wrap:anywhere">IMPLEMENTING</div></body></html>`;
    const server = http.createServer((req, res) => { res.setHeader('content-type', 'text/html; charset=utf-8'); res.end(planted); });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    t.after(() => closeServer(server));
    const found = await draw('planted', `http://127.0.0.1:${server.address().port}/`);
    for (const width of WIDTHS) for (const scheme of SCHEMES) {
      const at = (rule, element) => found.filter((d) => d.line.startsWith(`planted ${width} ${scheme} ${rule}: `) && d.selector.endsWith(element));
      assert.equal(at('sideways-scroll', 'html').length, 1, `${width} ${scheme}: the 2000 px row scrolls the page sideways`);
      assert.equal(at('small-text', 'p#small').length, 1, `${width} ${scheme}: the 10 px text`);
      assert.equal(at('small-text', 'text#tiny').length, 1, `${width} ${scheme}: the SVG text scaled to 3 px`);
      assert.equal(at('off-screen', 'div#column').length, 1, `${width} ${scheme}: the column past the right edge`);
      assert.equal(at('title-gap', 'p#under').length, 1, `${width} ${scheme}: the line set right under the title`);
      assert.equal(at('text-gap', 'p#above').length, 1, `${width} ${scheme}: the line 2 px above a box`);
      // DH-1977: the rules of hb ui inspect.
      assert.equal(at('cut-off', 'div#column').length, 1, `${width} ${scheme}: the column's text past the right edge`);
      assert.equal(at('cut-off', 'div#cut').length, 1, `${width} ${scheme}: the words a box hides without an ellipsis`);
      assert.equal(at('overlap', 'p#first').length, 1, `${width} ${scheme}: the two lines drawn over each other`);
      assert.equal(at('broken-word', 'div#narrow').length, 1, `${width} ${scheme}: the word broken over two lines`);
    }
    assert.equal(found.length, 40, `only the planted defects are reported, not the row in its scroll box, the folded text or the page under a floating panel (DH-2345):\n${found.map((d) => d.line).join('\n')}`);
  });
});

test('a browser the helper started is ended by its own process id and its profile folder is removed', { skip }, async () => {
  if (lookup.error) throw lookup.error;
  const own = await openBrowser(lookup.binary);
  assert.ok(fs.existsSync(own.profile), 'the profile is under the test temp folder while it runs');
  await own.close();
  assert.throws(() => process.kill(own.pid, 0), { code: 'ESRCH' }, 'the browser process is gone');
  assert.equal(fs.existsSync(own.profile), false, 'the profile folder is removed');
});

test('the browser lookup finds none, with a reason, on a machine without one, and throws when HB_TEST_UI_BROWSER names a missing file', () => {
  const empty = fs.mkdtempSync(path.join(TEST_TMP, 'ui-drawn-empty-'));
  const none = findBrowser({ PATH: empty, HB_TEST_REAL_HOME: empty });
  assert.equal(none.binary, null);
  assert.match(none.reason, /^none found: .*HB_TEST_UI_BROWSER.*chromium_headless_shell-\*/);
  const missing = path.join(empty, 'no-such-browser');
  assert.throws(() => findBrowser({ PATH: empty, HB_TEST_REAL_HOME: empty, HB_TEST_UI_BROWSER: missing }), (e) => e.message.includes(missing));
});
