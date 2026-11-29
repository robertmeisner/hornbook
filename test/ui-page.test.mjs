// DH-1012: one read-only page with Archon's console first and one backlog board per named project. Fake child
// processes, injected health and readiness answers and local bare remotes: no network, no real Archon, no real board
// server and no npm registry.
import assert from 'node:assert/strict';
import cp, { execFileSync, spawnSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import { syncBuiltinESMExports } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { consoleChild } from '../src/archon.mjs';
import { openUi } from '../src/ui.mjs';
import { toolPath } from '../src/tools.mjs';
import { HARNESS_GITIGNORE, writeFile, writeJson } from '../src/util.mjs';
import { statePath } from '../src/names.mjs';

process.env.HB_HOME = path.join(TEST_TMP, 'home');
const PLATFORM = `${process.platform}-${process.arch}`;
const CLI = path.resolve(import.meta.dirname, '../bin/hb.mjs');
const archonTool = (version) => ({ version, bin: { [PLATFORM]: 'archon' } });
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: 'pipe', windowsHide: true }).trim();

// One ledger remote and one project template, built once and copied per test: each test gets its own project and its
// own copy of the remote, so a test that pushes a new ledger commit cannot change another test's answer.
function fixture() {
  const root = fs.mkdtempSync(path.join(TEST_TMP, 'ui-page-fixture-'));
  const seed = path.join(root, 'seed');
  fs.mkdirSync(seed);
  git(seed, 'init', '-q', '-b', 'hb/backlog');
  writeFile(path.join(seed, 'config.yml'), 'task_prefix: SHOP\nstatuses: [IDEA, DONE]\n');
  writeFile(path.join(seed, 'tasks/shop-1.md'), '---\nid: SHOP-1\ntitle: A task\nstatus: IDEA\n---\n\n# A task\n');
  writeFile(path.join(seed, 'unrelated.txt'), 'not part of the snapshot\n');
  git(seed, 'add', '-A');
  git(seed, 'commit', '-qm', 'ledger');
  const remote = path.join(root, 'ledger.git');
  git(root, 'clone', '-q', '--bare', seed, remote);
  const template = path.join(root, 'template');
  fs.mkdirSync(template);
  git(template, 'init', '-q', '-b', 'main');
  git(template, 'remote', 'add', 'origin', remote);
  git(template, 'fetch', '-q', 'origin', '+refs/heads/hb/backlog:refs/remotes/origin/hb/backlog');
  writeFile(path.join(template, '.gitignore'), '.hornbook/\n.harness/\n');
  git(template, 'add', '.gitignore');
  git(template, 'commit', '-qm', 'user');
  return { root, remote, template };
}
const FIX = fixture();

function sandbox(name) {
  const root = fs.mkdtempSync(path.join(TEST_TMP, `ui-page-${name}-`));
  const remote = path.join(root, 'ledger.git');
  fs.cpSync(FIX.remote, remote, { recursive: true });
  const snapshots = path.join(root, 'snapshots');
  fs.mkdirSync(snapshots);
  return { root, remote, snapshots };
}

// A project under this test's root: a copy of the template with this test's manifest name, active release, pinned
// Archon tool and optional ui section, so a console this command starts can resolve the release before its start is faked.
function project(root, name, { release = `${name}-1.0.0`, pin = '0.14.0', ui } = {}) {
  const dir = path.join(root, name.replace(/[^\w.-]+/g, '-'));
  fs.cpSync(FIX.template, dir, { recursive: true });
  writeJson(path.join(dir, 'harness.json'), { name, version: '1.0.0', ...(ui === undefined ? {} : { ui }) });
  writeJson(statePath(dir, 'active.json'), { release, content: `${release}-content`, history: [] });
  writeJson(statePath(dir, 'releases', release, 'release.json'), { id: release, tools: { archon: archonTool(pin) } });
  writeFile(toolPath('archon', archonTool(pin)), 'fake archon');
  return dir;
}

// The project for a test: a copy of the template whose origin is this test's copy of the ledger remote.
function projectOn(box, name, options = {}) {
  const dir = project(box.root, name, options);
  git(dir, 'remote', 'set-url', 'origin', box.remote);
  return dir;
}

function fakeBoards() {
  const calls = [];
  const spawn = (port, folder) => {
    const child = new EventEmitter();
    child.pid = 60000 + calls.length;
    calls.push({ port, folder, child });
    return child;
  };
  return { calls, spawn };
}

function fakeConsole() {
  const calls = [];
  const spawn = (cmd, args, opts) => {
    const child = new EventEmitter();
    child.pid = 70000 + calls.length;
    calls.push({ cmd, args, opts, child });
    setImmediate(() => child.emit('spawn'));
    return child;
  };
  return { calls, spawn };
}

function fakeEnd(ended) {
  return (child) => {
    ended.push(child);
    child.emit('exit', null);
    child.emit('close', 0);
    return Promise.resolve();
  };
}

const boardReady = () => async (url) => /^http:\/\/127\.0\.0\.1:6[4-9]\d\d\/$/.test(url);
const output = () => { const said = [], noted = []; return { said, noted, say: (l) => said.push(l), note: (l) => noted.push(l) }; };
const noConsole = () => fakeConsole();

// Starts the command for a test and keeps a failing test from leaving its page server behind.
function startUi(t, named, options) {
  const promise = openUi(named, options);
  promise.catch(() => {});
  t.after(() => options.signals.emit('SIGTERM'));
  return promise;
}

// A loopback port nothing listens on, for a test that needs a known page port.
async function freePort() {
  const server = http.createServer(() => {});
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  await new Promise((resolve) => server.close(resolve));
  return port;
}

async function until(condition, what, ms = 5000) {
  const end = Date.now() + ms;
  while (!condition()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 10));
  }
}

async function pageUrl(out) {
  await until(() => out.said.some((l) => l.startsWith('hb: ui: ')), 'the page URL');
  return out.said.find((l) => l.startsWith('hb: ui: ')).slice('hb: ui: '.length);
}

// The page is read over loopback from the server this command just started, the way a browser would.
async function readPage(url) {
  const res = await fetch(url);
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /^text\/html/);
  return res.text();
}

const urlsOn = (body) => [...body.matchAll(/https?:\/\/[^"'<>\s]+/g)].map((m) => m[0]);
// DH-1037: the page is two scripts, one clearing a frame's loading layer early in the head and one wiring the strip and
// the pane failure states at the end of the body; a check that looks for script text reads both.
const scripts = (body) => [...body.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]).join('\n');
const helpPaneOf = (body) => body.slice(body.indexOf('<div class="pane help"'), body.indexOf('</div></div>', body.indexOf('<div class="pane help"')));
const listing = (dir) => (fs.existsSync(dir) ? fs.readdirSync(dir, { recursive: true }).map((p) => String(p).split(path.sep).join('/')).sort() : []);

// One shared set of options for the fake runs: no real server, no real Archon home and no real npm start. A console
// this command starts answers /api/health on its chosen port; a test that reuses a console passes its own health.
const runOptions = (box, out, boards, cons, ended, signals, extra = {}) => {
  const consolePort = extra.consolePort ?? (async () => 6600);
  return {
    port: 0, cwd: box.root, health: async (port) => (port === (await consolePort()) ? { version: '0.14.0' } : null),
    ready: boardReady(), spawnImpl: boards.spawn, consoleSpawn: cons.spawn, endImpl: fakeEnd(ended), signals,
    consoleEnv: {}, archonHome: path.join(box.root, 'no-archon-home'), tempRoot: box.snapshots, say: out.say, note: out.note, ...extra,
  };
};

test('two named projects: one page URL on 127.0.0.1 with Archon first and the projects in command order', async (t) => {
  const box = sandbox('two');
  const first = projectOn(box, 'shop & <b>');
  const second = projectOn(box, 'lab');
  const out = output();
  const signals = new EventEmitter();
  const boards = fakeBoards();
  const cons = noConsole();
  const ended = [];
  const statusBefore = git(first, 'status', '--porcelain');
  const remoteBefore = git(box.remote, 'rev-parse', 'hb/backlog');
  const run = startUi(t, [first, second], runOptions(box, out, boards, cons, ended, signals, { consolePort: async () => 6600 }));
  const url = await pageUrl(out);
  assert.match(url, /^http:\/\/127\.0\.0\.1:\d+\/$/);
  // DH-1035: each named project holds the page start record the ui line reads, with the bound port (--port 0 here).
  const pagePort = Number(new URL(url).port);
  for (const dir of [first, second]) {
    const record = JSON.parse(fs.readFileSync(statePath(dir, 'ui-page.json'), 'utf8'));
    assert.equal(record.port, pagePort, `${dir}: the record names the bound page port`);
    assert.equal(record.pid, process.pid, `${dir}: the record names the command's pid`);
    assert.equal(record.project, dir, `${dir}: the record names the project path`);
    assert.equal(record.host, os.hostname(), `${dir}: the record names the host`);
    assert.match(record.startedAt, /^\d{4}-\d\d-\d\dT/, `${dir}: the record names the start time`);
  }
  assert.match(HARNESS_GITIGNORE, /^ui-page\.json$/m, 'a project state folder ignores the page start record');
  const body = await readPage(url);
  assert.equal(boards.calls.length, 2);
  const boardUrls = boards.calls.map((c) => `http://127.0.0.1:${c.port}/`);
  assert.ok(boards.calls[0].port >= 6420, 'the board ports start at 6420');
  assert.ok(boards.calls[1].port > boards.calls[0].port, 'each board gets its own free port');
  assert.ok(body.includes('src="http://127.0.0.1:6600/"'), 'the Archon tab embeds the console URL');
  for (const boardUrl of boardUrls) assert.ok(body.includes(`src="${boardUrl}"`), `the page embeds ${boardUrl}`);
  assert.ok(body.includes('shop &amp; &lt;b&gt; (shop &amp; &lt;b&gt;-1.0.0)'), 'the manifest name and release id are HTML-escaped');
  assert.ok(body.includes('lab (lab-1.0.0)'));
  assert.ok(!body.includes('<b>'), 'no label is served as markup');
  const order = ['Archon', 'shop &amp; &lt;b&gt; (', 'lab ('].map((text) => body.indexOf(text));
  assert.ok(order[0] >= 0 && order[0] < order[1] && order[1] < order[2], `tabs are Archon, then the projects in command order: ${order}`);
  for (const found of urlsOn(body)) assert.match(found, /^http:\/\/127\.0\.0\.1:\d+\/?$/, `every URL on the page is loopback: ${found}`);
  // A ledger without decisions or docs: the snapshot holds only backlog/config.yml and backlog/tasks, outside the
  // project, until the command stops.
  const folder = boards.calls[0].folder;
  assert.deepEqual(listing(folder), ['backlog', 'backlog/config.yml', 'backlog/tasks', 'backlog/tasks/shop-1.md']);
  assert.equal(path.dirname(folder), box.snapshots, 'the snapshot lives under the temp folder, outside the projects');
  assert.ok(path.basename(folder).startsWith('hb-ui-board-'));
  assert.equal(git(first, 'status', '--porcelain'), statusBefore, 'the page and its board do not change the worktree');
  assert.equal(git(box.remote, 'rev-parse', 'hb/backlog'), remoteBefore, 'the board does not move the remote hb/backlog');
  assert.ok(!fs.existsSync(path.join(first, 'backlog')), 'nothing is written in the project backlog/');
  signals.emit('SIGINT');
  assert.equal(await run, 0);
  assert.deepEqual(ended, [boards.calls[0].child, boards.calls[1].child, cons.calls[0].child], 'every server this command started was ended');
  for (const call of boards.calls) assert.equal(fs.existsSync(call.folder), false, 'each snapshot folder is removed');
  for (const dir of [first, second]) assert.equal(fs.existsSync(statePath(dir, 'ui-page.json')), false, 'the page start record goes when the command stops');
});

// DH-1013: a ledger that holds documents and decisions gets them in the same disposable snapshot, so the board lists
// them like a scratch board does; the ledger above without them still prepares tasks and config.yml alone.
test('the snapshot carries the ledger decisions and documents when the ledger holds them', async (t) => {
  const box = sandbox('ledger-content');
  const only = projectOn(box, 'ledger');
  const seed = path.join(box.root, 'push-seed');
  git(box.root, 'clone', '-q', box.remote, seed);
  writeFile(path.join(seed, 'decisions/decision-1.md'), '# A decision\n');
  writeFile(path.join(seed, 'docs/doc-1.md'), '# A document\n');
  git(seed, 'add', '-A');
  git(seed, 'commit', '-qm', 'documents and decisions');
  git(seed, 'push', '-q', 'origin', 'hb/backlog');
  const out = output();
  const signals = new EventEmitter();
  const boards = fakeBoards();
  const run = startUi(t, [only], runOptions(box, out, boards, noConsole(), [], signals, { consolePort: async () => 6613 }));
  await readPage(await pageUrl(out));
  assert.deepEqual(listing(boards.calls[0].folder), [
    'backlog', 'backlog/config.yml', 'backlog/decisions', 'backlog/decisions/decision-1.md',
    'backlog/docs', 'backlog/docs/doc-1.md', 'backlog/tasks', 'backlog/tasks/shop-1.md',
  ]);
  signals.emit('SIGINT');
  assert.equal(await run, 0);
});

// DH-1017 / DH-1037: the upper menu is branded and icon-led, and the strip is one accessible tab list: every tab is a
// native role="tab" button, exactly one carries aria-selected="true" and tabindex="0", the rest -1, and each names its
// role="tabpanel" pane with aria-controls while the strip itself is no Tab stop.
test('the menu carries the brand mark and one inline icon per tab in an accessible tab list', async (t) => {
  const box = sandbox('menu');
  const only = projectOn(box, 'shop');
  const out = output();
  const signals = new EventEmitter();
  const boards = fakeBoards();
  const run = startUi(t, [only], runOptions(box, out, boards, noConsole(), [], signals, { consolePort: async () => 6610 }));
  const body = await readPage(await pageUrl(out));
  const buttons = [...body.matchAll(/<button\b[^>]*>.*?<\/button>/gs)].map((match) => match[0]);
  assert.equal(buttons.length, 3, 'one button per tab, with Help last');
  assert.match(buttons[0], /^<button type="button" role="tab" id="tab-0" class="tab on" aria-selected="true" aria-controls="pane-0" tabindex="0"><svg class="icon console"/, 'the selected Archon tab keeps its class, carries the console glyph and is the focus stop');
  assert.match(buttons[1], /^<button type="button" role="tab" id="tab-1" class="tab" aria-selected="false" aria-controls="pane-1" tabindex="-1"><svg class="icon board"/, 'a project tab carries the board glyph and is no focus stop');
  assert.match(buttons[2], /^<button type="button" role="tab" id="tab-2" class="tab" aria-selected="false" aria-controls="pane-2" tabindex="-1"><svg class="icon help"/, 'the Help tab keeps the tab role and carries the question-mark glyph');
  assert.ok(buttons[0].endsWith('Archon</button>'), 'the Archon label text is unchanged');
  assert.ok(buttons[1].endsWith('shop (shop-1.0.0)</button>'), 'the project tab carries the manifest name and active release');
  assert.ok(buttons[2].endsWith('Help</button>'), 'the Help label is last');
  assert.equal((body.match(/aria-selected="true"/g) ?? []).length, 1, 'exactly one tab is selected');
  assert.equal((body.match(/aria-selected="false"/g) ?? []).length, 2, 'every other tab is unselected');
  assert.equal((body.match(/tabindex="0"/g) ?? []).length, 1, "the selected tab is the strip's only focus stop");
  assert.equal((body.match(/tabindex="-1"/g) ?? []).length, 2, 'every other tab is skipped by Tab');
  assert.match(body, /<nav><span class="brand"><svg class="brand-mark".*?<\/svg>hb ui<\/span><div class="tabs" role="tablist" aria-label="Views"><button/s, 'the brand mark leads the menu outside the tab strip, which is a tab list');
  assert.ok(!/<div class="tabs"[^>]*tabindex/.test(body), 'the strip itself is no Tab stop');
  assert.equal((body.match(/id="pane-\d+" role="tabpanel"/g) ?? []).length, 3, 'each tab names a tabpanel');
  for (let i = 0; i < 3; i++) assert.match(body, new RegExp(`id="pane-${i}" role="tabpanel" aria-labelledby="tab-${i}"`), `pane ${i} is a tabpanel labelled by its tab`);
  assert.ok(!/<img\b|<link\b|@import|url\(/.test(body), 'the page loads no external asset');
  const css = body.slice(body.indexOf('<style>'), body.indexOf('</style>'));
  assert.match(css, /\.tab\{[^}]*border-radius:999px/, 'the tabs are pills');
  assert.match(css, /\.tab:hover\{[^}]*color:/, 'the tabs have a hover state');
  assert.match(css, /\.tab\.on\{[^}]*background:var\(--tab-on\)[^}]*color:var\(--tab-on-text\)/, 'the active tab is visibly distinct');
  assert.match(css, /\.tab\.on::after\{[^}]*background:var\(--accent\)/, 'the active tab carries an accent indicator bar');
  for (const found of urlsOn(body)) assert.match(found, /^http:\/\/127\.0\.0\.1:\d+\/?$/, `every URL on the page is loopback: ${found}`);
  signals.emit('SIGINT');
  assert.equal(await run, 0);
});

// DH-1024: a manifest's ui.menu entries become link-icon tabs after that project's board tab and before Help, in the
// order the manifests declare them; each pane embeds its declared loopback view exactly like a board pane.
test('ui.menu entries render as link tabs after their project board and before Help, in manifest order', async (t) => {
  const box = sandbox('menu-entries');
  const first = projectOn(box, 'shop', { ui: { menu: [
    { title: 'Docs & <b>', url: 'http://127.0.0.1:6591/' },
    { title: 'Metrics', url: 'http://127.0.0.1:6592/' },
  ] } });
  const second = projectOn(box, 'lab', { ui: { menu: [{ title: 'Lab view', url: 'http://127.0.0.1:6593/' }] } });
  const out = output();
  const signals = new EventEmitter();
  const boards = fakeBoards();
  const run = startUi(t, [first, second], runOptions(box, out, boards, noConsole(), [], signals, { consolePort: async () => 6614 }));
  const body = await readPage(await pageUrl(out));
  const buttons = [...body.matchAll(/<button\b[^>]*>.*?<\/button>/gs)].map((match) => match[0]);
  assert.equal(buttons.length, 7, 'Archon, two project boards, three entries and Help');
  assert.ok(buttons[1].endsWith('shop (shop-1.0.0)</button>'), 'the first project board tab comes first');
  assert.match(buttons[2], /^<button type="button" role="tab" id="tab-2" class="tab" aria-selected="false" aria-controls="pane-2" tabindex="-1"><svg class="icon link"/, 'a declared entry carries the link glyph');
  assert.ok(buttons[2].endsWith('Docs &amp; &lt;b&gt;</button>'), 'the entry title is HTML-escaped');
  assert.ok(buttons[3].endsWith('Metrics</button>'), 'a project entries keep manifest order');
  assert.ok(buttons[4].endsWith('lab (lab-1.0.0)</button>'), 'the second project board follows the first project entries');
  assert.ok(buttons[5].endsWith('Lab view</button>'), 'entries of several projects render in command order');
  assert.ok(buttons[6].endsWith('Help</button>'), 'Help stays last');
  assert.ok(!body.includes('<b>'), 'no entry title is served as markup');
  assert.ok(body.includes('<div class="pane" id="pane-2" role="tabpanel" aria-labelledby="tab-2"><iframe title="Docs &amp; &lt;b&gt;" src="http://127.0.0.1:6591/"></iframe><div class="status" role="status">Loading Docs &amp; &lt;b&gt;…</div></div>'), 'an entry pane embeds its declared URL like a board pane, under a loading layer');
  for (const url of ['http://127.0.0.1:6592/', 'http://127.0.0.1:6593/']) assert.ok(body.includes(`src="${url}"`), `the page embeds ${url}`);
  for (const found of urlsOn(body)) assert.match(found, /^http:\/\/127\.0\.0\.1:\d+\/?$/, `every URL on the page is loopback: ${found}`);
  assert.equal((body.match(/<iframe /g) ?? []).length, 6, 'one frame for Archon, one per board and one per entry');
  signals.emit('SIGINT');
  assert.equal(await run, 0);
});

// DH-1024: an absent or empty ui.menu leaves the menu exactly as it was, with no extra tab.
test('an empty ui.menu adds no tab, and the page keeps its three-tab menu', async (t) => {
  const box = sandbox('menu-empty');
  const only = projectOn(box, 'shop', { ui: { menu: [] } });
  const out = output();
  const signals = new EventEmitter();
  const boards = fakeBoards();
  const run = startUi(t, [only], runOptions(box, out, boards, noConsole(), [], signals, { consolePort: async () => 6615 }));
  const body = await readPage(await pageUrl(out));
  assert.equal((body.match(/<button\b/g) ?? []).length, 3, 'no entry adds no button');
  assert.equal((body.match(/<iframe /g) ?? []).length, 2, 'one frame for Archon and one for the board');
  signals.emit('SIGINT');
  assert.equal(await run, 0);
});

// DH-1024: every invalid ui.menu entry or section refuses the command by project and entry before any server starts.
test('an invalid ui.menu entry or section is refused by name before any server starts', async () => {
  const box = sandbox('menu-refusals');
  const entry = (url, title = 'Bad') => ({ menu: [{ title, url }] });
  const cases = [
    ['no-title', entry('http://127.0.0.1:6590/', ''), /ui\.menu entry 1 needs a nonempty title/],
    ['https', entry('https://127.0.0.1:6590/'), /ui\.menu entry 1 url must be http:\/\/127\.0\.0\.1:<port>\/ \(the scheme is https\)/],
    ['localhost', entry('http://localhost:6590/'), /ui\.menu entry 1 url must be http:\/\/127\.0\.0\.1:<port>\/ \(the host is localhost\)/],
    ['ipv6', entry('http://[::1]:6590/'), /ui\.menu entry 1 url must be http:\/\/127\.0\.0\.1:<port>\/ \(the host is \[::1\]\)/],
    ['portless', entry('http://127.0.0.1/'), /ui\.menu entry 1 url must be http:\/\/127\.0\.0\.1:<port>\/ \(the port is missing\)/],
    ['path', entry('http://127.0.0.1:6590/board'), /ui\.menu entry 1 url must be http:\/\/127\.0\.0\.1:<port>\/ \(only the root path is allowed\)/],
    ['not-object', { menu: ['nope'] }, /ui\.menu entry 1 must be an object with title and url/],
    ['section', 'nope', /ui must be an object holding a menu array/],
    ['menu-type', { menu: 'nope' }, /ui must be an object holding a menu array/],
  ];
  for (const [name, ui, reason] of cases) {
    const dir = projectOn(box, `bad-${name}`, { ui });
    const out = output();
    const boards = fakeBoards();
    const before = listing(box.snapshots);
    await assert.rejects(openUi([dir], runOptions(box, out, boards, noConsole(), [], new EventEmitter(), { timeoutMs: 200, pollMs: 5, lineMs: 10 })), (e) => {
      assert.ok(e.message.startsWith(`${dir}: its harness.json `), `the refusal names the project: ${e.message}`);
      assert.match(e.message, reason);
      return true;
    });
    assert.equal(boards.calls.length, 0, `${name}: nothing starts after a refusal`);
    assert.deepEqual(listing(box.snapshots), before, `${name}: a refusal leaves no snapshot behind`);
    assert.deepEqual(out.said, []);
  }
});

// DH-1022 / DH-1037: many tabs scroll horizontally inside the same 46px bar instead of widening the page. The brand
// stays outside the tab list, the thin scrollbar keeps the bar's height, and Left and Right move the selection and scroll
// the chosen tab into view.
test('the tab row scrolls horizontally inside the 46px bar with the brand outside the strip', async (t) => {
  const box = sandbox('scroll');
  const projects = ['one', 'two', 'three', 'four', 'five'].map((name) => projectOn(box, name));
  const out = output();
  const signals = new EventEmitter();
  const boards = fakeBoards();
  const run = startUi(t, projects, runOptions(box, out, boards, noConsole(), [], signals, { consolePort: async () => 6612 }));
  const body = await readPage(await pageUrl(out));
  const nav = body.slice(body.indexOf('<nav>'), body.indexOf('</nav>'));
  assert.match(nav, /^<nav><span class="brand"><svg class="brand-mark".*?<\/svg>hb ui<\/span><div class="tabs" role="tablist"[^>]*>/, 'the brand stays outside the tab list');
  const strip = nav.slice(nav.indexOf('<div class="tabs"'), nav.indexOf('</div>'));
  assert.equal((strip.match(/<button\b/g) ?? []).length, projects.length + 2, 'every tab button, Archon and Help included, sits inside the strip');
  const css = body.slice(body.indexOf('<style>'), body.indexOf('</style>'));
  assert.match(css, /nav\{[^}]*height:46px/, 'the menu stays one 46px bar');
  assert.match(css, /\.tabs\{[^}]*overflow-x:auto/, 'the strip scrolls horizontally');
  assert.match(css, /\.tabs\{[^}]*overflow-y:hidden/, 'the strip never adds a nested vertical scrollbar');
  assert.match(css, /\.tabs\{[^}]*flex-wrap:nowrap/, 'the tab row never wraps');
  assert.match(css, /\.tab\{[^}]*flex:none/, 'a tab never shrinks below its label');
  assert.match(css, /\.tab\{[^}]*white-space:nowrap/, 'a tab label never wraps');
  assert.match(css, /\.tabs\{[^}]*scrollbar-width:thin/, 'Firefox gets a thin scrollbar');
  assert.match(css, /\.tabs::-webkit-scrollbar\{[^}]*height:6px/, 'Chromium and WebKit get a thin scrollbar');
  assert.match(css, /\.pane\{[^}]*height:calc\(100vh - 46px\)/, 'the panes still offset exactly the bar');
  const script = scripts(body);
  assert.match(script, /reveal=\(tab\)=>tab\.scrollIntoView\(\{block:'nearest',inline:'nearest'\}\)/, 'the chosen tab is scrolled into view');
  assert.match(script, /const select=\(i,focus\)=>\{[\s\S]*?reveal\(tabs\[i\]\)/, 'selecting a tab scrolls it into view');
  assert.match(script, /reveal\(tabs\[0\]\)/, 'the selected tab is scrolled into view when the page opens');
  assert.match(script, /keydown[\s\S]*ArrowRight[\s\S]*ArrowLeft/, 'Left and Right move the selection');
  assert.match(script, /select\(\(i\+step\+tabs\.length\)%tabs\.length,true\)/, 'the arrow keys select the neighbouring tab and move focus with it');
  for (const found of urlsOn(body)) assert.match(found, /^http:\/\/127\.0\.0\.1:\d+\/?$/, `every URL on the page is loopback: ${found}`);
  signals.emit('SIGINT');
  assert.equal(await run, 0);
});

// DH-1018 / DH-1037: the Help tab is a built-in pane, not a frame. It gives the essence in five short named sections, in
// under 450 words: what each tab shows, how to read a board and its stages, who decides what, what to do when something
// looks wrong or stale, and the commands a project checkout offers. It keeps the exact rerun command, because rerunning
// refreshes the boards, and no longer explains what the page is or which command opened it.
test('the Help tab renders the named essence sections with the rerun command and the human commands', async (t) => {
  const box = sandbox('help');
  const first = projectOn(box, 'shop');
  const second = projectOn(box, 'lab');
  const out = output();
  const signals = new EventEmitter();
  const boards = fakeBoards();
  const run = startUi(t, [first, second], runOptions(box, out, boards, noConsole(), [], signals, { consolePort: async () => 6611 }));
  const body = await readPage(await pageUrl(out));
  const pane = helpPaneOf(body);
  assert.ok(pane.length > 0, 'the Help pane is a div and not a frame');
  const headings = [...pane.matchAll(/<h2>(.*?)<\/h2>/g)].map((match) => match[1]);
  assert.deepEqual(headings, [
    'What each tab shows',
    'How to read a board',
    'Who decides what',
    'When something looks wrong or stale',
    'Commands for a project checkout',
  ], 'four or five short named sections answer what a person looking at the page needs');
  for (const stage of ['IDEA', 'REFINING', 'READY', 'IMPLEMENTING', 'REVIEW', 'VERIFY', 'ACCEPTANCE', 'DONE']) {
    assert.match(pane, new RegExp(`<strong>${stage}</strong>`), `the board section explains the ${stage} stage`);
  }
  for (const role of ['owner', 'product owner', 'coordinator', 'implementer', 'reviewer']) {
    assert.ok(pane.includes(`<strong>${role}</strong>`), `the decisions section names the ${role}`);
  }
  assert.match(pane, /read the terminal that started the page/, 'the stale section says to read the terminal that names a failed server');
  assert.ok(pane.includes(`<code>hb ui --project ${first} --project ${second}</code>`), 'the pane prints the exact rerun command, with the --project values, that refreshes the boards');
  for (const command of ['hb report', 'hb task list', 'hb task show', 'hb task decision list', 'hb task decision show', 'hb doctor']) {
    assert.ok(pane.includes(`<dt><code>${command}`), `the pane lists ${command} with its line`);
  }
  const words = pane.replace(/<[^>]+>/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').split(/\s+/).filter(Boolean).length;
  assert.ok(words < 450, `the Help pane stays under 450 words (${words})`);
  assert.ok(!/What this page is/.test(pane), 'no section explains what the page is');
  assert.ok(!/The command that opened this page/.test(pane), 'no separate section explains which command opened the page');
  assert.ok(!pane.includes('<iframe') && !pane.includes('class="status"'), 'the Help pane has neither a frame nor a loading layer');
  assert.match(body, /\.pane\.help\{[^}]*overflow:auto/, 'the help pane scrolls inside itself, so the page keeps no body scrollbar');
  assert.equal((body.match(/<iframe /g) ?? []).length, 3, 'one frame for Archon and one per project; the Help pane is no frame');
  signals.emit('SIGINT');
  assert.equal(await run, 0);
});

// DH-1037: one light palette plus a dark palette switched by the system setting, the help text in one column capped near
// 78 characters, fluid page padding and a narrower-window rule.
test('the page follows the system setting with a light and a dark palette and a fluid, capped help column', async (t) => {
  const box = sandbox('theme');
  const only = projectOn(box, 'theme');
  const out = output();
  const signals = new EventEmitter();
  const boards = fakeBoards();
  const run = startUi(t, [only], runOptions(box, out, boards, noConsole(), [], signals, { consolePort: async () => 6616 }));
  const body = await readPage(await pageUrl(out));
  const css = body.slice(body.indexOf('<style>'), body.indexOf('</style>'));
  assert.match(css, /:root\{color-scheme:light dark;/, 'the page follows the system light and dark setting');
  assert.match(css, /:root\{[^}]*--bg:#f4f6f9[^}]*--text:#171d27/, 'the base palette is the light one');
  assert.match(css, /@media \(prefers-color-scheme: dark\)\{:root\{[^}]*--bg:#14181e[^}]*--text:#f2f5f9/, 'a dark block overrides the same tokens when the system is dark');
  assert.match(css, /\.help-inner\{[^}]*max-width:78ch/, 'the help text is one column capped near 78 characters');
  assert.match(css, /\.help-inner\{[^}]*padding:clamp\(/, 'the page padding is fluid');
  assert.match(css, /\.help h1\{[^}]*font-size:clamp\(/, 'the type scale is readable and fluid');
  assert.match(css, /\.help h2\{[^}]*margin:32px/, 'the help sections have room between them');
  assert.match(css, /@media \(max-width:640px\)\{[\s\S]*\.help-inner\{padding:/, 'a narrow-window rule tightens the page');
  signals.emit('SIGINT');
  assert.equal(await run, 0);
});

// DH-1037: every embedded pane shows a visible loading state until its frame loads, cleared on the frame's load event,
// and a visible failed state naming that pane's address with a refresh hint on an error or after ten seconds. Help has
// no frame and so no such layer.
test('each frame pane loads under a visible status and fails with its address and a refresh hint', async (t) => {
  const box = sandbox('pane-states');
  const only = projectOn(box, 'shop', { ui: { menu: [{ title: 'Metrics', url: 'http://127.0.0.1:6594/' }] } });
  const out = output();
  const signals = new EventEmitter();
  const boards = fakeBoards();
  const run = startUi(t, [only], runOptions(box, out, boards, noConsole(), [], signals, { consolePort: async () => 6617 }));
  const body = await readPage(await pageUrl(out));
  const frames = (body.match(/<iframe /g) ?? []).length;
  assert.equal(frames, 3, 'Archon, the board and the declared entry each have a frame');
  assert.equal((body.match(/<div class="status" role="status">/g) ?? []).length, frames, 'one visible loading layer per frame');
  assert.equal((body.match(/<div class="pane(?: on)?"[^>]*><iframe [^>]*><\/iframe><div class="status" role="status">/g) ?? []).length, frames, 'each frame sits under its loading layer');
  assert.ok(body.includes('<iframe title="Archon" src="http://127.0.0.1:6617/"></iframe><div class="status" role="status">Loading Archon…</div>'), 'the Archon pane reads as loading until its frame loads');
  const script = scripts(body);
  assert.match(script, /document\.addEventListener\('load',e=>\{const f=e\.target;if\(f\.tagName==='IFRAME'\)f\.parentElement\.querySelector\('\.status'\)\?\.remove\(\)\},true\)/, 'the load event clears the loading state, attached before a frame can finish');
  assert.match(script, /frame\.addEventListener\('error',fail\)/, 'a frame error turns the layer into the failed state');
  assert.match(script, /setTimeout\(fail,10000\)/, 'a frame that has not loaded after ten seconds fails');
  assert.match(script, /at\.textContent=frame\.getAttribute\('src'\)/, 'the failed state names that pane address');
  assert.match(script, /hint\.textContent='Refresh the page to try again, or rerun the hb ui command\.'/, 'the failed state carries a refresh hint');
  assert.match(script, /status\.className='status failed'/, 'the failed state replaces the loading text');
  const help = helpPaneOf(body);
  assert.ok(!help.includes('<iframe') && !help.includes('class="status"'), 'the Help pane has neither a frame nor a status layer');
  assert.equal((body.match(/id="pane-\d+" role="tabpanel"/g) ?? []).length, 4, 'Archon, the board, the entry and Help are tabpanels');
  signals.emit('SIGINT');
  assert.equal(await run, 0);
});

test('Ctrl+C closes the page, ends every started server and removes the snapshots', async (t) => {
  const box = sandbox('stop');
  const only = projectOn(box, 'solo');
  const out = output();
  const signals = new EventEmitter();
  const boards = fakeBoards();
  const cons = noConsole();
  const ended = [];
  const run = startUi(t, [only], runOptions(box, out, boards, cons, ended, signals, { consolePort: async () => 6600 }));
  const url = await pageUrl(out);
  await readPage(url);
  signals.emit('SIGINT');
  assert.equal(await run, 0);
  await assert.rejects(fetch(url));
  assert.deepEqual(ended, [boards.calls[0].child, cons.calls[0].child]);
  assert.equal(fs.existsSync(boards.calls[0].folder), false);
});

test('SIGTERM stops the same way, and a live recorded console is embedded, left running and reported stale', async (t) => {
  const box = sandbox('reuse-record');
  const first = projectOn(box, 'shop', { release: 'shop-1.0.0', pin: '0.14.0' });
  writeJson(statePath(first, 'ui.json'), { pid: process.pid, port: 6601, project: fs.realpathSync(first), host: os.hostname(), release: 'shop-1.0.0', pin: '0.14.0', startedAt: '2026-11-19T00:00:00.000Z' });
  const out = output();
  const signals = new EventEmitter();
  const boards = fakeBoards();
  const cons = noConsole();
  const ended = [];
  const run = startUi(t, [first], runOptions(box, out, boards, cons, ended, signals, {
    health: async (port) => (port === 6601 ? { version: '0.13.2' } : null),
  }));
  const url = await pageUrl(out);
  const body = await readPage(url);
  assert.ok(body.includes('src="http://127.0.0.1:6601/"'), 'the recorded live console is embedded');
  assert.equal(cons.calls.length, 0, 'a live recorded console is not started again');
  assert.ok(out.noted.some((l) => /ui: restart-required .*running Archon 0\.13\.2, pinned 0\.14\.0; restart required/.test(l)), out.noted.join('\n'));
  assert.equal(fs.existsSync(statePath(first, 'ui-page.json')), true, 'the page start record is there while the page serves');
  signals.emit('SIGTERM');
  assert.equal(await run, 0);
  assert.deepEqual(ended, [boards.calls[0].child], 'only the board this command started is ended');
  assert.equal(fs.existsSync(statePath(first, 'ui-page.json')), false, 'SIGTERM removes the page start record too');
});

test("Archon's own server.json names a live console when the project records none", async (t) => {
  const box = sandbox('reuse-server');
  const only = projectOn(box, 'server');
  const archonHome = path.join(box.root, 'archon-home');
  writeJson(path.join(archonHome, 'server.json'), { pid: process.pid, port: 6602, host: '0.0.0.0', version: '0.14.0' });
  const out = output();
  const signals = new EventEmitter();
  const boards = fakeBoards();
  const cons = noConsole();
  const ended = [];
  const run = startUi(t, [only], runOptions(box, out, boards, cons, ended, signals, {
    health: async (port) => (port === 6602 ? { version: '0.14.0' } : null), archonHome,
  }));
  const url = await pageUrl(out);
  const body = await readPage(url);
  assert.ok(body.includes('src="http://127.0.0.1:6602/"'), 'the server.json console is embedded');
  assert.equal(cons.calls.length, 0, 'a live server.json console is not started again');
  assert.ok(!out.noted.some((l) => /restart required/.test(l)), 'a current console prints no restart advice');
  signals.emit('SIGINT');
  assert.equal(await run, 0);
  assert.deepEqual(ended, [boards.calls[0].child], 'the reused console is left running');
});

// DH-1152: a project on the new engine gets its own console and home; a live legacy console is neither reused nor
// stopped. The legacy console stays reachable through the explicit --legacy-console flag.
test('the console follows the selected engine home and leaves a live legacy console alone', async (t) => {
  const box = sandbox('engine-home');
  const only = projectOn(box, 'candidate', { pin: '0.17.1' });
  const base = path.join(box.root, 'archon-home');
  const candidateHome = path.join(base, 'hornbook-engines', '0.17.1');
  writeJson(path.join(base, 'server.json'), { pid: process.pid, port: 6602, host: '0.0.0.0', version: '0.17.1' });
  const out = output();
  const signals = new EventEmitter();
  const boards = fakeBoards();
  const cons = fakeConsole();
  const ended = [];
  const run = startUi(t, [only], runOptions(box, out, boards, cons, ended, signals, {
    health: async (port) => (port === 6602 || port === 6604 ? { version: '0.17.1' } : null),
    consolePort: async () => 6604, archonHome: base,
  }));
  const body = await readPage(await pageUrl(out));
  assert.ok(!body.includes('src="http://127.0.0.1:6602/"'), 'the live legacy console is not the selected one');
  assert.equal(cons.calls.length, 1, 'a console is started for the selected engine');
  assert.equal(cons.calls[0].opts.env.ARCHON_HOME, candidateHome, 'the new console points at the candidate engine and home');
  assert.ok(out.noted.some((l) => /hb ui --legacy-console/.test(l)), 'operators are told how to open the legacy console');
  signals.emit('SIGINT');
  assert.equal(await run, 0);
  assert.ok(ended.includes(cons.calls[0].child), 'the console this command started is stopped');
  assert.equal(ended.length, 2, 'only the board and the selected console this command started are ended; the legacy console is left running');
  // The explicit legacy route reuses the console in the base home and starts nothing.
  const legacyOut = output();
  const legacySignals = new EventEmitter();
  const legacyCons = fakeConsole();
  const legacyRun = startUi(t, [only], runOptions(box, legacyOut, fakeBoards(), legacyCons, [], legacySignals, {
    health: async (port) => (port === 6602 ? { version: '0.17.1' } : null), archonHome: base, legacyConsole: true,
  }));
  const legacyBody = await readPage(await pageUrl(legacyOut));
  assert.ok(legacyBody.includes('src="http://127.0.0.1:6602/"'), 'the legacy console is embedded');
  assert.equal(legacyCons.calls.length, 0, 'the legacy console is reused, not started');
  legacySignals.emit('SIGINT');
  assert.equal(await legacyRun, 0);
});

// DH-1152 recheck B2: opening the legacy console must start the legacy engine against the base home, not the selected
// 0.17.1 engine over the 0.14.0 providers and runs.
test('the legacy console starts the legacy engine against the base home', async (t) => {
  const box = sandbox('legacy-start');
  const only = projectOn(box, 'switched-start', { pin: '0.17.1' });
  const base = path.join(box.root, 'archon-home');
  writeFile(toolPath('archon', archonTool('0.14.0')), 'fake archon 0.14.0');
  const out = output();
  const signals = new EventEmitter();
  const cons = fakeConsole();
  const ended = [];
  const run = startUi(t, [only], runOptions(box, out, fakeBoards(), cons, ended, signals, {
    health: async (port) => (port === 6608 ? { version: '0.14.0' } : null), consolePort: async () => 6608, archonHome: base, legacyConsole: true,
  }));
  await readPage(await pageUrl(out));
  assert.equal(cons.calls.length, 1);
  assert.equal(cons.calls[0].cmd, toolPath('archon', archonTool('0.14.0')), 'the legacy engine starts, not the selected one');
  assert.deepEqual(cons.calls[0].args, ['serve', '--port', '6608']);
  assert.equal(cons.calls[0].opts.env.ARCHON_HOME, base, 'the legacy console points at the base home');
  const record = JSON.parse(fs.readFileSync(statePath(only, 'ui.json'), 'utf8'));
  assert.deepEqual([record.pin, record.home], ['0.14.0', base]);
  signals.emit('SIGINT');
  assert.equal(await run, 0);
  assert.ok(ended.includes(cons.calls[0].child), 'the console this command started is stopped');
});

// A console this project started in the other engine's home is recorded in ui.json with its `home`; after the switch
// that record is not the selected console, and only --legacy-console may reuse it.
test('a console recorded in the other engine home is not reused for the selected home', async (t) => {
  const box = sandbox('own-home');
  const selected = projectOn(box, 'switched', { pin: '0.17.1' });
  const legacy = projectOn(box, 'legacy-owned', { pin: '0.17.1' });
  const base = path.join(box.root, 'archon-home');
  const candidateHome = path.join(base, 'hornbook-engines', '0.17.1');
  const record = (project, port) => writeJson(statePath(project, 'ui.json'), {
    pid: process.pid, port, project: fs.realpathSync(project), host: os.hostname(),
    release: 'earlier-1.0.0', pin: '0.14.0', home: base, startedAt: '2026-11-19T00:00:00.000Z',
  });
  record(selected, 6605);
  record(legacy, 6607);
  const out = output();
  const signals = new EventEmitter();
  const cons = fakeConsole();
  const ended = [];
  const run = startUi(t, [selected], runOptions(box, out, fakeBoards(), cons, ended, signals, {
    health: async (port) => ([6605, 6606].includes(port) ? { version: '0.14.0' } : null),
    consolePort: async () => 6606, archonHome: base,
  }));
  const body = await readPage(await pageUrl(out));
  assert.ok(!body.includes('src="http://127.0.0.1:6605/"'), 'the console the project started in the legacy home is not the selected one');
  assert.equal(cons.calls.length, 1, 'a console is started for the selected engine and home');
  assert.equal(cons.calls[0].opts.env.ARCHON_HOME, candidateHome);
  signals.emit('SIGINT');
  assert.equal(await run, 0);
  // The explicit legacy route still reuses this project's own console in the base home.
  const legacyOut = output();
  const legacySignals = new EventEmitter();
  const legacyCons = fakeConsole();
  const legacyRun = startUi(t, [legacy], runOptions(box, legacyOut, fakeBoards(), legacyCons, [], legacySignals, {
    health: async (port) => (port === 6607 ? { version: '0.14.0' } : null), archonHome: base, legacyConsole: true,
  }));
  const legacyBody = await readPage(await pageUrl(legacyOut));
  assert.ok(legacyBody.includes('src="http://127.0.0.1:6607/"'), 'the legacy console this project started is reused on request');
  assert.equal(legacyCons.calls.length, 0, 'no new console is started for the legacy route');
  legacySignals.emit('SIGINT');
  assert.equal(await legacyRun, 0);
});

test('no live console: one starts from the first project active release, records identity and stops on exit', async (t) => {
  const box = sandbox('start');
  const first = projectOn(box, 'shop', { release: 'shop-1.0.0', pin: '0.14.0' });
  const second = projectOn(box, 'lab');
  const out = output();
  const signals = new EventEmitter();
  const boards = fakeBoards();
  const cons = fakeConsole();
  const ended = [];
  const run = startUi(t, [first, second], runOptions(box, out, boards, cons, ended, signals, {
    health: async (port) => (port === 6603 ? { version: '0.14.0' } : null), consolePort: async () => 6603,
  }));
  await readPage(await pageUrl(out));
  assert.equal(cons.calls.length, 1);
  assert.equal(cons.calls[0].cmd, toolPath('archon', archonTool('0.14.0')));
  assert.deepEqual(cons.calls[0].args, ['serve', '--port', '6603']);
  assert.equal(cons.calls[0].opts.cwd, first);
  assert.equal(cons.calls[0].opts.windowsHide, true);
  assert.equal(cons.calls[0].opts.detached, process.platform === 'win32' ? undefined : true);
  const record = JSON.parse(fs.readFileSync(statePath(first, 'ui.json'), 'utf8'));
  assert.equal(record.pid, 70000);
  assert.equal(record.port, 6603);
  assert.equal(record.project, fs.realpathSync(first));
  assert.equal(record.host, os.hostname());
  assert.equal(record.release, 'shop-1.0.0');
  assert.equal(record.pin, '0.14.0');
  assert.match(record.startedAt, /^\d{4}-\d\d-\d\dT/);
  assert.equal(fs.existsSync(statePath(second, 'ui.json')), false, 'the record belongs to the first named project');
  signals.emit('SIGINT');
  assert.equal(await run, 0);
  assert.ok(ended.includes(cons.calls[0].child), 'the started console is stopped');
  assert.equal(fs.existsSync(statePath(first, 'ui.json')), false, 'its start record goes with it');
});

test('the real console start forwards the detached process group and hides the window', () => {
  const box = sandbox('console-options');
  const only = projectOn(box, 'options', { release: 'options-1.0.0', pin: '0.14.0' });
  const seen = [];
  const original = cp.spawn;
  cp.spawn = (cmd, args, options) => {
    const child = new EventEmitter();
    child.pid = 71000;
    seen.push({ cmd, args, options });
    return child;
  };
  syncBuiltinESMExports();
  try {
    consoleChild(only, 6609, { env: {}, detached: true });
  } finally {
    cp.spawn = original;
    syncBuiltinESMExports();
  }
  assert.equal(seen.length, 1);
  assert.deepEqual(seen[0].args, ['serve', '--port', '6609']);
  assert.equal(seen[0].options.cwd, only);
  assert.equal(seen[0].options.windowsHide, true);
  assert.equal(seen[0].options.detached, true);
});

test('no --project carries the current folder, and one --project only that project', async (t) => {
  const box = sandbox('default');
  const only = projectOn(box, 'cwd-project');
  const cases = [{ named: [], command: 'hb ui' }, { named: [only], command: `hb ui --project ${only}` }];
  for (const { named, command } of cases) {
    const out = output();
    const signals = new EventEmitter();
    const boards = fakeBoards();
    const run = startUi(t, named, runOptions(box, out, boards, noConsole(), [], signals, { cwd: only, consolePort: async () => 6604 }));
    const body = await readPage(await pageUrl(out));
    assert.ok(body.includes('cwd-project (cwd-project-1.0.0)'));
    assert.equal((body.match(/<iframe /g) ?? []).length, 2, 'one frame for Archon and one for the only project; the Help pane is no frame');
    assert.ok(body.includes(`<code>${command}</code>`), 'the help prints the exact rerun command: the plain form when no project is named');
    assert.equal(boards.calls.length, 1);
    assert.equal(JSON.parse(fs.readFileSync(statePath(only, 'ui-page.json'), 'utf8')).project, only, 'the current folder holds the page start record');
    signals.emit('SIGINT');
    assert.equal(await run, 0);
    assert.equal(fs.existsSync(statePath(only, 'ui-page.json')), false, 'the record goes when the command stops');
  }
});

test('a freshly fetched ledger is what a board serves: a new remote commit appears on the next run', async (t) => {
  const box = sandbox('fresh');
  const only = projectOn(box, 'fresh');
  const firstRun = async () => {
    const out = output();
    const signals = new EventEmitter();
    const boards = fakeBoards();
    const run = startUi(t, [only], runOptions(box, out, boards, noConsole(), [], signals, { consolePort: async () => 6605 }));
    await readPage(await pageUrl(out));
    const seen = listing(boards.calls[0].folder);
    signals.emit('SIGINT');
    assert.equal(await run, 0);
    return seen;
  };
  assert.ok(!(await firstRun()).includes('backlog/tasks/fresh-2.md'));
  const seed = path.join(box.root, 'push-seed');
  git(box.root, 'clone', '-q', box.remote, seed);
  writeFile(path.join(seed, 'tasks/fresh-2.md'), '---\nid: SHOP-2\ntitle: New\nstatus: IDEA\n---\n\n# New\n');
  git(seed, 'add', '-A');
  git(seed, 'commit', '-qm', 'new task');
  git(seed, 'push', '-q', 'origin', 'hb/backlog');
  assert.ok((await firstRun()).includes('backlog/tasks/fresh-2.md'), 'the second run fetches the new ledger commit');
});

test('a named path that is not a project, unreadable, without a release, named twice or without a board is refused by name', async () => {
  const box = sandbox('refusals');
  const good = projectOn(box, 'good');
  const plain = path.join(box.root, 'plain');
  fs.mkdirSync(plain);
  const unreadable = projectOn(box, 'unreadable');
  writeFile(path.join(unreadable, 'harness.json'), '{ not json');
  const noRelease = projectOn(box, 'no-release');
  fs.rmSync(statePath(noRelease, 'active.json'), { force: true });
  const noBoard = projectOn(box, 'no-board');
  const emptyRemote = path.join(box.root, 'empty.git');
  git(box.root, 'init', '-q', '--bare', emptyRemote);
  git(noBoard, 'remote', 'set-url', 'origin', emptyRemote);
  const cases = [
    [[plain], /plain is not a harness project/],
    [[unreadable], /unreadable: its harness\.json cannot be read/],
    [[noRelease], /no-release has no active release/],
    [[good, path.join(box.root, 'good')], /good is named twice/],
    [[noBoard], /no-board: its board cannot be prepared/],
  ];
  for (const [named, reason] of cases) {
    const out = output();
    const boards = fakeBoards();
    const before = listing(box.snapshots);
    await assert.rejects(openUi(named, runOptions(box, out, boards, noConsole(), [], new EventEmitter())), reason);
    assert.equal(boards.calls.length, 0, 'nothing starts after a refusal');
    assert.deepEqual(listing(box.snapshots), before, 'a refusal leaves no snapshot behind');
    assert.deepEqual(out.said, []);
  }
});

test('hb ui checks an earlier project for occupied names before fetching any board', () => {
  const box = sandbox('occupied');
  const first = projectOn(box, 'first');
  const last = projectOn(box, 'last');
  const trackingRef = 'refs/remotes/origin/hb/backlog';
  git(first, 'update-ref', '-d', trackingRef);
  writeJson(path.join(first, 'hornbook.json'), { name: 'duplicate' });
  const empty = path.join(box.root, 'empty.git');
  git(box.root, 'init', '-q', '--bare', empty);
  git(last, 'remote', 'set-url', 'origin', empty);
  const result = spawnSync(process.execPath, [CLI, 'ui', '--project', first, '--project', last], {
    cwd: box.root, encoding: 'utf8', windowsHide: true, env: { ...process.env, TMPDIR: box.snapshots, TMP: box.snapshots, TEMP: box.snapshots },
  });
  assert.equal(result.status, 1, result.stderr);
  assert.equal(result.stdout, '');
  assert.equal(git(first, 'for-each-ref', '--format=%(refname)', trackingRef), '');
  assert.match(result.stderr, /both hornbook\.json and harness\.json exist/);
  assert.match(result.stderr, /git mv -- harness\.json harness\.json\.backup/);
});

test('a busy page port is refused before anything starts', async () => {
  const box = sandbox('busy');
  const only = projectOn(box, 'busy');
  const holder = http.createServer(() => {});
  await new Promise((resolve) => holder.listen(0, '127.0.0.1', resolve));
  const busy = holder.address().port;
  const out = output();
  const boards = fakeBoards();
  try {
    await assert.rejects(openUi([only], runOptions(box, out, boards, noConsole(), [], new EventEmitter(), { port: busy })), new RegExp(`page port ${busy} is busy`));
    assert.equal(boards.calls.length, 0, 'no server starts before the busy port is refused');
    assert.deepEqual(listing(box.snapshots), []);
    assert.deepEqual(out.said, []);
    assert.equal(fs.existsSync(statePath(only, 'ui-page.json')), false, 'a start refused before the page binds writes no record');
  } finally {
    await new Promise((resolve) => holder.close(resolve));
  }
});

test('a board that does not answer within the limit is reported with its URL, every server stopped, exit 1', async (t) => {
  const box = sandbox('timeout');
  const only = projectOn(box, 'silent');
  const out = output();
  const signals = new EventEmitter();
  const boards = fakeBoards();
  const cons = fakeConsole();
  const ended = [];
  const port = await freePort();
  const run = startUi(t, [only], runOptions(box, out, boards, cons, ended, signals, {
    port, health: async () => ({ version: '0.14.0' }), ready: async () => false, consolePort: async () => 6606,
    timeoutMs: 40, pollMs: 5, lineMs: 10,
  }));
  const message = await run.then(() => null, (e) => e.message);
  assert.match(message, /silent board at http:\/\/127\.0\.0\.1:\d+\/ did not answer within 40 ms/);
  assert.equal(ended.length, 2, 'the board and the console this command started were ended');
  assert.deepEqual(listing(box.snapshots), [], 'the snapshot folders are removed');
  assert.ok(!out.said.some((l) => l.startsWith('hb: ui: ')), 'no page URL is printed for a failed page');
  assert.ok(out.noted.some((l) => /^hb: waiting for silent board \(\d+ s so far\)$/.test(l)), 'a progress line names the wait');
  assert.equal(fs.existsSync(statePath(only, 'ui-page.json')), false, 'a start that fails after the page binds leaves no record');
  // The page this failed run bound is closed, so nothing of it is left serving.
  await assert.rejects(fetch(`http://127.0.0.1:${port}/`), 'the bound page port is closed again');
});

test('a server that exits before it answers is reported with its URL and cause', async () => {
  const box = sandbox('exit');
  const only = projectOn(box, 'crashed');
  const out = output();
  const ended = [];
  const spawnImpl = () => {
    const child = new EventEmitter();
    child.pid = 61000 + ended.length;
    child.exitCode = 1;
    return child;
  };
  const message = await openUi([only], runOptions(box, out, { calls: [], spawn: spawnImpl }, noConsole(), ended, new EventEmitter(), { consolePort: async () => 6607 }))
    .then(() => null, (e) => e.message);
  assert.match(message, /crashed board at http:\/\/127\.0\.0\.1:\d+\/ stopped before it answered/);
  assert.equal(ended.length, 2, 'every server this command started is stopped');
  assert.deepEqual(listing(box.snapshots), []);
});

test('a server whose start fails is reported with its URL and cause', async () => {
  const box = sandbox('spawn-error');
  const only = projectOn(box, 'noshell');
  const out = output();
  const ended = [];
  const spawnImpl = () => {
    const child = new EventEmitter();
    child.pid = 62000;
    setImmediate(() => child.emit('error', new Error('spawn npx ENOENT')));
    return child;
  };
  const message = await openUi([only], runOptions(box, out, { calls: [], spawn: spawnImpl }, noConsole(), ended, new EventEmitter(), {
    ready: async () => false, consolePort: async () => 6608, timeoutMs: 5000, pollMs: 5, lineMs: 10,
  })).then(() => null, (e) => e.message);
  assert.match(message, /noshell board at http:\/\/127\.0\.0\.1:\d+\/ stopped before it answered \(spawn npx ENOENT\)/);
  assert.equal(ended.length, 2, 'every server this command started is stopped');
  assert.deepEqual(listing(box.snapshots), []);
});

test('hb help ui prints the repeated --project usage', () => {
  const result = spawnSync(process.execPath, [CLI, 'help', 'ui'], { cwd: TEST_TMP, encoding: 'utf8', env: { ...process.env }, windowsHide: true });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /^usage: hb ui \[--project <dir>\]\.\.\. \[--port <n>\] \[--legacy-console\]$/m);
  assert.match(result.stdout, /^ {2}ui \[--project <dir>\]\.\.\. \[--port <n>\] \[--legacy-console\] {2,}open one page/m);
  assert.match(result.stdout, /example: hb ui --project \S+ --project \S+/);
});
