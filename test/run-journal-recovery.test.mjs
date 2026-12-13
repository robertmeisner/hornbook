import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { appendRunsLine, prepareRun, removeMessageFile } from '../src/archon.mjs';
import { readRunJournal } from '../components/backlog/lib/run-journal.mjs';
import { git, task, writeJsonFile } from './backlog-helpers.mjs';
import { deliverProject, supervisorEnded, writeDeliveryArchonShim } from './deliver-fixture.mjs';

const coordinator = 'claude:coord', actor = 'codex:w1', id = 'DH-1', workflow = 'hornbook-task';
const uuid = 'abcdef01-2345-4789-abcd-ef0123456789';
const preview = ['recover', 'run-journal', '--as', coordinator];
const apply = token => [...preview, '--expect-journal', token, '--confirm-reconciled', '--confirm-inactive-everywhere'];
const build = ['run', workflow, '--task', id, '--as', actor];
Object.assign(process.env, { HB_FETCH_WINDOW: '0', GIT_CONFIG_COUNT: '2', GIT_CONFIG_KEY_0: 'gc.auto', GIT_CONFIG_VALUE_0: '0',
  GIT_CONFIG_KEY_1: 'maintenance.auto', GIT_CONFIG_VALUE_1: 'false' });

function fixture(t) {
  const { project: p, root, home } = deliverProject();
  task(p, ['role-default', 'coordinator=' + coordinator, '--channel', 'fixture'], { as: 'human:robert' });
  const file = path.join(p, '.harness/runs.jsonl'), shim = path.join(root, 'shim.cjs');
  const launches = path.join(root, 'launches'), listing = path.join(root, 'listing');
  const detail = { id: uuid, workflow_name: workflow, user_message: 'Backlog task DH-1 (version fixture)', status: 'failed', transcript_path: path.join(root, 'logs', uuid + '.jsonl') };
  writeDeliveryArchonShim(shim, writeJsonFile(root, 'detail.json', detail), { launches, listing });
  for (const [k, v] of Object.entries({ HB_HOME: home, ARCHON_HOME: path.join(root, 'archon'), NODE_OPTIONS: `--require="${shim.replaceAll('\\', '/')}"` })) {
    const old = process.env[k];
    process.env[k] = v;
    t.after(() => { if (old === undefined) delete process.env[k]; else process.env[k] = old; });
  }
  const prefix = Buffer.concat([Buffer.from('{"note":"PRIVATE"}\n'), Buffer.alloc(466)]);
  fs.writeFileSync(file, prefix);
  const cli = (args, refusal) => {
    const r = spawnSync(process.execPath, [path.resolve(import.meta.dirname, '../bin/hb.mjs'), ...args], { cwd: p, encoding: 'utf8', windowsHide: true });
    const output = r.stderr + r.stdout;
    assert.doesNotMatch(output, /PRIVATE|\x00/);
    if (refusal) {
      assert.equal(r.status, 1, output);
      assert.match(output, refusal);
    } else assert.equal(r.status, 0, output);
    return r.stdout;
  };
  const recover = () => JSON.parse(cli(apply(JSON.parse(cli(preview)).token)));
  return { p, root, file, prefix, cli, recover, launches, detail };
}

test('fresh claim reaches one build and keeps both records around the gap', async t => {
  const { p, file, prefix, cli, recover, launches } = fixture(t);
  assert.match(task(p, ['next-step', id], { as: actor }), /hb recover run-journal/);
  recover();
  assert.deepEqual(fs.readFileSync(file), prefix);
  appendRunsLine(p, { note: 'later' });
  try { cli(build); } finally { if (fs.existsSync(launches)) await supervisorEnded(p); }
  assert.equal(fs.readFileSync(launches, 'utf8'), 'launch\n');
  assert.deepEqual(fs.readFileSync(file).subarray(0, prefix.length), prefix);
  assert.deepEqual(readRunJournal(p).slice(0, 2), [{ note: 'PRIVATE' }, { note: 'later' }]);
});

test('changed preview, wrong authority, missing confirmations and conflicting inventory refuse', t => {
  const { p, root, cli, file } = fixture(t);
  const { token, ranges } = JSON.parse(cli(preview));
  assert.equal(ranges[0].length, 466);
  cli(apply(token).map(v => v === coordinator ? actor : v), /coordinator/);
  for (const flag of apply(token).slice(-2)) cli(apply(token).filter(v => v !== flag), /confirm/);
  writeJsonFile(root, 'listing', { total: 1, runs: [{ id: uuid, workflow_name: workflow, status: 'paused' }] });
  cli(apply(token), /reconcile/i);
  writeJsonFile(root, 'listing', { total: 0, runs: [] });
  appendRunsLine(p, { note: 'later' });
  const before = fs.readFileSync(file);
  cli(apply(token), /stale/i);
  assert.throws(() => readRunJournal(p), /Damaged/);
  assert.deepEqual(fs.readFileSync(file), before);
});

test('reviewed bytes reject altered or copied acknowledgement, changed prefix and new damage', t => {
  const { p, file, prefix, recover } = fixture(t);
  const { acknowledgement } = recover();
  const saved = fs.readFileSync(acknowledgement);
  const blocked = () => {
    const before = fs.readFileSync(file);
    assert.throws(() => readRunJournal(p), /Damaged/);
    assert.deepEqual(fs.readFileSync(file), before);
  };
  fs.writeFileSync(acknowledgement, saved.toString().replace(coordinator, actor));
  blocked();
  fs.writeFileSync(acknowledgement, saved);
  fs.writeFileSync(file, Buffer.concat([prefix, Buffer.from('\nbad')]));
  blocked();
  fs.writeFileSync(file, '{}\n');
  assert.throws(() => readRunJournal(p), /reviewed prefix/);
  fs.writeFileSync(file, prefix.toString().replace('PRIVATE', 'CHANGED'));
  blocked();
  fs.writeFileSync(file, prefix);
  assert.equal(readRunJournal(p).length, 1);
  fs.renameSync(acknowledgement, acknowledgement + '.old');
  fs.copyFileSync(acknowledgement + '.old', acknowledgement);
  blocked();
});

test('later decision interprets and answers the exact pause', t => {
  const { p, root, cli, recover, detail } = fixture(t);
  recover();
  const art = path.join(root, 'artifacts/runs', uuid);
  const { version, meta } = task(p, ['show', id, '--json']);
  const item = 'coordinator: confirm the choice';
  const wait = { kind: 'attention', nodeId: 'implement-decision-wait', form: 'message', pauseId: 'occ-1', waitingSince: '2026-01-01T00:00:00.000Z' };
  writeJsonFile(root, 'detail.json', { ...detail, status: 'paused', metadata: { wait } });
  fs.mkdirSync(art, { recursive: true });
  writeJsonFile(art, 'provenance.json', { run: uuid, workflow, release: 'test', criteriaSnapshot: { id, version: version.slice(0, 12) } });
  writeJsonFile(art, 'task-context.json', { id, version });
  writeJsonFile(art, 'implement-stop.json', { coordinatorItems: [item], remaining: [item] });
  writeJsonFile(art, 'run-input.json', []);
  appendRunsLine(p, { run: uuid, workflow, verdict: 'paused', artifacts: art });
  cli(['task', 'interpret', id, '--run', uuid, '--question', item, '--done', 'Confirmed', '--as', meta.po ?? coordinator]);
  const result = JSON.parse(cli(['run', '--answer', uuid, '--as', actor]));
  assert.equal(result.run, uuid);
  assert.equal(result.decisionWait.occurrence, wait.pauseId);
  assert.match(fs.readFileSync(path.join(art, 'run-input.json'), 'utf8'), /confirm the choice.*Confirmed/);
});

test('prior launch without ID still blocks advice and direct build', t => {
  const { p, cli, recover, launches } = fixture(t);
  recover();
  const prep = prepareRun(p, workflow, '', { task: id, actor });
  removeMessageFile(prep.messageFile?.dir);
  assert.match(task(p, ['next-step', id], { as: actor }), /no run id/i);
  cli(build, /no run id/i);
  assert.ok(!fs.existsSync(launches));
});

test('local record writer, unbound intent and unknown stop cannot be confirmed away', t => {
  const { p, file, prefix, cli } = fixture(t);
  const { token } = JSON.parse(cli(preview));
  git(p, 'update-ref', 'refs/hb/record/' + uuid, 'HEAD');
  cli(apply(token), /active run recorder/);
  git(p, 'update-ref', '-d', 'refs/hb/record/' + uuid);
  for (const row of [
    { workflow, deliveryLaunch: { task: id, branch: 'pending' } },
    { run: uuid, stopped: 'limit' },
    { run: uuid, operatorStop: { reason: 'outcome_unknown', occurrence: 'one' }, verdict: 'blocked' },
  ]) {
    fs.writeFileSync(file, prefix);
    appendRunsLine(p, row);
    const before = fs.readFileSync(file);
    cli(preview, /Unresolved/);
    assert.deepEqual(fs.readFileSync(file), before);
  }
});
