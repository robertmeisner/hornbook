// Live in the frame of the other views (DH-2947), in a real browser: the menu and the choice of project stand beside the
// page on a wide window and on a phone, and the frame's own refresh touches neither a replay nor an open day. Without a
// browser the cases are skipped with the reason.
import assert from 'node:assert/strict';
import test, { after, before, describe } from 'node:test';
import { ledgerTip } from '../src/ui-project.mjs';
import { withPage } from '../src/ui-inspect.mjs';
import { git } from './backlog-helpers.mjs';
import { drawn, findBrowser, openBrowser } from './ui-drawn-browser.mjs';
import { clock, connect, partOf, project, row, said, serve, thingIn } from './ui-fun-fixture.mjs';
import { finishedWork } from '../components/fun-worlds/stage/finished.js';
import { worldFacts } from '../src/ui-assets/fun/world-facts.mjs';

const TASKS = () => [row('DH-1', 'A basket that remembers what a person put in it', 'IMPLEMENTING'), row('DH-2', 'Clear prices', 'VERIFY'), row('DH-3', 'Gift cards', 'DONE'), row('DH-4', 'Night colours', 'REFINING')];
let lookup;
try { lookup = findBrowser(); } catch (e) { lookup = { error: e }; }

const barOf = (html) => said(/<header[\s\S]*?<\/header>/.exec(html)[0]);

// DH-3077: the journal of this computer ended 13 days ago, and its backlog was fetched yesterday with newer records.
test('Live of a project that is worked on from another computer says so, how old its reading is and what is switched off', async (t) => {
  const time = clock(), ready = [11, 12].map((n) => row(`DH-${n}`, `Waiting work ${n}`, 'READY'));
  const shop = project('shop', time, { tasks: [...TASKS(), ...ready], needsYou: [{ id: 'DH-2', outcome: 'Acceptance', waitsOn: 'human:robert' }] });
  shop.elsewhere();
  // Nothing newer can be fetched, so the reading of yesterday stays the last one.
  const page = await serve(t, time, [shop], { fetchNewest: async () => { throw new Error('offline'); }, pump: async () => 'Pump: running, up to 2 builds and 1 groom', hostLoad: async () => ({ cpu: 63, at: time.ms() }) });
  await page.get('/p/shop/live'); // The load and the pump are read in the background, so they are there at the second look.
  const { body } = await page.get('/p/shop/live'), words = said(body);
  assert.doesNotMatch(words, /No workflow is running|No agent is at work|Nothing is landing/);
  assert.match(words, /Remote mode: shop is worked on from another computer, 2 tasks are ready to be built and 1 thing waits for a person\./);
  assert.match(words, /The backlog was read 1 d 0 h ago\. Landings and the steps of a run are switched off/);
  assert.match(said(partOf(body, 'agents')), /No build on another computer is on record\.$/);
  assert.match(said(partOf(body, 'landing')), /Switched off in remote mode\.$/);
  assert.match(barOf(body), /runs off/);
  assert.doesNotMatch(words, /Pump:|test places|% busy|CPU|\b\d+ runs?\b/);
});

// DH-3081: what the backlog says is being built, and nothing of this computer accounts for.
test('a task taken on another computer is a card in Agents at work, also in remote mode and while Archon’s run list cannot be read', async (t) => {
  const time = clock(), [shop, far, dark] = ['shop', 'far', 'dark'].map((name) => project(name, time, { tasks: TASKS() }));
  far.elsewhere();
  dark.error = 'the list is locked';
  for (const p of [shop, far, dark]) p.taken('DH-1');
  const page = await serve(t, time, [shop, far, dark], { fetchNewest: async () => { throw new Error('offline'); } });
  for (const name of ['shop', 'far', 'dark']) {
    const { body } = await page.get(`/p/${name}/live`), { href, says } = thingIn(partOf(body, 'agents'), `elsewhere:${name}:DH-1`);
    assert.equal(href, `/p/${name}/task/DH-1`, `${name}: the card leads to the task`);
    assert.match(says, /DH-1 A basket that remembers what a person put in it being built on another computer taken by codex:w1 23 min ago$/, name);
    assert.doesNotMatch(says, /step|sign of life|in all|usual/, `${name}: it claims nothing more`);
    assert.match(said(body), /1 agent is at work/, name);
    assert.match(barOf(body), /1 run\b/, name);
  }
  assert.match(said((await page.get('/p/dark/live')).body), /the runs of dark are not known.*its runs are not known, as the run list cannot be read/, 'the runs of this computer are still named as not known');
  assert.match((await page.get('/p/dark/live')).body, /<span class="dash" title="[^"]*the list is locked[^"]*">partial</);
});

// DH-3122: an older release tells no title with a claim.
test('while the task list is late a run here has the title its claim tells, and a claim without one gives a card that gets its title with the list', async (t) => {
  const time = clock(), shop = project('shop', time, { tasks: TASKS() }), list = Promise.withResolvers();
  shop.taken('DH-1');
  shop.claims[0].title = shop.tasks[0].title;
  shop.work(1, 'DH-1');
  shop.taken('DH-4');
  let started = false; // the start waits for its own reading of the list, which fails, so the first look asks for it again
  t.after(() => list.resolve());
  const taskRead = async (_, [what]) => { if (what !== 'list' || !started) throw new Error('not read in this test'); await list.promise; return { tasks: shop.tasks }; };
  const page = await serve(t, time, [shop], { startWaitMs: 50, taskRead });
  started = true;
  const cards = async () => { const agents = partOf((await page.get('/p/shop/live')).body, 'agents'); return [agents.match(/data-key="run:[^"]*"/)[0].slice(10, -1), 'elsewhere:shop:DH-4'].map((key) => thingIn(agents, key).says); };
  const [run, bare] = await cards();
  assert.match(bare, /^Build of DH-4 being built on another computer/);
  assert.match(run, /DH-1 A basket that remembers what a person put in it/);
  list.resolve();
  const [after, named] = await cards();
  assert.match(after, /DH-1 A basket that remembers what a person put in it/);
  assert.match(named, /^Build of DH-4 Night colours being built on another computer/);
});

test('the sentence, the counter and the 3D worlds count a build elsewhere with the agents here, and none names a stopped one', async (t) => {
  const time = clock(), shop = project('shop', time, { tasks: TASKS() }), shelf = project('shelf', time, { tasks: TASKS() });
  shop.work(1, 'DH-1');
  shelf.taken('DH-1');
  const page = await serve(t, time, [shop, shelf]), { body } = await page.get('/live');
  assert.match(said(body), /2 agents are at work/);
  assert.match(barOf(body), /2 runs/);
  const now = await page.now(), history = JSON.parse((await page.get('/hb-ui/fun/history.json')).body), told = (key) => worldFacts({ now, history, finished: finishedWork([]), key }).state;
  assert.equal(told(null).agents.length, 2);
  for (const [key, other] of [['shop', 'shelf'], ['shelf', 'shop']]) {
    assert.deepEqual(told(key).others.map((o) => [o.key, o.agents, o.stopped]), [[other, 1, 0]], `the world of ${key}`);
    assert.equal(told(key).agents.length, 1);
    const figure = (name) => thingIn(partOf(body, 'projects'), `project:${key}:${name}`).says;
    assert.deepEqual([figure('running'), figure('paused')], ['1 run', '0 paused'], `the figures of ${key}`);
  }
});

// DH-3104: a task that was left lying stays with its holder in the backlog, and nobody hears of it.
test('a task elsewhere of which nothing was heard for hours is in no number and stands in one fold, until its holder writes again', async (t) => {
  const time = clock(), [shop, shelf, idle] = ['shop', 'shelf', 'idle'].map((name) => project(name, time, { tasks: TASKS() }));
  const took = (p, id, seen) => p.claims.push({ id, actor: 'codex:w1', at: time.iso(9 * 60), seen: time.iso(seen) });
  shop.work(1, 'DH-1');
  took(shelf, 'DH-1', 7 * 60);
  took(shelf, 'DH-4', 5);
  took(idle, 'DH-1', 8 * 60);
  const page = await serve(t, time, [shop, shelf, idle]), { body } = await page.get('/live'), agents = partOf(body, 'agents'), running = (key) => thingIn(partOf(body, 'projects'), `project:${key}:running`).says;
  assert.match(said(body), /2 agents are at work/);
  assert.match(barOf(body), /2 runs/);
  assert.deepEqual(['shop', 'shelf', 'idle'].map(running), ['1 run', '1 run', '0 runs']);
  assert.match(thingIn(agents, 'elsewhere:shelf:DH-4').says, /taken by codex:w1 9 h 0 min ago$/, 'an old claim with a new record keeps its card');
  assert.equal(thingIn(agents, 'elsewhere:shelf:DH-1').says, undefined);
  const folds = agents.match(/<details[\s\S]*?<\/details>/g) ?? [];
  assert.equal(folds.length, 1);
  assert.match(said(folds[0]), /^2 tasks taken on another computer, nothing heard lately/);
  for (const [key, hours] of [['shelf', 7], ['idle', 8]]) {
    const { href, says } = thingIn(folds[0], `quiet:${key}:DH-1`);
    assert.equal(href, `/p/${key}/task/DH-1`);
    assert.match(says, new RegExp(`^DH-1 A basket .* ${key}: taken by codex:w1, nothing heard for ${hours} h 0 min$`));
  }
  assert.doesNotMatch(said(folds[0]), /ended|stopped|failed|given up/, 'it claims no more than that nothing was heard');

  const now = await page.now(), history = JSON.parse((await page.get('/hb-ui/fun/history.json')).body), told = (key) => worldFacts({ now, history, finished: finishedWork([]), key }).state;
  assert.equal(told(null).agents.length, 2);
  assert.deepEqual([told('shelf').agents.map((a) => a.task), told('shelf').tasks.find((x) => x.key === 'DH-1').agent], [['DH-4'], null]);
  assert.deepEqual(told('shop').others.map((o) => [o.key, o.agents]), [['shelf', 1], ['idle', 0]]);
  const moving = [...partOf(body, 'way').matchAll(/<a class="fun-token busy" data-key="([^"]*)"/g)].map(([, key]) => key).sort();
  assert.deepEqual(moving, ['task:shelf:DH-4', 'task:shop:DH-1'], 'only what is worked on moves at its station');

  const alone = (await page.get('/p/idle/live')).body;
  assert.match(said(alone), /No workflow is running\./);
  assert.match(barOf(alone), /0 runs/);
  assert.match(said(partOf(alone, 'agents')), /No agent is at work\..* 1 task taken on another computer, nothing heard lately DH-1 /);
  assert.match(said(partOf(alone, 'way')), /1 Build/, 'the task still stands at its station');
});

test('with every project in remote mode the counter names those whose runs are not known beside a build of another one', async (t) => {
  const time = clock(), [far, shelf] = ['far', 'shelf'].map((name) => project(name, time, { tasks: TASKS() }));
  for (const p of [far, shelf]) p.elsewhere();
  far.taken('DH-1');
  const page = await serve(t, time, [far, shelf], { fetchNewest: async () => { throw new Error('offline'); } }), { body } = await page.get('/live');
  assert.match(barOf(body), /1 run partial/);
  assert.match(body, /<span class="dash" title="Not counted, in remote mode: shelf">partial</);
});

describe('Live beside the menu, in a browser', { skip: lookup.reason ?? false }, () => {
  let browser;
  before(async () => { if (lookup.error) throw lookup.error; browser = await openBrowser(lookup.binary); });
  after(() => browser?.close());

  // Opens an address and hands on `see(fn)`, which waits in the page until fn() gives something and answers it.
  const open = (address, { width, preload }, use) => withPage(browser, address, { width, preload }, ({ evaluate }) =>
    use((fn) => evaluate(`(async () => { for (const end = Date.now() + 20000; Date.now() < end;) { const got = (${fn})(); if (got) return got; await new Promise((ok) => setTimeout(ok, 50)); } throw new Error('never seen in the page: ' + ${JSON.stringify(String(fn))}); })()`)));

  function busy(time) {
    const shop = project('shop', time, { tasks: TASKS() });
    shop.receipt('DH-3', 'owner-decision');
    git(shop.dir, 'push', '-q', '-f', 'origin', 'refs/remotes/origin/hb/backlog:refs/heads/hb/backlog');
    shop.landed('lane-0', ['DH-9'], { tests: 4 });
    shop.work(1, 'DH-1');
    shop.landing('lane-1', ['DH-2']);
    shop.results('lane-1', 'results-bb.json.live', { 'test/a.test.mjs': 'passed', 'test/prices.test.mjs': 'failed' });
    return shop;
  }

  // DH-2959: a folder with something for every part of Live to tell.
  function whole(shop, time) {
    shop.tasks.push(row('DH-5', 'Kept carts', 'DONE'), ...[11, 12, 13, 14].map((n) => row(`DH-${n}`, `Waiting work ${n}`, 'READY')));
    Object.assign(shop, { needsYou: [{ id: 'DH-2', outcome: 'Acceptance', waitsOn: 'human:robert' }], done: [{ id: 'DH-3', at: time.iso(1), outcome: 'accepted' }],
      history: [{ task: 'DH-1', type: 'claim', at: time.iso(60) }, { task: 'DH-3', type: 'claim', at: time.iso(30 * 60) }, { task: 'DH-3', type: 'verify', at: time.iso(50 * 60) }] });
    for (const n of [21, 22, 23]) shop.ran(n, 'DH-3', { from: 80 + n, ago: 60 + n });
    shop.picture(23, 'DH-3');
    shop.ran(30, 'DH-2', { verdict: 'failed', why: 'The price check broke.', from: 90, ago: 70 });
    shop.work(2, 'DH-4', { minutes: 50 });
    return shop;
  }

  test('on a wide window and on a phone the menu and the choice of project stand beside the page, and nothing is cut off', async (t) => {
    const time = clock(Date.now()), shop = whole(busy(time), time);
    connect(t, time, { shop: 1, 'a-connected-project-with-a-long-name': 2 });
    const page = await serve(t, time, [shop, project('shelf', time)], { pump: async () => 'Pump: running, up to 2 builds and 1 groom' });
    // The history and the pump are read in the background, so the parts are there before the page is looked at.
    for (let i = 0; i < 400; i += 1) { const { body } = await page.get('/p/shop/live'); if (body.includes('Pump:') && body.includes('piles up here')) break; await new Promise((ok) => { setImmediate(ok); }); }
    for (const at of ['live', 'p/shop/live']) {
      const told = at === 'live' ? ['Projects', 'piles up here', '1 open failed attempt', 'Runs on all systems', 'over usual'] : ['Bottleneck: ', 'piles up here', 'Pump: running', '1 open failed attempt', 'over usual'];
      for (const width of [1440, 390]) await open(page.url + at, { width }, async (see) => {
        const parts = await see(`() => { const text = document.querySelector('.fun-page')?.textContent; if (!text) return null; const day = [...document.querySelectorAll('[data-day]')].at(-1); if (!day) return null; if (!document.querySelector('.fun-opened')) day.click(); if (!/took \\d/.test(document.querySelector('.fun-opened')?.textContent)) return null; const cut = [...document.querySelectorAll('.part-projects *,.fun-opened *')].filter((el) => el.scrollWidth > el.clientWidth + 1 && getComputedStyle(el).display !== 'inline' && !el.closest('.sr')).map((el) => el.outerHTML.slice(0, 120)); return { lost: ${JSON.stringify(told)}.filter((x) => !text.includes(x)), cut }; }`);
        assert.deepEqual(parts, { lost: [], cut: [] }, `${at} at ${width}: the parts are there and whole`);
        const seen = await see(() => {
          const strip = document.querySelector('.fun-time'), side = document.querySelector('.sidebar');
          if (!strip) return null;
          const ended = () => { for (const a of document.getAnimations()) if (a.effect.getComputedTiming().endTime !== Infinity) a.finish(); };
          const places = [...document.querySelectorAll('#project-switcher option')].map((o) => o.value), button = document.querySelector('.menu-button');
          const under = (el) => { const b = el.getBoundingClientRect(); return el.contains(document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2)); };
          if (button.checkVisibility()) button.click();
          const reached = [...document.querySelectorAll('nav.sections a')].map((a) => { a.scrollIntoView({ block: 'nearest' }); return under(a); });
          const apart = () => strip.getBoundingClientRect().left - side.getBoundingClientRect().right;
          const wide = innerWidth > 760, unfolded = wide ? apart() : 0;
          ended();
          document.documentElement.dataset.menu = 'folded';
          ended();
          const folded = wide ? apart() : 0, left = strip.getBoundingClientRect().left;
          delete document.documentElement.dataset.menu;
          const lines = (el) => { const range = document.createRange(); range.selectNodeContents(el); return new Set([...range.getClientRects()].map((r) => Math.round(r.top))).size; };
          return { places, reached, unfolded, folded, left, broken: wide ? [...document.querySelectorAll('.fun-name')].filter((e) => !/ /.test(e.textContent) && lines(e) > 1).map((e) => e.textContent) : [],
            sideways: document.documentElement.scrollWidth - document.documentElement.clientWidth, chosen: document.getElementById('project-switcher').value };
        });
        const what = `${at} at ${width}`;
        assert.deepEqual(seen.places, ['/live', '/p/shop/live', '/p/shelf/live'], `${what}: another project, or all of them, stays on Live`);
        assert.equal(seen.chosen, `/${at}`, what);
        assert.ok(seen.reached.length >= 8 && seen.reached.every(Boolean), `${what}: every entry of the menu can be pressed: ${seen.reached}`);
        assert.deepEqual([seen.unfolded, seen.folded, seen.sideways, seen.broken], [0, 0, 0, []], `${what}: the strip starts where the menu ends, open and folded, nothing scrolls sideways and no name of a station breaks`);
        assert.equal(seen.left, width === 1440 ? 64 : 0, what);
      });
      assert.deepEqual((await drawn(browser, at, page.url + at)).map((d) => d.line), []);
    }
  });

  test('DH-2966: the ground of Live stands still and still follows scrolling, another view keeps its drift, and the marks of the strip stand on whole pixels', async (t) => {
    const time = clock(Date.now()), page = await serve(t, time, [busy(time)]);
    // What moves each colour field and the streaks: with time (auto) or with scrolling.
    const ground = () => { const parts = [...document.querySelectorAll('.backdrop>:is(.aura,.streaks)')]; return parts.length === 4 && parts.map((el) => { const { animationName, animationTimeline } = getComputedStyle(el), by = animationTimeline.split(', '); return animationName.split(', ').map((name, i) => (name === 'none' ? name : `${name} ${by[i % by.length] === 'auto' ? 'time' : 'scroll'}`)).join(' + '); }); };
    for (const at of ['live', 'p/shop/live']) await open(page.url + at, { width: 1440 }, async (see) => {
      assert.deepEqual(await see(ground), ['hb-rise-1 scroll', 'none', 'hb-rise-3 scroll', 'hb-stretch scroll'], at);
      const lefts = await see(() => { const marks = [...document.querySelectorAll('.fun-marks i')]; return marks.length && marks.map((el) => getComputedStyle(el).left); });
      for (const left of lefts) assert.match(left, /^\d+px$/, `${at}: a mark on a whole pixel`);
    });
    await open(`${page.url}p/shop/workflows`, { width: 1440 }, async (see) => {
      assert.deepEqual(await see(ground), ['hb-drift time + hb-rise-1 scroll', 'hb-drift time', 'hb-drift time + hb-rise-3 scroll', 'hb-streak time + hb-stretch scroll']);
    });
  });

  // The control with its picture, the open list, and what either of them covers.
  const choice = () => {
    const control = document.querySelector('#fun-choice>summary'), title = document.getElementById('fun-now-said');
    if (!control || !title || !document.querySelector('.fun-time')) return null;
    const box = (el) => el.getBoundingClientRect(), a = box(control), b = box(title), range = document.createRange();
    range.selectNodeContents(title);
    const words = [...range.getClientRects()], meets = (x, y) => x.left < y.right && y.left < x.right && x.top < y.bottom && y.top < x.bottom;
    const others = [...document.querySelectorAll('.topbar *,.phone-place,.fun-part,.fun-time,.sidebar')].filter((el) => el.checkVisibility()).map(box);
    const closed = { words: control.innerText.trim(), picture: box(control.querySelector('svg')).width >= 16, high: a.height, beside: a.top < b.bottom && b.top < a.bottom && a.left >= Math.max(...words.map((w) => w.right)), first: a.top >= 0 && a.bottom <= innerHeight && a.right <= innerWidth, covers: [...words, ...others].filter((o) => meets(a, o)).length };
    control.click();
    document.querySelectorAll('#fun-choice ul details').forEach((d) => { d.open = true; });
    const list = document.querySelector('#fun-choice>ul'), l = box(list), reached = [...list.querySelectorAll('a,button')].map((el) => { el.scrollIntoView({ block: 'nearest' }); const r = box(el); return el.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)); });
    const cut = [...list.querySelectorAll('code,p,b,span,summary,details,mark')].filter((el) => el.scrollWidth > el.clientWidth + 1 && getComputedStyle(el).display !== 'inline').map((el) => el.textContent);
    const open = { inside: l.left >= 0 && l.right <= innerWidth && l.bottom <= innerHeight, reached: reached.every(Boolean), texts: list.querySelectorAll('.fun-prompt [data-copy]').length, buttons: list.querySelectorAll('.fun-typed [data-copy]').length, pictures: list.querySelectorAll('a img').length, cut, sideways: document.documentElement.scrollWidth - document.documentElement.clientWidth };
    control.click();
    return { closed, open };
  };

  test('DH-2948: the choice of 3D worlds stands beside the title in the first screen, and its list can be read and used at every width', async (t) => {
    const time = clock(Date.now()), shop = busy(time), shelf = project('shelf', time);
    const page = await serve(t, time, [shop, shelf]);
    for (const on of [false, true]) {
      if (on) shelf.worlds(true);
      for (const width of [1440, 390]) await open(`${page.url}p/shop/live`, { width }, async (see) => {
        const { closed, open: list } = await see(choice), what = `${on ? 'with' : 'without'} worlds at ${width}`;
        assert.ok(closed.high >= 40, `${what}: ${closed.high} pixels high`);
        assert.deepEqual({ ...closed, high: 40 }, { words: '3D worlds', picture: true, high: 40, beside: true, first: true, covers: 0 }, what);
        assert.deepEqual(list, { inside: true, reached: true, texts: 2, buttons: on ? 2 : 4, pictures: on ? 6 : 0, cut: [], sideways: 0 }, what);
      });
    }
  });

  test('DH-2948: a command of the list is copied with one press', async (t) => {
    const time = clock(Date.now()), page = await serve(t, time, [project('shop', time)]);
    const preload = "Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (text) => { globalThis.copied = text; } } });";
    await open(`${page.url}live`, { width: 390, preload }, async (see) => {
      await see(() => { document.querySelector('#fun-choice>summary').click(); return true; });
      // The page's own script answers the press once it has loaded.
      assert.deepEqual(await see(() => { const button = document.querySelector('#fun-choice .fun-typed [data-copy]'); button.closest('details').open = true; if (!globalThis.copied) { button.click(); return null; } return button.textContent === 'Copied' && { copied: globalThis.copied, open: document.getElementById('fun-choice').open }; }), { copied: 'hb component enable fun-worlds', open: true });
    });
  });

  test('DH-2954: each text for an agent is copied whole, folded or open, with the name of the chosen project', async (t) => {
    const time = clock(Date.now()), page = await serve(t, time, [project('shop', time)]);
    const preload = "Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (text) => { (globalThis.copied ??= []).push(text); } } });";
    for (const [at, start] of [['p/shop/live', 'In the project shop: '], ['live', 'In the project [name of the project]: ']]) await open(page.url + at, { width: 390, preload }, async (see) => {
      const seen = await see(() => {
        const all = [...document.querySelectorAll('.fun-prompt')];
        if (!globalThis.copied) { document.querySelector('#fun-choice').open = true; all[0]?.querySelector('button').click(); return null; }
        if (globalThis.copied.length === 1) { all[1].querySelector('details').open = true; all[1].querySelector('button').click(); return null; }
        const lines = (el) => { const range = document.createRange(); range.selectNodeContents(el); return range.toString(); };
        return { copied: globalThis.copied, shown: all.map((p) => lines(p.querySelector('details'))) };
      });
      assert.deepEqual(seen.copied, seen.shown, at);
      for (const text of seen.copied) { assert.ok(text.startsWith(start), text); assert.match(text, /\n\n1\. First read hb guide[^]*\nDone when: [^]*sign-in\.$/); }
    });
  });

  test('the counters follow the work while a replay runs and a day stands open, and the page is not loaded again', async (t) => {
    const time = clock(Date.now()), shop = busy(time);
    let release, moved = false, held = false;
    const reading = new Promise((ok) => { release = ok; });
    // The next reading of the backlog waits for the test, so the shown one grows old meanwhile.
    const taskRead = async ({ dir }, [what]) => {
      if (what === 'list') return { tasks: shop.tasks };
      if (what !== 'report' || !moved) throw new Error('not read in this test');
      held = true;
      await reading;
      return { ledger: ledgerTip({ dir }), needsYou: [{ id: 'DH-2', outcome: 'Acceptance', waitsOn: 'the owner' }], done: [] };
    };
    t.after(() => release());
    const page = await serve(t, time, [shop], { taskRead, refreshMs: 100 });
    // The frame asks every 15 seconds; here sooner.
    const sooner = 'if (window === top) { const every = setInterval; window.setInterval = (fn, ms, ...more) => every(fn, ms === 15000 ? 200 : ms, ...more); }';
    // Notes the time the replay shows when the first answer comes that moves the page's clock forward.
    const noted = `globalThis.replayAt = () => document.querySelector('.fun-then')?.textContent.split(',')[0] ?? 'now';
      const ask = fetch;
      window.fetch = async (url, ...more) => {
        const answer = await ask(url, ...more);
        if (String(url).includes('/now.json')) answer.json = async () => {
          const got = JSON.parse(await answer.text());
          if (Date.parse(got.at) - Date.now() > 100000) globalThis.correctedAt ??= globalThis.replayAt();
          return got;
        };
        return answer;
      };`;
    const preload = `${sooner}\n${noted}`;
    await open(`${page.url}p/shop/live`, { width: 1440, preload }, async (see) => {
      await see(() => {
        const play = document.querySelector('[data-do=play]'), day = document.querySelector('[data-day]');
        if (!play || !day) return false;
        if (!globalThis.sameLoad) { globalThis.sameLoad = true; [...document.querySelectorAll('[data-day]')].at(-1).click(); play.click(); }
        return document.querySelector('.fun-opened') && document.querySelector('#fun-stage.playing');
      });
      const counters = () => see(() => document.querySelector('.counters')?.textContent);
      assert.match(await counters(), /0 need you/);
      moved = true;
      shop.receipt('DH-2', 'verify');
      for (const end = Date.now() + 20000; !held && Date.now() < end;) await new Promise((ok) => { setImmediate(ok); });
      assert.ok(held, 'the newer backlog is being read');
      time.forward(200);
      await see(() => globalThis.correctedAt && globalThis.replayAt() !== globalThis.correctedAt);
      await see(() => /Backlog 3 min old/.test(document.querySelector('.counters')?.textContent));
      const kept = () => ({ load: globalThis.sameLoad === true, playing: Boolean(document.querySelector('#fun-stage.playing')), day: document.querySelector('.fun-opened')?.textContent.includes('DH-3') ?? false });
      assert.deepEqual(await see(kept), { load: true, playing: true, day: true }, 'while the mark stands');
      release();
      await see(() => { const said = document.querySelector('.counters')?.textContent ?? ''; return /1 needs you/.test(said) && !/old/.test(said); });
      assert.deepEqual(await see(kept), { load: true, playing: true, day: true }, 'when the mark has gone and the counter has changed');
    });
  });

  test('DH-3004: on the first screen what needs a person comes right after the headline, and the strip does not cover the first waiting task', async (t) => {
    const time = clock(Date.now()), wait = (id, outcome) => ({ id, outcome, waitsOn: 'human:owner' });
    const shop = project('shop', time, { tasks: TASKS(), needsYou: [wait('DH-2', 'Acceptance'), wait('DH-4', 'a decision about the colours of the night')] });
    // A failure of five minutes ago stands there twice: as the run that just failed and as an open failed attempt.
    shop.ran(30, 'DH-1', { verdict: 'failed', why: 'The price check broke.', from: 30, ago: 5 });
    shop.work(1, 'DH-3', { minutes: 40 });
    shop.runs[0].status = 'paused';
    const page = await serve(t, time, [shop, project('shelf', time)]);
    for (const width of [1440, 390]) await open(`${page.url}live`, { width }, async (see) => {
      const seen = await see(() => {
        const strip = document.querySelector('.fun-time'), first = document.querySelector('.part-first');
        if (!strip || !first || !document.querySelector('.fun-days,.fun-done-lead')) return null;
        const box = (el) => el.getBoundingClientRect(), items = [...first.querySelectorAll('.fun-item')];
        return { kinds: items.map((el) => el.classList[1]), ends: Math.round(box(items.find((el) => el.matches('.waits'))).bottom), strip: Math.round(box(strip).top),
          next: document.querySelector('.fun-parts').firstElementChild === first, under: document.querySelector('.fun-parts').previousElementSibling.localName, scrolled: scrollY };
      });
      assert.deepEqual({ ...seen, ends: 0, strip: 0 }, { kinds: ['failed', 'stopped', 'failed', 'waits', 'waits'], ends: 0, strip: 0, next: true, under: 'h1', scrolled: 0 }, `at ${width}`);
      assert.ok(seen.ends <= seen.strip, `at ${width}: the first waiting task ends at ${seen.ends}, above the strip at ${seen.strip}`);
    });
  });
});

for (const task of [null, 'DH-4']) test('repeated failures for ' + (task ?? 'the project') + ' keep every link after the last resolution', async (t) => {
  const time = clock(Date.now()), shop = project('shop', time, { tasks: TASKS() });
  const workflow = task ? 'hornbook-task' : 'hornbook-selftest';
  if (task) {
    shop.ran(29, task, { verdict: 'blocked', workflow, from: 40, ago: 8 });
    shop.ran(30, task, { verdict: 'passed', workflow, from: 35, ago: 6 });
  }
  for (const n of [31, 32]) shop.ran(n, task, { verdict: 'blocked', workflow, from: 30, ago: n - 28 });
  const page = await serve(t, time, [shop]);
  const first = partOf((await page.get('/p/shop/live')).body, 'first');
  assert.match(first, /<summary>[^<]*2 runs/);
  assert.equal(new Set([...first.matchAll(/href="([^"]+\/workflows\/run\/[^"]+)"/g)].map((m) => m[1])).size, 2);
  assert.match(first, /workflows\?ended=open/);
  assert.doesNotMatch(first, /waits for a person/);
});
