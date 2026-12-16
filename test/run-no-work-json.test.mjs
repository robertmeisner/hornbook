// DH-2245: a launch that starts nothing prints its plain sentence, or under --json one object a program reads by
// `status` alone (docs/guide/run-no-work.md). Runs bin/hb.mjs on fixture ledgers with a stand-in Archon that only
// logs its calls; no provider or network.
import assert from 'node:assert/strict';
import test from 'node:test';
import { fixtures } from './backlog-helpers.mjs';
import { launcher } from './run-launcher.mjs';

const GROOM = 'DH-1 no longer waits for a groom: it is READY; nothing launched';
const ADJUDICATE = 'DH-1 has no open material task findings; nothing to adjudicate';
const KEYS = ['message', 'problems', 'recorded', 'status', 'verdict'];

const cases = [
  ['a pump-marked groom of a READY task', () => fixtures.ready(), { HB_PUMP_GROOM: '1' }, ['hornbook-groom', '--task', 'DH-1'], GROOM],
  ['an adjudication of a task with no open findings', () => fixtures.tasks(1), {}, ['hornbook-adjudicate', '--task', 'DH-1'], ADJUDICATE],
];

for (const [name, fixture, env, args, sentence] of cases) {
  test(`${name} prints its sentence, or one no-work object under --json, and starts no Archon`, () => {
    const l = launcher(fixture());
    const plain = l.run(env, ...args);
    assert.equal(plain.status, 0, plain.stderr);
    assert.equal(plain.stdout, `${sentence}\n`, 'only the sentence');

    const json = l.run(env, ...args, '--json');
    assert.equal(json.status, 0, json.stderr);
    const out = JSON.parse(json.stdout);
    assert.deepEqual(Object.keys(out).sort(), KEYS);
    assert.equal(out.status, 'no-work');
    assert.equal(out.verdict, 'no-work');
    assert.deepEqual(out.problems, []);
    assert.equal(out.recorded, null);
    assert.equal(out.message, sentence);
    assert.deepEqual(l.started(), [], 'Archon is never started');
    assert.equal(l.runs(), false, 'no run is recorded');
  });
}
