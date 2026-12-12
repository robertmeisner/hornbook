// DH-1980: the top bar's readout of how busy the computer is. The frame is rendered in-process from a reading; the
// page is started once over a real project with a stand-in reader and a fixed clock, so no PowerShell or /proc read runs.
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';
import { setup, snapshot } from './backlog-helpers.mjs';
import { boxFor, install, optionsFor, output, pageUrl, startUi } from './ui-page-helpers.mjs';
import { shell } from '../src/ui-shell.mjs';

const project = { key: 'shop', name: 'Shop' };
const GB = 2 ** 30;
const AT = Date.parse('2026-12-12T14:47:00.000Z');
// Loaded per test, so the frame and page tests show their own failing assertion before the module exists.
const hostLoadModule = () => import('../src/host-load.mjs');
const page = (hostLoad) => shell([project], project, 'overview', '', { views: [], pagePort: 4000, running: 0, hostLoad });
const topbar = (html) => /<header class="topbar">([\s\S]*?)<\/header>/.exec(html)[1];
const menu = (html) => /<div class="side-body" id="side-body">([\s\S]*?)<\/aside>/.exec(html)[1];
const readout = (html) => /<p class="host-load"[^>]*>([\s\S]*?)<\/p>/.exec(html)?.[1];
const hover = (html) => /<p class="host-load" title="([^"]*)"/.exec(html)?.[1];

test('the top bar shows CPU, graphics, disk and free space with a hover text, and leaves out a number not read', () => {
  const full = page({ cpu: 58, gpu: 65, disk: 10, freeBytes: 364 * GB, at: AT });
  assert.equal(readout(topbar(full)), 'CPU 58% · GPU 65% · Disk 10% · 364 GB free');
  const title = hover(topbar(full));
  for (const word of [/CPU: /, /GPU: /, /Disk: /, /Free: /, /read at \d\d:\d\d/]) assert.match(title, word, `the hover text says ${word}`);
  assert.equal(readout(menu(full)), readout(topbar(full)), 'the opened menu carries the same readout for a phone');

  const noGpu = page({ cpu: 7, disk: 0, freeBytes: 5.5 * GB, at: AT });
  assert.equal(readout(topbar(noGpu)), 'CPU 7% · Disk 0% · 5.5 GB free');
  assert.doesNotMatch(hover(topbar(noGpu)), /GPU/, 'no hover line for a number not read');
  assert.equal(readout(topbar(page({ freeBytes: 2 * GB, at: AT }))), '2.0 GB free');

  for (const none of [null, undefined, { at: AT }]) assert.doesNotMatch(page(none), /class="host-load"/, 'nothing read shows no readout');
});

test('below 760 px the readout sits in the opened menu, so the header keeps its one row', () => {
  const style = /<style>([\s\S]*?)<\/style>/.exec(page({ cpu: 1, at: AT }))[1];
  assert.match(style, /\.side-body \.host-load\{display:none\}/, 'wide, the menu copy is hidden');
  const narrow = /@media \(max-width:760px\)\{[^@]*/g;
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
