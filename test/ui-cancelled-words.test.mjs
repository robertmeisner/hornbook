// DH-2908: a run somebody cancelled is called cancelled in the history of its task and beside the failed attempts, with or without
// a name on record, and Fun mode tells of no landing that held no task. Everything is drawn in this process from a run
// journal in a test folder, or from a state given to the model.
import assert from 'node:assert/strict';
import test from 'node:test';
import { draw } from '../src/ui-assets/fun/draw.mjs';
import { moments } from '../src/ui-assets/fun/now.mjs';
import { amount, stateAt } from '../src/ui-assets/fun/past.mjs';
import { tasksHref, tasksView } from '../src/ui-tasks.mjs';
import { WORKFLOWS_VIEW } from '../src/ui-workflows.mjs';
import { endedList } from '../src/ui-workflows-failed.mjs';
import { noRuns } from './ui-page-helpers.mjs';
import { MIN, T0, box, iso, writeJournal } from './ui-workflow-helpers.mjs';

const RUN = (n) => `${String(n).padStart(8, '0')}-0000-4000-8000-${String(n).padStart(12, '0')}`;
const NAMED = { rowExtra: { cancelledBy: 'human:pat' }, recordExtra: { status: 'cancelled' } };
const NO_NAME = { rowExtra: { cancelledBy: 'name not supplied' }, recordExtra: { status: 'cancelled' } };
const FAILED = { recordExtra: { status: 'failed', nodes: { implement: 'failed' }, problems: ['checks failed'] } };
const text = (html) => html.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
const projectOf = (name, runs) => {
  const dir = box(name).root;
  writeJournal(dir, box(`${name}-journal`), runs.map((r) => ({ task: 'DH-5', verdict: 'blocked', ...r })));
  return { key: 'shop', name: 'shop', ledger: 'abc123def4567890', needsYou: [], agentQueue: [], done: [], dir };
};

// ---- the history of a task ----

// The builds the timeline names, each as [run, words], and the list "All receipts" under it.
function builds(project, receipts) {
  const history = receipts.map(([n, outcome, min]) => ({ type: 'run', at: iso(-min * MIN), outcome, role: 'coordinator', receipt: `receipts/DH-5/${n}-${min}.json`, actor: { kind: 'agent', id: 'claude:builder', session: RUN(n) } }));
  const show = { id: 'DH-5', owner: 'claude:owner', meta: { title: 'A task' }, sections: { description: 'Short.', acceptance: [], questions: '', notes: '' }, derived: { stage: 'IMPLEMENTING', advice: [], open: {} } };
  const read = ([what]) => ({ list: { tasks: [] }, show, findings: { advice: [] } })[what] ?? { history };
  const html = tasksView(project, { read, selected: 'DH-5', ctx: { now: T0 }, href: (over) => tasksHref('shop', { task: 'DH-5', layout: 'list', ...over }) });
  const [timeline, raw] = html.split('id="task-history"')[1].split('<details class="all-receipts">');
  return { told: [...timeline.matchAll(/<a href="\/p\/shop\/workflows\/run\/([^"]+)">(Build [^<]+)<\/a>/g)].map((m) => [m[1], m[2]]),
    raw: [...raw.split('</details>')[0].matchAll(/<span class="outcome">([^<]*)<\/span>/g)].map((m) => m[1]) };
}

test('the history of a task calls a cancelled build cancelled, and says of every other build what its record says', () => {
  const project = projectOf('history', [{ run: RUN(1), at: iso(-50 * MIN), ...NAMED }, { run: RUN(2), at: iso(-40 * MIN), ...NO_NAME }, { run: RUN(3), at: iso(-30 * MIN), ...FAILED }]);
  const { told, raw } = builds(project, [[1, 'blocked', 50], [2, 'blocked', 40], [3, 'blocked', 30], [4, 'blocked', 20]]);
  assert.deepEqual(told, [[RUN(1), 'Build cancelled'], [RUN(2), 'Build cancelled'], [RUN(3), 'Build blocked'], [RUN(4), 'Build blocked']], 'cancelled with a name, without one, ended blocked, and one that no journal row describes');
  assert.deepEqual(raw, Array(4).fill('blocked'), 'the list of all receipts shows the records as they are');
});

test('of a run that was taken up again, the history calls only the cancelled try cancelled', () => {
  const project = projectOf('history-tries', [{ run: RUN(1), at: iso(-60 * MIN), ...FAILED }, { run: RUN(1), launch: false, attempt: 1, at: iso(-40 * MIN), ...NAMED }, { run: RUN(1), launch: false, attempt: 2, at: iso(-20 * MIN), verdict: 'passed' }]);
  assert.deepEqual(builds(project, [[1, 'blocked', 61], [1, 'blocked', 41], [1, 'passed', 21]]).told.map(([, said]) => said), ['Build blocked', 'Build cancelled', 'Build passed']);
});

// ---- the list of what failed or was cancelled ----

async function finished(runs) {
  const project = projectOf('ended', runs.map((r, i) => ({ run: RUN(i + 1), task: `DH-${i + 1}`, at: iso(-(i + 1) * MIN), ...r })));
  const page = await endedList(project, { now: T0, ownRuns: noRuns }, 'failed', async () => ({ tasks: [] }));
  const row = (n) => new RegExp(`<tr[^>]*data-key="failed:shop:${RUN(n)}"[^>]*>[\\s\\S]*?</tr>`).exec(page)?.[0] ?? '';
  return { heading: text(/<h2>(Failed or cancelled, last 24 hours[\s\S]*?)<\/h2>/.exec(page)[1]), row };
}

test('the list counts a run cancelled without a name as cancelled, and says that no name was recorded', async () => {
  for (const [what, run] of [['no name in the journal', { recordExtra: { status: 'cancelled' } }], ['a caller that gave none', NO_NAME], ['a verdict that says so', { verdict: 'cancelled', recordExtra: { status: 'cancelled' } }],
    ['a verdict that says so after a step had failed', { verdict: 'cancelled', recordExtra: { status: 'cancelled', nodes: { implement: 'failed' } } }]]) {
    const { heading, row } = await finished([run]);
    assert.equal(heading, 'Failed or cancelled, last 24 hours 1 cancelled', `${what}: one cancelled run and no failed or open one`);
    assert.match(row(1), /^<tr[^>]* data-settled/, what);
    assert.match(row(1), /<span class="sign sign-stopped">[\s\S]*?Cancelled<\/span>/, what);
    assert.match(text(row(1)), /Cancelled · no name recorded /, what);
    assert.doesNotMatch(row(1), /sign-failed|<strong>Open<|name not supplied/, what);
  }
});

test('the list names who cancelled a run, and a run that a spending limit stopped still counts as failed', async () => {
  const { heading, row } = await finished([NAMED, { rowExtra: { stopped: 'budget' }, recordExtra: { status: 'cancelled', stopped: 'budget' } }]);
  assert.equal(heading, 'Failed or cancelled, last 24 hours 1 open · 1 failed · 1 cancelled');
  assert.match(text(row(1)), /Cancelled · human:pat/);
  assert.match(row(2), /sign-failed[\s\S]*<strong>Open<\/strong>/);
});

// ---- Fun mode ----

test('Fun mode tells of a landing only when it held a task: in no notice, line, mark or word of the replay', () => {
  const at = (min) => new Date(T0 - min * MIN).toISOString();
  const given = (id, tasks) => ({ kind: 'landing-ended', id, tasks, outcome: 'given up', brought: [], begun: at(9), at: at(3) });
  const live = (lately = []) => ({ at: at(0), computer: { cpu: null, places: null }, projects: [{ key: 'shop', name: 'shop', release: null, waiting: 0, waits: [], stages: {}, tasks: [], runs: [], landing: null, lately, unknown: [] }] });
  const pastOf = (events, landing = null) => ({ at: at(0), projects: [{ key: 'shop', name: 'shop', events, tasks: {}, landing, unknown: [] }] });
  const lines = (html) => [...html.matchAll(/<li data-key="lately:[\s\S]*?<\/li>/g)].map((m) => text(m[0]));
  const seen = (tasks) => {
    const event = given('land-1', tasks), now = live([{ kind: 'landing', id: event.id, tasks, outcome: event.outcome, at: event.at }]), history = pastOf([event]);
    const page = draw(now, { at: null, history }), then = stateAt(live(), history, T0 - 2 * MIN);
    return { notices: moments(live(), now).map((m) => m.text), lines: lines(page), marks: [...(/<span class="fun-marks"[^>]*>([\s\S]*?)<\/span>/.exec(page)?.[1] ?? '').matchAll(/<i class="([^"]+)"/g)].map((m) => m[1]),
      replay: then.projects[0].lately.map((e) => e.id), under: stateAt(live(), history, T0 - 5 * MIN).projects[0].landing?.id ?? null, much: amount(history, T0 - 5 * MIN) };
  };
  assert.deepEqual(seen(['DH-1']), { notices: ['The landing of DH-1 was given up'], lines: ['The landing of DH-1 was given up 3 min ago'], marks: ['failure'], replay: ['land-1'], under: 'land-1', much: 2 });
  assert.deepEqual(seen([]), { notices: [], lines: [], marks: [], replay: [], under: null, much: 0 });
  assert.equal(stateAt(live(), pastOf([], { id: 'land-2', tasks: [], begun: at(9) }), T0 - 5 * MIN).projects[0].landing, null, 'a landing that is open and holds no task yet');
});
