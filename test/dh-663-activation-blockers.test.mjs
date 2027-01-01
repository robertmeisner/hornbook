// DH-663: a release can be activated while runs are in progress. A run in its own worktree is pinned to the release it
// started on and holds nothing; a run that works in the checkout itself, and an integration run, hold the activation,
// running or paused. A launch Archon has not named yet holds it too, and so does a run list that cannot be read.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { activationBlockers, activationRefusal, runsInProgress, activationUnreadable, guardActivation, launchesInProgress } from '../src/activation.mjs';
import { applyProject } from '../src/apply.mjs';
import { buildRelease } from '../src/build.mjs';
import { readActive } from '../src/project.mjs';
import { statePath } from '../src/names.mjs';
import { writeJson } from '../src/util.mjs';
import { placeStandIn } from './stand-in-binary.mjs';
import { noteOwner, playLaterProgram, withOriginalHolder } from './later-program.mjs';

// This file tests an option a workflow run refuses, so it must not inherit the run's HB_READONLY when the suite runs in one.
delete process.env.HB_READONLY;
const fresh = (name) => fs.mkdtempSync(path.join(TEST_TMP, `dh663-${name}-`));
const project = fresh('project');
const worktree = fresh('wt');
const run = (id, over = {}) => ({ id, workflow_name: 'hornbook-task', status: 'running', working_path: worktree, ...over });
const asked = (runs, extra = {}, dir = project) => activationBlockers(dir, { list: () => ({ runs, ...extra }) });
const GONE = 2 ** 22 + 12345; // above the largest pid Linux gives out

test('runs in their own worktree, finished runs and leftover records hold nothing', () => {
  assert.deepEqual(asked([run('a'), run('b', { status: 'pending' }), run('p', { status: 'paused' }), run('c', { status: 'completed', working_path: project })]), { held: [], unreadable: null });
  // A run still marked running whose owner process on this machine is gone is a leftover record.
  assert.deepEqual(asked([run('d', { working_path: project, metadata: { execution_owner: { host: os.hostname(), pid: GONE } } })]).held, []);
});

test('a run in the checkout itself and an integration run hold the activation, running or paused, each named', () => {
  const { held } = asked([run('in-checkout', { working_path: project }), run('merge', { workflow_name: 'hornbook-integrate' }), run('free'),
    // A paused run has no owner process; it is resumed later against the same files, so it still holds.
    run('waiting', { status: 'paused', working_path: project, metadata: { execution_owner: { host: os.hostname(), pid: GONE } } }),
    run('merge-paused', { status: 'paused', workflow_name: 'harness-integrate' })]);
  assert.equal(held.length, 4);
  assert.match(held[0], /^run in-checkout \(hornbook-task\) is in progress and works in this checkout, not in a worktree of its own/);
  assert.match(held[1], /^integration run merge is in progress/);
  assert.match(held[2], /^run waiting \(hornbook-task\) is paused and works in this checkout/);
  assert.match(held[3], /^integration run merge-paused is paused/);
  const text = activationRefusal(held);
  assert.match(text, /^activation refused, nothing written: /);
  assert.match(text, /hb run --wait <run-id>/);
  assert.match(text, /finishes on the release it started on$/);
});

test('a run list that cannot be read, or only part of it, is not a pass: the caller is told why', () => {
  for (const list of [() => null, () => ({}), () => { throw new Error('timed out'); }]) {
    const r = activationBlockers(project, { list });
    assert.deepEqual(r.held, []);
    assert.match(r.unreadable, /Archon did not answer/);
  }
  // An old paused integration run beyond the part that was listed could hold, so a short list is refused.
  assert.deepEqual(activationBlockers(project, { list: () => ({ runs: [run('a')], total: 2 }) }), { held: [], unreadable: 'Archon listed 1 of 2 runs' });
  assert.deepEqual(asked([run('a')], { total: 1 }), { held: [], unreadable: null });
  // A run that is listed holds even when the list is short, so the option for an unreadable list cannot pass it.
  const short = () => ({ runs: [{ id: 'm', workflow_name: 'hornbook-integrate', status: 'running' }], total: 2 });
  const shortly = activationBlockers(project, { list: short });
  assert.equal(shortly.unreadable, 'Archon listed 1 of 2 runs');
  assert.deepEqual(shortly.held.map((h) => h.split(',')[0]), ['integration run m is in progress']);
  assert.throws(() => guardActivation(project, { ignoreUnreadableRuns: true, list: short }), /activation refused, nothing written: integration run m is in progress/);
  // An active release whose folder is gone is not a project where hb started no run: its Archon cannot be asked.
  const lost = fresh('lost');
  writeJson(path.join(lost, '.harness/active.json'), { release: 'gone-1.0.0' });
  assert.match(activationBlockers(lost).unreadable, /^the active release's Archon could not be found \(ENOENT/);
  const text = activationUnreadable('Archon did not answer');
  assert.match(text, /^activation refused, nothing written: the runs in progress could not be read \(Archon did not answer\)/);
  assert.match(text, /Run this command again/);
  assert.match(text, /add --ignore-unreadable-runs/);
  assert.doesNotMatch(text, /--force/);
  // A project with no active release has started no run through hb: there is nothing to ask, and nothing is held.
  assert.deepEqual(activationBlockers(fresh('empty')), { held: [], unreadable: null });
});

test('a list Archon could not scope to the project counts only runs of this checkout', () => {
  const foreign = run('theirs', { workflow_name: 'hornbook-integrate', metadata: { workflow_source: { origin: fresh('other') } } });
  const own = run('ours', { workflow_name: 'hornbook-integrate', metadata: { workflow_source: { origin: project } } });
  const { held } = asked([foreign, own, run('here', { working_path: project })], { scopeFallback: true });
  assert.deepEqual(held.map((line) => line.split(' ').slice(0, 3).join(' ')), ['integration run ours', 'run here (hornbook-task)']);
});

test('a launch Archon has not named holds while its process lives and started before the log, and says where to look', () => {
  const dir = fresh('launch');
  const harness = path.join(dir, '.harness');
  fs.mkdirSync(harness);
  const log = (name, text, ageMs = 0) => {
    fs.writeFileSync(path.join(harness, name), text);
    if (ageMs) { const t = new Date(Date.now() - ageMs); fs.utimesSync(path.join(harness, name), t, t); }
  };
  log(`last-run-${process.pid}.log`, 'starting\n');                                       // a foreground launch of a live process
  log('last-run-1-2-aaaa.log', `supervisor-pid ${process.pid}\nheartbeat t now\n`);        // a supervisor that is alive
  log('last-run-1-2-eeee.log', `supervisor-pid ${process.pid}\n`, process.uptime() * 1000); // alive and silent since it started: still holds (DH-2150)
  log(`last-run-1-${process.pid}-ffff.log`, '');                                           // its supervisor has not written yet; its hb process lives
  log('last-run-1-2-bbbb.log', `supervisor-pid ${GONE}\n`);                                // its supervisor is gone
  log(`last-run-${GONE}.log`, 'starting\n');                                              // its hb run is gone
  log(`last-run-1-${GONE}-abab.log`, '');                                                 // no supervisor pid, and its hb process is gone
  log('last-run-1-2-cccc.log', `supervisor-pid ${process.pid}\n... logs/abcdef01-2345-4789-abcd-ef0123456789.jsonl\n`); // named by Archon
  log('last-run-1-2-dddd.log', `supervisor-pid ${process.pid}\n`);                         // named in the run records (a resume)
  log('last-run-x.log', 'not a name hb gives\n');
  fs.writeFileSync(path.join(harness, 'runs.jsonl'), `${JSON.stringify({ launch: 'x', run: 'r1', log: path.join(harness, 'last-run-1-2-dddd.log') })}\n`);
  assert.deepEqual(launchesInProgress(dir).map((l) => l.name).sort(), ['last-run-1-2-aaaa.log', 'last-run-1-2-eeee.log', `last-run-1-${process.pid}-ffff.log`, `last-run-${process.pid}.log`].sort());
  const { held } = asked([], {}, dir);
  assert.equal(held.length, 4);
  const line = held.find((h) => h.includes('last-run-1-2-eeee.log'));
  assert.match(line, new RegExp(`^a run is being launched by process ${process.pid} and Archon has not named it yet \\(log: \\.harness/last-run-1-2-eeee\\.log\\)\\. Look at that log: `));
  assert.match(line, new RegExp(`if the launch is stuck, end process ${process.pid}`));
  assert.match(line, /move it out of \.harness$/);
});

test('the guard: a seen run refuses whatever the option; the option passes only an unreadable list, never inside a run', (t) => {
  const said = t.mock.method(console, 'error', () => {});
  const holding = () => ({ runs: [run('here', { working_path: project })] });
  for (const ignoreUnreadableRuns of [false, true]) {
    assert.throws(() => guardActivation(project, { ignoreUnreadableRuns, list: holding }), /activation refused, nothing written: run here/);
  }
  assert.throws(() => guardActivation(project, { list: () => null }), /could not be read/);
  assert.equal(guardActivation(project, { list: () => ({ runs: [] }) }), null);
  assert.equal(said.mock.calls.length, 0);
  assert.match(guardActivation(project, { ignoreUnreadableRuns: true, list: () => null }), /Archon did not answer/);
  assert.equal(said.mock.calls.length, 1);
  assert.match(said.mock.calls[0].arguments[0], /^hb: warning: activating although the runs in progress could not be read .*--ignore-unreadable-runs/);
  process.env.HB_READONLY = 'origin';
  try {
    assert.throws(() => guardActivation(project, { ignoreUnreadableRuns: true, list: () => null }), /cannot be used inside a workflow run \(HB_READONLY is set\)/);
  } finally { delete process.env.HB_READONLY; }
});

test('runsInProgress counts this project\'s running and paused runs, and nothing when the list cannot be read', () => {
  const project = fresh('count');
  const run = (id, status, origin) => ({ id, workflow_name: 'hornbook-task', status, working_path: path.join(TEST_TMP, `wt-${id}`), metadata: { workflow_source: { origin } } });
  const runs = [run('a', 'running', project), run('b', 'paused', project), run('c', 'completed', project), run('d', 'running', path.join(TEST_TMP, 'elsewhere'))];
  assert.equal(runsInProgress(project, { list: () => ({ runs, total: 4 }) }), 3, 'without a scope fallback every listed run is this project\'s');
  assert.equal(runsInProgress(project, { list: () => ({ runs, total: 4, scopeFallback: true }) }), 2, 'with one, only the runs started from this repository');
  assert.equal(runsInProgress(project, { list: () => ({ runs: [], total: 0 }) }), 0);
  assert.equal(runsInProgress(project, { list: () => ({ runs, total: 9 }) }), null);
  assert.equal(runsInProgress(project, { list: () => null }), null);
});

// Every activating command, through the real CLI, against a fake Archon: a link to node under the tool store that
// answers `workflow runs` with the file DH663_RUNS names, and fails when the file is missing.
const CLI = path.resolve(import.meta.dirname, '../bin/hb.mjs');
const EXE = path.basename(process.execPath);
const PLATFORM = `${process.platform}-${process.arch}`;
const TOOL = { version: 'test', bin: { [PLATFORM]: EXE } };
const SHIM = path.join(TEST_TMP, 'dh663-archon.cjs');
fs.writeFileSync(SHIM, `if (/[\\\\/]tools[\\\\/]archon[\\\\/]/.test(process.execPath)) {
  const fs = require('fs'), path = require('path');
  const version = (/[\\\\/]tools[\\\\/]archon[\\\\/]([^\\\\/]+)[\\\\/]/.exec(process.execPath) || [])[1];
  const file = process.env['DH663_RUNS_' + version] || process.env.DH663_RUNS;
  if (path.basename(process.argv[1] ?? '') === 'workflow' && process.argv[2] === 'runs' && file && fs.existsSync(file)) { process.stdout.write(fs.readFileSync(file, 'utf8')); process.exit(0); }
  process.exit(1);
}
`);

test('apply, upgrade, install, activate and rollback all meet the guard; --force and --ignore-unreadable-runs do not skip it', async () => {
  const bin = path.join(process.env.HB_HOME, '.dev-harness/tools/archon', TOOL.version, EXE);
  fs.mkdirSync(path.dirname(bin), { recursive: true });
  placeStandIn(bin);
  const p = fresh('cli');
  const remote = fresh('remote');
  const sh = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: 'pipe', windowsHide: true });
  sh(remote, 'init', '--bare', '-q');
  sh(p, 'init', '-q', '-b', 'main');
  sh(p, 'remote', 'add', 'origin', remote);
  const source = { type: 'github-release', repo: 'test/archon', constraint: 'test' };
  const manifest = { name: 'shop', version: '1.0.0', agents: ['claude'], checks: { test: 'true' },
    components: { archon: { kind: 'tool', source, assets: { [PLATFORM]: EXE }, bin: TOOL.bin },
      policy: { kind: 'policy', source: { type: 'local', path: path.resolve(import.meta.dirname, '../components/policy') } } } };
  writeJson(path.join(p, 'harness.json'), manifest);
  writeJson(path.join(p, 'harness.lock.json'), { components: { archon: { kind: 'tool', source, version: 'test', tag: 'vtest', commit: 'a'.repeat(40), assets: { [PLATFORM]: { name: EXE, sha256: 'x' } } } } });
  // The first activation has no release before it, so nothing is asked.
  await applyProject(p, { installTools: async () => ({}), doctor: () => ({ manual: [] }), actor: 'human:test' });
  const first = readActive(p).release;
  assert.equal(first, 'shop-1.0.0');
  // Two more releases of the same project, built aside.
  const aside = async (version) => {
    writeJson(path.join(p, 'harness.json'), { ...manifest, version });
    return (await buildRelease(p, { outDir: fresh('out') })).dir;
  };
  const A = await aside('1.1.0');
  const B = await aside('1.2.0');

  const runs = path.join(TEST_TMP, 'dh663-runs.json');
  const env = { ...process.env, NODE_OPTIONS: `--require="${SHIM.replaceAll('\\', '/')}"`, DH663_RUNS: runs };
  const hb = (args, extra = {}) => spawnSync(process.execPath, [CLI, ...args, '--project', p], { env: { ...env, ...extra }, encoding: 'utf8', windowsHide: true });
  fs.writeFileSync(runs, JSON.stringify({ runs: [], total: 0 }));
  const installed = hb(['install', A]);
  assert.equal(installed.status, 0, installed.stderr);
  assert.equal(readActive(p).release, 'shop-1.1.0');

  // A run that works in this checkout holds every activating command, whatever option is given.
  fs.writeFileSync(runs, JSON.stringify({ runs: [{ id: 'r-here', workflow_name: 'hornbook-task', status: 'running', working_path: p }], total: 1 }));
  writeJson(path.join(p, 'harness.json'), { ...manifest, checks: { test: 'true', more: 'true' } });
  for (const args of [['upgrade', '--locked', '--bump', 'patch'], ['activate', first], ['activate', first, '--force'], ['activate', first, '--ignore-unreadable-runs'],
    ['rollback'], ['install', B], ['apply']]) {
    if (args[0] === 'apply') writeJson(path.join(p, 'harness.json'), { ...manifest, version: '2.0.0' });
    const r = hb(args);
    assert.equal(r.status, 1, `${args.join(' ')}: ${r.stderr}`);
    assert.match(r.stderr, /activation refused, nothing written: run r-here \(hornbook-task\) is in progress and works in this checkout/, args.join(' '));
    assert.equal(readActive(p).release, 'shop-1.1.0', args.join(' '));
  }
  // Installing without activating switches nothing, so nothing holds it.
  assert.equal(hb(['install', B, '--no-activate']).status, 0);

  // A list that cannot be read refuses; the option is refused inside a workflow run and on other commands; outside a
  // run it lets this one case through, says so and records it.
  fs.rmSync(runs);
  const unread = hb(['rollback']);
  assert.equal(unread.status, 1);
  assert.match(unread.stderr, /the runs in progress could not be read .*--ignore-unreadable-runs/);
  const inRun = hb(['rollback', '--ignore-unreadable-runs'], { HB_READONLY: 'origin' });
  assert.equal(inRun.status, 1);
  assert.match(inRun.stderr, /--ignore-unreadable-runs cannot be used inside a workflow run/);
  assert.match(hb(['doctor', '--ignore-unreadable-runs']).stderr, /--ignore-unreadable-runs applies only to hb apply, upgrade, install, activate and rollback/);
  assert.equal(readActive(p).release, 'shop-1.1.0');
  const passed = hb(['rollback', '--ignore-unreadable-runs']);
  assert.equal(passed.status, 0, passed.stderr);
  assert.match(passed.stderr, /hb: warning: activating although the runs in progress could not be read/);
  assert.doesNotMatch(passed.stderr, /finish on the release each started on/, 'a list that cannot be read prints no line');
  const active = readActive(p);
  assert.equal(active.release, first);
  assert.deepEqual([active.history.at(-1).action, active.history.at(-1).unreadableRuns], ['rollback', 'Archon did not answer within 30 seconds, failed, or printed no run list']);

  // Runs in their own worktrees do not hold an activation; hb says how many finish on their own release: the running
  // and the paused ones, not the finished or failed, and not a leftover whose owner process on this machine is gone.
  const worktree = (id, status, extra = {}) => ({ id, workflow_name: 'hornbook-task', status, working_path: path.join(TEST_TMP, `wt-${id}`), ...extra });
  const leftover = worktree('r-gone', 'running', { metadata: { execution_owner: { host: os.hostname(), pid: 2 ** 22 + 12345 } } });
  fs.writeFileSync(runs, JSON.stringify({ runs: [worktree('r-1', 'running'), worktree('r-2', 'paused'), worktree('r-3', 'completed'), worktree('r-4', 'failed'), leftover], total: 5 }));
  for (const args of [['activate', 'shop-1.1.0'], ['rollback']]) {
    const r = hb(args);
    assert.equal(r.status, 0, `${args.join(' ')}: ${r.stderr}`);
    const to = readActive(p).release;
    assert.match(r.stderr, new RegExp(`(^|\\n)2 run\\(s\\) in progress finish on the release each started on; the next run starts on ${to}\\n?$`), args.join(' '));
  }
  // None in progress: no line.
  fs.writeFileSync(runs, JSON.stringify({ runs: [worktree('r-3', 'completed')], total: 1 }));
  assert.doesNotMatch(hb(['activate', 'shop-1.1.0']).stderr, /finish on the release each started on/);

  // DH-1180: activating a release whose limits changed prints one line naming every run in progress. A run whose
  // launch line records a charge mode was launched under the release carrying this change and takes a raised cap at
  // its next spend check; one started before it keeps its old limit. A lowered cap names those keeping the higher value.
  const withLimits = async (version, limits) => {
    writeJson(path.join(p, 'harness.json'), { ...manifest, version, limits });
    return (await buildRelease(p, { outDir: fresh('out') })).dir;
  };
  const low = await withLimits('3.0.0', { dayUsd: 60 });
  const high = await withLimits('3.1.0', { dayUsd: 300 });
  fs.writeFileSync(runs, JSON.stringify({ runs: [worktree('r-new', 'running'), worktree('r-old', 'running')], total: 2 }));
  fs.writeFileSync(statePath(p, 'runs.jsonl'), [
    JSON.stringify({ launch: 'L-new', run: 'r-new', billing: 'estimate' }),
    JSON.stringify({ launch: 'L-old', run: 'r-old' }),
    '',
  ].join('\n'));
  const lowered = hb(['install', low]);
  assert.equal(lowered.status, 0, lowered.stderr);
  assert.match(lowered.stderr, /dayUsd \$1000\.00 -> \$60\.00/);
  assert.match(lowered.stderr, /run r-new, r-old keep the higher old value of \$1000\.00/);
  const raised = hb(['install', high]);
  assert.equal(raised.status, 0, raised.stderr);
  assert.match(raised.stderr, /limits: dayUsd \$60\.00 -> \$300\.00/);
  assert.match(raised.stderr, /run r-new takes the raised limit at the next spend check/);
  assert.match(raised.stderr, /run r-old started before this release and keeps the old limit, so it will still stop there/);
  // An unchanged limit prints nothing; with no run in progress a changed one still names the change, but no run.
  fs.writeFileSync(runs, JSON.stringify({ runs: [], total: 0 }));
  const same = await withLimits('3.2.0', { dayUsd: 300 });
  assert.doesNotMatch(hb(['install', same]).stderr, /^limits: /m);
  const noRuns = hb(['activate', 'shop-3.0.0']);
  assert.equal(noRuns.status, 0, noRuns.stderr);
  assert.match(noRuns.stderr, /limits: dayUsd \$300\.00 -> \$60\.00/);
  assert.doesNotMatch(noRuns.stderr, /run r-(?:new|old)/);
  // DH-2648: the charge mode of a run of another checkout is known here, but that run reads its own checkout's limits.
  fs.writeFileSync(runs, JSON.stringify({ runs: [worktree('r-there', 'running')], total: 1 }));
  fs.mkdirSync(path.join(p, '.git/hb'), { recursive: true });
  fs.writeFileSync(path.join(p, '.git/hb/run-spend.jsonl'), `${JSON.stringify({ run: 'r-there', billing: 'estimate' })}\n`);
  const elsewhere = hb(['activate', 'shop-3.1.0']);
  assert.equal(elsewhere.status, 0, elsewhere.stderr);
  assert.match(elsewhere.stderr, /limits: dayUsd \$60\.00 -> \$300\.00; run r-there started before this release and keeps the old limit/);
});

// DH-1152 AC 4: with 0.17.1 selected, a paused integration run that the legacy 0.14.0 home still holds blocks an
// activation. A single-home read (the baseline) misses it; the two-home guard names it.
test('a paused integration run in the legacy home holds an activation after 0.17.1 is selected', () => {
  const previous = Object.fromEntries(['HB_HOME', 'ARCHON_HOME', 'NODE_OPTIONS', 'DH663_RUNS_0.17.1', 'DH663_RUNS_0.14.0'].map((k) => [k, process.env[k]]));
  const base = fresh('two-home-base');
  const project = fresh('two-home-project');
  const home = path.join(TEST_TMP, 'two-home-hb');
  try {
    process.env.HB_HOME = home;
    process.env.ARCHON_HOME = base;
    process.env.NODE_OPTIONS = `--require="${SHIM.replaceAll('\\', '/')}"`;
    for (const version of ['0.17.1', '0.14.0']) {
      const bin = path.join(home, '.dev-harness/tools/archon', version, EXE);
      fs.mkdirSync(path.dirname(bin), { recursive: true });
      placeStandIn(bin);
    }
    const tool = { version: '0.17.1', bin: { [PLATFORM]: EXE }, assets: { [PLATFORM]: { name: EXE, sha256: 'x' } } };
    writeJson(path.join(project, '.harness/active.json'), { release: 'shop-1.0.0' });
    writeJson(path.join(project, '.harness/releases/shop-1.0.0/release.json'), { id: 'shop-1.0.0', gates: {}, tools: { archon: tool } });
    writeJson(path.join(project, '.harness/ledger.json'), { files: {}, preexisting: {}, reused: {} });
    const paused = { id: 'legacy-merge', workflow_name: 'hornbook-integrate', status: 'paused', metadata: { workflow_source: { origin: project } } };
    const empty = path.join(TEST_TMP, 'dh663-two-home-empty.json');
    const legacy = path.join(TEST_TMP, 'dh663-two-home-legacy.json');
    fs.writeFileSync(empty, JSON.stringify({ runs: [], total: 0 }));
    fs.writeFileSync(legacy, JSON.stringify({ runs: [paused], total: 1 }));
    process.env['DH663_RUNS_0.17.1'] = empty;
    process.env['DH663_RUNS_0.14.0'] = legacy;
    // The baseline reads only the selected engine's home and sees nothing to hold.
    assert.deepEqual(activationBlockers(project, { list: () => JSON.parse(fs.readFileSync(empty, 'utf8')) }).held, []);
    const both = activationBlockers(project);
    assert.equal(both.held.length, 1);
    assert.match(both.held[0], /^integration run legacy-merge is paused, and an integration is finished against the active release$/);
    assert.equal(runsInProgress(project), 1);
  } finally {
    for (const [k, v] of Object.entries(previous)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
  }
});

// DH-3205
test('a leftover record holds nothing although a later program has the number of its owner', (t) => {
  const held = (id) => asked([run(id, { working_path: project, metadata: { execution_owner: { host: os.hostname(), pid: process.pid } } })]).held.length;
  noteOwner('dh-663-noted', process.pid);
  assert.equal(withOriginalHolder(() => held('dh-663-noted')), 1, 'the owner itself still runs');
  playLaterProgram(t);
  assert.equal(held('dh-663-noted'), 0);
  assert.equal(held('dh-663-without-a-note'), 1);
});
