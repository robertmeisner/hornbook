// DH-2371: the Tasks page's Links layout reads each card's run state from hb's own run list (ctx.ownRuns), the list the
// board, the Workflows view and the top bar read, so it needs no Archon console and never says one is needed. Route
// renders in-process with a stand-in task read and run list; no console runs (consoleUrl null).
import assert from 'node:assert/strict';
import test from 'node:test';
import { TASKS_VIEW } from '../src/ui-tasks.mjs';

const project = { key: 'shop', name: 'shop', ledger: 'abc123', needsYou: [], agentQueue: [], dir: '' };
const TASKS = [{ id: 'DH-1', title: 'Built', stage: 'IMPLEMENTING' }, { id: 'DH-2', title: 'Refined', stage: 'REFINING' }, { id: 'DH-3', title: 'Idle', stage: 'READY' }];
const read = async (_, args) => (args[0] === 'list' ? { tasks: TASKS } : {});
const run = (id, task, status, at) => ({ id, status, workflow_name: 'hornbook-task', started_at: at, user_message: `Backlog task ${task} (version abc): T` });
const links = (ownRuns) => TASKS_VIEW.route({ project, parts: ['p', 'shop', 'tasks'], query: new URLSearchParams(), ctx: { now: 0, consoleUrl: null, legacy: false, ownRuns }, read });
const runText = (body, id) => {
  const card = new RegExp(`<a class="node" [^>]*data-id="${id}"[^>]*>([\\s\\S]*?)</a>`).exec(body) ?? assert.fail(`a card for ${id}`);
  return /<text class="node-run"[^>]*>([^<]*)<\/text>/.exec(card[1])?.[1] ?? '';
};

test('with no console running, the Links cards show the runs hb lists and no note asks for a console', async () => {
  const body = await links(async () => ({ runs: [run('r-2', 'DH-2', 'paused', '2026-12-18T10:05:00Z'), run('r-1', 'DH-1', 'running', '2026-12-18T10:00:00Z')] }));
  assert.equal(runText(body, 'DH-1'), 'run in progress', 'DH-1 shows running');
  assert.equal(runText(body, 'DH-2'), 'waits on a decision', 'DH-2 shows waiting');
  assert.equal(runText(body, 'DH-3'), '', 'a task with no run shows none');
  assert.ok(!body.includes('No console is running'), 'no console note');
  assert.ok(!body.includes('Run states not shown'), 'no problem line');
});

test('when hb cannot read its run list, the Links layout names that source and no card shows a run state', async () => {
  const body = await links(async () => ({ error: 'the list timed out' }));
  const problem = /<li class="source-problem"><strong>Run states not shown:<\/strong> ([^<]*)<\/li>/.exec(body) ?? assert.fail('a Run states not shown problem');
  assert.match(problem[1], /run list/, 'naming the run source');
  assert.match(problem[1], /the list timed out/, 'and why');
  for (const id of ['DH-1', 'DH-2', 'DH-3']) assert.ok(!['run in progress', 'waits on a decision'].includes(runText(body, id)), `${id} shows no run state`);
  assert.ok(!body.includes('No console is running'), 'no console note');
});
