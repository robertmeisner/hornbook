// DH-1758: when DH-1757's flow facts name landing as the bottleneck, the pump says so on a NEEDS COORDINATOR line at most
// once per 24 hours, and the time of that line is carried in the status file to the next pump on this checkout.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { flowFacts } from '../src/flow-pace.mjs';
import { observePump } from '../src/pump-status.mjs';
import { git } from '../src/util.mjs';
import { TEST_TMP } from './temp-root.mjs';

const ACTOR = 'claude:coordinator';
const V = 'a'.repeat(64);
const HOUR = 3600 * 1000;
const T0 = Date.parse('2026-12-01T12:00:00.000Z');
const WARNING = 'NEEDS COORDINATOR: landing is the bottleneck: ';

function repo(name) {
  const dir = path.join(TEST_TMP, name);
  assert.ok(git(TEST_TMP, 'init', '-q', dir).ok);
  return dir;
}
const read = (dir) => JSON.parse(fs.readFileSync(path.join(dir, '.hornbook', 'monitor', 'pump-status.json'), 'utf8'));

// Two claims in each of the last two days; `landed` says whether each was verified beside it. Three tasks wait at VERIFY.
function flow(landed) {
  return (now) => {
    const at = (ms) => new Date(Date.parse(now) - ms).toISOString();
    const rows = ['DH-1', 'DH-2', 'DH-3', 'DH-4'].flatMap((task, i) => {
      const t = i < 2 ? HOUR : 25 * HOUR;
      return [{ task, type: 'claim', at: at(t) }, ...(landed ? [{ task, type: 'verify', at: at(t) }] : [])];
    });
    return flowFacts(rows, ['DH-5', 'DH-6', 'DH-7'].map((id) => ({ id, stage: 'VERIFY' })), now);
  };
}

// A project whose cycles start nothing, with the given flow read.
const fakeIo = (read) => ({
  max: () => 1,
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
  flow: read,
});

// A pump on dir under an injected clock: each sleep moves the clock by the next of `steps` hours. Returns its warnings,
// each with the clock time it was said at.
async function pumpOn(dir, clock, { landed = false, cycles = 1, steps = [] } = {}) {
  const warnings = [];
  await observePump(dir, ACTOR, {
    builds: 0, grooms: 0, cycles, env: {}, io: fakeIo(flow(landed)), now: () => clock.at,
    say: (line) => { if (line.startsWith(WARNING)) warnings.push({ at: clock.at, line }); },
    sleep: async () => { clock.at += steps.shift() * HOUR; },
    drift: () => ({ release: 'hornbook-0.0.1', fingerprint: 'x' }), lock: async () => async () => {},
  });
  return warnings;
}

test('daily warning: two cycles an hour apart warn once, and a cycle 24 hours after the first warns again', async () => {
  const dir = repo('daily');
  const clock = { at: T0 };
  const warnings = await pumpOn(dir, clock, { cycles: 3, steps: [1, 23] });
  assert.deepEqual(warnings.map((w) => w.at), [T0, T0 + 24 * HOUR]);
  assert.match(warnings[0].line, /^NEEDS COORDINATOR: landing is the bottleneck: \(fewer landed than started 2 days running, VERIFY 3\); land bigger batches/);
  assert.equal(read(dir).flowWarnedAt, new Date(T0 + 24 * HOUR).toISOString());
});

test('no repeat, no false alarm: a pump started again within 24 hours stays quiet, and a flow with no bottleneck warns never', async () => {
  const dir = repo('restart');
  const clock = { at: T0 };
  assert.equal((await pumpOn(dir, clock)).length, 1);
  clock.at = T0 + 2 * HOUR;
  assert.deepEqual(await pumpOn(dir, clock), []);
  assert.equal(read(dir).flowWarnedAt, new Date(T0).toISOString());
  // Past the 24 hours the next pump warns again, so the carried time is what kept the second one quiet.
  clock.at = T0 + 25 * HOUR;
  assert.equal((await pumpOn(dir, clock)).length, 1);

  const calm = repo('calm');
  assert.deepEqual(await pumpOn(calm, { at: T0 }, { landed: true, cycles: 2, steps: [24] }), []);
  assert.equal(read(calm).flowWarnedAt, null);
});
