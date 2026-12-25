// DH-2932: the Workflows list, a run's page and the Overview say plainly how a run ended, from run journals and run
// records as `hb run --cancel` and a usage limit leave them. The pages are drawn in this process from fixture folders
// with a fixed clock: no server, no network, no model and no Archon.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { statePath } from '../src/names.mjs';
import { OVERVIEW_VIEW } from '../src/ui-overview.mjs';
import { WORKFLOWS_VIEW } from '../src/ui-workflows.mjs';
import { noMetrics, noRuns } from './ui-page-helpers.mjs';
import { MIN, T0, box, iso, writeJournal } from './ui-workflow-helpers.mjs';

const RUN = (n) => `${String(n).padStart(8, '0')}-0000-4000-8000-${String(n).padStart(12, '0')}`;
const text = (html) => html.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();

// ---- how a run ended ----

const LIMIT = "Loop iteration 1 failed: Loop 'implement' iteration 1 failed: the provider's usage or credit limit is used up until 2026-12-02 09:00: You've hit your weekly limit";
const LIMITED = { implement: 'failed', verify: 'failed', 'final-gate': 'failed' };
// hb writes a pause without a time; giving the run up adds the line of the cancel and no verdict (src/detach.mjs).
const PAUSED = { verdict: 'paused', at: null, recordExtra: { status: 'paused', nodes: { implement: 'completed', decide: 'running' } } };
const cancelLine = (n, by, min) => ({ run: RUN(n), cancelLaunch: `l-${RUN(n).slice(0, 6)}`, cancelledBy: by, at: iso(-min * MIN) });

// The project of `runs`, each { n, ... } a journal row of test/ui-workflow-helpers.mjs, with `lines` after them. Each run
// has its folder in an Archon workspace of the project, so its page may read it; `files` maps names in it to text.
const artifactsOf = (name, n) => path.join(process.env.ARCHON_HOME, 'hornbook-engines', '0.17.1', 'workspaces', 'o', name, 'artifacts', 'runs', RUN(n));
function projectOf(name, runs, lines = []) {
  const dir = box(name).root;
  writeJournal(dir, { root: dir }, runs.map(({ n, recordExtra, files = {}, ...r }) => {
    const artifacts = artifactsOf(name, n), run = RUN(n);
    fs.mkdirSync(artifacts, { recursive: true });
    for (const [file, body] of Object.entries({ 'run-record.json': JSON.stringify({ run, workflow: 'hornbook-task', verdict: r.verdict, ...recordExtra }), ...files })) fs.writeFileSync(path.join(artifacts, file), body);
    return { run, task: `DH-${n}`, record: false, rowExtra: { artifacts }, ...r };
  }));
  fs.appendFileSync(statePath(dir, 'runs.jsonl'), lines.map((l) => `${JSON.stringify(l)}\n`).join(''));
  return { key: 'shop', name: 'shop', ledger: 'abc123def4567890', needsYou: [], agentQueue: [], done: [], dir };
}
const route = (project, rest = [], query = '') => WORKFLOWS_VIEW.route({ project, parts: ['p', 'shop', 'workflows', ...rest], query: new URLSearchParams(query), ctx: { now: T0, ownRuns: noRuns } });
const listed = (html) => new Map([...html.matchAll(/<tr data-run="([^"]+)"[\s\S]*?<\/tr>/g)].map(([row, run]) => [run, text(/<td class="run-state">([\s\S]*?)<\/td>/.exec(row)?.[1] ?? row)]));
const badge = (html) => text(/<h1>([\s\S]*?)<\/h1>/.exec(html)[1]);
const why = (html) => text(/<dt>Why it stopped<\/dt><dd>([\s\S]*?)(?:<details|<\/dd>)/.exec(html)?.[1] ?? '');
const overview = (project) => OVERVIEW_VIEW.route({ project, parts: ['p', 'shop', 'overview'], ctx: { now: T0, ownRuns: noRuns }, projects: [project], read: async () => ({ tasks: [] }), metrics: noMetrics });

test('a run given up while it was paused reads Cancelled in the list, on its page and in the Overview', async () => {
  const project = projectOf('given-up', [{ n: 1, ...PAUSED }, { n: 2, ...PAUSED }, { n: 3, ...PAUSED }], [cancelLine(1, 'human:pat', 20), cancelLine(2, 'name not supplied', 30)]);
  const states = listed(await route(project));
  assert.match(states.get(RUN(1)), /Cancelled/, 'given up by a person with a name');
  assert.match(states.get(RUN(2)), /Cancelled/, 'given up without a name');
  assert.match(states.get(RUN(3)), /Paused/, 'one that still waits stays paused');
  assert.deepEqual([...listed(await route(project, [], 'verdict=cancelled')).keys()], [RUN(1), RUN(2)], 'the Cancelled filter finds them');
  assert.deepEqual([...listed(await route(project, [], 'verdict=paused')).keys()], [RUN(3)], 'the Paused filter leaves them out');
  const [named, nameless, waiting] = await Promise.all([1, 2, 3].map((n) => route(project, ['run', RUN(n)])));
  assert.match(badge(named), /Cancelled$/);
  assert.equal(why(named), 'Cancelled by human:pat.');
  assert.match(badge(nameless), /Cancelled$/);
  assert.equal(why(nameless), 'Cancelled; who did it was not recorded.');
  assert.match(badge(waiting), /Paused$/);
  const page = text(await overview(project));
  assert.match(page, /2 cancelled/);
  assert.match(page, /Cancelled · human:pat/);
});

test('a run that went on after the cancel line keeps the state it reached', async () => {
  const again = { launch: `l-${RUN(1).slice(0, 6)}`, run: RUN(1), workflow: 'hornbook-task', task: 'DH-1', recovery: 'resume', attempt: 1 };
  const passed = { run: RUN(1), workflow: 'hornbook-task', verdict: 'passed', attempt: 1, at: iso(-5 * MIN) };
  const project = projectOf('went-on', [{ n: 1, ...PAUSED }, { n: 2, ...PAUSED }], [again, cancelLine(1, 'human:pat', 20), passed]);
  assert.match(badge(await route(project, ['run', RUN(1)])), /Passed$/);
});

test('a run stopped at a usage limit without a name says it was stopped, and one that really failed still says so', async () => {
  const limited = (status) => ({ verdict: 'blocked', recordExtra: { status, nodes: LIMITED, nodeErrors: { implement: LIMIT }, problems: ['gate verify is failed'] } });
  const project = projectOf('limit-stop', [
    { n: 1, at: iso(-10 * MIN), ...limited('cancelled') },
    { n: 2, at: iso(-20 * MIN), ...limited('failed') },
    { n: 3, at: iso(-30 * MIN), verdict: 'blocked', recordExtra: { status: 'cancelled', nodes: LIMITED, nodeErrors: { implement: 'the unit tests failed' }, problems: ['gate verify is failed'] } },
  ]);
  const states = listed(await route(project));
  assert.match(states.get(RUN(1)), /Cancelled/, 'stopped while it waited for the limit');
  assert.match(states.get(RUN(2)), /Blocked/, 'ended by the limit itself');
  assert.match(states.get(RUN(3)), /Blocked/, 'a step really failed');
  const page = await route(project, ['run', RUN(1)]);
  assert.match(badge(page), /Cancelled$/);
  assert.match(why(page), /^Cancelled after the step implement had failed: /);
  assert.match(badge(await route(project, ['run', RUN(2)])), /Blocked$/);
  assert.match(text(await overview(project)), /1 cancelled/);
});
