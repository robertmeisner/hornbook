// DH-1980: the top bar's readout of how busy the computer is. The frame is rendered in-process from a reading; the
// page is started once over a real project with a stand-in reader and a fixed clock, so no PowerShell or /proc read runs.
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { parse } from './ui-live-dom.mjs';
import { pathToFileURL } from 'node:url';
import test, { after, before, describe } from 'node:test';
import { setup, snapshot } from './backlog-helpers.mjs';
import { boxFor, install, optionsFor, output, pageUrl, startUi } from './ui-page-helpers.mjs';
import { shell } from '../src/ui-shell.mjs';
import { REGISTERED } from '../src/ui-views.mjs';
import { findBrowser, inPage, openBrowser } from './ui-drawn-browser.mjs';
import { TEST_TMP } from './temp-root.mjs';

const project = { key: 'shop', name: 'Shop' };
const GB = 2 ** 30;
const AT = Date.parse('2026-12-12T14:47:00.000Z');
// Loaded per test, so the frame and page tests show their own failing assertion before the module exists.
const hostLoadModule = () => import('../src/host-load.mjs');
const page = (hostLoad) => shell([project], project, 'overview', '', { views: [], pagePort: 4000, running: 0, hostLoad });
const topbar = (html) => /<header class="topbar">([\s\S]*?)<\/header>/.exec(html)[1];
const menu = (html) => /<div class="side-body" id="side-body">([\s\S]*?)<\/aside>/.exec(html)[1];
const readout = (html) => /<summary>.*?<span class="load-values">(.*?)<\/span><\/summary>/.exec(html)?.[1].replace(/<[^>]+>/g, '');
const fold = (html) => /<details class="host-load">([\s\S]*?)<\/details>/.exec(html)?.[1];

test('the keyboard fold explains the whole computer reading and names missing numbers', () => {
  const full = page({ cpu: 58, gpu: 65, disk: 10, freeBytes: 364 * GB, at: AT });
  assert.equal(readout(topbar(full)), 'CPU 58% · GPU 65% · Disk 10% · 364 GB free');
  const info = fold(topbar(full));
  assert.match(info, /^<summary><span class="sr-only">Computer load/);
  for (const word of [/whole computer/, /CPU: .*processor.*all cores/,
    /GPU: .*busiest graphics engine on Windows and WSL/, /Linux.*highest reported GPU use across devices/,
    /Disk: .*time.*busy/, /Free: .*first project’s drive.*all views/, /WSL.*limited by free space on the Windows system drive/, /read at \d\d:\d\d/]) assert.match(info, word);
  assert.equal(fold(menu(full)), info);
  assert.equal(readout(menu(full)), readout(topbar(full)), 'the opened menu carries the same readout for a phone');

  const noGpu = page({ cpu: 7, disk: 0, freeBytes: 5.5 * GB, at: AT });
  assert.equal(readout(topbar(noGpu)), 'CPU 7% · Disk 0% · 5.5 GB free');
  assert.match(fold(topbar(noGpu)), /GPU: missing/);
  assert.equal(readout(topbar(page({ freeBytes: 2 * GB, at: AT }))), 'load unavailable · 2.0 GB free');

  for (const none of [null, undefined, { at: AT }]) assert.doesNotMatch(page(none), /class="host-load"/, 'nothing read shows no readout');
});

test('load age comes from the sample, with a strict three-minute cutoff and Windows cap explained', async () => {
  const { hostLoadHtml, fromWindows } = await hostLoadModule();
  const sample = { ...fromWindows('{"cpu":130}'), at: AT };
  const old = hostLoadHtml(sample, AT + 240000);
  assert.match(old, /4 min 00 s<\/time> ago/);
  assert.match(old, /Old.*<\/summary>/);
  assert.equal(readout(old), 'CPU 100%');
  assert.match(old, /Windows.*rated speed.*100%/);
  assert.doesNotMatch(hostLoadHtml(sample, AT + 180000), /Old/);
});

test('a static page marks the sample old without another request', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: AT + 180000 });
  const html = page({ cpu: 7, at: AT });
  const script = /<script id="live-clocks">([\s\S]*?)<\/script>/.exec(html);
  assert.ok(script, 'the readout has a ticking clock');
  const document = parse(topbar(html));
  let tick;
  vm.runInNewContext(script[1], { document, Date, setInterval(fn) { tick = fn; } });
  assert.doesNotMatch(document.querySelector('summary').textContent, /Old/);
  t.mock.timers.tick(1000);
  tick();
  assert.match(document.querySelector('summary').textContent, /Old/);
  assert.equal(document.querySelector('time').textContent, '3 min 01 s');
});

test('the load overlay opens below the numbers without growing the top bar', () => {
  const style = /<style>([\s\S]*?)<\/style>/.exec(page({ cpu: 1, at: AT }))[1];
  assert.ok(style.includes('.topbar .host-load{position:relative}'), 'anchor to the reading');
  const bar = topbar(page({ cpu: 1, at: AT }));
  assert.match(bar, /<div class="bar-leading">.*?<details class="host-load">[\s\S]*?<\/details><\/div><div class="counters"/, 'measure only the space before counters');
  assert.match(/\.bar-leading\{([^}]*container-type[^}]*)\}/.exec(style)?.[1] ?? '', /flex:1;container-type:inline-size/);
  const panel = /\.topbar \.load-info\{([^}]*)\}/.exec(style)?.[1] ?? '';
  for (const rule of ['position:absolute', 'top:100%', 'right:0', 'width:min(22rem,30vw)', 'max-width:calc(100cqw - 440px)']) {
    assert.ok(panel.split(';').includes(rule), rule);
  }
  assert.ok(style.includes('.side-body .host-load summary{min-height:32px'), 'menu tap target');
});

test('below 1200 px the readout sits in the left menu in balanced lines, so the header keeps its one row', () => {
  const style = /<style>([\s\S]*?)<\/style>/.exec(page({ cpu: 1, at: AT }))[1];
  assert.match(style, /\.side-body \.host-load\{display:none;[^}]*white-space:normal;text-wrap:balance\}/, 'wide, the menu copy is hidden; it wraps in even lines');
  const narrow = /@media \(max-width:1199px\)\{[^@]*/g;
  assert.ok([...style.matchAll(narrow)].some(([m]) => m.includes('.topbar .host-load{display:none}') && m.includes('.side-body .host-load{display:block}')), 'narrow, the top bar copy hides and the menu copy shows');
});

test('the reader reads at most once a minute, only when asked, never makes a caller wait, and gives up at its time limit', async () => {
  const { hostLoadReader } = await hostLoadModule();
  let t = AT;
  const calls = [];
  const hang = () => { calls.push(t); return new Promise(() => {}); };
  const load = hostLoadReader({ read: hang, now: () => t, timeoutMs: 5 });
  assert.equal(calls.length, 0, 'no reading before anyone asks');
  for (let i = 0; i < 20; i += 1, t += 2000) assert.equal(load.latest(), null, 'nothing before the first reading');
  assert.equal(calls.length, 1, 'twenty asks within a minute, one reading');
  await new Promise((resolve) => setTimeout(resolve, 30));
  t = AT + 61000;
  load.latest();
  assert.equal(calls.length, 2, 'after its time limit a hung reading no longer blocks the next one');

  const reading = { cpu: 3, at: AT };
  const answers = hostLoadReader({ read: async () => reading, now: () => t });
  assert.equal(answers.latest(), null);
  await new Promise(setImmediate);
  assert.equal(answers.latest(), reading, 'the next ask shows the last reading');
  const failing = hostLoadReader({ read: async () => { throw new Error('no powershell'); }, now: () => t });
  failing.latest();
  await new Promise(setImmediate);
  assert.equal(failing.latest(), null, 'a failed reading shows nothing');
});

test('Windows numbers are capped at 100, disk busy is 100 minus idle, and a missing one is left out', async () => {
  const { cpuBusy, diskBusy, fromWindows } = await hostLoadModule();
  assert.deepEqual(fromWindows('{"cpu":105.2,"idle":90,"gpu":65.4,"free":390842023936}'), { cpu: 100, gpu: 65, disk: 10, freeBytes: 390842023936 });
  assert.deepEqual(fromWindows('{"cpu":80,"idle":null,"gpu":null,"free":null}'), { cpu: 80 });
  assert.deepEqual(fromWindows('not json'), {});
  // /proc/stat: user nice system idle iowait irq softirq steal; busy is all but idle and iowait.
  assert.equal(cpuBusy('cpu  100 0 100 800 0 0 0 0', 'cpu  150 0 150 850 50 0 0 0'), 50);
  // /proc/diskstats field 13 is milliseconds spent doing I/O; the busiest disk counts and a loop device does not.
  const disks = (sda, loop) => `   8       0 sda 1 2 3 4 5 6 7 8 9 ${sda} 11\n   7       0 loop0 1 2 3 4 5 6 7 8 9 ${loop} 11\n`;
  assert.equal(diskBusy(disks(1000, 0), disks(1250, 900), 1000), 25);
});

// DH-2367: under WSL a dead inherited WSL_INTEROP socket (its terminal closed) falls back to WSL's own once and is
// remembered; a stand-in takes the place of the PowerShell call and records the socket each call goes through.
const DEAD = '/run/WSL/3710464_interop';
const OWN = '/run/WSL/1_interop';
const windowsAnswer = '{"cpu":90,"idle":97,"gpu":2,"free":1024}';
function standIn(answers) {
  const sockets = [];
  const call = async (env) => { sockets.push(env.WSL_INTEROP); if (!answers(env.WSL_INTEROP)) throw new Error('UtilAcceptVsock accept4 failed 110'); return (await hostLoadModule()).fromWindows(windowsAnswer); };
  return { sockets, call };
}

test("criterion 1: under WSL a socket that stopped answering falls back to WSL's own, which later readings use alone", async () => {
  const { readHostLoad, wslPowerShell } = await hostLoadModule();
  const { sockets, call } = standIn((s) => s === OWN);
  const windows = wslPowerShell({ call, env: { WSL_INTEROP: DEAD }, exists: (p) => p === OWN });
  const read = () => readHostLoad({ dir: TEST_TMP, wsl: true, windows });
  const { at, ...first } = await read();
  assert.deepEqual(first, { cpu: 90, gpu: 2, disk: 3, freeBytes: 1024 }, 'all three activities and the smaller Windows free space');
  assert.deepEqual(sockets, [DEAD, OWN]);
  await read();
  assert.deepEqual(sockets, [DEAD, OWN, OWN], 'the second reading calls only the remembered socket');
});

test('criterion 2: under WSL a socket that answers at once is called once per reading', async () => {
  const { readHostLoad, wslPowerShell } = await hostLoadModule();
  const { sockets, call } = standIn(() => true);
  const windows = wslPowerShell({ call, env: { WSL_INTEROP: '/run/WSL/42_interop' }, exists: () => true });
  for (let i = 0; i < 2; i += 1) assert.equal((await readHostLoad({ dir: TEST_TMP, wsl: true, windows })).cpu, 90);
  assert.deepEqual(sockets, ['/run/WSL/42_interop', '/run/WSL/42_interop']);
});

test('under WSL, when no socket answers, the reading holds only the project disk\'s free space', async () => {
  const { readHostLoad, wslPowerShell } = await hostLoadModule();
  const { sockets, call } = standIn(() => false);
  const windows = wslPowerShell({ call, env: { WSL_INTEROP: DEAD }, exists: () => true });
  const { at, ...reading } = await readHostLoad({ dir: TEST_TMP, wsl: true, windows, linux: async () => ({}) });
  assert.deepEqual(Object.keys(reading), ['freeBytes']);
  assert.ok(reading.freeBytes > 1024, "the project disk's own free space");
  assert.deepEqual(sockets, [DEAD, OWN]);
  const missing = standIn(() => false);
  await wslPowerShell({ call: missing.call, env: { WSL_INTEROP: DEAD }, exists: () => false })();
  assert.deepEqual(missing.sockets, [DEAD], "without WSL's own socket there is no second try");
});

test('DH-2441 criterion 1: under WSL with no Windows answer, Linux readings fill in and the reading is marked', async () => {
  const { readHostLoad } = await hostLoadModule();
  const linux = async () => ({ cpu: 93, disk: 44, gpu: undefined });
  const { at, ...reading } = await readHostLoad({ dir: TEST_TMP, wsl: true, windows: async () => ({}), linux });
  assert.deepEqual(Object.keys(reading).sort(), ['cpu', 'disk', 'freeBytes', 'inWsl']);
  assert.equal(reading.cpu, 93);
  assert.equal(reading.inWsl, true);
  const answered = await readHostLoad({ dir: TEST_TMP, wsl: true, windows: async () => ({ cpu: 5 }), linux });
  assert.equal(answered.cpu, 5, 'a Windows number is kept');
  assert.equal(answered.inWsl, undefined, 'and then nothing is marked');
  const html = page({ ...reading, at: AT });
  assert.match(fold(topbar(html)), /Read inside WSL/);
  assert.match(readout(topbar(html)), /^CPU 93% · Disk 44% · .* free$/);
});

test('DH-2441 criterion 2: a reading with only free space says load unavailable, with the cause and the remedy', () => {
  const html = topbar(page({ freeBytes: 618 * GB, at: AT }));
  assert.equal(readout(html), 'load unavailable · 618 GB free');
  assert.match(fold(html), /interop has stopped answering.*wsl --shutdown/);
  assert.doesNotMatch(fold(topbar(page({ cpu: 1, freeBytes: GB, at: AT }))), /unavailable|wsl --shutdown/);
});

const shopFixture = () => snapshot('ui-host-load-shop', () => setup(1));

test('a reader that never answers lets every page be served; twenty page loads in a minute cause one reading, none cause none', async (t) => {
  let clock = AT;
  let calls = 0;
  const out = output();
  const dir = install(shopFixture(), { name: 'shop' });
  const extra = { now: () => new Date(clock), hostLoad: () => { calls += 1; return new Promise(() => {}); } };
  startUi(t, [dir], optionsFor(boxFor('host-load'), out, { signals: new EventEmitter(), extra }));
  const url = await pageUrl(out);
  assert.equal(calls, 0, 'no page load, no reading');
  for (let i = 0; i < 20; i += 1, clock += 2500) {
    const res = await fetch(new URL('/p/shop/help', url));
    assert.equal(res.status, 200, `page load ${i + 1} is served`);
    assert.doesNotMatch(await res.text(), /class="host-load"/, 'nothing read yet, no readout');
  }
  assert.equal(calls, 1, 'twenty page loads within a minute, one reading');
});

// DH-1989: the frame drawn in a headless browser, with and without a reading. Without a browser the case is skipped
// with the lookup's reason.
const WIDTHS = [1440, 1200, 1199, 960, 780, 761];
function frameFile(name, hostLoad) {
  const shop = { key: 'hornbook', name: 'hornbook', needsYou: [{ id: 'DH-1' }, { id: 'DH-2' }] };
  const file = path.join(TEST_TMP, `${name}.html`);
  fs.writeFileSync(file, shell([shop], shop, 'overview', '<div data-live="overview"><h1>Overview</h1></div>', { views: REGISTERED, pagePort: 4000, running: 2, hostLoad }));
  return pathToFileURL(file).href;
}

// Runs in the drawn page: opens the menu when `open`, then returns the top bar's height and, for each readout copy that
// shows, where it is, whether it lies wholly inside the window and how many lines it takes.
function readouts(open) {
  if (open) document.querySelector('.menu-button').click();
  return new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))).then(() => ({
    bar: Math.round(document.querySelector('.topbar').getBoundingClientRect().height),
    shown: [...document.querySelectorAll('.host-load')].filter((el) => el.checkVisibility() && el.getBoundingClientRect().height > 0).map((el) => {
      const b = el.getBoundingClientRect();
      return { in: el.closest('.topbar') ? 'topbar' : 'menu', inside: b.left >= 0 && b.top >= 0 && b.right <= innerWidth && b.bottom <= innerHeight, lines: Math.round(b.height / parseFloat(getComputedStyle(el).lineHeight)) };
    }),
  }));
}

let lookup;
try { lookup = findBrowser(); } catch (e) { lookup = { error: e }; }
let browser = null;

// The suite's own hooks end the browser before the file's leak check runs, which a top-level after hook would follow.
describe('the readout, drawn', { skip: lookup.reason ?? false }, () => {
  before(async () => { if (lookup.binary) browser = await openBrowser(lookup.binary); });
  after(async () => { await browser?.close(); });

  test('criteria 2 and 3: the top bar keeps its height and one copy shows inside the window, in the menu below 1200 px', async () => {
    if (lookup.error) throw lookup.error;
    const [withReading, without] = [frameFile('with', { cpu: 58, gpu: 65, disk: 10, freeBytes: 364 * GB, at: AT }), frameFile('without', null)];
    const rows = [], want = [];
    for (const width of WIDTHS) {
      const draw = (url) => inPage(browser, url, { width, scheme: 'dark' }, readouts, false);
      const [seen, bare] = [await draw(withReading), await draw(without)];
      rows.push({ width, bar: seen.bar, shown: seen.shown.map((c) => ({ in: c.in, inside: c.inside, upToTwoLines: c.lines <= 2 })) });
      want.push({ width, bar: bare.bar, shown: [{ in: width >= 1200 ? 'topbar' : 'menu', inside: true, upToTwoLines: true }] });
    }
    assert.deepEqual(rows, want, 'at each width the top bar is as tall as without a reading and exactly one copy shows, wholly inside the window, in at most two lines');
    const closed = await inPage(browser, withReading, { width: 390, scheme: 'dark' }, readouts, false);
    assert.deepEqual(closed.shown, [], '390 px: no copy shows while the menu is closed');
    const opened = await inPage(browser, withReading, { width: 390, scheme: 'dark' }, readouts, true);
    assert.deepEqual(opened.shown.map((c) => [c.in, c.inside]), [['menu', true]], "390 px: the opened menu's copy shows");
  });
});
