// Fun mode over the page server (DH-2888): one link at the foot of the menu opens a page of its own; its first state
// stands in the page, what failed or waits for a person first; nothing is loaded from outside, no name outside its fixed
// list is served, and what cannot be read is named and never guessed.
import assert from 'node:assert/strict';
import test from 'node:test';
import { ID, clock, project, row, serve } from './ui-fun-fixture.mjs';

const text = (html) => html.replace(/<(script|style)\b[\s\S]*?<\/\1>/g, ' ').replace(/<[^>]*>/g, ' ').replace(/&#39;/g, "'").replace(/\s+/g, ' ').trim();
const TASKS = [row('DH-1', 'Shorter checkout <b>now</b>', 'IMPLEMENTING', { priority: 'high', claimant: 'claude:worker' }), row('DH-2', 'Clear prices', 'VERIFY'), row('DH-3', 'Faster search', 'IMPLEMENTING'), row('DH-4', 'Night colours', 'IDEA')];

test('one link named Fun mode at the foot of the menu opens a page of its own with a way back', async (t) => {
  const time = clock(), page = await serve(t, time, [project('shop', time, { tasks: TASKS })]);
  for (const rel of ['/p/shop/overview', '/p/shop/tasks', '/p/shop/help']) {
    const { body } = await page.get(rel);
    const foot = /<footer class="side-foot">([\s\S]*?)<\/footer>/.exec(body)[1];
    const links = [...foot.matchAll(/<a [^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/g)].filter((m) => text(m[2]) === 'Fun mode');
    assert.deepEqual(links.map((m) => m[1]), ['/fun'], `${rel}: one link at the foot`);
    assert.ok(!/<nav class="sections"[\s\S]*?<\/nav>/.exec(body)[0].includes('Fun mode'), `${rel}: the main menu leaves it out`);
  }
  const fun = await page.get('/fun');
  assert.equal(fun.status, 200);
  assert.match(fun.body, /<title>Fun mode/);
  assert.ok(!/class="sidebar"|class="topbar"/.test(fun.body), 'no menu and no top bar');
  assert.match(fun.body, /<a [^>]*href="\/"[^>]*>[^<]*Back to the panel/);
  const own = await page.get('/p/shop/fun');
  assert.deepEqual([own.status, own.location], [302, '/fun?project=shop']);
  assert.equal((await page.get('/fun?project=shop')).status, 200);
  assert.equal((await page.get('/fun?project=nobody')).status, 404);
});

test('the page and its files name no address outside the panel, and an unknown name is not found', async (t) => {
  const time = clock(), page = await serve(t, time, [project('shop', time, { tasks: TASKS })]);
  const { status, body } = await page.get('/fun');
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
  assert.doesNotMatch(body.replace(/<!--[\s\S]*?-->/g, ''), /(?:src|href|action)="(?:https?:)?\/\//, 'the page');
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
  const { body } = await page.get('/fun');
  const seen = text(body);
  assert.match(text(/<h1[\s\S]*?<\/h1>/.exec(body)?.[0] ?? ''), /3 agents are at work and 1 landing is under way, 1 test file has failed and 2 things wait for a person\./);
  const at = (what) => { const i = seen.indexOf(what); assert.ok(i >= 0, `the page says ${what}`); return i; };
  const attention = [at('test/prices.test.mjs'), at('choose the colours'), at('approve the label')];
  const runs = [[1, 'DH-1', 'Shorter checkout <b>now</b>', 'implement', '12 min'], [2, 'DH-3', 'Faster search', 'review r1', '7 min'], [3, 'DH-1', 'Label maker', 'implement', '5 min']];
  const cards = [...body.matchAll(/<a [^>]*data-key="run:[\s\S]*?<\/a>/g)].map((m) => m[0]);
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
  assert.match(text((await page.get('/fun?project=shop')).body), /longer than the last one took/, 'past the time of the last landing the page promises no end');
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
  const page = await serve(t, time, [dark, torn, bare]);
  const { status, body } = await page.get('/fun');
  assert.equal(status, 200);
  const answer = await page.now();
  const of = (key) => answer.projects.find((p) => p.key === key);
  assert.equal(of('dark').runs, null);
  assert.ok(of('dark').unknown.some((x) => /runs are not known/.test(x)));
  assert.match(text(body), /dark.{0,40}runs are not known/i);
  assert.ok(!body.includes('/a/secret') && !JSON.stringify(answer).includes('/a/secret'), 'no path is answered');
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
  assert.doesNotMatch(text((await page.get('/fun')).body), /a step was recorded|path change/);
});
