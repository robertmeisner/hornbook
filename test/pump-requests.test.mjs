// DH-2980: a request the pump names to the coordinator stands in hb brief, hb report and the panel's With agents list
// until it is dealt with. The real pump and its status file run in-process over fake facts, and the places read a small
// real ledger, so each case fails when a request is lost, kept too long or shown twice.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { brief, briefText } from '../src/brief.mjs';
import { projectIo } from '../src/pump.mjs';
import { agentItems, openRequests, pumpRequests, taskFacts } from '../src/pump-requests.mjs';
import { monitorDir, observePump } from '../src/pump-status.mjs';
import { report, render } from '../src/report.mjs';
import { boardView } from '../src/ui-board.mjs';
import { splitWaiting } from '../src/ui-project.mjs';
import { tasksView } from '../src/ui-tasks.mjs';
import { git, makeReady, setup, snapshot, task, taskPath } from './backlog-helpers.mjs';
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
    board: agents(boardView(project, { now: Date.now(), read: () => ({ tasks }) })),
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

test('the two requests after a completed conflict repair go when the task is decided on by hand', async () => {
  const failedRecheck = { ...HAND, id: 'recheck-1', status: 'failed', started: Date.now() - 30000, ended: Date.now() - 20000 };
  for (const [more, over, asks] of [
    [[failedRecheck], {}, /^the recheck recheck-1 of DH-2 after the hornbook-conflict run repair-1 failed/],
    [[], { repairBuild: () => ({ check: 'test' }), status: () => ({ stage: 'VERIFY', condition: null, claim: { actor: { id: 'codex:w1' } } }) }, /^DH-2: check test fails .* held by codex:w1/],
  ]) {
    const { project } = fixture();
    const seen = [], look = () => { seen.push(open(project).length); };
    const lines = await pump(project, repaired(project, 'completed', [...more], over), [look, () => {
      look();
      task(project, ['start-hold', 'DH-2', '--reason', 'merged by hand'], { as: COORD });
    }, look]);
    assert.match(asked(lines).join('\n'), asks);
    assert.deepEqual(seen, [1, 1, 0], asked(lines).join('\n'));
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

// The requests that concern no task, by the start of their key; every other one names its tasks.
const WITHOUT_TASK = ['`profile:', '`providers:', 'PLUGINS_BLOCK', '`journal:', '`next:${e', '`retro:', '`start:${RETRO}', '`optimise-review:', '`flow:', '`land:size:', '`land:yes:${JSON', "'land:yes:script'"];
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
