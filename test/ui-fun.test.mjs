// Live over the page server (DH-2888): hb ui opens on it and the main menu begins with it, for one project and for all, and its old
// addresses lead to it (DH-2947); its first state stands in the page, what failed or waits for a person first; nothing is
// loaded from outside, no name outside its fixed list is served, and what cannot be read is named and never guessed.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { draw } from '../src/ui-assets/fun/draw.mjs';
import { statePath } from '../src/names.mjs';
import { stateAt } from '../src/ui-assets/fun/past.mjs';
import { readPump } from '../src/ui-pump.mjs';
import { ID, clock, partOf, project, row, said, serve, thingIn } from './ui-fun-fixture.mjs';

const text = (html) => html.replace(/<(script|style)\b[\s\S]*?<\/\1>/g, ' ').replace(/<[^>]*>/g, ' ').replace(/&#39;/g, "'").replace(/\s+/g, ' ').trim();
const TASKS = [row('DH-1', 'Shorter checkout <b>now</b>', 'IMPLEMENTING', { priority: 'high', claimant: 'claude:worker' }), row('DH-2', 'Clear prices', 'VERIFY'), row('DH-3', 'Faster search', 'IMPLEMENTING'), row('DH-4', 'Night colours', 'IDEA')];

// The page's own part, without the frame around it.
const inside = (html) => { const at = html.indexOf('<div class="fun-page">'); assert.ok(at > 0, 'the page has its part'); return html.slice(at, html.indexOf('</main>', at)); };
const menuOf = (html) => [.../<nav class="sections"[\s\S]*?<\/nav>/.exec(html)[0].matchAll(/<a class="([^"]*)"[^>]* href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/g)]
  .map(([, cls, href, inner]) => ({ on: /\bon\b/.test(cls), href, icon: inner.includes('<svg'), name: text(inner.replace(/<span class="nav-cue[\s\S]*$/, '')) }));

test('DH-3004: hb ui opens on Live, on all projects when there are several, and the menu begins with Live, marked while it is open', async (t) => {
  const time = clock(), shop = project('shop', time, { tasks: TASKS }), shelf = project('shelf', time);
  for (const projects of [[shop], [shop, shelf]]) {
    const page = await serve(t, time, projects), many = projects.length > 1;
    for (const [from, to] of [['/', many ? '/live' : '/p/shop/live'], ...projects.map((p) => [`/p/${p.name}`, `/p/${p.name}/live`])]) {
      const { status, location } = await page.get(from);
      assert.deepEqual([status, location], [302, to], `${from} of ${projects.length}`);
      const body = (await page.get(to)).body, menu = menuOf(body), base = to.slice(0, -'/live'.length);
      assert.match(body, new RegExp(`<title>Live · ${base ? base.slice(3) : 'All projects'} `), to);
      assert.deepEqual([menu[0].name, menu[0].href, menu[0].on, menu[0].icon], ['Live', to, true, true], `${to}: Live comes first and has its icon`);
      assert.equal(menu.filter((entry) => entry.on).length, 1, `${to}: one entry is marked`);
      assert.ok(!menu.some((entry) => /overview/i.test(entry.name + entry.href)), `${to}: no entry leads to the old page`);
      const foot = /<footer class="side-foot">([\s\S]*?)<\/footer>/.exec(body)[1];
      assert.doesNotMatch(foot, /\/live|\/fun|Fun mode/, `${to}: no second link at the foot`);
      const other = menuOf((await page.get(`/p/${projects[0].name}/tasks`)).body);
      assert.deepEqual([other[0].name, other[0].href, other[0].on], ['Live', '/p/shop/live', false], 'beside another view it is first and not marked');
    }
  }
});

test('DH-2948: the headline says how many agents are at work, and no bar moves under it, with agents and with none', async (t) => {
  const time = clock(), shop = project('shop', time, { tasks: TASKS });
  shop.work(1, 'DH-1');
  const page = await serve(t, time, [shop, project('mill', time)]);
  const seen = async (key) => { const html = inside((await page.get(`/p/${key}/live`)).body); return { said: text(/<h1[\s\S]*?<\/h1>/.exec(html)?.[0] ?? ''), after: /<\/h1>\s*<(\w+)/.exec(html)?.[1] }; };
  const calm = await seen('mill'), busy = await seen('shop');
  assert.match(calm.said, /No workflow is running/);
  assert.match(busy.said, /1 agent is at work/);
  assert.deepEqual([calm.after, busy.after], ['div', 'div'], 'the parts of the page follow the headline');
  assert.doesNotMatch((await page.get('/hb-ui/fun/fun.css')).body, /fun-pulse|fun-run/, 'and no style of the bar is left');
});

test('DH-2947: every old address of the page leads to the new one with the same project and world', async (t) => {
  const time = clock(), page = await serve(t, time, [project('shop', time, { tasks: TASKS })]);
  const leads = { '/fun': '/live', '/fun?project=shop': '/p/shop/live', '/fun?world=hut': '/live?world=hut', '/fun?project=shop&world=hut': '/p/shop/live?world=hut', '/p/shop/fun': '/p/shop/live', '/p/shop/fun?world=hut': '/p/shop/live?world=hut' };
  for (const [from, to] of Object.entries(leads)) {
    const got = await page.get(from);
    assert.deepEqual([got.status, got.location], [302, to], from);
    assert.equal((await page.get(to)).status, 200, to);
  }
  for (const gone of ['/fun?project=nobody', '/p/nobody/fun', '/p/nobody/live', '/p/shop/live/more', '/live/more']) assert.equal((await page.get(gone)).status, 404, gone);
});

test('the page and its files name no address outside the panel, and an unknown name is not found', async (t) => {
  const time = clock(), page = await serve(t, time, [project('shop', time, { tasks: TASKS })]);
  const { status, body } = await page.get('/live');
  assert.equal(status, 200);
  const files = [...new Set([...body.matchAll(/\/hb-ui\/fun\/[\w.-]+/g)].map((m) => m[0]))].filter((f) => !f.endsWith('.json'));
  assert.ok(files.length >= 1, 'the page loads its own files');
  for (const file of files) {
    const got = await page.get(file);
    assert.equal(got.status, 200, file);
    for (const [, next] of got.body.matchAll(/from '\.\/([\w.-]+)'/g)) if (!files.includes(`/hb-ui/fun/${next}`)) files.push(`/hb-ui/fun/${next}`);
    // The address of the SVG namespace names nothing that is loaded.
    assert.doesNotMatch(got.body.replaceAll('http://www.w3.org/2000/svg', ''), /https?:|\/\/[a-z]+\.[a-z]/i, file);
  }
  assert.doesNotMatch(inside(body).replace(/<!--[\s\S]*?-->/g, ''), /(?:src|href|action)="(?:https?:)?\/\//, 'the page');
  for (const name of ['nothing.mjs', '..%2fui.mjs', '..%2F..%2Fpackage.json', '../ui.mjs', '%2e%2e/ui.mjs', '']) {
    const got = await page.get(`/hb-ui/fun/${name}`);
    assert.equal(got.status, 404, name);
    assert.match(got.body, /Not found/, name);
  }
});

test('at first sight: how many agents work, the landing, then the failure and what waits, then each run once', async (t) => {
  const time = clock();
  const shop = project('shop', time, { tasks: TASKS, needsYou: [{ id: 'DH-4', outcome: 'choose the colours', waitsOn: 'the owner' }] });
  const shelf = project('shelf', time, { tasks: [row('DH-1', 'Label maker', 'IMPLEMENTING')], needsYou: [{ id: 'DH-1', outcome: 'approve the label', waitsOn: 'the owner' }] });
  shop.landed('lane-0', ['DH-9'], { tests: 10, minutes: 20 });
  shop.work(1, 'DH-1', { minutes: 12 });
  shop.work(2, 'DH-3', { minutes: 7, steps: ['implement', 'review-r1'] });
  shelf.work(3, 'DH-1', { minutes: 5 });
  shop.landing('lane-1', ['DH-2']);
  shop.results('lane-1', 'results-bb.json.live', { 'test/a.test.mjs': 'passed', 'test/prices.test.mjs': 'failed' });
  const page = await serve(t, time, [shop, shelf]);
  const { body } = await page.get('/live');
  const own = inside(body), seen = text(own);
  assert.match(text(/<h1[\s\S]*?<\/h1>/.exec(own)?.[0] ?? ''), /3 agents are at work and 1 landing is under way, 1 test file has failed and 2 things wait for a person\./);
  const at = (what) => { const i = seen.indexOf(what); assert.ok(i >= 0, `the page says ${what}`); return i; };
  const attention = [at('test/prices.test.mjs'), at('choose the colours'), at('approve the label')];
  const runs = [[1, 'DH-1', 'Shorter checkout <b>now</b>', 'implement', '12 min'], [2, 'DH-3', 'Faster search', 'review r1', '7 min'], [3, 'DH-1', 'Label maker', 'implement', '5 min']];
  const cards = [...own.matchAll(/<a [^>]*data-key="run:[\s\S]*?<\/a>/g)].map((m) => m[0]);
  assert.equal(cards.length, 3, 'each run stands there once');
  for (const [n, task, title, step, minutes] of runs) {
    const card = cards.find((c) => c.includes(ID(n))) ?? '';
    assert.match(card, new RegExp(`href="/p/sh\\w+/workflows/run/${ID(n)}"`));
    for (const words of [task, title.replace(/<b>|<\/b>/g, (x) => x.replace('<', '&lt;').replace('>', '&gt;')), step, minutes]) assert.ok(text(card).includes(words), `run ${n} shows ${words}: ${text(card)}`);
  }
  assert.ok(Math.max(...attention) < seen.indexOf('Label maker') && Math.max(...attention) < seen.indexOf('Faster search'), 'what failed and what waits stand before the runs');
  assert.ok(!body.includes('checkout <b>now'), 'a title is text, never HTML');
  const [first] = (await page.now('?project=shop')).projects;
  assert.deepEqual(first.landing.failures, ['test/prices.test.mjs']);
  assert.deepEqual([first.landing.done, first.landing.all, first.landing.left], [2, 10, 16], 'the total and the time left come from the last landing');
  assert.deepEqual([first.waiting, first.release, first.stages.IMPLEMENTING, first.tasks[0].holder], [1, 'rel-1', 2, 'claude:worker']);
  assert.doesNotMatch(JSON.stringify(first), new RegExp(`${shop.dir.replace(/[\\]/g, '\\\\\\\\')}|usd|tokens`), 'no path and no cost');
  time.forward(17 * 60);
  assert.equal((await page.now('?project=shop')).projects[0].landing.left, 0);
  assert.match(text((await page.get('/p/shop/live')).body), /longer than the last one took/, 'past the time of the last landing the page promises no end');
});

test('what waits for a person says in plain words what to do, with the title of its task, and leads to it; its question stays there', async (t) => {
  const asks = { 'DH-1': ['Decision', 'Answer groom question'], 'DH-2': ['Acceptance', 'Accept result'], 'DH-3': ['PO approval', 'Approve as Ready'] };
  const time = clock(), shop = project('shop', time, { tasks: TASKS, needsYou: Object.entries(asks).map(([id, [outcome]]) => ({ id, outcome, question: 'Question-Text-Marker', waitsOn: 'human:pat' })) });
  const { body } = await (await serve(t, time, [shop])).get('/p/shop/live');
  for (const [id, [, words]] of Object.entries(asks)) {
    const thing = thingIn(body, `waits:shop:${id}:${words}`);
    for (const say of [id, TASKS.find((x) => x.id === id).title, words]) assert.ok(thing.says.includes(say), `${id} says ${say}: ${thing.says}`);
    assert.equal(Object.values(asks).filter(([, other]) => thing.says.includes(other)).length, 1, `${id} asks for one thing`);
    assert.equal(thing.href, `/p/shop/task/${id}`);
  }
  assert.ok(!body.includes('Question-Text-Marker'));
});

test('what cannot be read is named, and the rest is still shown', async (t) => {
  const time = clock();
  const dark = project('dark', time, { tasks: TASKS });
  dark.error = '/a/secret/folder: the list is broken';
  const torn = project('torn', time, { tasks: TASKS });
  torn.work(1, 'DH-1');
  torn.journal('{"run": "half a li');
  torn.work(2, 'DH-3', { listed: false, minutes: 0 });
  const bare = project('bare', time, { tasks: TASKS });
  bare.landing('lane-1', ['DH-2'], { minutes: 6, commands: [] });
  const lost = project('lost', time, { tasks: null });
  lost.landing('lane-1', ['DH-2']);
  fs.truncateSync(statePath(lost.dir, 'integration/lane/current.json'), 9);
  const page = await serve(t, time, [dark, torn, bare, lost]);
  const { status, body } = await page.get('/live');
  assert.equal(status, 200);
  const answer = await page.now();
  const of = (key) => answer.projects.find((p) => p.key === key);
  assert.equal(of('dark').runs, null);
  assert.ok(of('dark').unknown.some((x) => /runs are not known/.test(x)));
  assert.match(text(body), /dark.{0,40}runs are not known/i);
  assert.match(partOf(body, 'first'), /<a href="\/p\/lost\/tasks">lost: its backlog cannot be read<\/a>/, 'and that line leads to the page that names the reason');
  assert.ok(of('lost').unknown.some((x) => /landing is not known, as its record cannot be read/i.test(x)), 'a torn landing record is not "no landing"');
  assert.ok(!inside(body).includes('/a/secret') && !JSON.stringify(answer).includes('/a/secret'), 'no path is answered');
  assert.deepEqual(of('torn').runs.map((r) => r.id).sort(), [ID(1), ID(2)]);
  assert.deepEqual([of('torn').runs[0].model, of('torn').runs[0].effort], [null, null], 'no record names the model');
  const { landing } = of('bare');
  assert.deepEqual([landing.step, landing.minutes, landing.done, landing.all, landing.left], ['Full check', 6, null, null, null]);
  assert.doesNotMatch(text(/<[^>]*data-key="landing:[\s\S]*?<\/a>/.exec(body)[0]), /test files/, 'no number of tests is shown');
});

test('DH-2898: a record without words of its own is left out of the last ten minutes', async (t) => {
  const time = clock(), shop = project('shop', time, { tasks: TASKS });
  const page = await serve(t, time, [shop]);
  assert.deepEqual((await page.project('shop')).lately, []);
  shop.receipt('DH-1', 'path-change');
  shop.receipt('DH-3', 'claim');
  assert.deepEqual((await page.project('shop')).lately.map((e) => [e.task, e.says]), [['DH-3', 'an agent took it']]);
  assert.doesNotMatch(text((await page.get('/live')).body), /a step was recorded|path change/);
});

test('DH-2959: Live of one project tells the pace, the bottleneck, the pile-up, the pump and the late agent, and a replay none of them', async (t) => {
  const time = clock(), waiting = [11, 12, 13, 14].map((n) => row(`DH-${n}`, `Waiting work ${n}`, 'READY'));
  const shop = project('shop', time, {
    tasks: [...TASKS, ...waiting, row('DH-8', 'Two scales', 'VERIFY'), row('DH-5', 'Kept carts', 'DONE')], needsYou: [{ id: 'DH-4', outcome: 'PO approval', waitsOn: 'human:po' }], done: [{ id: 'DH-5', at: time.iso(30), outcome: 'accepted' }],
    history: [{ task: 'DH-1', type: 'claim', at: time.iso(60) }, { task: 'DH-5', type: 'claim', at: time.iso(30 * 60) }, ...['DH-5', 'DH-6', 'DH-7'].map((task) => ({ task, type: 'verify', at: time.iso(50 * 60) }))],
  });
  for (const n of [21, 22, 23]) shop.ran(n, 'DH-5', { from: 80 + n, ago: 60 + n });
  shop.work(1, 'DH-1', { minutes: 50 });
  shop.work(2, 'DH-3', { minutes: 5 });
  const page = await serve(t, time, [shop], { pump: async () => 'Pump: running, up to 2 builds and 1 groom' });
  const wait = async (rel, holds) => { let body = ''; for (let i = 0; i < 400; i += 1) { ({ body } = await page.get(rel)); if (holds(body)) break; await new Promise((r) => { setImmediate(r); }); } return body; };
  const live = inside(await wait('/p/shop/live', (h) => h.includes('Pump:') && h.includes('piles up here')));
  const lines = ['Last 3 days: 1 task started and 1 landed per day. Last 24 hours: 1 started and 0 landed, so landing is behind. At 1 a day, the tasks from “Ready” to “Waiting to land” take about 8 days.', 'Bottleneck: landing. Fewer tasks landed than started 2 days running.', 'Ready: 4 waiting, about 6 days at this pace.'], way = said(partOf(live, 'way'));
  for (const line of [...lines, 'piles up here']) assert.ok(way.includes(line), `From idea to done tells: ${line}\n${way}`);
  assert.match(thingIn(live, 'station:Ready').says, /piles up here/, 'the mark stands at its station');
  assert.match(said(live), /Pump: running, up to 2 builds and 1 groom/);
  assert.match(thingIn(live, `run:${ID(1)}`).says, /over usual by 30 min/);
  assert.doesNotMatch(thingIn(live, `run:${ID(2)}`).says, /usual/, 'an agent within the usual time says nothing of it');
  assert.match(said(partOf(live, 'first')), /DH-4 waits for a person.*Approve/, 'what waits says what to do');
  const now = await page.now('?project=shop'), history = JSON.parse((await page.get('/hb-ui/fun/history.json?project=shop')).body), at = time.ms() - 20 * 60000;
  const then = said(draw(stateAt(now, history, at), { at, history }));
  assert.match(then, /DH-1/, 'the replay shows that time');
  assert.match(then, /From idea to done On each arrow: tasks in the last hour/, 'the heading of the stations and the line under it');
  for (const only of [...lines, 'piles up here', 'Pump:', 'over usual', 'Approve']) assert.ok(!then.includes(only), `known for now only: ${only}`);
});

test('DH-2182: the pump line says how the pump runs, that it is stopped, or why it is not known, and one that never answers is asked once and holds no page', async (t) => {
  const time = clock(), shop = project('shop', time), held = async () => ({ pid: 4242 });
  const status = (more) => ({ schema: 1, pid: 4242, phase: 'cycle', startedAt: time.iso(60), lastCycleAt: time.iso(1), grooms: 1, builds: 2, ...more });
  for (const [readStatus, probe, says] of [
    [() => status({ land: true, economy: true, pool: { total: 5, roles: { build: 2, 'small-fix': 1, refine: 1 } } }), held, 'running, economy: agent pool total 5, build 2, small-fix 1, refine 1, landing'],
    [() => status({ land: false }), held, 'running, builds 2, grooms 1, not landing (started without --land)'],
    [() => null, async () => null, 'stopped'],
    [() => status(), async () => new Error('the pump lock probe failed (EACCES)'), 'unknown (the pump lock probe failed (EACCES))'],
    [() => { throw new Error('status read broke\nsecond line'); }, held, 'unknown (status read broke)'],
  ]) assert.equal(await readPump({ dir: shop.dir, io: { readStatus, probe } }), `Pump: ${says}`);
  let asked = 0;
  const page = await serve(t, time, [shop, project('shelf', time)], { pump: ({ dir }) => { asked += dir === shop.dir ? 1 : 0; return new Promise(() => {}); } });
  for (let i = 0; i < 20; i += 1, time.forward(2.5)) {
    const { status: code, body } = await page.get('/p/shop/live');
    assert.deepEqual([code, /Pump:/.test(inside(body))], [200, false], `opened ${i + 1} times`);
  }
  assert.equal(asked, 1);
  const known = await serve(t, time, [shop, project('shelf', time)], { pump: async () => 'Pump: stopped' });
  let own = '';
  for (let i = 0; i < 400 && !own.includes('Pump: stopped'); i += 1) { own = inside((await known.get('/p/shop/live')).body); await new Promise((r) => { setImmediate(r); }); }
  assert.match(own, /Pump: stopped/);
  assert.doesNotMatch(inside((await known.get('/live')).body), /Pump:/, 'all projects together have no pump');
});

test('DH-2984: a delivered task shows the check it waits for and no holder; a task in work shows who holds it', async (t) => {
  const time = clock(), accept = { outcome: 'Acceptance', waitsOn: 'claude:coord', person: false }, check = { line: '#2', text: 'walk the export page on staging' };
  const shop = project('shop', time, {
    tasks: [row('DH-1', 'Weekly numbers', 'ACCEPTANCE', { claimant: 'claude:timed' }), row('DH-2', 'Export page', 'ACCEPTANCE', { claimant: 'claude:untimed' }),
      row('DH-3', 'Faster search', 'IMPLEMENTING', { claimant: 'claude:worker' }), row('DH-4', 'Clear prices', 'ACCEPTANCE', { claimant: 'claude:agent' })],
    needsYou: [{ ...accept, id: 'DH-2', result: 'Export page', waitsOn: 'human:robert', person: true, check }, { ...accept, id: 'DH-4', result: 'Clear prices', check }],
    waiting: [{ id: 'DH-1', outcome: 'Acceptance', result: 'Weekly numbers', line: '#2', until: '2027-01-02T03:15:00.000Z' }],
  });
  const page = await serve(t, time, [shop]), { body } = await page.get('/p/shop/live');
  const says = (id) => said(new RegExp(`<a [^>]*data-key="task:shop:${id}"[^>]*aria-description="([^"]*)"`).exec(body)?.[1] ?? '');
  assert.match(says('DH-1'), /It waits until 2 Jan 2027, 03:15 UTC for its check after landing \(#2\)\. Next,/);
  for (const id of ['DH-2', 'DH-4']) assert.match(says(id), /It waits for its check after landing \(#2\): walk the export page on staging\. Next,/, id);
  for (const id of ['DH-1', 'DH-2', 'DH-4']) assert.doesNotMatch(says(id), /holds it/, id);
  assert.match(says('DH-3'), /claude:worker holds it\./);
  const first = said(partOf(body, 'first'));
  assert.match(first, /DH-2 waits for its check after landing \(#2\): walk the export page on staging/);
  assert.doesNotMatch(first, /waits for a person|Accept result|DH-1|DH-4/, 'nobody else is asked');
  const now = await page.project('shop');
  assert.deepEqual(now.tasks.map((x) => [x.id, x.holder]), [['DH-1', null], ['DH-2', null], ['DH-3', 'claude:worker'], ['DH-4', null]]);
  assert.equal(now.waiting, 1);
});
