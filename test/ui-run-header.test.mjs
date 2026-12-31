// DH-1838: a run's page opens with one header card, each fact shows once and the step graph follows it; a run whose steps
// have all ended but whose verdict is not recorded reads Finishing. Synthetic runs of the detail fixture
// (test/ui-run-detail-helpers.mjs) and Archon run list and run state stand-ins; no model call, no real Archon.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { statePath } from '../src/names.mjs';
import { renderTimeBlock } from '../src/ui-flow.mjs';
import { runReason } from '../src/ui-run-reason.mjs';
import { ID, detailFixture } from './ui-run-detail-helpers.mjs';
import { MIN, iso, page, runObject } from './ui-workflow-helpers.mjs';

const ROUNDS = ['prepare', 'review-r1', 'fix-r1', 'review-r2'];
const FLOW = ['prepare', 'implement', 'checks', 'review', 'finish'];
const writeJson = (file, v) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(v)); };

// DH-2878: builds that stopped: at a review, at a failed check, at a limit, and at a step whose recorded error hb cut to 300
// characters, so it starts and ends inside a word.
const cutError = `Bash node 'implement' failed [exit 1] running 'bash': [stderr] ckages could not be built because the lock file names ${'a dependency nobody installed and '.repeat(9)}`.slice(0, 300);
// The words hb records for a failed check whose output it could not read, and the output that still names the failing test.
const unread = (name) => `check ${name} failed (log: /tmp/check-${name}.log): exit code 1; output unavailable`;
const checkOutput = 'run: checks failed: checks key 66eb\ncheck limit 9000 s\nFAIL test (npm test)\n✔ a passing test (2.1ms)\n✖ failing tests:\n\ntest at test/cart.test.mjs:31:3\n✖ counts each item; the total follows (1335.76ms)\n  Error: 1 !== 2';
const STOPS = [
  { n: 22, record: { nodes: { prepare: 'completed', 'review-r1': 'completed', 'fix-r1': 'completed', 'review-r2': 'completed', 'review-cycle': 'failed' },
    nodeErrors: { 'review-cycle': "Bash node 'review-cycle' failed [exit 1] running 'bash': review-cycle reached its limit of 2 rounds without settling" } },
  files: { 'reviews/01.json': { n: 1, verdict: 'changes', findings: [{ id: 'F1', severity: 'blocker', text: 'An older finding.' }] },
    'reviews/02.json': { n: 2, verdict: 'changes', findings: [{ id: 'F2', severity: 'advice', text: 'A small thing.' }, { id: 'F3', severity: 'blocker', text: 'src/cart.mjs drops the last item of an order. It happens with two items.\n\nSeen in a run.' }] } } },
  { n: 23, record: { nodes: { prepare: 'completed', implement: 'completed', checks: 'failed' }, failedChecks: ['check test failed (log: /tmp/check-test.log): failing test: keeps the last item of an order'], nodeErrors: { checks: "Bash node 'checks' failed [exit 1]: 1 check failed" } } },
  { n: 24, record: { status: 'cancelled', stopped: 'token limit reached: 5000000 of 4000000 tokens; step review is not allowed to start while over the limit', nodes: { prepare: 'completed', implement: 'completed', review: 'running' } } },
  { n: 25, record: { nodes: { prepare: 'completed', implement: 'failed' }, nodeErrors: { implement: cutError } } },
  { n: 26, record: { nodes: { prepare: 'completed', implement: 'completed', checks: 'failed' }, failedChecks: [unread('test')], nodeErrors: { checks: "Bash node 'checks' failed [exit 1]: 1 check failed" } },
    files: { 'implement-diagnostic.json': { ok: false, message: checkOutput } } },
];
// DH-2897: stopped builds whose step names the command to run next, in the older run records cut inside a word; `at` keeps
// them older than the ones above. Run 28 is the newer build of run 27's task and names no command.
const ADVICE = 'use hb task fast-lane DH-1 --full --as <coordinator-or-po>, then hb deliver DH-1 for full route repair';
const advised = (error) => ({ nodes: { prepare: 'completed', implement: 'failed' }, nodeErrors: { implement: error } });
const cutInside = (length) => `${'the checks of the last try are red '.repeat(40).slice(0, length - ADVICE.length + 6)}; ${ADVICE}`.slice(0, length);
STOPS.push({ n: 27, task: 'DH-27', at: 300000, record: advised(`the fast lane check failed; ${ADVICE}`) },
  { n: 28, task: 'DH-27', at: 300000, record: advised('the lock file is out of date') },
  { n: 29, task: 'DH-29', at: 300000, record: advised(`the fast lane check failed; ${ADVICE}`) },
  { n: 30, task: 'DH-30', at: 300000, record: advised(cutInside(300)) },
  { n: 31, task: 'DH-31', at: 300000, record: advised(cutInside(1000)) },
  { n: 32, task: 'DH-32', at: 300000, record: null });
function stoppedRun({ n, record, files = {}, task = 'DH-1', at = 400000 }) {
  const art = path.join(f.ws, 'artifacts', 'runs', ID(n));
  const workflow = files['reviews/02.json'] ? 'round-build' : 'fixture-build';
  if (record) writeJson(path.join(art, 'run-record.json'), { run: ID(n), workflow, status: 'failed', verdict: 'blocked', startedAt: iso(0), completedAt: iso(at), ...record });
  for (const [rel, v] of Object.entries(files)) writeJson(path.join(art, rel), v);
  return [{ launch: `l${n}`, run: ID(n), workflow, task }, { run: ID(n), workflow, verdict: 'blocked', artifacts: art, at: iso(at), ...(record?.stopped ? { stopped: record.stopped } : {}) }];
}

let f;
test.before(async () => {
  // A finishing run (21): Archon lists it as running, its every step has completed, and no verdict is recorded.
  const finishing = (dir) => runObject({ id: ID(21), workflow: 'fixture-build', status: 'running', origin: fs.realpathSync(dir), codebase: { id: 'cb1' }, startedAt: 0 });
  const steps = FLOW.map((nodeId, i) => ({ nodeId, state: 'completed', startedAt: iso(i * MIN), durationMs: MIN }));
  f = await detailFixture({ runList: async (dir) => ({ runs: [finishing(dir)] }), runRead: async (dir) => ({ ...finishing(dir), nodes: steps }) });
  // A passed run (20) with a task, two rounds and a cost: it took 6 min 40 s, its steps ran 100 s and it cost $1.25.
  const file = path.join(f.dir, '.archon', 'workflows', 'hornbook', 'round-build', 'round-build.yaml');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `name: round-build\nnodes:\n${ROUNDS.map((id, i) => `  - id: ${id}\n${i ? `    depends_on: [${ROUNDS[i - 1]}]\n` : ''}    bash: |\n      true\n`).join('')}`);
  const art = path.join(f.ws, 'artifacts', 'runs', ID(20));
  writeJson(path.join(art, 'run-record.json'), { run: ID(20), workflow: 'round-build', status: 'completed', verdict: 'passed', startedAt: iso(0), completedAt: iso(400000), costUsd: 1.25,
    nodes: Object.fromEntries(ROUNDS.map((s) => [s, 'completed'])), stepUsage: Object.fromEntries(ROUNDS.map((s, i) => [s, { durationMs: (i + 1) * 10000 }])) });
  const rows = [{ launch: 'l20', run: ID(20), workflow: 'round-build', task: 'DH-1' },
    { run: ID(20), workflow: 'round-build', task: 'DH-1', verdict: 'passed', artifacts: art, at: iso(400000), usd: 1.25 },
    { launch: 'l21', run: ID(21), workflow: 'fixture-build', task: 'DH-1' }, ...STOPS.flatMap(stoppedRun)];
  fs.appendFileSync(statePath(f.dir, 'runs.jsonl'), `${rows.map((r) => JSON.stringify(r)).join('\n')}\n`);
});
test.after(() => f?.close());

const runPage = (n) => page(f.url, `/p/shop/workflows/run/${ID(n)}`);
const visible = (html) => html.replace(/<(style|script)\b[\s\S]*?<\/\1>/g, '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ');
const title = (body) => body.slice(body.indexOf('<h1>'), body.indexOf('</h1>') + 5);
// The header card: from its opening tag to the first fold after it.
const card = (body) => body.slice(body.lastIndexOf('<section', body.indexOf('id="outcome"')), body.indexOf('<details class="wf-fold">'));
const count = (text, re) => (text.match(re) ?? []).length;

test('one header card', async () => {
  const body = await runPage(9);
  assert.equal(count(body, /id="outcome"/g), 1, 'one header card');
  for (const gone of ['<section class="panel run-panel"', '<div class="run-top">', '<div class="run-header">']) assert.ok(!body.includes(gone), `no ${gone}`);
  const graph = body.indexOf('<section class="panel graph-section">');
  assert.ok(graph > body.indexOf('id="outcome"'), 'the step graph follows the card');
  const between = body.slice(body.indexOf('<details class="wf-fold">'), graph);
  assert.equal(between.replace(/<details class="(?:wf-fold|run-id)">[\s\S]*?<\/details>/g, '').trim(), '', `only the two folds stand between the card and the step graph: ${between}`);
  assert.equal(count(between, /<details /g), 2);
});

test('each fact once', async () => {
  const body = await runPage(20);
  const text = visible(title(body) + card(body));
  assert.equal(count(text, /passed/gi), 1, `the word passed once: ${text}`);
  assert.equal(count(text, /\bDH-1\b/g), 1, `the task once: ${text}`);
  assert.equal(count(text, /6 min 40 s/g), 1, `the time taken once: ${text}`);
  assert.equal(count(text, /\$1\.25/g), 1, `the cost once: ${text}`);
  assert.ok(!text.includes('steps done'), `no steps done on a settled run: ${text}`);
  assert.match(text, /round-build of DH-1 Task 1 · round 2/, 'the summary names the run, its task and its round');
});

test('no empty lanes', () => {
  const step = (id, lane, durationMs) => ({ id, deps: [], kind: 'exec', state: 'completed', round: null, bookkeeping: false, lane, durationMs });
  const html = renderTimeBlock({ nodes: [step('a', 'Prepare', 0), step('b', 'Prepare', 0), step('c', 'Build', 3 * MIN), step('d', 'Check', MIN)] });
  assert.ok(!html.includes('data-lane="Prepare"'), `no row for a lane that took no time: ${html}`);
  const shares = [...html.matchAll(/<span class="lt-share">(\d+)%<\/span>/g)].map((m) => Number(m[1]));
  assert.deepEqual(shares, [75, 25], 'the shares of the lanes that took time');
  assert.ok(Math.abs(shares.reduce((a, b) => a + b, 0) - 100) <= 1, 'the shares add up to 100%');
});

test('finishing', async () => {
  const body = await runPage(21);
  assert.ok(title(body).includes('Finishing</span></h1>'), `the title badge reads Finishing: ${title(body)}`);
  assert.ok(!title(body).includes('Running'), 'not Running');
  const now = body.slice(body.indexOf('<section class="run-now"')).split('</section>')[0];
  assert.match(now, /<dt>Step<\/dt><dd>every step has run<\/dd>/, "Now and next's Step");
  const above = visible(body.slice(0, body.indexOf('<div class="graph-body">')));
  for (const s of ['none running', 'settled', 'no step has started yet']) assert.ok(!above.includes(s), `no "${s}" above the step graph`);
});

// The one sentence outside the fold.
const sentence = (html) => visible(html.replace(/<details\b[\s\S]*?<\/details>/g, '')).trim();
const next = (body) => (body.match(/<dt>What next<\/dt><dd>([\s\S]*?)<\/dd>/)?.[1] ?? '').replace(/<[^>]*>/g, '');
const why = (body) => body.match(/<dt>Why it stopped<\/dt><dd>([\s\S]*?)<\/dd>/)?.[1] ?? '';

test('a stopped run says in one sentence why it stopped, and the list of failed attempts says the same', async () => {
  const failed = await page(f.url, '/p/shop/workflows?ended=failed');
  const reason = (n) => {
    const row = failed.slice(failed.lastIndexOf('<tr', failed.indexOf(`/workflows/run/${ID(n)}"`))).split('</tr>')[0];
    const cell = row.slice(row.indexOf('<td class="ov-reason">'));
    return visible(cell.match(/<summary>([\s\S]*?)<\/summary>/)?.[1] ?? cell).trim();
  };
  const said = {
    22: 'The review of round 2 found a blocker, F3: src/cart.mjs drops the last item of an order.',
    23: 'The check test failed; first failing test: keeps the last item of an order.',
    26: 'The check test failed; first failing test: counts each item; the total follows (test/cart.test.mjs): Error: 1 !== 2.',
    24: 'hb stopped the run at a limit: token limit reached: 5000000 of 4000000 tokens.',
  };
  for (const [n, want] of Object.entries(said)) {
    const html = why(await runPage(n));
    assert.equal(sentence(html), want, `the page of run ${n}`);
    assert.equal(reason(n), want, `the list on run ${n}`);
  }
  const folded = why(await runPage(22));
  assert.ok(folded.indexOf('<details') > folded.indexOf('last item of an order.'), 'the whole message is folded below the sentence');
});

test('a listed check that names no test takes the first failing test from the other messages of the run', () => {
  const said = (record) => runReason({ row: { verdict: 'blocked' }, record: { status: 'failed', verdict: 'blocked', nodes: { checks: 'failed' }, failedChecks: [unread('test')], ...record } }).sentence;
  const named = 'The check test failed; first failing test: counts each item; the total follows (test/cart.test.mjs): Error: 1 !== 2.';
  const bare = 'The check test failed; first failing test: counts each item; the total follows.';
  const cut = `Bash node 'checks' failed [exit 1] running 'bash': est at test/cart.test.mjs:31:3 ✖ counts each item; the total follows (1335.76ms) Error: ${'1 is not 2 '.repeat(30)}`.slice(0, 300);
  const long = said({ nodeErrors: { checks: cut } });
  assert.ok(long.startsWith('The check test failed; first failing test: counts each item; the total follows (test/cart.test.mjs): Error: 1 is not 2 1 is'), `the step error, cut inside a word: ${long}`);
  assert.match(long, / (?:1|is|not|2)…$/, 'the long error ends after a whole word');
  assert.equal(said({ problems: ['gate checks is failed', `review not started: fast lane check failed; use the full route; ${checkOutput}`] }), named, 'a problem');
  assert.equal(said({ failedChecks: [unread('lint'), 'check test failed (log: /tmp/t.log): failing test: counts each item; the total follows'] }), bare, 'a later listed check');
  assert.equal(said({ failedChecks: [unread('lint'), unread('test')], problems: [checkOutput.replace('FAIL test', 'FAIL lint (npm run lint)\nFAIL test')] }), named, 'the test goes with its own check');
  assert.equal(said({ problems: ['FAIL test (npm test)\nno test is named here'] }), 'The check test failed: exit code 1.', 'the exit code when nothing names a test');
});

// DH-2897: hb keeps the end of a check's output, which can begin after the line that names the test.
test('a failed check names its test file and the first line of the error where the kept output holds them', (t) => {
  const said = (output) => runReason({ row: { verdict: 'blocked' }, record: { status: 'failed', verdict: 'blocked', nodes: { checks: 'failed' }, failedChecks: [unread('test')], problems: [output] } }).sentence;
  const error = 'AssertionError [ERR_ASSERTION]: the total is 3, not 4';
  const stack = (file) => `\n      at TestContext.<anonymous> (${file}:33:10)\n      at Test.runInAsyncScope (node:async_hooks:214:14)`;
  assert.equal(said(`FAIL test (npm test)\n the total follows (1335.76ms)\n  ${error}${stack('file:///work/shop/test/cart.test.mjs')}`),
    `The check test failed in test/cart.test.mjs: ${error}.`, 'the file from the stack, without the folders above the project');
  assert.equal(said(`FAIL test (npm test) the total follows (1335.76ms) ${error}${stack('C:\\work\\shop\\test\\cart.test.mjs').replace(/\s+/g, ' ')}`),
    `The check test failed in test/cart.test.mjs: ${error}.`, 'the same on one line, from Windows');
  assert.equal(said(`FAIL test (npm test)\n  ${error}`), `The check test failed: ${error}.`, 'the error alone');
  // DH-3141: a folder or a file with a space in its name is read whole, and a file in a folder hb knows goes by its name.
  for (const [file, shown] of [['/work/shop/test/my cart/cart.test.mjs', 'test/my cart/cart.test.mjs'], ['/work/shop/test/my cart.test.mjs', 'test/my cart.test.mjs']]) {
    for (const flat of [(s) => s, (s) => s.replace(/\s+/g, ' ')]) {
      assert.equal(said(flat(`FAIL test (npm test)\n the total follows (1335.76ms)\n  ${error}\n      at check (/work/shop/src/total.mjs:3:1)${stack(file)}`)), `The check test failed in ${shown}: ${error}.`, 'from a stack line');
      assert.equal(said(flat(`FAIL test (npm test)\n✔ looks at night (2ms)\n\ntest at ${file}:31:3\n✖ counts each item (2ms)\n  ${error}`)),
        `The check test failed; first failing test: counts each item (${shown}): ${error}.`, 'from the line of the failing test');
    }
    for (const frame of [`\n    at ${file}:33:10`, `\n    at async ${file}:33:10`, ` at check (/work/shop/src/total.mjs:3:1) at ${file}:33:10`])
      assert.equal(said(`FAIL test (npm test)\n  ${error}${frame}`), `The check test failed in ${shown}: ${error}.`, 'from a stack line without a function');
  }
  // Node names the file of a failing test from the project's folder, so its first folder or the file itself can hold the space.
  for (const [file, shown] of [['my cart.test.mjs', 'my cart.test.mjs'], ['My App/test/cart.test.mjs', 'test/cart.test.mjs'], ['My App\\test\\cart.test.mjs', 'test/cart.test.mjs'],
    ['look at me/cart.test.mjs', 'cart.test.mjs'], ['app/node.js tests/cart.test.mjs', 'cart.test.mjs']]) {
    const output = `FAIL test (npm test)\n✖ counts each item (2ms)\n✖ failing tests:\n\ntest at ${file}:31:3\n✖ counts each item (2ms)\n  ${error}`;
    for (const text of [output, output.replace(/\s+/g, ' '), output.replace('✖ failing tests:\n\n', '').replace(/\s+/g, ' ')])
      assert.equal(said(text), `The check test failed; first failing test: counts each item (${shown}): ${error}.`, text);
  }
  // A name with a space never runs on over the end of one file into the next.
  for (const between of ['.json ❯', ' ❯', '.json, see', '.json in']) {
    for (const lead of ['no price table at ', '\n    at ', '(']) assert.match(said(`FAIL test/cart.test.ts > cart > opens Error: no total ${lead}/srv/shop/src/prices${between} test/cart.test.ts:12:3`),
      /^The check test failed in test\/cart\.test\.ts: /, `${lead}${between}`);
    assert.doesNotMatch(said(`FAIL test (npm test)\n  Error: no test at /srv/shop/src/prices${between} test/cart.test.ts:12:3\n✖ counts each item (2ms)`), /src\/prices/, between);
  }
  for (const words of ['(see the file test/cart.test.ts:12:3)', `${'x'.repeat(2000)}/test/cart.test.ts:12:3`, 'no test at all in test/cart.test.ts:12:3\n✖ counts each item (2ms)'])
    assert.match(said(`FAIL test (npm test)\n  Error: ${words}`), /^The check test failed in test\/cart\.test\.ts: /, words);
  const saved = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE };
  t.after(() => { for (const [key, value] of Object.entries(saved)) if (value === undefined) delete process.env[key]; else process.env[key] = value; });
  process.env.HOME = process.env.USERPROFILE = ['', 'home', 'J. Zoe Quill'].join('/');
  for (const folder of [process.env.HOME, '/srv/my shop']) {
    const reason = runReason({ row: { verdict: 'blocked' }, record: { status: 'failed', nodes: { implement: 'failed' },
      nodeErrors: { implement: `Bash node 'implement' failed [exit 1]: ENOENT: no such file or directory, open '${folder}/shop/data/list.json'` } }, project: '/srv/my shop' });
    assert.equal(reason.sentence, "The step implement failed: ENOENT: no such file or directory, open 'list.json'.");
    assert.ok(reason.full.includes(`${folder}/shop/data/list.json`), 'the whole message keeps the path');
  }
  // Text joined to such a path stays, as it does in a folder without a space.
  const told = (message) => runReason({ row: { verdict: 'blocked' }, record: { status: 'failed', nodes: { implement: 'failed' }, nodeErrors: { implement: message } }, project: '/srv/my shop' }).sentence;
  for (const [message, shown] of [
    ['both changed @/a.json,@/lib/b.json', 'both changed a.json,@/lib/b.json'], ['bad @/a.json:3:1:bad/value in the list', 'bad a.json:3:1:bad/value in the list'],
    ['moved @/a.json->@/lib/b.json', 'moved a.json->@/lib/b.json'], ['see (@/lib/b.json) and "@/a.json"', 'see (b.json) and "a.json"'],
  ]) for (const folder of ['/srv/shop', '/srv/my shop']) assert.equal(told(message.replaceAll('@', folder)), `The step implement failed: ${shown.replaceAll('@', folder)}.`, folder);
  // DH-3155: the words between two paths stay, and a path with a space still goes by its file name.
  for (const [message, shown] of [
    ['output /srv/a/one.txt differs from /srv/b/two.log', 'output one.txt differs from two.log'], ['output /srv/a/one.txt differs from b/two.log', 'output one.txt differs from b/two.log'],
    ['output /srv/a/run differs from "/srv/b/two.log"', 'output run differs from "two.log"'], ['output /srv/a/one.txt, b/two.log differ', 'output one.txt, b/two.log differ'],
    ['output /srv/our old shop/one.log differs from /srv/b/two.log', 'output one.log differs from two.log'],
    ['log: /srv/acme.com shop/logs (old)/unit one.log ended', 'log: unit one.log ended'],
  ]) assert.equal(told(message), `The step implement failed: ${shown}.`, message);
  const silent = 'C:\\work\\my shop\\logs\\unit.log';
  assert.equal(runReason({ row: { verdict: 'blocked' }, record: { status: 'failed', nodes: { checks: 'failed' }, failedChecks: [`check unit failed (log: ${silent}): stood still for 900 s; picture ${silent}.quiet.txt; output ${silent}`] } }).sentence,
    'The check unit failed: stood still for 900 s; picture unit.log.quiet.txt; output unit.log.', 'a log and its picture by their names, also from folders with a space');
  const long = said(`FAIL test (npm test)\n\ntest at test/cart.test.mjs:31:3\n✖ ${'a very long name of a test '.repeat(12).trim()} (2ms)\n  ${error}`);
  assert.ok(long.length <= 205 && long.includes('(test/cart.test.mjs): AssertionError'), `a long name leaves room for the file and the error: ${long}`);
});

test('a stopped run leads to the newer run of its task, else to the advice its record holds, else to nothing', async () => {
  const [passedOn, newest, advice] = [await runPage(27), await runPage(28), await runPage(29)];
  assert.match(passedOn, new RegExp(`<dt>Newer run</dt><dd><a href="/p/shop/workflows/run/${ID(28)}">`));
  assert.ok(!passedOn.includes('<dt>What next</dt>'), 'the newer run takes the place of the advice');
  for (const row of ['Newer run', 'What next']) assert.ok(!newest.includes(`<dt>${row}</dt>`), `no ${row} without a newer run and without advice`);
  assert.ok(!advice.includes('<dt>Newer run</dt>'));
  assert.equal(next(advice), 'Use hb task fast-lane DH-1 --full --as &lt;coordinator-or-po&gt;, then hb deliver DH-1 for full route repair');
});

test('advice that was cut ends after its last whole part', async () => {
  for (const [n, length] of [[30, 300], [31, 1000]]) assert.equal(next(await runPage(n)), 'Use hb task fast-lane DH-1 --full --as &lt;coordinator-or-po&gt;', `an error cut at ${length} characters`);
});

test('the page of an ended run whose record is not here says so once and claims nothing else', async () => {
  const body = await runPage(32);
  assert.match(body, /<\/h1><a class="how-link"[^>]*>\?<\/a>\n<p class="run-elsewhere">The details of this run are not on this computer\.<\/p>/, 'below the heading');
  assert.equal(count(body, /not on this computer/g), 1, 'once');
  for (const gone of ['panel graph-section', '<dt>Changed files</dt>', 'The run record is ', 'recorded no commits', 'No reason was recorded', 'Where the time went']) assert.ok(!body.includes(gone), `no ${gone}`);
  assert.ok(!(await runPage(9)).includes('class="run-elsewhere"'), 'a run whose record is read says nothing of it');
  // Run 3's record is here, but in a folder the page refuses: its panel says why, and nothing says it is elsewhere.
  const refused = await runPage(3);
  assert.equal(count(refused, /Recorded sources are not read/g), 1);
  for (const gone of ['class="run-elsewhere"', 'panel graph-section', 'Where the time went']) assert.ok(!refused.includes(gone), `a refused record: no ${gone}`);
});

test('a sentence made of a cut message starts and ends between words', async () => {
  const said = sentence(why(await runPage(25)));
  assert.match(said, /^The step implement failed: … could not be built because the lock file names a dependency /);
  assert.match(said, /\b(?:a|dependency|nobody|installed|and) ?…$/, 'the end is a whole word');
  assert.ok(!said.includes('ckages'), 'no part of a word opens it');
});
