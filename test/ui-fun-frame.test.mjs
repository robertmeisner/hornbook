// DH-2895: the 3D worlds behind Live as the panel serves them, under both names of this computer. The first case reads
// the headers. The others open the page in a real browser that draws 3D on the processor: a world from a stranger gets
// nothing of the panel and reaches nobody, a world that breaks or a browser without 3D leaves the plain page, and the page
// around a world keeps what it can do. Without a browser those are skipped with the reason.
import assert from 'node:assert/strict';
import http from 'node:http';
import test, { after, before, describe } from 'node:test';
import { withPage } from '../src/ui-inspect.mjs';
import { git, importCommits } from './backlog-helpers.mjs';
import { findBrowser, findFullBrowser, openBrowser } from './ui-drawn-browser.mjs';
import { addWorld, clock, project, row, serve, worldsFolder } from './ui-fun-fixture.mjs';
import { remoteSources } from './ui-remote-fixture.mjs';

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
    const around = await headers('/p/shop/live'), inside = await headers(FRAME), file = await headers('/hb-ui/fun/stage/stage.js'), other = await headers('/p/shop/tasks');
    assert.equal(around.get('content-security-policy'), `frame-src ${home}${FRAME}; object-src 'none'; base-uri 'none'; frame-ancestors 'none'`);
    const policy = inside.get('content-security-policy').split('; ');
    for (const rule of ["default-src 'none'", "connect-src 'none'", "frame-src 'none'", "form-action 'none'", 'sandbox allow-scripts', `img-src ${['stage/', 'worlds/', 'three/build/'].map((f) => `${home}/hb-ui/fun/${f}`).join(' ')} data: blob:`]) assert.ok(policy.includes(rule), rule);
    assert.deepEqual([inside.get('connection-allowlist'), inside.get('x-frame-options'), file.get('access-control-allow-origin')], ['(response-origin)', 'SAMEORIGIN', '*']);
    assert.deepEqual([other.get('content-security-policy'), other.get('x-frame-options'), other.get('access-control-allow-origin')], ["frame-ancestors 'none'", 'DENY', null]);
  }
});

describe('a 3D world behind Live in a browser', { skip: lookup.reason ?? false }, () => {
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
  const open = (address, use, { at = browser, preload = PRELOAD, motion = 'reduce' } = {}) => withPage(at, address, { width: 1440, features: [{ name: 'prefers-reduced-motion', value: motion }, { name: 'prefers-color-scheme', value: 'dark' }], preload }, ({ evaluate }) =>
    use((fn) => evaluate(`(async () => { for (const end = Date.now() + 50000; Date.now() < end;) { const got = (${fn})(); if (got) return got; await new Promise((ok) => setTimeout(ok, 50)); } throw new Error('never seen in the page: ' + ${JSON.stringify(String(fn))}); })()`)));
  // The page after its world has gone: its sentence, and the parts and things that stand there.
  const left = () => { const said = document.getElementById('fun-world-said'); return !said.hidden && { said: said.textContent, frames: document.querySelectorAll('iframe').length, over: document.documentElement.className, menu: document.querySelector('nav.sections')?.checkVisibility() ?? false, keys: [...document.querySelectorAll('#fun-stage [data-key]')].map((e) => e.dataset.key) }; };
  const plain = () => document.querySelector('.fun-days') && document.querySelector('.fun-time') && { frames: document.querySelectorAll('iframe').length, keys: [...document.querySelectorAll('#fun-stage [data-key]')].map((e) => e.dataset.key) };
  const settled = () => document.querySelector('.fun-days') && document.querySelector('.fun-time');

  async function busy(t, name, own, extra) {
    const time = clock(Date.now()), shop = project('shop', time, { tasks: [row('DH-1', 'A basket that remembers', 'IMPLEMENTING'), row('DH-2', 'Faster search', 'READY'), row('DH-3', 'Gift cards', 'DONE')] });
    const mill = project('mill', time);
    importCommits(shop.dir, BRANCH, [{ files: { [`receipts/DH-3/${time.iso(90).replace(/[-:.]/g, '')}-owner-decision-37b9ad13.json`]: 'this text is never read' } }]);
    git(shop.dir, 'push', '-q', '-f', 'origin', `${BRANCH}:refs/heads/hb/backlog`);
    shop.worlds(true);
    shop.work(1, 'DH-1');
    return { time, mill, page: await serve(t, time, [mill, shop], { worlds: worldsFolder(`frame-${name}`, own), ...extra }) };
  }

  test('a world from a stranger runs, and gets nothing of the panel and reaches no server', async (t) => {
    const { page } = await busy(t, 'stranger', { stranger: { js: stranger(port), json: { name: 'Stranger', about: 'It tries everything.' } } });
    for (const host of HOSTS) {
      const home = under(page.url, host), from = asked.length;
      const seen = await open(`${home}/p/shop/live?world=stranger`, async (see) => {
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
    const address = `${page.url}p/shop/live?world=`;
    const whole = await open(`${address}plain`, (see) => see(plain));
    assert.ok(['run:00000001-0000-4000-8000-000000000001', 'finished'].every((key) => whole.keys.includes(key)), whole.keys.join(' '));
    assert.equal(whole.frames, 0);
    const threw = await open(`${address}breaks`, async (see) => { await see(settled); return see(left); });
    assert.deepEqual(threw, { said: 'The world “Broken” has a mistake and was closed. This page shows the same facts without it.', frames: 0, over: '', menu: true, keys: whole.keys });
    const flat = await openBrowser(lookup.binary, { commandMs: 60000 });
    try {
      const none = await open(`${address}_template`, async (see) => { await see(settled); return see(left); }, { at: flat });
      assert.match(none.said, /^The world “Example world” .*3D.* This page shows the same facts without it\.$/);
      assert.deepEqual({ ...none, said: '' }, { ...threw, said: '' });
    } finally { await flat.close(); }
  });

  test('a world chosen for all projects stays with all of them, and the page around it keeps its finished work, its look and the newer-release notice', async (t) => {
    const { time, mill, page } = await busy(t, 'chosen');
    const chosen = await open(`${page.url}live`, (see) => see(() => { const a = document.querySelector('#fun-choice [data-world="_template"]'); return a && a.href; }));
    assert.equal(chosen, `${page.url}live?world=_template`);
    await open(chosen, async (see) => {
      await see(() => document.querySelector('html.over-world') && document.querySelector('.fun-signs-of'));
      const card = await see(() => [...document.querySelectorAll('[data-key="more:legend"]>p')].map((p) => p.textContent).join(' ') || (document.querySelector('[data-key="more:legend"]') && 'no line'));
      assert.match(card, /^Drawn without a graphics card Drawing without a graphics card is slow/, 'the browser of the tests draws on the processor, and the menu says so (DH-2967)');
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

  // What stands around the page: the menu and the choice of project, or a world over the whole window.
  const around = () => ({ menu: document.querySelector('nav.sections')?.checkVisibility() ?? false, switcher: document.getElementById('project-switcher')?.checkVisibility() ?? false,
    counters: document.querySelector('.counters')?.checkVisibility() ?? false, back: document.querySelector('.fun-back')?.checkVisibility() ?? false, frames: document.querySelectorAll('iframe').length, kept: localStorage.getItem('hb-fun-world') });
  const beside = { menu: true, switcher: true, counters: true, back: false, frames: 0, kept: 'plain' };

  // Waits as see does, also while the page moves on to another address.
  const gone = (e) => /navigated|context|not find/i.test(e.message);
  const across = async (see, fn) => { for (;;) try { return await see(fn); } catch (e) { if (!gone(e)) throw e; } };
  // Does once what leaves the page: an answer lost on the way means that it has been left. A wait for the page to leave is a call of its own.
  const leave = async (see, fn) => { try { await see(fn); } catch (e) { if (!gone(e)) throw e; } };
  const at = (rel, fn) => new Function(`return location.pathname + location.search === ${JSON.stringify(rel)} && document.readyState === 'complete' && (${fn})();`);
  const remember = (page, world) => open(`${page.url}p/shop/live?world=plain`, (see) => see(new Function(`localStorage.setItem('hb-fun-world', '${world}'); return true;`)));

  test('DH-2947: a world fills the window, and one control leads back to Live with the menu, where the person then stays', async (t) => {
    const { mill, page } = await busy(t, 'back');
    mill.worlds(true);
    await remember(page, '_template');
    await open(`${page.url}p/shop/live`, async (see) => {
      await see(() => document.querySelector('html.over-world') && document.querySelector('.fun-signs-of'));
      assert.deepEqual(await see(around), { menu: false, switcher: false, counters: false, back: true, frames: 1, kept: '_template' }, 'the world chosen on an earlier visit');
      assert.deepEqual(await see(() => { const b = document.getElementById('fun-world').getBoundingClientRect(); return [b.left, b.top, innerWidth - b.right, innerHeight - b.bottom]; }), [0, 0, 0, 0], 'it has the whole window');
      // The way back, another project and the entry of the menu: on each the person stays with the menu.
      await leave(see, () => { document.querySelector('.fun-back').click(); return true; });
      assert.deepEqual(await across(see, at('/p/shop/live?world=plain', around)), beside, 'back on Live');
      await leave(see, () => { const pick = document.getElementById('project-switcher'); pick.value = '/p/mill/live'; pick.dispatchEvent(new Event('change')); return true; });
      assert.deepEqual(await across(see, at('/p/mill/live', around)), beside, 'the other project');
      await leave(see, () => { document.querySelector('nav.sections a[href="/p/mill/tasks"]').click(); return true; });
      await across(see, at('/p/mill/tasks', () => true));
      await leave(see, () => { document.querySelector('nav.sections a[href="/p/mill/live"]').click(); return true; });
      assert.deepEqual(await across(see, at('/p/mill/live', around)), beside, 'Live opened from the menu');
    }, { motion: 'no-preference' });
  });

  test('DH-2948: another project chosen inside a world opens in the same world, and so do all projects and the next one', async (t) => {
    const { options } = remoteSources('ssh://example.invalid/team/books.git');
    const { page } = await busy(t, 'stays', {}, options);
    await remember(page, '_template');
    const inWorld = () => { const pick = document.getElementById('fun-project'); return document.querySelector('html.over-world') && document.querySelector('.fun-signs-of') && { pick: pick?.checkVisibility() ?? false, at: pick?.value, shown: document.querySelector('#fun-choice>summary').innerText.replace(/\s+/g, ' ').trim(), kept: localStorage.getItem('hb-fun-world') }; };
    const to = (id, key) => new Function(`const pick = document.getElementById('${id}'); pick.value = '${key}'; pick.dispatchEvent(new Event('change', { bubbles: true })); return true;`);
    await open(`${page.url}p/shop/live`, async (see) => {
      assert.deepEqual(await see(inWorld), { pick: true, at: '/p/shop/live', shown: '3D worlds Example world', kept: '_template' });
      await leave(see, to('fun-project', '/p/mill/live'));
      assert.deepEqual(await across(see, at('/p/mill/live?world=_template', inWorld)), { pick: true, at: '/p/mill/live', shown: '3D worlds Example world', kept: '_template' }, 'the other project, which has not switched the worlds on');
      await leave(see, () => { setTimeout(() => history.back()); return true; });
      assert.equal((await across(see, at('/p/shop/live', inWorld))).at, '/p/shop/live', 'after Back the choice names the project that is shown');
      await leave(see, to('fun-project', '/p/mill/live'));
      assert.equal((await across(see, at('/p/mill/live?world=_template', inWorld))).at, '/p/mill/live', 'and the other project can be chosen again');
      await leave(see, to('fun-project', '/live'));
      assert.deepEqual(await across(see, at('/live?world=_template', inWorld)), { pick: true, at: '/live', shown: '3D worlds Example world', kept: '_template' }, 'all projects stay in the world');
      assert.deepEqual(await see(() => [...document.querySelectorAll('.backlog-list a')].map(link => {
        link.scrollIntoView({ block: 'nearest' });
        const { x, y, width, height } = link.getBoundingClientRect();
        return document.elementFromPoint(x + width / 2, y + height / 2)?.textContent;
      })), ['mill', 'shop', 'books'], 'every backlog link receives clicks above the world');
      await leave(see, to('fun-project', '/p/shop/live'));
      assert.equal((await across(see, at('/p/shop/live?world=_template', inWorld))).at, '/p/shop/live', 'and so does the next project');
      await leave(see, () => { document.querySelector('.fun-back').click(); return true; });
      await across(see, at('/p/shop/live?world=plain', around));
      assert.equal(await see(() => (document.getElementById('fun-project').checkVisibility() ? 'two' : 'one')), 'one', 'beside the menu one choice of project is enough');
    }, { motion: 'no-preference' });
  });

  test("DH-2948: from a project's own world another project opens as the plain page, with one line that says so", async (t) => {
    const time = clock(Date.now()), shop = project('shop', time), mill = project('mill', time);
    addWorld(shop, 'pond');
    const page = await serve(t, time, [shop, mill]);
    await open(`${page.url}p/shop/live?world=pond`, async (see) => {
      await see(() => document.querySelector('html.over-world') && document.querySelector('.fun-signs-of'));
      await leave(see, () => { const pick = document.getElementById('fun-project'); pick.value = '/p/mill/live'; pick.dispatchEvent(new Event('change', { bubbles: true })); return true; });
      const said = await across(see, at('/p/mill/live?world=pond', () => { const line = document.getElementById('fun-world-said'); return line && !line.hidden && line.textContent; }));
      assert.equal(said, 'The world “Lantern pond” belongs to the project shop, so this project opens as the plain page.');
      assert.deepEqual(await see(around), { ...beside, kept: 'pond' }, 'the choice stays for the project that has the world');
    }, { motion: 'no-preference' });
  });

  test('DH-2947: a world that cannot open leaves the person on Live with the menu and the reason, and is not tried again', async (t) => {
    const { page } = await busy(t, 'cannot', { breaks: { js: 'export default { legend: [], create() { throw new Error("broke"); } };', json: { name: 'Broken', about: 'It breaks.' } } });
    await remember(page, 'breaks');
    const said = await open(`${page.url}p/shop/live`, async (see) => { const { said } = await see(left); assert.deepEqual(await see(around), beside); return said; }, { motion: 'no-preference' });
    assert.equal(said, 'The world “Broken” has a mistake and was closed. This page shows the same facts without it.');
    await open(`${page.url}p/shop/live`, async (see) => { await see(settled); assert.deepEqual({ ...await see(around), said: await see(() => [document.getElementById('fun-world-said').textContent]) }, { ...beside, said: [''] }); }, { motion: 'no-preference' });
  });

  test('DH-3004: with less motion asked for, the world of an earlier visit does not open by itself, and choosing one opens it', async (t) => {
    const { page } = await busy(t, 'still');
    await remember(page, '_template');
    await open(`${page.url}p/shop/live`, async (see) => {
      await see(settled);
      // The page has chosen once a mark stands there, and a world would then load these two files and name itself.
      await see(() => document.querySelector('#fun-choice [aria-current]') && Promise.all(['door', 'finished'].map((name) => import(`/hb-ui/fun/stage/${name}.js`))).then(() => new Promise((ok) => { setTimeout(ok, 0, true); })));
      assert.equal(await see(() => [document.getElementById('fun-shown').textContent].join() || 'none'), 'none', 'no world is chosen');
      assert.deepEqual(await see(around), { ...beside, kept: '_template' }, 'the plain page with its menu, and the choice stays kept');
      const moves = await see(() => [document.getAnimations().filter((a) => a.playState === 'running' && a.effect.getComputedTiming().endTime === Infinity).map((a) => a.animationName ?? 'a move')]);
      assert.deepEqual(moves, [[]], 'nothing goes on moving');
      await leave(see, () => { document.querySelector('#fun-choice [data-world="_template"]').click(); return true; });
      const chosen = await across(see, at('/p/shop/live?world=_template', () => document.querySelector('html.over-world') && document.querySelector('.fun-signs-of') && { frames: document.querySelectorAll('iframe').length }));
      assert.deepEqual(chosen, { frames: 1 }, 'the world chosen now opens');
    });
  });
});
