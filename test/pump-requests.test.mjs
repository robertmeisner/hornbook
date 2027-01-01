// DH-2980: a request the pump names to the coordinator stands in hb brief, hb report and the panel's With agents list
// until it is dealt with. The real pump and its status file run in-process over fake facts, and the places read a small
// real ledger, so each case fails when a request is lost, kept too long or shown twice.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { goneAnswer } from '../src/archon.mjs';
import { brief, briefText } from '../src/brief.mjs';
import { projectIo } from '../src/pump.mjs';
import { agentItems, openRequests, pumpRequests, taskFacts } from '../src/pump-requests.mjs';
import { monitorDir, observePump } from '../src/pump-status.mjs';
import { report, render } from '../src/report.mjs';
import { boardView } from '../src/ui-board.mjs';
import { splitWaiting } from '../src/ui-project.mjs';
import { TASKS_VIEW, tasksView } from '../src/ui-tasks.mjs';
import { advance, git, makeReady, setup, snapshot, task, taskPath } from './backlog-helpers.mjs';
import { DEAD_PID } from './dead-pid.mjs';
import { TEST_TMP } from './temp-root.mjs';

process.env.HB_FETCH_WINDOW = '0';

const SRC = path.join(path.dirname(fileURLToPath(import.meta.url)), '../src');
const COORD = 'claude:coord';
const statusFile = (dir) => path.join(monitorDir(dir), 'pump-status.json');
const statusOf = (dir) => JSON.parse(fs.readFileSync(statusFile(dir), 'utf8'));
// The open requests as [tasks, text] pairs.
const open = (dir) => pumpRequests(dir).map((r) => [r.tasks, r.result]);

// Two READY tasks, the first claimed by a worker, and one in refinement.
const fixture = () => snapshot('pump requests', () => {
  const p = setup(3);
  makeReady(p.project, 'DH-1');
  makeReady(p.project, 'DH-2');
  task(p.project, ['claim', 'DH-1'], { as: 'codex:w1' });
  return p;
});

// Facts under which a cycle starts nothing and asks nothing; `over` replaces some.
const quiet = (over = {}) => ({
  max: () => 0, runs: () => [], recorded: () => new Map(), brief: () => ({ claims: [], next: [], settings: {}, decisions: [] }),
  refining: () => [], propose: () => ({ ids: [], free: 0 }), launches: () => ({ tasks: [], unnamed: [] }), running: () => [],
  roles: () => ({ coordinator: COORD, po: COORD }), status: () => ({ stage: 'VERIFY', condition: null }),
  claim: () => assert.fail('nothing is claimed'), start: () => assert.fail('nothing is started'), ...over,
});

// One pump of as many cycles as `between` has steps, plus one: each step runs in the pause after a cycle. A landing wakes
// the pump from its first pause, so a landing pump gets an empty one first. Returns the lines it printed.
async function pump(dir, io, between = [], over = {}) {
  const lines = [], steps = [...(over.land ? [() => {}] : []), ...between];
  await observePump(dir, COORD, { builds: 0, grooms: 0, env: {}, cycles: steps.length + 1, io, say: (l) => lines.push(l), drift: () => null, lock: async () => async () => {},
    sleep: async () => { await new Promise((resolve) => setImmediate(resolve)); await steps.shift()?.(); }, ...over });
  return lines;
}
const asked = (lines) => lines.filter((l) => l.startsWith('NEEDS COORDINATOR: ')).map((l) => l.slice('NEEDS COORDINATOR: '.length));

// The three places as a coordinator reads them: the brief's text, the report's With agents block, the panel's two lists;
// `whole` reads the full report and views, for a decision that stands under Needs you; `archon` holds the brief's runs.
async function places(dir, whole = false, archon = { runs: () => ({ runs: [] }), get: () => ({}) }) {
  const now = new Date().toISOString();
  const result = await report(dir, { now, runs: async () => ({ runs: [] }), env: { ...process.env, DEEPSEEK_API_KEY: '' } });
  const { tasks } = task(dir, ['list', '--json']);
  // The panel splits the ledger's own report, which never holds a line of the pump.
  const own = task(dir, ['report', '--json']);
  const project = { key: 'shop', name: 'shop', ledger: own.ledger, dir, ...splitWaiting(own.needsYou) };
  const agents = (html) => whole ? html : /data-stage="with-agents"[\s\S]*?<\/(?:section|details)>/.exec(html)?.[0] ?? '';
  const read = (args) => (args[0] === 'list' ? { tasks } : task(dir, [...args, '--json']));
  return {
    brief: briefText(brief(dir, { fetch: false, now, archon, as: COORD }), now),
    report: whole ? render(result) : /### With agents[\s\S]*?(?=\n### |$)/.exec(render(result))?.[0] ?? '',
    board: agents(boardView(project, { now: Date.now(), read })),
    list: agents(tasksView(project, { read, selected: 'DH-2', ctx: { now: Date.now() } })),
  };
}
const holding = (all, text) => Object.keys(all).filter((k) => all[k].includes(text));
const EVERY = ['brief', 'report', 'board', 'list'];

test('a repeated request is in the brief, the report and the panel while the pump raises it, also over a restart and a stop', async () => {
  const { project } = fixture();
  const COMMAND = 'hb task integrate DH-2 --as claude:coord';
  let next = [{ id: 'DH-2', stage: 'VERIFY', action: `integrate: ${COMMAND}` }];
  const io = quiet({ brief: () => ({ claims: [], settings: {}, decisions: [], next }) });
  let running;
  const lines = await pump(project, io, [async () => { running = await places(project); }]);
  assert.deepEqual(asked(lines), [`DH-2 is VERIFY: integrate: ${COMMAND}`], 'the line itself is still printed once');
  assert.deepEqual(holding(running, COMMAND), EVERY, JSON.stringify(running));
  assert.deepEqual(holding(running, 'the pump has stopped'), []);

  const at = statusOf(project).requests.at.slice(0, 16).replace('T', ' ');
  const stopped = await places(project);
  assert.deepEqual(holding(stopped, COMMAND), EVERY);
  assert.deepEqual(holding(stopped, `the pump has stopped, last seen ${at} UTC`), EVERY);

  // Another worktree of the project reads the same list.
  const linked = path.join(TEST_TMP, 'pump-requests-linked');
  git(project, 'worktree', 'add', '-q', '--detach', linked);
  assert.deepEqual(open(linked), open(project));

  // A restarted pump keeps the list until its first full cycle; the settled request goes with that cycle.
  let early;
  next = [];
  await pump(project, { ...io, runs: () => { early ??= open(project); return []; } });
  assert.deepEqual(early, [[['DH-2'], `DH-2 is VERIFY: integrate: ${COMMAND}`]]);
  assert.deepEqual(holding(await places(project), 'integrate DH-2'), []);
});

test('a cycle that cannot read the runs judges nothing', async () => {
  const { project } = fixture();
  const next = [{ id: 'DH-2', stage: 'VERIFY', action: 'integrate it' }];
  await pump(project, quiet({ brief: () => ({ claims: [], settings: {}, decisions: [], next }) }));
  await pump(project, quiet({ runs: () => { throw new Error('archon is unreachable'); } }));
  assert.equal(open(project).length, 1);
});

test('a status file of an earlier pump, without the list, or no file at all leaves the places as they were', async () => {
  const { project } = fixture();
  const before = await places(project);
  await pump(project, quiet({ brief: () => ({ claims: [], settings: {}, decisions: [], next: [{ id: 'DH-2', stage: 'VERIFY', action: 'integrate it' }] }) }));
  const { requests, ...older } = statusOf(project);
  assert.equal(requests.open.length, 1);
  fs.writeFileSync(statusFile(project), JSON.stringify(older));
  const after = await places(project);
  for (const place of ['report', 'board', 'list']) assert.equal(after[place], before[place], place);
  assert.doesNotMatch(before.brief + after.brief, /open requests of the pump/);
});

// DH-3 with one open question.
function openQuestion(project, text) {
  const file = taskPath(project, 'DH-3');
  fs.writeFileSync(file, `${fs.readFileSync(file, 'utf8').trimEnd()}\n\n## Open Questions\n\n<!-- SECTION:HB_QUESTIONS:BEGIN -->\n- [ ] ${text}\n<!-- SECTION:HB_QUESTIONS:END -->\n`);
  task(project, ['save', 'DH-3', '--json'], { as: COORD });
}

test('a request the places already show as a decision stands there once', async () => {
  const { project } = fixture();
  openQuestion(project, 'material: owner: which store?');
  const real = task(project, ['brief', '--json']);
  assert.equal(real.decisions.length, 1, JSON.stringify(real.decisions));
  await pump(project, quiet({ brief: () => ({ ...real, next: [] }) }));
  assert.equal(open(project).length, 1, 'the pump lists it');
  const all = await places(project, true);
  assert.deepEqual(holding(all, 'which store?'), EVERY);
  assert.deepEqual(['open question for the owner', 'open requests of the pump', 'Pump request'].flatMap((words) => holding(all, words)), [], 'and no place repeats it');
});

// The groom of DH-3 passed and left its question open; the roles, the task list and the brief are the real ledger's.
test('after a passed groom the brief shows an owner question once, and a question for the PO as the pump asks it', async () => {
  for (const [question, asks] of [['material: owner: which store?', /has an open question for the owner: .*which store\?/], ['material: which store?', /waits on 1 open material question\(s\) for the PO/]]) {
    const { project } = fixture();
    openQuestion(project, question);
    const real = projectIo(project, COORD);
    assert.equal(real.roles('DH-3').material, 1);
    const groom = { id: 'groom-1', workflow: 'hornbook-groom', task: 'DH-3', status: 'completed', live: false, stale: false, started: Date.now(), ended: Date.now() };
    const lines = await pump(project, quiet({ runs: () => [groom], recorded: () => new Map([['groom-1', 'passed']]), roles: real.roles, status: () => ({ stage: 'REFINING', condition: null, open: { task: [], code: [], owed: [] } }),
      refining: () => task(project, ['list', '--status', 'REFINING', '--json']).tasks, brief: () => ({ ...task(project, ['brief', '--json']), next: [] }) }));
    assert.equal(asked(lines).length, 1, lines.join('\n'));
    assert.match(asked(lines)[0], asks);
    const text = (await places(project)).brief, owner = question.includes('owner:');
    assert.deepEqual([text.split('which store?').length - 1, /open requests of the pump/.test(text)], owner ? [1, false] : [0, true], text);
  }
});

test('a run paused for a decision stands once in the brief, and as the request of the pump where no other row names it', async () => {
  const { project } = fixture();
  const row = { id: 'run-paused', workflow_name: 'hornbook-task', user_message: 'DH-1', status: 'paused', started_at: new Date().toISOString(), working_path: project,
    metadata: { wait: { kind: 'attention', nodeId: 'implement-decision-wait', form: 'message' } } };
  const run = { id: row.id, workflow: 'hornbook-task', task: 'DH-1', status: 'paused', live: false, stale: false, started: Date.now(), ended: Date.now() };
  await pump(project, quiet({ runs: () => [run], decision: () => ({ decision: true, items: ['coordinator: which store?'], answered: [], task: 'DH-1' }) }));
  const all = await places(project, false, { runs: () => ({ runs: [row] }), get: () => row });
  assert.match(all.brief, /run-paus hornbook-task DH-1 paused decision: /);
  assert.deepEqual(holding(all, 'is paused for a coordinator decision'), ['report', 'board', 'list'], all.brief);
});

// A conflict of DH-2 whose repair ended a minute ago; `over` holds what each case adds. The ledger's facts are real.
const repaired = (project, status, runs, over = {}) => {
  const began = Date.now() - 120000;
  runs.push({ id: 'repair-1', workflow: 'hornbook-conflict', task: 'DH-2', status, live: false, stale: false, started: began, ended: began + 60000 });
  return quiet({ runs: () => runs.map((r) => ({ ...r })), recorded: () => new Map(runs.map((r) => [r.id, 'passed'])), requestFacts: projectIo(project, COORD).requestFacts, conflicts: () => [{ task: 'DH-2', at: new Date(began - 60000).toISOString(), files: ['src/a.mjs'] }],
    verifying: () => [{ id: 'DH-2', condition: null }], ...over });
};
const HAND = { id: 'by-hand', workflow: 'hornbook-recheck', task: 'DH-2', subject: 'code', status: 'completed', live: false, stale: false };

test('the request about a failed conflict repair stays while nothing is done and goes with a recheck by hand, also for the next pump', async () => {
  const { project } = fixture();
  const runs = [], seen = [], look = () => { seen.push(open(project).length); };
  const io = repaired(project, 'failed', runs);
  const lines = await pump(project, io, [look, () => { look(); runs.push({ ...HAND, started: Date.now(), ended: Date.now() }); }, look]);
  assert.match(asked(lines).join('\n'), /^the hornbook-conflict run repair-1 of DH-2 failed .*$/);
  assert.deepEqual(seen, [1, 1, 0]);
  assert.deepEqual(asked(await pump(project, io)), [], 'a new pump asks nothing about a repair already dealt with');
  assert.deepEqual(open(project), []);
});

// DH-2 at REVIEW, held by `id`, whose repaired merge still fails a check: the ledger's record and the brief's row.
const owes = (id) => ({
  verifying: () => [],
  brief: () => ({ claims: [{ task: 'DH-2', actor: { id: id() } }], settings: {}, decisions: [], next: [{ id: 'DH-2', stage: 'REVIEW', action: `repair: hb run hornbook-task --task DH-2 --as ${id()}` }] }),
  status: () => ({ stage: 'REVIEW', condition: null, claim: { actor: { id: id() } }, repairOwed: { run: 'repair-1', head: 'a'.repeat(40), check: 'test', tests: [], at: new Date().toISOString() } }),
});

test('the request after a completed conflict repair goes when it is dealt with by hand', async () => {
  const hold = (project) => task(project, ['start-hold', 'DH-2', '--reason', 'merged by hand'], { as: COORD });
  const build = (project, runs) => runs.push({ ...HAND, id: 'build-1', workflow: 'hornbook-task', status: 'running', live: true, started: Date.now(), ended: Date.now() });
  const failedRecheck = { ...HAND, id: 'recheck-1', status: 'failed', started: Date.now() - 30000, ended: Date.now() - 20000 };
  for (const [more, over, asks, act] of [
    [[failedRecheck], {}, /^the recheck recheck-1 of DH-2 after the hornbook-conflict run repair-1 failed/, hold],
    [[], owes(() => 'codex:w1'), /^DH-2 is REVIEW, because the repaired merge a{12} still fails the check test: .* --as codex:w1$/, build],
  ]) {
    const { project } = fixture();
    const runs = [...more], seen = [], look = () => { seen.push(open(project).length); };
    const lines = await pump(project, repaired(project, 'completed', runs, over), [look, () => { look(); act(project, runs); }, look]);
    assert.match(asked(lines).join('\n'), asks);
    assert.deepEqual(seen, [1, 1, 0], asked(lines).join('\n'));
  }
});

// DH-3151, DH-3161: the ledger refused the record of a repair three times, and a person records it after all.
test('the request about a repair that was not recorded goes once a person recorded it, and the same pump starts what comes next', async () => {
  for (const [next, over, expected] of [
    ['recheck', { status: () => ({ stage: 'REVIEW', condition: null }), verifying: () => [] }, 'hornbook-recheck DH-2'],
    ['build', owes(() => COORD), 'hornbook-task DH-2'],
  ]) {
    const { project } = fixture();
    const runs = [], started = [], seen = [], recorded = new Map();
    const refused = () => open(project).filter(([, text]) => text.includes('run repair-1 of DH-2 was not recorded in 3 checks')).length;
    const io = repaired(project, 'completed', runs, {
      ...over, recorded: () => new Map(recorded), check: () => ({ verdict: 'passed', recorded: { refused: 'the ledger is busy' } }),
      start: (workflow, task) => {
        started.push(`${workflow} ${task}`);
        runs.push({ id: 'next-1', workflow, task, status: 'running', live: true, stale: false, started: Date.now(), ended: Date.now() });
        return { run: 'next-1' };
      },
    });
    // The ledger holds the record of a build only once the run is recorded.
    if (next === 'build') io.status = () => ({ ...over.status(), ...(!recorded.size && { repairOwed: null }) });
    if (next === 'build') io.brief = () => ({ ...over.brief(), ...(!recorded.size && { next: [] }) });
    const look = () => { seen.push([refused(), started.length]); };
    const lines = await pump(project, io, [() => {}, () => {}, look, () => { look(); recorded.set('repair-1', 'passed'); }, look, look], { builds: 1 });
    assert.deepEqual(seen, [[1, 0], [1, 0], [0, 1], [0, 1]], `${next}: ${lines.join('\n')}`);
    assert.deepEqual(started, [expected]);
  }
});

// A landing whose one lane of both tasks fails its check: the pump says so once and holds both. The facts a said-once
// request compares come from the real ledger, so real receipts decide what closes it.
const failedLane = (project, runs) => {
  const steps = ['DH-1', 'DH-2'].map((id) => ({ task: id, reviewedHead: `${id}-head` }));
  return quiet({
    runs: () => [...runs], requestFacts: projectIo(project, COORD).requestFacts,
    status: (id) => ({ stage: 'VERIFY', condition: null, reviewedHead: `${id}-head`, gates: [], open: { task: [], code: [], owed: [] }, fastLane: null }),
    verifying: () => steps.map((s) => ({ id: s.task, condition: null })),
    lane: (sub) => ({ status: { lane: null, steps: [] }, prep: { steps }, check: { ok: false, lines: ['1 test failed'] }, drop: { ok: true, lines: [] } })[sub] ?? assert.fail(sub),
  });
};

test('a said-once request of two tasks outlives notes and heartbeats, loses the task that got a new run, and goes with the last', async () => {
  const { project } = fixture();
  const runs = [], seen = {};
  const lines = await pump(project, failedLane(project, runs), [
    () => {
      seen.said = open(project);
      task(project, ['heartbeat', 'DH-1'], { as: 'codex:w1' });
      for (const id of ['DH-1', 'DH-2']) task(project, ['lesson', 'The check failed on a slow disk', '--task', id], { as: COORD });
    },
    () => {
      seen.noted = open(project);
      runs.push({ id: 'run-new', workflow: 'hornbook-task', task: 'DH-1', status: 'running', stale: false, live: true, started: Date.now(), ended: 0 });
    },
    () => {
      seen.moved = open(project);
      task(project, ['start-hold', 'DH-2', '--reason', 'its test needs a repair first'], { as: COORD });
    },
    () => { seen.decided = open(project); },
  ], { land: true });
  const [text] = asked(lines);
  assert.equal(asked(lines).length, 1, lines.join('\n'));
  assert.match(text, /the checks of the lane DH-1 DH-2 failed/);
  assert.deepEqual(seen, { said: [[['DH-1', 'DH-2'], text]], noted: [[['DH-1', 'DH-2'], text]], moved: [[['DH-2'], `still open for DH-2: ${text}`]], decided: [] });
});

test('a said-once request outlives a restart, and what happened between the two pumps closes it', async () => {
  const { project } = fixture();
  const io = failedLane(project, []);
  await pump(project, io, [], { land: true });
  // The next pump lands nothing, so it never says the request again.
  await pump(project, io);
  assert.deepEqual(open(project).map(([tasks]) => tasks), [['DH-1', 'DH-2']]);
  task(project, ['release', 'DH-1', '--reason', 'handed back'], { as: 'codex:w1' });
  await pump(project, io);
  assert.deepEqual(open(project).map(([tasks]) => tasks), [['DH-2']]);
});

// A stopped pump cannot judge its own list. These reads must agree without changing what the next pump sees.
function stopped(dir, open) {
  const at = new Date(Date.now() - 600000).toISOString();
  fs.mkdirSync(monitorDir(dir), { recursive: true });
  const requests = { at, open: open.map((e, i) => ({ at, key: String(i), ...e })) };
  fs.writeFileSync(statusFile(dir), JSON.stringify({ phase: 'ended', pid: DEAD_PID, actor: COORD, requests }));
  return fs.readFileSync(statusFile(dir), 'utf8');
}

test('a stopped pump leaves out DONE and CLOSED in all four views, including the oldest wait and list selection', async () => {
  const { project: dir } = fixture();
  advance(dir, 'DH-1', 'DONE');
  task(dir, ['close', 'DH-3', '--kind', 'obsolete', '--reason', 'superseded'], { as: 'human:robert' });
  const before = stopped(dir, [
    { tasks: ['DH-1', 'DH-3'], text: 'old finished work', at: '2021-01-01T00:00:00Z' },
    { tasks: ['DH-1', 'DH-2', 'DH-3'], text: 'check the work' },
  ]);
  const all = await places(dir);
  assert.deepEqual(holding(all, 'old finished work'), []);
  assert.deepEqual(holding(all, 'still open for DH-2: check the work'), EVERY);
  assert.match(all.report, /Oldest wait: .*\(DH-2\)/);
  const own = task(dir, ['report', '--json']);
  const project = { dir, key: 'shop', name: 'shop', ledger: own.ledger, ...splitWaiting(own.needsYou) };
  const seen = [];
  const read = async (p, args) => { seen.push(args); return task(dir, [...args, '--json']); };
  const page = await TASKS_VIEW.route({ project, read, ctx: { now: Date.now() }, parts: ['p', 'shop', 'tasks'], query: new URLSearchParams('layout=list') });
  assert.match(page, /still open for DH-2: check the work/);
  assert.deepEqual(seen.filter(([name]) => name === 'show').map(([, id]) => id), ['DH-2']);
  assert.ok(seen.every((args) => args.includes(own.ledger) && args.includes('--no-fetch')));
  const result = await report(dir, { runs: async () => ({ runs: [] }) });
  assert.equal(result.needsYou.filter((r) => r.outcome === 'Pump request').length, 1);
  assert.equal(fs.readFileSync(statusFile(dir), 'utf8'), before);
});

test('a stopped pump compares only saved facts and keeps a task it cannot read', async () => {
  const { project: dir } = fixture(), tasks = ['DH-1'];
  const was = projectIo(dir, COORD).requestFacts(tasks)['DH-1'];
  const entry = (text, over) => ({ text, once: true, tasks, facts: { 'DH-1': { ...was, ...over } } });
  stopped(dir, [entry('same claim', {}), entry('previous claim', { claim: 'old' }), entry('previous stage', { stage: 'READY' }),
    entry('earlier decision', { decided: 'old' }), { tasks, text: 'still repeated' }, { tasks: ['DH-99'], text: 'unknown task' }]);
  const all = await places(dir);
  for (const text of ['previous claim', 'previous stage', 'earlier decision']) assert.deepEqual(holding(all, text), [], text);
  for (const text of ['same claim', 'still repeated', 'unknown task', 'present state unknown']) assert.deepEqual(holding(all, text), EVERY, text);
  const missing = () => { throw new Error('unreadable'); };
  const rows = agentItems({ dir, ledger: 'unreadable' }, missing);
  assert.equal(rows.length, 6);
  assert.ok(rows.every((r) => r.result.startsWith('present state unknown')));
  stopped(dir, [{ tasks: ['DH-3.1', 'DH-2'], text: 'a dotted task' }]);
  const dotted = agentItems({ dir, ledger: 'pinned' }, ([, id]) => ({ stage: id === 'DH-3.1' ? 'DONE' : 'READY' }));
  assert.deepEqual(dotted[0].tasks, ['DH-2']);
});

test('a stopped pump adds no second ledger load, and a missing ledger never settles a request', async () => {
  const { project: dir } = fixture(), tasks = ['DH-1', 'DH-2'];
  const file = path.join(dir, '.harness/bin/lib/ledger.mjs'), count = path.join(dir, 'loads');
  const source = fs.readFileSync(file, 'utf8');
  fs.writeFileSync(file, source.replace('function readLedger(repo, commit, cache) {', (line) =>
    line + ` fs.appendFileSync(${JSON.stringify(count)}, 'x');`));
  const facts = projectIo(dir, COORD).requestFacts(tasks);
  stopped(dir, [{ tasks, once: true, facts, text: 'still waiting' }]);
  const runs = () => ({ runs: [] }), check = () => report(dir, { runs, env: { ...process.env, DEEPSEEK_API_KEY: '' } });
  const cache = path.join(dir, '.git/hb/cache');
  const entries = () => fs.existsSync(cache) ? fs.readdirSync(cache, { recursive: true }).sort() : [];
  const before = entries();
  fs.writeFileSync(count, '');
  assert.deepEqual((await check()).needsYou.find((r) => r.key === '0').tasks, tasks);
  assert.equal(fs.readFileSync(count, 'utf8'), 'x');
  assert.deepEqual(entries(), before);
  fs.writeFileSync(count, '');
  const summary = () => brief(dir, { fetch: false, archon: { runs, get: () => ({}) }, as: COORD });
  assert.equal(summary().pumpRequests.length, 1);
  assert.equal(fs.readFileSync(count, 'utf8'), 'x');
  git(dir, 'update-ref', '-d', 'refs/remotes/origin/hb/backlog');
  assert.match((await check()).needsYou.find((r) => r.key === '0').result, /^present state unknown/);
  assert.match(summary().pumpRequests[0].result, /^present state unknown/);
});

test('a stopped pump with an older report or a missing task stays visible without opening a missing pane', async () => {
  const { project: dir } = fixture();
  const script = path.join(dir, '.harness/bin/task.mjs');
  fs.writeFileSync(script, fs.readFileSync(script, 'utf8').replace('export const SHARED_REPORT = 1;', ''));
  stopped(dir, [{ tasks: ['DH-1'], text: 'still open' }]);
  const result = await report(dir, { runs: async () => ({ runs: [] }), env: { ...process.env, DEEPSEEK_API_KEY: '' } });
  assert.match(result.needsYou.find((r) => r.key === '0').result, /^present state unknown/);
  stopped(dir, [{ tasks: ['DH-99'], text: 'a missing task' }]);
  const own = task(dir, ['report', '--json']);
  const project = { dir, key: 'shop', name: 'shop', ledger: own.ledger, ...splitWaiting(own.needsYou) };
  const read = async (p, args) => task(dir, [...args, '--json']);
  const html = await TASKS_VIEW.route({ project, read, ctx: { now: Date.now() }, parts: ['p', 'shop', 'tasks'], query: new URLSearchParams('layout=list') });
  assert.match(html, /present state unknown.*a missing task/);
  assert.doesNotMatch(html, /Nothing waits on anyone/);
});

test('a stopped pump never makes separate status or history calls for a brief on an older project', () => {
  const { project: dir } = fixture(), tasks = ['DH-1'];
  const script = path.join(dir, '.harness/bin/task.mjs'), log = path.join(dir, 'extra');
  const facts = projectIo(dir, COORD).requestFacts(tasks);
  stopped(dir, [{ tasks, once: true, facts, text: 'still waiting' }]);
  fs.writeFileSync(script, fs.readFileSync(script, 'utf8').replaceAll("if (args[0] === 'reads')", `
    if (args[0] === 'reads') return { status: 1, stderr: 'not supported', stdout: '' };
    if (['history', 'status'].includes(args[0]) && args.includes('DH-1')) fs.appendFileSync(${JSON.stringify(log)}, 'x');
    if (args[0] === 'reads')`));
  const result = brief(dir, { fetch: false, archon: { runs: () => ({ runs: [] }), get: () => ({}) }, as: COORD });
  assert.equal(fs.existsSync(log), false);
  assert.match(result.pumpRequests[0].result, /^present state unknown/);
});

test('a stopped pump cannot infer a change from missing claim or decision receipts', () => {
  const { project: dir } = fixture(), tasks = ['DH-1'];
  const facts = projectIo(dir, COORD).requestFacts(tasks);
  facts['DH-1'].decided = 'old';
  stopped(dir, [{ tasks, once: true, facts, text: 'still waiting' }]);
  const status = task(dir, ['status', 'DH-1', '--json']);
  for (const [claim, receipt] of [[{}, 'old'], [status.claim, undefined]]) {
    const read = ([cmd]) => cmd === 'status' ? { ...status, claim } : { ledger: status.ledger, history: [{ type: 'resume', receipt }] };
    assert.match(agentItems({ dir, ledger: status.ledger }, read)[0]?.result ?? '', /^present state unknown/);
  }
});

test('each fact of a task closes a said-once request, and an unreadable one closes nothing', () => {
  const facts = (over = {}, history = []) => ({ 'DH-1': taskFacts({ stage: 'REVIEW', version: 'v1', claim: { receipt: 'c1' }, inputs: { taskBranch: 'b1' }, ...over }, history) });
  const left = (after) => {
    let now = facts();
    const list = openRequests({ requestFacts: () => { if (now instanceof Error) throw now; return now; } });
    let kept;
    const watched = openRequests({ requestFacts: () => { if (now instanceof Error) throw now; return now; }, requests: (l) => { kept = l.open; } });
    list.see([]);
    watched.see([]);
    watched.raise({ key: 'k', tasks: ['DH-1'], text: 't', once: true });
    watched.judge();
    now = after;
    watched.see([]);
    watched.judge();
    return kept.length;
  };
  assert.deepEqual([{ stage: 'VERIFY' }, { version: 'v2' }, { claim: null }, { inputs: { taskBranch: 'b2' } }].map((over) => left(facts(over))), [0, 0, 0, 0]);
  assert.equal(left(facts({}, [{ type: 'adjudication', receipt: 'r1' }])), 0, 'a recorded decision');
  assert.deepEqual(['heartbeat', 'lesson', 'goal-fit'].map((type) => left(facts({}, [{ type, receipt: 'r1' }]))), [1, 1, 1]);
  assert.deepEqual([left(new Error('no ledger')), left({})], [1, 1]);
});

test('the release conflict line stands under its task until that task moves', async () => {
  const { project } = fixture();
  const needs = 'DH-1 stays claimed with its branch on the old release: conflicts in src/a.mjs; hb task refresh DH-1 --as claude:coord prints the steps';
  const lane = failedLane(project, []);
  let verify = ['DH-2'];
  const io = { ...lane, releaseOn: () => true, verifying: () => verify.map((id) => ({ id, condition: null })),
    lane: (sub) => {
      if (sub === 'check') return { ok: true, lines: [] };
      if (sub === 'land') { verify = []; return { ok: true, tasks: ['DH-2'], integration: 'main', integrated: 'f'.repeat(40), lines: [] }; }
      return sub === 'prep' ? { steps: [{ task: 'DH-2', reviewedHead: 'DH-2-head' }] } : lane.lane(sub);
    },
    release: async () => [{ step: 'upgrade', status: 'ok', detail: 'hornbook-0.0.2 is active' }, { step: 'refresh', status: 'conflict', detail: `NEEDS COORDINATOR: ${needs}`, task: 'DH-1', needs }] };
  let kept;
  const lines = await pump(project, io, [() => { kept = open(project); }], { land: true });
  assert.deepEqual(asked(lines), [needs]);
  assert.deepEqual(kept, [[['DH-1'], needs]]);
});

test('the line of a stopped private route stands with the tasks it left unstarted', async () => {
  const { project } = fixture();
  let stopped = false;
  // The guard of src/pump-route.mjs in short: after the stop every call of the pump's facts throws.
  const route = {
    begin() {}, lines: (say) => say, stopped: () => stopped, endedReason: () => 'the route changed',
    guard: (io) => new Proxy(io, { get: (own, name) => own[name] && ((...args) => { if (stopped) throw new Error('the pump stopped at its private workflow route'); return own[name](...args); }) }),
    stopLine: () => ({ tasks: ['DH-1', 'DH-2'], text: 'DH-1, DH-2: the pump stopped and starts nothing more on the private workflow route' }),
  };
  const lines = await pump(project, quiet({ brief: () => { stopped = true; return { claims: [], settings: {}, decisions: [], next: [] }; } }), [], { route });
  const [text] = asked(lines);
  assert.match(text, /^DH-1, DH-2: the pump stopped/);
  const [entry] = pumpRequests(project);
  assert.deepEqual(entry.tasks, ['DH-1', 'DH-2']);
  assert.match(entry.result, /^the pump has stopped, last seen \d{4}-\d\d-\d\d \d\d:\d\d UTC: DH-1, DH-2: the pump stopped/);
  assert.equal(agentItems({ dir: project }).length, 1);
});

// DH-2986: an open entry says what is to be done now. The open requests as said, also after the pump has stopped.
const standing = (dir) => open(dir).map(([tasks, text]) => [tasks, text.replace(/^the pump has stopped, last seen [\d: -]+ UTC: /, '')]);
test('a request raised again shows its current step or items, keeps its first time and is printed once', async () => {
  const row = (action) => ({ brief: () => ({ claims: [], settings: {}, decisions: [], next: [{ id: 'DH-2', stage: 'VERIFY', action }] }) });
  const paused = { id: 'run-paused', workflow: 'hornbook-task', task: 'DH-1', status: 'paused', live: false, stale: false, started: Date.now(), ended: Date.now() };
  const items = (answered) => ({ runs: () => [paused], decision: () => ({ decision: true, items: ['which store?', 'which colour?'], answered, task: 'DH-1' }) });
  for (const [first, then, gone, stays] of [
    [row('adjudicate the findings'), row('integrate it'), 'adjudicate the findings', 'integrate it'],
    [items([]), items(['which store?']), 'which store?', 'which colour?'],
  ]) {
    const { project } = fixture();
    const io = quiet(first);
    let was;
    const lines = await pump(project, io, [() => { [was] = pumpRequests(project); Object.assign(io, then); }]);
    const [is, ...more] = pumpRequests(project);
    assert.deepEqual([asked(lines).length, more], [1, []], lines.join('\n'));
    assert.ok(was.result.includes(gone));
    assert.deepEqual([is.result.includes(gone), is.result.includes(stays), is.since], [false, true, was.since], is.result);
  }
});

test('a request of two tasks raised again for both after one had left it names both', async () => {
  const { project } = fixture();
  const lane = failedLane(project, []);
  // The refused prep is asked for again in every cycle, after the cycle has judged the list.
  const io = { ...lane, lane: (sub) => { if (sub === 'prep') throw new Error('the checkout is not clean'); return lane.lane(sub); } };
  const lines = await pump(project, io, [() => { task(project, ['start-hold', 'DH-2', '--reason', 'looked at'], { as: COORD }); }, () => {}], { land: true });
  assert.equal(asked(lines).length, 1, lines.join('\n'));
  assert.deepEqual(standing(project), [[['DH-1', 'DH-2'], asked(lines)[0]]]);
});

// A run of DH-1 whose process is gone, and what it becomes.
const GONE = { id: 'run-gone', workflow: 'hornbook-recheck', task: 'DH-1', status: 'running', live: false, stale: true, started: Date.now(), ended: Date.now() };
const AGAIN = { live: true, stale: false }, ENDED = { status: 'cancelled', stale: false };
// One pump over the run `first`, which changes in each pause as `steps` say. Returns what was asked and what stood in the
// list after each cycle.
async function follow(first, steps, over = {}, options = {}) {
  const { project } = fixture();
  const run = { ...first }, listed = [];
  const look = () => { listed.push(standing(project).map(([, text]) => text)); };
  const lines = await pump(project, quiet({ runs: () => [{ ...run }], ...over }), steps.map((step) => () => { look(); Object.assign(run, step); }), options);
  look();
  return { asks: asked(lines), listed };
}

test('the request about a stopped run goes when the run goes on or ends, and comes again when it stops again', async () => {
  const text = goneAnswer(GONE.id, GONE.workflow, COORD, 'DH-1');
  assert.deepEqual(await follow(GONE, [{}, ENDED]), { asks: [text], listed: [[text], [text], []] });
  assert.deepEqual(await follow(GONE, [AGAIN, GONE, AGAIN, GONE]), { asks: [text, text, text], listed: [[text], [], [text], [], [text]] });
});

test('a build the pump could not release is asked about again when it stops again, after one release tried in all', async () => {
  const build = { ...GONE, workflow: 'hornbook-task' };
  let releases = 0;
  const { asks, listed } = await follow(build, [AGAIN, build, {}], {
    status: () => ({ stage: 'IMPLEMENTING', condition: null, claim: { actor: { id: COORD } } }),
    releaseStale: () => { releases += 1; return { released: false, text: 'one file is not saved' }; },
  });
  assert.equal(releases, 1);
  assert.match(asks[0], /this pump did not release it because .*one file is not saved/);
  assert.deepEqual(asks.slice(1), [goneAnswer(build.id, build.workflow, COORD, 'DH-1')]);
  assert.deepEqual(listed, [[asks[0]], [], [asks[1]], [asks[1]]]);
});

test('the request about a refused resume goes when the run is cancelled or runs again, and a second failure asks for the next step', async () => {
  const failed = { ...GONE, workflow: 'hornbook-task', status: 'failed', stale: false, started: Date.now() - 2000, ended: Date.now() - 1000 };
  const refused = async (steps) => {
    let resumes = 0;
    const out = await follow(failed, steps, {
      recorded: () => new Map([[failed.id, 'blocked']]),
      status: () => ({ stage: 'IMPLEMENTING', condition: null, claim: { actor: { id: COORD } } }),
      brief: () => ({ claims: [{ task: 'DH-1', actor: { id: COORD } }], settings: {}, decisions: [], next: [{ id: 'DH-1', stage: 'IMPLEMENTING', action: 'read why the build failed' }] }),
      continuation: () => (resumes ? null : { action: 'resume', run: failed.id }),
      resume: () => { resumes += 1; throw new Error('its worktree is busy'); },
    }, { builds: 1 });
    assert.equal(resumes, 1);
    assert.match(out.asks[0], /its resume was refused: its worktree is busy/);
    assert.deepEqual(out.listed[0], [out.asks[0]]);
    return { ...out, listed: out.listed.map((texts) => texts.filter((t) => t.includes('its resume was refused')).length) };
  };
  assert.deepEqual((await refused([{}, ENDED])).listed, [1, 1, 0]);
  const again = { status: 'failed', live: false };
  for (const [steps, listed] of [
    [[{ ...AGAIN, status: 'running' }, again], [1, 0, 0]],
    // It ran and failed between two looks of the pump.
    [[{ ended: Date.now() + 3600000 }], [1, 0]],
  ]) {
    const out = await refused(steps);
    assert.deepEqual(out.listed, listed);
    assert.match(out.asks.at(-1), /^DH-1 is IMPLEMENTING and its last build .*: read why the build failed$/);
  }
});

test('the brief shows a stopped run once', async () => {
  const { project } = fixture();
  const row = { id: GONE.id, workflow_name: 'hornbook-recheck', user_message: 'DH-1 code', status: 'running', started_at: new Date().toISOString(), working_path: project, metadata: { execution_owner: { host: os.hostname(), pid: DEAD_PID } } };
  await pump(project, quiet({ runs: () => [GONE] }));
  assert.equal(open(project).length, 1, 'the pump lists it');
  const { brief: text } = await places(project, false, { runs: () => ({ runs: [row] }), get: () => row });
  assert.equal(text.split('its process is gone').length - 1, 1, text);
  // A run the brief does not list keeps the request.
  assert.match((await places(project)).brief, /open requests of the pump\n.*its process is gone/);
});

test('a restarted pump asks nothing about a failed repair or recheck that was decided on, and asks when the decisions cannot be read', async () => {
  for (const status of ['failed', 'completed']) {
    const { project } = fixture();
    const runs = [];
    const io = { ...repaired(project, status, runs), history: projectIo(project, COORD).history };
    // The fixture's own receipts are older than the end of the failed run.
    const ended = runs[0].ended = Date.now();
    if (status === 'completed') runs.push({ ...HAND, id: 'recheck-1', status: 'failed', started: ended, ended });
    const [text, ...more] = asked(await pump(project, io));
    assert.match(text, status === 'failed' ? /^the hornbook-conflict run repair-1 of DH-2 failed/ : /^the recheck recheck-1 of DH-2 after .* failed/);
    assert.deepEqual(more, []);
    assert.deepEqual(asked(await pump(project, io)), [text], 'nothing is decided yet');
    const own = { type: 'recheck', at: new Date(ended + 1000).toISOString(), actor: { id: `archon:${runs.at(-1).id}:review` } };
    assert.deepEqual(asked(await pump(project, { ...io, history: () => [own] })), [text], 'what the failed run recorded itself decides nothing');
    task(project, ['start-hold', 'DH-2', '--reason', 'merged by hand'], { as: COORD });
    assert.deepEqual(asked(await pump(project, io)), []);
    assert.deepEqual(open(project), []);
    assert.deepEqual(asked(await pump(project, { ...io, history: () => { throw new Error('no ledger'); } })), [text]);
  }
});

test('a repaired task that needs a build is named again to the new holder of its claim', async () => {
  for (const [first, before] of [['codex:w1', [/--as codex:w1$/]], [COORD, [/^the repair build .*of DH-2 did not start.*the worktree is locked/, /--as claude:coord$/]]]) {
    const { project } = fixture();
    let holder = first;
    const io = repaired(project, 'completed', [], { ...owes(() => holder), start: () => ({ error: 'the worktree is locked' }) });
    const lines = await pump(project, io, [() => {}, () => { holder = 'codex:w2'; }, () => {}], { builds: 1 });
    const expected = [...before, /^DH-2 is REVIEW, because the repaired merge .* still fails the check test: .* --as codex:w2$/];
    assert.equal(asked(lines).length, expected.length, lines.join('\n'));
    expected.forEach((words, i) => assert.match(asked(lines)[i], words));
    assert.ok(standing(project).some(([, text]) => text === asked(lines).at(-1)), 'the new holder is asked');
    assert.ok(!standing(project).some(([, text]) => /--as (codex:w1|claude:coord)$/.test(text)), 'and the former one no longer');
  }
});

// The requests that concern no task, by the start of their key; every other one names its tasks.
const WITHOUT_TASK = ['`profile:', '`providers:', 'blockKey(reason)', '`journal:', '`next:${e', '`retro:', '`start:${RETRO}', '`retro-waiting:', '`optimise-review:', '`flow:', '`land:size:', '`land:yes:${JSON', "'land:yes:script'"];
// The other sources that hold the words, and why their lines are not the pump's own requests about a task.
const ELSEWHERE = {
  'pump-requests.mjs': 'a comment', 'waiting.mjs': 'hb watch', 'optimise-review.mjs': 'an optimisation draft, no task', 'pump-handoff.mjs': 'the handover to the next pump, no task',
  'release.mjs': 'the refresh conflict, handed to the pump with its task',
};

test('every NEEDS COORDINATOR line the pump can print names its tasks or stands among those without one', () => {
  const code = (name) => fs.readFileSync(path.join(SRC, name), 'utf8').split('\n').filter((l) => !/^\s*\/\//.test(l));
  const pumpCode = code('pump.mjs');
  // The words are printed in two places only: the shared helper and the stop of the private route.
  assert.deepEqual(pumpCode.filter((l) => l.includes('NEEDS COORDINATOR')).map((l) => /(say|print)\(`NEEDS COORDINATOR: \$\{text\}`\)/.exec(l)?.[1] ?? l), ['say', 'print']);
  const calls = pumpCode.flatMap((l) => [...l.matchAll(/\b(?:need|needOnce)\((?!tasks, key)(.*)/g)].map((m) => m[1]));
  assert.ok(calls.length > 40, `${calls.length} requests found`);
  const nameless = calls.filter((c) => !/^\[[^\]]+\], |^laneTasks\(/.test(c));
  assert.deepEqual(nameless.filter((c) => !WITHOUT_TASK.some((key) => c.startsWith(`NO_TASK, ${key}`))), []);
  assert.deepEqual(WITHOUT_TASK.filter((key) => !nameless.some((c) => c.startsWith(`NO_TASK, ${key}`))), [], 'a key no request has any more leaves the list');
  const holders = fs.readdirSync(SRC).filter((f) => f.endsWith('.mjs') && f !== 'pump.mjs' && fs.readFileSync(path.join(SRC, f), 'utf8').includes('NEEDS COORDINATOR'));
  assert.deepEqual(holders.filter((f) => !ELSEWHERE[f]), ['pump-route.mjs'].filter((f) => holders.includes(f)));
  assert.deepEqual(code('release.mjs').filter((l) => l.includes('NEEDS COORDINATOR')).map((l) => /\{ task: id, needs \}/.test(l)), [true]);
});

// The requests about a task that the pump raises in every cycle while they are open; every other one is said once. By the
// start of the key, or, where the key is a variable, with what follows it.
const REPEATED = ['adjudication:', 'decision:', 'groom-retired:', 'groom:', 'groomed:', 'integrate:', 'key, text, { kind });', 'launchRefused:', 'paused:', 'questions:', 'quota:', "release:hold"];
// The kinds that keep a request from standing twice where a place shows it as a decision already.
const KINDS = { 'decision:': 'run-decision', 'fast-lane:': 'fast-lane', 'land:back:': 'land-yes', 'land:yes:': 'land-yes', 'questions:': 'question', 'split:': 'd.kind', 'stale:': 'stopped', '${d.kind}:': 'd.kind' };

test('every request about a task is said once or repeated as listed, and keeps the kind that lets it stand once', () => {
  const source = fs.readFileSync(path.join(SRC, 'pump.mjs'), 'utf8').replace(/^\s*\/\/.*$/gm, '');
  // A call runs to the end of its statement, or to the next call.
  const calls = [...source.matchAll(/\b(need|needOnce|ask)\((?=\[|laneTasks|`)((?:(?!\b(?:need|needOnce|ask)\()[^])*?)[;}]$/gm)].map(([call, helper, args]) => {
    // The key follows the tasks; ask() has it fourth, after what the request waits for, the task and its words.
    const rest = helper === 'ask' ? args.split(', ').slice(3).join(', ') : args.replace(/^(\[[^\]]*\]|laneTasks\([^)]*\)(?=, )|laneTasks\(prep \?\? lane\)), /, '');
    const key = /^[`']/.test(rest) ? /^.((?:\$\{d\.kind\}:)?[^$`':]*(?::(?:yes|hold|back))?:?)/.exec(rest)[1] : `${rest};`.slice(0, 40);
    return { helper, key, kind: /\{ kind: '([\w-]+)' \}/.exec(call)?.[1] ?? /\b(d\.kind)\)/.exec(call)?.[1] };
  });
  const keys = (helper) => [...new Set(calls.filter((c) => c.helper === helper).map((c) => c.key))].sort();
  assert.ok(keys('needOnce').length > 20, `${keys('needOnce').length} requests said once found`);
  assert.deepEqual(keys('need'), [...REPEATED].sort());
  assert.deepEqual(keys('needOnce').filter((k) => REPEATED.includes(k)), [], 'raised in every cycle, but said once here');
  assert.deepEqual(Object.fromEntries(calls.filter((c) => c.kind).map((c) => [c.key, c.kind]).sort()), Object.fromEntries(Object.entries(KINDS).sort()));
});
