// DH-1588: a coordinator parks a paused run with a reason (hb run --park); hb watch --all and hb brief show who parked it
// and why, and a parked plain paused run no longer keeps the watch open. The record and refusal cases run hb in a
// fixture project whose Archon is the stand-in under tools/archon/; the watch, brief and park-file cases run in-process
// with injected reads and a fixed clock. No case reads or changes a real run of this project.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { TEST_TMP } from './temp-root.mjs';
import { publishStandInState, standInSource } from './archon-stand-in.mjs';
import { brief, briefText } from '../src/brief.mjs';
import { builderIdentity } from '../src/build.mjs';
import { readParks, recordPark } from '../src/run-park.mjs';
import { waitingItemsOf, watchAll } from '../src/waiting.mjs';
import { activeRow } from '../src/brief.mjs';
import { installWorkflows, ledgerFiles, releaseContent, writeLock, writeWorkflows } from './release-fixture.mjs';
import { placeStandIn } from './stand-in-binary.mjs';
import { nodeProgram } from './runtime-fakes.cjs';
import { makeProject, snapshot } from './backlog-helpers.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const NOW = '2026-12-01T10:30:00.000Z';
const A = 'aaaaaaaa-1111-4111-8111-111111111111';
const B = 'bbbbbbbb-2222-4222-8222-222222222222';
const C = 'cccccccc-3333-4333-8333-333333333333';
const waitMeta = { wait: { kind: 'attention', nodeId: 'implement-decision-wait', form: 'message', pauseId: 'occ', waitingSince: '2026-12-01T10:25:00.000Z' } };

// A project with the installed release `test`, the stand-in Archon and a task script whose `show DH-1 --json` names
// codex:a as the coordinator in force, as test/run-retire.test.mjs builds its release case.
describe('hb run --park', () => {
  const root = fs.mkdtempSync(path.join(TEST_TMP, 'run-park-'));
  const home = path.join(root, 'home');
  const p = path.join(root, 'project');
  const STATE = path.join(root, 'state');
  const plat = `${process.platform}-${process.arch}`;
  placeStandIn(path.join(home, '.dev-harness/tools/archon/0.14.0', path.basename(process.execPath)), { source: nodeProgram() });
  const rel = path.join(p, '.harness/releases/test');
  fs.mkdirSync(rel, { recursive: true });
  fs.mkdirSync(STATE, { recursive: true });
  spawnSync('git', ['init', '-q', '-b', 'main', p], { windowsHide: true });
  const gates = { 'hornbook-task': ['x'] };
  writeWorkflows(rel, gates);
  installWorkflows(p, rel);
  const tools = { archon: { version: '0.14.0', bin: { [plat]: path.basename(process.execPath) } } };
  const lockFingerprint = writeLock(rel, tools);
  const content = releaseContent(rel);
  fs.writeFileSync(path.join(p, '.harness/active.json'), JSON.stringify({ release: 'test', content, lockFingerprint, builder: builderIdentity() }));
  fs.writeFileSync(path.join(p, '.harness/ledger.json'), JSON.stringify({ release: 'test', files: ledgerFiles(rel), preexisting: {}, reused: {} }));
  fs.writeFileSync(path.join(rel, 'release.json'), JSON.stringify({ id: 'test', content, lockFingerprint, skills: {}, gates, tools }));
  fs.mkdirSync(path.join(p, '.harness/bin'), { recursive: true });
  fs.writeFileSync(path.join(p, '.harness/bin/task.mjs'), `
    const [cmd, id] = process.argv.slice(2);
    if (cmd === 'show' && id === 'DH-1') console.log(JSON.stringify({ id, roles: { coordinator: { holder: 'codex:a', actors: ['codex:a'] } } }));
    else { console.error('no task ' + id); process.exit(1); }
  `);
  spawnSync('git', ['add', '-f', '.harness/active.json', '.harness/ledger.json'], { cwd: p, windowsHide: true });
  spawnSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'release'], { cwd: p, windowsHide: true });
  const row = (id, status) => ({ id, workflow_name: 'hornbook-task', status, user_message: 'Backlog task DH-1 (version x)', metadata: {}, nodes: [] });
  publishStandInState(fs, STATE, { runs: [row(A, 'paused'), row(B, 'running')] });
  fs.writeFileSync(path.join(STATE, 'home.log'), '');
  const shim = path.join(root, 'shim.cjs');
  fs.writeFileSync(shim, standInSource({ STATE, PIPE: path.join(root, 'ipc'), UUID: A, HELLO_GRANDCHILD: '' }));
  const env = { ...process.env, HB_PROC_ROOT: TEST_TMP, HB_PROC_START: '1', HB_HOME: home, NODE_OPTIONS: `--require="${shim.replaceAll('\\', '/')}"` };
  delete env.HB_ACTOR;
  const park = (id, as) => spawnSync(process.execPath, [path.join(ROOT, 'bin/hb.mjs'), 'run', '--park', id, '--reason', 'wait for owner', '--as', as, '--project', p],
    { encoding: 'utf8', windowsHide: true, env });
  const file = path.join(p, '.harness/run-parks.jsonl');
  const hbLines = (r) => r.stderr.split('\n').filter((l) => l.startsWith('hb:'));

  test('park refuses a run that is not paused or an actor that may not park', () => {
    for (const [id, as, cause] of [[B, 'codex:a', /is running, not paused/], [C, 'codex:a', /is not one of this project's runs/], [A, 'claude:x', /claude:x may not park run .*coordinator of DH-1 \(codex:a\)/]]) {
      const r = park(id, as);
      assert.equal(r.status, 1, r.stdout);
      const lines = hbLines(r);
      assert.equal(lines.length, 1, r.stderr);
      assert.match(lines[0], cause);
      assert.equal(fs.existsSync(file), false, 'nothing is written');
    }
  });

  test('park records a paused run without touching Archon', () => {
    const r = park(A, 'codex:a');
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, new RegExp(`^hb: run ${A} parked by codex:a at \\d{4}-\\d\\d-\\d\\dT[\\d:.]+Z: wait for owner$`, 'm'));
    const lines = fs.readFileSync(file, 'utf8').trim().split('\n');
    assert.equal(lines.length, 1, 'exactly one line');
    const line = JSON.parse(lines[0]);
    assert.deepEqual([line.run, line.by, line.reason], [A, 'codex:a', 'wait for owner']);
    const calls = fs.readFileSync(path.join(STATE, 'homes.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l).argv);
    assert.ok(calls.length > 0, 'the stand-in recorded the run-list read');
    for (const argv of calls) assert.ok(!argv.some((a) => ['resume', 'cancel', 'abandon', 'approve', 'reject'].includes(a)), JSON.stringify(argv));
  });
});

// watchAll over fixture reads in order (the last one repeats), a sleep that returns at once and a fixed clock.
async function watching({ reads, waits = [{ items: [], unavailable: {} }], parks, maxMinutes = 0.2 }) {
  const lines = [];
  let n = 0, w = 0, k = 0;
  const code = await watchAll('/nowhere', {
    actor: 'claude:coord', maxMinutes, everySeconds: 6, say: (l) => lines.push(l), sleep: async () => {}, now: () => NOW,
    read: () => reads[Math.min(n++, reads.length - 1)], waiting: () => waits[Math.min(w++, waits.length - 1)],
    parks: typeof parks === 'function' ? parks : () => parks[Math.min(k++, parks.length - 1)],
  });
  return { code, lines };
}
const inFlight = (id, state) => ({ id, workflow: 'hornbook-task', task: 'DH-1', state, next: `hb run --check ${id} --as <you>` });
const parked = (id, by, at = NOW) => ({ parks: new Map([[id, { by, reason: 'wait for owner', at }]]), unavailable: [] });

test('a parked run passes on and the watch ends settled', async () => {
  const { code, lines } = await watching({
    reads: [{ runs: [inFlight(A, 'paused'), inFlight(B, 'running')] }, { runs: [inFlight(A, 'paused'), inFlight(B, 'completed')] }],
    parks: [parked(A, 'codex:a', '2026-12-01T10:00:00.000Z'), parked(A, 'claude:b', '2026-12-01T10:29:00.000Z')],
  });
  assert.equal(code, 0);
  const parkLines = lines.filter((l) => l.startsWith('PARKED:'));
  assert.deepEqual(parkLines, [
    `PARKED: run ${A} hornbook-task DH-1 by codex:a since 2026-12-01T10:00:00.000Z: wait for owner`,
    `PARKED: run ${A} hornbook-task DH-1 by claude:b since 2026-12-01T10:29:00.000Z: wait for owner`,
  ]);
  assert.equal(lines.at(-1), 'RESULT: settled 1 parked');
});

test('a parked decision wait still needs the coordinator', async () => {
  const r = { id: A, workflow_name: 'hornbook-task', status: 'paused', user_message: 'Backlog task DH-1 (version x)' };
  const row = activeRow(r, NOW, { get: () => ({ metadata: waitMeta }) });
  const items = waitingItemsOf({ decisions: [{ r, row }] });
  const { code, lines } = await watching({ reads: [{ runs: [inFlight(A, 'paused at a decision')] }], waits: [{ items, unavailable: {} }], parks: [parked(A, 'codex:a')] });
  assert.equal(code, 0);
  const pendingLine = lines.find((l) => l.startsWith('PENDING:'));
  assert.ok(pendingLine.endsWith(' (parked by codex:a: wait for owner)'), pendingLine);
  assert.equal(lines.at(-1), `RESULT: needs-coordinator ${A}`);
});

test('a malformed park line is not a park', async () => {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'park-file-'));
  fs.mkdirSync(path.join(dir, '.harness'));
  assert.deepEqual(readParks(dir), { parks: new Map(), unavailable: [] }, 'a missing file means no parks');
  fs.writeFileSync(path.join(dir, '.harness/run-parks.jsonl'), `{"run":"${A}","by":"codex:a","reason":"wait for owner"\n${JSON.stringify({ run: B, by: 'codex:a', reason: 'later', at: NOW })}\n`);
  const read = readParks(dir);
  assert.deepEqual([...read.parks.keys()], [B]);
  assert.deepEqual(read.unavailable, ['run-parks.jsonl line 1 is not a park; skipped']);
  // The watch names it once, and the run it might name stays in flight.
  const { lines } = await watching({ reads: [{ runs: [inFlight(A, 'paused')] }], parks: () => readParks(dir) });
  assert.equal(lines.filter((l) => l === 'unavailable: run-parks.jsonl line 1 is not a park; skipped').length, 1);
  assert.ok(!lines.some((l) => l.startsWith('PARKED:')), lines.join('\n'));
  assert.equal(lines.at(-1), `RESULT: active ${A}`);
});

// A project whose task script answers list, show <id> --json and the brief, as test/run-retire.test.mjs builds it.
function taskProject(stages) {
  const { project } = snapshot('run-park brief project', makeProject);
  fs.mkdirSync(path.join(project, '.harness/bin'), { recursive: true });
  fs.writeFileSync(path.join(project, '.harness/bin/task.mjs'), `
    const stages = ${JSON.stringify(stages)};
    const [cmd, id] = process.argv.slice(2);
    if (cmd === 'show') console.log(JSON.stringify({ id, derived: { stage: stages[id] } }));
    else if (cmd === 'list') console.log(JSON.stringify({ tasks: Object.entries(stages).map(([id, stage]) => ({ id, stage })) }));
    else console.log(JSON.stringify({ text: 'backlog', runs: [], next: [], claims: [], delegations: [] }));
  `);
  return project;
}

test('brief shows who parked a decision wait and why', () => {
  const project = taskProject({ 'DH-1': 'IMPLEMENTING' });
  const rows = [{ id: A, workflow_name: 'hornbook-task', user_message: 'Backlog task DH-1 - do it', status: 'paused', started_at: NOW, metadata: waitMeta }];
  recordPark(project, { runId: A, actor: 'codex:a', reason: 'wait for owner', runs: rows, coordinators: ['codex:a'], now: () => NOW });
  const result = brief(project, { fetch: false, now: NOW, archon: { runs: () => ({ runs: rows }), get: () => { throw new Error('connect ECONNREFUSED'); } } });
  assert.equal(result.runs.active[0].decision, true);
  const line = briefText(result, NOW).split('\n').find((l) => l.startsWith(`  ${A.slice(0, 8)} `));
  assert.match(line, / decision: /);
  assert.ok(line.endsWith(' waiting 5m parked by codex:a: wait for owner'), line);
});
