// DH-2917: a click on a run in Workflows opens its step graph in a row of its own right under the run's row, a second
// click closes it, and every run in progress shows the Overview's strip of its steps. One page server on synthetic runs in
// scratch folders; the drawn cases use a headless browser and real clicks and keys. No model call and no real Archon.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { setup } from './backlog-helpers.mjs';
import { setEnv } from './archon-homes-fixture.mjs';
import { findBrowser, openBrowser } from './ui-drawn-browser.mjs';
import { withPage } from '../src/ui-inspect.mjs';
import { startUi } from './ui-page-helpers.mjs';
import { EventEmitter, MIN, T0, box, install, iso, optionsFor, output, page, pageUrl, runObject, writeJournal } from './ui-workflow-helpers.mjs';

const id = (n) => 'run-' + String(n).padStart(8, '0');
const LIST = '/p/shop/workflows';
const STEPS = Array.from({ length: 24 }, (_, i) => `step-${String(i).padStart(2, '0')}`);
const { binary, reason } = findBrowser();
const drawn = { skip: binary ? false : reason };

// Three runs in progress (two steps done, the third running) and twelve recorded ones; the artifacts of run 21 are gone.
async function shop(t, name) {
  const b = box(name);
  setEnv(t, 'HB_HOME', path.join(b.root, 'home'));
  setEnv(t, 'ARCHON_HOME', b.root);
  const dir = install(setup(1));
  const file = path.join(dir, '.archon', 'workflows', 'hornbook', 'wide-build', 'wide-build.yaml');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `name: wide-build\nnodes:\n${STEPS.map((s, i) => `  - id: ${s}\n${i ? `    depends_on: [${STEPS[i - 1]}]\n` : ''}    prompt: |\n      do it\n`).join('')}`);
  const active = [1, 2, 3].map((n) => ({ ...runObject({ id: id(n), workflow: 'wide-build', status: 'running', origin: fs.realpathSync(dir), codebase: { id: 'cb1' }, startedAt: -n * MIN }), current_step_name: STEPS[2] }));
  const record = (n, at, extra = {}) => {
    const artifacts = path.join(b.root, 'artifacts', 'runs', id(n));
    fs.mkdirSync(artifacts, { recursive: true });
    fs.writeFileSync(path.join(artifacts, 'run-record.json'), JSON.stringify({ run: id(n), workflow: 'wide-build', nodes: Object.fromEntries(STEPS.map((s) => [s, 'completed'])), nodeTimes: Object.fromEntries(STEPS.map((s) => [s, { durationMs: MIN }])) }));
    return { run: id(n), workflow: 'wide-build', task: 'DH-1', verdict: 'passed', at: iso(at), record: false, rowExtra: { artifacts }, ...extra };
  };
  const recorded = Array.from({ length: 12 }, (_, i) => record(i + 10, -(i + 10) * MIN));
  fs.rmSync(recorded[11].rowExtra.artifacts, { recursive: true });
  const save = () => writeJournal(dir, b, [...active.map((r) => ({ run: r.id, workflow: 'wide-build', task: 'DH-1' })), ...recorded]);
  save();
  const reads = [];
  let clock = T0;
  const runRead = async (_, run) => {
    reads.push(run);
    return { ...active.find((r) => r.id === run), nodes: STEPS.slice(0, 3).map((nodeId, i) => ({ nodeId, state: i < 2 ? 'completed' : 'running', durationMs: MIN })) };
  };
  const out = output();
  const server = startUi(t, [dir], optionsFor(b, out, { signals: new EventEmitter(), version: null, extra: { now: () => new Date(clock), runRead, runList: async () => ({ runs: structuredClone(active) }) } }));
  t.after(() => server);
  const url = await pageUrl(out);
  return {
    url, reads, wait: (ms) => { clock += ms; }, open: (key) => page(url, `${LIST}?${new URLSearchParams({ inspect: key })}`),
    // Run `n` ends: it leaves the list of runs in progress and gets its recorded row.
    end(n) { active.splice(active.findIndex((r) => r.id === id(n)), 1); recorded.unshift(record(n, 0)); save(); },
  };
}

// Repeats `step` until it answers something true.
async function eventually(step, what) {
  for (let i = 0; i < 400; i++) { if (await step()) return; await new Promise((done) => setTimeout(done, 25)); }
  assert.fail(`never came: ${what}`);
}
const graphs = (html) => html.match(/<section class="panel graph-section"/g)?.length ?? 0;
// The list's rows in page order as [key, markup]; no table stands inside a row.
const rowsOf = (html) => [.../<table class="runs run-list">([\s\S]*?)<\/table>/.exec(html)[1].matchAll(/<tr[^>]*data-key="([^"]+)"[^>]*>[\s\S]*?<\/tr>/g)].map(([row, key]) => [key, row]);
const under = (html, key) => { const rows = rowsOf(html); return rows[rows.findIndex(([k]) => k === key) + 1]?.[1] ?? ''; };
const strip = (html, run) => new RegExp(`<tr class="ov-track" data-key="track:shop:${run}">[\\s\\S]*?(<ol class="ov-steps"[\\s\\S]*?)</td></tr>`).exec(html)?.[1];

test('the graph stands in the row right under the opened run and nowhere else, and without a choice no graph is drawn', async (t) => {
  const f = await shop(t, 'open-row');
  for (const [what, key] of [['a run in progress', `run:${id(2)}:0`], ['a recorded run', `run:${id(12)}:0`]]) {
    const html = await f.open(key);
    assert.equal(graphs(html), 1, `${what}: one graph on the page`);
    assert.equal(graphs(under(html, key)), 1, `${what}: the graph is in the row under it`);
    assert.match(rowsOf(html).find(([k]) => k === key)[1], /<button [^>]*aria-expanded="true"/, `${what}: its button says it is open`);
    assert.equal(html.match(/class="run-pick" aria-expanded="true"/g).length, 1, `${what}: the only open row`);
    assert.ok(html.includes(`data-panel="${key.split(':')[1]}"`), `${what}: the details panel shows it`);
  }
  const html = await page(f.url, LIST);
  assert.equal(graphs(html), 0, 'no graph without a choice');
  assert.ok(!html.includes('class="run-pick" aria-expanded="true"') && !html.includes('aria-selected="true"'), 'no row is open or marked');
  assert.ok(html.includes(`data-panel="${id(1)}"`), 'the details panel shows the newest run in progress');
});

test('a run whose steps cannot be read says why in its opened row and links its page', async (t) => {
  const f = await shop(t, 'open-refused');
  const row = under(await f.open(`run:${id(21)}:0`), `run:${id(21)}:0`);
  assert.match(row, /^<tr class="run-open"/, 'a row of its own under the run');
  assert.ok(row.includes(`Step graph unavailable for run ${id(21)}: its artifacts folder is missing.`), row);
  assert.ok(row.includes(`href="${LIST}/run/${id(21)}"`), 'the link to its page');
});

test('every run in progress has the strip of the Overview under its row once its steps are read, and the list shares that reading', async (t) => {
  const f = await shop(t, 'open-strip');
  let html = await page(f.url, LIST);
  assert.deepEqual([1, 2, 3].map((n) => Boolean(strip(html, id(n)))), [true, false, false], 'only the run in the details panel is known at once');
  assert.deepEqual([...f.reads].sort(), [1, 2, 3].map(id), 'the list starts the reading of the others');
  await eventually(async () => { html = await page(f.url, '/p/shop/overview'); return [1, 2, 3].every((n) => strip(html, id(n))?.includes('2 of 24 steps done')); }, 'the strips of the Overview');
  f.reads.length = 0;
  const list = await page(f.url, LIST);
  for (const n of [1, 2, 3]) {
    assert.equal(strip(list, id(n)), strip(html, id(n)), `run ${n}: the strip of the Overview`);
    assert.ok(under(list, `run:${id(n)}:0`).startsWith('<tr class="ov-track"'), `run ${n}: right under its row`);
  }
  assert.deepEqual(f.reads, [id(1)], 'the list shares the reading of the Overview');
  const opened = await f.open(`run:${id(2)}:0`);
  assert.deepEqual([1, 2, 3].map((n) => Boolean(strip(opened, id(n)))), [true, false, true], 'the open row shows its graph in place of the strip');
});

// The page's own refresh runs only when the test calls tick().
const preload = `
  window.setInterval = (fn, ms) => { if (ms === 15000) window.tick = fn; };
  window.until = async (test) => { for (let i = 0; i < 600; i++) { if (test()) return true; await new Promise(requestAnimationFrame); } return false; };
  window.rowOf = (run) => document.querySelector('.runs-main tr[data-run="' + run + '"]');
  window.top_ = (run) => Math.round(rowOf(run).getBoundingClientRect().top);
  window.below = (run) => rowOf(run).nextElementSibling;
  window.openRuns = () => [...document.querySelectorAll('.runs-main tr[data-run]')].filter((r) => r.querySelector('[aria-expanded=true]')).map((r) => r.dataset.run);
  window.graphs = () => document.querySelectorAll('.graph-section').length;
  window.inspect = () => new URL(location.href).searchParams.get('inspect');
  // The heading and the first three drawn steps, all inside the window and under the bars at its top.
  window.graphSeen = () => {
    const steps = [...document.querySelectorAll('.graph-section :is([data-node], .flow-list > li)')].filter((s) => s.getClientRects().length).slice(0, 3);
    return [document.querySelector('.graph-section h2'), ...steps].every((e) => { const r = e.getBoundingClientRect(); return r.top >= 52 && r.bottom <= innerHeight; }) && steps.length === 3;
  };
`;
const still = [{ name: 'prefers-reduced-motion', value: 'reduce' }];

// A real click at `selector`'s left part, and a real Enter.
const input = (browser, sessionId, evaluate) => ({
  async click(selector) {
    const [x, y] = await evaluate(`(() => { const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return [r.left + Math.min(12, r.width / 2), r.top + r.height / 2]; })()`);
    for (const type of ['mousePressed', 'mouseReleased']) await browser.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 }, sessionId);
  },
  async enter() {
    for (const type of ['keyDown', 'keyUp']) await browser.send('Input.dispatchKeyEvent', { type, key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: type === 'keyDown' ? '\r' : '' }, sessionId);
  },
});
const stepOf = (n) => `tr[data-run="${id(n)}"] .run-step`;
const shown = (n) => `until(() => below('${id(n)}')?.querySelector('.graph-section'))`;
const closed = (n) => `until(() => !graphs() && below('${id(n)}')?.matches('.ov-track'))`;

test('a click opens the graph where the person clicked, a second one closes it, and Back opens it again', drawn, async (t) => {
  const f = await shop(t, 'open-clicks');
  // A page opened before the task titles are read lays its rows out anew at the click, which moves the row by half a pixel.
  await eventually(async () => (await page(f.url, LIST)).includes('<span class="run-title">Task 1</span>'), 'the task titles');
  const browser = await openBrowser(binary);
  t.after(() => browser.close());
  for (const width of [1440, 390]) await withPage(browser, new URL(LIST, f.url).href, { width, preload, features: still }, async ({ evaluate, sessionId }) => {
    const { click, enter } = input(browser, sessionId, evaluate);
    const at = `at ${width}`;
    if (width === 390) assert.equal(await evaluate(`until(() => 1).then(() => [...document.querySelectorAll('.ov-steps-short')].filter((s) => s.getClientRects().length).map((s) => s.textContent)[0])`), '2 of 24 steps done', 'the phone line of the strip');
    await evaluate(`rowOf('${id(2)}').scrollIntoView(); scrollBy(0, -240)`);
    const before = await evaluate(`top_('${id(2)}')`);
    await click(stepOf(2));
    assert.equal(await evaluate(shown(2)), true, `the graph opens under its row ${at}`);
    assert.deepEqual(await evaluate(`[top_('${id(2)}'), graphSeen(), graphs(), openRuns(), inspect()]`), [before, true, 1, [id(2)], `run:${id(2)}:0`], `the row stays and its graph is in sight ${at}`);
    assert.ok(await evaluate('document.documentElement.scrollWidth <= innerWidth'), `nothing widens the page ${at}`);

    await click(stepOf(2));
    assert.equal(await evaluate(closed(2)), true, `a second click closes it ${at}`);
    assert.deepEqual(await evaluate(`[top_('${id(2)}'), openRuns(), inspect(), document.querySelector('.run-panel').dataset.panel]`), [before, [], null, id(1)], `closed: the address and the details follow ${at}`);
    await evaluate('history.back()');
    assert.equal(await evaluate(shown(2)), true, `Back opens it again ${at}`);
    assert.deepEqual(await evaluate('[openRuns(), inspect()]'), [[id(2)], `run:${id(2)}:0`]);

    // Another row, by its button and the keyboard.
    await evaluate(`rowOf('${id(3)}').querySelector('.run-pick').focus({ preventScroll: true })`);
    await enter();
    assert.equal(await evaluate(shown(3)), true, `Enter on another row's button opens that one ${at}`);
    assert.deepEqual(await evaluate(`[graphs(), openRuns(), below('${id(2)}').className, document.activeElement === rowOf('${id(3)}').querySelector('.run-pick')]`), [1, [id(3)], 'ov-track', true], `and closes the first ${at}`);
    await enter();
    assert.equal(await evaluate(closed(3)), true, `Enter again closes it ${at}`);
    assert.deepEqual(await evaluate(`[inspect(), document.activeElement.getAttribute('aria-expanded'), document.activeElement === rowOf('${id(3)}').querySelector('.run-pick')]`), [null, 'false', true]);

    // A row at the lower edge: the page scrolls just enough, at once.
    await evaluate(`scrollBy(0, top_('${id(13)}') + rowOf('${id(13)}').offsetHeight - innerHeight + 2)`);
    const edge = await evaluate(`top_('${id(13)}')`);
    await click(stepOf(13) + '~td');
    assert.equal(await evaluate(shown(13)), true);
    const [after, seen, room] = await evaluate(`[top_('${id(13)}'), graphSeen(), innerHeight - Math.max(...[...document.querySelectorAll('.graph-section :is([data-node], .flow-list > li)')].filter((s) => s.getClientRects().length).slice(0, 3).map((s) => s.getBoundingClientRect().bottom))]`);
    assert.ok(after < edge && after >= 52 && seen, `the lower edge: the row went from ${edge} to ${after}, the graph in sight: ${seen} ${at}`);
    assert.ok(room < 40, `and no further than needed: ${room} px left under the first steps ${at}`);
  });
});

test('two refreshes keep the open row, the scroll, the view, the folds and the focus, also when its run ends', drawn, async (t) => {
  const f = await shop(t, 'open-refresh');
  const browser = await openBrowser(binary);
  t.after(() => browser.close());
  await withPage(browser, new URL(LIST, f.url).href, { width: 1440, preload, features: still }, async ({ evaluate, sessionId }) => {
    const { click } = input(browser, sessionId, evaluate);
    await click(stepOf(2));
    assert.equal(await evaluate(shown(2)), true);
    await evaluate(`document.querySelector('.graph-section .flow-scroll').scrollLeft = 180; document.querySelector('.run-more').open = true; document.querySelector('.run-panel').scrollTop = 30; document.querySelector('.run-panel details')?.setAttribute('open', ''); rowOf('${id(2)}').querySelector('.run-pick').focus({ preventScroll: true })`);
    const state = `[openRuns(), graphs(), !!below('${id(2)}').querySelector('.graph-section'), document.querySelector('.flow-scroll').scrollLeft, document.querySelector('.run-more').open, document.querySelector('.run-panel').scrollTop, document.querySelector('.run-panel details')?.open ?? true, document.activeElement === rowOf('${id(2)}').querySelector('.run-pick'), top_('${id(2)}')]`;
    const before = await evaluate(state);
    assert.deepEqual(before.slice(0, 5), [[id(2)], 1, true, 180, true]);
    f.wait(16000);
    assert.equal(await evaluate(`(async () => { const old = below('${id(2)}'); await tick(); return old !== below('${id(2)}'); })()`), true, 'the list was swapped');
    assert.deepEqual(await evaluate(state), before, 'the first refresh');

    // The person picks Time, and the run ends: its recorded row takes its place in the list, still open.
    await evaluate(`(() => { const time = document.querySelector('.fm-time'); time.click(); time.focus({ preventScroll: true }); })()`);
    f.end(2);
    await eventually(async () => { f.wait(16000); await evaluate('tick()'); return evaluate(`!rowOf('${id(2)}').querySelector('.live-dot')`); }, 'the recorded row');
    assert.deepEqual(await evaluate(`[openRuns(), graphs(), inspect(), !!below('${id(2)}').querySelector('.graph-section'), document.querySelector('.fm-time').checked, document.activeElement === document.querySelector('.fm-time'), !!rowOf('${id(2)}').querySelector('.sign-done')]`),
      [[id(2)], 1, `run:${id(2)}:0`, true, true, true, true], 'the ended run stays open under its recorded row, in the Time view');
  });
});

test('without scripting the workflow name of a row leads to the run\'s page with its graph', async (t) => {
  const f = await shop(t, 'open-plain');
  const [, row] = rowsOf(await page(f.url, LIST)).find(([key]) => key === `run:${id(12)}:0`);
  const href = `${LIST}/run/${id(12)}`;
  assert.ok(row.includes(`href="${href}"`));
  assert.equal(graphs(await page(f.url, href)), 1);
});
