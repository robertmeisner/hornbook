import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import test from 'node:test';
import { openUi } from '../src/ui.mjs';
import { clock, project, row, said, serve } from './ui-fun-fixture.mjs';
import { boxFor, optionsFor, output, pageUrl, readPage, startUi } from './ui-page-helpers.mjs';
import { remoteSources } from './ui-remote-fixture.mjs';

const address = 'ssh://private-host/secret-team/shop.git';
const main = html => /<main [^>]+>([\s\S]*?)<\/main>/.exec(html)[1];
const choices = html => [.../<select id="project-switcher"[\s\S]*?<\/select>/.exec(html)[0]
  .matchAll(/<option value="(\/p\/[^"]+)"[^>]*>([^<]+)<\/option>/g)].map(([, path, name]) => ({ path, name }));

test('an empty folder serves a remote List from the first look, retries, and closes its reader even on a failed bind', async t => {
  const box = boxFor('remote'), out = output(), time = clock();
  const { workers: [worker], options } = remoteSources(address);
  const calls = [];
  const forbidden = async () => { calls.push('checkout'); throw new Error('unexpected checkout access'); };
  t.mock.timers.enable({ apis: ['setInterval'] });
  const run = startUi(t, [], optionsFor(box, out, { signals: new EventEmitter(), extra: {
    ...options, now: time.now, taskRead: forbidden, reportRead: forbidden, runList: forbidden, metrics: forbidden,
    health: forbidden, boardSpawn: forbidden, consoleSpawn: forbidden, hostLoad: forbidden, pump: forbidden,
    updateCheck: { origin: () => { calls.push('origin'); return ''; } },
  } }));
  const url = await pageUrl(out);
  const response = await fetch(url);
  const list = new URL(response.url);
  assert.match(list.pathname, /^\/p\/[\w.-]+\/tasks$/);
  const first = await response.text();
  assert.match(main(first), /Reading remote backlog/);
  assert.match(main(first), /data-live=/);
  assert.doesNotMatch(first, /secret-team|private-host|\/open\/|\/manual|\/metrics|\/workflows|release-reload|0 need you/);
  const at = part => new URL(part, list);
  assert.equal((await fetch(at('.'))).url, list.href);
  worker.fail();
  assert.match(said(main(await readPage(list))), /Unavailable.*first read/i);
  const tick = () => { time.forward(60); t.mock.timers.tick(60000); };
  tick();
  assert.deepEqual(worker.requests, [{ ledger: null }, { ledger: null }]);
  worker.publish('One <script>bad()</script>', 'REVIEW', true);
  const current = main(await readPage(list));
  assert.match(said(current), /Current/);
  const link = /class="task-link" href="([^"]+)"/.exec(current)[1];
  assert.equal(link, at('task/DH-1').pathname);
  const detail = main(await readPage(at(link)));
  assert.match(detail, /One &lt;script&gt;bad\(\)&lt;\/script&gt;/);
  assert.match(detail, /Discuss One &lt;script&gt;/);
  assert.match(detail, /Show &lt;em&gt;today&lt;\/em&gt;/);
  assert.doesNotMatch(detail, /<script>bad|\/workflows|\/manual|\/media|#links-diagram/);
  for (const fact of [/REVIEW/, /branch.*unavailable/i, /history.*incomplete/i, /newer.*not counted/i, /runs.*unavailable/i]) assert.match(said(detail), fact);
  tick();
  worker.fail();
  assert.match(said(main(await readPage(at(link)))), /Stale.*One.*Discuss One/);
  tick();
  worker.publish('Recovered');
  const recovered = said(main(await readPage(at(link))));
  assert.match(recovered, /Current.*Discuss Recovered/);
  assert.doesNotMatch(recovered, /Stale|Unavailable before|incomplete|One|not counted/);
  const help = await readPage(at('help'));
  assert.match(said(main(help)), /List.*retr/i);
  assert.doesNotMatch(help, /secret-team|private-host/);
  for (const path of ['open/console', 'open/board', 'setup', 'metrics', 'workflows', 'live', 'media/one/two', 'docs', 'board', 'manual', 'task/a/b']) {
    assert.equal((await fetch(at(path), { redirect: 'manual', headers: { 'sec-fetch-mode': 'navigate' } })).status, 404, path);
  }
  assert.equal((await fetch(at(link), { method: 'POST' })).status, 405);
  assert.equal((await fetch(at(link), { method: 'HEAD' })).status, 200);
  assert.deepEqual(calls, []);
  assert.deepEqual(fs.readdirSync(box.root), []);
  const busy = remoteSources(address);
  await assert.rejects(openUi([], optionsFor(box, out, { signals: new EventEmitter(), extra: { ...busy.options, port: Number(list.port) } })), /busy/);
  assert.deepEqual(busy.workers[0].requests.at(-1), { stop: true });
  const stop = await fetch(at('/hb-ui/stop'), { method: 'POST', headers: { origin: list.origin, 'x-hb-restart-token': /data-stop-token="([^"]+)"/.exec(first)[1] } });
  assert.equal(stop.status, 202);
  assert.doesNotMatch((await stop.text()) + out.said + out.noted, /secret-team|private-host/);
  assert.equal(await run, 0);
  assert.deepEqual(worker.requests.at(-1), { stop: true });
});

test('All projects and the switcher distinguish three shops, with Live and its counts confined to the checkout', async t => {
  const time = clock(), local = project('shop', time, { tasks: null });
  local.work(1, 'DH-1');
  const { workers, options } = remoteSources(address, 'private-host:second-team/shop.git');
  let fullList = false;
  const page = await serve(t, time, [local], { ...options, taskRead: async (p, args) => {
    if (p.dir !== local.dir || args[0] !== 'list' || !local.tasks || (args.includes('--all') && !fullList)) throw new Error('list unavailable');
    assert.deepEqual(args, ['list', ...(args.includes('--all') ? ['--all'] : []), '--ref', p.ledger, '--no-fetch']);
    return { tasks: local.tasks };
  } });
  assert.equal((await page.get('/')).location, '/live');
  const first = (await page.get('/live')).body;
  const initial = choices(first);
  const localRow = html => said(/<li data-key="shop">.*?<\/li>/.exec(main(html))[0]);
  assert.equal(localRow(first), 'shop Local Unavailable');
  local.tasks = [row('DH-1', 'Local prices', 'IMPLEMENTING')];
  assert.equal((await page.project('shop')).tasks[0].title, 'Local prices');
  assert.equal((await page.get('/p/shop/tasks')).status, 500);
  assert.equal(localRow((await page.get('/live')).body), 'shop Local Unavailable');
  fullList = true;
  workers[0].publish('West prices', 'READY', true);
  workers[1].publish('East prices');
  time.forward(301);
  const all = (await page.get('/live')).body;
  assert.equal(localRow(all), 'shop Local Current');
  assert.ok(workers.every(w => w.requests.length === 2), 'All projects wakes both watches');
  assert.deepEqual(choices(all), initial);
  assert.equal(new Set(initial.map(p => p.name)).size, 3);
  assert.doesNotMatch(all, /private-host|secret-team|second-team/);
  assert.match(said(all), /Local projects only/i);
  assert.match(said(main(all)), /1 agent is at work/);
  assert.match(said(main(all)), /Current.*incomplete.*not counted.*branch evidence unavailable/);
  const tasks = [...main(all).matchAll(/href="(\/p\/[^/"]+\/tasks)"/g)].map(m => m[1]);
  assert.equal(new Set(tasks).size, 3);
  for (const [i, { path, name }] of initial.entries()) {
    assert.match(name, /^shop/i);
    assert.ok(tasks.includes(path.replace(/\/live$/, '/tasks')));
    const html = (await page.get(i ? path : tasks[0] + '?layout=list')).body;
    assert.ok(main(html).includes(['Local prices', 'West prices', 'East prices'][i]), name + ' ' + said(main(html)).slice(0, 180));
    if (!i) continue;
    const key = path.split('/')[2];
    assert.equal((await page.get('/hb-ui/fun/now.json?project=' + key)).status, 404);
    assert.doesNotMatch(html, /\/open\/|1 run|secret-team|private-host/);
  }
  assert.deepEqual((await page.now()).projects.map(p => p.key), ['shop']);
});
