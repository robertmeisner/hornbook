// DH-1943: `hb ui inspect <address>` draws one served page at 1440 and 390 px in Light, Dark and Green, saves a
// screenshot of each shot and lists what the rules find. Planted pages are served on 127.0.0.1; the command runs as
// the CLI from a temp folder with HB_UI_BROWSER set to the browser the drawn-page helper finds. Without a browser the
// drawn cases are skipped with the lookup's reason.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import test, { after, before } from 'node:test';
import { fileURLToPath } from 'node:url';
import { inspect as drawShots, inspectCommand, openBrowser as startBrowser, withPage } from '../src/ui-inspect.mjs';
import { BROWSER_TMP, findBrowser, openBrowser } from './ui-drawn-browser.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { tempOwnerLive } from '../src/util.mjs';

const HB = fileURLToPath(new URL('../bin/hb.mjs', import.meta.url));
const SHOTS = ['1440-light', '1440-dark', '1440-green', '390-light', '390-dark', '390-green'];
let lookup;
try { lookup = findBrowser(); } catch (e) { lookup = { error: e }; }
const skip = lookup.reason ?? false;

const page = (body) => `<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1">
<script>document.documentElement.setAttribute('data-theme', localStorage.getItem('hb-theme') || 'none')</script>
<style>body{margin:8px;font:16px sans-serif}:root[data-theme=dark] body{background:#111;color:#eee}:root[data-theme=green] body{background:#e3efeb}</style>
</head><body>${body}</body></html>`;
const NOTICE = '<h1>Reading your project</h1><p class="muted start-loading">hb ui is still reading shop. This page reloads itself and shows the page once it is read.</p>';
const PAGES = {
  // A clean page: a deliberate ellipsis, a wide row inside a box that scrolls sideways and (DH-1977) a tile whose
  // decoration a box clips while its text fits, as the Workflows view's today strip draws one, and (DH-2345) words a
  // floating panel hides, are not findings. Nor (DH-2783) is a written document's wide table in its scrolling box.
  '/clean': page(`<h1>A clean page</h1><p>Short words that fit.</p>
<div style="width:120px;overflow:hidden;white-space:nowrap;text-overflow:ellipsis">A long title shortened with an ellipsis on purpose</div>
<div style="overflow-x:auto;width:200px"><div style="width:600px">A wide row in a box that scrolls sideways</div></div>
<div class="doc-table" style="overflow:auto;width:200px"><table style="width:600px"><tr><td>A wide table</td><td>of a document</td></tr></table></div>
<style>#tile{position:relative;overflow:hidden;width:169px;padding:14px}#tile::after{content:"";position:absolute;top:-48px;right:-40px;width:130px;height:130px}</style>
<div id="tile"><b style="display:block">3 runs</b> today</div>
<div style="position:relative"><p>Words a floating panel hides</p><div style="position:absolute;top:0;left:0;width:300px;background:#fff;color:#000">A floating panel over them</div></div>`),
  // A 1000 px row scrolls a 390 px window sideways; a box hides its long text without an ellipsis; two lines cross.
  '/defects': page(`<div style="width:1000px;height:10px"></div>
<div id="cut" style="width:100px;overflow:hidden;white-space:nowrap">Words that run on past the edge of their box</div>
<p id="first">First line of text</p><p id="second" style="margin-top:-1.6em">Second line drawn over it</p>`),
  // DH-2783: below the window a panel that fades in with the scroll holds a line its box cuts, a table in a box that
  // scrolls and one in a box that hides the rest, and a floating note lies under the panel after it.
  '/below': page(`<style>@keyframes reveal{from{opacity:0}}#panel{animation:reveal linear both;animation-timeline:view();animation-range:entry 0% entry 100%}
#panel>div{width:200px;white-space:nowrap}td{padding:0}table{width:600px;border-spacing:0}</style>
<h1>All is well up here</h1><div style="height:2000px"></div>
<section id="panel"><div id="line" style="width:100px;overflow:hidden">Words that run on past the edge of their box</div>
<div style="overflow-x:auto"><table id="scrolls"><tr><td>First</td><td>Last</td></tr></table></div>
<div style="overflow:hidden"><table id="hidden"><tr><td>First</td><td>Last</td></tr></table></div></section>
<div style="position:relative;height:80px"><div id="note" style="position:absolute;top:0;left:0;width:200px;height:60px">A note</div>
<div id="over" style="position:absolute;top:0;left:0;width:300px;height:80px;background:#eef"></div></div><div style="height:2000px"></div>`),
  // DH-1977: a word and a task id broken over two lines in narrow boxes, and a long path that has to break, which is fine.
  // DH-2783: a step's hyphenated name broken inside a word, and one that breaks only after its hyphens, which is fine.
  '/words': page(`<div id="narrow" style="width:90px;overflow-wrap:anywhere">IMPLEMENTING</div>
<div id="id" style="width:30px;overflow-wrap:anywhere">DH-1737</div>
<div id="step" style="width:60px;overflow-wrap:anywhere">implement-iteration-1</div>
<div id="hyphens" style="width:90px;overflow-wrap:anywhere">implement-iteration-1</div>
<div id="path" style="width:120px;overflow-wrap:anywhere">src/a/very/long/path/to/some-file-name.mjs</div>`),
  // A bubble opens on a tap and lies under the next panel, which is drawn later at the same stacking level.
  '/tap': page(`<section style="position:relative;z-index:1"><button id="open" onclick="document.getElementById('bubble').hidden=false">Show the step</button>
<div id="bubble" hidden style="position:absolute;top:30px;left:0;width:200px;height:60px;background:#ffd">Step details</div></section>
<section id="panel" style="position:relative;z-index:1;margin-top:10px;height:200px;background:#eef"></section>`),
  // DH-2633: the notice src/ui.mjs answers with while a project is being read (test/ui-start-loading.test.mjs holds its
  // markup). /stuck never leaves it, and leaves out its reload, so a slow computer cannot change what that case sees.
  '/notice': page(`<meta http-equiv="refresh" content="5">${NOTICE}`),
  '/stuck': page(NOTICE),
  // The notice as a busy computer sees it: no frame is ever drawn, so its reload always comes before the drawing ends.
  '/moving': page(`<script>window.requestAnimationFrame = () => {}; setTimeout(() => location.reload(), 50)</script>${NOTICE}`),
};
// Pages that answer their first requests with another page and the later ones with /defects.
const FIRST = { '/loading': ['/notice', '/notice'], '/restless': ['/moving', '/moving'] };

// Runs a child without blocking, so the server answers from this process meanwhile; returns { code, stdout, stderr }.
const run = (file, args, options) => new Promise((resolve, reject) => {
  const child = spawn(file, args, { ...options, windowsHide: true });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (d) => { stdout += d; });
  child.stderr.on('data', (d) => { stderr += d; });
  child.on('error', reject);
  child.on('close', (code) => resolve({ code, stdout, stderr }));
});
let server;
let base;
before(async () => {
  server = http.createServer((req, res) => {
    const body = PAGES[FIRST[req.url] ? FIRST[req.url].shift() ?? '/defects' : req.url];
    res.writeHead(body ? 200 : 404, { 'content-type': 'text/html; charset=utf-8' });
    res.end(body ?? 'not found');
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => new Promise((resolve) => server.close(resolve)));

// Runs `hb ui inspect` from a temp folder, which is also its system temp folder so its browser profile lands there and
// not in the machine's shared one, and returns { code, stdout, stderr, out, cwd }.
let runs = 0;
async function inspect(address, { env = {}, args = [] } = {}) {
  const out = path.join(TEST_TMP, `inspect-${runs += 1}`);
  const cwd = fs.mkdtempSync(path.join(TEST_TMP, 'cwd-'));
  const tmp = { TMPDIR: cwd, TMP: cwd, TEMP: cwd };
  return { ...await run(process.execPath, [HB, 'ui', 'inspect', address, '--out', out, ...args], { cwd, env: { ...process.env, ...tmp, ...env }, timeout: 120000 }), out, cwd };
}
// An installed Chrome on Windows does not start in the home folder of a test, so it gets the person's own.
const browserEnv = () => { if (lookup.error) throw lookup.error; return { HB_UI_BROWSER: lookup.binary, ...(process.platform === 'win32' && process.env.HB_TEST_REAL_HOME ? { USERPROFILE: process.env.HB_TEST_REAL_HOME } : {}) }; };
const json = (r) => { try { return JSON.parse(r.stdout); } catch { assert.fail(`no JSON from hb ui inspect (exit ${r.code}):\n${r.stdout}\n${r.stderr}`); } };
// The clean page's run serves the six-shots case and the clean case.
let cleanRun;
const clean = () => (cleanRun ??= inspect(`${base}/clean`, { env: browserEnv(), args: ['--json'] }));
// The defects page's run serves the defects case and the two cases that wait for that page.
let defectsRun;
const defects = () => (defectsRun ??= inspect(`${base}/defects`, { env: browserEnv(), args: ['--json'] }));

test('six shots: one run saves six screenshots, each in the theme it names', { skip }, async () => {
  const r = await clean();
  const report = json(r);
  assert.deepEqual(report.shots.map((s) => s.shot), SHOTS);
  for (const s of report.shots) {
    const file = path.join(r.out, `${s.shot}.png`);
    assert.equal(s.file, file);
    assert.deepEqual([...fs.readFileSync(file).subarray(1, 4)], [...Buffer.from('PNG')], `${s.shot} is a PNG file`);
    assert.equal(`${s.width}-${s.theme}`, s.shot);
    assert.equal(s.dataTheme, s.theme, `${s.shot}: the page read back its stored theme`);
    assert.equal(typeof s.animations, 'number');
  }
  const profiles = fs.readdirSync(r.cwd).filter((name) => name.startsWith('hb-ui-inspect-profile-'));
  assert.deepEqual(profiles, [], 'the command ended its browser and removed its profile folder');
});

test('close removes a profile recreated by a late write and preserves its neighbour', { skip }, async (t) => {
  const neighbour = fs.mkdtempSync(path.join(TEST_TMP, 'ui-drawn-profile-'));
  const marker = path.join(neighbour, 'keep');
  fs.writeFileSync(marker, 'unrelated');
  const browser = await openBrowser(browserEnv().HB_UI_BROWSER);
  const remove = fs.rmSync;
  let recreated = false;
  t.mock.method(fs, 'rmSync', (file, options) => {
    remove(file, options);
    if (file === browser.profile && !recreated) {
      recreated = true;
      queueMicrotask(() => fs.mkdirSync(file, { recursive: true }));
    }
  });
  await browser.close();
  assert.ok(recreated);
  assert.equal(fs.existsSync(browser.profile), false, 'late profile survived shutdown');
  assert.equal(fs.readFileSync(marker, 'utf8'), 'unrelated');
});

// DH-2851: a script that stands in for the browser: it answers every command on its pipes 3 and 4 and runs `onClose` when
// asked to close, and `onStart` before all. There `profile` is its profile folder and `helper(code)` starts a program that holds the same pipes.
function standIn(name, onClose, onStart = '') {
  const file = path.join(fs.mkdtempSync(path.join(TEST_TMP, 'stand-in-')), `${name}.cjs`);
  fs.writeFileSync(file, `#!${process.execPath}
const fs = require('node:fs');
const { spawn } = require('node:child_process');
const profile = process.argv.find((a) => a.startsWith('--user-data-dir=')).slice('--user-data-dir='.length);
const helper = (code) => spawn(process.execPath, ['-e', code, profile, __dirname], { stdio: ['ignore', 'ignore', 2, 3, 4], windowsHide: true });
${onStart}
let text = '';
for (const chunk = Buffer.alloc(4096); ;) {
  const size = fs.readSync(3, chunk);
  if (!size) process.exit(0);
  const lines = (text + chunk.subarray(0, size)).split('\\0');
  text = lines.pop();
  for (const { id, method } of lines.map((line) => JSON.parse(line))) {
    if (method === 'Browser.close') { ${onClose} } else fs.writeSync(4, JSON.stringify({ id, result: {} }) + '\\0');
  }
}
`, { mode: 0o755 });
  return file;
}
const noScripts = process.platform === 'win32' && 'a script cannot stand in for the browser on Windows';
const assertEnded = (browser) => {
  assert.throws(() => process.kill(browser.pid, 0), { code: 'ESRCH' }, 'the browser process is gone');
  assert.equal(fs.existsSync(browser.profile), false, 'the profile folder is removed');
};

test("a helper that keeps the browser's pipes does not fail a finished inspection", { skip: noScripts }, async (t) => {
  const file = standIn('keeps-pipes', "fs.writeFileSync(__dirname + '/pid', String(helper('setTimeout(() => {}, 120000)').pid)); process.exit(0);");
  const browser = await startBrowser(file, { profileIn: TEST_TMP, helperMs: 100 });
  let pid;
  t.after(() => { if (pid) try { process.kill(pid, 'SIGKILL'); } catch {} });
  try { await browser.close(); } finally { pid = Number(fs.readFileSync(path.join(path.dirname(file), 'pid'), 'utf8')); }
  assert.doesNotThrow(() => process.kill(pid, 0), 'the helper still runs');
  assertEnded(browser);
});

test('a helper that still writes into the profile is waited for before the profile is removed', { skip: noScripts }, async () => {
  // The stand-in ends only once its helper has written, so the helper is always the later one.
  const file = standIn('writes-late', `helper(\`
    const fs = require('node:fs');
    const [, profile, dir] = process.argv;
    let writes = 0;
    const timer = setInterval(() => {
      fs.mkdirSync(profile, { recursive: true });
      fs.writeFileSync(profile + '/late', String(writes));
      if (++writes === 40) { clearInterval(timer); fs.writeFileSync(dir + '/ended', ''); }
    }, 50);
  \`); while (!fs.existsSync(profile + '/late')) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10); process.exit(0);`);
  const browser = await startBrowser(file, { profileIn: TEST_TMP, helperMs: 60000 });
  await browser.close();
  assert.ok(fs.existsSync(path.join(path.dirname(file), 'ended')), 'the helper has ended');
  assertEnded(browser);
});

test('a browser that does not answer the close is ended by force, and one that cannot start says why', { skip: noScripts }, async () => {
  const deaf = await startBrowser(standIn('deaf', ''), { profileIn: TEST_TMP });
  await deaf.close();
  assertEnded(deaf);
  const broken = path.join(TEST_TMP, 'no-interpreter');
  fs.writeFileSync(broken, `#!${path.join(TEST_TMP, 'no-such-interpreter')}\n`, { mode: 0o755 });
  await assert.rejects(startBrowser(broken, { profileIn: TEST_TMP }), { code: 'ENOENT' });
});

// DH-3180: Chrome makes a socket in a folder of its own under TMPDIR, and Linux allows 107 bytes for its path.
test('a browser under a long temporary folder gets a short one that goes with it, and one under a short folder keeps it', { skip: noScripts }, async (t) => {
  const socket = (tmp) => path.join(tmp, '.com.google.Chrome.for.Testing.XXXXXX', 'SingletonSocket');
  // Under a long test root there is no room for a folder that just fits, so Linux takes one in /tmp (DH-3183).
  const short = process.platform === 'linux' ? fs.mkdtempSync('/tmp/hb-fits-') : BROWSER_TMP;
  if (short !== BROWSER_TMP) t.after(() => fs.rmSync(short, { recursive: true, force: true }));
  const room = 107 - Buffer.byteLength(socket(short)) - 1;
  const fits = room > 0 ? path.join(short, 'f'.repeat(room)) : short;
  const long = path.join(fs.mkdtempSync(path.join(TEST_TMP, 'tmp-')), 'x'.repeat(60));
  for (const dir of [fits, long]) fs.mkdirSync(dir, { recursive: true });
  const notes = (name, onClose) => standIn(name, onClose, "fs.writeFileSync(__dirname + '/tmpdir', process.env.TMPDIR); fs.writeFileSync(process.env.TMPDIR + '/left', ''); try { fs.copyFileSync(process.env.TMPDIR + '/owner.json', __dirname + '/owner.json'); } catch {}");
  const noted = (file) => fs.readFileSync(path.join(path.dirname(file), 'tmpdir'), 'utf8');
  const file = notes('notes-tmpdir', 'process.exit(0);');
  const given = async (TMPDIR) => {
    await (await startBrowser(file, { profileIn: TEST_TMP, env: { ...process.env, TMPDIR } })).close();
    return noted(file);
  };
  assert.equal(await given(fits), fits, 'a folder whose socket path just fits is kept');
  assert.ok(fs.existsSync(path.join(fits, 'left')), 'a folder that was given stays');
  const got = await given(long);
  if (process.platform !== 'linux') return assert.equal(got, long, 'only Linux has the limit');
  assert.ok(Buffer.byteLength(socket(got)) <= 107, `Chrome socket exceeds the Linux limit: ${socket(got)}`);
  assert.equal(fs.existsSync(got), false, 'the short folder is removed');
  assert.equal(tempOwnerLive(path.dirname(file)), process.pid, 'the short folder names the process that made it, as hb clean reads it');

  // The browser takes the folder as it is written, so its length counts with every `..` and slash (DH-3183).
  for (const written of [`${short}${`/${path.basename(fits)}/..`.repeat(2)}`, `${short}${'/'.repeat(60)}`]) {
    const instead = await given(written);
    assert.notEqual(instead, written, 'a folder that is long only as it is written is replaced too');
    assert.ok(Buffer.byteLength(socket(instead)) <= 107, instead);
  }

  // A command that ends by itself without close, also with an error, takes the folder with it (DH-3183).
  const browserModule = new URL('../components/backlog/lib/browser.mjs', import.meta.url).href;
  for (const [end, status] of [['process.exit(0)', 0], ["throw new Error('broke')", 1]]) {
    const unclosed = notes('unclosed', '');
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', `import { openBrowser } from ${JSON.stringify(browserModule)};
      await openBrowser(${JSON.stringify(unclosed)}, { profileIn: ${JSON.stringify(TEST_TMP)} }); ${end};`], { env: { ...process.env, TMPDIR: long }, encoding: 'utf8', windowsHide: true });
    assert.equal(r.status, status, r.stderr);
    assert.match(noted(unclosed), /^\/tmp\/hb-browser-/);
    const stayed = fs.existsSync(noted(unclosed));
    if (stayed) fs.rmSync(noted(unclosed), { recursive: true, force: true });
    assert.equal(stayed, false, `the short folder stays after ${end}`);
  }

  const make = fs.mkdtempSync;
  t.mock.method(fs, 'mkdtempSync', (prefix, ...rest) => {
    if (path.dirname(prefix) === '/tmp') throw Object.assign(new Error('read-only file system'), { code: 'EROFS' });
    return make(prefix, ...rest);
  });
  assert.equal(await given(long), long, 'without a short folder the browser starts with the given one');
});

// DH-2753: only the browser's own report tells; a page without WebGL can still have waited for the drivers.
test('no graphics driver: the browser draws a page without a 3D renderer, so its first picture does not wait for one', { skip }, async (t) => {
  const renderer = async (options) => {
    const browser = await openBrowser(browserEnv().HB_UI_BROWSER, options);
    t.after(() => browser.close());
    assert.equal(await withPage(browser, `${base}/clean`, { width: 1440 }, ({ evaluate }) => evaluate("document.querySelector('h1').textContent")), 'A clean page');
    return (await browser.send('SystemInfo.getInfo')).gpu.auxAttributes.glRenderer;
  };
  // Without a renderer Chrome 153 and its headless shell answer '', the Google Chrome on GitHub's Linux machine 'Disabled'.
  const none = (answer) => ['', 'Disabled'].includes(answer);
  const plain = await renderer();
  assert.ok(none(plain), `the browser started a 3D renderer: ${plain}`);
  const software = await renderer({ software3d: true, commandMs: 120000 });
  assert.ok(software && !none(software), `a started 3D renderer must not pass for none: ${software}`);
});

test('failed drawing leaves no inspection profile', { skip }, async () => {
  const r = await inspect(`${base}/clean`, { env: browserEnv(), args: ['--tap', '#missing'] });
  assert.equal(r.code, 1, r.stderr);
  assert.match(r.stderr, /no element matches --tap #missing/);
  assert.deepEqual(fs.readdirSync(r.cwd).filter(name => name.startsWith('hb-ui-inspect-profile-')), []);
});

test('defects: a planted page gets one finding per rule, naming its element, and the command exits 1', { skip }, async () => {
  const r = await defects();
  assert.equal(r.code, 1, r.stderr);
  const report = json(r);
  const at = (shot, rule) => report.shots.find((s) => s.shot === shot).findings.filter((f) => f.rule === rule);
  for (const shot of SHOTS) {
    assert.equal(at(shot, 'sideways-scroll').length, shot.startsWith('390') ? 1 : 0, `${shot}: sideways-scroll`);
    assert.deepEqual(at(shot, 'cut-off').map((f) => f.element), ['body > div#cut'], `${shot}: cut-off`);
    assert.deepEqual(at(shot, 'overlap').map((f) => f.element), ['body > p#first'], `${shot}: overlap`);
    for (const f of report.shots.find((s) => s.shot === shot).findings) assert.equal(f.shot, shot);
  }
  assert.equal(report.findings, 6 + 3 + 6, 'only the planted defects are found');
});

// Each shot without its file name and with its picture's hash, to compare two runs of one page.
const pictured = (shots) => shots.map(({ file, ...s }) => ({ ...s, picture: createHash('sha256').update(fs.readFileSync(file)).digest('hex') }));

test('still being read: the notice is waited out, and every picture and rule comes from the page asked for', { skip }, async () => {
  const [r, asked] = await Promise.all([inspect(`${base}/loading`, { env: browserEnv(), args: ['--json'] }), defects()]);
  assert.deepEqual(pictured(json(r).shots), pictured(json(asked).shots));
  assert.equal(r.code, 1, 'the findings of the page asked for');
  assert.equal(r.stderr.match(/; waiting up to/g)?.length, 1, `says once that it waits:\n${r.stderr}`);
});

// Runs the command in this process on a page that never comes, with half a second to wait, and returns its last line.
async function neverThere(address) {
  const out = path.join(TEST_TMP, `inspect${address.replace('/', '-')}`);
  const said = [];
  const say = (line) => said.push(line);
  const code = await inspectCommand(`${base}${address}`, { out, env: { ...process.env, ...browserEnv() }, waitMs: 500, print: say, fail: say });
  assert.doesNotMatch(said.join('\n'), /finding/);
  assert.equal(code, 1);
  assert.deepEqual(fs.readdirSync(out), [], 'no picture of the notice is saved');
  return said.at(-1);
}

test('never read: a page that stays on the notice is reported as not ready, with no word on findings', { skip }, async () => {
  assert.match(await neverThere('/stuck'), /not ready: hb ui is still reading the project/);
});

test('never drawn: a page that always reloads before it is drawn is reported as not ready, and why', { skip }, async () => {
  assert.match(await neverThere('/moving'), /not ready: the page moved on while it was being drawn/);
});

test('moved on: a page that reloads before, during or after its picture is drawn again, picture and rules from one page', { skip }, async (t) => {
  const browser = await openBrowser(browserEnv().HB_UI_BROWSER);
  t.after(() => browser.close());
  // The page reloads during the first picture, which then gets no answer, as the browser leaves it, and after the second
  // picture, before the rules run.
  let pictures = 0;
  const send = async (method, params, sessionId) => {
    if (method !== 'Page.captureScreenshot' || (pictures += 1) > 2) return browser.send(method, params, sessionId);
    const during = pictures === 1;
    const answer = during ? null : await browser.send(method, params, sessionId);
    const loaded = new Promise((resolve) => {
      const off = browser.on((m) => { if (m.sessionId === sessionId && m.method === 'Page.loadEventFired') { off(); resolve(); } });
    });
    await browser.send('Page.reload', {}, sessionId);
    await loaded;
    if (during) throw new Error('Page.captureScreenshot: no answer');
    return answer;
  };
  const out = fs.mkdtempSync(path.join(TEST_TMP, 'inspect-restless-'));
  const said = [];
  const shots = await drawShots({ ...browser, send }, `${base}/restless`, { out, waiting: (line) => said.push(line) });
  assert.deepEqual(pictured(shots), pictured(json(await defects()).shots));
  assert.equal(pictures, SHOTS.length + 2, 'the shot whose page moved on is taken again each time');
  assert.equal(said.length, 1, `says once that it waits:\n${said.join('\n')}`);
});

test('below the window: a cut line and a list wider than its box are found in a panel not scrolled to yet', { skip }, async () => {
  const r = await inspect(`${base}/below`, { env: browserEnv(), args: ['--json'] });
  for (const s of json(r).shots) {
    const at = (rule) => s.findings.filter((f) => f.rule === rule).map((f) => `${f.element}: ${f.detail}`);
    const tables = s.width === 390 ? ['hidden'] : ['scrolls', 'hidden'];
    assert.deepEqual(at('cut-off').map((f) => f.replace(/: "Words that.*/, '')), ['body > section#panel > div#line',
      ...tables.map((id) => `section#panel > div > table#${id}: the table needs 600 px in a box of 200 px`)], `${s.shot}: cut-off`);
    assert.match(at('covered').join('\n'), /^body > div > div#note: "A note" lies under body > div > div#over at \d+, \d+$/, `${s.shot}: covered`);
    assert.equal(s.findings.length, tables.length + 2, `${s.shot}: only the planted defects`);
    assert.equal(s.animations, 1, `${s.shot}: the panel's animation of the picture is counted`);
  }
});

test('broken word: IMPLEMENTING, a task id and a word of a hyphenated name drawn on two lines are found, and a long path that has to break is not', { skip }, async () => {
  const r = await inspect(`${base}/words`, { env: browserEnv(), args: ['--json'] });
  assert.equal(r.code, 1, r.stderr);
  for (const s of json(r).shots) {
    assert.deepEqual(s.findings.map((f) => `${f.rule} ${f.element}`), ['broken-word body > div#narrow', 'broken-word body > div#id', 'broken-word body > div#step'], `${s.shot}: only the broken words and id`);
    assert.match(s.findings[0].detail, /"IMPLEMENTING" is drawn on [2-9] lines/);
    assert.match(s.findings[2].detail, /"(implement|iteration)" is drawn on [2-9] lines/);
  }
});

test('tap: a bubble that opens on a tap and lies under a later panel is found covered at both widths', { skip }, async () => {
  const [tapped, plain] = await Promise.all([
    inspect(`${base}/tap`, { env: browserEnv(), args: ['--json', '--tap', '#open'] }),
    inspect(`${base}/tap`, { env: browserEnv(), args: ['--json'] }),
  ]);
  const covered = (r) => json(r).shots.flatMap((s) => s.findings).filter((f) => f.rule === 'covered');
  assert.deepEqual(covered(tapped).map((f) => `${f.shot} ${f.element}`), SHOTS.map((shot) => `${shot} body > section > div#bubble`));
  assert.match(covered(tapped)[0].detail, /under body > section#panel at /);
  assert.equal(tapped.code, 1);
  assert.deepEqual(covered(plain), [], 'the closed bubble is not inspected');
});

test('clean and refused: a clean page gives no findings, and a refused run says why and saves nothing', { skip }, async () => {
  const r = await clean();
  assert.equal(r.code, 0, `${r.stdout}\n${r.stderr}`);
  assert.deepEqual(json(r).shots.flatMap((s) => s.findings), []);
  const outside = await inspect('http://example.com/', { env: browserEnv() });
  assert.equal(outside.code, 1);
  assert.match(outside.stderr, /refuses http:\/\/example\.com\//);
  assert.equal(fs.existsSync(outside.out), false, 'nothing is saved for a refused address');
  const missing = path.join(TEST_TMP, 'no-such-browser');
  const none = await inspect(`${base}/clean`, { env: { HB_UI_BROWSER: missing } });
  assert.equal(none.code, 1);
  assert.match(none.stderr, new RegExp(`HB_UI_BROWSER names ${missing.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')}, which is not an executable file`));
  assert.equal(fs.existsSync(none.out), false, 'nothing is saved without a browser');
});

test('a usage error such as a missing address exits 2', async () => {
  const cwd = fs.mkdtempSync(path.join(TEST_TMP, 'cwd-'));
  const r = await run(process.execPath, [HB, 'ui', 'inspect'], { cwd });
  assert.equal(r.code, 2, r.stderr);
  assert.match(r.stderr, /usage: hb ui inspect <address>/);
});
