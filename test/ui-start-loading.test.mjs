// DH-1641: with `startWaitMs` set, a view that waits for its projects' start reports answers at once with a loading page
// in the page frame naming the projects still being read, and the real view once they are read. The test holds each
// start report in an injected `reportRead` and sets `startWaitMs: 0`, so it checks order and content, never a time.
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';
import { setup, snapshot } from './backlog-helpers.mjs';
import { boxFor, install, optionsFor, output, pageUrl, readAt, startUi, until } from './ui-page-helpers.mjs';
import { spawnScript } from '../src/ui-reads.mjs';

const fixture = () => snapshot('ui-start-loading', () => setup(1));
const START_READS = /^hb: ui start reads done/;
const lines = (body) => [...body.matchAll(/<p class="muted start-loading">([^<]*)<\/p>/g)].map((m) => m[1]);
const framed = (body) => body.includes('<main class="main">') && body.includes('class="counters"');
const REFRESH = '<meta http-equiv="refresh" content="5">';
const heading = (body) => body.match(/<h1>([^<]*)<\/h1>/)?.[1];

// shop's report answers on its own; Workflows of shop is then the real view.
async function shopRead(p) {
  let tries = 0;
  while (lines(await p.get('/p/shop/workflows')).length) {
    assert.ok((tries += 1) < 3000, "shop's start report answers");
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

// A page on fresh fixture copies named `names`; the start report of each project named in `hold` waits for release().
async function page(t, label, names, hold) {
  const dirs = names.map((name) => install(fixture(), { name }));
  const held = [];
  const reportRead = (project, args, opts) => {
    if (!hold.includes(project.name)) return spawnScript(project, args, opts);
    return new Promise((resolve, reject) => { held.push(() => spawnScript(project, args, opts).then(resolve, reject)); });
  };
  const release = () => { hold = []; return Promise.allSettled(held.splice(0).map((go) => go())); };
  t.after(release);
  const out = output();
  const signals = new EventEmitter();
  const run = startUi(t, dirs, optionsFor(boxFor(label), out, { signals, extra: { reportRead, startWaitMs: 0 } }));
  const url = await pageUrl(out);
  return {
    out, held, release,
    get: (address) => readAt(new URL(address, url).toString()),
    started: () => until(() => out.said.some((l) => START_READS.test(l)), 'the start reads', 60000),
    stop: async () => { await release(); signals.emit('SIGINT'); assert.equal(await run, 0); },
  };
}

test('a project still being read answers a view at once with a loading page', async (t) => {
  const p = await page(t, 'held-one', ['shop'], ['shop']);
  await until(() => p.held.length === 1, 'the held start report');
  const body = await p.get('/p/shop/workflows');
  assert.equal(p.held.length, 1, 'the view answered while the start report was held');
  assert.ok(framed(body), 'the loading page is inside the page frame');
  const [line, ...more] = lines(body);
  assert.deepEqual(more, [], 'one loading line');
  assert.match(line, /\bshop\b/, 'the line names the project still being read');
  assert.ok(body.includes(REFRESH), 'the page reloads itself every 5 seconds');
  // DH-1889: one project still being read is spoken of in the singular.
  assert.equal(heading(body), 'Reading your project');
  assert.match(line, /shows the page once it is read\.$/);
  await p.stop();
});

// DH-2636: the projects already read are shown while another one is still being read.
test('Live of all projects shows a read project and names only the one still being read, until that is read too', async (t) => {
  const p = await page(t, 'held-beside', ['shop', 'cafe'], ['cafe']);
  await until(() => p.held.length === 1, 'the held start report');
  await shopRead(p);
  const seen = (body) => ({ reading: ['shop', 'cafe'].filter((name) => new RegExp(`${name}: [^<]*still being read`).test(body)), rows: [...new Set([...body.matchAll(/data-key="project:(\w+)"/g)].map((m) => m[1]))] });
  assert.deepEqual(seen(await p.get('/live')), { reading: ['cafe'], rows: ['shop', 'cafe'] });
  await p.release();
  await p.started();
  assert.deepEqual(seen(await p.get('/live')), { reading: [], rows: ['shop', 'cafe'] });
  await p.stop();
});

test('a view is the real one once the start report answers', async (t) => {
  const p = await page(t, 'held-after', ['shop'], ['shop']);
  await until(() => p.held.length === 1, 'the held start report');
  assert.equal(lines(await p.get('/p/shop/workflows')).length, 1, 'the loading page first');
  await p.release();
  await p.started();
  const body = await p.get('/p/shop/workflows');
  assert.ok(framed(body), 'the view answers in the page frame');
  assert.deepEqual(lines(body), [], 'no loading line');
  assert.doesNotMatch(body, /class="[^"]*\bstart-loading\b/, 'no start-loading class');
  await p.stop();
});

// DH-2885: Metrics reads its own reports, so it does not wait for the backlog.
test('Metrics answers while the start report is held', async (t) => {
  const p = await page(t, 'held-metrics', ['shop'], ['shop']);
  await until(() => p.held.length === 1, 'the held start report');
  const body = await p.get('/p/shop/metrics');
  assert.equal(p.held.length, 1, 'Metrics answered while the start report was held');
  assert.equal(heading(body), 'Metrics');
  assert.deepEqual(lines(body), [], 'no loading line');
  await p.stop();
});

// DH-3004: Live draws what it knows. It waits for the start reports and the first task lists together no longer than the
// one limit of the page; each wait it sets for a project is noted here.
test('Live waits for projects still being read no longer than the limit of the page, and names them', async (t) => {
  const p = await page(t, 'held-live', ['shop', 'cafe'], ['shop', 'cafe']);
  await until(() => p.held.length === 2, 'the held start reports');
  const later = globalThis.setTimeout, waits = [];
  globalThis.setTimeout = (fn, ms, ...more) => { if (/[\\/]src[\\/]ui-fun-/.test(new Error().stack)) waits.push(ms); return later(fn, ms, ...more); };
  t.after(() => { globalThis.setTimeout = later; });
  for (const address of ['/live', '/p/shop/live']) {
    waits.length = 0;
    const body = await p.get(address);
    assert.equal(p.held.length, 2, `${address} answered while the start reports were held`);
    assert.deepEqual(lines(body), [], `${address} is the page itself`);
    for (const name of address === '/live' ? ['shop', 'cafe'] : ['shop']) assert.match(body, new RegExp(`${name}: (?:its backlog|what waits for a person there) is still being read`), `${address} names what is still being read of ${name}`);
    assert.ok(waits.length > 0, `${address}: the waits are noted`);
    assert.deepEqual(waits.filter((ms) => ms > 0), [], `${address} sets no wait above the limit`);
  }
  globalThis.setTimeout = later;
  await p.stop();
});
