// DH-1849: the pump starts a conflict repair in every cycle, with or without --land: at once for an open lane's conflict
// with origin itself (withIntegration), and for a closed lane the coordinator landed; never for another coordinator's task.
import assert from 'node:assert/strict';
import test from 'node:test';
import { pumpCycle } from '../src/pump.mjs';

const NOW = Date.parse('2026-12-10T18:00:00Z');
const at = (minutesAgo) => new Date(NOW - minutesAgo * 60000).toISOString();
const ACTOR = 'claude:coordinator';

// One project's facts as plain values: `open` and `closed` answer the open lane's and the closed lanes' conflicts per read.
// `runs` are the runs live at the start and `total` the pump's --total, so a test can hold every place for a cycle.
// DH-1856: `releaseOn` is pump.release and `activated` the time of the newest activation commit on origin's integration branch.
function pumpFake({ open = () => [], closed = () => [], verify = [], roles = {}, land = false, runs = [], total, releaseOn, activated }) {
  const calls = [], lines = [];
  let n = 0;
  const io = {
    runs: () => runs.map((r) => ({ ...r })),
    recorded: () => new Map(),
    start(workflow, task) {
      calls.push(`start ${workflow} ${task}`);
      const id = `run-${++n}`;
      runs.push({ id, workflow, task, status: 'running', live: true, stale: false, started: NOW, ended: NOW });
      return { run: id };
    },
    propose: () => ({ ids: [], free: 0 }),
    roles: (id) => roles[id] ?? { coordinator: ACTOR, po: 'human:po' },
    refining: () => [],
    status: () => ({ stage: 'VERIFY', condition: null }),
    brief: () => ({ claims: [], decisions: [], next: [] }),
    running: () => [],
    launches: () => ({ tasks: [], unnamed: [] }),
    max: () => 3,
    verifying: () => verify.map((id) => ({ id, condition: null })),
    openConflicts: () => open(),
    conflicts: () => closed(),
    ...(releaseOn !== undefined && { releaseOn: () => releaseOn }),
    ...(activated && { activated }),
    lane(sub) {
      calls.push(`lane ${sub}`);
      if (sub === 'status') return { lane: null };
      throw new Error(`unexpected lane command ${sub}`);
    },
  };
  const memo = { said: new Set(), tried: new Set() };
  const cycle = async () => {
    const result = await pumpCycle({ actor: ACTOR, builds: 0, grooms: 0, total, land, io, memo, now: NOW, say: (line) => lines.push(line) });
    await result.landing;
  };
  const repairs = (task) => calls.filter((c) => c === `start hornbook-conflict ${task}`);
  return { calls, lines, cycle, repairs, runs };
}

test('open lane: a conflict with origin itself is repaired at once, an unmarked one waits for the landing', async () => {
  const p = pumpFake({
    verify: ['DH-10', 'DH-12'],
    open: () => [{ task: 'DH-10', at: at(5), withIntegration: true }, { task: 'DH-12', at: at(5), withIntegration: false }],
  });
  await p.cycle();
  assert.equal(p.repairs('DH-10').length, 1, p.lines.join('\n'));
  assert.equal(p.repairs('DH-12').length, 0, p.lines.join('\n'));
});

test('without --land: a lane the coordinator landed, first seen in the second cycle, gets one repair and no second one', async () => {
  let reads = 0;
  const p = pumpFake({ verify: ['DH-11'], closed: () => (++reads >= 2 ? [{ task: 'DH-11', at: at(20) }] : []) });
  await p.cycle();
  assert.equal(p.repairs('DH-11').length, 0, p.lines.join('\n'));
  await p.cycle();
  assert.equal(p.repairs('DH-11').length, 1, p.lines.join('\n'));
  await p.cycle();
  await p.cycle();
  assert.equal(p.repairs('DH-11').length, 1, p.lines.join('\n'));
});

test('another coordinator\'s task: its closed-lane conflict starts no repair and is named once with its coordinator and PO', async () => {
  const p = pumpFake({
    land: true,
    verify: ['DH-13'],
    roles: { 'DH-13': { coordinator: 'claude:other', po: 'human:other' } },
    closed: () => [{ task: 'DH-13', at: at(20) }],
  });
  await p.cycle();
  await p.cycle();
  assert.equal(p.repairs('DH-13').length, 0, p.lines.join('\n'));
  const named = p.lines.filter((l) => l.includes('DH-13') && l.includes('claude:other') && l.includes('human:other'));
  assert.equal(named.length, 1, p.lines.join('\n'));
});

test('--total: a repair met by a full project is started in a later cycle once a place is free, and only once', async () => {
  const build = { id: 'other', workflow: 'hornbook-task', task: 'DH-99', status: 'running', live: true, stale: false, started: NOW, ended: NOW };
  const p = pumpFake({ total: 1, runs: [build], verify: ['DH-11'], closed: () => [{ task: 'DH-11', at: at(20) }] });
  await p.cycle();
  assert.equal(p.repairs('DH-11').length, 0, p.lines.join('\n'));
  p.runs.splice(p.runs.indexOf(build), 1);
  await p.cycle();
  await p.cycle();
  assert.equal(p.repairs('DH-11').length, 1, p.lines.join('\n'));
});

// DH-1856: under pump.release a release follows each landing and regenerates files such as hornbook.lock.json, so a task
// a landed lane left out is repaired once origin's integration branch holds that release, or 20 minutes after the landing.
test('pump.release: a landed lane\'s left-out task waits, with one line, for an activation on origin after the landing, then is repaired once', async () => {
  let activation = at(10);
  const p = pumpFake({ releaseOn: true, activated: () => activation, verify: ['DH-11'], closed: () => [{ task: 'DH-11', at: at(6), landed: at(5) }] });
  await p.cycle();
  await p.cycle();
  assert.equal(p.repairs('DH-11').length, 0, p.lines.join('\n'));
  const told = p.lines.filter((l) => l.includes('DH-11'));
  assert.equal(told.length, 1, p.lines.join('\n'));
  assert.match(told[0], /wait.*release/);
  activation = at(1);
  await p.cycle();
  await p.cycle();
  assert.equal(p.repairs('DH-11').length, 1, p.lines.join('\n'));
});

test('pump.release: a release that has not reached origin 20 minutes after the landing holds the repair no longer, with one line naming the limit', async () => {
  const p = pumpFake({ releaseOn: true, activated: () => null, verify: ['DH-11'], closed: () => [{ task: 'DH-11', at: at(22), landed: at(21) }] });
  await p.cycle();
  await p.cycle();
  assert.equal(p.repairs('DH-11').length, 1, p.lines.join('\n'));
  assert.equal(p.lines.filter((l) => l.includes('DH-11') && l.includes('20 minutes')).length, 1, p.lines.join('\n'));
});

// DH-1897: only a clash in a file a release writes, or one recorded without files, waits for the release.
test('pump.release: a landed lane\'s clash in ordinary files is repaired in the first cycle, with no wait line', async () => {
  const p = pumpFake({ releaseOn: true, activated: () => at(10), verify: ['DH-11'], closed: () => [{ task: 'DH-11', at: at(6), landed: at(5), files: ['src/x.mjs'] }] });
  await p.cycle();
  assert.equal(p.repairs('DH-11').length, 1, p.lines.join('\n'));
  assert.equal(p.lines.filter((l) => /wait.*release/.test(l)).length, 0, p.lines.join('\n'));
  await p.cycle();
  assert.equal(p.repairs('DH-11').length, 1, p.lines.join('\n'));
});

for (const [name, files] of [['a clash that includes hornbook.lock.json', ['src/x.mjs', 'hornbook.lock.json']], ['a clash recorded without files', []]]) {
  test(`pump.release: ${name} waits, with one line, for an activation on origin after the landing, then is repaired once`, async () => {
    let activation = at(10);
    const p = pumpFake({ releaseOn: true, activated: () => activation, verify: ['DH-11'], closed: () => [{ task: 'DH-11', at: at(6), landed: at(5), files }] });
    await p.cycle();
    await p.cycle();
    assert.equal(p.repairs('DH-11').length, 0, p.lines.join('\n'));
    const told = p.lines.filter((l) => l.includes('DH-11'));
    assert.equal(told.length, 1, p.lines.join('\n'));
    assert.match(told[0], /wait.*release/);
    activation = at(1);
    await p.cycle();
    assert.equal(p.repairs('DH-11').length, 1, p.lines.join('\n'));
  });
}
