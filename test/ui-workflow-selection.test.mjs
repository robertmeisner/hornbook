import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { setup } from './backlog-helpers.mjs';
import { setEnv } from './archon-homes-fixture.mjs';
import { findBrowser, openBrowser } from './ui-drawn-browser.mjs';
import { withPage } from '../src/ui-inspect.mjs';
import { statePath } from '../src/names.mjs';
import { startUi } from './ui-page-helpers.mjs';
import { EventEmitter, MIN, T0, box, install, iso, optionsFor, output, page, pageUrl, runObject, writeJournal } from './ui-workflow-helpers.mjs';

const id = n => 'run-' + String(n).padStart(8, '0');
const route = '/p/shop/workflows';
const { binary, reason } = findBrowser();
async function enter(browser, sessionId) {
  for (const type of ['keyDown', 'keyUp']) await browser.send('Input.dispatchKeyEvent', {
    type, key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: type === 'keyDown' ? String.fromCharCode(13) : '',
  }, sessionId);
}

// Hold real page responses until the test chooses their delivery order.
const preload = `
  window.setInterval = (fn, ms) => { if (ms === 15000) window.tick = fn; };
  const read = window.fetch, replies = [];
  window.fetch = (...args) => new Promise(resolve => {
    const response = read(...args).then(r => r.text().then(text => new Response(text, {status:r.status})));
    replies.push(async fail => resolve(fail ? new Response('', {status:503}) : await response));
  });
  window.answer = async (index, fail) => {
    await replies[index](fail);
    await new Promise(requestAnimationFrame);
  };
  // The distance of row i's top edge from the top of the window.
  window.topOf = i => rows()[i].getBoundingClientRect().top;
  window.chose = (i, depth) => [new URL(location.href).searchParams.get('inspect') === rows()[i].dataset.key, history.length === depth];
  window.rows = () => [...document.querySelectorAll('tr[data-run]')];
  window.pick = i => rows()[i].querySelector('button');
  window.panelVisible = () => {
    const rect = document.querySelector('.run-panel').getBoundingClientRect();
    return rect.top >= document.querySelector('.topbar').getBoundingClientRect().bottom && rect.top < innerHeight;
  };
  // The open rows, the run and the first step in the details panel, and the first step of the graph right under an open row.
  window.snapshot = () => [
    rows().filter(r => r.matches('.selected[aria-selected=true]') && r.querySelector('button[aria-expanded=true]')).map(r => r.dataset.run),
    document.querySelector('.run-panel')?.dataset.panel,
    document.querySelector('.timings [data-step]')?.dataset.step,
    document.querySelector('tr.selected + .run-open .graph-section [data-node]')?.dataset.node ?? null,
  ];
`;

test('runs open and close in the Workflows document', { skip: binary ? false : reason }, async t => {
  const b = box('selection');
  setEnv(t, 'HB_HOME', path.join(b.root, 'home'));
  setEnv(t, 'ARCHON_HOME', b.root);
  const dir = install(setup(1));
  let clock = T0;
  const reads = [];
  const active = [1, 2, 3].map(n => runObject({ id: id(n), status: 'running', origin: fs.realpathSync(dir), codebase: { id: 'cb1' }, startedAt: -n * MIN }));
  const runRead = async (_, key) => {
    reads.push(key);
    const run = active.find(r => r.id === key);
    return { ...run, nodes: [{ nodeId: run.current_step_name ?? 'live-' + key, state: run.status === 'failed' ? 'failed' : 'running', durationMs: MIN }] };
  };
  const records = Array.from({ length: 40 }, (_, i) => {
    const run = id(i + 10), step = 'done-' + run;
    const artifacts = path.join(b.root, 'artifacts', 'runs', run);
    fs.mkdirSync(artifacts, { recursive: true });
    const record = { run, nodes: { [step]: 'completed' }, nodeTimes: { [step]: { durationMs: MIN } } };
    fs.writeFileSync(path.join(artifacts, 'run-record.json'), JSON.stringify(record));
    return { run, task: 'DH-1', verdict: 'passed', at: iso(-i * MIN), record: false, rowExtra: { artifacts } };
  });
  records[1].rowExtra = records[0].rowExtra; // Another run's folder must be refused.
  records[2].rowExtra = { artifacts: null };
  records[3] = { ...records[0], attempt: 2, at: records[3].at };
  const foreign = path.join(b.root, 'foreign');
  const folder = path.join(foreign, 'artifacts', 'runs', id(14));
  fs.mkdirSync(folder, { recursive: true });
  fs.symlinkSync(b.root, path.join(foreign, 'source'), 'junction');
  fs.writeFileSync(path.join(folder, 'run-record.json'), JSON.stringify({ run: id(14), nodes: { privateStep: 'completed' } }));
  records[4].rowExtra = { artifacts: folder };
  const save = () => writeJournal(dir, b, [...active.map(r => ({ run: r.id, task: 'DH-1' })), ...records]);
  save();
  const signals = new EventEmitter(), out = output();
  const server = startUi(t, [dir], optionsFor(b, out, { signals, version: null, extra: {
    now: () => new Date(clock), runRead, runList: async () => ({ runs: structuredClone(active) }),
  } }));
  t.after(() => server);
  const url = new URL(route, await pageUrl(out)).href;
  const browser = await openBrowser(binary);
  t.after(() => browser.close());
  const expected = (n, prefix) => [[id(n)], id(n), prefix + id(n), prefix + id(n)];
  // DH-2917: without a choice the panel shows the newest run in progress, no row is open and no graph is drawn.
  const nothingOpen = [[], id(1), 'live-' + id(1), null];
  // A page waits only briefly for the task titles (DH-1567). Titles that came with a later answer would make the rows higher
  // and move the page, so the cases start once the server knows them; this list shows no run in progress, so it reads none.
  for (const until = Date.now() + 60000; !(await page(url, route + '?verdict=passed')).includes('<span class="run-title">Task 1</span>');) {
    assert.ok(Date.now() < until, 'the server reads the task titles');
    await new Promise(done => setTimeout(done, 50));
  }
  // Reduced motion: a smooth scroll to an opened row would still be moving the page while scrollY is measured.
  await withPage(browser, url, { width: 1440, preload, features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] }, async ({ evaluate, sessionId }) => {
    assert.equal(await evaluate('pick(0)?.getAttribute("aria-label")?.includes(rows()[0].dataset.run)'), true, 'named run selector');
    assert.deepEqual(await evaluate('snapshot()'), nothingOpen);
    assert.equal(await evaluate(`document.querySelector('.run-panel').getBoundingClientRect().left >=
      document.querySelector('.runs-main').getBoundingClientRect().right`), true);
    assert.deepEqual(reads, [1, 2, 3].map(id), 'the default needs detail, and the strips of the others their steps (DH-2942)');
    const depth = await evaluate('history.length');
    await evaluate('window.original = document; scrollTo(0, 100); rows()[1].querySelector(".run-step").click(); answer(0)');
    assert.deepEqual(await evaluate('snapshot()'), expected(2, 'live-'));
    assert.equal(await evaluate('scrollY'), 100);
    assert.deepEqual(await evaluate(`[...chose(1, ${depth}), original === document]`), [true, true, true], 'a row click names its run in place');
    await evaluate('window.late = tick(); pick(2).click(); pick(3).focus()');
    await enter(browser, sessionId);
    await evaluate('answer(3)');
    assert.deepEqual(await evaluate('[panelVisible(), document.activeElement === pick(3)]'), [true, true], 'the keyboard opens a row with its details in view');
    assert.deepEqual(await evaluate(`[...chose(3, ${depth + 2}), original === document]`), [true, true, true], 'each run opened by its button has its own history entry');
    await evaluate('scrollTo(0, 100); answer(2)');
    await evaluate('answer(1).then(() => late)');
    assert.equal(await evaluate('scrollY'), 100, 'late replies leave the page alone');
    assert.equal(await evaluate('original === document'), true);
    assert.deepEqual(await evaluate('snapshot()'), expected(10, 'done-'));
    for (const [index, row] of [6, 4, 5, 7, 1].entries()) {
      await evaluate(`pick(${row}).click(); answer(${index + 4}, ${row === 1})`);
      assert.deepEqual(await evaluate('snapshot().slice(2)'), [null, null]);
      assert.equal(await evaluate(`document.querySelector('${row === 1 ? '[data-live="run-panel"]' : 'tr.selected + .run-open'}').textContent.includes(rows()[${row}].dataset.run)`), true);
      assert.equal(await evaluate(`pick(${row}).getAttribute('aria-expanded')`), 'true');
    }
    await evaluate('pick(3).click(); answer(9)');
    assert.deepEqual(await evaluate('snapshot()'), expected(10, 'done-'));
    assert.equal(await evaluate('panelVisible()'), true, 'the details stay in view');
    records.splice(0, 4);
    save();
    await evaluate('window.next = tick(); answer(10).then(() => next)');
    assert.deepEqual(await evaluate('snapshot()'), nothingOpen);
    assert.deepEqual(await evaluate(`[location.href, history.length === ${depth + 8}]`), [url, true], 'a gone choice leaves the address');
  });
  const filtered = url + '?task=DH-1&page=2';
  const still = { width: 390, preload, features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] };
  let chosen;
  await withPage(browser, filtered, still, async ({ evaluate }) => {
    assert.deepEqual(await evaluate('snapshot()'), [[], null, null, null]);
    const depth = await evaluate('window.marker = history.length');
    await evaluate(`document.querySelector('.run-more').open = true;
      document.querySelector('.run-filter input').value = 'draft';
      pick(9).focus(); rows()[9].scrollIntoView({ block: 'center' }); window.at = topOf(9); rows()[9].querySelector(".when").click(); answer(0)`);
    const changed = records[34].rowExtra.artifacts;
    fs.writeFileSync(path.join(changed, 'run-record.json'), JSON.stringify({
      run: id(48), nodes: { revised: 'completed' }, nodeTimes: { revised: { durationMs: MIN * 2 } },
    }));
    assert.deepEqual(await evaluate('snapshot()'), expected(48, 'done-'));
    await evaluate('window.next = tick(); answer(1).then(() => next)');
    assert.deepEqual(await evaluate('snapshot()'), [[id(48)], id(48), 'revised', 'revised']);
    assert.equal(await evaluate(`document.querySelector('.run-panel').getBoundingClientRect().top >=
      document.querySelector('.runs-main').getBoundingClientRect().bottom && document.documentElement.scrollWidth <= innerWidth`), true);
    chosen = await evaluate('location.href');
    assert.equal(chosen, filtered + '&' + new URLSearchParams({ inspect: await evaluate('rows()[9].dataset.key') }));
    assert.deepEqual(await evaluate(`[marker, history.length, document.querySelector('.run-filter input').value,
      document.querySelector('.run-more').open, document.activeElement === pick(9), Math.abs(topOf(9) - at) <= 1]`), [depth, depth, 'draft', true, true, true]);
    await evaluate('pick(9).click(); answer(2)');
    assert.deepEqual(await evaluate('[snapshot(), location.href, Math.abs(topOf(9) - at) <= 1]'), [[[], null, null, null], filtered, true], 'a second click closes the row and leaves the address as it was');
    await evaluate('pick(9).click(); answer(3)');
    assert.deepEqual(await evaluate('[snapshot()[0], location.href, marker, history.length]'), [[id(48)], chosen, depth, depth + 2], 'closing and opening by the button are entries for Back');
    await evaluate('scrollTo(0, 140); window.next = tick(); answer(4).then(() => next)');
    assert.equal(await evaluate('scrollY'), 140, 'a refresh does not scroll to the open row again');
  });
  await withPage(browser, chosen, still, async ({ evaluate }) => {
    await evaluate('window.next = tick(); answer(0).then(() => next)');
    assert.deepEqual(await evaluate('[snapshot(), location.href]'), [[[id(48)], id(48), 'revised', 'revised'], chosen], 'a reload keeps the run');
  });
  clock += MIN;
  await withPage(browser, url, { width: 1440, preload }, async ({ evaluate }) => {
    active[1].status = 'paused';
    clock += 5000;
    await evaluate('pick(1).click(); answer(0)');
    assert.deepEqual(await evaluate(`[!!rows()[1].querySelector('.sign-paused'), !!rows()[1].querySelector('.live-dot'),
      !!document.querySelector('.panel-facts .sign-paused'), rows()[1].querySelector('.run-step').textContent,
      !!document.querySelector('.graph-section .sign-paused')]`), [true, false, true, 'live-' + id(2) + ' (waiting)', true]);
    active[1].status = 'running';
  });
  clock += MIN;
  await withPage(browser, url, { width: 1440, preload }, async ({ evaluate }) => {
    active[1].status = 'failed';
    active[1].completed_at = iso(-MIN);
    clock += 5000;
    await evaluate('pick(1).click(); answer(0)');
    assert.deepEqual(await evaluate(`[!!rows()[1].querySelector('.sign-failed'), !!document.querySelector('.panel-facts .sign-failed'),
      !!document.querySelector('tr.selected .live-dot, tr.selected .ticking, .panel-facts .ticking'),
      rows()[1].querySelector('.run-elapsed').textContent, document.querySelector('.panel-facts div:nth-child(3) dd').textContent]`),
    [true, true, false, '1\u00a0min 00\u00a0s', '1 min 00 s']);
    active[1].status = 'running';
    active[1].completed_at = null;
  });
  clock += MIN;
  await withPage(browser, url + '?verdict=running', { width: 1440, preload }, async ({ evaluate }) => {
    active[1].status = 'paused';
    clock += 5000;
    await evaluate('pick(1).click(); answer(0)');
    assert.deepEqual(await evaluate('[rows().map(r => r.dataset.run), snapshot()]'), [[id(1), id(3)], nothingOpen]);
    active[1].status = 'running';
  });
  clock += MIN; // Start a new list read before the mid-interval selection.
  await withPage(browser, url, { width: 1440, preload }, async ({ evaluate }) => {
    clock += 10000;
    await evaluate('pick(1).focus(); pick(1).click(); answer(0)');
    assert.deepEqual(await evaluate('snapshot()'), expected(2, 'live-'));
    active[1].current_step_name = 'review';
    clock += 6000;
    await evaluate('window.next = tick(); answer(1).then(() => next)');
    const reviewing = await evaluate(`[rows()[1].querySelector('.run-step').textContent, snapshot()]`);

    const [finished] = active.splice(1, 1);
    const artifacts = path.join(b.root, 'artifacts', 'runs', finished.id);
    fs.mkdirSync(artifacts, { recursive: true });
    fs.writeFileSync(path.join(artifacts, 'run-record.json'), JSON.stringify({
      run: finished.id, nodes: { complete: 'completed' }, nodeTimes: { complete: { durationMs: MIN } },
    }));
    records.unshift({ run: finished.id, task: 'DH-1', verdict: 'passed', at: iso(MIN), record: false, rowExtra: { artifacts } });
    save();
    // The journal can settle before the active list expires.
    await evaluate('window.next = tick(); answer(2).then(() => next)');
    assert.equal(await evaluate('new Set(rows().map(r => r.dataset.key)).size === rows().length'), true);
    assert.deepEqual(await evaluate('snapshot()'), [[id(2)], id(2), 'complete', 'complete']);
    clock += 16000;
    await evaluate('window.next = tick(); answer(3).then(() => next)');
    const settled = await evaluate('[snapshot(), document.activeElement === pick(2)]');
    assert.deepEqual({ reviewing, settled }, {
      reviewing: ['review', [[id(2)], id(2), 'review', 'review']],
      settled: [[[id(2)], id(2), 'complete', 'complete'], true],
    });
  });
  // The adopted run has a new ID, but carries the source run's next attempt.
  const adopted = active[1];
  adopted.current_step_name = 'implement';
  const receipt = { run: adopted.id, workflow: adopted.workflow_name, recovery: 'adopt', attempt: 1, sourceRun: id(2) };
  const journal = statePath(dir, 'runs.jsonl');
  writeJournal(dir, b, [{ run: id(1), task: 'DH-1' }, ...records]);
  for (const entry of [{ ...receipt, launch: 'adoption', task: 'DH-1' }, { ...receipt, state: 'started' }]) {
    fs.appendFileSync(journal, JSON.stringify(entry) + '\n');
  }
  clock += MIN;
  await withPage(browser, url, { width: 1440, preload }, async ({ evaluate }) => {
    clock += 5000;
    await evaluate('pick(1).focus(); pick(1).click(); answer(0)');
    assert.deepEqual(await evaluate('snapshot()'), [[id(3)], id(3), 'implement', 'implement']);
    adopted.current_step_name = 'review';
    clock += 5000;
    await evaluate("document.dispatchEvent(new Event('visibilitychange')); answer(1)");
    const early = await evaluate(`[rows()[1].querySelector('.run-step').textContent, snapshot()]`);

    active.pop();
    const artifacts = path.join(b.root, 'artifacts', 'runs', adopted.id);
    fs.mkdirSync(artifacts, { recursive: true });
    fs.writeFileSync(path.join(artifacts, 'run-record.json'), JSON.stringify({
      run: adopted.id, attempt: 1, nodes: { review: 'completed' }, nodeTimes: { review: { durationMs: MIN } },
    }));
    fs.appendFileSync(journal, JSON.stringify({ run: adopted.id, workflow: adopted.workflow_name, attempt: 1,
      verdict: 'passed', at: iso(2 * MIN), artifacts }) + '\n');
    clock += 16000;
    await evaluate('window.next = tick(); answer(2).then(() => next)');
    const settled = await evaluate('[snapshot(), document.activeElement === pick(1)]');
    const review = [[id(3)], id(3), 'review', 'review'];
    assert.deepEqual({ early, settled }, { early: ['review', review], settled: [review, true] });
  });
  const html = await page(url, route);
  for (const href of ['/p/shop/task/DH-1', route + '/run/' + id(1)]) {
    assert.ok(html.includes('href="' + href + '"'));
    await page(url, href);
    for (const disabled of [false, true]) await withPage(browser, url, { width: 1440 }, async ({ sessionId }) => {
      const send = (method, params) => browser.send(method, params, sessionId);
      async function navigate(action) {
        const loaded = Promise.withResolvers();
        const off = browser.on(m => {
          if (m.sessionId === sessionId && m.method === 'Page.loadEventFired') loaded.resolve();
        });
        const timer = setTimeout(() => loaded.reject(new Error('Link did not navigate to ' + href)), browser.commandMs);
        try { await action(); await loaded.promise; } finally { clearTimeout(timer); off(); }
      }
      if (disabled) {
        await send('Emulation.setScriptExecutionDisabled', { value: true });
        await navigate(() => send('Page.reload'));
      }
      const { root } = await send('DOM.getDocument');
      const { nodeId } = await send('DOM.querySelector', { nodeId: root.nodeId, selector: `tr[data-run="${id(1)}"] a[href="${href}"]` });
      await send('DOM.focus', { nodeId });
      await navigate(() => enter(browser, sessionId));
      assert.equal((await send('Page.getFrameTree')).frameTree.frame.url, new URL(href, url).href);
    });
  }
  const tall = records.at(-5);
  const steps = Array.from({ length: 10 }, (_, i) => 'step-' + i);
  fs.writeFileSync(path.join(tall.rowExtra.artifacts, 'run-record.json'), JSON.stringify({
    run: tall.run, nodes: Object.fromEntries(steps.map(step => [step, 'completed'])),
    nodeTimes: Object.fromEntries(steps.map(step => [step, { durationMs: MIN }])),
  }));
  writeJournal(dir, b, records.slice(-6));
  clock += MIN;
  // Reduced motion: a smooth scroll to the opened graph would still be moving the page while these cases measure scrollY.
  for (const width of [1440, 390]) {
    await withPage(browser, url + '?verdict=passed', { ...still, width }, async ({ evaluate, sessionId }) => {
      if (width === 1440) await browser.send('Emulation.setDeviceMetricsOverride',
        { width, height: 899, deviceScaleFactor: 1, mobile: false }, sessionId);
      await evaluate('pick(0).click(); answer(0)');
      assert.equal(await evaluate('rows().length'), 6);
      assert.ok(await evaluate('snapshot()[3]'));
      // Within a pixel: a row can stand on half a pixel and the page scrolls by whole ones.
      const stays = async (top, why) => assert.ok(Math.abs(await evaluate('topOf(5)') - top) <= 1, why);
      // The graph of a row near the lower edge comes into sight: the row rises, but only as far as the graph's first step needs.
      const settles = async (top, why) => {
        const [now, room] = await evaluate(`[topOf(5), innerHeight - [...document.querySelectorAll('.run-open :is([data-node], .flow-list > li)')].find(s => s.getClientRects().length).getBoundingClientRect().bottom]`);
        assert.ok(Math.abs(now - top) <= 1 ? room >= 0 : now < top && room >= 0 && room <= 17, `${why}: from ${top} to ${now} with ${room} px left`);
      };
      const before = await evaluate('rows()[5].scrollIntoView({block:"center"}); topOf(5)');
      await evaluate('rows()[5].querySelector(".run-elapsed").click()');
      assert.deepEqual(await evaluate('snapshot().slice(1)'), [null, null, null]);
      await stays(before, 'last row stays put while loading at ' + width);
      await evaluate('answer(1)');
      assert.deepEqual(await evaluate('snapshot()'), expected(49, 'done-'));
      await settles(before, 'last row stays put after loading at ' + width);

      const shortHeight = await evaluate('document.documentElement.scrollHeight');
      await evaluate('pick(1).click(); answer(2)');
      assert.equal(await evaluate('snapshot()[3]'), 'step-0');
      const position = await evaluate('scrollBy(0, rows()[5].getBoundingClientRect().top - 240); topOf(5)');
      await evaluate('rows()[5].querySelector(".run-elapsed").click()');
      await stays(position);
      await evaluate('answer(3)');
      assert.deepEqual(await evaluate('snapshot()'), expected(49, 'done-'));
      await settles(position, 'shorter graph keeps the last row in place at ' + width);
      await evaluate('scrollTo(0, 0); new Promise(requestAnimationFrame)');
      assert.equal(await evaluate('document.documentElement.scrollHeight'), shortHeight,
        'scrolling back releases the extra height');
    });
  }
});

// DH-2878: a run page and the list drawn at a wide window, in a project of its own.
test('the Steps button keeps the details in view and Back returns to the run opened before; a run page follows its step names and shows that its graph goes on', { skip: binary ? false : reason }, async t => {
  const b = box('step-links');
  setEnv(t, 'HB_HOME', path.join(b.root, 'home'));
  setEnv(t, 'ARCHON_HOME', b.root);
  const dir = install(setup(1));
  const steps = Array.from({ length: 24 }, (_, i) => `step-${String(i).padStart(2, '0')}`);
  const file = path.join(dir, '.archon', 'workflows', 'hornbook', 'wide-build', 'wide-build.yaml');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `name: wide-build\nnodes:\n${steps.map((step, i) => `  - id: ${step}\n${i ? `    depends_on: [${steps[i - 1]}]\n` : ''}    prompt: |\n      do it\n`).join('')}`);
  const rows = Array.from({ length: 6 }, (_, i) => {
    const run = id(i + 60), artifacts = path.join(b.root, 'artifacts', 'runs', run);
    fs.mkdirSync(artifacts, { recursive: true });
    fs.writeFileSync(path.join(artifacts, 'run-record.json'), JSON.stringify({ run, workflow: 'wide-build', nodes: Object.fromEntries(steps.map(s => [s, 'completed'])), nodeTimes: Object.fromEntries(steps.map(s => [s, { durationMs: MIN }])) }));
    return { run, workflow: 'wide-build', task: 'DH-1', verdict: 'passed', at: iso(-i * MIN), record: false, rowExtra: { artifacts } };
  });
  writeJournal(dir, b, rows);
  fs.mkdirSync(path.join(b.root, 'logs'), { recursive: true });
  fs.writeFileSync(path.join(b.root, 'logs', `${id(60)}.jsonl`), ['step-00', 'step-01', 'step-00'].map((step, i) => JSON.stringify({ type: 'exec_output', step, ts: iso(i), exit_code: 0, stdout_tail: `line ${i}` })).join('\n') + '\n');
  const out = output();
  const server = startUi(t, [dir], optionsFor(b, out, { signals: new EventEmitter(), version: null, extra: { now: () => new Date(T0) } }));
  t.after(() => server);
  const url = new URL(route, await pageUrl(out)).href;
  const browser = await openBrowser(binary);
  t.after(() => browser.close());
  await withPage(browser, url, { width: 1440, preload, features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] }, async ({ evaluate }) => {
    const panelInView = `(() => { const r = document.querySelector('.run-panel').getBoundingClientRect(); return r.top >= document.querySelector('.topbar').getBoundingClientRect().bottom && r.top < innerHeight; })()`;
    const depth = await evaluate('history.length');
    await evaluate('scrollTo(0, 200); pick(1).click(); answer(0)');
    assert.deepEqual(await evaluate(`[snapshot()[0], ${panelInView}, ...chose(1, ${depth + 1})]`), [[id(61)], true, true, true], 'the details stay in view and the opened run has its own history entry');
    await evaluate('pick(3).click(); answer(1)');
    assert.deepEqual(await evaluate(`[snapshot()[0], ...chose(3, ${depth + 2})]`), [[id(63)], true, true]);
    await evaluate('history.back(); new Promise(done => addEventListener("popstate", () => setTimeout(done), { once: true })).then(() => answer(2))');
    assert.deepEqual(await evaluate(`[snapshot()[0], snapshot()[1], new URL(location.href).searchParams.get('inspect') === rows()[1].dataset.key]`), [[id(61)], id(61), true], 'Back returns to the run opened before');
  });
  await withPage(browser, `${url}/run/${id(60)}?log=full`, { width: 1440 }, async ({ evaluate }) => {
    const lines = `[...document.querySelectorAll('#log li[data-step]')].map(e => e.dataset.step)`;
    assert.deepEqual(await evaluate(lines), ['step-00', 'step-01', 'step-00']);
    const box = `document.querySelector('.flow-scroll')`;
    assert.deepEqual(await evaluate(`(async () => {
      // The page hears of a scroll when its next frame is drawn, however long that takes.
      const seen = [], frame = () => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
      seen.push(getComputedStyle(${box}).maskImage !== 'none');
      ${box}.scrollLeft = ${box}.scrollWidth; await frame();
      return [...seen, getComputedStyle(${box}).maskImage !== 'none'];
    })()`), [true, false], 'the graph fades out where it goes on, and no longer at its end');
    const [only, end] = await evaluate(`[document.querySelector('#log li[data-step="step-01"] a.e-step')?.href, document.querySelector('#log a[href="#log-end"]')?.textContent]`);
    assert.equal(end, 'Go to the end');
    await evaluate(`document.querySelector('#log a[href="#log-end"]').click()`);
    assert.ok(await evaluate(`(() => { const r = document.getElementById('log-end').getBoundingClientRect(); return r.top >= 0 && r.top <= innerHeight; })()`), 'the link leads to the end of the log');
    const html = await page(url, only);
    const shown = html.slice(html.indexOf('id="log"')).split('</section>')[0];
    assert.deepEqual([...shown.matchAll(/<li class="e [^>]*data-step="([^"]+)"/g)].map(m => m[1]), ['step-01'], 'a step name leaves only its lines');
    assert.match(shown, /All steps/, 'and a way back to every line');
  });
});
