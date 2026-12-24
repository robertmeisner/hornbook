import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import '../src/ui.mjs';
import { withPage } from '../src/ui-inspect.mjs';
import { TASKS_VIEW } from '../src/ui-tasks.mjs';
import { LIMITS } from '../src/ui-workflows.mjs';
import { LIVE_MS } from '../src/ui-live.mjs';
import { findBrowser, openBrowser } from './ui-drawn-browser.mjs';
import { detailFixture, ID } from './ui-run-detail-helpers.mjs';
import { page, writeJournal } from './ui-workflow-helpers.mjs';
import { kept, png, wav } from './ui-media-helpers.mjs';

const task = '/p/shop/task/DH-1?layout=list';
const run = n => '/p/shop/workflows/run/' + ID(n);
const panel = html => html.match(/<section [^>]*id="featured-results"[\s\S]*?<\/section>/)?.[0] ?? '';

test('featured results survive cleanup, stay outside live swaps and coexist with text artifacts', async t => {
  const f = await detailFixture({ limits: { ...LIMITS, paneWaitMs: 60000 } });
  t.after(f.close);
  const name = 'long'.repeat(40) + '.wav';
  const a = kept(f, 1, { 'still.png': png, 'missing.png': png, 'references/secret.png': png, 'private.png': png,
    'broken.png': Buffer.from('invalid'), 'ReFeReNcEs/secret-case.png': png, 'REFERENCES\\secret-separator.png': png });
  a.items[3].preview = false;
  a.save();
  fs.unlinkSync(path.join(f.dir, a.items[1].location));
  const b = kept(f, 2, { [name]: wav, 'movie.mp4': Buffer.from('000000146674797069736f6d000000006d703432', 'hex') });
  const hidden = kept(f, 3, { 'draft.png': png });
  hidden.items[0].preview = false;
  hidden.save();
  const mixed = await page(f.url, run(1));
  assert.ok(panel(mixed).includes('still.png'), 'good image beside missing selection');
  assert.match(panel(mixed), /missing.png[\s\S]*Unavailable/i);
  assert.doesNotMatch(panel(mixed), /secret|private/);
  assert.ok(mixed.indexOf('id="featured-results"') < mixed.indexOf('id="artifacts"'));
  assert.ok(mixed.includes(run(1) + '/artifact/notes/plan.md'));
  assert.match(await page(f.url, run(1) + '/artifact/notes/plan.md'), /<h2>Plan Heading<\/h2>/);
  assert.deepEqual(Buffer.from(await (await fetch(a.url(a.items[0]))).arrayBuffer()), png);
  fs.renameSync(path.join(f.ws, 'artifacts/runs'), path.join(f.root, 'cleaned'));
  for (const [n, own, other] of [[1, 'still.png', name], [2, name, 'still.png']]) {
    const html = panel(await page(f.url, run(n)));
    assert.ok(html.includes(own) && !html.includes(other));
  }
  assert.equal(panel(await page(f.url, run(3))), '');
  const project = { dir: f.dir, key: 'shop', name: 'Shop', ledger: 'fixture' };
  const answers = { list: { tasks: [] }, show: { id: 'DH-1', meta: {}, sections: {} }, findings: { advice: [] }, history: { history: [] } };
  for (const pending of ['history', 'findings', 'startup', null]) {
    const held = Promise.withResolvers();
    const html = await TASKS_VIEW.route({
      project, parts: ['p', 'shop', 'task', 'DH-1'], query: new URLSearchParams('layout=list'),
      ctx: { loading: pending === 'startup', limits: { paneWaitMs: 0 } },
      read: async (_, [command, id]) => {
        if (command !== 'list') assert.equal(id, 'DH-1');
        if (command === pending) await held.promise;
        return answers[command];
      },
    });
    held.resolve();
    assert.equal(html.includes('<meta http-equiv="refresh"'), Boolean(pending));
    assert.equal(panel(html).includes('<audio'), !pending, pending ?? 'ready');
    // DH-2898: a task's page says what the task is before it shows what its runs made.
    if (!pending) assert.deepEqual(['<h2>Description</h2>', 'class="muted empty-sections"', 'id="featured-results"', '<h2>History</h2>'].map((part) => html.indexOf(part)).filter((at, i, all) => at > (all[i - 1] ?? -1)).length, 4, 'description, sections, results, history');
  }
  const gallery = panel(await page(f.url, task));
  for (const text of ['Featured results', 'still.png', name, run(1), run(2), '<video', '<audio', a.url(a.items[0]).pathname, b.url(b.items[0]).pathname]) assert.ok(gallery.includes(text), text);
  assert.match(gallery, /Featured results[^()]*\(5\)/);
  assert.doesNotMatch(gallery, /autoplay|secret|private|draft.png/i);
  for (const html of [gallery, panel(mixed)]) {
    assert.ok(html.includes('<summary'), 'keyboard disclosure for selected picture');
    assert.doesNotMatch(html, /<img[^>]* src=/);
  }
  for (const n of [1, 2]) assert.ok(gallery.includes(`href="${run(n)}" title="${ID(n)}" aria-label="Run ${ID(n)}">Run ${ID(n).slice(0, 8)}<`));
  assert.equal((await fetch(a.url(a.items[0]))).status, 200);

  const { binary, reason } = findBrowser();
  if (binary) {
    const browser = await openBrowser(binary);
    try {
      const preview = async ({ evaluate, sessionId }) => {
        assert.equal(await evaluate(`(() => {
          const panel = document.querySelector('#featured-results');
          window.pictures = panel.querySelectorAll('details');
          if (!pictures.length) throw Error('Missing keyboard picture preview');
          window.toggleDone = () => new Promise(resolve => pictures[0].addEventListener('toggle', resolve, { once: true }));
          window.toggled = toggleDone();
          window.loaded = new Promise(resolve => pictures[0].querySelector('img').addEventListener('load', resolve, { once: true }));
          pictures[0].querySelector('summary').focus();
          return [...panel.querySelectorAll('audio,video')].every(el => el.paused && !el.autoplay) &&
            !performance.getEntriesByType('resource').some(r => r.name.includes('/media/')) &&
            [...pictures].every(d => !d.open && !d.querySelector('img[src]'));
        })()`), true);
        for (const type of ['keyDown', 'keyUp']) await browser.send('Input.dispatchKeyEvent', { type, key: ' ', code: 'Space', windowsVirtualKeyCode: 32 }, sessionId);
        assert.equal(await evaluate(`(async () => {
          if (!pictures[0].open) throw Error('Space did not open preview: ' + document.activeElement.outerHTML.slice(0,120));
          const img = pictures[0].querySelector('img');
          await toggled;
          if (!img.src) throw Error('Preview opened without requesting the picture');
          await loaded;
          await img.decode();
          return img.alt === 'still.png' && img.currentSrc === '${a.url(a.items[0]).href}' && img.clientWidth > 0 &&
            img.getBoundingClientRect().right <= innerWidth && !pictures[1].open;
        })()`), true);
        for (const open of [false, true, false]) {
          await evaluate('window.toggled = toggleDone(); true');
          for (const type of ['keyDown', 'keyUp']) await browser.send('Input.dispatchKeyEvent', { type, key: ' ', code: 'Space', windowsVirtualKeyCode: 32 }, sessionId);
          assert.equal(await evaluate(`(async () => {
            if (pictures[0].open !== ${open}) return false;
            await toggled;
            return performance.getEntriesByName(pictures[0].querySelector('img').src).length === 1;
          })()`), true);
        }
        assert.equal(await evaluate(`(async () => {
          const failed = new Promise(resolve => new MutationObserver(resolve).observe(pictures[1], { childList: true, subtree: true }));
          pictures[1].open = true;
          await failed;
          return pictures[1].innerText.includes('Unavailable') && pictures[0].querySelector('img').naturalWidth > 0;
        })()`), true);
      };
      for (const width of [390, 1440]) for (const scheme of ['light', 'dark']) {
        const features = [{ name: 'prefers-color-scheme', value: scheme }];
        for (const suffix of ['', '?layout=links']) {
          await withPage(browser, new URL('/p/shop/task/DH-1' + suffix, f.url).href, { width, features }, preview);
        }
        await withPage(browser, new URL(run(1), f.url).href, { width, features }, async ({ evaluate, sessionId }) => {
          await preview({ evaluate, sessionId });
          assert.equal(await evaluate(`(() => {
            const link = document.querySelector('#featured-results a[href*="/media/"]');
            link.focus();
            return link === document.activeElement && link.getBoundingClientRect().right <= innerWidth;
          })()`), true);
          const opened = [];
          const off = browser.on(message => {
            if (message.sessionId === sessionId && message.method === 'Page.windowOpen') opened.push(message.params.url);
          });
          for (const type of ['keyDown', 'keyUp']) await browser.send('Input.dispatchKeyEvent', { type, key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 }, sessionId);
          off();
          assert.deepEqual(opened, [a.url(a.items[0]).href]);
        });
        for (const layout of ['list', 'board']) await withPage(browser, new URL('/p/shop/tasks?layout=' + layout, f.url).href, { width, features }, async page => {
          assert.equal(await page.evaluate(`(async () => {
            const list = document.querySelector('.task-list, .stage-board');
            const swapped = new Promise(resolve => {
              const observer = new MutationObserver(() => {
                if (!document.querySelector('.task-pane #featured-results')) return;
                observer.disconnect();
                resolve();
              });
              observer.observe(document.body, { childList: true, subtree: true });
            });
            [...list.querySelectorAll('.task-link')].find(link => link.textContent === 'DH-1').click();
            await swapped;
            return list.isConnected && !!document.querySelector('.task-pane #featured-results');
          })()`), true);
          await preview(page);
        });
        const preload = `const interval = window.setInterval; window.setInterval = (fn, ms) => ms === ${LIVE_MS} ? (window.refreshMediaTest = fn) : interval(fn, ms)`;
        await withPage(browser, new URL(task, f.url).href, { width, features, preload }, async ({ evaluate, sessionId }) => {
          await preview({ evaluate, sessionId });
          assert.equal(await evaluate(`(() => {
            const panel = document.querySelector('#featured-results');
            const heading = panel.querySelector('h2');
            const links = [...panel.querySelectorAll('a[href*="/workflows/run/"]')];
            const origins = new Set(links.map(a => a.textContent));
            if (origins.size !== 2 || !links.every(a => a.pathname.endsWith('/' + a.title) &&
              a.textContent.length < a.title.length && a.getBoundingClientRect().right <= innerWidth)) return false;
            if (getComputedStyle(heading).color === getComputedStyle(panel).color ||
              ![...panel.querySelectorAll('article')].every(card =>
                getComputedStyle(card.querySelector('.media-type')).backgroundColor !== 'rgba(0, 0, 0, 0)' &&
                card.scrollWidth <= card.clientWidth)) return false;
            window.player = panel.querySelector('audio');
            const link = panel.querySelector('a[href*="/media/"]');
            link.focus();
            return document.activeElement === link && panel.scrollWidth <= panel.clientWidth && panel.getBoundingClientRect().right <= innerWidth &&
              [...panel.querySelectorAll('audio,video')].every(el => el.controls && el.preload === 'none' && el.paused && el.getAttribute('aria-label') && el.clientWidth <= panel.clientWidth);
          })()`), true);
          await evaluate('player.focus(); window.started = new Promise((ok, fail) => { player.onplaying = () => ok(true); player.onerror = () => fail(Error("WAV failed")); }); true');
          for (const type of ['keyDown', 'keyUp']) await browser.send('Input.dispatchKeyEvent', { type, key: ' ', code: 'Space', windowsVirtualKeyCode: 32 }, sessionId);
          assert.equal(await evaluate('started'), true);
          assert.equal(await evaluate(`(async () => {
            player.currentTime = 3;
            await refreshMediaTest();
            return !!document.querySelector('.live-updated') && player.isConnected && !player.paused && player.currentTime >= 3;
          })()`), true);
        });
      }
    } finally { await browser.close(); }
  } else t.diagnostic(reason);

  writeJournal(f.dir, f.b, Array.from({ length: 60 }, (_, i) => ({ run: ID(i + 1), task: 'DH-1', verdict: 'passed', record: false })));
  const stat = t.mock.method(fs, 'lstatSync');
  const open = t.mock.method(fs, 'openSync');
  const asyncOpen = t.mock.method(fs.promises, 'open');
  await page(f.url, task);
  const reads = mock => mock.mock.calls.map(c => String(c.arguments[0])).filter(p => p.includes('hb-deliverables'));
  const root = path.join(f.dir, 'hb-deliverables', 'DH-1');
  const visited = new Set(reads(stat).map(p => path.relative(root, p).split(path.sep)[0]).filter(id => id.startsWith('0000')));
  assert.equal(visited.size, 16);
  assert.deepEqual(reads(asyncOpen), []);
  assert.deepEqual(reads(open).filter(p => !p.endsWith('manifest.json')), []);
});
