// DH-1763: a run in progress that no console draws takes its step states and times from Archon's own run state (`workflow
// get`, read through hb ui's `runRead` option, here a stand-in), and a paused run's started step reads waiting. Fixtures
// are real harness projects; no model call, no real Archon and not the person's Archon home.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { refine, setup, snapshot } from './backlog-helpers.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { startUi } from './ui-page-helpers.mjs';
import { EventEmitter, MIN, T0, box, eventsFor, install, iso, openConsole, optionsFor, output, page, pageUrl, runObject, stubArchon, writeJournal } from './ui-workflow-helpers.mjs';

process.env.HB_HOME = path.join(TEST_TMP, 'home');
const shop = () => snapshot('ui-wf-shop', () => { const p = setup(1); refine(p.project, 'DH-1', 'claude:coord', { description: 'Shop-Description-Marker' }); return p; });
const NOW = T0 + 12 * MIN;
const ID = '00000001-0000-4000-8000-000000000001';
const STEPS = ['load', 'plan', 'draft', 'check', 'tests', 'implement', 'verify', 'land'];

// The installed hornbook-task definition: one agent step after another.
function installDefinition(dir) {
  const lines = ['name: hornbook-task', 'nodes:', ...STEPS.flatMap((id, i) => [`  - id: ${id}`, ...(i ? [`    depends_on: [${STEPS[i - 1]}]`] : []), '    prompt: |', '      do the step'])];
  const file = path.join(dir, '.archon', 'workflows', 'hornbook', 'hornbook-task', 'hornbook-task.yaml');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${lines.join('\n')}\n`);
}

// A project with the definition and a launch row for the run, its stub console (`up`: opened) and a started page whose
// run list names the run in progress with `status`, and whose run read is `runRead`.
async function start(t, { up = false, status = 'running', runRead, listed = {}, clock = () => NOW }) {
  const b = box('live');
  const dir = install(shop());
  const checkout = fs.realpathSync(dir);
  installDefinition(dir);
  writeJournal(dir, b, [{ run: ID, task: 'DH-1' }]);
  const stub = await stubArchon({ codebases: [{ id: 'cb1', name: 'o/shop', default_cwd: checkout }] });
  t.after(() => stub.close());
  const run = runObject({ id: ID, status, origin: checkout, codebase: stub.codebases[0], startedAt: 0 });
  const runList = async () => ({ runs: [{ ...run, current_step_name: 'implement', ...listed }] });
  const out = output();
  const signals = new EventEmitter();
  startUi(t, [dir], optionsFor(b, out, { signals, port: stub.port, version: up ? '0.17.1' : null, extra: { now: () => new Date(clock()), runList, ...(runRead ? { runRead } : {}) } }));
  const url = await pageUrl(out);
  if (up) await openConsole(url);
  return { url, stub, run, checkout };
}

// Archon's `workflow get --verbose --json` answer: five steps done, `implement` started 4 minutes before the page clock.
const answer = (status) => ({
  ...runObject({ id: ID, status, origin: '/x', codebase: { id: 'cb1' } }),
  nodes: [...STEPS.slice(0, 5).map((nodeId, i) => ({ nodeId, state: 'completed', startedAt: iso(i * MIN), durationMs: MIN })),
    { nodeId: 'implement', state: 'running', startedAt: iso(8 * MIN), durationMs: null }],
});

const summaryOf = (body) => (body.match(/<p class="run-summary">([\s\S]*?)<\/p>/)?.[1] ?? '').replace(/<[^>]+>/g, '');
// DH-1838: the run's header card, Now and next its lower part.
const cardOf = (body) => body.slice(body.indexOf('id="outcome"'), body.indexOf('<details class="wf-fold">'));
const states = (body) => [...body.matchAll(/class="flow-bar [^"]*" data-node="([^"]+)"[^>]*data-state="(\w+)"/g)].map((m) => [m[1], m[2]]);

test('live states without the console', async (t) => {
  const reads = [];
  const s = await start(t, { runRead: async (dir, runId) => { reads.push(runId); return answer('running'); } });
  const body = await page(s.url, `/p/shop/workflows/run/${ID}`);
  assert.match(summaryOf(body), / · 5 of 8 steps done$/, 'the summary counts the steps Archon has done; Now and next names the running one');
  assert.deepEqual(reads, [ID], 'the page reads the run once from Archon');
  assert.ok(cardOf(body).includes('<code class="now-step">implement</code> · 4 min 00 s'), 'Now and next names the running step, which has run 4 minutes');
  assert.ok(!body.includes('No console is running'), 'no console note');
  assert.equal(s.stub.requests.length, 0, 'no console is read');
});

test('state unreadable', async (t) => {
  const s = await start(t, { runRead: async () => { throw new Error('archon exited 1'); } });
  const body = await page(s.url, `/p/shop/workflows/run/${ID}`);
  assert.equal((body.match(/Archon&#39;s run state is unavailable: archon exited 1\./g) ?? []).length, 1, 'one line names the failed read and its reason');
  const drawn = states(body);
  assert.ok(drawn.length >= 1 && drawn.every(([, state]) => state === 'pending'), `every step is pending: ${JSON.stringify(drawn)}`);
  assert.match(summaryOf(body), / · 0 of 8 steps done$/);
});

test('paused step waits', async (t) => {
  // With the console, its events start `implement` and never end it; without it, Archon's run state says it runs.
  const live = await start(t, { up: true, status: 'paused' });
  live.stub.runs.set(ID, { run: live.run, events: eventsFor({ load: { state: 'completed', ms: MIN }, implement: { state: 'running' } }) });
  const idle = await start(t, { status: 'paused', runRead: async () => answer('paused') });
  for (const [s, how] of [[live, 'with the console'], [idle, 'without the console']]) {
    const body = await page(s.url, `/p/shop/workflows/run/${ID}`);
    const card = cardOf(body);
    assert.ok(!summaryOf(body).includes('implement'), `the summary leaves the step to the card's paused line and Now and next (${how})`);
    assert.match(card, /<p class="outcome-paused">Paused since [\s\S]*?, waiting for an answer at implement<\/p>/, `the card names the step as waiting (${how})`);
    assert.ok(card.includes('<code class="now-step">implement</code>') && card.includes('<span class="now-health h-warn">paused</span>'), `Now and next's step is paused (${how})`);
    assert.ok(!/running implement/.test(body), `the page never says it runs (${how})`);
  }
});

test("a step that ends while none is at work changes the page's live part", async (t) => {
  // DH-2743: hb keeps Archon's answer for a while, so the clock moves a minute on between the two reads.
  let ended = 6, now = NOW;
  const s = await start(t, { clock: () => now, runRead: async () => ({ ...answer('running'), nodes: STEPS.slice(0, ended).map((nodeId, i) => ({ nodeId, state: 'completed', startedAt: iso(i * MIN), durationMs: MIN })) }) });
  const read = async () => {
    const body = await page(s.url, `/p/shop/workflows/run/${ID}`);
    return [summaryOf(body).match(/\d+ of \d+ steps done/)?.[0], /data-live="(run-[^"]*)"/.exec(body)?.[1]];
  };
  const first = await read();
  ended = 8;
  now += MIN;
  const then = await read();
  assert.deepEqual([first[0], then[0]], ['6 of 8 steps done', '8 of 8 steps done'], 'both answers have no step at work');
  assert.notEqual(then[1], first[1], 'the names differ, so the open page is read anew');
});

// DH-2878: Archon names a working run's log; hb ui reads it from the folder the engine writes to.
test('a run at work shows its log, or one line that says when it can be read', async (t) => {
  const ws = path.join(process.env.ARCHON_HOME, 'hornbook-engines', '0.17.1', 'workspaces', 'o', 'live-log');
  const log = path.join(ws, 'logs', `${ID}.jsonl`), listed = { transcript_path: log };
  const before = await start(t, { listed, runRead: async () => ({ ...answer('running'), ...listed }) });
  const waiting = await page(before.url, `/p/shop/workflows/run/${ID}`);
  assert.equal((waiting.match(/The log can be read once the engine has made this run(?:'|&#39;)s folder\./g) ?? []).length, 1, 'one plain line');
  assert.ok(!waiting.includes('Recorded sources are not read'), 'not the words for a refused folder');
  assert.ok(!waiting.includes('The run record is '), 'no complaint about the record hb writes at the end (DH-2897)');

  fs.mkdirSync(path.join(ws, 'artifacts', 'runs', ID), { recursive: true });
  fs.writeFileSync(path.join(ws, 'artifacts', 'runs', ID, 'plan.md'), '# Live-Artifact-Marker\n');
  fs.mkdirSync(path.dirname(log), { recursive: true });
  fs.writeFileSync(log, [{ type: 'workflow_start', workflow_id: ID }, { type: 'node_start', step: 'implement', ts: iso(8 * MIN) },
    { type: 'provider_event', step: 'implement', attemptId: 'a1', ts: iso(9 * MIN), event: { type: 'agent_message_chunk', text: 'Live-Log-Marker' } }].map((r) => `${JSON.stringify(r)}\n`).join(''));
  const body = await page(before.url, `/p/shop/workflows/run/${ID}`);
  assert.ok(body.includes('Live-Log-Marker'), 'the log of the run at work');
  assert.ok(!body.includes('The log can be read once'));
  assert.ok(!body.includes('The run record is '));
  assert.ok((await page(before.url, `/p/shop/workflows/run/${ID}/artifact/plan.md`)).includes('Live-Artifact-Marker'), 'its listed files open');
});
