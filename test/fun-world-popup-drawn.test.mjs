// The living pop-up book as a browser draws it, with 3D in software: what must be seen first is in sight and answers the pointer, on a wide page and on
// a phone; the pictures are not empty; and nothing of the book is left behind when somebody goes to another world and back. What needs no picture is
// tested in test/fun-world-popup.test.mjs.
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { servePage } from './fun-stage-page.mjs';
import { findBrowser, inPage, openBrowser } from './ui-drawn-browser.mjs';

let lookup;
try { lookup = findBrowser(); } catch (error) { lookup = { error }; }

describe('the pop-up book in a browser', { skip: lookup.reason ?? false }, () => {
  let browser = null, page = null;
  before(async () => {
    if (lookup.error) throw lookup.error;
    page = await servePage();
    browser = await openBrowser(lookup.binary, { software3d: true, commandMs: 120_000 });
  });
  after(async () => { await browser?.close(); await page?.close(); });

  const inBook = (address, fn, arg = null, look = 'dark') => inPage(browser, `${page.url}?world=popup&direct=1&still=1&look=${look}&${address}`,
    { width: 1440, scheme: 'dark', motion: 'no-preference' }, `async (arg) => {
      const until = async (what) => { while (!what()) await new Promise((r) => requestAnimationFrame(r)); };
      await until(() => window.fun.ready || window.fun.errors.length);
      const { stage } = window.fun, drawn = async (n) => { const from = stage.info().pictures; await until(() => stage.info().pictures >= from + n); };
      return (${fn})(arg, { stage, drawn });
    }`, arg);

  for (const size of ['1440x900', '390x844']) test(`what failed, who stopped, what waits and what is finished answer the pointer at ${size}`, async () => {
    const seen = await inBook(`moment=failed&size=${size}`, async (arg, { stage, drawn }) => {
      const canvas = document.querySelector('canvas'), { state, finished } = window.fun.moments.failed, newest = finished[state.done.listed - 1]; canvas.setPointerCapture = () => {};
      let time = 1000;
      const send = (type, { x, y }) => {
        const e = new PointerEvent(type, { pointerId: 1, pointerType: 'mouse', clientX: x, clientY: y, bubbles: true });
        Object.defineProperty(e, 'timeStamp', { value: time }); canvas.dispatchEvent(e);
      };
      const answer = (id) => {
        const at = stage.where(id); time += 5000; if (!at) return { id, at };
        const inside = at.x > 0 && at.y > 0 && at.x < innerWidth && at.y < innerHeight;
        send('pointermove', at); const pointed = canvas.style.cursor === 'pointer'; send('pointerdown', at); send('pointerup', at);
        return { id, inside, seen: at.seen, pointed, chosen: window.fun.chosen.at(-1) };
      };
      await drawn(3);
      const answers = [], done = `task:${newest.id}`;
      for (const id of ['landing', state.agents.find((a) => a.stopped).id, 'needs']) { answers.push(answer(id)); stage.choose(null); }
      answers.push(answer(done));
      // The day opens as the page opens it: it hands over the finished tasks of that day. The dragon then lies on the page of the day.
      const onDate = (t) => new Date(t.at).toDateString(), river = stage.where('landing');
      stage.finished(finished.slice(0, state.done.listed).filter((t) => onDate(t) === onDate(newest)).map((t) => `task:${t.id}`)); stage.go(null); await drawn(6);
      const day = stage.where('landing'), moved = Math.hypot(day.x - river.x, day.y - river.y);
      return { answers, moved, onDay: answer('landing'), errors: window.fun.errors };
    });
    assert.deepEqual(seen.errors, []);
    assert.equal(seen.answers.length, 4);
    assert.ok(seen.moved > 20, `the dragon lies on the page of the day: ${seen.moved}`);
    for (const { id, ...answer } of [...seen.answers, seen.onDay]) assert.deepEqual(answer, { inside: true, seen: true, pointed: true, chosen: id }, id);
  });

  test('the busy and the failed moment give pictures full of colours, in both looks', async () => {
    for (const moment of ['busy', 'failed']) for (const look of ['dark', 'light']) {
      const { colours, errors, failed } = await inBook(`moment=${moment}&size=640x400`, async (arg, { drawn }) => {
        await drawn(2);
        const colours = await new Promise((resolve) => {
          const read = () => {
            const small = document.createElement('canvas'), pen = small.getContext('2d'); small.width = 64; small.height = 40;
            pen.drawImage(document.querySelector('canvas'), 0, 0, 64, 40);
            const { data } = pen.getImageData(0, 0, 64, 40), kinds = new Set();
            for (let i = 0; i < data.length; i += 4) kinds.add([data[i], data[i + 1], data[i + 2]].map((c) => c >> 4).join());
            resolve(kinds.size);
          };
          setTimeout(() => requestAnimationFrame(read));
        });
        return { colours, errors: window.fun.errors, failed: window.fun.failed };
      }, null, look);
      assert.deepEqual([errors, failed], [[], []], `${moment}, ${look}`);
      assert.ok(colours > 60, `${moment}, ${look}: ${colours} colours`);
    }
  });

  test('from its second visit on the book holds as many shapes, textures and programs as before', async () => {
    const { rows, errors } = await inBook('moment=failed&size=320x200', async (arg, { stage, drawn }) => {
      const rows = {}, count = async () => {
        await drawn(3); const { world, geometries, textures, programs } = stage.info(); (rows[world] ??= []).push([geometries, textures, programs].join());
      };
      await count(); for (let i = 0; i < 6; i++) { await stage.world(i % 2 ? 'popup' : '_template'); await count(); }
      return { rows, errors: window.fun.errors };
    });
    assert.deepEqual(errors, []);
    assert.deepEqual(Object.keys(rows).sort(), ['_template', 'popup']);
    for (const [world, counts] of Object.entries(rows)) assert.equal(new Set(counts.slice(1)).size, 1, `${world}: ${counts.join(' | ')}`);
    // the example draws with the standard material, for which three.js makes one small table and keeps it: more than that has not come since the first visit
    const [first, second] = rows.popup.map((r) => r.split(',').map(Number));
    assert.ok(second[0] === first[0] && second[1] - first[1] <= 1 && second[2] === first[2], rows.popup.slice(0, 2).join(' | '));
  });
});
