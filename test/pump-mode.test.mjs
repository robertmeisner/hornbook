// DH-1758: the pump status file records how the pump was started (builds, grooms, land), monitorStatus passes it on as
// settings, and hb brief prints it on one `pump:` line beside the classified pump state.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { brief, briefText } from '../src/brief.mjs';
import { monitorStatus } from '../src/pump-monitor.mjs';
import { loweredClause } from '../src/pump-priority.mjs';
import { observePump } from '../src/pump-status.mjs';
import { git } from '../src/util.mjs';
import { fixtures } from './backlog-helpers.mjs';
import { TEST_TMP } from './temp-root.mjs';

// Every backlog read here is local.
process.env.HB_FETCH_WINDOW = '0';

const ACTOR = 'claude:coordinator';
const V = 'a'.repeat(64);
const NOW = '2000-01-01T00:00:00.000Z';

function repo(name) {
  const dir = path.join(TEST_TMP, name);
  assert.ok(git(TEST_TMP, 'init', '-q', dir).ok);
  return dir;
}
const read = (dir) => JSON.parse(fs.readFileSync(path.join(dir, '.hornbook', 'monitor', 'pump-status.json'), 'utf8'));

// A project whose cycles find nothing to start.
const fakeIo = () => ({
  max: () => 3,
  runs: () => [],
  recorded: () => new Map(),
  brief: () => ({ claims: [], next: [], delegations: [], settings: { pumpConfirm: { value: true, source: 'default' } }, decisions: [] }),
  refining: () => [],
  propose: () => ({ ids: [], free: 0 }),
  launches: () => ({ tasks: [], unnamed: [] }),
  roles: () => ({ coordinator: ACTOR, po: ACTOR, version: V, material: 0 }),
  verifying: () => [],
  claim() { throw new Error('nothing is claimed here'); },
  start: () => ({ noWork: 'nothing' }),
  holds: () => [],
});
const options = (over = {}) => ({ env: {}, say: () => {}, sleep: async () => {}, drift: () => ({ release: 'hornbook-0.0.1', fingerprint: 'x' }), lock: async () => async () => {}, io: fakeIo(), ...over });

// The brief of one fixture project with the given monitor result, as text lines.
const { project } = fixtures.tasks(0);
const briefLines = (monitor) => briefText(brief(project, { fetch: false, now: NOW, archon: { runs: () => ({ runs: [] }), get: () => ({}) }, monitor }), NOW).split('\n');

test('status file: a pump started with builds 14, grooms 6 and no --land records them; one without --builds records the ledger\'s number', async () => {
  const dir = repo('settings');
  await observePump(dir, ACTOR, options({ builds: 14, grooms: 6, once: true }));
  const s = read(dir);
  assert.equal(s.builds, 14);
  assert.equal(s.grooms, 6);
  assert.equal(s.land, false);
  const defaults = repo('defaults');
  await observePump(defaults, ACTOR, options({ once: true, land: true }));
  const d = read(defaults);
  assert.equal(d.builds, 3);
  assert.equal(d.grooms, 2);
  assert.equal(d.land, true);
});

test('brief line: a working pump shows its settings, landing or not; a stopped one the command that starts one', async () => {
  const dir = repo('brief');
  let live;
  await observePump(dir, ACTOR, options({ builds: 14, grooms: 6, cycles: 2, sleep: async () => { live = read(dir); } }));
  assert.equal(live.phase, 'sleeping');
  const now = Date.parse(live.lastCycleAt);
  const limits = { checkSeconds: 3600 };
  const status = (s) => monitorStatus(dir, { now, limits, io: { readStatus: () => s, probe: async () => ({ pid: s.pid }), readInFlight: () => ({ runs: [{ id: 'r1', state: 'running' }], unavailable: {} }) } });

  const working = await status(live);
  assert.deepEqual(working.settings, { builds: 14, grooms: 6, land: false });
  assert.equal(working.pump.state, 'working');
  const lines = briefLines(working);
  // DH-2355: the live record holds this test process's own niceness, which a lowered build adds as a clause.
  const lowered = loweredClause(live.niceness);
  assert.ok(lines.includes(`pump: working (1 run in flight: r1); builds 14, grooms 6, not landing (started without --land)${lowered}`), lines.join('\n'));
  // The monitor line is unchanged.
  assert.ok(lines.some((l) => l.startsWith('monitor: not running')), lines.join('\n'));

  const landing = await status({ ...live, land: true });
  assert.ok(briefLines(landing).includes(`pump: working (1 run in flight: r1); builds 14, grooms 6, landing${lowered}`));

  const ended = read(dir);
  const stopped = await monitorStatus(dir, { now, limits, io: { readStatus: () => ended, probe: async () => null, readInFlight: () => ({ runs: [], unavailable: {} }) } });
  assert.equal(stopped.pump.state, 'stopped');
  assert.ok(briefLines(stopped).includes('pump: stopped (ended: limit); start it with hb pump --as <you> --land --continuous --detach'), briefLines(stopped).join('\n'));
  // A pump that runs or whose state is unknown is not to be started (DH-3132).
  for (const lines of [briefLines(landing), briefLines({ ...stopped, pump: { state: 'unavailable', reason: 'test' } })]) assert.doesNotMatch(lines.join('\n'), /start it with hb pump/);
  // A brief without a monitor read prints no pump line.
  assert.equal(briefLines(undefined).some((l) => l.startsWith('pump:')), false);
});
