// The marble run in a real browser that draws 3D on the processor: at the first look at a moment in which something failed, what counts is in the picture
// and answers; the pictures are not empty; and going to another world and back leaves nothing behind. Small, still pictures, because software 3D is
// slow; what is judged is what is there and never how quickly it came. Without a browser the file is skipped with the reason.
import assert from 'node:assert/strict';
import test, { after, before, describe } from 'node:test';
import { servePage } from './fun-stage-page.mjs';
import { findBrowser, inPage, openBrowser } from './ui-drawn-browser.mjs';

let lookup;
try { lookup = findBrowser(); } catch (e) { lookup = { error: e }; }
const skip = lookup.reason ?? false, WIDE = { width: 1440, size: '1080x675' }, PHONE = { width: 390, size: '390x700' };
let browser = null, page = null;
/** Opens the marble run and runs `fn(tools)` in the page. tools.drawn(n) waits until n more pictures came. */
const inWorld = ({ moment, width, size }, fn) => inPage(browser, `${page.url}?world=marbles&direct=1&calm=1&still=1&look=dark&moment=${moment}&size=${size}`,
  { width, scheme: 'dark', motion: 'reduce' }, `async () => {
    const until = async (what) => { while (!what()) await new Promise((r) => requestAnimationFrame(r)); };
    await until(() => window.fun.ready || window.fun.errors.length);
    const { stage } = window.fun, drawn = async (n) => { const from = stage.info().pictures; await until(() => stage.info().pictures >= from + n); };
    return (${fn})({ stage, drawn });
  }`);
/** How many colours the picture has. It can only be read in the turn in which it was drawn, after the stage. */
const colours = `() => new Promise((done) => {
  const small = document.createElement('canvas'), pen = small.getContext('2d', { willReadFrequently: true }); small.width = 90; small.height = 56;
  const read = () => {
    pen.drawImage(document.querySelector('canvas'), 0, 0, 90, 56); const d = pen.getImageData(0, 0, 90, 56).data, set = new Set();
    for (let i = 0; i < d.length; i += 4) if (d[i + 3]) set.add([d[i], d[i + 1], d[i + 2]].map((x) => x >> 4).join());
    if (set.size > 1) done(set.size); else requestAnimationFrame(read);
  };
  setTimeout(() => requestAnimationFrame(read));
})`;

describe('the marble run, drawn', { skip }, () => {
  before(async () => {
    if (lookup.error) throw lookup.error;
    page = await servePage(); browser = await openBrowser(lookup.binary, { software3d: true, commandMs: 120000 });
  });
  after(async () => { await browser?.close(); await page?.close(); });

  for (const [name, shape] of [['in a wide window', WIDE], ['on a phone', PHONE]]) {
    test(`${name} the first look shows the failed landing, who stopped, what waits and finished work, and each answers`, async () => {
      const seen = await inWorld({ moment: 'failed', ...shape }, `async ({ stage, drawn }) => {
        await drawn(3); const canvas = document.querySelector('canvas'), { state, finished } = fun.moments.failed, box = canvas.getBoundingClientRect();
        canvas.setPointerCapture = () => {}; let time = 1000;
        const send = (type, { x, y }) => {
          const e = new PointerEvent(type, { pointerId: 1, pointerType: 'mouse', clientX: x, clientY: y, bubbles: true });
          Object.defineProperty(e, 'timeStamp', { value: time }); canvas.dispatchEvent(e);
        };
        const answers = (id) => {
          const at = stage.where(id), inside = at.x > 0 && at.y > 0 && at.x < box.width && at.y < box.height; time += 5000; canvas.style.cursor = '';
          send('pointermove', at); const pointed = canvas.style.cursor === 'pointer'; send('pointerdown', at); send('pointerup', at);
          return { id, seen: at.seen && inside, pointed, chosen: fun.chosen.at(-1) };
        };
        const colours = await (${colours})();
        const work = finished.map((f) => 'task:' + f.id).find((id) => { const a = answers(id); return a.seen && a.pointed && a.chosen === id; });
        return { colours, work, told: ['landing', state.agents.find((a) => a.stopped).id, 'needs'].map(answers), errors: fun.errors, failed: fun.failed };
      }`);
      for (const { id, ...told } of seen.told) assert.deepEqual(told, { seen: true, pointed: true, chosen: id }, id);
      assert.ok(seen.work, 'no finished task answers'); assert.ok(seen.colours > 12, `the picture is not empty: ${seen.colours} colours`);
      assert.deepEqual([seen.errors, seen.failed], [[], []]);
    });
  }

  test('the busy moment is drawn, and after ten changes with another world nothing is left behind', async () => {
    const { rows, colours: many, errors, failed } = await inWorld({ moment: 'busy', width: 1440, size: '320x200' }, `async ({ stage, drawn }) => {
      await drawn(3); const colours = await (${colours})(), rows = {}, count = async () => {
        await drawn(3); const { world, geometries, textures, programs } = stage.info(); (rows[world] ??= []).push([geometries, textures, programs].join());
      };
      await count(); for (let i = 0; i < 11; i++) { await stage.world(i % 2 ? 'marbles' : '_template'); await count(); }
      return { rows, colours, errors: fun.errors, failed: fun.failed };
    }`);
    assert.ok(many > 12, `the picture is not empty: ${many} colours`); assert.deepEqual([errors, failed], [[], []]);
    assert.deepEqual(Object.keys(rows).sort(), ['_template', 'marbles']);
    for (const [world, counts] of Object.entries(rows)) {
      assert.equal(counts.length, 6); assert.deepEqual([...new Set(counts.slice(1))], [counts[1]], `${world}: ${counts.join(' | ')}`);
    }
  });
});
