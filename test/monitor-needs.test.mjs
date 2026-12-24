// DH-2338: the monitor reads the brief's decisions on its own 5-minute timer and adds one `needs` event for each decision
// that is new since its last good read, also across a restart. The loop runs in-process with an injected clock and a
// stand-in decisions reader; the default reader runs once against a stand-in task script that records how it was called.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import * as monitor from '../src/pump-monitor.mjs';
import { TEST_TMP } from './temp-root.mjs';

const MIN = 60000;
const T0 = Date.parse('2026-12-17T21:00:00.000Z');
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', windowsHide: true }).trim();

let n = 0;
function project() {
  const dir = path.join(TEST_TMP, `needs${n++}`);
  git(TEST_TMP, 'init', '-q', '-b', 'main', dir);
  git(dir, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'init');
  return dir;
}
const monitorFolder = (dir) => path.join(dir, '.hornbook', 'monitor');
const events = (dir) => {
  try { return fs.readFileSync(path.join(monitorFolder(dir), 'events.jsonl'), 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; }
};
const needs = (dir) => events(dir).filter((e) => e.kind === 'needs').map((e) => [e.task, e.state, e.detail]);

// Decisions as the brief lists them.
const approval = (task) => ({ task, kind: 'po-approval', text: 'no PO approval for the current version' });
const acceptance = (task) => ({ task, kind: 'acceptance', text: 'claude:owner accepts or rejects' });
const question = (task, q) => ({ task, kind: 'owner-question', text: `material: owner: ${q}` });

// A loop of `ticks` one-minute ticks with no pump and no runs, whose nth decisions read answers reads[n] (a function
// throws). The clock moves only in sleep, which also lets a background read settle. Its default starting state is kept,
// as the detached monitor's is. Resolves to the times each read was asked for.
async function loop(dir, reads, ticks, t0 = T0) {
  let t = t0;
  const asked = [];
  const io = {
    readStatus: monitor.readStatusFile, probe: async () => null, readInFlight: () => ({ runs: [], lane: [], unavailable: {} }),
    readDecisions: async (p, at) => {
      assert.equal(p, dir);
      const answer = reads[asked.push(at) - 1];
      return typeof answer === 'function' ? answer() : answer;
    },
  };
  await monitor.monitorLoop(dir, {
    io, ticks, now: () => t, hbCode: () => null, limits: { checkSeconds: 3600 }, log: () => {},
    sleep: async (ms) => { t += ms; await new Promise((r) => setImmediate(r)); },
  });
  return asked;
}

test('a chat hears when a task starts waiting on a person: one needs event for the new acceptance only', async () => {
  const dir = project();
  const asked = await loop(dir, [[approval('DH-1')], [approval('DH-1'), acceptance('DH-2')]], 7);
  assert.deepEqual(asked, [new Date(T0).toISOString(), new Date(T0 + 5 * MIN).toISOString()], 'one read every 5 minutes, at the tick time');
  assert.deepEqual(needs(dir), [['DH-2', 'acceptance', 'claude:owner accepts or rejects']]);
});

test('each new owner question, and each decision that comes back, is announced', async () => {
  const dir = project();
  await loop(dir, [
    [question('DH-3', 'A?'), approval('DH-4')],
    [question('DH-3', 'A?'), question('DH-3', 'B?')],
    [question('DH-3', 'A?'), question('DH-3', 'B?'), approval('DH-4')],
  ], 12);
  assert.deepEqual(needs(dir), [
    ['DH-3', 'owner-question', 'material: owner: B?'],
    ['DH-4', 'po-approval', 'no PO approval for the current version'],
  ]);
});

test('an unreadable decisions list is said once, raises no needs event and keeps the last good set', async () => {
  const dir = project();
  const boom = () => { throw new Error('task brief failed: boom\nmore'); };
  await loop(dir, [[approval('DH-1')], boom, boom, [approval('DH-1')]], 17);
  const said = events(dir).filter((e) => e.kind === 'unavailable').map((e) => [e.state, e.detail]);
  assert.deepEqual(said, [['failing', 'decisions: task brief failed: boom'], ['recovered', 'decisions']]);
  assert.deepEqual(needs(dir), [], 'the approval from before the failures is not announced again');
});

test('a decision that appears while the monitor restarts is still announced; nothing saved is a silent baseline', async () => {
  const dir = project();
  await loop(dir, [[approval('DH-1')]], 2);
  const saved = JSON.parse(fs.readFileSync(path.join(monitorFolder(dir), 'monitor.json'), 'utf8'));
  assert.equal(saved.reported?.decisions?.length, 1, 'the last good keys are saved');
  // The successor starts from the saved monitor.json, as a monitor started for a new release does.
  await loop(dir, [[approval('DH-1'), acceptance('DH-2')]], 2, T0 + 10 * MIN);
  assert.deepEqual(needs(dir), [['DH-2', 'acceptance', 'claude:owner accepts or rejects']]);

  const fresh = project();
  await loop(fresh, [[approval('DH-1'), acceptance('DH-2')]], 2);
  assert.deepEqual(needs(fresh), []);
});

// A project whose task script records its arguments and its HB_TASK_CACHE to `record`, then answers `body` with `code`,
// after writing `said` to its error output, or never ends when `hang`.
function scripted(body, code = 0, hang = false, said = '') {
  const dir = project();
  const record = path.join(TEST_TMP, `record${n++}.json`);
  fs.mkdirSync(path.join(dir, '.hornbook', 'bin'), { recursive: true });
  fs.writeFileSync(path.join(dir, '.hornbook', 'bin', 'task.mjs'), `import fs from 'node:fs';
fs.writeFileSync(${JSON.stringify(record)}, JSON.stringify({ argv: process.argv.slice(2), cache: process.env.HB_TASK_CACHE ?? null, project: process.env.HB_PROJECT ?? null }));
process.stdout.write(${JSON.stringify(body)});
process.stderr.write(${JSON.stringify(said)});
process.exitCode = ${code};
${hang ? 'setInterval(() => {}, 1000);' : ''}
`);
  return { dir, recorded: () => JSON.parse(fs.readFileSync(record, 'utf8')) };
}
const files = (dir) => execFileSync('git', ['ls-files', '--others', '--modified'], { cwd: dir, encoding: 'utf8', windowsHide: true });

test('the default reader asks the task script for the brief read-only and writes nothing in the project', async () => {
  const listed = [approval('DH-1')];
  const { dir, recorded } = scripted(JSON.stringify({ decisions: listed, claims: [] }));
  const before = files(dir);
  const at = new Date(T0).toISOString();
  const { readDecisions } = monitor;
  assert.equal(typeof readDecisions, 'function', 'the monitor has a default decisions reader');
  assert.deepEqual(await readDecisions(dir, at), listed);
  assert.deepEqual(recorded(), { argv: ['brief', '--json', '--no-fetch', '--now', at], cache: 'read', project: dir });
  assert.equal(files(dir), before);

  const failing = scripted('', 3);
  await assert.rejects(readDecisions(failing.dir, at), /task brief failed: exited 3/);
  await assert.rejects(readDecisions(scripted('{"claims":[]}').dir, at), /printed no decisions list/);
  // A task script that never ends is ended at the read's bound, so the next 5-minute read can start.
  await assert.rejects(readDecisions(scripted('', 0, true).dir, at, { timeout: 300 }), /task brief failed/);
});

// DH-2848: what the script says before its error is no reason.
test('a failed read gives the error of the task script, not a notice printed before it', async () => {
  const reason = (said) => monitor.readDecisions(scripted('', 1, false, said).dir, new Date(T0).toISOString()).then(() => assert.fail('expected a failure'), (e) => e.message);
  const reading = 'task: still reading the backlog from Git; the first time in a copy this can take minutes\n';
  assert.equal(await reason(`${reading}task: the ledger is broken\n`), 'task brief failed: task: the ledger is broken');
  assert.equal(await reason('task: the ledger is broken\nmore\n'), 'task brief failed: task: the ledger is broken');
  assert.equal(await reason(reading), 'task brief failed: exited 1');
});
