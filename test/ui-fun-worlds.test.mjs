// DH-2895: the panel serves the 3D worlds behind Live only for a project that has them on, from a list made at its start.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import test, { after, before, describe } from 'node:test';
import { pathToFileURL } from 'node:url';
import { importHost } from '../src/host.mjs';
import { builderIdentity } from '../src/identity.mjs';
import { withPage } from '../src/ui-inspect.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { findBrowser, findFullBrowser, openBrowser } from './ui-drawn-browser.mjs';
import { clock, project, serve, worldsFolder } from './ui-fun-fixture.mjs';

const BASE = '/hb-ui/fun/';
const worldsIn = (html) => JSON.parse(/<script type="application\/json" id="fun-worlds">(.*?)<\/script>/.exec(html)?.[1] ?? 'null');
// A path as it is written: fetch would tidy up `..` before it asks.
const raw = (url, target) => new Promise((ok, no) => { const { hostname, port } = new URL(url); http.get({ hostname, port, path: target }, (res) => { res.resume(); ok(res.statusCode); }).on('error', no); });

test('with the worlds off nothing of them is there; switched on in one project, only that project shows them; and off again', async (t) => {
  const time = clock(), shop = project('shop', time), mill = project('mill', time);
  const page = await serve(t, time, [shop, mill]);
  const plain = async (at) => {
    const { status, body, headers } = await page.get(at);
    assert.equal(status, 200, at);
    // The part Live fills; the frame around it names this test's own folder in the command that stops the panel.
    const main = /<main[^]*<\/main>/.exec(body)?.[0] ?? '';
    assert.match(main, /fun\/page\.mjs/, at);
    assert.doesNotMatch(main, /frame\.html|fun\/worlds\/|fun\/stage\/|fun-worlds/, at);
    assert.equal(headers['content-security-policy'], "frame-ancestors 'none'", at);
  };
  const none = async () => { for (const name of ['frame.html', 'stage/stage.js', 'three/build/three.module.js', 'worlds/_template/index.js', 'worlds/_template/thumb.jpg']) assert.equal((await page.get(BASE + name)).status, 404, name); };
  for (const state of [undefined, null, false]) {
    if (state !== undefined) shop.worlds(state);
    for (const at of ['/live', '/p/shop/live', '/p/mill/live']) await plain(at);
    await none();
  }

  shop.worlds(true);
  const own = worldsIn((await page.get('/p/shop/live')).body);
  assert.equal(own.frame, `${BASE}frame.html`);
  assert.deepEqual(own.projects, ['shop']);
  // Every world that comes with hb is offered, and the example only by its address.
  const shipped = fs.readdirSync(path.join(import.meta.dirname, '../components/fun-worlds/worlds')).sort();
  assert.deepEqual(own.worlds.map((w) => [w.id, w.offered]).sort(), shipped.map((id) => [id, id !== '_template']));
  await plain('/p/mill/live');
  assert.deepEqual(worldsIn((await page.get('/live')).body), own, 'all projects knows which one to open');
  for (const [name, type] of [['frame.html', 'text/html; charset=utf-8'], ['stage/stage.js', 'text/javascript; charset=utf-8'], ['stage/kit/ink.js', 'text/javascript; charset=utf-8'], ['three/build/three.module.js', 'text/javascript; charset=utf-8'], ['worlds/_template/index.js', 'text/javascript; charset=utf-8'], ['worlds/_template/thumb.jpg', 'image/jpeg']]) {
    const got = await page.get(BASE + name);
    assert.deepEqual([got.status, got.type], [200, type], name);
  }
  assert.equal((await page.get(`${BASE}stage/kit.js`)).body, fs.readFileSync(path.join(import.meta.dirname, '../components/fun-worlds/stage/kit.js'), 'utf8'));
  for (const name of ['STATE.md', 'WORLD.md', 'sample.js', 'tools/policy.mjs', 'three/version.json', 'worlds/_template/world.json', 'worlds/none/index.js', 'stage/', 'stage', '']) assert.equal((await page.get(BASE + name)).status, 404, name);
  for (const name of ['stage/../sample.js', '../../../package.json', 'worlds/%2e%2e/sample.js', 'worlds/..%2fsample.js', 'stage%2fstage.js', 'worlds/..%5csample.js']) assert.equal(await raw(page.url, BASE + name), 404, name);

  shop.worlds(false);
  await plain('/p/shop/live');
  await none();
});

test('a world is offered with its name, sentence and picture; one without them is not, and the example only where it is alone', async (t) => {
  const time = clock(), shop = project('shop', time);
  shop.worlds(true);
  const worlds = worldsFolder('offered', {
    reef: { json: { name: '<b>Reef</b>', about: 'Fish </script> swim.' } }, bare: { json: null }, torn: { json: '{"name":' },
    long: { json: { name: 'x'.repeat(25), about: 'Fine.' } }, wordy: { json: { name: 'Wordy', about: 'y'.repeat(91) } },
  });
  const page = await serve(t, time, [shop], { worlds });
  const { body } = await page.get('/live'), told = worldsIn(body);
  assert.deepEqual(told.worlds.map(({ id, name, about, offered }) => [id, name, about, offered]), [
    ['reef', '<b>Reef</b>', 'Fish </script> swim.', true],
    ['_template', 'Example world', 'The ten stations as plain shapes: the start for a world of your own.', false],
  ]);
  assert.ok(!body.includes('<b>Reef'), 'the text of a world stands in the page as text');
  assert.equal((await page.get(told.worlds[0].picture)).status, 200);
});

// hb keeps a copy of itself for each release, and components/fun-worlds is not in it.
test("hb's kept copy for a release is complete without the 3D worlds, and its panel offers none", async () => {
  const shop = project('shop', clock()), home = fs.mkdtempSync(path.join(TEST_TMP, 'host-'));
  shop.worlds(true);
  const copy = importHost(path.join(import.meta.dirname, '..'), builderIdentity(), { HB_HOME: home });
  const { funWorlds } = await import(pathToFileURL(path.join(copy, 'src/ui-fun-worlds.mjs')).href);
  const worlds = funWorlds({ projects: [shop] }, { base: BASE, page: '/live' });
  assert.deepEqual([worlds.about(shop), worlds.about(null), worlds.file('frame.html', 'http://localhost')], [null, null, null]);
});

// DH-2935: a frame of the other look than its document is painted white by the browser, whatever its own colour is.
let lookup;
try { lookup = findFullBrowser(); if (!lookup.binary) lookup = findBrowser(); } catch (e) { lookup = { error: e }; }
describe('the frame of a world while the world still loads', { skip: lookup.reason ?? false }, () => {
  let browser, held = null;
  const emit = http.Server.prototype.emit;
  before(async () => {
    if (lookup.error) throw lookup.error;
    http.Server.prototype.emit = function (name, ...rest) { return name === 'request' && held && rest[0].url.endsWith(held) ? true : emit.call(this, name, ...rest); };
    browser = await openBrowser(lookup.binary, { software3d: true, commandMs: 60000 });
  });
  after(async () => { http.Server.prototype.emit = emit; await browser?.close(); });

  // The page's own clock runs slower, so that a busy computer is no world that gives no sign.
  const slow = 'if (window === top) { const now = performance.now.bind(performance); performance.now = () => now() / 60; }';
  // How light the middle of the page is and how light the page itself is, both from 0 to 255.
  async function lightness(address, { system, theme }) {
    const features = [{ name: 'prefers-color-scheme', value: system }, { name: 'prefers-reduced-motion', value: 'reduce' }], preload = `${slow} try { localStorage.setItem('hb-theme', '${theme}'); } catch { /* the frame keeps nothing */ }`;
    return withPage(browser, address, { width: 1440, features, preload }, async ({ evaluate, sessionId }) => {
      await evaluate(`new Promise((ok, no) => { const end = setTimeout(() => no(new Error('the page has no frame')), 40000);
        (function look() { if (document.getElementById('fun-world')) { clearTimeout(end); setTimeout(ok, 0); } else requestAnimationFrame(look); })(); })`);
      // Pictures of the page until it has asked for what is held and drawn twice since.
      await evaluate('new Promise((ok) => { let n = 20; (function next() { if (n--) requestAnimationFrame(next); else ok(); })(); })');
      const { data } = await browser.send('Page.captureScreenshot', { format: 'png' }, sessionId);
      return evaluate(`(async () => {
        const image = new Image(); image.src = 'data:image/png;base64,${data}'; await image.decode();
        const pen = Object.assign(document.createElement('canvas'), { width: 1, height: 1 }).getContext('2d', { willReadFrequently: true });
        const light = () => { const [r, g, b] = pen.getImageData(0, 0, 1, 1).data; return Math.round(0.2126 * r + 0.7152 * g + 0.0722 * b); };
        pen.drawImage(image, -image.width / 2, -image.height / 2); const middle = light();
        pen.fillStyle = getComputedStyle(document.body).getPropertyValue('--bg'); pen.fillRect(0, 0, 1, 1);
        return { middle, page: light(), over: document.elementFromPoint(innerWidth / 2, innerHeight / 2)?.id };
      })()`);
    });
  }

  for (const [theme, system] of [['dark', 'dark'], ['light', 'light'], ['dark', 'light'], ['light', 'dark']]) {
    test(`it is as ${theme} as the page from its first picture on, on a ${system} system`, async (t) => {
      const time = clock(Date.now()), shop = project('shop', time);
      shop.worlds(true);
      const page = await serve(t, time, [shop], { worlds: worldsFolder(`held-${theme}-${system}`, { held: { js: 'await new Promise(() => {});' } }) });
      for (const file of ['fun/frame.html', 'stage/frame.js', 'held/index.js']) {
        held = file;
        try {
          const seen = await lightness(`${page.url}p/shop/live?world=held`, { system, theme });
          assert.ok(theme === 'dark' ? seen.page < 60 : seen.page > 200, `the page is ${theme}: ${seen.page}`);
          assert.ok(Math.abs(seen.middle - seen.page) <= 12, `before ${file} is there the middle is ${seen.middle} light, the page ${seen.page}`);
          assert.equal(seen.over, 'fun-world', 'the middle of the page shows the frame');
        } finally { held = null; }
      }
    });
  }
});
