// DH-2959: the list of what failed or was cancelled in the last 24 hours, on the Workflows view (src/ui-workflows-failed.mjs):
// what each run came to, what falls out of the list, and how the choice stands beside the other filters.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { statePath } from '../src/names.mjs';
import { WORKFLOWS_VIEW } from '../src/ui-workflows.mjs';
import { endedList } from '../src/ui-workflows-failed.mjs';
import { ID, clock, project, row, said, serve } from './ui-fun-fixture.mjs';
import { noRuns } from './ui-page-helpers.mjs';
import { MIN, T0, box, iso, writeJournal } from './ui-workflow-helpers.mjs';

process.env.TZ = 'Europe/Warsaw';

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

// DH-3081: the number Live gives and the list it leads to agree, also in a second checkout of the same backlog.
test('a run whose task was taken on another computer after it failed is settled, and one that failed since stays open', async (t) => {
  const time = clock(), [after, before, again] = ['after', 'before', 'again'].map((name) => project(name, time, { tasks: TASKS }));
  again.sameBacklog(after);
  for (const p of [after, before, again]) p.ran(1, 'DH-1', { verdict: 'failed', why: 'The price check broke.', from: 90, ago: 40 });
  for (const p of [after, again]) p.taken('DH-1', { minutes: 30 });
  before.taken('DH-1', { minutes: 50 });
  const page = await serve(t, time, [after, before, again]), told = (await page.now()).projects;
  assert.deepEqual(told.map((p) => [p.key, p.facts.open]), [['after', 0], ['before', 1], ['again', 0]]);
  const list = async (name) => said((await page.get(`/p/${name}/workflows?ended=failed`)).body);
  for (const name of ['after', 'again']) assert.match(await list(name), /1 failed, all settled.*Being built on another computer/);
  assert.match(await list('before'), /1 open · 1 failed.*Open/);
});

test('with nothing failed the list is one line, and a choice nobody knows is the list of all runs', async (t) => {
  const time = clock(), shop = project('shop', time, { tasks: TASKS });
  shop.ran(1, 'DH-1');
  const page = await serve(t, time, [shop]);
  assert.match(said((await page.get('/p/shop/workflows?ended=failed')).body), /No run failed or was cancelled in the last 24 hours\./);
  assert.match(said((await page.get('/p/shop/workflows?ended=open')).body), /No failed run of the last 24 hours is still open\./);
  assert.match((await page.get('/p/shop/workflows?ended=other')).body, new RegExp(`data-run="${ID(1)}"`));
});

// ---- each row, drawn in process from a run journal and its run records ----

const DAY = 86400000;
const text = (html) => html.replace(/<[^>]+>/g, '');
const unescape = (html) => html.replace(/&(lt|gt|quot|#39|amp);/g, (_, e) => ({ lt: '<', gt: '>', quot: '"', '#39': "'", amp: '&' })[e]);
const head = (html) => [...html.matchAll(/<th>([\s\S]*?)<\/th>/g)].map((m) => text(m[1]));
const timeOf = (cell) => { const m = /<time datetime="([^"]+)" title="([^"]+)">([^<]+)<\/time>/.exec(cell); assert.ok(m, `a <time> element: ${cell}`); return { datetime: m[1], title: m[2], text: m[3] }; };
// The whole list of one project on the fixed clock; `read` answers its task list.
const drawn = (p, { ctx = {}, read = async () => ({ tasks: [] }) } = {}) => endedList(p, { now: T0, ownRuns: noRuns, ...ctx }, 'failed', read);

// DH-2876: a run a person or agent stopped is no failure; every recorded cancel counts, one without a name too (DH-2908).
test('a run stopped on purpose is counted apart from the failed ones, in grey, and one without a name says so', async () => {
  const dir = box('stopped-apart').root;
  const runId = (n) => `${String(n).padStart(8, '0')}-0000-4000-8000-${String(n).padStart(12, '0')}`;
  const heading = (panel) => /<h2>([\s\S]*?)<\/h2>/.exec(panel)[1];
  const panelOf = async (...stops) => {
    writeJournal(dir, box('stopped-apart-journal'), stops.map((by, i) => ({ run: runId(i + 1), task: `DH-${i + 1}`, verdict: 'blocked', at: iso(-(i + 1) * MIN),
      recordExtra: { problems: ['checks failed'], ...(by !== null && { status: 'cancelled' }) }, ...(by && { rowExtra: { cancelledBy: by } }) })));
    const project = { key: 'shop', name: 'shop', ledger: 'abc', needsYou: [], done: [], dir };
    return drawn(project);
  };
  const row = (panel, n) => new RegExp(`<tr[^>]*data-key="failed:shop:${runId(n)}"[^>]*>[\\s\\S]*?</tr>`).exec(panel)[0];
  for (const [by, said] of [['human:pat', 'human:pat'], ['name not supplied', 'no name recorded'], ['', 'no name recorded']]) {
    const panel = await panelOf(null, by);
    assert.equal(text(heading(panel)), 'Failed or cancelled, last 24 hours 1 open · 1 failed · 1 cancelled', 'what still needs work comes first');
    assert.match(heading(panel), /<span class="badge ov-failed-badge"[^>]*>1 open · 1 failed<\/span>/, 'the red part counts the failed run alone');
    assert.match(row(panel, 1), /sign-failed[\s\S]*Blocked[\s\S]*<strong>Open<\/strong>/);
    assert.match(row(panel, 2), new RegExp(`data-settled[\\s\\S]*<span class="sign sign-stopped">[\\s\\S]*?Cancelled</span></span> · ${said}</td>`));
    assert.doesNotMatch(row(panel, 2), /sign-failed|Blocked/, 'no red sign');
    const only = await panelOf(by);
    assert.equal(text(heading(only)), 'Failed or cancelled, last 24 hours 1 cancelled');
    assert.doesNotMatch(heading(only), /ov-failed-badge/, 'nothing in the heading is red');
  }
});

// DH-2898: a count of failed attempts is a call for help only while one is open.
test('the count of failed attempts is red only while one is open, otherwise quiet, and a title under Failed attempts has room on a wide window', async () => {
  const heading = (panel) => /<h2>([\s\S]*?)<\/h2>/.exec(panel)[1];
  const open = heading(await failedPanel('checks failed'));
  assert.match(open, /<span class="badge ov-failed-badge"[^>]*>1 open · 1 failed<\/span>/);
  const settled = heading(await failedPanel('checks failed', 'manual'));
  assert.equal(text(settled), 'Failed or cancelled, last 24 hours 1 failed, all settled');
  assert.doesNotMatch(settled, /ov-failed-badge/, 'nothing in the heading is red');
  assert.doesNotMatch(WORKFLOWS_VIEW.style, /ov-settled-badge[^{]*\{[^}]*trouble/, 'nor is its own colour');
  assert.match(WORKFLOWS_VIEW.style, /^@media \(min-width:1280px\)\{table\.ov-failed-table td\.ov-title\{min-width:18em\}/m);
});


const retryId = '22222222-0000-4000-8000-000000000002';
async function failedPanel(reason, retry, extra = {}, done = [], tasks = []) {
  const dir = box('attempt').root;
  writeJournal(dir, box('attempt-journal'), [
    { run: '11111111-0000-4000-8000-000000000001', task: 'DH-1', verdict: 'failed', at: iso(-2 * MIN), recordExtra: { problems: [reason] }, ...extra },
    ...(retry ? [{ run: retryId, verdict: 'passed', at: iso(-MIN), recordExtra: retry === 'manual' ? { provenance: { task: 'DH-1' } } : {} }] : []),
  ]);
  if (retry === 'adopted') {
    const file = statePath(dir, 'runs.jsonl');
    const lines = fs.readFileSync(file, 'utf8').trim().split('\n').map(line => JSON.parse(line));
    lines.find(row => row.launch && row.run === retryId).deliveryLaunch = { task: 'DH-1' };
    fs.writeFileSync(file, lines.map(row => JSON.stringify(row)).join('\n') + '\n');
  }
  const project = { key: 'shop', name: 'shop', ledger: 'abc', needsYou: [], done, dir };
  return drawn(project, { read: async (_, args) => ({ tasks: args[0] === 'list'
      ? tasks.filter(t => t.stage !== 'CLOSED' || args.includes('--all')) : [] }) });
}

test('an interrupted refinement stays open until the parent finishes through its parts', async () => {
  const panelFor = stage => failedPanel('interrupted', null, { workflow: 'hornbook-groom', verdict: 'interrupted' }, [], [
    { id: 'DH-1', title: 'Split report', stage, children: ['DH-2', 'DH-3'] },
  ]);
  const open = await panelFor('IMPLEMENTING');
  assert.match(open, /1 open · 1 failed/);
  assert.match(open, /<strong>Open<\/strong>/);

  const done = await panelFor('DONE');
  assert.match(done, /<span class="badge ov-settled-badge"[^>]*>1 failed, all settled<\/span>/);
  assert.match(done, /data-settled[^]*href="\/p\/shop\/task\/DH-1">Task done<\/a>/);
});

test('a closed task settles its blocked build and keeps its title and link', async () => {
  const panel = await failedPanel('blocked', null, { verdict: 'blocked' }, [], [
    { id: 'DH-1', title: 'Retire the old report', stage: 'CLOSED' },
  ]);
  assert.match(panel, /<span class="badge ov-settled-badge"[^>]*>1 failed, all settled<\/span>/);
  assert.match(panel, /data-settled[^]*Retire the old report[^]*href="\/p\/shop\/task\/DH-1">Task closed<\/a>/);
});

test('a failed outcome wraps separately from the workflow and verdict', async () => {
  const panel = await failedPanel('cancelled', null, { verdict: 'blocked', rowExtra: { cancelledBy: 'human:pat' } });
  assert.match(panel, /<td class="ov-outcome"><span class="ov-nowrap"><a [^>]+>task<\/a> <span class="sign sign-stopped">[^]*?Cancelled<\/span><\/span> · human:pat<\/td>/);
  assert.match(WORKFLOWS_VIEW.style, /table\.ov-table tr\.ov-failed td\.ov-outcome\{white-space:normal[;}]/);
});

test('only acceptance after a blocked conflict repair settles it without a retry', async () => {
  for (const offset of [null, -3, -2, -1]) {
    const done = offset === null ? [] : [{ id: 'DH-1', at: iso(offset * MIN), outcome: 'accepted' }];
    const panel = await failedPanel('conflict', null, { workflow: 'hornbook-conflict', verdict: 'blocked' }, done);
    if (offset === -1) {
      assert.match(panel, /<span class="badge ov-settled-badge"[^>]*>1 failed, all settled<\/span>/);
      assert.match(panel, /data-settled[^]*href="\/p\/shop\/task\/DH-1">Task done<\/a>/);
    } else {
      assert.match(panel, /1 open · 1 failed/);
      assert.match(panel, /<strong>Open<\/strong>/);
    }
  }
});

test('a short I/O error stays visible, unfolded', async () => {
  const panel = await failedPanel('I/O error');
  assert.ok(panel.includes('<td class="ov-reason">I/O error.</td>'));
});

const folder = '/home/' + 'long-folder/'.repeat(12);
const goneTree = `worktree ${folder}build is gone; surfaces not verified`;
const testName = 'raw HTML is escaped and no external address becomes a fetched resource or a link';
const failedCheck = `check test failed (log: ${folder}test.log): failing test: ${testName}`;
const problem = 'review not started: fast lane check failed; run: checks gate';
const passed = '.183805ms) ✔ notPlain catches each kind (2ms)\n✔ another test (1ms)';
const truncated = 'ession, divided, with the option (0.170837ms) ✔ the scan passes (1ms) ✔ another test';
const scaleTitle = 'a chain too tall for the box at 11/12 is drawn at 11/12 with the selected task centred';
const review = 'review 1: changes, 1 finding(s) GATE FAILED: fast lane stopped by review';
for (const [name, recordExtra, visible, full, files] of [
  ['cancellation', { status: 'cancelled', problems: [goneTree] }, /^Cancelled; who did it was not recorded\.$/, goneTree],
  ['failed test', { failedChecks: [failedCheck] }, new RegExp(testName), failedCheck],
  ['problem after passed checks', { problems: ['gate verify is failed', problem], nodes: { implement: 'failed' },
    nodeErrors: { implement: passed } }, /^A check of the fast lane failed, so the review did not start\.$/, problem],
  ['problem after a truncated test name', { problems: ['gate verify is failed', problem], nodes: { implement: 'failed' },
    nodeErrors: { implement: truncated } }, /^A check of the fast lane failed, so the review did not start\.$/, truncated],
  ['scale in a test title', { failedChecks: [failedCheck.replace(testName, scaleTitle)] }, new RegExp(scaleTitle), scaleTitle],
  ['review defect', { problems: [review] }, /^The review of round 2 found a blocker: Missing validation\.$/, review, {
    'reviews/01.json': { findings: [{ severity: 'blocker', text: 'Old defect' }] },
    'reviews/02.json': { findings: [{ severity: 'should', text: 'Advice' }, { severity: 'blocker', text: 'Missing validation' }] },
  }],
  ['shortened path', { problems: [`could not read ${folder}report.json`] }, /^Could not read report\.json\.$/, folder],
]) {
  test(`failed attempt shows ${name} and keeps the original detail`, async () => {
    const panel = await failedPanel(null, null, { recordExtra, files });
    const fold = panel.match(/<td class="ov-reason"><details><summary>([^<]*)<\/summary><div class="ov-reason-full">([^<]*)<\/div>/);
    assert.ok(fold, panel.match(/<td class="ov-reason">[^]*?<\/td>/)[0]);
    assert.match(fold[1], visible);
    assert.ok(fold[2].includes(full));
  });
}

for (const retry of ['adopted', 'manual']) {
  test(`a later ${retry} pass clears the open attempt`, async () => {
    const panel = await failedPanel('checks failed', retry);
    assert.match(panel, /<span class="badge ov-settled-badge"[^>]*>1 failed, all settled<\/span>/);
    assert.ok(panel.includes(`href="/p/shop/workflows/run/${retryId}">Passed later</a>`));
  });
}

test('the collapsed gate warning identifies the failed check', async () => {
  const panel = await failedPanel('GATE FAILED: run: checks gate: checks key 66eb check limit 9000 s FAIL test (npm run test:quick)');
  const visible = panel.match(/<td class="ov-reason">(?:<details><summary>)?([^<]*)/)[1];
  assert.match(visible, /The check test failed/);
});

test('a passing check before the failure stays in the full gate log without hiding the failed check', async () => {
  const reason = 'GATE FAILED: run: checks gate: checks key 66eb1234567890123456789012345678 check limit 9000 s pass lint (npm run lint) FAIL test (npm run test:quick)';
  const panel = await failedPanel(reason);
  assert.match(panel.match(/<summary>([^<]*)<\/summary>/)[1], /The check test failed/);
  assert.ok(panel.includes(`<div class="ov-reason-full">${reason}</div>`));
});

for (const verdict of ['interrupted', 'blocked']) test(`a supervisor cancellation settles the ${verdict} attempt and names the caller`, async () => {
  const dir = box('cancelled-' + verdict).root;
  writeJournal(dir, box('cancelled-journal-' + verdict), [{ run: 'abcdef01-2345-4789-abcd-ef0123456789', verdict,
    recordExtra: { status: verdict === 'blocked' ? 'cancelled' : 'failed' },
    at: iso(-MIN), rowExtra: { signal: verdict === 'interrupted' ? 'SIGTERM' : undefined, by: 'claude:test', cancelledBy: 'human:pat' } }]);
  const project = { key: 'shop', name: 'shop', ledger: 'abc', needsYou: [], done: [], dir };
  const panel = await drawn(project);
  assert.match(panel, /<h2>Failed or cancelled, last 24 hours <span class="badge ov-stopped-badge">1 cancelled<\/span><\/h2>/, 'no failed count, nothing red');
  assert.match(panel, /data-settled[^]*<span class="sign sign-stopped">[^]*?Cancelled<\/span><\/span> · human:pat/);
});

// DH-1695: the attempts that ended failed, blocked or interrupted in the last 24 hours.
test('the list names of each failed attempt its task, title, workflow, step, start and one-line reason', async () => {
  const runId = (n) => `${String(n).padStart(8, '0')}-0000-4000-8000-${String(n).padStart(12, '0')}`;
  const LONG = `implement did not finish: ${'the suite kept failing on a shared lock '.repeat(5)}\nsecond line of the reason`;
  const noisy = 'review not started: fast lane check failed; use hb task fast-lane DH-4 --full run:' + ' check passed'.repeat(190);
  const dir = box('failed').root;
  const b = box('failed-journal');
  const iso = (offset) => new Date(T0 + offset).toISOString();
  const run = (n, task, verdict, ago, extra = {}) => ({ run: runId(n), task, verdict, startedAt: iso(-ago - 10 * MIN), completedAt: iso(-ago), at: iso(-ago), ...extra });
  writeJournal(dir, b, [
    run(1, 'DH-1', 'blocked', 60 * MIN, { recordExtra: { problems: ['gate verdict-gate is failed', 'checks failed'], nodes: { implement: 'completed', 'verdict-gate': 'failed' } } }),
    run(2, 'DH-1', 'passed', 30 * MIN),
    run(3, 'DH-2', 'failed', 2 * 60 * MIN, { workflow: 'hornbook-groom', recordExtra: { problems: [LONG], nodes: { draft: 'failed' } } }),
    run(4, 'DH-3', 'interrupted', 3 * 60 * MIN, { recordExtra: { problems: [] }, files: { 'implement-stop.json': { coordinatorItems: ['coordinator: approve the new path'] } } }),
    run(5, 'DH-3', 'blocked', 4 * 60 * MIN, { recordExtra: { problems: [] } }),
    run(7, 'DH-2', 'passed', 10 * MIN),
    run(8, 'DH-4', 'blocked', 5 * 60 * MIN, { recordExtra: { problems: [noisy] } }),
    { run: runId(9), task: 'DH-4' },
    run(6, 'DH-1', 'blocked', DAY + MIN, { recordExtra: { problems: ['too old'] } }),
  ]);
  const done = [{ id: 'DH-1', outcome: 'accepted', at: iso(-10 * MIN) }];
  const project = { key: 'shop', name: 'shop', ledger: 'abc', needsYou: [{ id: 'DH-2', waitsOn: 'human:po' }],
    agentQueue: [{ id: 'DH-3', waitsOn: 'claude:coord' }], done, dir };
  const ownRuns = async () => ({ runs: [{ id: runId(9), workflow_name: 'hornbook-task', status: 'running', started_at: iso(-MIN) }] });
  const read = async () => ({ tasks: ['DH-1', 'DH-2', 'DH-3'].map((id) => ({ id, title: `Title ${id}` })) });
  const landed = await drawn(project, { ctx: { ownRuns }, read });
  assert.equal(landed.match(/<strong>Open<\/strong>/g)?.length, 3);
  assert.match(landed, /<span class="badge ov-failed-badge" title="3 of the 5 failed attempts are still open">3 open · 5 failed<\/span><\/h2>/);
  const failed = [...landed.matchAll(/<tr class="ov-failed"[^>]*>((?:<td[^>]*>[\s\S]*?<\/td>)+)<\/tr>/g)].map((m) => [...m[1].matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map((c) => c[1]));
  assert.equal(failed.length, 5, 'every failed row carries the ov-failed class; the passed run and the run older than 24 hours are left out');
  assert.deepEqual(head(landed), ['Task', 'Title', 'Workflow', 'Step', 'Started', 'Reason']);
  const [blocked, groom, stopped, bare, retry] = failed;
  assert.ok(blocked[2].includes(`href="/p/shop/workflows/run/${runId(2)}">Passed later</a>`));
  assert.match(text(groom[2]), /Open · human:po/, 'a different workflow cannot settle the groom');
  assert.match(text(bare[2]), /Open · claude:coord/);
  assert.ok(bare[2].includes(`href="/p/shop/workflows/run/${runId(5)}"`));
  assert.ok(retry[2].includes(`href="/p/shop/workflows/run/${runId(9)}">Running now</a>`));
  assert.match(retry[5], /<summary>A check of the fast lane failed, so the review did not start\.<\/summary>/);
  assert.ok(retry[5].includes(noisy));
  assert.deepEqual([blocked[0], blocked[1], blocked[3], blocked[5]].map(text), ['DH-1', 'Title DH-1', 'verdict-gate', 'The step verdict-gate failed: checks failed.'], 'a blocked build: task, title, the step where it stopped and its first problem that is not a gate summary (DH-1935)');
  assert.ok(blocked[2].includes(`href="/p/shop/workflows/run/${runId(1)}"`) && blocked[2].includes('<span class="sign sign-failed"><span class="sign-icon" aria-hidden="true">✕</span>Blocked</span>'), 'the workflow links the run and names how it ended');
  assert.equal(timeOf(blocked[4]).datetime, iso(-70 * MIN), 'Started is the run start');
  assert.equal(text(groom[2]).startsWith('groom'), true, 'the workflow reads without hornbook- (DH-1837)');
  const fold = /^<details><summary>([^<]*)<\/summary><div class="ov-reason-full">([\s\S]*)<\/div><\/details>$/.exec(groom[5]);
  assert.ok(fold, 'a long reason folds behind its first line');
  assert.ok(fold[1].startsWith('The step implement did not finish: the suite kept failing'));
  assert.ok(fold[1].length <= 260 && / (?:the|suite|kept|failing|on|a|shared|lock)…$/.test(fold[1]) && !fold[1].includes('second line'), 'the summary is one short line that ends after a whole word');
  assert.equal(fold[2], LONG, 'opening it shows the reason in full');
  assert.match(text(stopped[5]), /^The run waits for an answer: approve the new path\./, 'with no problem recorded, the pending coordinator item is the reason');
  assert.equal(text(stopped[3]), '—', 'a record with no failed step shows a dash');
  assert.equal(text(bare[5]), 'No reason was recorded.');
  assert.match(WORKFLOWS_VIEW.style, /tr\.ov-failed>td:first-child\{[^}]*var\(--trouble\)/, 'a failed row is marked in the trouble colour of the light and dark palettes');
});

// DH-1935: the reason is the cause the run recorded, not the final gate's summary: the failed step's error, the failed
// check or the outside stop. DH-2878: as one sentence, the one the run's own page opens with.
test('a failed attempt names the failed step, the failed check or the outside stop', async () => {
  const runId = (n) => `${String(n).padStart(8, '0')}-0000-4000-8000-${String(n).padStart(12, '0')}`;
  const dir = box('reasons').root;
  const run = (n, task, verdict, extra = {}) => ({ run: runId(n), task, verdict, startedAt: iso(-n * MIN - 10 * MIN), completedAt: iso(-n * MIN), at: iso(-n * MIN), ...extra });
  const REVIEW = 'review 1: changes, 1 finding(s) GATE FAILED: fast lane stopped by review, check failure or changed revision; use hb task fast-lane DH-1853 --full --as <coordinator-or-po>';
  const gone = 'worktree /tmp/wt is gone; surfaces not verified';
  writeJournal(dir, box('reasons-journal'), [
    // Copies of groom run 9ceeca8a and build run f52d10ef: cancelled, led by the final gate's summary, the step's error in nodeErrors.
    run(1, 'DH-1864', 'blocked', { workflow: 'hornbook-groom', recordExtra: { status: 'cancelled', stopped: null, failedChecks: [],
      problems: ['gate final-gate is failed', gone, 'limit outcome: the run is cancelled, not failed'],
      nodes: { 'refine-cycle-check-r3': 'completed', 'refine-cycle': 'failed', integrity: 'completed', 'final-gate': 'failed' },
      nodeErrors: { 'refine-cycle': "Bash node 'refine-cycle' failed [exit 1] running 'bash': refine-cycle reached its limit of 3 rounds without settling", 'final-gate': "Bash node 'final-gate' failed [exit 1]: no diagnostic output" } } }),
    run(2, 'DH-1853', 'blocked', { recordExtra: { status: 'cancelled', stopped: null, failedChecks: [], problems: ['gate final-gate is failed', gone],
      nodes: { 'review-r1': 'completed', 'save-review-r1': 'failed', 'review-cycle': 'failed', 'final-gate': 'failed' },
      nodeErrors: { 'save-review-r1': `Bash node 'save-review-r1' failed [exit 1]: ${REVIEW}`, 'review-cycle': "Bash node 'review-cycle' failed [exit 1]: [stderr] other text", 'final-gate': "Bash node 'final-gate' failed [exit 1]: [stderr] other text" } } }),
    run(3, 'DH-3', 'blocked', { recordExtra: { problems: ['gate verify is failed', 'checks failed'], nodes: { implement: 'completed', verify: 'failed' },
      nodeErrors: { verify: "Bash node 'verify' failed [exit 1] running 'bash': verify stopped" }, failedChecks: ['check test failed (log: test.log): failing test: x'] } }),
    run(4, 'DH-4', 'interrupted', { recordExtra: { cause: 'archon process exited', signal: 'SIGTERM' }, rowExtra: { by: 'claude:dh-coordinator' } }),
    run(5, 'DH-5', 'blocked', { recordExtra: { problems: ['gate final-gate is failed', 'worktree left'], nodes: { 'final-gate': 'failed' },
      nodeErrors: { 'final-gate': "Bash node 'final-gate' failed [exit 1] running 'bash': no diagnostic output" } } }),
  ]);
  const project = { key: 'shop', name: 'shop', ledger: 'abc', needsYou: [], done: [], dir };
  const read = async () => ({ tasks: [] });
  const body = await drawn(project, { read });
  const failed = [...body.matchAll(/<tr class="ov-failed"[^>]*>((?:<td[^>]*>[\s\S]*?<\/td>)+)<\/tr>/g)].map((m) => [...m[1].matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map((c) => c[1]));
  assert.equal(failed.length, 5);
  const [groom, build, checked, stopped, silent] = failed;
  assert.equal(text(groom[3]), 'refine-cycle', 'the Step column is unchanged');
  assert.equal(text(groom[5]), 'The step refine-cycle failed: refine-cycle reached its limit of 3 rounds without settling.', 'the failed step\'s error, without Archon\'s prefix');
  assert.equal(text(build[3]), 'save-review-r1');
  const fold = /<div class="ov-reason-full">([\s\S]*)<\/div>/.exec(build[5]);
  assert.ok(fold, 'the long review error folds');
  assert.equal(unescape(fold[1]), REVIEW, 'the failed step\'s error in full');
  assert.match(checked[5], /<summary>The check test failed; first failing test: x\.<\/summary>/, 'the failed check comes before the step error');
  assert.match(stopped[5], /<summary>The run was stopped from outside \(SIGTERM\): archon process exited\.<\/summary>/);
  assert.match(stopped[5], /stopped from outside \(SIGTERM\): archon process exited, recorded by claude:dh-coordinator/);
  assert.equal(text(silent[5]), 'The step final-gate failed: worktree left.', 'a step that left no output is no reason, so the next problem is');
});

test('a journal that lost lines or cannot be read is named above the list, so an empty list is never taken for a good day', async () => {
  const project = { key: 'shop', name: 'shop', ledger: 'abc', needsYou: [], done: [], dir: box('damaged').root }, file = statePath(project.dir, 'runs.jsonl');
  writeJournal(project.dir, box('damaged-journal'), [{ run: ID(1), task: 'DH-1', verdict: 'failed', at: iso(-MIN), recordExtra: { problems: ['checks failed'] } }]);
  assert.doesNotMatch(await drawn(project), /source-problem/);
  fs.appendFileSync(file, '{invalid}\n');
  assert.match(await drawn(project), /source-problem[\s\S]*1 unreadable journal line was skipped\.[\s\S]*<strong>Open<\/strong>/);
  fs.rmSync(file);
  fs.mkdirSync(file);
  assert.match(await drawn(project), /source-problem[\s\S]*The run journal cannot be read: /);
});

test('beside an older console nothing is called missing, and a run list that cannot be read is still named', async () => {
  const project = { key: 'shop', name: 'shop', ledger: 'abc', needsYou: [], done: [], dir: box('older').root }, ctx = { legacy: true, consoleUrl: 'http://console.test' };
  writeJournal(project.dir, box('older-journal'), []);
  assert.doesNotMatch(await drawn(project, { ctx }), /source-problem/);
  assert.match(await drawn(project, { ctx: { ...ctx, ownRuns: async () => ({ error: 'list-failure-marker' }) } }), /source-problem[\s\S]*Archon&#39;s run list is unavailable \(list-failure-marker\)/);
});
