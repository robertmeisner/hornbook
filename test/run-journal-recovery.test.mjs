import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { parseArgs } from 'node:util';
import { prepareRun } from '../src/run-prepare.mjs';
import { removeMessageFile } from '../src/run-preflight.mjs';
import { appendRunsLine } from '../src/verdict-recording.mjs';
import { recoverRunJournal } from '../src/run-journal-recovery.mjs';
import { readRunJournal } from '../components/backlog/lib/run-journal.mjs';
import { advance, git, task, writeJsonFile } from './backlog-helpers.mjs';
import { hourAgo, playLaterProgram } from './later-program.mjs';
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
  // The shim prints JSON, so use forward slashes to keep the printed log separator literal.
  const detail = { id: uuid, workflow_name: workflow, user_message: 'Backlog task DH-1 (version fixture)', status: 'failed', transcript_path: path.join(root, 'logs', uuid + '.jsonl').replaceAll('\\', '/') };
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
  // The same review called in this process, with the arguments and the printed JSON of cli: the variants differ only in the rule.
  const review = (args, refusal) => {
    const { values } = parseArgs({ args: args.slice(2), options: { as: { type: 'string' }, 'expect-journal': { type: 'string' },
      'confirm-reconciled': { type: 'boolean' }, 'confirm-inactive-everywhere': { type: 'boolean' } } });
    let output, error;
    try { output = JSON.stringify(recoverRunJournal(p, values)); } catch (err) { error = err; }
    assert.doesNotMatch(output ?? String(error), /PRIVATE|\x00|\\u0000/);
    if (refusal) assert.match(String(error), refusal, output);
    else assert.ifError(error);
    return output;
  };
  const recover = (run = review) => JSON.parse(run(apply(JSON.parse(run(preview)).token)));
  return { p, root, file, prefix, cli, review, recover, launches, detail };
}

test('fresh claim reaches one build and keeps both records around the gap', async t => {
  const { p, file, prefix, cli, recover, launches } = fixture(t);
  assert.match(task(p, ['next-step', id], { as: actor }), /hb recover run-journal/);
  recover(cli);
  assert.deepEqual(fs.readFileSync(file), prefix);
  appendRunsLine(p, { note: 'later' });
  try { cli(build); } finally { if (fs.existsSync(launches)) await supervisorEnded(p); }
  assert.equal(fs.readFileSync(launches, 'utf8'), 'launch\n');
  assert.deepEqual(fs.readFileSync(file).subarray(0, prefix.length), prefix);
  const journal = readRunJournal(p);
  assert.deepEqual(journal.filter(row => row.launch && row.run).map(row => row.run), [uuid]);
  assert.deepEqual(journal.slice(0, 2), [{ note: 'PRIVATE' }, { note: 'later' }]);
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
  const { p, file, prefix, review } = fixture(t);
  const { token } = JSON.parse(review(preview));
  git(p, 'update-ref', 'refs/hb/record/' + uuid, 'HEAD');
  review(apply(token), /active run recorder/);
  git(p, 'update-ref', '-d', 'refs/hb/record/' + uuid);
  for (const row of [
    { workflow, deliveryLaunch: { task: id, branch: 'pending' } },
    { run: uuid, stopped: 'limit' },
    { run: uuid, operatorStop: { reason: 'outcome_unknown', occurrence: 'one' }, verdict: 'blocked' },
  ]) {
    fs.writeFileSync(file, prefix);
    appendRunsLine(p, row);
    const before = fs.readFileSync(file);
    review(preview, /Unresolved/);
    assert.deepEqual(fs.readFileSync(file), before);
  }
});

test('Archon operator stops require resolution of the same occurrence', t => {
  const { p, root, review } = fixture(t);
  const { token } = JSON.parse(review(preview));
  const run = { id: uuid, workflow_name: 'hornbook-groom', status: 'failed',
    completed_at: '2026-01-02T00:00:00Z', metadata: { stop_reason: { reason: 'outcome_unknown' } } };
  writeJsonFile(root, 'listing', { total: 1, runs: [run] });
  review(apply(token), /operator stop/i);
  const occurrence = JSON.stringify([run.completed_at, null]);
  appendRunsLine(p, { run: uuid, workflow: run.workflow_name, operatorStop: { reason: 'outcome_unknown', occurrence } });
  appendRunsLine(p, { run: uuid, occurrence, operatorStopResolution: 'abandoned' });
  review(preview, /operator stop/i);
  writeJsonFile(root, 'listing', { total: 1, runs: [{ ...run, status: 'completed', metadata: {} }] });
  review(preview, /operator stop/i);
  const cancelled = { ...run, status: 'cancelled', metadata: {} };
  writeJsonFile(root, 'listing', { total: 1, runs: [cancelled] });
  const reviewed = JSON.parse(review(preview)).token;
  writeJsonFile(root, 'listing', { total: 1, runs: [run] });
  review(apply(reviewed), /operator stop/i);
  writeJsonFile(root, 'listing', { total: 1, runs: [cancelled] });
  review(apply(reviewed));
  run.completed_at = '2026-01-03T00:00:00Z';
  writeJsonFile(root, 'listing', { total: 1, runs: [run] });
  review(preview, /operator stop/i);
});

test('invalid UTF-8 cannot resolve an intact stop', t => {
  const { p, file, review } = fixture(t);
  appendRunsLine(p, { run: uuid, operatorStop: { reason: 'outcome_unknown', occurrence: 'one' } });
  fs.appendFileSync(file, Buffer.concat([Buffer.from(`{"run":"${uuid}","occurrence":"one","operatorStopResolution":"resumed","note":"`),
    Buffer.from([255]), Buffer.from('"}\n')]));
  review(preview, /operator stop/i);
});

test('quota handoff waits for a matching successor or proof of no start', t => {
  const { p, review } = fixture(t);
  const handoff = { intent: 'attempt', occurrence: 'failed:1', state: 'intent' };
  appendRunsLine(p, { run: uuid, quotaHandoff: handoff });
  review(preview, /handoff/i);
  appendRunsLine(p, { run: uuid, quotaHandoff: { ...handoff, state: 'held', noStart: true } });
  review(preview);
  handoff.intent = 'retry';
  appendRunsLine(p, { run: uuid, quotaHandoff: handoff });
  appendRunsLine(p, { run: 'next', quotaSource: { run: uuid, intent: 'retry', occurrence: handoff.occurrence } });
  review(preview, /handoff/i);
  appendRunsLine(p, { run: 'next', verdict: 'passed', at: '2026-01-02' });
  review(preview);
});

test('delivery reservations and unbound integration journals exclude recovery', t => {
  const { p, review } = fixture(t);
  const { token } = JSON.parse(review(preview));
  for (const name of ['delivery-DH-1.lock', 'delivery-landing.lock']) {
    const lock = path.join(p, '.git/hb', name);
    fs.writeFileSync(lock, 'held');
    review(apply(token), /reservation/i);
    fs.unlinkSync(lock);
  }
  fs.mkdirSync(path.join(p, '.harness/integration'), { recursive: true });
  writeJsonFile(p, '.harness/integration/pending.json', { v: 1, phase: 'launching', launch: 'pending', run: null });
  review(apply(token), /integration/i);
});

test('foreground integration log agrees with the completed journal and inventory', t => {
  const { p, root, review, recover } = fixture(t);
  const workflow = 'hornbook-integrate', message = 'DH-1 integration';
  fs.mkdirSync(path.join(p, '.harness/integration'), { recursive: true });
  writeJsonFile(p, '.harness/integration/' + uuid + '.json', { v: 1, phase: 'done', launch: 'bound', run: uuid, workflow, message });
  appendRunsLine(p, { run: uuid, workflow, verdict: 'passed', at: '2026-01-02' });
  writeJsonFile(root, 'listing', { total: 1, runs: [{ id: uuid, workflow_name: workflow, status: 'completed', user_message: message }] });
  const log = path.join(p, '.harness/last-run-123.log');
  fs.writeFileSync(log, 'logs/' + uuid + '.jsonl\n');
  recover();
  fs.writeFileSync(log, 'logs/' + uuid.replace('a', 'b') + '.jsonl\n');
  review(preview, /launch log/i);
});

// DH-2138: a detached hornbook-groom launch as src/detach.mjs writes it, its ended launch log, and a complete retirement.
const groom = 'hornbook-groom';
function retiredGroom(p, { launch = {}, retire = {} } = {}) {
  const name = 'last-run-1-2-abcdef01.log', log = path.join(p, '.harness', name);
  fs.writeFileSync(log, 'supervisor-pid 2147483647\narchon exited 0\n');
  return {
    launch: { launch: '1-2-abcdef01', run: uuid, workflow: groom, host: 'fixture', token: 'fixture', log, task: id, at: '2026-01-01T00:00:00.000Z', ...launch },
    retire: { run: uuid, workflow: groom, retired: true, reason: 'superseded by a new groom', by: coordinator, retiredAt: '2026-01-02T00:00:00.000Z', ...retire },
  };
}
function refuses(p, file, prefix, review, lines, cause) {
  fs.writeFileSync(file, prefix);
  for (const line of lines) appendRunsLine(p, line);
  const before = fs.readFileSync(file);
  review(preview, cause);
  assert.deepEqual(fs.readFileSync(file), before);
}

test('a verified retired refinement no longer blocks review and confirmation', t => {
  const { p, file, recover } = fixture(t);
  const { launch, retire } = retiredGroom(p);
  appendRunsLine(p, launch);
  appendRunsLine(p, retire);
  const before = fs.readFileSync(file);
  const { acknowledgement } = recover();
  assert.ok(fs.existsSync(acknowledgement));
  assert.deepEqual(fs.readFileSync(file), before);
});

test('incomplete, stale or conflicting retirement evidence still blocks', t => {
  const { p, file, prefix, review } = fixture(t);
  const { launch, retire } = retiredGroom(p);
  for (const lines of [
    [launch, { ...retire, retired: 'true' }],
    [launch, { ...retire, reason: ' ' }],
    [launch, { ...retire, by: '' }],
    [launch, { ...retire, retiredAt: undefined }],
    [launch, { ...retire, retiredAt: 'not a time' }],
    [retire, launch],
    [launch, { ...retire, workflow: 'hornbook-task' }],
    [{ ...launch, task: undefined }, retire],
    [launch, { ...launch, task: 'DH-2' }, retire],
    [launch, { ...retire, run: uuid.replace('a', 'b') }],
  ]) refuses(p, file, prefix, review, lines, /Unresolved journal launch/);
});

test('every other reason to wait still blocks after a verified retirement', t => {
  const { p, root, file, prefix, review } = fixture(t);
  const { launch, retire } = retiredGroom(p);
  for (const [line, cause] of [
    [{ ...launch, at: '2026-01-03T00:00:00.000Z' }, /Unresolved journal launch/],
    [{ run: uuid, workflow: groom, verdict: 'paused', at: '2026-01-03T00:00:00.000Z' }, /Unresolved journal launch/],
    [{ run: uuid, workflow: groom, operatorStop: { reason: 'outcome_unknown', occurrence: 'one' } }, /Unresolved operator stop/],
    [{ run: uuid, recovery: 'resume', state: 'starting', at: '2026-01-03T00:00:00.000Z' }, /Unresolved journal launch/],
  ]) refuses(p, file, prefix, review, [launch, retire, line], cause);
  refuses(p, file, prefix, review, [launch, { run: uuid, workflow: groom, verdict: 'paused', at: '2026-01-01T12:00:00.000Z' }, retire],
    /Unresolved (journal launch|run or stop)/);
  writeJsonFile(root, 'listing', { total: 1, runs: [{ id: uuid, workflow_name: groom, status: 'running' }] });
  refuses(p, file, prefix, review, [launch, retire], /Unresolved journal launch|Active or uncertain Archon run/);
});

test('a retired task build run is not cleared', t => {
  const { p, file, prefix, review } = fixture(t);
  const { launch, retire } = retiredGroom(p, { launch: { workflow }, retire: { workflow } });
  refuses(p, file, prefix, review, [launch, retire], /Unresolved journal launch/);
});

// DH-2163: old finished runs retired with the final status Archon reports (archonStatus) settle for the review, whatever
// their workflow, also when the journal shows them paused or their launch names no task.
const historical = { retired: true, reason: 'finished under an older release', by: coordinator, retiredAt: '2026-11-21T00:00:00.000Z' };
function supervisorLaunch(p, run, wf, n, { task: named, exited = false } = {}) {
  const name = `last-run-${n}-2-abcdef0${n}.log`, log = path.join(p, '.harness', name);
  fs.writeFileSync(log, 'supervisor-pid 2147483647\n' + (exited ? 'archon exited 0\n' : ''));
  return { launch: `${n}-2-abcdef0${n}`, run, workflow: wf, host: 'fixture', token: 'fixture', log, ...(named && { task: named }), at: '2026-11-10T00:00:00.000Z' };
}
const ids = { build: '11111111-2222-4333-8444-555555555551', groom: '11111111-2222-4333-8444-555555555552',
  again: '11111111-2222-4333-8444-555555555553', merge: '11111111-2222-4333-8444-555555555554' };
const listed = (root, runs) => writeJsonFile(root, 'listing', { total: runs.length, runs });

test('old finished runs retired with a matching Archon status no longer block review and confirmation', t => {
  const { p, root, file, recover } = fixture(t);
  const lines = [
    // A build later marked paused, whose supervisor was killed: its log has no archon exited line.
    supervisorLaunch(p, ids.build, workflow, 3, { task: id }),
    { run: ids.build, workflow, verdict: 'paused', at: '2026-11-11T00:00:00.000Z' },
    { run: ids.build, workflow, ...historical, archonStatus: 'failed' },
    // A refinement under the old name whose launch names no task.
    supervisorLaunch(p, ids.groom, 'harness-groom', 4, { exited: true }),
    { run: ids.groom, workflow: 'harness-groom', ...historical, archonStatus: 'completed' },
    // A build launched, blocked, then started again with no later end.
    supervisorLaunch(p, ids.again, workflow, 5, { task: id }),
    { run: ids.again, workflow, verdict: 'blocked', at: '2026-11-12T00:00:00.000Z' },
    supervisorLaunch(p, ids.again, workflow, 6, { task: id }),
    { run: ids.again, workflow, ...historical, archonStatus: 'cancelled' },
    // An integration with only its launch log line.
    { run: ids.merge, workflow: 'harness-integrate', log: supervisorLaunch(p, ids.merge, 'harness-integrate', 7).log },
    { run: ids.merge, workflow: 'harness-integrate', ...historical, archonStatus: 'completed' },
  ];
  for (const line of lines) appendRunsLine(p, line);
  listed(root, [
    { id: ids.build, workflow_name: 'harness-task', status: 'failed', user_message: 'Backlog task DH-1 (version old)' },
    { id: ids.groom, workflow_name: 'harness-groom', status: 'completed' },
    { id: ids.again, workflow_name: 'harness-task', status: 'cancelled', user_message: 'Backlog task DH-1 (version old)' },
    { id: ids.merge, workflow_name: 'harness-integrate', status: 'completed' },
  ]);
  const before = fs.readFileSync(file);
  const { acknowledgement } = recover();
  assert.ok(fs.existsSync(acknowledgement));
  assert.deepEqual(fs.readFileSync(file), before);
});

test('a retired run Archon lists otherwise, or not at all, or that started again, still blocks', t => {
  const { p, root, file, prefix, review } = fixture(t);
  const launch = supervisorLaunch(p, ids.build, workflow, 3, { task: id });
  const retire = { run: ids.build, workflow, ...historical, archonStatus: 'failed' };
  const named = new RegExp(`retired run ${ids.build}`);
  listed(root, [{ id: ids.build, workflow_name: workflow, status: 'cancelled', user_message: 'Backlog task DH-1 (version old)' }]);
  refuses(p, file, prefix, review, [launch, retire], named);
  listed(root, []);
  refuses(p, file, prefix, review, [launch, retire], named);
  listed(root, [{ id: ids.build, workflow_name: workflow, status: 'failed', user_message: 'Backlog task DH-1 (version old)' }]);
  refuses(p, file, prefix, review, [launch, retire, { ...launch, at: '2026-11-22T00:00:00.000Z' }], /Unresolved journal launch/);
  // A refinement retired with a status is held to Archon's listing too.
  const { launch: groomLaunch, retire: groomRetire } = retiredGroom(p);
  listed(root, []);
  refuses(p, file, prefix, review, [groomLaunch, { ...groomRetire, archonStatus: 'completed' }], new RegExp(`retired run ${uuid}`));
});

// DH-2167: hb clean's abandon of a retired failed run restates the retirement as cancelled, with the status it came from.
// The review accepts that line while Archon lists the run cancelled; any other listing still refuses, naming the run.
test('a retired run hb clean moved to cancelled settles for the review; another status still blocks', t => {
  const { p, root, file, prefix, review, recover } = fixture(t);
  const launch = supervisorLaunch(p, ids.build, workflow, 3, { task: id });
  const retire = { run: ids.build, workflow, ...historical, archonStatus: 'failed' };
  const moved = { ...retire, archonStatus: 'cancelled', archonStatusFrom: 'failed', abandonedBy: 'hb clean', abandonedAt: '2026-11-22T00:00:00.000Z' };
  const archon = (status) => listed(root, [{ id: ids.build, workflow_name: workflow, status, user_message: 'Backlog task DH-1 (version old)' }]);
  archon('completed');
  refuses(p, file, prefix, review, [launch, retire, moved], new RegExp(`retired run ${ids.build}`));
  archon('cancelled');
  refuses(p, file, prefix, review, [launch, retire], new RegExp(`retired run ${ids.build}`));
  fs.writeFileSync(file, prefix);
  for (const line of [launch, retire, moved]) appendRunsLine(p, line);
  const before = fs.readFileSync(file);
  const { acknowledgement } = recover();
  assert.ok(fs.existsSync(acknowledgement));
  assert.deepEqual(fs.readFileSync(file), before);
});

// DH-2171: old task results whose run record hb marked unfinished with one of the two reasons it writes settle for the
// review only while the ledger shows the task their host launch names as DONE or CLOSED. One result is recorded under the
// older workflow name harness-task, as issue 240's are.
function unfinishedResults(p, root, { task: named = id, reasons = ['receipts not recorded', 'delivery or receipts refused'], recorded = {} } = {}) {
  return [[ids.build, 'harness-task', 'passed', 3], [ids.again, workflow, 'blocked', 5]].flatMap(([run, wf, verdict, n], i) => {
    const artifacts = path.join(root, 'artifacts/runs', run);
    fs.mkdirSync(artifacts, { recursive: true });
    writeJsonFile(artifacts, 'run-record.json', { run, verdict, unfinished: reasons[i], provenance: { criteriaSnapshot: { id: named } }, ...recorded });
    return [{ ...supervisorLaunch(p, run, wf, n, { exited: true }), deliveryLaunch: { task: named, branch: 'hb/task/' + named } },
      { run, workflow: wf, verdict, artifacts, at: '2026-11-11T00:00:00.000Z' }];
  });
}
const settles = (p, file, prefix, recover, lines) => {
  fs.writeFileSync(file, prefix);
  for (const line of lines) appendRunsLine(p, line);
  const before = fs.readFileSync(file);
  const { acknowledgement } = recover();
  assert.ok(fs.existsSync(acknowledgement));
  assert.deepEqual(fs.readFileSync(file), before);
};
const conflicting = /Conflicting local task result or stop/;

test('unfinished task results of a task not finished, or not in the ledger, still block', t => {
  const { p, root, file, prefix, review } = fixture(t);
  refuses(p, file, prefix, review, unfinishedResults(p, root), conflicting);
  refuses(p, file, prefix, review, unfinishedResults(p, root, { task: 'DH-99' }), conflicting);
});

test('unfinished task results of a DONE task settle; another reason or a differing verdict still blocks', t => {
  const { p, root, file, prefix, review, recover } = fixture(t);
  advance(p, id, 'DONE');
  refuses(p, file, prefix, review, unfinishedResults(p, root, { reasons: ['receipts not recorded', 'something else'] }), conflicting);
  refuses(p, file, prefix, review, unfinishedResults(p, root, { recorded: { verdict: 'failed' } }), conflicting);
  settles(p, file, prefix, recover, unfinishedResults(p, root));
});

test('unfinished task results of a CLOSED task settle', t => {
  const { p, root, file, prefix, recover } = fixture(t);
  task(p, ['release', id, '--reason', 'finished elsewhere'], { as: actor });
  task(p, ['close', id, '--kind', 'obsolete', '--reason', 'Not needed now.'], { as: 'human:robert' });
  settles(p, file, prefix, recover, unfinishedResults(p, root));
});

// DH-2174: in an Archon home several projects share, another project's finished build that hb cannot attribute (listed only
// by the all-projects read, with no working path or workflow origin) is left out when the task it names is not in this
// ledger. One naming a task this ledger holds, or no task, could be this project's and still blocks.
const other = '11111111-2222-4333-8444-555555555555';
function sharedHome(p, root, message) {
  const ours = { id: ids.build, workflow_name: workflow, status: 'failed', user_message: 'Backlog task DH-1 (version old)' };
  listed(root, [ours]);
  writeJsonFile(root, 'listing-all', { total: 2, runs: [ours, { id: other, workflow_name: workflow, status: 'completed', user_message: message }] });
  return [supervisorLaunch(p, ids.build, workflow, 3, { task: id }), { run: ids.build, workflow, ...historical, archonStatus: 'failed' }];
}
const unmatched = /Archon build lacks a matching host launch and result/;

test("another project's finished build naming a task this ledger does not hold no longer blocks review and confirmation", t => {
  const { p, root, file, prefix, recover } = fixture(t);
  settles(p, file, prefix, recover, sharedHome(p, root, 'Backlog task OTHER-5 (version other)'));
});

test('an unattributed finished build naming a task this ledger holds, or no task, still blocks', t => {
  const { p, root, file, prefix, review } = fixture(t);
  refuses(p, file, prefix, review, sharedHome(p, root, 'Backlog task DH-1 (version other)'), unmatched);
  refuses(p, file, prefix, review, sharedHome(p, root, 'Run the nightly build'), unmatched);
});

// DH-2178: host launch logs older releases left. A finished run's log passes without the exit line older releases did not
// write; a journal log under the former .harness folder is the same file in the state folder; a launch that started no run
// is left out. A log that cannot be shown finished still blocks.
const hostLog = (p, n, text, dir = '.harness') => {
  const log = path.join(p, dir, `last-run-${n}-2-abcdef0${n}.log`);
  fs.writeFileSync(log, text);
  return log;
};
const dead = 'supervisor-pid 2147483647\n', merge = 'hornbook-integrate';
const unresolved = /Unresolved host launch log/;

const passedLine = { run: ids.merge, workflow: merge, verdict: 'passed', at: '2026-11-10T00:00:00.000Z' };

test('an old host launch log without an exit line passes when its run passed', t => {
  const { p, file, prefix, recover } = fixture(t);
  settles(p, file, prefix, recover, [{ run: ids.merge, workflow: merge, log: hostLog(p, 3, dead) }, passedLine]);
});

test('an old host launch log without an exit line passes when its run has a complete retirement', t => {
  const { p, file, prefix, recover } = fixture(t);
  settles(p, file, prefix, recover, [
    { run: ids.merge, workflow: merge, log: hostLog(p, 3, dead) },
    { run: ids.merge, workflow: merge, retired: true, reason: 'finished under an older release', by: coordinator, retiredAt: '2026-11-21T00:00:00.000Z' },
  ]);
});

test('a journal log under the former .harness folder is the same log in the renamed state folder', t => {
  const { p, prefix, recover } = fixture(t);
  fs.renameSync(path.join(p, '.harness'), path.join(p, '.hornbook'));
  const ledger = path.join(p, '.hornbook/ledger.json');
  fs.writeFileSync(ledger, fs.readFileSync(ledger, 'utf8').replaceAll('".harness/', '".hornbook/'));
  hostLog(p, 3, dead + 'archon exited 0\n', '.hornbook');
  settles(p, path.join(p, '.hornbook/runs.jsonl'), prefix, recover,
    [{ run: ids.merge, workflow: merge, log: path.join(p, '.harness', 'last-run-3-2-abcdef03.log') }, passedLine]);
});

// DH-3205
test('a host launch log whose supervisor number a later program has on Windows passes when its run passed', t => {
  const { p, file, prefix, review, recover } = fixture(t);
  const log = hostLog(p, 3, `supervisor-pid ${process.pid}\n`), lines = [{ run: ids.merge, workflow: merge, log }, passedLine];
  playLaterProgram(t);
  refuses(p, file, prefix, review, lines, unresolved);
  fs.utimesSync(log, hourAgo(), hourAgo());
  settles(p, file, prefix, recover, lines);
});

test('a host launch log that started no run is left out; one that cannot be shown finished still blocks', t => {
  const { p, file, prefix, review, recover } = fixture(t);
  const old = (log) => { const then = new Date(Date.now() - 2 * 3600e3); fs.utimesSync(log, then, then); };
  hostLog(p, 4, dead);
  old(hostLog(p, 5, ''));
  settles(p, file, prefix, recover, []);
  const journaled = { run: ids.merge, workflow: merge, log: path.join(p, '.harness', 'last-run-3-2-abcdef03.log') };
  for (const [text, lines] of [
    [dead, [journaled]],
    [`supervisor-pid ${process.pid}\n`, [journaled, passedLine]],
    [dead + `logs/${ids.build}.jsonl\n`, []],
    ['', []],
  ]) {
    const log = hostLog(p, 3, text);
    refuses(p, file, prefix, review, lines, unresolved);
    fs.rmSync(log);
  }
});
