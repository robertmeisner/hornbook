// DH-1764: a run in progress opens its page with a Now and next block: its step against the step's usual time, its
// round, its next two steps, when the last step ended (between steps), one health word and the commands to copy, in a
// closed Commands fold (DH-1885). Fixtures are real harness
// projects; each run in progress comes from Archon's run list and run state (stand-ins), with no console, no model call,
// no real Archon and not the person's Archon home.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import { refine, setup, snapshot } from './backlog-helpers.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { openUi } from '../src/ui.mjs';
import { EventEmitter, MIN, T0, box, install, iso, optionsFor, output, page, pageUrl, runObject, writeJournal } from './ui-workflow-helpers.mjs';

process.env.HB_HOME = path.join(TEST_TMP, 'home');
const shop = () => snapshot('ui-wf-shop', () => { const p = setup(1); refine(p.project, 'DH-1', 'claude:coord', { description: 'Shop-Description-Marker' }); return p; });
const NOW = T0 + 60 * MIN;
const ID = (n) => `${String(n).padStart(8, '0')}-0000-4000-8000-${String(n).padStart(12, '0')}`;
const STEPS = ['load', 'implement', 'review-r1', 'fix-r1', 'review-r2', 'fix-r2', 'review-r3', 'fix-r3', 'land'];
const WAIT = { kind: 'attention', nodeId: 'implement-decision-wait', form: 'message', message: 'decide' };

// The installed hornbook-task definition: one step after another, three review rounds.
function installDefinition(dir) {
  const lines = ['name: hornbook-task', 'nodes:', ...STEPS.flatMap((id, i) => [`  - id: ${id}`, ...(i ? [`    depends_on: [${STEPS[i - 1]}]`] : []), '    prompt: |', '      do the step'])];
  const file = path.join(dir, '.archon', 'workflows', 'hornbook', 'hornbook-task', 'hornbook-task.yaml');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${lines.join('\n')}\n`);
}

// Three passed hornbook-task runs, each recording two review rounds of 10 minutes; the passed run `ID(9)` is the first.
const passed = (b) => [1, 2, 3].map((n) => ({
  run: ID(8 + n), task: 'DH-1', verdict: 'passed', at: iso(-n * MIN), startedAt: iso(-n * 100 * MIN), completedAt: iso(-n * 50 * MIN),
  recordExtra: { stepTimings: ['review-r1', 'review-r2'].map((node) => ({ node, durationMs: 10 * MIN, state: 'completed' })) },
}));

// One run in progress: `runs` maps its id to { status, workflow, step (the running step), startMin (minutes before the
// page clock; none: no step runs), done ([step, start minutes before, duration minutes]), wait (metadata.wait) }.
async function start(t, runs, now = () => new Date(NOW)) {
  const b = box('now');
  const dir = install(shop());
  const checkout = fs.realpathSync(dir);
  installDefinition(dir);
  writeJournal(dir, b, [...Object.entries(runs).map(([run, r]) => ({ run, task: 'DH-1', workflow: r.workflow })), ...passed(b)]);
  const codebase = { id: 'cb1' };
  const objectOf = (id, r) => {
    const o = runObject({ id, status: r.status, workflow: r.workflow, origin: checkout, codebase, startedAt: (r.start ?? -90) * MIN });
    if (r.log) o.transcript_path = r.log;
    return r.wait ? { ...o, metadata: { ...o.metadata, wait: r.wait } } : o;
  };
  const runList = async () => ({ runs: Object.entries(runs).map(([id, r]) => objectOf(id, r)) });
  const runRead = async (d, id) => {
    const r = runs[id];
    if (r.unreadable) throw new Error('archon exited 1');
    const done = (r.done ?? []).map(([nodeId, ago, ms]) => ({ nodeId, state: 'completed', startedAt: iso(60 * MIN - ago * MIN), durationMs: ms * MIN }));
    return { ...objectOf(id, r), nodes: [...done, ...(r.step ? [{ nodeId: r.step, state: r.state ?? 'running', startedAt: iso(60 * MIN - r.startMin * MIN), durationMs: null }] : [])] };
  };
  const out = output();
  const signals = new EventEmitter();
  const promise = openUi([dir], optionsFor(b, out, { signals, port: null, version: null, extra: { now, runList, runRead } }));
  promise.catch(() => {});
  t.after(() => { signals.emit('SIGTERM'); return promise.catch(() => {}); });
  return pageUrl(out);
}

const blockOf = (body) => { const at = body.indexOf('<section class="run-now"'); return at < 0 ? '' : body.slice(at).split('</section>')[0]; };
const before = [['load', 40, 4], ['implement', 36, 20], ['review-r1', 16, 6], ['fix-r1', 10, 4]];

test('Last movement follows the newest step or log write on refresh', async (t) => {
  const id = ID(1);
  const workspace = path.join(process.env.ARCHON_HOME, 'workspaces', 'movement');
  const log = path.join(workspace, 'logs', id + '.jsonl');
  fs.mkdirSync(path.join(workspace, 'artifacts', 'runs', id), { recursive: true });
  fs.mkdirSync(path.dirname(log), { recursive: true });
  const url = await start(t, { [id]: { status: 'running', step: 'implement', startMin: 10, log } });
  const movement = async () => blockOf(await page(url, '/p/shop/workflows/run/' + id))
    .match(/Last movement<\/dt><dd><time[^>]+>([^<]+)/)?.[1];
  assert.equal(await movement(), '10 min ago');
  fs.writeFileSync(log, '');
  for (const [minutes, expected] of [[15, '10 min ago'], [1, '1 min ago']]) {
    const written = new Date(NOW - minutes * MIN);
    fs.utimesSync(log, written, written);
    assert.equal(await movement(), expected);
  }
});

test('a late run with a recent step needs no intervention', async (t) => {
  const url = await start(t, { [ID(1)]: { status: 'running', start: -78, step: 'review-r2', startMin: 2, done: before } });
  const body = await page(url, `/p/shop/workflows/run/${ID(1)}`);
  const card = body.slice(body.indexOf('id="outcome"'), body.indexOf('<details class="wf-fold">'));
  assert.match(card, /running for <time[^>]+>2 h 18 min/);
  assert.equal(card.match(/over usual by 38 min 00 s/g)?.length, 1);
  const block = blockOf(card);
  assert.match(block, /2 min 00 s of usual 10 min 00 s/);
  assert.match(block, /Last movement<\/dt><dd><time[^>]+>2 min ago/);
  assert.match(block, /What to do<\/dt><dd>Nothing/);
});

test('the coordinator sees the question at a decision wait', async (t) => {
  const wait = { ...WAIT, message: 'Keep <draft>?' };
  const url = await start(t, { [ID(1)]: { status: 'paused', step: wait.nodeId, startMin: 5, wait } });
  const block = blockOf(await page(url, `/p/shop/workflows/run/${ID(1)}`));
  assert.match(block, /What to do<\/dt><dd>.*coordinator.*answer.*Keep &lt;draft&gt;\?/i);
});

test('a pause in run detail takes effect while the list still shows running', async (t) => {
  let clock = NOW;
  const runs = { [ID(1)]: { status: 'running' }, [ID(2)]: { status: 'running' } };
  const url = await start(t, runs, () => new Date(clock));
  await page(url, '/p/shop/workflows');
  clock += 6000;
  runs[ID(1)] = { status: 'paused', step: 'implement', startMin: 5, wait: { kind: 'quota', nodeId: 'implement' } };
  runs[ID(2)] = { status: 'paused', step: WAIT.nodeId, startMin: 5, wait: WAIT };
  const quota = blockOf(await page(url, `/p/shop/workflows/run/${ID(1)}`));
  const decision = blockOf(await page(url, `/p/shop/workflows/run/${ID(2)}`));
  assert.match(quota, /Wait.*Archon retries automatically/);
  assert.doesNotMatch(quota, /--answer/);
  assert.match(decision, /coordinator.*answer.*decide/);
  assert.match(decision, /--answer/);
});

test('a parallel step ends after the current step started', async (t) => {
  const url = await start(t, { [ID(1)]: { status: 'running', step: 'review-r2', startMin: 12, done: [['notes', 3, 2]] } });
  const block = blockOf(await page(url, `/p/shop/workflows/run/${ID(1)}`));
  assert.match(block, /12 min 00 s of usual/);
  assert.match(block, /Last movement<\/dt><dd><time[^>]+>1 min ago/);
});

for (const status of ['running', 'paused']) test(`unreadable steps direct the coordinator to the log when ${status}`, async (t) => {
  const url = await start(t, { [ID(1)]: { status, unreadable: true } });
  const block = blockOf(await page(url, `/p/shop/workflows/run/${ID(1)}`));
  assert.match(block, /Last movement<\/dt><dd>Unknown/);
  assert.match(block, /What to do<\/dt><dd>.*coordinator.*run log/i);
  assert.doesNotMatch(block, /answer|question/i);
  assert.doesNotMatch(block, /no step has started yet/);
});

for (const [scenario, detail, resumeAt] of [
  ['failed', { state: 'failed' }, '2026-12-01T14:00:00Z'],
  ['waiting', {}],
  ['invalid reset', {}, 'invalid'],
  ['unreadable', { unreadable: true }, '2026-12-01T15:00:00+01:00'],
]) test(`quota pause with ${scenario} step tells people to wait`, async (t) => {
  const wait = { kind: 'quota', nodeId: 'implement', resumeAt };
  const url = await start(t, { [ID(1)]: { status: 'paused', step: wait.nodeId, startMin: 5, wait, ...detail } });
  const body = await page(url, `/p/shop/workflows/run/${ID(1)}`);
  const card = body.slice(body.indexOf('id="outcome"'), body.indexOf('<details class="wf-fold">'));
  assert.doesNotMatch(card, /answer|question/i);
  assert.match(card, /outcome-paused[^]*?provider limit/i);
  assert.match(card, /What to do<\/dt><dd>Wait.*Archon retries automatically/i);
  assert.match(card, scenario === 'waiting' || scenario === 'invalid reset' ? /retry time is unknown/i : /2026-12-01 14:00.*UTC/);
  if (!detail.state && !detail.unreadable) assert.doesNotMatch(body, /waiting for an answer/i);
});

test('now and next', async (t) => {
  const url = await start(t, { [ID(1)]: { status: 'running', step: 'review-r2', startMin: 6, done: before } });
  const body = await page(url, `/p/shop/workflows/run/${ID(1)}`);
  const block = blockOf(body);
  assert.ok(block, 'the running run has a Now and next block');
  const card = body.slice(body.indexOf('id="outcome"'), body.indexOf('<details class="wf-fold">'));
  assert.ok(card.includes('<section class="run-now"'), 'the block is the lower part of the header card (DH-1838)');
  assert.ok(block.includes('<code class="now-step">review-r2</code>'), 'it names the current step');
  assert.ok(block.includes('6 min 00 s of usual 10 min 00 s'), 'the step has run 6 minutes against its usual 10, a median over each recorded round');
  assert.ok(block.includes('round 2 of 3'), 'the round out of the definition\'s highest round');
  assert.match(block, /<dt>Next<\/dt><dd>fix-r2, review-r3<\/dd>/, 'the next two pending steps by name, in the definition\'s order');
  assert.ok(!block.includes('Last activity'), 'no Last activity time that ticks up while a step is busy (DH-1885)');
  assert.ok(!block.includes('Last step ended'), 'and no Last step ended row while a step runs');
  assert.ok(block.includes('on track'), 'it is on track');
});

test('health words', async (t) => {
  const url = await start(t, {
    [ID(1)]: { status: 'running', step: 'review-r2', startMin: 25, done: before.map(([s, a, d]) => [s, a + 20, d]) },
    [ID(2)]: { status: 'running', step: 'review-r2', startMin: 12, done: [...before, ['notes', 3, 2]] },
    [ID(3)]: { status: 'running', step: 'review-r2', startMin: 6, done: before },
    [ID(4)]: { status: 'running', step: 'load', startMin: 3 },
  });
  const health = async (id) => blockOf(await page(url, `/p/shop/workflows/run/${id}`)).match(/<span class="now-health[^"]*">([^<]+)<\/span>/)?.[1] ?? null;
  assert.equal(await health(ID(1)), 'slow', 'more than twice the usual time reads slow, never quiet (DH-1885)');
  assert.equal(await health(ID(2)), 'slow', 'past its usual time, with recent activity');
  assert.equal(await health(ID(3)), 'on track', 'within its usual time');
  const unmeasured = blockOf(await page(url, `/p/shop/workflows/run/${ID(4)}`));
  assert.ok(unmeasured.includes('usual time not measured yet'), 'a step no passed run recorded has no usual time');
  assert.ok(!unmeasured.includes('<span class="now-health'), 'and no health word');
  assert.ok(!/round \d+ of/.test(unmeasured), 'a step outside the rounds has no round text');
  for (const id of [ID(1), ID(2), ID(3), ID(4)]) assert.ok(!(await page(url, `/p/shop/workflows/run/${id}`)).includes('quiet for'), `run ${id.slice(0, 8)} has no quiet word`);
});

test('commands', async (t) => {
  const url = await start(t, {
    [ID(1)]: { status: 'running', step: 'review-r2', startMin: 6, done: before },
    [ID(2)]: { status: 'paused', step: 'implement-decision-wait', startMin: 5, done: before.slice(0, 2), wait: WAIT },
    [ID(3)]: { status: 'paused', workflow: 'hornbook-groom', step: 'draft', startMin: 5, wait: WAIT },
  });
  const pages = await Promise.all([ID(1), ID(2), ID(3), ID(9)].map((id) => page(url, `/p/shop/workflows/run/${id}`)));
  const [running, decision, groom, settled] = pages.map(blockOf);
  let click, copied;
  const document = {
    querySelectorAll: () => [],
    addEventListener(type, handler) { if (type === 'click') click = handler; },
  };
  vm.runInNewContext(running.match(/<script>([\s\S]*?)<\/script>/)[1], {
    document, navigator: { clipboard: { async writeText(text) { copied = text; } } }, setTimeout() {},
  });
  const button = {
    previousElementSibling: { textContent: `hb run --cancel ${ID(1)}` },
    closest(selector) { return selector === '.now-copy' ? this : null; },
  };
  click?.({ target: button });
  assert.equal(copied, button.previousElementSibling.textContent, 'a replacement button copies its command');
  const command = (block, text) => block.includes(`<code class="now-cmd">${text}</code><button type="button" class="now-copy" aria-label="Copy the command">Copy</button>`);
  for (const [id, block] of [[ID(1), running], [ID(2), decision], [ID(3), groom]]) {
    // DH-1885: the commands sit in a closed Commands fold.
    const fold = block.match(/<details([^>]*)><summary>([^<]*)<\/summary>\s*<ul class="now-commands">/);
    assert.ok(fold, `run ${id.slice(0, 8)} has its command list inside a fold`);
    assert.equal(fold[1], ' class="more"', 'the shared fold, closed');
    assert.equal(fold[2], 'Commands', 'with the summary Commands');
    assert.match(block, /Use your hb name to wait until the run pauses or finishes and record a result only when it finishes\.<div><code class="now-cmd">hb run --wait/);
    assert.ok(command(block, `hb run --wait ${id} --as &lt;you&gt;`), `run ${id.slice(0, 8)} shows its wait command with a copy button`);
    assert.ok(command(block, `hb run --cancel ${id}`), `run ${id.slice(0, 8)} shows its cancel command with a copy button`);
  }
  assert.ok(!running.includes('--answer'), 'a running run has no answer command');
  assert.ok(command(decision, `hb run --answer ${ID(2)} --as &lt;you&gt;`), 'a hornbook-task run at its decision wait shows its answer command');
  assert.match(decision, /<span class="now-health[^"]*">paused<\/span>/, 'a paused run reads paused');
  assert.ok(!groom.includes('--answer'), 'a paused hornbook-groom run has no answer command');
  assert.equal(settled, '', 'a passed run has no Now and next block');
  for (const body of pages) assert.ok(!/<form[^>]*method="post"/i.test(body), 'no page holds a post form');
});

// DH-1838: with no step running, Step says whether none has started or the run is between steps.
test('step words', async (t) => {
  const url = await start(t, { [ID(1)]: { status: 'running', done: before }, [ID(2)]: { status: 'running' } });
  const step = async (id) => blockOf(await page(url, `/p/shop/workflows/run/${id}`)).match(/<dt>Step<\/dt><dd>([^<]*)<\/dd>/)?.[1];
  assert.equal(await step(ID(1)), 'between steps', 'steps done and steps still to run, none running');
  assert.equal(await step(ID(2)), 'no step has started yet', 'no step has started');
  // DH-1885: between steps, when the newest step ended (fix-r1, 10 minutes ago for 4 minutes); none before any has ended.
  const between = blockOf(await page(url, `/p/shop/workflows/run/${ID(1)}`));
  assert.match(between, /<dt>Last step ended<\/dt><dd><time datetime="[^"]+" title="[^"]+">6 min ago<\/time><\/dd>/, 'the newest step end, as time ago');
  assert.ok(!blockOf(await page(url, `/p/shop/workflows/run/${ID(2)}`)).includes('Last step ended'), 'no row before any step has ended');
});

// DH-1885: a run in progress's header card leaves out the partial Where the time went, so the step graph starts higher.
test('short running card', async (t) => {
  const url = await start(t, { [ID(1)]: { status: 'running', step: 'review-r2', startMin: 6, done: before } });
  const body = await page(url, `/p/shop/workflows/run/${ID(1)}`);
  const at = body.indexOf('id="outcome"');
  assert.ok(at >= 0, 'the page has its header card');
  const card = body.slice(at, body.indexOf('<details class="wf-fold">'));
  assert.ok(card.includes('<section class="run-now"'), 'the card still holds Now and next');
  assert.ok(!card.includes('Where the time went'), 'and no Where the time went while the run is in progress');
  assert.ok(!card.includes('Model time'), 'so no Model time 0 s');
});
