// DH-2967: the menu of a 3D world names the graphics card that draws it, and says what to do when the card is slow. No browser: the stage is a stand-in.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cleaned } from '../components/fun-worlds/stage/messages.js';
import { finishedWork } from '../components/fun-worlds/stage/finished.js';
import { worldPage } from '../src/ui-assets/fun/world-page.mjs';

const { cardName } = await import('../src/ui-assets/fun/card-name.mjs').catch((e) => { if (e.code === 'ERR_MODULE_NOT_FOUND') return {}; throw e; });
const WINDOWS = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36';
const LINUX = 'Mozilla/5.0 (X11; Linux x86_64; rv:146.0) Gecko/20100101 Firefox/146.0', MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.1 Safari/605.1.15';
const IRIS = 'ANGLE (Intel, Intel(R) Iris(R) Xe Graphics (0x0000A7A0) Direct3D11 vs_5_0 ps_5_0, D3D11)', SOFT = 'ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero) (0x0000C0DE)), SwiftShader driver)';

/** The page over a world whose stage tells the figures `info`. menu(): what a person reads under the signs. */
function world(agent, info) {
  const T = '2026-12-20T10:00:00.000Z', state = { at: T, computer: {}, projects: [{ key: 'shop', name: 'Shop', release: null, waiting: 0, waits: [], stages: {}, tasks: [], runs: [], landing: null, lately: [], unknown: [] }] };
  const view = { history: { at: T, projects: [{ key: 'shop', name: 'Shop', events: [], landing: null, unknown: [], tasks: {} }] }, at: null, playing: false, way: null };
  let now = 0; const told = { world: 'reef', quality: 1, ...info };
  const frame = { ownerDocument: { defaultView: new EventTarget() } }, none = () => {};
  const door = { show: none, world: none, choose: none, go: none, dispose: none, current: { id: 'reef', legend: [{ sign: '●', means: 'A task.' }] }, info: () => cleaned({ type: 'alive', info: told }, { world: () => true, thing: () => true }).info };
  const page = worldPage({ world: { id: 'reef', name: 'Reef' }, project: 'shop', makeDoor: () => door, finishedWork, frame: () => frame, changed: none, closed: none, agent, clock: () => now });
  page.finished({ tasks: new Map(), problems: [], found: null, day: null }); page.tell({ now: state, state, view });
  const menu = () => [.../data-key="more:legend">([\s\S]*?)<\/details>/.exec(page.draw(state, view))[1].matchAll(/<p[^>]*>(.*?)<\/p>/g)].map((m) => m[1]);
  return { menu, /** The page is drawn once a second for so long, at this share of the full detail. */
    pass(seconds, quality) { told.quality = quality; let lines; for (let i = 0; i < seconds; i++) { now += 1000; lines = menu(); } return lines; },
    /** Nobody looks for so long. */ away(seconds) { now += seconds * 1000; } };
}

test('the menu of a world names the card that draws it', () => {
  assert.deepEqual(world(WINDOWS, { card: IRIS }).menu(), ['Drawn by Intel Iris Xe']);
  assert.deepEqual(world(WINDOWS, { card: 'WebKit WebGL' }).menu(), [], 'a hidden name gives no line');
  assert.deepEqual(world(WINDOWS, {}).menu(), [], 'and neither does a stage that tells none');
});

test('the long names of the browsers become short plain ones', () => {
  assert.equal(typeof cardName, 'function', 'the page can shorten a name');
  const names = {
    // Chrome and Edge on Windows, Linux, macOS and in WSL
    [IRIS]: 'Intel Iris Xe',
    'ANGLE (NVIDIA, NVIDIA GeForce RTX 4060 Laptop GPU (0x000028E0) Direct3D11 vs_5_0 ps_5_0, D3D11)': 'NVIDIA GeForce RTX 4060',
    'ANGLE (AMD, AMD Radeon(TM) Graphics (0x00001638) Direct3D11 vs_5_0 ps_5_0, D3D11)': 'AMD Radeon Graphics',
    'ANGLE (AMD, AMD Radeon RX 6800 XT (0x000073BF) Direct3D11 vs_5_0 ps_5_0, D3D11)': 'AMD Radeon RX 6800 XT',
    'ANGLE (Intel, Intel(R) UHD Graphics 620 (0x00003EA0) Direct3D11 vs_5_0 ps_5_0, D3D11)': 'Intel UHD Graphics 620',
    'ANGLE (Intel, Intel(R) Arc(TM) 140V GPU (16GB) (0x000064A0) Direct3D11 vs_5_0 ps_5_0, D3D11)': 'Intel Arc 140V',
    'ANGLE (Intel, Intel(R) Graphics (0x00007D55) Direct3D11 vs_5_0 ps_5_0, D3D11)': 'Intel Graphics',
    'ANGLE (NVIDIA, NVIDIA RTX A2000 Laptop GPU (0x000025B8) Direct3D11 vs_5_0 ps_5_0, D3D11)': 'NVIDIA RTX A2000',
    'ANGLE (NVIDIA Corporation, NVIDIA GeForce RTX 3060/PCIe/SSE2, OpenGL 4.5.0)': 'NVIDIA GeForce RTX 3060',
    'ANGLE (Intel, Mesa Intel(R) Xe Graphics (TGL GT2), OpenGL 4.6)': 'Intel Xe',
    'ANGLE (AMD, AMD Radeon RX 6700 XT (radeonsi, navi22, LLVM 15.0.7, DRM 3.49), OpenGL 4.6)': 'AMD Radeon RX 6700 XT',
    'ANGLE (Microsoft Corporation, D3D12 (NVIDIA GeForce RTX 4060 Laptop GPU), OpenGL 4.6)': 'NVIDIA GeForce RTX 4060',
    'ANGLE (Apple, ANGLE Metal Renderer: Apple M1 Pro, Unspecified Version)': 'Apple M1 Pro',
    'ANGLE (AMD, ANGLE Metal Renderer: AMD Radeon Pro 5500M, Unspecified Version)': 'AMD Radeon Pro 5500M',
    // Firefox names a card like the real one and says so
    'ANGLE (Intel, Intel(R) HD Graphics Direct3D11 vs_5_0 ps_5_0), or similar': 'Intel HD Graphics or similar',
    'ANGLE (NVIDIA, NVIDIA GeForce GTX 980 Direct3D11 vs_5_0 ps_5_0), or similar': 'NVIDIA GeForce GTX 980 or similar',
    'ANGLE (AMD, Radeon R9 200 Series Direct3D11 vs_5_0 ps_5_0), or similar': 'AMD Radeon R9 200 Series or similar',
    'GeForce GTX 980, or similar': 'NVIDIA GeForce GTX 980 or similar',
    'Apple M1, or similar': 'Apple M1 or similar',
    // Safari
    'Apple GPU': 'Apple GPU',
  };
  for (const [long, short] of Object.entries(names)) assert.equal(cardName(long), short, long);
  for (const long of [SOFT, 'llvmpipe (LLVM 15.0.7, 256 bits)', 'llvmpipe, or similar', 'ANGLE (Microsoft, Microsoft Basic Render Driver (0x0000008C) Direct3D11 vs_5_0 ps_5_0, D3D11)', 'Apple Software Renderer']) assert.equal(cardName(long), '', `${long}: no card`);
  for (const long of ['', 'WebKit WebGL', 'Mozilla', 'Generic Renderer', 'ANGLE (Unknown, Something New 9000, D3D11)', 'Intel', undefined]) assert.equal(cardName(long), null, `${long}: not known`);
});

test('less detail for more than ten seconds says why and, on Windows, what to do; a short dip says nothing', () => {
  const at = (agent) => world(agent, { card: IRIS }), name = 'Drawn by Intel Iris Xe';
  assert.deepEqual(at(WINDOWS).pass(60, 1), [name], 'full detail');
  const slow = at(WINDOWS); slow.pass(5, 1);
  assert.deepEqual(slow.pass(10, 0.84), [name], 'not yet');
  const [first, hint, ...more] = slow.pass(2, 0.54);
  assert.deepEqual([first, more], [name, []]);
  assert.match(hint, /slow.*less detail.*Windows.*Graphics.*this browser.*High performance.*start the browser again.*more power/);
  assert.equal(slow.pass(5, 1).length, 2, 'it does not blink when finer pictures are tried'); assert.deepEqual(slow.pass(10, 1), [name], 'and goes once they last');
  for (const agent of [LINUX, MAC]) assert.deepEqual(at(agent).pass(12, 0.68), [name, 'The graphics card is slow, so this world is drawn with less detail.']);
  const dips = at(WINDOWS); for (let i = 0; i < 5; i++) { assert.deepEqual(dips.pass(8, 0.84), [name]); assert.deepEqual(dips.pass(2, 1), [name]); }
  const away = at(WINDOWS); away.pass(3, 0.84); away.away(600); assert.deepEqual(away.pass(1, 0.84), [name], 'the time a page was hidden does not count');
  assert.equal(world(LINUX, { card: 'WebKit WebGL' }).pass(12, 0.84).length, 1, 'a slow card without a name still says why');
});

test('a world drawn without a graphics card says so at once', () => {
  const [windows, ...more] = world(WINDOWS, { card: SOFT }).menu();
  assert.match(windows, /^Drawn without a graphics card/); assert.equal(more.length, 1); assert.match(more[0], /slow.*Windows.*High performance.*start the browser again/);
  assert.deepEqual(world(LINUX, { card: SOFT }).menu(), ['Drawn without a graphics card', 'Drawing without a graphics card is slow, so this world may be drawn with less detail.']);
});

test('the name crosses from the frame as short plain text', () => {
  const card = (value) => cleaned({ type: 'alive', info: { card: value } }, { world: () => true, thing: () => true }).info.card;
  assert.deepEqual([card(IRIS), card({ evil: 1 }), card('x'.repeat(999)).length], [IRIS, '', 200]);
});
