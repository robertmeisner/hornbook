// DH-2942: the strip under a run in progress in the Workflows list shows its real steps: the list starts a background
// reading of them, and draws no strip while it does not know the steps. One page
// server per case on synthetic runs in scratch folders with a set clock: no network, no model and no real Archon.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { setEnv } from './archon-homes-fixture.mjs';
import { setup } from './backlog-helpers.mjs';
import { startUi } from './ui-page-helpers.mjs';
import { EventEmitter, MIN, T0, box, install, optionsFor, output, page, pageUrl, runObject, writeJournal } from './ui-workflow-helpers.mjs';

const id = (n) => 'run-' + String(n).padStart(8, '0');
const LIST = '/p/shop/workflows';
const STEPS = Array.from({ length: 12 }, (_, i) => `step-${String(i).padStart(2, '0')}`);

// `count` runs in progress, run 1 the newest, each at step `at` with the steps before it done, as its log and its reading
// say. `move()` ends the step of every run and begins the next; `hold` is a promise the reading of run 2 waits for.
async function shop(t, name, count = 2) {
  const b = box(name);
  setEnv(t, 'HB_HOME', path.join(b.root, 'home'));
  setEnv(t, 'ARCHON_HOME', b.root);
  const dir = install(setup(1));
  const file = path.join(dir, '.archon', 'workflows', 'hornbook', 'long-build', 'long-build.yaml');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `name: long-build\nnodes:\n${STEPS.map((s, i) => `  - id: ${s}\n${i ? `    depends_on: [${STEPS[i - 1]}]\n` : ''}    prompt: |\n      do it\n`).join('')}`);
  const runs = Array.from({ length: count }, (_, i) => i + 1);
  const log = (n) => path.join(b.root, 'logs', `${id(n)}.jsonl`);
  const add = (type, step) => { for (const n of runs) fs.appendFileSync(log(n), `${JSON.stringify({ type, step, ts: new Date(T0).toISOString() })}\n`); };
  fs.mkdirSync(path.join(b.root, 'logs'), { recursive: true });
  const f = { at: 0, clock: T0, reads: [], hold: null };
  const move = () => { add('node_complete', STEPS[f.at]); f.at += 1; add('node_start', STEPS[f.at]); };
  add('node_start', STEPS[0]);
  for (let i = 0; i < 9; i++) move();
  const active = () => runs.map((n) => ({ ...runObject({ id: id(n), workflow: 'long-build', status: 'running', origin: fs.realpathSync(dir), codebase: { id: 'cb1' }, startedAt: -n * MIN }), current_step_name: STEPS[f.at], transcript_path: log(n) }));
  writeJournal(dir, b, runs.map((n) => ({ run: id(n), workflow: 'long-build', task: 'DH-1' })));
  const runRead = async (_, run, { signal } = {}) => {
    f.reads.push(run);
    if (run === id(2) && f.hold) await Promise.race([f.hold, new Promise((_done, stopped) => { signal?.addEventListener('abort', () => stopped(new Error('the page stopped'))); })]);
    return { ...active().find((r) => r.id === run), nodes: STEPS.slice(0, f.at + 1).map((nodeId, i) => ({ nodeId, state: i < f.at ? 'completed' : 'running' })) };
  };
  const out = output();
  const signals = new EventEmitter(), run = startUi(t, [dir], optionsFor(b, out, { signals, version: null, extra: { now: () => new Date(f.clock), runRead, runList: async () => ({ runs: active() }) } }));
  const url = await pageUrl(out);
  return Object.assign(f, { move, open: (rel) => page(url, rel), stop: () => { signals.emit('SIGINT'); return run; } });
}

const strip = (html, n) => new RegExp(`<tr class="ov-track" data-key="track:shop:${id(n)}">[\\s\\S]*?</tr>`).exec(html)?.[0] ?? '';
// The steps a strip draws with `sign`, by name.
const signed = (html, n, sign) => [...strip(html, n).matchAll(/class="sign-icon sign-([a-z-]+)" role="img" aria-label="([^"]+)"/g)].filter(([, s]) => s === sign).map(([, , step]) => step);
const doneBy = (f) => STEPS.slice(0, f.at);
function drawsNoDoneStepAsNotDone(f, html, what) {
  for (const n of [1, 2]) assert.deepEqual(signed(html, n, 'not-yet').filter((s) => doneBy(f).includes(s)), [], `${what}: run ${n} draws a step the log says is done as not done`);
}
async function listShowsDone(f) {
  for (let i = 0; i < 100; i++) {
    const html = await f.open(LIST);
    if ([1, 2].every((n) => signed(html, n, 'done').length === f.at)) return html;
    await new Promise((done) => setTimeout(done, 25));
  }
  return assert.fail('the strips of the list never showed the done steps');
}

test('the list shows the done steps of every run in progress', async (t) => {
  const f = await shop(t, 'strip-first');
  const first = await f.open(LIST);
  assert.ok(first.includes(`data-run="${id(2)}"`), 'the run is in the list');
  drawsNoDoneStepAsNotDone(f, first, 'the first answer');
  const later = await listShowsDone(f);
  for (const n of [1, 2]) {
    assert.deepEqual(signed(later, n, 'done'), doneBy(f), `run ${n}: its done steps`);
    assert.deepEqual(signed(later, n, 'running'), [STEPS[f.at]], `run ${n}: its step on the move`);
    assert.ok(strip(later, n).includes(`${f.at} of 12 steps done`), `run ${n}: the phone's line`);
  }
});

test('a list opened again much later draws no old state as today\'s, also while the new reading runs', async (t) => {
  const f = await shop(t, 'strip-old');
  await listShowsDone(f);
  f.move();
  f.clock += 10 * MIN;
  let answer;
  f.hold = new Promise((resolve) => { answer = resolve; });
  drawsNoDoneStepAsNotDone(f, await f.open(LIST), 'the first answer');
  const during = await f.open(LIST);
  assert.equal(strip(during, 2), '', 'while the reading runs the steps are not known');
  answer();
  await listShowsDone(f);
});

test('the list open in several windows shares one reading per run and interval', async (t) => {
  const f = await shop(t, 'strip-shared');
  for (let interval = 1; interval <= 3; interval++) {
    f.reads.length = 0;
    for (let window = 1; window <= 3; window++) await f.open(LIST);
    const count = (n) => f.reads.filter((r) => r === id(n)).length;
    assert.equal(count(2), 1, `interval ${interval}: one reading for all windows`);
    // The details panel reads the run it shows each time it is drawn, so its strip needs no reading of the list's own.
    assert.equal(count(1), 3, `interval ${interval}: one for each panel`);
    f.move();
    f.clock += 15000;
  }
});

test('of many runs in progress the list has the steps of the newest five read', async (t) => {
  const f = await shop(t, 'strip-many', 7);
  await listShowsDone(f);
  const html = await f.open(LIST);
  assert.deepEqual([...new Set(f.reads)].sort(), [1, 2, 3, 4, 5].map(id));
  assert.deepEqual([6, 7].map((n) => strip(html, n)), ['', ''], 'the others have no strip');
});

test('a page that stops ends a reading of steps that is still open', async (t) => {
  const f = await shop(t, 'strip-stop');
  f.hold = new Promise(() => {});
  assert.equal(strip(await f.open(LIST), 2), '', 'the list is there while the reading is open');
  assert.ok(f.reads.includes(id(2)));
  assert.equal(await f.stop(), 0);
});
