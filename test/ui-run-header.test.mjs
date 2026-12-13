// DH-1838: a run's page opens with one header card, each fact shows once and the step graph follows it; a run whose steps
// have all ended but whose verdict is not recorded reads Finishing. Synthetic runs of the detail fixture
// (test/ui-run-detail-helpers.mjs) and Archon run list and run state stand-ins; no model call, no real Archon.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { statePath } from '../src/names.mjs';
import { renderTimeBlock } from '../src/ui-flow.mjs';
import { ID, detailFixture } from './ui-run-detail-helpers.mjs';
import { MIN, iso, page, runObject } from './ui-workflow-helpers.mjs';

const ROUNDS = ['prepare', 'review-r1', 'fix-r1', 'review-r2'];
const FLOW = ['prepare', 'implement', 'checks', 'review', 'finish'];
const writeJson = (file, v) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(v)); };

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
    { launch: 'l21', run: ID(21), workflow: 'fixture-build', task: 'DH-1' }];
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
