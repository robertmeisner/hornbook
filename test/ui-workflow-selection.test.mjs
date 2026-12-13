import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { setup } from './backlog-helpers.mjs';
import { setEnv } from './archon-homes-fixture.mjs';
import { findBrowser, openBrowser } from './ui-drawn-browser.mjs';
import { withPage } from '../src/ui-inspect.mjs';
import { openUi } from '../src/ui.mjs';
import { EventEmitter, MIN, T0, box, install, iso, optionsFor, output, page, pageUrl, runObject, writeJournal } from './ui-workflow-helpers.mjs';

const id = n => 'run-' + String(n).padStart(8, '0');
const route = '/p/shop/workflows';
const { binary, reason } = findBrowser();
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
  window.rows = () => [...document.querySelectorAll('tr[data-run]')];
  window.pick = i => rows()[i].querySelector('button');
  window.snapshot = () => [
    rows().filter(r => r.matches('.selected[aria-selected=true]') && r.querySelector('button[aria-pressed=true]')).map(r => r.dataset.run),
    document.querySelector('.run-panel')?.dataset.panel,
    document.querySelector('.timings [data-step]')?.dataset.step,
    document.querySelector('.graph-section [data-node]')?.dataset.node,
  ];
`;

test('inspect runs in the Workflows document', { skip: binary ? false : reason }, async t => {
  const b = box('selection');
  setEnv(t, 'HB_HOME', path.join(b.root, 'home'));
  setEnv(t, 'ARCHON_HOME', b.root);
  const dir = install(setup(1));
  const reads = [];
  const active = [1, 2, 3].map(n => runObject({ id: id(n), status: 'running', origin: fs.realpathSync(dir), codebase: { id: 'cb1' }, startedAt: -n * MIN }));
  const runRead = async (_, key) => {
    reads.push(key);
    const run = active.find(r => r.id === key);
    return { ...run, nodes: [{ nodeId: 'live-' + key, state: 'running', durationMs: MIN }] };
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
  const save = () => writeJournal(dir, b, [...active.map(r => ({ run: r.id, task: 'DH-1' })), ...records]);
  save();
  const signals = new EventEmitter(), out = output();
  const server = openUi([dir], optionsFor(b, out, { signals, version: null, extra: {
    now: () => new Date(T0), runRead, runList: async () => ({ runs: active }),
  } }));
  t.after(() => { signals.emit('SIGTERM'); return server; });
  const url = new URL(route, await pageUrl(out)).href;
  const browser = await openBrowser(binary);
  t.after(() => browser.close());
  const expected = (n, prefix) => [[id(n)], id(n), prefix + id(n), prefix + id(n)];
  await withPage(browser, url, { width: 1440, preload }, async ({ evaluate, sessionId }) => {
    assert.equal(await evaluate('pick(0)?.getAttribute("aria-label")?.includes(rows()[0].dataset.run)'), true, 'named run selector');
    assert.deepEqual(await evaluate('snapshot()'), expected(1, 'live-'));
    assert.deepEqual(reads, [id(1)], 'only the default needs detail');
    await evaluate('window.original = document; rows()[1].querySelector(".run-step").click(); answer(0)');
    assert.deepEqual(await evaluate('snapshot()'), expected(2, 'live-'));
    await evaluate('window.late = tick(); pick(2).click(); pick(3).focus()');
    for (const type of ['keyDown', 'keyUp']) await browser.send('Input.dispatchKeyEvent', { type, key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: type === 'keyDown' ? String.fromCharCode(13) : '' }, sessionId);
    await evaluate('answer(3)');
    await evaluate('answer(2)');
    await evaluate('answer(1).then(() => late)');
    assert.equal(await evaluate('original === document'), true);
    assert.deepEqual(await evaluate('snapshot()'), expected(10, 'done-'));
    for (const [index, row] of [6, 4, 5, 1].entries()) {
      await evaluate(`pick(${row}).click(); answer(${index + 4}, ${row === 1})`);
      assert.deepEqual(await evaluate('snapshot().slice(2)'), [null, null]);
      assert.equal(await evaluate(`document.querySelector('[data-live="run-graph"]').textContent.includes(rows()[${row}].dataset.run)`), true);
      assert.equal(await evaluate(`pick(${row}).getAttribute('aria-pressed')`), 'true');
    }
    await evaluate('pick(3).click(); answer(8)');
    records.splice(0, 4);
    save();
    await evaluate('window.next = tick(); answer(9).then(() => next)');
    assert.deepEqual(await evaluate('snapshot()'), expected(1, 'live-'));
  });
  const filtered = url + '?task=DH-1&page=2';
  await withPage(browser, filtered, { width: 390, preload }, async ({ evaluate }) => {
    assert.deepEqual(await evaluate('snapshot()'), [[], null, null, null]);
    await evaluate(`document.querySelector('.run-more').open = true;
      document.querySelector('.run-filter input').value = 'draft';
      pick(9).focus(); scrollTo(0, 140); pick(9).click(); answer(0)`);
    await evaluate('window.next = tick(); answer(1).then(() => next)');
    assert.deepEqual(await evaluate('snapshot()'), expected(48, 'done-'));
    assert.deepEqual(await evaluate(`[location.href, document.querySelector('.run-filter input').value,
      document.querySelector('.run-more').open, document.activeElement === pick(9), scrollY]`), [filtered, 'draft', true, true, 140]);
  });
  const html = await page(url, route);
  for (const href of ['/p/shop/task/DH-1', route + '/run/' + id(1)]) {
    assert.ok(html.includes('href="' + href + '"'));
    await page(url, href);
  }
});
