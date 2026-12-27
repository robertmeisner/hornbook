// DH-1687: which pages update themselves. One started hb ui page over a real harness project with a run in progress (a
// journal launch row and Archon's run list, here a stand-in) serves each page; no model call, no real Archon and not the
// person's Archon home.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { refine, setup, snapshot } from './backlog-helpers.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { findBrowser, openBrowser } from './ui-drawn-browser.mjs';
import { withPage } from '../src/ui-inspect.mjs';
import { startUi } from './ui-page-helpers.mjs';
import { EventEmitter, MIN, T0, box, eventsFor, install, openConsole, optionsFor, output, page, pageUrl, runObject, stubArchon, writeJournal } from './ui-workflow-helpers.mjs';

process.env.HB_HOME = path.join(TEST_TMP, 'home');
const shop = () => snapshot('ui-wf-shop', () => { const p = setup(1); refine(p.project, 'DH-1', 'claude:coord', { description: 'Shop-Description-Marker' }); return p; });
const ID = '00000001-0000-4000-8000-000000000001';

const parts = (body) => [...body.matchAll(/\sdata-live="([^"]+)"/g)].map((m) => m[1]);
const script = (body) => body.includes('<script id="live-update">');

test('the Workflows list and the Tasks board and list are live; only active runs update their header, Links stays static', async (t) => {
  const b = box('live-pages');
  const dir = install(shop());
  const checkout = fs.realpathSync(dir);
  const settled = ID.slice(0, -1) + '2';
  const failed = ID.slice(0, -1) + '3';
  const other = ID.slice(0, -1) + '4';
  writeJournal(dir, b, [{ run: other }, { run: failed, task: 'DH-1' }, { run: ID, task: 'DH-1' }, { run: settled, verdict: 'passed' }]);
  const stub = await stubArchon({ codebases: [{ id: 'cb1', name: 'o/shop', default_cwd: checkout }] });
  t.after(() => stub.close());
  const run = { ...runObject({ id: ID, status: 'running', origin: checkout, codebase: stub.codebases[0], startedAt: 0 }), current_step_name: 'implement' };
  const longModel = 'astra-' + 'long'.repeat(30);
  let now = T0 + 12 * MIN;
  const runRead = async (_, id) => {
    if (id === other || id === failed) {
      const origin = id === other ? '/other' : '/tmp/hb-workflow-source-test';
      return { ...runObject({ id, origin, codebase: stub.codebases[0], status: 'failed', endedAt: 10 * MIN }),
        nodes: [{ nodeId: 'implement', state: 'failed' }] };
    }
    assert.equal(id, ID);
    const nodes = [run.current_step_name, ...(run.active_nodes ?? []).slice(1)].map((nodeId, index) => ({
      nodeId, state: run.status, durationMs: index ? 1 : MIN,
      execution: run.active_nodes ? { binding: { provider: 'codex', effort: 'high', model: { requested: index ? longModel : 'astra' } } } : undefined,
    }));
    return { ...run, nodes };
  };
  const out = output();
  const signals = new EventEmitter();
  // One other system, without a report yet, opens the page Runs on all systems.
  process.env.HB_UI_SOURCES = path.join(b.root, 'sources.json');
  t.after(() => { delete process.env.HB_UI_SOURCES; });
  fs.writeFileSync(process.env.HB_UI_SOURCES, JSON.stringify([{ machine: 'Studio', system: 'windows', project: 'shop-win', file: 'one.json' }]));
  startUi(t, [dir], optionsFor(b, out, { signals, port: stub.port, version: '0.17.1', extra: { now: () => new Date(now), runRead, runList: async () => ({ runs: run.status === 'running' ? [run] : [] }) } }));
  const url = await pageUrl(out);
  for (const [address, want] of [['/p/shop/workflows', ['today', 'runs', 'run-panel']],
    ['/p/shop/tasks?layout=board', ['stages', 'board']], ['/p/shop/tasks?layout=list', ['rows']]]) {
    const body = await page(url, address);
    assert.deepEqual(parts(body), want, `${address} has its live part`);
    assert.ok(script(body), `${address} carries the live script`);
    assert.ok(body.includes('id="live-status"'), `${address} has the top-bar status line`);
  }
  const listed = await page(url, '/p/shop/workflows');
  assert.match(listed, /<tr data-run="[^"]+" data-key="run:[^"]+"/, 'each run row is keyed');
  assert.ok(listed.indexOf('class="run-filter"') < listed.indexOf('data-live="runs"') && listed.indexOf('class="run-filter"') > listed.indexOf('data-live="today"'), 'the filter form sits outside the live parts');
  const board = await page(url, '/p/shop/tasks?layout=board');
  assert.match(board, /<div class="stage-scroll"[^>]*><div data-live="board">/, 'the board updates inside its scroll box');
  assert.ok(board.indexOf('class="tasks-bar"') < board.indexOf('data-live="stages"'), 'the Find bar stays outside');
  const address = `/p/shop/workflows/run/${ID}`;
  const running = await page(url, address);
  assert.deepEqual(parts(running), ['run-implement-0']);
  assert.ok(script(running) && running.includes('id="live-status"'));
  const header = running.split('data-live="run-implement-0">')[1].split('</section></section></div>');
  assert.match(header[0], /<h1>.*Running.*<\/h1>[\s\S]*Now and next/);
  assert.ok(header[1]?.includes('Step graph'), 'the graph follows the live header');
  const { binary, reason } = findBrowser();
  await t.test('same-step refresh keeps keyboard focus in the live header', { skip: binary ? false : reason }, async (t) => {
    const browser = await openBrowser(binary);
    t.after(() => browser.close());
    const preload = `window.setInterval = (fn, ms) => { if (ms === 15000) window.refresh = fn; };`;
    for (const width of [1440, 390]) for (const value of ['light', 'dark']) {
      const features = [{ name: 'prefers-color-scheme', value }];
      await withPage(browser, new URL(address, url).href, { width, features, preload }, async ({ evaluate }) => {
        for (const selector of ['.how-link', '#now-next summary', '.now-copy']) {
          assert.equal(await evaluate(`(async () => {
            const control = () => document.querySelector('[data-live] ${selector}');
            const before = control();
            before.closest('details')?.setAttribute('open', '');
            before.focus();
            await window.refresh();
            return before !== control() && document.activeElement === control();
          })()`), true, selector);
        }
      });
    }

  });
  // DH-2877: a counter and a link outside every keyed item keep the keyboard too, and stay the same link.
  await t.test('an update keeps the focus on a counter and on a link of a live part that has no key', { skip: binary ? false : reason }, async (t) => {
    const browser = await openBrowser(binary);
    t.after(() => browser.close());
    const preload = `window.setInterval = (fn, ms) => { if (ms === 15000) window.refresh = fn; };`;
    for (const width of [1440, 390]) await withPage(browser, new URL('/combined-runs?system=none', url).href, { width, preload }, async ({ evaluate }) => {
      const kept = (selector) => evaluate(`(async () => {
        const all = () => [...document.querySelectorAll('a')], before = document.querySelector(${JSON.stringify(selector)}), at = all().indexOf(before);
        before.focus();
        await window.refresh();
        const now = document.activeElement;
        return { replaced: !before.isConnected, same: now.getAttribute('href') === before.getAttribute('href') && all().indexOf(now) === at };
      })()`);
      for (const selector of ['.counters a[href$="#running-now"]', '.counters a[href$="#part-first"]', '[data-live="all-runs"] .empty a']) assert.deepEqual(await kept(selector), { replaced: true, same: true }, `${width}: ${selector}`);
    });
  });
  now += MIN;
  run.current_step_name = 'review-r1';
  assert.deepEqual(parts(await page(url, address)), ['run-review-r1-0']);
  now += MIN;
  run.active_nodes = ['review-r1', 'audit'];
  const parallel = parts(await page(url, address));
  await t.test('both charts and the phone list keep the parallel labels in view', { skip: binary ? false : reason }, async t => {
    const browser = await openBrowser(binary);
    t.after(() => browser.close());
    for (const width of [1440, 390]) for (const value of ['light', 'dark']) {
      const features = [{ name: 'prefers-color-scheme', value }];
      await withPage(browser, new URL(address, url).href, { width, features }, async ({ evaluate }) => {
        for (const mode of width === 390 ? ['phone'] : ['flow', 'time']) {
          const pairs = await evaluate(`(() => {
            if ('${mode}' !== 'phone') document.querySelector('.fm-${mode}').click();
            return [...document.querySelectorAll('.flow .model')].filter(el => el.offsetWidth).map(el => {
              const box = el.getBoundingClientRect();
              return [el.textContent, box.left >= 0 && box.right <= innerWidth && el.scrollWidth <= el.clientWidth + 1];
            });
          })()`);
          assert.deepEqual(pairs, [['requested astra, assigned high', true], ['requested ' + longModel + ', assigned high', true]], mode);
        }
      });
    }
  });
  run.active_nodes = ['review-r1', 'security'];
  now += MIN;
  assert.notDeepEqual(parts(await page(url, address)), parallel);
  now += MIN;
  delete run.active_nodes;
  run.status = 'completed';
  const finishing = await page(url, address);
  assert.ok(/<h1>.*Finishing/.test(finishing), 'the page shows Finishing until the verdict arrives');
  assert.ok(/class="run-summary">.*DH-1.*1 of 1 steps done/.test(finishing));
  assert.ok(finishing.includes('Started <time datetime="2026-12-01T10:00:00.000Z"'));
  assert.equal(parts(finishing).length, 1);
  assert.notEqual(parts(finishing)[0], 'run-review-r1-0');
  assert.ok(script(finishing));
  await t.test('a launch cannot expose another checkout’s run detail', async () => {
    const foreign = await page(url, `/p/shop/workflows/run/${other}`);
    assert.ok(!foreign.includes('failed at implement') && !/<h1>.*Failed/.test(foreign));
  });
  const stopped = await page(url, `/p/shop/workflows/run/${failed}`);
  assert.ok(/<h1>.*Failed/.test(stopped) && script(stopped), 'a failure also waits for its verdict');
  assert.ok(stopped.includes('took 10 min 00 s') && !stopped.includes('running for'));
  writeJournal(dir, b, [{ run: ID, task: 'DH-1', verdict: 'passed' }, { run: settled, verdict: 'passed' }]);
  const finished = await page(url, address);
  assert.ok(/<h1>.*Passed/.test(finished));
  assert.deepEqual(parts(finished), []);
  for (const address of [`/p/shop/workflows/run/${settled}`, '/p/shop/tasks?links=1', '/p/shop/tasks']) {
    const body = await page(url, address);
    assert.deepEqual(parts(body), [], `${address} has no live part`);
    assert.ok(!script(body) && !body.includes('id="live-status"'), `${address} carries no live script or status line`);
  }

  await t.test('Workflows keeps the focused run link and graph mode through parallel review', { skip: binary ? false : reason }, async t => {
    await openConsole(url);
    const browser = await openBrowser(binary);
    t.after(() => browser.close());
    const preload = 'window.setInterval = (fn, ms) => { if (ms === 15000) window.refresh = fn; };';
    const build = { ...run, id: ID.slice(0, -1) + '5', status: 'running', current_step_name: 'implement' };
    const agent = { state: 'running', provider: 'codex', model: 'astra', effort: 'low', ms: MIN };
    const review = { ...agent, effort: 'high' };
    // DH-2917: the graph is drawn only in the row of the opened run.
    const opened = new URL('/p/shop/workflows?' + new URLSearchParams({ inspect: `run:${build.id}:0` }), url).href;
    for (const width of [1440, 390]) for (const value of ['light', 'dark']) {
      const features = [{ name: 'prefers-color-scheme', value }];
      stub.runs.set(build.id, { run: build, events: eventsFor({ implement: agent }) });
      await withPage(browser, opened, { width, features, preload }, async ({ evaluate }) => {
        const link = `tr[data-run="${build.id}"] a[href$="/${build.id}"]`;
        assert.equal(await evaluate(`(() => {
          document.querySelector('.fm-time').click();
          document.querySelector('${link}').focus();
          return document.querySelector('.run-step').textContent.includes('assigned low');
        })()`), true);
        stub.runs.set(build.id, { run: build, events: eventsFor({ implement: { ...agent, state: 'completed' }, review, audit: { ...review, model: 'other' } }) });
        const result = await evaluate(`(async () => {
          await window.refresh();
          return [document.activeElement === document.querySelector('${link}'), document.querySelector('.fm-time').checked,
            document.querySelector('.run-panel').textContent, [...document.querySelectorAll('.step-pair:not(.timed-pair)')].map(el => el.textContent)];
        })()`);
        assert.equal(result[0], true, 'run link keeps focus');
        assert.equal(result[1], true, 'Time stays selected');
        assert.match(result[2], /review, audit/);
        assert.match(result[3].join(' '), /review.*astra-resolved.*assigned high.*audit.*other-resolved.*assigned high/);
        if (width === 390) return;
        const fits = await evaluate(`(() => {
          const cell = document.querySelector('.run-step'), box = cell.closest('.runs-scroll').getBoundingClientRect();
          return cell.getBoundingClientRect().right <= box.right && cell.scrollWidth <= cell.clientWidth;
        })()`);
        const wide = 'step-' + 'long'.repeat(60);
        stub.runs.set(build.id, { run: build, events: eventsFor({ [wide]: review }) });
        const modes = await evaluate(`(async () => {
          await window.refresh();
          const checks = [];
          for (const mode of ['flow', 'time']) {
            const radio = () => document.querySelector('.fm-' + mode);
            const track = () => document.querySelector('.' + mode + '-scroll');
            radio().click();
            radio().focus();
            const before = radio();
            track().scrollLeft = 450;
            const left = track().scrollLeft;
            await window.refresh();
            checks.push([before !== radio(), document.activeElement === radio(), radio().checked, left > 0 && track().scrollLeft === left]);
          }
          return checks;
        })()`);
        assert.deepEqual({ fits, modes }, { fits: true, modes: [[true, true, true, true], [true, true, true, true]] });
      });
    }

    writeJournal(dir, b, [6, 7, 8].map(n => ({
      run: ID.slice(0, -1) + n, task: 'DH-2110', verdict: 'passed', startedAt: new Date(T0).toISOString(),
      completedAt: new Date(T0 + MIN).toISOString(), cost: 123.45, tokens: { input: 1234567 },
    })));
    build.started_at = new Date(T0 - 120 * MIN).toISOString();
    build.user_message = 'Backlog task DH-2110 (version abc): Task';
    stub.runs.set(build.id, { run: build, events: eventsFor({ review, audit: { ...review, model: 'other' } }) });
    for (const width of [1440, 1280, 390]) for (const value of ['light', 'dark']) {
      const features = [{ name: 'prefers-color-scheme', value }];
      await withPage(browser, opened, { width, features, preload }, async ({ evaluate }) => {
        const bars = await evaluate(`Array.from(document.querySelectorAll('tr.selected .ov-bar, tr.selected .ov-bar > span'),
          el => [el.offsetWidth, el.offsetHeight])`);
        assert.equal(bars.length, 2, 'selected row has an elapsed bar and fill');
        for (const [w, h] of bars) assert.ok(w >= 48 && h === 4, JSON.stringify({ width, value, bars }));
        const layout = await evaluate(`(() => {
          const row = document.querySelector('tr.selected'), box = row.closest('.runs-scroll');
          return [row.querySelector('.ov-over').textContent, row.querySelector('.run-step').textContent,
            box.scrollWidth - box.clientWidth, row.querySelector('.run-step').getBoundingClientRect().width];
        })()`);
        assert.equal(layout[0], 'over usual by 2\u00a0h 15\u00a0min');
        assert.match(layout[1], /review.*assigned high.*audit.*assigned high/);
        assert.equal(layout[2], 0, JSON.stringify(layout));
        if (width >= 1280) {
          assert.equal(await evaluate(`[...document.querySelectorAll('.runs-main tr[data-run]:not(.selected)')].every(row => {
            const button = row.querySelector('.run-pick').getBoundingClientRect();
            const link = row.querySelector('.run-link').getBoundingClientRect();
            return button.left >= row.cells[7].getBoundingClientRect().right && link.bottom > button.top &&
              link.top < button.bottom && row.getBoundingClientRect().height <= button.height + 22;
          })`), true, 'finished rows have one line with Steps after Cost');
          assert.ok(layout[3] >= (width === 1440 ? 150 : 120), JSON.stringify(layout));
          assert.equal(await evaluate(`document.querySelector('.run-panel').getBoundingClientRect().left >=
            document.querySelector('.runs-main').getBoundingClientRect().right`), true);
        }
      });
    }
  });
});
