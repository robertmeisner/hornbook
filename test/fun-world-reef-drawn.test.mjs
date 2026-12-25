// The glowing reef in a real browser that draws 3D on the processor: in the first view of a failed landing the page needs no move of the eye to find what
// matters, its pictures are not empty, and going to another world and back leaves nothing behind. The page is that of `node test/fun-stage-page.mjs`.
// Software 3D is slow: only the first view is drawn at its real size, the changes of world are counted in a very small picture.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import test, { after, before, describe } from 'node:test';
import { servePage } from './fun-stage-page.mjs';
import { findBrowser, inPage, openBrowser } from './ui-drawn-browser.mjs';

let lookup;
try { lookup = findBrowser(); } catch (e) { lookup = { error: e }; }
const skip = lookup.reason ?? false, folder = new URL('../components/fun-worlds/worlds/reef/index.js', import.meta.url);
let browser = null, page = null;
/** Opens the page with the reef and runs `fn(arg, tools)` in it. tools.drawn(n) waits until n more pictures came. */
const inReef = (address, fn, arg = null, width = 1440) => inPage(browser, `${page.url}?direct=1&calm=1&look=dark&world=reef&${address}`,
  { width, scheme: 'dark', motion: 'no-preference' }, `async (arg) => {
  const until = async (what) => { while (!what()) await new Promise((r) => requestAnimationFrame(r)); };
  await until(() => window.fun.ready || window.fun.errors.length);
  const { stage } = window.fun, drawn = async (n) => { const from = stage.info().pictures; await until(() => stage.info().pictures >= from + n); };
  return (${fn})(arg, { stage, drawn });
}`, arg);

describe('the glowing reef, drawn', { skip }, () => {
  before(async () => {
    if (lookup.error) throw lookup.error;
    page = await servePage(); browser = await openBrowser(lookup.binary, { software3d: true, commandMs: 120000 });
  });
  after(async () => { await browser?.close(); await page?.close(); });
  const there = () => assert.ok(existsSync(folder), 'the page has no world reef');

  for (const width of [1440, 390]) {
    test(`at ${width} pixels the first view of a failed landing shows it, the stopped agent, what waits and a finished task, and each answers when pointed at`, async () => {
      there(); const seen = await inReef('moment=failed&bare=1', async (arg, { stage, drawn }) => {
        await drawn(4); const canvas = document.querySelector('canvas'), { state, finished } = fun.moments.failed; canvas.setPointerCapture = () => {}; let time = 1000;
        const send = (type, { x, y }) => {
          const e = new PointerEvent(type, { pointerId: 1, pointerType: 'mouse', clientX: x, clientY: y, bubbles: true }); Object.defineProperty(e, 'timeStamp', { value: time }); canvas.dispatchEvent(e);
        };
        const answers = (id) => {
          const at = stage.where(id); if (!at?.seen || at.x < 0 || at.y < 0 || at.x > innerWidth || at.y > innerHeight) return `${id} is out of sight: ${JSON.stringify(at)}`;
          send('pointermove', at); const pointed = canvas.style.cursor === 'pointer'; time += 5000; send('pointerdown', at); send('pointerup', at); const chosen = fun.chosen.at(-1);
          return pointed && chosen === id ? null : `${id} is there, and pointing at it finds ${chosen}`;
        };
        const stopped = state.agents.find((a) => a.stopped).id, wrong = ['landing', stopped, 'needs'].map(answers).filter(Boolean);
        // one of the newest finished tasks, as they stand in front of the hill
        const done = finished.slice(-40).map((f) => answers(`task:${f.id}`)); if (!done.includes(null)) wrong.push(`no finished task answers: ${done[0]}`);
        return { wrong, width: innerWidth, errors: fun.errors, failed: fun.failed };
      }, null, width);
      assert.equal(seen.width, width); assert.deepEqual(seen.wrong, []); assert.deepEqual([seen.errors, seen.failed], [[], []]);
    });
  }

  for (const moment of ['busy', 'failed']) {
    test(`the ${moment} moment gives a picture that is not empty`, async () => {
      there(); const seen = await inReef(`moment=${moment}&size=640x400`, async (arg, { drawn }) => {
        await drawn(3); const canvas = document.querySelector('canvas'), small = document.createElement('canvas'); small.width = 90; small.height = 56;
        // read in the turn in which it was drawn, after the stage: later the browser has thrown the picture away
        const pen = small.getContext('2d', { willReadFrequently: true }), colours = await new Promise((done) => {
          const read = () => {
            pen.drawImage(canvas, 0, 0, 90, 56); const d = pen.getImageData(0, 0, 90, 56).data, set = new Set();
            for (let i = 0; i < d.length; i += 4) if (d[i + 3]) set.add([d[i], d[i + 1], d[i + 2]].map((x) => x >> 4).join());
            if (set.size > 1) done(set.size); else requestAnimationFrame(read);
          };
          setTimeout(() => requestAnimationFrame(read));
        });
        return { colours, errors: fun.errors, failed: fun.failed };
      });
      assert.ok(seen.colours > 12, `${seen.colours} colours`); assert.deepEqual([seen.errors, seen.failed], [[], []]);
    });
  }

  test('over ten changes to the example world and back it holds as many shapes, pictures and programs at every visit from the second on', async () => {
    there(); const { rows, errors } = await inReef('moment=failed&size=160x100&still=1', async (arg, { stage, drawn }) => {
      const rows = {}, count = async () => { await drawn(2); const { world, geometries, textures, programs } = stage.info(); (rows[world] ??= []).push([geometries, textures, programs].join()); };
      await count(); for (let i = 0; i < 20; i++) { await stage.world(i % 2 ? 'reef' : '_template'); await count(); }
      return { rows, errors: fun.errors };
    });
    assert.deepEqual(errors, []); assert.deepEqual(Object.keys(rows).sort(), ['_template', 'reef']); assert.equal(rows.reef.length, 11);
    for (const [world, counts] of Object.entries(rows)) { const again = counts.slice(1); assert.deepEqual([...new Set(again)], [again[0]], world); }
  });
});
