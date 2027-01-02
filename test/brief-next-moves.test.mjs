// DH-1759: hb brief leads with at most three Best next moves. The ranking runs on stubbed brief parts built on DH-1757's
// in-memory flow rows with an injected time; only the approval test builds a small real ledger, as brief-flow does.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import { flowFacts } from '../src/flow-pace.mjs';
import { nextMoves, rankMoves } from '../src/brief-moves.mjs';
import { brief, briefText } from '../src/brief.mjs';
import { laneStatus } from '../src/lane.mjs';
import { statePath } from '../src/names.mjs';
import { startWithPump } from '../src/start-models.mjs';
import { monitorStatus } from '../src/pump-monitor.mjs';
import { monitorDir } from '../src/pump-status.mjs';
import { advance, fixtures, git, makeReady, setup, snapshot, task, tmp, writeJsonFile } from './backlog-helpers.mjs';
import { DEAD_PID, installDeadPid } from './dead-pid.mjs';
import { privateRoute } from './private-route-fixture.mjs';
import { removeFolder } from './remove-folder.mjs';

process.env.HB_FETCH_WINDOW = '0';
after(installDeadPid());

const NOW = '2026-12-09T12:00:00.000Z';
const HOUR = 3600 * 1000;
const at = (hoursAgo) => new Date(Date.parse(NOW) - hoursAgo * HOUR).toISOString();

// DH-1757's bottleneck fixture: 50 tasks started and 20 landed in each of the three windows, with 70 at VERIFY.
function busy() {
  const out = [];
  for (let w = 0; w < 3; w++) {
    for (let i = 0; i < 50; i++) out.push({ task: `S-${w}-${i}`, type: 'claim', at: at(w * 24 + 1) });
    for (let i = 0; i < 20; i++) out.push({ task: `L-${w}-${i}`, type: 'verify', at: at(w * 24 + 2) });
  }
  return out;
}
const stages = (counts) => Object.entries(counts).flatMap(([stage, count]) => Array.from({ length: count }, (_, i) => ({ id: `${stage}-${i}`, stage })));
const BOTTLENECK = flowFacts(busy(), stages({ READY: 10, IMPLEMENTING: 12, REVIEW: 8, VERIFY: 70 }), NOW);
const CALM = flowFacts([], stages({ READY: 1 }), NOW);

// Tasks at VERIFY in ledger order: DH-1 medium, DH-2 high, DH-3 high, and a paused high one the lane skips.
const VERIFYING = [
  { id: 'DH-1', stage: 'VERIFY', priority: 'medium', ordinal: '1', condition: null, children: [] },
  { id: 'DH-2', stage: 'VERIFY', priority: 'high', ordinal: '2', condition: null, children: [] },
  { id: 'DH-3', stage: 'VERIFY', priority: 'high', ordinal: '3', condition: null, children: [] },
  { id: 'DH-4', stage: 'VERIFY', priority: 'high', ordinal: '4', condition: 'PAUSED', children: [] },
];
const run = (id, since) => ({ kind: 'run', run: `${id}-0000-0000`, workflow: 'hornbook-task', task: 'DH-9', status: 'completed', action: 'record', since });

// The parts of a brief that offer five moves: a landing batch, three runs to record and READY builds.
const FIVE = {
  flow: BOTTLENECK, tasks: VERIFYING, laneSetting: 2, lane: { lane: null, refused: [] },
  toRecord: [run('cccccccc', at(1)), run('aaaaaaaa', at(5)), run('bbbbbbbb', at(3))],
  backlog: { decisions: [], plan: { parallel: ['DH-7', 'DH-8'] }, claims: [] },
};

// A result whose other parts are unavailable, so briefText prints every heading without a project.
const stub = (extra) => ({
  you: { unavailable: 'stub' }, release: { unavailable: 'stub' }, implementGuidance: { unavailable: 'stub' },
  runs: { active: [], toRecord: [] }, staleBranches: [], backlog: { text: 'backlog' }, changed: { unavailable: 'stub' },
  spend: { unavailable: 'stub' }, rules: { unavailable: 'stub' }, goals: { unavailable: 'stub' }, ...extra,
});
// DH-3199: what the brief reads of a pump that waits to hand over after an update, as src/pump-handoff.mjs writes its status.
const HANDOFF = { unmet: 'release hornbook-0.0.2 on origin/main is not yet in this checkout', deadline: '2026-12-09T12:30:00.000Z' };
const waitingPump = (project, held = []) => monitorStatus(project, { now: Date.parse(NOW), limits: {}, io: {
  readStatus: () => ({ schema: 1, pid: 4242, phase: 'handoff-waiting', phaseAt: NOW, startedAt: at(1), lastCycleAt: NOW, builds: 2, grooms: 1, land: true, held, ...HANDOFF }),
  probe: async () => ({ pid: 4242 }), readInFlight: () => ({ runs: [], lane: [], unavailable: {} }) } });
const moveLine = (m, i) => `  ${i + 1}. ${m.action} (${m.reason}): ${m.command}`;

test('placement and cap: three numbered moves right after the you section, before release', () => {
  assert.equal(rankMoves(FIVE).length, 5);
  const moves = nextMoves(FIVE);
  const lines = briefText(stub({ nextMoves: moves }), NOW).split('\n');
  const start = lines.indexOf('Best next moves');
  assert.equal(lines[start - 2], 'you');
  assert.equal(lines[start - 1], 'unavailable: stub');
  const numbered = lines.slice(start + 1, start + 4);
  assert.deepEqual(numbered.map((l) => l.slice(0, 5)), ['  1. ', '  2. ', '  3. ']);
  for (const [i, m] of moves.entries()) {
    assert.ok(m.reason && numbered[i].includes(m.reason), `move ${i + 1} reason`);
    assert.match(m.command, /^hb /);
    assert.ok(numbered[i].endsWith(`: ${m.command}`), `move ${i + 1} command`);
  }
  assert.equal(lines[start + 4], 'release');
  // Runs wait oldest first, so the two oldest fill places 2 and 3.
  assert.deepEqual(moves.slice(1).map((m) => m.command), ['hb run --check aaaaaaaa-0000-0000 --as <you>', 'hb run --check bbbbbbbb-0000-0000 --as <you>']);
});

test('landing batch: pump.lane 2 takes the high-priority tasks at VERIFY in ledger order and names the rates', () => {
  const [first] = nextMoves({ flow: BOTTLENECK, tasks: VERIFYING, laneSetting: 2 });
  assert.equal(first.command, 'hb lane prep DH-2 DH-3');
  assert.match(first.reason, /started 50\/day/);
  assert.match(first.reason, /landed 20\/day/);
  // Without pump.lane the pump's default of 5 takes every task it may, the paused one skipped.
  assert.equal(nextMoves({ flow: BOTTLENECK, tasks: VERIFYING })[0].command, 'hb lane prep DH-2 DH-3 DH-1');
  // No bottleneck, no landing move.
  assert.deepEqual(nextMoves({ flow: CALM, tasks: VERIFYING, laneSetting: 2 }), []);
  // DH-3193: no move names a task whose yes to its reviewed commit was taken back, whatever the pump does; a yes to an earlier
  // commit says nothing about this one.
  const [now, before] = ['a', 'b'].map((c) => c.repeat(40)), took = (commit) => ({ landYesTakenBack: { commit, by: 'claude:coord', at: at(1), reason: 'a doubt' } });
  const doubted = VERIFYING.map((t) => ({ ...t, reviewedHead: now, ...(t.id === 'DH-2' && took(now)), ...(t.id === 'DH-3' && took(before)) }));
  for (const [state, settings] of [['stopped', null], ['idle', { land: false }], ['stalled', { land: true }], ['idle', { land: true }]]) for (const privateRoute of [false, true]) {
    const facts = { flow: BOTTLENECK, pump: { pump: { state }, settings }, privateRoute }, said = JSON.stringify(nextMoves({ ...facts, tasks: doubted }));
    assert.match(said, /hb lane prep DH-3 DH-1"/, `${state} ${privateRoute}`);
    assert.doesNotMatch(said, /DH-2/, `${state} ${privateRoute}`);
    assert.deepEqual(nextMoves({ ...facts, tasks: doubted.filter((t) => t.id === 'DH-2') }), [], `${state} ${privateRoute}`);
  }
});

test('a pump that waits to hand over after an update is said to wait, not to start the approved tasks (DH-3199)', async () => {
  const project = tmp();
  fs.mkdirSync(`${project}/.git`);
  const ready = (hoursAgo) => [{ id: 'DH-7', stage: 'READY', stageSince: at(hoursAgo), condition: null, children: [] }];
  const hold = { workflow: 'hornbook-task', route: 'claude/claude-opus', until: '2026-12-09T18:00:00.000Z' };
  // Also for a task that has waited two hours beside a held route, where the move is raised.
  for (const [hoursAgo, held] of [[1, []], [3, []], [3, [hold]]]) {
    const moves = rankMoves({ flow: CALM, tasks: ready(hoursAgo), pump: await waitingPump(project, held), as: 'claude:coord', backlog: { decisions: [], plan: { parallel: ['DH-7'] }, claims: [] } });
    assert.equal(moves.length, 1);
    const [{ action, reason, command }] = moves;
    assert.ok(reason.includes(HANDOFF.unmet) && reason.includes(HANDOFF.deadline), reason);
    assert.doesNotMatch(`${action} ${reason}`, /starts them itself|let the pump start|hb task next/);
    assert.equal(command, 'hb monitor status');
  }
});

test('empty: a result with nothing to do prints the one line Best next moves: none', () => {
  const moves = nextMoves({ flow: CALM, tasks: [], toRecord: [], backlog: { decisions: [], plan: { parallel: [] }, claims: [] } });
  assert.deepEqual(moves, []);
  const lines = briefText(stub({ nextMoves: moves }), NOW).split('\n');
  assert.equal(lines.filter((l) => l.startsWith('Best next moves')).length, 1);
  assert.equal(lines[lines.indexOf('Best next moves: none') + 1], 'release');
});

test('approval move and JSON: a groomed task waiting only for PO approval gets the command its next action gives', () => {
  const { project } = snapshot('brief next moves po approval', () => {
    const p = setup(1);
    const dir = tmp();
    task(p.project, ['record', 'DH-1', 'grill', '--file', writeJsonFile(dir, 'g.json', { findings: [{ id: 'F1', severity: 'blocker', text: 'tighten' }] })], { as: 'claude:reviewer', env: { HB_SESSION: 's-rev' } });
    const g = task(p.project, ['history', '--task', 'DH-1', '--json']).history.find((r) => r.type === 'grill').receipt;
    task(p.project, ['record', 'DH-1', 'adjudication', '--file', writeJsonFile(dir, 'a.json', { subject: 'task', dispositions: [{ receipt: g, finding: 'F1', disposition: 'accepted', note: 'no change needed' }] })], { as: 'claude:coord' });
    removeFolder(dir);
    return p;
  });
  // The brief's time is a minute after the ledger's last receipt, so no wall clock decides the flow windows.
  const history = task(project, ['history', '--json', '--no-fetch']).history;
  const now = new Date(Math.max(...history.map((r) => Date.parse(r.at))) + 60000).toISOString();
  const archon = { runs: () => ({ runs: [] }), get: () => ({}) };
  const result = brief(project, { fetch: false, now, archon, as: 'claude:coord' });
  assert.equal(result.flow.bottleneck, false);
  assert.deepEqual(result.backlog.decisions.map((d) => [d.task, d.kind]), [['DH-1', 'po-approval']]);
  assert.ok(Array.isArray(result.nextMoves), JSON.stringify(result.nextMoves));
  const approval = result.nextMoves.find((m) => m.action === 'approve DH-1 READY');
  assert.ok(approval, 'an approval move');
  const text = briefText(result, now).split('\n');
  assert.ok(text.includes(`  next, for DH-1: ${approval.command}`), 'the same command as the task\'s next action');
  assert.match(approval.command, /^hb task ready DH-1 /);
  // JSON: nextMoves is the list of { action, reason, command } the text prints, in order.
  for (const m of result.nextMoves) assert.deepEqual(Object.keys(m), ['action', 'reason', 'command']);
  const start = text.indexOf('Best next moves');
  assert.deepEqual(text.slice(start + 1, start + 1 + result.nextMoves.length), result.nextMoves.map(moveLine));
});

test('split move: a groom that waits for its split ranks after the runs to record and before the PO approvals (DH-1909)', () => {
  const split = 'eeeeeeee-1111-2222-3333-444444444444';
  const moves = rankMoves({
    flow: CALM, toRecord: [run('aaaaaaaa', at(2))],
    backlog: { decisions: [
      { task: 'DH-2', kind: 'po-approval', text: 'no PO approval for the current version' },
      { task: 'DH-1', kind: 'split', run: split, count: 2, text: `split into its 2 children with hb task split DH-1 --run ${split} --as <coordinator>` },
    ], plan: { parallel: [] }, claims: [] },
  });
  assert.deepEqual(moves.map((m) => m.action), ['record run aaaaaaaa of DH-9', 'split DH-1 into its 2 children', 'approve DH-2 READY']);
  assert.equal(moves[1].command, `hb task split DH-1 --run ${split} --as <you>`);
  assert.ok(moves[1].reason);
});

test('the first line for a finished task is the pump: how to start a stopped one, or that a running one lands it (DH-3136)', async () => {
  const PUMP = 'hb pump --as claude:coord --land --continuous --detach';
  let runs = [];
  const archon = { runs: () => ({ runs }), get: () => ({}) };
  const now = new Date().toISOString();
  const report = (project, state, settings = { builds: 2, grooms: 1, land: true }) => briefText(
    brief(project, { fetch: false, now, archon, as: 'claude:coord', monitor: state.pump ? state : { monitor: { state: 'stopped', reason: 'test' }, pump: { state, reason: 'test' }, settings } }), now);
  const first = (...args) => report(...args).split('\n').find((l) => l.startsWith('  next, for ')).slice('  next, for '.length);
  const one = fixtures.at('VERIFY');
  const { project: two } = snapshot('two tasks at VERIFY', () => {
    const p = fixtures.tasks(2);
    for (const id of ['DH-1', 'DH-2']) {
      makeReady(p.project, id);
      task(p.project, ['claim', id], { as: 'codex:w1' });
      advance(p.project, id, 'VERIFY');
    }
    return p;
  });
  const requestsIn = (project) => (...open) => writeJsonFile(monitorDir(project), 'pump-status.json', { schema: 1, pid: process.pid, phase: 'sleeping', requests: { at: now, open: open.map((e) => ({ at: now, text: 'test', ...e })) } });
  for (const [project, ids] of [[one.project, ['DH-1']], [two, ['DH-1', 'DH-2']]]) {
    const byHand = `DH-1: hb lane prep ${ids.join(' ')}`;
    assert.equal(first(project, 'stopped', null), `DH-1: ${PUMP}; for a task that has to land now: hb lane prep ${ids.join(' ')}`);
    for (const state of ['working', 'idle']) assert.equal(first(project, state), `DH-1: the pump lands ${ids.join(' and ')}; nothing to do by hand`);
    for (const [state, settings] of [['idle', { builds: 2, grooms: 1, land: false }], ['working', null], ['stalled'], ['quota-held'], ['unavailable']]) assert.equal(first(project, state, settings), byHand, state);
    // DH-3199: a pump that waits to hand over lands nothing, and its lock keeps a landing by hand out.
    const waits = first(project, await waitingPump(project));
    assert.ok(waits.includes(HANDOFF.unmet) && waits.includes(HANDOFF.deadline), waits);
    assert.doesNotMatch(waits, /the pump lands DH|nothing to do by hand|hb lane prep/);
    const manifest = (pump) => writeJsonFile(project, 'harness.json', { pump });
    manifest({ landAfterYes: true });
    assert.equal(first(project, 'idle'), `DH-1: the pump lands ${ids.join(' and ')} after the coordinator's yes; hb brief lists each reviewed commit that still waits for one`);
    // With any other value the pump lands nothing.
    manifest({ landAfterYes: 'yes' });
    assert.equal(first(project, 'idle'), byHand);
    // The pump runs from the primary checkout, so its settings count in a linked worktree, whatever the worktree's own say.
    const linked = `${project}-linked`;
    git(project, 'worktree', 'add', '-q', '--detach', linked);
    fs.writeFileSync(`${linked}/harness.json`, '<<<<<<< HEAD\n');
    manifest({ landAfterYes: true });
    assert.match(first(linked, 'idle'), /after the coordinator's yes/);
    fs.writeFileSync(`${project}/harness.json`, '<<<<<<< HEAD\n');
    assert.equal(first(project, 'idle'), byHand, 'settings that cannot be read promise no landing');
    removeFolder(`${project}/harness.json`);
    // A task the pump holds, here after a failed landing check, is not said to land; a wait for the yes holds nothing.
    const requests = requestsIn(project);
    requests({ key: 'land:failed:DH-1@abc', tasks: ['DH-1'] }, { key: 'land:yes:DH-2:abc', tasks: ['DH-2'], kind: 'land-yes' }, { key: 'ready-wait:DH-2', tasks: ['DH-2'] });
    assert.equal(first(project, 'idle'), `DH-1: the pump waits for a repair or a decision before it lands DH-1; hb brief shows its request under "open requests of the pump"${ids.length > 1 ? '; the pump lands DH-2' : ''}`);
    requests();
    assert.match(first(project, 'idle'), /nothing to do by hand$/);
  }
  const { pumpFirst } = await import('../src/brief-moves.mjs');
  {
    const project = two, linked = `${two}-linked`, requests = requestsIn(two);
    // DH-3147: any other request that names the task holds it too, here after a failed conflict repair.
    requests({ key: 'repair:DH-1:1798686796815', tasks: ['DH-1'] });
    assert.equal(first(project, 'idle'), `DH-1: the pump waits for a repair or a decision before it lands DH-1; hb brief shows its request under "open requests of the pump"; the pump lands DH-2`);
    // The brief shows a run whose process is gone among its runs instead; the pump's request about it holds the task all the same.
    runs = [{ id: 'abcdef01-2345-4789-abcd-ef0123456789', workflow_name: 'hornbook-recheck', status: 'running', user_message: 'Backlog task DH-1 (version 1): x', started_at: now, metadata: { execution_owner: { host: os.hostname(), pid: DEAD_PID } } }];
    requests({ key: `stale:${runs[0].id}`, tasks: ['DH-1'], kind: 'stopped' });
    assert.match(first(project, 'idle'), /^DH-1: the pump waits for a repair or a decision before it lands DH-1;/);
    runs = [];
    // The pump of another coordinator leaves the landing to the task's own.
    requests({ key: 'roles:DH-1:claude:other:claude:other', tasks: ['DH-1'] });
    assert.equal(first(project, 'idle'), 'DH-1: hb lane prep DH-1 DH-2');
    // While the pump lands nothing at all, a request that names other tasks counts for every task.
    const nothing = 'DH-1: the pump lands nothing now: ';
    requests({ key: 'release:hold', tasks: ['DH-8'] });
    assert.equal(first(project, 'idle'), `${nothing}the release after its last landing failed; hb brief shows its request under "open requests of the pump"`);
    const openLane = (id) => `${nothing}lane ${id} is open in the main checkout and the pump never touches it; hb lane status prints its next step there`;
    requests({ key: 'land:lane:lane-1-ab', tasks: ['DH-8'] });
    assert.equal(first(project, 'idle'), openLane('lane-1-ab'));
    requests();
    const refused = (lane) => `the pump lands nothing now: pump.lane in harness.json is ${JSON.stringify(lane)}, not a whole number from 1 to 30 (a pump started with --lane does not read it)`;
    writeJsonFile(project, 'harness.json', { pump: { lane: 'five' } });
    assert.equal(first(project, 'idle'), `DH-1: ${refused('five')}`);
    removeFolder(`${project}/harness.json`);
    const running = { read: { pump: { state: 'idle' }, settings: { land: true } }, manifest: 'harness.json' };
    for (const size of [0, 31]) assert.deepEqual(pumpFirst(['hb lane prep DH-1'], { ...running, size }), [refused(size)]);
    for (const size of [undefined, null, 1, 30]) assert.deepEqual(pumpFirst(['hb lane prep DH-1'], { ...running, size }), ['the pump lands DH-1; nothing to do by hand']);
    // An open lane counts before the pump's next cycle asks about it; one the pump prepared is its own landing.
    const lane = (tasks, marks = {}) => writeJsonFile(statePath(project, 'integration/lane'), 'current.json', { v: 1, id: 'lane-2-cd', integration: 'main', base: 'b'.repeat(40), worktree: `${project}-lane`, steps: tasks.map((t) => ({ task: t, merge: 'a'.repeat(40) })), conflicts: [], result: null, pushed: null, at: now, ...marks });
    fs.mkdirSync(statePath(project, 'integration/lane'), { recursive: true });
    lane(['DH-1'], { preparedBy: 'pump' });
    assert.match(first(project, 'working'), /nothing to do by hand$/);
    lane([]);
    for (const from of [project, linked]) assert.equal(first(from, 'idle'), openLane('lane-2-cd'));
    // With no pump, a lane that holds the task goes on with its own next step; one with other tasks changes nothing.
    assert.match(first(project, 'stopped', null), /^DH-1: hb pump /);
    lane(['DH-1']);
    assert.equal(laneStatus(project).next, 'hb lane check');
    assert.equal(first(project, 'stopped', null), 'DH-1: hb lane check');
    assert.equal(first(linked, 'stopped', null), 'DH-1: hb lane check (in the main checkout, where this lane is open)');
    const current = statePath(project, 'integration/lane/current.json');
    fs.writeFileSync(current, '{');
    assert.match(first(project, 'idle'), /^DH-1: the pump lands nothing now: the lane in the main checkout cannot be read \(/);
    removeFolder(current);
    // DH-3170: a yes that was taken back holds its task, before the pump's next cycle asks for it and while that request is open.
    const reviewed = task(project, ['show', 'DH-1', '--json']).derived.reviewedHead;
    task(project, ['land-yes', `DH-1@${reviewed}`], { as: 'claude:coord' });
    requests();
    assert.match(first(project, 'idle'), /the pump lands DH-1 and DH-2; nothing to do by hand$/);
    task(project, ['land-yes', 'DH-1', '--take-back', '--reason', 'a doubt'], { as: 'claude:coord' });
    const waits = `DH-1: the yes to landing DH-1 was taken back, so the pump leaves it out until that is given again: hb task land-yes DH-1@${reviewed} --as claude:coord; the pump lands DH-2`;
    for (const from of [project, linked]) assert.equal(first(from, 'idle'), waits);
    requests({ key: `land:back:DH-1:${reviewed}:${now}`, tasks: ['DH-1'], kind: 'land-yes' });
    assert.equal(first(project, 'idle'), 'DH-1: the pump waits for a repair or a decision before it lands DH-1; hb brief shows its request under "open requests of the pump"; the pump lands DH-2');
    // Under pump.landAfterYes every task waits for its yes, this one like the others.
    requests();
    writeJsonFile(project, 'harness.json', { pump: { landAfterYes: true } });
    assert.match(first(project, 'idle'), /the pump lands DH-1 and DH-2 after the coordinator's yes/);
    assert.match(first(project, 'stopped'), /DH-2 can land after the coordinator's yes/);
    const checkList = (dir) => {
      const printed = report(dir, 'stopped');
      assert.match(printed, /DH-1 VERIFY .*a doubt.*hb task land-yes DH-1@/);
      assert.doesNotMatch(printed, /DH-1 VERIFY verify: integrate|hb (?:lane prep|deliver)[^,;\n]* DH-1\b/);
    };
    checkList(project);
    advance(project, 'DH-2', 'ACCEPTANCE');
    checkList(project);
  }
  assert.deepEqual(pumpFirst(['hb lane prep DH-1.1 DH-2'], { read: { pump: { state: 'idle' }, settings: { land: true } } }), ['the pump lands DH-1.1 and DH-2; nothing to do by hand']);
  // DH-3193: wherever this line named the landing by hand, a task whose yes was taken back gets the command that gives it again.
  const reviewedHead = 'a'.repeat(40), yesAgain = `hb task land-yes DH-1@${reviewedHead} --as claude:coord`;
  const rows = [{ id: 'DH-1', reviewedHead, coordinator: 'claude:coord', landYesTakenBack: { commit: reviewedHead, reason: 'a doubt' } }, { id: 'DH-2', reviewedHead, coordinator: 'claude:coord', landYesTakenBack: null }];
  const landing = { land: true }, both = ['hb lane prep DH-1 DH-2', 'hb lane check', 'hb lane land --as claude:coord'];
  for (const [name, state, settings, more] of [['no pump', 'stopped', null], ['a pump without --land', 'idle', { land: false }], ['unknown settings', 'working', null], ['a stalled pump', 'stalled', landing],
    ['a pump at its usage limit', 'quota-held', landing], ['a pump that cannot be read', 'unavailable', landing], ['a setting the pump refuses', 'idle', landing, { yes: 'yes' }],
    ['the pump of another coordinator', 'idle', landing, { requests: [{ key: 'roles:DH-1:claude:other', tasks: ['DH-1'] }] }], ['a private route', 'idle', landing, { privateRoute: true }]]) {
    const facts = { read: { pump: { state }, settings }, as: 'claude:coord', verifying: () => rows, ...more };
    for (const lines of [both, ['hb deliver DH-1 --as claude:coord'], [`the yes was taken back (a doubt): ${yesAgain}`, 'hb lane prep DH-2', ...both.slice(1)]]) {
      const said = pumpFirst(lines, facts);
      assert.equal(said.length, 1, name);
      assert.ok(said[0].includes(yesAgain), `${name}: ${said[0]}`);
      assert.doesNotMatch(said[0], /hb (?:lane prep|deliver)[^,;]* DH-1\b/, name);
      assert.equal(said[0].includes('hb lane prep DH-2, then hb lane check, then hb lane land --as claude:coord'), lines.length > 1, `${name}: ${said[0]}`);
    }
  }
  // A lane that is open already keeps its own next step.
  assert.deepEqual(pumpFirst(both, { read: { pump: { state: 'stopped' } }, verifying: () => rows, lanes: { own: { tasks: ['DH-1'], next: () => 'hb lane check' } } }), ['hb lane check']);
  // On a private route a pump lands nothing, whether it runs or not.
  writeJsonFile(one.project, 'harness.json', {});
  git(one.project, 'add', 'harness.json');
  const { project } = privateRoute(one);
  task(project, ['list']); // fetches the private remote
  for (const state of ['stopped', 'idle']) assert.equal(first(project, state), 'DH-1: hb lane prep DH-1', state);
  const at1 = task(project, ['show', 'DH-1', '--json']).derived.reviewedHead;
  task(project, ['land-yes', `DH-1@${at1}`], { as: 'claude:coord' });
  task(project, ['land-yes', 'DH-1', '--take-back', '--reason', 'a doubt'], { as: 'claude:coord' });
  const again = `the yes to landing DH-1 was taken back, so it is not to land until that is given again: hb task land-yes DH-1@${at1} --as claude:coord`;
  for (const state of ['stopped', 'idle']) assert.equal(first(project, state), `DH-1: ${again}`, state);
  const listed = report(project, 'stopped');
  assert.match(listed, /DH-1 VERIFY .*a doubt.*hb task land-yes DH-1@/);
  assert.doesNotMatch(listed, /DH-1 VERIFY verify: integrate|hb lane prep DH-1/);
  // hb start prints the same line.
  assert.equal(await startWithPump(project, 'next, for DH-1 at VERIFY:\n  hb lane prep DH-1\n  hb lane check\n', 'claude:coord'), `next, for DH-1 at VERIFY:\n  ${again}\n`);
});

test('a concrete next step needs no empty list of other moves', () => {
  const you = { actor: 'claude:coord', roles: { coordinator: 1 }, missingSkills: [], required: ['hb-guide'],
    next: { task: 'DH-1', stage: 'REFINING', lines: ['hb deliver DH-1 --as claude:coord'] } };
  const page = briefText(stub({ you, nextMoves: [] }), NOW);
  assert.match(page, /next, for DH-1: hb deliver DH-1/);
  assert.doesNotMatch(page, /Best next moves: none/);
});

test('a stopped pump is visible to an owner without asking them to start it', () => {
  const cmd = 'hb pump --as human:alex --land --continuous --detach';
  const display = (roles, extra = {}) => {
    const data = stub({
      you: roles && { actor: 'human:alex', roles, missingSkills: [], required: ['hb-guide'] },
      monitor: { monitor: { state: 'not running' }, pump: { state: 'stopped', reason: 'no pump has run' } },
      pumpStart: cmd, nextMoves: [{ command: cmd, action: 'start the pump', reason: 'a task is waiting' }], ...extra,
    });
    const copy = structuredClone(data);
    const text = briefText(data, NOW);
    assert.deepEqual(data, copy);
    return text;
  };
  const page = display({ owner: 1 });
  assert.match(page, /^pump: stopped \(no pump has run\)$/m);
  assert.doesNotMatch(page, /hb pump --as|Best next moves: none/);
  for (const settings of [null, { builds: 2, grooms: 0, land: true }]) {
    const running = { monitor: { monitor: { state: 'not running' }, pump: { state: 'working', reason: 'checking' }, niceness: 10, settings } };
    const owner = display({ owner: 1 }, running);
    assert.match(owner, /pump: working .*niceness 10/);
    assert.doesNotMatch(owner, /stop it and start it again/);
    assert.match(display({ coordinator: 1 }, running), /stop it and start it again/);
  }
  const own = display({ defaults: ['owner'] }, { privatePump: { route: 'inside', command: cmd, once: cmd, landing: [] }, nextMoves: { unavailable: 'offline' } });
  assert.doesNotMatch(own, /hb pump --as/);
  assert.match(own, /private route inside/);
  assert.match(own, /Best next moves: unavailable: offline/);
  for (const roles of [null, { coordinator: 1 }, { defaults: ['po'] }, { owner: 1, delegations: ['coordinator'] }]) {
    assert.match(display(roles), /start it with hb pump --as/);
  }
});
