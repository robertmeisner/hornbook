import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { statePath } from '../src/names.mjs';
import { withPage } from '../src/ui-inspect.mjs';
import { LIVE_MS } from '../src/ui-live.mjs';
import { WORKFLOWS_VIEW } from '../src/ui-workflows.mjs';
import { findBrowser, openBrowser } from './ui-drawn-browser.mjs';
import { detailFixture, ID } from './ui-run-detail-helpers.mjs';
import { kept, png } from './ui-media-helpers.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { writeJournal } from './ui-workflow-helpers.mjs';

function expectedManifests(dir, paths = path) {
  const root = paths === path.win32 ? dir.toLowerCase() : dir;
  return [1, 2, 3, 4, 6, 7].map(n => paths.join(root, 'hb-deliverables', 'DH-1', ID(n), 'manifest.json'));
}

test('manifest expectations preserve case below the Windows checkout', () => {
  const expected = expectedManifests('C:/MyShop', path.win32);
  assert.deepEqual(expected, [1, 2, 3, 4, 6, 7].map(n =>
    `c:\\myshop\\hb-deliverables\\DH-1\\${ID(n)}\\manifest.json`));
});

test('only visible, launch-authorized selections get shortcuts, using manifests alone', async t => {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'Results-Link-'));
  const now = Date.parse('2026-12-10T12:00Z');
  const at = i => new Date(now - i * 1000).toISOString();
  writeJournal(dir, { root: dir }, Array.from({ length: 100 }, (_, i) => ({
    run: ID(i + 1), task: 'DH-1', launch: i !== 4, verdict: 'passed', at: at(i + 1), record: false,
  })));
  const lane = statePath(dir, 'integration', 'lane', 'lane-1', 'lane.json');
  fs.mkdirSync(path.dirname(lane), { recursive: true });
  fs.writeFileSync(lane, JSON.stringify({ id: 'lane-1', outcome: 'landed', closed: at(0), steps: [{ task: 'DH-1' }], conflicts: [] }));
  const files = [1, 2, 3, 4, 5, 6, 7, 8].map(n => kept({ dir }, n, { [n === 6 ? 'trace.log' : 'out.png']: png }));
  files[1].items[0].preview = false;
  files[1].save();
  files[2].save({ run: ID(1) });
  files[3].items[0].source = 'project';
  files[3].save();
  const stat = t.mock.method(fs, 'lstatSync');
  const open = t.mock.method(fs, 'openSync');
  const asyncOpen = t.mock.method(fs.promises, 'open');
  const network = t.mock.method(globalThis, 'fetch', () => assert.fail('unexpected request'));
  const html = await WORKFLOWS_VIEW.route({ project: { dir, key: 'my shop' }, parts: ['p', 'my shop', 'workflows'],
    query: new URLSearchParams(), ctx: { now, ownRuns: async () => ({ runs: [] }) } });
  assert.match(html, /data-landing="lane-1"/);
  assert.deepEqual([...html.matchAll(/href="([^"]+#featured-results)"/g)].map(m => m[1]),
    [1, 7].map(n => '/p/my%20shop/workflows/run/' + ID(n) + '#featured-results'));
  assert.doesNotMatch(html, /\/media\//);
  const reads = fn => fn.mock.calls.map(c => String(c.arguments[0])).filter(p => p.includes('hb-deliverables'));
  assert.deepEqual(reads(open), expectedManifests(dir));
  assert.deepEqual(reads(asyncOpen), []);
  assert.ok(reads(stat).every(p => !p.includes(ID(8)) && !p.includes(path.sep + 'files')));
  assert.equal(network.mock.callCount(), 0);
});

test('Results stays keyboard accessible through refresh beside the Steps button', async t => {
  const { binary, reason } = findBrowser();
  if (!binary) return t.skip(reason);
  const f = await detailFixture();
  t.after(f.close);
  kept(f, 5, { 'out.png': png });
  const browser = await openBrowser(binary);
  t.after(() => browser.close());
  const preload = `const interval = window.setInterval; window.setInterval = (fn, ms) => ms === ${LIVE_MS} ? (window.refreshRuns = fn) : interval(fn, ms)`;
  for (const width of [390, 1440]) for (const scheme of ['light', 'dark']) {
    const features = [{ name: 'prefers-color-scheme', value: scheme }];
    await withPage(browser, new URL('/p/shop/workflows', f.url).href, { width, features, preload }, async ({ evaluate, sessionId }) => {
      assert.equal(await evaluate(`(async () => {
        const row = document.querySelector('tr[data-run="${ID(5)}"]');
        row.querySelector('a[href$="#featured-results"]').focus();
        await refreshRuns();
        const a = document.activeElement;
        if (!a.closest('[data-live="runs"].live-updated')) return false;
        const box = a.getBoundingClientRect();
        const current = a.closest('tr');
        current.querySelector('td').click();
        if (!current.matches('.selected')) return false;
        const steps = current.querySelector('button.run-pick');
        if (steps.getAttribute('aria-expanded') !== 'true') return false;
        // DH-2917: a click on the open row's button closes it.
        steps.click();
        if (steps.getAttribute('aria-expanded') !== 'false') return false;
        return a.textContent.trim() === '★ Results' && a.getAttribute('aria-label').includes('${ID(5)}')
          && a.hash === '#featured-results' && box.width > 0 && box.left >= 0 && box.right <= innerWidth
          && document.documentElement.scrollWidth <= innerWidth && !performance.getEntriesByType('resource').some(r => r.name.includes('/media/'));
      })()`), true, width + ' ' + scheme);
      const loaded = Promise.withResolvers();
      const off = browser.on(m => {
        if (m.sessionId === sessionId && m.method === 'Page.loadEventFired') loaded.resolve();
      });
      try {
        await browser.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 }, sessionId);
        const timer = setTimeout(() => loaded.reject(Error('Results navigation did not load')), browser.commandMs);
        try { await loaded.promise; } finally { clearTimeout(timer); }
        assert.equal(await evaluate('document.querySelector(":target")?.id'), 'featured-results');
      } finally { off(); }
    });
  }
});
