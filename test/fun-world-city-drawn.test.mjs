// The world "City at night" in a real browser that draws 3D on the processor: what must not be missed when something failed is in the first view and
// answers, the pictures are not empty, and going to and fro between worlds leaves nothing behind. What needs no picture is in fun-world-city.test.mjs.
// Only the pointing is done at the real sizes of a page, because software 3D is slow. Without a browser the file is skipped with the reason.
import assert from 'node:assert/strict';
import test, { after, before, describe } from 'node:test';
import { servePage } from './fun-stage-page.mjs';
import { findBrowser, inPage, openBrowser } from './ui-drawn-browser.mjs';

let lookup;
try { lookup = findBrowser(); } catch (e) { lookup = { error: e }; }
const skip = lookup.reason ?? false;
let browser = null, page = null;
/** Opens the page with the city and runs `fn(arg, tools)` in it. tools.drawn(n) waits until n more pictures came; tools.colours() counts those of one. */
const inCity = (address, width, fn, arg = null) => inPage(browser, `${page.url}?direct=1&calm=1&still=1&look=dark&world=city&${address}`,
  { width, scheme: 'dark', motion: 'no-preference' }, `async (arg) => {
    const until = async (what) => { while (!what()) await new Promise((r) => requestAnimationFrame(r)); };
    await until(() => fun.ready || fun.errors.length);
    const { stage } = fun, drawn = async (n) => {
      const from = stage.info().pictures; await until(() => stage.info().pictures >= from + n || fun.errors.length);
    };
    // the picture is only there until the browser has shown it, so it is read in the same turn in which it was drawn, after the stage
    const colours = () => new Promise((done) => {
      const small = document.createElement('canvas'), pen = small.getContext('2d', { willReadFrequently: true }); small.width = 90; small.height = 56;
      const read = (left) => {
        pen.drawImage(document.querySelector('canvas'), 0, 0, 90, 56); const d = pen.getImageData(0, 0, 90, 56).data, set = new Set();
        for (let i = 0; i < d.length; i += 4) if (d[i + 3]) set.add([d[i], d[i + 1], d[i + 2]].map((x) => x >> 4).join());
        if (set.size > 1 || !left) done(set.size); else requestAnimationFrame(() => read(left - 1));
      };
      setTimeout(() => requestAnimationFrame(() => read(60)));
    });
    return (${fn})(arg, { stage, drawn, colours });
  }`, arg);

describe('the city, drawn', { skip }, () => {
  before(async () => {
    if (lookup.error) throw lookup.error;
    page = await servePage(); browser = await openBrowser(lookup.binary, { software3d: true, commandMs: 150000 });
  });
  after(async () => { await browser?.close(); await page?.close(); });

  for (const width of [1440, 390]) {
    test(`the failed landing, the stopped agent, what waits and finished work are in the first view and answer (${width} pixels)`, async () => {
      const seen = await inCity('moment=failed', width, async (arg, { stage, drawn }) => {
        await drawn(3); const canvas = document.querySelector('canvas'), { state, finished } = fun.moments.failed; let time = 1000;
        canvas.setPointerCapture = () => {};
        const send = (type, { x, y }) => {
          const e = new PointerEvent(type, { pointerId: 1, pointerType: 'mouse', clientX: x, clientY: y, bubbles: true });
          Object.defineProperty(e, 'timeStamp', { value: time }); canvas.dispatchEvent(e);
        };
        const answers = (id) => {
          time += 5000; const at = stage.where(id); if (!at?.seen) return `${id} is not in sight`;
          send('pointermove', at); if (canvas.style.cursor !== 'pointer') return `${id} is not pointed at`;
          send('pointerdown', at); send('pointerup', at); return fun.chosen.at(-1) === id ? null : `${id} was meant, ${fun.chosen.at(-1)} was chosen`;
        };
        const alarms = state.alarms.map((a) => a.target), wrong = alarms.map(answers).filter(Boolean);
        const done = finished.slice(0, state.done.listed).slice(-40).map((f) => answers(`task:${f.id}`));
        return { alarms, wrong, done, errors: fun.errors, failed: fun.failed };
      });
      assert.deepEqual(seen.alarms.map((id) => id.split(':')[0]), ['landing', 'agent', 'needs']); assert.deepEqual(seen.wrong, []);
      assert.ok(seen.done.includes(null), `a finished task answers: ${seen.done.slice(0, 5).join('; ')}`);
      assert.deepEqual([seen.errors, seen.failed], [[], []]);
    });
  }

  for (const moment of ['busy', 'failed']) {
    test(`the ${moment} moment gives a picture and no error`, async () => {
      const seen = await inCity(`moment=${moment}&size=480x300`, 1440, async (arg, { drawn, colours }) => {
        await drawn(3); return { colours: await colours(), errors: fun.errors, failed: fun.failed };
      });
      assert.ok(seen.colours > 12, `the picture is not empty: ${seen.colours} colours`); assert.deepEqual([seen.errors, seen.failed], [[], []]);
    });
  }

  test('ten changes between the city and the example world leave nothing behind', async () => {
    const { rows, errors } = await inCity('moment=failed&size=320x200', 1440, async (arg, { stage, drawn }) => {
      const rows = {}, count = async () => {
        // the stage builds its program for rings and thin lines when it first draws one in a world: on every visit here, not whenever a label is ready
        stage.choose('landing'); await drawn(3);
        const { world, geometries, textures, programs } = stage.info(); (rows[world] ??= []).push([geometries, textures, programs].join());
      };
      await count(); for (let i = 0; i < 10; i++) { await stage.world(i % 2 ? 'city' : '_template'); await count(); }
      return { rows, errors: fun.errors };
    });
    assert.deepEqual(errors, []); assert.deepEqual(Object.keys(rows).sort(), ['_template', 'city']);
    for (const [world, [, second, ...later]] of Object.entries(rows)) {
      assert.ok(later.length >= 3); for (const now of later) assert.equal(now, second, `${world}: shapes, pictures and programs as at the second visit`);
    }
  });
});
