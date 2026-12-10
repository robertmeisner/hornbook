// DH-1696: the Archon console link follows the project in view. A page over two fixture projects, `shop` on the shared
// Archon home and `diary`, whose run journal records an Archon home of its own (DH-1693): diary's link opens a console
// on diary's home, one already running there (its server.json) is reused and never ended, and shop's link works as
// before. Spawn and health are fakes; no network and no real Archon.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { refine, setup, snapshot } from './backlog-helpers.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { EventEmitter, box, fakeConsole, install, optionsFor, output, pageUrl, writeJournal } from './ui-workflow-helpers.mjs';
import { openUi } from '../src/ui.mjs';
import { writeJson } from '../src/util.mjs';

process.env.HB_HOME = path.join(TEST_TMP, 'home');
const template = () => snapshot('ui-console-home', () => { const p = setup(1); refine(p.project, 'DH-1', 'claude:coord'); return p; });
const PIN = '0.17.1';

// `live`: the ports /api/health answers on; `ports`: the ports the page is given for consoles it starts, in order.
async function start(t, { live, ports, before } = {}) {
  const b = box('console-home');
  const shop = install(template(), { name: 'shop', pin: PIN });
  const diary = install(template(), { name: 'diary', pin: PIN });
  const diaryHome = path.join(b.root, 'diary-base', 'hornbook-engines', PIN);
  fs.mkdirSync(diaryHome, { recursive: true });
  writeJournal(diary, b, [{ run: 'run-0001-diary', task: 'DH-1', archonHome: diaryHome }]);
  before?.({ diaryHome });
  const out = output();
  const signals = new EventEmitter();
  const cons = fakeConsole();
  const ended = [];
  const endImpl = async (child) => { ended.push(child); child.emit('exit', 0, null); child.emit('close', 0); };
  const free = [...ports];
  const options = optionsFor(b, out, { signals, extra: { consoleSpawn: cons.spawn, endImpl, consolePort: async () => free.shift(), health: async (p) => (live.has(p) ? { version: PIN } : null) } });
  const promise = openUi([shop, diary], options);
  promise.catch(() => {});
  t.after(() => signals.emit('SIGTERM'));
  const url = await pageUrl(out);
  const stop = async () => { signals.emit('SIGINT'); assert.equal(await promise, 0); };
  return { b, shop, diary, diaryHome, url, cons, ended, stop };
}

// Follows the project's console link as a browser does: the first GET starts the console, a later one redirects to it.
async function open(url, key, then = () => {}) {
  for (let n = 0; n < 5; n++) {
    const res = await fetch(new URL(`/p/${key}/open/console`, url), { redirect: 'manual' });
    await res.text();
    if (res.status === 302) return res.headers.get('location');
    assert.equal(res.status, 200, `the ${key} console route answers`);
    then();
  }
  throw new Error(`the ${key} console route never redirected`);
}

test("each project's console link opens a console on its own Archon home; the first project's works as before", async (t) => {
  const live = new Set();
  const s = await start(t, { live, ports: [6680, 6681] });
  assert.equal(await open(s.url, 'shop', () => live.add(6680)), 'http://127.0.0.1:6680/', "shop's link opens the console it started");
  assert.equal(s.cons.calls.length, 1);
  assert.equal(s.cons.calls[0].opts.env.ARCHON_HOME, path.join(s.b.root, 'archon-home', 'hornbook-engines', PIN), "shop's console reads the shared home, as before");
  assert.equal(s.cons.calls[0].opts.cwd, s.shop);
  assert.deepEqual(s.cons.calls[0].args, ['serve', '--port', '6680']);
  assert.equal(await open(s.url, 'diary', () => live.add(6681)), 'http://127.0.0.1:6681/', "diary's link opens a console of its own, not shop's");
  assert.equal(s.cons.calls.length, 2, 'a second console is started for diary');
  assert.equal(s.cons.calls[1].opts.env.ARCHON_HOME, s.diaryHome, "diary's console runs with diary's home in ARCHON_HOME");
  assert.equal(s.cons.calls[1].opts.cwd, s.diary);
  assert.equal(await open(s.url, 'shop'), 'http://127.0.0.1:6680/', "shop's link still opens shop's console");
  assert.equal(s.cons.calls.length, 2, 'no console is started again');
  await s.stop();
  assert.deepEqual(s.ended, s.cons.calls.map((c) => c.child), 'both consoles the page started stop with it');
});

test("a console already running on the project's home, named by its server.json, is reused and never started or stopped", async (t) => {
  const live = new Set([6690]);
  const s = await start(t, { live, ports: [6691], before: ({ diaryHome }) => writeJson(path.join(diaryHome, 'server.json'), { pid: process.pid, port: 6690 }) });
  assert.equal(await open(s.url, 'diary'), 'http://127.0.0.1:6690/', "diary's link opens the console already running on its home");
  assert.equal(s.cons.calls.length, 0, 'no console is started for diary');
  await s.stop();
  assert.deepEqual(s.ended, [], 'the running console is not stopped');
});
