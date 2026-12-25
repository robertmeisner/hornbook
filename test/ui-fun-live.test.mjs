// Live in the frame of the other views (DH-2947), in a real browser: the menu and the choice of project stand beside the
// page on a wide window and on a phone, and the frame's own refresh touches neither a replay nor an open day. Without a
// browser the cases are skipped with the reason.
import assert from 'node:assert/strict';
import test, { after, before, describe } from 'node:test';
import { ledgerTip } from '../src/ui-project.mjs';
import { withPage } from '../src/ui-inspect.mjs';
import { git } from './backlog-helpers.mjs';
import { drawn, findBrowser, openBrowser } from './ui-drawn-browser.mjs';
import { clock, project, row, serve } from './ui-fun-fixture.mjs';

const TASKS = [row('DH-1', 'A basket that remembers what a person put in it', 'IMPLEMENTING'), row('DH-2', 'Clear prices', 'VERIFY'), row('DH-3', 'Gift cards', 'DONE'), row('DH-4', 'Night colours', 'REFINING')];
let lookup;
try { lookup = findBrowser(); } catch (e) { lookup = { error: e }; }

describe('Live beside the menu, in a browser', { skip: lookup.reason ?? false }, () => {
  let browser;
  before(async () => { if (lookup.error) throw lookup.error; browser = await openBrowser(lookup.binary); });
  after(() => browser?.close());

  // Opens an address and hands on `see(fn)`, which waits in the page until fn() gives something and answers it.
  const open = (address, { width, preload }, use) => withPage(browser, address, { width, preload }, ({ evaluate }) =>
    use((fn) => evaluate(`(async () => { for (const end = Date.now() + 20000; Date.now() < end;) { const got = (${fn})(); if (got) return got; await new Promise((ok) => setTimeout(ok, 50)); } throw new Error('never seen in the page: ' + ${JSON.stringify(String(fn))}); })()`)));

  function busy(time) {
    const shop = project('shop', time, { tasks: TASKS });
    shop.receipt('DH-3', 'owner-decision');
    git(shop.dir, 'push', '-q', '-f', 'origin', 'refs/remotes/origin/hb/backlog:refs/heads/hb/backlog');
    shop.landed('lane-0', ['DH-9'], { tests: 4 });
    shop.work(1, 'DH-1');
    shop.landing('lane-1', ['DH-2']);
    shop.results('lane-1', 'results-bb.json.live', { 'test/a.test.mjs': 'passed', 'test/prices.test.mjs': 'failed' });
    return shop;
  }

  test('on a wide window and on a phone the menu and the choice of project stand beside the page, and nothing is cut off', async (t) => {
    const time = clock(Date.now()), shop = busy(time), page = await serve(t, time, [shop, project('shelf', time)]);
    for (const at of ['live', 'p/shop/live']) {
      for (const width of [1440, 390]) await open(page.url + at, { width }, async (see) => {
        const seen = await see(() => {
          const strip = document.querySelector('.fun-time'), side = document.querySelector('.sidebar');
          if (!strip) return null;
          const ended = () => { for (const a of document.getAnimations()) if (a.effect.getComputedTiming().endTime !== Infinity) a.finish(); };
          const places = [...document.querySelectorAll('#project-switcher option')].map((o) => o.value), button = document.querySelector('.menu-button');
          const under = (el) => { const b = el.getBoundingClientRect(); return el.contains(document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2)); };
          if (button.checkVisibility()) button.click();
          const reached = [...document.querySelectorAll('nav.sections a')].map((a) => { a.scrollIntoView({ block: 'nearest' }); return under(a); });
          const apart = () => strip.getBoundingClientRect().left - side.getBoundingClientRect().right;
          const wide = innerWidth > 760, unfolded = wide ? apart() : 0;
          ended();
          document.documentElement.dataset.menu = 'folded';
          ended();
          const folded = wide ? apart() : 0, left = strip.getBoundingClientRect().left;
          delete document.documentElement.dataset.menu;
          const lines = (el) => { const range = document.createRange(); range.selectNodeContents(el); return new Set([...range.getClientRects()].map((r) => Math.round(r.top))).size; };
          return { places, reached, unfolded, folded, left, broken: wide ? [...document.querySelectorAll('.fun-name')].filter((e) => !/ /.test(e.textContent) && lines(e) > 1).map((e) => e.textContent) : [],
            sideways: document.documentElement.scrollWidth - document.documentElement.clientWidth, chosen: document.getElementById('project-switcher').value };
        });
        const what = `${at} at ${width}`;
        assert.deepEqual(seen.places, ['/live', '/p/shop/live', '/p/shelf/live'], `${what}: another project, or all of them, stays on Live`);
        assert.equal(seen.chosen, `/${at}`, what);
        assert.ok(seen.reached.length >= 8 && seen.reached.every(Boolean), `${what}: every entry of the menu can be pressed: ${seen.reached}`);
        assert.deepEqual([seen.unfolded, seen.folded, seen.sideways, seen.broken], [0, 0, 0, []], `${what}: the strip starts where the menu ends, open and folded, nothing scrolls sideways and no name of a station breaks`);
        assert.equal(seen.left, width === 1440 ? 64 : 0, what);
      });
      assert.deepEqual((await drawn(browser, at, page.url + at)).map((d) => d.line), []);
    }
  });

  test('the counters follow the work while a replay runs and a day stands open, and the page is not loaded again', async (t) => {
    const time = clock(Date.now()), shop = busy(time);
    let release, moved = false, held = false;
    const reading = new Promise((ok) => { release = ok; });
    // The next reading of the backlog waits for the test, so the shown one grows old meanwhile.
    const taskRead = async ({ dir }, [what]) => {
      if (what === 'list') return { tasks: shop.tasks };
      if (what !== 'report' || !moved) throw new Error('not read in this test');
      held = true;
      await reading;
      return { ledger: ledgerTip({ dir }), needsYou: [{ id: 'DH-2', outcome: 'Acceptance', waitsOn: 'the owner' }], done: [] };
    };
    t.after(() => release());
    const page = await serve(t, time, [shop], { taskRead, refreshMs: 100 });
    // The frame asks every 15 seconds; here sooner.
    const preload = 'if (window === top) { const every = setInterval; window.setInterval = (fn, ms, ...more) => every(fn, ms === 15000 ? 200 : ms, ...more); }';
    await open(`${page.url}p/shop/live`, { width: 1440, preload }, async (see) => {
      await see(() => {
        const play = document.querySelector('[data-do=play]'), day = document.querySelector('[data-day]');
        if (!play || !day) return false;
        if (!globalThis.sameLoad) { globalThis.sameLoad = true; [...document.querySelectorAll('[data-day]')].at(-1).click(); play.click(); }
        return document.querySelector('.fun-opened') && document.querySelector('#fun-stage.playing');
      });
      const counters = () => see(() => document.querySelector('.counters')?.textContent);
      assert.match(await counters(), /0 need you/);
      moved = true;
      shop.receipt('DH-2', 'verify');
      for (const end = Date.now() + 20000; !held && Date.now() < end;) await new Promise((ok) => { setImmediate(ok); });
      assert.ok(held, 'the newer backlog is being read');
      time.forward(200);
      await see(() => /Backlog 3 min old/.test(document.querySelector('.counters')?.textContent));
      const kept = () => ({ load: globalThis.sameLoad === true, playing: Boolean(document.querySelector('#fun-stage.playing')), day: document.querySelector('.fun-opened')?.textContent.includes('DH-3') ?? false });
      assert.deepEqual(await see(kept), { load: true, playing: true, day: true }, 'while the mark stands');
      release();
      await see(() => { const said = document.querySelector('.counters')?.textContent ?? ''; return /1 need you/.test(said) && !/old/.test(said); });
      assert.deepEqual(await see(kept), { load: true, playing: true, day: true }, 'when the mark has gone and the counter has changed');
    });
  });
});
