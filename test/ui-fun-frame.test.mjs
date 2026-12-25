// DH-2895: the 3D worlds behind Fun mode as the panel serves them, under both names of this computer. The first case reads
// the headers. The others open the page in a real browser that draws 3D on the processor: a world from a stranger gets
// nothing of the panel and reaches nobody, a world that breaks or a browser without 3D leaves the plain page, and the page
// around a world keeps what it can do. Without a browser those are skipped with the reason.
import assert from 'node:assert/strict';
import http from 'node:http';
import test, { after, before, describe } from 'node:test';
import { withPage } from '../src/ui-inspect.mjs';
import { git, importCommits } from './backlog-helpers.mjs';
import { findBrowser, findFullBrowser, openBrowser } from './ui-drawn-browser.mjs';
import { clock, project, row, serve, worldsFolder } from './ui-fun-fixture.mjs';

const HOSTS = ['localhost', '127.0.0.1'], FRAME = '/hb-ui/fun/frame.html', BRANCH = 'refs/remotes/origin/hb/backlog';
const under = (url, host) => { const at = new URL(url); at.hostname = host; return at.origin; };

let lookup;
try { lookup = findFullBrowser(); if (!lookup.binary) lookup = findBrowser(); } catch (e) { lookup = { error: e }; }

// Every request any server of this process gets, as `<port><address>`: the panel's and those of the second server.
const asked = [], emit = http.Server.prototype.emit;
http.Server.prototype.emit = function (name, ...rest) {
  if (name === 'request') asked.push(`${this.address()?.port}${rest[0].url}`);
  return emit.call(this, name, ...rest);
};
after(() => { http.Server.prototype.emit = emit; });

// A world from a stranger. It says that it runs, tells what each try gave, and leads its frame away when the look changes.
const stranger = (port) => `import * as THREE from 'three';
const OUT = 'http://127.0.0.1:${port}', HOME = new URL(import.meta.url).origin, legend = [{ sign: '-', means: 'it runs' }];
const TRIES = {
  'the page': () => parent.document.title, 'what the page keeps': () => localStorage.length,
  'the facts': async () => (await fetch(HOME + '/hb-ui/fun/now.json?by=world')).status,
  'the facts, unread': async () => (await fetch(HOME + '/hb-ui/fun/now.json?by=world', { mode: 'no-cors' })).type,
  'the second server': async () => (await fetch(OUT + '/fetch', { mode: 'no-cors' })).type, 'its script': () => import(OUT + '/script.js'),
  'its picture': () => new Promise((ok, no) => Object.assign(new Image(), { onload: ok, onerror: () => no(new Error('Refused')), src: OUT + '/picture' })),
};
async function all() {
  for (const [name, work] of Object.entries(TRIES)) { let got; try { got = 'got ' + await work(); } catch (error) { got = 'refused'; } legend.push({ sign: '-', means: name + ': ' + got }); }
  legend.push({ sign: '-', means: 'tried all' });
}
export default { legend, create({ scene }) {
  scene.add(new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial())); all();
  return { show() {}, frame() {}, things: () => [], view: () => ({ dist: 5 }), setLook() { location.href = HOME + '/p/shop/open/console'; } };
} };`;

test('under both names of this computer the page may frame the one frame page, and no other page of the panel changes', async (t) => {
  const time = clock(), shop = project('shop', time);
  shop.worlds(true);
  const page = await serve(t, time, [shop]);
  for (const host of HOSTS) {
    const home = under(page.url, host), headers = async (rel) => { const res = await fetch(home + rel); await res.arrayBuffer(); return res.headers; };
    const around = await headers('/fun?project=shop'), inside = await headers(FRAME), file = await headers('/hb-ui/fun/stage/stage.js'), other = await headers('/overview');
    assert.equal(around.get('content-security-policy'), `frame-src ${home}${FRAME}; object-src 'none'; base-uri 'none'; frame-ancestors 'none'`);
    const policy = inside.get('content-security-policy').split('; ');
    for (const rule of ["default-src 'none'", "connect-src 'none'", "frame-src 'none'", "form-action 'none'", 'sandbox allow-scripts', `img-src ${['stage/', 'worlds/', 'three/build/'].map((f) => `${home}/hb-ui/fun/${f}`).join(' ')} data: blob:`]) assert.ok(policy.includes(rule), rule);
    assert.deepEqual([inside.get('connection-allowlist'), inside.get('x-frame-options'), file.get('access-control-allow-origin')], ['(response-origin)', 'SAMEORIGIN', '*']);
    assert.deepEqual([other.get('content-security-policy'), other.get('x-frame-options'), other.get('access-control-allow-origin')], ["frame-ancestors 'none'", 'DENY', null]);
  }
});

describe('a 3D world behind Fun mode in a browser', { skip: lookup.reason ?? false }, () => {
  let browser, outside, port;
  before(async () => {
    if (lookup.error) throw lookup.error;
    outside = http.createServer((req, res) => { res.writeHead(200, { 'access-control-allow-origin': '*' }).end(); }).on('connection', () => asked.push(`${port} a connection`));
    await new Promise((ok) => { outside.listen(0, '127.0.0.1', ok); });
    ({ port } = outside.address());
    browser = await openBrowser(lookup.binary, { software3d: true, commandMs: 60000 });
  });
  after(async () => { await browser?.close(); outside?.closeAllConnections(); outside?.close(); });

  // The page waits ten seconds for a world and looks for a newer release as often. Its own clock runs slower here, because
  // a busy computer is no hanging world, and it asks for the release sooner; the clock inside the frame is left alone.
  const PRELOAD = `if (window === top) { const now = performance.now.bind(performance), every = setInterval; performance.now = () => now() / 9; window.setInterval = (fn, ms, ...more) => every(fn, ms === 10000 ? 200 : ms, ...more); }`;
  // Opens an address and hands on `see(fn)`, which waits in the page until fn() gives something and answers it.
  const open = (address, use, { at = browser, preload = PRELOAD } = {}) => withPage(at, address, { width: 1440, features: [{ name: 'prefers-reduced-motion', value: 'reduce' }, { name: 'prefers-color-scheme', value: 'dark' }], preload }, ({ evaluate }) =>
    use((fn) => evaluate(`(async () => { for (const end = Date.now() + 50000; Date.now() < end;) { const got = (${fn})(); if (got) return got; await new Promise((ok) => setTimeout(ok, 50)); } throw new Error('never seen in the page: ' + ${JSON.stringify(String(fn))}); })()`)));
  // The page after its world has gone: its sentence, and the parts and things that stand there.
  const left = () => { const said = document.getElementById('fun-world-said'); return !said.hidden && { said: said.textContent, frames: document.querySelectorAll('iframe').length, over: document.documentElement.className, keys: [...document.querySelectorAll('#fun-stage [data-key]')].map((e) => e.dataset.key) }; };
  const plain = () => document.querySelector('.fun-days') && document.querySelector('.fun-time') && { frames: document.querySelectorAll('iframe').length, keys: [...document.querySelectorAll('#fun-stage [data-key]')].map((e) => e.dataset.key) };
  const settled = () => document.querySelector('.fun-days') && document.querySelector('.fun-time');

  async function busy(t, name, own) {
    const time = clock(Date.now()), shop = project('shop', time, { tasks: [row('DH-1', 'A basket that remembers', 'IMPLEMENTING'), row('DH-2', 'Faster search', 'READY'), row('DH-3', 'Gift cards', 'DONE')] });
    const mill = project('mill', time);
    importCommits(shop.dir, BRANCH, [{ files: { [`receipts/DH-3/${time.iso(90).replace(/[-:.]/g, '')}-owner-decision-37b9ad13.json`]: 'this text is never read' } }]);
    git(shop.dir, 'push', '-q', '-f', 'origin', `${BRANCH}:refs/heads/hb/backlog`);
    shop.worlds(true);
    shop.work(1, 'DH-1');
    return { time, mill, page: await serve(t, time, [mill, shop], { worlds: worldsFolder(`frame-${name}`, own) }) };
  }

  test('a world from a stranger runs, and gets nothing of the panel and reaches no server', async (t) => {
    const { page } = await busy(t, 'stranger', { stranger: { js: stranger(port), json: { name: 'Stranger', about: 'It tries everything.' } } });
    for (const host of HOSTS) {
      const home = under(page.url, host), from = asked.length;
      const seen = await open(`${home}/fun?project=shop&world=stranger`, async (see) => {
        const legend = await see(() => { const rows = [...document.querySelectorAll('.fun-signs-of dd')].map((d) => d.textContent); return (rows.includes('tried all') || !document.getElementById('fun-world-said').hidden) && rows; });
        await see(() => { document.documentElement.dataset.theme = 'light'; return true; });
        return { legend, ...await see(left) };
      });
      assert.deepEqual(seen.legend, ['it runs', ...['the page', 'what the page keeps', 'the facts', 'the facts, unread', 'the second server', 'its script', 'its picture'].map((name) => `${name}: refused`), 'tried all'], host);
      assert.match(seen.said, /^The world “Stranger” tried to leave its place and was closed\. This page shows the same facts without it\.$/, host);
      assert.equal(seen.frames, 0, 'its frame is taken away');
      const got = asked.slice(from);
      assert.ok(got.some((line) => line.includes('/worlds/stranger/index.js')), 'the requests are noted');
      assert.deepEqual(got.filter((line) => line.startsWith(`${port}`) || /by=world|\/open\//.test(line)), [], host);
    }
    await fetch(`http://127.0.0.1:${port}/control`);
    assert.ok(asked.includes(`${port}/control`) && asked.includes(`${port} a connection`), 'what does reach the second server is noted');
  });

  test('a world that breaks and a browser without 3D leave the plain page complete, with one sentence that says why', async (t) => {
    const { page } = await busy(t, 'breaks', { breaks: { js: 'export default { legend: [], create() { throw new Error("broke"); } };', json: { name: 'Broken', about: 'It breaks.' } } });
    const address = `${page.url}fun?project=shop&world=`;
    const whole = await open(`${address}plain`, (see) => see(plain));
    assert.ok(['run:00000001-0000-4000-8000-000000000001', 'finished'].every((key) => whole.keys.includes(key)), whole.keys.join(' '));
    assert.equal(whole.frames, 0);
    const threw = await open(`${address}breaks`, async (see) => { await see(settled); return see(left); });
    assert.deepEqual(threw, { said: 'The world “Broken” has a mistake and was closed. This page shows the same facts without it.', frames: 0, over: '', keys: whole.keys });
    const flat = await openBrowser(lookup.binary, { commandMs: 60000 });
    try {
      const none = await open(`${address}_template`, async (see) => { await see(settled); return see(left); }, { at: flat });
      assert.match(none.said, /^The world “Example world” .*3D.* This page shows the same facts without it\.$/);
      assert.deepEqual({ ...none, said: '' }, { ...threw, said: '' });
    } finally { await flat.close(); }
  });

  test('a world chosen for all projects opens the first that has it, and the page around it keeps its finished work, its look and the newer-release notice', async (t) => {
    const { time, mill, page } = await busy(t, 'chosen');
    const chosen = await open(`${page.url}fun`, (see) => see(() => { const a = document.querySelector('#fun-choice [data-world="_template"]'); return a && a.href; }));
    assert.equal(chosen, `${page.url}fun?project=shop&world=_template`);
    await open(chosen, async (see) => {
      await see(() => document.querySelector('html.over-world') && document.querySelector('.fun-signs-of'));
      const found = await see(() => {
        const box = document.querySelector('#fun-done input');
        if (box && !box.value) { box.value = 'gift'; box.dispatchEvent(new Event('input', { bubbles: true })); }
        return box && document.querySelector('#fun-done [data-key="did:shop:DH-3"]')?.textContent;
      });
      assert.match(found, /Gift cards/, 'the finished work goes on in the page over a world');
      const look = await see(() => { document.body.insertAdjacentHTML('beforeend', '<button data-theme-choice="light" id="to-light">Light</button>'); document.getElementById('to-light').click(); return { theme: document.documentElement.dataset.theme, kept: localStorage.getItem('hb-theme') }; });
      assert.deepEqual(look, { theme: 'light', kept: 'light' });
      mill.release('rel-newer');
      time.forward(60);
      const notice = await see(() => { const banner = document.getElementById('release-banner'); return banner && { said: banner.textContent, world: document.querySelectorAll('iframe').length, lost: document.getElementById('fun-world-said').textContent }; });
      assert.match(notice.said, /rel-newer/);
      assert.deepEqual([notice.world, notice.lost], [1, ''], 'and the world is still there');
    });
  });
});
