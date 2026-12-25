// DH-2798: hb ui reads a project's backlog only while somebody looks at it, and says how old the shown backlog is to
// whoever comes back. Fixtures are real ledger projects; the timer is a mocked interval, the page's `now` is the test's
// clock, and an injected `taskRead` notes each background `report` and can hold it. No network, browser or real wait.
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';
import { git, setup, snapshot, task } from './backlog-helpers.mjs';
import { boxFor, install, optionsFor, output, readAt, readyUrl, startUi, until } from './ui-page-helpers.mjs';
import { ledgerTip } from '../src/ui-project.mjs';
import { runScript } from '../src/ui-reads.mjs';

const fixture = () => snapshot('ui-rest-reading', () => setup(1));
const REFRESH_MS = 50;
const MINUTE = 60000;
const HOUR = 60 * MINUTE;
const revision = (dir) => git(dir, 'rev-parse', 'refs/remotes/origin/hb/backlog').slice(0, 12);
// Only the counters: a failed comparison of a whole page prints 300 KB.
const counters = (body) => /<div class="counters"[\s\S]*?<\/div>/.exec(body)?.[0] ?? assert.fail('the page has no counters');
const age = (body) => /Backlog [^<]* old/.exec(counters(body)?.replace(/<[^>]+>/g, ''))?.[0] ?? null;

async function page(t, label, names, { tipOf = ledgerTip } = {}) {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const dirs = Object.fromEntries(names.map((name) => [name, install(fixture(), { name })]));
  const clock = { now: Date.parse('2026-12-23T08:00:00Z') };
  const reports = [];
  const held = [];
  let holding = false;
  const taskRead = async (project, args, opts) => {
    if (args[0] === 'report') {
      reports.push(project.name);
      if (holding) await new Promise((go) => { held.push(go); });
    }
    return runScript(project, args, opts);
  };
  const release = () => { holding = false; for (const go of held.splice(0)) go(); };
  // Registered before the page's own end, which waits for every read it started.
  t.after(release);
  const out = output();
  const signals = new EventEmitter();
  const run = startUi(t, Object.values(dirs), optionsFor(boxFor(label), out, { signals, extra: { taskRead, refreshMs: REFRESH_MS, ledgerTip: tipOf, now: () => new Date(clock.now) } }));
  const url = await readyUrl(out);
  return {
    dirs, clock, reports, release,
    hold: () => { holding = true; },
    get: (address) => readAt(new URL(address, url).toString()),
    releaseRequest: async () => assert.equal((await fetch(new URL('/hb-ui/release', url))).status, 200),
    tick: () => t.mock.timers.tick(REFRESH_MS),
    minutes(n) { for (let i = 0; i < n; i++) { clock.now += MINUTE; this.tick(); } },
    moveOn: (name) => task(dirs[name], ['new', 'Newer-Task-Marker'], { as: 'claude:coord' }),
    swapped: (name) => until(() => out.said.some((l) => l.startsWith(`hb: ui: ${name} now reads ledger revision `)), `the new revision of ${name}`, 30000),
    stop: async () => { release(); signals.emit('SIGINT'); assert.equal(await run, 0); },
  };
}

test('nobody asks for a page: the backlog moves and nothing is read, also when a hidden tab asks for the release', async (t) => {
  const p = await page(t, 'rest-nobody', ['shop']);
  p.minutes(6);
  p.moveOn('shop');
  for (let i = 0; i < 3; i++) {
    await p.releaseRequest();
    p.minutes(1);
  }
  assert.deepEqual(p.reports, []);
  await p.stop();
});

test('of two projects only the one somebody looks at is read', async (t) => {
  const p = await page(t, 'rest-two', ['shop', 'lab']);
  p.minutes(6);
  await p.get('/p/lab/tasks');
  p.moveOn('shop');
  p.moveOn('lab');
  p.minutes(1);
  assert.deepEqual(p.reports, ['lab']);
  await p.swapped('lab');
  p.minutes(3);
  assert.deepEqual(p.reports, ['lab'], 'the other project still rests');
  p.hold();
  const all = await p.get('/overview');
  assert.deepEqual(p.reports, ['lab', 'shop'], 'All projects counts for every project');
  assert.equal(age(all), 'Backlog 4 min old', 'All projects names the age of the oldest backlog');
  assert.equal(age(await p.get('/p/lab/tasks')), null, 'the project that was read carries no mark');
  p.release();
  await p.swapped('shop');
  assert.equal(age(await p.get('/overview')), null);
  await p.stop();
});

test('the first page after a rest starts the reading, says how old its backlog is and then shows the new one', async (t) => {
  const p = await page(t, 'rest-back', ['shop']);
  const shown = revision(p.dirs.shop);
  const fresh = await p.get('/p/shop/decisions');
  assert.ok(!fresh.includes('id="live-update"'), 'Decisions is static while its backlog is the newest');
  p.minutes(6);
  p.moveOn('shop');
  p.minutes(1);
  p.clock.now += 3 * HOUR;
  p.tick();
  p.hold();
  const back = await p.get('/p/shop/decisions');
  assert.equal(age(back), 'Backlog 3 h old');
  assert.deepEqual(p.reports, ['shop'], 'the request itself started the reading, which is still held');
  assert.ok(counters(back).includes(`data-live="backlog-${shown}"`), 'the mark is a live part named by the shown revision');
  assert.ok(back.includes('id="live-update"'), 'the page carries the script that updates it');
  const board = await p.get('/p/shop/tasks?layout=board');
  assert.equal(age(board), 'Backlog 3 h old');
  assert.ok(!board.includes('Newer-Task-Marker') && !counters(board).includes('data-live'), 'a page with live parts of its own keeps those alone');
  p.release();
  await p.swapped('shop');
  assert.ok((await p.get('/p/shop/tasks?layout=board')).includes('Newer-Task-Marker'), 'the new task is there');
  const after = await p.get('/p/shop/decisions');
  assert.equal(age(after), null);
  assert.ok(!after.includes('data-live="backlog-'), 'the mark is gone, so an open page loads itself again');
  assert.deepEqual(p.reports, ['shop'], 'one reading');
  await p.stop();
});

test('a backlog that did not change during the rest is not called old', async (t) => {
  const p = await page(t, 'rest-same', ['shop']);
  p.minutes(6);
  p.clock.now += 3 * HOUR;
  p.tick();
  assert.equal(age(await p.get('/p/shop/decisions')), null);
  p.moveOn('shop');
  p.minutes(1);
  assert.equal(age(await p.get('/p/shop/decisions')), null, 'nor one that was the newest a minute ago');
  await p.stop();
});

test('a Git error while the page rests does not end it, and a clock set back does not keep the project awake', async (t) => {
  const tip = { fails: false };
  const p = await page(t, 'rest-clock', ['shop'], { tipOf: (project) => { if (tip.fails) throw new Error('git failed'); return ledgerTip(project); } });
  p.clock.now -= 3 * HOUR;
  p.moveOn('shop');
  tip.fails = true;
  p.minutes(1);
  tip.fails = false;
  p.minutes(1);
  assert.deepEqual(p.reports, []);
  p.minutes(3);
  assert.equal(age(await p.get('/p/shop/decisions')), 'Backlog 4 min old');
  assert.deepEqual(p.reports, ['shop']);
  await p.stop();
});
