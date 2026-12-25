// DH-2895: the panel serves the 3D worlds of Fun mode only for a project that has them on, from a list made at its start.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { importHost } from '../src/host.mjs';
import { builderIdentity } from '../src/identity.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { clock, project, serve, worldsFolder } from './ui-fun-fixture.mjs';

const BASE = '/hb-ui/fun/';
const worldsIn = (html) => JSON.parse(/<script type="application\/json" id="fun-worlds">(.*?)<\/script>/.exec(html)?.[1] ?? 'null');
// A path as it is written: fetch would tidy up `..` before it asks.
const raw = (url, target) => new Promise((ok, no) => { const { hostname, port } = new URL(url); http.get({ hostname, port, path: target }, (res) => { res.resume(); ok(res.statusCode); }).on('error', no); });

test('with the worlds off nothing of them is there; switched on in one project, only that project shows them; and off again', async (t) => {
  const time = clock(), shop = project('shop', time), mill = project('mill', time);
  const page = await serve(t, time, [shop, mill]);
  const plain = async (query) => {
    const { status, body, headers } = await page.get(`/fun${query}`);
    assert.equal(status, 200, query);
    assert.doesNotMatch(body, /frame\.html|fun\/worlds\/|fun\/stage\/|fun-worlds/, query);
    assert.equal(headers['content-security-policy'], "frame-ancestors 'none'", query);
  };
  const none = async () => { for (const name of ['frame.html', 'stage/stage.js', 'three/build/three.module.js', 'worlds/_template/index.js', 'worlds/_template/thumb.jpg']) assert.equal((await page.get(BASE + name)).status, 404, name); };
  for (const state of [undefined, null, false]) {
    if (state !== undefined) shop.worlds(state);
    for (const query of ['', '?project=shop', '?project=mill']) await plain(query);
    await none();
  }

  shop.worlds(true);
  const own = worldsIn((await page.get('/fun?project=shop')).body);
  assert.equal(own.frame, `${BASE}frame.html`);
  assert.deepEqual(own.projects, ['shop']);
  const offered = own.worlds.filter((w) => w.offered).map((w) => [w.id, w.name]);
  assert.ok(offered.some(([id, name]) => id === 'planet' && name === 'Little winter planet'), `the planet can be picked: ${JSON.stringify(offered)}`);
  assert.equal(own.worlds.find((w) => w.id === '_template').offered, false, 'the example steps back once hb has a world of its own');
  await plain('?project=mill');
  assert.deepEqual(worldsIn((await page.get('/fun')).body), own, 'all projects knows which one to open');
  for (const [name, type] of [['frame.html', 'text/html; charset=utf-8'], ['stage/stage.js', 'text/javascript; charset=utf-8'], ['stage/kit/ink.js', 'text/javascript; charset=utf-8'], ['three/build/three.module.js', 'text/javascript; charset=utf-8'], ['worlds/_template/index.js', 'text/javascript; charset=utf-8'], ['worlds/_template/thumb.jpg', 'image/jpeg']]) {
    const got = await page.get(BASE + name);
    assert.deepEqual([got.status, got.type], [200, type], name);
  }
  assert.equal((await page.get(`${BASE}stage/kit.js`)).body, fs.readFileSync(path.join(import.meta.dirname, '../components/fun-worlds/stage/kit.js'), 'utf8'));
  for (const name of ['STATE.md', 'WORLD.md', 'sample.js', 'tools/policy.mjs', 'three/version.json', 'worlds/_template/world.json', 'worlds/none/index.js', 'stage/', 'stage', '']) assert.equal((await page.get(BASE + name)).status, 404, name);
  for (const name of ['stage/../sample.js', '../../../package.json', 'worlds/%2e%2e/sample.js', 'worlds/..%2fsample.js', 'stage%2fstage.js', 'worlds/..%5csample.js']) assert.equal(await raw(page.url, BASE + name), 404, name);

  shop.worlds(false);
  await plain('?project=shop');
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
  const { body } = await page.get('/fun'), told = worldsIn(body);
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
  const worlds = funWorlds({ projects: [shop] }, { base: BASE, page: '/fun' });
  assert.deepEqual([worlds.about(shop), worlds.about(null), worlds.file('frame.html', 'http://localhost')], [null, null, null]);
});
