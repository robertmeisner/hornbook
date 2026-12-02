// DH-1336: the sidebar's Backlog board link opens /p/<key>/open/board. Its first GET copies the pinned ledger's tasks and
// config.yml into a scratch folder and starts the pinned Backlog.md board there; once it answers the route redirects to
// it, and the page ends it and removes the copy when it stops. Spawn and probe are fakes: no network and no real npx.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import test from 'node:test';
import { refine, setup, snapshot } from './backlog-helpers.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { EventEmitter, box, fakeConsole, install, optionsFor, output, pageUrl } from './ui-workflow-helpers.mjs';
import { openUi } from '../src/ui.mjs';

process.env.HB_HOME = path.join(TEST_TMP, 'home');
const shop = () => snapshot('ui-open-board-shop', () => { const p = setup(1); refine(p.project, 'DH-1', 'claude:coord', { description: 'Shop-Description-Marker' }); return p; });

// A page over one project whose board children are fakes. `up()` is the probe's answer; `tmp` is where scratch folders go.
async function start(t, { up = () => false, extra = {} } = {}) {
  const b = box('board');
  const dir = install(shop());
  const tmp = fs.mkdtempSync(path.join(TEST_TMP, 'board-tmp-'));
  const out = output();
  const signals = new EventEmitter();
  const board = fakeConsole();
  const ended = [];
  const endImpl = async (child) => { ended.push(child); child.emit('exit', null, 'SIGTERM'); child.emit('close', 0); };
  const options = optionsFor(b, out, { signals, port: 6660, extra: { endImpl, boardSpawn: board.spawn, boardProbe: async () => up(), boardTmp: tmp, ...extra } });
  const promise = openUi([dir], options);
  promise.catch(() => {});
  t.after(() => signals.emit('SIGTERM'));
  const url = await pageUrl(out);
  const stop = async () => { signals.emit('SIGINT'); assert.equal(await promise, 0); };
  return { dir, tmp, url, board, ended, stop };
}

function get(url) {
  return new Promise((resolve, reject) => {
    http.get(url, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => { body += chunk; });
      res.on('end', () => resolve({ status: res.statusCode, location: res.headers.location, body }));
    }).on('error', reject);
  });
}

const route = (url) => new URL('/p/shop/open/board', url).toString();
const scratches = (tmp) => fs.readdirSync(tmp).filter((n) => n.startsWith('hb-backlog-board-'));
const files = (dir) => fs.readdirSync(dir, { recursive: true }).map((p) => p.split(path.sep).join('/')).sort();

test('the first GET copies the ledger into a scratch folder and starts the pinned board there; once it answers the route redirects without a second start', async (t) => {
  let up = false;
  const s = await start(t, { up: () => up });
  assert.equal(s.board.calls.length, 0, 'the page starts no board by itself');
  const first = await get(route(s.url));
  assert.equal(first.status, 200);
  assert.match(first.body, /Starting the Backlog board/);
  assert.equal(s.board.calls.length, 1, 'the first GET starts one board');
  const { args, opts } = s.board.calls[0];
  for (const word of ['backlog.md@1.55.3', 'browser', '--no-open']) assert.ok(args.includes(word), `${word} in ${args.join(' ')}`);
  const port = Number(args[args.indexOf('--port') + 1]);
  assert.ok(Number.isInteger(port) && port > 0, args.join(' '));
  assert.ok(path.basename(opts.cwd).startsWith('hb-backlog-board-'), opts.cwd);
  assert.ok(path.relative(s.dir, opts.cwd).startsWith('..') && path.dirname(opts.cwd) === s.tmp, `the scratch folder is outside the project: ${opts.cwd}`);
  assert.deepEqual(fs.readdirSync(opts.cwd), ['backlog']);
  assert.deepEqual(fs.readdirSync(path.join(opts.cwd, 'backlog')).sort(), ['config.yml', 'tasks']);
  assert.ok(files(path.join(opts.cwd, 'backlog', 'tasks')).some((n) => n.startsWith('dh-1 ')), 'the pinned task files are copied');
  assert.equal((await get(route(s.url))).status, 200, 'a board that does not answer yet keeps the starting page');
  up = true;
  const ready = await get(route(s.url));
  assert.equal(ready.status, 302);
  assert.equal(ready.location, `http://127.0.0.1:${port}/`);
  assert.equal((await get(route(s.url))).location, `http://127.0.0.1:${port}/`);
  assert.equal(s.board.calls.length, 1, 'no second board is started');
  await s.stop();
});

test('Ctrl+C ends the board child once and removes the scratch folder, and the backlog checkout is unchanged', async (t) => {
  const s = await start(t, { up: () => true });
  await get(route(s.url));
  assert.equal((await get(route(s.url))).status, 302);
  assert.equal(scratches(s.tmp).length, 1);
  await s.stop();
  assert.deepEqual(s.ended, [s.board.calls[0].child], 'the board is passed to endImpl once');
  assert.deepEqual(scratches(s.tmp), [], 'the scratch folder is removed');
  assert.equal(execFileSync('git', ['status', '--porcelain', '--', 'backlog'], { cwd: s.dir, encoding: 'utf8', windowsHide: true }), '');
});

test('a failed copy and a board that exits before answering each answer a page naming the reason and leave no scratch folder', async (t) => {
  const broken = await start(t, { extra: { boardArchive: async () => { throw new Error('git archive failed: Archive-Failure-Marker'); } } });
  const failed = await get(route(broken.url));
  assert.ok(failed.status >= 500, `a failed start is no success: ${failed.status}`);
  assert.match(failed.body, /The Backlog board cannot start: git archive failed: Archive-Failure-Marker/);
  assert.equal(broken.board.calls.length, 0, 'no board starts without its copy');
  assert.deepEqual(scratches(broken.tmp), []);
  await broken.stop();

  const s = await start(t);
  await get(route(s.url));
  assert.equal(scratches(s.tmp).length, 1);
  s.board.calls[0].child.emit('exit', 1, null);
  const exited = await get(route(s.url));
  assert.ok(exited.status >= 500, `${exited.status}`);
  assert.match(exited.body, /The Backlog board cannot start: it exited \(code 1\)/);
  assert.deepEqual(scratches(s.tmp), []);
  await s.stop();
});

test('a board that never answers within the wait is ended, its scratch folder removed and its page names the reason', async (t) => {
  const s = await start(t, { extra: { boardWaitMs: 0 } });
  await get(route(s.url));
  const late = await get(route(s.url));
  assert.ok(late.status >= 500, `${late.status}`);
  assert.match(late.body, /The Backlog board cannot start: it did not answer within 0 s/);
  assert.deepEqual(s.ended, [s.board.calls[0].child], 'the silent board is ended');
  assert.deepEqual(scratches(s.tmp), []);
  await s.stop();
});
