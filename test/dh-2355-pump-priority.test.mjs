// DH-2355: a pump keeps the processor priority of the session that starts it. The pump records its niceness in its status
// file, and hb brief's pump line and hb doctor name it when it is above 0. Expected live values are the test process's own
// niceness, never a fixed number, because builds run lowered (DH-2354); injected status records use fixed values.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { brief, briefText } from '../src/brief.mjs';
import { doctor } from '../src/doctor.mjs';
import { monitorStatus } from '../src/pump-monitor.mjs';
import { observePump } from '../src/pump-status.mjs';
import { git } from '../src/util.mjs';
import { fixtures } from './backlog-helpers.mjs';
import { TEST_TMP } from './temp-root.mjs';

process.env.HB_FETCH_WINDOW = '0';

const ACTOR = 'claude:coordinator';
const NOW = '2000-01-01T00:00:00.000Z';
// A live pump status record as the pump writes it: builds 14, grooms 2, landing.
const live = (over = {}) => ({ schema: 1, pid: 4242, phase: 'sleeping', lastCycleAt: NOW, phaseAt: NOW, builds: 14, grooms: 2, land: true, held: [], ...over });
const dir = path.join(TEST_TMP, 'dh-2355-pump-priority');
assert.ok(git(TEST_TMP, 'init', '-q', dir).ok);
const read = (status) => monitorStatus(dir, { now: Date.parse(NOW), limits: { checkSeconds: 3600 },
  io: { readStatus: () => status, probe: async () => ({ pid: status.pid }), readInFlight: () => ({ runs: [], unavailable: {} }) } });
const { project } = fixtures.tasks(0);
const pumpLineOf = (monitor) => briefText(brief(project, { fetch: false, now: NOW, archon: { runs: () => ({ runs: [] }), get: () => ({}) }, monitor }), NOW)
  .split('\n').find((l) => l.startsWith('pump:'));

test("status file records the pump's niceness", { skip: process.platform === 'win32' }, async () => {
  const io = { max: () => 14, runs: () => [], recorded: () => new Map(), refining: () => [], launches: () => ({ tasks: [], unnamed: [] }),
    brief: () => ({ claims: [], next: [], delegations: [], settings: { pumpConfirm: { value: true, source: 'default' } }, decisions: [] }),
    propose: () => ({ ids: [], free: 0 }), verifying: () => [], holds: () => [], start: () => ({ noWork: 'nothing' }),
    roles: () => ({ coordinator: ACTOR, po: ACTOR, version: 'a'.repeat(64), material: 0 }), claim() { throw new Error('nothing is claimed here'); },
    poolWaiting: () => [], fastLane: () => false };
  const file = path.join(dir, '.hornbook', 'monitor', 'pump-status.json');
  const written = [];
  // The status as written at start (before the first cycle) and as the cycle left it.
  await observePump(dir, ACTOR, { env: {}, say: () => {}, sleep: async () => {}, drift: () => { written.push(JSON.parse(fs.readFileSync(file, 'utf8'))); return { release: 'hornbook-0.0.1', fingerprint: 'x' }; },
    lock: async () => async () => {}, io, once: true, land: true });
  written.push(JSON.parse(fs.readFileSync(file, 'utf8')));
  for (const s of written) assert.equal(s.niceness, os.getPriority(), JSON.stringify(s));
});

test('brief names a lowered pump', async () => {
  const line = pumpLineOf(await read(live({ niceness: 15 })));
  assert.ok(line.startsWith('pump: idle (no run in flight); builds 14, grooms 2, landing; '), line);
  assert.ok(line.includes('niceness 15'), line);
  assert.ok(line.includes('normal priority'), line);
});

test('brief adds nothing at normal priority', async () => {
  const plain = 'pump: idle (no run in flight); builds 14, grooms 2, landing';
  assert.equal(pumpLineOf(await read(live({ niceness: 0 }))), plain);
  assert.equal(pumpLineOf(await read(live())), plain);
  assert.equal(pumpLineOf(await read(live({ niceness: null }))), plain);
});

test('doctor warns about a lowered pump', () => {
  const project = fs.mkdtempSync(path.join(TEST_TMP, 'doctor-'));
  const pumpLines = (pumpStatus) => doctor(project, {
    external: { projects: () => [], spend: () => ({ usd: 0, tokens: 0, runs: 0, dayUsd: 5, dayTokens: 1000 }), load: () => ({ load15: 0, cores: 20 }), running: () => 0, pumpStatus },
  }).warnings.filter((w) => w.startsWith('pump:'));
  const lines = pumpLines(() => live({ pid: process.pid, niceness: 15 }));
  assert.equal(lines.length, 1, String(lines));
  assert.ok(lines[0].includes('niceness 15'), lines[0]);
  assert.ok(lines[0].includes(`process ${process.pid}`), lines[0]);
  assert.ok(lines[0].includes('normal priority'), lines[0]);
  assert.deepEqual(pumpLines(() => live({ pid: process.pid, niceness: 0 })), []);
  assert.deepEqual(pumpLines(() => live({ pid: process.pid, niceness: 15, phase: 'ended' })), []);
  // No status file, an unreadable one, and a reader that throws add no warning and no error.
  assert.deepEqual(pumpLines(() => null), []);
  assert.deepEqual(pumpLines(() => new Error('the pump status file is unreadable')), []);
  assert.deepEqual(pumpLines(() => { throw new Error('boom'); }), []);
});

test('doctor trusts the lock holder over the status pid when the caller probed the lock', () => {
  const project = fs.mkdtempSync(path.join(TEST_TMP, 'doctor-'));
  const pumpLines = (pumpHolder) => doctor(project, {
    external: { projects: () => [], spend: () => ({ usd: 0, tokens: 0, runs: 0, dayUsd: 5, dayTokens: 1000 }), load: () => ({ load15: 0, cores: 20 }), running: () => 0,
      pumpStatus: () => live({ pid: process.pid, niceness: 15 }), pumpHolder },
  }).warnings.filter((w) => w.startsWith('pump:'));
  assert.equal(pumpLines({ pid: process.pid }).length, 1);
  // No pump holds the lock, another process does, or the probe failed: the status pid's process is not the pump.
  assert.deepEqual(pumpLines(null), []);
  assert.deepEqual(pumpLines({ pid: process.pid + 1 }), []);
  assert.deepEqual(pumpLines(new Error('the pump lock did not answer')), []);
});
