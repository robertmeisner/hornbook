import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { answerRun } from '../src/run-answer.mjs';
import { prepareRecovery } from '../src/run-resume.mjs';
import { prepareRun } from '../src/run-prepare.mjs';
import { removeMessageFile } from '../src/run-preflight.mjs';
import { recoverRun } from '../src/detach.mjs';
import { quotaProject } from './quota-failover-fixture.mjs';
import { deliver } from '../src/deliver.mjs';
import { git, run, task, writeJsonFile } from './backlog-helpers.mjs';
import { deliverProject, supervisorEnded, writeDeliveryArchonShim } from './deliver-fixture.mjs';

const id = 'DH-1', actor = 'codex:w1', workflow = 'hornbook-task', branch = 'hb/task/DH-1';
const uuid = 'abcdef01-2345-4789-abcd-ef0123456789';
const damage = /runs\.jsonl.*line 2.*coordinator/i;
Object.assign(process.env, { HB_FETCH_WINDOW: '0', GIT_CONFIG_COUNT: '2', GIT_CONFIG_KEY_0: 'gc.auto', GIT_CONFIG_VALUE_0: '0',
  GIT_CONFIG_KEY_1: 'maintenance.auto', GIT_CONFIG_VALUE_1: 'false' });

function fixture(t) {
  const { project: p, root, home } = deliverProject();
  const file = path.join(p, '.harness/runs.jsonl'), shim = path.join(root, 'shim.cjs');
  const launches = path.join(root, 'launches');
  const detail = { id: uuid, workflow_name: workflow, status: 'failed', transcript_path: path.join(root, 'logs', uuid + '.jsonl') };
  writeDeliveryArchonShim(shim, writeJsonFile(root, 'detail.json', detail), { launches });
  const env = { HB_HOME: home, ARCHON_HOME: path.join(root, 'archon'), NODE_OPTIONS: `--require="${shim.replaceAll('\\', '/')}"` };
  for (const [k, v] of Object.entries(env)) {
    const old = process.env[k];
    process.env[k] = v;
    t.after(() => { if (old === undefined) delete process.env[k]; else process.env[k] = old; });
  }
  const start = () => {
    const prep = prepareRun(p, workflow, '', { task: id, actor });
    removeMessageFile(prep.messageFile?.dir);
    return prep;
  };
  const art = path.join(root, 'artifacts/runs', uuid);
  fs.mkdirSync(art, { recursive: true });
  return { p, root, file, art, detail, start, launches };
}

test('safe advice locates zero tails, interior damage and torn private input', async (t) => {
  const { p, file } = fixture(t);
  const zeros = Buffer.alloc(466);
  for (const tail of [zeros, Buffer.concat([zeros, Buffer.from('\n{}\n')]), Buffer.from('PRIVATE_SENTINEL'), Buffer.from([123,34,255,34,58,49,125])]) {
    const bytes = Buffer.concat([Buffer.from('{}\n'), tail]);
    fs.writeFileSync(file, bytes);
    const advice = run(p, ['next-step', id], { as: actor });
    for (const output of [advice.stdout + advice.stderr, JSON.stringify(await deliver(p, id, actor))]) {
      assert.doesNotMatch(output, /PRIVATE_SENTINEL|\x00|\\u0000|Unexpected token/);
      assert.match(output, damage);
    }
    assert.deepEqual(fs.readFileSync(file), bytes);
  }
});

test('before refresh a torn launch blocks managed build, pump fallback and post-release refresh', async (t) => {
  const { p, file, launches } = fixture(t);
  const ledger = path.join(p, '.harness/ledger.json'), original = fs.readFileSync(ledger);
  writeJsonFile(p, '.harness/ledger.json', { release: 'old', files: {} });
  git(p, 'commit', '-qam', 'old release');
  git(p, 'branch', branch);
  fs.writeFileSync(ledger, original);
  git(p, 'commit', '-qam', 'activate test');
  git(p, 'push', '-q', 'origin', 'main', branch);
  const tips = () => [git(p, 'rev-parse', branch), git(p, 'ls-remote', 'origin', 'refs/heads/' + branch)];
  const before = tips();
  fs.writeFileSync(file, '{}\n{"deliveryLaunch":');
  const build = spawnSync(process.execPath, [path.resolve(import.meta.dirname, '../bin/hb.mjs'), 'run', workflow, '--task', id, '--as', actor, '--project', p], { encoding: 'utf8', windowsHide: true });
  if (fs.existsSync(launches)) await supervisorEnded(p);
  assert.deepEqual(tips(), before);
  assert.match(build.stderr + build.stdout, damage);
  for (const as of [actor, 'claude:coord']) {
    const refresh = run(p, ['refresh', id, '--json'], { as });
    assert.deepEqual(tips(), before);
    assert.match(refresh.stderr + refresh.stdout, damage);
  }
  assert.ok(!fs.existsSync(launches));
});

test('unbound launch keeps next-step and a second managed launch blocked', (t) => {
  const { p, file, start } = fixture(t);
  start();
  const before = fs.readFileSync(file);
  assert.match(task(p, ['next-step', id], { as: actor }), /no run id/i);
  assert.throws(start, /no run id/i);
  assert.deepEqual(fs.readFileSync(file), before);
});

test('stopped run refuses resume and adoption before an attempt', async (t) => {
  const { p, file, root, art, detail, start } = fixture(t);
  const { deliveryLaunch, message } = start();
  const { branch, baseline, claimBaseline, version, release } = deliveryLaunch;
  const wt = path.join(root, 'wt');
  git(p, 'worktree', 'add', '-q', '-b', branch, wt, baseline);
  writeJsonFile(root, 'detail.json', { ...detail, working_path: wt, user_message: message, checkout_baseline: { commit: baseline }, nodes: [{ nodeId: 'implement', state: 'failed' }] });
  writeJsonFile(art, 'provenance.json', { run: uuid, workflow, task: message, branch, baseline, claimBaseline, release, criteriaSnapshot: { id, version } });
  fs.appendFileSync(file, JSON.stringify({ run: uuid, workflow, deliveryLaunch }) + '\n');
  const prepare = mode => prepareRecovery(p, { mode, runId: uuid, actor });
  for (const mode of ['resume', 'adopt']) prepare(mode);
  fs.appendFileSync(file, '{');
  const before = fs.readFileSync(file);
  for (const mode of ['resume', 'adopt']) await assert.rejects(recoverRun(p, { mode, runId: uuid, actor }), /runs\.jsonl.*line 3/);
  assert.deepEqual(fs.readFileSync(file), before);
});

test('paused answer keeps files untouched after a recorded decision', async (t) => {
  const { p, art, detail, file } = fixture(t);
  const { version, meta } = task(p, ['show', id, '--json']);
  const item = 'coordinator: confirm the choice';
  writeJsonFile(art, 'provenance.json', { run: uuid, workflow, release: 'test', criteriaSnapshot: { id, version: version.slice(0, 12) } });
  writeJsonFile(art, 'task-context.json', { id, version });
  writeJsonFile(art, 'implement-stop.json', { coordinatorItems: [item], remaining: [item] });
  writeJsonFile(art, 'run-input.json', []);
  fs.writeFileSync(file, JSON.stringify({ run: uuid, workflow, verdict: 'paused', artifacts: art }));
  const interpret = ['interpret', id, '--run', uuid, '--question', item, '--done', 'Confirmed'];
  const as = meta.po ?? 'claude:coord';
  fs.appendFileSync(file, '\nPRIVATE_SENTINEL');
  const refusal = task(p, interpret, { as, fail: true });
  assert.match(refusal, damage);
  assert.doesNotMatch(refusal, /PRIVATE_SENTINEL/);
  fs.writeFileSync(file, JSON.stringify({ run: uuid, workflow, verdict: 'paused', artifacts: art }));
  task(p, interpret, { as });
  fs.appendFileSync(file, '\n{');
  const snapshot = () => fs.readdirSync(art).map(name => [name, fs.readFileSync(path.join(art, name))]);
  const before = snapshot();
  const wait = { kind: 'attention', nodeId: 'implement-decision-wait', form: 'message', pauseId: 'occ-1', waitingSince: '2026-01-01T00:00:00.000Z' };
  let called = false;
  await assert.rejects(answerRun(p, uuid, actor, { bin: 'fake-archon', read: () => ({ ...detail, status: 'paused', metadata: { wait } }),
    exec: () => { called = true; throw Error('unexpected answer'); } }), damage);
  assert.equal(called, false);
  assert.deepEqual(snapshot(), before);
});

test('quota handoff refuses damage before custody or settlement changes the stopped build', () => {
  const q = quotaProject();
  q.env.ARCHON_HOME = path.join(q.root, 'archon');
  const source = q.failedBuild();
  const file = path.join(q.p, '.harness/runs.jsonl');
  const { claim, version } = task(q.p, ['status', id, '--json']);
  const [row] = q.journal();
  Object.assign(row.deliveryLaunch, { actor, version, claimBaseline: claim.baseline, claimReceipt: claim.receipt, taskBranch: branch, baseline: q.origin() });
  fs.writeFileSync(file, JSON.stringify(row) + '\n');
  const check = q.hb('run', '--check', source.run, '--as', actor, '--json');
  assert.match(check.out?.recorded?.held ?? '', /held in hb custody/, check.stderr + check.stdout);
  fs.appendFileSync(file, '{"torn":');
  const bytes = fs.readFileSync(file), before = q.snapshot(source);
  const result = q.hb('run', '--handoff', source.run, '--as', actor);
  assert.deepEqual(q.snapshot(source), before);
  assert.deepEqual(fs.readFileSync(file), bytes);
  assert.match(result.stderr + result.stdout, /runs\.jsonl.*line \d+.*coordinator/i);
});

test('READY delivery waits for a launch ID before claiming or moving the branch', async (t) => {
  const { p, start } = fixture(t);
  start();
  task(p, ['release', id, '--reason', 'reapprove'], { as: actor });
  task(p, ['ready', id, '--channel', 'approved'], { as: 'human:robert' });
  git(p, 'commit', '--allow-empty', '-qm', 'advance integration');
  git(p, 'push', '-q', 'origin', 'main');
  const state = () => {
    const { stage, claim } = task(p, ['status', id, '--json']);
    return { stage, claim, tip: git(p, 'ls-remote', 'origin', 'refs/heads/' + branch) };
  };
  const before = state(), waits = [];
  assert.equal(before.stage, 'READY');
  const result = await deliver(p, id, 'claude:coord', { bindingMs: 1, pause: async ms => waits.push(ms) });
  assert.match(result.reason, /no run id/i);
  assert.deepEqual(state(), before);
  assert.deepEqual(waits, [1]);
});
