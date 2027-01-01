// DH-2959: Live of all projects compares them in the part Projects: each row says what waits,
// runs, is done and stands at each stage of that project, each value leads to the page that lists it, and what cannot be read is named.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { draw } from '../src/ui-assets/fun/draw.mjs';
import { statePath } from '../src/names.mjs';
import { runSources } from '../src/ui-run-sources.mjs';
import { elsewhere, otherRuns } from '../src/ui-work-facts.mjs';
import { clock, connect, partOf, project, row, said, serve, thingIn } from './ui-fun-fixture.mjs';

const TASKS = [row('DH-1', 'Shorter checkout', 'IMPLEMENTING'), row('DH-2', 'Clear prices', 'ACCEPTANCE'), row('DH-3', 'Faster search', 'IMPLEMENTING'), row('DH-4', 'Night colours', 'IDEA'), row('DH-5', 'Kept carts', 'DONE'), row('DH-6', 'One basket', 'DONE'),
  ...[11, 12, 13, 14].map((n) => row(`DH-${n}`, `Waiting work ${n}`, 'READY'))];
const inside = (html) => html.slice(html.indexOf('<div class="fun-page">'), html.indexOf('</main>'));
// The row of one project, and its figure `name`.
const rowOf = (html, key) => new RegExp(`<li [^>]*data-key="project:${key}"[\\s\\S]*?(?=<li [^>]*data-key="project:|</section>|$)`).exec(partOf(html, 'projects'))?.[0] ?? '';
const of = (html, key, name) => thingIn(html, `project:${key}${name ? `:${name}` : ''}`);
const number = ({ says = '' }) => says.match(/\d+/)?.[0] ?? null;

function shopOf(time) {
  const shop = project('shop', time, { tasks: TASKS, needsYou: [{ id: 'DH-2', outcome: 'Acceptance' }, { id: 'DH-2', outcome: 'Decision' }], done: ['DH-5', 'DH-6'].map((id) => ({ id, at: time.iso(30), outcome: 'accepted' })), history: [{ task: 'DH-1', type: 'claim', at: time.iso(60) }] });
  shop.work(1, 'DH-1');
  shop.work(2, 'DH-3', { minutes: 5 });
  Object.assign(shop.runs[1], { status: 'paused' });
  shop.landing('lane-1', ['DH-2']);
  shop.ran(30, 'DH-4', { verdict: 'failed', why: 'The price check broke.', from: 90, ago: 70 });
  return shop;
}
// The history of a project is read in the background, so the page is asked until its mark is there.
async function whole(page, rel = '/live') {
  let body = '';
  for (let i = 0; i < 400 && !body.includes('piles up here'); i += 1) { ({ body } = await page.get(rel)); await new Promise((r) => { setImmediate(r); }); }
  return body;
}

test('each project has a row with its values and their links, also one that is connected and not listed, and none leads to the page that is gone', async (t) => {
  const time = clock(), shop = shopOf(time), shelf = project('shelf', time, { tasks: [row('DH-1', 'Two shelves', 'VERIFY')] }), system = connect(t, time, { shop: 1, mill: 2 });
  const page = await serve(t, time, [shop, shelf]);
  const html = await whole(page), own = inside(html);
  assert.equal(said(/<h2[\s\S]*?<\/h2>/.exec(partOf(html, 'projects'))?.[0] ?? ''), 'Projects');
  const summary = { shop: ['1', '1', '1', '2'], shelf: ['0', '0', '0', '0'] }, stages = { shop: { IDEA: 1, REFINING: 0, READY: 4, IMPLEMENTING: 2, REVIEW: 0, VERIFY: 0, ACCEPTANCE: 1 }, shelf: { IDEA: 0, REFINING: 0, READY: 0, IMPLEMENTING: 0, REVIEW: 0, VERIFY: 1, ACCEPTANCE: 0 } };
  for (const [key, values] of Object.entries(summary)) {
    assert.deepEqual(['waiting', 'running', 'paused', 'done'].map((name) => number(of(html, key, name))), values, key);
    assert.deepEqual(['', 'waiting', 'running', 'paused', 'done', 'stage:READY'].map((name) => of(html, key, name).href), ['live', 'tasks', 'workflows', 'workflows', 'live#part-done', 'tasks?layout=board#stage-READY'].map((rel) => `/p/${key}/${rel}`), key);
    for (const [stage, count] of Object.entries(stages[key])) {
      const { says, href } = of(html, key, `stage:${stage}`);
      assert.deepEqual([number({ says }), href], [String(count), `/p/${key}/tasks?layout=board#stage-${stage}`], `${key} at ${stage}`);
    }
    // DH-3182: the plain names of the board, and the stage's own name on pointing and for a screen reader.
    const tiles = [...rowOf(html, key).matchAll(/<li data-stage="(\w+)"[^>]*><a [^>]*aria-description="([^"]*)"[^>]*><span class="strip-name">([^<]*)</g)];
    assert.deepEqual(tiles.map((m) => m[3]), ['Idea', 'Refinement', 'Ready', 'Build', 'Review', 'Waiting to land', 'To accept'], `${key}: the names of its tiles`);
    for (const [, stage, about, name] of tiles) assert.ok(about.includes(`at the stage ${name} (${stage}).`), `${key}: ${about}`);
    const quiet = [...rowOf(html, key).matchAll(/<li data-stage="(\w+)"[^>]*><a class="[^"]*\bstrip-zero\b/g)].map((m) => m[1]);
    assert.deepEqual(quiet, Object.keys(stages[key]).filter((stage) => !stages[key][stage]), `${key}: every zero and nothing else is quiet`);
  }
  assert.match(of(html, 'shop', 'running').says, /1 run · 1 landing$/);
  assert.match(of(html, 'shop', 'stage:READY').says, /piles up here/);
  assert.match(said(rowOf(html, 'shop')), /Ready: 4 waiting, about 12 days at this pace\./, 'the reason is told');
  assert.doesNotMatch(rowOf(html, 'shelf'), /piles up here/);
  assert.deepEqual([of(html, 'shop', 'open').href, of(html, 'shop', 'open').says], ['/p/shop/workflows?ended=open', '1 open failed attempt in the last 24 hours']);
  assert.deepEqual(of(html, 'shelf', 'open'), {}, 'none is no line');
  const combined = (key) => `/combined-runs?${new URLSearchParams({ machine: 'Studio', system: system.toLowerCase(), project: key })}`;
  const reports = [...partOf(html, 'projects').matchAll(/<a [^>]*href="(\/combined-runs[^"]*)"[^>]*>([\s\S]*?)<\/a>/g)].map((m) => [m[1].replaceAll('&amp;', '&'), said(m[2])]);
  assert.deepEqual(reports, [[combined('shop'), `1 on ${system}`], [combined('mill'), '2 runs'], ['/combined-runs', 'Runs on all systems']]);
  assert.match(said(partOf(html, 'projects')), new RegExp(`mill ${system} · Studio .*2 runs 12 s ago`), 'the connected project that is not listed has its own row');
  assert.doesNotMatch(own, /href="[^"]*\/overview/, 'nothing leads to the page that is gone');
  assert.equal(partOf((await page.get('/p/shop/live')).body, 'projects'), '', 'one project alone is compared with none');
});

test('two checkouts of one backlog keep a row each with their own runs, and what waits, stands and is done is told once', async (t) => {
  const time = clock(), shop = shopOf(time), twin = project('twin', time, { tasks: TASKS, needsYou: shop.needsYou, done: shop.done });
  twin.sameBacklog(shop);
  twin.work(3, 'DH-3', { minutes: 5 });
  const page = await serve(t, time, [shop, twin]), html = await whole(page);
  assert.deepEqual(['waiting', 'running', 'done'].map((name) => number(of(html, 'shop', name))), ['1', '1', '2']);
  assert.equal(number(of(html, 'twin', 'running')), '1', 'the second checkout has its own runs');
  assert.deepEqual(['waiting', 'done', 'stage:READY'].map((name) => of(html, 'twin', name)), [{}, {}, {}]);
  assert.match(said(rowOf(html, 'twin')), /same backlog as shop/i);
  assert.equal([...partOf(html, 'first').matchAll(/data-key="waits:/g)].length / 2, 2, 'each thing that waits is told once');
  assert.equal(number(thingIn(html, 'station:Ready')), '4', 'and each task stands once at its station');
  assert.match(said((await page.get('/p/twin/live')).body), /DH-2 waits for a person/, 'alone the second checkout tells its own');
});

// DH-3116: the second one's task script is refused when the page starts, so its backlog is not read.
test('a checkout whose task script is refused is still known as a second one of the same backlog, and what moved is told once', async (t) => {
  const time = clock(), shop = shopOf(time), twin = project('twin', time, { tasks: TASKS });
  twin.sameBacklog(shop);
  for (const p of [shop, twin]) p.ran(40, 'DH-3', { from: 90, ago: 20 });
  fs.appendFileSync(statePath(twin.dir, 'bin/task.mjs'), '// changed\n');
  const page = await serve(t, time, [shop, twin]);
  await whole(page);
  const now = await page.now(), history = JSON.parse((await page.get('/hb-ui/fun/history.json')).body), html = draw(now, { history });
  assert.equal(number(thingIn(html, 'way:Build and review:Waiting to land')), '1');
  assert.ok(said(partOf(html, 'first')).includes('twin: its backlog cannot be read'));
});

test('a list, a backlog and a report that cannot be read are named, and never a zero', async (t) => {
  const time = clock(), dark = project('dark', time, { tasks: TASKS }), torn = project('torn', time, { tasks: null });
  dark.error = 'the list is broken';
  // DH-3104: the backlog of this one is gone and its run list is locked.
  const lost = project('lost', time, { tasks: TASKS });
  lost.error = 'the list is locked';
  fs.writeFileSync(path.join(lost.dir, '.git/refs/remotes/origin/hb/backlog'), `${'d'.repeat(40)}\n`);
  const system = connect(t, time, { dark: 1, mill: 2 }, { seconds: 400 });
  const page = await serve(t, time, [dark, torn, lost], { reportRead: async (p) => { if (p.dir === lost.dir) throw new Error('no such object'); return { ledger: p.ledger, claims: [] }; } }), html = (await page.get('/live')).body;
  for (const name of ['running', 'paused']) assert.match(of(html, 'dark', name).says ?? '', /not known$/, name);
  assert.equal(number(of(html, 'dark', 'stage:READY')), '4', 'what can be read stands there');
  assert.match(said(rowOf(html, 'torn')), /its tasks cannot be read/);
  assert.deepEqual(of(html, 'torn', 'stage:READY'), {});
  assert.match(said(rowOf(html, 'dark')), new RegExp(`${system} report outdated`));
  assert.match(said(partOf(html, 'projects')), /mill .* Report outdated/);
  const lines = (of) => [...partOf(html, 'first').matchAll(/<li[^>]*>((?:(?!<li).)*?)<\/li>/gs)].map(([, line]) => line).filter((line) => said(line).startsWith(`${of}:`));
  assert.deepEqual(lines('lost').map(said), ['lost: its runs are not known, as the run list cannot be read', 'lost: its backlog cannot be read'], 'what follows from the backlog has no line of its own');
  assert.match(lines('lost')[1], /<a href="\/p\/lost\/tasks">/);
  assert.deepEqual(JSON.parse((await page.get('/hb-ui/fun/history.json')).body).projects.find((p) => p.key === 'lost').unknown, ['its backlog cannot be read'], 'the history says the same, so the page asks for all of it again once it can be read');
  assert.match(of(html, 'torn', 'running').says, /not known$/);
  // DH-3105: with several projects the sentence counts those that are not known, and the part Agents at work names them.
  const now = await page.now(), history = JSON.parse((await page.get('/hb-ui/fun/history.json')).body);
  const top = (body) => said(/<header[\s\S]*?<\/header>/.exec(body)[0]);
  for (const [at, sentence, agents] of [
    ['/live', /No workflow is running that hb ui knows of[^.;]*; 3 projects are not fully known\./, 'the backlogs of torn and lost are read'],
    ['/p/torn/live', /No workflow is running that hb ui knows of[^.]*; builds of torn on another computer are not known\./, 'the backlog is read'],
    ['/p/lost/live', /No workflow is running that hb ui knows of[^.]*; builds of lost on another computer are not known\./, 'the backlog is read'],
  ]) {
    const { body } = await page.get(at), alone = at !== '/live';
    assert.match(said(body), sentence, at);
    assert.ok(said(partOf(body, 'agents')).includes(`No agent is at work that hb ui knows of. Builds on another computer are not known until ${agents}.`), at);
    if (at !== '/p/torn/live') assert.match(top(body), alone ? /^(?!.*\b0 (runs|need you)).*need you not known/ : /^(?!.*\b0 runs).*\b0 need you partial/, `${at}: of torn only the list is lost, and its report tells what waits`);
    // What moved and what is done is in the backlog too, so nothing says zero there. The page draws it once it has the history.
    const state = { ...now, projects: now.projects.filter((p) => !alone || at === `/p/${p.key}/live`) }, drawn = draw(state, { history: { ...history, projects: history.projects.filter((h) => state.projects.some((p) => p.key === h.key)) } });
    for (const key of ['way:Ready:Build and review', 'way:To accept:Done', 'station:Done']) {
      assert.match(thingIn(drawn, key).says ?? '0', /^\D*–\D*$/, `${at}: ${key} has no number`);
      assert.match(new RegExp(`data-key="${key}"[^>]*aria-description="([^"]*)"`).exec(drawn)?.[1] ?? '', alone ? /Not every move is known, as the backlog of (torn|lost) cannot be read\./ : /Not every move is known, as the backlogs of torn and lost cannot be read\./, `${at}: ${key}`);
    }
  }
});

test('a list of reports that cannot be used is named, and without one nothing speaks of other systems', async (t) => {
  const time = clock();
  const bare = await serve(t, time, [project('shop', time), project('shelf', time)]);
  assert.doesNotMatch(partOf((await bare.get('/live')).body, 'projects'), /combined-runs|HB_UI_SOURCES/);
  connect(t, time, {}, { list: { not: 'a list' } });
  const page = await serve(t, time, [project('shop', time), project('shelf', time)]);
  for (const at of ['/live', '/p/shop/live']) assert.match(said(inside((await page.get(at)).body)), /Connected reports unavailable\. Check HB_UI_SOURCES\./, at);
});

test('the number of open failures goes down as a day passes, with no new line in the journal, and the list it leads to is empty then', async (t) => {
  const time = clock(), shop = shopOf(time), page = await serve(t, time, [shop, project('shelf', time)]);
  const seen = async () => [of((await page.get('/live')).body, 'shop', 'open').says ?? null, /data-key="failed:shop:/.test((await page.get('/p/shop/workflows?ended=open')).body)];
  assert.deepEqual(await seen(), ['1 open failed attempt in the last 24 hours', true]);
  time.forward(23 * 3600);
  assert.deepEqual(await seen(), [null, false]);
});

test('a project of its own page says what its other system runs and how fresh that is, beside what runs here', async (t) => {
  const time = clock(), system = connect(t, time, { shop: 2, mill: 1 });
  const { body } = await (await serve(t, time, [shopOf(time)])).get('/p/shop/live');
  assert.match(said(inside(body)), new RegExp(`2 on ${system} 12 s ago`));
  assert.doesNotMatch(inside(body), /project=mill/, 'another project is not told here');
});

// DH-2637: what the reports of the other systems count, in process over reports on a set clock.
test('a report counts the runs in progress, tells two machines of one system apart, and is current for three minutes', () => {
  const at = Date.parse('2026-12-20T10:00:00.000Z'), STATES = ['running', 'queued', 'pending', 'paused', 'passed', 'unknown'];
  const source = (project, system = 'windows', machine = 'Studio') => ({ machine, system, project, file: `${machine}-${system}-${project}.json` });
  const report = (s, states = ['running']) => ({ version: 1, system: s.system, project: s.project, observedAt: new Date(at).toISOString(), warnings: [], runs: states.map((status, i) => ({ run: String(i + 1).repeat(64), attempt: String(i + 2).repeat(64), at: new Date(at - 90000).toISOString(), status, task: 'DH-1', workflow: 'hornbook-task' })) });
  const told = (files, { ms = 0, host = 'wsl' } = {}) => {
    const held = new Map([[path.resolve('sources.json'), files.map(([s]) => s)], ...files.map(([s, r]) => [path.resolve(s.file), r])]);
    const sources = runSources('sources.json', (file) => { if (!held.get(file)) throw new Error('private read error'); return held.get(file); }, host).inProgress(at + ms);
    return { shop: otherRuns({ key: 'shop', name: 'shop' }, sources).map((f) => [f.text.replaceAll('\u00a0', ' '), f.seconds, f.title]), others: elsewhere([{ key: 'shop', name: 'shop' }], sources).map((s) => s.project) };
  };
  const shop = source('Shop'), cafe = source('shop', 'windows', 'Café Nord'), here = source('shop', 'wsl'), games = source('games', 'wsl');
  assert.deepEqual(told([[shop, report(shop, STATES)]], { ms: 180000 }), { shop: [['3 on Windows', 180, 'Reported by Studio']], others: [] }, 'paused, finished and unconfirmed runs are not counted, and three minutes is still current');
  assert.deepEqual(told([[shop, report(shop)], [cafe, report(cafe, [])]]).shop.map(([says]) => says), ['1 on Windows (Studio)', '0 on Windows (Café Nord)']);
  assert.deepEqual(told([[here, report(here)], [games, report(games)]]), { shop: [], others: ['games'] }, 'a report of this system adds nothing to a project that is listed, and brings one that is not');
  assert.deepEqual(told([[here, report(here)]], { host: 'windows' }).shop.map(([says]) => says), ['1 on WSL']);
  assert.deepEqual(told([[shop, report(shop)], [cafe, null]], { ms: 180001 }).shop, [['Windows (Studio) report outdated', null, 'The last report is more than three minutes old.'], ['Windows (Café Nord) report missing', null, 'The report is missing or cannot be used.']]);
});
