// DH-1354 (GitHub issue #110): the groom, weighing and build runs hb deliver starts run under the detached supervisor
// hb run uses, so ending hb deliver ends only its wait. The supervisor and the wait are injected; no process is started.
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { after, test } from 'node:test';
import { removeFolder } from './remove-folder.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { placeStandIn, requireShim } from './stand-in-binary.mjs';
import { nodeProgram } from './runtime-fakes.cjs';
import * as delivery from '../src/deliver.mjs';
import { withArchonHome } from '../src/archon-home.mjs';
import { journals } from '../src/integrate.mjs';
import { waitRun } from '../src/run-wait.mjs';
import { storeDir, writeJson } from '../src/util.mjs';

const ACTOR = 'codex:worker';
const dirs = [];
after(() => { for (const dir of dirs) removeFolder(dir); });
const project = () => {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'deliver-supervised-'));
  dirs.push(dir);
  fs.mkdirSync(path.join(dir, '.git'));
  return dir;
};

// One claimed IMPLEMENTING task's delivery over fixtures; `extra` replaces any part.
function parts(extra = {}) {
  const at = { stage: 'IMPLEMENTING' };
  const calls = { launch: [], resume: [] };
  const deps = {
    admission: 'the coordinator confirmed the instruction and the capacity', recordAdmission: () => {}, sayAdmission: () => {}, now: () => '2026-01-01T00:00:00.000Z',
    task: (_project, args) => {
      if (args[0] === 'show') return { ledger: 'l', version: 'v', meta: { coordinator: ACTOR, po: 'human:po', owner: 'human:owner' }, sections: { acceptance: 'criteria' } };
      if (args[0] === 'history') return { ledger: 'l', history: [] };
      return { ledger: 'l', version: 'v', stage: at.stage, fastLane: null, claim: { actor: { id: ACTOR } }, open: { task: [], code: [] }, children: [] };
    },
    runs: () => ({ runs: [], total: 0 }), readJournals: () => [], deliveryRuns: () => [], journal: () => [], continuation: () => null,
    readReceipt: () => { throw new Error('no receipt'); },
    // Nothing in these cases may cancel, continue or hand off a run.
    continueRun: () => assert.fail('no run is continued'), handoff: () => assert.fail('no run is handed off'),
    ...extra,
  };
  const { launch, resume } = deps;
  if (launch) deps.launch = async (...args) => { calls.launch.push(args[1]); return launch(...args); };
  if (resume) deps.resume = async (...args) => { calls.resume.push(args[1]); return resume(...args); };
  return { deps, calls };
}

test('starts the run detached and waits', async () => {
  assert.equal(typeof delivery.supervisedLaunch, 'function', 'hb deliver has a supervised launcher');
  const detached = [], waited = [], named = [];
  const result = { run: 'run-7', status: 'completed', verdict: 'passed', recorded: { delivery: { outcome: 'pushed' } } };
  const out = await delivery.supervisedLaunch('/p', 'hornbook-task', '', { task: 'DH-1', actor: ACTOR, profile: 'pro', namingMs: 300000, onNamed: (run) => named.push(run) }, {
    detach: async (project, workflow, message, opts) => { detached.push({ project, workflow, message, opts }); return { started: { run: 'run-7', workflow, status: 'running' } }; },
    wait: async (project, run, actor) => { waited.push([project, run, actor]); return result; },
    say: () => {},
  });
  assert.equal(detached.length, 1);
  const { opts, workflow } = detached[0];
  assert.equal(workflow, 'hornbook-task');
  assert.deepEqual([opts.task, opts.actor, opts.profile, opts.reserved], ['DH-1', ACTOR, 'pro', true]);
  assert.deepEqual(named, ['run-7']);
  assert.deepEqual(waited, [['/p', 'run-7', ACTOR]]);
  assert.equal(out, result);
});

test('no work, a held launch and an unconfirmed launch', async () => {
  assert.equal(typeof delivery.supervisedLaunch, 'function', 'hb deliver has a supervised launcher');
  const launch = (answer) => delivery.supervisedLaunch('/p', 'hornbook-groom', '', { task: 'DH-1', actor: ACTOR, onNamed: () => assert.fail('nothing is named') }, {
    detach: async () => answer, wait: () => assert.fail('nothing is waited for'), say: () => assert.fail('nothing is said'),
  });
  const noWork = { verdict: 'no-work', message: 'nothing to groom' };
  assert.equal(await launch({ noWork }), noWork, 'no work is returned unwrapped, as the in-process launcher returns it');
  await assert.rejects(launch({ error: 'delivery lock held by process 1', deferred: true }), (e) => e.launchDeferred === true && /delivery lock held/.test(e.message));
  await assert.rejects(launch({ error: 'Archon exited before naming a run' }), (e) => !e.launchDeferred && /Archon exited/.test(e.message));
});

test('notice', async () => {
  assert.equal(typeof delivery.supervisedLaunch, 'function', 'hb deliver has a supervised launcher');
  const said = [];
  const opts = { task: 'DH-1', actor: ACTOR, onNamed: () => {} };
  let n = 0;
  const seams = {
    detach: async () => ({ started: { run: `run-${++n}` } }),
    wait: async (_project, run) => ({ run, verdict: 'passed' }),
    say: (line) => said.push(line),
  };
  await delivery.supervisedLaunch('/p', 'hornbook-task', '', opts, seams);
  assert.equal(said.length, 1, 'one line per launch');
  assert.match(said[0], /run-1/);
  assert.match(said[0], /keeps going/);
  assert.ok(said[0].includes(`hb deliver DH-1 --as ${ACTOR}`), said[0]);
  assert.ok(said[0].includes(`hb run --wait run-1 --as ${ACTOR}`), said[0]);
  await delivery.supervisedLaunch('/p', 'hornbook-adjudicate', '', opts, seams);
  assert.equal(said.length, 2);
  assert.match(said[1], /run-2/);
});

test('interrupted wait', async () => {
  // waitRun's answer to a signal: the run is still active and nothing was recorded or cancelled.
  const signalled = { run: 'run-9', status: 'running', verdict: 'interrupted', signal: 'SIGTERM', exitCode: 143, problems: [], recorded: null,
    message: `hb: SIGTERM received; run run-9 is running and keeps going; nothing cancelled; wait again with: hb run --wait run-9 --as ${ACTOR}` };
  const { deps, calls } = parts({ launch: async () => signalled });
  const result = await delivery.deliver(project(), 'DH-1', ACTOR, deps);
  assert.equal(result.outcome, 'blocked', JSON.stringify(result));
  assert.match(result.reason, /run-9/);
  assert.match(result.reason, new RegExp(`hb run --wait run-9 --as ${ACTOR}`));
  assert.doesNotMatch(result.reason, /did not produce a reviewed task/);
  assert.deepEqual(calls.launch, ['hornbook-task']);

  // A run checkRun settled as interrupted (stopped from outside, interrupted: true) has ended: it is no wait.
  const settled = { run: 'run-10', status: 'failed', verdict: 'interrupted', interrupted: true, exitCode: 1, problems: [], recorded: null, message: 'stopped from outside' };
  const again = parts({ launch: async () => settled });
  const ended = await delivery.deliver(project(), 'DH-1', ACTOR, again.deps);
  assert.equal(ended.outcome, 'blocked');
  assert.match(ended.reason, /did not produce a reviewed task/);
  assert.doesNotMatch(ended.reason, /hb run --wait/);
});

// DH-3159: the wait on the landing is the real one, against an Archon that no longer holds its run.
test('a landing whose run no engine home knows stops the delivery with the command that closes it', async (t) => {
  const dir = project(), home = path.join(dir, 'home'), shim = path.join(dir, 'archon.cjs');
  const env = { HB_HOME: home, NODE_OPTIONS: requireShim(shim.replaceAll('\\', '/')) };
  const saved = Object.fromEntries(Object.keys(env).map((k) => [k, process.env[k]]));
  t.after(() => { for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k]; else process.env[k] = v; });
  Object.assign(process.env, env);
  const bin = placeStandIn(path.join(storeDir(), 'tools/archon/0.14.0/archon-stand-in.exe'), { source: nodeProgram() });
  fs.writeFileSync(shim, `if (/[\\\\/]tools[\\\\/]archon[\\\\/]/.test(process.execPath)) { require('fs').writeSync(1, JSON.stringify({ ok: false, runId: process.argv[3], error: 'not_found' })); process.exit(1); }`);
  writeJson(path.join(dir, '.hornbook/integration/landing-1.json'), { v: 1, run: 'landing-1', task: 'DH-1', actor: ACTOR, integration: 'main', phase: 'running' });
  const signals = new EventEmitter();
  const base = parts({
    readJournals: journals, launch: () => assert.fail('an unfinished landing starts nothing'),
    // Today's wait would poll for ever, so the test ends it when it goes to sleep.
    resume: (at, run, actor) => withArchonHome({ home: process.env.ARCHON_HOME, bin }, () => waitRun(at, run, actor, { signals, readMs: 30000, lineMs: 1, say: () => {}, onPause: () => signals.emit('SIGTERM') })),
  }).deps;
  const { task } = base;
  const result = await delivery.deliver(dir, 'DH-1', ACTOR, { ...base, task: (...args) => { const answer = task(...args); return answer.stage ? { ...answer, stage: 'VERIFY' } : answer; } });
  assert.equal(result.outcome, 'blocked', JSON.stringify(result));
  assert.match(result.reason, /no engine home knows run landing-1/);
  assert.ok(result.reason.includes(`hb run --check landing-1 --close --as ${ACTOR}`), result.reason);
  assert.equal(result.integration.exitCode, 1);
});

test('second call waits', async () => {
  const proof = { task: 'DH-1', branch: 'hb/hornbook-task-1', actor: ACTOR, release: 'r' };
  const row = { id: 'source-1', workflow_name: 'hornbook-task', status: 'running', user_message: 'Backlog task DH-1 (version v)' };
  const { deps, calls } = parts({
    runs: () => ({ runs: [row], total: 1 }),
    deliveryRuns: () => [{ run: 'source-1', workflow: 'hornbook-task', deliveryLaunch: proof }],
    launch: () => assert.fail('a delivery whose build is running launches no second one'),
    resume: async (_project, run) => ({ run, status: 'running', verdict: 'running', problems: [], recorded: null }),
  });
  const result = await delivery.deliver(project(), 'DH-1', ACTOR, deps);
  assert.equal(result.outcome, 'blocked', JSON.stringify(result));
  assert.match(result.reason, new RegExp(`source run source-1 is still running; finish it with hb run --wait source-1 --as ${ACTOR}`));
  assert.deepEqual(calls, { launch: [], resume: ['source-1'] });
});
