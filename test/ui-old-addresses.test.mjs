// The addresses of the page that Live took the place of (DH-3004): every one leads to the place that tells the same now,
// with one project and with all of them. The first case follows what the server answers. The second opens the addresses
// with a part after `#` in a real browser that remembers a 3D world, as only a browser knows that part: each ends at the
// named part of the plain page, or at the view that has it now. Without a browser that case is skipped with the reason.
import assert from 'node:assert/strict';
import test, { after, before, describe } from 'node:test';
import { withPage } from '../src/ui-inspect.mjs';
import { findBrowser, openBrowser } from './ui-drawn-browser.mjs';
import { clock, project, row, serve } from './ui-fun-fixture.mjs';

// Old address without its first part, where it leads for all projects (shop is the first one) and for shop alone.
const SERVED = [
  ['', '/live', '/p/shop/live'],
  ['?something=else', '/live', '/p/shop/live'],
  ['?quality=1', '/p/shop/metrics?projects=1', '/p/shop/metrics?projects=1'],
];
const PARTS = [
  ['#something-else', '/live', '/p/shop/live'],
  ['#needs-you', '/live#part-first', '/p/shop/live#part-first'],
  ['#running-now', '/live#part-agents', '/p/shop/live#part-agents'],
  ['#tasks-per-stage', '/live#part-projects', '/p/shop/live#part-way'],
  ['#done', '/live#part-done', '/p/shop/live#part-done'],
  ['#failed-attempts', '/live#part-first', '/p/shop/workflows?ended=failed'],
  ['#quality', '/p/shop/metrics?projects=1', '/p/shop/metrics?projects=1'],
];

function fixture(time) {
  const shop = project('shop', time, { tasks: [row('DH-1', 'A basket that remembers', 'IMPLEMENTING'), row('DH-2', 'Clear prices', 'VERIFY')], needsYou: [{ id: 'DH-2', outcome: 'Acceptance', waitsOn: 'the owner' }] });
  shop.worlds(true);
  shop.work(1, 'DH-1');
  return [shop, project('mill', time)];
}

test('an old address leads to the place that tells the same now, for all projects and for one', async (t) => {
  const time = clock(), page = await serve(t, time, fixture(time));
  const leads = SERVED.flatMap(([rest, all, one]) => [[`/overview${rest}`, all], [`/p/shop/overview${rest}`, one]]);
  for (const [from, to] of [...leads, ['/p/shop/manual/overview', '/p/shop/manual/fun-mode']]) {
    const got = await page.get(from);
    assert.deepEqual([got.status, got.location], [302, to], from);
    assert.equal((await page.get(to)).status, 200, to);
  }
  for (const gone of ['/p/nobody/overview', '/overview/more', '/p/shop/overview/more']) assert.equal((await page.get(gone)).status, 404, gone);
});

let lookup;
try { lookup = findBrowser(); } catch (e) { lookup = { error: e }; }

describe('an old address with a part, in a browser that remembers a 3D world', { skip: lookup.reason ?? false }, () => {
  let browser;
  before(async () => { if (lookup.error) throw lookup.error; browser = await openBrowser(lookup.binary); });
  after(() => browser?.close());

  // Opens an address with the world kept, in a browser that lets it open by itself, and answers what `fn` first gives, also while the page moves on to another address.
  const remembers = "if (!sessionStorage.getItem('met')) { sessionStorage.setItem('met', '1'); localStorage.setItem('hb-fun-world', 'city'); }";
  const seen = (address, fn) => withPage(browser, address, { width: 1440, preload: remembers, features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] }, async ({ evaluate }) => {
    for (const end = performance.now() + 20000; ;) {
      try { const got = await evaluate(`(${fn})()`); if (got) return got; } catch (e) { if (!/navigated|context|not find/i.test(e.message)) throw e; }
      if (performance.now() > end) throw new Error(`${address}: never seen: ${fn}, at ${await evaluate('location.href')}`);
      await new Promise((ok) => setTimeout(ok, 30));
    }
  });
  // Live once its own script has drawn it, or another view once it is there. This browser draws no 3D, so a world the page
  // chose leaves its sentence as soon as these two files are loaded, and is no longer kept.
  const settled = async () => {
    if (document.readyState !== 'complete' || location.pathname.endsWith('/overview')) return null;
    const live = document.querySelector('.fun-page');
    if (live && (!document.querySelector('.fun-time') || /Reading what was finished/.test(live.textContent) || !document.querySelector('#fun-choice [aria-current]'))) return null;
    if (live) { await Promise.all(['door', 'finished'].map((name) => import(`/hb-ui/fun/stage/${name}.js`))); await new Promise((ok) => { setTimeout(ok, 0); }); }
    const part = location.hash.startsWith('#part-') && document.getElementById(location.hash.slice(1)), box = part && part.getBoundingClientRect();
    // The page went down to the part, which stands above the time strip; near the end of the page it is not at the top.
    if (part && !(box.top >= 0 && box.bottom <= document.querySelector('.fun-time').getBoundingClientRect().top && (scrollY > 0 || box.top < 200))) return null;
    return { at: location.pathname + location.search + location.hash, part: Boolean(part), world: document.getElementById('fun-world-said')?.textContent ?? '', kept: localStorage.getItem('hb-fun-world') };
  };

  test('each part ends at its new place on the plain page, or at the view that has it now, and the world stays kept', async (t) => {
    const time = clock(Date.now()), page = await serve(t, time, fixture(time)), at = (rel) => new URL(rel, page.url).toString();
    for (const [hash, all, one] of PARTS.slice(1)) for (const [from, to] of [[`/overview${hash}`, all], [`/p/shop/overview${hash}`, one]]) {
      assert.deepEqual(await seen(at(from), settled), { at: to, part: to.includes('#'), world: '', kept: 'city' }, from);
    }
    // A part named by its new name keeps to the plain page too; without one, and with a name nobody knows, the world opens.
    assert.deepEqual(await seen(at('/p/shop/live#part-landing'), settled), { at: '/p/shop/live#part-landing', part: true, world: '', kept: 'city' });
    for (const from of ['/overview', `/overview${PARTS[0][0]}`, '/p/shop/live']) assert.match((await seen(at(from), settled)).world, /3D/, `${from} opens the world again`);
  });

  test('where nothing waits for a person, that part ends at the top of Live', async (t) => {
    const time = clock(Date.now()), page = await serve(t, time, fixture(time));
    const got = await seen(new URL('/p/mill/overview#needs-you', page.url).toString(), settled);
    assert.deepEqual([got.world, got.kept, got.at.split('#')[0]], ['', 'city', '/p/mill/live']);
  });
});
