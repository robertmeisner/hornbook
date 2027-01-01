// DH-2952: the sound of the 3D worlds in a real browser: the button under a real click, touch and key, what is loaded and when, when the
// engine rests, and how loud the given sounds are as the player plays them. The browser is muted, and the loudness is calculated without a
// loudspeaker. Which events of a crowded day are heard is test/fun-world-sound.test.mjs. Without a browser these are skipped.
import assert from 'node:assert/strict';
import test, { after, before, describe } from 'node:test';
import { BACKGROUNDS } from '../src/own-worlds.mjs';
import { LOUD } from '../src/ui-assets/fun/sound.mjs';
import { withPage } from '../src/ui-inspect.mjs';
import { findBrowser, findFullBrowser, openBrowser } from './ui-drawn-browser.mjs';
import { clock, project, row, serve, worldsFolder } from './ui-fun-fixture.mjs';

let lookup;
try { lookup = findFullBrowser(); if (!lookup.binary) lookup = findBrowser(); } catch (e) { lookup = { error: e }; }

// One box, so the processor draws it quickly; it breaks when the look becomes light.
const BOX = `import * as THREE from 'three';
export default { legend: [{ sign: '-', means: 'it runs' }], create({ scene }) {
  scene.add(new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial()));
  return { show() {}, frame() {}, things: () => [], view: () => ({ dist: 5 }), setLook() { throw new Error('broke'); } };
} };`;
// Notes in the page every engine made and every sound begun, with its level, and the places the world was last told to keep its signs away from. The history is asked for sooner, and ten
// seconds of patience with a world are thirty here, because a busy computer is no hanging world.
const NOTES = `if (window === top) {
  const now = performance.now.bind(performance), wait = setTimeout, { connect } = AudioNode.prototype, { start } = AudioBufferSourceNode.prototype;
  performance.now = () => now() / 3;
  window.setTimeout = (fn, ms, ...more) => wait(fn, ms === 10000 ? 300 : ms, ...more);
  window.engines = []; window.begun = [];
  const { postMessage } = MessagePort.prototype;
  MessagePort.prototype.postMessage = function (said, ...more) { if (said?.walls) window.walls = said.walls; return postMessage.call(this, said, ...more); };
  window.AudioContext = class extends AudioContext { constructor(...given) { super(...given); engines.push(this); } };
  AudioNode.prototype.connect = function (to, ...more) { this.into = to; return connect.call(this, to, ...more); };
  AudioBufferSourceNode.prototype.start = function (...given) { begun.push(this); return start.apply(this, given); };
}`;

describe('a 3D world that can be heard, in a browser', { skip: lookup.reason ?? false }, () => {
  let browser;
  before(async () => { if (lookup.error) throw lookup.error; browser = await openBrowser(lookup.binary, { software3d: true, commandMs: 150000 }); });
  after(() => browser?.close());

  async function panel(t, name) {
    // The server's clock runs, because the replay goes by it.
    const began = Date.now(), time = clock(began);
    time.now = () => new Date(time.ms() + Date.now() - began);
    const shop = project('shop', time, { tasks: [row('DH-1', 'A basket that remembers', 'IMPLEMENTING'), row('DH-2', 'Faster search', 'READY'), row('DH-3', 'Gift cards', 'DONE')] });
    shop.worlds(true);
    // One landing every 20 minutes of the last day, which the replay shows within a second each.
    for (let i = 1; i < 72; i++) shop.landed(`l-${i}`, ['DH-3'], { ago: i * 20, minutes: 9 });
    const page = await serve(t, time, [shop], { worlds: worldsFolder(`sound-${name}`, { box: { js: BOX, json: { name: 'Box', about: 'One box.', sound: 'water' } } }) });
    return { time, shop, address: `${page.url}p/shop/live?world=box` };
  }
  // Opens the world and hands on what a person can do in it.
  const open = (address, use, { width = 1440, preload = '', world: over = true } = {}) => withPage(browser, address, { width, features: [{ name: 'prefers-color-scheme', value: 'dark' }], preload: NOTES + preload }, async ({ sessionId, evaluate }) => {
    const send = (method, params = {}) => browser.send(method, params, sessionId);
    // Waits in the page until fn() gives something, also while the page is loaded again. On a busy computer the sound engine took 45 seconds to run
    // again, so it waits two minutes, and the browser's limit for one command is above that (DH-3183).
    const see = async (fn) => {
      const text = `(async () => { for (const end = Date.now() + 120000; Date.now() < end;) { const got = (${fn})(); if (got) return got; await new Promise((ok) => requestAnimationFrame(ok)); } throw new Error('never seen in the page: ' + ${JSON.stringify(String(fn))}); })()`;
      for (;;) try { return await evaluate(text); } catch (e) { if (!/navigated|context|not find/i.test(e.message)) throw e; }
    };
    const world = () => see(() => document.querySelector('html.over-world') && document.querySelector('.fun-signs-of') && true);
    const says = (word) => see(`() => { const b = document.querySelector('[data-sound]'); return b?.textContent === ${JSON.stringify(word)} && b.checkVisibility(); }`);
    const engines = () => evaluate('engines.map((e) => e.state)');
    const loaded = () => evaluate("performance.getEntriesByType('resource').map((r) => r.name).filter((n) => /sounds\\/|sound(-choice)?\\.mjs|^(?!https?:\\/\\/(127\\.0\\.0\\.1|localhost)|data:|blob:)/.test(n)).map((n) => n.split('/').pop()).sort()");
    const place = (selector) => evaluate(`(() => { const b = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2 }; })()`);
    const press = async (selector = '[data-sound]') => {
      const p = await place(selector);
      if (width <= 480) { await send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [p] }); await send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }); return; }
      for (const type of ['mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, ...p, button: 'left', clickCount: 1 });
    };
    const enter = async () => {
      await evaluate("document.querySelector('[data-sound]').focus()");
      for (const type of ['keyDown', 'keyUp']) await send('Input.dispatchKeyEvent', { type, key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, ...(type === 'keyDown' && { text: '\r' }) });
    };
    if (over) await world();
    return use({ send, evaluate, see, world, says, engines, loaded, place, press, enter });
  });
  const running = () => engines.length === 1 && engines[0].state === 'running' && begun.some((s) => s.loop);
  const FILES = ['background-water.mp3', ...Object.keys(LOUD).map((name) => `${name}.mp3`), 'sound-choice.mjs', 'sound.mjs'].sort();

  for (const width of [1440, 390]) {
    test(`the button switches sound on and off by a press and by a key, and says after a reload what is true, at ${width} pixels`, async (t) => {
      const { address } = await panel(t, `button-${width}`);
      await open(address, async ({ send, evaluate, world, says, see, engines, loaded, place, press, enter }) => {
        await says('Sound is off');
        assert.deepEqual([await engines(), await loaded()], [[], []], 'nothing is loaded and no engine made before sound is switched on');
        await evaluate("window.said = []; new MutationObserver(() => { const word = document.querySelector('[data-sound]').textContent; if (word !== said.at(-1)) said.push(word); }).observe(document.getElementById('fun-stage'), { subtree: true, childList: true, characterData: true, attributes: true }); true");
        await press();
        await says('Sound is on');
        assert.deepEqual((await evaluate('said')).filter((word) => word !== 'Sound is off'), ['Sound is on'], 'it never says that it waits for the click it just had');
        await see(running);
        assert.deepEqual(await loaded(), FILES, 'the short sounds and the one background, and nothing from outside');
        // No button is cut off, lies over another or breaks a word, and all are in one row, on a phone and on a wide window, whatever the words say (DH-2957).
        const row = () => evaluate("[...document.querySelectorAll('.fun-tabs button')].map((b) => { const r = b.getBoundingClientRect(); return { top: Math.round(r.top), left: r.left, right: r.right, high: r.height, inside: r.left >= 0 && r.right <= innerWidth && b.scrollWidth <= b.clientWidth }; })");
        const fits = async (what) => { const all = await row(), tops = all.map((b) => b.top); assert.deepEqual(all.map((b, i) => [b.inside, b.high < 40, tops[i] === tops[0], !i || b.left >= all[i - 1].right || b.top > all[i - 1].top]), all.map(() => [true, true, true, true]), what);
          await see(() => [...document.querySelectorAll('.fun-tabs button')].every((b) => { const r = b.getBoundingClientRect(); return window.walls?.some((w) => w.left <= r.left && w.right >= r.right && w.top <= r.top && w.bottom >= r.bottom); })); };
        await fits('with sound on');
        await press('[data-open=fold]');
        await see(() => document.querySelector('[data-open=fold]').textContent === 'Show the words');
        await says('Sound is on');
        const p = await place('[data-sound]');
        assert.ok(await evaluate(`document.elementFromPoint(${p.x}, ${p.y}).closest('[data-sound]') !== null`), 'it can be pressed while the words are hidden');
        await enter();
        await says('Sound is off');
        await see(() => engines[0].state === 'suspended');
        await enter();
        await says('Sound is on');
        assert.deepEqual(await engines(), ['running'], 'the same engine runs again');
        await send('Page.reload');
        await see(() => !window.begun?.length);
        await world();
        await says('Sound waits for a click');
        await fits('with its longest words');
        if (width === 1440) {
          const resize = (to) => send('Emulation.setDeviceMetricsOverride', { width: to, height: 900, deviceScaleFactor: 1, mobile: false });
          await resize(1100);
          await fits('at the narrowest wide window');
          await resize(1099);
          const tops = (await row()).map((b) => b.top);
          assert.deepEqual([tops[0] === tops[1], tops[2] === tops[3], tops[2] > tops[1]], [true, true, true], 'a narrower window keeps them two by two');
          await resize(width);
        }
        assert.deepEqual([await engines(), await loaded(), await evaluate("document.querySelector('[data-sound]').getAttribute('aria-pressed')")], [['suspended'], [], 'false']);
        await press();
        await says('Sound is on');
        await see(running);
        await press();
        await says('Sound is off');
        await send('Page.reload');
        await see(() => !window.engines?.length && !document.querySelector('[data-sound][aria-pressed=true]'));
        await world();
        await says('Sound is off');
      }, { width });
    });
  }

  test('one press on a waiting button starts the sound also where the browser wakes the engine first, a choice that cannot be kept works for the visit, sounds that cannot be loaded leave it off, and without sound there is no button', async (t) => {
    const { address } = await panel(t, 'browsers');
    // As Firefox does: the engine runs from the moment the mouse goes down.
    await open(address, async ({ send, see, says, place, engines }) => {
      await says('Sound waits for a click');
      const p = await place('[data-sound]');
      await send('Input.dispatchMouseEvent', { type: 'mousePressed', ...p, button: 'left', clickCount: 1 });
      await says('Sound is on');
      await send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...p, button: 'left', clickCount: 1 });
      await see(() => window.clicked);
      await says('Sound is on');
      assert.deepEqual(await engines(), ['running']);
    }, { preload: "localStorage.setItem('hb-fun-sound', 'on'); addEventListener('pointerdown', () => engines[0].resume(), true); addEventListener('click', () => setTimeout(() => { window.clicked = true; }, 100));" });
    await open(address, async ({ see, says, press }) => {
      await says('Sound is off');
      await press();
      await says('Sound is on');
      await see(running);
      await press();
      await says('Sound is off');
    }, { preload: "for (const name of ['getItem', 'setItem']) Storage.prototype[name] = () => { throw new Error('kept nowhere'); };" });
    await open(address, async ({ see, says, press }) => {
      await press();
      await see(() => window.refused && engines[0].state === 'suspended');
      await says('Sound is off');
    }, { preload: "window.fetch = ((ask) => (at, ...more) => (String(at).includes('/sounds/') ? (window.refused = true, Promise.resolve(new Response('', { status: 404 }))) : ask(at, ...more)))(window.fetch);" });
    await open(address, async ({ evaluate }) => {
      assert.deepEqual(await evaluate("[document.querySelectorAll('[data-sound]').length, document.querySelectorAll('.fun-tabs button').length]"), [0, 3]);
    }, { preload: 'delete window.AudioContext;' });
  });

  test('an event is heard once, and the replay of the last day more softly', async (t) => {
    const { time, shop, address } = await panel(t, 'events');
    await open(address, async ({ evaluate, see, says, press }) => {
      await press();
      await says('Sound is on');
      await see(running);
      const levels = () => evaluate('begun.filter((s) => !s.loop).map((s) => +s.into.gain.value.toFixed(3))');
      time.forward(30);
      shop.landed('l-now', ['DH-3'], { ago: 0, minutes: 9 });
      await see(() => begun.some((s) => !s.loop));
      await evaluate('new Promise((ok) => setTimeout(ok, 1500))');
      assert.deepEqual(await levels(), [LOUD.landed], 'the landing that ended now');
      await evaluate('begun.length = 0');
      await press('[data-do=play]');
      await see(() => begun.length > 3);
      const soft = await levels();
      assert.deepEqual([...new Set(soft)].sort(), [LOUD.landed / 2, LOUD.landing / 2].map((x) => +x.toFixed(3)).sort(), 'each at half its level');
    });
  });

  test('silence: the engine rests while the tab is hidden or sound is off, runs again when the tab is back, and ends with a world that is closed or fails', async (t) => {
    const { address } = await panel(t, 'silence');
    const hide = (yes) => `() => { Object.defineProperty(document, 'hidden', { get: () => ${yes}, configurable: true }); document.dispatchEvent(new Event('visibilitychange')); return true; }`;
    const at = (state) => `() => engines.length === 1 && engines[0].state === '${state}'`;
    await open(address, async ({ evaluate, see, says, press }) => {
      await press();
      await see(running);
      await see(hide(true));
      await see(at('suspended'));
      await see(hide(false));
      await see(at('running'));
      await says('Sound is on');
      await press();
      await see(at('suspended'));
      await see(hide(true));
      await see(hide(false));
      await evaluate('new Promise((ok) => setTimeout(ok, 300))');
      assert.deepEqual(await evaluate('engines.map((e) => e.state)'), ['suspended'], 'a tab that is back does not switch sound on');
      await press();
      await see(at('running'));
      await see(() => { document.documentElement.dataset.theme = 'light'; return true; });
      await see(at('closed'));
      assert.deepEqual(await evaluate("[document.querySelectorAll('iframe').length, document.querySelectorAll('[data-sound]').length, document.getElementById('fun-world-said').hidden]"), [0, 0, false], 'the plain page has no button');
      await see(hide(false));
      assert.deepEqual(await evaluate('engines.map((e) => e.state)'), ['closed']);
    });
    // Back to Live leaves the page of the world, and its engine with it.
    await open(address, async ({ see, press, engines }) => {
      await press();
      await see(running);
      await press('.fun-back');
      await see(() => location.search === '?world=plain' && document.querySelector('.fun-time'));
      assert.deepEqual(await engines(), []);
    });
  });

  test('loudness: the backgrounds are alike, a full moment stays below the full level, and a background goes round without a gap or a jump', async (t) => {
    const { address } = await panel(t, 'loudness');
    const found = await open(address.replace('=box', '=plain'), ({ evaluate }) => evaluate(`(${measure})(${JSON.stringify(BACKGROUNDS)}, ${JSON.stringify(Object.keys(LOUD))})`), { world: false });
    t.diagnostic(JSON.stringify(found));
    const under = Object.values(found.backgrounds), loud = under.map((b) => b.rms);
    assert.ok(Math.max(...loud) <= 2 * Math.min(...loud), `backgrounds from ${Math.min(...loud)} to ${Math.max(...loud)}`);
    for (const [name, { rms }] of [...Object.entries(found.backgrounds), ...Object.entries(found.short)]) assert.ok(rms > 0.003, `${name} can be heard: ${rms}`);
    assert.ok(found.together < 1 && found.played < 1, `three events over a background reach ${found.together}, and ${found.played} when played so`);
    for (const [name, b] of Object.entries(found.backgrounds)) {
      assert.ok(b.apart < 1e-4, `${name} begins again after one round: ${b.apart}`);
      assert.ok(b.quietest > b.rms / 4, `${name} has no gap where it begins again: ${b.quietest}`);
      assert.ok(b.above <= 2, `${name}: a tenth of a second there is ${b.above} times as strong as one beside it`);
      assert.ok(b.jump <= 1, `${name}: a step there is ${b.jump} times the largest elsewhere, so it does not click`);
    }
    assert.ok(found.alike < 0.5, `no two sounds are the same: ${found.alike}`);
  });
});

// Runs in the page: plays everything through the player into an engine that only calculates.
async function measure(names, shorts) {
  const { soundPlayer } = await import('/hb-ui/fun/sound.mjs'), RATE = 44100, TENTH = RATE / 10, LONG = 22 * RATE;
  // Plays `events` 25 seconds in, over the background; gives both channels.
  async function render(background, events, seconds) {
    const engine = new OfflineAudioContext(2, seconds * RATE, RATE), player = await soundPlayer(engine, background);
    if (events.length) engine.suspend(background ? 25 : 0).then(() => { player.play(events, false); return engine.resume(); });
    const made = await engine.startRendering();
    return [0, 1].map((c) => made.getChannelData(c));
  }
  const rms = (x, from, to) => { let sum = 0; for (const c of x) for (let i = from; i < to; i++) sum += c[i] ** 2; return Math.sqrt(sum / (to - from) / x.length); };
  const peak = (x) => { let top = 0; for (const c of x) for (const v of c) top = Math.max(top, Math.abs(v)); return top; };
  const step = (x, from, to) => { let top = 0; for (const c of x) for (let i = from; i < to; i++) top = Math.max(top, Math.abs(c[i + 1] - c[i])); return top; };
  // 1 for the same sound, about 0 for two that have nothing in common.
  const like = (a, b) => { let ab = 0, aa = 0, bb = 0; for (let i = 0; i < Math.min(a[0].length, b[0].length); i++) { ab += a[0][i] * b[0][i]; aa += a[0][i] ** 2; bb += b[0][i] ** 2; } return Math.abs(ab) / Math.sqrt(aa * bb); };
  const round = (n) => +n.toPrecision(3), backgrounds = {}, short = {}, heard = {};
  let under = 0, loudest = null;
  for (const name of names) {
    const x = heard[name] = await render(name, [], 48), length = LONG - TENTH;              // one round is a tenth of a second shorter than the file
    let quietest = Infinity, above = 0, apart = 0;
    for (let i = 2 * RATE; i < 3 * RATE; i++) apart = Math.max(apart, Math.abs(x[0][i + length] - x[0][i]));
    for (let at = length - TENTH; at <= length + TENTH; at += TENTH / 21) {
      const own = rms(x, at, at + TENTH);
      quietest = Math.min(quietest, own);
      above = Math.max(above, own / rms(x, at - TENTH, at), own / rms(x, at + TENTH, at + 2 * TENTH));
    }
    const top = peak(x);
    if (top > under) { under = top; loudest = name; }
    backgrounds[name] = { rms: round(rms(x, 2 * RATE, 2 * RATE + length)), peak: round(top), quietest: round(quietest), above: round(above), apart, jump: round(step(x, length - 50, length + 50) / step(x, 2 * RATE, length - 50)) };
  }
  for (const name of shorts) { const x = heard[name] = await render(null, [name], 8); short[name] = { rms: round(rms(x, 0, RATE)), peak: round(peak(x)) }; }
  // The loudest three of the short sounds at once, over the loudest moment of a background.
  let together = 0, three = null;
  for (const a of shorts) for (const b of shorts) for (const c of shorts) {
    if (!(a < b && b < c)) continue;
    const sum = under + peak([0, 1].map((ch) => heard[a][ch].map((v, i) => v + heard[b][ch][i] + heard[c][ch][i])));
    if (sum > together) { together = sum; three = [a, b, c]; }
  }
  let alike = 0;
  for (const list of [names, shorts]) for (const a of list) for (const b of list) if (a < b) alike = Math.max(alike, like(heard[a], heard[b]));
  return { backgrounds, short, together: round(together), three, played: round(peak(await render(loudest, three, 34))), alike: round(alike) };
}
