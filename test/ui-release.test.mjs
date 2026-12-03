// DH-1430: a running hb ui notices that the first named project's active release changed since it started. Every page
// then shows the newer-release banner with both releases and the restart command, `/hb-ui/release` answers the page's
// boot id and the active release, and the shell's reload script reloads an open page once the boot id changes. Fixtures
// are real harness projects with an injected clock; the reload script runs in node:vm with a stub fetch and timer.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import { setup, snapshot } from './backlog-helpers.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { EventEmitter, box, get, install, optionsFor, output, pageUrl } from './ui-workflow-helpers.mjs';
import { statePath } from '../src/names.mjs';
import { openUi } from '../src/ui.mjs';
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
  const promise = openUi([dir], optionsFor(box('release'), out, { signals, port: 6670, extra: { now: () => new Date(clock.at), views } }));
  promise.catch(() => {});
  t.after(() => { signals.emit('SIGTERM'); return promise.catch(() => {}); });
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
  const dir = install(shop(), { release: 'rel-1' });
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
    const banner = /<[^>]*id="release-banner"[^>]*>([\s\S]*?)<\/p>/.exec(page.body)?.[1];
    assert.ok(banner, `${rel} shows the newer-release banner`);
    assert.match(banner, /rel-1/, 'it names the running release');
    assert.match(banner, /rel-2/, 'it names the active release');
    assert.ok(banner.includes(`hb ui --project ${dir}`), 'it names the restart command with the project it was given');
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
  assert.doesNotMatch(plain, /release-reload|release-banner/, 'without notice and boot the shell renders neither');
  const served = uiShell.shell([project], project, 'backlog', '<p>body</p>', { views, pagePort: 4000, running: 0, boot: 'boot-1' });
  assert.ok(served.includes(uiShell.reloadScript('boot-1')), 'with a boot id the shell embeds the reload script');
});
