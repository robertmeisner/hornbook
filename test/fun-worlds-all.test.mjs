// DH-2949: the work of all projects in one 3D world. Every world that comes with hb plays the sample of several projects without a fault and within the
// limits of a picture; and in a real browser a person plays an hour of the last day of two projects and opens a task of the second one. That case is
// skipped with the reason where there is no browser. What a world is told of several projects is tested in fun-worlds-state.test.mjs.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import test from 'node:test';
import { withPage } from '../src/ui-inspect.mjs';
import { moments } from '../components/fun-worlds/sample.js';
import { worldFacts, worldMoments } from '../src/ui-assets/fun/world-facts.mjs';
import template from '../components/fun-worlds/worlds/_template/index.js';
import { saysWhatItLeavesOut, waiting } from './fun-world-crowd.mjs';
import { finishedWork, Scene } from './fun-world-scene.mjs';
import { labelWords } from '../components/fun-worlds/stage/label-words.js';
import { findBrowser, findFullBrowser, openBrowser } from './ui-drawn-browser.mjs';
import { ID, clock, project, row, serve, worldsFolder } from './ui-fun-fixture.mjs';

const FUN = path.join(import.meta.dirname, '../components/fun-worlds'), WORLDS = fs.readdirSync(path.join(FUN, 'worlds'));

test('the sample of several projects is a busy picture of two projects with the same task numbers', () => {
  const { state } = moments.several, of = (key) => new Set(state.tasks.filter((t) => t.key.startsWith(`${key}:`)).map((t) => t.key.slice(key.length + 1)));
  const [bakery, mill] = [of('bakery'), of('mill')];
  assert.ok(state.tasks.length >= 300 && bakery.size + mill.size === state.tasks.length, `${state.tasks.length} open tasks`);
  assert.ok([...mill].filter((id) => bakery.has(id)).length > 100, 'equal numbers in both projects');
  assert.deepEqual([state.project.key, state.project.name, state.others], ['', 'All projects', []]);
});

test('of all projects a person is called only when more waits in a project whose number was known before', () => {
  const at = (minute) => `2026-12-20T10:0${minute}:00.000Z`, finished = finishedWork([]);
  /** What a world is told at this minute; waiting: how many things wait for a person in each project, or null when nobody knows. */
  const facts = (minute, waiting) => worldFacts({ key: null, finished, history: { at: at(minute), projects: [] }, now: { at: at(minute), computer: null, projects: Object.entries(waiting).map(([key, n]) => (
    { key, name: key, release: null, waiting: n, waits: [], stages: {}, tasks: [], runs: [], landing: null, lately: [], unknown: n === null ? ['waits'] : [] })) } });
  const calls = (...steps) => steps.map((w, i) => facts(i, w)).flatMap((is, i, all) => (i ? worldMoments(all[i - 1], is) : [])).filter((m) => m.kind === 'needs').map((m) => m.count);
  assert.deepEqual(calls({ shop: 1, mill: null }, { shop: 1, mill: 3 }), [], 'the number of the mill is known again, and nothing new waits');
  assert.deepEqual(calls({ shop: 1, mill: null }, { shop: 1, mill: 3 }, { shop: 2, mill: 3 }), [5], 'then one thing more waits in the shop');
  assert.deepEqual(calls({ shop: 1 }, { shop: 1, mill: 3 }), [], 'a project that was not there before');
  assert.deepEqual(calls({ shop: 1, mill: 3 }, { shop: 2, mill: 1 }), [3], 'something new in one project counts, also while another has less');
  assert.deepEqual(calls({ shop: 1, mill: 3 }, { shop: 2, mill: 4 }), [6], 'two projects at once are one call');
  assert.deepEqual(calls({ shop: 1, mill: 3 }, { shop: 1, mill: null }, { shop: 1, mill: 3 }), [], 'a number that was lost for a while');
});

test('the world to copy says how many open tasks it does not draw', () => saysWhatItLeavesOut(template, { most: 1200 }));

for (const world of WORLDS) test(`the world ${world} plays several projects without a fault and within the limits of a picture`, async () => {
  const child = spawn(process.execPath, [path.join(FUN, 'tools/check-world.mjs'), path.join(FUN, 'worlds', world)], { stdio: ['ignore', 'pipe', 'inherit'], windowsHide: true });
  let out = ''; child.stdout.setEncoding('utf8').on('data', (text) => { out += text; });
  const code = await new Promise((ok, no) => { child.on('error', no).on('close', ok); });
  assert.equal(code, 0, out);
  assert.match(out, new RegExp(`shown ${Object.keys(moments).length * 3} moments`), 'every moment of the sample in the three pictures, several projects among them');
  // The time is measured with the real clock, so on a busy computer it says nothing about the world. Every other point counts.
  assert.doesNotMatch(out, /^ {2}- (?!Making the world took )/m);
});

for (const world of WORLDS) test(`in the world ${world} the label of what waits says what to do when it is one thing, and how many when it is three`, async () => {
  const def = (await import(`../components/fun-worlds/worlds/${world}/index.js`)).default, [{ key, title }] = moments.usual.state.tasks;
  for (const tall of [false, true]) for (const [n, says] of [[1, tall ? `1 for you · Accept ${key}` : `1 for you · Accept: ${title}`], [3, '3 for you']]) {
    const sample = waiting(moments.usual, n), scene = new Scene(def, sample, { tall });
    try {
      const thing = scene.things().get('needs'), { head, text } = thing.words ?? labelWords('needs', { state: sample.state }, tall);
      assert.equal(`${head} ${text}`.trim(), says, `${n} waiting, ${tall ? 'on a phone' : 'on a wide page'}`);
    } finally { scene.end(); }
  }
});

test('the legend of every world calls the stations by the names beside them', async () => {
  const names = ['idea', 'refine', 'ready', 'build', 'review', 'waiting'].map((key) => moments.usual.state.stations.find((s) => s.key === key).name);
  const line = names.join(', ').toLowerCase(), legends = [];
  for (const world of WORLDS) legends.push([world, (await import(`../components/fun-worlds/worlds/${world}/index.js`)).default.legend.map((l) => l.means).join(' ')]);
  assert.deepEqual(legends.flatMap(([world, text]) => (text.match(/\b(?:ideas|refining|building|verify|acceptance)\b/gi) ?? []).map((old) => `${world}: ${old}`)), [], 'no old name');
  assert.deepEqual(legends.filter(([, text]) => text.includes(line)).map(([world]) => world), ['first-light', 'popup'], `these two list them: ${line}`);
});

let lookup;
try { lookup = findFullBrowser(); if (!lookup.binary) lookup = findBrowser(); } catch (e) { lookup = { error: e }; }
// As in ui-fun-frame.test.mjs: the page's patience with a world runs slower, because a busy computer is no hanging world.
const PRELOAD = 'if (window === top) { const now = performance.now.bind(performance); performance.now = () => now() / 9; }';

test('a person plays an hour of the last day of all projects in a world and opens a task of the second project', { skip: lookup.reason ?? false }, async (t) => {
  if (lookup.error) throw lookup.error;
  // The replay follows the time of the panel, so it has to go on here.
  const time = { ...clock(Date.now()), now: () => new Date(), ms: () => Date.now() };
  const [shop, mill] = ['shop', 'mill'].map((name) => project(name, time, { tasks: [row('DH-1', `Work of the ${name}`, 'IMPLEMENTING')] }));
  shop.worlds(true);
  shop.work(1, 'DH-1', { minutes: 100 }); mill.work(2, 'DH-1', { minutes: 90 });
  const page = await serve(t, time, [shop, mill], { worlds: worldsFolder('all') }), browser = await openBrowser(lookup.binary, { software3d: true, commandMs: 60000 });
  t.after(() => browser.close());
  await withPage(browser, `${page.url}live?world=_template`, { width: 1440, preload: PRELOAD }, async ({ evaluate }) => {
    // Waits in the page until fn(arg) gives something and answers it.
    const see = (fn, arg = null) => evaluate(`(async () => { for (const end = Date.now() + 40000; Date.now() < end;) { const got = (${fn})(${JSON.stringify(arg)}); if (got) return got; await new Promise((ok) => setTimeout(ok, 30)); } throw new Error('never seen in the page: ' + ${JSON.stringify(String(fn))}); })()`);
    const press = (selector) => see((s) => { const b = document.querySelector(s); b?.click(); return Boolean(b); }, selector);
    const card = (id) => see((about) => { const c = document.querySelector('.fun-card'); return c?.dataset.about === about && { name: c.querySelector('h2').textContent, title: c.querySelector('p').textContent, to: c.querySelector('a:last-child').getAttribute('href') }; }, id);

    await see(() => document.querySelector('html.over-world') && document.querySelector('.fun-signs-of') && document.getElementById('fun-handle'));
    await see(() => { const h = document.getElementById('fun-handle'); h.value = -60; h.dispatchEvent(new Event('input', { bubbles: true })); return true; });
    await press('[data-do="play"]');
    const on = await see(() => { const at = Number(document.getElementById('fun-handle').value); return at > -45 && at < 0 && { at, playing: document.querySelector('[data-do="play"]').textContent }; });
    assert.equal(on.playing, 'Pause', `the hour is being played, ${-on.at} minutes ago`);
    await press('[data-do="play"]');
    // In the past both agents stand there, each with the project it belongs to.
    const agent = `agent:mill:${ID(2)}`;
    assert.deepEqual(await see(() => { const all = [...document.querySelectorAll('[data-choose^="agent:"]')].map((b) => b.dataset.choose).sort(); return all.length && all; }), [agent, `agent:shop:${ID(1)}`]);
    await press(`[data-choose="${agent}"]`);
    assert.deepEqual(await card(agent), { name: 'Agent on mill:DH-1', title: 'Work of the mill', to: `/p/mill/workflows/run/${ID(2)}` });
    await press('[data-do="play"]');
    await see(() => !document.querySelector('[data-do="now"]') && Number(document.getElementById('fun-handle').value) === 0);
    assert.deepEqual(await see(() => ({ frames: document.querySelectorAll('iframe').length, said: document.getElementById('fun-world-said').textContent })), { frames: 1, said: '' }, 'the world has played the hour');
    await press('.fun-card [data-choose="task:mill:DH-1"]');
    assert.deepEqual(await card('task:mill:DH-1'), { name: 'mill:DH-1', title: 'Work of the mill', to: '/p/mill/task/DH-1' });
  });
});
