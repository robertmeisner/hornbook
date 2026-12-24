// The notices of Fun mode (DH-2901): a notice and the explaining bubble stay above the strip of the last day, and a
// landing is told in plain words. The last case works the page in a real browser.
import assert from 'node:assert/strict';
import test, { after, before, describe } from 'node:test';
import { findBrowser, openBrowser } from './ui-drawn-browser.mjs';
import { ID, clock, project, row, serve } from './ui-fun-fixture.mjs';
import { withPage } from '../src/ui-inspect.mjs';

const missing = (e) => { if (e.code === 'ERR_MODULE_NOT_FOUND') return {}; throw e; };
const { bubbleAt, noticeAt } = await import('../src/ui-assets/fun/place.mjs').catch(missing);
const { moments } = await import('../src/ui-assets/fun/now.mjs');
const { draw } = await import('../src/ui-assets/fun/draw.mjs');
const made = (fn, what) => assert.equal(typeof fn, 'function', `Fun mode works out ${what}`);

// `foot` is the upper edge of the strip, `height` the edge of the window.
const WINDOWS = [{ name: 'a phone', width: 390, height: 844, foot: 694 }, { name: 'a wide window', width: 1440, height: 900, foot: 790 }];
const thing = (top, left = 20) => ({ left, right: left + 300, top, bottom: top + 60, width: 300, height: 60 });
const w = 220, h = 40;
// Gives out the places of `n` notices at one thing, one after the other.
const places = (n, rect, width, foot) => Array.from({ length: n }).reduce((taken) => [...taken, { w, h, ...noticeAt({ rect, w, h, width, foot, taken }) }], []);

test('no notice reaches below the upper edge of the strip, and without a strip each stands where it stood', () => {
  made(noticeAt, 'the place of a notice');
  for (const { name, width, height, foot } of WINDOWS) {
    for (const [what, rect, n] of [['a thing below the window', thing(height + 700), 1], ['a thing behind the strip', thing(foot + 20), 1], ['five at one place', thing(foot - 30), 5], ['more than fit', thing(foot + 20), 40]]) {
      const given = places(n, rect, width, foot);
      assert.deepEqual(given.filter((p) => p.top + h > foot || p.top < 0 || p.left < 0 || p.left + w > width), [], `${what} on ${name}`);
      if (n <= 5) assert.equal(new Set(given.map((p) => p.top)).size, n, `${what} on ${name}: none covers another`);
    }
    assert.deepEqual(places(5, thing(300), width, height).map((p) => [p.left, p.top]), [[28, 280], [28, 236], [28, 324], [28, 192], [28, 368]], `in the middle of ${name}`);
    assert.deepEqual(places(2, thing(height + 700, width - 40), width, height).map((p) => [p.left, p.top]), [[width - 228, height - 48], [width - 228, height - 92]], `below ${name} without a strip`);
  }
});

test('the bubble stands above the strip, also about something in it, and else beside its thing', () => {
  made(bubbleAt, 'the place of the bubble');
  for (const { name, width, height, foot } of WINDOWS) {
    const top = (rect, edge = foot) => bubbleAt({ rect, w: 300, h: 100, width, foot: edge }).top;
    assert.equal(top(thing(300)), 368, `below its thing on ${name}`);
    assert.equal(top(thing(foot - 64)), foot - 172, `above a thing that stands just over the strip on ${name}`);
    for (const under of [foot + 20, height + 700]) assert.equal(top(thing(under)), foot - 108, `a thing at ${under} on ${name}`);
    assert.equal(top(thing(height - 200), height), height - 132, `without a strip the edge of ${name} counts`);
  }
});

test('a landing is told once and in plain words, in the notice and in the list alike', () => {
  const at = '2026-12-20T09:59:59.000Z';
  const state = (lately) => ({ at: '2026-12-20T10:00:00.000Z', computer: { cpu: null, places: null }, projects: [{ key: 'shop', name: 'shop', release: null, waiting: 0, waits: [], stages: {}, tasks: [], runs: [], landing: null, lately, unknown: [] }] });
  for (const [outcome, tasks, words] of [
    ['landed', ['DH-2890'], 'DH-2890 landed'],
    ['landed', ['DH-1', 'DH-2'], 'DH-1 and DH-2 landed'],
    ['landed in part', ['DH-1', 'DH-2'], 'DH-1 and DH-2 landed in part'],
    ['failed', ['DH-1'], 'The landing of DH-1 failed its check'],
    ['given up', ['DH-1', 'DH-2'], 'The landing of DH-1 and DH-2 was given up'],
  ]) {
    const next = state([{ kind: 'landing', id: 'lane-1', tasks, outcome, at }]);
    assert.deepEqual(moments(state([]), next).map((m) => m.text), [words]);
    const line = /<a [^>]*class="fun-event[\s\S]*?<\/a>/.exec(draw(next))[0].replace(/<[^>]*>/g, '').trim();
    assert.equal(line, `${words} just now`);
  }
});

let lookup;
try { lookup = findBrowser(); } catch (e) { lookup = { error: e }; }
describe('the notices in a browser', { skip: lookup.reason ?? false }, () => {
  let browser;
  before(async () => { if (lookup.error) throw lookup.error; browser = await openBrowser(lookup.binary); });
  after(() => browser?.close());

  for (const width of [390, 1440]) test(`at ${width} pixels neither a notice nor the bubble lies over the strip`, async (t) => {
    const time = clock(), shop = project('shop', time, { tasks: [row('DH-1', 'Shorter checkout', 'IMPLEMENTING')] });
    shop.work(1, 'DH-1');
    const page = await serve(t, time, [shop]);
    await withPage(browser, new URL('/fun', page.url).toString(), { width }, async ({ sessionId, evaluate }) => {
      const wait = (what) => evaluate(`new Promise((done, fail) => { const end = setTimeout(() => fail(new Error(${JSON.stringify(what)})), 20000); (function look() { if (${what}) { clearTimeout(end); done(); } else requestAnimationFrame(look); })(); })`);
      const frames = () => evaluate('new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))');
      // How far what is seen of an element reaches below the upper edge of the strip; the sky cuts off what leaves it.
      const over = (selector) => evaluate(`(() => { const el = document.querySelector('${selector}'); if (!el.checkVisibility()) return 'it is not shown'; const sky = el.closest('.fun-sky'), edge = sky ? sky.getBoundingClientRect().bottom : Infinity; return Math.min(el.getBoundingClientRect().bottom, edge) - document.querySelector('.fun-time').getBoundingClientRect().top; })()`);
      await wait("document.querySelector('.fun-time')");
      // A tall head puts the card of the run below the window at every width.
      await evaluate("document.querySelector('.fun-top').style.marginBottom = '100vh'");
      assert.ok(await evaluate(`document.querySelector('a[data-key="run:${ID(1)}"]').getBoundingClientRect().top > innerHeight`), 'the card lies below the window');
      time.forward(2);
      shop.log(1, { type: 'node_complete', step: 'implement' }, { type: 'node_start', step: 'verify' });
      await wait("document.querySelector('.fun-moment.run-step')");
      assert.ok(await over('.fun-moment') <= 0, 'as it appears');
      await wait("getComputedStyle(document.querySelector('.fun-moment')).opacity === '1'");
      assert.ok(await over('.fun-moment') <= 0, 'as it stands');
      assert.ok(await evaluate("(() => { const s = document.querySelector('.fun-sky').getBoundingClientRect(), b = document.querySelector('.fun-moment').getBoundingClientRect(); return b.top >= s.top && b.bottom <= s.bottom; })()"), 'nothing of it is cut off');

      // The first station just above the strip: below it there is room in the window, but not above the strip.
      await evaluate("(() => { const foot = document.querySelector('.fun-time').getBoundingClientRect().top, stop = document.querySelector('.fun-stop'); scrollBy({ top: stop.getBoundingClientRect().bottom - foot + 4, behavior: 'instant' }); })()");
      await frames();
      const point = await evaluate("(() => { const b = document.querySelector('.fun-stop').getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2 }; })()");
      await browser.send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...point }, sessionId);
      await wait("!document.querySelector('.fun-about').hidden");
      assert.ok(await over('.fun-about') <= 0, 'the bubble of a station');

      // The strip grows while the bubble of the station with the focus stands there and a new notice is told.
      await evaluate("document.querySelector('.fun-stop').focus({ preventScroll: true })");
      time.forward(2);
      shop.log(1, { type: 'node_complete', step: 'verify' }, { type: 'node_start', step: 'review' });
      await wait("[...document.querySelectorAll('.fun-moment')].some((m) => m.textContent.endsWith('review'))");
      await evaluate("document.head.insertAdjacentHTML('beforeend', '<style>.fun-time{padding-bottom:120px!important}</style>')");
      await frames();
      assert.ok(await over('.fun-about') <= 0, 'the bubble over a strip that has grown');
      const low = await evaluate("Math.max(...[...document.querySelectorAll('.fun-moment')].map((m) => m.offsetTop + m.offsetHeight)) - document.querySelector('.fun-time').getBoundingClientRect().top");
      assert.ok(low <= 0, 'the notices over a strip that has grown');
    });
  });
});
