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
function stoppedRun({ n, record, files = {} }) {
  const art = path.join(f.ws, 'artifacts', 'runs', ID(n));
  const workflow = files['reviews/02.json'] ? 'round-build' : 'fixture-build';
  writeJson(path.join(art, 'run-record.json'), { run: ID(n), workflow, status: 'failed', verdict: 'blocked', startedAt: iso(0), completedAt: iso(400000), ...record });
  for (const [rel, v] of Object.entries(files)) writeJson(path.join(art, rel), v);
  return [{ launch: `l${n}`, run: ID(n), workflow, task: 'DH-1' }, { run: ID(n), workflow, verdict: 'blocked', artifacts: art, at: iso(400000), ...(record.stopped ? { stopped: record.stopped } : {}) }];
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
  assert.match(text, /round-build of DH-1 · round 2/, 'the summary names the run, its task and its round');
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
const why = (body) => body.match(/<dt>Why it stopped<\/dt><dd>([\s\S]*?)<\/dd>/)?.[1] ?? '';

test('a stopped run says in one sentence why it stopped, and the Overview says the same', async () => {
  const overview = await page(f.url, '/p/shop/overview');
  const reason = (n) => {
    const row = overview.slice(overview.lastIndexOf('<tr', overview.indexOf(`/workflows/run/${ID(n)}"`))).split('</tr>')[0];
    const cell = row.slice(row.indexOf('<td class="ov-reason">'));
    return visible(cell.match(/<summary>([\s\S]*?)<\/summary>/)?.[1] ?? cell).trim();
  };
  const said = {
    22: 'The review of round 2 found a blocker, F3: src/cart.mjs drops the last item of an order.',
    23: 'The check test failed; first failing test: keeps the last item of an order.',
    26: 'The check test failed; first failing test: counts each item; the total follows.',
    24: 'hb stopped the run at a limit: token limit reached: 5000000 of 4000000 tokens.',
  };
  for (const [n, want] of Object.entries(said)) {
    const html = why(await runPage(n));
    assert.equal(sentence(html), want, `the page of run ${n}`);
    assert.equal(reason(n), want, `the Overview on run ${n}`);
  }
  const folded = why(await runPage(22));
  assert.ok(folded.indexOf('<details') > folded.indexOf('last item of an order.'), 'the whole message is folded below the sentence');
});

test('a listed check that names no test takes the first failing test from the other messages of the run', () => {
  const said = (record) => runReason({ row: { verdict: 'blocked' }, record: { status: 'failed', verdict: 'blocked', nodes: { checks: 'failed' }, failedChecks: [unread('test')], ...record } }).sentence;
  const named = 'The check test failed; first failing test: counts each item; the total follows.';
  const cut = `Bash node 'checks' failed [exit 1] running 'bash': est at test/cart.test.mjs:31:3 ✖ counts each item; the total follows (1335.76ms) Error: ${'1 is not 2 '.repeat(30)}`.slice(0, 300);
  assert.equal(said({ nodeErrors: { checks: cut } }), named, 'the step error, cut inside a word');
  assert.equal(said({ problems: ['gate checks is failed', `review not started: fast lane check failed; use the full route; ${checkOutput}`] }), named, 'a problem');
  assert.equal(said({ failedChecks: [unread('lint'), 'check test failed (log: /tmp/t.log): failing test: counts each item; the total follows'] }), named, 'a later listed check');
  assert.equal(said({ failedChecks: [unread('lint'), unread('test')], problems: [checkOutput.replace('FAIL test', 'FAIL lint (npm run lint)\nFAIL test')] }), named, 'the test goes with its own check');
  assert.equal(said({ problems: ['FAIL test (npm test)\nno test is named here'] }), 'The check test failed: exit code 1.', 'the exit code when nothing names a test');
});

test('a sentence made of a cut message starts and ends between words', async () => {
  const said = sentence(why(await runPage(25)));
  assert.match(said, /^The step implement failed: … could not be built because the lock file names a dependency /);
  assert.match(said, /\b(?:a|dependency|nobody|installed|and) ?…$/, 'the end is a whole word');
  assert.ok(!said.includes('ckages'), 'no part of a word opens it');
});
