// DH-1336: the sidebar's Backlog board link opens /p/<key>/open/board. Its first GET copies the pinned ledger's tasks and
// config.yml into a scratch folder and starts the pinned Backlog.md board there; once it answers the route redirects to
// it, and the page ends it and removes the copy when it stops. Spawn and probe are fakes: no network and no real npx.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import test from 'node:test';
import { parseTask } from '../components/backlog/lib/format.mjs';
import { git, refine, setup, snapshot, taskPath } from './backlog-helpers.mjs';
import { strictHead } from './strict-head.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { startUi } from './ui-page-helpers.mjs';
import { EventEmitter, box, fakeConsole, install, optionsFor, output, pageUrl } from './ui-workflow-helpers.mjs';

process.env.HB_HOME = path.join(TEST_TMP, 'home');
const shop = () => snapshot('ui-open-board-shop', () => { const p = setup(1); refine(p.project, 'DH-1', 'claude:coord', { description: 'Shop-Description-Marker' }); return p; });

// The same project with two old cards whose heads only hb's own reader accepts, one of them with a field written twice.
const TITLES = { 'DH-2': '"Fast" lane for small work', 'DH-3': `Old text: Pat's board` };
const oldShop = () => snapshot('ui-open-board-old-shop', () => {
  const p = setup(3);
  for (const [id, title] of Object.entries(TITLES)) {
    const file = taskPath(p.project, id);
    fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(/^title: .*$/m, `title: ${title}`).replace(/^permissions: .*$/m, 'permissions: none\npermissions: @sara may look'));
  }
  const backlog = path.join(p.project, 'backlog');
  git(backlog, 'commit', '-qam', 'Old cards');
  git(backlog, 'push', '-q', 'origin', 'HEAD:hb/backlog');
  return p;
});

// A page over one project whose board children are fakes. `up()` is the probe's answer; `tmp` is where scratch folders go.
async function start(t, { up = () => false, extra = {}, from = shop } = {}) {
  const b = box('board');
  const dir = install(from());
  const tmp = fs.mkdtempSync(path.join(TEST_TMP, 'board-tmp-'));
  const out = output();
  const signals = new EventEmitter();
  const board = fakeConsole();
  const ended = [];
  const endImpl = async (child) => { ended.push(child); child.emit('exit', null, 'SIGTERM'); child.emit('close', 0); };
  const options = optionsFor(b, out, { signals, port: 6660, extra: { endImpl, boardSpawn: board.spawn, boardProbe: async () => up(), boardTmp: tmp, ...extra } });
  const promise = startUi(t, [dir], options);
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
  for (const word of ['backlog.md@2.0.6', 'browser', '--no-open']) assert.ok(args.includes(word), `${word} in ${args.join(' ')}`);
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

test('the copy handed to the board has only valid heads with the same values, and the ledger stays as it is', async (t) => {
  const s = await start(t, { from: oldShop });
  const backlog = path.join(s.dir, 'backlog');
  const before = git(backlog, 'rev-parse', 'HEAD', 'origin/hb/backlog');
  await get(route(s.url));
  const copy = path.join(s.board.calls[0].opts.cwd, 'backlog', 'tasks');
  const cards = fs.readdirSync(copy).filter((n) => n.endsWith('.md'));
  assert.equal(cards.length, 3);
  for (const name of cards) {
    const text = fs.readFileSync(path.join(copy, name), 'utf8');
    const own = fs.readFileSync(path.join(backlog, 'tasks', name), 'utf8');
    const head = strictHead(text);
    assert.deepEqual(parseTask(text), parseTask(own), `${name} says the same`);
    if (TITLES[head.id]) {
      assert.throws(() => strictHead(own), /strict reader refuses/);
      assert.deepEqual([head.title, head.permissions], [TITLES[head.id], '@sara may look']);
    }
  }
  assert.equal(git(backlog, 'rev-parse', 'HEAD', 'origin/hb/backlog'), before);
  assert.equal(git(backlog, 'status', '--porcelain'), '');
  await s.stop();
});

test('the skills and the guide name the version of Backlog.md that hb starts, and no other one', () => {
  const root = path.join(import.meta.dirname, '..');
  const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');
  const version = read('src/ui-open-board.mjs').match(/'backlog\.md@([\d.]+)'/)[1];
  const pages = ['components', 'docs/guide'].flatMap((dir) => files(path.join(root, dir)).filter((n) => n.endsWith('.md') && (dir !== 'components' || n.includes('/skills/'))).map((n) => `${dir}/${n}`));
  const named = new Map([...pages, 'docs/guide.md', 'docs/readme-reference.md']
    .map((file) => [file, [...read(file).matchAll(/backlog\.md[@ ]v?(\d+(?:\.\d+)+)/gi)].map((m) => m[1])]).filter(([, found]) => found.length));
  for (const [file, found] of named) assert.deepEqual([...new Set(found)], [version], file);
  for (const file of ['components/delivery/skills/hb-delivery/board.md', 'docs/guide/tasks.md', 'docs/guide/runs.md']) assert.ok(named.has(file), `${file} names the version`);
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
