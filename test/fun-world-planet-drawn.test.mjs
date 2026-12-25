// The little winter planet in a real browser that draws 3D on the processor: in the first view of a failed landing everything that calls for a person
// is in sight and answers, busy and failed are pictures without a mistake, and coming back to this world costs the graphics card nothing more.
// What only calculates is in test/fun-world-planet.test.mjs. Without a browser the file is skipped with the reason.
import assert from 'node:assert/strict';
import test, { after, before, describe } from 'node:test';
import { servePage } from './fun-stage-page.mjs';
import { findBrowser, inPage, openBrowser } from './ui-drawn-browser.mjs';

let lookup;
try { lookup = findBrowser(); } catch (e) { lookup = { error: e }; }
const skip = lookup.reason ?? false;
let browser = null, page = null;
/** Opens the page and runs `fn(tools)` in it, a page as wide as the picture. tools.drawn(n) waits until n more pictures came. */
const inWorld = (address, width, fn) => inPage(browser, `${page.url}?direct=1&calm=1&look=dark&${address}`, { width, scheme: 'dark', motion: 'no-preference' },
  `async () => {
    const until = async (what) => { while (!what()) await new Promise((r) => requestAnimationFrame(r)); };
    await until(() => window.fun.ready || window.fun.errors.length);
    const { stage } = window.fun, drawn = async (n) => { const from = stage.info().pictures; await until(() => stage.info().pictures >= from + n); };
    // The picture is only there until the browser has shown it: it is read in the turn in which it was drawn, after the stage.
    const colours = () => new Promise((done) => {
      const small = document.createElement('canvas'); small.width = 90; small.height = 56; const pen = small.getContext('2d', { willReadFrequently: true });
      const read = () => {
        pen.drawImage(document.querySelector('canvas'), 0, 0, 90, 56); const d = pen.getImageData(0, 0, 90, 56).data, set = new Set();
        for (let i = 0; i < d.length; i += 4) if (d[i + 3]) set.add([d[i], d[i + 1], d[i + 2]].map((x) => x >> 4).join());
        if (set.size > 1) done(set.size); else requestAnimationFrame(read);
      };
      setTimeout(() => requestAnimationFrame(read));
    });
    return (${fn})({ stage, drawn, colours });
  }`);

describe('the little winter planet, drawn', { skip }, () => {
  before(async () => {
    if (lookup.error) throw lookup.error;
    page = await servePage(); browser = await openBrowser(lookup.binary, { software3d: true, commandMs: 120000 });
  });
  after(async () => { await browser?.close(); await page?.close(); });

  for (const [name, width, height] of [['a wide page', 1440, 900], ['a phone', 390, 844]]) {
    test(`a failed landing on ${name}: the landing, who stopped, what waits and a finished task are in sight and answer`, async () => {
      const seen = await inWorld(`world=planet&moment=failed&size=${width}x${height}&still=1`, width, async ({ stage, drawn, colours }) => {
        await drawn(4); const canvas = document.querySelector('canvas'), { state, finished } = fun.moments.failed; let time = 1000;
        canvas.setPointerCapture = () => {};
        const send = (type, { x, y }) => {
          const e = new PointerEvent(type, { pointerId: 1, pointerType: 'mouse', clientX: x, clientY: y, bubbles: true });
          Object.defineProperty(e, 'timeStamp', { value: time }); canvas.dispatchEvent(e);
        };
        const answers = (id) => {
          const at = stage.where(id), inside = Boolean(at) && at.x > 0 && at.y > 0 && at.x < innerWidth && at.y < innerHeight;
          if (!at?.seen || !inside) return { id, at };
          time += 5000; send('pointermove', at); const pointed = canvas.style.cursor === 'pointer'; send('pointerdown', at); send('pointerup', at);
          return { id, at, pointed, chosen: fun.chosen.at(-1) };
        };
        const asked = ['landing', ...state.agents.filter((a) => a.stopped).map((a) => a.id), 'needs'].map(answers), trees = [];
        // some finished tasks lie on the far side of the planet or behind something else: one that answers is enough
        for (const { id } of [...finished].reverse()) { trees.push(answers(`task:${id}`)); if (trees.at(-1).chosen === `task:${id}`) break; }
        return { colours: await colours(), asked, tree: trees.at(-1), stopped: asked.length - 2, errors: fun.errors, failed: fun.failed };
      });
      assert.ok(seen.stopped > 0, 'somebody stopped'); assert.ok(seen.colours > 40, `the picture is not empty: ${seen.colours} colours`);
      assert.deepEqual([...seen.asked, seen.tree].filter((a) => !a.pointed || a.chosen !== a.id), []); assert.deepEqual([seen.errors, seen.failed], [[], []]);
    });
  }

  test('the busy moment is a picture and not an empty page, and nothing goes wrong', async () => {
    const seen = await inWorld('world=planet&moment=busy&size=640x400', 1440, async ({ drawn, colours }) => {
      await drawn(4); return { colours: await colours(), errors: fun.errors, failed: fun.failed };
    });
    assert.ok(seen.colours > 40, `the picture is not empty: ${seen.colours} colours`); assert.deepEqual([seen.errors, seen.failed], [[], []]);
  });

  test('over ten changes to and from the example world it holds as many shapes, pictures and programs at every visit from its second on', async () => {
    const { rows, errors } = await inWorld('world=planet&moment=failed&size=320x200&still=1', 1440, async ({ stage, drawn }) => {
      const rows = {}, count = async () => {
        await drawn(3); const { world, geometries, textures, programs } = stage.info(); (rows[world] ??= []).push({ geometries, textures, programs });
      };
      await count(); for (let i = 0; i < 10; i++) { await stage.world(i % 2 ? 'planet' : '_template'); await count(); }
      return { rows, errors: fun.errors };
    });
    assert.deepEqual(errors, []); assert.deepEqual([rows.planet.length, rows._template.length], [6, 5]);
    for (const [world, counts] of Object.entries(rows)) for (const at of counts.slice(2)) assert.deepEqual(at, counts[1], world);
  });
});
