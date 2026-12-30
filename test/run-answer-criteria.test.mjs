// DH-2340: hb run --answer hands the resumed build every answer recorded for a paused item, one run-input.json line per
// answered criterion in criterion order, and Archon's answer text carries the same lines; a done answer stays one line.
// Offline: the real hb task interpret on a throwaway ledger; only Archon's read and exec are stubbed, as in
// run-answer-console.test.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { TEST_TMP } from './temp-root.mjs';
import { answerRun } from '../src/run-answer.mjs';
import { withArchonHome } from '../src/archon-home.mjs';
import { treeHash } from '../src/util.mjs';
import { setup, task as ledgerTask, taskPath } from './backlog-helpers.mjs';

// The ledger is changed and read at once, so no read may reuse a fetch (DH-1251).
process.env.HB_FETCH_WINDOW = '0';

const RUN = 'abcdef01-2345-4789-abcd-ef0123456789';
const ITEM = 'coordinator: which interpretation applies?';
const PREFIX = `Coordinator answer for run ${RUN}: ${ITEM} -> `;

// A paused decision run of DH-1, a task with two criteria, whose one item the PO answered with `answer` (interpret args).
function pausedRun(answer, version = '0.16.0') {
  const { project } = setup(1);
  const file = taskPath(project, 'DH-1');
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('- [ ] #1 It works', '- [ ] #1 Part 1 works\n- [ ] #2 Part 2 works'));
  ledgerTask(project, ['save', 'DH-1', '--json'], { as: 'claude:coord' });
  const show = ledgerTask(project, ['show', 'DH-1', '--json']);
  const root = fs.mkdtempSync(path.join(TEST_TMP, 'hb-answer-criteria-'));
  const art = path.join(root, 'artifacts/runs', RUN);
  fs.mkdirSync(art, { recursive: true });
  const home = path.join(root, 'archon-home');
  fs.mkdirSync(home);
  const relDir = path.join(project, '.harness/releases/test');
  fs.mkdirSync(relDir, { recursive: true });
  const builder = { fingerprint: 'builder' };
  fs.writeFileSync(path.join(relDir, 'release.json'), JSON.stringify({
    id: 'test', lockFingerprint: 'lock', builder, content: treeHash(relDir),
    tools: { archon: { version, bin: { [`${process.platform}-${process.arch}`]: path.basename(process.execPath) } } },
  }));
  fs.writeFileSync(path.join(project, '.harness/active.json'), JSON.stringify({ release: 'test', history: [] }));
  fs.writeFileSync(path.join(art, 'provenance.json'), JSON.stringify({ run: RUN, workflow: 'hornbook-task', release: 'test', lockFingerprint: 'lock', builder, criteriaSnapshot: { id: 'DH-1', version: show.version.slice(0, 12) } }));
  fs.writeFileSync(path.join(art, 'task-context.json'), JSON.stringify({ id: 'DH-1', version: show.version }));
  fs.writeFileSync(path.join(art, 'implement-stop.json'), JSON.stringify({ coordinatorItems: [ITEM], remaining: [ITEM] }));
  fs.writeFileSync(path.join(art, 'run-input.json'), JSON.stringify(['an earlier note']));
  fs.appendFileSync(path.join(project, '.harness/runs.jsonl'), JSON.stringify({ run: RUN, workflow: 'hornbook-task', verdict: 'paused', artifacts: art }) + '\n');
  ledgerTask(project, ['interpret', 'DH-1', '--run', RUN, '--question', ITEM, ...answer], { as: show.meta.po ?? 'claude:coord' });
  const detail = {
    id: RUN, workflow_name: 'hornbook-task', status: 'paused', transcript_path: path.join(root, 'logs', `${RUN}.jsonl`),
    metadata: { wait: { kind: 'attention', nodeId: 'implement-decision-wait', form: 'message', pauseId: 'occ-1', waitingSince: '2026-01-01T00:00:00.000Z' } },
  };
  return { project, art, home, detail };
}

// Answers in the run's bound home with a read that lifts the pause once the answer is sent; returns the result, the
// exec's calls and the run notes after the answer.
async function answer(run) {
  const calls = [];
  let answered = false;
  const read = (_project, args) => (args.includes('--events') ? { events: [] } : answered ? { ...run.detail, status: 'running', metadata: {} } : run.detail);
  const exec = (bin, args) => { calls.push([bin, ...args]); answered = true; return { once: (event, cb) => { if (event === 'spawn') setImmediate(cb); }, unref: () => {} }; };
  const result = await withArchonHome({ home: run.home, bin: 'fake-archon' }, () => answerRun(run.project, RUN, 'claude:coord', { read, exec, bin: 'fake-archon', sleep: async () => {}, now: () => '2026-01-01T00:01:00.000Z' }));
  return { result, calls, input: JSON.parse(fs.readFileSync(path.join(run.art, 'run-input.json'), 'utf8')) };
}

const TWO = ['--criterion', '2', '--answer', 'Second decision.', '--criterion', '1', '--answer', 'First decision.', '--widen-scope', 'no'];
const LINES = [`${PREFIX}criterion 1: First decision.`, `${PREFIX}criterion 2: Second decision.`];
// The criteria are answered in the order 2, 1, so the lines' criterion order is checked too. One answered run serves the
// first two tests: a run is answered once.
let answeredTwo;
const two = () => (answeredTwo ??= answer(pausedRun(TWO)));

test('a two-criterion answer reaches the resumed build', async () => {
  const { result, input } = await two();
  assert.deepEqual(input, ['an earlier note', ...LINES]);
  assert.equal(result.answers, 2);
});

test("Archon's answer text names every criterion", async () => {
  const { calls } = await two();
  assert.equal(calls.length, 1);
  const args = calls[0];
  const text = args[args.indexOf('--text') + 1];
  for (const line of LINES) assert.ok(text.includes(line), `"${line}" in: ${text}`);
});

test('a done answer still resumes with exactly one done line', async () => {
  const { result, input } = await answer(pausedRun(['--done', 'Chose three retries.']));
  assert.deepEqual(input, ['an earlier note', `${PREFIX}done: Chose three retries.`]);
  assert.equal(result.answers, 1);
});

test('0.20 records the decision by reference before resuming the same run', async () => {
  const run = pausedRun(TWO, '0.20.0');
  const calls = [];
  const read = (_, args) => args.includes('--events') ? { events: [] } :
    calls.length === 2 ? { ...run.detail, status: 'running', metadata: {} } : run.detail;
  const operator = (bin, args, opts) => {
    assert.equal(bin, 'fake-archon');
    assert.equal(opts.env.ARCHON_HOME, run.home);
    calls.push(args);
    const response = args[1] === 'answer' ? { ok: true } : { ok: true, runs: [{ runId: RUN }] };
    return { ok: true, status: 0, stdout: JSON.stringify(response) };
  };
  await withArchonHome({ home: run.home, bin: 'fake-archon' }, () => answerRun(run.project, RUN, 'claude:coord', {
    read, operator, exec: () => assert.fail('0.20 cannot use the legacy detached answer'), sleep: async () => {},
  }));
  assert.deepEqual(calls, [
    ['workflow', 'answer', '--ref', RUN + ':occ-1', '--text', `Coordinator answered 1 item of run ${RUN}: ${LINES.join('; ')}`, '--json'],
    ['workflow', 'resume', '--run', RUN, '--json'],
  ]);
});
