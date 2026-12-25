// DH-2959: the list of what failed or was cancelled in the last 24 hours, on the Workflows view (src/ui-workflows-failed.mjs):
// what each run came to, what falls out of the list, and how the choice stands beside the other filters.
import assert from 'node:assert/strict';
import test from 'node:test';
import { ID, clock, project, row, said, serve } from './ui-fun-fixture.mjs';

const TASKS = [row('DH-1', 'Shorter checkout', 'READY'), row('DH-2', 'Clear prices', 'IMPLEMENTING'), row('DH-3', 'Kept carts', 'DONE')];
const listed = (body) => [...body.matchAll(/<tr [^>]*data-key="failed:shop:([^"]+)"/g)].map((m) => m[1]);
const chips = (body, name) => [...(new RegExp(`<div class="fchips[^"]*"[^>]*>(?:(?!</div>)[\\s\\S])*?${name}[\\s\\S]*?</div>`).exec(body)?.[0] ?? '').matchAll(/<a ([^>]*)>([\s\S]*?)<\/a>/g)].map((m) => ({ href: /href="([^"]*)"/.exec(m[1])[1].replaceAll('&amp;', '&'), on: m[1].includes('aria-current'), says: said(m[2]) }));

test('a run whose task runs again or is done is settled, one older than a day is out, and the open ones have an address of their own', async (t) => {
  const time = clock(), shop = project('shop', time, { tasks: TASKS, done: [{ id: 'DH-3', at: time.iso(10), outcome: 'accepted' }] });
  shop.ran(9, 'DH-1', { verdict: 'failed', why: 'Too long ago.', from: 25 * 60, ago: 24 * 60 + 1 });
  shop.ran(1, 'DH-1', { verdict: 'failed', why: 'The price check broke.', from: 90, ago: 70 });
  shop.ran(2, 'DH-2', { verdict: 'failed', why: 'The disk was full.', from: 80, ago: 60 });
  shop.ran(3, 'DH-3', { verdict: 'blocked', why: 'A carts test failed.', from: 60, ago: 50 });
  shop.work(4, 'DH-2', { minutes: 20 });
  const page = await serve(t, time, [shop]), all = (await page.get('/p/shop/workflows?ended=failed')).body;
  assert.deepEqual(listed(all), [ID(3), ID(2), ID(1)]);
  for (const words of [/DH-2 Clear prices .*Running now/, /DH-3 Kept carts .*Task done/, /DH-1 Shorter checkout .*Open/]) assert.match(said(all), words);
  assert.deepEqual(listed((await page.get('/p/shop/workflows?ended=open')).body), [ID(1)]);
  assert.deepEqual(listed((await page.get('/p/shop/workflows')).body), [], 'without the choice the list is the one of all runs');
  // The two choices, the chosen one marked; another filter leads back to the list of all runs.
  const ended = chips(all, 'Last 24 hours');
  assert.deepEqual(ended.map(({ href, on }) => [href, on]), [['/p/shop/workflows', false], ['/p/shop/workflows?ended=failed', true], ['/p/shop/workflows?ended=open', false]]);
  for (const { href } of chips(all, 'Status')) assert.doesNotMatch(href, /ended=/);
});

test('with nothing failed the list is one line, and a choice nobody knows is the list of all runs', async (t) => {
  const time = clock(), shop = project('shop', time, { tasks: TASKS });
  shop.ran(1, 'DH-1');
  const page = await serve(t, time, [shop]);
  assert.match(said((await page.get('/p/shop/workflows?ended=failed')).body), /No run failed or was cancelled in the last 24 hours\./);
  assert.match(said((await page.get('/p/shop/workflows?ended=open')).body), /No failed run of the last 24 hours is still open\./);
  assert.match((await page.get('/p/shop/workflows?ended=other')).body, new RegExp(`data-run="${ID(1)}"`));
});
