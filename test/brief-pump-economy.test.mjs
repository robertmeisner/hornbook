// DH-2148: a pump started with --economy records the agent pool's caps in its status file, and hb brief shows the pool
// (total and each capped role) in place of the builds and grooms the Economy pump does not use; the build move counts
// the pool's build role places. A pump without --economy reads as before.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { rankMoves } from '../src/brief-moves.mjs';
import { brief, briefText } from '../src/brief.mjs';
import { monitorStatus } from '../src/pump-monitor.mjs';
import { observePump } from '../src/pump-status.mjs';
import { git } from '../src/util.mjs';
import { fixtures } from './backlog-helpers.mjs';
import { TEST_TMP } from './temp-root.mjs';

process.env.HB_FETCH_WINDOW = '0';

const ACTOR = 'claude:coordinator';
const NOW = '2000-01-01T00:00:00.000Z';
const POOL = { total: 5, roles: { build: 2, 'small-fix': 1, refine: 1 } };
const ECONOMY_WORDS = 'economy: agent pool total 5, build 2, small-fix 1, refine 1';

// A live pump status record as the pump writes it: builds 14 from the ledger's parallel.max, grooms 2.
const live = (over = {}) => ({ schema: 1, pid: 4242, phase: 'sleeping', lastCycleAt: NOW, phaseAt: NOW, builds: 14, grooms: 2, land: true, held: [], ...over });
// One Git repository: the pump writes its status file here, and the monitor read finds its socket address from it.
const dir = path.join(TEST_TMP, 'brief-pump-economy');
assert.ok(git(TEST_TMP, 'init', '-q', dir).ok);
const read = (status) => monitorStatus(dir, { now: Date.parse(NOW), limits: { checkSeconds: 3600 },
  io: { readStatus: () => status, probe: async () => ({ pid: status.pid }), readInFlight: () => ({ runs: [], unavailable: {} }) } });

const { project } = fixtures.tasks(0);
const pumpLineOf = (monitor) => briefText(brief(project, { fetch: false, now: NOW, archon: { runs: () => ({ runs: [] }), get: () => ({}) }, monitor }), NOW)
  .split('\n').find((l) => l.startsWith('pump:'));

test('status file: a pump started with --economy records the pool caps beside economy: true', async () => {
  const io = { max: () => 14, runs: () => [], recorded: () => new Map(), refining: () => [], launches: () => ({ tasks: [], unnamed: [] }),
    brief: () => ({ claims: [], next: [], delegations: [], settings: { pumpConfirm: { value: true, source: 'default' } }, decisions: [] }),
    propose: () => ({ ids: [], free: 0 }), verifying: () => [], holds: () => [], start: () => ({ noWork: 'nothing' }),
    roles: () => ({ coordinator: ACTOR, po: ACTOR, version: 'a'.repeat(64), material: 0 }), claim() { throw new Error('nothing is claimed here'); },
    poolWaiting: () => [], fastLane: () => false };
  await observePump(dir, ACTOR, { env: {}, say: () => {}, sleep: async () => {}, drift: () => ({ release: 'hornbook-0.0.1', fingerprint: 'x' }),
    lock: async () => async () => {}, io, once: true, land: true, economy: POOL });
  const s = JSON.parse(fs.readFileSync(path.join(dir, '.hornbook', 'monitor', 'pump-status.json'), 'utf8'));
  assert.equal(s.economy, true);
  assert.deepEqual(s.pool, POOL);
});

test('brief line: an Economy pump shows the pool places and landing, not builds and grooms', async () => {
  const line = pumpLineOf(await read(live({ economy: true, pool: POOL })));
  assert.ok(line.includes(ECONOMY_WORDS), line);
  assert.ok(line.includes('landing'), line);
  assert.ok(!line.includes('builds ') && !line.includes('grooms '), line);
});

test('build move: an Economy pump counts the build role places', async () => {
  const pump = await read(live({ economy: true, pool: POOL }));
  const moves = rankMoves({ backlog: { decisions: [], plan: { parallel: ['DH-7', 'DH-8'] }, claims: [] }, pump });
  assert.equal(moves[0].action, 'let the pump start 2 builds');
  assert.match(moves[0].reason, /the pump is idle with 2 build places/);
});

test('no --economy: the brief line is as before', async () => {
  const pump = await read(live({ builds: 6, grooms: 3 }));
  assert.deepEqual(pump.settings, { builds: 6, grooms: 3, land: true });
  assert.equal(pumpLineOf(pump), `pump: ${pump.pump.state} (${pump.pump.reason}); builds 6, grooms 3, landing`);
});
