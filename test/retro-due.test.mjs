// The delivery retrospective's cadence (DH-1459): the deliveryRetro setting, the due rule and the pump's start.
import assert from 'node:assert/strict';
import test from 'node:test';
import { deliveryRetroSetting } from '../src/manifest.mjs';
import { pumpCycle, startArgs } from '../src/pump.mjs';
import { journalRetroFacts, retroDue } from '../src/retro-due.mjs';

const NOW = Date.parse('2026-12-03T12:00:00Z');
const ago = (hours) => new Date(NOW - hours * 3600000).toISOString();
const ACTOR = 'claude:coordinator';
const DEFAULTS = { everyHours: 72, everyAccepted: 10, everyLanded: 10, off: false };

test('an absent deliveryRetro gives 72 hours, 10 accepted, 10 landed, on', () => {
  assert.deepEqual(deliveryRetroSetting({ name: 'p' }), DEFAULTS);
  assert.deepEqual(deliveryRetroSetting({ deliveryRetro: { everyHours: null, off: true } }), { ...DEFAULTS, everyHours: null, off: true });
});

test('a bad deliveryRetro value is refused naming its key', () => {
  for (const [value, key] of [
    [{ everyDays: 3 }, 'deliveryRetro.everyDays'],
    [{ everyHours: 0 }, 'deliveryRetro.everyHours'],
    [{ everyAccepted: 2.5 }, 'deliveryRetro.everyAccepted'],
    [{ everyLanded: -1 }, 'deliveryRetro.everyLanded'],
    [{ off: 'yes' }, 'deliveryRetro.off'],
    [[], 'deliveryRetro'],
  ]) assert.throws(() => deliveryRetroSetting({ deliveryRetro: value }, 'hornbook.json'), (e) => e.message.startsWith(`hornbook.json: ${key} `), JSON.stringify(value));
});

// A period that began `hours` ago with `accepted` and `landed` events inside it, and one of each before it.
const facts = ({ hours = 1, accepted = 0, landed = 0, lastRetro = ago(hours), firstRun = ago(500) } = {}) => ({
  lastRetro, firstRun, now: NOW,
  accepted: [ago(600), ...Array.from({ length: accepted }, () => ago(0.5))],
  landed: [ago(600), ...Array.from({ length: landed }, () => ago(0.5))],
});

test('the first threshold reached since the last retrospective makes it due', () => {
  const hours = retroDue(DEFAULTS, facts({ hours: 72 }));
  assert.equal(hours.due, true);
  assert.equal(hours.reached, 'hours');
  assert.deepEqual(hours.progress, { hours: { value: 72, every: 72 }, accepted: { value: 0, every: 10 }, landed: { value: 0, every: 10 } });
  assert.equal(hours.since, ago(72));
  assert.deepEqual([retroDue(DEFAULTS, facts({ accepted: 10 })).reached, retroDue(DEFAULTS, facts({ landed: 10 })).reached], ['accepted', 'landed']);
});

test('nothing reached is not due', () => {
  const r = retroDue(DEFAULTS, facts({ hours: 71.9, accepted: 9, landed: 9 }));
  assert.deepEqual([r.due, r.reached], [false, null]);
  assert.deepEqual(r.progress, { hours: { value: 71, every: 72 }, accepted: { value: 9, every: 10 }, landed: { value: 9, every: 10 } });
});

test('a null threshold is left out, and off is never due', () => {
  const r = retroDue({ ...DEFAULTS, everyHours: null }, facts({ hours: 500 }));
  assert.deepEqual([r.due, r.progress.hours], [false, { value: 500, every: null }]);
  assert.equal(retroDue({ ...DEFAULTS, off: true }, facts({ hours: 500, accepted: 50, landed: 50 })).due, false);
});

test('with no earlier retrospective the period starts at the first recorded run', () => {
  const r = retroDue(DEFAULTS, facts({ lastRetro: null, firstRun: ago(700) }));
  assert.deepEqual([r.due, r.reached, r.since, r.progress.accepted.value, r.progress.landed.value], [true, 'hours', ago(700), 1, 1]);
  const young = retroDue(DEFAULTS, facts({ lastRetro: null, firstRun: ago(10) }));
  assert.deepEqual([young.due, young.progress.accepted.value], [false, 0]);
});

test('the journal gives the last passed retrospective, the first run and the passed integrations', () => {
  const rows = [
    { launch: 'l1', workflow: 'hornbook-task', at: ago(100) },
    { run: 'r1', workflow: 'hornbook-retro', verdict: 'passed', at: ago(50) },
    { run: 'r2', workflow: 'hornbook-retro', verdict: 'blocked', at: ago(10) },
    { run: 'i1', workflow: 'hornbook-integrate', verdict: 'passed', at: ago(20) },
    { run: 'i2', workflow: 'hornbook-integrate', verdict: 'blocked', at: ago(15) },
    { run: 'x', at: 'not a time' },
  ];
  assert.deepEqual(journalRetroFacts(rows), { lastRetro: ago(50), firstRun: ago(100), integrated: [ago(20)] });
  assert.deepEqual(journalRetroFacts([]), { lastRetro: null, firstRun: null, integrated: [] });
});

// The pump's facts for a cycle with no build or groom place: only the delivery retrospective can start.
// `waiting` answers each read of the reports whose proposals wait (DH-3017) and `kept` is what the status file holds.
function retroPump(setting, { profile, error, waiting, kept = {} } = {}) {
  const runs = [], starts = [], lines = [];
  const io = {
    runs: () => runs.map((r) => ({ ...r })),
    recorded: () => new Map(),
    brief: () => ({ claims: [], decisions: [], next: [] }),
    refining: () => [],
    launches: () => ({ tasks: [], unnamed: [] }),
    retro: () => ({ setting, lastRetro: null, firstRun: ago(100), accepted: [], landed: [] }),
    start(workflow, task, receipt, profile) {
      starts.push(startArgs(workflow, task, ACTOR, profile));
      if (error) return { error };
      runs.push({ id: `retro-${starts.length}`, workflow, status: 'running', live: true, stale: false, started: NOW, ended: NOW });
      return { run: `retro-${starts.length}` };
    },
    ...(waiting && { waitingReports: waiting, askedReports: () => kept.asked ?? [], reportsAsked: (ids) => { kept.asked = ids; } }),
  };
  const memo = { said: new Set(), tried: new Set() };
  const cycle = (now) => pumpCycle({ actor: ACTOR, builds: 0, grooms: 0, io, memo, now, profile, say: (line) => lines.push(line) });
  return { cycle, starts, lines };
}

test('a due cycle starts one hornbook-retro run with no task, and none while it runs', async () => {
  const p = retroPump(DEFAULTS);
  await p.cycle(NOW);
  assert.deepEqual(p.starts, [['run', 'hornbook-retro', '--as', ACTOR]]);
  await p.cycle(NOW + 3600000);
  assert.equal(p.starts.length, 1);
  assert.ok(p.lines.some((l) => /delivery retrospective started: run retro-1/.test(l)), p.lines.join('\n'));
});

// DH-2194: the command printed for a refused retrospective start runs on the pump's own profile, and on none without one.
test('a refused retrospective start names the pump profile in its start command, and none without one', async () => {
  for (const [profile, option] of [['claude-personal', ' --profile claude-personal'], [undefined, '']]) {
    const p = retroPump(DEFAULTS, { profile, error: 'refused' });
    await p.cycle(NOW);
    assert.deepEqual(p.lines.filter((l) => l.startsWith('NEEDS COORDINATOR:')), [
      `NEEDS COORDINATOR: the delivery retrospective did not start: refused; start it with hb run hornbook-retro${option} --as ${ACTOR}`,
    ]);
  }
});

test('an off project starts no delivery retrospective', async () => {
  const p = retroPump({ ...DEFAULTS, off: true });
  await p.cycle(NOW);
  assert.deepEqual(p.starts, []);
});

// DH-3017: a report of the last seven days whose proposals wait for a decision.
const WAITS = { run: 'retro-9', at: ago(2), waiting: 2, total: 3 };
const asks = (p) => p.lines.filter((l) => /delivery report/.test(l));

test('a report with waiting proposals is asked about once: not every cycle, not after a restart, and with the cadence off', async () => {
  let reports = [WAITS];
  const kept = {};
  const p = retroPump({ ...DEFAULTS, off: true }, { waiting: () => reports, kept });
  await p.cycle(NOW);
  assert.deepEqual(asks(p), [`NEEDS COORDINATOR: delivery report retro-9 of ${WAITS.at.slice(0, 10)}: 2 of 3 proposals wait for a decision; list them with hb retro retro-9`]);
  await p.cycle(NOW + 3600000);
  assert.equal(asks(p).length, 1);
  // A new pump on the same status file asks only about the report that came since, and forgets one that no longer waits.
  reports = [{ run: 'retro-10', at: ago(1), reason: 'proposals.json is not a list' }];
  const again = retroPump({ ...DEFAULTS, off: true }, { waiting: () => reports, kept });
  await again.cycle(NOW + 7200000);
  assert.equal(asks(again).length, 1);
  assert.match(asks(again)[0], /^NEEDS COORDINATOR: delivery report retro-10 of .* is unknown \(proposals\.json is not a list\)/);
  assert.deepEqual(kept.asked, ['retro-10']);
});

test('reports that cannot be read at all are said once, and what was asked before is kept', async () => {
  const kept = { asked: ['retro-9'] };
  const p = retroPump({ ...DEFAULTS, off: true }, { waiting: () => { throw new Error('the journal is locked'); }, kept });
  await p.cycle(NOW);
  await p.cycle(NOW + 3600000);
  assert.deepEqual(asks(p), ['NEEDS COORDINATOR: the delivery reports of the last seven days could not be read: the journal is locked; whether their proposals wait is unknown until they can']);
  assert.deepEqual(kept.asked, ['retro-9']);
});
