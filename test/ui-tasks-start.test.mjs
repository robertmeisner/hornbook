// DH-1578: the page listens once each project's ledger is fetched and pinned, and Tasks answers from its list read while
// the start report, a child process of its own, still runs. The fixture is a real ledger whose installed task script
// the page runs; the test holds the start report in an injected `reportRead` and checks the order of answers and the
// release, never a time.
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { git, setup, snapshot, task } from './backlog-helpers.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { boxFor, install, optionsFor, output, pageUrl, readAt, startUi, until } from './ui-page-helpers.mjs';
import { runScript, spawnScript } from '../src/ui-reads.mjs';
import { LIMITS } from '../src/ui-workflows.mjs';

// DH-2 has a clean grill, so it waits for PO approval: Needs you holds it once the start report answers.
const fixture = () => snapshot('ui-tasks-start', () => {
  const p = setup(2);
  const clean = path.join(fs.mkdtempSync(path.join(TEST_TMP, 'ui-tasks-start-')), 'g.json');
  fs.writeFileSync(clean, JSON.stringify({ findings: [] }));
  task(p.project, ['record', 'DH-2', 'grill', '--file', clean], { as: 'claude:reviewer' });
  return p;
});

const NOW = new Date('2026-12-08T12:00:00Z');
const START_READS = /^hb: ui start reads done/;
const LOADING = '<p class="muted board-loading">';
const localTip = (dir) => git(dir, 'rev-parse', 'refs/remotes/origin/hb/backlog');
const main = (body) => /<main class="main">([\s\S]*)<\/main>/.exec(body)?.[1] ?? assert.fail(`no main: ${body}`);
const columns = (body) => [...body.matchAll(/<section class="stage-col(?: shown)?" data-stage="([^"]+)"[^>]*>/g)].map((m) => m[1]);
const cardIds = (body) => [...body.matchAll(/<li class="stage-card[^"]*"[^>]*><div class="stage-card-head"><a class="task-link" href="[^"]*">([^<]+)<\/a>/g)].map((m) => m[1]).sort();

// A page on a fresh fixture copy. hold: the start report read waits for release(); `projects` holds the page's project
// object, whose kept reads the test inspects.
async function page(t, name, { hold = false } = {}) {
  const dir = install(fixture(), { name: 'shop' });
  const ledger = localTip(dir);
  const held = [];
  let holding = hold;
  const reportRead = (project, args, opts) => {
    if (!holding) return spawnScript(project, args, opts);
    return new Promise((resolve, reject) => { held.push(() => spawnScript(project, args, opts).then(resolve, reject)); });
  };
  const projects = new Set();
  const taskRead = (project, args, opts) => { projects.add(project); return runScript(project, args, opts); };
  const release = () => { holding = false; return Promise.allSettled(held.splice(0).map((go) => go())); };
  // Released before the page stops, which waits for every read it started.
  t.after(release);
  const out = output();
  const signals = new EventEmitter();
  const limits = { ...LIMITS, paneWaitMs: 60000 };
  const run = startUi(t, [dir], optionsFor(boxFor(name), out, { signals, extra: { reportRead, taskRead, limits, now: () => NOW } }));
  const url = await pageUrl(out);
  const at = (address) => new URL(address, url).toString();
  return {
    dir, ledger, held, out, release, projects,
    get: (address) => readAt(at(address)),
    started: () => until(() => out.said.some((l) => START_READS.test(l)), 'the start reads', 60000),
    stop: async () => { await release(); signals.emit('SIGINT'); assert.equal(await run, 0); },
  };
}

test('criterion 2: with the start report held, the page listens and Tasks answers with the pinned task ids and one loading line', async (t) => {
  const p = await page(t, 'start-held', { hold: true });
  assert.equal(p.held.length, 1, 'the page listens while its start report read is held');
  // Every other view waits for the start report.
  let overview = null;
  fetch(new URL('/p/shop/overview', (await pageUrl(p.out))).toString()).then((r) => r.text()).then((b) => { overview = b; }, (e) => { overview = e; });
  const board = await p.get('/p/shop/tasks?layout=board');
  assert.equal(p.held.length, 1, 'Tasks answered before the start report was released');
  const want = task(p.dir, ['list', '--ref', p.ledger, '--no-fetch', '--json']).tasks.map((x) => x.id).sort();
  assert.deepEqual(want, ['DH-1', 'DH-2']);
  assert.deepEqual(cardIds(board), want, "the board's cards are the pinned revision's tasks");
  assert.ok(board.includes(`Read at ledger revision ${p.ledger.slice(0, 12)}.`), 'the board names the pinned revision');
  assert.equal(board.split(LOADING).length, 2, 'one loading line');
  assert.ok(!columns(board).includes('needs-you') && !columns(board).includes('with-agents'), 'no Needs you or With agents column');
  assert.ok(board.includes('<meta http-equiv="refresh" content="5">'), 'the page reloads itself');
  const list = await p.get('/p/shop/tasks?layout=list');
  assert.ok(!list.includes('task-row selected'), 'the List selects no task');
  assert.equal(overview, null, 'the Overview still waits for the start report');
  // DH-2344: the default address draws Links, which also answers while the start report is held.
  assert.match(await p.get('/p/shop/tasks'), /<svg class="conn-graph"/, 'the plain address draws the Links diagram before the release');
  assert.equal(p.held.length, 1, 'and the start report is still held');
  await p.release();
  await until(() => overview !== null, 'the Overview after the release');
  assert.ok(typeof overview === 'string' && overview.includes('<main class="main">'), 'the Overview answers after the release');
  await p.stop();
});

test('criterion 3: once the held start report answers, Board and List equal those of a page whose report was never held', async (t) => {
  const [held, plain] = await Promise.all([page(t, 'start-later', { hold: true }), page(t, 'start-plain')]);
  assert.equal(held.ledger, plain.ledger, 'both pages read the same ledger revision');
  assert.ok((await held.get('/p/shop/tasks?layout=board')).includes(LOADING), 'the held page answered Tasks while its report was held');
  await held.release();
  await Promise.all([held.started(), plain.started()]);
  for (const address of ['/p/shop/tasks?layout=board', '/p/shop/tasks?layout=list']) {
    const [after, never] = await Promise.all([held.get(address), plain.get(address)]);
    assert.ok(address.includes('list') ? never.includes('task-row selected') : columns(never).includes('needs-you'), 'the plain page shows what waits on a person');
    assert.equal(main(after), main(never), `${address} equals the never-held page`);
  }
  await Promise.all([held.stop(), plain.stop()]);
});

test("criterion 4: a held start report on a newer revision moves Tasks to it and drops the fetched tip's reads", async (t) => {
  const p = await page(t, 'start-newer', { hold: true });
  assert.ok((await p.get('/p/shop/tasks?layout=board')).includes(`Read at ledger revision ${p.ledger.slice(0, 12)}.`), 'Tasks reads the fetched tip first');
  task(p.dir, ['new', 'Newer-Task-Marker'], { as: 'claude:coord' });
  const newer = localTip(p.dir);
  assert.notEqual(newer, p.ledger);
  await p.release();
  await p.started();
  const board = await p.get('/p/shop/tasks?layout=board');
  assert.ok(board.includes(`Read at ledger revision ${newer.slice(0, 12)}.`), "Tasks names the report's revision");
  assert.ok(board.includes('Newer-Task-Marker'), 'the board holds the newer task');
  const [project] = [...p.projects].filter((x) => x.reads);
  const kept = [...project.reads.keys()];
  assert.ok(kept.some((k) => k.split('\0').includes(newer)), 'the kept reads hold the newer revision');
  assert.deepEqual(kept.filter((k) => k.split('\0').includes(p.ledger)), [], "none of the fetched tip's reads remain");
  await p.stop();
});
