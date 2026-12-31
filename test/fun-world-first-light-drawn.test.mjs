// DH-2902: the world First Light of Fun mode in a real browser that draws 3D on the processor: at the first sight one finds what matters, the picture is
// not empty, and coming back to the world leaves nothing behind. The page is that of `node test/fun-stage-page.mjs`. Without a browser the file is
// skipped with the reason.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import test, { after, before, describe } from 'node:test';
import { servePage } from './fun-stage-page.mjs';
import { crowded, waiting } from './fun-world-crowd.mjs';
import { findBrowser, inPage, openBrowser } from './ui-drawn-browser.mjs';
import { moments } from '../components/fun-worlds/sample.js';

const HOME = '/components/fun-worlds/worlds/first-light/', there = existsSync(new URL('../components/fun-worlds/worlds/first-light/index.js', import.meta.url));
let lookup;
try { lookup = findBrowser(); } catch (e) { lookup = { error: e }; }
let browser = null, page = null;
/** Opens the page with the world and runs `fn(arg, { stage, drawn, own })` in it; drawn(n) waits until n more pictures came. A page that cannot start says why.
 * own(): makes the world anew and hands out what only it knows: { live, spot(at, size), go(seconds, shown) }. From then on the test moves the world's clock:
 * go() plays so many seconds in pictures 50 ms apart; without `shown` the graphics card rests meanwhile, and only the first,
 * which bakes the sky, and the last two are drawn. */
const inWorld = (address, fn, arg = null, width = 1440) => {
  assert.ok(there, 'the world First Light is there: components/fun-worlds/worlds/first-light/index.js');     // else the page would wait for it
  return inPage(browser, `${page.url}?direct=1&calm=1&look=dark&world=first-light&${address}`, { width, scheme: 'dark', motion: 'no-preference' },
    `async (arg) => {
      const until = async (what) => { while (!what()) { if (window.fun.errors.length + window.fun.failed.length) throw new Error(JSON.stringify([fun.errors, fun.failed]));
        await new Promise((r) => requestAnimationFrame(r)); } };
      await until(() => window.fun.ready); const { stage } = window.fun;
      const drawn = async (n) => { const from = stage.info().pictures; await until(() => stage.info().pictures >= from + n); };
      const own = async () => {
        // a third of the pixels each way on the same page: every place stays, and a computer without a graphics card is done sooner
        Object.defineProperty(window, 'devicePixelRatio', { value: 1 / 3 }); const { style } = document.querySelector('canvas'), { width } = style;
        style.width = 'calc(100% - 2px)'; await until(() => stage.info().ratio < 0.4); style.width = width; await drawn(2);
        const def = (await import('${HOME}index.js')).default, make = def.create; let live, given; def.create = (g) => live = make(given = g);
        await stage.world('_template'); await stage.world('first-light'); def.create = make; const { camera, renderer, kit } = given, { render } = renderer, canvas = document.querySelector('canvas');
        const ask = window.requestAnimationFrame.bind(window); let step = 0, clock = performance.now(), frame = 0;
        window.requestAnimationFrame = (fn) => ask((ms) => { if (ms !== frame) { frame = ms; clock += step; } fn(clock); });
        const pictures = async (n) => { step = 50; await drawn(n); step = 0; };
        return { live, kit, async go(seconds, shown = false) { const n = Math.max(2, Math.round(seconds * 20)); if (!shown && n > 3) { await pictures(1); renderer.render = () => {}; await pictures(n - 3); renderer.render = render; } await pictures(shown || n < 4 ? n : 2); },
          spot(at, size) { const p = new kit.THREE.Vector3(at.x, at.y, at.z), deep = p.clone().applyMatrix4(camera.matrixWorldInverse).z, s = p.project(camera), { clientWidth: w, clientHeight: h } = canvas;
            return { x: (s.x + 1) * w / 2, y: (1 - s.y) * h / 2, r: size * h / 2 / -deep / Math.tan(camera.fov * Math.PI / 360) }; } };
      };
      return (${fn})(arg, { stage, drawn, own });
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

  for (const [width, height] of [[1440, 900], [390, 844]]) {
    test(`each of the gems that wait answers a click and a finger, ${width} pixels wide, one alone and five`, async () => {
      const seen = await inWorld(`still=1&size=${width}x${height}`, async (samples, { stage, own }) => {
        const { live, spot, go } = await own(), canvas = document.querySelector('canvas'), out = []; let time = 1000; canvas.setPointerCapture = () => {};
        const send = (type, pointerType, { x, y }) => { const e = new PointerEvent(type, { pointerId: 1, pointerType, clientX: x, clientY: y, bubbles: true });
          Object.defineProperty(e, 'timeStamp', { value: time }); canvas.dispatchEvent(e); };
        for (const sample of samples) {
          fun.show(sample); await go(0.5);
          for (const [x, y, z, size] of live.waits.holds()) for (const hand of ['mouse', 'touch']) {
            const at = spot({ x, y, z }, size); send('pointerdown', hand, at); time += 40; send('pointerup', hand, at); time += 5000; out.push({ of: live.waits.n, hand, ...at, chosen: fun.chosen.at(-1) }); stage.choose(null);
          }
        }
        return { out, errors: fun.errors, failed: fun.failed };
      }, [1, 5].map((n) => waiting(moments.usual, n)), width);
      assert.equal(seen.out.length, 12); assert.deepEqual([seen.errors, seen.failed], [[], []]);
      for (const { of, hand, x, y, r, chosen } of seen.out) { const says = `${hand}, one of ${of} at ${x}, ${y} with ${r} around it`;
        assert.ok(x - r > 0 && x + r < width && y - r > 0 && y + r < height, `${says}: whole in the picture`); assert.equal(chosen, 'needs', says); }
    });

    test(`the chosen one of 370 tasks is the largest of its pile, ${width} pixels wide, its label keeps off it, and both stay in sight on the way to the review`, async () => {
      const sample = crowded(370, 'ready'), id = 'task:MANY-200', at = (station) => { const s = structuredClone(sample); s.state.tasks.find((t) => t.id === id).station = station; return s; };
      const rows = await inWorld(`size=${width}x${height}`, async ({ sample, id, steps }, { stage, own }) => {
        fun.show(sample); const { live, kit, spot, go } = await own(), rows = [];
        const look = (when) => {
          const { mesh } = live.crew.gems, m = mesh.instanceMatrix.array, gem = live.crew.tasks.get(id).at, own = spot(gem, 1), sizes = Array.from({ length: mesh.count }, (_, i) => ({ size: m[i * 16], own: Math.hypot(m[i * 16 + 12] - gem.x, m[i * 16 + 13] - gem.y, m[i * 16 + 14] - gem.z) < 0.01 }));
          const size = sizes.find((g) => g.own)?.size ?? 0; rows.push({ when, now: kit.now, size, others: Math.max(...sizes.filter((g) => !g.own).map((g) => g.size)), x: own.x, y: own.y, r: own.r * size, label: stage.info().labels.find((l) => l.id === id) ?? null });
        };
        await go(0.5); stage.choose(id); await go(5); look('ready');
        for (const [to, next] of steps) {
          fun.show(next, [{ kind: 'move', target: id, task: id.slice(5), to, time: next.state.time }]);
          let under = true; const watch = () => { if (under) { look('on the way'); requestAnimationFrame(watch); } }; requestAnimationFrame(watch); await go(3.5); under = false; look(to);
        }
        return rows;
      }, { sample, id, steps: [['build', at('build')], ['review', at('review')]] }, width);
      const [first] = rows, way = rows.filter((r) => r.when === 'on the way'); assert.ok(way.length > 60 && rows.length === way.length + 3, `${way.length} pictures of the way`);
      assert.ok(first.size >= 0.59 * 1.5 && first.size >= first.others * 1.8, `the largest of its pile: ${first.size} beside ${first.others}`);
      let read = first.now;
      for (const { when, now, size, x, y, r, label } of rows) {
        const moves = when === 'on the way', says = `${when}, after ${now - first.now} seconds`; assert.ok(size >= 0.59 * 1.5, `${says}: as large as ${size}`);
        assert.ok(x - r > 0 && x + r < width && y - r > 0 && y + r < height, `${says}: in sight at ${x}, ${y}`);
        // a label that comes to the edge of the picture fades and stands at once at another side
        if (label) read = now; else { assert.ok(moves && now - read < 0.4, `${says}: no number for ${now - read} seconds`); continue; }
        assert.match(label.text, /MANY-200/); const [l, t, right, b] = label.box, far = Math.hypot(Math.max(l - x, 0, x - right), Math.max(t - y, 0, y - b));
        assert.ok(far >= r * (moves ? 0.6 : 0.9), `${says}: the label at ${label.box} covers the gem at ${x}, ${y} with ${r} around it`);
      }
    });

    test(`the picture gets dark around what waits and light again, ${width} pixels wide, and what waits stays bright`, async () => {
      const seen = await inWorld(`size=${width}x${height}`, async (sample, { stage, own }) => {
        const { live, kit, spot, go } = await own(), canvas = document.querySelector('canvas'), small = document.createElement('canvas'), pen = small.getContext('2d', { willReadFrequently: true });
        const w = small.width = canvas.clientWidth, h = small.height = canvas.clientHeight; fun.show({ ...sample, state: { ...sample.state, project: { ...sample.state.project, needsYou: 0 }, alarms: [] } }); await go(3);
        // how bright it is at the gem, and in all of the picture that is far from it; the picture is only there until the browser has shown it
        const measure = (when) => new Promise((done) => {
          const read = () => {
            pen.drawImage(canvas, 0, 0, w, h); const d = pen.getImageData(0, 0, w, h).data, [x, y, z] = live.waits.holds()[0] ?? [0, 0, 0], at = spot({ x, y, z }, 1), sum = { gem: [0, 0], beside: [0, 0] };
            for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) { const far = Math.hypot(i - at.x, j - at.y), to = far < at.r ? sum.gem : far > at.r * 12 ? sum.beside : null, o = (j * w + i) * 4;
              if (to) { to[0] += d[o] * 0.3 + d[o + 1] * 0.6 + d[o + 2] * 0.1; to[1]++; } }
            const [gem, beside] = [sum.gem, sum.beside].map(([a, n]) => a / n);
            if (beside > 0.5) done({ when, gem, beside, labels: stage.info().labels.map((l) => l.id) }); else requestAnimationFrame(read);
          };
          setTimeout(() => requestAnimationFrame(read));
        });
        const shot = async (when) => { const wait = measure(when); let over = false; wait.then(() => { over = true; }); while (!over) await go(0.1, true); return wait; };
        const now = kit.now, before = await shot('before'); fun.show(sample, [{ kind: 'needs', target: 'needs', count: 1, time: sample.state.time }]); const from = kit.now; await go(1.5); const during = await shot('during');
        await go(from + 4.2 - kit.now); const after = await shot('after'); await go(1); const names = stage.info().labels.map((l) => l.id);
        return { before, during, after, names, errors: fun.errors, failed: fun.failed };
      }, waiting(moments.usual, 1), width);
      const { before, during, after, names } = seen, says = JSON.stringify(seen); assert.deepEqual([seen.errors, seen.failed], [[], []]);
      assert.ok(during.beside < before.beside * 0.55, `dark beside it: ${says}`); assert.ok(after.beside > before.beside * 0.9, `light again: ${says}`); assert.ok(during.gem > after.gem * 0.8, `what waits stays bright: ${says}`);
      assert.deepEqual(during.labels.filter((id) => id !== 'needs' && id !== 'landing'), [], 'the other names step back'); assert.ok(during.labels.includes('needs')); assert.ok(names.length > 3, `the names are back: ${names}`);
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
