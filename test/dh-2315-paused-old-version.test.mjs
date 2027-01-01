// DH-2315: a paused hornbook-task run of an older task version holds the task's checkout, and a fresh build of the task
// must start anyway. hb clears such a run itself when nothing in it can be lost: its commits go to hb/task/<ID> first,
// then it is abandoned in Archon and recorded as retired. Any other run holding the checkout is named, with the command
// that clears it, in a launch failure that is not deferred, so the pump shows it as a need line.
//
// The stand-in Archon below refuses `workflow run` while a run that holds the checkout is paused, with the text Archon
// 0.19.0 prints for a start with --no-wait on a held checkout ("Workflow already active on this path (paused): ..."). The
// fixture's engine version is `test`, which hb starts without --no-wait, so the stand-in refuses every start while held.
// A holder is either listed in Archon's run list, where hb's launch check sees it before Archon is asked, or missing from
// that list (`unlisted`), where only Archon's own refusal names it; both routes are exercised. A row with endedHold: true
// has ended and holds the checkout all the same, as Archon 0.21 keeps it for a run that left a process behind (DH-3135).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { setImmediate as turn } from 'node:timers/promises';
import { settledRunLine } from '../src/verdict-recording.mjs';
import { endedHold } from '../src/ended-hold.mjs';
import { pumpCycle, pumpStartResult } from '../src/pump.mjs';
import { runningTasks } from '../components/backlog/lib/groom.mjs';
import { git, task } from './backlog-helpers.mjs';
import { deliverProject } from './deliver-fixture.mjs';
import { stillRuns } from './started-pid.mjs';

const HB = path.resolve(import.meta.dirname, '../bin/hb.mjs');
const ACTOR = 'codex:w1';
const FRESH = '0f0f0f0f-0000-4000-8000-000000000001';
const oldId = (n) => `e79eeacd-0000-4000-8000-00000000000${n}`;
const REASON = 'superseded: the task version changed';

// The stand-in Archon: rows in state.json, every call in calls.jsonl. A row with holds: true that is paused or running
// holds the checkout; a row with unlisted: true is read by `workflow get` but missing from `workflow runs` and `status`.
function writeShim(shim, dir) {
  fs.writeFileSync(shim, `if (/[\\\\/]tools[\\\\/]archon[\\\\/]/.test(process.execPath)) {
  const fs = require('fs'), path = require('path'), os = require('os');
  const dir = ${JSON.stringify(dir)};
  const file = path.join(dir, 'state.json');
  const out = (value) => fs.writeSync(1, JSON.stringify(value));
  if (path.basename(process.argv[1] ?? '') === 'project') { out({ projects: [] }); process.exit(0); }
  const [, mode, second, ...rest] = process.argv.slice(1);
  fs.appendFileSync(path.join(dir, 'calls.jsonl'), JSON.stringify(process.argv.slice(2)) + '\\n');
  const state = JSON.parse(fs.readFileSync(file, 'utf8'));
  const save = () => { fs.writeFileSync(file + '.tmp', JSON.stringify(state)); fs.renameSync(file + '.tmp', file); };
  const listed = state.runs.filter((r) => !r.unlisted);
  if (mode === 'runs') { out({ runs: listed, total: listed.length }); process.exit(0); }
  if (mode === 'status') { out({ runs: listed.filter((r) => ['running', 'paused'].includes(r.status)) }); process.exit(0); }
  if (mode === 'get') { out(state.runs.find((r) => r.id === second) ?? {}); process.exit(0); }
  if (mode === 'abandon' || mode === 'cancel') {
    const row = state.runs.find((r) => r.id === second);
    if (!row) { fs.writeSync(2, 'Error: Workflow run not found\\n'); process.exit(1); }
    row.status = 'cancelled';
    save();
    process.exit(0);
  }
  if (mode === 'run') {
    const holder = state.runs.find((r) => r.holds && (r.endedHold || ['paused', 'running'].includes(r.status)));
    if (holder) {
      const stop = holder.status === 'running' ? 'cancel' : 'abandon';
      fs.writeSync(2, 'Workflow already active on this path (' + holder.status + '): ' + holder.workflow_name + ', run ' + holder.id + '. Start again once it ends, or stop it: \`archon workflow ' + stop + ' ' + holder.id + '\`\\n');
      process.exit(1);
    }
    state.runs.push({ id: ${JSON.stringify(FRESH)}, workflow_name: second, status: 'running', user_message: rest.at(-1),
      transcript_path: path.join(dir, 'logs', ${JSON.stringify(FRESH)} + '.jsonl'),
      metadata: { execution_owner: { host: os.hostname(), pid: process.pid }, workflow_source: { origin: process.cwd() } } });
    save();
    fs.writeSync(1, 'run log logs/' + ${JSON.stringify(FRESH)} + '.jsonl\\n');
    process.exit(0);
  }
  out({});
  process.exit(0);
}`);
}

// A copy of the delivery project (DH-1 and DH-2 claimed by codex:w1) with the stand-in above and no runs yet.
function project() {
  const { project: p, root, home } = deliverProject();
  const dir = path.join(root, 'archon-state');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'state.json'), JSON.stringify({ runs: [] }));
  const shim = path.join(root, 'archon-shim.cjs');
  writeShim(shim, dir);
  const env = { ...process.env, HB_HOME: home, HB_ACTOR: '', NODE_OPTIONS: `--require="${shim.replaceAll('\\', '/')}"` };
  const hb = (...args) => new Promise((resolve) => {
    const child = spawn(process.execPath, [HB, ...args, '--project', p], { env, windowsHide: true });
    let stdout = '', stderr = '';
    child.stdout.on('data', (d) => { stdout += d; });
    child.stderr.on('data', (d) => { stderr += d; });
    child.on('error', () => resolve({ status: null, stdout, stderr }));
    child.on('close', (status) => resolve({ status, stdout, stderr }));
  });
  const state = () => JSON.parse(fs.readFileSync(path.join(dir, 'state.json'), 'utf8'));
  const setState = (s) => fs.writeFileSync(path.join(dir, 'state.json'), JSON.stringify(s));
  const calls = (mode) => fs.readFileSync(path.join(dir, 'calls.jsonl'), 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse)
    .filter((a) => a[0] === mode);
  const journal = () => fs.readFileSync(path.join(p, '.harness/runs.jsonl'), 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse);
  const origin = () => { git(p, 'fetch', '-q', 'origin'); return git(p, 'rev-parse', 'origin/hb/task/DH-1'); };
  const version = task(p, ['status', 'DH-1', '--json']).version;
  assert.equal(typeof version, 'string');
  return { p, root, hb, state, setState, calls, journal, origin, version };
}

// A paused hornbook-task run of DH-1 in its own linked worktree: started on `version` ('v-old' is an older task version),
// with one commit hb/task/DH-1 lacks unless commit is false, an uncommitted file when dirty, and a task branch that moved
// past its start when diverged, so its commit cannot be handed over fast-forward.
function pausedRun(f, n, { version = 'v-old', commit = true, dirty = false, diverged = false, unlisted = false, ended = false } = {}) {
  const { p, root } = f;
  const id = oldId(n);
  const branch = `hb/hornbook-task-90${n}`;
  const wt = path.join(root, `old-run-${n}`);
  git(p, 'fetch', '-q', 'origin');
  const baseline = git(p, 'rev-parse', 'origin/hb/task/DH-1');
  git(p, 'worktree', 'add', '-q', '-b', branch, wt, baseline);
  let head = baseline;
  if (commit) {
    fs.writeFileSync(path.join(wt, `old-${n}.txt`), `${n}\n`);
    git(wt, 'add', `old-${n}.txt`);
    git(wt, '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', `old run ${n}`);
    head = git(wt, 'rev-parse', 'HEAD');
  }
  if (dirty) fs.writeFileSync(path.join(wt, 'unsaved.txt'), 'not committed\n');
  if (diverged) {
    const other = git(p, '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit-tree', `${baseline}^{tree}`, '-p', baseline, '-m', 'moved on');
    git(p, 'push', '-q', 'origin', `${other}:refs/heads/hb/task/DH-1`);
  }
  fs.appendFileSync(path.join(p, '.harness/runs.jsonl'), JSON.stringify({ run: id, workflow: 'hornbook-task', release: 'test',
    deliveryLaunch: { task: 'DH-1', branch, baseline, version } }) + '\n');
  const s = f.state();
  s.runs.push({ id, workflow_name: 'hornbook-task', status: ended ? 'cancelled' : 'paused', holds: true, ...(ended && { endedHold: true }), ...(unlisted && { unlisted: true }),
    user_message: `Backlog task DH-1 (version ${version}): Test`, working_path: wt,
    metadata: { workflow_source: { origin: p } } });
  f.setState(s);
  return { id, branch, wt, head };
}

// The launch's detached supervisor, when one started, has ended: it runs Git in the project while it records. Its log
// holds its number and then its first heartbeat, a moment at which it ran; without that line the number alone decides.
async function supervisorsEnded(p) {
  const dir = path.join(p, '.harness');
  for (let i = 0; i < 1200; i++) {
    const supervisors = fs.readdirSync(dir).filter((f) => /^last-run-.*\.log$/.test(f))
      .map((f) => fs.readFileSync(path.join(dir, f), 'utf8').match(/supervisor-pid (\d+)(?:\nheartbeat \S+ (\S+)\n)?/)).filter(Boolean);
    if (!supervisors.some(([, pid, beat]) => stillRuns(Number(pid), Date.parse(beat)))) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  assert.fail('the launch supervisor did not end');
}

const start = (f) => f.hb('run', 'hornbook-task', '--task', 'DH-1', '--as', ACTOR, '--json');
const lastHb = (stderr) => stderr.trim().split('\n').filter((l) => l.startsWith('hb: ')).pop() ?? '';

// Each launch into a held checkout is played once; the cases that read another part of what it left share it.
const launches = new Map();
function launchInto(what, n, holder) {
  if (!launches.has(what)) launches.set(what, (async () => {
    const f = project();
    const old = pausedRun(f, n, holder(f));
    const before = f.origin();
    const r = await start(f);
    await supervisorsEnded(f.p);
    return { f, old, before, r };
  })());
  return launches.get(what);
}
const clearedLaunch = (unlisted) => launchInto(`cleared ${unlisted}`, 1, () => ({ unlisted }));

for (const unlisted of [false, true]) {
  test(`a paused run of an older task version is cleared and the fresh run starts${unlisted ? ' (named only by Archon)' : ''}`, async () => {
    const { f, old, before, r } = await clearedLaunch(unlisted);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(JSON.parse(r.stdout.slice(0, r.stdout.lastIndexOf('}') + 1)).run, FRESH);
    assert.notEqual(before, old.head);
    assert.equal(f.origin(), old.head, 'the old run\'s commit is on hb/task/DH-1');
    assert.deepEqual(f.calls('abandon').map((a) => a[1]), [old.id]);
    // The fresh launch starts from the task branch that holds the delivered commit.
    const proof = f.journal().find((l) => l.run === FRESH && l.deliveryLaunch)?.deliveryLaunch;
    assert.ok(proof, JSON.stringify(f.journal()));
    git(f.p, 'merge-base', '--is-ancestor', old.head, proof.baseline);
  });
}

test('a cleared run is recorded as retired', async () => {
  const { f, old, r } = await clearedLaunch(false);
  assert.equal(r.status, 0, r.stderr);
  const lines = f.journal().filter((l) => l.run === old.id && l.retired);
  assert.equal(lines.length, 1, JSON.stringify(f.journal()));
  const [line] = lines;
  assert.equal(line.retired, true);
  assert.equal(line.reason, REASON);
  assert.equal(line.by, ACTOR);
  assert.ok(!Number.isNaN(Date.parse(line.retiredAt)));
  assert.equal(line.archonStatus, 'cancelled');
  assert.deepEqual(settledRunLine(line), { verdict: 'retired', reason: REASON, by: ACTOR });
  // The journal as the old run left it: its lines alone no longer count DH-1 as running (the fresh run has its own).
  const scratch = path.join(f.root, 'old-only');
  fs.mkdirSync(path.join(scratch, '.harness'), { recursive: true });
  const oldLines = f.journal().filter((l) => l.run === old.id);
  fs.writeFileSync(path.join(scratch, '.harness/runs.jsonl'), oldLines.slice(0, -1).map((l) => JSON.stringify(l)).join('\n') + '\n');
  assert.ok(runningTasks(scratch).running.includes('DH-1'), 'before its retirement the paused run counts as running');
  fs.writeFileSync(path.join(scratch, '.harness/runs.jsonl'), oldLines.map((l) => JSON.stringify(l)).join('\n') + '\n');
  assert.deepEqual(runningTasks(scratch).running, []);
});

// Each holder hb must not clear: an old-version run with an uncommitted file, an old-version run whose commit cannot be
// handed to hb/task/DH-1, and a run of the current task version, listed or named only by Archon's refusal.
const HOLDERS = {
  'an uncommitted file': { dirty: true },
  'a refused commit delivery': { diverged: true },
  'the current task version': { current: true },
  'the current task version, named only by Archon': { current: true, unlisted: true },
};
const heldLaunch = (what) => launchInto(what, 2, (f) => ({ ...HOLDERS[what], version: HOLDERS[what].current ? f.version : 'v-old' }));

test('a held checkout that cannot be cleared names the run', async () => {
  for (const what of Object.keys(HOLDERS)) {
    const { f, old, r } = await heldLaunch(what);
    assert.equal(r.status, 1, `${what}: ${r.stdout}`);
    const line = lastHb(r.stderr);
    assert.ok(line.startsWith(`hb: ${old.id} (paused)`), `${what}: ${r.stderr}`);
    assert.ok(!line.startsWith('hb: launch deferred'), what);
    assert.ok(line.includes(`hb run --cancel ${old.id} --as ${ACTOR}`), `${what}: ${line}`);
    assert.deepEqual(f.calls('abandon'), [], what);
    assert.ok(!f.journal().some((l) => l.run === old.id && l.retired), what);
  }
});

const endedLaunch = () => launchInto('an ended run', 3, () => ({ ended: true }));

test('a checkout an ended run still holds is answered with the command that withdraws its hold', async () => {
  const { f, old, r } = await endedLaunch();
  assert.equal(r.status, 1, r.stdout);
  const line = lastHb(r.stderr);
  const engine = process.platform === 'win32' ? "\\$env:ARCHON_HOME='[^']+'; & '[^']+'" : "ARCHON_HOME='?[^'\"]+'? '?[^'\"]+'?";
  assert.match(line, new RegExp(`^hb: an ended run \\(cancelled\\) holds DH-1's checkout; stop the processes it left, then withdraw its hold: ${engine} hold withdraw --run ${old.id} and start again`));
  assert.ok(!line.includes('hb run --cancel'), line);
  assert.deepEqual([f.calls('withdraw'), f.calls('abandon')], [[], []]);
  assert.ok(!f.journal().some((l) => l.run === old.id && l.retired));
});

// What the pump tells about a start that gave this answer.
async function pumpNeed(answer) {
  const lines = [];
  const io = {
    runs: () => [], recorded: () => new Map(), brief: () => ({ claims: [], next: [] }), launches: () => ({ tasks: [] }),
    roles: () => ({ coordinator: ACTOR }), status: () => ({ stage: 'READY' }), refining: () => [],
    propose: () => ({ ids: ['DH-1'], free: 1 }), claim: (id) => `receipt-${id}`,
    start: async () => pumpStartResult({ ok: answer.status === 0, status: answer.status, stdout: answer.stdout, stderr: answer.stderr }),
  };
  await pumpCycle({ actor: ACTOR, builds: 1, grooms: 0, io, memo: { said: new Set(), tried: new Set() }, now: 1, say: (l) => lines.push(l) });
  await turn();
  const needs = lines.filter((l) => l.startsWith('NEEDS COORDINATOR: ') && l.includes('DH-1 did not start'));
  assert.equal(needs.length, 1, lines.join('\n'));
  assert.ok(!lines.some((l) => l.startsWith('deferred ')), lines.join('\n'));
  return needs[0];
}

test('the pump names the run holding the checkout', async () => {
  const { old, r } = await heldLaunch('an uncommitted file');
  const need = await pumpNeed(r);
  assert.ok(need.includes(old.id) && need.includes(`hb run --cancel ${old.id}`), need);
  // The command that withdraws a hold stands whole, also when hb finds the hold only in Archon's refusal, whose code comes
  // first, and the two folders are long. No sign in a folder's name reaches the shell of either platform as more than itself.
  const long = `/srv/${'a-long-folder/'.repeat(8)}`, odd = `${long}Ann's "$HOME" \`x\``;
  for (const [platform, folder, withdraw] of [
    ['linux', long, `ARCHON_HOME=${long}home ${long}archon hold withdraw --run ${old.id}`],
    ['linux', odd, `ARCHON_HOME='${odd.replace("'", "'\\''")}home' '${odd.replace("'", "'\\''")}archon' hold withdraw --run ${old.id}`],
    ['win32', odd, `$env:ARCHON_HOME='${odd.replace("'", "''")}home'; & '${odd.replace("'", "''")}archon' hold withdraw --run ${old.id}`],
  ]) {
    const advice = endedHold({ run: old.id, status: 'cancelled' }, 'this checkout', `${folder}archon`, `${folder}home`, platform);
    for (const lead of ['', 'Archon refused: checkout_held: ', 'Archon refused: refused: ']) {
      const told = await pumpNeed({ status: 1, stdout: '', stderr: `hb: ${lead}${advice}\n` });
      assert.ok(told.includes(`then withdraw its hold: ${withdraw}`), told);
    }
  }
});

test('cancel clears a paused run of an older task version', async () => {
  const f = project();
  const old = pausedRun(f, 4);
  const r = await f.hb('run', '--cancel', old.id, '--as', ACTOR, '--json');
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(f.calls('abandon').map((a) => a[1]), [old.id]);
  assert.equal(f.origin(), old.head);
  const lines = f.journal().filter((l) => l.run === old.id && l.retired);
  assert.equal(lines.length, 1);
  assert.deepEqual(settledRunLine(lines[0]), { verdict: 'retired', reason: REASON, by: ACTOR });
  assert.equal(lines[0].archonStatus, 'cancelled');
});
