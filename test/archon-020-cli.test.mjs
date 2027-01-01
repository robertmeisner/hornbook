import fs from 'node:fs';
import os from 'node:os';
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { spawnSync } from 'node:child_process';
import { projectArg } from './project-arg.mjs';
import { removeFolder } from './remove-folder.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { DEAD_PID, installDeadPid } from './dead-pid.mjs';
import { uncollected } from './uncollected.mjs';
import { writeRelease } from './release-fixture.mjs';
import { standInSource } from './archon-stand-in.mjs';
import { COORD, fixture, integrate, journal, journalDir, journalFiles } from './integrate-helpers.mjs';
import { placeStandIn } from './stand-in-binary.mjs';
import { nodeProgram } from './runtime-fakes.cjs';
import { writeFile, writeJson, writeJsonAtomic } from '../src/util.mjs';
import { archonEnv, archonProjects, gone, stopMessage } from '../src/archon.mjs';
import { cancelRun } from '../src/run-cancel.mjs';
import { runWorkflow } from '../src/run-start.mjs';
import { cancelDetached, launchDetached } from '../src/detach.mjs';
import { RUN_ID, spawnTaskArchon } from '../src/task-launch.mjs';

const id = '01234567-0000-4000-8000-000000000001';
const engine = '0.21.2';
const older = '0.20.2'; // runs that began on it are still followed and stopped
const platform = process.platform + '-' + process.arch;
const exe = path.basename(process.execPath);
const binOf = version => path.join(TEST_TMP, '.dev-harness/tools/archon', version, exe);
const bin = binOf(engine);
const shim = path.join(TEST_TMP, 'engine.cjs');
const project = path.join(TEST_TMP, 'demo');
for (const version of [engine, older]) placeStandIn(binOf(version), { source: nodeProgram() });
// While the flag wait.held stands, the follower's wait does not answer, so its run goes on until something ends it.
const heldWait = `if (process.argv[2] === 'wait' && require('fs').existsSync(${JSON.stringify(path.join(TEST_TMP, 'wait.held'))})) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 120000);
`;
// While the flag register.held stands, the next start that takes the list of exit codes is refused once, as Windows
// refuses it while the other start holds the file.
const heldList = `const heldFs = require('fs'), renameFile = heldFs.renameSync;
heldFs.renameSync = (from, to) => {
  if (String(from).endsWith('register.exits')) {
    let held = true;
    try { heldFs.unlinkSync(${JSON.stringify(path.join(TEST_TMP, 'register.held'))}); } catch (e) { if (e.code !== 'ENOENT') throw e; held = false; }
    if (held) throw Object.assign(new Error('EPERM: operation not permitted, rename'), { code: 'EPERM' });
  }
  return renameFile(from, to);
};
`;
writeFile(shim, heldWait + heldList + standInSource({ STATE: TEST_TMP, UUID: id }) + `
// The supervisor's two-second pauses between its cancels only move its clock.
if (process.argv.includes('--supervise')) {
  const now = performance.now.bind(performance), pause = Atomics.wait;
  let skipped = 0;
  performance.now = () => now() + skipped;
  Atomics.wait = (array, index, value, ms) => { if (ms !== 2000) return pause(array, index, value, ms); skipped += ms; return 'timed-out'; };
}
// Advance the follower clock only after it has seen a pending inspection.
if (process.argv[1]?.endsWith('archon-follow.mjs') && require('fs').existsSync(require('path').join(stateDir, 'held'))) {
  let elapsed = 0;
  performance.now = () => elapsed;
  require('node:timers/promises').setTimeout = async () => { elapsed += 301000; };
  require('node:module').syncBuiltinESMExports();
}
`);
writeFile(path.join(TEST_TMP, 'cli.020'), '');
writeJson(path.join(project, '.harness/active.json'), { release: 'demo' });
writeRelease(path.join(project, '.harness/releases/demo'), {}, { tools: { archon: {
  version: engine, bin: { [platform]: exe }, assets: { [platform]: { name: 'unused', sha256: 'x' } },
} } });
Object.assign(process.env, { HB_HOME: TEST_TMP, ARCHON_HOME: path.join(TEST_TMP, 'home'),
  // An empty stand-in for /proc, so a kernel with session groups adds no call to the ones these cases compare.
  HB_TEST_PROC_ROOT: path.join(TEST_TMP, 'proc'),
  NODE_OPTIONS: ((process.env.NODE_OPTIONS ?? '') + ' --require=' + JSON.stringify(shim)).trim() });

async function launchOn(version, ...args) {
  const child = spawnTaskArchon(null, binOf(version), ['workflow', ...args], { cwd: project, env: process.env, engine: version });
  let output = '';
  for (const stream of [child.stdout, child.stderr]) stream.on('data', chunk => { output += chunk; });
  const [code] = await once(child, 'close');
  return { code, output };
}
const launch = (...args) => launchOn(engine, ...args);

test('start registers the checkout and passes a flag-only message', async () => {
  for (const [version, ...options] of [[engine], [engine, '--workflow-source', 'local'], [older]]) {
    const { code, output } = await launchOn(version, 'run', 'demo', ...options, 'hello world');
    assert.equal(code, 0, output);
    assert.equal(output.match(RUN_ID)?.[1], id);
  }
});
test('project list exposes the checkout and base branch to existing callers', () => {
  writeFile(path.join(TEST_TMP, 'registered'), '');
  const [row] = archonProjects(project);
  assert.deepEqual(row, { id: 'p1', name: 'demo', kind: 'git', key: 'demo', path: project, baseBranch: 'main',
    default_cwd: project, default_branch: 'main' });
  assert.equal(row.default_cwd, project);
  assert.equal(row.default_branch, 'main');
});
test('resume names the full run', async () => {
  writeJson(path.join(TEST_TMP, 'state.json'), { runs: [{ id, status: 'failed' }] });
  const { code, output } = await launch('resume', id);
  assert.equal(code, 0, output);
});
const log = path.join(TEST_TMP, 'operator.jsonl');
const commands = () => fs.readFileSync(log, 'utf8').trim().split('\n').map(line => JSON.parse(line));

test('a new run stops at a flagged request instead of changing its model, and a resumed run keeps its own config', async () => {
  for (const args of [['run', 'demo', 'hello world'], ['run', 'demo', '--workflow-source', 'local', 'hello world'],
    ['run', 'demo', 'hello world', '--adopt', id]]) {
    writeFile(log, '');
    const { code, output } = await launch(...args);
    assert.equal(code, 0, output);
    const [start] = commands();
    assert.ok(start.includes('--config'), JSON.stringify(start));
    assert.match(fs.readFileSync(start[start.indexOf('--config') + 1], 'utf8'), /^env:\r?\n  CLAUDE_CODE_DISABLE_REFUSAL_FALLBACK: "1"$/m);
    assert.equal(start[start.indexOf('--message') + 1], 'hello world');
    if (args.includes('--adopt')) assert.equal(start[start.indexOf('--adopt') + 1], id);
  }
  writeFile(log, '');
  const { code, output } = await launch('resume', id);
  assert.equal(code, 0, output);
  assert.equal(commands()[0].includes('--config'), false);
});

for (const flag of ['pending', 'stall', 'deadline']) {
  test('follows a ' + flag + ' response through completion', async t => {
    const file = path.join(TEST_TMP, flag);
    writeFile(file, '');
    t.after(() => fs.rmSync(file, { force: true }));
    writeFile(log, '');
    const { code, output } = await launch('run', 'demo', 'hello world');
    assert.equal(code, 0, output);
    assert.equal(output.match(RUN_ID)?.[1], id);
    const wait = ['workflow', 'wait', id, '--timeout', '3600', '--json'];
    assert.deepEqual(commands().slice(1), [flag === 'pending' ? ['trigger', 'inspect', 'receipt-1'] : wait, wait]);
  });
}

test('an accepted start held past five minutes remains supervised until completion', async t => {
  for (const flag of ['pending', 'held']) {
    const file = path.join(TEST_TMP, flag);
    writeFile(file, '');
    t.after(() => fs.rmSync(file, { force: true }));
  }
  writeFile(log, '');
  const { code, output } = await launch('run', 'demo', 'hello world');
  assert.equal(code, 0, output);
  assert.equal(output.match(RUN_ID)?.[1], id);
  assert.match(output, /^hb archon pending$/m);
  const inspect = ['trigger', 'inspect', 'receipt-1'];
  assert.deepEqual(commands().slice(1), [inspect, inspect, ['workflow', 'wait', id, '--timeout', '3600', '--json']]);
});

test('a start withdrawn while it waited ends with the refusal exit code and names no run', async t => {
  put(t, 'pending', '');
  put(t, 'pending.withdrawn', '');
  const { code, output } = await launch('run', 'demo', 'hello world');
  assert.equal(code, 2, output);
  assert.match(output, /^Archon refused: withdrawn: /m);
  assert.doesNotMatch(output, RUN_ID);
});

// DH-2852: the engine runs the workflow in a session of its own, not in the follower's; the run names that process once
// it is no longer pending.
test('the session of the process that executes the run gets the lowered niceness', { skip: process.platform === 'win32' && 'Windows has no session groups' }, async t => {
  const proc = process.env.HB_TEST_PROC_ROOT;
  const state = path.join(TEST_TMP, 'state.json');
  const session = path.join(proc, '4242', 'autogroup');
  t.after(() => { for (const file of [proc, state]) removeFolder(file); });
  writeFile(path.join(proc, 'self', 'autogroup'), '');
  for (const [host, want] of [[os.hostname(), String(Math.min(os.getPriority() + 10, 19))], ['another-host', '']]) {
    writeFile(session, '');
    writeFile(log, '');
    writeJsonAtomic(state, { runs: [{ id, status: 'pending', metadata: {} }] });
    let ended = false;
    const run = launch('run', 'demo', 'hello world').finally(() => { ended = true; });
    while (!ended && !fs.readFileSync(log, 'utf8').includes('"get"')) await delay(20);
    writeJsonAtomic(state, { runs: [{ id, status: 'running', metadata: { execution_owner: { host, pid: 4242 } } }] });
    const { code, output } = await run;
    assert.equal(code, 0, output);
    assert.equal(fs.readFileSync(session, 'utf8'), want, host);
  }
});
test('stop cancels then abandons a still active run', () => {
  writeJson(path.join(TEST_TMP, 'state.json'), { runs: [{ id, status: 'running' }] });
  writeFile(log, '');
  assert.equal(cancelRun(bin, project, id, process.env, 5000).status, 'cancelled');
  assert.deepEqual(commands().filter(([, verb]) => verb !== 'get'), [
    ['workflow', 'cancel', '--run', id, '--json'], ['workflow', 'abandon', '--run', id, '--json'],
  ]);
});
test('an ended process that nobody collected counts as gone', { skip: process.platform !== 'linux' }, async t => {
  const { pid, parent } = await uncollected(t);
  assert.equal(gone(pid), true);
  assert.equal(gone(parent), false);
});
test('a failed terminal answer exits 1 even though wait succeeded', t => {
  const flag = path.join(TEST_TMP, 'failed');
  writeFile(flag, '');
  t.after(() => fs.unlinkSync(flag));
  return launch('run', 'demo', 'hello world').then(({ code }) => assert.equal(code, 1));
});
test('refusal identifies the operator code', t => {
  t.after(() => fs.unlinkSync(path.join(TEST_TMP, 'refuse')));
  writeJson(path.join(TEST_TMP, 'state.json'), { runs: [{ id, status: 'running' }] });
  writeFile(path.join(TEST_TMP, 'refuse'), '');
  assert.match(cancelRun(bin, project, id, process.env, 5000).text, /not_permitted/);
});
// A flag file of the stand-in, removed when the case ends.
function put(t, name, content) {
  const file = path.join(TEST_TMP, name);
  t.after(() => fs.rmSync(file, { force: true }));
  writeFile(file, content);
}
test('a refusal keeps Archon\'s message', async t => {
  writeJson(path.join(TEST_TMP, 'state.json'), { runs: [{ id, status: 'running' }] });
  put(t, 'refuse', 'Run is held.\n  Ask its owner\tto let go.\n');
  assert.equal(cancelRun(bin, project, id, process.env, 5000).text, 'Archon refused: not_permitted: Run is held. Ask its owner to let go');
  const { code, output } = await launch('run', 'demo', 'hello world');
  assert.equal(code, 2);
  assert.match(output, /^Archon refused: not_permitted: Run is held\. Ask its owner to let go$/m);
  put(t, 'refuse', 'long '.repeat(1000));
  assert.match(cancelRun(bin, project, id, process.env, 5000).text, /^Archon refused: not_permitted: (?:long )+.{0,5}…$/);
  assert.ok(cancelRun(bin, project, id, process.env, 5000).text.length < 400);
});
test('a cancel leaves a run alone unless its owner is gone', t => {
  t.after(installDeadPid());
  const here = os.hostname();
  for (const [codes, execution_owner] of [
    [['not_stopped', 'not_stopped', 'not_stopped'], { host: here, pid: DEAD_PID }],
    [['no_owner_answered'], { host: here, pid: process.pid }],
    [['no_owner_answered'], { host: here + '-other', pid: DEAD_PID }],
    [['no_owner_answered'], undefined],
  ]) {
    const row = JSON.stringify([codes, execution_owner]);
    writeJson(path.join(TEST_TMP, 'state.json'), { runs: [{ id, status: 'running', metadata: { execution_owner } }] });
    put(t, 'cancel.codes', JSON.stringify(codes));
    writeFile(log, '');
    const { status, text } = cancelRun(bin, project, id, process.env, 5000, { wait: () => {} });
    assert.equal(status, 'running', row);
    assert.ok(text.startsWith('Archon refused: ' + codes[0]), row + ' ' + text);
    const stops = commands().map(([, verb]) => verb).filter(verb => verb !== 'get');
    assert.ok(stops.length <= 2 && stops.every(verb => verb === 'cancel'), row + ' ' + stops);
  }
});
// DH-2857: a run cancelled as soon as its id was printed is still being started, and Archon asks for the cancel again.
async function startedRun(t, codes) {
  writeJson(path.join(TEST_TMP, 'state.json'), { runs: [{ id, workflow_name: 'demo', status: 'running' }] });
  put(t, 'wait.held', '');
  put(t, 'cancel.codes', JSON.stringify(codes));
  const timing = { confirmMs: 60000, pollMs: 50, heartbeatMs: 100, spendMs: 3600000, readMs: 30000 };
  const { error, started } = await launchDetached(project, 'demo', 'hello world', { noWorktree: true, actor: 'claude:test', timing });
  assert.equal(started?.run, id, error);
  writeFile(log, '');
}
const cancelCli = () => spawnSync(process.execPath, [path.resolve(import.meta.dirname, '../bin/hb.mjs'), 'run', '--cancel', id, '--project', project], { encoding: 'utf8', windowsHide: true, timeout: 120000 });
const asked = (verb) => commands().filter((c) => c[1] === verb).length;

test('a run that is just being started is cancelled once it has begun', async t => {
  await startedRun(t, ['starting', 'starting']);
  const { status, stdout, stderr } = cancelCli();
  assert.equal(status, 0, stdout + stderr);
  assert.equal(JSON.parse(stdout).status, 'cancelled');
  assert.equal(asked('cancel'), 3);
});
test('a run that does not begin in half a minute is left as it is, and the same command cancels it later', async t => {
  await startedRun(t, Array(100).fill('starting'));
  const early = cancelCli();
  assert.equal(early.status, 1, early.stdout + early.stderr);
  assert.match(early.stderr, new RegExp(`^(hb: )?run ${id} is still being started, so nothing was changed; the same command works in a moment\\s*$`));
  assert.ok(asked('cancel') > 10 && asked('cancel') < 20, `${asked('cancel')} cancels`);
  assert.equal(asked('abandon'), 0);
  assert.equal(JSON.parse(fs.readFileSync(path.join(TEST_TMP, 'state.json'), 'utf8')).runs[0].status, 'running');
  fs.rmSync(path.join(TEST_TMP, 'cancel.codes'));
  const later = cancelCli();
  assert.equal(later.status, 0, later.stdout + later.stderr);
  assert.equal(JSON.parse(later.stdout).status, 'cancelled');
});
// DH-3135: Archon 0.21 may answer that it is still stopping the run; hb waits for the end and never abandons meanwhile.
test('a run Archon is still stopping is cancelled once it has ended', async t => {
  await startedRun(t, []);
  put(t, 'cancel.stopping', '3');
  const { status, stdout, stderr } = cancelCli();
  assert.equal(status, 0, stdout + stderr);
  assert.equal(JSON.parse(stdout).status, 'cancelled');
  assert.deepEqual([asked('cancel'), asked('abandon')], [1, 0]);
});
test('a run Archon cannot stop in half a minute is left as it is, and the same command cancels it later', async t => {
  await startedRun(t, []);
  put(t, 'cancel.stopping', 'null');
  const early = cancelCli();
  assert.equal(early.status, 1, early.stdout + early.stderr);
  assert.match(early.stderr, new RegExp(`^(hb: )?Archon is still stopping run ${id}; hb left the run and its folder alone; give hb run --cancel ${id} again in a moment\\s*$`));
  assert.deepEqual([asked('cancel'), asked('abandon')], [1, 0]);
  assert.ok(asked('get') > 10 && asked('get') < 25, `${asked('get')} reads`);
  assert.equal(JSON.parse(fs.readFileSync(path.join(TEST_TMP, 'state.json'), 'utf8')).runs[0].status, 'running');
  writeFile(path.join(TEST_TMP, 'cancel.stopping'), '0');
  const later = cancelCli();
  assert.equal(later.status, 0, later.stdout + later.stderr);
  assert.equal(JSON.parse(later.stdout).status, 'cancelled');
});
test('after a signal, advice about a run Archon is still stopping never names abandon', t => {
  writeJson(path.join(TEST_TMP, 'state.json'), { runs: [{ id, status: 'running' }] });
  put(t, 'cancel.stopping', 'null');
  writeFile(log, '');
  let skipped = 0;
  const now = performance.now.bind(performance);
  t.mock.method(performance, 'now', () => now() + skipped);
  const stop = { signal: 'SIGINT', id, ...cancelRun(bin, project, id, process.env, 5000, { wait: ms => { skipped += ms; } }) };
  assert.equal(stop.status, 'running');
  assert.equal(asked('abandon'), 0);
  assert.match(stopMessage(stop, bin, 'a.log'), new RegExp(`^hb: Archon is still stopping run ${id} after SIGINT`));
  assert.doesNotMatch(stopMessage(stop, bin, 'a.log') + stop.text, /workflow abandon/);
});
// The repeated command finds no supervisor in these cases, so only Archon can answer it.
test('the command hb advises for a run Archon is still stopping works without a supervisor too', async t => {
  let skipped = 0;
  const now = performance.now.bind(performance), pause = Atomics.wait;
  t.mock.method(performance, 'now', () => now() + skipped);
  t.mock.method(Atomics, 'wait', (array, index, value, ms) => { if (ms !== 2000) return pause(array, index, value, ms); skipped += ms; return 'timed-out'; });
  const journal = path.join(project, '.harness/runs.jsonl');
  const launched = { run: id, launch: 'launch-1', host: os.hostname(), token: 'a'.repeat(24) };
  const stop = () => cancelRun(bin, project, id, process.env, 5000).text;
  const command = () => cancelDetached(project, id, { actor: 'claude:test' }).then(({ status }) => status, error => error.message);
  const mine = { host: os.hostname(), pid: process.pid };
  const begin = (status, workflow_name, lines, owner = mine) => {
    writeJson(path.join(TEST_TMP, 'state.json'), { runs: [{ id, workflow_name, status, metadata: { ...(owner && { execution_owner: owner }) } }] });
    put(t, 'cancel.stopping', 'null');
    writeFile(log, '');
    writeFile(journal, lines.map(line => JSON.stringify(line) + '\n').join(''));
  };
  t.after(() => fs.rmSync(journal, { force: true }));
  const still = `Archon is still stopping run ${id}; hb left the run and its folder alone; give hb run --cancel ${id} again in a moment`;
  for (const [name, status, workflow, lines, first, cancelledBy] of [
    ['a spend stop of a detached run', 'running', 'demo', [launched], stop, []],
    ['a signal to a foreground run', 'running', 'demo', [], stop, []],
    ['a cancel of a paused run', 'paused', 'hornbook-task', [launched], command, ['claude:test']],
    ['a spend stop of a paused recheck', 'paused', 'hornbook-recheck', [launched], stop, []],
  ]) {
    begin(status, workflow, lines);
    assert.equal(await first(), still, name);
    writeFile(log, '');
    assert.equal(await command(), still, name);
    assert.deepEqual([asked('cancel'), asked('abandon')], [1, 0], name);
    // Archon gives the repeated command no answer: nothing is known, so nothing is given up.
    put(t, 'cancel.silent', '');
    assert.equal(await command(), still, `${name}, no answer`);
    assert.equal(asked('abandon'), 0, `${name}, no answer`);
    fs.rmSync(path.join(TEST_TMP, 'cancel.silent'));
    writeFile(path.join(TEST_TMP, 'cancel.stopping'), '0');
    assert.equal(await command(), 'cancelled', name);
    assert.equal(asked('abandon'), 0, name);
    // The journal names a person only for a cancel a person asked for first.
    assert.deepEqual(fs.readFileSync(journal, 'utf8').trim().split('\n').map(line => JSON.parse(line).cancelledBy).filter(Boolean), cancelledBy, name);
  }
  // DH-3159: without an answer hb waits on only while something can still be stopping the run.
  for (const [name, status, workflow, owner, answer] of [
    ['a paused run whose process is gone', 'paused', 'hornbook-recheck', { ...mine, pid: DEAD_PID }, 'cancelled'],
    ['a run with no recorded process', 'running', 'demo', null, 'cancelled'],
    ['a run whose process is on another computer', 'paused', 'hornbook-recheck', { host: 'another-computer', pid: DEAD_PID }, still],
  ]) {
    begin(status, workflow, [launched], owner);
    assert.equal(stop(), still, name);
    writeFile(log, '');
    put(t, 'cancel.silent', '');
    assert.equal(await command(), answer, name);
    assert.deepEqual([asked('cancel'), asked('abandon')], [1, answer === still ? 0 : 1], name);
    fs.rmSync(path.join(TEST_TMP, 'cancel.silent'));
  }
  // A run hb never left stopping, or one started again since, still belongs to whoever started it.
  for (const again of [[], [launched]]) {
    begin('running', 'demo', []);
    if (again.length) { stop(); fs.appendFileSync(journal, JSON.stringify(launched) + '\n'); }
    writeFile(log, '');
    assert.match(await command(), /supervisor/);
    assert.equal(asked('cancel'), 0);
  }
});
test('a failure without a reason names the exit code', async t => {
  put(t, 'start.fails', '');
  const { code, output } = await launch('run', 'demo', 'hello world');
  assert.equal(code, 1);
  assert.match(output, /^Archon failed: exit code 1$/m);
});
const engineDir = 'D:/private-marker/' + 'long path/'.repeat(30) + 'hornbook-engines/0.21.2';
const rename = `EXDEV: cross-device link not permitted, rename '${engineDir}/staged-source/123' -> '${engineDir}/workspaces/_local/demo/workflow-source/store/abc'`;
const hint = 'Keep staged-source and the workspace workflow-source/store on the same real volume, even behind junctions';
function startOptions() {
  const init = spawnSync('git', ['init', '-q', project], { windowsHide: true });
  assert.equal(init.status, 0, String(init.stderr));
  writeJson(path.join(TEST_TMP, 'state.json'), { runs: [] });
  return { noWorktree: true, actor: 'claude:test', timing: { confirmMs: 60000, pollMs: 50, heartbeatMs: 100, spendMs: 100, readMs: 30000 } };
}
test('a start that fails says Archon\'s reason', async t => {
  const opts = startOptions();
  const failed = async message => {
    put(t, 'start.fails', JSON.stringify({ ok: false, error: message }));
    return (await launchDetached(project, 'demo', 'hello world', opts)).error;
  };
  const error = await failed('No workflow named demo.\nRun archon workflow list');
  assert.match(error, /^Archon exited before naming a run: No workflow named demo\. Run archon workflow list; the run may have started; log: .*last-run-/);
  for (const other of [rename.replace('staged-source', 'tmp'), rename.replace('EXDEV', 'EPERM')]) {
    const result = await failed(other);
    assert.ok(result.startsWith('Archon exited before naming a run: ' + other.slice(0, 300) + '…; the run may have started; log: '), result);
  }
  const result = await failed(rename.replaceAll('/', '\\'));
  assert.ok(result.startsWith('Archon exited before naming a run: ' + hint + '; the run may have started; log: '), result);
  assert.doesNotMatch(result, /private-marker|cross-device/);
  fs.unlinkSync(path.join(TEST_TMP, 'start.fails'));
  put(t, 'refuse', rename);
  assert.equal((await launchDetached(project, 'demo', 'hello world', opts)).error, 'Archon refused: not_permitted: ' + hint);
});

test('start refusal exits 2 and preserves its code', async t => {
  const opts = startOptions();
  put(t, 'refuse', '');
  const { code, output } = await launch('run', 'demo', 'hello world');
  assert.equal(code, 2);
  assert.match(output, /Archon refused: not_permitted/);
  const start = () => runWorkflow(project, 'demo', 'hello world', opts);
  put(t, 'refuse', rename.replace('workflow-source/store', 'other'));
  await assert.rejects(start, { message: 'Archon refused: not_permitted' });
  put(t, 'refuse', rename.replaceAll('/', '\\'));
  await assert.rejects(start, { message: 'Archon refused: not_permitted: ' + hint });
  // Archon 0.21.2's words for a level the model does not offer; hb adds where it takes the level from.
  const refusedEffort = "The start of workflow 'demo' was refused. Fix the cause, then start it again with runStart and the same input (on the CLI: `archon workflow run` with the same flags). The cause: preparing its launch failed: node 'review' sets effort 'max' on codex model 'gpt-5.5', which the model does not offer. Offered: low, medium, high, xhigh. Change the effort or the model in the workflow file.";
  put(t, 'refuse', refusedEffort);
  const effort = "Archon refused: not_permitted: preparing its launch failed: node 'review' sets effort 'max' on codex model 'gpt-5.5', which the model does not offer. Offered: low, medium, high, xhigh. Change the effort or the model in the workflow file; "
    + 'hb takes the level from the task card, the model mapping, the provider profile or archon.effort in hornbook.json; a change to any but the task card takes effect with the next activated release';
  await assert.rejects(start, { message: effort });
  assert.equal((await launchDetached(project, 'demo', 'hello world', opts)).error, effort);
  fs.unlinkSync(path.join(TEST_TMP, 'refuse'));
  put(t, 'pending', '');
  put(t, 'pending.refuse', rename);
  await assert.rejects(start, { message: 'Archon refused: EXDEV: ' + hint });
  // A start that waited: Archon 0.21.2 keeps the words in the refusal's problem, or in the binding's error beside a refusal
  // that holds only a code, or beside none.
  const waited = async (answer, message) => {
    for (const ask of [start, async () => { throw new Error((await launchDetached(project, 'demo', 'hello world', opts)).error); }]) {
      put(t, 'pending.rejected', JSON.stringify({ error: refusedEffort, ...answer }));
      await assert.rejects(ask, { message });
    }
  };
  fs.unlinkSync(path.join(TEST_TMP, 'pending.refuse'));
  await waited({ refusal: { reason: 'not_permitted' } }, effort);
  await waited({}, effort.replace('not_permitted', 'refused'));
  const failed = 'launch_preparation_failed';
  await waited({ error: failed, refusal: { reason: failed, problem: refusedEffort } }, effort.replace('not_permitted', failed));
  await waited({ error: failed, refusal: { reason: failed } }, 'Archon refused: ' + failed);
  put(t, 'start.fails', JSON.stringify({ ok: false, error: { message: rename } }));
  await assert.rejects(start, error => {
    assert.match(error.message, /cannot tell which run this was \(0 new runs\); see .*last-run-/);
    assert.ok(error.message.includes(hint), error.message);
    assert.doesNotMatch(error.message, /private-marker|cross-device/);
    return true;
  });
});

// DH-3135: Archon 0.21.2 refuses a start in the folder of an ended run with words that name no run.
test('a folder an ended run still holds is answered with the command that withdraws its hold', async t => {
  const opts = startOptions();
  const slot = "The start of workflow 'demo' was refused: its slot is full, and --no-queue refuses to queue it. Its queued request r-1 was withdrawn.";
  const words = 'Archon refused: not_permitted: ' + slot.slice(0, -1);
  const commandIn = home => (process.platform === 'win32' ? `$env:ARCHON_HOME='${home}'; & '${bin}'` : `ARCHON_HOME=${projectArg(home)} ${projectArg(bin)}`) + ` hold withdraw --run ${id}`;
  const command = commandIn(archonEnv(engine).ARCHON_HOME);
  put(t, 'refuse', slot);
  put(t, 'holds', JSON.stringify([id]));
  const detached = async () => (await launchDetached(project, 'demo', 'hello world', opts)).error;
  const run = (status, working_path) => writeJson(path.join(TEST_TMP, 'state.json'), { runs: [{ id, workflow_name: 'demo', status, working_path }] });
  run('cancelled', project);
  const advice = await detached();
  assert.ok(advice.startsWith(`Archon refused: not_permitted: an ended run (cancelled) holds this checkout; stop the processes it left, then withdraw its hold: ${command}`), advice);
  await assert.rejects(runWorkflow(project, 'demo', 'hello world', opts), { message: advice });
  // Another folder's hold, or a holder that still works, is not this start's reason.
  run('cancelled', TEST_TMP);
  assert.equal(await detached(), words);
  run('running', project);
  assert.equal(await detached(), words);
  // A resume is told the holder's id.
  run('failed', TEST_TMP);
  put(t, 'refuse', 'The checkout of run a is held by run b. The run stays failed; resume it once that run ends.');
  put(t, 'refuse.holder', id);
  const { code, output } = await launch('resume', id);
  assert.equal(code, 2, output);
  assert.ok(output.includes(commandIn(process.env.ARCHON_HOME)), output);
});

test('a foreground integration keeps its pending journal and recovery command with the storage remedy', async t => {
  const p = fixture();
  const file = path.join(p.project, '.harness/releases/test/release.json');
  const release = JSON.parse(fs.readFileSync(file, 'utf8'));
  release.tools.archon.version = engine;
  writeJsonAtomic(file, release);
  writeJson(path.join(TEST_TMP, 'state.json'), { runs: [] });
  writeFile(log, '');
  put(t, 'start.fails', JSON.stringify({ ok: false, error: rename }));
  await assert.rejects(integrate(p), error => {
    assert.equal(error.code, 'ambiguous-launch', error.message);
    const [name] = journalFiles(p);
    const pending = journal(p, path.basename(name, '.json'));
    assert.equal(pending.run, null);
    assert.equal(pending.refusal.code, error.code);
    const start = commands().find(([, verb]) => verb === 'run' || verb === 'try');
    assert.equal(start[start.indexOf('--workflow') + 1], 'hornbook-integrate');
    assert.equal(start[start.indexOf('--message') + 1], pending.message);
    assert.ok(error.message.includes(`hb run --recover-launch ${pending.launch} --as ${COORD}`), error.message);
    assert.ok(error.message.includes(path.join(journalDir(p), name)), error.message);
    assert.doesNotMatch(error.message, /private-marker|cross-device/);
    assert.ok(error.message.includes(hint), error.message);
    return true;
  });
});

// A project the engine does not know yet, and the exit codes it gives the next registrations.
function newProject(t, exits) {
  const file = name => path.join(TEST_TMP, name);
  fs.rmSync(file('registered'), { force: true });
  writeJson(file('register.exits'), exits);
  writeFile(file('registrations'), '');
  writeFile(log, '');
  t.after(() => { for (const name of ['register.exits', 'registrations']) fs.rmSync(file(name), { force: true }); });
  return () => fs.readFileSync(file('registrations'), 'utf8').length;
}
for (const [how, exit] of [['refused', 2], ['failed', 1]]) {
  test('two first starts of a project: the one ' + how + ' meanwhile still gets its run', async t => {
    const asked = newProject(t, [exit]);
    writeFile(path.join(TEST_TMP, 'register.held'), '');
    for (const { code, output } of await Promise.all([launch('run', 'demo', 'hello world'), launch('run', 'demo', 'hello world')])) {
      assert.equal(code, 0, output);
      assert.equal(output.match(RUN_ID)?.[1], id);
      assert.doesNotMatch(output, /refused|EEXIST/);
    }
    assert.equal(fs.existsSync(path.join(TEST_TMP, 'register.held')), false, 'one start met the held list');
    assert.equal(asked(), 3);
  });
}
test('a checkout the engine keeps refusing is refused after the second ask', async t => {
  const asked = newProject(t, [2, 2]);
  const { code, output } = await launch('run', 'demo', 'hello world');
  assert.equal(code, 2);
  assert.equal(output.match(/Archon refused: registration_refused/g)?.length, 1, output);
  assert.equal(asked(), 2);
  assert.equal(fs.readFileSync(log, 'utf8'), '', 'no run was started');
});
test('a refused start of the run itself is asked once', async t => {
  t.after(() => fs.unlinkSync(path.join(TEST_TMP, 'refuse')));
  writeFile(path.join(TEST_TMP, 'refuse'), '');
  writeFile(log, '');
  const { code } = await launch('run', 'demo', 'hello world');
  assert.equal(code, 2);
  assert.equal(commands().length, 1);
});

// The three names Archon 0.21.2 looks for, in the process environment archonEnv reads.
const NAMES = ['ARCHON_USER_ID', 'USER', 'USERNAME'];
function withNames(t, names) {
  const saved = NAMES.map(name => [name, process.env[name]]);
  const set = (name, value) => { if (value === undefined) delete process.env[name]; else process.env[name] = value; };
  t.after(() => saved.forEach(([name, value]) => set(name, value)));
  for (const name of NAMES) set(name, names[name]);
}

test('without a user name Archon gets the account name', t => {
  const account = t.mock.method(os, 'userInfo', () => ({ username: 'node' }));
  for (const names of [{}, { ARCHON_USER_ID: '', USER: ' ', USERNAME: '' }]) {
    withNames(t, names);
    assert.equal(archonEnv('0.21.2').ARCHON_USER_ID, 'node');
  }
  account.mock.mockImplementation(() => { throw new Error('uv_os_get_passwd returned ENOENT'); });
  const uid = process.getuid ? t.mock.method(process, 'getuid', () => 4321) : null;
  assert.equal(archonEnv('0.21.2').ARCHON_USER_ID, uid ? 'uid-4321' : 'uid-unknown');
});

test('a name that is set is left alone', t => {
  t.mock.method(os, 'userInfo', () => ({ username: 'node' }));
  for (const name of NAMES) {
    withNames(t, { [name]: 'ada' });
    const env = archonEnv('0.21.2');
    assert.deepEqual(NAMES.map(key => env[key]), NAMES.map(key => key === name ? 'ada' : undefined));
  }
});
