// DH-2999: with pump.landAfterYes, hb pump --land prepares and checks a landing while its tasks still wait for their
// coordinator's yes, and lands it once each has one. Which step an early landing takes is one pure decision, tested as a
// table; the pump's cycles run on fakes with an injected clock; the landing step's hard stop, the texts a person reads and
// the end of a running check use real throwaway repositories.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { brief, briefText } from '../src/brief.mjs';
import { closedLanes, laneCheck, laneLand, lanePrep, laneRefresh, laneSplit, laneStatus } from '../src/lane.mjs';
import * as gather from '../src/pump-gather.mjs';
import { projectIo, pump, pumpCycle } from '../src/pump.mjs';
import { lockDirectory, slotName, takenSlots } from '../components/backlog/lib/heavy-checks.mjs';
import { commitOnTaskBranch, git, run, task, tmp, writeJsonFile } from './backlog-helpers.mjs';
import { fixture as oneTask, useArchon } from './integrate-helpers.mjs';
import { COORD, checksRun, fixture, message, originMain } from './lane-fixture.mjs';

process.env.HB_FETCH_WINDOW = '0';
delete process.env.HB_INTEGRATION_BRANCH; // a workflow step sets it, a pump has none

const MINUTE = 60000;
const NOW = Date.parse('2026-12-20T12:00:00Z');
const at = (minutes) => new Date(NOW + minutes * MINUTE).toISOString();
const head = (id, n = 0) => `${id.slice(3)}${n}`.padEnd(40, 'a');

// ---- the decision --------------------------------------------------------------------------------------------------

const row = (id, over = {}) => ({ id, stage: 'VERIFY', condition: null, priority: 'medium', dependencies: [], children: [], coordinator: COORD, stageSince: at(-5), reviewedHead: head(id), landYes: null, ...over });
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
// `w.folder`: the branch checked out in the main folder, whose head on origin is not main's.
function world({ rows = [row('DH-1'), row('DH-2')], apart = [], clash = {}, stuck = [], inMain = [], runs = [], open = [] } = {}) {
  const w = { rows, runs, open, main: 'c1'.padEnd(40, '0'), release: 'r1', closed: [OLD], lane: null, calls: [], lines: [], landed: [], started: [], hold: false, stopped: 0, fails: false, refuseDrops: 0, folder: 'main', n: 0, minute: 0 };
  const memo = { said: new Set(), tried: new Set() };
  const build = (tasks, marks) => {
    const joined = tasks.filter((id) => !stuck.includes(id) && !(clash[id] && tasks.indexOf(clash[id]) >= 0 && tasks.indexOf(clash[id]) < tasks.indexOf(id)));
    const step = (id) => ({ task: id, base: w.main, merge: `${id}-merge`, reviewedHead: w.rows.find((r) => r.id === id).reviewedHead, samePatch: !apart.includes(id) });
    w.lane = { id: `lane-${++w.n}`, integration: 'main', base: w.main, ...marks, checks: 'not run on this head', release: null, conflicts: tasks.filter((id) => !joined.includes(id)).map((id) => ({ task: id, files: ['a.txt'], record: 'r.json', at: at(w.minute), ...(stuck.includes(id) && { withIntegration: true }) })),
      steps: joined.filter((id) => !inMain.includes(id)).map(step), contained: joined.filter((id) => inMain.includes(id)).map(step) };
    return { ok: true, lane: w.lane.id, integration: 'main', steps: w.lane.steps, contained: w.lane.contained, conflicts: w.lane.conflicts, waiting: [], carrying: [], lines: w.lane.conflicts.map((c) => `${c.task}: left out`) };
  };
  const close = (extra) => { w.closed = [...w.closed, { ...w.lane, closed: at(w.minute), ...(w.lane.release && { result: { records: [] } }), ...extra }]; w.lane = null; };
  const lane = {
    status: () => (w.lane ? { ...w.lane, lane: w.lane.id, pushed: null, partial: null, recorded: null, checkedRelease: w.lane.release } : { lane: null, steps: [] }),
    prep(tasks, { beforeYes } = {}) {
      if (w.lane) throw new Error('a lane is open');
      return build(tasks, { preparedBy: 'pump', beforeYes: beforeYes === true });
    },
    async check(_, { signal } = {}) {
      const mine = w.lane;
      if (w.hold && mine.beforeYes) {
        mine.checks = 'checking';
        w.running?.();
        await new Promise((resolve, reject) => {
          w.finish = resolve;
          signal.addEventListener('abort', () => { w.stopped++; mine.checks = 'interrupted'; reject(new Error('hb lane check ended by SIGTERM')); }, { once: true });
        });
      }
      Object.assign(mine, { checks: w.fails ? 'failed' : 'passed', release: w.release });
      return { ok: !w.fails, lines: w.fails ? ['not ok 1 - broken'] : [], suspects: [] };
    },
    refresh() {
      if (w.cannotRebuild) throw new Error("main moved by commits that change files of the lane's tasks");
      const { id, base, steps, contained, preparedBy, beforeYes } = w.lane;
      if (base === w.main) return { ok: true, lane: id, integration: 'main', steps, contained, lines: ['nothing is refreshed'] };
      close({ outcome: 'dropped' });
      return build(steps.map((s) => s.task), { preparedBy, beforeYes });
    },
    drop(_, { beforeYes } = {}) {
      if (w.refuseDrops && w.refuseDrops--) throw new Error("origin's main cannot be read");
      close({ outcome: 'dropped', ...(beforeYes && { droppedBy: 'pump' }) });
      return { ok: true, lines: [] };
    },
    land() {
      if (w.refusesPush || w.lane.base !== w.main) throw new Error(`origin's main is at ${w.main.slice(0, 12)}, the lane starts at ${w.lane.base.slice(0, 12)}; nothing is pushed or recorded.`);
      const ids = [...w.lane.steps, ...w.lane.contained].map((s) => s.task);
      w.landed.push(ids);
      w.rows = w.rows.filter((r) => !ids.includes(r.id));
      close({ outcome: 'landed', landedSteps: ids.length });
      w.main = `${w.main.slice(0, 2)}${w.n}`.padEnd(40, 'f');
      return { ok: true, tasks: ids, integration: 'main', integrated: w.main, lines: [] };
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
    landingTasks: () => ({ verifying: w.rows.filter((r) => r.stage === 'VERIFY'), unfinished: [...w.rows, ...w.open] }),
    // As closedLaneConflicts and openLaneConflicts read them: a dropped lane that held a task gives none.
    conflicts: () => w.closed.filter((l) => l.outcome === 'landed' || !l.steps.length).flatMap((l) => l.conflicts ?? []), openConflicts: () => w.lane?.conflicts ?? [],
    landings: () => w.closed, landAfterYes: () => true, activeRelease: () => w.release,
    // As the real one: without a branch it answers for the one checked out in the main folder.
    integrationHead: (branch = w.folder) => (branch === 'main' ? w.misread ?? w.main : 'e'.repeat(40)),
    async lane(sub, tasks = [], opts = {}) { if (sub !== 'status' && w.calls.push([sub, ...tasks].join(' ')) > 20) throw new Error('the pump repeats itself without end'); return lane[sub](tasks, opts); },
  };
  // One cycle at `minutes`; its landing may still run when it answers.
  w.begin = async (minutes, over = {}) => { w.minute = minutes; return { landing: (await pumpCycle({ actor: COORD, builds: 0, grooms: 0, land: true, io: w.io, memo, now: NOW + minutes * MINUTE, say: (l) => w.lines.push(l), ...over })).landing }; };
  w.cycle = async (minutes, over) => (await w.begin(minutes, over)).landing;
  w.yes = (id, minutes) => Object.assign(w.rows.find((r) => r.id === id), agreedAt(id, minutes));
  w.took = () => w.calls.splice(0);
  return w;
}
const text = (w) => w.lines.join('\n');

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
    if (hold) w.hold = true;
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

test("the pump's log says that the check runs, then that it has passed, and that only the yes is missing, with the tasks and the command", async () => {
  const w = world();
  w.hold = true;
  const running = new Promise((resolve) => { w.running = resolve; });
  const command = `hb task land-yes DH-1@${head('DH-1')} DH-2@${head('DH-2')} --as ${COORD}`;
  const said = (state) => w.lines.filter((l) => state.test(l) && l.includes(`only the yes is missing for DH-1 DH-2: ${command}`)).length;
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
const early = (p, ids) => {
  const prep = lanePrep(p.project, ids, { byPump: true, beforeYes: true });
  assert.equal(prep.ok, true, prep.lines.join('\n'));
  const check = laneCheck(p.project);
  assert.equal(check.ok, true, check.lines.join('\n'));
};
const land = (p) => laneLand(p.project, { actor: COORD });

test('hb lane land pushes no early landing while a yes is missing or names an older commit, or a task was paused or sent back after it', () => {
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
  task(p.project, ['pause', 'DH-2', '--reason', 'hold it'], { as: COORD });
  attempt();
  task(p.project, ['resume', 'DH-2', '--channel', 'chat: go on'], { as: 'human:robert' });
  task(p.project, ['reject', 'DH-2', '--to', 'IMPLEMENTING', '--reason', 'one more change', '--channel', 'chat: send it back'], { as: 'human:robert' });
  attempt();
  for (const [i, why] of [/DH-1 .*yes/, /DH-2 is paused/, /DH-2 is at READY, not VERIFY/].entries()) assert.match(refused[i], why);
  // A lane rebuilt without the task that was sent back is still an early landing.
  laneSplit(p.project, ['DH-2']);
  assert.equal(laneStatus(p.project).beforeYes, true);
});

test('hb brief and hb lane status say that only the yes is missing, a landing by hand is refused beside it, and hb lane land pushes it after the yes', () => {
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
  const both = new RegExp(`has passed and only the yes is missing for DH-1 DH-2: ${command('DH-1', 'DH-2')}`);
  for (const said of [status(), briefed()]) {
    assert.match(said, both);
    assert.doesNotMatch(said, /hb lane land/);
  }
  const refusal = message(() => lanePrep(p.project, ['DH-1']));
  assert.match(refusal, /hb lane drop/);
  assert.equal(laneStatus(p.project).steps.length, 2);
  yes(p, 'DH-1');
  assert.match(status(), new RegExp(`only the yes is missing for DH-2: ${command('DH-2')}`));
  assert.match(message(() => land(p)), /DH-2 .*yes/);
  assert.equal(originMain(p), main);
  const spent = checksRun(p);
  yes(p, 'DH-2');
  assert.match(status(), /next: hb lane land --as/);
  assert.equal(land(p).ok, true);
  assert.notEqual(originMain(p), main);
  assert.equal(checksRun(p), spent);
});

const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
// Resolves once `ready()` holds; the watch of a real process has no clock of the test's own.
const until = (dir, ready) => new Promise((resolve) => {
  const look = () => { if (ready()) { watcher.close(); clearInterval(again); resolve(); } };
  const watcher = fs.watch(dir, look), again = setInterval(look, 100); // a watch can miss a change
  // The watched process keeps the test alive; a watch nobody waits for any more does not.
  for (const x of [watcher, again]) x.unref();
  look();
});

test('a task sent back while its early check runs ends every process of that check, frees its place and drops the landing', async () => {
  const p = oneTask({ hostCheck: 'node -e "require(process.env.EARLY_CHECK)"' });
  const pids = path.join(p.root, 'pids');
  fs.mkdirSync(pids);
  useArchon(p);
  Object.assign(process.env, { HB_HEAVY_CHECKS: '1', EARLY_CHECK: path.join(p.root, 'check.cjs') });
  // The check and a server it starts in a group of its own; both run until something ends them.
  fs.writeFileSync(process.env.EARLY_CHECK, `const fs = require('fs'), path = require('path');
const dir = ${JSON.stringify(pids)};
const child = require('child_process').spawn(process.execPath, ['-e', 'setInterval(() => {}, 1e6)'], { detached: true, stdio: 'ignore' });
fs.writeFileSync(path.join(dir, String(child.pid)), '');
fs.writeFileSync(path.join(dir, String(process.pid)), '');
setInterval(() => {}, 1e6);
`);
  const w = world({ rows: [] });
  const real = projectIo(p.project, COORD);
  const used = [];
  Object.assign(w.io, { landAfterYes: () => true, landings: real.landings, integrationHead: real.integrationHead, activeRelease: real.activeRelease, landingTasks: real.landingTasks, status: real.status,
    lane: (sub, ...rest) => { used.push(sub); return real.lane(sub, ...rest); } });
  const started = () => fs.readdirSync(pids).map(Number);
  const landings = [];
  try {
    landings.push((await w.begin(0)).landing);
    await Promise.race([until(pids, () => started().length === 2), landings[0]]);
    assert.equal(started().length, 2, `the early check never ran: ${used.join(' ')}\n${text(w)}`);
    assert.equal(takenSlots(), 1);
    // Another pushed branch in the main folder says nothing about the landing's own branch, so the check goes on.
    git(p.project, 'checkout', '-qb', 'side');
    git(p.project, 'commit', '-q', '--allow-empty', '-m', 'other work');
    git(p.project, 'push', '-q', 'origin', 'side');
    const running = started();
    landings.push((await w.begin(0.5)).landing);
    assert.deepEqual(started().filter(alive), running, text(w));
    git(p.project, 'checkout', '-q', 'main');
    // The place as Windows records it, without start times or custody.
    const place = path.join(lockDirectory(), slotName(1)), { custody, ...held } = JSON.parse(fs.readFileSync(place, 'utf8'));
    writeJsonFile(path.dirname(place), path.basename(place), { ...held, version: 1, start: null, supervisor: { ...held.supervisor, start: null } });
    // By hand, a person waits for the end of this check before making room.
    const { checking } = laneStatus(p.project);
    assert.match(message(() => lanePrep(p.project, ['DH-1'])), new RegExp(`${checking.at}.*hb lane drop`));
    task(p.project, ['reject', 'DH-1', '--to', 'IMPLEMENTING', '--reason', 'one more change', '--channel', 'chat: send it back'], { as: 'human:robert' });
    await w.cycle(1);
    assert.deepEqual([started().filter(alive), takenSlots(), laneStatus(p.project).lane], [[], 0, null], text(w));
    assert.equal(closedLanes(p.project).at(-1).outcome, 'dropped');
    assert.doesNotMatch(text(w), /hb lane check .* was refused|the checks of the lane .* failed/);
  } finally {
    // No further lane command starts; a check that was started again may not have written its pids yet.
    w.io.lane = () => { throw new Error('the test is over'); };
    const end = setInterval(() => { for (const pid of started()) if (alive(pid)) process.kill(pid, 'SIGKILL'); }, 100);
    try { await Promise.all(landings); } finally { clearInterval(end); }
  }
});
