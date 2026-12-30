// DH-1172: a verified provider usage-limit stop is recorded once per occurrence, in the host journal and in run-record.json,
// from Archon's typed events only. The Archon stand-in answers the run rows verbatim, so each case puts the typed events,
// nodes and quota wait of the tagged read contract into its run row. No network, no sleeps, synthetic accounts only.
import { after, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { removeFolder } from './remove-folder.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { publishStandInState, resetStandInDirectory, standInSource } from './archon-stand-in.mjs';
import { observeQuotaStop, quotaStopsFor, quotaWatcher } from '../src/run-stops.mjs';
import { checkRun, withRecordLock } from '../src/verdict-recording.mjs';
import { projectIo } from '../src/pump.mjs';
import { stoppedContinuation } from '../components/backlog/lib/continuation.mjs';
import { quotaObservation, quotaStopsOf } from '../src/quota-stop.mjs';
import { builderIdentity } from '../src/build.mjs';
import { importHost } from '../src/host.mjs';
import { installWorkflows, ledgerFiles, releaseContent, writeLock, writeWorkflows } from './release-fixture.mjs';
import { placeStandIn } from './stand-in-binary.mjs';
import { nodeProgram } from './runtime-fakes.cjs';
import { placeRoster, roster } from './quota-failover-fixture.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const UUID = 'abcdef01-2345-4789-abcd-ef0123456789';
const root = fs.mkdtempSync(path.join(TEST_TMP, 'quota-stop-'));
const home = path.join(root, 'home');
const p = path.join(root, 'project');
const STATE = path.join(root, 'state');
const bin = path.join(home, '.dev-harness/tools/archon/0.14.0', path.basename(process.execPath));
const plat = `${process.platform}-${process.arch}`;

fs.mkdirSync(path.dirname(bin), { recursive: true });
placeStandIn(bin, { source: nodeProgram() });
fs.mkdirSync(path.join(p, '.harness/releases/test'), { recursive: true });
fs.mkdirSync(STATE, { recursive: true });
spawnSync('git', ['init', '-q', '-b', 'main', p], { windowsHide: true });
const gates = { 'hornbook-selftest': ['x'], 'hornbook-adjudicate': ['x'], 'hornbook-groom': ['x'] };
writeWorkflows(path.join(p, '.harness/releases/test'), gates);
installWorkflows(p, path.join(p, '.harness/releases/test'));
const tools = { archon: { version: '0.14.0', bin: { [plat]: path.basename(process.execPath) } } };
const lockFingerprint = writeLock(path.join(p, '.harness/releases/test'), tools);
const content = releaseContent(path.join(p, '.harness/releases/test'));
const builder = builderIdentity();
fs.writeFileSync(path.join(p, '.harness/active.json'), JSON.stringify({ release: 'test', content, lockFingerprint, builder }));
fs.writeFileSync(path.join(p, '.harness/ledger.json'), JSON.stringify({ release: 'test', files: ledgerFiles(path.join(p, '.harness/releases/test')), preexisting: {}, reused: {} }));
fs.writeFileSync(path.join(p, '.harness/releases/test/release.json'), JSON.stringify({ id: 'test', content, lockFingerprint, skills: {}, gates, tools }));
spawnSync('git', ['add', '-f', '.harness/active.json', '.harness/ledger.json'], { cwd: p, windowsHide: true });
spawnSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'release'], { cwd: p, windowsHide: true });
const baseline = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: p, encoding: 'utf8', windowsHide: true }).stdout.trim();
const artifacts = path.join(root, 'artifacts/runs', UUID);
fs.mkdirSync(artifacts, { recursive: true });
importHost(ROOT, builder, { HB_HOME: home });
const shim = path.join(root, 'shim.cjs');
fs.writeFileSync(shim, standInSource({ STATE, PIPE: path.join(root, 'ipc'), UUID, HELLO_GRANDCHILD: '' }));
const previous = Object.fromEntries(['HB_HOME', 'NODE_OPTIONS'].map((k) => [k, process.env[k]]));
Object.assign(process.env, { HB_HOME: home, NODE_OPTIONS: `--require="${shim.replaceAll('\\', '/')}"` });
after(() => { for (const [k, v] of Object.entries(previous)) if (v === undefined) delete process.env[k]; else process.env[k] = v; });

const JOURNAL = path.join(p, '.harness/runs.jsonl');
const RECORD = path.join(artifacts, 'run-record.json');
const PROFILE = {
  id: 'two-accounts', variant: 'default',
  accounts: [
    { provider: 'claude', mode: 'subscription', reference: 'claude-account-a', accountId: 'acct-a' },
    { provider: 'codex', mode: 'subscription', reference: 'codex-account-b', accountId: 'acct-b' },
  ],
};
const SECRET = 'sk-synthetic-secret-should-never-be-copied';

const runs = (list) => publishStandInState(fs, STATE, { runs: list.map((r) => ({ transcript_path: path.join(root, 'logs', `${UUID}.jsonl`), checkout_baseline: { commit: baseline }, ...r })) });
const journal = () => (fs.existsSync(JOURNAL) ? fs.readFileSync(JOURNAL, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
const journalStops = () => journal().filter((r) => r.quotaStop);
const record = () => (fs.existsSync(RECORD) ? JSON.parse(fs.readFileSync(RECORD, 'utf8')) : null);
const launch = (profile) => fs.writeFileSync(JOURNAL, `${JSON.stringify({ run: UUID, launch: true, ...(profile && { profile }) })}\n`);
const provenance = (profile) => fs.writeFileSync(path.join(artifacts, 'provenance.json'), JSON.stringify({ release: 'test', lockFingerprint, builder, baseline, ...(profile && { profile }) }));

let seq = 0;
const event = (event_type, step_name, data = {}) => ({ id: `ev-${++seq}`, workflow_run_id: UUID, event_type, step_name, data, created_at: '2026-12-01T09:00:00.000Z' });
const quotaFailed = (step, resetAt) => event('node_failed', step, { provider_failure: { class: 'quota_exhausted', ...(resetAt && { resetAt }), evidence: `usage limit reached ${SECRET}` } });
const node = (nodeId, provider, extra = {}) => ({ nodeId, state: 'failed', execution: { path: nodeId, runId: UUID, binding: { provider }, ...extra } });
const wait = (pauseId, nodeId = 'review', kind = 'quota') => ({ wait: { pauseId, kind, waitingSince: '2026-12-01T09:00:00Z', resumeAt: '2026-12-01T14:00:00Z', nodeId } });
const row = (status, extra = {}) => ({ id: UUID, workflow_name: 'hornbook-selftest', status, working_path: p, metadata: {}, nodes: [], events: [], ...extra });
const observe = () => observeQuotaStop(p, UUID);

beforeEach(() => {
  seq = 0;
  resetStandInDirectory(fs, STATE);
  runs([row('running')]);
  fs.rmSync(JOURNAL, { force: true });
  fs.rmSync(RECORD, { force: true });
  fs.rmSync(path.join(artifacts, 'provenance.json'), { force: true });
});

const pausedRun = () => row('paused', {
  metadata: { execution_owner: { host: os.hostname(), pid: process.pid }, ...wait('pause-1', 'review') },
  nodes: [node('review', 'codex'), node('build/left', 'claude'), node('scan.2.check', 'claude'), node('done', 'claude')],
  events: [
    event('workflow_started', null),
    event('node_completed', 'done'),
    quotaFailed('build/left', '2026-12-01T13:00:00Z'),
    quotaFailed('scan.2.check', '2026-12-01T12:00:00Z'),
    quotaFailed('review', '2026-12-01T14:00:00+00:00'),
  ],
});

test('quota pause record', async () => {
  launch(PROFILE);
  provenance(PROFILE);
  runs([pausedRun()]);
  assert.deepEqual(quotaStopsFor(p, UUID), [], 'before the observation there is no entry');
  const history = await observe();
  assert.equal(history.length, 1);
  const [entry] = history;
  assert.equal(entry.run, UUID);
  assert.equal(entry.state, 'paused');
  assert.equal(entry.occurrence, 'pause:pause-1');
  assert.equal(entry.complete, true);
  assert.deepEqual(entry.profile, { id: 'two-accounts', variant: 'default' });
  assert.deepEqual(entry.pause, { id: 'pause-1', node: 'review', resumeAt: '2026-12-01T14:00:00.000Z', waitingSince: '2026-12-01T09:00:00.000Z' });
  assert.deepEqual(entry.steps.map((s) => [s.step, s.provider, s.route?.reference, s.reset]), [
    ['build/left', 'claude', 'claude-account-a', '2026-12-01T13:00:00.000Z'],
    ['scan.2.check', 'claude', 'claude-account-a', '2026-12-01T12:00:00.000Z'],
    ['review', 'codex', 'codex-account-b', '2026-12-01T14:00:00.000Z'],
  ]);
  assert.deepEqual(entry.steps[0].route, { mode: 'subscription', reference: 'claude-account-a', accountId: 'acct-a' });
  // The journal row and the run record carry the same entry, and no raw evidence text is copied anywhere.
  assert.deepEqual(journalStops().map((r) => r.quotaStop), [entry]);
  assert.deepEqual(record().quotaStops, [entry]);
  assert.ok(!JSON.stringify(journal()).includes(SECRET) && !fs.readFileSync(RECORD, 'utf8').includes(SECRET));
  // The pause is not a verdict: the journal has no verdict row, and a check of the paused run keeps the entry.
  assert.equal(journal().filter((r) => r.verdict).length, 0);
  const checked = await checkRun(p, UUID, 'claude:wait');
  assert.equal(checked.verdict, 'paused');
  assert.deepEqual(checked.quotaStops, [entry]);
  assert.equal(journalStops().length, 1, 'the check observed the same pause without a second entry');
  assert.deepEqual(record().quotaStops, [entry]);
});

test('a check of a paused run names how it goes on', async () => {
  const check = () => {
    const res = spawnSync(process.execPath, [path.join(ROOT, 'bin/hb.mjs'), 'run', '--check', UUID, '--as', 'claude:wait', '--project', p], { encoding: 'utf8', windowsHide: true });
    assert.equal(res.status, 0, res.stderr);
    assert.match(res.stderr, /quota: paused on a provider usage limit/);
    return ['--resume', '--cancel'].filter((way) => res.stderr.includes(`hb run ${way} ${UUID}`));
  };
  launch(null);
  provenance(null);
  const build = { ...pausedRun(), workflow_name: 'hornbook-task', user_message: 'implement the change' };
  runs([build]);
  assert.deepEqual(check(), ['--resume', '--cancel'], 'a build paused on the limit');
  // The recorded usage-limit stop is history once the same run waits for a decision.
  runs([{ ...build, metadata: { wait: { pauseId: 'pause-2', kind: 'attention', nodeId: 'implement-decision-wait', form: 'message' } } }]);
  assert.deepEqual(check(), [], 'a build paused for a decision');
  launch(null);
  runs([{ ...build, workflow_name: 'hornbook-groom' }]);
  assert.deepEqual(check(), ['--cancel'], 'a groom paused on the limit');
});

// DH-2860: one next step for a pause on the usage limit; any other pause keeps its own.
test('a run paused on the limit is not sent to hb ui as well, and hb pump reads which pause it is', () => {
  const check = () => {
    const res = spawnSync(process.execPath, [path.join(ROOT, 'bin/hb.mjs'), 'run', '--check', UUID, '--as', 'claude:wait', '--project', p], { encoding: 'utf8', windowsHide: true });
    assert.equal(res.status, 0, res.stderr);
    return `${res.stdout}${res.stderr}`;
  };
  const HB_UI = 'paused: open the run in hb ui';
  const { decision } = projectIo(p, 'claude:wait');
  launch(null);
  provenance(null);
  const build = { ...pausedRun(), workflow_name: 'hornbook-task', user_message: 'implement the change' };
  runs([{ ...build, metadata: { ...build.metadata, ...wait('pause-2', 'review', 'attention') } }]);
  assert.ok(check().includes(HB_UI), 'another pause');
  assert.ok(!decision(UUID).quotaPaused, 'another pause');
  runs([build]);
  fs.appendFileSync(JOURNAL, `${JSON.stringify({ run: UUID, workflow: 'hornbook-task', deliveryLaunch: { task: 'DH-2' } })}\n`);
  const file = path.join(artifacts, 'provenance.json');
  fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, 'utf8')), criteriaSnapshot: { id: 'DH-2' } }));
  const text = check();
  assert.ok(text.includes(`hb run --resume ${UUID}`), text);
  assert.ok(!text.includes(HB_UI), text);
  assert.deepEqual(decision(UUID), { decision: false, quotaPaused: true });
  // The task's next step reads the record and the journal line this check wrote.
  const next = stoppedContinuation(p, { id: 'DH-2', claim: { actor: { id: 'claude:wait' } } });
  assert.ok(next?.nextAction.includes(`hb run --resume ${UUID} --as claude:wait`), JSON.stringify(next));
});

test('quota failed record', async () => {
  launch(null);
  provenance(null);
  runs([row('failed', {
    nodes: [node('build', 'claude'), node('review', 'codex')],
    events: [
      event('workflow_started', null),
      // An earlier pass that the resume left behind: it is history, not the failing pass.
      quotaFailed('review', '2026-11-30T10:00:00Z'),
      event('workflow_failed', null),
      event('workflow_resumed', null),
      quotaFailed('build', null),
      event('workflow_failed', null, { exit_reason: 'failed' }),
    ],
  })]);
  const [entry] = await observe();
  assert.equal(entry.state, 'failed');
  assert.match(entry.occurrence, /^failed:ev-/);
  assert.equal(entry.pause, null);
  assert.equal(entry.profile, null, 'a run with no profile proof has a null profile');
  assert.equal(entry.complete, true);
  assert.deepEqual(entry.steps.map((s) => [s.step, s.provider, s.route, s.reset]), [['build', 'claude', null, null]]);
  assert.deepEqual(journalStops().map((r) => r.quotaStop), [entry]);
  assert.deepEqual(record().quotaStops, [entry]);
  // The failed run's own verdict is a separate row that this check writes; the quota row never carries one.
  const checked = await checkRun(p, UUID, 'claude:wait');
  assert.equal(checked.verdict, 'blocked');
  assert.deepEqual(checked.quotaStops, [entry]);
  assert.equal(journalStops().length, 1);
  assert.ok(journal().some((r) => r.verdict === 'blocked' && !r.quotaStop));
  assert.deepEqual(record().quotaStops, [entry], 'the verdict record keeps the quota history');
});

// DH-1255: with failover on, a build's failed quota stop is held for a hand-off only while a later profile of its class can
// take it over; with the class's only profile the stop settles as it does with failover off.
for (const [ids, held] of [[['two-accounts'], false], [['two-accounts', 'second'], true]]) {
  test(`quota failed build with failover on and ${ids.length} profile(s) of its class is ${held ? 'held for a hand-off' : 'settled'}`, async () => {
    const rel = path.join(p, '.harness/releases/test');
    const saved = Object.fromEntries([path.join(rel, 'release.json'), path.join(p, '.harness/active.json')].map((f) => [f, fs.readFileSync(f)]));
    try {
      placeRoster(rel, path.join(p, '.harness/active.json'), roster(true, ids));
      fs.writeFileSync(JOURNAL, `${JSON.stringify({ run: UUID, launch: true, workflow: 'hornbook-task', deliveryLaunch: { task: 'DH-1', branch: 'hb/hornbook-task-1' }, profile: PROFILE })}\n`);
      provenance(PROFILE);
      runs([row('failed', {
        // The launch proof names the task; a message naming none keeps the settlement to the verdict (this project has no backlog).
        workflow_name: 'hornbook-task', user_message: 'implement the change',
        nodes: [node('implement', 'claude')],
        events: [event('workflow_started', null), quotaFailed('implement', null), event('workflow_failed', null, { exit_reason: 'failed' })],
      })]);
      const [entry] = await observe();
      assert.equal(entry.complete, true);
      const custody = journal().filter((r) => r.quotaCustody).map((r) => r.quotaCustody);
      assert.deepEqual(custody, held ? [{ occurrence: entry.occurrence, state: 'held' }] : []);
      const checked = await checkRun(p, UUID, 'claude:wait');
      if (held) {
        assert.match(String(checked.recorded?.held ?? checked.held), /custody/);
        assert.equal(journal().filter((r) => r.verdict).length, 0, 'a held stop writes no verdict');
      } else {
        assert.equal(checked.verdict, 'blocked');
        assert.ok(journal().some((r) => r.verdict === 'blocked'), 'the stop settles with its verdict');
      }
    } finally {
      for (const [f, bytes] of Object.entries(saved)) fs.writeFileSync(f, bytes);
      removeFolder(path.join(rel, 'provider-profiles'));
      fs.rmSync(path.join(rel, 'provider-profiles.json'), { force: true });
    }
  });
}

test('quota incomplete record', async () => {
  // A verified quota failure whose provider has no account route in the launch proof.
  launch(PROFILE);
  provenance(PROFILE);
  runs([row('failed', {
    nodes: [node('build', 'gemini')],
    events: [quotaFailed('build', '2026-12-01T13:00:00Z'), event('workflow_failed', null)],
  })]);
  let [entry] = await observe();
  assert.equal(entry.complete, false);
  assert.deepEqual(entry.steps.map((s) => [s.step, s.provider, s.route]), [['build', 'gemini', null]]);
  assert.equal(entry.steps[0].reset, '2026-12-01T13:00:00.000Z', 'the corroborated data is kept');

  // Another failure in the same pass leaves the observation unproven rather than absent.
  fs.rmSync(JOURNAL, { force: true });
  fs.rmSync(RECORD, { force: true });
  launch(PROFILE);
  runs([row('failed', {
    nodes: [node('build', 'claude'), node('lint', 'claude')],
    events: [
      quotaFailed('build', '2026-12-01T13:00:00Z'),
      event('node_failed', 'lint', { provider_failure: { class: 'auth_failed', evidence: SECRET } }),
      event('workflow_failed', null),
    ],
  })]);
  [entry] = await observe();
  assert.equal(entry.complete, false);
  assert.deepEqual(entry.steps.map((s) => s.step), ['build']);
  assert.equal(entry.steps[0].route.reference, 'claude-account-a');

  // A launch line and a provenance profile that disagree prove no route.
  fs.rmSync(JOURNAL, { force: true });
  launch(PROFILE);
  provenance({ ...PROFILE, id: 'other' });
  runs([row('failed', { nodes: [node('build', 'claude')], events: [quotaFailed('build', null), event('workflow_failed', null)] })]);
  [entry] = await observe();
  assert.equal(entry.complete, false);
  assert.equal(entry.profile, null);
  assert.equal(entry.steps[0].route, null);
});

test('other run stops', async () => {
  const none = async (label, detail) => {
    fs.rmSync(JOURNAL, { force: true });
    fs.rmSync(RECORD, { force: true });
    runs([detail]);
    assert.deepEqual(await observe(), [], label);
    assert.deepEqual(journalStops(), [], label);
    assert.equal(record()?.quotaStops, undefined, label);
  };
  await none('generic pause', row('paused', { metadata: wait('p', 'review', 'attention'), events: [event('workflow_started', null)] }));
  await none('quota wait with no typed failure', row('paused', { metadata: wait('p'), nodes: [node('review', 'codex')], events: [event('node_failed', 'review', { error: 'usage limit reached; resets at noon' })] }));
  await none('prose-only failure', row('failed', { events: [event('node_failed', 'build', { error: 'You have hit your usage limit' }), event('workflow_failed', null)] }));
  await none('transient rate limit', row('failed', { events: [event('node_failed', 'build', { provider_failure: { class: 'rate_limited', retryAfterMs: 1000 } }), event('workflow_failed', null)] }));
  await none('auth', row('failed', { events: [event('node_failed', 'build', { provider_failure: { class: 'auth_failed' } }), event('workflow_failed', null)] }));
  await none('spend stop', row('cancelled', { events: [quotaFailed('build', null)] }));
  await none('operator stop', row('cancelled', { metadata: { stop_reason: { reason: 'operator' } }, events: [event('workflow_failed', null)] }));
  await none('completed', row('completed', { events: [quotaFailed('build', null)] }));
  // An earlier pass's quota failure is history once the run was resumed; the later failure is of another kind.
  await none('earlier pass', row('failed', { events: [quotaFailed('build', null), event('workflow_failed', null), event('workflow_resumed', null), event('node_failed', 'build', { provider_failure: { class: 'auth_failed' } }), event('workflow_failed', null)] }));
  // A failure a later attempt of the step completed is no stop.
  await none('recovered step', row('failed', { events: [quotaFailed('build', null), event('node_completed', 'build'), event('workflow_failed', null)] }));
  // A moving or truncated answer proves nothing.
  await none('truncated events', row('failed', { truncated: true, events: [quotaFailed('build', null), event('workflow_failed', null)] }));
  // The pure reader agrees: no typed quota event, no observation.
  assert.equal(quotaObservation({ run: UUID, detail: row('paused'), evidence: row('paused') }), null);
});

test('quota occurrence history', async () => {
  launch(PROFILE);
  provenance(PROFILE);
  runs([pausedRun()]);
  // Concurrent observations record one entry.
  const first = await Promise.all([observe(), observe(), observe()]);
  assert.ok(first.every((h) => h.length === 1));
  assert.equal(journalStops().length, 1);

  // An interrupted recording: the journal row is kept, the artifact copy is lost; a retry restores it without a second row.
  fs.rmSync(RECORD, { force: true });
  assert.equal((await observe()).length, 1);
  assert.equal(journalStops().length, 1);
  assert.equal(record().quotaStops.length, 1);

  // The resume ends the pause; the verdict-time record replaces the ordinary record and keeps the history.
  runs([row('running', { metadata: { stop_reason: null }, events: pausedRun().events })]);
  assert.equal((await observe()).length, 1);

  // A later pause on the same run is a second occurrence.
  const second = pausedRun();
  second.metadata = { ...second.metadata, ...wait('pause-2', 'build/left') };
  second.events = [...second.events, event('workflow_resumed', null), quotaFailed('build/left', '2026-12-02T09:00:00Z')];
  runs([second]);
  const history = await observe();
  assert.deepEqual(history.map((h) => h.occurrence), ['pause:pause-1', 'pause:pause-2']);
  assert.deepEqual(history[1].steps.map((s) => s.step), ['build/left'], 'only the pass after the resume belongs to the second pause');
  assert.equal(journalStops().length, 2);
  assert.deepEqual(record().quotaStops.map((h) => h.occurrence), ['pause:pause-1', 'pause:pause-2']);
  assert.deepEqual(quotaStopsOf(journal(), UUID).map((h) => h.occurrence), ['pause:pause-1', 'pause:pause-2']);

  // The same pause seen again, by the live watcher and the check alike, adds nothing.
  const said = [];
  const watcher = quotaWatcher(p, { say: (m) => said.push(m) });
  watcher.watch(UUID, second);
  watcher.watch(UUID, second);
  await watcher.done();
  assert.deepEqual(said, []);
  assert.equal(journalStops().length, 2);
  await withRecordLock(p, UUID, () => {});
  assert.equal((await checkRun(p, UUID, 'claude:wait')).quotaStops.length, 2);
  assert.equal(journalStops().length, 2);
});

test('a run stopped from outside after a live quota pause is recorded as interrupted and keeps the quota history', async () => {
  launch(PROFILE);
  provenance(PROFILE);
  runs([pausedRun()]);
  const [entry] = await observe();
  assert.equal(record().verdict, undefined, 'the live pause projects a verdict-less record');
  runs([row('failed', { completed_at: '2026-12-01T10:00:00Z', metadata: { stop_reason: { reason: 'process_terminated', signal: 'SIGTERM' }, error: 'Process terminated (SIGTERM)' } })]);
  const checked = await checkRun(p, UUID, 'claude:wait');
  assert.equal(checked.verdict, 'interrupted');
  assert.deepEqual([record().verdict, record().signal, record().status], ['interrupted', 'SIGTERM', 'failed']);
  assert.ok(record().startedAt && record().provenance, 'the record is the full interrupted one, not the quota projection');
  assert.deepEqual(record().quotaStops, [entry]);
  assert.equal(journal().filter((r) => r.verdict === 'interrupted').length, 1);
  assert.equal(journalStops().length, 1);
});
