// The 3D stage of Fun mode in a real browser that draws 3D on the processor: the example world is there and answers, a changed world leaves nothing
// behind, and a world that breaks never takes the page with it. The page is that of `node test/fun-stage-page.mjs`, at a small size, because software
// 3D is slow; what is judged is what is there and never how quickly it came. Without a browser the file is skipped with the reason.
import assert from 'node:assert/strict';
import test, { after, before, describe } from 'node:test';
import { servePage } from './fun-stage-page.mjs';
import { findBrowser, inPage, openBrowser } from './ui-drawn-browser.mjs';

let lookup;
try { lookup = findBrowser(); } catch (e) { lookup = { error: e }; }
const skip = lookup.reason ?? false;
let browser = null, page = null;
/** Opens the page and runs `fn(arg, tools)` in it. tools.drawn(n) waits until n more pictures came, tools.until(what) until something is true. */
const SEEN = { width: 1440, scheme: 'dark', motion: 'no-preference' };
const inWorld = (address, fn, arg = null) => inPage(browser, `${page.url}?direct=1&calm=1&look=dark&${address}`, SEEN, `async (arg) => {
  const until = async (what) => { while (!what()) await new Promise((r) => requestAnimationFrame(r)); };
  await until(() => window.fun.ready || window.fun.errors.length);
  const { stage } = window.fun, drawn = async (n) => { const from = stage.info().pictures; await until(() => stage.info().pictures >= from + n); };
  return (${fn})(arg, { stage, until, drawn });
}`, arg);

describe('the 3D stage, drawn', { skip }, () => {
  before(async () => {
    if (lookup.error) throw lookup.error;
    page = await servePage(); browser = await openBrowser(lookup.binary, { software3d: true, commandMs: 120000 });
  });
  after(async () => { await browser?.close(); await page?.close(); });

  for (const moment of ['busy', 'failed']) {
    test(`the example world draws the ${moment} moment, and every agent answers when it is pointed at and chosen`, async () => {
      const seen = await inWorld(`world=_template&moment=${moment}&size=900x560`, async (moment, { stage, drawn }) => {
        await drawn(4); const canvas = document.querySelector('canvas'), { state } = fun.moments[moment], small = document.createElement('canvas');
        small.width = 90; small.height = 56;
        // The picture is only there until the browser has shown it, so it is read in the same turn in which it was drawn, after the stage. Asked for
        // from outside a turn, the reading comes after the stage in every turn; from inside one it may come before it, and then never sees a picture.
        const pen = small.getContext('2d', { willReadFrequently: true }), colours = await new Promise((done) => {
          const read = () => {
            pen.drawImage(canvas, 0, 0, 90, 56); const d = pen.getImageData(0, 0, 90, 56).data, set = new Set();
            for (let i = 0; i < d.length; i += 4) if (d[i + 3]) set.add([d[i], d[i + 1], d[i + 2]].map((x) => x >> 4).join());
            if (set.size > 1) done(set.size); else requestAnimationFrame(read);
          };
          setTimeout(() => requestAnimationFrame(read));
        });
        canvas.setPointerCapture = () => {}; let time = 1000;
        const send = (type, { x, y }) => {
          const e = new PointerEvent(type, { pointerId: 1, pointerType: 'mouse', clientX: x, clientY: y, bubbles: true });
          Object.defineProperty(e, 'timeStamp', { value: time }); canvas.dispatchEvent(e);
        };
        const tap = (id) => { const at = stage.where(id); send('pointerdown', at); send('pointerup', at); return fun.chosen.at(-1); };
        const wrong = [], flown = []; for (const a of state.agents) {
          const at = stage.where(a.id); send('pointermove', at); const pointed = canvas.style.cursor === 'pointer'; time += 5000; const chosen = tap(a.id);
          if (!at.seen || !pointed || chosen !== a.id) wrong.push([a.id, at, pointed, chosen]);
        }
        time += 5000; const [one, two] = state.agents; tap(one.id); time += 60; const second = tap(two.id); flown.push(stage.info().mode);
        time += 60; tap(two.id); flown.push(stage.info().mode);
        return { colours, wrong, second, two: two.id, flown, errors: fun.errors, failed: fun.failed };
      }, moment);
      assert.ok(seen.colours > 12, `the picture is not empty: ${seen.colours} colours`); assert.deepEqual(seen.wrong, []);
      assert.equal(seen.second, seen.two, 'two agents tapped quickly one after the other: the second is chosen'); assert.deepEqual(seen.flown, ['home', 'follow']);
      assert.deepEqual([seen.errors, seen.failed], [[], []]);
    });
  }

  test('after ten changes between two worlds each holds as many shapes, pictures and programs as the first time', async () => {
    const { rows, errors } = await inWorld('world=_template&moment=failed&size=320x200&still=1', async (arg, { stage, drawn }) => {
      const rows = {}, count = async () => {
        await drawn(3); const { world, geometries, textures, programs } = stage.info(); (rows[world] ??= []).push([geometries, textures, programs].join());
      };
      await count(); for (let i = 0; i < 11; i++) { await stage.world(i % 2 ? '_template' : 'second'); await count(); }
      return { rows, errors: fun.errors };
    });
    assert.deepEqual(errors, []); assert.deepEqual(Object.keys(rows).sort(), ['_template', 'second']);
    for (const [world, counts] of Object.entries(rows)) { assert.equal(counts.length, 6); assert.deepEqual([...new Set(counts)], [counts[0]], world); }
  });

  test('the world on show stays in the picture until the next one is ready, and that one hears from which time on and which of many this is', async () => {
    const seen = await inWorld('world=second&moment=busy&size=320x200', async (arg, { stage, until, drawn }) => {
      await drawn(3); const canvas = document.querySelector('canvas'), before = stage.info().pictures, worlds = []; let there = false;
      const look = () => { if (there) return; worlds.push(stage.current?.id ?? null); requestAnimationFrame(look); }; look();
      const coming = stage.world('notes'); await until(() => fun.notes); const { made } = fun.notes; await coming; there = true; await drawn(2);
      const { state, flows, finished } = fun.moments.busy, stop = { kind: 'agent-stop', target: 'agent:a1', place: 'station:build', tone: 'bad', words: 'Stopped' };
      stage.show(state, { flows, since: '2026-03-03T09:30:00Z', moments: [stop, stop, { ...stop, place: 'station:review' }] });
      return { made: { ...made, pictures: made.pictures >= before }, worlds: [...new Set(worlds)], after: [stage.current.id, canvas.style.opacity],
        told: fun.notes.told.at(-1), errors: fun.errors, failed: fun.failed };
    });
    assert.deepEqual(seen.made, { behind: 'second', opacity: '1', pictures: true }, 'the next world is made while the last one is seen');
    assert.deepEqual(seen.worlds.filter((id) => id !== 'notes'), ['second'], 'no moment without a world'); assert.deepEqual(seen.after, ['notes', '1']);
    assert.deepEqual(seen.told, { since: '2026-03-03T09:30:00Z', instant: false, nth: [1, 2, 1] }); assert.deepEqual([seen.errors, seen.failed], [[], []]);
  });

  test('another world chosen while the picture fades finds the last one in the light again', async () => {
    const seen = await inWorld('world=second&moment=busy&size=320x200', async (arg, { stage, drawn }) => {
      await drawn(3); const canvas = document.querySelector('canvas');
      const dark = new Promise((ok) => { new MutationObserver((all, me) => { if (canvas.style.opacity === '0') { me.disconnect(); ok(); } }).observe(canvas,
        { attributeFilter: ['style'] }); });
      const one = stage.world('notes'); await dark; const other = stage.world('guards'), now = [stage.current.id, canvas.style.opacity];
      await Promise.all([one, other]); return { now, after: [stage.current.id, canvas.style.opacity], failed: fun.failed, errors: fun.errors };
    });
    assert.deepEqual(seen, { now: ['second', '1'], after: ['guards', '1'], failed: [], errors: [] });
  });

  test('the eye flies to finished work right after a world has come, before its first picture', async () => {
    const seen = await inWorld('world=second&moment=busy&size=320x200&still=1', async (arg, { stage }) => {
      const [task] = fun.moments.busy.finished, out = {};
      for (const [name, id] of [['done', 'done'], ['task', `task:${task.id}`]]) {
        await stage.world('second'); await stage.world('_template'); stage.go(id); out[name] = stage.info().mode;
      }
      return out;
    });
    assert.deepEqual(seen, { done: 'go', task: 'go' });
  });

  test('on a phone the eye goes to what is chosen, and on to the next thing that is chosen while it is there', async () => {
    const seen = await inWorld('world=_template&moment=busy&size=320x480&still=1', async (arg, { stage, drawn }) => {
      const out = {}; await drawn(3);
      for (const id of ['station:done', 'station:idea']) { stage.choose(id); await drawn(30); out[id] = [stage.info().mode, stage.where(id)]; }
      return out;
    });
    for (const [id, [mode, { x, y }]] of Object.entries(seen)) {
      assert.equal(mode, 'go', id); assert.ok(Math.hypot(x - 160, y - 240) < 60, `${id} is not in the middle: ${x}, ${y}`);
    }
  });

  test('the last word of a world on the eye may read what belongs to the world', async () => {
    const seen = await inWorld('world=guards&moment=quiet&size=320x200&still=1', async (arg, { stage, drawn }) => {
      await drawn(3); const { eye } = await import('/worlds/guards.js');
      return { height: eye.height, world: stage.current?.id, failed: fun.failed, errors: fun.errors };
    });
    assert.deepEqual(seen, { height: 7, world: 'guards', failed: [], errors: [] });
  });

  test('a world that breaks is told once with its name and its reason, and the world shown before comes back', async () => {
    const seen = await inWorld('world=_template&moment=usual&size=320x200&still=1', async (arg, { stage, until, drawn }) => {
      const out = {}; for (const when of ['made', 'drawn', 'told']) {
        fun.failed.length = 0; await drawn(2); await stage.world(`breaks-${when}`);
        if (when === 'told') { await drawn(1); fun.show(fun.moments.usual, [fun.day[1].moments[0]]); }
        await until(() => fun.failed.length); await drawn(3);
        out[when] = { told: [...fun.failed], world: stage.current?.id, things: stage.info().things, opacity: document.querySelector('canvas').style.opacity };
      }
      return out;
    });
    for (const when of ['made', 'drawn', 'told']) {
      assert.deepEqual(seen[when].told, [{ id: `breaks-${when}`, name: `Test: breaks when ${when}`, reason: `broke while it was ${when}` }]);
      assert.deepEqual([seen[when].world, seen[when].opacity], ['_template', '1'], when); assert.ok(seen[when].things > 20, when);
    }
  });

  test('without a world to go back to, or when that one breaks too, the picture stays empty and the page is told', async () => {
    const seen = await inWorld('world=breaks-made&moment=usual&size=320x200&still=1', async (arg, { stage, until, drawn }) => {
      const canvas = document.querySelector('canvas');
      const state = () => ({ told: fun.failed.map((f) => f.id), world: stage.current, opacity: canvas.style.opacity, labels: stage.info().labels.length });
      const out = { alone: state() }; fun.failed.length = 0; await stage.world('breaks-again'); await drawn(2);
      await stage.world('breaks-drawn'); await until(() => fun.failed.length === 2); out.both = state();
      fun.failed.length = 0; await stage.world('_template'); await drawn(2); out.after = { ...state(), world: stage.current.id }; return out;
    });
    assert.deepEqual(seen.alone, { told: ['breaks-made'], world: null, opacity: '0', labels: 0 });
    assert.deepEqual(seen.both, { told: ['breaks-drawn', 'breaks-again'], world: null, opacity: '0', labels: 0 });
    assert.deepEqual([seen.after.told, seen.after.world, seen.after.opacity], [[], '_template', '1']);
  });
});
