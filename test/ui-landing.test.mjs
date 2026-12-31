// DH-2275: a landing (an hb lane) is one Landing row among the runs of hb ui's Workflows view, with a landing page of its
// own at /p/<project>/workflows/landing/<lane id>. The view's route is called in-process on a fixture project folder under
// TEST_TMP holding lane state files, a run journal, the project's settings and its activation history; Archon's run list
// is a stub, the ledger reads are a stub and the page clock is fixed. No server, network, git, task script or Archon.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { removeFolder } from './remove-folder.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { manifestPath, statePath } from '../src/names.mjs';
import { LIMITS, WORKFLOWS_VIEW } from '../src/ui-workflows.mjs';

const NOW = Date.parse('2026-12-10T12:00:00.000Z');
const ago = (hours) => new Date(NOW - hours * 3600_000).toISOString();
const sha = (c) => c.repeat(40);
const RUN = '00000001-0000-4000-8000-000000000001';
let n = 0;

// A project folder of its own: `lane` the open lane's state, `closed` closed lanes' records, `journal` run journal rows,
// `release` the project's pump.release setting and `history` its activation history.
function fixture(t, { lane = null, closed = [], journal = [], release, history } = {}) {
  const dir = path.join(TEST_TMP, `landing-${process.pid}-${++n}`);
  fs.mkdirSync(dir, { recursive: true });
  t.after(() => removeFolder(dir));
  const write = (file, value) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value)); };
  if (lane) write(statePath(dir, 'integration', 'lane', 'current.json'), lane);
  closed.forEach((l) => write(statePath(dir, 'integration', 'lane', l.id, 'lane.json'), l));
  write(statePath(dir, 'runs.jsonl'), journal.map((r) => JSON.stringify(r)).join('\n') + '\n');
  if (release !== undefined) write(manifestPath(dir), { pump: { release } });
  if (history) write(statePath(dir, 'active.json'), { release: history.at(-1)?.release ?? null, history });
  return { key: 'shop', name: 'shop', ledger: 'abc', dir };
}

const steps = () => [{ task: 'DH-1', base: sha('b'), reviewedHead: sha('c'), merge: sha('1'), how: 'merged', samePatch: true },
  { task: 'DH-2', base: sha('1'), reviewedHead: sha('d'), merge: sha('2'), how: 'merged', samePatch: false }];
// An open lane whose check runs now (its owner, this test's parent process, is alive), with one task left out.
const checking = (extra = {}) => ({
  v: 1, id: 'lane-1', integration: 'main', remote: 'origin', base: sha('b'), worktree: path.join(TEST_TMP, 'lane-worktree'), at: ago(3), pushed: null,
  steps: steps(), conflicts: [{ task: 'DH-3', files: ['a.mjs'], record: 'hand-off.md', at: ago(2) }],
  result: null, checking: { head: sha('2'), at: ago(1), pid: process.ppid, identity: null }, ...extra,
});
const closedLane = (id, outcome, hoursAgo, tasks, extra = {}) => ({
  v: 1, id, integration: 'main', remote: 'origin', base: sha('b'), worktree: '/gone', at: ago(hoursAgo + 1), pushed: outcome === 'dropped' ? null : ago(hoursAgo + 0.5),
  steps: tasks.map((task, i) => ({ task, base: sha('b'), reviewedHead: sha('c'), merge: sha(String(i + 1)), how: 'merged', samePatch: true })),
  conflicts: [], result: { head: sha(String(tasks.length)), at: ago(hoursAgo + 0.5), checks: { unit: 'npm test' }, records: [{ id: 'unit', exitCode: 0 }] },
  outcome, closed: ago(hoursAgo), ...extra,
});
const verdictRow = (task, hoursAgo) => [{ launch: `l-${RUN}`, run: RUN, workflow: 'hornbook-task', task },
  { run: RUN, workflow: 'hornbook-task', verdict: 'passed', at: ago(hoursAgo), artifacts: path.join(TEST_TMP, 'no-such-artifacts') }];

const ctx = (runs = []) => ({ now: NOW, ownRuns: async () => ({ runs }) });
const list = (project, q = '', runs = []) => WORKFLOWS_VIEW.route({ project, parts: ['p', 'shop', 'workflows'], query: new URLSearchParams(q), ctx: ctx(runs) });
const page = (project, id, read = async () => ({ history: [], findings: [] })) =>
  WORKFLOWS_VIEW.route({ project, parts: ['p', 'shop', 'workflows', 'landing', id], query: new URLSearchParams(), ctx: ctx(), read });
const text = (html) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
const count = (s, part) => s.split(part).length - 1;
const table = (body) => /<table class="runs run-list">[\s\S]*?<\/table>/.exec(body)?.[0] ?? '';
const rows = (body) => table(body).match(/<tr data-(?:run|landing)="[^"]*"[\s\S]*?<\/tr>/g) ?? [];
const landingRows = (body) => rows(body).filter((r) => r.startsWith('<tr data-landing='));

test('an open lane is one Landing row in Workflows', async (t) => {
  const project = fixture(t, { lane: checking(), journal: verdictRow('DH-9', 2).slice(0, 1) });
  const live = [{ id: RUN, status: 'running', workflow_name: 'hornbook-task', started_at: ago(0.5), current_step_name: 'implement' }];
  const body = await list(project, '', live);
  const all = rows(body);
  assert.equal(landingRows(body).length, 1, 'one Landing row');
  const row = all[0];
  assert.ok(row.startsWith('<tr data-landing="lane-1"'), 'the landing heads the active runs');
  assert.ok(all[1]?.startsWith(`<tr data-run="${RUN}"`), 'the active run follows it');
  const a = row.indexOf('href="/p/shop/task/DH-1"'), b = row.indexOf('href="/p/shop/task/DH-2"');
  assert.ok(a >= 0 && a < b, 'it names its tasks in lane order');
  assert.ok(!row.includes('task/DH-3"'), 'not the task the lane left out');
  assert.match(text(row), /landing \S Running Full check · Check phase unknown/, 'the Landing, its state and its current step');
  assert.match(row, /<a class="run-link" href="\/p\/shop\/workflows\/landing\/lane-1"[^>]*>landing<\/a>/, 'linked to its landing page');
  assert.match(row, /<a class="run-pick" href="\/p\/shop\/workflows\/landing\/lane-1"[^>]*>Inspect<\/a>/, 'Inspect opens the landing page');
  assert.ok(row.includes(`<time class="ticking" datetime="${ago(3)}">3\u00a0h 00\u00a0min</time>`), 'a clock counting from the lane\'s start');
  assert.ok(!/<tr data-landing[^>]*class="selected"/.test(body), 'the side panel never selects a landing');
  assert.match(body, /<section class="panel run-panel"[^>]*data-panel="00000001-/, 'the side panel holds the active run');
  assert.match(body, /Runs 1–2 of 2\./, 'the range line counts the landing');
  // The filters: the task filter keeps a landing grouping the task; the workflow filter offers landing.
  assert.equal(landingRows(await list(project, 'task=DH-2')).length, 1, 'DH-2 is in the landing');
  assert.equal(landingRows(await list(project, 'task=DH-3')).length, 0, 'DH-3 was left out');
  assert.match(body, /<a class="fchip" href="\/p\/shop\/workflows\?workflow=landing">landing<\/a>/, 'the workflow filter offers landing');
  const only = await list(project, 'workflow=landing', live);
  assert.deepEqual(rows(only).map((r) => r.slice(0, 26)), ['<tr data-landing="lane-1" '], 'the landing alone');
});

test('the landing page', async (t) => {
  const project = fixture(t, { lane: checking() });
  const calls = [];
  const body = await page(project, 'lane-1', async (_, args) => { calls.push(args.join(' ')); return { history: [], findings: [] }; });
  assert.match(body, /<h1>Landing<\/h1>/);
  assert.match(text(body), /Lands on main/, 'its integration branch');
  assert.equal(count(text(body), 'lane-1'), 1, 'the lane id once, in the breadcrumb');
  const stepList = /<ol class="ld-steps"[^>]*>([\s\S]*?)<\/ol>/.exec(body)?.[1] ?? assert.fail('the steps');
  const items = stepList.match(/<li[\s\S]*?<\/li>/g);
  assert.deepEqual(items.map((li) => /<span class="ld-name">([^<]+)<\/span>/.exec(li)[1]), ['Merge', 'Full check', 'Land'], 'the steps in order, no Release here');
  assert.deepEqual(items.map((li) => li.includes('aria-current="step"')), [false, true, false], 'Full check is the current step');
  assert.match(text(items[0]), /Merge done/);
  assert.match(text(items[1]), /Full check Check phase unknown/);
  assert.match(text(items[2]), /Land not yet/);
  assert.match(text(body), /Attempt age 1 h 00 min What to do Nothing to do\./, 'the clock and its What to do line');
  assert.equal(count(text(body), 'Check phase unknown'), 1, 'the state once, on its step');
  const task = (id) => text(body.match(/<li class="ld-task[^"]*">[\s\S]*?<\/li>/g).find((li) => li.includes(`/p/shop/task/${id}"`)) ?? '');
  assert.match(task('DH-1'), /DH-1 merged cleanly/);
  assert.match(task('DH-2'), /DH-2 patch differs, land needs its recheck/);
  assert.match(task('DH-3'), /DH-3 left out, conflict on a\.mjs/);
  assert.deepEqual(calls, ['history DH-2 --ref abc --no-fetch', 'findings DH-2 --subject code --ref abc --no-fetch'], 'the differing patch alone is read, warmed');
  await assert.rejects(page(project, 'lane-404'), /^Error: No such landing\.$/, 'an unknown lane id is not found');
  await assert.rejects(page(project, '..'), /^Error: No such landing\.$/);
});

test('a landing without a task offers to add one only where another task may join', async (t) => {
  const said = async (extra) => text(await page(fixture(t, { lane: checking({ steps: [], conflicts: [], checking: null, ...extra }) }), 'lane-1'));
  assert.match(await said({}), /The coordinator adds tasks to the lane\. hb lane prep &lt;task&gt;\.\.\. /);
  const alone = await said({ mergeSuffix: { value: '[skip ci]', source: 'bootstrap' } });
  assert.match(alone, /What to do The coordinator drops the lane\. hb lane drop /);
  assert.doesNotMatch(alone, /hb lane prep/);
});

test('closed lanes are recorded Landings', async (t) => {
  const project = fixture(t, {
    closed: [closedLane('lane-a', 'landed', 1, ['DH-11', 'DH-12']), closedLane('lane-b', 'landed in part', 3, ['DH-13']), closedLane('lane-c', 'dropped', 5, ['DH-14'])],
    journal: verdictRow('DH-9', 2),
  });
  const body = await list(project);
  assert.deepEqual(rows(body).map((r) => /^<tr data-(?:run|landing)="([^"]+)"/.exec(r)[1]), ['lane-a', RUN, 'lane-b', 'lane-c'], 'among the recorded runs, by their closing time');
  const [landed, part, dropped] = landingRows(body).map(text);
  assert.match(landed, /^DH-11 DH-12 landing \S Passed Landed /);
  assert.match(part, /^DH-13 landing \S Blocked Landed in part/);
  assert.match(dropped, /^DH-14 landing \S Failed Dropped/);
  assert.match(landingRows(body)[0], /1\u00a0h 00\u00a0min/, 'its time from start to close');
  const shown = async (q) => landingRows(await list(project, q)).map((r) => /data-landing="([^"]+)"/.exec(r)[1]);
  assert.deepEqual(await shown('verdict=passed'), ['lane-a']);
  assert.deepEqual(await shown('verdict=blocked'), ['lane-b']);
  assert.deepEqual(await shown('verdict=failed'), ['lane-c']);
  assert.deepEqual(await shown('task=DH-12'), ['lane-a']);
  assert.match(body, /<li><b>1<\/b> delivery run today UTC<\/li>/, 'the today strip counts the journal only');
  // Paging counts the landings: a page of 2 holds the newest landing and the run.
  const paged = await WORKFLOWS_VIEW.route({ project, parts: ['p', 'shop', 'workflows'], query: new URLSearchParams('page=2'), ctx: { ...ctx(), limits: { ...LIMITS, recent: 2 } } });
  assert.deepEqual(rows(paged).map((r) => /data-(?:run|landing)="([^"]+)"/.exec(r)[1]), ['lane-b', 'lane-c']);
  assert.match(paged, /Runs 3–4 of 4\./);
  // Each closed landing has its page with its tasks and outcome.
  const closedPage = text(await page(project, 'lane-b'));
  assert.equal(count(closedPage, 'Landed in part'), 1, 'the outcome once, on its step');
  assert.match(closedPage, /Closed /);
  assert.ok(!closedPage.includes('Outcome'), 'no repeated outcome in the facts');
  assert.match(closedPage, /DH-13 merged cleanly/);
  assert.match(text(await page(project, 'lane-c')), /Merge done \S Full check Dropped/);
});

test("the release step follows the pump's release rule", async (t) => {
  const history = [{ release: 'hornbook-0.1.1', action: 'activate', at: ago(4) }, { release: 'hornbook-0.1.2', action: 'rollback', at: ago(0.9) },
    { release: 'hornbook-0.1.3', action: 'activate', at: ago(0.8) }, { release: 'hornbook-0.1.4', action: 'activate', at: ago(0.2) }];
  const closed = [closedLane('lane-a', 'landed', 1, ['DH-11']), closedLane('lane-z', 'landed', 0.1, ['DH-15'])];
  const releasing = fixture(t, { closed, release: true, history });
  const body = await list(releasing);
  const [newest, older] = landingRows(body).map(text);
  assert.match(older, /Landed · release hornbook-0\.1\.3/, 'the first release activated after the landing');
  assert.match(newest, /Landed · release pending/, 'no release activated after it yet');
  const stepNames = (html) => [...html.matchAll(/<span class="ld-name">([^<]+)<\/span>/g)].map((m) => m[1]);
  const landed = await page(releasing, 'lane-a');
  assert.deepEqual(stepNames(landed), ['Merge', 'Full check', 'Land', 'Release']);
  assert.match(text(landed), /Release hornbook-0\.1\.3/);
  assert.equal(count(text(landed), 'hornbook-0.1.3'), 1, 'the release once, on its step');
  assert.match(text(await page(releasing, 'lane-z')), /Release not yet/);
  for (const release of [undefined, false]) {
    const plain = fixture(t, { closed, release, history });
    assert.deepEqual(stepNames(await page(plain, 'lane-a')), ['Merge', 'Full check', 'Land'], `no Release step with pump.release ${release}`);
    assert.ok(!landingRows(await list(plain)).map(text).join(' ').includes('release'), 'and no release in its rows');
  }
});

test('a dropped landing that no task joined is left out of the list', async (t) => {
  const project = fixture(t, { closed: [closedLane('lane-a', 'landed', 1, ['DH-11']), closedLane('lane-e', 'dropped', 0.5, [])] });
  for (const q of ['', 'workflow=landing']) {
    const shown = landingRows(await list(project, q));
    assert.deepEqual(shown.map((r) => /data-landing="([^"]+)"/.exec(r)[1]), ['lane-a'], `only the landed lane with ${q || 'no filter'}`);
    assert.match(text(shown[0]), /^DH-11 landing \S Passed Landed /);
  }
  await assert.rejects(page(project, 'lane-e'), /^Error: No such landing\.$/, 'and its page is not found');
});

test('a landing whose checks failed names the test and the task it points to', async (t) => {
  const failed = (failedTest, broken) => ({ head: sha('2'), at: ago(1), checks: { unit: 'npm test' }, records: [{ id: 'unit', exitCode: 1 }], ...(failedTest && { failedTest }), ...(broken && { broken }) });
  const open = (failedTest, broken) => checking({ checking: undefined, result: failed(failedTest, broken) });
  const steps = async (lane, closed = []) => /<h2>Steps<\/h2>[\s\S]*?<\/section>/.exec(await page(fixture(t, { lane, closed }), 'lane-1'))[0];
  const file = 'test/ui-inspect.test.mjs';
  const named = await steps(open({ file, task: 'DH-2', uncertain: false }));
  assert.ok(named.includes(`<code>${file}</code>`), named);
  assert.ok(named.includes('href="/p/shop/task/DH-2"'), 'the task is a link');
  assert.match(text(named), /Failed test test\/ui-inspect\.test\.mjs Points to DH-2/);
  assert.doesNotMatch(text(named), /uncertain|no single change/i);
  assert.match(text(await steps(open({ file, task: 'DH-2', uncertain: true }))), /test\/ui-inspect\.test\.mjs May point to DH-2 , but the link is uncertain/);
  assert.match(text(await steps(open({ file, task: null, uncertain: false }))), /test\/ui-inspect\.test\.mjs No single change can be named/);
  assert.match(text(await steps(open({ file: null, task: null, uncertain: false }))), /Failed test Not named by the checks No single change can be named/);
  // DH-3142: one file reads the same with the list of broken files; with several each is named, the task beside the first,
  // and a check that hb ended early says what it left out.
  const point = { file, task: 'DH-2', uncertain: false }, other = 'test/<other>.test.mjs';
  assert.equal(await steps(open(point, { files: [{ file, output: 'a.log' }], searched: file })), named);
  const two = { files: [{ file, output: 'a.log' }, { file: other, output: 'b.log' }], searched: file, limit: { finished: 40, left: 3 } };
  const both = await steps(open(point, two));
  assert.match(text(both), /Failed tests test\/ui-inspect\.test\.mjs Points to DH-2 test\/&lt;other&gt;\.test\.mjs The guilty task was searched for the first file only\. The check ended early: 40 test files had finished, 3 failed ones did not run again alone\./);
  assert.match(text(await steps(null, [closedLane('lane-1', 'dropped', 1, ['DH-1', 'DH-2'], { result: failed(point, two) })])), /Failed tests .*&lt;other&gt;/);
  // It stays on the page of a lane closed that way.
  const dropped = closedLane('lane-1', 'dropped', 1, ['DH-1', 'DH-2'], { result: failed({ file, task: 'DH-2', uncertain: false }) });
  assert.match(text(await steps(null, [dropped])), /Failed test test\/ui-inspect\.test\.mjs Points to DH-2 .*Closed/);
  // A landing that passed, one that checks again, one closed while it did and one from before keep their page.
  const live = checking().checking;
  for (const [lane, closed] of [[null, [closedLane('lane-1', 'landed', 1, ['DH-1'])]], [open(null)],
    [checking({ result: failed({ file, task: 'DH-2', uncertain: false }), checking: { ...live, at: ago(0.5) } })],
    [null, [{ ...dropped, checking: { ...live, at: ago(0.5) } }]]]) {
    assert.doesNotMatch(text(await steps(lane, closed)), /Failed test|no single change|points? to/i);
  }
});

// DH-2880: a closed landing keeps its times, and a dropped one says where each of its tasks went.
const at = (hours, seconds = 0) => new Date(NOW - hours * 3600_000 + seconds * 1000).toISOString();
const facts = (body) => /<dl class="ld-facts">([\s\S]*?)<\/dl>/.exec(body)?.[1] ?? '';

test('a closed landing says how long it took and keeps the times of the parts of its check', async (t) => {
  const timing = { setupAt: at(2), queuedAt: at(2, 10), runningAt: at(2, 40), finishedAt: at(2, 1000) };
  const timed = closedLane('lane-a', 'landed', 1, ['DH-11'], { at: at(2.5), result: { head: sha('1'), at: at(2, 1001), records: [{ exitCode: 0 }], timing } });
  const body = facts(await page(fixture(t, { closed: [timed] }), 'lane-a'));
  assert.match(text(body), /Took 1 h 30 min/);
  assert.match(text(body), /Setup 10 s Queue 30 s Execution 16 min 00 s/);
  assert.match(text(body), /Closed 2026-12-10 11:00 UTC/);
  assert.doesNotMatch(text(body), /later/i, 'a landing that landed names no later one');
});

test('a closed landing whose record holds no times leaves those lines out', async (t) => {
  for (const extra of [{ at: undefined }, { at: 'bad', result: { timing: { setupAt: 'bad' } } }, { at: null, result: null, steps: undefined, contained: [{ task: 'DH-11' }] }]) {
    const body = text(facts(await page(fixture(t, { closed: [closedLane('lane-a', 'landed', 1, ['DH-11'], extra)] }), 'lane-a')));
    assert.equal(body, 'Closed 2026-12-10 11:00 UTC');
  }
});

test('a dropped landing says per task which later landing brought it in, or that this computer records none', async (t) => {
  const closed = [
    closedLane('lane-early', 'landed', 8, ['DH-21', 'DH-22']),
    closedLane('lane-x', 'dropped', 5, ['DH-21', 'DH-22', 'DH-23', 'DH-24']),
    closedLane('lane-next', 'landed', 4, ['DH-21']),
    // It carried DH-22 beyond what it landed, gave DH-24 up and found DH-23 already on the branch.
    closedLane('lane-part', 'landed', 3, ['DH-30', 'DH-24', 'DH-22'], { landedSteps: 2, givenUp: [{ task: 'DH-24' }], contained: [{ task: 'DH-23' }] }),
    closedLane('lane-again', 'landed', 2, ['DH-21']),
  ];
  const body = facts(await page(fixture(t, { closed }), 'lane-x'));
  const lines = [...body.matchAll(/<li>([\s\S]*?)<\/li>/g)].map((m) => m[1]);
  assert.deepEqual(lines.map(text), ['DH-21 landing lane-next', 'DH-22 no later landing on this computer', 'DH-23 landing lane-part', 'DH-24 no later landing on this computer']);
  assert.ok(lines[0].includes('href="/p/shop/workflows/landing/lane-next"') && lines[2].includes('href="/p/shop/workflows/landing/lane-part"'), 'each later landing is a link');
});
