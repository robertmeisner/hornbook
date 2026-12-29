// DH-2902: the world First Light of Fun mode in a real browser that draws 3D on the processor: at the first sight one finds what matters, the picture is
// not empty, and coming back to the world leaves nothing behind. The page is that of `node test/fun-stage-page.mjs`. Without a browser the file is
// skipped with the reason.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import test, { after, before, describe } from 'node:test';
import { servePage } from './fun-stage-page.mjs';
import { findBrowser, inPage, openBrowser } from './ui-drawn-browser.mjs';

const there = existsSync(new URL('../components/fun-worlds/worlds/first-light/index.js', import.meta.url));
let lookup;
try { lookup = findBrowser(); } catch (e) { lookup = { error: e }; }
let browser = null, page = null;
/** Opens the page with the world and runs `fn(arg, { stage, drawn })` in it; drawn(n) waits until n more pictures came. A page that cannot start says why. */
const inWorld = (address, fn, arg = null, width = 1440) => {
  assert.ok(there, 'the world First Light is there: components/fun-worlds/worlds/first-light/index.js');     // else the page would wait for it
  return inPage(browser, `${page.url}?direct=1&calm=1&look=dark&world=first-light&${address}`, { width, scheme: 'dark', motion: 'no-preference' },
    `async (arg) => {
      const until = async (what) => { while (!what()) { if (window.fun.errors.length + window.fun.failed.length) throw new Error(JSON.stringify([fun.errors, fun.failed]));
        await new Promise((r) => requestAnimationFrame(r)); } };
      await until(() => window.fun.ready); const { stage } = window.fun;
      const drawn = async (n) => { const from = stage.info().pictures; await until(() => stage.info().pictures >= from + n); };
      return (${fn})(arg, { stage, drawn });
    }`, arg);
};

describe('the world First Light, drawn', { skip: lookup.reason ?? false }, () => {
  before(async () => {
    if (lookup.error) throw lookup.error;
    if (there) { page = await servePage(); browser = await openBrowser(lookup.binary, { software3d: true, commandMs: 120000 }); }
  });
  after(async () => { await browser?.close(); await page?.close(); });

  for (const [width, height] of [[1440, 900], [390, 844]]) {
    test(`at the first sight of a failed landing, ${width} pixels wide, what went wrong, what waits and a finished task are in sight and answer`, async () => {
      const seen = await inWorld(`moment=failed&still=1&size=${width}x${height}`, async (arg, { stage, drawn }) => {
        await drawn(3); const { state, finished } = fun.moments.failed, canvas = document.querySelector('canvas'), out = {}; canvas.setPointerCapture = () => {};
        const send = (type, { x, y }, time) => {
          const e = new PointerEvent(type, { pointerId: 1, pointerType: 'mouse', clientX: x, clientY: y, bubbles: true });
          Object.defineProperty(e, 'timeStamp', { value: time }); canvas.dispatchEvent(e);
        };
        const star = `task:${finished[state.done.listed - 1].id}`, stopped = state.agents.find((a) => a.stopped).id; let time = 1000;
        for (const [what, id] of Object.entries({ landing: 'landing', stopped, waits: 'needs', finished: star })) {
          const at = stage.where(id); send('pointerdown', at, time); send('pointerup', at, time += 40); time += 5000;
          out[what] = { id, at, chosen: fun.chosen.at(-1) }; stage.choose(null);
        }
        return { out, errors: fun.errors, failed: fun.failed };
      }, null, width);
      for (const [what, { id, at, chosen }] of Object.entries(seen.out)) {
        assert.ok(at?.seen && at.x > 0 && at.x < width && at.y > 0 && at.y < height, `${what} is in the picture: ${JSON.stringify(at)}`);
        assert.equal(chosen, id, `${what} answers when it is pointed at`);
      }
      assert.deepEqual([seen.errors, seen.failed], [[], []]);
    });
  }

  for (const moment of ['busy', 'failed']) {
    test(`the ${moment} moment gives a picture that is not empty, and no error`, async () => {
      const seen = await inWorld(`moment=${moment}&size=720x450`, async (arg, { stage, drawn }) => {
        await drawn(4); const canvas = document.querySelector('canvas'), small = document.createElement('canvas'); small.width = 90; small.height = 56;
        // the picture is only there until the browser has shown it: it is read in the turn in which it was drawn, after the stage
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
      assert.ok(seen.colours > 40, `the picture is not empty: ${seen.colours} colours`); assert.deepEqual([seen.errors, seen.failed], [[], []]);
    });
  }

  test('over five changes to the example world and back each visit from the second on holds the same shapes, pictures and programs, however quickly it is drawn', async () => {
    const { rows, errors } = await inWorld('moment=failed&size=320x200&still=1', async (arg, { stage, drawn }) => {
      // the test moves the world's time: pictures 15 ms apart as on a quick computer, 50 ms apart on each world's third visit as on a slow one, and none in between
      const ask = window.requestAnimationFrame.bind(window); let step = 0, clock = performance.now(), frame = 0;
      window.requestAnimationFrame = (fn) => ask((ms) => { if (ms !== frame) { frame = ms; clock += step; } fn(clock); });
      const rows = {}, count = async (ms) => {
        step = ms; await drawn(3); step = 0;
        const { world, geometries, textures, programs } = stage.info(); (rows[world] ??= []).push([geometries, textures, programs].join());
      };
      await count(15); for (let i = 0; i < 5; i++) { await stage.world(i % 2 ? 'first-light' : '_template'); await count(i < 3 ? 15 : 50); }
      return { rows, errors: fun.errors };
    });
    assert.deepEqual(errors, []); assert.deepEqual(Object.keys(rows).sort(), ['_template', 'first-light']);
    for (const [world, counts] of Object.entries(rows)) { assert.equal(counts.length, 3); assert.deepEqual([...new Set(counts.slice(1))], [counts[1]], `${world}: ${counts}`); }
  });
});
