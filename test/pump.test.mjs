// hb pump: the count of a project's running runs and each decision of a cycle, with fakes for the runs and the ledger.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { runningTasks } from '../components/backlog/lib/groom.mjs';
import { preflightRun } from '../src/run-preflight.mjs';
import { recordRefusal } from '../src/retrospect.mjs';
import { decisionOf, inventoryRuns, launchingTasks, launchOutcomes, projectIo, projectRuns, pump, pumpCycle, pumpLock, pumpStartResult, startArgs, taskOf } from '../src/pump.mjs';
import { startSuccessor } from '../src/pump-handoff.mjs';
import { statePath } from '../src/names.mjs';
import { releaseGate } from '../src/session.mjs';
import { removeFolder } from './remove-folder.mjs';
import { TEST_TMP } from './temp-root.mjs';

const NOW = Date.parse('2026-11-11T12:00:00Z');
const at = (minutesAgo) => new Date(NOW - minutesAgo * 60000).toISOString();
const ACTOR = 'claude:coordinator';

// A run as projectRuns returns it.
const run = (id, workflow, task, status = 'running', minutesAgo = 10) => ({
  id, workflow: `hornbook-${workflow}`, task, status, stale: false, live: ['running', 'pending', 'queued'].includes(status),
  started: NOW - minutesAgo * 60000, ended: NOW - minutesAgo * 60000,
});

// The facts and actions of one project, as plain values; every action taken is kept in `calls`.
// `running` is what hb's own run records list as running; null when they cannot be read. `launches` is what they show
// being launched: { tasks, unnamed }, nothing by default; a test may change it between reads. `stages` is a task's
// stage as read again just before its groom; REFINING with no condition by default.
function fake({ runs = [], recorded = {}, refining = [], brief = {}, ready = [], free, roles = {}, checks = {}, starts = {}, refreshes = {}, running = [], launches = {}, stages = {}, claimReceipts = {}, decisions = {}, classifications, handoffs = null, handoffResults = {}, quota = null, profile, checkProfile } = {}) {
  const calls = [], lines = [], profiles = [];
  const boundStarts = [];
  let n = 0;
  const io = {
    runs: () => (runs instanceof Error ? (() => { throw runs; })() : runs.map((r) => ({ ...r }))),
    recorded: () => new Map(Object.entries(recorded)),
    // A paused decision run: its items and the ones already answered, per run id; false when it is another pause.
    decision(id) {
      const d = decisions[id];
      if (d instanceof Error) throw d;
      return d ?? { decision: false };
    },
    // The gate's classification of a failed build's checks (DH-1245); an optional fact like holds, null when it cannot be read.
    ...(classifications && { classification(id) {
      calls.push(`classification ${id}`);
      const out = classifications[id] ?? null;
      if (out instanceof Error) throw out;
      return out;
    } }),
    answer(id) {
      calls.push(`answer ${id}`);
      return { run: id, answers: 1 };
    },
    check(id) {
      calls.push(`check ${id}`);
      const out = checks[id] ?? { verdict: 'passed' };
      if (out instanceof Error) throw out;
      if (out.verdict !== 'running') recorded[id] = out.verdict;
      return out;
    },
    start(workflow, task, receipt, selected) {
      calls.push(`start ${workflow} ${task}`);
      profiles.push([workflow, task, selected]);
      if (receipt) boundStarts.push({ task, receipt });
      // An array answers the starts of that task in turn; the last answer stays.
      const given = starts[`${workflow} ${task}`];
      const out = (Array.isArray(given) ? given.length > 1 ? given.shift() : given[0] : given) ?? { run: `new-run-${++n}` };
      if (out.run) runs.push(run(out.run, workflow.replace('hornbook-', ''), task));
      return out;
    },
    // The READY tasks in the order next proposes them; the ledger has `free` places, as many as are asked for by default.
    propose: (n) => ({ ids: ready.slice(0, Math.min(n, free ?? n)), free: free ?? n }),
    claim(id) {
      calls.push(`claim ${id}`);
      ready.splice(ready.indexOf(id), 1);
      return claimReceipts[id];
    },
    refresh(id) {
      calls.push(`refresh ${id}`);
      const out = refreshes[id] ?? { outcome: 'no-op' };
      if (out instanceof Error) throw out;
      return out;
    },
    roles: (id) => roles[id] ?? { coordinator: ACTOR, po: 'human:po' },
    refining: () => refining.map((t) => (typeof t === 'string' ? { id: t, condition: null } : t)),
    status: (id) => (stages[id] instanceof Error ? (() => { throw stages[id]; })() : { stage: 'REFINING', condition: null, ...stages[id] }),
    brief: () => ({ claims: [], decisions: [], next: [], ...brief }),
    running: () => running,
    launches: () => ({ tasks: [...(launches.tasks ?? [])], unnamed: [...(launches.unnamed ?? [])] }),
    max: () => 3,
    ...(quota && { quota: () => quota.value }),
    // The quota-stopped runs held in custody, and what the handoff of each answers (a run id the pump asks for once).
    ...(handoffs && { handoffs: () => handoffs, handoff(id) {
      calls.push(`handoff ${id}`);
      const out = handoffResults[id] ?? { state: 'held', reason: 'no later allowed profile can continue it' };
      if (out instanceof Error) throw out;
      return out;
    } }),
    ...(checkProfile && { checkProfile: (id) => { calls.push(`check-profile ${id}`); return checkProfile(id); } }),
  };
  const memo = { said: new Set(), tried: new Set() };
  const cycle = (builds, grooms, now = NOW) => pumpCycle({ actor: ACTOR, builds, grooms, io, memo, now, profile, say: (line) => lines.push(line) });
  return { io, calls, lines, cycle, launches, boundStarts, profiles, needs: () => lines.filter((l) => l.startsWith('NEEDS COORDINATOR: ')) };
}

test('a run message names its task in both forms hb writes, and nothing else does', () => {
  assert.equal(taskOf('Backlog task DH-12 (version abc): title\nmore DH-99'), 'DH-12');
  assert.equal(taskOf('DH-7\nRun input: W10='), 'DH-7');
  assert.equal(taskOf('DH-8 task'), 'DH-8');
  assert.equal(taskOf('fix the DH-9 thing'), null);
  assert.equal(taskOf(undefined), null);
});

test('a run belongs to the project from its main checkout or any linked worktree, and a run of another repository does not', () => {
  // A repository with a linked worktree, as git lays them out, and a second repository.
  const main = path.join(TEST_TMP, 'repo'), linked = path.join(TEST_TMP, 'repo-linked'), other = path.join(TEST_TMP, 'other-repo');
  fs.mkdirSync(path.join(main, '.git/worktrees/linked'), { recursive: true });
  fs.writeFileSync(path.join(main, '.git/worktrees/linked/commondir'), '../..\n');
  fs.mkdirSync(path.join(main, 'src'));
  fs.mkdirSync(linked);
  fs.writeFileSync(path.join(linked, '.git'), `gitdir: ${path.join(main, '.git/worktrees/linked')}\n`);
  fs.mkdirSync(path.join(other, '.git'), { recursive: true });
  const from = (id, origin) => ({ id, workflow_name: 'hornbook-groom', status: 'running', user_message: 'DH-1', started_at: at(5), ...(origin && { metadata: { workflow_source: { origin } } }) });
  // The last two record no checkout as their source: Archon listed them for this project, so they count.
  const list = [from('main', main), from('linked', linked), from('other', other), from('subfolder', path.join(main, 'src')), from('unrecorded')];
  for (const project of [main, linked]) assert.deepEqual(projectRuns(list, project).map((r) => r.id), ['main', 'linked', 'subfolder', 'unrecorded'], project);
  assert.deepEqual(projectRuns(list, other).map((r) => r.id), ['other', 'subfolder', 'unrecorded']);
});

test("only this project's runs are counted, and a run whose process is gone is not live", () => {
  const checkout = path.join(TEST_TMP, 'project');
  for (const dir of [checkout, path.join(TEST_TMP, 'another-project')]) fs.mkdirSync(path.join(dir, '.git'), { recursive: true });
  const list = [
    { id: 'a', workflow_name: 'hornbook-task', status: 'running', user_message: 'Backlog task DH-1 (version 1): x', started_at: at(30), metadata: { workflow_source: { origin: checkout }, execution_owner: { host: 'here', pid: 10 } } },
    { id: 'b', workflow_name: 'hornbook-groom', status: 'pending', user_message: 'DH-2\nRun input: W10=', started_at: at(5) },
    { id: 'c', workflow_name: 'hornbook-task', status: 'running', user_message: 'Backlog task DH-3 (version 1): x', started_at: at(40), metadata: { workflow_source: { origin: path.join(TEST_TMP, 'another-project') } } },
    { id: 'd', workflow_name: 'hornbook-task', status: 'running', user_message: 'Backlog task DH-4 (version 1): x', started_at: at(50), metadata: { workflow_source: { origin: checkout }, execution_owner: { host: 'here', pid: 11 } } },
    { id: 'e', workflow_name: 'hornbook-groom', status: 'completed', user_message: 'DH-5', started_at: at(90), completed_at: at(60) },
  ];
  const runs = projectRuns(list, checkout, { host: 'here', isGone: (pid) => pid === 11 });
  assert.deepEqual(runs.map((r) => r.id), ['a', 'b', 'd', 'e']);
  assert.deepEqual(runs.filter((r) => r.live).map((r) => `${r.workflow} ${r.task}`), ['hornbook-task DH-1', 'hornbook-groom DH-2']);
  assert.deepEqual(runs.filter((r) => r.stale).map((r) => r.id), ['d']);
  assert.equal(runs.find((r) => r.id === 'e').ended, Date.parse(at(60)));
  assert.throws(() => projectRuns([{ id: 'x', workflow_name: 'hornbook-task', status: 'mystery' }], checkout), /cannot read \(x, status mystery\)/);
});

test('an active run left by a moved or deleted checkout is named once and does not stop the cycle', async () => {
  const project = path.join(TEST_TMP, 'inventory-project');
  fs.mkdirSync(path.join(project, '.git'), { recursive: true });
  const own = { id: 'own', workflow_name: 'hornbook-task', status: 'running', user_message: 'Backlog task DH-1 (version 1): x', started_at: at(5), metadata: { workflow_source: { origin: project } } };
  // Another project's paused groom whose checkout is gone: Archon's all-projects list shows it, no repository claims it.
  const leftover = { id: 'leftover', workflow_name: 'hornbook-groom', status: 'paused', user_message: 'DH-7', started_at: at(50), working_path: path.join(TEST_TMP, 'inventory-gone') };
  const read = (_dir, args) => { const runs = args.includes('--all') ? [own, leftover] : [own]; return { runs, total: runs.length }; };
  const runs = inventoryRuns(project, read);
  assert.deepEqual(runs.map((r) => r.id), ['own']);
  assert.deepEqual(runs.unattributed, ['leftover']);
  const p = fake({ ready: ['DH-2'] });
  p.io.runs = () => inventoryRuns(project, read);
  assert.deepEqual(await p.cycle(2, 0), { builds: 2, grooms: 0 });
  assert.deepEqual(p.calls, ['claim DH-2', 'start hornbook-task DH-2']);
  await p.cycle(2, 0);
  assert.equal(p.lines.filter((l) => l.startsWith('run leftover is active but cannot be attributed')).length, 1, p.lines.join('\n'));
});

test('an ended run is recorded once; a cancelled, an old, a recorded and an integration run are not', async () => {
  const p = fake({
    runs: [
      run('task-done', 'task', 'DH-1', 'completed'), run('groom-failed', 'groom', 'DH-2', 'failed'),
      run('cancelled', 'task', 'DH-3', 'cancelled'), run('old', 'task', 'DH-4', 'completed', 25 * 60),
      run('known', 'task', 'DH-5', 'completed'), run('integrate', 'integrate', 'DH-6', 'completed'), run('going', 'task', 'DH-7'),
    ],
    recorded: { known: 'passed' },
    checks: { 'groom-failed': { verdict: 'blocked', problems: ['gate draft is failed'] } },
  });
  await p.cycle(1, 0);
  await p.cycle(1, 0);
  assert.deepEqual(p.calls, ['check task-done', 'check groom-failed']);
  assert.ok(p.lines.includes('recorded DH-1 hornbook-task task-don: passed'), p.lines.join('\n'));
  assert.ok(p.lines.includes('recorded DH-2 hornbook-groom groom-fa: blocked (gate draft is failed)'), p.lines.join('\n'));
  assert.deepEqual(p.needs(), [`NEEDS COORDINATOR: integration run integrate of DH-6 ended; finish it with hb run --check integrate --as ${ACTOR}`]);
});

// DoD #2: one pump cycle records an ended run it did not start whose supervisor is gone (nothing live watches it).
test('one pump cycle records an ended run it did not start whose supervisor is gone', async () => {
  const orphan = { ...run('orphan', 'task', 'DH-1', 'completed'), live: false, stale: false };
  const p = fake({ runs: [orphan] });
  await p.cycle(1, 0);
  assert.deepEqual(p.calls, ['check orphan']);
  assert.deepEqual(p.lines.filter((l) => l.startsWith('recorded DH-1')), ['recorded DH-1 hornbook-task orphan: passed']);
});

test('a run that cannot be recorded, a paused run and a stale run each need the coordinator, once', async () => {
  const p = fake({
    runs: [run('broken', 'task', 'DH-1', 'failed'), run('paused', 'groom', 'DH-2', 'paused'), { ...run('stale', 'task', 'DH-3'), live: false, stale: true }],
    checks: { broken: new Error('run broken has no readable provenance') },
  });
  assert.deepEqual(await p.cycle(1, 0), { builds: 0, grooms: 0 });
  await p.cycle(1, 0);
  assert.deepEqual(p.calls, ['check broken']);
  assert.equal(p.needs().length, 3);
  assert.match(p.needs().join('\n'), /run broken of DH-1 ended but could not be recorded: run broken has no readable provenance/);
  assert.match(p.needs().join('\n'), /run paused of DH-2 is paused/);
  // DH-1969: the line names the commands that work for a dead build, never --cancel; the one that goes on is first (DH-2801).
  const stale = p.needs().find((l) => l.includes('run stale '));
  assert.match(stale, /run stale \(hornbook-task, DH-3\) is shown as running but its process is gone; .*hb run --resume stale --as .*hb run --wait stale --as /);
  assert.doesNotMatch(stale, /--cancel/);
});

// DH-1173: a typed quota pause that is still resumable keeps its own recovery. Nothing hb holds in custody is a pause, so
// the pump's handoff source list is empty for it, it is named once, and no launch or handoff is requested for it.
test('a typed resumable quota pause is named once and gets no new launch or handoff', async () => {
  const p = fake({ runs: [run('quota-paused', 'task', 'DH-4', 'paused')], handoffs: [] });
  await p.cycle(1, 0);
  await p.cycle(1, 0);
  assert.deepEqual(p.calls, []);
  assert.equal(p.needs().length, 1);
  assert.match(p.needs()[0], /run quota-paused of DH-4 is paused/);
});

const SOURCE = { run: 'stopped-run', task: 'DH-1', workflow: 'hornbook-task', occurrence: 'failed:ev-1' };

test('a quota-stopped source is handed off once per pump, and only when a build slot is free now', async () => {
  // No free build slot (the pump was asked for none, or the slot is taken): zero requests, however many cycles.
  const none = fake({ handoffs: [SOURCE], handoffResults: { 'stopped-run': { state: 'started', successor: 'next-run' } } });
  await none.cycle(0, 0);
  await none.cycle(0, 0);
  assert.deepEqual(none.calls, [], 'zero build slots start nothing');
  const full = fake({ runs: [run('other', 'task', 'DH-9')], handoffs: [SOURCE], handoffResults: { 'stopped-run': { state: 'started', successor: 'next-run' } } });
  await full.cycle(1, 0);
  assert.ok(!full.calls.includes('handoff stopped-run'), 'a taken slot starts nothing');
  // A free slot asks once; the successor counts as running, so a second cycle starts no other build.
  const free = fake({ handoffs: [SOURCE], handoffResults: { 'stopped-run': { state: 'started', successor: 'next-run' } } });
  await free.cycle(1, 0);
  await free.cycle(1, 0);
  assert.deepEqual(free.calls.filter((c) => c.startsWith('handoff')), ['handoff stopped-run']);
  assert.ok(free.lines.some((l) => /run stopped-run of DH-1 stopped on a usage limit and was continued as run next-run/.test(l)), free.lines.join('\n'));
});

test('a held handoff is one coordinator item naming its reason and starts nothing; a handoff that throws is one too', async () => {
  const held = fake({ handoffs: [SOURCE], handoffResults: { 'stopped-run': { state: 'held', reason: 'no later allowed profile can continue hornbook-task (b: uses an exhausted claude quota pool)' } } });
  await held.cycle(1, 0);
  await held.cycle(1, 0);
  assert.deepEqual(held.calls.filter((c) => c.startsWith('handoff')), ['handoff stopped-run']);
  assert.equal(held.needs().length, 1);
  assert.match(held.needs()[0], /stopped on a usage limit and was not continued: no later allowed profile.*nothing was started/);
  assert.ok(!held.calls.some((c) => c.startsWith('start')));
  const broken = fake({ handoffs: [SOURCE], handoffResults: { 'stopped-run': new Error('lock busy') } });
  await broken.cycle(1, 0);
  assert.match(broken.needs().join('\n'), /its handoff failed: lock busy/);
});

test('a source of a task another actor coordinates is left to that actor', async () => {
  const p = fake({ handoffs: [SOURCE], roles: { 'DH-1': { coordinator: 'claude:other', po: 'human:po' } } });
  await p.cycle(1, 0);
  assert.deepEqual(p.calls.filter((c) => c.startsWith('handoff')), []);
});

// A check whose verdict line reached runs.jsonl (the fake's recorded runs list it) while its receipts did not reach the ledger.
const REFUSAL = 'task record-batch: contention: the ledger moved during 5 attempts; run the command again';
const refusedCheck = { verdict: 'passed', recorded: { task: 'DH-1', refused: REFUSAL } };
const recordedLine = (p) => p.lines.filter((l) => l.startsWith('recorded DH-1'));

test('a check whose recording was refused is not printed as recorded, and its line names the run and the refusal', async () => {
  const p = fake({ runs: [run('refused-run', 'task', 'DH-1', 'completed')], checks: { 'refused-run': refusedCheck } });
  await p.cycle(0, 0);
  assert.deepEqual(recordedLine(p), []);
  assert.equal(p.lines.filter((l) => l.includes('refused-') && l.includes(REFUSAL)).length, 1, p.lines.join('\n'));
});

test('a refused recording is checked again in the next cycle although runs.jsonl lists its verdict, and recorded when that check records it', async () => {
  const checks = { 'refused-run': refusedCheck };
  const p = fake({ runs: [run('refused-run', 'task', 'DH-1', 'completed')], checks });
  await p.cycle(0, 0);
  assert.equal(p.io.recorded().get('refused-run'), 'passed');
  checks['refused-run'] = { verdict: 'passed', recorded: { task: 'DH-1' } };
  await p.cycle(0, 0);
  assert.deepEqual(p.calls, ['check refused-run', 'check refused-run']);
  assert.deepEqual(recordedLine(p), ['recorded DH-1 hornbook-task refused-: passed']);
});

test('a run whose recording is refused every time is checked three times in one pump, then named once for the coordinator', async () => {
  const p = fake({ runs: [run('refused-run', 'task', 'DH-1', 'completed')], checks: { 'refused-run': refusedCheck } });
  for (let c = 0; c < 4; c++) await p.cycle(0, 0);
  assert.deepEqual(p.calls, ['check refused-run', 'check refused-run', 'check refused-run']);
  assert.equal(p.needs().length, 1, p.lines.join('\n'));
  assert.ok(p.needs()[0].includes('refused-run') && p.needs()[0].includes(REFUSAL) && p.needs()[0].includes(`hb run --check refused-run --as ${ACTOR}`), p.needs()[0]);
});

test('a passed groom whose recording was refused starts no adjudication in that cycle or the next', async () => {
  const p = fake({ runs: [run('groom', 'groom', 'DH-1', 'completed')], refining: ['DH-1'], checks: { groom: refusedCheck } });
  await p.cycle(0, 0);
  await p.cycle(0, 0);
  assert.deepEqual(p.calls.filter((c) => c.startsWith('start')), [], p.calls.join('\n'));
});

test('a check that failed with hb\'s error summary is not printed as recorded and is checked again in the next cycle', async () => {
  const p = fake({
    runs: [run('locked-run', 'task', 'DH-1', 'completed')],
    checks: { 'locked-run': { status: null, verdict: 'blocked', problems: ['run locked-run is being recorded by another process; waited 60 seconds; nothing recorded'], recorded: null } },
  });
  await p.cycle(0, 0);
  await p.cycle(0, 0);
  assert.deepEqual(recordedLine(p), []);
  assert.deepEqual(p.calls, ['check locked-run', 'check locked-run']);
});

test('builds are topped up to the limit from the tasks next claims, counting the builds that run', async () => {
  const p = fake({ runs: [run('b1', 'task', 'DH-1'), run('b2', 'task', null, 'pending')], ready: ['DH-10', 'DH-11', 'DH-12', 'DH-13'] });
  assert.deepEqual(await p.cycle(4, 0), { builds: 4, grooms: 0 });
  assert.deepEqual(p.calls, ['claim DH-10', 'start hornbook-task DH-10', 'claim DH-11', 'start hornbook-task DH-11']);
  assert.deepEqual(p.lines, ['build of DH-10 started: run new-run-1', 'build of DH-11 started: run new-run-2']);
  // The places are full now, so the next cycle claims nothing.
  assert.deepEqual(await p.cycle(4, 0), { builds: 4, grooms: 0 });
  assert.equal(p.calls.length, 4);
});

// DH-14 can only be claimed after the first four starts have answered.
const fiveReady = ['DH-10', 'DH-11', 'DH-12', 'DH-13', 'DH-14'];
const firstFour = fiveReady.slice(0, 4).flatMap(id => [`claim ${id}`, `start hornbook-task ${id}`]);
const fifth = ['claim DH-14', 'start hornbook-task DH-14'];

test('a build that does not start keeps its claim and stops further claims for this pump', async () => {
  const p = fake({ ready: [...fiveReady], starts: { 'hornbook-task DH-10': { error: 'Archon exited before naming a run' } } });
  await p.cycle(5, 0);
  await p.cycle(5, 0);
  assert.deepEqual(p.calls, [...firstFour, 'refresh DH-10']);
  assert.match(p.needs()[0], /the build of DH-10 did not start: Archon exited before naming a run/);
  assert.match(p.needs()[1], /DH-10 stays claimed by claude:coordinator without a build, and this pump claims no further task/);
  assert.equal(p.needs().length, 2);
});

const REFUSED = { error: 'the branch names an older harness release' };

function olderHbRefusal() {
  const gate = releaseGate({
    project: path.join(TEST_TMP, 'pump-release-gate'),
    active: { release: 'hornbook-2.0.0', builder: { version: '2.0.0', fingerprint: 'b'.repeat(64) } },
    me: { version: '1.0.0', fingerprint: 'a'.repeat(64) },
    cmd: 'run', args: ['hornbook-task'], opts: { task: 'DH-10' }, env: {},
  });
  assert.equal(gate.state, 'ahead');
  assert.equal(gate.refuse, true);
  return pumpStartResult({ ok: false, status: 1, stdout: '', stderr: gate.lines.join('\n') });
}

test('an older hb lets the next READY claim proceed while a legacy older-project refusal stops it', async () => {
  // Captured from releaseGate at ad8d431d898e. DH-1130 made this direction advisory.
  const behind = pumpStartResult({ ok: false, status: 1, stdout: '', stderr: `hb: this project's harness is release hornbook-1.0.0, built by hb 1.0.0 (aaaaaaaaaaaa); the hb you called is 2.0.0 (bbbbbbbbbbbb)
hb: its skills, workflows and task script are older than this hb, so new runs, hb lane commands other than land, hb deliver, hb pump and the other task commands that write refuse until the project is updated, while the reads of hb task and its decisions (accept, reject, ready, close, reopen, lesson, goal-fit, claim, release, heartbeat, interpret, delegate, role-default, set, save, new) still run; nothing was written. The update: hb upgrade --bump patch (it says itself when a run in progress holds it)
hb: who: hb checks no role for it; by the shipped rules the project's coordinator runs it. If that is not you, tell them: "hb 2.0.0 refuses in this project because its release hornbook-1.0.0 is older; please run hb upgrade --bump patch". Then hb start --as <host>:<name>. Before updating, local guide for active hornbook-1.0.0 is missing, empty or unreadable; keep the supported update and start sequence above.` });
  const olderProject = fake({ ready: [...fiveReady], starts: { 'hornbook-task DH-10': behind } });
  await olderProject.cycle(5, 0);
  assert.deepEqual(olderProject.calls, [...firstFour, 'refresh DH-10']);
  assert.match(olderProject.needs().join('\n'), /claims no further task/);

  const olderHb = fake({ ready: [...fiveReady], starts: { 'hornbook-task DH-10': olderHbRefusal() }, claimReceipts: { 'DH-10': 'original' } });
  assert.deepEqual(await olderHb.cycle(5, 0), { builds: 4, grooms: 0 });
  assert.deepEqual(olderHb.calls, [...firstFour, ...fifth]);
  assert.deepEqual(olderHb.needs(), []);
});

test('after a refresh and launcher wait only the original claim gets an early build, once', async () => {
  const ahead = olderHbRefusal();
  const brief = { claims: [], next: [] }, stages = {};
  const p = fake({
    brief, stages, ready: ['DH-10', 'DH-11'], claimReceipts: { 'DH-10': 'original-10', 'DH-11': 'original-11' },
    starts: { 'hornbook-task DH-10': [REFUSED, ahead, { run: 'run-10' }], 'hornbook-task DH-11': [ahead, { run: 'run-11' }] },
    refreshes: { 'DH-10': { outcome: 'pushed', release: { from: 'old', to: 'new' } } },
  });
  await p.cycle(2, 0);
  const firstCycle = p.calls.length;
  for (const [id, receipt] of [['DH-10', 'original-10'], ['DH-11', 'replacement-11']]) {
    const actor = { id: ACTOR };
    brief.claims.push({ task: id, actor, since: at(1) });
    brief.next.push({ id, stage: 'IMPLEMENTING', action: 'run: hb run' });
    stages[id] = { stage: 'IMPLEMENTING', claim: { receipt, actor } };
  }
  const project = path.join(TEST_TMP, 'first-build-journal');
  p.io.running = (options) => runningTasks(project, options)?.running ?? null;
  // With no readable run records of its own, the original claim's deferred build starts; the replacement claim waits.
  assert.deepEqual(await p.cycle(2, 0), { builds: 1, grooms: 0 });
  await p.cycle(2, 0);
  assert.deepEqual(p.calls.slice(firstCycle), ['start hornbook-task DH-10']);
  assert.deepEqual(p.boundStarts, [{ task: 'DH-10', receipt: 'original-10' }]);
});

test('a deferred build leaves a replacement claim to idle recovery with its own timestamp', async () => {
  const id = 'DH-10', actor = { id: ACTOR };
  const brief = { claims: [], next: [] }, stages = {};
  const p = fake({
    brief, stages, ready: [id], claimReceipts: { [id]: 'original' },
    starts: { [`hornbook-task ${id}`]: [olderHbRefusal(), { run: 'run-10' }] },
  });
  await p.cycle(1, 0);
  brief.next.push({ id, stage: 'IMPLEMENTING', action: 'run: hb run' });
  brief.claims.push({ task: id, actor, since: at(20) });
  stages[id] = { stage: 'IMPLEMENTING', claim: { receipt: 'replacement', actor, at: at(1) } };
  assert.deepEqual(await p.cycle(1, 0), { builds: 0, grooms: 0 });
  brief.claims[0].since = at(1);
  assert.deepEqual(await p.cycle(1, 0), { builds: 0, grooms: 0 });
  assert.deepEqual(await p.cycle(1, 0, NOW + 15 * 60000), { builds: 1, grooms: 0 });
  assert.deepEqual(p.calls, ['claim DH-10', 'start hornbook-task DH-10', 'start hornbook-task DH-10']);
  assert.deepEqual(p.boundStarts, []);
});

test('the launcher refuses a replacement that arrives after the pump checked the claim', () => {
  const project = path.join(TEST_TMP, 'replacement-claim');
  const script = statePath(project, 'bin/task.mjs');
  fs.mkdirSync(path.dirname(script), { recursive: true });
  const show = { derived: { claim: { receipt: 'replacement', actor: { id: ACTOR } } } };
  fs.writeFileSync(script, `
    const show = ${JSON.stringify(show)};
    if (process.env.HB_FETCH_WINDOW !== '0') show.derived.claim.receipt = 'original';
    console.log(JSON.stringify(show));
  `);
  assert.throws(
    () => preflightRun(project, 'hornbook-task', '', { task: 'DH-10', actor: ACTOR, env: { HB_PUMP_CLAIM_RECEIPT: 'original' } }),
    (err) => {
      assert.match(err.message, /DH-10 claim changed before its deferred pump start; nothing launched/);
      assert.deepEqual(recordRefusal(project, err), { skipped: 'caller-step' });
      return true;
    },
  );
});

test('a deferred build holds its refresh if a competing run or launch appears during start', async () => {
  for (const competingRecord of ['running', 'launch']) {
    const id = 'DH-10', actor = { id: ACTOR };
    const brief = { claims: [], next: [] };
    const p = fake({
      brief, ready: [id], claimReceipts: { [id]: 'original' },
      stages: { [id]: { stage: 'IMPLEMENTING', claim: { receipt: 'original', actor } } },
      starts: { [`hornbook-task ${id}`]: [olderHbRefusal(), REFUSED, REFUSED, { run: 'run-10' }] },
      refreshes: { [id]: { outcome: 'pushed', release: { from: 'old', to: 'new' } } },
    });
    await p.cycle(1, 0);
    brief.claims.push({ task: id, actor, since: at(1) });
    brief.next.push({ id, stage: 'IMPLEMENTING', action: 'run: hb run' });
    const start = p.io.start;
    p.io.start = (...args) => {
      const result = start(...args);
      if (competingRecord === 'running') p.io.running = () => [id];
      else p.launches.tasks = [id];
      return result;
    };
    assert.deepEqual(await p.cycle(1, 0), { builds: 0, grooms: 0 }, competingRecord);
    assert.deepEqual(p.calls, ['claim DH-10', 'start hornbook-task DH-10', 'start hornbook-task DH-10']);
    p.io.start = start;
    p.io.running = () => [];
    p.launches.tasks = [];
    assert.deepEqual(await p.cycle(1, 0), { builds: 1, grooms: 0 });
    assert.deepEqual(p.calls.slice(3), ['start hornbook-task DH-10', 'refresh DH-10', 'start hornbook-task DH-10']);
    assert.deepEqual(p.needs(), []);
  }
});

for (const diagnostic of ['delivery lock held by process 10 on host for task DH-10', 'launch attempt for DH-10 may still register']) {
  test(`the CLI defers and retries the same claimed build after ${diagnostic}`, async () => {
    const id = 'DH-10', actor = { id: ACTOR };
    const brief = { claims: [], next: [] };
    const deferred = pumpStartResult({ ok: false, status: 1, stdout: '', stderr: `hb: launch deferred: ${diagnostic}\n` });
    const p = fake({
      brief, ready: [id], claimReceipts: { [id]: 'original' },
      stages: { [id]: { stage: 'IMPLEMENTING', claim: { receipt: 'original', actor } } },
      starts: { [`hornbook-task ${id}`]: [deferred, deferred, { run: 'run-10' }] },
    });
    await p.cycle(1, 0);
    brief.claims.push({ task: id, actor, since: at(1) });
    brief.next.push({ id, stage: 'IMPLEMENTING', action: 'run: hb run' });
    assert.deepEqual(p.calls, ['claim DH-10', 'start hornbook-task DH-10']);
    await p.cycle(1, 0);
    assert.deepEqual(p.calls.slice(2), ['start hornbook-task DH-10']);
    assert.deepEqual(await p.cycle(1, 0), { builds: 1, grooms: 0 });
    assert.deepEqual(p.boundStarts, [{ task: id, receipt: 'original' }, { task: id, receipt: 'original' }]);
    assert.deepEqual(p.needs(), []);
  });
}

// The launch-outcome rows a project's runs.jsonl holds, latest per task: what the pump's journal reader yields.
function readOutcomes(file) {
  const out = new Map();
  let text = '';
  try { text = fs.readFileSync(file, 'utf8'); } catch { return out; }
  for (const line of text.split('\n')) {
    try {
      const row = JSON.parse(line);
      if (row?.task && (typeof row.deferred === 'string' || typeof row.launchRefused === 'string')) out.set(row.task, row);
    } catch { /* a partial line */ }
  }
  return out;
}

// A fake pump whose launch outcomes live in a real project's runs.jsonl, so a new pump process reads them back.
function journaled(p, project) {
  fs.mkdirSync(statePath(project), { recursive: true });
  const file = statePath(project, 'runs.jsonl');
  p.io.recordOutcome = (row) => fs.appendFileSync(file, `${JSON.stringify(row)}\n`);
  p.io.outcomes = () => readOutcomes(file);
  return file;
}

// One cycle of a new pump process over the same io: a fresh memo, as after hb pump was restarted.
function restarted(p, builds, grooms = 0, memo = { said: new Set(), tried: new Set() }, now = NOW) {
  return pumpCycle({ actor: ACTOR, builds, grooms, io: p.io, memo, now, say: (line) => p.lines.push(line) });
}

// The row an earlier pump writes when its launch of a claimed build is deferred.
const deferral = (task, receipt, reason) => ({ workflow: 'hornbook-task', task, deferred: reason, actor: ACTOR, at: at(0.5), receipt });

test('the pump starts again the build its earlier launch deferred', async () => {
  const project = fs.mkdtempSync(path.join(TEST_TMP, 'pump-deferred-restart-'));
  try {
    const id = 'DH-10', actor = { id: ACTOR };
    const reason = 'delivery lock held by process 10 on host for task DH-10';
    const brief = { claims: [], next: [] }, stages = {};
    const p = fake({ brief, stages, starts: { [`hornbook-task ${id}`]: { run: 'run-10' } } });
    const file = journaled(p, project);
    // An earlier pump process deferred this claimed build and recorded it; this process starts fresh.
    fs.appendFileSync(file, `${JSON.stringify(deferral(id, 'original', reason))}\n`);
    brief.claims.push({ task: id, actor, since: at(1) });
    brief.next.push({ id, stage: 'IMPLEMENTING', action: `run: hb run hornbook-task --task ${id} --as ${ACTOR}` });
    stages[id] = { stage: 'IMPLEMENTING', claim: { receipt: 'original', actor } };
    const places = await restarted(p, 1);
    assert.deepEqual(p.lines.filter((l) => l.startsWith('NEEDS COORDINATOR: ')), [], p.lines.join('\n'));
    assert.deepEqual(places, { builds: 1, grooms: 0 });
    assert.ok(p.lines.includes('build of DH-10 started: run run-10'), p.lines.join('\n'));
    assert.deepEqual(p.boundStarts, [{ task: id, receipt: 'original' }]);
  } finally { removeFolder(project); }
});

test('the pump says once why it does not retry the deferred build', async () => {
  const project = fs.mkdtempSync(path.join(TEST_TMP, 'pump-deferred-once-'));
  try {
    const id = 'DH-10', actor = { id: ACTOR };
    const reason = 'launch attempt for DH-10 may still register';
    const brief = { claims: [], next: [] }, stages = {};
    const p = fake({ brief, stages });
    const file = journaled(p, project);
    fs.appendFileSync(file, `${JSON.stringify(deferral(id, 'original', reason))}\n`);
    brief.claims.push({ task: id, actor, since: at(1) });
    brief.next.push({ id, stage: 'IMPLEMENTING', action: `run: hb run hornbook-task --task ${id} --as ${ACTOR}` });
    stages[id] = { stage: 'IMPLEMENTING', claim: { receipt: 'original', actor } };
    const memo = { said: new Set(), tried: new Set() };
    // No build place: the pump says once why it waits, naming the current reason rather than the recorded one.
    await restarted(p, 0, 0, memo);
    await restarted(p, 0, 0, memo);
    assert.deepEqual(p.lines.filter((l) => l.startsWith(`deferred build of ${id} is not retried yet: `)),
      [`deferred build of ${id} is not retried yet: no build place (0 of 0 running)`]);
    assert.deepEqual(p.lines.filter((l) => l.startsWith(`retrying the deferred build of ${id}`)), []);
    assert.deepEqual(p.calls.filter((c) => c.startsWith('start')), []);
  } finally { removeFolder(project); }
});

test("the pump starts a deferred build when hb's run records cannot be read", async () => {
  const project = fs.mkdtempSync(path.join(TEST_TMP, 'pump-deferred-unreadable-'));
  try {
    const id = 'DH-10', actor = { id: ACTOR };
    const reason = 'delivery lock held by process 10 on host for task DH-10';
    const brief = { claims: [], next: [] }, stages = {};
    const p = fake({ brief, stages, starts: { [`hornbook-task ${id}`]: { run: 'run-10' } } });
    const file = journaled(p, project);
    fs.appendFileSync(file, `${JSON.stringify(deferral(id, 'original', reason))}\n`);
    // An open launch with no task and a log that is gone makes hb's run records unreadable.
    fs.appendFileSync(file, `${JSON.stringify({ run: 'untasked-1', token: 'a'.repeat(24), log: path.join(project, 'gone.log'), at: at(1) })}\n`);
    p.io.running = (options) => runningTasks(project, options)?.running ?? null;
    brief.claims.push({ task: id, actor, since: at(1) });
    brief.next.push({ id, stage: 'IMPLEMENTING', action: `run: hb run hornbook-task --task ${id} --as ${ACTOR}` });
    stages[id] = { stage: 'IMPLEMENTING', claim: { receipt: 'original', actor } };
    assert.equal(runningTasks(project)?.running ?? null, null, 'the run records cannot be read');
    assert.deepEqual(await restarted(p, 1), { builds: 1, grooms: 0 });
    assert.deepEqual(p.boundStarts, [{ task: id, receipt: 'original' }]);
    const retrying = p.lines.indexOf(`retrying the deferred build of ${id}: ${reason}`);
    assert.ok(retrying >= 0 && retrying < p.lines.indexOf(`build of ${id} started: run run-10`), p.lines.join('\n'));
    assert.deepEqual(p.needs(), []);
  } finally { removeFolder(project); }
});

test("a deferred build whose run hb's records list waits and says so", async () => {
  const project = fs.mkdtempSync(path.join(TEST_TMP, 'pump-deferred-listed-'));
  try {
    const id = 'DH-10', actor = { id: ACTOR };
    const reason = 'delivery lock held by process 10 on host for task DH-10';
    const brief = { claims: [], next: [] }, stages = {};
    const p = fake({ brief, stages, starts: { [`hornbook-task ${id}`]: { run: 'run-10' } } });
    const file = journaled(p, project);
    fs.appendFileSync(file, `${JSON.stringify(deferral(id, 'original', reason))}\n`);
    // A started run of the task with no recorded end: the list is readable and names DH-10.
    fs.appendFileSync(file, `${JSON.stringify({ run: 'run-10', task: id, at: at(1) })}\n`);
    p.io.running = (options) => runningTasks(project, options)?.running ?? null;
    brief.claims.push({ task: id, actor, since: at(1) });
    brief.next.push({ id, stage: 'IMPLEMENTING', action: `run: hb run hornbook-task --task ${id} --as ${ACTOR}` });
    stages[id] = { stage: 'IMPLEMENTING', claim: { receipt: 'original', actor } };
    const memo = { said: new Set(), tried: new Set() };
    assert.deepEqual(runningTasks(project)?.running, [id], 'the run records list DH-10');
    assert.deepEqual(await restarted(p, 1, 0, memo), { builds: 0, grooms: 0 });
    await restarted(p, 1, 0, memo);
    assert.deepEqual(p.lines.filter((l) => l.startsWith(`deferred build of ${id} is not retried yet: `)),
      [`deferred build of ${id} is not retried yet: hb's run records list a run of it`]);
    assert.deepEqual(p.calls.filter((c) => c.startsWith('start')), []);
  } finally { removeFolder(project); }
});

test('a recorded launch refusal stops the deferred retry', async () => {
  const project = fs.mkdtempSync(path.join(TEST_TMP, 'pump-deferred-refused-'));
  try {
    const id = 'DH-10', actor = { id: ACTOR };
    const reason = 'delivery lock held by process 10 on host for task DH-10';
    const refusal = 'the branch names an older harness release';
    const deferred = pumpStartResult({ ok: false, status: 1, stdout: '', stderr: `hb: launch deferred: ${reason}\n` });
    const brief = { claims: [], next: [] }, stages = {};
    const p = fake({
      brief, stages, ready: [id], claimReceipts: { [id]: 'original' },
      starts: { [`hornbook-task ${id}`]: [deferred, { error: refusal }] },
    });
    const file = journaled(p, project);
    await p.cycle(1, 0);
    const recorded = readOutcomes(file).get(id);
    assert.equal(recorded?.deferred, reason, 'the pump records the deferral');
    assert.equal(recorded?.task, id);
    assert.equal(recorded?.receipt, 'original');
    // The same claim and stage, in a later pump process.
    brief.claims.push({ task: id, actor, since: at(1) });
    brief.next.push({ id, stage: 'IMPLEMENTING', action: `run: hb run hornbook-task --task ${id} --as ${ACTOR}` });
    stages[id] = { stage: 'IMPLEMENTING', claim: { receipt: 'original', actor } };
    const memo = { said: new Set(), tried: new Set() };
    await restarted(p, 1, 0, memo);
    const refused = readOutcomes(file).get(id);
    assert.equal(refused?.launchRefused, refusal, 'the refused retry is recorded');
    assert.equal(refused?.deferred, undefined, 'the refusal is a fresh row');
    assert.equal(refused?.receipt, 'original');
    const before = p.lines.length;
    await restarted(p, 1, 0, memo);
    const named = p.lines.slice(before).filter((l) => l.startsWith('NEEDS COORDINATOR: ') && l.includes(id) && l.includes(refusal));
    assert.equal(named.length, 1, p.lines.join('\n'));
    assert.equal(p.calls.filter((c) => c === `start hornbook-task ${id}`).length, 2, 'the deferred retry is not repeated');
  } finally { removeFolder(project); }
});

test('a replacement claim is not starved by an earlier deferral record', async () => {
  const project = fs.mkdtempSync(path.join(TEST_TMP, 'pump-deferred-replacement-'));
  try {
    const id = 'DH-10', actor = { id: ACTOR };
    const reason = 'delivery lock held by process 10 on host for task DH-10';
    const deferred = pumpStartResult({ ok: false, status: 1, stdout: '', stderr: `hb: launch deferred: ${reason}\n` });
    const brief = { claims: [], next: [] }, stages = {};
    const p = fake({
      brief, stages, ready: [id], claimReceipts: { [id]: 'original' },
      starts: { [`hornbook-task ${id}`]: [deferred, { run: 'run-10' }] },
    });
    journaled(p, project);
    await p.cycle(1, 0);
    // A replacement claim for the same task stands; the old deferral names no attempt of it.
    brief.claims.push({ task: id, actor, since: at(1) });
    brief.next.push({ id, stage: 'IMPLEMENTING', action: `run: hb run hornbook-task --task ${id} --as ${ACTOR}` });
    stages[id] = { stage: 'IMPLEMENTING', claim: { receipt: 'replacement', actor, at: at(1) } };
    assert.deepEqual(await p.cycle(1, 0), { builds: 0, grooms: 0 });
    // The stale record is not rebuilt: the replacement claim reaches its own idle recovery and line.
    const before = p.calls.length;
    await p.cycle(1, 0);
    assert.equal(p.calls.length, before, 'the stale deferral starts nothing');
    assert.ok(p.needs().some((l) => l.includes(id)), p.lines.join('\n'));
    assert.deepEqual(await p.cycle(1, 0, NOW + 16 * 60000), { builds: 1, grooms: 0 });
  } finally { removeFolder(project); }
});

test('a groom deferred by the launcher is reconsidered in the next cycle', async () => {
  const deferred = pumpStartResult({ ok: false, status: 1, stdout: '', stderr: 'hb: launch deferred: delivery lock held by process 10 on host for task DH-10' });
  const p = fake({ refining: ['DH-10'], starts: { 'hornbook-groom DH-10': [deferred, { run: 'run-10' }] } });
  assert.deepEqual(await p.cycle(0, 1), { builds: 0, grooms: 0 });
  assert.deepEqual(await p.cycle(0, 1), { builds: 0, grooms: 1 });
  assert.deepEqual(p.calls, ['start hornbook-groom DH-10', 'start hornbook-groom DH-10']);
  assert.deepEqual(p.needs(), []);
});

test('a deferred REVIEW build uses the latest findings and review gate', async () => {
  const id = 'DH-10', actor = { id: ACTOR };
  const brief = { claims: [], next: [] }, stages = {};
  const p = fake({
    brief, stages, ready: [id], claimReceipts: { [id]: 'original' },
    starts: { [`hornbook-task ${id}`]: [olderHbRefusal(), { run: 'run-10' }] },
  });
  await p.cycle(1, 0);
  const reason = 'no review covering the batch from abc';
  brief.claims.push({ task: id, actor, since: at(1) });
  brief.next.push({ id, stage: 'REVIEW', action: `review: ${reason}` });
  stages[id] = { stage: 'REVIEW', claim: { receipt: 'original', actor }, open: { code: [{}], owed: [] }, gates: [{ into: 'VERIFY', reasons: [reason] }] };
  assert.deepEqual(await p.cycle(1, 0), { builds: 0, grooms: 0 });
  stages[id].open = { code: [], owed: [{}] };
  assert.deepEqual(await p.cycle(1, 0), { builds: 0, grooms: 0 });
  // A finding kept over a change of hands is what the build repairs, so it holds nothing back.
  stages[id].open.owed = [{ kept: true }];
  stages[id].gates[0].reasons = ['task branch head is not covered by a review or recheck'];
  assert.deepEqual(await p.cycle(1, 0), { builds: 0, grooms: 0 });
  stages[id].gates[0].reasons = [reason];
  assert.deepEqual(await p.cycle(1, 0), { builds: 1, grooms: 0 });
  assert.deepEqual(p.boundStarts, [{ task: id, receipt: 'original' }]);
});

test('a deferred build rereads running and launch records after refreshing', async () => {
  const ahead = olderHbRefusal();
  for (const competingRecord of ['running', 'launch']) {
    const id = 'DH-10', actor = { id: ACTOR };
    const brief = { claims: [], next: [] };
    const p = fake({
      brief, ready: [id], claimReceipts: { [id]: 'original' },
      stages: { [id]: { stage: 'IMPLEMENTING', claim: { receipt: 'original', actor } } },
      starts: { [`hornbook-task ${id}`]: [ahead, REFUSED, { run: 'run-10' }] },
      refreshes: { [id]: { outcome: 'pushed', release: { from: 'old', to: 'new' } } },
    });
    let competing = false;
    p.io.running = () => competing && competingRecord === 'running' ? [id] : [];
    const refresh = p.io.refresh;
    p.io.refresh = (task) => {
      const result = refresh(task);
      competing = true;
      if (competingRecord === 'launch') p.launches.tasks = [id];
      return result;
    };
    await p.cycle(1, 0);
    brief.claims.push({ task: id, actor, since: at(1) });
    brief.next.push({ id, stage: 'IMPLEMENTING', action: 'run: hb run' });
    assert.deepEqual(await p.cycle(1, 0), { builds: 0, grooms: 0 }, competingRecord);
    assert.deepEqual(p.calls, ['claim DH-10', 'start hornbook-task DH-10', 'start hornbook-task DH-10', 'refresh DH-10']);
    competing = false;
    p.launches.tasks = [];
    assert.deepEqual(await p.cycle(1, 0), { builds: 1, grooms: 0 });
    assert.deepEqual(p.needs(), []);
  }
});

test('a generic refusal after the launcher wait uses only the READY path’s remaining refresh allowance', async () => {
  const ahead = olderHbRefusal();
  for (const refreshed of [false, true]) {
    const brief = { claims: [], next: [] }, stages = {}, ready = ['DH-10'];
    const actor = { id: ACTOR };
    const p = fake({
      brief, stages, ready, claimReceipts: { 'DH-10': 'original' },
      starts: { 'hornbook-task DH-10': [...(refreshed ? [REFUSED] : []), ahead, REFUSED] },
      refreshes: { 'DH-10': { outcome: 'pushed', release: { from: 'old', to: 'new' } } },
    });
    await p.cycle(2, 0);
    const firstCycle = p.calls.length;
    brief.claims.push({ task: 'DH-10', actor, since: at(1) });
    brief.next.push({ id: 'DH-10', stage: 'IMPLEMENTING', action: 'run: hb run' });
    stages['DH-10'] = { stage: 'IMPLEMENTING', claim: { receipt: 'original', actor } };
    ready.push('DH-11');
    await p.cycle(2, 0);
    assert.deepEqual(p.calls.slice(firstCycle), [
      'start hornbook-task DH-10', ...(refreshed ? [] : ['refresh DH-10', 'start hornbook-task DH-10']),
    ]);
    assert.match(p.needs().join('\n'), /DH-10 stays claimed.*claims no further task/);
  }
});

test('a groom refused by the older launcher starts in the first eligible cycle after catch-up', async () => {
  const ahead = olderHbRefusal();
  const p = fake({ refining: ['DH-20'], starts: { 'hornbook-groom DH-20': [ahead, { run: 'groom-20' }] } });
  assert.deepEqual(await p.cycle(0, 1), { builds: 0, grooms: 0 });
  assert.deepEqual(await p.cycle(0, 1), { builds: 0, grooms: 1 });
  await p.cycle(0, 1);
  assert.deepEqual(p.calls, ['start hornbook-groom DH-20', 'start hornbook-groom DH-20']);
  assert.deepEqual(p.needs(), []);
});

test('a persistent release mismatch across builds and grooms is reported once', async () => {
  const ahead = olderHbRefusal();
  const p = fake({
    ready: ['DH-10'], refining: ['DH-20'], starts: { 'hornbook-task DH-10': ahead, 'hornbook-groom DH-20': ahead },
    claimReceipts: { 'DH-10': 'original' },
  });
  await p.cycle(2, 1);
  await p.cycle(2, 1);
  assert.deepEqual(p.needs(), []);
  assert.equal(p.calls.filter((c) => c === 'start hornbook-groom DH-20').length, 2);
  assert.deepEqual(p.lines.filter((l) => l.includes('waiting for hb itself')), [
    "waiting for hb itself to be updated: this project's harness is release hornbook-2.0.0, built by hb 2.0.0 (bbbbbbbbbbbb); the hb you called is 1.0.0 (aaaaaaaaaaaa)",
  ]);
});

test('a build that does not start is started again once its branch is refreshed, and the next READY task is claimed', async () => {
  const p = fake({
    ready: [...fiveReady],
    starts: { 'hornbook-task DH-10': [REFUSED, { run: 'run-10' }] },
    refreshes: { 'DH-10': { outcome: 'pushed', release: { from: '0.12.187', to: '0.12.188' } } },
  });
  assert.deepEqual(await p.cycle(5, 0), { builds: 5, grooms: 0 });
  assert.deepEqual(p.calls, [...firstFour, 'refresh DH-10', 'start hornbook-task DH-10', ...fifth]);
  assert.deepEqual(p.lines, [
    'DH-10 refreshed from harness 0.12.187 to 0.12.188 and pushed; starting its build again',
    'build of DH-10 started: run run-10', 'build of DH-11 started: run new-run-1',
    'build of DH-12 started: run new-run-2', 'build of DH-13 started: run new-run-3', 'build of DH-14 started: run new-run-4',
  ]);
  assert.deepEqual(p.needs(), []);
});

test('a build that still does not start after its refresh keeps today\'s stop, and is not refreshed again', async () => {
  const p = fake({ ready: ['DH-10', 'DH-11'], starts: { 'hornbook-task DH-10': REFUSED }, refreshes: { 'DH-10': { outcome: 'pushed', release: { from: 'a', to: 'b' } } } });
  await p.cycle(3, 0);
  assert.deepEqual(p.calls, ['claim DH-10', 'start hornbook-task DH-10', 'claim DH-11', 'start hornbook-task DH-11', 'refresh DH-10', 'start hornbook-task DH-10']);
  assert.match(p.needs()[0], /the build of DH-10 did not start: the branch names an older/);
  assert.match(p.needs()[1], /DH-10 stays claimed by claude:coordinator without a build, and this pump claims no further task/);
});

test('a refresh that stops for any reason but a merge conflict keeps today\'s stop', async () => {
  const p = fake({ ready: ['DH-10', 'DH-11'], starts: { 'hornbook-task DH-10': REFUSED }, refreshes: { 'DH-10': new Error('task refresh: task: origin/main names harness none, so merging it would not bring the branch up to date') } });
  await p.cycle(3, 0);
  assert.deepEqual(p.calls, ['claim DH-10', 'start hornbook-task DH-10', 'claim DH-11', 'start hornbook-task DH-11', 'refresh DH-10']);
  assert.match(p.needs()[1], /DH-10 stays claimed by claude:coordinator without a build, and this pump claims no further task/);
});

test('a refresh that stops on a merge conflict names that task once and the next READY task is claimed and started', async () => {
  const p = fake({
    ready: [...fiveReady],
    starts: { 'hornbook-task DH-10': REFUSED },
    refreshes: { 'DH-10': new Error('task refresh: task: merging origin/main into hb/task/DH-10 conflicts in a.txt; nothing was pushed and hb/task/DH-10 is unchanged. Resolve it by hand:\ngit fetch origin') },
  });
  assert.deepEqual(await p.cycle(5, 0), { builds: 4, grooms: 0 });
  // The conflict gets its repair run (DH-1790), which takes no build place, in place of a coordinator line.
  assert.deepEqual(p.calls, [...firstFour, 'refresh DH-10', 'start hornbook-conflict DH-10', ...fifth]);
  assert.deepEqual(p.needs(), [], p.lines.join('\n'));
  assert.ok(p.lines.includes('conflict repair of DH-10 started: run new-run-4'), p.lines.join('\n'));
  assert.ok(p.lines.includes('build of DH-11 started: run new-run-1'), p.lines.join('\n'));
  // The claimed task is not tried again.
  await p.cycle(5, 0);
  assert.deepEqual(p.needs(), []);
  assert.equal(p.calls.filter((c) => c === 'refresh DH-10').length, 1);
});

test('a build that does not start while a run of its task is live is not refreshed', async () => {
  const p = fake({ runs: [run('b1', 'task', 'DH-10')], ready: ['DH-10'], starts: { 'hornbook-task DH-10': REFUSED } });
  await p.cycle(3, 0);
  assert.deepEqual(p.calls, ['claim DH-10', 'start hornbook-task DH-10']);
  assert.match(p.needs()[0], /the build of DH-10 did not start: the branch names an older/);
});

test('grooms never pass their limit: the grooms that run are counted first', async () => {
  const p = fake({ runs: [run('b1', 'task', 'DH-1'), run('b2', 'task', 'DH-2'), run('b3', 'task', 'DH-3'), run('g1', 'groom', 'DH-20'), run('g2', 'groom', 'DH-21', 'queued')], refining: ['DH-20', 'DH-21', 'DH-22', 'DH-23'] });
  assert.deepEqual(await p.cycle(3, 2), { builds: 3, grooms: 2 });
  assert.deepEqual(p.calls, []);
  assert.deepEqual(await p.cycle(3, 3), { builds: 3, grooms: 3 });
  assert.deepEqual(p.calls, ['start hornbook-groom DH-22']);
});

test('grooms follow priority, then the ledger order, and stay below the builds while a READY task waits', async () => {
  // One build runs and the build places are full, so a READY task may still wait: one groom, not two.
  const waiting = fake({ runs: [run('b1', 'task', 'DH-1')], refining: ['DH-30', 'DH-31'] });
  assert.deepEqual(await waiting.cycle(1, 2), { builds: 1, grooms: 1 });
  assert.deepEqual(waiting.calls, ['start hornbook-groom DH-30']);
  // Nothing is READY (next claimed nothing), so the grooms fill up although no build runs.
  const idle = fake({ refining: ['DH-30', 'DH-31', 'DH-32'] });
  assert.deepEqual(await idle.cycle(2, 2), { builds: 0, grooms: 2 });
  assert.deepEqual(idle.calls, ['start hornbook-groom DH-30', 'start hornbook-groom DH-31']);
  // No build place at all: the grooms are not held back.
  const groomsOnly = fake({ refining: ['DH-30'] });
  assert.deepEqual(await groomsOnly.cycle(0, 1), { builds: 0, grooms: 1 });
  // High first, then medium with a missing or other value, then low, each in the ledger's order: a low task that comes
  // first in the ledger waits while the high ones are groomed.
  const rows = () => [{ id: 'DH-30', priority: 'low' }, { id: 'DH-31' }, { id: 'DH-32', priority: 'high' }, { id: 'DH-33', priority: 'weird' }, { id: 'DH-34', priority: 'high' }, { id: 'DH-35', priority: null }, { id: 'DH-36', priority: 'medium' }];
  const limited = fake({ refining: rows() });
  assert.deepEqual(await limited.cycle(0, 2), { builds: 0, grooms: 2 });
  assert.deepEqual(limited.calls, ['start hornbook-groom DH-32', 'start hornbook-groom DH-34']);
  const all = fake({ refining: rows() });
  await all.cycle(0, 7);
  assert.deepEqual(all.calls.map((c) => c.slice('start hornbook-groom '.length)), ['DH-32', 'DH-34', 'DH-31', 'DH-33', 'DH-35', 'DH-36', 'DH-30']);
});

test('a task is not groomed when it is paused, waits for a decision, runs already or was groomed before', async () => {
  const p = fake({
    runs: [run('old-groom', 'groom', 'DH-43', 'completed'), run('adj', 'adjudicate', 'DH-44'), run('cancelled-groom', 'groom', 'DH-45', 'cancelled')],
    recorded: { 'old-groom': 'blocked' },
    refining: [{ id: 'DH-40', condition: 'PAUSED' }, 'DH-41', 'DH-42', 'DH-43', 'DH-44', 'DH-45'],
    brief: { decisions: [{ task: 'DH-41', kind: 'po-approval', text: 'no PO approval for the current version' }, { task: 'DH-42', kind: 'owner-question', text: 'material: owner: which?' }] },
  });
  await p.cycle(0, 5);
  await p.cycle(0, 5);
  // A cancelled groom produced nothing, so DH-45 is groomed; it is groomed once.
  assert.deepEqual(p.calls, ['start hornbook-groom DH-45']);
  assert.deepEqual(p.needs(), [
    'NEEDS COORDINATOR: approve READY for DH-41: hb task ready DH-41 --channel "<approval>" --as <po>',
    'NEEDS COORDINATOR: DH-42 has an open question for the owner: material: owner: which?',
    `NEEDS COORDINATOR: the groom of DH-43 did not pass (run old-groom); read it with hb run --check old-groom --as ${ACTOR}, fix the cause, then start it again with hb run hornbook-groom --task DH-43 --as ${ACTOR}`,
  ]);
});

test('a task approved READY after the cycle read its refining list is not groomed, and the skip is said once', async () => {
  // DH-50 is still in the list, but its stage read just before the groom is READY; DH-51 is still REFINING and is groomed.
  const p = fake({ refining: ['DH-50', 'DH-51', 'DH-52'], stages: { 'DH-50': { stage: 'READY' }, 'DH-52': new Error('ledger busy') } });
  assert.deepEqual(await p.cycle(0, 3), { builds: 0, grooms: 1 });
  await p.cycle(0, 3);
  assert.deepEqual(p.calls, ['start hornbook-groom DH-51']);
  assert.deepEqual(p.lines.filter((l) => l.includes('DH-50')), ["DH-50 is READY now, no longer REFINING with no condition as this cycle's list said; this pump skips its groom"]);
  // A stage that cannot be read again starts nothing, said once.
  assert.deepEqual(p.lines.filter((l) => l.includes('DH-52')), ["DH-52's stage could not be read again (ledger busy); this pump starts no groom of it now"]);
});

test('the pump tells the fast-lane confirmation once and grooms the task without a proposal', async () => {
  const command = `hb task fast-lane DH-50 --attest observable --as ${ACTOR}`;
  const p = fake({
    refining: ['DH-50', 'DH-51'],
    stages: { 'DH-50': { fastLaneProposal: { eligible: true, reasons: [], command } } },
  });
  await p.cycle(0, 3);
  await p.cycle(0, 3);
  assert.deepEqual(p.calls, ['start hornbook-groom DH-51']);
  const offers = p.lines.filter((line) => line.includes(command));
  assert.equal(offers.length, 1);
  assert.ok(offers[0].indexOf('only if no change affects schema, authentication, contracts or safety') >= 0, offers[0]);
  assert.ok(offers[0].indexOf('the full route is the answer') < offers[0].indexOf(command), offers[0]);
  assert.ok(offers[0].includes(`hb task fast-lane DH-50 --full --as ${ACTOR}`), offers[0]);
});

test('a task waiting for a declared dependency is not groomed and is told once while the next is groomed; once the wait ends it is groomed', async () => {
  const stages = { 'DH-50': { dependencyWaits: ['dependency DH-49 is REFINING'] } };
  const p = fake({ refining: ['DH-50', 'DH-51'], stages });
  assert.deepEqual(await p.cycle(0, 3), { builds: 0, grooms: 1 });
  await p.cycle(0, 3);
  assert.deepEqual(p.calls, ['start hornbook-groom DH-51']);
  assert.deepEqual(p.lines.filter((l) => l.includes('DH-50')), ['DH-50 waits (dependency DH-49 is REFINING); this pump grooms it once each dependency has landed (ACCEPTANCE or DONE) or is overridden with hb task override DH-50 --dependency <id> --reason <why>']);
  stages['DH-50'] = { dependencyWaits: [] };
  await p.cycle(0, 3);
  assert.deepEqual(p.calls, ['start hornbook-groom DH-51', 'start hornbook-groom DH-50']);
});

test('a task held from grooming is not groomed and is told once while the next is groomed; once its hold is cleared it is groomed (DH-1627)', async () => {
  const refining = [{ id: 'DH-50', condition: null, groomHold: { reason: 'waits for the diary project', by: 'claude:coord', at: '2026-12-08T00:00:00.000Z' } }, 'DH-51'];
  const p = fake({ refining });
  assert.deepEqual(await p.cycle(0, 3), { builds: 0, grooms: 1 });
  await p.cycle(0, 3);
  assert.deepEqual(p.calls, ['start hornbook-groom DH-51']);
  assert.deepEqual(p.lines.filter((l) => l.includes('DH-50')), ['DH-50 is held from grooming (waits for the diary project); this pump grooms it once hb task groom-hold DH-50 --clear --reason <why> is recorded']);
  refining[0] = 'DH-50';
  await p.cycle(0, 3);
  assert.deepEqual(p.calls, ['start hornbook-groom DH-51', 'start hornbook-groom DH-50']);
});

test('the pump skips a groom when the fast lane was confirmed after the brief read', async () => {
  const p = fake({
    refining: ['DH-50', 'DH-51'],
    stages: { 'DH-50': {
      fastLane: { selected: true, eligible: false },
      fastLaneProposal: null,
      gates: [{ into: 'READY', ok: false, reasons: ['no PO approval for the current version'] }],
    } },
  });
  // The brief has no approval decision yet. The fresh status sees the selection while READY is still pending.
  assert.deepEqual(await p.cycle(0, 3), { builds: 0, grooms: 1 });
  assert.deepEqual(p.calls, ['start hornbook-groom DH-51']);
});

test('fresh fast-lane selection defers a groom until the task returns to the full route', async () => {
  const id = 'DH-50', stages = {};
  const p = fake({ refining: [id], stages });
  const refining = p.io.refining;
  p.io.refining = () => {
    const rows = refining();
    stages[id] ??= { fastLane: { selected: true }, gates: [{ into: 'READY', reasons: ['no PO approval for the current version'] }] };
    return rows;
  };
  assert.deepEqual(await p.cycle(0, 1), { builds: 0, grooms: 0 });
  stages[id] = { fastLane: { selected: false } };
  assert.deepEqual(await p.cycle(0, 1), { builds: 0, grooms: 1 });
  assert.deepEqual(p.calls, ['start hornbook-groom DH-50']);
});

test('the pump grooms a selected fast-lane task that lacks a required field', async () => {
  const p = fake({
    refining: ['DH-50'],
    stages: { 'DH-50': {
      fastLane: { selected: true, eligible: false },
      fastLaneProposal: null,
      gates: [{ into: 'READY', ok: false, reasons: ['field environment is empty', 'no PO approval for the current version'] }],
    } },
  });
  assert.deepEqual(await p.cycle(0, 3), { builds: 0, grooms: 1 });
  assert.deepEqual(p.calls, ['start hornbook-groom DH-50']);
});

test('the pump can groom a selected fast-lane task after the PO declines its version', async () => {
  const p = fake({
    refining: ['DH-50'],
    stages: { 'DH-50': {
      fastLane: { selected: true, eligible: false },
      fastLaneProposal: null,
      gates: [{ into: 'READY', ok: false, reasons: ['the PO declined this version'] }],
    } },
  });
  assert.deepEqual(await p.cycle(0, 3), { builds: 0, grooms: 1 });
  assert.deepEqual(p.calls, ['start hornbook-groom DH-50']);
});

test('a REFINING task whose launch proof appears while the pump reads its stage again is not groomed, and the next one is', async () => {
  const p = fake({ refining: ['DH-53', 'DH-54'] });
  // The coordinator's hand launch of DH-53 writes its proof while the pump's stage read of DH-53 runs.
  const status = p.io.status;
  p.io.status = (id) => { if (id === 'DH-53') p.launches.tasks = ['DH-53']; return status(id); };
  assert.deepEqual(await p.cycle(0, 1), { builds: 0, grooms: 1 });
  assert.deepEqual(p.calls, ['start hornbook-groom DH-54']);
  assert.match(p.lines.find((l) => l.startsWith('DH-53')), /^DH-53 is being launched .*; this pump starts no groom of it now$/);
});

test('a groom that passed starts its adjudication once, in the cycle that records it', async () => {
  const p = fake({ runs: [run('groom', 'groom', 'DH-50', 'completed')], refining: ['DH-50'] });
  assert.deepEqual(await p.cycle(0, 0), { builds: 0, grooms: 0 });
  assert.deepEqual(p.calls, ['check groom', 'start hornbook-adjudicate DH-50']);
  assert.ok(p.lines.includes('adjudication of DH-50 started: run new-run-1'));
  await p.cycle(0, 0);
  assert.equal(p.calls.length, 2);
  assert.deepEqual(p.needs(), []);
});

test('a passed groom with nothing to adjudicate starts nothing and says nothing', async () => {
  const p = fake({ runs: [run('groom', 'groom', 'DH-51', 'completed')], recorded: { groom: 'passed' }, refining: ['DH-51'], starts: { 'hornbook-adjudicate DH-51': { noWork: 'DH-51 has no open material task findings; nothing to adjudicate' } } });
  await p.cycle(0, 2);
  await p.cycle(0, 2);
  assert.deepEqual(p.calls, ['start hornbook-adjudicate DH-51']);
  assert.deepEqual(p.lines, []);
});

test('a passed groom that waits only on PO questions starts no adjudication and names the questions once per version (DH-2183)', async () => {
  const p = fake({ runs: [run('groom', 'groom', 'DH-55', 'completed')], recorded: { groom: 'passed' }, refining: ['DH-55'], stages: { 'DH-55': { open: { task: [], code: [], owed: [] } } }, roles: { 'DH-55': { coordinator: ACTOR, po: 'human:po', version: 'v1', material: 3 } } });
  await p.cycle(0, 2);
  await p.cycle(0, 2);
  assert.deepEqual(p.calls, []);
  assert.deepEqual(p.needs(), ['NEEDS COORDINATOR: DH-55 waits on 3 open material question(s) for the PO: answer each with hb task answer DH-55 --question <n> --decision <text> --as human:po']);
});

test('a passed groom with an open material task finding is still adjudicated, and an unreadable status keeps the start (DH-2183)', async () => {
  const finding = { receipt: 'r1', finding: 1, severity: 'blocker' };
  const p = fake({ runs: [run('g1', 'groom', 'DH-56', 'completed'), run('g2', 'groom', 'DH-57', 'completed')], recorded: { g1: 'passed', g2: 'passed' }, refining: ['DH-56', 'DH-57'], stages: { 'DH-56': { open: { task: [finding], code: [], owed: [] } }, 'DH-57': new Error('ledger unreadable') }, roles: { 'DH-56': { coordinator: ACTOR, po: 'human:po', material: 2 } } });
  await p.cycle(0, 2);
  assert.deepEqual(p.calls, ['start hornbook-adjudicate DH-56', 'start hornbook-adjudicate DH-57']);
  assert.deepEqual(p.needs(), []);
});

test('an adjudication that ended is left to the coordinator unless the brief carries pumpConfirm on and the actor is the PO or a PO delegate', async () => {
  const left = (why) => `NEEDS COORDINATOR: the adjudication of DH-52 ended (run adj); hb run --check adj --as ${ACTOR} prints the proposal and its digest, and --digest confirms it; then groom DH-52 again or approve READY${why ? ` (not confirmed by the pump: ${why})` : ''}`;
  const cases = [
    // No effective setting in the brief, an opt-out, and an invalid setting all fail closed without a reason line.
    [{}, ''],
    [{ settings: { pumpConfirm: { value: false, source: 'stored' } } }, ''],
    [{ settings: { pumpConfirm: { value: false, source: 'invalid', problem: 'hb.json pumpConfirm must be true or false' } } }, ''],
    // On by default, but this pump's actor is the coordinator, not the task's PO: the existing restriction holds.
    [{ settings: { pumpConfirm: { value: true, source: 'default' } } }, `${ACTOR} is neither the PO of DH-52 (human:po) nor a PO delegate it recorded`],
  ];
  for (const [brief, why] of cases) {
    const p = fake({ runs: [run('groom', 'groom', 'DH-52', 'completed', 60), run('adj', 'adjudicate', 'DH-52', 'completed', 5)], recorded: { groom: 'passed' }, refining: ['DH-52'], brief });
    await p.cycle(0, 2);
    await p.cycle(0, 2);
    assert.deepEqual(p.calls, ['check adj'], JSON.stringify(brief));
    assert.deepEqual(p.needs(), [left(why)], JSON.stringify(brief));
  }
});

test('integration, review and acceptance are named from the brief and never started', async () => {
  const p = fake({
    runs: [run('build', 'task', 'DH-60', 'failed'), run('live', 'task', 'DH-61')],
    recorded: { build: 'blocked' },
    brief: {
      claims: [{ task: 'DH-60', actor: { id: ACTOR } }, { task: 'DH-61', actor: { id: ACTOR } }, { task: 'DH-62', actor: { id: 'codex:w1' } }],
      decisions: [{ task: 'DH-65', kind: 'acceptance', text: 'human:owner accepts or rejects' }],
      next: [
        { id: 'DH-60', stage: 'IMPLEMENTING', action: `run: hb run hornbook-task --task DH-60 --as ${ACTOR}` },
        { id: 'DH-61', stage: 'IMPLEMENTING', action: `run: hb run hornbook-task --task DH-61 --as ${ACTOR}` },
        { id: 'DH-62', stage: 'IMPLEMENTING', action: 'run: hb run hornbook-task --task DH-62 --as codex:w1' },
        { id: 'DH-63', stage: 'REVIEW', action: 'adjudicate: hb run hornbook-adjudicate --task DH-63 --subject code --as <coordinator>' },
        { id: 'DH-64', stage: 'VERIFY', action: 'verify: integrate into main and record verify' },
        { id: 'DH-65', stage: 'ACCEPTANCE', action: 'accept: human:owner runs hb task accept DH-65 or reject' },
        { id: 'DH-66', stage: 'READY', action: 'waits: dependency DH-1 is REVIEW' },
      ],
    },
  });
  await p.cycle(1, 0);
  await p.cycle(1, 0);
  assert.deepEqual(p.calls, []);
  assert.deepEqual(p.needs(), [
    'NEEDS COORDINATOR: DH-65 waits for acceptance: human:owner accepts or rejects',
    `NEEDS COORDINATOR: DH-60 is IMPLEMENTING and its last build build ended blocked: run: hb run hornbook-task --task DH-60 --as ${ACTOR}`,
    'NEEDS COORDINATOR: DH-63 is REVIEW: adjudicate: hb run hornbook-adjudicate --task DH-63 --subject code --as <coordinator>',
    'NEEDS COORDINATOR: DH-64 is VERIFY: verify: integrate into main and record verify',
  ]);
});

// A claim of the pump's actor with nothing run for an hour, and the brief's next entry that goes with it.
const REVIEW_WANTED = 'review: no review covering the batch from 8dbb4cfc9cc9';
const idleBrief = ({ id = 'DH-80', stage = 'IMPLEMENTING', action, claim = {} } = {}) => ({
  claims: [{ task: id, actor: { id: ACTOR }, since: at(60), lastActivity: at(60), ...claim }],
  next: [{ id, stage, action: action ?? (stage === 'IMPLEMENTING' ? `run: hb run hornbook-task --task ${id} --as ${ACTOR}` : REVIEW_WANTED) }],
});
const generic = (id, stage, action) => `NEEDS COORDINATOR: ${id} is ${stage}: ${action}`;

test('a claim of the pump at IMPLEMENTING or at REVIEW for want of a review that sat idle gets its first build, with no NEEDS COORDINATOR line', async () => {
  const one = idleBrief(), two = idleBrief({ id: 'DH-81', stage: 'REVIEW', claim: { since: at(120), lastActivity: at(16) } });
  // DH-80 had a build before its claim, and DH-82's older runs of other workflows ended long ago: neither counts.
  const p = fake({
    runs: [run('old-build', 'task', 'DH-80', 'failed', 90), run('old-groom', 'groom', 'DH-80', 'completed', 300)],
    recorded: { 'old-build': 'blocked', 'old-groom': 'passed' },
    brief: { claims: [...one.claims, ...two.claims], next: [...one.next, ...two.next] },
  });
  assert.deepEqual(await p.cycle(3, 0), { builds: 2, grooms: 0 });
  assert.deepEqual(p.calls, ['start hornbook-task DH-80', 'start hornbook-task DH-81']);
  assert.deepEqual(p.lines, ['build of DH-80 started: run new-run-1', 'build of DH-81 started: run new-run-2']);
  // The builds run now, so the next cycle starts nothing and says nothing.
  await p.cycle(3, 0);
  assert.equal(p.calls.length, 2);
  assert.equal(p.lines.length, 2);
});

test('an idle claim is left to the coordinator, with today\'s line, unless every condition holds', async () => {
  const IMPLEMENT = 'run: hb run hornbook-task --task DH-80 --as ' + ACTOR;
  const cases = {
    // The first of these has no live run to name; every other case keeps the generic line.
    'a live run of the task': { runs: [run('live', 'groom', 'DH-80')], line: null },
    'a claim less than 15 minutes old': { claim: { since: at(14), lastActivity: at(14) } },
    'claim activity less than 15 minutes ago': { claim: { since: at(60), lastActivity: at(14) } },
    'a claim time that cannot be read': { claim: { since: 'last tuesday', lastActivity: 'last tuesday' } },
    'a claim with no time': { claim: { since: undefined, lastActivity: undefined } },
    'a run of another workflow that started 14 minutes ago': { runs: [run('g', 'groom', 'DH-80', 'completed', 14)], recorded: { g: 'passed' } },
    'a run that ended 14 minutes ago': { runs: [{ ...run('g', 'adjudicate', 'DH-80', 'completed', 100), ended: NOW - 14 * 60000 }], recorded: { g: 'passed' } },
    'hb\'s run records listing the task': { running: ['DH-80'] },
    'hb\'s run records not known': { running: null },
    'a failed build since the claim': { runs: [run('b', 'task', 'DH-80', 'failed', 30)], recorded: { b: 'blocked' }, line: `NEEDS COORDINATOR: DH-80 is IMPLEMENTING and its last build b ended blocked: ${IMPLEMENT}` },
    'a build that began with the claim': { runs: [run('b', 'task', 'DH-80', 'completed', 60)], recorded: { b: 'passed' }, line: `NEEDS COORDINATOR: DH-80 is IMPLEMENTING and its last build b ended passed: ${IMPLEMENT}` },
    'a cancelled build since the claim': { runs: [run('b', 'task', 'DH-80', 'cancelled', 20)], line: `NEEDS COORDINATOR: DH-80 is IMPLEMENTING: ${IMPLEMENT}` },
    'a paused task': { next: { action: 'paused: resume needs the PO, owner or a delegated human' } },
    'a parent': { next: { action: 'parent: follow DH-81, DH-82' } },
    'findings to adjudicate': { next: { stage: 'REVIEW', action: 'adjudicate: hb run hornbook-adjudicate --task DH-80 --subject code --as <coordinator>' } },
    'a review by an implementer owed': { next: { stage: 'REVIEW', action: 'review: tasks/r.json: review by an implementer' } },
    'a task at VERIFY': { next: { stage: 'VERIFY', action: 'verify: integrate into main and record verify' } },
    'a REVIEW claim of another actor': { claim: { actor: { id: 'codex:w1' } }, next: { stage: 'REVIEW', action: REVIEW_WANTED } },
    'a task whose coordinator and PO are others': { roles: { 'DH-80': { coordinator: 'codex:other', po: 'human:po' } } },
  };
  for (const [name, c] of Object.entries(cases)) {
    const base = idleBrief();
    const next = [{ ...base.next[0], ...c.next }];
    const p = fake({ runs: c.runs, recorded: c.recorded, running: c.running, roles: c.roles, brief: { claims: [{ ...base.claims[0], ...c.claim }], next } });
    await p.cycle(3, 0);
    assert.deepEqual(p.calls.filter((x) => x.startsWith('start')), [], name);
    const line = c.line === undefined ? generic('DH-80', next[0].stage, next[0].action) : c.line;
    // Another actor's claim at IMPLEMENTING is not named either; the roles case adds the line that says why.
    const named = p.needs().filter((l) => !l.includes('has coordinator'));
    assert.deepEqual(named, c.claim?.actor && next[0].stage === 'IMPLEMENTING' || line === null ? [] : [line], name);
  }
  // The same fixture with nothing in the way starts the build, so each case above is what stopped it.
  const p = fake({ brief: idleBrief() });
  await p.cycle(3, 0);
  assert.deepEqual(p.calls, ['start hornbook-task DH-80']);
  // A throw from the run records counts as not known.
  const q = fake({ brief: idleBrief() });
  q.io.running = () => { throw new Error('runs.jsonl is locked'); };
  await q.cycle(3, 0);
  assert.deepEqual(q.calls, []);
  assert.deepEqual(q.needs(), [generic('DH-80', 'IMPLEMENTING', `run: hb run hornbook-task --task DH-80 --as ${ACTOR}`)]);
});

test('an idle claim is started once per pump, within the build limit, and a start that fails is named once', async () => {
  // Once: the first build ended, and the claim looks idle again, but this pump has tried the task.
  const runs = [];
  const p = fake({ runs, brief: idleBrief() });
  await p.cycle(3, 0);
  runs.splice(0);
  await p.cycle(3, 0);
  assert.deepEqual(p.calls, ['start hornbook-task DH-80']);
  assert.deepEqual(p.lines, ['build of DH-80 started: run new-run-1', generic('DH-80', 'IMPLEMENTING', `run: hb run hornbook-task --task DH-80 --as ${ACTOR}`)]);

  // The limit: full places start nothing and keep the line; the first start counts, so the second task waits, and so
  // does a READY task step (c) would claim.
  const a = idleBrief(), b = idleBrief({ id: 'DH-81' });
  const full = fake({ runs: [run('b1', 'task', 'DH-1'), run('b2', 'task', 'DH-2')], brief: { claims: [...a.claims, ...b.claims], next: [...a.next, ...b.next] }, ready: ['DH-10'] });
  await full.cycle(2, 0);
  assert.deepEqual(full.calls, []);
  assert.equal(full.needs().length, 2);
  // The same pump, with one place free, starts one of them and nothing else.
  const room = fake({ runs: [run('b1', 'task', 'DH-1')], brief: { claims: [...a.claims, ...b.claims], next: [...a.next, ...b.next] }, ready: ['DH-10'] });
  assert.deepEqual(await room.cycle(2, 0), { builds: 2, grooms: 0 });
  assert.deepEqual(room.calls, ['start hornbook-task DH-80']);
  assert.deepEqual(room.needs(), [generic('DH-81', 'IMPLEMENTING', `run: hb run hornbook-task --task DH-81 --as ${ACTOR}`)]);
  // Once the places had been full, the key was not spent: a later cycle with room starts the task.
  full.io.runs = () => [];
  await full.cycle(2, 0);
  assert.deepEqual(full.calls, ['start hornbook-task DH-80', 'start hornbook-task DH-81']);

  // A failed start is named once with its reason, and the task keeps its line.
  const failed = fake({ brief: idleBrief(), starts: { 'hornbook-task DH-80': { error: 'Archon exited before naming a run' } } });
  await failed.cycle(3, 0);
  await failed.cycle(3, 0);
  assert.deepEqual(failed.calls, ['start hornbook-task DH-80']);
  assert.deepEqual(failed.needs(), ['NEEDS COORDINATOR: the build of DH-80 did not start: Archon exited before naming a run', generic('DH-80', 'IMPLEMENTING', `run: hb run hornbook-task --task DH-80 --as ${ACTOR}`)]);
});

test('when the runs cannot be counted, the cycle starts nothing and says so', async () => {
  const p = fake({ runs: new Error("Archon's run list for this project is incomplete"), ready: ['DH-1'], refining: ['DH-2'] });
  assert.deepEqual(await p.cycle(3, 2), { builds: null, grooms: null });
  assert.deepEqual(p.calls, []);
  assert.deepEqual(p.lines, ["cannot count this project's runs (Archon's run list for this project is incomplete); nothing recorded or started in this cycle"]);
});

test('the pump ends after its cycle limit and says so; the build limit comes from the ledger', async () => {
  const p = fake({ ready: ['DH-1', 'DH-2', 'DH-3', 'DH-4'] });
  const sleeps = [];
  // A drift reader that reports nothing: every cycle runs, and the pump never re-executes.
  const options = { io: p.io, env: {}, lock: async () => async () => {}, say: (line) => p.lines.push(line), sleep: async (ms) => { sleeps.push(ms); }, drift: () => ({ release: 'r1', fingerprint: 'f1' }), reexec: () => assert.fail('the pump re-executed') };
  assert.deepEqual(await pump('unused', ACTOR, { ...options, cycles: 3 }), { builds: 3, grooms: 0 });
  assert.ok(!p.lines.some((l) => /re-execut/.test(l)));
  assert.deepEqual(sleeps, [60000, 60000]);
  assert.equal(p.lines[0], 'pump started for 3 cycles (builds 3, grooms 2)');
  assert.equal(p.lines.at(-1), 'pump ended after its limit of 3 cycles, with 3 builds and 0 grooms running; start it again or the places will empty');
  assert.deepEqual(p.calls.filter((c) => c.startsWith('claim')), ['claim DH-1', 'claim DH-2', 'claim DH-3']);
  // --once is one cycle; the three builds started above still run, and no place is added.
  p.lines.length = 0;
  await pump('unused', ACTOR, { ...options, once: true, builds: 0, grooms: 0 });
  assert.deepEqual(p.lines, ['pump started for 1 cycle (builds 0, grooms 0)', 'pump ended after its limit of 1 cycle, with 3 builds and 0 grooms running; start it again or the places will empty']);
  assert.deepEqual(sleeps, [60000, 60000]);
  await assert.rejects(pump('unused', 'nobody', options), /pump needs --as <host>:<name>/);
  // Inside a workflow run it refuses before it takes the lock, reads the ledger or prints a line.
  const before = [p.calls.length, p.lines.length];
  await assert.rejects(pump('unused', ACTOR, { ...options, env: { HB_READONLY: '/origin.git' }, lock: () => assert.fail('the lock was taken') }), /^Error: hb pump cannot run inside a workflow run \(HB_READONLY is set\)$/);
  assert.deepEqual([p.calls.length, p.lines.length], before);
});

test('the pump acts only on tasks whose coordinator or PO its actor is, and names the others once', async () => {
  const theirs = { coordinator: 'claude:other', po: 'human:other' };
  const p = fake({
    runs: [run('their-run', 'task', 'DH-70', 'completed'), run('their-groom', 'groom', 'DH-71', 'completed'), run('my-run', 'task', 'DH-74', 'completed')],
    recorded: { 'their-groom': 'passed' },
    ready: ['DH-72', 'DH-75'], refining: ['DH-71', 'DH-73', 'DH-76'],
    roles: { 'DH-70': theirs, 'DH-71': theirs, 'DH-72': theirs, 'DH-73': theirs, 'DH-76': { coordinator: 'claude:other', po: ACTOR } },
  });
  assert.deepEqual(await p.cycle(2, 2), { builds: 1, grooms: 1 });
  await p.cycle(2, 2);
  // Its own run is recorded, its own READY task built and the task it is PO of groomed; nothing of the others is touched.
  assert.deepEqual(p.calls, ['check my-run', 'claim DH-75', 'start hornbook-task DH-75', 'start hornbook-groom DH-76']);
  const left = (id, what) => `NEEDS COORDINATOR: ${id} has coordinator claude:other and PO human:other; ${ACTOR} is neither, so this pump leaves ${what} to them`;
  assert.deepEqual(p.needs(), [left('DH-70', 'run their-run'), left('DH-71', 'its adjudication'), left('DH-72', 'its build'), left('DH-73', 'its groom')]);
});

test('a task left alone for its roles is looked at again in every cycle: its run is recorded, its groom adjudicated and its groom started once the roles name the actor', async () => {
  const theirs = { coordinator: 'claude:other', po: 'human:other' };
  const roles = { 'DH-80': theirs, 'DH-81': theirs, 'DH-82': theirs };
  const p = fake({ runs: [run('ended-build', 'task', 'DH-80', 'completed'), run('ended-groom', 'groom', 'DH-81', 'completed')], refining: ['DH-81', 'DH-82'], roles });
  await p.cycle(0, 2);
  await p.cycle(0, 2);
  assert.deepEqual(p.calls, []);
  assert.equal(p.needs().length, 3);
  // The ledger names the actor as coordinator; the next cycle reads the roles afresh and does all of it.
  for (const id of Object.keys(roles)) roles[id] = { coordinator: ACTOR, po: 'human:other' };
  assert.deepEqual(await p.cycle(0, 2), { builds: 0, grooms: 1 });
  assert.deepEqual(p.calls, ['check ended-build', 'check ended-groom', 'start hornbook-adjudicate DH-81', 'start hornbook-groom DH-82']);
  assert.equal(p.needs().length, 3);
  // Each of them is done once.
  await p.cycle(0, 2);
  assert.equal(p.calls.length, 4);
});

test('the line for a task left alone for its roles is said once for the roles it shows, and again when its coordinator or PO changes', async () => {
  const roles = { 'DH-85': { coordinator: 'claude:a', po: 'human:p' } };
  const p = fake({ refining: ['DH-85'], roles });
  const count = async () => { await p.cycle(0, 1); return p.needs().length; };
  assert.equal(await count(), 1);
  assert.equal(await count(), 1);
  roles['DH-85'] = { coordinator: 'claude:b', po: 'human:p' };
  assert.equal(await count(), 2);
  assert.equal(await count(), 2);
  roles['DH-85'] = { coordinator: 'claude:b', po: 'human:q' };
  assert.equal(await count(), 3);
  assert.match(p.needs()[2], /DH-85 has coordinator claude:b and PO human:q;/);
  assert.deepEqual(p.calls, []);
});

test('a regrill is groomed like a new task after ten minutes, once, and a groom begun after it ends the request', async () => {
  const old = () => [run('old-groom', 'groom', 'DH-90', 'completed', 60), run('old-adj', 'adjudicate', 'DH-90', 'completed', 50)];
  // Younger than ten minutes: nothing starts, although the task has an earlier groom run and a task never groomed waits too; the earlier groom is not adjudicated or named.
  const young = fake({ runs: old(), recorded: { 'old-groom': 'passed', 'old-adj': 'passed' }, refining: [{ id: 'DH-90', regrill: at(5) }, { id: 'DH-91', regrill: at(9) }] });
  assert.deepEqual(await young.cycle(0, 2), { builds: 0, grooms: 0 });
  assert.deepEqual([young.calls, young.needs()], [[], []]);
  // Older: one groom although the task was groomed before, and no second one in the cycles after it.
  const due = fake({ runs: old(), recorded: { 'old-groom': 'blocked', 'old-adj': 'passed' }, refining: [{ id: 'DH-90', regrill: at(11) }] });
  assert.deepEqual(await due.cycle(0, 2), { builds: 0, grooms: 1 });
  await due.cycle(0, 2);
  assert.deepEqual(due.calls, ['start hornbook-groom DH-90']);
  assert.deepEqual(due.needs(), []);
  // A groom that began after the regrill, here one that ended blocked, is named and not repeated.
  const after = fake({ runs: [...old(), run('new-groom', 'groom', 'DH-90', 'completed', 20)], recorded: { 'old-groom': 'passed', 'old-adj': 'passed', 'new-groom': 'blocked' }, refining: [{ id: 'DH-90', regrill: at(30) }] });
  await after.cycle(0, 2);
  await after.cycle(0, 2);
  assert.deepEqual(after.calls, []);
  assert.deepEqual(after.needs(), [`NEEDS COORDINATOR: the groom of DH-90 did not pass (run new-groom); read it with hb run --check new-groom --as ${ACTOR}, fix the cause, then start it again with hb run hornbook-groom --task DH-90 --as ${ACTOR}`]);
  // A running groom of the earlier text is waited for, not doubled.
  const running = fake({ runs: [run('live-groom', 'groom', 'DH-90', 'running', 60)], refining: [{ id: 'DH-90', regrill: at(30) }] });
  await running.cycle(0, 2);
  assert.deepEqual(running.calls, []);
});

test('a task the PO declined after its last groom began is groomed again at once, once, and named in one line', async () => {
  const old = () => [run('old-groom', 'groom', 'DH-92', 'completed', 60), run('old-adj', 'adjudicate', 'DH-92', 'completed', 50)];
  const recorded = { 'old-groom': 'passed', 'old-adj': 'passed' };
  const p = fake({ runs: old(), recorded: { ...recorded }, refining: [{ id: 'DH-92', declined: at(20) }] });
  assert.deepEqual(await p.cycle(0, 2), { builds: 0, grooms: 1 });
  await p.cycle(0, 2);
  assert.deepEqual(p.calls, ['start hornbook-groom DH-92']);
  assert.deepEqual(p.needs(), []);
  assert.equal(p.lines.filter((l) => /DH-92/.test(l) && /PO declined/.test(l)).length, 1);
  // No decline, or a decline recorded before the last groom began: no new groom.
  for (const row of [{ id: 'DH-92' }, { id: 'DH-92', declined: at(70) }]) {
    const q = fake({ runs: old(), recorded: { ...recorded }, refining: [row] });
    await q.cycle(0, 2);
    assert.deepEqual(q.calls.filter((c) => c.startsWith('start')), [], JSON.stringify(row));
    assert.equal(q.lines.some((l) => /PO declined/.test(l)), false);
  }
  // DH-3199: its owner sent the finished task back to be refined. The text may be corrected for ten minutes, then one groom
  // starts; a task sent back before its last groom began gets none.
  const nothingOpen = { stages: { 'DH-92': { open: { task: [], code: [], owed: [] } } } };
  for (const [sentBack, grooms] of [[9, 0], [11, 1], [70, 0]]) {
    const q = fake({ runs: [old()[0]], recorded: { 'old-groom': 'passed' }, refining: [{ id: 'DH-92', sentBack: at(sentBack) }], ...nothingOpen });
    await q.cycle(0, 2);
    await q.cycle(0, 2);
    assert.deepEqual(q.calls, grooms ? ['start hornbook-groom DH-92'] : [], `sent back ${sentBack} minutes ago`);
    const named = q.lines.filter((l) => /DH-92/.test(l) && /owner sent/.test(l));
    assert.equal(named.length, grooms, q.lines.join('\n'));
    if (grooms) assert.match(named[0], /old-groom/);
  }
});

test('a second pump for the same project is refused while the first runs, and admitted after it ends', async () => {
  const project = path.join(TEST_TMP, 'locked');
  const other = path.join(TEST_TMP, 'other');
  for (const dir of [project, other]) fs.mkdirSync(path.join(dir, '.git'), { recursive: true });
  const release = await pumpLock(project);
  await assert.rejects(pumpLock(project), new RegExp(`a pump is already running for this project \\(process ${process.pid}\\); one pump per project`));
  await (await pumpLock(other))();
  await release();
  await (await pumpLock(project))();
});

test('hb pump names its usage, and refuses a count that is not a whole number', () => {
  const cli = path.resolve(import.meta.dirname, '../bin/hb.mjs');
  const hb = (...args) => spawnSync(process.execPath, [cli, ...args], { cwd: TEST_TMP, encoding: 'utf8', windowsHide: true });
  assert.match(hb('pump', '--help').stdout, /^usage: hb pump --as host:name \[--builds N\] \[--grooms M\] \[--once\] \[--cycles K\] \[--profile <id>\]/);
  assert.match(hb('--help').stdout, /^\s+pump --as host:name/m);
  const bad = hb('pump', '--as', ACTOR, '--builds', 'many');
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /^hb: --builds needs a whole number, not "many"\n$/);
});

test('a READY task whose launch proof appears while the pump claims it is not started, and the next one is', async () => {
  const p = fake({ ready: ['DH-1', 'DH-2'] });
  // The coordinator's hand launch of DH-1 writes its proof while the pump's claim of DH-1 runs.
  const claim = p.io.claim;
  p.io.claim = (id) => { claim(id); if (id === 'DH-1') p.launches.tasks = ['DH-1']; };
  assert.deepEqual(await p.cycle(2, 0), { builds: 1, grooms: 0 });
  assert.deepEqual(p.calls, ['claim DH-1', 'claim DH-2', 'start hornbook-task DH-2']);
  assert.deepEqual(p.needs(), []);
});

test('a READY task that is being launched is neither claimed nor started, and is named once', async () => {
  const p = fake({ ready: ['DH-1'], launches: { tasks: ['DH-1'] } });
  await p.cycle(2, 0);
  await p.cycle(2, 0);
  assert.deepEqual(p.calls, []);
  const named = p.lines.filter((l) => l.includes('DH-1'));
  assert.equal(named.length, 1, p.lines.join('\n'));
  assert.match(named[0], /^DH-1 is being launched .*; this pump starts no build of it now$/);
  assert.deepEqual(p.needs(), []);
});

test('no groom starts while a launch Archon has not named yet is in progress', async () => {
  const p = fake({ refining: ['DH-5'], launches: { unnamed: [{ name: 'last-run-1700000000000-4242-ab12.log', pid: 4242 }] } });
  await p.cycle(0, 1);
  assert.deepEqual(p.calls, []);
  assert.deepEqual(p.lines, ['a launch Archon has not named yet is in progress (last-run-1700000000000-4242-ab12.log, process 4242); this pump starts no groom or adjudication until Archon names it or process 4242 ends; if that process is not an hb launch, the log is left from an old launch, so move it out of the state folder']);
  p.launches.unnamed = [];
  await p.cycle(0, 1);
  assert.deepEqual(p.calls, ['start hornbook-groom DH-5']);
  // The end of an announced hold is said once, before the groom it no longer holds starts.
  const after = p.lines.slice(1);
  assert.equal(after[0], 'the launch last-run-1700000000000-4242-ab12.log no longer holds grooms and adjudications: Archon named it or its process ended');
  assert.equal(after.filter((l) => l.includes('no longer holds')).length, 1, after.join('\n'));
  assert.match(after[1] ?? '', /DH-5/);
});

test('the launch reader returns unbound build proofs and recent launch lines from runs.jsonl', () => {
  const project = fs.mkdtempSync(path.join(TEST_TMP, 'pump-launches-'));
  try {
    assert.deepEqual(launchingTasks(project, NOW - 5 * 60000), []);
    const proof = (task) => ({ workflow: 'hornbook-task', deliveryLaunch: { task, branch: `hb/task/${task}` } });
    const launch = (task, minutesAgo, extra = {}) => ({ launch: 'x', run: `run-${task}`, workflow: 'hornbook-task', task, at: at(minutesAgo), ...extra });
    const lines = [proof('A'), proof('B'), launch('B', 10, { deliveryLaunch: proof('B').deliveryLaunch }), launch('C', 1), launch('D', 6)].map((r) => JSON.stringify(r));
    fs.mkdirSync(statePath(project), { recursive: true });
    fs.writeFileSync(statePath(project, 'runs.jsonl'), `${lines.join('\n')}\n{"run":"part`);
    assert.deepEqual(launchingTasks(project, NOW - 5 * 60000).sort(), ['A', 'C']);
  } finally { removeFolder(project); }
});

test('a deferred or refused launch row does not count as a run of its task', () => {
  const project = fs.mkdtempSync(path.join(TEST_TMP, 'pump-outcome-row-'));
  try {
    const file = statePath(project, 'runs.jsonl');
    fs.mkdirSync(statePath(project), { recursive: true });
    fs.writeFileSync(file, `${JSON.stringify({ run: 'run-1', workflow: 'hornbook-task', task: 'DH-1', at: at(10) })}\n`);
    const running = runningTasks(project)?.running;
    const launching = launchingTasks(project, NOW - 5 * 60000);
    assert.deepEqual(running, ['DH-1']);
    fs.appendFileSync(file, `${JSON.stringify(deferral('DH-2', 'receipt-2', 'delivery lock held'))}\n`);
    fs.appendFileSync(file, `${JSON.stringify({ workflow: 'hornbook-task', task: 'DH-3', launchRefused: 'older release', actor: ACTOR, at: at(4), receipt: 'receipt-3' })}\n`);
    const outcomes = launchOutcomes(project);
    assert.equal(outcomes.get('DH-2')?.deferred, 'delivery lock held');
    assert.equal(outcomes.get('DH-3')?.launchRefused, 'older release');
    // A later refusal for the same task wins over its earlier deferral.
    fs.appendFileSync(file, `${JSON.stringify({ workflow: 'hornbook-task', task: 'DH-2', launchRefused: 'older release', actor: ACTOR, at: at(0), receipt: 'receipt-2' })}\n`);
    assert.equal(launchOutcomes(project).get('DH-2')?.launchRefused, 'older release');
    assert.equal(launchOutcomes(project).get('DH-2')?.deferred, undefined);
    assert.deepEqual(runningTasks(project)?.running, running);
    assert.deepEqual(launchingTasks(project, NOW - 5 * 60000), launching);
  } finally { removeFolder(project); }
});

test('a paused decision run names every item and the exact command, and the pump answers once each item is recorded', async () => {
  const item = 'coordinator: choose the migration path';
  const p = fake({
    runs: [run('decision-run', 'task', 'DH-1', 'paused'), run('answered-run', 'task', 'DH-2', 'paused')],
    decisions: {
      'decision-run': { decision: true, task: 'DH-1', items: [item], answered: [] },
      'answered-run': { decision: true, task: 'DH-2', items: [item], answered: [item] },
    },
  });
  await p.cycle(0, 0);
  const needs = p.needs().join('\n');
  assert.match(needs, new RegExp(`run decision-run of DH-1 is paused for a coordinator decision: ${item}; record each answer with hb task interpret DH-1 --run decision-run`));
  assert.match(needs, new RegExp(`then continue with hb run --answer decision-run --as ${ACTOR}`));
  assert.doesNotMatch(needs, /run answered-run of DH-2 is paused for a coordinator decision/);
  assert.deepEqual(p.calls, ['check decision-run', 'check answered-run', 'answer answered-run'], 'each paused run records its artifacts once, then the answered one is answered');
  assert.ok(p.lines.some((line) => line === 'answered run answered-run of DH-2: every item already had a recorded answer, and the same run continues'), p.lines.join('\n'));
  await p.cycle(0, 0);
  assert.equal(p.needs().length, 1, 'the decision line is said once per run');
  assert.deepEqual(p.calls, ['check decision-run', 'check answered-run', 'answer answered-run'], 'the check and the answer are sent once');
});

// The fake io above never reaches projectIo.decision, so this pins its pure half: the task from the run message (the
// re-exported name is not a local binding), the items from the artifacts, and only this run's recorded answers.
test('the real decision path reads the task, the items and this run\'s answers', () => {
  const base = fs.mkdtempSync(path.join(TEST_TMP, 'decision-'));
  const id = '00000000-0000-4000-8000-0000000000aa';
  const artifacts = path.join(base, 'artifacts', 'runs', id);
  fs.mkdirSync(artifacts, { recursive: true });
  const items = ['coordinator: choose the migration path', 'coordinator: run the migration'];
  fs.writeFileSync(path.join(artifacts, 'implement-stop.json'), JSON.stringify({ coordinatorItems: items }));
  const detail = {
    user_message: 'Backlog task DH-1 (version abc): something',
    transcript_path: path.join(base, 'logs', 'run.log'),
    metadata: { wait: { kind: 'attention', nodeId: 'implement-decision-wait', form: 'message' } },
  };
  const interpretations = [
    { run: id, question: items[0], answer: 'Keep the approved behaviour.' },
    { run: '00000000-0000-4000-8000-0000000000bb', question: items[1], answer: 'Another run answered this.' },
    { run: id, question: 'coordinator: another', done: 'Done.' },
  ];
  assert.deepEqual(decisionOf(detail, id, interpretations), { decision: true, task: 'DH-1', items, answered: [items[0]] });
});

// A build of DH-90 that ended failed 5 minutes ago on checks, under a claim of the pump that is an hour old.
const FP = 'a'.repeat(64);
const evidence = (classification, over = {}) => ({ check: 'full', id: 'test/a.test.mjs', classification, fingerprint: FP, ...over });
const failedBuild = ({ evidence: list, classifications, ...rest } = {}) => {
  const runs = [run('buildone', 'task', 'DH-90', 'failed', 5)];
  const p = fake({
    runs, checks: { buildone: { verdict: 'blocked', failedChecks: ['verify'] } }, classifications: classifications ?? { buildone: { evidence: list } },
    brief: idleBrief({ id: 'DH-90' }), stages: { 'DH-90': { stage: 'IMPLEMENTING', claim: { receipt: 'rc-1', actor: { id: ACTOR }, at: at(60) } } }, ...rest,
  });
  return { ...p, runs };
};
const lastBuildLine = `NEEDS COORDINATOR: DH-90 is IMPLEMENTING and its last build buildone ended blocked: run: hb run hornbook-task --task DH-90 --as ${ACTOR}`;

test('a failed build whose only failures are one new classified fingerprint starts again once, with one item naming it', async () => {
  for (const classification of ['flaky', 'baseline']) {
    const p = failedBuild({ evidence: [evidence(classification, { record: 'new' })] });
    await p.cycle(1, 0);
    assert.deepEqual(p.calls, ['check buildone', 'classification buildone', 'start hornbook-task DH-90']);
    assert.deepEqual(p.boundStarts, [{ task: 'DH-90', receipt: 'rc-1' }]);
    assert.deepEqual(p.needs(), [`NEEDS COORDINATOR: full test test/a.test.mjs failed with the new fingerprint ${FP} (${classification}) and the build of DH-90 was started again; file one fix task for it`]);
    // The retried build fails again: the same pump starts nothing more and keeps the last-build line, which is the alert.
    p.runs.splice(p.runs.findIndex((r) => r.id === 'new-run-1'), 1, run('new-run-1', 'task', 'DH-90', 'failed', 1));
    p.io.check = (id) => { p.calls.push(`check ${id}`); return { verdict: 'blocked', failedChecks: ['verify'] }; };
    await p.cycle(1, 0);
    assert.equal(p.calls.filter((c) => c.startsWith('start ')).length, 1);
    assert.equal(p.needs().length, 2);
    assert.match(p.needs()[1], /^NEEDS COORDINATOR: DH-90 is IMPLEMENTING and its last build new-run- ended blocked/);
  }
});

test('a failed build whose failures are all known fingerprints starts again with an ordinary line and no item', async () => {
  const p = failedBuild({ evidence: [evidence('known', { stored: 'load-sensitive', record: 'known' }), evidence('suite-only', { id: 'test/b.test.mjs', record: 'new', fingerprint: 'b'.repeat(64) })] });
  await p.cycle(1, 0);
  assert.deepEqual(p.calls.filter((c) => c.startsWith('start')), ['start hornbook-task DH-90']);
  assert.deepEqual(p.needs(), [`NEEDS COORDINATOR: full test test/b.test.mjs failed with the new fingerprint ${'b'.repeat(64)} (suite-only) and the build of DH-90 was started again; file one fix task for it`]);
  const known = failedBuild({ evidence: [evidence('known', { stored: 'baseline', record: 'known' })] });
  await known.cycle(1, 0);
  assert.deepEqual(known.calls.filter((c) => c.startsWith('start')), ['start hornbook-task DH-90']);
  assert.deepEqual(known.needs(), []);
  assert.ok(known.lines.some((l) => /already classified by a recorded fingerprint; started it again/.test(l)));
});

test('a failed build with a regression, an unreadable or missing classification, no receipt or no place keeps the last-build line and starts nothing', async () => {
  const cases = {
    'a regression entry': failedBuild({ evidence: [evidence('known', { record: 'known' }), evidence('regression', { id: 'test/c.test.mjs' })] }),
    'an unknown entry': failedBuild({ evidence: [{ check: 'full', classification: 'unknown', reason: 'no identifiable failed tests' }] }),
    'a new entry that was not written': failedBuild({ evidence: [evidence('flaky')] }),
    'a classification that cannot be read': failedBuild({ classifications: { buildone: null } }),
    'a classification that throws': failedBuild({ classifications: { buildone: new Error('unreadable') } }),
    'no classification fact': failedBuild({ classifications: undefined, evidence: undefined }),
    'no claim receipt': failedBuild({ evidence: [evidence('flaky', { record: 'new' })], stages: { 'DH-90': { stage: 'IMPLEMENTING', claim: { actor: { id: ACTOR }, at: at(60) } } } }),
    'a claim that changed': failedBuild({ evidence: [evidence('flaky', { record: 'new' })], stages: { 'DH-90': { stage: 'IMPLEMENTING', claim: { receipt: 'rc-2', actor: { id: ACTOR }, at: at(1) } } } }),
  };
  for (const [what, p] of Object.entries(cases)) {
    await p.cycle(1, 0);
    assert.deepEqual(p.calls.filter((c) => c.startsWith('start')), [], what);
    assert.deepEqual(p.needs(), [lastBuildLine], what);
  }
  // No build place: the build waits for a place, and no coordinator item is raised.
  const full = failedBuild({ evidence: [evidence('flaky', { record: 'new' })], runs: [run('buildone', 'task', 'DH-90', 'failed', 5), run('other', 'task', 'DH-91', 'running', 5)] });
  await full.cycle(1, 0);
  assert.deepEqual(full.calls.filter((c) => c.startsWith('start')), []);
});

test('a paced quota keeps the classified retry unused, and it starts once the pacing lifts', async () => {
  const stop = { readings: [{ account: 'claude', usedPercent: 95, remainingPercent: 5, window: 'seven_day', reset: new Date(NOW + 86400000).toISOString(), observedAt: new Date(NOW - 1000).toISOString() }], workflows: { 'hornbook-task': ['claude'] } };
  const quota = { value: stop };
  const p = failedBuild({ evidence: [evidence('flaky', { record: 'new' })], quota });
  await p.cycle(1, 0);
  assert.deepEqual(p.calls.filter((c) => c.startsWith('start')), []);
  assert.deepEqual(p.needs(), [lastBuildLine]);
  quota.value = null;
  await p.cycle(1, 0);
  assert.deepEqual(p.calls.filter((c) => c.startsWith('start')), ['start hornbook-task DH-90']);
  assert.equal(p.needs().filter((l) => l.includes('was started again')).length, 1);
});

// DH-1171: an explicit --profile reaches every fresh run the pump starts, including a build deferred to a later cycle, and is
// refused before any claim or start once the active release stops allowing it. Existing runs are only checked or recorded.
test('pump profile forwarding: build, groom, adjudication and a deferred build carry the one chosen profile and the original claim receipt', async () => {
  const id = 'DH-10', actor = { id: ACTOR };
  const brief = { claims: [], next: [] };
  const deferred = pumpStartResult({ ok: false, status: 1, stdout: '', stderr: 'hb: launch deferred: delivery lock held by process 10 on host for task DH-10\n' });
  const p = fake({
    profile: 'work', brief, ready: [id], refining: ['DH-50', 'DH-51'], free: 1, claimReceipts: { [id]: 'original' },
    runs: [run('groom', 'groom', 'DH-50', 'completed')],
    stages: { [id]: { stage: 'IMPLEMENTING', claim: { receipt: 'original', actor } } },
    starts: { [`hornbook-task ${id}`]: [deferred, { run: 'run-10' }] },
    checkProfile: () => {},
  });
  await p.cycle(1, 1);
  brief.claims.push({ task: id, actor, since: at(1) });
  brief.next.push({ id, stage: 'IMPLEMENTING', action: 'run: hb run' });
  await p.cycle(1, 1);
  assert.deepEqual(p.profiles, [
    ['hornbook-adjudicate', 'DH-50', 'work'], ['hornbook-task', id, 'work'], ['hornbook-groom', 'DH-51', 'work'], ['hornbook-task', id, 'work'],
  ]);
  assert.deepEqual(p.boundStarts, [{ task: id, receipt: 'original' }], 'the deferred launch is bound to its original claim receipt');
});

// DH-2194: a run-start command the pump prints for the coordinator carries the pump's own profile, so a copied command
// runs where the pump's runs do; a pump without a profile prints it as before.
test('pump profile in printed commands: a failed groom names the pump profile in its start-again command, and none without one', async () => {
  const groomNeed = async (profile) => {
    const p = fake({ profile, runs: [run('old-groom', 'groom', 'DH-43', 'completed')], recorded: { 'old-groom': 'blocked' }, refining: ['DH-43'], checkProfile: () => {} });
    await p.cycle(0, 1);
    return p.needs();
  };
  assert.deepEqual(await groomNeed('claude-personal'), [
    `NEEDS COORDINATOR: the groom of DH-43 did not pass (run old-groom); read it with hb run --check old-groom --as ${ACTOR}, fix the cause, then start it again with hb run hornbook-groom --task DH-43 --profile claude-personal --as ${ACTOR}`,
  ]);
  assert.deepEqual(await groomNeed(undefined), [
    `NEEDS COORDINATOR: the groom of DH-43 did not pass (run old-groom); read it with hb run --check old-groom --as ${ACTOR}, fix the cause, then start it again with hb run hornbook-groom --task DH-43 --as ${ACTOR}`,
  ]);
});

test('pump profile default: without the option no profile reaches a start, so hb run selects its own default', async () => {
  const p = fake({ ready: ['DH-10'], refining: ['DH-51'], free: 1 });
  await p.cycle(1, 1);
  assert.deepEqual(p.profiles.map(([workflow, task]) => `${workflow} ${task}`), ['hornbook-task DH-10', 'hornbook-groom DH-51']);
  assert.ok(p.profiles.every(([, , selected]) => selected === undefined), JSON.stringify(p.profiles));
  assert.equal(p.calls.some((c) => c.startsWith('check-profile')), false);
});

test('pump profile selection refusal: a profile the release stops allowing claims and starts nothing, and leaves an existing claim as it is', async () => {
  const id = 'DH-10', actor = { id: ACTOR };
  let allowed = true;
  const brief = { claims: [], next: [] };
  const deferred = pumpStartResult({ ok: false, status: 1, stdout: '', stderr: 'hb: launch deferred: launch attempt for DH-10 may still register\n' });
  const p = fake({
    profile: 'work', brief, ready: [id, 'DH-11'], refining: ['DH-51'], free: 2, claimReceipts: { [id]: 'original' },
    stages: { [id]: { stage: 'IMPLEMENTING', claim: { receipt: 'original', actor } } },
    starts: { [`hornbook-task ${id}`]: [deferred, { run: 'run-10' }] },
    checkProfile: (selected) => { if (!allowed) throw new Error(`provider profile "${selected}" is not allowed by release r2; allowed profiles: sub`); },
  });
  await p.cycle(1, 0);
  brief.claims.push({ task: id, actor, since: at(1) });
  brief.next.push({ id, stage: 'IMPLEMENTING', action: 'run: hb run' });
  allowed = false;
  const before = p.calls.length;
  await p.cycle(2, 1);
  assert.deepEqual(p.calls.slice(before), ['check-profile work'], 'one check, then no claim, no start and no fallback profile');
  assert.deepEqual(p.profiles, [['hornbook-task', id, 'work']]);
  assert.match(p.needs().at(-1), /this pump starts no claim or run: provider profile "work" is not allowed by release r2/);
});

test('pump profile selection refusal: hb pump refuses an unlisted profile before it takes the lock or claims', async () => {
  const p = fake({ ready: ['DH-10'], checkProfile: (selected) => { throw new Error(`provider profile "${selected}" is not allowed by release r1; allowed profiles: sub`); } });
  let locked = false;
  await assert.rejects(pump(TEST_TMP, ACTOR, { profile: 'nope', builds: 1, once: true, env: {}, io: p.io, lock: async () => { locked = true; return async () => {}; }, say: () => {}, sleep: async () => {} }), /provider profile "nope" is not allowed by release r1/);
  assert.deepEqual([locked, p.calls], [false, ['check-profile nope']]);
});

test('pump profile routing isolation: recording, answering and checking an existing run never take a profile', async () => {
  const p = fake({ profile: 'work', runs: [run('ended-build', 'task', 'DH-80', 'completed')], checkProfile: () => {} });
  await p.cycle(0, 0);
  assert.deepEqual(p.calls, ['check ended-build']);
  assert.deepEqual(p.profiles, []);
});

test('pump profile forwarding: the nested hb run of each fresh start names the chosen profile and nothing else changes', () => {
  assert.deepEqual(startArgs('hornbook-task', 'DH-10', ACTOR, 'work'), ['run', 'hornbook-task', '--task', 'DH-10', '--as', ACTOR, '--profile', 'work']);
  assert.deepEqual(startArgs('hornbook-groom', 'DH-10', ACTOR, 'work'), ['run', 'hornbook-groom', '--task', 'DH-10', '--as', ACTOR, '--profile', 'work']);
  assert.deepEqual(startArgs('hornbook-adjudicate', 'DH-10', ACTOR, 'work'), ['run', 'hornbook-adjudicate', '--task', 'DH-10', '--as', ACTOR, '--subject', 'task', '--profile', 'work']);
  assert.deepEqual(startArgs('hornbook-recheck', 'DH-10', ACTOR, 'work'), ['run', 'hornbook-recheck', '--task', 'DH-10', '--as', ACTOR, '--subject', 'code', '--profile', 'work']);
  // Without the option the request is the one the pump always made.
  assert.deepEqual(startArgs('hornbook-task', 'DH-10', ACTOR), ['run', 'hornbook-task', '--task', 'DH-10', '--as', ACTOR]);
});

// A pump on fakes whose drift reader returns states[i] at its i-th read (0 at the start, then before each later cycle).
function drifting(states, { reexec = async () => {} } = {}) {
  const p = fake({ ready: ['DH-1', 'DH-2', 'DH-3', 'DH-4'] });
  const log = { cycles: 0, reads: 0, reexecs: [], released: 0 };
  const io = { ...p.io, runs: () => { log.cycles++; return p.io.runs(); } };
  const options = {
    io, env: {}, say: (line) => p.lines.push(line), sleep: async () => {}, builds: 2, grooms: 1, cycles: 5,
    lock: async () => async () => { log.released++; },
    drift: () => states[Math.min(log.reads++, states.length - 1)],
    reexec: async (args) => { log.reexecs.push({ ...args, released: log.released }); return reexec(args); },
  };
  return { p, log, options };
}
const RE_EXEC = /re-execut/;

test('a pump whose active release changed between cycles says so once and re-executes with the cycles left', async () => {
  const before = { release: 'r1', fingerprint: 'f1' };
  const { p, log, options } = drifting([before, before, { release: 'r2', fingerprint: 'f1' }]);
  assert.equal(await pump('unused', ACTOR, { ...options, profile: 'fast' }), undefined);
  assert.equal(log.cycles, 2);
  assert.deepEqual(p.lines.filter((l) => RE_EXEC.test(l)), ['the active release moved from r1 to r2; the pump re-executes on the current hb for the 3 cycles left']);
  assert.deepEqual(log.reexecs, [{ actor: ACTOR, builds: 2, grooms: 1, profile: 'fast', cycles: 3, released: 1 }]);
  assert.ok(!p.lines.some((l) => l.startsWith('pump ended')));
});

test('a pump whose hb code fingerprint changed re-executes', async () => {
  const { p, log, options } = drifting([{ release: 'r1', fingerprint: 'f1' }, { release: 'r1', fingerprint: 'f2' }]);
  assert.equal(await pump('unused', ACTOR, options), undefined);
  assert.equal(log.cycles, 1);
  assert.deepEqual(p.lines.filter((l) => RE_EXEC.test(l)), ['the hb code changed; the pump re-executes on the current hb for the 4 cycles left']);
  assert.equal(log.reexecs.length, 1);
  assert.equal(log.reexecs[0].cycles, 4);
});

test('the lock is released once before the hand-over and the pump returns without waiting for the new pump', async () => {
  const { log, options } = drifting([{ release: 'r1', fingerprint: 'f1' }, { release: 'r2', fingerprint: 'f2' }], { reexec: async () => {} });
  assert.equal(await pump('unused', ACTOR, options), undefined);
  assert.equal(log.reexecs.length, 1);
  assert.equal(log.reexecs[0].released, 1);
  assert.equal(log.released, 1);
  assert.equal(log.cycles, 1);
});

test('a pump whose release or hb code cannot be read, or did not change, runs every cycle', async () => {
  const { p, log, options } = drifting([{ release: 'r1', fingerprint: 'f1' }, { release: null, fingerprint: null }, { release: 'r1', fingerprint: 'f1' }]);
  assert.deepEqual(await pump('unused', ACTOR, options), { builds: 2, grooms: 0 });
  assert.equal(log.cycles, 5);
  assert.deepEqual(log.reexecs, []);
  assert.ok(!p.lines.some((l) => RE_EXEC.test(l)));
  assert.equal(log.released, 1);
});

// A child process double: it emits `event` (with `value`) on the next turn and never exits; `events` records the emit and unref.
function child(event, value) {
  const c = new EventEmitter();
  c.events = [];
  c.on('error', () => {}); // a startSuccessor that does not listen must fail its assertion, not crash the file
  c.unref = () => { c.events.push('unref'); };
  setImmediate(() => { c.events.push(event); c.emit(event, value); });
  return c;
}

test('a hand-over runs hb pump on the same script with the explicit arguments and the release and hb to find', async () => {
  const calls = [];
  const spawn = (cmd, argv, opts) => { calls.push([cmd, argv, opts.stdio]); return child('spawn'); };
  await startSuccessor('/p', { actor: ACTOR, builds: 2, grooms: 1, cycles: 3, expectRelease: 'r2', expectHb: 'fp' }, spawn);
  await startSuccessor('/p', { actor: ACTOR, builds: 0, grooms: 0, cycles: 1, profile: 'fast', expectRelease: 'r2', expectHb: 'fp' }, spawn);
  assert.deepEqual(calls, [
    [process.execPath, [process.argv[1], 'pump', '--as', ACTOR, '--builds', '2', '--grooms', '1', '--cycles', '3', '--project', '/p', '--expect-release', 'r2', '--expect-hb', 'fp'], 'inherit'],
    [process.execPath, [process.argv[1], 'pump', '--as', ACTOR, '--builds', '0', '--grooms', '0', '--cycles', '1', '--profile', 'fast', '--project', '/p', '--expect-release', 'r2', '--expect-hb', 'fp'], 'inherit'],
  ]);
});

test('a successor is handed back once it has started: it is unreferenced, its end is not waited for, and on Linux it stays in the process group', async () => {
  let options;
  let c;
  const spawn = (cmd, argv, opts) => { options = opts; c = child('spawn'); return c; };
  assert.equal(await startSuccessor('/p', { actor: ACTOR, builds: 1, grooms: 1, cycles: 1 }, spawn, 'linux'), c);
  assert.deepEqual(c.events, ['spawn', 'unref']);
  assert.equal(options.stdio, 'inherit');
  assert.ok(!('detached' in options));
});

test('a new pump that fails to start rejects the hand-over\'s start with its error', async () => {
  const error = new Error('spawn ENOENT');
  await assert.rejects(async () => startSuccessor('/p', { actor: ACTOR, builds: 1, grooms: 1, cycles: 1 }, () => child('error', error)), (e) => e === error);
});

// DH-1346: hb run adds a "next:" line after a delivery-lock deferral. The pump reads the last "hb: " line, so that extra
// line keeps the deferral and its reason only because it does not start with "hb: ".
test('pump start result: the deferral line followed by the delivery-lock "next:" line is still a deferral with the original reason', () => {
  const why = 'delivery lock held by process 10 on host for task DH-10; inspect it with hb task status DH-10 --json';
  const next = 'next: the project delivery lock is held only while a launch is admitted or named (up to five minutes) or a landing is named, never while a build or groom runs; retry this launch shortly';
  assert.deepEqual(pumpStartResult({ ok: false, status: 1, stdout: '', stderr: `hb: launch deferred: ${why}\n${next}\n` }), { error: why, deferred: true });
  assert.notEqual(pumpStartResult({ ok: false, status: 1, stdout: '', stderr: `hb: launch deferred: ${why}\nhb: ${next}\n` }).deferred, true, 'an "hb: " hint would hide the deferral');
});

// DH-1361: under --land, a task a landed lane left out with a conflict gets one hornbook-conflict run from the pump. The
// lane commands are fakes: prep answers `preps` in turn (DH-1 joins, DH-5 conflicts at the given time; once they are used
// up DH-5 joins too), check and land pass. DH-1365: `conflicts` is the pump's read of the closed lanes, `verify` the tasks
// at VERIFY and `runs` the runs it starts with. DH-1384: `stages` overrides a task's stage (VERIFY by default), and a
// recheck run's check answers a passed proposal on code with no finding unless `proposals` gives its fields. DH-1862:
// `claims` ([task, actor] pairs) are each task's status claim; the brief lists one only below VERIFY, as the real brief does.
// DH-3149: `owes` is the failed check of a repaired merge of DH-5: once its run `owes.run`, or the first one checked, is
// recorded, the ledger holds DH-5 at REVIEW with the record, and the brief names the build. `land` is the pump's --land.
function conflictLanes(preps, { conflicts, verify = ['DH-1', 'DH-5'], runs = [], stages = {}, proposals = {}, builds = 0, claims = [], recorded = {}, owes, land = true } = {}) {
  const stage = (id) => stages[id] ?? 'VERIFY';
  const p = fake({ runs, recorded });
  let owed = null;
  const owe = (id) => {
    stages['DH-5'] = 'REVIEW';
    owed = { head: 'a'.repeat(40), check: 'changed', tests: ['test/app.test.mjs'], at: at(1), ...owes, run: id };
  };
  if (owes?.run) owe(owes.run);
  const heads = { 'DH-1': 'h1', 'DH-5': 'h5' };
  const claimOf = new Map(claims);
  Object.assign(p.io, {
    ...(conflicts && { conflicts: () => { p.calls.push('conflicts'); return conflicts(); } }),
    brief: () => ({
      settings: { pumpConfirm: { value: true, source: 'default' } }, decisions: [],
      claims: [...claimOf].filter(([task]) => !['VERIFY', 'ACCEPTANCE', 'DONE'].includes(stage(task))).map(([task, id]) => ({ task, actor: { id } })),
      next: owed && stages['DH-5'] === 'REVIEW' ? [{ id: 'DH-5', stage: 'REVIEW', action: `repair: hb run hornbook-task --task DH-5 --as ${claimOf.get('DH-5')}` }] : [],
    }),
    status: (id) => ({ stage: stage(id), condition: null, reviewedHead: heads[id], claim: claimOf.has(id) ? { actor: { id: claimOf.get(id) } } : null, repairOwed: id === 'DH-5' ? owed : null }),
    check(id) {
      p.calls.push(`check ${id}`);
      const workflow = runs.find((r) => r.id === id)?.workflow;
      recorded[id] = 'passed';
      if (owes && workflow === 'hornbook-conflict') owe(id);
      if (workflow !== 'hornbook-recheck') return { verdict: 'passed' };
      return { verdict: 'passed', proposal: { text: JSON.stringify({ run: id, subject: 'code', selected: [], newFindings: [], ...proposals[id] }), digest: `sha-${id}` } };
    },
    confirm(id, digest) { p.calls.push(`confirm ${id} ${digest}`); },
    verifying: () => verify.filter((id) => id !== 'DH-5' || !owed).map((id) => ({ id, condition: null })),
    lane(sub, tasks = []) {
      p.calls.push(`lane ${sub}`);
      if (sub === 'status') return { lane: null };
      if (sub === 'prep') {
        const steps = [{ task: 'DH-1', reviewedHead: heads['DH-1'] }];
        if (!tasks.includes('DH-5')) return { ok: true, steps, missing: [], conflicts: [], lines: [] };
        if (!preps.length) return { ok: true, steps: [...steps, { task: 'DH-5', reviewedHead: heads['DH-5'] }], missing: [], conflicts: [], lines: [] };
        return { ok: false, steps, missing: ['DH-5'], conflicts: [{ task: 'DH-5', files: ['app.mjs'], record: '/lanes/conflict-DH-5.md', at: preps.shift() }], lines: ['DH-5: left out: app.mjs conflicts with the lane'] };
      }
      if (sub === 'check') return { ok: true, lines: [] };
      if (sub === 'land') return { ok: true, tasks: ['DH-1'], integration: 'main', integrated: 'f'.repeat(40), lines: [] };
      throw new Error(`unknown lane command ${sub}`);
    },
  });
  const memo = { said: new Set(), tried: new Set() };
  const cycle = async () => {
    const result = await pumpCycle({ actor: ACTOR, builds, grooms: 0, land, io: p.io, memo, now: NOW, say: (line) => p.lines.push(line) });
    await result.landing;
  };
  const repairs = () => p.calls.filter((c) => c === 'start hornbook-conflict DH-5');
  const rechecks = () => p.calls.filter((c) => c === 'start hornbook-recheck DH-5');
  const built = () => p.calls.filter((c) => c === 'start hornbook-task DH-5');
  return { p, runs, heads, stages, claimOf, cycle, repairs, rechecks, built };
}

test('start: a task a landed lane left out with a conflict gets one hornbook-conflict run, and none more while it is live', async () => {
  const { p, cycle, repairs } = conflictLanes([at(20)]);
  await cycle();
  assert.deepEqual(p.calls.filter((c) => c.startsWith('lane ') && c !== 'lane status'), ['lane prep', 'lane check', 'lane land']);
  assert.equal(repairs().length, 1, p.lines.join('\n'));
  await cycle();
  await cycle();
  assert.equal(repairs().length, 1, p.lines.join('\n'));
});

test('failure: a failed repair run is named once and not started again; a later lane conflict of the task starts one new run', async () => {
  const { p, runs, heads, cycle, repairs } = conflictLanes([at(20), at(5)]);
  await cycle();
  assert.equal(repairs().length, 1);
  const repair = runs.find((r) => r.workflow === 'hornbook-conflict');
  Object.assign(repair, { status: 'failed', live: false });
  const before = p.needs().length;
  await cycle();
  await cycle();
  const named = p.needs().slice(before);
  assert.equal(named.length, 1, p.lines.join('\n'));
  assert.match(named[0], /DH-5/);
  assert.match(named[0], /hornbook-conflict/);
  assert.equal(repairs().length, 1, p.lines.join('\n'));
  // A new reviewed head lets DH-5 join the next lane, which records a new conflict after the failed run started.
  heads['DH-5'] = 'h5b';
  await cycle();
  assert.equal(repairs().length, 2, p.lines.join('\n'));
});

// DH-1365: a pump started again (a fresh memo) reads the conflicts of the closed lanes, for the tasks still at VERIFY;
// DH-1849: it reads them in every cycle, so a lane the coordinator lands is seen, and still starts one run per conflict.
test('restart: a conflict read from the closed lanes starts one hornbook-conflict run, and none for a task not at VERIFY', async () => {
  const { p, cycle, repairs } = conflictLanes([], { conflicts: () => [{ task: 'DH-5', at: at(20) }] });
  const reads = () => p.calls.filter((c) => c === 'conflicts').length;
  await cycle();
  const first = reads();
  await cycle();
  assert.equal(repairs().length, 1, p.lines.join('\n'));
  assert.ok(first >= 1 && reads() > first, `the closed lanes are read in every cycle (${first}, then ${reads()})`);

  const other = conflictLanes([], { conflicts: () => [{ task: 'DH-5', at: at(20) }], verify: ['DH-1'] });
  await other.cycle();
  assert.equal(other.repairs().length, 0, other.p.lines.join('\n'));
});

test('restart: a read of the closed lanes that throws is said once, starts nothing, and is tried again next cycle', async () => {
  let reads = 0;
  // No task at VERIFY, so no lane forms and the cycle calls the read once.
  const verify = [];
  const { p, cycle, repairs } = conflictLanes([], { verify, conflicts: () => { if (++reads === 1) throw new Error('disk gone'); return [{ task: 'DH-5', at: at(20) }]; } });
  await cycle();
  assert.equal(p.lines.length, 1, p.lines.join('\n'));
  assert.match(p.lines[0], /disk gone/);
  assert.equal(repairs().length, 0);
  verify.push('DH-5');
  await cycle();
  assert.equal(reads, 2, 'the next cycle reads the closed lanes again');
  assert.equal(repairs().length, 1, p.lines.join('\n'));
  assert.equal(p.lines.filter((l) => /disk gone/.test(l)).length, 1);
});

test('restart: a failed hornbook-conflict run started after the read conflict is named once and not started again', async () => {
  const failed = run('repair-1', 'conflict', 'DH-5', 'failed', 10);
  const { p, cycle, repairs } = conflictLanes([], { conflicts: () => [{ task: 'DH-5', at: at(20) }], runs: [failed] });
  await cycle();
  const named = p.needs();
  assert.equal(named.length, 1, p.lines.join('\n'));
  assert.match(named[0], /repair-1/);
  assert.match(named[0], /DH-5/);
  await cycle();
  assert.equal(p.needs().length, 1, p.lines.join('\n'));
  assert.equal(repairs().length, 0, p.lines.join('\n'));
});

test('record: a hornbook-conflict run that ended recently is checked once like the other recorded workflows', async () => {
  const p = fake({ runs: [run('repair-2', 'conflict', 'DH-5', 'completed', 30)] });
  await p.cycle(0, 0);
  await p.cycle(0, 0);
  assert.deepEqual(p.calls.filter((c) => c.startsWith('check ')), ['check repair-2']);
});

// DH-1384: the pump starts the code recheck of a repaired conflict's head and confirms a clean one under pumpConfirm.
const finish = (r) => Object.assign(r, { status: 'completed', live: false });

test('repaired: a completed hornbook-conflict run starts one code recheck of the task, built with --subject code, and a later cycle starts none', async () => {
  const { p, runs, cycle, rechecks } = conflictLanes([at(20)]);
  await cycle();
  finish(runs.find((r) => r.workflow === 'hornbook-conflict'));
  await cycle();
  await cycle();
  assert.equal(rechecks().length, 1, p.lines.join('\n'));
  const started = p.profiles.filter(([workflow]) => workflow === 'hornbook-recheck').map(([workflow, task, profile]) => startArgs(workflow, task, ACTOR, profile));
  assert.deepEqual(started, [['run', 'hornbook-recheck', '--task', 'DH-5', '--as', ACTOR, '--subject', 'code']]);
});

// DH-1789, DH-3149: a repaired merge that still fails a check is held at REVIEW by its record, and gets one build of the
// task, which fixes and reviews it, in place of the code recheck.
test('repaired for a build: a repaired merge that still fails a check starts one hornbook-task build that names the check, and no code recheck', async () => {
  const { p, runs, cycle, rechecks, built } = conflictLanes([at(20)], { builds: 1, owes: {}, claims: [['DH-5', ACTOR]] });
  await cycle();
  finish(runs.find((r) => r.workflow === 'hornbook-conflict'));
  await cycle();
  await cycle();
  assert.equal(built().length, 1, p.lines.join('\n'));
  const build = runs.find((r) => r.workflow === 'hornbook-task');
  assert.equal(p.lines.filter((l) => l.includes('DH-5') && l.includes('check changed') && l.includes(build.id)).length, 1, p.lines.join('\n'));
  // A build that ended without passing is the coordinator's, not a reason for a second one.
  finish(build);
  await cycle();
  await cycle();
  assert.equal(built().length, 1, p.lines.join('\n'));
  assert.equal(rechecks().length, 0, p.lines.join('\n'));
});

test('repaired for a build, also when a person started the repair: a pump without --land builds it once, after an older build too', async () => {
  const repair = () => run('repair-1', 'conflict', 'DH-5', 'completed', 20);
  for (const older of [[], [run('build-0', 'task', 'DH-5', 'completed', 60)]]) {
    const { p, cycle, rechecks, built } = conflictLanes([], { land: false, runs: [...older, repair()], recorded: { 'repair-1': 'passed', 'build-0': 'passed' }, builds: 1, owes: { run: 'repair-1' }, claims: [['DH-5', ACTOR]] });
    await cycle();
    await cycle();
    assert.equal(p.calls.includes('check repair-1'), false, 'the recorded run is not checked again');
    assert.equal(built().length, 1, p.lines.join('\n'));
    assert.equal(rechecks().length, 0, p.lines.join('\n'));
    assert.deepEqual(p.needs(), [], p.lines.join('\n'));
  }
  // A build place that another live build takes comes free, so nobody is asked; a pump without build places says once what is owed (DH-3161).
  for (const [builds, asked] of [[1, 0], [0, 1]]) {
    const full = conflictLanes([], { land: false, runs: [repair(), run('elsewhere', 'task', 'DH-7')], recorded: { 'repair-1': 'passed' }, builds, owes: { run: 'repair-1' }, claims: [['DH-5', ACTOR]] });
    await full.cycle();
    await full.cycle();
    assert.equal(full.built().length, 0, full.p.lines.join('\n'));
    assert.equal(full.p.needs().filter((l) => /^NEEDS COORDINATOR: DH-5 .*the check changed .*hb run hornbook-task --task DH-5/.test(l)).length, asked, full.p.lines.join('\n'));
    assert.equal(full.p.needs().length, asked);
  }
  // A pump that holds the claim but is neither coordinator nor PO of the task starts nothing, so it says what is owed.
  const other = conflictLanes([], { land: false, runs: [repair()], recorded: { 'repair-1': 'passed' }, builds: 0, owes: { run: 'repair-1' }, claims: [['DH-5', ACTOR]] });
  other.p.io.roles = () => ({ coordinator: 'claude:other', po: 'human:po' });
  await other.cycle();
  await other.cycle();
  assert.equal(other.built().length, 0);
  assert.equal(other.p.needs().filter((l) => /still fails the check changed .*hb run hornbook-task --task DH-5/.test(l)).length, 1, other.p.lines.join('\n'));
});

// DH-3161: the ledger's part (whether the merge still owes its build) is in test/next-step.test.mjs.
test('repaired for a build whose review found something: accepted findings get one more build, also while the merge still owes one; without them the coordinator is asked once', async () => {
  for (const [name, { settled, open }, builds, asked] of [
    ['stopped by its findings only, which were accepted', { settled: true, open: { owed: [{ finding: 'F1' }] } }, 2, 0],
    ['a check failed too, and the findings were accepted', { open: { owed: [{ finding: 'F1' }] } }, 2, 0],
    ['a check failed too, and the findings were rejected', { open: { owed: [] } }, 1, 1],
    ['a check failed too, and only a finding kept from an earlier holder is open', { open: { owed: [{ finding: 'F1', kept: true }] } }, 1, 1],
  ]) {
    const { p, runs, cycle, built } = conflictLanes([], { land: false, runs: [run('repair-1', 'conflict', 'DH-5', 'completed', 20)], recorded: { 'repair-1': 'passed' }, builds: 1, owes: { run: 'repair-1' }, claims: [['DH-5', ACTOR]] });
    await cycle();
    assert.equal(built().length, 1, `${name}: ${p.lines.join('\n')}`);
    finish(runs.find((r) => r.workflow === 'hornbook-task'));
    runs.push(run('weighed', 'adjudicate', 'DH-5', 'completed', 5));
    const status = p.io.status;
    p.io.status = (id) => ({ ...status(id), open, ...(settled && { repairOwed: null }) });
    for (let i = 0; i < 3; i++) {
      await cycle();
      for (const r of runs) if (r.live) finish(r);
    }
    assert.deepEqual([built().length, p.needs().filter((l) => l.includes('hb run hornbook-task --task DH-5')).length], [builds, asked + (builds > 1 ? 1 : 0)], `${name}: ${p.lines.join('\n')}`);
  }
});

test('repaired for a build that a person cancelled: a new pump starts none and asks once; one that hb released is started again', async () => {
  const world = (recorded, more = []) => conflictLanes([], { land: false, runs: [run('repair-1', 'conflict', 'DH-5', 'completed', 20), run('build-1', 'task', 'DH-5', 'cancelled', 10), ...more],
    recorded: { 'repair-1': 'passed', ...recorded }, builds: 1, owes: { run: 'repair-1', at: at(15) }, claims: [['DH-5', ACTOR]] });
  const cancelled = world({});
  await cancelled.cycle();
  await cancelled.cycle();
  assert.equal(cancelled.built().length, 0, cancelled.p.lines.join('\n'));
  assert.equal(cancelled.p.needs().length, 1, cancelled.p.lines.join('\n'));
  assert.match(cancelled.p.needs()[0], /DH-5 .*last build build-1 was cancelled.*hb run hornbook-task --task DH-5 --as/);
  // The interrupted line in the run journal is what hb writes when it releases a run (DH-1972).
  const freed = world({ 'build-1': 'interrupted' });
  await freed.cycle();
  await freed.cycle();
  assert.deepEqual([freed.built().length, freed.p.needs()], [1, []], freed.p.lines.join('\n'));
  // Findings accepted after the cancel are a new reason to build.
  const weighed = world({ weighed: 'passed' }, [run('weighed', 'adjudicate', 'DH-5', 'completed', 5)]);
  const status = weighed.p.io.status;
  weighed.p.io.status = (id) => ({ ...status(id), open: { owed: [{ finding: 'F1' }] } });
  await weighed.cycle();
  await weighed.cycle();
  assert.equal(weighed.built().length, 1, weighed.p.lines.join('\n'));
});

test('repaired for a build under the claim of another actor: one request names the check and the build command, and nothing starts', async () => {
  const other = conflictLanes([at(20)], { builds: 1, owes: {}, claims: [['DH-5', 'claude:other']] });
  await other.cycle();
  finish(other.runs.find((r) => r.workflow === 'hornbook-conflict'));
  await other.cycle();
  await other.cycle();
  assert.equal(other.built().length, 0, other.p.lines.join('\n'));
  assert.equal(other.rechecks().length, 0);
  const named = other.p.needs().filter((l) => l.includes('hb run hornbook-task --task DH-5'));
  assert.equal(named.length, 1, other.p.lines.join('\n'));
  assert.match(named[0], /still fails the check changed \(test files: test\/app\.test\.mjs\).* --as claude:other$/);
});

test('repaired without a failing check: a repair its supervisor recorded keeps its code recheck, and one whose record was refused gets none', async () => {
  const repair = () => run('repair-1', 'conflict', 'DH-5', 'completed', 20);
  const options = () => ({ conflicts: () => [{ task: 'DH-5', at: at(30) }], verify: ['DH-1'], stages: { 'DH-5': 'REVIEW' }, runs: [repair()], builds: 1, claims: [['DH-5', ACTOR]] });
  const clean = conflictLanes([], { ...options(), recorded: { 'repair-1': 'passed' } });
  await clean.cycle();
  await clean.cycle();
  assert.equal(clean.rechecks().length, 1, clean.p.lines.join('\n'));
  assert.equal(clean.built().length, 0, clean.p.lines.join('\n'));

  const refused = conflictLanes([], options());
  // The verdict line is written although the ledger refused the record, as hb run --check does it.
  refused.p.io.check = () => ({ verdict: 'passed', recorded: { task: 'DH-5', refused: 'unknown receipt type repair-owed' } });
  await refused.cycle();
  // As projectIo reads it: the run's own record says that its recording is unfinished (DH-3151).
  refused.p.io.recorded = () => new Map();
  await refused.cycle();
  assert.equal(refused.rechecks().length, 0, refused.p.lines.join('\n'));
  // A recheck that somebody ran after it is still confirmed.
  refused.runs.push(run('by-hand', 'recheck', 'DH-5', 'completed', 5));
  refused.p.io.check = (id) => (id === 'by-hand' ? { verdict: 'passed', proposal: { text: JSON.stringify({ run: id, subject: 'code', selected: [], newFindings: [] }), digest: 'sha-by-hand' } } : { verdict: 'passed', recorded: { refused: 'unknown receipt type repair-owed' } });
  await refused.cycle();
  assert.deepEqual(refused.p.calls.filter((c) => c.startsWith('confirm ')), ['confirm by-hand sha-by-hand'], refused.p.lines.join('\n'));
});

test('repaired, its record refused to the run\'s own supervisor: the pump checks the run again, asks after three refusals and starts its recheck only once a person recorded it', async () => {
  // What the supervisor left, read by the real projectIo: a verdict line, and a run record marked unfinished.
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'pump-repair-refused-'));
  try {
    const record = path.join(dir, 'run-record.json');
    fs.mkdirSync(statePath(dir, ''), { recursive: true });
    fs.writeFileSync(statePath(dir, 'runs.jsonl'), `${JSON.stringify({ run: 'repair-1', workflow: 'hornbook-conflict', verdict: 'passed', artifacts: dir })}\n`);
    fs.writeFileSync(record, JSON.stringify({ verdict: 'passed', unfinished: 'delivery or receipts refused' }));
    const { p, cycle, rechecks } = conflictLanes([], { conflicts: () => [{ task: 'DH-5', at: at(30) }], verify: ['DH-1'], stages: { 'DH-5': 'REVIEW' }, runs: [run('repair-1', 'conflict', 'DH-5', 'completed', 20)], builds: 1, claims: [['DH-5', ACTOR]] });
    let open = [];
    p.io.requests = (list) => { open = list.open.map((e) => e.key); };
    p.io.recorded = projectIo(dir, ACTOR).recorded;
    p.io.check = (id) => { p.calls.push(`check ${id}`); return { verdict: 'passed', recorded: { task: 'DH-5', refused: 'unknown receipt type repair-owed' } }; };
    for (let i = 0; i < 4; i++) await cycle();
    assert.equal(rechecks().length, 0, p.lines.join('\n'));
    assert.equal(p.calls.filter((c) => c === 'check repair-1').length, 3, p.lines.join('\n'));
    assert.equal(p.needs().filter((l) => l.includes('repair-1') && l.includes('unknown receipt type repair-owed')).length, 1, p.lines.join('\n'));
    // Recorded since, its verdict line counts.
    fs.writeFileSync(record, JSON.stringify({ verdict: 'passed' }));
    assert.equal(p.io.recorded().get('repair-1'), 'passed');
    assert.ok(open.includes('refused:repair-1'), open.join(' '));
    for (let i = 0; i < 2; i++) await cycle();
    assert.equal(rechecks().length, 1, p.lines.join('\n'));
    assert.ok(!open.includes('refused:repair-1'), open.join(' '));
  } finally { removeFolder(dir); }
});

// DH-3161: while the ledger does not know the outcome of a repair, nobody can tell whether its merge owes a build. Either
// its record is still being written (the record lock is held), or the ledger refused it.
const answers = (recorded) => (io) => { const { check } = io; io.check = () => ({ verdict: 'passed', recorded }); return () => { io.check = check; }; };
for (const [name, hold, cause] of [
  ['is still being recorded', (io) => { io.recording = () => ({ pid: 9, host: 'host' }); return () => { delete io.recording; }; }],
  ['was refused its record', answers({ refused: 'the ledger is busy' }), 'the ledger is busy'],
  // hb run --check then answers without a refused record, and io.recorded leaves the run out as its record is unfinished.
  ['was refused its delivery', answers({ task: 'DH-5', delivery: { outcome: 'refused', reason: 'DH-5 has no active claim' } }), 'DH-5 has no active claim'],
]) test(`repaired while the repair ${name}: no landing check and no review request for its task, and the pump goes on once it is recorded`, async () => {
  const repair = (minutes) => run('repair-1', 'conflict', 'DH-5', 'completed', minutes);
  const world = (options) => {
    const w = conflictLanes([], { builds: 1, claims: [['DH-5', ACTOR]], ...options });
    const { lane } = w.p.io, landed = [];
    w.p.io.lane = (sub, tasks) => { if (sub === 'prep') landed.push(tasks.join(' ')); return lane(sub, tasks); };
    return { ...w, landed, release: hold(w.p.io) };
  };
  const verify = world({ runs: [repair(20)] });
  await verify.cycle();
  verify.release();
  await verify.cycle();
  assert.deepEqual(verify.landed, ['DH-1', 'DH-1 DH-5'], verify.p.lines.join('\n'));
  // A repair of more than a day ago, or one that a later recheck followed, holds nothing back.
  for (const runs of [[repair(25 * 60)], [repair(20), run('recheck-1', 'recheck', 'DH-5', 'completed', 10)]]) {
    const old = world({ runs });
    await old.cycle();
    assert.deepEqual(old.landed, ['DH-1 DH-5'], old.p.lines.join('\n'));
  }

  const review = world({ conflicts: () => [{ task: 'DH-5', at: at(30) }], verify: ['DH-1'], stages: { 'DH-5': 'REVIEW' }, runs: [repair(20)] });
  const { brief } = review.p.io;
  review.p.io.brief = () => ({ ...brief(), next: [{ id: 'DH-5', stage: 'REVIEW', action: 'review: task branch head is not covered; run hb run hornbook-recheck --task DH-5 --subject code' }] });
  // After three refused checks a person is asked once, and records the run.
  for (let i = 0; i < (cause ? 4 : 1); i++) await review.cycle();
  assert.deepEqual([review.rechecks().length, review.p.needs().filter((l) => l.includes('hornbook-recheck'))], [0, []], review.p.lines.join('\n'));
  const asked = review.p.needs().filter((l) => l.includes('repair-1'));
  assert.equal(asked.length, cause ? 1 : 0, review.p.lines.join('\n'));
  if (cause) assert.ok(asked[0].includes('in 3 checks') && asked[0].includes(cause) && asked[0].includes('hb run --check repair-1'), asked[0]);
  review.release();
  if (cause) review.p.io.check('repair-1');
  await review.cycle();
  assert.equal(review.rechecks().length, 1, review.p.lines.join('\n'));
});

test('repaired, and the first check broke off after its verdict line: the pump checks the run a second time before its recheck starts', async () => {
  const { p, cycle, rechecks } = conflictLanes([], { conflicts: () => [{ task: 'DH-5', at: at(30) }], verify: ['DH-1'], stages: { 'DH-5': 'REVIEW' }, runs: [run('repair-1', 'conflict', 'DH-5', 'completed', 20)], builds: 1, claims: [['DH-5', ACTOR]] });
  const { check } = p.io;
  let first = true;
  p.io.check = (id) => {
    const out = check(id);
    if (!first || id !== 'repair-1') return out;
    first = false;
    return { status: null, verdict: null, problems: ['the check broke off'] };
  };
  await cycle();
  await cycle();
  assert.equal(p.calls.filter((c) => c === 'check repair-1').length, 2, p.lines.join('\n'));
  await cycle();
  assert.equal(rechecks().length, 1, p.lines.join('\n'));
});

test('restart: a recheck started after the repair ended keeps a fresh pump from starting another; one started before it does not', async () => {
  const repair = () => run('repair-1', 'conflict', 'DH-5', 'completed', 20);
  const conflicts = () => [{ task: 'DH-5', at: at(30) }];
  const after = conflictLanes([], { conflicts, runs: [repair(), run('recheck-1', 'recheck', 'DH-5', 'running', 10)] });
  await after.cycle();
  await after.cycle();
  assert.equal(after.rechecks().length, 0, after.p.lines.join('\n'));

  const before = conflictLanes([], { conflicts, runs: [repair(), run('recheck-0', 'recheck', 'DH-5', 'completed', 40)] });
  await before.cycle();
  await before.cycle();
  assert.equal(before.rechecks().length, 1, before.p.lines.join('\n'));
});

test('restart: a repaired task at REVIEW, its head not yet rechecked, still gets its code recheck from a fresh pump', async () => {
  const { p, cycle, rechecks } = conflictLanes([], { conflicts: () => [{ task: 'DH-5', at: at(30) }], verify: ['DH-1'], stages: { 'DH-5': 'REVIEW' }, runs: [run('repair-1', 'conflict', 'DH-5', 'completed', 20)] });
  await cycle();
  assert.equal(rechecks().length, 1, p.lines.join('\n'));
});

test('confirm: a recheck of the repaired head with no selected finding is confirmed by its digest, also one with a new blocker (DH-1865)', async () => {
  const flow = async (proposals) => {
    const lanes = conflictLanes([at(20)], { stages: { 'DH-5': 'REVIEW' }, proposals });
    await lanes.cycle();
    // The lane's own line that DH-5 was left out is not part of the repair's follow-up.
    const said = lanes.p.needs().length;
    finish(lanes.runs.find((r) => r.workflow === 'hornbook-conflict'));
    await lanes.cycle();
    const recheck = lanes.runs.find((r) => r.workflow === 'hornbook-recheck');
    assert.ok(recheck, `no recheck of the repaired head was started:\n${lanes.p.lines.join('\n')}`);
    finish(recheck);
    await lanes.cycle();
    await lanes.cycle();
    return { ...lanes, recheck: recheck.id, needs: () => lanes.p.needs().slice(said), confirms: () => lanes.p.calls.filter((c) => c.startsWith('confirm ')) };
  };
  const clean = await flow({});
  assert.deepEqual(clean.confirms(), [`confirm ${clean.recheck} sha-${clean.recheck}`], clean.p.lines.join('\n'));
  assert.deepEqual(clean.needs(), []);

  const found = await flow({ 'new-run-2': { newFindings: [{ id: 'N1', severity: 'blocker', text: 'the merge drops a check' }] } });
  assert.equal(found.recheck, 'new-run-2');
  assert.deepEqual(found.confirms(), ['confirm new-run-2 sha-new-run-2'], found.p.lines.join('\n'));
  assert.deepEqual(found.needs(), [], found.p.lines.join('\n'));
});

test('restart: a recheck of the repaired head already confirmed (the task is back at VERIFY) is not confirmed again', async () => {
  const runs = [run('repair-1', 'conflict', 'DH-5', 'completed', 20), run('recheck-1', 'recheck', 'DH-5', 'completed', 10)];
  const { p, cycle, rechecks } = conflictLanes([], { conflicts: () => [{ task: 'DH-5', at: at(30) }], runs });
  await cycle();
  await cycle();
  assert.deepEqual(p.calls.filter((c) => c.startsWith('confirm ')), []);
  assert.equal(rechecks().length, 0);
  assert.deepEqual(p.needs(), [], p.lines.join('\n'));
});

// DH-1382: under --land and pumpConfirm the pump reads each po-approval task's status after the brief. A task the PO
// approved between the two reads is READY there and needs nothing; one still at REFINING keeps its NEEDS line.
async function approvalCycle(stages) {
  const decisions = Object.keys(stages).map((task) => ({ task, kind: 'po-approval', text: 'no PO approval for the current version' }));
  const p = fake({ brief: { decisions, settings: { pumpConfirm: { value: true, source: 'stored' } } }, stages });
  Object.assign(p.io, {
    ready: (id) => { p.calls.push(`ready ${id}`); },
    verifying: () => [],
    lane: async (sub) => { if (sub === 'status') return { lane: null }; throw new Error(`unexpected lane ${sub}`); },
  });
  const memo = { said: new Set(), tried: new Set() };
  const result = await pumpCycle({ actor: ACTOR, builds: 0, grooms: 0, land: true, io: p.io, memo, now: NOW, say: (line) => p.lines.push(line) });
  await result.landing;
  return p;
}

test('approval: a task the PO approved after the brief read is READY at the status read, so the pump records nothing and says nothing of it', async () => {
  const p = await approvalCycle({ 'DH-60': { stage: 'READY', gates: [{ into: 'READY', ok: true, reasons: [] }] } });
  assert.deepEqual(p.needs().filter((l) => l.includes('DH-60')), [], p.lines.join('\n'));
  assert.deepEqual(p.calls.filter((c) => c.startsWith('ready')), []);
});

test('approval: a REFINING task whose READY gate lists two reasons keeps its NEEDS line with both reasons', async () => {
  const reasons = ['field environment is empty', 'no PO approval for the current version'];
  const p = await approvalCycle({ 'DH-61': { gates: [{ into: 'READY', ok: false, reasons }] } });
  assert.deepEqual(p.needs(), [`NEEDS COORDINATOR: approve READY for DH-61: hb task ready DH-61 --channel "<approval>" --as <po> (not approved by the pump: its READY gate needs more: ${reasons.join('; ')})`]);
  assert.deepEqual(p.calls.filter((c) => c.startsWith('ready')), []);
});

// DH-1705: a claim of the pump whose accepted findings are owed repair evidence, and the adjudication that accepted them.
const REPAIR = `repair: hb run hornbook-task --task DH-90 --as ${ACTOR}`;
const repairFake = ({ runs = [run('build', 'task', 'DH-90', 'completed', 60), run('adj', 'adjudicate', 'DH-90', 'completed', 30)], claim = {}, starts } = {}) => fake({
  runs, starts, recorded: Object.fromEntries(runs.map((r) => [r.id, 'passed'])),
  brief: { claims: [{ task: 'DH-90', actor: { id: ACTOR }, since: at(90), lastActivity: at(1), ...claim }], next: [{ id: 'DH-90', stage: 'REVIEW', action: REPAIR }] },
});

test('an accepted finding owed repair evidence gets one repair build, with no NEEDS COORDINATOR line', async () => {
  const p = repairFake();
  await p.cycle(3, 0);
  assert.deepEqual(p.calls, ['start hornbook-task DH-90']);
  assert.deepEqual(p.lines, ['repair build of DH-90 started: run new-run-1']);
  // The repair build runs now, so the next cycle starts nothing and says nothing.
  await p.cycle(3, 0);
  assert.deepEqual(p.calls, ['start hornbook-task DH-90']);
  assert.deepEqual(p.needs(), []);
});

test('a repair build is left to the coordinator, with the repair line, unless every condition holds', async () => {
  const line = (build) => `NEEDS COORDINATOR: DH-90 is REVIEW${build ? ` and its last build ${build}` : ''}: ${REPAIR}`;
  const cases = {
    'a build since the adjudication': [{ runs: [run('adj', 'adjudicate', 'DH-90', 'completed', 30), run('fix', 'task', 'DH-90', 'completed', 20)] }, 3, line('fix ended passed')],
    'no adjudication on record': [{ runs: [run('build', 'task', 'DH-90', 'completed', 60)] }, 3, line('build ended passed')],
    'no build place': [{}, 0, line('build ended passed')],
    'another actor\'s claim': [{ claim: { actor: { id: 'codex:w1' } } }, 3, line('build ended passed')],
  };
  for (const [name, [given, builds, expected]] of Object.entries(cases)) {
    const p = repairFake(given);
    await p.cycle(builds, 0);
    assert.deepEqual(p.calls, [], name);
    assert.deepEqual(p.needs(), [expected], name);
  }
  // A start that fails is named once and not tried again by the same pump.
  const p = repairFake({ starts: { 'hornbook-task DH-90': { error: 'branch refused' } } });
  await p.cycle(3, 0);
  await p.cycle(3, 0);
  assert.deepEqual(p.calls, ['start hornbook-task DH-90']);
  assert.deepEqual(p.needs(), ['NEEDS COORDINATOR: the repair build of DH-90 did not start: branch refused', line('build ended passed')]);
});
