// The finished work on Live (DH-2890): a strip of all days since the first with the number of tasks finished on each,
// the tasks of a chosen day, those without a recorded time under a line of their own, and a search over finished and open
// tasks. The answer comes from the kept list of all tasks and the names of the records: no receipt is opened, the list is
// not read again, and a later look answers only what is new. The last case works the page in a real browser.
import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import fs from 'node:fs';
import test, { after, before, describe } from 'node:test';
import { setGitSpawn } from '../components/backlog/lib/ledger.mjs';
import { git, importCommits } from './backlog-helpers.mjs';
import { drawn, findBrowser, openBrowser } from './ui-drawn-browser.mjs';
import { ID, T, clock, project, row, said, serve } from './ui-fun-fixture.mjs';
import { until } from './ui-page-helpers.mjs';
import { withPage } from '../src/ui-inspect.mjs';

// A day is the day of the person who looks; the cases look from one place.
process.env.TZ = 'UTC';
const missing = (e) => { if (e.code === 'ERR_MODULE_NOT_FOUND') return {}; throw e; };
const { find, finishedDays, openTasks, take } = await import('../src/ui-assets/fun/days.mjs').catch(missing);
const { drawDone } = await import('../src/ui-assets/fun/done.mjs').catch(missing);
const made = (fn, what) => assert.equal(typeof fn, 'function', `Live ${what}`);
after(() => setGitSpawn());

const DAY = 86400000, BRANCH = 'refs/remotes/origin/hb/backlog';
const text = (html) => html.replace(/<[^>]*>/g, ' ').replace(/&quot;/g, '"').replace(/\s+/g, ' ').trim();
const iso = (daysAgo, minutes = 0) => new Date(T - daysAgo * DAY + minutes * 60000).toISOString();
// Puts records on the backlog's branch by their names, [task, kind, time]; what stands in them is never read.
function record(shop, ...records) {
  importCommits(shop.dir, BRANCH, [{ files: Object.fromEntries(records.map(([task, kind, at]) => [`receipts/${task}/${at.replace(/[-:.]/g, '')}-${kind}-37b9ad13.json`, 'this text is never read'])) }]);
  git(shop.dir, 'push', '-q', '-f', 'origin', `${BRANCH}:refs/heads/hb/backlog`);
  return git(shop.dir, 'rev-parse', BRANCH);
}
const answered = async (page, query = '') => { const { status, body } = await page.get(`/hb-ui/fun/done.json${query}`); assert.equal(status, 200, 'the finished work has an address'); return JSON.parse(body); };
const daysIn = (html) => [...html.matchAll(/<button[^>]*data-day="([^"]+)"[^>]*>([\s\S]*?)<\/button>/g)].map(([, day, inner]) => [day, Number(/class="fun-day-count">([\d,]+)</.exec(inner)[1])]);
const linksIn = (html) => [...html.matchAll(/<a [^>]*class="fun-did"[^>]*>/g)].map(([tag]) => /href="([^"]+)"/.exec(tag)[1]);
// The page's part as it is drawn over these answers.
const shown = (kept, more = {}) => drawDone({ kept, open: [], several: false, day: null, opened: false, text: '', ...more });

// Sixty tasks finished on five days in a row, 8, 10, 12, 14 and 16 of them, the last today.
const SIXTY = [8, 10, 12, 14, 16].flatMap((n, i) => Array.from({ length: n }, (_, k) => ({ daysAgo: 4 - i, minutes: k }))).map((x, i) => ({ id: `DH-${i + 1}`, ...x }));

test('the strip holds each day with its number, and a day lists exactly its tasks, each with a link to its page', async (t) => {
  made(drawDone, 'draws the days');
  const time = clock(), shop = project('shop', time, { tasks: [...SIXTY.map(({ id }) => row(id, `Task <b>${id}</b>`, 'DONE')), row('DH-99', 'Not finished', 'ACCEPTANCE')] });
  // DH-1 was sent back a day before it was accepted, and a record of another kind came later.
  record(shop, ...SIXTY.map(({ id, daysAgo, minutes }) => [id, 'owner-decision', iso(daysAgo, minutes)]), ['DH-1', 'owner-decision', iso(5)], ['DH-1', 'lesson', iso(1)], ['DH-99', 'owner-decision', iso(2)]);
  const kept = take(null, await answered(await serve(t, time, [shop])));
  const html = shown(kept);
  const wanted = [['2026-12-16', 8], ['2026-12-17', 10], ['2026-12-18', 12], ['2026-12-19', 14], ['2026-12-20', 16]];
  assert.deepEqual(daysIn(html), wanted);
  assert.match(text(html), /60 tasks finished since 16 December 2026/);
  assert.deepEqual(linksIn(html), [], 'no day is open before one is chosen');
  for (const [i, [day]] of wanted.entries()) {
    const open = shown(kept, { day, opened: true });
    const own = SIXTY.filter((x) => x.daysAgo === 4 - i).map(({ id }) => `/p/shop/task/${id}`);
    assert.deepEqual(linksIn(open).sort(), own.sort(), day);
  }
  const first = shown(kept, { day: '2026-12-16', opened: true });
  assert.ok(text(first).includes('DH-1 Task &lt;b&gt;DH-1&lt;/b&gt; 10:00'), `its title as text, never as HTML, and its time: ${text(first)}`);
});

test('a day on which nothing was finished stands in the strip with 0, and today ends it', () => {
  made(finishedDays, 'sorts the finished tasks into days');
  const { days } = finishedDays([{ id: 'DH-1', at: iso(3) }, { id: 'DH-2', at: iso(1) }], iso(0));
  assert.deepEqual(days.map(({ day, tasks }) => [day, tasks.length]), [['2026-12-17', 1], ['2026-12-18', 0], ['2026-12-19', 1], ['2026-12-20', 0]]);
  assert.deepEqual(finishedDays([], iso(0)), { days: [], without: [] });
});

test('a search finds a finished or an open task by its number or a word of its title, and says when there is none', async (t) => {
  made(find, 'finds a task');
  const time = clock();
  const shop = project('shop', time, { tasks: [row('DH-1', 'Shorter checkout', 'DONE'), row('DH-10', 'Clear prices', 'DONE'), row('DH-21', 'Prices at night', 'IMPLEMENTING')] });
  record(shop, ['DH-1', 'owner-decision', iso(1)], ['DH-10', 'owner-decision', iso(1)]);
  const page = await serve(t, time, [shop]);
  const kept = take(null, await answered(page)), open = openTasks(await page.now());
  const results = (words) => shown(kept, { open, text: words });
  for (const words of ['DH-1', 'dh-1', ' 1 ']) assert.equal(linksIn(results(words))[0], '/p/shop/task/DH-1', words);
  assert.deepEqual(linksIn(results('dh-1')), ['/p/shop/task/DH-1'], 'a whole number is one task');
  assert.deepEqual(linksIn(results('PRICES')).sort(), ['/p/shop/task/DH-10', '/p/shop/task/DH-21'], 'a finished and an open task');
  const none = results('zebra <i>');
  assert.deepEqual(linksIn(none), []);
  assert.match(text(none), /No task has “zebra &lt;i&gt;” in its number or title\./);
  const two = [{ project: 'a', id: 'DH-1', title: 'One' }, { project: 'b', id: 'DH-1', title: 'Other' }, { project: 'b', id: 'DH-11', title: 'More' }];
  assert.deepEqual(find(two, 'dh-1').map((x) => x.project), ['a', 'b'], 'the same number in two projects');
});

test('a search names the station at which the page shows an open task, Landing for one in the open landing', async (t) => {
  const time = clock(), shop = project('shop', time, { tasks: [row('DH-5', 'Lamp in the hall', 'VERIFY'), row('DH-6', 'Lamp in the yard', 'VERIFY'), row('DH-7', 'Lamp in the attic', 'UNHEARD')] });
  shop.landing('lane-1', ['DH-5']);
  const page = await serve(t, time, [shop]);
  const kept = take(null, await answered(page)), said = text(shown(kept, { open: openTasks(await page.now()), text: 'lamp' }));
  assert.match(said, /DH-5 Lamp in the hall open, at Landing DH-6 Lamp in the yard open, at Waiting to land DH-7 Lamp in the attic open(?!,)/);
});

test('tasks without a recorded time stand under a line of their own and on no day', async (t) => {
  made(drawDone, 'draws the days');
  const time = clock(), shop = project('shop', time, { tasks: ['DH-1', 'DH-2', 'DH-3', 'DH-4'].map((id) => row(id, `Task ${id}`, 'DONE')) });
  record(shop, ['DH-4', 'owner-decision', iso(1)], ['DH-3', 'verify', iso(2)]);
  const kept = take(null, await answered(await serve(t, time, [shop])));
  const html = shown(kept);
  assert.deepEqual(daysIn(html), [['2026-12-19', 1], ['2026-12-20', 0]]);
  const line = /<details[^>]*data-key="without"[\s\S]*?<\/details>/.exec(html)[0];
  assert.match(text(/<summary>([\s\S]*?)<\/summary>/.exec(line)[1]), /^3 tasks have no recorded time/);
  assert.deepEqual(linksIn(line), ['/p/shop/task/DH-1', '/p/shop/task/DH-2', '/p/shop/task/DH-3']);
  assert.deepEqual(linksIn(html), linksIn(line), 'they stand nowhere else');
});

test('one answer holds everything, a later one only what is new, and neither opens a receipt nor reads the list again', async (t) => {
  const time = clock(), shop = project('shop', time, { tasks: [row('DH-1', 'One', 'DONE'), row('DH-2', 'Two', 'DONE'), row('DH-3', 'Three', 'ACCEPTANCE')] });
  record(shop, ['DH-1', 'owner-decision', iso(2)], ['DH-2', 'owner-decision', iso(1)]);
  const lists = [], gits = [];
  setGitSpawn({ spawn: (cmd, args, opts) => { gits.push(args.join(' ')); return childProcess.spawnSync(cmd, args, { ...opts, windowsHide: true }); } });
  const tip = () => git(shop.dir, 'rev-parse', BRANCH);
  const page = await serve(t, time, [shop], { taskRead: async (_, args) => {
    if (args[0] === 'report') return { ledger: tip(), needsYou: [], done: [] };
    if (args[0] !== 'list') throw new Error('not read in this test');
    lists.push(args.join(' '));
    return { tasks: structuredClone(shop.tasks) };
  } });
  const reads = lists.length;
  const first = await answered(page);
  assert.deepEqual([first.whole, first.projects[0].tasks.map(({ id, title, at }) => [id, title, at])], [true, [['DH-1', 'One', iso(2)], ['DH-2', 'Two', iso(1)]]]);
  const names = () => gits.filter((line) => /ls-tree|diff --name-only/.test(line)).length, asked = names();
  const second = await answered(page, `?since=${encodeURIComponent(first.since)}`);
  assert.deepEqual([second.whole, second.projects[0].tasks], [false, []], 'nothing is new');
  assert.equal(lists.length, reads, 'the kept list of tasks is not read again');
  assert.equal(names(), asked, 'the names are not read again');
  // DH-3 is accepted and DH-1 is opened again, on a newer revision of the backlog.
  shop.tasks[0].stage = 'IMPLEMENTING';
  shop.tasks[2].stage = 'DONE';
  const newer = record(shop, ['DH-3', 'owner-decision', iso(0)]);
  time.forward(6 * 60);
  await page.now();
  await until(() => page.said.some((l) => l.includes(`now reads ledger revision ${newer.slice(0, 12)}`)), 'the newer revision');
  const third = await answered(page, `?since=${encodeURIComponent(second.since)}`);
  assert.deepEqual([third.whole, third.projects[0].tasks], [false, [{ id: 'DH-1', gone: true }, { id: 'DH-3', title: 'Three', at: iso(0) }]]);
  assert.deepEqual([...take(take(take(null, first), second), third).tasks.values()].map((x) => x.id), ['DH-2', 'DH-3']);
  assert.equal(new Set(lists).size, lists.length, 'each revision of the list is read once');
  assert.equal((await answered(page, '?since=another-start:4')).whole, true, 'a page of an earlier start gets everything');
  assert.deepEqual(gits.filter((line) => /receipts\/\S+\.json|cat-file/.test(line)), [], 'no receipt file is opened');
});

test('a backlog that cannot be read is named, never shown as one with nothing finished', async (t) => {
  const time = clock(), shop = project('shop', time);
  const page = await serve(t, time, [shop], { taskRead: async () => { throw new Error('unreadable in this test'); } });
  const said = text(shown(take(null, await answered(page))));
  assert.match(said, /The finished tasks of shop cannot be read\./);
  assert.doesNotMatch(said, /No task is finished yet/);
});

test('DH-2959: the tasks of an opened day say when they began, how long they took, which run built them, how they ended and whether they have pictures, from the records of that day alone', async (t) => {
  made(drawDone, 'draws the days');
  const time = clock(), shop = project('shop', time, { tasks: ['DH-1', 'DH-2', 'DH-3', 'DH-4'].map((id) => row(id, `Task ${id}`, 'DONE')) });
  // DH-1 and DH-4 were finished today, DH-4 built the day before; DH-2 was finished yesterday; DH-3 was built by nobody.
  record(shop, ['DH-1', 'owner-decision', iso(0)], ['DH-4', 'owner-decision', iso(0)], ['DH-3', 'owner-decision', iso(0)], ['DH-2', 'owner-decision', iso(1)]);
  shop.ran(1, 'DH-1', { verdict: 'failed', from: 200, ago: 180, why: 'The price check broke.' });
  shop.ran(2, 'DH-1', { from: 100, ago: 70 });
  shop.ran(4, 'DH-4', { from: 26 * 60, ago: 25 * 60 });
  shop.ran(3, 'DH-2', { from: 30 * 60, ago: 29 * 60 });
  shop.picture(2, 'DH-1');
  const page = await serve(t, time, [shop]), kept = take(null, await answered(page));
  const opened = [], real = fs.readFileSync, spies = [t.mock.method(fs, 'readFileSync', (file, ...rest) => { opened.push(String(file)); return real(file, ...rest); }), t.mock.method(fs.promises, 'readFile', ((was) => (file, ...rest) => { opened.push(String(file)); return was(file, ...rest); })(fs.promises.readFile))];
  const got = await page.get('/hb-ui/fun/day.json?project=shop&tasks=DH-1,DH-3,DH-4');
  for (const spy of spies) spy.mock.restore();
  assert.equal(got.status, 200, 'the details of a day have an address');
  const about = new Map(JSON.parse(got.body).projects[0].tasks.map((d) => [`shop:${d.id}`, d]));
  const html = shown(kept, { day: '2026-12-20', opened: true, about });
  const of = (id) => html.match(/<li[\s\S]*?<\/li>/g).find((li) => li.includes(`/task/${id}"`));
  assert.match(said(of('DH-1')), /DH-1 Task DH-1 10:00 .*started 06:40, took 3 h 20 min/, 'from its first build to its end');
  assert.match(of('DH-1'), new RegExp(`href="/p/shop/workflows/run/${ID(2)}"`), 'the run that built it');
  assert.match(of('DH-1'), /aria-label="Recorded image"/);
  assert.match(said(of('DH-4')), /started 19 Dec,? 08:00, took 1 d 2 h/, 'a build of the day before says its day');
  assert.doesNotMatch(of('DH-4'), /Recorded image/);
  assert.doesNotMatch(said(of('DH-3')), /started|took/, 'what no run built says nothing of one');
  const records = [...new Set(opened.filter((f) => f.endsWith('run-record.json')).map((f) => /runs.([\w-]+).run-record/.exec(f)[1]))].sort();
  assert.deepEqual(records, [ID(1), ID(2), ID(4)], 'the record of the run of another day stays closed');
  for (const query of ['project=nobody&tasks=DH-1', 'project=shop', 'project=shop&tasks=../x']) assert.ok((await page.get(`/hb-ui/fun/day.json?${query}`)).status < 500, query);
});

// The page's own script over a box that draws nothing. day.json answers only when the test calls `answer`, the oldest question first.
async function openedDay(t, keys) {
  const { finishedWork } = await import('../src/ui-assets/fun/done-page.mjs');
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const asked = [], open = [], heard = {}, button = { focus() {}, scrollIntoView() {} };
  const reply = (body) => ({ ok: true, json: async () => body });
  const fake = (name, value) => { const had = Object.getOwnPropertyDescriptor(globalThis, name); Object.defineProperty(globalThis, name, { value, configurable: true, writable: true }); t.after(() => (had ? Object.defineProperty(globalThis, name, had) : delete globalThis[name])); };
  fake('location', { pathname: '/live' });
  fake('document', { hidden: false, addEventListener() {} });
  fake('fetch', (address) => {
    const url = new URL(address, 'http://page');
    if (url.pathname.endsWith('/done.json')) return Promise.resolve(reply({ whole: true, at: iso(0), since: 's:1', projects: keys.map((k, i) => ({ key: k, name: k, tasks: [{ id: 'DH-1', title: 'One', at: iso(0, -2 * i) }, { id: 'DH-2', title: 'Two', at: iso(0, -2 * i - 1) }] })) }));
    asked.push(`${url.searchParams.get('project')} ${url.searchParams.get('tasks')}`);
    return new Promise((done) => { open.push((ok) => done(ok ? reply({ projects: [{ tasks: [{ id: 'DH-1' }, { id: 'DH-2' }] }] }) : { ok: false })); });
  });
  const box = { addEventListener: (kind, fn) => { heard[kind] = fn; }, querySelector: (selector) => (selector.startsWith('[data-day=') ? button : null), cloneNode: () => ({}) };
  const settle = async () => { for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r)); };
  finishedWork({ box, state: () => ({ projects: [] }), morph() {} });
  await settle();
  heard.click({ target: { closest: () => ({ dataset: { day: '2026-12-20' } }) } });
  await settle();
  return { asked, answer: async (ok = true) => { open.shift()(ok); await settle(); }, look: async () => { t.mock.timers.tick(15000); await settle(); } };
}

test('DH-2965: an opened day asks for the tasks of each project once, however slow the answers are', async (t) => {
  const { asked, answer, look } = await openedDay(t, ['a', 'b', 'c']);
  for (let i = 0; i < 3; i++) await answer();
  assert.deepEqual(asked, ['a DH-1,DH-2', 'b DH-1,DH-2', 'c DH-1,DH-2']);
  await look();
  assert.equal(asked.length, 3, 'a later look asks for nothing it knows');
});

test('DH-2965: the tasks of a project that gave no answer are asked for again with the next look, not before', async (t) => {
  const { asked, answer, look } = await openedDay(t, ['a', 'b', 'c']);
  await answer(false);
  await answer();
  await answer();
  assert.deepEqual(asked, ['a DH-1,DH-2', 'b DH-1,DH-2', 'c DH-1,DH-2']);
  await look();
  assert.deepEqual(asked.slice(3), ['a DH-1,DH-2']);
});

let lookup;
try { lookup = findBrowser(); } catch (e) { lookup = { error: e }; }
describe('the finished work in a browser', { skip: lookup.reason ?? false }, () => {
  let browser;
  before(async () => { if (lookup.error) throw lookup.error; browser = await openBrowser(lookup.binary); });
  after(() => browser?.close());

  test('on a phone the arrows of an opened day stand in one line with its name, also with the longest one', async (t) => {
    // Wednesday 30 September 2026 is as long as the name of a day gets.
    const time = clock(Date.parse('2026-10-01T10:00:00.000Z')), shop = project('shop', time, { tasks: [row('DH-1', 'One', 'DONE'), row('DH-2', 'Two', 'DONE')] });
    record(shop, ['DH-1', 'owner-decision', '2026-09-29T10:00:00.000Z'], ['DH-2', 'owner-decision', '2026-09-30T10:00:00.000Z']);
    const page = await serve(t, time, [shop]);
    const seen = await withPage(browser, new URL('/live', page.url).toString(), { width: 390 }, ({ evaluate }) => evaluate(`new Promise((done, fail) => {
      const end = setTimeout(() => fail(new Error('the day is not there')), 20000);
      (function look() {
        const day = document.querySelector('[data-day="2026-09-30"]');
        if (!day) { requestAnimationFrame(look); return; }
        clearTimeout(end);
        day.click();
        const parts = [...document.querySelectorAll('.fun-opened [data-step], .fun-opened h3')], boxes = parts.map((el) => el.getBoundingClientRect());
        done({ name: parts[1].textContent, middles: boxes.map((b) => Math.round(b.top + b.height / 2)), lefts: boxes.map((b) => b.left), right: boxes[2].right <= innerWidth });
      })();
    })`));
    assert.match(seen.name, /^Wednesday,? 30 September 2026$/);
    assert.equal(new Set(seen.middles).size, 1, `the middle heights are ${seen.middles}`);
    assert.deepEqual([seen.lefts, seen.right], [[...seen.lefts].sort((a, b) => a - b), true], 'the day before, the name, the day after');
  });

  test('more than a year of days works by mouse, touch and arrow keys, and with none it says so; neither is cut off', async (t) => {
    made(drawDone, 'draws the days');
    const time = clock();
    const many = Array.from({ length: 420 }, (_, i) => ({ id: `DH-${i + 1}`, ago: 419 - i }));
    const shop = project('shop', time, { tasks: many.map(({ id }) => row(id, `Task ${id} with a title that takes more than one line on a phone and is never cut off`, 'DONE')) });
    record(shop, ...many.map(({ id, ago }) => [id, 'owner-decision', iso(ago)]));
    const page = await serve(t, time, [shop, project('bare', time)]);
    const at = (rel) => new URL(rel, page.url).toString();
    const work = (width, use) => withPage(browser, at('/p/shop/live'), { width }, async ({ sessionId, evaluate }) => {
      const wait = (what) => evaluate(`new Promise((done, fail) => { const end = setTimeout(() => fail(new Error(${JSON.stringify(what)})), 20000); (function look() { if (${what}) { clearTimeout(end); done(); } else requestAnimationFrame(look); })(); })`);
      await wait("document.querySelectorAll('[data-day]').length === 420");
      const place = (selector) => evaluate(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); el.scrollIntoView({ block: 'center', inline: 'center' }); const b = el.getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2 }; })()`);
      const listed = () => evaluate("[document.querySelector('.fun-day[aria-expanded=true]')?.dataset.day ?? null, [...document.querySelectorAll('.fun-opened .fun-did b')].map((b) => b.textContent)]");
      const press = async (key) => { for (const type of ['keyDown', 'keyUp']) await browser.send('Input.dispatchKeyEvent', { type, key, code: key, windowsVirtualKeyCode: { ArrowLeft: 37, ArrowRight: 39, Home: 36 }[key] }, sessionId); };
      return use({ sessionId, evaluate, wait, place, listed, press });
    });
    await work(1440, async ({ sessionId, evaluate, place, listed, press }) => {
      assert.ok(await evaluate("(() => { const s = document.querySelector('.fun-days'); return s.scrollLeft + s.clientWidth >= s.scrollWidth - 2; })()"), 'the strip opens at today');
      const p = await place('[data-day="2026-12-18"]');
      for (const type of ['mousePressed', 'mouseReleased']) await browser.send('Input.dispatchMouseEvent', { type, ...p, button: 'left', clickCount: 1 }, sessionId);
      assert.deepEqual(await listed(), ['2026-12-18', ['DH-418']]);
      await press('ArrowLeft');
      assert.deepEqual(await listed(), ['2026-12-17', ['DH-417']]);
      await press('ArrowRight');
      assert.deepEqual(await listed(), ['2026-12-18', ['DH-418']]);
      await press('Home');
      assert.deepEqual(await listed(), ['2025-10-27', ['DH-1']]);
      assert.equal(await evaluate("(() => { const b = document.activeElement.getBoundingClientRect(); return document.activeElement.dataset.day + (b.left >= 0 && b.right <= innerWidth); })()"), '2025-10-27true', 'the day with the focus is in sight');
      await evaluate("document.querySelector('#fun-find').focus()");
      await browser.send('Input.insertText', { text: '7' }, sessionId);
      assert.equal(await evaluate("document.querySelector('.fun-found .fun-did').getAttribute('href')"), '/p/shop/task/DH-7');
    });
    await work(390, async ({ sessionId, wait, place, listed }) => {
      const p = await place('[data-day="2026-12-19"]');
      await browser.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [p] }, sessionId);
      await browser.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }, sessionId);
      await wait("document.querySelector('.fun-opened')");
      assert.deepEqual(await listed(), ['2026-12-19', ['DH-419']], 'the first touch opens the day');
    });
    await withPage(browser, at('/p/bare/live'), { width: 390 }, ({ evaluate }) => evaluate("new Promise((done) => { (function look() { const p = document.querySelector('.fun-done-lead'); if (p) done(p.textContent); else requestAnimationFrame(look); })(); })"))
      .then((said) => assert.equal(said, 'No task is finished yet.'));
    assert.deepEqual((await drawn(browser, 'Live', at('/live'), { schemes: ['light'] })).map((d) => d.line), []);
  });
});
