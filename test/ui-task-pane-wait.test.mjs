// DH-1567: a selected task's pane on Board and List answers with the task's identity, stage and description from its
// `show` read while its code-findings and history reads still run, and a selection never waits on a ledger refresh's
// reads. The fixture is a real ledger whose installed task script the page runs through its worker (runScript); the
// test holds chosen reads in an injected `taskRead` or, to show the worker's queue, in an injected `fork`.
import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { EventEmitter, once } from 'node:events';
import test from 'node:test';
import { git, refine, setup, snapshot, task } from './backlog-helpers.mjs';
import { boxFor, install, optionsFor, output, pageUrl, readAt, startUi, until } from './ui-page-helpers.mjs';
import { runScript } from '../src/ui-reads.mjs';
import { LIMITS } from '../src/ui-workflows.mjs';

const fixture = () => snapshot('ui-pane-wait', () => {
  const p = setup(2);
  refine(p.project, 'DH-1', 'claude:coord', { description: 'Pane-One-Description' });
  refine(p.project, 'DH-2', 'claude:coord', { description: 'Pane-Two-Description' });
  return p;
});

const NOW = new Date('2026-12-05T12:00:00Z');
const START_READS = /^hb: ui start reads done/;
const NEW_REVISION = /^hb: ui: shop now reads ledger revision /;
const localTip = (dir) => git(dir, 'rev-parse', 'refs/remotes/origin/hb/backlog');
// DH-1's code findings carry one advice item, so the full pane has a Code-review advice section.
const ADVICE = { receipt: 'receipts/DH-1/r.json', id: 'C1', severity: 'should', text: 'Code-Advice-Marker' };
const withAdvice = (args) => (answer) => (args[0] === 'findings' && args[1] === 'DH-1' ? { ...answer, advice: [ADVICE] } : answer);
const optionalOf = (id) => (args) => (args[0] === 'findings' || args[0] === 'history') && args[1] === id;
const paneOf = (body) => /<article class="task-pane">[\s\S]*?<\/article>/.exec(body)?.[0] ?? assert.fail(`no task pane: ${body}`);
const LOADING = '<p class="muted pane-loading">';

// A page on a fresh fixture copy. hold(args) picks the task-script reads held until release(); fork replaces
// child_process.fork in the page's worker; every read's argument list is recorded in `calls`.
async function page(t, name, { hold = () => false, limits = LIMITS, fork: forkImpl, extra = {} } = {}) {
  const dir = install(fixture(), { name: 'shop' });
  const ledger = localTip(dir);
  const held = [];
  const calls = [];
  let holding = true;
  const taskRead = (project, args, opts) => {
    calls.push(args);
    const go = () => runScript(project, args, { ...opts, fork: forkImpl }).then(withAdvice(args));
    if (!holding || !hold(args)) return go();
    return new Promise((resolve, reject) => { held.push(() => go().then(resolve, reject)); });
  };
  // Lets every held read go on and resolves once each has answered.
  const release = () => { holding = false; return Promise.allSettled(held.splice(0).map((go) => go())); };
  // Released before the page stops, which waits for every read it started.
  t.after(release);
  const out = output();
  const signals = new EventEmitter();
  const run = startUi(t, [dir], optionsFor(boxFor(name), out, { signals, extra: { taskRead, limits, now: () => NOW, ...extra } }));
  const url = await pageUrl(out);
  await until(() => out.said.some((l) => START_READS.test(l)), 'the start reads', 30000);
  return {
    dir, ledger, held, calls, out, release,
    get: (address) => readAt(new URL(address, url).toString()),
    // The answer to `address`, failing when it does not come while the held reads stay held.
    answered: async (address, what) => {
      let body = null;
      readAt(new URL(address, url).toString()).then((b) => { body = b; }, (e) => { body = e; });
      await until(() => body !== null, what, 20000);
      if (body instanceof Error) throw body;
      return body;
    },
    stop: async () => { release(); signals.emit('SIGINT'); assert.equal(await run, 0); },
  };
}

// Criteria 1 to 3: the pane answers while DH-1's findings and history reads are held, and once they are released the
// same address answers the full pane, equal to the pane of a page whose reads were never held.
async function heldThenFull(t, address) {
  const [gated, plain] = await Promise.all([
    page(t, 'pane-gated', { hold: optionalOf('DH-1'), limits: { ...LIMITS, paneWaitMs: 0 } }),
    page(t, 'pane-plain', { limits: { ...LIMITS, paneWaitMs: 60000 } }),
  ]);
  const body = await gated.answered(address, 'the pane while its findings and history reads are held');
  assert.equal(gated.held.length, 2, 'both optional reads were asked for and are still held');
  const pane = paneOf(body);
  assert.ok(pane.includes('<h2 class="pane-title" title="DH-1 Task 1">DH-1 Task 1</h2>'), `the id and title: ${pane}`);
  assert.match(pane, /<span class="stage-chip" data-stage="([A-Z]+)"><span class="stage-name" title="\1">[A-Z][a-z ]+<span class="sr-only"> \(\1\)<\/span><\/span><\/span>/, 'the stage chip');
  assert.ok(pane.includes('Pane-One-Description'), 'the description');
  // DH-1686: the loading line sits in the waiting place, with its sliding bar, clock and countdown.
  assert.match(pane, /<section id="task-history"><h2>History<\/h2>[\s\S]*?<div class="waiting" role="status"><span class="waiting-bar" aria-hidden="true"><\/span><p class="muted pane-loading">Loading the history[\s\S]*?<\/p><\/div><\/section>/, 'the History heading with its loading line');
  assert.equal(pane.split(LOADING).length, 2, 'one loading line');
  assert.ok(!pane.includes('<h2>Code-review advice</h2>') && !pane.includes('Code-Advice-Marker'), 'no Code-review advice section');
  assert.ok(!/<p class="muted empty-sections">[^<]*code-review advice/.test(pane), 'no code-review advice on the empty line');
  assert.ok(pane.includes('<meta http-equiv="refresh" content="5">'), 'the pane reloads itself');
  await gated.release();
  const full = paneOf(await gated.get(address));
  assert.ok(full.includes('Code-Advice-Marker') && full.includes('<h2>Workflow runs</h2>') && !full.includes(LOADING), `the full pane: ${full}`);
  assert.ok(!full.includes('http-equiv="refresh"'), 'the full pane does not reload itself');
  assert.equal(full, paneOf(await plain.get(address)), 'the full pane equals the pane of a page that never held a read');
  assert.equal(gated.ledger, plain.ledger, 'both pages read the same ledger revision');
  const pin = ['--ref', gated.ledger, '--no-fetch'];
  for (const args of gated.calls.filter((a) => a[1] === 'DH-1')) assert.deepEqual(args.slice(-3), pin, `${args.join(' ')} reads the page's revision`);
  assert.equal(gated.calls.filter((a) => a[1] === 'DH-1').length, 3, 'show, findings and history were each read once');
  await Promise.all([gated.stop(), plain.stop()]);
}

test('DH-1567 Board: a held findings and history read leave the pane with its identity, stage, description and a loading History', async (t) => {
  await heldThenFull(t, '/p/shop/tasks?task=DH-1');
});

test('DH-1567 List: a held findings and history read leave the pane with its identity, stage, description and a loading History', async (t) => {
  await heldThenFull(t, '/p/shop/tasks?layout=list&task=DH-1');
});

// A page whose ledger tip the test moves; the refresh tick is a mocked interval the test ticks.
const REFRESH_MS = 50;
async function following(t, name, options) {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const tip = { now: null };
  const p = await page(t, name, { ...options, extra: { refreshMs: REFRESH_MS, ledgerTip: () => tip.now } });
  tip.now = p.ledger;
  // A new task moves the local ledger tip past the page's revision, and the tick starts the refresh.
  p.refresh = () => { task(p.dir, ['new', 'Newer-Task-Marker'], { as: 'claude:coord' }); tip.now = localTip(p.dir); t.mock.timers.tick(REFRESH_MS); };
  return p;
}

test('DH-1567 guard: while a refresh read and an optional read of DH-1 are held, selecting DH-2 answers its id, title and description', async (t) => {
  const hold = (args) => args[0] === 'report' || optionalOf('DH-1')(args);
  const p = await following(t, 'pane-guard', { hold, limits: { ...LIMITS, paneWaitMs: 0 } });
  // DH-1's request is not awaited: before DH-1567 it waits for its held reads.
  p.get('/p/shop/tasks?task=DH-1').catch(() => {});
  await until(() => p.held.length === 2, 'the held findings and history reads of DH-1', 30000);
  p.refresh();
  await until(() => p.held.length === 3, 'the held refresh read', 30000);
  for (const address of ['/p/shop/tasks?task=DH-2', '/p/shop/tasks?layout=list&task=DH-2']) {
    const pane = paneOf(await p.answered(address, `${address} while the other reads are held`));
    assert.ok(pane.includes('DH-2 Task 2') && pane.includes('Pane-Two-Description'), `DH-2's id, title and description: ${pane}`);
  }
  await p.stop();
});

// A fork whose workers answer one message at a time, as src/ui-reader-worker.mjs does: once a message `hold` picks is held,
// it and every later message to the same worker wait for release(), so the worker is busy with the held read.
function serialFork(hold) {
  const children = [];
  const queues = [];
  let holding = true;
  const forkImpl = (file, args, options) => {
    const child = fork(file, args, { ...options, windowsHide: true });
    const send = child.send.bind(child);
    const queue = [];
    queues.push(queue);
    child.send = (message, done) => {
      if (holding && (queue.length || hold(message.args))) queue.push(() => send(message, done));
      else send(message, done);
      return true;
    };
    children.push(child);
    return child;
  };
  const release = () => { holding = false; for (const queue of queues) for (const go of queue.splice(0)) go(); };
  return { fork: forkImpl, children, queues, release };
}

test('DH-1567 queue: a refresh\'s report read runs in a worker of its own, so a selection does not wait behind it, and the page then reads the new revision', async (t) => {
  const workers = serialFork((args) => args[0] === 'report');
  const p = await following(t, 'pane-queue', { fork: workers.fork, limits: { ...LIMITS, paneWaitMs: 60000 } });
  t.after(() => { workers.release(); return Promise.all(workers.children.filter((c) => c.exitCode === null && c.signalCode === null).map((c) => { const exited = once(c, 'exit'); c.kill(); return exited; })); });
  assert.equal(workers.children.length, 1, 'the start reads used one worker');
  p.refresh();
  await until(() => workers.queues.some((q) => q.length), 'the refresh\'s held report read', 30000);
  const pane = paneOf(await p.answered('/p/shop/tasks?task=DH-2', 'the DH-2 pane while the refresh\'s report read is held'));
  assert.ok(pane.includes('DH-2 Task 2') && pane.includes('Pane-Two-Description'), `DH-2's pane: ${pane}`);
  assert.ok(pane.includes('<h2>History</h2>') && !pane.includes(LOADING), 'the pane waited for its own reads only');
  assert.ok(!p.out.said.some((l) => NEW_REVISION.test(l)), 'the refresh is still held');
  const [first] = workers.children;
  workers.release();
  await until(() => p.out.said.some((l) => NEW_REVISION.test(l)), 'the swap to the new revision', 30000);
  assert.ok((await p.get('/p/shop/tasks?task=DH-3')).includes('Newer-Task-Marker'), 'the page reads the new revision');
  await until(() => first.exitCode !== null || first.signalCode !== null, 'the old revision\'s worker to end', 30000);
  assert.equal(workers.children.filter((c) => c.exitCode === null && c.signalCode === null).length, 1, 'one worker reads for the page after the swap');
  await p.stop();
});
