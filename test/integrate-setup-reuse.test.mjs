// DH-1576: under checkSetup, integration reuses the reviewed run's final-gate full-tier pass only when every record carries
// the same intact successful setup proof; otherwise it runs host setup and checks fresh.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { checksKey } from '../src/archon.mjs';
import { integrationReuse } from '../src/integrate.mjs';
import { GATE_NODE, journal, verifies } from './integrate-helpers.mjs';
import { ordinaryReuse } from './integrate-tier-reuse-helper.mjs';

const SETUP = [process.execPath, '-e', 'require("fs").appendFileSync(process.env.FAKE_CHECK_COUNTER+".setup","s")'];
const marker = () => `${process.env.FAKE_CHECK_COUNTER}.setup`;
const sha = (text) => createHash('sha256').update(text).digest('hex');

test('a checkSetup task with intact final-gate setup proof integrates without host setup or checks', () => {
  const { p, archon, review, before, result, setup } = ordinaryReuse(undefined, { checkSetup: SETUP });
  assert.equal(result.outcome, 'acceptance-required', JSON.stringify(result));
  assert.equal(fs.existsSync(marker()), false, 'the host ran the setup');
  assert.equal(archon.checksRun(), before, 'the host ran a check');
  const sourceSetup = { command: SETUP, outputSha256: sha('setup\n'), log: setup.log };
  const hostChecks = journal(p, result.integration.run).hostChecks;
  assert.ok(hostChecks.length > 0, 'the journal holds no check record');
  for (const c of hostChecks) {
    assert.equal(c.reused, true); assert.equal(c.sourceRun, review.run);
    assert.deepEqual(c.sourceSetup, sourceSetup);
  }
  // The ledger still reads after the verify receipt carries the field, and the receipt's checks carry it too.
  assert.deepEqual(verifies(p).at(-1).checks.map((c) => c.sourceSetup), hostChecks.map(() => sourceSetup));
});

test('missing, changed or failed setup proof is not reused', () => {
  const checks = { test: 'node test', lint: 'node lint' }, tiers = { quick: checks, full: checks, singleTest: ['node', '{test}'] };
  const tree = 'a'.repeat(40), head = 'b'.repeat(40), release = 'r1', setupArgv = ['node', 'setup.js'];
  const key = checksKey(tree, { tier: 'full', contract: tiers }, release);
  const execution = { node: GATE_NODE, platform: process.platform, arch: process.arch, limitSeconds: 3600 };
  const proof = { command: setupArgv, exitCode: 0, timedOut: false, log: '/run/check-setup.log', outputSha256: 'f'.repeat(64) };
  const entry = (name, setup = proof) => ({ name, command: checks[name], exitCode: 0, reused: false, step: 'final-gate', head, tree, key, execution, log: 'readable', ...(setup && { setup }) });
  const record = (setup = proof, other = setup) => ({ run: 'src', verdict: 'passed', provenance: { release }, nodes: { 'final-gate': 'completed' }, outputs: { 'final-gate': `checks key ${key}` }, checks: [entry('test', setup), entry('lint', other)] });
  const options = { tree, head, release, checks, tiers, execution, checkSetup: setupArgv, readable: () => true, digest: (file) => (file === proof.log ? proof.outputSha256 : null) };
  const intact = integrationReuse(record(), options);
  assert.equal(intact?.length, 2, 'intact proof is refused');
  assert.deepEqual(intact.map((c) => c.sourceSetup), [0, 1].map(() => ({ command: setupArgv, outputSha256: proof.outputSha256, log: proof.log })));
  const cases = [
    ['no proof', record(null)],
    ['another argv', record({ ...proof, command: ['node', 'other.js'] })],
    ['exitCode 1', record({ ...proof, exitCode: 1 })],
    ['timedOut true', record({ ...proof, timedOut: true })],
    ['an unreadable log', record(), { ...options, digest: () => null }],
    ['a log whose digest differs', record(), { ...options, digest: () => 'e'.repeat(64) }],
    ['checks with differing proofs', record(proof, { ...proof, outputSha256: 'e'.repeat(64) })],
    ['another release', { ...record(), provenance: { release: 'r2' } }],
    ['another execution contract', record(), { ...options, execution: { ...execution, limitSeconds: 1 } }],
  ];
  for (const [label, value, opts] of cases) assert.equal(integrationReuse(value, opts ?? options), null, label);
});

test('an altered source setup log runs host setup and checks', () => {
  const ctx = ordinaryReuse(({ entry, setupLog }) => {
    fs.writeFileSync(setupLog, 'altered\n');
    return { preview: `checks key ${entry.key}`, checks: [entry] };
  }, { checkSetup: SETUP });
  assert.equal(ctx.result.outcome, 'acceptance-required', JSON.stringify(ctx.result));
  assert.equal(fs.readFileSync(marker(), 'utf8'), 's', 'the host setup did not run once');
  assert.equal(ctx.archon.checksRun(), ctx.before + 1, 'the host check did not run once');
  const hostChecks = journal(ctx.p, ctx.result.integration.run).hostChecks;
  assert.ok(hostChecks.length > 0 && hostChecks.every((c) => c.reused !== true && !c.sourceSetup), JSON.stringify(hostChecks));
});
