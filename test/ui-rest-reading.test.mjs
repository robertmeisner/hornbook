// DH-2798: hb ui reads a project's backlog only while somebody looks at it, and says how old the shown backlog is to
// whoever comes back. Fixtures are real ledger projects; the timer is a mocked interval, the page's `now` is the test's
// clock, and an injected `taskRead` notes each background `report` and can hold it. No network, browser or real wait.
// DH-3116: and what the regular reading brings to an open page: a landing that moved only the integration branch, and a
// project that could not be read when the page started.
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import test from 'node:test';
import { advance, fixtures, git, setup, snapshot, task } from './backlog-helpers.mjs';
import { boxFor, fetchHere, install, optionsFor, output, pageUrl, readAt, readyUrl, startUi, until } from './ui-page-helpers.mjs';
import { ledgerTip } from '../src/ui-project.mjs';
import { runScript } from '../src/ui-reads.mjs';
import { statePath } from '../src/names.mjs';

const fixture = () => snapshot('ui-rest-reading', () => setup(1));
const REFRESH_MS = 50;
const MINUTE = 60000;
const HOUR = 60 * MINUTE;
const revision = (dir) => git(dir, 'rev-parse', 'refs/remotes/origin/hb/backlog').slice(0, 12);
// Only the counters: a failed comparison of a whole page prints 300 KB.
const counters = (body) => /<div class="counters"[\s\S]*?<\/div>/.exec(body)?.[0] ?? assert.fail('the page has no counters');
const age = (body) => /Backlog [^<]* old/.exec(counters(body)?.replace(/<[^>]+>/g, ''))?.[0] ?? null;

async function page(t, label, names, { tipOf = ledgerTip, make = fixture, prepare = () => {}, ready = readyUrl, extra = {} } = {}) {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const dirs = Object.fromEntries(names.map((name) => [name, install(make(), { name })]));
  prepare(dirs);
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
  const run = startUi(t, Object.values(dirs), optionsFor(boxFor(label), out, { signals, extra: { taskRead, refreshMs: REFRESH_MS, ledgerTip: tipOf, now: () => new Date(clock.now), ...extra } }));
  const url = await ready(out);
  return {
    dirs, clock, reports, release,
    hold: () => { holding = true; },
    get: (address) => readAt(new URL(address, url).toString()),
    json: async (address) => (await fetch(new URL(address, url))).json(),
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
  const all = await p.get('/live');
  assert.deepEqual(p.reports, ['lab', 'shop'], 'All projects counts for every project');
  assert.equal(age(all), 'Backlog 4 min old', 'All projects names the age of the oldest backlog');
  assert.equal(age(await p.get('/p/lab/tasks')), null, 'the project that was read carries no mark');
  p.release();
  await p.swapped('shop');
  assert.equal(age(await p.get('/live')), null);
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

// Asks for `address` until `shown` of its page is true, and returns that; a page that never gets there answers its last.
async function settles(p, address, shown) {
  const end = performance.now() + 20000;
  for (;;) {
    const body = await p.get(address), seen = shown(body);
    if (seen === true || performance.now() > end) return seen;
    await new Promise((r) => { setTimeout(r, 20); });
  }
}

test('a landing that reaches this computer by the integration branch alone moves its task on the open board', async (t) => {
  let answer;
  const asked = new Promise((r) => { answer = r; });
  t.after(() => answer());
  const landed = () => snapshot('ui-rest-landed', () => {
    const p = fixtures.at('VERIFY');
    const old = git(p.project, 'rev-parse', 'origin/main');
    advance(p.project, 'DH-1', 'DONE');
    // The backlog is the newest here and origin/main is not: another computer landed the task.
    git(p.project, 'update-ref', 'refs/remotes/origin/main', old);
    return p;
  });
  let fetched = false;
  const p = await page(t, 'landed', ['shop'], { make: landed, ready: pageUrl, extra: { fetchNewest: async (project) => { await asked; const got = await fetchHere(project); fetched = true; return got; } } });
  const shown = revision(p.dirs.shop), at = (body) => /data-key="([A-Z]+):DH-1"/.exec(body)?.[1];
  assert.equal(at(await p.get('/p/shop/tasks?layout=board')), 'VERIFY');
  const finished = async () => (await p.json('/hb-ui/fun/done.json')).projects[0].tasks.map((task) => task.id);
  assert.deepEqual(await finished(), []);
  answer();
  await until(() => fetched, 'the fetch');
  p.minutes(1);
  assert.equal(await settles(p, '/p/shop/tasks?layout=board', (body) => at(body) === 'DONE' || at(body)), true);
  assert.deepEqual(await finished(), ['DH-1'], 'and the list of finished tasks has it');
  assert.equal(revision(p.dirs.shop), shown, 'the backlog itself did not move');
  await p.stop();
});

// The task script of `dir`, changed so that it leaves a note when it runs.
function change(dir) {
  const script = statePath(dir, 'bin/task.mjs'), text = fs.readFileSync(script, 'utf8'), ran = `${dir}-ran.txt`;
  fs.writeFileSync(script, `${text}\n(await import('node:fs')).writeFileSync(${JSON.stringify(ran)}, 'ran');\n`);
  return { ran: () => fs.existsSync(ran), restore: () => fs.writeFileSync(script, text) };
}

test('a project that could not be read at the start is read again, and none of its changed task script runs before', async (t) => {
  let script;
  const p = await page(t, 'refused', ['shop', 'lab'], { prepare: ({ lab }) => { script = change(lab); } });
  const told = (body) => body.includes('its backlog cannot be read');
  const tasks = (body) => body.includes('/p/lab/tasks?task=DH-1') || /This project cannot be read right now/.exec(body)?.[0];
  assert.ok(told(await p.get('/live')));
  p.minutes(2);
  assert.equal(tasks(await p.get('/p/lab/tasks')), 'This project cannot be read right now');
  assert.equal(script.ran(), false);
  script.restore();
  p.minutes(1);
  assert.equal(await settles(p, '/p/lab/tasks', tasks), true);
  assert.equal(await settles(p, '/live', (body) => !told(body)), true);
  assert.equal(script.ran(), false);
  await p.stop();
});

test('a project without a fetched backlog, whose remote never answers, keeps no page waiting', async (t) => {
  const remote = {};
  let asked = 0, answer = null, wanted = 0, signedIn = false;
  const p = await page(t, 'silent', ['shop', 'lab', 'den'], {
    prepare: ({ lab, den }) => {
      for (const dir of [lab, den]) {
        remote[dir] = git(dir, 'remote', 'get-url', 'origin');
        git(dir, 'update-ref', '-d', 'refs/remotes/origin/hb/backlog');
        // The first fetch, at the start, fails at once.
        git(dir, 'remote', 'set-url', 'origin', `${dir}-nowhere`);
      }
    },
    extra: { fetchNewest: async (project, { signal }) => {
      if (project.key === 'den') { wanted += 1; return signedIn ? fetchHere(project) : { signIn: true }; }
      if (project.key !== 'lab') return fetchHere(project);
      asked += 1;
      return new Promise((resolve, reject) => { answer = () => resolve(fetchHere(project)); signal.addEventListener('abort', () => reject(signal.reason), { once: true }); });
    } },
  });
  p.minutes(3);
  assert.equal(asked, 1, 'the refresh asks the remote, and once while it does not answer');
  const tasks = (key) => (body) => body.includes(`/p/${key}/tasks?task=DH-1`);
  assert.ok(tasks('shop')(await p.get('/p/shop/tasks')));
  assert.ok((await p.get('/live')).includes('its backlog cannot be read'));
  assert.ok((await p.get('/p/lab/tasks')).includes('This project cannot be read right now'));
  git(p.dirs.lab, 'remote', 'set-url', 'origin', remote[p.dirs.lab]);
  answer();
  assert.equal(await settles(p, '/p/lab/tasks', tasks('lab')), true, 'once it answers, its tasks stand there');
  // The third project's remote wants a sign-in, which the person gives to another hb command.
  assert.equal(wanted, 1, 'a remote that wants a sign-in is asked once');
  git(p.dirs.den, 'remote', 'set-url', 'origin', remote[p.dirs.den]);
  signedIn = true;
  task(p.dirs.den, ['list']);
  p.minutes(1);
  assert.equal(await settles(p, '/p/den/tasks', tasks('den')), true, 'after the sign-in its tasks stand there');
  p.minutes(1);
  await until(() => wanted > 1, 'the page to ask that remote by itself again');
  await p.stop();
});
