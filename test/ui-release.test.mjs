// DH-1430: a running hb ui notices that the first named project's active release changed since it started. Every page
// then shows the newer-release banner with both releases and the restart command, `/hb-ui/release` answers the page's
// boot id and the active release, and the shell's reload script reloads an open page once the boot id changes. Fixtures
// are real harness projects with an injected clock; the reload script runs in node:vm with a stub fetch and timer.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import vm from 'node:vm';
import { setup, snapshot } from './backlog-helpers.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { findBrowser, inPage, openBrowser } from './ui-drawn-browser.mjs';
import { startUi } from './ui-page-helpers.mjs';
import { EventEmitter, box, projectArg, spacedProject, get, install, optionsFor, output, pageUrl } from './ui-workflow-helpers.mjs';
import { statePath } from '../src/names.mjs';
import { escapeHtml } from '../src/ui-components.mjs';
import * as uiShell from '../src/ui-shell.mjs';
import { writeJson } from '../src/util.mjs';

process.env.HB_HOME = path.join(TEST_TMP, 'home');
const shop = () => snapshot('ui-release-shop', () => setup(1));
const T0 = Date.parse('2026-12-03T10:00:00.000Z');
const BANNER = /id="release-banner"/;

// A page over `dir` with the clock `clock.at`; `views` are extra view descriptors.
async function start(t, dir, clock, views = []) {
  const out = output();
  const signals = new EventEmitter();
  startUi(t, [dir], optionsFor(box('release'), out, { signals, port: 6670, extra: { now: () => new Date(clock.at), views } }));
  return pageUrl(out);
}

const at = async (url, rel) => get(new URL(rel, url));
const activate = (dir, release) => {
  writeJson(statePath(dir, 'releases', release, 'release.json'), { id: release, tools: {} });
  writeJson(statePath(dir, 'active.json'), { release, content: `${release}-content`, history: [] });
};

// Pages answer 200 and none shows the banner.
async function quiet(url, what) {
  for (const rel of ['/p/shop/backlog', '/p/shop/help']) {
    const page = await at(url, rel);
    assert.equal(page.status, 200, `${what}: ${rel} answers`);
    assert.doesNotMatch(page.body, BANNER, `${what}: ${rel} shows no banner`);
  }
}

test('banner: a newer active release shows on every page with both releases and the restart command', async (t) => {
  const dir = spacedProject(install(shop(), { release: 'rel-1' }));
  const clock = { at: T0 };
  const url = await start(t, dir, clock);
  const first = await at(url, '/p/shop/backlog');
  assert.equal(first.status, 200);
  assert.doesNotMatch(first.body, BANNER, 'the release the page started on shows no banner');
  activate(dir, 'rel-2');
  clock.at = T0 + 1000;
  await quiet(url, 'within 5 seconds of the last read');
  clock.at = T0 + 5000;
  for (const rel of ['/p/shop/backlog', '/p/shop/help']) {
    const page = await at(url, rel);
    assert.equal(page.status, 200);
    const banner = /<[^>]*id="release-banner"[^>]*>([\s\S]*?)<\/details><\/div>/.exec(page.body)?.[1];
    assert.ok(banner, `${rel} shows the newer-release banner`);
    assert.match(banner, /rel-1/, 'it names the running release');
    assert.match(banner, /rel-2/, 'it names the active release');
    assert.ok(banner.includes(`<code>${escapeHtml(`hb ui --project ${projectArg(dir)} --port ${new URL(url).port}`)}</code>`), 'it names the restart command with the project it was given');
  }
});

test('quiet: an unchanged, unknown at start, or unreadable active release shows no banner and fails no page', async (t) => {
  const clock = { at: T0 };
  const same = await start(t, install(shop(), { release: 'rel-1' }), clock);
  clock.at = T0 + 6000;
  await quiet(same, 'unchanged release');

  // The start release is unknown: active.json is gone when the page records it, and a later one changes nothing.
  const unknown = install(shop(), { release: 'rel-1' });
  const gone = { id: 'gone', label: 'Gone', icon: '-', help: 'Removes active.json while the page starts.', route: () => null, load: () => fs.rmSync(statePath(unknown, 'active.json'), { force: true }) };
  const late = await start(t, unknown, clock, [gone]);
  await quiet(late, 'no active.json at start');
  activate(unknown, 'rel-2');
  clock.at = T0 + 12000;
  await quiet(late, 'an active.json that appears later');

  const broken = install(shop(), { release: 'rel-1' });
  const url = await start(t, broken, clock);
  fs.writeFileSync(statePath(broken, 'active.json'), '{ not json');
  clock.at = T0 + 18000;
  await quiet(url, 'unreadable active.json');
});

test('route: /hb-ui/release answers the boot id and active release, and each start has its own boot id', async (t) => {
  const dir = install(shop(), { release: 'rel-1' });
  const clock = { at: T0 };
  const read = async (url) => {
    const res = await fetch(new URL('/hb-ui/release', url));
    assert.equal(res.status, 200, '/hb-ui/release answers');
    assert.match(res.headers.get('content-type'), /^application\/json/);
    return res.json();
  };
  const one = await read(await start(t, dir, clock));
  const two = await read(await start(t, dir, clock));
  for (const answer of [one, two]) {
    assert.equal(typeof answer.boot, 'string');
    assert.ok(answer.boot, 'a boot id');
    assert.equal(answer.release, 'rel-1');
  }
  assert.notEqual(one.boot, two.boot, 'two starts give two boot ids');
});

// Runs the exported reload script for the served boot id; `poll` answers each fetch.
function run(served, poll) {
  let tick = null, every = null, reloads = 0;
  const context = {
    fetch: (address) => { assert.equal(address, '/hb-ui/release'); return poll(); },
    location: { reload: () => { reloads += 1; } },
    setInterval: (fn, ms) => { tick = fn; every = ms; return 1; },
  };
  vm.runInNewContext(uiShell.reloadScript(served), context);
  return { every, reloads: () => reloads, tick: async () => { tick(); await new Promise((r) => setImmediate(r)); } };
}

test('reload: the page reloads once on a new boot id, never on the same one, and ignores a failed poll', async () => {
  assert.equal(typeof uiShell.reloadScript, 'function', 'the shell exports its reload script');
  const answer = (boot) => () => Promise.resolve({ ok: true, json: () => Promise.resolve({ boot, release: 'rel-2' }) });
  const moved = run('boot-1', answer('boot-2'));
  assert.equal(moved.every, 10000, 'it polls every 10 seconds');
  for (let i = 0; i < 3; i += 1) await moved.tick();
  assert.equal(moved.reloads(), 1, 'a new boot id reloads the page once');
  const same = run('boot-1', answer('boot-1'));
  for (let i = 0; i < 3; i += 1) await same.tick();
  assert.equal(same.reloads(), 0, 'the same boot id never reloads');
  const down = run('boot-1', () => Promise.reject(new Error('connection refused')));
  await assert.doesNotReject(down.tick(), 'a failed poll throws nothing');
  await down.tick();
  assert.equal(down.reloads(), 0, 'a failed poll does not reload');

  const project = { key: 'shop', name: 'Shop' };
  const views = [{ id: 'backlog', label: 'Backlog', icon: '' }];
  const plain = uiShell.shell([project], project, 'backlog', '<p>body</p>', { views, pagePort: 4000, running: 0 });
  assert.doesNotMatch(plain, /id="release-(reload|banner)"/, 'without notice and boot the shell renders neither');
  const served = uiShell.shell([project], project, 'backlog', '<p>body</p>', { views, pagePort: 4000, running: 0, boot: 'boot-1' });
  assert.ok(served.includes(uiShell.reloadScript('boot-1')), 'with a boot id the shell embeds the reload script');
});

// DH-1988: once a newer release is active, `/hb-ui/release` also answers the banner exactly as a fresh page renders it
// (no script inside); while the release is unchanged it answers none.
test('route banner: /hb-ui/release answers the fresh page banner once a newer release is active, and none before', async (t) => {
  const dir = install(shop(), { release: 'rel-1' });
  const clock = { at: T0 };
  const url = await start(t, dir, clock);
  const read = async () => (await fetch(new URL('/hb-ui/release', url))).json();
  assert.equal((await read()).banner, undefined, 'the release the page started on answers no banner');
  activate(dir, 'rel-2');
  clock.at = T0 + 5000;
  const answer = await read();
  assert.equal(answer.release, 'rel-2');
  const page = (await at(url, '/p/shop/help')).body;
  const fresh = /<div class="release-banner"[\s\S]*?<\/details><\/div>/.exec(page)?.[0];
  assert.ok(fresh, 'a fresh page shows the banner');
  assert.equal(answer.banner, fresh, 'the answer carries the same banner as a fresh page');
  assert.doesNotMatch(answer.banner, /<script/i, 'the answer carries no script');
});

// Runs the reload script for `served` over a stub page: `main` is the main part, `inserted` each insertAdjacentHTML call
// on it, and a banner element exists once one was inserted (or `fresh` says the page was served with one).
function openPage(served, poll, { fresh = false } = {}) {
  const inserted = [];
  let tick = null, reloads = 0;
  const main = { scrollTop: 420, open: ['details-1'], typed: 'half a sentence', insertAdjacentHTML: (where, html) => inserted.push({ where, html }) };
  const document = {
    getElementById: (id) => (id === 'release-banner' && (fresh || inserted.length) ? { id } : null),
    querySelector: (selector) => (selector === 'main.main' ? main : null),
  };
  const context = {
    document,
    fetch: (address) => { assert.equal(address, '/hb-ui/release'); return poll(); },
    location: { reload: () => { reloads += 1; } },
    setInterval: (fn) => { tick = fn; return 1; },
  };
  vm.runInNewContext(uiShell.reloadScript(served), context);
  return { main, inserted, reloads: () => reloads, tick: async () => { tick(); for (let i = 0; i < 3; i += 1) await new Promise((r) => setImmediate(r)); } };
}

const BANNER_HTML = '<div class="release-banner" id="release-banner" role="status"><span>Release <code>rel-2</code> is active</span></div>';
const answers = (...list) => { let n = 0; return () => { const next = list[Math.min(n++, list.length - 1)]; return next instanceof Error ? Promise.reject(next) : Promise.resolve({ ok: true, json: () => Promise.resolve(next) }); }; };

test('open page: the banner arrives once before the main part when a newer release is active, with no reload', async () => {
  const page = openPage('boot-1', answers({ boot: 'boot-1', release: 'rel-1' }, { boot: 'boot-1', release: 'rel-2', banner: BANNER_HTML }));
  await page.tick();
  assert.deepEqual(page.inserted, [], 'the same release adds no banner');
  for (let i = 0; i < 3; i += 1) await page.tick();
  assert.deepEqual(page.inserted, [{ where: 'beforebegin', html: BANNER_HTML }], 'exactly one banner, before the main part');
  assert.equal(page.reloads(), 0, 'the page is not reloaded');
  assert.deepEqual({ scrollTop: page.main.scrollTop, open: page.main.open, typed: page.main.typed }, { scrollTop: 420, open: ['details-1'], typed: 'half a sentence' }, 'scroll, open sections and typed text stay');

  const served = openPage('boot-1', answers({ boot: 'boot-1', release: 'rel-2', banner: BANNER_HTML }), { fresh: true });
  await served.tick();
  assert.deepEqual(served.inserted, [], 'a page served with the banner gets no second one');
});

test('open page quiet: the same release, a rejected question or an unreadable release adds no banner and throws nothing', async () => {
  for (const [what, poll] of [
    ['same release', answers({ boot: 'boot-1', release: 'rel-1' })],
    ['rejected question', answers(new Error('connection refused'))],
    ['unreadable release', answers({ boot: 'boot-1', release: null })],
    ['unreadable answer', () => Promise.resolve({ ok: true, json: () => Promise.reject(new SyntaxError('bad json')) })],
  ]) {
    const page = openPage('boot-1', poll);
    for (let i = 0; i < 2; i += 1) await assert.doesNotReject(page.tick(), `${what}: nothing is thrown`);
    assert.deepEqual(page.inserted, [], `${what}: no banner`);
    assert.equal(page.reloads(), 0, `${what}: no reload`);
  }
});

test('Setup distinguishes a second project activation from its snapshot until manual restart', async (t) => {
  const first = spacedProject(install(shop()));
  const second = install(shop(), { name: 'lab', release: 'lab-1' });
  writeJson(statePath(second, 'releases', 'lab-1', 'release.json'), { id: 'lab-1', builder: { version: '1.2.3' } });
  const home = box('multi-release');
  let now = T0;
  async function launch(port) {
    const signals = new EventEmitter();
    const out = output();
    const run = startUi(t, [first, second], optionsFor(home, out, { signals, port: 6670,
      extra: { port, legacyConsole: true, now: () => new Date(now) } }));
    const stop = () => { signals.emit('SIGTERM'); return run; };
    t.after(stop);
    const url = await pageUrl(out);
    return { url, stop };
  }
  const { url, stop } = await launch(0);
  const port = Number(new URL(url).port);
  const page = async (key = 'lab') => {
    const res = await at(url, '/p/' + key + '/setup');
    assert.equal(res.status, 200);
    return res.body;
  };
  const stale = /id="setup-release"/;
  assert.doesNotMatch(await page(), stale);
  activate(second, 'lab-2');
  now += 4999;
  assert.doesNotMatch(await page(), stale);
  now++;
  const changed = await page();
  const notice = changed.match(/<p[^>]*id="setup-release"[^>]*>.*?<\/p>/)?.[0];
  assert.ok(notice, 'second project shows its own release warning');
  assert.match(notice, /role="status".*lab-2/);
  assert.ok(notice.includes(`<code>${escapeHtml(`hb ui --project ${projectArg(first)} --project ${projectArg(second)} --port ${port} --legacy-console`)}</code>`));
  assert.match(changed, /Snapshot release<\/dt><dd>lab-1/);
  assert.match(changed, /Snapshot builder<\/dt><dd>1\.2\.3/);
  assert.doesNotMatch(changed, BANNER);
  assert.doesNotMatch(await page('shop'), /id="(?:setup-release|release-banner)"/);
  fs.writeFileSync(statePath(second, 'active.json'), '{');
  assert.match(await page(), stale);
  now += 5000;
  assert.doesNotMatch(await page(), stale);
  activate(second, 'lab-2');
  await stop();
  await launch(port);
  const fresh = await page();
  assert.match(fresh, /Active release<\/dt><dd>lab-2/);
  assert.doesNotMatch(fresh, stale);
  activate(first, 'rel-2');
  now += 5000;
  assert.match(await page(), BANNER);
  assert.match(await page('shop'), /Snapshot release<\/dt><dd>rel-1/);
});

let lookup;
try { lookup = findBrowser(); } catch (e) { lookup = { error: e }; }

// DH-2877: the notice took 159 px of a phone's 844 with two projects in its command.
test('on a phone the notice takes at most a tenth of the screen, and its command is one tap away with and without the button', { skip: lookup.reason ?? false }, async (t) => {
  if (lookup.error) throw lookup.error;
  const browser = await openBrowser(lookup.binary);
  t.after(() => browser.close());
  const project = { key: 'shop', name: 'Shop' };
  const command = 'hb ui --project /srv/work/projects/shop --project /srv/work/projects/spring-catalogue --port 3091';
  for (const owned of [true, false]) for (const width of [390, 1440]) for (const scheme of ['light', 'dark']) {
    const file = path.join(TEST_TMP, `notice-${owned}.html`);
    fs.writeFileSync(file, uiShell.shell([project], project, 'overview', '<h1>Overview</h1>', { views: [], pagePort: 3091, running: 2, boot: 'b', notice: { running: '0.12.757', active: '0.12.758', command, token: 'tok', owned } }));
    const seen = await inPage(browser, pathToFileURL(file).href, { width, scheme }, async () => {
      const banner = document.getElementById('release-banner'), code = [...banner.querySelectorAll('code')].at(-1);
      const out = { height: banner.getBoundingClientRect().height, folded: !code.checkVisibility(), button: Boolean(document.getElementById('restart-button')?.checkVisibility()) };
      const tap = banner.querySelector('summary');
      out.tap = tap?.getBoundingClientRect().height;
      tap?.click();
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      const box = code.getBoundingClientRect();
      return { ...out, command: code.checkVisibility() && box.left >= 0 && box.right <= innerWidth ? code.textContent : '', sideways: document.documentElement.scrollWidth > innerWidth };
    });
    const what = `${width} ${scheme} ${owned ? 'with' : 'without'} the button`;
    assert.ok(seen.height <= 84, `${what}: the notice is ${seen.height} px high`);
    assert.deepEqual({ folded: seen.folded, button: seen.button, command: seen.command, sideways: seen.sideways }, { folded: true, button: owned, command, sideways: false }, what);
    if (width === 390) assert.ok(seen.tap >= 32, `${what}: the word that opens the command is ${seen.tap} px high`);
  }
});
