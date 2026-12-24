// Fun mode tells a change at once and costs the panel no more than its Overview (DH-2888): over the page server with an
// injected clock, two seconds after a line, a file or a receipt is on record the next answer holds it, while the kept run
// list and task list are not read again; a look that finds nothing new starts no process and reads no file.
import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import fs from 'node:fs';
import test, { after } from 'node:test';
import { setGitSpawn } from '../components/backlog/lib/ledger.mjs';
import { syncBuiltins } from './runtime-fakes.cjs';
import { ID, clock, project, row, serve } from './ui-fun-fixture.mjs';

after(() => setGitSpawn());
const TASKS = [row('DH-1', 'Shorter checkout', 'IMPLEMENTING'), row('DH-2', 'Clear prices', 'VERIFY'), row('DH-3', 'Faster search', 'ACCEPTANCE')];

test('a step of a run, a finished test file, the end of a run and a step of a task are in the next answer two seconds later', async (t) => {
  const time = clock(), shop = project('shop', time, { tasks: TASKS });
  shop.landed('lane-0', ['DH-9'], { tests: 4 });
  shop.work(1, 'DH-1');
  shop.landing('lane-1', ['DH-2']);
  shop.results('lane-1', 'results-bb.json.live', { 'test/a.test.mjs': 'passed' });
  const page = await serve(t, time, [shop]);
  const before = await page.project('shop');
  assert.deepEqual([before.runs?.[0]?.step, before.landing?.done, before.landing?.all], ['implement', 1, 4], 'the first answer holds the run and the landing');
  const { runList, taskRead } = page.counts;
  time.forward(2);
  shop.log(1, { type: 'node_complete', step: 'implement' }, { type: 'node_start', step: 'verify' });
  shop.results('lane-1', 'results-bb.json.live', { 'test/a.test.mjs': 'passed', 'test/b.test.mjs': 'passed' });
  shop.receipt('DH-3', 'owner-decision');
  const next = await page.project('shop');
  assert.equal(next.runs[0].step, 'verify');
  assert.equal(next.runs[0].stepMinutes, 0);
  assert.equal(next.landing.done, 2);
  assert.deepEqual(next.lately.map(({ kind, task, step }) => [kind, task, step]), [['step', 'DH-3', 'owner-decision']]);
  assert.equal(next.tasks.find((x) => x.id === 'DH-3').stage, 'ACCEPTANCE', 'a decision is told as made; the stage waits for the next reading');
  time.forward(2);
  shop.end(1);
  const last = await page.project('shop');
  assert.deepEqual(last.runs, [], 'the kept run list still holds the run; the journal says it ended');
  assert.deepEqual(last.lately.filter((x) => x.kind === 'run').map(({ id, verdict, task }) => [id, verdict, task]), [[ID(1), 'passed', 'DH-1']]);
  assert.deepEqual([page.counts.runList, page.counts.taskRead], [runList, taskRead], 'nothing kept was read again');
});

test('a run that has just started is at work at once, with the step of its log found beside the other logs', async (t) => {
  const time = clock(), shop = project('shop', time, { tasks: TASKS });
  shop.work(1, 'DH-1');
  const page = await serve(t, time, [shop]);
  assert.equal((await page.project('shop')).runs?.length, 1);
  time.forward(2);
  shop.work(2, 'DH-3', { minutes: 0, listed: false, steps: ['provenance'] });
  const { runs } = await page.project('shop');
  assert.deepEqual(runs.map((r) => [r.id, r.task, r.step]).sort(), [[ID(1), 'DH-1', 'implement'], [ID(2), 'DH-3', 'provenance']]);
  time.forward(2);
  shop.journal({ run: ID(2), workflow: 'hornbook-task', decisionWait: { node: 'implement-decision-wait' }, at: time.iso() });
  const stopped = (await page.project('shop')).runs.find((r) => r.id === ID(2));
  assert.match(stopped.stopped, /waits for an answer/);
});

test('a landing that closes, a failed check and a new version are told from their records', async (t) => {
  const time = clock(), shop = project('shop', time, { tasks: TASKS });
  shop.landing('lane-1', ['DH-2']);
  const page = await serve(t, time, [shop]);
  assert.equal((await page.project('shop')).landing?.id, 'lane-1');
  time.forward(2);
  shop.landed('lane-1', ['DH-2'], { ago: 0 });
  shop.release('rel-2');
  const next = await page.project('shop');
  assert.equal(next.landing, null);
  assert.equal(next.release, 'rel-2');
  assert.deepEqual(next.lately.map((x) => [x.kind, x.outcome ?? x.release]).sort(), [['landing', 'landed'], ['version', 'rel-2']]);
  time.forward(11 * 60);
  assert.deepEqual((await page.project('shop')).lately, [], 'after ten minutes it is no longer lately');
});

test('a test file run again alone counts once, with its own result', async (t) => {
  const time = clock(), shop = project('shop', time, { tasks: TASKS });
  shop.landing('lane-1', ['DH-2']);
  shop.results('lane-1', 'results-bb.json.live', { 'test/a.test.mjs': 'passed', 'test/b.test.mjs': 'failed' });
  const page = await serve(t, time, [shop]);
  const { landing } = await page.project('shop');
  assert.deepEqual([landing?.done, landing?.failures], [2, ['test/b.test.mjs']]);
  assert.deepEqual([landing.all, landing.left], [null, null], 'no landing before it, so no total and no time left');
  time.forward(2);
  shop.results('lane-1', 'results-cc.json.live', { 'test/b.test.mjs': 'passed' });
  const next = (await page.project('shop')).landing;
  assert.deepEqual([next.done, next.failures], [2, []]);
});

test('twenty looks within fifteen seconds read no more than one look at the Overview, and a quiet look reads nothing', async (t) => {
  const time = clock(), shop = project('shop', time, { tasks: TASKS });
  shop.landed('lane-0', ['DH-9'], { tests: 4 });
  shop.work(1, 'DH-1');
  shop.landing('lane-1', ['DH-2']);
  shop.results('lane-1', 'results-bb.json.live', { 'test/a.test.mjs': 'passed' });
  const git = [];
  setGitSpawn({ spawn: (cmd, args, opts) => { git.push(args.join(' ')); return childProcess.spawnSync(cmd, args, { ...opts, windowsHide: true }); } });
  t.after(() => setGitSpawn());
  const other = clock(), shelf = project('shelf', other, { tasks: TASKS });
  shelf.work(1, 'DH-1');
  const overview = await serve(t, other, [shelf]);
  const start = { ...overview.counts };
  assert.equal((await overview.get('/p/shelf/overview')).status, 200);
  const cost = Object.fromEntries(Object.keys(start).map((k) => [k, overview.counts[k] - start[k]]));

  const page = await serve(t, time, [shop]);
  const mine = { ...page.counts };
  assert.equal((await page.project('shop')).runs?.length, 1, 'the first look finds the run');
  shop.receipt('DH-3', 'verify');
  assert.equal((await page.project('shop')).lately.length, 1, 'the second look finds the receipt by its name');
  const seen = { spawned: 0, read: [] };
  const began = () => { seen.spawned += 1; throw new Error('a quiet look starts no process'); };
  const spawnWas = childProcess.spawn;
  const spawnSyncWas = childProcess.spawnSync;
  const execFileWas = childProcess.execFile;
  const execFileSyncWas = childProcess.execFileSync;
  const forkWas = childProcess.fork;
  const spies = ['readFileSync', 'openSync', 'readSync'].map((name) => { const real = fs[name]; return t.mock.method(fs, name, (...a) => { seen.read.push(`${name} ${a[0]}`); return real(...a); }); });
  try {
    childProcess.spawn = began;
    childProcess.spawnSync = began;
    childProcess.execFile = began;
    childProcess.execFileSync = began;
    childProcess.fork = began;
    syncBuiltins();
    for (let i = 0; i < 18; i += 1) { time.forward(0.6); await page.project('shop'); }
  } finally {
    childProcess.spawn = spawnWas;
    childProcess.spawnSync = spawnSyncWas;
    childProcess.execFile = execFileWas;
    childProcess.execFileSync = execFileSyncWas;
    childProcess.fork = forkWas;
    for (const spy of spies) spy.mock.restore();
    syncBuiltins();
  }
  assert.deepEqual(seen, { spawned: 0, read: [] }, 'a look that finds nothing new');
  for (const what of ['runList', 'runRead', 'taskRead']) assert.ok(page.counts[what] - mine[what] <= cost[what], `${what}: ${page.counts[what] - mine[what]} for twenty looks, ${cost[what]} for one Overview`);
  assert.deepEqual(git.filter((line) => /receipts\/\S+\.json|cat-file/.test(line)), [], 'no receipt file is opened');
});

// DH-2898: a pause is written without a time of its own at times; the last time the journal gave for the run stands.
test('a pause without a time tells no stopped agent of a run the list does not hold, and a fresh one the list holds says why', async (t) => {
  const time = clock(), shop = project('shop', time, { tasks: TASKS });
  shop.work(1, 'DH-1', { minutes: 600, listed: false });
  shop.journal({ run: ID(1), workflow: 'hornbook-task', verdict: 'paused', at: null });
  shop.work(2, 'DH-3');
  const page = await serve(t, time, [shop]);
  assert.deepEqual((await page.project('shop')).runs?.map((r) => [r.id, r.stopped]), [[ID(2), null]], 'the old pause is neither at work nor stopped');
  time.forward(2);
  shop.journal({ run: ID(2), workflow: 'hornbook-task', quotaStop: { node: 'implement' }, at: time.iso() });
  assert.deepEqual((await page.project('shop')).runs.map((r) => [r.id, r.stopped]), [[ID(2), 'It waits for the provider limit to reset.']]);
});
