// DH-2999: with pump.landAfterYes, hb pump --land prepares and checks a landing while its tasks still wait for their
// coordinator's yes, and lands it once each has one. Which step an early landing takes is one pure decision, tested as a
// table; the pump's cycles run on fakes with an injected clock; the landing step's hard stop, the texts a person reads and
// the end of a running check use real throwaway repositories.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { brief, briefText } from '../src/brief.mjs';
import { closedLanes, laneCheck, laneIdentity, laneLand, lanePrep, laneRefresh, laneSplit, laneStatus } from '../src/lane.mjs';
import * as gather from '../src/pump-gather.mjs';
import { projectIo, pump, pumpCycle } from '../src/pump.mjs';
import { report } from '../src/report.mjs';
import { processStart } from '../src/retrospect.mjs';
import { readWaiting } from '../src/waiting.mjs';
import { lockDirectory, slotName, takenSlots } from '../components/backlog/lib/heavy-checks.mjs';
import { commitOnTaskBranch, git, run, task, tmp, writeJsonFile } from './backlog-helpers.mjs';
import { fixture as oneTask, useArchon } from './integrate-helpers.mjs';
import { COORD, checksRun, fixture, message, originMain } from './lane-fixture.mjs';
import { stillRuns } from './started-pid.mjs';

process.env.HB_FETCH_WINDOW = '0';
delete process.env.HB_INTEGRATION_BRANCH; // a workflow step sets it, a pump has none

const MINUTE = 60000;
const NOW = Date.parse('2026-12-20T12:00:00Z');
const at = (minutes) => new Date(NOW + minutes * MINUTE).toISOString();
const head = (id, n = 0) => `${id.slice(3)}${n}`.padEnd(40, 'a');

// ---- the decision --------------------------------------------------------------------------------------------------

const row = (id, over = {}) => ({ id, stage: 'VERIFY', condition: null, priority: 'medium', dependencies: [], children: [], coordinator: COORD, stageSince: at(-5), reviewedHead: head(id), landYes: null, ...over });
const DOUBT = 'a measurement raised a doubt';
const agreedAt = (id, minutes = 0) => ({ landYes: { commit: head(id), by: COORD, at: at(minutes) } });

test('the state of the tasks decides whether an early landing starts, stays, lands or is given up', () => {
  const two = [row('DH-1'), row('DH-2')], member = (id) => ({ task: id, reviewedHead: head(id) });
  const early = [member('DH-1'), member('DH-2')], ready = [{ id: 'DH-2', at: at(0) }], wait = { tasks: ['DH-2'] };
  const both = [row('DH-1', agreedAt('DH-1')), row('DH-2', agreedAt('DH-2'))];
  const table = [
    ['two reviewed tasks lack only their yes', { unread: ['DH-1', 'DH-2'], verifying: two }, 'start'],
    ['nothing lacks a yes', { unread: [], verifying: [] }, 'none'],
    ['an agreed task is ready', { unread: ['DH-1'], ready, verifying: two }, 'none'],
    ['an agreed task still waits for another', { unread: ['DH-1'], ready, wait, verifying: two }, 'none'],
    ['the last cycle starts none', { unread: ['DH-1'], last: true, verifying: two }, 'none'],
    ['no yes yet', { early, verifying: two }, 'keep'],
    ['one yes of two, inside its short wait', { early, ready, wait, verifying: [both[1], two[0]] }, 'keep'],
    ['one yes of two, its short wait over', { early, ready, verifying: [both[1], two[0]] }, 'drop'],
    ['both yeses', { early, ready, verifying: both }, 'land'],
    ['both yeses while another build is close', { early, ready, wait, verifying: both }, 'land'],
    ['both yeses on the last cycle', { early, ready, last: true, verifying: both }, 'land'],
    ['a yes missing on the last cycle', { early, last: true, verifying: two }, 'drop'],
    ['one task left VERIFY after both yeses', { early, ready, verifying: [both[0]] }, 'drop'],
    ['one task is paused after its yes', { early, ready, verifying: [both[0], { ...both[1], condition: 'PAUSED' }] }, 'drop'],
    ['one task has a new reviewed commit', { early, verifying: [two[0], row('DH-2', { reviewedHead: head('DH-2', 1) })] }, 'drop'],
  ];
  const decided = table.map(([name, facts]) => [name, gather.earlyStep?.({ early: null, ready: [], wait: null, last: false, ...facts }).do]);
  assert.deepEqual(decided, table.map(([name, , step]) => [name, step]));
});

// ---- the pump's cycles ---------------------------------------------------------------------------------------------

// The newest landing's check ran 20 minutes, so a ready task waits at most that long for a close one.
const OLD = { id: 'lane-old', steps: [{ task: 'DH-90' }], landedSteps: 1, outcome: 'landed', closed: at(-90), result: { records: [], timing: { runningAt: at(-120), finishedAt: at(-100) } } };

// A project whose lane keeps its state between commands as hb lane does. `apart`: tasks whose merge needs a recheck;
// `clash`: a task that conflicts with another one of its lane; `stuck`: tasks that conflict with main itself; `inMain`: tasks whose
// commit main already holds; `w.hold`: an early check runs until it is stopped; `w.refuseDrops`: how many drops are refused;
// `w.during`: called while a check runs; `w.refused`: called once when a landing is refused over a yes taken back (DH-3170);
// `w.refusals`: why the next landings are refused, one each; `w.unread`: how many reads of the task list fail (DH-3193);
// `w.folder`: the branch checked out in the main folder, whose head on origin is not main's; a row's `integration`: its own
// branch where that is not main; `w.ended`: the checks of another process that the pump had ended, which `w.endless` refuses.
function world({ rows = [row('DH-1'), row('DH-2')], apart = [], clash = {}, stuck = [], inMain = [], runs = [], open = [] } = {}) {
  const w = { rows, runs, open, main: 'c1'.padEnd(40, '0'), release: 'r1', closed: [OLD], lane: null, calls: [], lines: [], landed: [], started: [], hold: false, stopped: 0, fails: false, refuseDrops: 0, folder: 'main', ended: [], endless: false, n: 0, minute: 0 };
  const memo = { said: new Set(), tried: new Set() };
  const branchOf = (id) => w.rows.find((r) => r.id === id)?.integration ?? 'main', tip = (branch) => (branch === 'main' ? w.main : 'e'.repeat(40));
  const build = (all, marks) => {
    const integration = branchOf(all[0]), tasks = all.filter((id) => branchOf(id) === integration), others = all.filter((id) => !tasks.includes(id));
    const joined = tasks.filter((id) => !stuck.includes(id) && !(clash[id] && tasks.indexOf(clash[id]) >= 0 && tasks.indexOf(clash[id]) < tasks.indexOf(id)));
    const step = (id) => ({ task: id, base: tip(integration), merge: `${id}-merge`, reviewedHead: w.rows.find((r) => r.id === id).reviewedHead, samePatch: !apart.includes(id) });
    w.lane = { id: `lane-${++w.n}`, integration, base: tip(integration), ...marks, checks: 'not run on this head', release: null, conflicts: tasks.filter((id) => !joined.includes(id)).map((id) => ({ task: id, files: ['a.txt'], record: 'r.json', at: at(w.minute), ...(marks.beforeYes && { reviewedHead: w.rows.find((r) => r.id === id).reviewedHead }), ...(stuck.includes(id) && { withIntegration: true }) })),
      steps: joined.filter((id) => !inMain.includes(id)).map(step), contained: joined.filter((id) => inMain.includes(id)).map(step) };
    return { ok: true, lane: w.lane.id, integration, steps: w.lane.steps, contained: w.lane.contained, conflicts: w.lane.conflicts, otherBranch: others.map((id) => ({ task: id, integration: branchOf(id) })), waiting: [], carrying: [],
      lines: [...w.lane.conflicts.map((c) => `${c.task}: left out`), ...others.map((id) => `${id}: left out: it integrates into ${branchOf(id)}, not ${integration}`)] };
  };
  const close = (extra) => { w.closed = [...w.closed, { ...w.lane, closed: at(w.minute), ...(w.lane.release && { result: { records: [] } }), ...extra }]; w.lane = null; };
  const lane = {
    status: () => (w.lane ? { ...w.lane, lane: w.lane.id, pushed: w.lane.pushed ?? null, partial: null, recorded: null, checkedRelease: w.lane.release } : { lane: null, steps: [] }),
    prep(tasks, { beforeYes } = {}) {
      if (w.lane) throw new Error('a lane is open');
      if (w.refusesPrep) throw new Error(w.refusesPrep);
      return build(tasks, { preparedBy: 'pump', beforeYes: beforeYes === true });
    },
    async check(_, { signal } = {}) {
      const mine = w.lane;
      if (w.refusesCheck) throw new Error(w.refusesCheck);
      if (w.hold && mine.beforeYes) {
        mine.checks = 'checking';
        w.running?.();
        await new Promise((resolve, reject) => {
          w.finish = resolve;
          signal.addEventListener('abort', () => { w.stopped++; if (w.passesStopped) { resolve(); return; } mine.checks = 'interrupted'; reject(new Error('hb lane check ended by SIGTERM')); }, { once: true });
        });
      }
      w.during?.();
      Object.assign(mine, { checks: w.fails ? 'failed' : 'passed', release: w.release });
      return { ok: !w.fails, lines: w.fails ? ['not ok 1 - broken'] : [], suspects: [] };
    },
    refresh() {
      if (w.cannotRebuild) throw new Error("main moved by commits that change files of the lane's tasks");
      const { id, integration, base, steps, contained, preparedBy, beforeYes, conflicts } = w.lane;
      if (base === tip(integration)) return { ok: true, lane: id, integration, steps, contained, lines: ['nothing is refreshed'] };
      close({ outcome: 'dropped' });
      const prep = build(steps.map((s) => s.task), { preparedBy, beforeYes });
      if (beforeYes || preparedBy === 'pump') w.lane.conflicts = [...w.lane.conflicts, ...conflicts];
      return prep;
    },
    drop(_, { beforeYes } = {}) {
      if (w.refuseDrops && w.refuseDrops--) throw new Error("origin's main cannot be read");
      close({ outcome: 'dropped', ...(beforeYes && { droppedBy: 'pump' }) });
      return { ok: true, lines: [] };
    },
    land() {
      const { integration } = w.lane;
      if (w.refusesPush || w.lane.base !== tip(integration)) throw new Error(`origin's main is at ${w.main.slice(0, 12)}, the lane starts at ${w.lane.base.slice(0, 12)}; nothing is pushed or recorded.`);
      const held = [...w.lane.steps, ...w.lane.contained], ids = held.map((s) => s.task);
      // As the landing step: each task is still at VERIFY at the commit the lane merged, and an ordinary landing of the pump that holds a yes
      // taken back pushes nothing.
      for (const { task: id, reviewedHead } of held) {
        const r = w.rows.find((x) => x.id === id);
        if (r?.stage !== 'VERIFY') throw new Error(`${id} is at ${r?.stage ?? 'ACCEPTANCE'}, not VERIFY`);
        if (r.reviewedHead !== reviewedHead) throw new Error(`${id}: its reviewed head is now ${r.reviewedHead.slice(0, 12)}, the lane merged ${reviewedHead.slice(0, 12)}`);
      }
      const back = w.rows.filter((r) => ids.includes(r.id) && r.landYesTakenBack?.commit === r.reviewedHead);
      if (back.length && w.lane.preparedBy === 'pump' && !w.lane.beforeYes) {
        const why = new Error(`the yes was taken back for ${back.map((r) => `${r.id} (${r.landYesTakenBack.reason})`).join(', ')}; nothing is pushed`);
        w.refused?.();
        throw why;
      }
      if (w.refusals?.length) throw new Error(w.refusals.shift());
      w.landed.push(ids);
      w.rows = w.rows.filter((r) => !ids.includes(r.id));
      close({ outcome: 'landed', landedSteps: ids.length });
      if (integration === 'main') w.main = `${w.main.slice(0, 2)}${w.n}`.padEnd(40, 'f');
      return { ok: true, tasks: ids, integration, integrated: tip(integration), lines: [] };
    },
  };
  w.io = {
    max: () => 0, runs: () => w.runs, recorded: () => new Map(), refining: () => [], propose: () => ({ ids: [], free: 0 }), launches: () => ({ tasks: [], unnamed: [] }), holds: () => [],
    brief: () => ({ claims: [], next: [], delegations: [], settings: { pumpConfirm: { value: true, source: 'default' } }, decisions: [] }),
    roles: () => ({ coordinator: COORD, po: COORD, version: 'a'.repeat(64), material: 0 }),
    status: (id) => { const r = w.rows.find((x) => x.id === id); return { stage: r?.stage ?? 'ACCEPTANCE', condition: r?.condition ?? null, reviewedHead: r?.reviewedHead ?? null, gates: [], open: { task: [], code: [], owed: [] }, fastLane: null }; },
    start: (workflow, id) => { w.started.push(`${workflow} ${id}`); return { run: `run-${w.started.length}` }; },
    laneAsync: async (sub) => { w.started.push(`lane ${sub}`); return { ok: true, results: [], lines: [] }; },
    verifying: () => w.rows.filter((r) => r.stage === 'VERIFY'),
    // Each read gives rows of its own, as the real one.
    landingTasks: () => { if (w.unread && w.unread--) throw new Error('the ledger cannot be read'); return { verifying: w.rows.filter((r) => r.stage === 'VERIFY').map((r) => ({ ...r })), unfinished: [...w.rows, ...w.open] }; },
    requests: (list) => { w.requests = list.open; },
    // As closedLaneConflicts and openLaneConflicts read them: a dropped lane that held a task gives none.
    conflicts: () => w.closed.filter((l) => l.outcome === 'landed' || !l.steps.length).flatMap((l) => l.conflicts ?? []), openConflicts: () => w.lane?.conflicts ?? [],
    landings: () => w.closed, landAfterYes: () => true, activeRelease: () => w.release,
    // As the real one: without a branch it answers for the one checked out in the main folder.
    integrationHead: (branch = w.folder) => (branch === 'main' ? w.misread ?? w.main : tip(branch)),
    endCheck: async ({ pid }) => { if (w.endless) return false; w.ended.push(pid); w.lane.checks = 'interrupted'; return true; },
    async lane(sub, tasks = [], opts = {}) { if (sub !== 'status' && w.calls.push([sub, ...tasks].join(' ')) > 20) throw new Error('the pump repeats itself without end'); return lane[sub](tasks, opts); },
  };
  // One cycle at `minutes`; its landing may still run when it answers.
  w.begin = async (minutes, over = {}) => { w.minute = minutes; return { landing: (await pumpCycle({ actor: COORD, builds: 0, grooms: 0, land: true, io: w.io, memo, now: NOW + minutes * MINUTE, say: (l) => w.lines.push(l), ...over })).landing }; };
  w.cycle = async (minutes, over) => (await w.begin(minutes, over)).landing;
  w.yes = (id, minutes) => Object.assign(w.rows.find((r) => r.id === id), { landYesTakenBack: null, landYes: { commit: w.row(id).reviewedHead, by: COORD, at: at(minutes) } });
  w.row = (id) => w.rows.find((r) => r.id === id);
  w.back = (id, minutes, reason = DOUBT) => Object.assign(w.rows.find((r) => r.id === id), { landYes: null, landYesTakenBack: { commit: head(id), by: COORD, at: at(minutes), reason } });
  w.took = () => w.calls.splice(0);
  return w;
}
const text = (w) => w.lines.join('\n');
// A project whose early landing of DH-1 and DH-2 another pump prepared; `checking` is the record of its check, which runs.
const left = async (checking) => {
  const w = world();
  await w.io.lane('prep', ['DH-1', 'DH-2'], { beforeYes: true });
  Object.assign(w.lane, { checks: 'checking', checking: { head: 'DH-2-merge', pid: 77, at: at(-1), ...checking } });
  w.took();
  return w;
};
const MARKED = { early: true, release: 'r1', identity: 'linux:one' };

test('two reviewed tasks are checked before their yes, land once both have it, and are checked again only where main moved', async () => {
  for (const [folder, moved] of [['main', false], ['main', true], ['another pushed branch', false], ['another pushed branch', true]]) {
    const w = world();
    w.folder = folder;
    await w.cycle(0);
    assert.deepEqual(w.took(), ['prep DH-1 DH-2', 'check'], text(w));
    await w.cycle(1);
    w.yes('DH-1', 1);
    if (moved) {
      w.main = 'c9'.padEnd(40, '0');
      // Checked again at once, on the new main and without waiting for the yes that is still missing.
      await w.cycle(2);
      assert.deepEqual(w.took(), ['refresh', 'check']);
    }
    w.yes('DH-2', 3);
    await w.cycle(3);
    assert.deepEqual([w.took(), w.landed, w.lines.filter((l) => l.startsWith('landed ')).length], [['land'], [['DH-1', 'DH-2']], 1], text(w));
  }
});

test('a refresh that rebuilt nothing leaves the passed check standing', async () => {
  const w = world();
  await w.cycle(0);
  w.took();
  w.misread = 'c9'.padEnd(40, '0'); // the pump reads another main than the lane commands do
  for (const id of ['DH-1', 'DH-2']) w.yes(id, 1);
  await w.cycle(1);
  assert.deepEqual([w.took(), w.landed], [['refresh', 'land'], [['DH-1', 'DH-2']]], text(w));

  // A push refused as if main had moved is tried once more after such a refresh, then again in the next cycle.
  const again = world();
  await again.cycle(0);
  again.took();
  for (const id of ['DH-1', 'DH-2']) again.yes(id, 1);
  again.refusesPush = true;
  await again.cycle(1);
  assert.deepEqual([again.took(), again.landed], [['land', 'refresh', 'land'], []], text(again));
  again.refusesPush = false;
  await again.cycle(2);
  assert.deepEqual([again.took(), again.landed], [['land'], [['DH-1', 'DH-2']]], text(again));
});

test('a task whose commit main already holds falls out of a rebuilt early landing and lands with the next one', async () => {
  const w = world({ inMain: ['DH-2'] });
  await w.cycle(0);
  w.main = 'c9'.padEnd(40, '0');
  await w.cycle(1);
  assert.deepEqual(w.took(), ['prep DH-1 DH-2', 'check', 'refresh', 'check'], text(w));
  for (const id of ['DH-1', 'DH-2']) w.yes(id, 2);
  for (const minute of [2, 3]) await w.cycle(minute);
  assert.deepEqual([w.took(), w.landed], [['land', 'prep DH-2', 'check', 'land'], [['DH-1'], ['DH-2']]], text(w));
});

test('an early landing whose check the pump stopped is dropped again in later cycles until that works', async () => {
  const w = world();
  w.hold = true;
  const running = new Promise((resolve) => { w.running = resolve; });
  const { landing } = await w.begin(0);
  await Promise.race([running, landing]);
  w.took();
  Object.assign(w, { hold: false, refuseDrops: 4 });
  w.rows[1].stage = 'READY';
  for (const minute of [1, 2, 3, 4]) await w.cycle(minute);
  assert.equal(w.stopped, 1);
  assert.deepEqual([w.lane?.steps.map((s) => s.task), w.lane?.checks], [['DH-1'], 'passed'], text(w));
  assert.equal(w.lines.filter((l) => /hb lane drop was refused: .*this pump tries again/.test(l)).length, 1, text(w));
});

test('an early landing that cannot be rebuilt on the new main is prepared again, and a failed check is reported and its tasks held', async () => {
  const w = world();
  await w.cycle(0);
  Object.assign(w, { main: 'c9'.padEnd(40, '0'), cannotRebuild: true, fails: true });
  w.took();
  await w.cycle(1);
  assert.deepEqual(w.took(), ['refresh', 'drop', 'prep DH-1 DH-2', 'check', 'drop'], text(w));
  assert.match(text(w), /NEEDS COORDINATOR: the checks of the lane DH-1 DH-2 failed and the lane was dropped/);
  await w.cycle(2);
  assert.deepEqual(w.took(), []);

  // The same commits are not checked again where the first drop is refused, and the log still says what frees the tasks.
  const again = world();
  Object.assign(again, { fails: true, refuseDrops: 1 });
  for (const minute of [0, 1, 2, 3]) await again.cycle(minute);
  assert.deepEqual([again.took(), again.lane], [['prep DH-1 DH-2', 'check', 'drop', 'drop'], null], text(again));
  assert.match(text(again), /NEEDS COORDINATOR: the checks of the lane DH-1 DH-2 failed; nothing was pushed\. DH-1 DH-2 wait until .*reviewed head changes/);
  // So does a pump that finds the failed check of the pump before it.
  const found = await left(MARKED);
  Object.assign(found.lane, { checks: 'failed', failure: { suspects: ['DH-2'] }, checkLines: ['repair: DH-2 breaks a.test.mjs'] });
  await found.cycle(0);
  assert.deepEqual(found.took(), ['drop', 'prep DH-1', 'check'], text(found));
  assert.match(text(found), /failed; nothing was pushed\. DH-2 waits until its reviewed head changes; repair: DH-2 breaks/);
});

// DH-3151: a check can fail for a cause outside the task, which keeps its reviewed commit when that cause is repaired.
test('a new yes to the same commit has a landing whose check failed tried once more, and the request names the commands for it', async () => {
  const asked = (w) => w.lines.filter((l) => l.startsWith('NEEDS COORDINATOR: the checks of the lane'));
  const again = `hb task land-yes DH-1@${head('DH-1')} --as ${COORD}`, back = `hb task land-yes DH-1 --take-back --reason "<why>" --as ${COORD}`;
  for (const [what, agreed, needsYes] of [['a check after the yes', true, true], ['a check before the yes', false, true], ['pump.landAfterYes off', true, false]]) {
    const w = world({ rows: [row('DH-1', agreed ? agreedAt('DH-1', -1) : {})] });
    Object.assign(w, { fails: true }).io.landAfterYes = () => needsYes;
    await w.cycle(0);
    await w.cycle(1);
    assert.deepEqual([w.took(), asked(w).length], [['prep DH-1', 'check', 'drop'], 1], `${what}\n${text(w)}`);
    assert.deepEqual([asked(w)[0].includes(back), asked(w)[0].includes(again)], [agreed, true], `${what}\n${asked(w)[0]}`);
    w.yes('DH-1', 2);
    await w.cycle(2);
    assert.deepEqual([w.took(), asked(w).length], [['prep DH-1', 'check', 'drop'], 2], `${what}\n${text(w)}`);
    // The yes that was tried counts no second time, and neither does taking it back.
    w.fails = false;
    await w.cycle(3);
    w.rows[0].landYes = null;
    await w.cycle(4);
    assert.deepEqual(w.took(), [], `${what}\n${text(w)}`);
    w.yes('DH-1', 5);
    await w.cycle(5);
    assert.deepEqual([w.took(), w.landed], [['prep DH-1', 'check', 'land'], [['DH-1']]], `${what}\n${text(w)}`);
  }
  // A yes given while the check still runs is no new one after its failure.
  const during = world({ rows: [row('DH-1')] });
  Object.assign(during, { hold: true, fails: true });
  const running = new Promise((resolve) => { during.running = resolve; });
  const { landing } = await during.begin(0);
  await running;
  during.yes('DH-1', 0);
  during.finish();
  await landing;
  await during.cycle(1);
  assert.deepEqual(during.took(), ['prep DH-1', 'check', 'drop'], text(during));
  // One given while the failed landing could not be dropped yet is.
  const stuck = world({ rows: [row('DH-1')] });
  Object.assign(stuck, { fails: true, refuseDrops: 1 });
  await stuck.cycle(0);
  stuck.lane.failure = { suspects: [] };
  Object.assign(stuck, { fails: false }).yes('DH-1', 1);
  await stuck.cycle(1);
  assert.deepEqual([stuck.took(), stuck.landed], [['prep DH-1', 'check', 'drop', 'drop', 'prep DH-1', 'check', 'land'], [['DH-1']]], text(stuck));
});

// DH-3170: a yes taken back stops its own task and no other, and the pump frees itself of a landing that holds it.
test('without pump.landAfterYes a task whose yes was taken back is left out, asked for once with the command, and lands after a new yes or review', async () => {
  const agree = `hb task land-yes DH-1@${head('DH-1')} --as ${COORD}`;
  const asked = (w) => w.lines.filter((l) => l.startsWith('NEEDS COORDINATOR:') && l.includes(agree) && l.includes(DOUBT)).length;
  const settled = [
    ['a new yes', (w) => w.yes('DH-1', 3)],
    ['a review at a new commit', (w) => Object.assign(w.rows[0], { reviewedHead: head('DH-1', 1) })],
  ];
  for (const [name, settle] of settled) {
    const w = world();
    w.io.landAfterYes = () => false;
    w.back('DH-1', -1);
    // DH-1 was reviewed five minutes ago, and DH-2 does not wait for its yes.
    for (const minute of [0, 1, 2]) await w.cycle(minute);
    assert.deepEqual([w.took(), w.landed, asked(w)], [['prep DH-2', 'check', 'land'], [['DH-2']], 1], `${name}\n${text(w)}`);
    settle(w);
    await w.cycle(3);
    assert.deepEqual([w.took(), w.landed, asked(w)], [['prep DH-1', 'check', 'land'], [['DH-2'], ['DH-1']], 1], `${name}\n${text(w)}`);
  }
  // Each take-back is asked about once, also a second one for the same commit.
  const again = world({ rows: [row('DH-1')] });
  again.io.landAfterYes = () => false;
  for (const minute of [0, 1]) { again.back('DH-1', minute); for (const later of [0.1, 0.2]) await again.cycle(minute + later); }
  assert.deepEqual([again.took(), asked(again)], [[], 2], text(again));
});

test('a yes taken back while its landing is checked has the pump drop that landing and land the others, and one given again in time changes nothing', async () => {
  const dropped = (w) => w.lines.filter((l) => l.includes('dropped') && l.includes('DH-1') && l.includes(DOUBT)).length;
  for (const needsYes of [false, true]) {
    const start = () => {
      const w = world({ rows: ['DH-1', 'DH-2'].map((id) => row(id, agreedAt(id))) });
      w.io.landAfterYes = () => needsYes;
      return w;
    };
    const whole = ['prep DH-1 DH-2', 'check', 'land'], other = ['drop', 'prep DH-2', 'check', 'land'], what = `pump.landAfterYes ${needsYes}`;
    // Half an hour after the reviews no landing waits for a yes that is missing.
    const w = start();
    w.during = () => { w.during = null; w.back('DH-1', 30); };
    await w.cycle(30);
    assert.deepEqual([w.took(), w.landed, dropped(w)], [[...whole, ...other], [['DH-2']], 1], `${what}\n${text(w)}`);
    w.yes('DH-1', 31);
    await w.cycle(31);
    assert.deepEqual(w.landed, [['DH-2'], ['DH-1']], `${what}\n${text(w)}`);

    // A refused drop is tried again in the next cycle.
    const stuck = start();
    stuck.during = () => { stuck.during = null; stuck.back('DH-1', 30); };
    stuck.refuseDrops = 1;
    for (const minute of [30, 31]) await stuck.cycle(minute);
    assert.deepEqual([stuck.took(), stuck.landed, dropped(stuck)], [[...whole, 'drop', ...other], [['DH-2']], 1], `${what}\n${text(stuck)}`);
    assert.match(text(stuck), /hb lane drop was refused: .*this pump tries again/, what);

    // Given again before the check has ended, or just as the landing is refused: no second check.
    const inTime = start(), late = start();
    inTime.during = () => { inTime.back('DH-1', 30); inTime.yes('DH-1', 30.5); };
    late.during = () => late.back('DH-1', 30);
    late.refused = () => late.yes('DH-1', 30.5);
    for (const [v, calls] of [[inTime, whole], [late, [...whole, 'land']]]) {
      await v.cycle(30);
      assert.deepEqual([v.took(), v.landed], [calls, [['DH-1', 'DH-2']]], `${what}\n${text(v)}`);
    }

    // DH-3193: a task that moved on holds the others up no more than a yes taken back: sent back to be repaired, or reviewed
    // at a new commit, which lands at once or, with the setting, after its own yes.
    const on = (w, change) => { w.during = () => { w.during = null; change(w); }; return w; };
    const why = (w, words) => w.lines.filter((l) => l.includes('dropped') && l.includes(words)).length;
    const sentBack = on(start(), (v) => { v.back('DH-1', 30); v.row('DH-1').stage = 'IMPLEMENTING'; });
    await sentBack.cycle(30);
    assert.deepEqual([sentBack.took(), sentBack.landed, why(sentBack, 'DH-1 is no longer at VERIFY')], [[...whole, ...other], [['DH-2']], 1], `${what}\n${text(sentBack)}`);
    const anew = on(start(), (v) => Object.assign(v.row('DH-1'), { reviewedHead: head('DH-1', 1), landYes: null }));
    await anew.cycle(30);
    assert.deepEqual([anew.took(), anew.landed, why(anew, 'DH-1 has a new reviewed commit')], needsYes ? [[...whole, ...other], [['DH-2']], 1]
      : [[...whole, 'drop', ...whole], [['DH-1', 'DH-2']], 1], `${what}\n${text(anew)}`);
    if (needsYes) {
      anew.yes('DH-1', 31);
      await anew.cycle(31);
      assert.deepEqual(anew.landed, [['DH-2'], ['DH-1']], text(anew));
    }
    assert.equal(anew.closed.at(-1).steps.find((s) => s.task === 'DH-1').reviewedHead, head('DH-1', 1), what);
    // A task list older than the landing it is compared with ends no landing twice.
    const older = start(), read = older.io.landingTasks;
    older.io.landingTasks = () => { const facts = read(); Object.assign(facts.verifying[0], { reviewedHead: head('DH-1', 9), landYes: { ...facts.verifying[0].landYes, commit: head('DH-1', 9) } }); return facts; };
    older.refusals = Array(9).fill('the privacy check refused the lane');
    for (const minute of [30, 31]) await older.cycle(minute);
    assert.ok(older.calls.filter((c) => c === 'check').length <= 2, `${what}\n${text(older)}`);

    // A task left out for a task of the dropped landing is prepared with the next one, also after a failed check; one that
    // conflicts with main itself stays out and gets its one repair.
    const three = (over) => { const v = world({ rows: ['DH-1', 'DH-2', 'DH-3'].map((id) => row(id, agreedAt(id))), ...over }); v.io.landAfterYes = () => needsYes; return v; };
    const leftOut = (v) => v.requests.filter((r) => r.key.startsWith('land:left:')).flatMap((r) => r.tasks);
    const all = ['prep DH-1 DH-2 DH-3', 'check'];
    const line = on(three({ clash: { 'DH-3': 'DH-1' } }), (v) => v.back('DH-1', 30));
    await line.cycle(30);
    assert.deepEqual([line.took(), line.landed, leftOut(line)], [[...all, 'land', 'drop', 'prep DH-2 DH-3', 'check', 'land'], [['DH-2', 'DH-3']], []], `${what}\n${text(line)}`);
    const broken = three({ clash: { 'DH-3': 'DH-1' } });
    broken.fails = true;
    await broken.cycle(30);
    broken.fails = false;
    assert.deepEqual(leftOut(broken), [], what);
    await broken.cycle(31);
    assert.deepEqual([broken.took(), broken.landed], [[...all, 'drop', 'prep DH-3', 'check', 'land'], [['DH-3']]], `${what}\n${text(broken)}`);
    const withMain = on(three({ stuck: ['DH-3'] }), (v) => v.back('DH-1', 30));
    for (const minute of [30, 31, 32]) await withMain.cycle(minute);
    assert.deepEqual([withMain.took().filter((c) => c.includes('DH-3')), withMain.landed, withMain.started], [all.slice(0, 1), [['DH-2']], ['hornbook-conflict DH-3']], `${what}\n${text(withMain)}`);
    // No task joined: prepared once and repaired once, also once that repair has failed.
    const alone = world({ rows: [row('DH-3', agreedAt('DH-3'))], stuck: ['DH-3'] });
    alone.io.landAfterYes = () => needsYes;
    await alone.cycle(30);
    alone.runs = [{ id: 'run-1', workflow: 'hornbook-conflict', task: 'DH-3', status: 'failed', live: false, started: NOW + 30 * MINUTE, ended: NOW + 31 * MINUTE }];
    for (const minute of [32, 33]) await alone.cycle(minute);
    assert.deepEqual([alone.took(), alone.started], [['prep DH-3', 'drop'], ['hornbook-conflict DH-3']], `${what}\n${text(alone)}`);

    // Given again after the refusal and before the drop, the checked landing lands in the next cycle: after a task list that
    // could not be read, and after a refused drop. One refused for another reason, or
    // with a paused task, stays for its coordinator.
    const unread = start(), refusedDrop = start(), paused = start(), another = start();
    for (const v of [unread, refusedDrop, paused]) v.during = () => v.back('DH-1', 30);
    unread.refused = () => { unread.yes('DH-1', 30.5); unread.unread = 1; };
    refusedDrop.refuseDrops = paused.refuseDrops = 1;
    another.refusals = ['the privacy check refused the lane'];
    another.during = () => { another.unread = 1; };
    for (const v of [unread, refusedDrop, paused, another]) await v.cycle(30);
    for (const v of [refusedDrop, paused]) v.yes('DH-1', 30.5);
    paused.row('DH-2').condition = 'PAUSED';
    for (const v of [unread, refusedDrop, paused, another]) await v.cycle(31);
    assert.deepEqual([unread.took(), unread.landed], [[...whole, 'land'], [['DH-1', 'DH-2']]], `${what}\n${text(unread)}`);
    assert.deepEqual([refusedDrop.took(), refusedDrop.landed], [[...whole, 'drop', 'land'], [['DH-1', 'DH-2']]], `${what}\n${text(refusedDrop)}`);
    assert.deepEqual([paused.took(), paused.landed, paused.lane?.id], [[...whole, 'drop'], [], 'lane-1'], `${what}\n${text(paused)}`);
    assert.deepEqual([another.took(), another.landed, another.lane?.id], [whole, [], 'lane-1'], `${what}\n${text(another)}`);

    // Both attempts refused: the request names both reasons.
    const twice = start();
    twice.during = () => { twice.back('DH-1', 30); twice.yes('DH-1', 30.5); };
    twice.refusals = ['the privacy check refused the lane', 'origin refused the push'];
    await twice.cycle(30);
    const { text: asked } = twice.requests.find((r) => r.key.startsWith('land:land:'));
    for (const reason of ['the privacy check refused the lane', 'origin refused the push']) assert.ok(asked.includes(reason), `${what}: ${asked}`);
  }
});

test('a pump started again drops its own landing that holds a yes taken back once its check has ended, and leaves every other open lane', async () => {
  // What the pump before it left: a landing of both tasks, with `marks` on its lane.
  const found = async (needsYes, marks, back = true) => {
    const w = world({ rows: ['DH-1', 'DH-2'].map((id) => row(id, agreedAt(id))) });
    w.io.landAfterYes = () => needsYes;
    await w.io.lane('prep', ['DH-1', 'DH-2']);
    Object.assign(w.lane, { checks: 'passed', release: 'r1', ...marks });
    if (back) w.back('DH-1', 29);
    w.took();
    return w;
  };
  const own = ['drop', 'prep DH-2', 'check', 'land'];
  for (const needsYes of [false, true]) {
    for (const checks of ['passed', 'failed', 'interrupted']) {
      const w = await found(needsYes, { checks });
      await w.cycle(30);
      assert.deepEqual([w.took(), w.landed], [own, [['DH-2']]], `${needsYes} ${checks}\n${text(w)}`);
      assert.doesNotMatch(text(w), /never touches it/);
    }
    // While its check still runs it is waited for.
    const w = await found(needsYes, { checks: 'checking' });
    await w.cycle(30);
    assert.deepEqual([w.took(), w.lane?.checks], [[], 'checking'], text(w));
    // DH-3193: and the pump says so, for a task that moved on too. One whose check never began is dropped like the others.
    assert.match(text(w), /landing of DH-1 DH-2 cannot go on, because the yes was taken back for DH-1 .*drops it once its check has ended/);
    w.lane.checks = 'passed';
    await w.cycle(31);
    assert.deepEqual([w.took(), w.landed], [own, [['DH-2']]], text(w));
    assert.doesNotMatch(text(w), /never touches it/);
    for (const [moved, back] of [[() => {}, true], [(r) => { r.stage = 'IMPLEMENTING'; }, false]]) {
      const began = await found(needsYes, { checks: 'not run on this head' }, back);
      moved(began.row('DH-1'));
      await began.cycle(30);
      assert.deepEqual([began.took(), began.landed], [own, [['DH-2']]], text(began));
      assert.doesNotMatch(text(began), /never touches it/);
    }
    // Its task that conflicts with main gets the one repair and no second preparation; one reviewed since then joins the next.
    for (const [reviewed, landed, started] of [[-5, [['DH-2']], ['hornbook-conflict DH-3']], [5, [['DH-2', 'DH-3']], []]]) {
      const stuck = await found(needsYes, { conflicts: [{ task: 'DH-3', files: ['a.txt'], record: 'r.json', at: at(0), withIntegration: true }] });
      stuck.io.openConflicts = () => []; // read before that review
      stuck.rows.push(row('DH-3', { ...agreedAt('DH-3'), stageSince: at(reviewed) }));
      for (const minute of [30, 31]) await stuck.cycle(minute);
      assert.deepEqual([stuck.landed, stuck.started], [landed, started], text(stuck));
    }
    // Left alone, as today.
    for (const [name, marks, back] of [['prepared by hand', { preparedBy: null }, true], ['pushed already', { pushed: 'DH-2-merge' }, true], ['refused for another reason', {}, false], ['whose check never began', { checks: 'not run on this head' }, false]]) {
      const other = await found(needsYes, marks, back);
      await other.cycle(30);
      assert.deepEqual([other.took(), other.landed, other.lane?.id], [[], [], 'lane-1'], `${name}\n${text(other)}`);
      assert.match(text(other), /lane lane-1 \(DH-1 DH-2\) already exists and this pump never touches it/, name);
    }
  }
});

test('an early landing says that a refused check is tried again, and what an active release that knows no early landing needs', async () => {
  const table = [
    ['a refused check', { refusesCheck: 'no free place' }, /hb lane check of DH-1 DH-2 was refused: .*no free place.*this pump tries again in its next cycles/, /the lane stays for you/],
    ['a release without the option', { refusesPrep: "unknown option '--before-yes'" }, /hb upgrade installs a release that does; until then .* checked after their yes/, /unknown option/],
  ];
  for (const [name, over, says, not] of table) {
    const w = Object.assign(world(), over);
    await w.cycle(0);
    assert.match(text(w), says, name);
    assert.doesNotMatch(text(w), not, name);
  }
});

test('a reviewed task for another branch lands after its own yes, whatever happened to the early landing it could not join', async () => {
  const side = (id) => row(id, { integration: 'side' });
  const table = [
    ['the early landing is still open', [row('DH-1'), side('DH-2')], [['DH-2', 1]], [20], [['DH-2']]],
    ['the early landing has just landed', [row('DH-1'), side('DH-2')], [['DH-1', 1], ['DH-2', 2]], [1, 22], [['DH-1'], ['DH-2']]],
    ['it gave way to an ordinary landing of both branches', [row('DH-1'), side('DH-2'), row('DH-3')], [['DH-1', 1], ['DH-2', 1]], [20, 40, 60], [['DH-1'], ['DH-2']]],
  ];
  for (const [name, rows, yeses, minutes, landed] of table) {
    const w = world({ rows });
    await w.cycle(0);
    for (const [id, minute] of yeses) if (minute <= minutes[0]) w.yes(id, minute);
    for (const minute of minutes) {
      for (const [id, given] of yeses) if (given <= minute && w.rows.some((r) => r.id === id)) w.yes(id, given);
      await w.cycle(minute);
    }
    assert.deepEqual(w.landed, landed, `${name}\n${text(w)}`);
    assert.doesNotMatch(text(w), /NEEDS COORDINATOR: DH-2 could not join/, name);
  }
});

test('a task reviewed again after a conflict in an early landing is prepared at its new commit and gets no repair for the old one', async () => {
  // It conflicted with another task of the landing, or with main itself; the same conflict without a new review gets its repair.
  for (const [name, conflict] of [['with another task', () => ({ clash: { 'DH-2': 'DH-1' } })], ['with main', () => ({ stuck: ['DH-2'] })]]) {
    for (const reviewed of [true, false]) {
      const over = conflict(), w = world(over), other = `${name}, ${reviewed ? 'reviewed again' : 'still at its commit'}`;
      w.hold = true;
      const running = new Promise((resolve) => { w.running = resolve; });
      const { landing } = await w.begin(0);
      await Promise.race([running, landing]);
      if (reviewed) {
        Object.assign(w.rows[1], { reviewedHead: head('DH-2', 1) });
        if (over.stuck) over.stuck.length = 0;
      }
      w.yes('DH-1', 0);
      w.finish();
      await landing;
      w.hold = false;
      for (const minute of [1, 2]) await w.cycle(minute);
      if (reviewed) {
        w.rows[0].landYes = { commit: head('DH-2', 1), by: COORD, at: at(2) };
        await w.cycle(30);
      }
      assert.deepEqual([w.landed, w.started], [reviewed ? [['DH-1'], ['DH-2']] : [['DH-1']], reviewed ? [] : ['hornbook-conflict DH-2']], `${other}\n${text(w)}`);
    }
  }
});

test('the check a killed pump left running is ended for the reasons a pump stops its own, and is waited for without one', async () => {
  const agree = (w) => w.yes('DH-2', -30), both = (w) => { agree(w); w.yes('DH-1', -30); };
  const ended = [
    ['an agreed task can land without the other', agree, {}, ['drop', 'prep DH-2', 'check', 'land']],
    ['a task was sent back', (w) => { w.rows[1].stage = 'READY'; }, {}, ['drop', 'prep DH-1', 'check']],
    ['main moved', (w) => { w.main = 'c9'.padEnd(40, '0'); }, {}, ['refresh', 'check']],
    ['another release is active', (w) => { w.release = 'r2'; }, {}, ['check']],
    ['the last cycle with a yes missing', () => {}, { last: true }, ['drop']],
  ];
  const waited = [
    ['no reason', () => {}, MARKED],
    ['every task has its yes', both, MARKED],
    ['a person started it', agree, { identity: 'linux:one' }],
    ['the record has no mark', agree, {}],
    ['its process is not proven to be the recorded one', (w) => { agree(w); w.endless = true; }, MARKED],
  ];
  for (const [name, change, over, calls] of ended) {
    const w = await left(MARKED);
    change(w);
    await w.cycle(0, over);
    assert.deepEqual([w.ended, w.took()], [[77], calls], `${name}\n${text(w)}`);
  }
  for (const [name, change, checking] of waited) {
    const w = await left(checking);
    change(w);
    await w.cycle(0);
    assert.deepEqual([w.ended, w.took(), w.lane.checks], [[], [], 'checking'], `${name}\n${text(w)}`);
    // What it found counts: nothing is checked a second time.
    both(w);
    Object.assign(w.lane, { checks: 'passed', release: 'r1' });
    await w.cycle(1);
    assert.deepEqual([w.took(), w.landed], [['land'], [['DH-1', 'DH-2']]], `${name}\n${text(w)}`);
  }
});

test('a check that passes while the pump stops it for a moved branch leaves its cycle free, and one check of the new branch runs beside it', async () => {
  const w = world();
  Object.assign(w, { hold: true, passesStopped: true });
  let running = new Promise((resolve) => { w.running = resolve; });
  const first = await w.begin(0);
  await Promise.race([running, first.landing]);
  w.took();
  w.main = 'c9'.padEnd(40, '0');
  running = new Promise((resolve) => { w.running = resolve; });
  // The second check runs until the test ends it, so a cycle that waits for it has not ended one turn of the event loop later.
  let ended = false;
  const cycle = w.begin(1).then((r) => { ended = true; return r; });
  await Promise.race([running, cycle]);
  await new Promise((resolve) => { setImmediate(resolve); });
  const free = ended, runs = w.took();
  w.finish();
  await (await cycle).landing;
  assert.equal(free, true, `the cycle waits for the second check\n${text(w)}`);
  assert.deepEqual([runs, w.took(), w.stopped, w.lane.checks], [['refresh', 'check'], [], 1, 'passed'], text(w));

  // One that fails instead, stopped because its tasks left VERIFY: the landing is dropped once, and nobody is asked about it.
  const gone = world();
  Object.assign(gone, { hold: true, passesStopped: true, fails: true });
  running = new Promise((resolve) => { gone.running = resolve; });
  await gone.begin(0);
  await running;
  gone.took();
  gone.rows = [];
  await gone.cycle(1);
  assert.deepEqual([gone.took(), gone.stopped, gone.lane], [['drop'], 1, null], text(gone));
  assert.doesNotMatch(text(gone), /the checks of the lane .* failed/);
});

test('an agreed task starts to land alone in the first cycle after its ordinary short wait, wherever the early landing stands', async () => {
  const build = { id: 'run-9', workflow: 'hornbook-task', task: 'DH-9', subject: null, status: 'running', stale: false, live: true, step: 'review-r1', started: NOW, ended: 0 };
  const close = { runs: [build], open: [row('DH-9', { stage: 'REVIEW' })] };
  const positions = {
    'inside, its check passed': { w: world(close), agree: () => {} },
    'outside, its check still runs': { w: world({ ...close, rows: [row('DH-1')] }), hold: true, agree: (w) => w.rows.push(row('DH-2')) },
    'left out over a conflict': { w: world({ ...close, clash: { 'DH-2': 'DH-1' } }), agree: () => {} },
  };
  for (const [name, { w, hold, agree }] of Object.entries(positions)) {
    if (hold) Object.assign(w, { hold: true, folder: 'another pushed branch' }); // which stops no check of a landing for main
    const running = hold && new Promise((resolve) => { w.running = resolve; });
    const first = await w.begin(-10);
    await (hold ? Promise.race([running, first.landing]) : first.landing);
    assert.deepEqual(w.took(), [name.startsWith('outside') ? 'prep DH-1' : 'prep DH-1 DH-2', 'check'], `${name}\n${text(w)}`);
    agree(w);
    w.yes('DH-2', 0);
    for (const minute of [0, 19]) await (hold ? w.begin(minute) : w.cycle(minute));
    assert.deepEqual([w.took(), w.landed], [[], []], `${name}\n${text(w)}`);
    await w.cycle(20);
    assert.deepEqual([w.took(), w.landed, w.stopped], [['drop', 'prep DH-2', 'check', 'land'], [['DH-2']], hold ? 1 : 0], `${name}\n${text(w)}`);
  }
});

test('a task whose merge needs a recheck is prepared early once, starts no recheck and lands the ordinary way after its yes', async () => {
  const w = world({ apart: ['DH-1'] });
  for (const minute of [0, 1, 2]) await w.cycle(minute);
  assert.deepEqual([w.took(), w.started], [['prep DH-1 DH-2', 'drop', 'prep DH-2', 'check'], []], text(w));
  w.yes('DH-2', 3);
  await w.cycle(3);
  assert.deepEqual([w.took(), w.landed], [['land'], [['DH-2']]], text(w));
  w.yes('DH-1', 40);
  await w.cycle(40);
  assert.deepEqual(w.took().slice(0, 2), ['prep DH-1', 'check'], text(w));
  assert.deepEqual(w.started, ['lane recheck']);
});

test('a task that conflicts with main gets its repair once, also when the early landing that found it is dropped for a recheck at once', async () => {
  const w = world({ apart: ['DH-1'], stuck: ['DH-2'] });
  for (const minute of [0, 1, 2]) await w.cycle(minute);
  assert.deepEqual([w.took(), w.started], [['prep DH-1 DH-2', 'drop'], ['hornbook-conflict DH-2']], text(w));
});

test('after a drop by hand the pump prepares the same tasks early again only once main or a reviewed commit changed', async () => {
  for (const change of [(w) => { w.main = 'c9'.padEnd(40, '0'); }, (w) => { w.rows[0].reviewedHead = head('DH-1', 1); }]) {
    const w = world();
    await w.cycle(0);
    assert.deepEqual(w.took(), ['prep DH-1 DH-2', 'check'], text(w));
    await w.io.lane('drop');
    w.took();
    for (const minute of [1, 2]) await w.cycle(minute);
    assert.deepEqual(w.took(), [], text(w));
    change(w);
    await w.cycle(3);
    assert.deepEqual(w.took(), ['prep DH-1 DH-2', 'check'], text(w));
  }
});

test('the last cycle and a hand-over do not wait for a yes; the new pump checks the open early landing again and lands it after the yes', async () => {
  const w = world();
  const quiet = { io: w.io, builds: 0, grooms: 0, land: true, env: {}, lock: async () => async () => {}, say: (l) => w.lines.push(l), now: () => NOW, drift: () => ({ release: w.release, fingerprint: null }), reexec: async () => { throw new Error('no hand-over is due'); } };
  // The landing beside a cycle runs on fakes, so it has come to rest one turn of the event loop later.
  const rest = () => new Promise((resolve) => { setImmediate(resolve); });
  // The first pump prepares the early landing; another release becomes active while it sleeps.
  let handed = null;
  await pump('unused', COORD, { ...quiet, cycles: 5, sleep: async () => { await rest(); w.release = 'r2'; }, reexec: async (args) => { handed = args; } });
  // The end of the check starts the second cycle at once, and the third hands over.
  assert.equal(handed?.cycles, 3, text(w));
  assert.deepEqual([w.took(), w.landed, w.lane?.beforeYes], [['prep DH-1 DH-2', 'check'], [], true], text(w));
  // The new pump: checked under r2 before any yes, landed after both.
  let cycles = 0;
  await pump('unused', COORD, { ...quiet, cycles: 3, sleep: async () => {
    await rest();
    if (++cycles > 1) return;
    assert.deepEqual([w.took(), w.landed], [['check'], []], text(w));
    for (const id of ['DH-1', 'DH-2']) w.yes(id, 0);
  } });
  assert.deepEqual([w.took(), w.landed], [['land'], [['DH-1', 'DH-2']]], text(w));
  // On its last cycle a pump gives up an early landing that lacks a yes, and starts none.
  w.rows = [row('DH-3')];
  await pump('unused', COORD, { ...quiet, cycles: 2, sleep: rest });
  assert.deepEqual([w.took(), w.lane], [['prep DH-3', 'check', 'drop'], null], text(w));
  await pump('unused', COORD, { ...quiet, once: true });
  assert.deepEqual(w.took(), [], text(w));
});

// DH-3161: what stands after the command when more than one yes is missing.
const TOGETHER = 'give all of them at once, because a yes for only some can end this landing and repeat its check';

test("the pump's log says that the check runs, then that it has passed, and that only the yes is missing, with the tasks and the command", async () => {
  const w = world();
  w.hold = true;
  const running = new Promise((resolve) => { w.running = resolve; });
  const command = `hb task land-yes DH-1@${head('DH-1')} DH-2@${head('DH-2')} --as ${COORD}`;
  const said = (state) => w.lines.filter((l) => state.test(l) && l.includes(`only the yes is missing for DH-1 DH-2: ${command} (${TOGETHER})`)).length;
  const { landing } = await w.begin(0);
  await Promise.race([running, landing]);
  await w.begin(1);
  assert.deepEqual([said(/its check runs/), said(/checks have passed/)], [1, 0], text(w));
  w.finish();
  await landing;
  await w.cycle(2);
  assert.deepEqual([said(/its check runs/), said(/checks have passed/)], [1, 1], text(w));
});

// ---- the real landing step, its texts and a real running check -----------------------------------------------------

const headOf = (p, id) => git(p.remote, 'rev-parse', `refs/heads/hb/task/${id}`);
const yes = (p, ...ids) => { const r = run(p.project, ['land-yes', ...ids.map((id) => `${id}@${headOf(p, id)}`)], { as: COORD }); assert.equal(r.status, 0, r.stderr); };
const takeBack = (project, id) => { const r = run(project, ['land-yes', id, '--take-back', '--reason', DOUBT], { as: COORD }); assert.equal(r.status, 0, r.stderr); return r.stdout; };
const early = (p, ids) => {
  const prep = lanePrep(p.project, ids, { byPump: true, beforeYes: true });
  assert.equal(prep.ok, true, prep.lines.join('\n'));
  const check = laneCheck(p.project);
  assert.equal(check.ok, true, check.lines.join('\n'));
};
const land = (p) => laneLand(p.project, { actor: COORD });
// A pump whose landing works on a real project; `used` collects its lane commands.
const onReal = (real, { used = [], landAfterYes = true } = {}) => {
  const w = world({ rows: [] });
  Object.assign(w.io, { landAfterYes: () => landAfterYes, landings: real.landings, integrationHead: real.integrationHead, activeRelease: real.activeRelease, landingTasks: real.landingTasks, status: real.status, endCheck: real.endCheck,
    lane: (sub, ...rest) => { used.push(sub); return real.lane(sub, ...rest); } });
  return w;
};

test('hb lane land pushes no early landing while a yes is missing, names an older commit or was taken back, or a task was paused or sent back after it', () => {
  const p = fixture();
  // DH-1 has a yes to the commit that was reviewed first and is then reviewed again at a newer one.
  yes(p, 'DH-1');
  const base = task(p.project, ['status', 'DH-1', '--json']).batchBaseline;
  const newer = commitOnTaskBranch(p.project, 'DH-1', 'src/dh-1/DH-1.txt');
  git(p.project, 'checkout', '-q', 'main');
  task(p.project, ['record', 'DH-1', 'review', '--file', writeJsonFile(tmp(), 'r.json', { base, head: newer, findings: [] })], { as: 'claude:reviewer' });
  early(p, ['DH-1', 'DH-2']);
  const main = originMain(p);
  const refused = [];
  const attempt = () => { try { land(p); refused.push('landed'); } catch (e) { refused.push(e.message); } assert.equal(originMain(p), main, refused.at(-1)); };
  yes(p, 'DH-2');
  attempt(); // DH-1 has only the yes to the older commit
  yes(p, 'DH-1');
  takeBack(p.project, 'DH-1');
  attempt();
  yes(p, 'DH-1');
  task(p.project, ['pause', 'DH-2', '--reason', 'hold it'], { as: COORD });
  attempt();
  task(p.project, ['resume', 'DH-2', '--channel', 'chat: go on'], { as: 'human:robert' });
  task(p.project, ['reject', 'DH-2', '--to', 'IMPLEMENTING', '--reason', 'one more change', '--channel', 'chat: send it back'], { as: 'human:robert' });
  attempt();
  for (const [i, why] of [/DH-1 .*yes/, new RegExp(`DH-1 .*yes.*${DOUBT}`), /DH-2 is paused/, /DH-2 is at READY, not VERIFY/].entries()) assert.match(refused[i], why);
  // A lane rebuilt without the task that was sent back is still an early landing.
  laneSplit(p.project, ['DH-2']);
  assert.equal(laneStatus(p.project).beforeYes, true);
});

test('hb brief and hb lane status say that only the yes is missing, a landing by hand is refused beside it, and hb lane land pushes it after the yes', async () => {
  const p = fixture();
  early(p, ['DH-1', 'DH-2']);
  // Rebuilt on a main that moved, it is still an early landing.
  fs.writeFileSync(path.join(p.project, 'other.txt'), 'another integration landed\n');
  git(p.project, 'add', 'other.txt');
  git(p.project, 'commit', '-qm', 'another integration');
  git(p.project, 'push', '-q', 'origin', 'main');
  assert.equal(laneRefresh(p.project).ok, true);
  assert.equal(laneCheck(p.project).ok, true);
  const main = originMain(p);
  const status = () => laneStatus(p.project).lines.join('\n');
  const briefed = () => briefText(brief(p.project, { fetch: false, archon: { runs: () => ({ runs: [] }), get: () => ({}) }, as: COORD }));
  const command = (...ids) => `hb task land-yes ${ids.map((id) => `${id}@${headOf(p, id)}`).join(' ')} --as ${COORD}`;
  const both = new RegExp(`has passed and only the yes is missing for DH-1 DH-2: ${command('DH-1', 'DH-2')} \\(${TOGETHER}\\)`);
  for (const said of [status(), briefed()]) {
    assert.match(said, both);
    assert.doesNotMatch(said, /hb lane land/);
  }
  // hb report and the waiting list, which hb watch reads too, name the same tasks, and ask for no yes that is there.
  const elsewhere = async () => {
    const { needsYou } = await report(p.project, { runs: async () => ({ runs: [] }), balance: async () => null, ui: async () => null });
    return [needsYou.find((i) => i.outcome === 'Lane').result, readWaiting(p.project, { client: { runs: () => ({ runs: [] }), get: () => ({}) } }).items.find((i) => i.kind === 'lane').action];
  };
  const refusal = message(() => lanePrep(p.project, ['DH-1']));
  assert.match(refusal, /hb lane drop/);
  assert.equal(laneStatus(p.project).steps.length, 2);
  yes(p, 'DH-1');
  assert.match(status(), new RegExp(`only the yes is missing for DH-2: ${command('DH-2')}`));
  for (const said of [status(), briefed()]) assert.doesNotMatch(said, /all of them at once/);
  for (const said of await elsewhere()) assert.match(said, new RegExp(`only the yes is missing for DH-2: ${command('DH-2')}`));
  assert.match(message(() => land(p)), /DH-2 .*yes/);
  assert.equal(originMain(p), main);
  const spent = checksRun(p);
  yes(p, 'DH-2');
  assert.match(status(), /next: hb lane land --as/);
  for (const said of await elsewhere()) {
    assert.match(said, /hb lane land --as/);
    assert.doesNotMatch(said, /yes/);
  }
  assert.equal(land(p).ok, true);
  assert.notEqual(originMain(p), main);
  assert.equal(checksRun(p), spent);
});

test('a yes taken back stops the push of an ordinary pump landing until it is given again, without a second check', async (t) => {
  const p = fixture();
  yes(p, 'DH-1', 'DH-2');
  assert.equal(lanePrep(p.project, ['DH-1', 'DH-2'], { byPump: true }).ok, true);
  // The check reads no yes, so one taken back just before it stands for one taken back while it runs. The coordinator
  // works in a linked worktree, whose state folder knows no lane.
  const linked = path.join(p.root, 'linked');
  git(p.project, 'worktree', 'add', '-q', '--detach', linked);
  const answer = takeBack(linked, 'DH-1');
  assert.equal(laneCheck(p.project).ok, true);
  const main = originMain(p), next = () => laneStatus(p.project).lines.at(-1);
  const refusal = message(() => land(p));
  assert.equal(originMain(p), main);
  assert.match(refusal, new RegExp(`DH-1.*${DOUBT}`));
  assert.doesNotMatch(refusal, /DH-2@/);
  for (const said of [answer, refusal, next()]) {
    // DH-3170: what a running pump does by itself stands before the commands for the case that none runs.
    assert.match(said, /hb pump --land drops (?:this lane|lane \S+) .*by itself.*where no pump runs.*hb lane land --as.*hb lane drop/, said);
    assert.ok(said.includes(`hb task land-yes DH-1@${headOf(p, 'DH-1')} --as ${COORD}`), said);
    assert.match(said, /hb lane land --as/);
    assert.match(said, /hb lane drop/);
  }
  const spent = checksRun(p);
  yes(p, 'DH-1');
  assert.equal(next(), 'next: hb lane land --as <coordinator>');
  assert.equal(land(p).ok, true);
  assert.notEqual(originMain(p), main);
  assert.equal(checksRun(p), spent);

  // DH-3170: the same with a pump, without pump.landAfterYes: the second task lands, then the first after its new yes.
  const q = oneTask({ second: true, hostCheck: 'node -e 0' });
  useArchon(q);
  const w = onReal(projectIo(q.project, COORD), { landAfterYes: false });
  yes(q, 'DH-1', 'DH-2');
  const heads = ['DH-1', 'DH-2'].map((id) => headOf(q, id));
  const landed = () => heads.map((sha) => git(q.remote, 'branch', '--list', 'main', '--contains', sha) !== '');
  assert.equal(lanePrep(q.project, ['DH-1', 'DH-2'], { byPump: true }).ok, true);
  const said = [takeBack(q.project, 'DH-1').trim()];
  assert.equal(laneCheck(q.project).ok, true);
  said.push(laneStatus(q.project).lines.at(-1));
  await w.cycle(0);
  assert.deepEqual([landed(), laneStatus(q.project).lane], [[false, true], null], text(w));
  yes(q, 'DH-1');
  await w.cycle(1);
  assert.deepEqual([landed(), laneStatus(q.project).lane], [[true, true], null], text(w));

  // DH-3193: the same when the task is also sent back to be repaired while the check runs.
  const r = oneTask({ second: true, hostCheck: 'node -e 0' });
  useArchon(r);
  yes(r, 'DH-1', 'DH-2');
  const second = headOf(r, 'DH-2'), x = onReal(projectIo(r.project, COORD), { landAfterYes: false });
  const { lane } = x.io;
  let sent = false;
  x.io.lane = async (sub, ...rest) => {
    const answer = await lane(sub, ...rest);
    if (sub === 'check' && !sent) {
      sent = true;
      takeBack(r.project, 'DH-1');
      task(r.project, ['reject', 'DH-1', '--to', 'IMPLEMENTING', '--reason', 'one more change', '--channel', 'chat: send it back'], { as: 'human:robert' });
    }
    return answer;
  };
  await x.cycle(0);
  assert.deepEqual([sent, git(r.remote, 'branch', '--list', 'main', '--contains', second) !== '', laneStatus(r.project).lane], [true, true, null], text(x));
  for (const line of [...said, ...w.lines, ...x.lines]) t.diagnostic(line);
});

test('a lane prepared by hand lands although a yes was taken back, and the answer says so', () => {
  const p = fixture();
  yes(p, 'DH-1');
  assert.equal(lanePrep(p.project, ['DH-1', 'DH-2']).ok, true);
  assert.match(takeBack(p.project, 'DH-1'), /by hand/);
  assert.equal(laneCheck(p.project).ok, true);
  assert.equal(laneStatus(p.project).next, 'hb lane land --as <coordinator>');
  const main = originMain(p);
  assert.equal(land(p).ok, true);
  assert.notEqual(originMain(p), main);
});

const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
// Resolves once `ready()` holds; the wait for a real process has no clock of the test's own.
const until = (ready) => new Promise((resolve) => {
  const look = () => { if (ready()) { clearInterval(again); resolve(); } };
  // The process waited for keeps the test alive; a wait nobody needs any more does not.
  const again = setInterval(look, 100).unref();
  look();
});

test('a process is ended only while its recorded identity and a fresh reading are both there and equal', async () => {
  const { endLeftCheck } = await import('../src/left-check.mjs').catch(() => ({}));
  assert.equal(typeof endLeftCheck, 'function');
  // Alive and the leader of its own group, as the check of a killed pump is.
  const other = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1e6)'], { detached: true, stdio: 'ignore', windowsHide: true });
  try {
    const own = processStart(other.pid);
    const table = [
      ['another identity', `${own}0`],
      ['no recorded identity', undefined],
      ['an empty one', ''],
      ['one that cannot be read now', own, () => null],
      ['neither can be read', null, () => null],
    ];
    for (const [name, identity, read] of table) {
      assert.equal(await endLeftCheck({ pid: other.pid, identity }, read), false, name);
      assert.deepEqual([other.exitCode, other.signalCode, alive(other.pid)], [null, null, true], name);
    }
  } finally { other.kill('SIGKILL'); }
});

test('a task sent back while its early check runs ends every process of that check, frees its place and drops the landing', { timeout: 300_000 }, async () => { // only a safety net: 100 s on Windows
  const p = oneTask({ second: true, hostCheck: 'node -e "require(process.env.EARLY_CHECK)"' });
  const pids = path.join(p.root, 'pids'), passes = path.join(p.root, 'passes');
  fs.mkdirSync(pids);
  useArchon(p);
  Object.assign(process.env, { HB_HEAVY_CHECKS: '1', EARLY_CHECK: path.join(p.root, 'check.cjs') });
  // The check and a server it starts in a group of its own; both run until something ends them, or it passes at once.
  fs.writeFileSync(process.env.EARLY_CHECK, `const fs = require('fs'), path = require('path');
if (fs.existsSync(${JSON.stringify(passes)})) process.exit(0);
const dir = ${JSON.stringify(pids)};
const child = require('child_process').spawn(process.execPath, ['-e', 'setInterval(() => {}, 1e6)'], { detached: true, stdio: 'ignore' });
fs.writeFileSync(path.join(dir, String(child.pid)), '');
fs.writeFileSync(path.join(dir, String(process.pid)), '');
setInterval(() => {}, 1e6);
`);
  const real = projectIo(p.project, COORD);
  const used = [];
  // `killed`: a pump whose place `next` takes while the check of its early landing runs, as after a hard kill.
  const w = onReal(real, { used }), killed = onReal(real, { used }), next = onReal(real, { used });
  const started = () => fs.readdirSync(pids).map(Number);
  // A process of a check ran at the time of the file with its number.
  const runs = (pid) => stillRuns(pid, fs.statSync(path.join(pids, String(pid))).mtimeMs);
  const landings = [];
  // The place as Windows records it, without start times or custody.
  const asOnWindows = () => {
    const place = path.join(lockDirectory(), slotName(1)), { custody, ...held } = JSON.parse(fs.readFileSync(place, 'utf8'));
    writeJsonFile(path.dirname(place), path.basename(place), { ...held, version: 1, start: null, supervisor: { ...held.supervisor, start: null } });
  };
  try {
    landings.push((await killed.begin(0)).landing);
    await Promise.race([until(() => started().length === 2), landings[0]]);
    const orphans = started();
    assert.deepEqual([orphans.filter(alive).length, laneStatus(p.project).steps.map((s) => s.task)], [2, ['DH-1', 'DH-2']], text(killed));
    asOnWindows();
    // Without a reason the next pump leaves the check alone. Another pushed branch in the main folder is none: only the branch
    // the landing goes to counts.
    git(p.project, 'checkout', '-qb', 'side');
    git(p.project, 'commit', '-q', '--allow-empty', '-m', 'other work');
    git(p.project, 'push', '-q', 'origin', 'side');
    // A check it started by mistake would not end either, so a third process of a check ends the wait too.
    landings.push((await next.begin(0)).landing);
    await Promise.race([until(() => started().length > 2), landings[1]]);
    assert.deepEqual([started().filter(alive), laneStatus(p.project).checks], [orphans, 'checking'], text(next));
    git(p.project, 'checkout', '-q', 'main');
    yes(p, 'DH-2');
    fs.writeFileSync(passes, '');
    await next.cycle(1);
    assert.deepEqual([orphans.filter(runs), takenSlots()], [[], 0], text(next));
    const last = closedLanes(p.project).reduce((a, b) => (b.closed > a.closed ? b : a));
    assert.deepEqual([last.outcome, last.steps.map((s) => s.task)], ['landed', ['DH-2']], text(next));
    await Promise.all(landings.splice(0));
    fs.rmSync(passes);
    for (const pid of orphans) fs.rmSync(path.join(pids, String(pid)));

    landings.push((await w.begin(0)).landing);
    await Promise.race([until(() => started().length === 2), landings[0]]);
    assert.equal(started().length, 2, `the early check never ran: ${used.join(' ')}\n${text(w)}`);
    assert.equal(takenSlots(), 1);
    asOnWindows();
    // By hand, a person waits for the end of this check before making room.
    const { checking } = laneStatus(p.project);
    assert.match(message(() => lanePrep(p.project, ['DH-1'])), new RegExp(`${checking.at}.*hb lane drop`));
    task(p.project, ['reject', 'DH-1', '--to', 'IMPLEMENTING', '--reason', 'one more change', '--channel', 'chat: send it back'], { as: 'human:robert' });
    await w.cycle(1);
    assert.deepEqual([started().filter(runs), takenSlots(), laneStatus(p.project).lane], [[], 0, null], text(w));
    assert.equal(closedLanes(p.project).at(-1).outcome, 'dropped');
    assert.doesNotMatch(text(w), /hb lane check .* was refused|the checks of the lane .* failed/);
  } finally {
    // No further lane command starts; a check that was started again may not have written its pids yet.
    for (const pump of [killed, next, w]) pump.io.lane = () => { throw new Error('the test is over'); };
    const end = setInterval(() => { for (const pid of started()) if (runs(pid)) { try { process.kill(pid, 'SIGKILL'); } catch { /* it ended since the question */ } } }, 100);
    try { await Promise.all(landings); } finally { clearInterval(end); }
  }
});

const ordinary = (options = {}) => {
  const w = world({ rows: ['DH-1', 'DH-2'].map((id) => row(id, agreedAt(id))), ...options });
  w.io.landAfterYes = () => false;
  return w;
};

test('a yes given again cannot authorize merges added to a refused lane', async () => {
  for (const change of ['extend', 'replace', 'still withdrawn', 'during retry']) {
    const w = ordinary();
    w.during = () => w.back('DH-1', 30);
    w.refuseDrops = 1;
    await w.cycle(30);
    if (change !== 'still withdrawn') w.yes('DH-1', 31);
    const extend = () => {
      w.rows.push(row('DH-3', agreedAt('DH-3')));
      w.lane.steps = [...w.lane.steps, { task: 'DH-3', reviewedHead: head('DH-3'), merge: 'third' }];
    };
    if (change === 'replace') w.lane.steps[1].merge = 'another merge';
    else if (change === 'during retry') {
      const read = w.io.landingTasks, invoke = w.io.lane;
      w.io.landingTasks = () => { w.io.landingTasks = read; extend(); return read(); };
      w.io.lane = (sub, ids, opts) => {
        if (sub === 'land' && opts?.expectLane && opts.expectLane !== laneIdentity(w.lane)) throw new Error('the lane changed');
        return invoke(sub, ids, opts);
      };
    } else extend();
    await w.cycle(31);
    await w.cycle(32);
    assert.equal(w.lane?.steps.length, change === 'replace' ? 2 : 3, text(w));
    assert.deepEqual(w.landed, [], text(w));
    assert.ok(w.requests.some((r) => r.key === 'land:lane:lane-1'), text(w));
  }
});

test('a refreshed landing loses its yes during the second check and its left-out task gets another turn', async () => {
  for (const refuseDrops of [0, 1]) {
    const w = ordinary({ rows: ['DH-1', 'DH-2', 'DH-3'].map((id) => row(id, agreedAt(id))), clash: { 'DH-3': 'DH-1' } });
    w.refuseDrops = refuseDrops;
    w.during = () => {
      w.main = 'a'.repeat(40);
      w.during = () => { w.during = null; w.back('DH-1', 30); };
    };
    await w.cycle(30);
    assert.deepEqual(w.calls.slice(1, 7), ['check', 'land', 'refresh', 'check', 'land', 'drop'], text(w));
    if (refuseDrops) await w.cycle(31);
    assert.deepEqual(w.landed, [['DH-2', 'DH-3']], text(w));
  }
});

test('a refusal in a later cycle still names the first reason', async () => {
  const w = ordinary();
  w.refusals = ['first reason', 'later reason'];
  await w.cycle(30);
  w.yes('DH-1', 31);
  await w.cycle(31);
  assert.ok(w.requests.some((r) => /first reason.*later reason/.test(r.text)), text(w));
});

test('a lane due to be dropped loses the request to handle it by hand', async () => {
  const w = ordinary();
  await w.io.lane('prep', ['DH-1', 'DH-2']);
  w.lane.checks = 'passed';
  const asked = () => w.requests.some((r) => r.key.startsWith('land:lane:'));
  await w.cycle(30);
  assert.ok(asked(), text(w));
  w.back('DH-1', 31);
  w.lane.checks = 'checking';
  await w.cycle(31);
  assert.ok(!asked(), text(w));
});

test('an unreadable or pushed lane is never refreshed after a refusal, even if main moved', async () => {
  for (const pushed of [false, true]) {
    const w = ordinary(), lane = w.io.lane;
    w.refusesPush = true;
    w.io.lane = async (sub, ...args) => {
      if (sub === 'status' && w.lane) {
        if (!pushed) throw new Error('status unavailable');
        w.lane.pushed = w.main;
      }
      return lane(sub, ...args);
    };
    await w.cycle(30);
    assert.deepEqual(w.calls, ['prep DH-1 DH-2', 'check', 'land'], text(w));
    assert.ok(w.requests.some((r) => r.key.startsWith('land:land:')), text(w));
  }
});
