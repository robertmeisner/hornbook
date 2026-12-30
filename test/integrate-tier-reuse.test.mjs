import assert from 'node:assert/strict';
import test from 'node:test';
import { checksKey } from '../src/run-verify.mjs';
import { integrationReuse } from '../src/integrate.mjs';
import { GATE_NODE } from './integrate-helpers.mjs';
import { supervisorsEnded, tierReuse } from './integrate-tier-reuse-helper.mjs';
const EXECUTION = { node: GATE_NODE, platform: process.platform, arch: process.arch, limitSeconds: 3600 };

test('integration reuse requires the full tier key even when quick commands match', () => {
  const tree = 'a'.repeat(40), head = 'b'.repeat(40), release = 'r1';
  const checks = { test: 'node test' }, tiers = { quick: checks, full: checks, singleTest: ['node', '{test}'] };
  const execution = EXECUTION;
  const key = checksKey(tree, { tier: 'full', contract: tiers }, release);
  const record = { verdict: 'passed', provenance: { release }, nodes: { 'final-gate': 'completed' }, outputs: { 'final-gate': `checks key ${key} reused from verify` }, checks: [{ name: 'test', command: checks.test, exitCode: 0, reused: true, head, tree, key, execution, log: 'readable' }] };
  const options = { tree, head, release, checks, tiers, execution, readable: () => true };
  assert.equal(integrationReuse(record, options)?.length, 1);
  const reuse = hostCheckOmitEnv => integrationReuse(record, { ...options, execution: { ...execution, hostCheckOmitEnv } });
  assert.equal(reuse({ report: ['DEMO_SERVICE'] })?.length, 1);
  assert.equal(reuse({ test: ['DEMO_SERVICE'] }), null);
  const quickKey = checksKey(tree, { tier: 'quick', contract: tiers }, release);
  assert.equal(integrationReuse({ ...record, outputs: { 'final-gate': `checks key ${quickKey} reused from implement` }, checks: [{ ...record.checks[0], key: quickKey }] }, options), null);
  assert.equal(integrationReuse(record, { ...options, tiers: { ...tiers, full: { test: 'other' } } }), null);
  assert.equal(integrationReuse(record, { ...options, tiers: { ...tiers, singleTest: ['other', '{test}'] } }), null);
});


test('tiered fast lane reuses full checks', () => tierReuse());

test("the wait for hb's supervisor ends with it, and names its pid at the limit", () => {
  const looks = [[{ pid: 4242 }], []];
  supervisorsEnded({ running: () => looks.shift() });
  assert.equal(looks.length, 0, 'the wait returned while a supervisor still ran');
  assert.throws(() => supervisorsEnded({ running: () => [{ pid: 4242 }] }, { limitMs: 1 }), /pid 4242, still ran 1 ms/);
});
