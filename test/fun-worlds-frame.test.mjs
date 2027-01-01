// The closed frame in a real browser that draws 3D on the processor: a world from a stranger can draw and do nothing else, and one that fails does not stop
// the page around it. The page is that of `node test/fun-stage-page.mjs`. What the hostile world could read it tells as its legend; what it sent is judged
// where it would arrive, at a second server and a packet socket of this test, because a browser may say "sent" and send nothing. Without a browser the
// file is skipped with the reason.
import assert from 'node:assert/strict';
import dgram from 'node:dgram';
import http from 'node:http';
import test, { after, afterEach, before, beforeEach, describe } from 'node:test';
import { servePage } from './fun-stage-page.mjs';
import { findBrowser, findFullBrowser, inPage, openBrowser } from './ui-drawn-browser.mjs';

// A headless shell does not open pages and connections ahead as the browser of people does, so a full one is taken where there is one.
let lookup, full = false;
try { lookup = findFullBrowser(); full = !!lookup.binary; if (!full) lookup = findBrowser(); } catch (e) { lookup = { error: e }; }
const skip = lookup.reason ?? false;
let browser = null, page = null, outside = null;

/** A server and a packet socket that note whatever reaches them, a connection without a word too. */
async function listen() {
  const heard = [], packets = [], socket = dgram.createSocket('udp4'), server = http.createServer((request, response) => {
    heard.push(request.url); response.writeHead(200, { 'access-control-allow-origin': '*' }).end(); });
  server.on('connection', () => heard.push('a connection'));
  server.on('upgrade', (request, line) => { heard.push(request.url); line.destroy(); });
  socket.on('message', () => packets.push('a packet'));
  await new Promise((ok) => { server.listen(0, '127.0.0.1', ok); }); await new Promise((ok) => { socket.bind(0, '127.0.0.1', ok); });
  const close = async () => {
    server.closeAllConnections(); await new Promise((ok) => { server.close(ok); }); await new Promise((ok) => { socket.close(ok); });
  };
  return { heard, packets, ports: `${server.address().port},${socket.address().port}`, close };
}
/** Opens the page and runs `fn(arg, tools)` in it, which waits with until(). The page has much patience: a busy computer is no hanging world. */
const inFrame = (address, fn, { arg = null, at = browser, host = page } = {}) => inPage(at,
  `${host.url}?${new URLSearchParams({ calm: 1, still: 1, size: '320x200', look: 'dark', patience: 90000, ...address })}`, { width: 1440, scheme: 'dark' },
  `async (arg) => {
  const until = async (what) => { while (!await what()) await new Promise((r) => setTimeout(r, 20)); };
  await until(() => window.fun.ready || window.fun.failed.length || window.fun.errors.length); return (${fn})(arg, { until });
}`, arg);

describe('the frame of the 3D worlds, drawn', { skip }, () => {
  before(async () => {
    if (lookup.error) throw lookup.error;
    page = await servePage(); browser = await openBrowser(lookup.binary, { software3d: true, commandMs: 120000 });
  });
  after(async () => { await browser?.close(); await page?.close(); });
  beforeEach(async () => { outside = await listen(); }); afterEach(async () => { await outside?.close(); });

  test('the example world draws in the frame, and the page hears of its things and asks where they are', async () => {
    const seen = await inFrame({ world: '_template', moment: 'busy', size: '900x560' }, async (arg, { until }) => {
      const { stage } = fun, { state } = fun.moments.busy; await until(() => stage.info().drawn > 3 && stage.info().labels.length);
      const none = await stage.where('task:none'), places = await Promise.all(state.agents.map((a) => stage.where(a.id)));
      const { id, legend } = stage.current, { things } = stage.info(), worlds = [...fun.worlds]; await stage.world('bars'); await until(() => stage.current?.id === 'bars' && stage.current.legend.length || fun.failed.length);
      return { bars: stage.current.legend, world: id, legend: legend.length, places: places.filter((p) => p?.seen).length, agents: state.agents.length,
        things, none, worlds, errors: fun.errors, failed: fun.failed,
        inside: document.querySelector('iframe').contentDocument };
    });
    assert.ok(seen.legend >= 3 && seen.things > 20, JSON.stringify(seen)); assert.equal(seen.places, seen.agents);
    const [landing, station] = seen.bars.map((l) => l.means); assert.match(landing, /^Landing \d+ %: 3$/, 'the landing has its bar of progress'); assert.equal(station, 'Building: 0', 'a label without a share has none');
    assert.deepEqual([seen.world, seen.none, seen.worlds, seen.errors, seen.failed, seen.inside], ['_template', null, ['_template'], [], [], null]);
  });

  const shellOnly = 'Only a headless shell was found. It opens nothing ahead of time for a link, as a full Chrome does, so that part was not tried.';
  /** Runs a hostile world to its end and answers with what it told as its legend. */
  const toItsEnd = (what, host) => inFrame({ world: `hostile-${what}`, to: outside.ports }, async (arg, { until }) => {
    const { stage } = fun; await until(() => fun.failed.length || stage.current?.legend.some((l) => l.sign === 'end'));
    return { legend: stage.current?.legend, failed: fun.failed };
  }, { host });

  test('a hostile world reads nothing of the page and reaches nobody, not even from a frame within the frame', async (t) => {
    if (!full) t.diagnostic(shellOnly);
    const { legend, failed } = await toItsEnd('tries');
    const tries = legend.flatMap((l) => l.means.split('; ')).filter(Boolean); assert.ok(tries.length > 30, `${tries.length} tries`);
    assert.deepEqual(tries.filter((line) => !/^[^:]+: no: /.test(line)), []); assert.deepEqual(failed, [], 'it goes on drawing');
    assert.deepEqual([outside.heard, outside.packets], [[], []], 'nothing arrived');
  });

  test('a link that opens something early reaches nobody in a browser either that does not know the list of connections', async (t) => {
    if (!full) t.diagnostic(shellOnly);
    const host = await servePage({ lacking: ['connection-allowlist'] });
    try { assert.deepEqual((await toItsEnd('links', host)).failed, []); assert.deepEqual(outside.heard, []); } finally { await host.close(); }
  });

  for (const [what, words] of [['goes', 'by its address'], ['refreshes', 'by a refresh in its head'], ['sends', 'with a form'], ['clicks', 'with a link']]) {
    test(`a world that leads its frame away ${words} gets nowhere, and the frame is taken away`, async () => {
      const seen = await inFrame({ world: `hostile-${what}`, to: outside.ports }, async (arg, { until }) => {
        await until(() => fun.failed.length); return { failed: fun.failed, frames: document.querySelectorAll('iframe').length };
      });
      assert.deepEqual(seen, { failed: [{ id: `hostile-${what}`, name: `Test: a hostile world that ${what}`, reason: 'left' }], frames: 0 });
      assert.deepEqual([outside.heard, outside.packets], [[], []]); assert.deepEqual(page.asked.filter((address) => address.startsWith('/open/')), []);
    });
  }

  test('what a page outside the frame sends does reach the server and the packet socket of this test', async () => {
    await inFrame({ world: 'second' }, async ([server, socket]) => {
      const { calls } = await import('/worlds/hostile-calls.js');
      await fetch(`http://127.0.0.1:${server}/control`, { mode: 'no-cors' }); await calls(window, socket);
    }, { arg: outside.ports.split(',') });
    assert.ok(outside.heard.includes('/control')); assert.ok(outside.packets.length > 0);
  });

  test('a world that throws is told once, and the world before is shown again', async () => {
    const seen = await inFrame({ world: '_template', moment: 'usual' }, async (arg, { until }) => {
      const out = {}; for (const when of ['made', 'drawn', 'told']) {
        fun.failed.length = fun.worlds.length = 0; await fun.stage.world(`breaks-${when}`);
        if (when === 'told') fun.show(fun.moments.usual, [fun.day[1].moments[0]]);
        await until(() => fun.failed.length && fun.worlds.at(-1) === '_template');
        const { drawn } = fun.stage.info(); await until(() => fun.stage.info().drawn > drawn);
        out[when] = { failed: [...fun.failed], world: fun.stage.current.id, frames: document.querySelectorAll('iframe').length };
      }
      return out;
    });
    for (const when of ['made', 'drawn', 'told']) {
      assert.deepEqual(seen[when], { failed: [{ id: `breaks-${when}`, name: `Test: breaks when ${when}`, reason: 'threw' }], world: '_template', frames: 1 });
    }
  });

  test('a world that hangs is taken away while the page goes on, where the browser gives the frame a process of its own', async () => {
    const apart = await openBrowser(lookup.binary, { software3d: true, isolateSites: true, commandMs: 120000 });
    try {
      const seen = await inFrame({ world: 'hangs', patience: 3000 }, async (arg, { until }) => {
        const pick = document.getElementById('world'), shown = () => fun.worlds.includes('hangs');
        const open = (id, patience) => { fun.failed.length = fun.worlds.length = 0; fun.patience = patience; pick.value = id; pick.onchange({ target: pick }); };
        // The patience counts from the making of the frame. One given up before its world was on show was slow, not hanging: it is opened again with more.
        await until(() => shown() || fun.failed.length);
        while (!shown() && fun.patience < 10000) { open('hangs', fun.patience * 3); await until(() => shown() || fun.failed.length); }
        let turns = 0; const count = setInterval(() => { turns++; }, 10); await until(() => fun.failed.length); clearInterval(count);
        const failed = [...fun.failed], worlds = [...fun.worlds], frames = document.querySelectorAll('iframe').length;
        open('second', 90000);
        await until(() => fun.stage.current?.id === 'second' || fun.failed.length); return { failed, worlds, frames, turns, again: fun.failed };
      }, { at: apart });
      assert.deepEqual(seen.worlds, ['hangs', null], 'the world was on show, and then it was gone');
      const [{ reason, ...gone }, ...more] = seen.failed;
      assert.deepEqual([gone, more, seen.frames], [{ id: 'hangs', name: 'Test: a world that hangs' }, [], 0], 'the world is taken away, once');
      // On a busy computer the last sign of life can come long after the last picture; watch.js then calls the same world 'empty'.
      assert.ok(['silent', 'empty'].includes(reason), reason);
      assert.ok(seen.turns > 5, `the page went on: ${seen.turns} turns`); assert.deepEqual(seen.again, [], 'and shows another world');
    } finally { await apart.close(); }
  });
});
