// The runs a backlog recorded, as the pages of a project opened by its address show them (DH-3071): from the receipts on a
// real throwaway remote to Workflows, a run, a task, Metrics and Live.
import assert from 'node:assert/strict';
import test from 'node:test';
import { said } from './ui-fun-fixture.mjs';
import { addressOf, openPages, recordRun, shared } from './ui-remote-fixture.mjs';
import { ways } from '../src/ui-assets/fun/past.mjs';

const HOUR = 3600000, PASSED = 'aaaaaaaa-0000-4000-8000-000000000001', BLOCKED = 'bbbbbbbb-0000-4000-8000-000000000002', OLD = 'cccccccc-0000-4000-8000-000000000003';
const ago = (hours) => new Date(Date.now() - hours * HOUR).toISOString();
const row = (html, id) => said([...html.matchAll(/<tr[\s\S]*?<\/tr>/g)].map(([tr]) => tr).find((tr) => tr.includes(id)) ?? '');

test('recorded runs show their end, result, tokens and cost, and a start only where one was recorded', async (t) => {
  const { remote, project } = shared();
  const used = { run: { input: 90000, output: 10000, costUsd: 2.5 }, nodes: [{ node: 'implement', model: 'opus', input: 90000, output: 10000 }] };
  recordRun(project, 'DH-3', { run: OLD, at: ago(30), startedAt: ago(31), verdict: 'passed' });
  recordRun(project, 'DH-3', { run: BLOCKED, at: ago(5), verdict: 'blocked' });
  recordRun(project, 'DH-3', { run: PASSED, at: ago(2), startedAt: ago(4), verdict: 'passed', tokens: used, spend: { usd: 2.5 } });
  const page = await openPages(t, { remotes: [addressOf(remote)] }), [key] = page.keys, at = (rest) => `/p/${key}/${rest}`;
  await page.started();

  const list = await page.main(at('workflows'));
  assert.match(row(list, PASSED), /DH-3 .*Passed.*2 h ago 2 h 00 min 100\.0k \$2\.50/);
  assert.equal([...list.matchAll(/class="dash" title="[^"]*recorded[^"]*"/g)].length >= 3, true, 'each dash says that nothing was recorded');
  assert.match(row(list, BLOCKED), /DH-3 .*Blocked.*5 h ago — — —/, 'no start, tokens or cost is made up');
  const passed = said(await page.main(at(`workflows/run/${PASSED}`))), blocked = said(await page.main(at(`workflows/run/${BLOCKED}`)));
  assert.match(passed, /Passed/);
  assert.match(passed, /2 h 00 min/);
  assert.match(blocked, /Blocked/);
  assert.match(blocked, /Start, time and cost not recorded\./);
  for (const text of [passed, blocked]) assert.doesNotMatch(text, /hb run|--resume|Recorded sources are not read/, 'no command that does not work here');
  assert.match(said(await page.main(at('task/DH-3'))), /Workflow runs.*Passed.*Blocked/);

  const metrics = said(await page.main(at('metrics?days=7')));
  assert.match(metrics, /Build 3 runs 67% passed .* 100\.0k tokens from 1 of 3 runs \$2\.50 cost from 1 of 3 runs/);
  assert.match(said(await page.main(at('metrics?days=14'))), /Runs of the last 14 days/);

  // Live counts the builds that began in the last day: of the three runs only one did and says so, and DH-1 was taken today (DH-3104).
  const history = JSON.parse((await page.get(`/hb-ui/fun/history.json?project=${key}`)).html);
  const [own] = history.projects, runs = own.events.filter((e) => e.kind.startsWith('run-'));
  assert.deepEqual(runs.map((e) => [e.id, e.kind]), [[OLD, 'run-started'], [OLD, 'run-ended'], [BLOCKED, 'run-ended'], [PASSED, 'run-started'], [PASSED, 'run-ended']]);
  const begun = ways(history, Date.parse(history.at)).filter((w) => w.to === 'Build and review').flatMap((w) => w.day);
  assert.deepEqual(begun.map((m) => [m.task, m.at]).sort(), [['DH-1', own.events.find((e) => e.step === 'claim').at], ['DH-3', runs[3].at]]);
});

test('a backlog that recorded no run says so in words of the backlog, and a damaged record leaves the others', async (t) => {
  const { remote, project } = shared(), page = await openPages(t, { remotes: [addressOf(remote)] }), [key] = page.keys;
  await page.started();
  for (const at of ['workflows', 'metrics', 'task/DH-1']) assert.match(said(await page.main(`/p/${key}/${at}`)), /The backlog recorded no run/, at);
  recordRun(project, 'DH-1', { run: PASSED, at: ago(1), verdict: undefined });
  recordRun(project, 'DH-1', { run: BLOCKED, at: ago(2), verdict: 'blocked' });
  page.forward(61);
  const html = await page.sees(`/p/${key}/workflows`, (body) => { page.tick(); return body.includes(BLOCKED); }, 'the new run');
  assert.ok(!html.includes(PASSED));
});
