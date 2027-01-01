// hb run --wait and --check on a run that is still going: progress with bounded reads, pause and resume, stale and
// unsupervised reports, interruption that cancels nothing, a waited adjudication's proposal, and one record lock per run,
// reclaimed only from a dead local holder. Tests wait on events the code emits, never on elapsed time.
import { after, afterEach, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createHash } from 'node:crypto';
import cp, { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { interrupt, spawnWait } from './interrupt-cli.mjs';
import os from 'node:os';
import path from 'node:path';
import { removeFolder } from './remove-folder.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { publishStandInState, resetStandInDirectory, standInSource } from './archon-stand-in.mjs';
import { DEAD_PID, installDeadPid } from './dead-pid.mjs';
import { placeFolder } from './place-folder.mjs';
import { untilStarted } from '../src/run-answer.mjs';
import { lineWait, waitRun } from '../src/run-wait.mjs';
import { checkRun, withRecordLock } from '../src/verdict-recording.mjs';
import { runArtifactsOf } from '../src/run-verify.mjs';
import { builderIdentity } from '../src/build.mjs';
import { importHost } from '../src/host.mjs';
import { countWindow, readMetricSources, timestamp } from '../src/metrics.mjs';
import { periodEvidence } from '../components/workflows/.shared/retro-evidence.mjs';
import { treeHash, walk } from '../src/util.mjs';
import { installWorkflows, ledgerFiles, releaseContent, writeLock, writeWorkflows } from './release-fixture.mjs';
import { placeStandIn } from './stand-in-binary.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const UUID = 'abcdef01-2345-4789-abcd-ef0123456789';
const root = fs.mkdtempSync(path.join(TEST_TMP, 'run-wait-'));
const home = path.join(root, 'home');
const p = path.join(root, 'project');
const STATE = path.join(root, 'state');
const bin = path.join(home, '.dev-harness/tools/archon/0.14.0', path.basename(process.execPath));
const plat = `${process.platform}-${process.arch}`;
const RECORD_REFS = () => spawnSync('git', ['for-each-ref', '--format=%(refname)', 'refs/hb/record'], { cwd: p, encoding: 'utf8', windowsHide: true }).stdout.trim();

fs.mkdirSync(path.dirname(bin), { recursive: true });
placeStandIn(bin);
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
const active = { release: 'test', content, lockFingerprint, builder };
fs.writeFileSync(path.join(p, '.harness/active.json'), JSON.stringify(active));
fs.writeFileSync(path.join(p, '.harness/ledger.json'), JSON.stringify({ release: 'test', files: ledgerFiles(path.join(p, '.harness/releases/test')), preexisting: {}, reused: {} }));
fs.writeFileSync(path.join(p, '.harness/releases/test/release.json'), JSON.stringify({ id: 'test', content, lockFingerprint, skills: {}, gates, tools }));
spawnSync('git', ['add', '-f', '.harness/active.json', '.harness/ledger.json'], { cwd: p, windowsHide: true });
spawnSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'release'], { cwd: p, windowsHide: true });
const baseline = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: p, encoding: 'utf8', windowsHide: true }).stdout.trim();
const artifacts = path.join(root, 'artifacts/runs', UUID);
fs.mkdirSync(artifacts, { recursive: true });
fs.writeFileSync(path.join(artifacts, 'provenance.json'), JSON.stringify({ release: 'test', lockFingerprint, builder, baseline }));
importHost(ROOT, builder, { HB_HOME: home });
const shim = path.join(root, 'shim.cjs');
fs.writeFileSync(shim, standInSource({ STATE, PIPE: path.join(root, 'ipc'), UUID, HELLO_GRANDCHILD: '' }));
const previous = Object.fromEntries(['HB_HOME', 'NODE_OPTIONS'].map((k) => [k, process.env[k]]));
Object.assign(process.env, { HB_HOME: home, NODE_OPTIONS: `--require="${shim.replaceAll('\\', '/')}"` });
after(() => { for (const [k, v] of Object.entries(previous)) if (v === undefined) delete process.env[k]; else process.env[k] = v; });

const flag = (...names) => { for (const n of names) fs.writeFileSync(path.join(STATE, n), ''); };
const unflag = (n) => fs.rmSync(path.join(STATE, n), { force: true });
const runs = (list) => publishStandInState(fs, STATE, { runs: list.map((r) => ({ transcript_path: path.join(root, 'logs', `${UUID}.jsonl`), checkout_baseline: { commit: baseline }, ...r })) });
const run = (status, extra = {}) => ({ id: UUID, workflow_name: 'hornbook-selftest', status, metadata: {}, ...extra });
const calls = (sub) => {
  const f = path.join(STATE, 'argv.jsonl');
  const all = fs.existsSync(f) ? fs.readFileSync(f, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
  return sub ? all.filter((a) => a[0] === sub) : all;
};
// DH-169: a freed pid can be taken by another program within seconds, so the dead owner is DEAD_PID, which installDeadPid() answers as gone.
after(installDeadPid());
const deadPid = () => DEAD_PID;
const runsLines = () => (fs.existsSync(path.join(p, '.harness/runs.jsonl')) ? fs.readFileSync(path.join(p, '.harness/runs.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : []);
const FAST = { readMs: 3000, lineMs: 50 };
const quiet = { say: () => {} };

// Progress lines from waitRun, and a way to wait for one: it resolves when the line is emitted, or at once if it already was.
const progress = () => {
  const lines = [];
  const seen = new EventEmitter();
  const say = (m) => { lines.push(m); seen.emit('line'); };
  const next = (re) => new Promise((resolve) => {
    const check = () => { const m = lines.find((x) => re.test(x)); if (m) { seen.off('line', check); resolve(m); } };
    seen.on('line', check);
    check();
  });
  return { say, next, lines };
};

beforeEach(() => {
  resetStandInDirectory(fs, STATE);
  runs([run('running')]);
  fs.rmSync(path.join(p, '.harness/runs.jsonl'), { force: true });
  for (const ref of RECORD_REFS().split('\n').filter(Boolean)) spawnSync('git', ['update-ref', '-d', ref], { cwd: p, windowsHide: true });
});

// Each case is its own top-level test: the group is not a test, and its sum hid the individual cases from a report.
{
  test('finished groom checks and waits use the recorded release after activation', async () => {
    const oldHost = path.join(root, 'old-host');
    for (const dir of ['bin', 'src', 'components/backlog/lib']) fs.cpSync(path.join(ROOT, dir), path.join(oldHost, dir), { recursive: true });
    fs.copyFileSync(path.join(ROOT, 'package.json'), path.join(oldHost, 'package.json'));
    fs.writeFileSync(path.join(oldHost, 'bin/hb.mjs'), "console.error('old host cannot record after activation'); process.exit(1);\n");
    const oldBuilder = { hostFingerprint: treeHash(oldHost, walk(oldHost)) };
    importHost(oldHost, oldBuilder, { HB_HOME: home });
    fs.writeFileSync(path.join(p, '.harness/active.json'), JSON.stringify({ ...active, builder: oldBuilder }));
    spawnSync('git', ['add', '-f', '.harness/active.json'], { cwd: p, windowsHide: true });
    spawnSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'old host'], { cwd: p, windowsHide: true });
    const oldBaseline = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: p, encoding: 'utf8', windowsHide: true }).stdout.trim();
    const newer = path.join(p, '.harness/releases/newer');
    fs.cpSync(path.join(p, '.harness/releases/test'), newer, { recursive: true });
    const release = JSON.parse(fs.readFileSync(path.join(newer, 'release.json')));
    fs.writeFileSync(path.join(newer, 'release.json'), JSON.stringify({ ...release, id: 'newer' }));
    fs.writeFileSync(path.join(p, '.harness/active.json'), JSON.stringify({ ...active, release: 'newer' }));
    const prov = path.join(artifacts, 'provenance.json');
    fs.writeFileSync(prov, JSON.stringify({ run: UUID, workflow: 'hornbook-groom', release: 'test', lockFingerprint, builder: oldBuilder, baseline: oldBaseline }));
    // The altered-release case gets a copy of the project and its own run, so it runs beside the normal case rather
    // than after it; each command still names its own command line.
    const ALTERED = '11111111-2222-4333-8444-555555555555';
    const FAILED = '22222222-3333-4444-8555-666666666666';
    const copyProject = (name) => { const dir = path.join(root, name); fs.cpSync(p, dir, { recursive: true }); return dir; };
    // A run's artifacts folder is beside its transcript's logs folder: <root>/artifacts/runs/<id>.
    const provenanceOf = (id) => {
      const dir = path.join(root, 'artifacts', 'runs', id);
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'provenance.json'), JSON.stringify({ run: id, workflow: 'hornbook-groom', release: 'test', lockFingerprint, builder: oldBuilder, baseline: oldBaseline }));
      return dir;
    };
    const alteredProject = copyProject('altered-project');
    const alteredArtifacts = provenanceOf(ALTERED);
    const failedProject = copyProject('failed-project');
    const failedArtifacts = provenanceOf(FAILED);
    const releaseFile = path.join(alteredProject, '.harness/releases/test/release.json');
    fs.writeFileSync(releaseFile, '{');
    const cli = (command, id = UUID, project = p) => new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [path.join(ROOT, 'bin/hb.mjs'), 'run', command, id, '--as', 'claude:wait', '--project', project], { windowsHide: true });
      let stdout = '', stderr = '';
      child.stdout.on('data', (b) => { stdout += b; });
      child.stderr.on('data', (b) => { stderr += b; });
      child.on('error', reject);
      child.on('close', (status) => resolve({ status, stdout, stderr }));
    });
    const completed = (id, project, status = 'completed', nodes = [{ nodeId: 'x', state: status }]) => ({ id, workflow_name: 'hornbook-groom', status,
      metadata: {}, checkout_baseline: { commit: oldBaseline }, working_path: project, transcript_path: path.join(root, 'logs', `${id}.jsonl`), nodes });
    try {
      runs([completed(UUID, p), completed(ALTERED, alteredProject), completed(FAILED, failedProject, 'completed', [{ nodeId: 'x', state: 'failed' }])]);
      const [normal, altered, failed] = await Promise.all([
        Promise.all(['--check', '--wait'].map((command) => cli(command))),
        Promise.all(['--check', '--wait'].map((command) => cli(command, ALTERED, alteredProject))),
        cli('--check', FAILED, failedProject),
      ]);
      for (const result of normal) {
        assert.equal(result.status, 0, result.stderr + result.stdout);
        const record = JSON.parse(fs.readFileSync(path.join(artifacts, 'run-record.json')));
        assert.equal(record.verdict, 'passed');
        assert.equal(record.provenance.release, 'test');
        assert.equal(record.baseline, oldBaseline);
      }
      for (const result of altered) {
        assert.equal(result.status, 1, result.stderr + result.stdout);
        assert.match(result.stderr, /release test is altered or unreadable/);
        assert.match(result.stderr, /restore the recorded release and its baseline before retrying/);
        assert.equal(fs.existsSync(path.join(alteredArtifacts, 'run-record.json')), false);
      }
      assert.equal(failed.status, 1);
      assert.match(failed.stdout, /gate x is failed/);
      assert.equal(fs.existsSync(path.join(failedArtifacts, 'run-record.json')), true);
    } finally {
      spawnSync('git', ['reset', '--soft', baseline], { cwd: p, windowsHide: true });
      spawnSync('git', ['reset', '-q'], { cwd: p, windowsHide: true });
      fs.writeFileSync(path.join(p, '.harness/active.json'), JSON.stringify(active));
      fs.writeFileSync(prov, JSON.stringify({ release: 'test', lockFingerprint, builder, baseline }));
      removeFolder(newer);
      fs.rmSync(path.join(artifacts, 'run-record.json'), { force: true });
    }
  });

  test('checking a running run as JSON gives one actionable object', () => {
    const cli = spawnSync(process.execPath, [path.join(ROOT, 'bin/hb.mjs'), 'run', '--check', UUID, '--as', 'claude:wait', '--project', p, '--json'], { encoding: 'utf8', windowsHide: true });
    assert.equal(cli.status, 0, cli.stderr);
    const result = JSON.parse(cli.stdout);
    assert.equal(result.verdict, 'running');
    assert.match(result.actionable.next_action, /check.*later/i);
    assert.deepEqual(result.actionable.blockers, []);
  });

  test('paused and blocked checks report their recorded state without inventing an artifact', () => {
    for (const status of ['paused', 'failed']) {
      runs([run(status, { working_path: p, nodes: [] })]);
      const cli = spawnSync(process.execPath, [path.join(ROOT, 'bin/hb.mjs'), 'run', '--check', UUID, '--as', 'claude:wait', '--project', p, '--json'], { encoding: 'utf8', windowsHide: true });
      const result = JSON.parse(cli.stdout);
      assert.equal(result.verdict, status === 'paused' ? 'paused' : 'blocked');
      assert.equal(cli.status, status === 'paused' ? 0 : 1);
      assert.ok(result.actionable.blockers.length);
      assert.deepEqual(result.actionable.references, [{ kind: 'run', value: `${UUID}:run-record.json` }]);
      assert.match(result.actionable.next_action, status === 'paused' ? /resolve.*pause/i : /inspect.*run/i);
      // No typed provider usage-limit event: no quota evidence in the output, the journal or the run record (DH-1172).
      assert.equal(result.quotaStops, undefined);
      assert.deepEqual(runsLines().filter((l) => l.quotaStop), []);
      assert.ok(!/quota:/.test(cli.stderr), cli.stderr);
    }
  });

  // DH-794: hb run --check prints the Claude config folder of the launch, whatever its own environment names.
  for (const [status, extra] of [['running', {}], ['failed', { working_path: p, nodes: [] }]]) {
    for (const json of [true, false]) {
      test(`checking a ${status} run ${json ? 'as JSON' : 'as text'} prints the folder its launch recorded`, () => {
        runs([run(status, extra)]);
        const recorded = { dir: path.join(root, 'claude-folder'), source: 'HB_CLAUDE_CONFIG_DIR' };
        fs.writeFileSync(path.join(p, '.harness/runs.jsonl'), `${JSON.stringify({ run: UUID, workflow: 'hornbook-selftest', claudeConfig: recorded })}\n`);
        const env = { ...process.env, HB_CLAUDE_CONFIG_DIR: root, CLAUDE_CONFIG_DIR: home };
        const cli = spawnSync(process.execPath, [path.join(ROOT, 'bin/hb.mjs'), 'run', '--check', UUID, '--as', 'claude:wait', '--project', p, ...(json ? ['--json'] : [])], { encoding: 'utf8', env, windowsHide: true });
        const shown = JSON.parse(cli.stdout.slice(cli.stdout.indexOf('{'), cli.stdout.lastIndexOf('}') + 1));
        assert.deepEqual(shown.claudeConfig, recorded, `${cli.stdout}\n${cli.stderr}`);
      });
    }
  }

  test('a terminal transcript wakes the default wait and only Archon decides the result', async (t) => {
    t.mock.method(performance, 'now', () => 0);
    t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
    const file = path.join(root, 'logs', UUID + '.jsonl');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    t.after(() => fs.rmSync(file, { force: true }));
    const log = progress();
    const signals = new EventEmitter();
    const wait = waitRun(p, UUID, 'claude:wait', { signals, say: log.say });
    await log.next(/running/);
    runs([run('completed')]);
    fs.appendFileSync(file, '{"type":"workflow_complete"}\n');
    t.mock.timers.tick(1000);
    // Interrupt a wait still sitting out the 25-second interval.
    await Promise.resolve();
    signals.emit('SIGINT');
    const result = await wait;
    assert.equal(result.status, 'completed');
    assert.equal(runsLines().find((l) => l.verdict)?.verdict, result.verdict);
  });

  test('a growing or missing transcript keeps regular polls and a terminal line wakes only once', async (t) => {
    t.mock.method(performance, 'now', () => 0);
    t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
    const file = path.join(root, 'logs', UUID + '.jsonl');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    t.after(() => fs.rmSync(file, { force: true }));
    const log = progress();
    const signals = new EventEmitter();
    const polls = [];
    let second = 0;
    const wait = waitRun(p, UUID, 'claude:wait', { signals, say: log.say, onPause: () => polls.push(second) });
    await log.next(/running/);
    for (second = 1; second <= 52; second++) {
      if (second <= 25) fs.appendFileSync(file, '{"type":"step","text":"workflow_complete"}\n');
      if (second === 26) fs.rmSync(file);
      if (second === 51) fs.appendFileSync(file, '{"type":"workflow_error"}\n');
      t.mock.timers.tick(1000);
      await Promise.resolve();
    }
    signals.emit('SIGINT');
    assert.equal((await wait).verdict, 'interrupted');
    assert.deepEqual(polls, [0, 25, 50, 51]);
    assert.equal(log.lines.length, 1);
    assert.match(log.lines[0], / running; UNSUPERVISED/);
  });

  // DH-2731: each question to Archon starts its whole program, so a log that has not grown stands for the last answer.
  const quietLog = (t) => {
    const file = path.join(root, 'logs', UUID + '.jsonl');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, '{"type":"step"}\n');
    t.after(() => fs.rmSync(file, { force: true }));
    return file;
  };

  test('a wait asks Archon again only when the run log has grown', async (t) => {
    const file = quietLog(t);
    const asked = [];
    const onPause = () => {
      asked.push(calls('get').length);
      if (asked.length !== 11) return;
      runs([run('completed')]);
      fs.appendFileSync(file, '{"type":"workflow_complete"}\n');
    };
    const r = await waitRun(p, UUID, 'claude:wait', { signals: new EventEmitter(), ...FAST, ...quiet, onPause });
    assert.ok(asked[10] - asked[0] <= 2, `questions at each look: ${asked.join(', ')}`);
    assert.equal(asked.length, 11, 'the wait ends at the look after the last line');
    assert.equal(r.status, 'completed');
  });

  test('a quiet log does not hide that the owner process has gone', async (t) => {
    quietLog(t);
    runs([run('running', { metadata: { execution_owner: { host: os.hostname(), pid: DEAD_PID } } })]);
    const kill = process.kill;
    let ownerLives = true;
    t.mock.method(process, 'kill', (pid, signal) => (pid === DEAD_PID && ownerLives ? true : kill(pid, signal)));
    let looks = 0;
    const onPause = () => { if (++looks === 6) ownerLives = false; };
    const r = await waitRun(p, UUID, 'claude:wait', { signals: new EventEmitter(), ...FAST, ...quiet, onPause });
    assert.equal(r.verdict, 'stale');
    assert.equal(looks, 6, 'the next look sees it');
  });

  test('the last answer holds for a quiet log of a running run, and for less than two minutes', async (t) => {
    const { statusAsker } = await import('../src/run-wait.mjs');
    assert.equal(typeof statusAsker, 'function', 'the shared helper exists');
    const file = quietLog(t);
    const grow = () => fs.appendFileSync(file, '{"type":"step"}\n');
    let now = 0;
    // Looks every 15 seconds; each look tells whether it asked Archon.
    const looks = async (count, answer, { status = statusAsker({ clock: () => now }), id = UUID } = {}) => {
      const asked = [];
      for (let i = 0; i < count; i++, now += 15000) {
        let question = 0;
        assert.equal(await status(id, () => { question++; return answer; }), answer);
        asked.push(question);
      }
      return asked;
    };
    const status = statusAsker({ clock: () => now });
    const going = run('running', { transcript_path: file });
    // The first answer names the log; two questions at one size later it holds until it is two minutes old.
    assert.deepEqual(await looks(12, going, { status }), [1, 1, 1, 0, 0, 0, 0, 0, 0, 0, 1, 0]);
    grow();
    assert.deepEqual(await looks(4, going, { status }), [1, 1, 0, 0], 'a grown log is asked about, and once more');
    assert.deepEqual(await looks(1, going, { status, id: 'another-run' }), [1], 'an answer never stands for another run');
    const every = [1, 1, 1, 1, 1];
    for (const [what, answer] of [
      ['a paused run', { ...going, status: 'paused' }],
      ['a missing log', { ...going, transcript_path: path.join(root, 'logs/none.jsonl') }],
      ['an answer without a log', run('running')],
      ['a failed answer', null],
      ['an owner that has gone', { ...going, metadata: { execution_owner: { host: os.hostname(), pid: DEAD_PID } } }],
    ]) assert.deepEqual(await looks(5, answer), every, what);
    // The supervisor asks without blocking: the size is the one from before the question, so a line written during it counts.
    const late = statusAsker({ clock: () => now });
    for (let i = 0; i < 3; i++) await late(UUID, async () => { if (i === 2) grow(); return going; });
    assert.deepEqual(await looks(3, going, { status: late }), [1, 1, 0], 'a line written during a question');
  });

  test('progress lines come while the run goes, then the run is recorded as --check does', async () => {
    const log = progress();
    const wait = waitRun(p, UUID, 'claude:wait', { signals: new EventEmitter(), ...FAST, say: log.say });
    const first = await log.next(/running/);
    assert.match(first, /^hb: run abcdef01-.* running; UNSUPERVISED \(no detached supervisor started this run\); its spend limit is not enforced here; nothing is cancelled$/);
    runs([run('completed')]);
    const r = await wait;
    assert.equal(r.status, 'completed');
    assert.equal(r.verdict, 'blocked');
    assert.equal(calls('cancel').length, 0, 'a wait cancels nothing');
    assert.equal(RECORD_REFS(), '', 'the record lock is released');
  });

  // DH-3159: every engine home answered that it does not hold the run, so no later poll can end this wait.
  test('a wait on a run no engine home knows any more ends and names the close command of a landing only', async (t) => {
    const journal = path.join(p, '.harness/integration', `${UUID}.json`);
    t.after(() => fs.rmSync(path.dirname(journal), { recursive: true, force: true }));
    for (const landing of [true, false]) {
      runs([run('running')]);
      unflag('get.forgotten');
      if (landing) {
        fs.mkdirSync(path.dirname(journal), { recursive: true });
        fs.writeFileSync(journal, JSON.stringify({ v: 1, run: UUID, task: 'DH-1', actor: 'claude:wait', integration: 'main', phase: 'running' }));
      } else fs.rmSync(journal);
      const signals = new EventEmitter();
      let polls = 0;
      // The run is gone after the first look; a second pause means the wait went on, so the test ends it.
      const r = await waitRun(p, UUID, 'claude:wait', { signals, ...FAST, ...quiet, onPause: () => { flag('get.forgotten'); if ((polls += 1) === 2) signals.emit('SIGTERM'); } });
      assert.equal(r.exitCode, 1, r.message);
      assert.match(r.message, new RegExp(`no engine home knows run ${UUID}`));
      assert.equal(r.message.includes(`hb run --check ${UUID} --close --as claude:wait`), landing, r.message);
      assert.equal(r.message.includes('--close'), landing, r.message);
    }
  });

  // DH-2857: a run whose check waits for a place looked like a hanging one.
  test('the running line says that a check waits for a place, since when and who holds it', async (t) => {
    const places = placeFolder(t, home);
    // This process is the waiter. On Windows a record older than the process belongs to a previous waiter.
    // Distinguish the minute in the record from the real clock when the log is read.
    const since = new Date(Date.now() + 2 * 60_000).toISOString();
    const minute = since.slice(0, 16).replace('T', ' ');
    places.hold(1, 'holder-run', '/work/other-project');
    // A killed waiter leaves its file; it says nothing about the run now.
    places.wait(UUID, { pid: DEAD_PID, start: null });
    const log = progress();
    let polls = 0;
    const onPause = () => {
      polls++;
      if (polls === 1) places.wait(UUID, { at: Date.parse(since) });
      if (polls === 3) places.clear();
      if (polls === 4) runs([run('completed')]);
    };
    await waitRun(p, UUID, 'claude:wait', { signals: new EventEmitter(), ...FAST, say: log.say, onPause });
    const today = `hb: run ${UUID} running; UNSUPERVISED (no detached supervisor started this run); its spend limit is not enforced here; nothing is cancelled`;
    assert.deepEqual(log.lines.slice(0, 3), [today,
      today.replace('running;', `running, waits for a place for its checks since ${minute} UTC, held by run holder-run of other-project;`), today]);
  });

  // DH-1347: the running line prints once, then only when its text changes or the repeat interval has passed.
  test('the running line prints only when its text changes or five minutes after the last print', async () => {
    const log = progress();
    const clock = { t: 0 };
    const counts = [];
    const onPause = () => {
      counts.push(log.lines.length);
      if (counts.length === 3) runs([run('queued')]);
      if (counts.length === 4) clock.t += 300000;
      if (counts.length === 5) runs([run('completed')]);
    };
    const r = await waitRun(p, UUID, 'claude:wait', { signals: new EventEmitter(), ...FAST, say: log.say, onPause, clock: () => clock.t, repeatMs: 300000 });
    assert.equal(r.verdict, 'blocked');
    assert.deepEqual(counts, [1, 1, 1, 2, 3], 'three unchanged polls print one line; a change prints a second; five minutes later the line repeats');
    assert.match(log.lines[0], / running; /);
    assert.match(log.lines[1], / queued; /);
    assert.equal(log.lines[2], log.lines[1]);
  });

  test('after a slow status read the wait sleeps only what is left of its line interval, and not at all after a read that took longer', async () => {
    assert.deepEqual([lineWait(20000), lineWait(30000), lineWait(0), lineWait(300, 200)], [5000, 0, 25000, 0]);
    // The stand-in's read hangs until readMs ends it: each read takes at least 300 ms. The line interval is shortened for
    // this case (the pure checks above pin the product default) so the wait costs what it tests, not 25 real seconds.
    flag('get.hang');
    for (const [lineMs, most] of [[3000, 2700], [200, 0]]) {
      const sig = new EventEmitter();
      const paused = new EventEmitter();
      const pauses = [];
      const wait = waitRun(p, UUID, 'claude:wait', { signals: sig, readMs: 300, lineMs, ...quiet, onPause: (ms) => { pauses.push(ms); paused.emit('pause'); } });
      await new Promise((resolve) => paused.once('pause', resolve));
      sig.emit('SIGINT');
      assert.equal((await wait).verdict, 'interrupted');
      assert.ok(pauses[0] <= most && (most === 0 || pauses[0] > 0), `lineMs ${lineMs}: paused ${pauses[0]} ms`);
    }
  });

  test('a hung status read keeps progress going; SIGINT ends the wait within the read bound, cancels nothing and says the run continues', async () => {
    flag('get.hang');
    const log = progress();
    const sig = new EventEmitter();
    const started = performance.now();
    const wait = waitRun(p, UUID, 'claude:wait', { signals: sig, ...FAST, readMs: 500, say: log.say });
    await log.next(/status not read/);
    sig.emit('SIGINT');
    const r = await wait;
    assert.ok(performance.now() - started < 30000, 'the wait ends within the bound of the status read in progress');
    assert.equal(r.verdict, 'interrupted');
    assert.equal(r.exitCode, 130);
    assert.match(r.message, new RegExp(`^hb: SIGINT received; run ${UUID} is not reported and keeps going; nothing cancelled; wait again with: hb run --wait ${UUID} --as claude:wait$`));
    assert.equal(calls('cancel').length, 0);
    assert.equal(calls('abandon').length, 0);
  });

  test('an interrupted wait cancels nothing, and a later wait picks the run up with the same result', async () => {
    flag('get.hang');
    const log = progress();
    const sig = new EventEmitter();
    const wait = waitRun(p, UUID, 'claude:wait', { signals: sig, ...FAST, say: log.say });
    await log.next(/status not read/);
    sig.emit('SIGINT');
    assert.equal((await wait).verdict, 'interrupted');
    unflag('get.hang');
    runs([run('completed')]);
    const again = await waitRun(p, UUID, 'claude:wait', { signals: new EventEmitter(), ...FAST, ...quiet });
    assert.equal(again.status, 'completed');
    assert.equal(again.verdict, 'blocked');
    assert.equal(calls('cancel').length, 0);
  });

  test('a pause ends the wait with status paused and records nothing; after the decision the next wait returns the run result', async () => {
    runs([run('paused')]);
    const first = await waitRun(p, UUID, 'claude:wait', { signals: new EventEmitter(), ...FAST, ...quiet });
    assert.equal(first.status, 'paused');
    assert.equal(first.verdict, 'paused');
    assert.equal(first.recorded, null);
    assert.equal(RECORD_REFS(), '');
    assert.equal(first.quotaStops, undefined, 'a generic pause has no quota evidence');
    assert.deepEqual(runsLines().filter((l) => l.quotaStop), []);
    runs([run('completed')]);
    const second = await waitRun(p, UUID, 'claude:wait', { signals: new EventEmitter(), ...FAST, ...quiet });
    assert.equal(second.status, 'completed');
    assert.equal(second.verdict, 'blocked');
    assert.equal(calls('cancel').length, 0);
  });

  test('a paused decision run records the artifacts line and run record its interpretation reads (DH-1175)', async () => {
    const items = ['coordinator: choose the recorded path'];
    fs.writeFileSync(path.join(artifacts, 'implement-stop.json'), JSON.stringify({ coordinatorItems: items, remaining: items }));
    runs([run('paused', { workflow_name: 'hornbook-task', completed_at: null, metadata: { wait: { kind: 'attention', nodeId: 'implement-decision-wait', form: 'message', pauseId: 'occ-1', waitingSince: '2026-01-02T03:04:05.000Z' } } })]);
    const r = await checkRun(p, UUID, 'claude:coord');
    await checkRun(p, UUID, 'claude:coord');
    assert.equal(r.status, 'paused');
    assert.equal(r.verdict, 'paused');
    assert.equal(r.recorded, null, 'a paused run records no receipt');
    const line = runsLines().find((x) => x.run === UUID && x.verdict === 'paused');
    assert.ok(line, 'the paused check writes the journal line hb task interpret finds the run from');
    assert.equal(line.artifacts, artifacts);
    const record = JSON.parse(fs.readFileSync(path.join(artifacts, 'run-record.json'), 'utf8'));
    assert.equal(record.run, UUID);
    assert.equal(record.status, 'paused');
    assert.deepEqual(record.decisionWait.items, items);
    // DH-3016: both checks saw one pause, which began when the run started to wait; the row's own time stays null.
    assert.equal(line.at, null);
    const { incidents } = readMetricSources(p).reliability;
    assert.deepEqual(incidents.map((i) => [i.outcome, i.at, i.end]), [['paused', timestamp('2026-01-02T03:04:05.000Z'), null]]);
    // The file keeps its artifacts across tests; leave neither the record nor the stop behind for a later case.
    fs.rmSync(path.join(artifacts, 'run-record.json'), { force: true });
    fs.rmSync(path.join(artifacts, 'implement-stop.json'), { force: true });
  });

  // DH-3016: hb writes the cause into the verdict line, because a resume overwrites the run record that shows it.
  for (const [what, error] of [
    ['provider', "Loop 'x' iteration 1 failed: provider reported transient: API Error: Can't reach the API server — check your internet or DNS (EAI_AGAIN)"],
    ['Git host', "Bash node 'x' failed [exit 1] running 'bash': GATE FAILED: git fetch exited 128: fatal: unable to access 'https://git.example.invalid/o/r/': Could not resolve host: git.example.invalid"],
  ]) {
    test(`a run that could not reach its ${what} keeps that cause after a resume that passed`, async () => {
      const unreachable = () => {
        const { rows } = countWindow(readMetricSources(p), [timestamp('2026-01-02'), timestamp('2026-01-03')]);
        return [rows.find((r) => r.dimensions.cause === 'unreachable')?.value, periodEvidence({}, rows, null).runs.unreachable];
      };
      const ended = (status, at, node) => runs([run(status, { working_path: p, started_at: '2026-01-02T01:00:00.000Z', completed_at: at, nodes: [{ nodeId: 'x', ...node }] })]);
      ended('failed', '2026-01-02T02:00:00.000Z', { state: 'failed', error });
      assert.equal((await checkRun(p, UUID, 'claude:coord')).verdict, 'blocked');
      assert.deepEqual(unreachable(), [1, 1]);
      ended('completed', '2026-01-02T04:00:00.000Z', { state: 'completed' });
      assert.equal((await checkRun(p, UUID, 'claude:coord')).verdict, 'passed');
      assert.deepEqual(unreachable(), [1, 1]);
      fs.rmSync(path.join(artifacts, 'run-record.json'), { force: true });
    });
  }

  test('wait returns the completed result when the owner exits during the first read', async (t) => {
    runs([run('running', { metadata: { execution_owner: { host: os.hostname(), pid: DEAD_PID } } })]);
    const kill = process.kill;
    t.mock.method(process, 'kill', (pid, signal) => {
      if (pid !== DEAD_PID) return kill(pid, signal);
      assert.equal(signal, 0);
      runs([run('completed')]);
      throw Object.assign(new Error('owner exited'), { code: 'ESRCH' });
    });
    const r = await waitRun(p, UUID, 'claude:wait', { ...FAST, ...quiet, onPause: () => assert.fail('unexpected poll delay') });
    assert.equal(r.verdict, 'blocked'); // The completed fixture lacks the required gate.
    assert.equal(r.status, 'completed');
  });

  test('a run whose owner process on this machine has gone is reported stale, with the abandon command', async () => {
    runs([run('running', { metadata: { execution_owner: { host: os.hostname(), pid: deadPid() } } })]);
    const r = await waitRun(p, UUID, 'claude:wait', { signals: new EventEmitter(), ...FAST, ...quiet });
    assert.equal(r.verdict, 'stale');
    assert.equal(r.exitCode, 1);
    assert.match(r.message, /is marked running but its owner, process \d+ on this machine, has gone; release it with: (?:& )?'.*' workflow abandon abcdef01-[0-9a-f-]+\. Archon's workflow abandon removes the run's worktree with any uncommitted files and keeps its branch\.$/);
  });

  test('check on a run still going reports running at once and records nothing', async () => {
    const r = await checkRun(p, UUID, 'claude:check');
    assert.equal(r.verdict, 'running');
    assert.equal(r.recorded, null);
    assert.ok(!fs.existsSync(path.join(p, '.harness/runs.jsonl')));
  });

  test('a waited hornbook-adjudicate run prints only its proposal bytes on stdout, with the digest of inspection on stderr, and records nothing', () => {
    const proposal = Buffer.from('{"dispositions":[]}\n');
    const art = path.join(root, 'artifacts/runs', UUID);
    fs.mkdirSync(art, { recursive: true });
    fs.writeFileSync(path.join(art, 'proposal.json'), proposal);
    runs([{ id: UUID, workflow_name: 'hornbook-adjudicate', status: 'completed', metadata: {}, user_message: 'DH-1 task', working_path: p,
      transcript_path: path.join(root, 'logs', `${UUID}.jsonl`), nodes: [{ nodeId: 'x', state: 'completed' }] }]);
    const digest = createHash('sha256').update(proposal).digest('hex');
    const cli = spawnSync(process.execPath, [path.join(ROOT, 'bin/hb.mjs'), 'run', '--wait', UUID, '--as', 'claude:wait', '--project', p], { encoding: 'utf8', windowsHide: true });
    assert.equal(cli.status, 0, cli.stderr);
    assert.equal(cli.stdout, proposal.toString(), 'stdout is exactly the proposal bytes');
    assert.match(cli.stderr, new RegExp(`sha256 ${digest}`));
    // Only the verification line is written; no receipt is recorded for an adjudication, and the lock is released.
    assert.equal(runsLines().filter((l) => l.run === UUID).length, 1);
    assert.equal(RECORD_REFS(), '');
  });
}

// DH-882: a run Archon reports active may not have written provenance.json yet; the wait says so and polls, within a limit.
// Each case is its own top-level test: the group is not a test, and its sum hid the individual cases from a report.
{
  const starting = (file = path.join(root, 'nowhere/provenance.json')) => Object.assign(new Error(`run ${UUID} has no readable provenance; restore its recorded artifacts and retry`), { starting: file });
  // A fake clock: sleeping moves it, so ten minutes of waiting take no time.
  const fake = (readable = () => false) => {
    const c = { t: 0, sleeps: [], said: [], options: null };
    c.options = { runId: UUID, actor: 'claude:wait', readable, now: () => c.t, sleep: async (ms) => { c.sleeps.push(ms); c.t += ms; }, say: (m) => c.said.push(m) };
    return c;
  };

  test('a run still active at the 10-minute limit ends the wait: it names the limit, says the run keeps going and nothing was recorded, and gives the command to wait again', async () => {
    const c = fake();
    let reads = 0;
    await assert.rejects(untilStarted(async () => { reads++; throw starting(); }, c.options), (e) => {
      assert.equal(e.message, `run ${UUID} still has no readable provenance.json after 10 minutes; it keeps going and nothing was recorded; wait again with: hb run --wait ${UUID} --as claude:wait`);
      return true;
    });
    assert.equal(c.t, 600000);
    assert.deepEqual(c.said, [`hb: run ${UUID} is still starting: its provenance.json is not written yet; waiting up to 10 minutes for it`]);
    // The file is looked at every 2 seconds, the full verified read only about every 25 seconds.
    assert.deepEqual([...new Set(c.sleeps)], [2000]);
    assert.ok(reads > 2 && reads <= 26, `${reads} full reads in ten minutes`);
  });

  test('a short limit reads in whole seconds in the still-starting line and the limit message', async () => {
    const c = fake();
    c.options.limitMs = 5000;
    await assert.rejects(untilStarted(async () => { throw starting(); }, c.options), (e) => {
      assert.equal(e.message, `run ${UUID} still has no readable provenance.json after 5 seconds; it keeps going and nothing was recorded; wait again with: hb run --wait ${UUID} --as claude:wait`);
      return true;
    });
    assert.deepEqual(c.said, [`hb: run ${UUID} is still starting: its provenance.json is not written yet; waiting up to 5 seconds for it`]);
    assert.ok(c.t >= 5000, `the limit was reached (${c.t} ms)`);
  });

  test('when the file turns readable the full read is repeated at once and the wait carries on', async () => {
    const file = path.join(root, 'fake/provenance.json');
    const looked = [];
    const c = fake((f) => { looked.push(f); return c.t >= 6000; });
    let reads = 0;
    const result = await untilStarted(async () => { reads++; if (c.t < 6000) throw starting(file); return 'host'; }, c.options);
    assert.equal(result, 'host');
    assert.equal(c.t, 6000);
    assert.equal(reads, 2);
    assert.deepEqual([...new Set(looked)], [file]);
    assert.equal(c.said.length, 1, 'the still-starting line comes once');
  });

  test('a refusal that is not a starting run goes out at once, with no line and no polling', async () => {
    const c = fake();
    const refusal = new Error(`run ${UUID} has no readable provenance; restore its recorded artifacts and retry`);
    await assert.rejects(untilStarted(async () => { throw refusal; }, c.options), (e) => e === refusal);
    assert.deepEqual([c.said, c.sleeps], [[], []]);
  });

  test('a run that ends while the wait polls is refused at its next full read, not at the limit', async () => {
    const c = fake();
    const refusal = new Error(`run ${UUID} has no readable provenance; restore its recorded artifacts and retry`);
    let reads = 0;
    await assert.rejects(untilStarted(async () => { if (++reads === 1) throw starting(); throw refusal; }, c.options), (e) => e === refusal);
    assert.equal(reads, 2);
    assert.ok(c.t > 0 && c.t < 60000, `ended at ${c.t} ms`);
    assert.equal(c.said.length, 1);
  });

  test('a run whose provenance is readable at once is read once, with nothing said', async () => {
    const c = fake();
    assert.equal(await untilStarted(async () => 'host', c.options), 'host');
    assert.deepEqual([c.said, c.sleeps], [[], []]);
  });

  test('the artifacts folder comes only from an absolute transcript_path', () => {
    assert.equal(runArtifactsOf({ transcript_path: path.join(root, 'logs', `${UUID}.jsonl`) }, UUID), artifacts);
    for (const transcript_path of [undefined, null, 'logs/x.jsonl', 'artifacts/runs/provenance.json']) {
      assert.equal(runArtifactsOf({ transcript_path }, UUID), null, `transcript_path ${transcript_path}`);
    }
  });

  test('a starting run without a path to watch is never looked for; only the timed full reads repeat', async () => {
    const looked = [];
    const c = fake((f) => { looked.push(f); return true; });
    let reads = 0;
    const result = await untilStarted(async () => { reads++; if (reads < 3) throw starting(null); return 'host'; }, c.options);
    assert.equal(result, 'host');
    assert.deepEqual(looked, [], 'no file is read');
    assert.equal(reads, 3);
    assert.ok(c.t >= 50000, `the full read repeats on its 25-second timer (${c.t} ms)`);
    assert.equal(c.said.length, 1, 'the still-starting line is printed once');
  });

  test('a starting run whose local owner is gone is reported stale at its first full read, with nothing said and no polling', async () => {
    const c = fake();
    let reported = 0;
    c.options.onStale = (detail) => { reported++; assert.equal(detail.workflow_name, 'hornbook-selftest'); return `stale report of ${UUID}`; };
    await assert.rejects(untilStarted(async () => {
      throw Object.assign(starting(), { detail: { workflow_name: 'hornbook-selftest', metadata: { execution_owner: { host: os.hostname(), pid: deadPid() } } } });
    }, c.options), (e) => {
      assert.equal(e.message, `stale report of ${UUID}`);
      assert.equal(e.exitCode, 1);
      return true;
    });
    assert.equal(reported, 1);
    assert.deepEqual([c.said, c.sleeps], [[], []], 'the limit is never reached and nothing is polled');
  });

  test('a starting run owned by another host is not stale: the wait keeps polling', async () => {
    const c = fake();
    let reported = 0;
    c.options.onStale = () => { reported++; return 'stale'; };
    let reads = 0;
    const result = await untilStarted(async () => {
      if (++reads === 1) throw Object.assign(starting(), { detail: { metadata: { execution_owner: { host: 'another-host', pid: deadPid() } } } });
      return 'host';
    }, c.options);
    assert.equal(result, 'host');
    assert.equal(reported, 0);
    assert.equal(reads, 2);
  });

  test('a stop signal in the starting phase ends the wait with 128 plus its number, the keeps-going line and the wait-again command', async () => {
    for (const [signal, code] of [['SIGINT', 130], ['SIGTERM', 143], ['SIGHUP', 129]]) {
      const sig = new EventEmitter();
      const c = fake();
      c.options.signals = sig;
      c.options.sleep = async (ms) => { c.t += ms; sig.emit(signal); };
      await assert.rejects(untilStarted(async () => { throw starting(); }, c.options), (e) => {
        assert.equal(e.exitCode, code, signal);
        assert.equal(e.message, `${signal} received; run ${UUID} is still starting and keeps going; nothing cancelled; wait again with: hb run --wait ${UUID} --as claude:wait`);
        return true;
      });
      assert.equal(c.said.length, 1, `${signal}: the still-starting line is printed once`);
      assert.equal(sig.listenerCount(signal), 0, `${signal}: the handler is removed`);
      assert.deepEqual(calls('cancel'), [], `${signal}: nothing is cancelled`);
    }
  });

  {
    const HB = path.join(ROOT, 'bin/hb.mjs');
    const file = path.join(artifacts, 'provenance.json');
    const written = fs.readFileSync(file);
    const noActor = (() => { const env = { ...process.env }; delete env.HB_ACTOR; return env; })();
    // Bounded: a refused wait that wrongly polls for a starting run is stopped rather than hanging the file. Five minutes is
    // more than a busy computer needs and less than the ten after which hb itself gives up on a starting run.
    const cli = (args, env = process.env, timeout = 300000) => spawnSync(process.execPath, [HB, 'run', ...args, '--project', p], { encoding: 'utf8', windowsHide: true, env, timeout });
    const refusal = `hb: run ${UUID} has no readable provenance; restore its recorded artifacts and retry`;
    // Each case starts with no provenance.json and leaves the recorded one behind, as the suite hooks did.
    const cliTest = (name, body) => test(name, async (t) => {
      fs.rmSync(file, { force: true });
      try { return await body(t); } finally { fs.writeFileSync(file, written); }
    });
    // A child whose stderr is collected and waited on until a line or its exit, whichever comes first.
    const watched = (args, cwd) => {
      const child = spawnWait([HB, 'run', ...args, '--project', p], { cwd });
      const seen = new EventEmitter();
      const state = { err: '', child };
      child.stderr.on('data', (b) => { state.err += b; seen.emit('data'); });
      const exit = new Promise((resolve, reject) => { child.once('error', reject); child.once('close', resolve); });
      const line = (re) => new Promise((resolve) => {
        const check = () => { if (re.test(state.err)) { seen.off('data', check); resolve('line'); } };
        seen.on('data', check);
        check();
      });
      return { state, exit, line };
    };

    cliTest('a decision pause records the run and prints the interpret and answer route', () => {
      fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(written), task: 'Backlog task DH-1 - do it' }));
      const items = ['coordinator: choose the recorded path'];
      fs.writeFileSync(path.join(artifacts, 'implement-stop.json'), JSON.stringify({ coordinatorItems: items, remaining: items }));
      runs([run('paused', { workflow_name: 'hornbook-task', metadata: { wait: { kind: 'attention', nodeId: 'implement-decision-wait', form: 'message', pauseId: 'occ-1' } } })]);
      try {
        const r = cli(['--check', UUID, '--as', 'claude:coord']);
        assert.equal(r.status, 0, r.stderr);
        assert.match(r.stdout, new RegExp(`record each answer with hb task interpret DH-1 --run ${UUID} --question '<item>'`));
        assert.match(r.stdout, new RegExp(`then continue with: hb run --answer ${UUID} --as claude:coord`));
        // The brief writes nothing; this check's record is what hb task interpret reads the run from.
        assert.equal(JSON.parse(fs.readFileSync(path.join(artifacts, 'run-record.json'), 'utf8')).status, 'paused');
      } finally {
        fs.rmSync(path.join(artifacts, 'run-record.json'), { force: true });
        fs.rmSync(path.join(artifacts, 'implement-stop.json'), { force: true });
      }
    });

    cliTest('a running run without provenance.json is waited for with one still-starting line, then recorded once the file is readable', async () => {
      const proposal = Buffer.from('{"dispositions":[]}\n');
      fs.writeFileSync(path.join(artifacts, 'proposal.json'), proposal);
      const child = spawn(process.execPath, [HB, 'run', '--wait', UUID, '--as', 'claude:wait', '--project', p], { windowsHide: true });
      let out = '';
      let err = '';
      const seen = new EventEmitter();
      child.stdout.on('data', (b) => { out += b; });
      child.stderr.on('data', (b) => { err += b; seen.emit('data'); });
      const exit = new Promise((resolve, reject) => { child.once('error', reject); child.once('close', resolve); });
      const line = new Promise((resolve) => { const check = () => { if (/still starting/.test(err)) { seen.off('data', check); resolve('line'); } }; seen.on('data', check); });
      try {
        assert.equal(await Promise.race([line, exit.then((code) => `exit ${code}: ${err}`)]), 'line');
        // The run ends and its first record appears: the end is set first so a read in between finds a finished run.
        runs([{ id: UUID, workflow_name: 'hornbook-adjudicate', status: 'completed', metadata: {}, user_message: 'DH-1 task', working_path: p, transcript_path: path.join(root, 'logs', `${UUID}.jsonl`), nodes: [{ nodeId: 'x', state: 'completed' }] }]);
        fs.writeFileSync(file, written);
        assert.equal(await exit, 0, err);
        assert.equal(out, proposal.toString());
        assert.deepEqual(err.split('\n').filter((l) => /still starting/.test(l)), [`hb: run ${UUID} is still starting: its provenance.json is not written yet; waiting up to 10 minutes for it`]);
      } finally {
        child.kill();
      }
    });

    cliTest('a run Archon reports ended or paused with no readable provenance.json is refused at once, with nothing recorded', () => {
      for (const status of ['completed', 'paused']) {
        runs([run(status, { working_path: p, nodes: [] })]);
        fs.rmSync(path.join(artifacts, 'run-record.json'), { force: true });
        const r = cli(['--wait', UUID, '--as', 'claude:wait']);
        assert.equal(r.status, 1, `${status}: ${r.stderr}`);
        assert.equal(r.stderr.trim(), refusal);
        assert.ok(!fs.existsSync(path.join(artifacts, 'run-record.json')));
        assert.equal(runsLines().filter((l) => l.run === UUID).length, 0);
      }
    });

    cliTest('a --wait that is refused for its usage, including --reconcile and --close, does not poll for a starting run', () => {
      for (const [args, message] of [
        [['--wait', UUID], /--wait <run-id> needs --as/],
        [['--wait', UUID, '--as', 'claude:wait', '--task', 'DH-1'], /--wait <run-id> does not go with --task/],
        [['--wait', UUID, '--as', 'claude:wait', '--reconcile'], /--wait <run-id> does not go with --reconcile/],
        [['--wait', UUID, '--as', 'claude:wait', '--close'], /--wait <run-id> does not go with --close/],
      ]) {
        const r = cli(args, noActor);
        assert.equal(r.status, 1, `${args.join(' ')}: ${r.stderr}`);
        assert.match(r.stderr, message, args.join(' '));
        assert.doesNotMatch(r.stderr, /still starting/, args.join(' '));
        assert.equal(calls('get').length, 0, `${args.join(' ')}: the run is never read`);
      }
    });

    cliTest('SIGINT during the starting phase prints that the run keeps going and exits 130, recording nothing', async () => {
      const journal = runsLines();
      const { state, exit, line } = watched(['--wait', UUID, '--as', 'claude:wait']);
      try {
        assert.equal(await Promise.race([line(/still starting/), exit.then((code) => `exit ${code}: ${state.err}`)]), 'line', state.err);
        interrupt(state.child);
        assert.equal(await exit, 130, state.err);
        assert.deepEqual(runsLines(), journal);
        assert.deepEqual(calls('cancel'), []);
        assert.match(state.err, new RegExp(`hb: SIGINT received; run ${UUID} is still starting and keeps going; nothing cancelled; wait again with: hb run --wait ${UUID} --as claude:wait`));
        assert.ok(!fs.existsSync(path.join(artifacts, 'run-record.json')), 'nothing is recorded');
        assert.equal(runsLines().filter((l) => l.run === UUID && l.verdict).length, 0);
      } finally { state.child.kill(); await exit; }
    });

    cliTest('a starting run whose owner on this machine is gone is reported stale, not waited to the limit', () => {
      runs([run('running', { metadata: { execution_owner: { host: os.hostname(), pid: deadPid() } } })]);
      const r = cli(['--wait', UUID, '--as', 'claude:wait']);
      assert.equal(r.status, 1, r.stderr);
      assert.match(r.stderr, new RegExp(`hb: run ${UUID} \\(hornbook-selftest\\) is marked running but its owner, process \\d+ on this machine, has gone; release it with: (?:& )?'.+' workflow abandon ${UUID}\\. Archon's workflow abandon removes the run's worktree with any uncommitted files and keeps its branch\\.`));
      assert.doesNotMatch(r.stderr, /still starting/, 'the stale report comes at the first full read');
      assert.ok(!fs.existsSync(path.join(artifacts, 'run-record.json')), 'nothing is recorded');
      assert.equal(runsLines().filter((l) => l.run === UUID && l.verdict).length, 0);
    });

    cliTest('a run without an absolute transcript_path never reads a provenance.json relative to the working directory', async () => {
      const cwd = path.join(root, 'spawn-cwd');
      const decoy = path.join(cwd, 'artifacts/runs', UUID, 'provenance.json');
      fs.mkdirSync(path.dirname(decoy), { recursive: true });
      fs.writeFileSync(decoy, JSON.stringify({ release: 'test', baseline: '0'.repeat(40) }));
      runs([{ id: UUID, workflow_name: 'hornbook-selftest', status: 'running', metadata: {}, transcript_path: undefined, checkout_baseline: { commit: baseline } }]);
      const journal = runsLines();
      const { state, exit, line } = watched(['--wait', UUID, '--as', 'claude:wait'], cwd);
      try {
        assert.equal(await Promise.race([line(/still starting/), exit.then((code) => `exit ${code}: ${state.err}`)]), 'line', state.err);
        assert.doesNotMatch(state.err, /mismatched baseline/, 'the working-directory-relative decoy is never read');
        interrupt(state.child);
        assert.equal(await exit, 130, state.err);
        assert.deepEqual(runsLines(), journal);
        assert.deepEqual(calls('cancel'), []);
        assert.match(state.err, /SIGINT received; .*still starting and keeps going; nothing cancelled/);
      } finally { state.child.kill(); await exit; }
    });

    cliTest('--check on a running run without provenance.json keeps refusing at once', () => {
      const r = cli(['--check', UUID, '--as', 'claude:wait']);
      assert.equal(r.status, 1, r.stderr);
      assert.equal(r.stderr.trim(), refusal);
    });
  }
}

describe('hb run --retire settles a run whose artifacts are gone', () => {
  const HB = path.join(ROOT, 'bin/hb.mjs');
  const OTHER = '11111111-2222-4333-8444-555555555555';
  const artifactsOf = (id) => path.join(root, 'artifacts/runs', id);
  const journal = () => path.join(p, '.harness/runs.jsonl');
  const NO_ACTOR = (() => { const env = { ...process.env }; delete env.HB_ACTOR; return env; })();
  const retire = (extra = []) => spawnSync(process.execPath, [HB, 'run', '--retire', OTHER, '--as', 'claude:retire', '--reason', 'the run folder was deleted', ...extra, '--project', p], { encoding: 'utf8', windowsHide: true, env: NO_ACTOR });
  const cli = (args) => spawnSync(process.execPath, [HB, 'run', ...args, '--project', p], { encoding: 'utf8', windowsHide: true, env: NO_ACTOR });

  beforeEach(() => {
    runs([run('completed', { id: OTHER, working_path: p, nodes: [] })]);
    fs.rmSync(artifactsOf(OTHER), { recursive: true, force: true });
  });

  test('records one retirement line and writes no verdict or run record', () => {
    const result = retire();
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, new RegExp(`run ${OTHER} retired by claude:retire`));
    assert.match(result.stdout, /the run folder was deleted/);
    const [line, ...rest] = runsLines();
    assert.equal(rest.length, 0, 'exactly one line');
    assert.equal(line.run, OTHER);
    assert.equal(line.retired, true);
    assert.equal(line.reason, 'the run folder was deleted');
    assert.equal(line.by, 'claude:retire');
    assert.ok(Number.isFinite(Date.parse(line.retiredAt)), 'the line carries a time');
    assert.ok(!('verdict' in line), 'no verdict is invented');
    assert.ok(!fs.existsSync(path.join(artifactsOf(OTHER), 'run-record.json')), 'no run record is written');
  });

  test('refuses a run that is not settled, writing nothing', () => {
    runs([run('running', { id: OTHER })]);
    const result = retire();
    assert.equal(result.status, 1);
    assert.match(result.stderr, /not settled/);
    assert.ok(!fs.existsSync(journal()), 'nothing is written');
  });

  test('refuses a readable provenance, naming hb run --check, writing nothing', () => {
    fs.mkdirSync(artifactsOf(OTHER), { recursive: true });
    fs.writeFileSync(path.join(artifactsOf(OTHER), 'provenance.json'), JSON.stringify({ run: OTHER }));
    const result = retire();
    assert.equal(result.status, 1);
    assert.match(result.stderr, new RegExp(`hb run --check ${OTHER}`));
    assert.ok(!fs.existsSync(journal()));
  });

  test('a readable provenance keeps the hb run --check route', () => {
    fs.mkdirSync(artifactsOf(OTHER), { recursive: true });
    fs.writeFileSync(path.join(artifactsOf(OTHER), 'provenance.json'), JSON.stringify({ release: 'test', lockFingerprint, builder, baseline }));
    assert.equal(retire().status, 1, 'retirement refuses a run that can still be checked');
    assert.ok(!fs.existsSync(journal()));
    const checked = cli(['--check', OTHER, '--as', 'claude:check', '--json']);
    const summary = JSON.parse(checked.stdout);
    assert.equal(summary.run, OTHER);
    assert.equal(summary.verdict, 'blocked');
    assert.ok(!/no readable provenance/.test(JSON.stringify(summary)), 'the check still reads its artifacts');
    assert.equal(runsLines().filter((l) => l.run === OTHER && l.verdict).length, 1, 'the check records its verdict');
  });

  test('refuses without an actor or a nonblank reason, writing nothing', () => {
    const noActor = cli(['--retire', OTHER, '--reason', 'gone']);
    assert.equal(noActor.status, 1);
    assert.match(noActor.stderr, /needs --as/);
    const blankReason = cli(['--retire', OTHER, '--as', 'claude:retire', '--reason', '   ']);
    assert.equal(blankReason.status, 1);
    assert.match(blankReason.stderr, /needs --reason/);
    const noReason = cli(['--retire', OTHER, '--as', 'claude:retire']);
    assert.equal(noReason.status, 1);
    assert.match(noReason.stderr, /needs --reason/);
    assert.ok(!fs.existsSync(journal()));
  });

  test('refuses an unknown run id, writing nothing', () => {
    const result = cli(['--retire', '99999999-9999-4999-8999-999999999999', '--as', 'claude:retire', '--reason', 'gone']);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /not one of this project's runs/);
    assert.ok(!fs.existsSync(journal()));
  });

  test('refuses a recorded run but retires one whose only line is a paused verdict, and refuses a second retirement', () => {
    fs.writeFileSync(journal(), `${JSON.stringify({ run: OTHER, verdict: 'passed', at: new Date().toISOString() })}\n`);
    const recorded = retire();
    assert.equal(recorded.status, 1);
    assert.match(recorded.stderr, /already recorded with verdict passed/);
    assert.equal(runsLines().length, 1);
    fs.writeFileSync(journal(), `${JSON.stringify({ run: OTHER, verdict: 'paused', at: new Date().toISOString() })}\n`);
    assert.equal(retire().status, 0, 'a paused verdict is not a record');
    assert.equal(runsLines().length, 2);
    const again = retire();
    assert.equal(again.status, 1);
    assert.match(again.stderr, /already retired/);
    assert.equal(runsLines().length, 2);
  });
});

describe('one record lock per run', () => {
  const holder = (pid, host = os.hostname()) => {
    const blob = spawnSync('git', ['hash-object', '-w', '--stdin'], { cwd: p, input: JSON.stringify({ host, pid, token: 'x', at: new Date().toISOString() }) + '\n', encoding: 'utf8', windowsHide: true }).stdout.trim();
    const ok = spawnSync('git', ['update-ref', `refs/hb/record/${UUID}`, blob, '0'.repeat(40)], { cwd: p, windowsHide: true }).status === 0;
    assert.ok(ok, 'the test made its holder');
    return blob;
  };
  // A blob that is not JSON: the ref holds it, and no holder can be read from it.
  const unreadable = () => {
    const junk = spawnSync('git', ['hash-object', '-w', '--stdin'], { cwd: p, input: 'not json\n', encoding: 'utf8', windowsHide: true }).stdout.trim();
    spawnSync('git', ['update-ref', `refs/hb/record/${UUID}`, junk, '0'.repeat(40)], { cwd: p, windowsHide: true });
  };
  const finished = () => runs([run('completed')]);

  test('a lock left by a process that is gone is reclaimed, the run is recorded once and no lock remains', async () => {
    holder(deadPid());
    finished();
    const r = await checkRun(p, UUID, 'claude:check', { lock: { waitMs: 3000, pollMs: 20, say: () => {} } });
    assert.equal(r.verdict, 'blocked');
    assert.equal(runsLines().filter((l) => l.run === UUID && l.verdict).length, 1);
    assert.equal(RECORD_REFS(), '');
  });

  test('a lock held by a live process on this machine is never removed; the caller refuses with nothing recorded', async () => {
    const blob = holder(process.pid);
    finished();
    await assert.rejects(checkRun(p, UUID, 'claude:check', { lock: { waitMs: 200, pollMs: 20, say: () => {} } }), /is being recorded by process \d+ on .*; waited 60 seconds; nothing recorded/);
    assert.ok(RECORD_REFS().includes(`refs/hb/record/${UUID}`), 'the lock is still there');
    assert.equal(spawnSync('git', ['cat-file', '-t', blob], { cwd: p, encoding: 'utf8', windowsHide: true }).stdout.trim(), 'blob');
    assert.ok(!fs.existsSync(path.join(p, '.harness/runs.jsonl')), 'nothing recorded');
  });

  test('a lock held by another host, or whose blob cannot be read, is never removed', async () => {
    holder(deadPid(), 'another-host');
    finished();
    await assert.rejects(checkRun(p, UUID, 'claude:check', { lock: { waitMs: 150, pollMs: 20, say: () => {} } }), /nothing recorded/);
    assert.ok(RECORD_REFS().includes(`refs/hb/record/${UUID}`));
    spawnSync('git', ['update-ref', '-d', `refs/hb/record/${UUID}`], { cwd: p, windowsHide: true });
    unreadable();
    await assert.rejects(checkRun(p, UUID, 'claude:check', { lock: { waitMs: 150, pollMs: 20, say: () => {} } }), /nothing recorded/);
    assert.ok(RECORD_REFS().includes(`refs/hb/record/${UUID}`));
  });

  // DH-1347: a wait whose run has ended while its own supervisor still records it waits for that supervisor past the
  // usual limit, then reports the recorded verdict.
  test("a lock held by the run's own live supervisor is waited for past the usual limit, and the wait returns the recorded verdict", async () => {
    const log = path.join(root, 'supervisor.log');
    fs.writeFileSync(log, `supervisor-pid ${process.pid}\n`);
    fs.writeFileSync(path.join(p, '.harness/runs.jsonl'), `${JSON.stringify({ launch: 'l-1', run: UUID, workflow: 'hornbook-selftest', host: os.hostname(), token: 't', log })}\n`);
    const blob = holder(process.pid);
    finished();
    const said = progress();
    const wait = waitRun(p, UUID, 'claude:wait', { signals: new EventEmitter(), ...FAST, ...quiet, lock: { waitMs: 200, patientMs: 60000, pollMs: 20, say: said.say } });
    await said.next(/waiting for the record lock of run abcdef01-/);
    // Freed only after the lock's normal wait limit has passed: the old wait would have refused by then.
    await new Promise((resolve) => setTimeout(resolve, 400));
    assert.equal(spawnSync('git', ['update-ref', '-d', `refs/hb/record/${UUID}`, blob], { cwd: p, windowsHide: true }).status, 0);
    const r = await wait;
    assert.equal(r.verdict, 'blocked');
    assert.equal(runsLines().filter((l) => l.run === UUID && l.verdict).length, 1);
    assert.equal(RECORD_REFS(), '');
  });

  // DH-3073: each look at a held lock is a refused update-ref, then a rev-parse that names the holder. One step runs
  // between the two of each look; the clock moves only in a step, so no case waits for its limit.
  const atEachLook = (t, steps) => {
    t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
    const original = cp.spawnSync;
    cp.spawnSync = function (command, args, options) {
      if (command === 'git' && args.includes('rev-parse') && args.at(-1) === `refs/hb/record/${UUID}`) {
        assert.ok(steps.length, 'a look at the lock after the last step');
        steps.shift()();
      }
      return original.call(this, command, args, options);
    };
    syncBuiltinESMExports();
    t.after(() => { cp.spawnSync = original; syncBuiltinESMExports(); });
  };
  const free = (blob) => assert.equal(spawnSync('git', ['update-ref', '-d', `refs/hb/record/${UUID}`, blob], { cwd: p, windowsHide: true }).status, 0);

  test('a lock the supervisor frees in the middle of a look after the first minute still ends in the recorded verdict', async (t) => {
    const log = path.join(root, 'supervisor.log');
    fs.writeFileSync(log, `supervisor-pid ${process.pid}\n`);
    fs.writeFileSync(path.join(p, '.harness/runs.jsonl'), `${JSON.stringify({ launch: 'l-1', run: UUID, workflow: 'hornbook-selftest', host: os.hostname(), token: 't', log })}\n`);
    const blob = holder(process.pid);
    finished();
    const steps = [() => {}, () => t.mock.timers.tick(61000), () => free(blob)];
    atEachLook(t, steps);
    const r = await waitRun(p, UUID, 'claude:wait', { signals: new EventEmitter(), ...FAST, ...quiet, lock: { pollMs: 1, ...quiet } });
    assert.equal(r.verdict, 'blocked');
    assert.equal(steps.length, 0, 'the lock was freed in the middle of a look');
    assert.equal(runsLines().filter((l) => l.run === UUID && l.verdict).length, 1);
    assert.equal(RECORD_REFS(), '');
  });

  test('a holder nobody can name is refused one minute after the supervisor was last seen', async (t) => {
    const blob = holder(process.pid);
    const steps = [() => {}, () => t.mock.timers.tick(61000), () => { free(blob); unreadable(); }, () => t.mock.timers.tick(59000), () => t.mock.timers.tick(1000)];
    atEachLook(t, steps);
    await assert.rejects(withRecordLock(p, UUID, () => {}, { patient: (h) => h.pid === process.pid, pollMs: 1, ...quiet }), /is being recorded by another process; waited 60 seconds; nothing recorded/);
    assert.equal(steps.length, 0, 'refused before the minute was over');
    assert.ok(RECORD_REFS().includes(`refs/hb/record/${UUID}`), 'the lock is still there');
  });

  // DH-1347: the command line has no knob for the lock wait, so this guards the printed verdict and exit code only.
  test('hb run --wait on an ended run that records as blocked prints the verdict and exits 1', () => {
    finished();
    const cli = spawnSync(process.execPath, [path.join(ROOT, 'bin/hb.mjs'), 'run', '--wait', UUID, '--as', 'claude:wait', '--project', p], { encoding: 'utf8', windowsHide: true });
    assert.equal(cli.status, 1, cli.stderr);
    assert.match(cli.stdout, /blocked/);
    assert.equal(runsLines().filter((l) => l.run === UUID && l.verdict).length, 1);
    assert.equal(RECORD_REFS(), '');
  });

  test('two callers on one run are serialised: the second waits for the first, and says so', async () => {
    const order = [];
    const log = progress();
    let enter;
    const entered = new Promise((r) => { enter = r; });
    let leave;
    const leaving = new Promise((r) => { leave = r; });
    const first = withRecordLock(p, UUID, async () => { order.push('first in'); enter(); await leaving; order.push('first out'); }, { pollMs: 20, say: log.say });
    await entered;
    const second = withRecordLock(p, UUID, async () => { order.push('second in'); }, { pollMs: 20, say: log.say });
    await log.next(/waiting for the record lock of run abcdef01-/);
    leave();
    await Promise.all([first, second]);
    assert.deepEqual(order, ['first in', 'first out', 'second in']);
    assert.equal(log.lines.length, 1, 'it says so once');
    assert.equal(RECORD_REFS(), '');
  });
});
