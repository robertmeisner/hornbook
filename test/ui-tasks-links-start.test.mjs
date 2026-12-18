// DH-2344: the Tasks page opens on Links. The page's start reads and each refresh's warm step read the whole ledger
// (`list --all`) that Links draws, so neither the default address nor `?links=1` waits on a read of its own; the old
// `/board` address leads to the stage board. The fixture is a real ledger whose installed task script the page runs
// through a counting reader; the refresh tick is a mocked interval the test ticks, so nothing depends on a time.
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';
import { git, setup, snapshot, task } from './backlog-helpers.mjs';
import { boxFor, install, optionsFor, output, pageUrl, readAt, startUi, until } from './ui-page-helpers.mjs';
import { runScript } from '../src/ui-reads.mjs';

const fixture = () => snapshot('ui-tasks-links-start', () => setup(2));
const START_READS = /^hb: ui start reads done/;
const NEW_REVISION = /^hb: ui: shop now reads ledger revision /;
const REFRESH_MS = 50;
const localTip = (dir) => git(dir, 'rev-parse', 'refs/remotes/origin/hb/backlog');
const GRAPH = /<svg class="conn-graph"/;

test('DH-2344: after the start reads and after a refresh, Links answers with no whole-ledger read of its own, and /board leads to the stage board', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const dir = install(fixture(), { name: 'shop' });
  const tip = { now: localTip(dir) };
  const calls = [];
  const taskRead = (project, args, opts) => { calls.push(args); return runScript(project, args, opts); };
  const wholeReads = () => calls.filter((args) => args[0] === 'list' && args.includes('--all')).length;
  const out = output();
  const signals = new EventEmitter();
  const run = startUi(t, [dir], optionsFor(boxFor('tasks-links-start'), out, { signals, extra: { taskRead, refreshMs: REFRESH_MS, ledgerTip: () => tip.now } }));
  const url = await pageUrl(out);
  const get = (address) => readAt(new URL(address, url).toString());
  await until(() => out.said.some((l) => START_READS.test(l)), 'the start reads', 60000);

  let before = wholeReads();
  assert.ok(before >= 1, 'the start reads include the whole ledger');
  assert.match(await get('/p/shop/tasks?links=1'), GRAPH, '?links=1 draws the Links diagram');
  assert.equal(wholeReads(), before, '?links=1 starts no whole-ledger read after the start reads');
  assert.match(await get('/p/shop/tasks'), GRAPH, 'the plain address draws the Links diagram');
  assert.equal(wholeReads(), before, 'the plain address starts none either');

  const redirect = await fetch(new URL('/p/shop/board', url), { redirect: 'manual' });
  assert.equal(redirect.headers.get('location'), '/p/shop/tasks?layout=board', 'the old /board address leads to the stage board');

  // A new task moves the ledger tip; one tick refreshes the page onto it.
  task(dir, ['new', 'Newer-Task-Marker'], { as: 'claude:coord' });
  tip.now = localTip(dir);
  t.mock.timers.tick(REFRESH_MS);
  await until(() => out.said.some((l) => NEW_REVISION.test(l)), 'the refresh of the new revision', 60000);
  before = wholeReads();
  const links = await get('/p/shop/tasks?links=1');
  assert.ok(links.includes('Newer-Task-Marker'), 'Links draws the new revision');
  assert.equal(wholeReads(), before, '?links=1 starts no whole-ledger read after the refresh');
  assert.ok((await get('/p/shop/tasks')).includes('Newer-Task-Marker'), 'the plain address draws it too');
  assert.equal(wholeReads(), before, 'the plain address starts none either');

  signals.emit('SIGINT');
  assert.equal(await run, 0);
});
