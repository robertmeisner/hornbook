// DH-1336: the sidebar's Backlog board link opens /p/<key>/open/board. Its first GET copies the pinned ledger's tasks and
// config.yml into a scratch folder and starts the pinned Backlog.md board there; once it answers the route redirects to
// it, and the page ends it and removes the copy when it stops. While the pinned version is being downloaded the starting page
// says so and hb sets no limit (DH-3109). Spawn, probe and the look for the version are fakes: no network and no real npx.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import test from 'node:test';
import { parseTask } from '../components/backlog/lib/format.mjs';
import * as boards from '../src/ui-open-board.mjs';
import { answerOpen } from '../src/ui-open.mjs';
import { writeFile } from '../src/util.mjs';
import { git, refine, setup, snapshot, taskPath } from './backlog-helpers.mjs';
import { strictHead } from './strict-head.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { startUi, until } from './ui-page-helpers.mjs';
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

// A page over one project whose board children are fakes. `up()` is the probe's answer; `tmp` is where scratch folders go. `there()` says
// whether the pinned version is on the computer (true, false, or null when hb cannot tell), so no test reads a person's npm cache.
async function start(t, { up = () => false, there = () => true, extra = {}, from = shop } = {}) {
  const b = box('board');
  const dir = install(from());
  const tmp = fs.mkdtempSync(path.join(TEST_TMP, 'board-tmp-'));
  const out = output();
  const signals = new EventEmitter();
  const board = fakeConsole();
  const ended = [];
  const endImpl = async (child) => { ended.push(child); child.emit('exit', null, 'SIGTERM'); child.emit('close', 0); };
  const options = optionsFor(b, out, { signals, port: 6660, extra: { endImpl, boardSpawn: board.spawn, boardProbe: async () => up(), boardVersion: async () => there, boardTmp: tmp, ...extra } });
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
  let up = false, there = false;
  const s = await start(t, { up: () => up, there: () => there });
  assert.equal(s.board.calls.length, 0, 'the page starts no board by itself');
  const first = await get(route(s.url));
  assert.equal(first.status, 200);
  assert.match(first.body, /Starting the Backlog board/);
  assert.match(first.body, /being downloaded now, once for this version: about 50 MB\. This can take several minutes/, 'a version that is not there is named as a download');
  assert.equal(s.board.calls.length, 1, 'the first GET starts one board');
  const { args, opts } = s.board.calls[0];
  for (const word of ['backlog.md@2.1.1', 'browser', '--no-open']) assert.ok(args.includes(word), `${word} in ${args.join(' ')}`);
  const port = Number(args[args.indexOf('--port') + 1]);
  assert.ok(Number.isInteger(port) && port > 0, args.join(' '));
  assert.ok(path.basename(opts.cwd).startsWith('hb-backlog-board-'), opts.cwd);
  assert.ok(path.relative(s.dir, opts.cwd).startsWith('..') && path.dirname(opts.cwd) === s.tmp, `the scratch folder is outside the project: ${opts.cwd}`);
  assert.deepEqual(fs.readdirSync(opts.cwd), ['backlog']);
  assert.deepEqual(fs.readdirSync(path.join(opts.cwd, 'backlog')).sort(), ['config.yml', 'tasks']);
  assert.ok(files(path.join(opts.cwd, 'backlog', 'tasks')).some((n) => n.startsWith('dh-1 ')), 'the pinned task files are copied');
  there = true;
  const waiting = await get(route(s.url));
  assert.equal(waiting.status, 200, 'a board that does not answer yet keeps the starting page');
  assert.match(waiting.body, /Starting the Backlog board/);
  assert.doesNotMatch(waiting.body, /download/i, 'a version that is there is only started');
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

test('Ctrl+C ends the board child once and removes the scratch folder, also during a download, and the backlog checkout is unchanged', async (t) => {
  for (const [there, status] of [[true, 302], [false, 200]]) {
    const s = await start(t, { up: () => there, there: () => there });
    await get(route(s.url));
    assert.equal((await get(route(s.url))).status, status);
    assert.equal(scratches(s.tmp).length, 1);
    await s.stop();
    assert.deepEqual(s.ended, [s.board.calls[0].child], 'the board is passed to endImpl once');
    assert.deepEqual(scratches(s.tmp), [], 'the scratch folder is removed');
    assert.equal(execFileSync('git', ['status', '--porcelain', '--', 'backlog'], { cwd: s.dir, encoding: 'utf8', windowsHide: true }), '');
  }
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

// One board on an injected clock, with no page around it. `at` is the time in seconds, and `open()` is one load of its page.
// `platform` is the system hb takes itself to run on, and `end` stands in for the ending of a board.
function clocked({ there = () => true, version = async () => there, platform = 'linux', end = async (child) => { child.emit('exit', null, 'SIGTERM'); } } = {}) {
  const c = { at: 0, up: false, ended: [], tmp: fs.mkdtempSync(path.join(TEST_TMP, 'board-clock-')), board: fakeConsole() };
  const target = boards.boardTarget({
    byKey: new Map([['shop', {}]]), started: [], note: () => {}, archive: async () => {}, tmp: c.tmp, version, platform,
    spawnImpl: c.board.spawn, probe: async () => c.up, now: () => c.at * 1000,
    endImpl: (child) => { c.ended.push(child); return end(child); },
  });
  c.open = () => answerOpen({ board: target }, { parts: ['p', 'shop', 'open', 'board'], method: 'GET', headers: {} });
  c.starts = async (at, words) => {
    c.at = at;
    const { status, body } = await c.open();
    assert.equal(status, 200, `at ${at} s: ${body}`);
    assert.match(body, words, `at ${at} s`);
  };
  c.fails = async (at, words) => {
    c.at = at;
    const { status, body } = await c.open();
    assert.equal(status, 500, `at ${at} s: ${body}`);
    assert.match(body, words);
    assert.deepEqual(c.ended, [c.board.calls[0].child], 'the silent board is ended once');
    assert.deepEqual(scratches(c.tmp), [], 'its copy is removed');
  };
  return c;
}

test('a download has no limit of hb, a silent board has two minutes from the moment its version is there, and five from its start where hb cannot tell', async () => {
  const DOWNLOAD = /being downloaded now/, MAYBE = /first start may be downloading it, once for this version: about 50 MB/, STARTING = /until it answers\.<\/p><\/body>/;
  for (const ends of ['in the board', 'silent']) {
    let there = false;
    const c = clocked({ there: () => there });
    await c.starts(0, /Starting the Backlog board/);
    await c.starts(1200, DOWNLOAD);
    there = true;
    await c.starts(1200, STARTING);
    await c.starts(1319, STARTING);
    c.up = ends === 'in the board';
    if (c.up) {
      c.at = 1321;
      assert.match((await c.open()).location, /^http:\/\/127\.0\.0\.1:\d+\/$/);
    } else await c.fails(1321, /it did not answer within 120 s/);
    assert.equal(c.board.calls.length, 1, 'one start in all');
  }
  for (const version of [async () => { throw new Error('npm is broken'); }, async () => () => null]) {
    const c = clocked({ version });
    await c.starts(0, MAYBE);
    await c.starts(299, MAYBE);
    await c.fails(301, /it did not answer within 300 s/);
  }
});

test('a board opened in a second tab keeps its copy and its address, however late the silent one before it ends', async () => {
  // The first ending is held; the second one returns at once, before the end of the process is told.
  let release;
  const endings = [new Promise((resolve) => { release = resolve; })];
  const c = clocked({ end: () => endings.shift() });
  await c.starts(0, /Starting the Backlog board/);
  c.at = 121;
  const held = c.open();
  await until(() => c.ended.length === 1, 'the ending of the first board');
  assert.equal((await c.open()).status, 500, 'the second tab reports the silent board too');
  await c.starts(122, /Starting the Backlog board/);
  const [first, second] = c.board.calls;
  release();
  assert.equal((await held).status, 500);
  assert.deepEqual(scratches(c.tmp), [path.basename(second.opts.cwd)], 'the copy of the second board is the only one left');
  c.up = true;
  const { location } = await c.open();
  assert.equal(location, `http://127.0.0.1:${second.args[second.args.indexOf('--port') + 1]}/`);
  first.child.emit('exit', null, 'SIGTERM');
  assert.equal((await c.open()).location, location, 'the late end of the first board leaves the address of the second');
  assert.deepEqual(scratches(c.tmp), [path.basename(second.opts.cwd)]);
  assert.equal(c.board.calls.length, 2, 'two starts in all');
});

// The folder npx gives the pinned version: the first 16 hex digits of the SHA-512 of its name with the version.
function npxHash() {
  const pin = fs.readFileSync(path.join(import.meta.dirname, '../src/ui-open-board.mjs'), 'utf8').match(/'(backlog\.md@[\d.]+)'/)[1];
  return createHash('sha512').update(pin).digest('hex').slice(0, 16);
}

test('an npx that ends or cannot start while hb still looks for the version is reported at once', async () => {
  for (const [event, args, words] of [['exit', [1, null], /it exited \(code 1\)/], ['error', [new Error('spawn npx ENOENT')], /spawn npx ENOENT/]]) {
    const c = clocked({ version: () => new Promise(() => {}) });
    const page = c.open();
    await until(() => c.board.calls.length, 'the start of npx');
    setImmediate(() => c.board.calls[0].child.emit(event, ...args));
    const { status, body } = await page;
    assert.equal(status, 500);
    assert.match(body, words);
    assert.deepEqual(scratches(c.tmp), []);
  }
});

test('an npx that ends because its folder in npm\'s cache is half filled says to wait and try again, and only then to delete that folder; another end keeps its words', async () => {
  const cache = fs.mkdtempSync(path.join(TEST_TMP, 'board-half-'));
  const folder = path.join(cache, '_npx', npxHash());
  const own = path.join(folder, 'package.json');
  writeFile(path.join(folder, 'node_modules', 'backlog.md', 'package.json'), '{}');
  // npx ends before npm has named its cache folder.
  const ends = async (code, { named = cache, platform } = {}) => {
    let answer;
    const cacheOf = new Promise((resolve) => { answer = resolve; });
    const c = clocked({ platform, version: (where) => boards.boardVersion({ ...where, cacheOf: () => cacheOf }) });
    const page = c.open();
    await until(() => c.board.calls.length, 'the start of npx');
    c.board.calls[0].child.emit('exit', code, null);
    answer(named);
    const { status, body } = await page;
    assert.equal(status, 500);
    return body;
  };
  // Windows gives code 1 for a program it cannot find; elsewhere 1 is an end like any other.
  for (const [code, platform] of [[254, 'linux'], [1, 'win32']]) {
    const half = await ends(code, { platform });
    assert.ok(half.includes(`The Backlog board cannot start: it exited (code ${code}). `), half);
    const wait = half.indexOf('may be downloading it now: wait a few minutes and try again'), remove = half.indexOf(`delete the whole folder ${folder} and try again`);
    assert.ok(wait > 0 && remove > wait, half);
  }
  assert.match(await ends(1, { platform: 'linux' }), /cannot start: it exited \(code 1\)<\/p>/);
  const PLAIN = /cannot start: it exited \(code 254\)<\/p>/;
  assert.match(await ends(254, { named: null }), PLAIN, 'npm names no cache folder');
  writeFile(own, '{}');
  assert.match(await ends(254), PLAIN, 'the folder is complete');
  fs.rmSync(own);
  fs.rmSync(path.join(folder, 'node_modules', 'backlog.md', 'package.json'));
  assert.match(await ends(254), PLAIN, 'npx fetches a package without its package.json again by itself');
});

test('the look for the version finds it in a cache folder that only .npmrc names, and never calls it missing there', async () => {
  assert.equal(typeof boards.boardVersion, 'function', 'hb looks whether the version is there');
  const home = fs.mkdtempSync(path.join(TEST_TMP, 'board-npm-'));
  const cache = path.join(home, 'other-cache');
  const modules = path.join(cache, '_npx', npxHash(), 'node_modules');
  fs.mkdirSync(modules, { recursive: true });
  const lock = path.join(modules, '.package-lock.json');
  fs.writeFileSync(lock, '{}');
  fs.writeFileSync(path.join(home, '.npmrc'), `cache=${cache.replaceAll('\\', '/')}\n`);
  // `npm test` passes the person's npm settings on, and each of them wins over the .npmrc.
  const env = { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^npm_config_/i.test(k))), HOME: home, USERPROFILE: home };
  const started = [];
  const looking = boards.boardVersion({ cwd: home, env, started, endImpl: async () => {} });
  assert.equal(started.length, 1, 'the page can end the look while it runs');
  const there = await looking;
  assert.deepEqual(started, [], 'a look that is done is no longer ended');
  // npm hides a cache path that holds a UUID, as a run's folder may: then hb cannot tell.
  assert.ok([true, null].includes(there()), `the version is there: ${there()}`);
  fs.rmSync(lock);
  assert.notEqual(there(), true, 'packages without the lock npm writes last are not complete');
});
