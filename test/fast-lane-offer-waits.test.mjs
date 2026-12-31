// DH-2401: a fast-lane offer that waits on the coordinator shows where the coordinator looks: hb brief's Best next moves
// names the task with both answers, and the monitor's event feed sends one `needs` event for it. One small real ledger,
// built once; the monitor loop runs in-process with an injected clock and collects its events.
import assert from 'node:assert/strict';
import test from 'node:test';
import { brief, briefText } from '../src/brief.mjs';
import { deliver } from '../src/deliver.mjs';
import * as monitor from '../src/pump-monitor.mjs';
import { render, report } from '../src/report.mjs';
import { splitWaiting } from '../src/ui-project.mjs';
import { importCommits, makeProject, run, snapshot, task, taskFile } from './backlog-helpers.mjs';

process.env.HB_FETCH_WINDOW = '0';

const COORD = 'claude:coord';
const PO = 'human:robert';
const ACCEPT = 'hb task fast-lane DH-1 --attest observable';
const FULL = 'hb task fast-lane DH-1 --full';
// DH-3113: each offer asks this, and says that the full route is the other answer.
const asks = (text) => text.includes('only if no change affects schema, authentication, contracts or safety') && text.includes('the full route is the answer');
const laneOn = (project) => task(project, ['set', 'fastLane', '{"enabled":true}'], { as: PO });
// One task at REFINING, never groomed, whose plan fits the fast lane; the lane is off until laneOn.
const fixture = () => snapshot('fast-lane offer waits', () => {
  const p = makeProject();
  task(p.project, ['init', '--prefix', 'DH'], { as: COORD });
  importCommits(p.remote, 'refs/heads/hb/backlog', [{ files: Object.fromEntries([taskFile('DH-1')]) }]);
  return p;
});
const briefOf = (project) => {
  const now = '2026-12-19T08:00:00.000Z';
  const result = brief(project, { fetch: false, now, archon: { runs: () => ({ runs: [] }), get: () => ({}) }, as: COORD });
  const lines = briefText(result, now).split('\n');
  const start = lines.indexOf('Best next moves');
  return { result, moves: start < 0 ? [] : lines.slice(start + 1, start + 1 + result.nextMoves.length) };
};

test('brief: an eligible fast-lane offer not yet answered is a next move naming the task and both commands', () => {
  const { project } = fixture();
  laneOn(project);
  assert.equal(task(project, ['status', 'DH-1', '--json']).fastLaneProposal?.eligible, true, 'the fixture offers the fast lane');
  const { result, moves } = briefOf(project);
  assert.deepEqual(result.backlog.decisions.map((d) => [d.task, d.kind]), [['DH-1', 'fast-lane']]);
  const offer = moves.filter((l) => l.includes('DH-1') && l.includes(ACCEPT) && l.includes(FULL) && asks(l));
  assert.equal(offer.length, 1, moves.join('\n'));
  // Answered with the full route, the offer is gone.
  task(project, ['fast-lane', 'DH-1', '--full'], { as: COORD });
  assert.deepEqual(briefOf(project).moves.filter((l) => l.includes('fast-lane DH-1')), []);
});

test('brief, task report and the panel name the offer once with both commands until it is answered (DH-2980)', () => {
  const { project } = fixture();
  laneOn(project);
  const offers = (list) => list.filter((i) => i.id === 'DH-1' && i.result.includes('fast-lane DH-1')).map((i) => [i.outcome, i.person, i.waitsOn, i.result.includes(ACCEPT) && i.result.includes(FULL) && asks(i.result)]);
  const places = () => {
    const { needsYou } = task(project, ['report', '--json']);
    return { brief: briefOf(project).moves.filter((l) => l.includes(ACCEPT) && l.includes(FULL) && asks(l)).length, report: offers(needsYou), panel: offers(splitWaiting(needsYou).agentQueue) };
  };
  const offer = [['Fast lane', false, COORD, true]];
  assert.deepEqual(places(), { brief: 1, report: offer, panel: offer });
  task(project, ['fast-lane', 'DH-1', '--full'], { as: COORD });
  assert.deepEqual(places(), { brief: 0, report: [], panel: [] });
});

test('report: the offer keeps the placeholders of its commands in Markdown (DH-2986)', async () => {
  const { project } = fixture();
  laneOn(project);
  const data = await report(project, { now: '2026-12-19T08:00:00.000Z', runs: async () => ({ runs: [] }), env: { ...process.env, DEEPSEEK_API_KEY: '' } });
  const [offer] = data.needsYou.filter((i) => i.outcome === 'Fast lane');
  assert.match(offer.result, /--as <coordinator>/, 'the JSON value stays plain');
  const row = render(data).split('\n').find((l) => l.includes(ACCEPT));
  assert.match(row, /--as `<coordinator>`/);
  assert.doesNotMatch(row.replace(/`[^`]*`/g, ''), /<coordinator>/);
});

test('event: the monitor sends one needs event for the offer and no duplicate on its next read', async () => {
  const { project } = fixture();
  const T0 = Date.parse('2026-12-19T08:00:00.000Z');
  let t = T0, reads = 0;
  const events = [];
  // Read 1 is the monitor's silent baseline with the lane off; the offer appears at read 2 and stays at read 3.
  const readDecisions = async () => {
    if (++reads === 2) laneOn(project);
    return task(project, ['brief', '--json', '--no-fetch']).decisions;
  };
  await monitor.monitorLoop(project, {
    io: { readStatus: () => null, probe: async () => null, readInFlight: () => ({ runs: [], lane: [], unavailable: {} }), readDecisions },
    ticks: 11, now: () => t, hbCode: () => null, limits: { checkSeconds: 3600 }, log: () => {}, append: (e) => events.push(e),
    sleep: async (ms) => { t += ms; await new Promise((r) => setImmediate(r)); },
  });
  assert.equal(reads, 3);
  const needs = events.filter((e) => e.kind === 'needs');
  assert.equal(needs.length, 1, JSON.stringify(events));
  assert.equal(needs[0].task, 'DH-1');
  assert.equal(needs[0].state, 'fast-lane');
  assert.ok(needs[0].detail.includes(ACCEPT) && needs[0].detail.includes(FULL), needs[0].detail);
});

// DH-3083: the next step of a waiting task and hb deliver give one answer. DH-2 waits for DH-1, which is still REFINING.
const waitingTask = (file = 'src/dh-2') => snapshot(`fast-lane offer of a waiting task: ${file}`, () => {
  const p = makeProject();
  task(p.project, ['init', '--prefix', 'DH'], { as: COORD });
  const [name, text] = taskFile('DH-2');
  importCommits(p.remote, 'refs/heads/hb/backlog', [{ files: Object.fromEntries([taskFile('DH-1'), [name, text.replace('dependencies: []', 'dependencies: [DH-1]').replace('src/dh-2', file)]]) }]);
  return p;
});
const nextStepOf = (project, id) => {
  const res = run(project, ['next-step', id], { as: COORD });
  assert.equal(res.status, 0, res.stderr);
  return res.stdout.split('\n').filter(Boolean).map((l) => l.replace(/^next: /, ''));
};
const deliverWaiting = (project) => deliver(project, 'DH-2', COORD, {
  admission: 'the coordinator confirmed the instruction and the capacity', recordAdmission: () => {}, sayAdmission: () => {},
  runs: () => ({ runs: [], total: 0 }), launch: () => assert.fail('nothing is launched'), resume: () => assert.fail('nothing is resumed'),
});
const REFINEMENT = `hb run hornbook-groom --task DH-2 --as ${COORD}`;
// A printed command line, run exactly as printed.
const runPrinted = (project, line) => {
  assert.match(line, /^hb task [\w -]+--as claude:coord$/);
  return task(project, line.split(' ').slice(2, -2), { as: COORD });
};

test('next step: an eligible task that waits on another one is offered the fast lane with the command hb deliver prints (DH-3083)', async () => {
  const { project } = waitingTask();
  laneOn(project);
  const delivered = await deliverWaiting(project);
  assert.equal(delivered.outcome, 'fast-lane-proposed', JSON.stringify(delivered));
  const lines = nextStepOf(project, 'DH-2');
  assert.ok(lines.includes(delivered.command), `${delivered.command} in:\n${lines.join('\n')}`);
  assert.ok(!lines.includes(REFINEMENT), lines.join('\n'));
  assert.ok(asks(lines[lines.indexOf(delivered.command) - 1]), lines.join('\n'));
  // Both commands work as printed; a declined offer is not made again, and an accepted one waits for the approval.
  const full = lines.find((l) => l.includes('--full'));
  assert.ok(delivered.nextAction.includes(full), full);
  runPrinted(project, full);
  assert.ok(nextStepOf(project, 'DH-2').includes(REFINEMENT), 'declined');
  runPrinted(project, delivered.command);
  assert.equal(task(project, ['status', 'DH-2', '--json']).fastLane.selected, true);
});

test('next step: a waiting task the fast lane does not take keeps the refinement command (DH-3083)', async () => {
  const { project } = waitingTask('src/auth/session.mjs');
  assert.ok(nextStepOf(project, 'DH-2').includes(REFINEMENT), 'the lane is off');
  laneOn(project);
  assert.equal(task(project, ['status', 'DH-2', '--json']).fastLaneProposal.eligible, false);
  const lines = nextStepOf(project, 'DH-2');
  assert.ok(lines.includes(REFINEMENT) && !lines.some((l) => l.includes('fast-lane')), lines.join('\n'));
});
