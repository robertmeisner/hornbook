// DH-2932: the Workflows list, a run's page and the Overview say plainly how a run ended, from run journals and run
// records as `hb run --cancel` and a usage limit leave them; the picture of a silent check opens from the page of its run
// or landing; and the list gives a title its room. The first cases call the views in this process on fixture folders with
// a fixed clock, the others ask one page server (ui-runs-plain-shop.mjs), two of them in a headless browser, which are
// skipped with the lookup's reason where there is none. No network, no model and no Archon.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test, { after, before, describe } from 'node:test';
import { statePath } from '../src/names.mjs';
import { OVERVIEW_VIEW } from '../src/ui-overview.mjs';
import { WORKFLOWS_VIEW } from '../src/ui-workflows.mjs';
import { drawn, findBrowser, inPage, openBrowser } from './ui-drawn-browser.mjs';
import { noMetrics, noRuns } from './ui-page-helpers.mjs';
import { LINE_TITLE, LONG_TITLE, NOW_MS, PICTURE, shop } from './ui-runs-plain-shop.mjs';
import { MIN, T0, box, get, iso, page as read, writeJournal } from './ui-workflow-helpers.mjs';

const RUN = (n) => `${String(n).padStart(8, '0')}-0000-4000-8000-${String(n).padStart(12, '0')}`;
const text = (html) => html.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();

// ---- how a run ended ----

const LIMIT = "Loop iteration 1 failed: Loop 'implement' iteration 1 failed: the provider's usage or credit limit is used up until 2026-12-02 09:00: You've hit your weekly limit";
const LIMITED = { implement: 'failed', verify: 'failed', 'final-gate': 'failed' };
// hb writes a pause without a time; giving the run up adds the line of the cancel and no verdict (src/detach.mjs).
const PAUSED = { verdict: 'paused', at: null, recordExtra: { status: 'paused', nodes: { implement: 'completed', decide: 'running' } } };
const cancelLine = (n, by, min) => ({ run: RUN(n), cancelLaunch: `l-${RUN(n).slice(0, 6)}`, cancelledBy: by, at: iso(-min * MIN) });

// The project of `runs`, each { n, ... } a journal row of test/ui-workflow-helpers.mjs, with `lines` after them. Each run
// has its folder in an Archon workspace of the project, so its page may read it; `files` maps names in it to text.
const artifactsOf = (name, n) => path.join(process.env.ARCHON_HOME, 'hornbook-engines', '0.17.1', 'workspaces', 'o', name, 'artifacts', 'runs', RUN(n));
function projectOf(name, runs, lines = []) {
  const dir = box(name).root;
  writeJournal(dir, { root: dir }, runs.map(({ n, recordExtra, files = {}, ...r }) => {
    const artifacts = artifactsOf(name, n), run = RUN(n);
    fs.mkdirSync(artifacts, { recursive: true });
    for (const [file, body] of Object.entries({ 'run-record.json': JSON.stringify({ run, workflow: 'hornbook-task', verdict: r.verdict, ...recordExtra }), ...files })) fs.writeFileSync(path.join(artifacts, file), body);
    return { run, task: `DH-${n}`, record: false, rowExtra: { artifacts }, ...r };
  }));
  fs.appendFileSync(statePath(dir, 'runs.jsonl'), lines.map((l) => `${JSON.stringify(l)}\n`).join(''));
  return { key: 'shop', name: 'shop', ledger: 'abc123def4567890', needsYou: [], agentQueue: [], done: [], dir };
}
const route = (project, rest = [], query = '') => WORKFLOWS_VIEW.route({ project, parts: ['p', 'shop', 'workflows', ...rest], query: new URLSearchParams(query), ctx: { now: T0, ownRuns: noRuns } });
const listed = (html) => new Map([...html.matchAll(/<tr data-run="([^"]+)"[\s\S]*?<\/tr>/g)].map(([row, run]) => [run, text(/<td class="run-state">([\s\S]*?)<\/td>/.exec(row)?.[1] ?? row)]));
const badge = (html) => text(/<h1>([\s\S]*?)<\/h1>/.exec(html)[1]);
const why = (html) => text(/<dt>Why it stopped<\/dt><dd>([\s\S]*?)(?:<details|<\/dd>)/.exec(html)?.[1] ?? '');
const overview = (project) => OVERVIEW_VIEW.route({ project, parts: ['p', 'shop', 'overview'], ctx: { now: T0, ownRuns: noRuns }, projects: [project], read: async () => ({ tasks: [] }), metrics: noMetrics });

test('a run given up while it was paused reads Cancelled in the list, on its page and in the Overview', async () => {
  const project = projectOf('given-up', [{ n: 1, ...PAUSED }, { n: 2, ...PAUSED }, { n: 3, ...PAUSED }], [cancelLine(1, 'human:pat', 20), cancelLine(2, 'name not supplied', 30)]);
  const states = listed(await route(project));
  assert.match(states.get(RUN(1)), /Cancelled/, 'given up by a person with a name');
  assert.match(states.get(RUN(2)), /Cancelled/, 'given up without a name');
  assert.match(states.get(RUN(3)), /Paused/, 'one that still waits stays paused');
  assert.deepEqual([...listed(await route(project, [], 'verdict=cancelled')).keys()], [RUN(1), RUN(2)], 'the Cancelled filter finds them');
  assert.deepEqual([...listed(await route(project, [], 'verdict=paused')).keys()], [RUN(3)], 'the Paused filter leaves them out');
  const [named, nameless, waiting] = await Promise.all([1, 2, 3].map((n) => route(project, ['run', RUN(n)])));
  assert.match(badge(named), /Cancelled$/);
  assert.equal(why(named), 'Cancelled by human:pat.');
  assert.match(badge(nameless), /Cancelled$/);
  assert.equal(why(nameless), 'Cancelled; who did it was not recorded.');
  assert.match(badge(waiting), /Paused$/);
  const page = text(await overview(project));
  assert.match(page, /2 cancelled/);
  assert.match(page, /Cancelled · human:pat/);
});

test('a run that went on after the cancel line keeps the state it reached', async () => {
  const again = { launch: `l-${RUN(1).slice(0, 6)}`, run: RUN(1), workflow: 'hornbook-task', task: 'DH-1', recovery: 'resume', attempt: 1 };
  const passed = { run: RUN(1), workflow: 'hornbook-task', verdict: 'passed', attempt: 1, at: iso(-5 * MIN) };
  const project = projectOf('went-on', [{ n: 1, ...PAUSED }, { n: 2, ...PAUSED }], [again, cancelLine(1, 'human:pat', 20), passed]);
  assert.match(badge(await route(project, ['run', RUN(1)])), /Passed$/);
});

test('a run stopped at a usage limit without a name says it was stopped, and one that really failed still says so', async () => {
  const limited = (status) => ({ verdict: 'blocked', recordExtra: { status, nodes: LIMITED, nodeErrors: { implement: LIMIT }, problems: ['gate verify is failed'] } });
  const project = projectOf('limit-stop', [
    { n: 1, at: iso(-10 * MIN), ...limited('cancelled') },
    { n: 2, at: iso(-20 * MIN), ...limited('failed') },
    { n: 3, at: iso(-30 * MIN), verdict: 'blocked', recordExtra: { status: 'cancelled', nodes: LIMITED, nodeErrors: { implement: 'the unit tests failed' }, problems: ['gate verify is failed'] } },
  ]);
  const states = listed(await route(project));
  assert.match(states.get(RUN(1)), /Cancelled/, 'stopped while it waited for the limit');
  assert.match(states.get(RUN(2)), /Blocked/, 'ended by the limit itself');
  assert.match(states.get(RUN(3)), /Blocked/, 'a step really failed');
  const page = await route(project, ['run', RUN(1)]);
  assert.match(badge(page), /Cancelled$/);
  assert.match(why(page), /^Cancelled after the step implement had failed: /);
  assert.match(badge(await route(project, ['run', RUN(2)])), /Blocked$/);
  assert.match(text(await overview(project)), /1 cancelled/);
});

// ---- the served pages ----

describe('the pages as the panel serves them', () => {
  // The page and the browser end in the suite's own hook, before the file's leak check runs.
  const ends = [];
  let f;
  before(async () => { f = await shop({ after: (end) => ends.push(end) }); });
  after(async () => { for (const end of ends.reverse()) await end(); });
  const LIST = '/p/shop/workflows';
  const hrefOf = (html, words) => new RegExp(`<a[^>]* href="([^"]+)"[^>]*>${words}</a>`).exec(html)?.[1];

  test("a run's page opens the picture of its silent check with a click, and one from elsewhere stays plain text", async () => {
    const own = await read(f.url, `${LIST}/run/${RUN(3)}`), link = hrefOf(own, 'unit\\.log\\.quiet\\.txt');
    assert.ok(link, 'the sentence links the picture');
    assert.ok((await read(f.url, link)).includes(PICTURE), 'the panel answers with its text');
    const other = await read(f.url, `${LIST}/run/${RUN(4)}`);
    assert.match(text(other), /stood still for 900 s; picture .*unit\.log\.quiet\.txt/, 'the page names the picture');
    assert.equal(hrefOf(other, '[^<]*quiet\\.txt'), undefined, 'without a link');
    assert.notEqual((await get(new URL(link.replace(RUN(3), RUN(4)), f.url))).status, 200, 'the same address in the other run answers nothing');
  });

  test('a landing says what to do about a silent check and opens its picture, and one from elsewhere is not served', async () => {
    const own = await read(f.url, `${LIST}/landing/silent`);
    assert.match(text(own), /What to do If it was still working without printing, set a larger checkQuietSeconds in hornbook\.json, then run hb build --bump patch and hb apply ?; otherwise find what it waited for\./);
    assert.ok((await read(f.url, hrefOf(own, 'See what it was waiting for'))).includes(PICTURE), 'the panel answers with its text');
    const other = await read(f.url, `${LIST}/landing/elsewhere`);
    assert.match(text(other), /Picture: \S*elsewhere\S*unit\.log\.quiet\.txt/, 'the path as plain text');
    assert.equal(hrefOf(other, 'See what it was waiting for'), undefined);
    assert.equal((await get(new URL(`${LIST}/landing/elsewhere/picture`, f.url))).status, 404);
  });

  const { binary, reason } = findBrowser();
  describe('drawn', { skip: binary ? false : reason }, () => {
    let browser;
    before(async () => { browser = await openBrowser(binary); ends.push(() => browser.close()); });
    const at = (rel, width, fn, arg) => inPage(browser, new URL(rel, f.url).toString(), { width, scheme: 'light' }, fn, arg);

    test('the list gives a title its room beside a run with Results, and cuts nothing off at 1440, 1024 and 390 px', async () => {
      const look = () => {
        const box = document.querySelector('.runs-scroll'), titles = [...document.querySelectorAll('table.run-list .run-title')];
        return { sideways: [document.documentElement.scrollWidth - innerWidth, box.scrollWidth - box.clientWidth], results: document.querySelectorAll('.run-results').length,
          columns: [...document.querySelectorAll('table.run-list th')].map((th) => th.getBoundingClientRect().width),
          titles: titles.map((el) => ({ words: el.textContent, lines: Math.round(el.getBoundingClientRect().height / parseFloat(getComputedStyle(el).lineHeight)), cut: el.scrollWidth > el.clientWidth + 1 && getComputedStyle(el).overflowX !== 'visible' })) };
      };
      assert.deepEqual([LINE_TITLE.length, LONG_TITLE.length], [48, 80]);
      const wide = await at(LIST, 1440, look);
      assert.equal(wide.results, 1, 'one row has Results');
      assert.ok(wide.columns[0] >= 280, `the title's column is ${wide.columns[0]} px wide`);
      assert.equal(Math.max(...wide.columns), wide.columns[0], 'the widest of the list');
      const long = wide.titles.filter((x) => x.words === LONG_TITLE);
      assert.equal(long.length, 3);
      for (const x of long) assert.ok(x.lines <= 2, `a title of 80 letters takes ${x.lines} lines`);
      // DH-2937: with no run in progress there is no panel beside the list, and the title's column has about 400 px.
      const alone = await at(`${LIST}?verdict=blocked`, 1440, look);
      assert.ok(alone.columns[0] >= 380, `without the panel the title's column is ${alone.columns[0]} px wide`);
      assert.deepEqual(alone.titles.map((x) => [x.words, x.lines]), [[LONG_TITLE, 2], [LINE_TITLE, 1]], 'a title of 48 letters stands in one line');
      assert.ok(alone.sideways.every((px) => px <= 0), `without the panel: scrolls sideways by ${alone.sideways}`);
      for (const [width, seen] of [[1440, wide], [1024, await at(LIST, 1024, look)], [390, await at(LIST, 390, look)]]) {
        assert.ok(seen.sideways.every((px) => px <= 0), `${width} px: scrolls sideways by ${seen.sideways}`);
        assert.ok(seen.titles.every((x) => !x.cut), `${width} px: a title is cut off`);
      }
      const found = await drawn(browser, 'Workflows list', new URL(LIST, f.url).toString(), { widths: [1440, 1024, 390], schemes: ['light'] });
      assert.deepEqual(found.map((d) => d.line), []);
    });

    test('a time in When and Elapsed never breaks between a number and its unit', async () => {
      const look = async (ms) => {
        // The page's own clock counts by the real time, so the run is given a start `ms` before it.
        const clock = document.querySelector('.run-elapsed time.ticking');
        clock.setAttribute('datetime', new Date(Date.now() - ms).toISOString());
        for (let i = 0; i < 300 && !/^49\smin/.test(clock.textContent); i++) await new Promise(requestAnimationFrame);
        const parts = [];
        for (const cell of document.querySelectorAll('table.run-list :is(td.when, td.run-elapsed)')) {
          const texts = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT);
          while (texts.nextNode()) for (const m of texts.currentNode.data.matchAll(/\d+\s(?:s|min|h|d)\b/g)) {
            const range = document.createRange();
            range.setStart(texts.currentNode, m.index); range.setEnd(texts.currentNode, m.index + m[0].length);
            if (range.getClientRects().length) parts.push({ words: m[0].replace(/\s/, ' '), lines: new Set([...range.getClientRects()].map((r) => Math.round(r.top))).size });
          }
        }
        return { clock: clock.textContent.replace(/\s/g, ' '), over: document.querySelector('.run-elapsed .ov-over')?.textContent.replace(/\s/g, ' '), parts };
      };
      for (const width of [1440, 1024, 390]) {
        const seen = await at(LIST, width, look, NOW_MS);
        assert.match(seen.clock, /^49 min 4\d s$/, `${width} px: the clock`);
        assert.equal(seen.over, 'over usual by 2 min 40 s', `${width} px`);
        assert.ok(seen.parts.some((p) => p.words === '49 min') && seen.parts.length > 8, `${width} px: ${JSON.stringify(seen.parts)}`);
        assert.deepEqual(seen.parts.filter((p) => p.lines > 1), [], `${width} px: a unit stands alone on a line`);
      }
    });

    test('a long message shows that more follows until its end, on a phone and on a wide window', async () => {
      const look = async () => {
        const fold = [...document.querySelectorAll('details')].find((d) => d.querySelector('summary').textContent === 'Full message');
        fold.open = true;
        const box = fold.querySelector('.why-scroll'), line = box.querySelector('li');
        box.scrollIntoView({ block: 'center' });
        // The mark belongs to the list; the strip that covers it at the end belongs to the box.
        const seen = () => new Promise((done) => requestAnimationFrame(() => {
          const b = box.getBoundingClientRect(), under = document.elementFromPoint(b.left + b.width / 2, b.bottom - 8);
          done(under === box ? 'nothing' : getComputedStyle(under, '::after').content);
        }));
        const start = await seen(); box.scrollTop = 60; const middle = await seen(); box.scrollTop = box.scrollHeight; const end = await seen();
        const last = [...box.querySelectorAll('li')].at(-1).getBoundingClientRect().bottom;
        return { start, middle, end, whole: last <= box.getBoundingClientRect().bottom, share: line.getBoundingClientRect().width / box.clientWidth };
      };
      for (const width of [390, 1440]) {
        const { share, ...marks } = await at(`${LIST}/run/${RUN(3)}`, width, look);
        assert.deepEqual(marks, { start: '"More below ↓"', middle: '"More below ↓"', end: 'nothing', whole: true }, `${width} px`);
        assert.ok(share > 0.8, `${width} px: the message uses ${share} of its box`);
      }
    });
  });
});
