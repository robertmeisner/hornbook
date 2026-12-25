// Which agents Fun mode shows after a build was cut off (DH-2950), over the page server with the rows the run journal
// holds: a build that another one took over is not at work again, a resumed one is, and a failed recovery starts nothing.
import assert from 'node:assert/strict';
import test from 'node:test';
import { stateAt } from '../src/ui-assets/fun/past.mjs';
import { ID, T, clock, project, row, serve } from './ui-fun-fixture.mjs';

const MIN = 60000, OLD = ID(1), NEW = ID(2), at = (minutes) => new Date(T + minutes * MIN).toISOString();
const recovery = (mode, state, minutes, more = {}) => ({ run: OLD, workflow: 'hornbook-task', recovery: mode, attempt: 1, state, at: at(minutes), ...more });
// The build starts at 0 and is cancelled at 12.
const CUT_OFF = [
  { launch: 'l-1', run: OLD, workflow: 'hornbook-task', task: 'DH-1', at: at(0) },
  { run: OLD, cancelLaunch: 'l-1', cancelledBy: 'agent:a', at: at(11.9) },
  { run: OLD, workflow: 'hornbook-task', verdict: 'blocked', cancelledBy: 'agent:a', at: at(12) },
];
// The new build is launched at 13.1, before the rows that say it took over the old one.
const TAKEN_OVER = [
  recovery('adopt', 'starting', 13),
  { launch: 'l-2', run: NEW, workflow: 'hornbook-task', recovery: 'adopt', attempt: 1, sourceRun: OLD, deliveryLaunch: { task: 'DH-1', continuation: { mode: 'adopt', sourceRun: OLD } }, at: at(13.1) },
  recovery('adopt', 'started', 13.2, { continuedBy: NEW }),
  recovery('adopt', 'started', 13.2, { run: NEW, sourceRun: OLD }),
];

// The project with these rows, read `minutes` after the first launch; Archon's list holds no run.
async function shopAt(t, minutes, rows) {
  const time = clock(T + minutes * MIN), shop = project('shop', time, { tasks: [row('DH-1', 'Shorter checkout', 'IMPLEMENTING')] });
  shop.journal(...rows);
  const page = await serve(t, time, [shop]);
  return { present: async () => (await page.project('shop')).runs.map((r) => r.id),
    // The runs the replay shows at each of these minutes, with how long each has been at work.
    replay: async (...times) => {
      const now = await page.now(), history = JSON.parse((await page.get('/hb-ui/fun/history.json')).body);
      return times.map((m) => stateAt(now, history, T + m * MIN).projects[0].runs.map((r) => [r.id, r.minutes]));
    } };
}

test('the replay shows a build until it was cut off and the one that took it over from its launch to its end', async (t) => {
  const page = await shopAt(t, 11 * 60, [...CUT_OFF, ...TAKEN_OVER, { run: NEW, workflow: 'hornbook-task', verdict: 'passed', attempt: 1, at: at(30) }]);
  assert.deepEqual(await page.replay(10, 12.5, 20.1, 31, 10 * 60 + 30), [[[OLD, 10]], [], [[NEW, 7]], [], []]);
});

test('within two minutes after the takeover the present shows one build, not two', async (t) => {
  const page = await shopAt(t, 13.3, [...CUT_OFF, ...TAKEN_OVER]);
  assert.deepEqual(await page.present(), [NEW]);
});

test('a resumed build is at work again, in the replay and in the present', async (t) => {
  const page = await shopAt(t, 13.3, [...CUT_OFF, recovery('resume', 'starting', 13), recovery('resume', 'started', 13.1)]);
  assert.deepEqual(await page.present(), [OLD]);
  assert.deepEqual((await page.replay(12.5, 13.05, 13.2)).map((runs) => runs.map(([id]) => id)), [[], [], [OLD]]);
});

test('a recovery that failed starts nothing, in the replay and in the present', async (t) => {
  for (const mode of ['resume', 'adopt']) {
    const page = await shopAt(t, 13.3, [...CUT_OFF, recovery(mode, 'starting', 13), recovery(mode, 'failed', 13.2, { error: 'refused' })]);
    assert.deepEqual(await page.present(), [], mode);
    assert.deepEqual(await page.replay(10, 13.1, 13.25), [[[OLD, 10]], [], []], mode);
  }
});
