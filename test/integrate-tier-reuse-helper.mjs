import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { git, task } from './backlog-helpers.mjs';
import { checksKey } from '../src/archon.mjs';
import { builderIdentity } from '../src/build.mjs';
import { importHost } from '../src/host.mjs';
import { CHECK_LIMIT_SECONDS, COORD, fixture, GATE_NODE, hb, journal, ROOT, useArchon } from './integrate-helpers.mjs';

// `hb deliver` returns while the build's detached supervisor may still verify the same run, so a case changes the build's
// files only after this wait: a supervisor that reads half of the change records the build as blocked (DH-2994).
export function supervisorsEnded(archon, { limitMs = 60000 } = {}) {
  const end = performance.now() + limitMs;
  for (let left; (left = archon.running()).length;) {
    assert.ok(performance.now() < end, `hb's supervisor, pid ${left.map(({ pid }) => pid).join(', ')}, still ran ${limitMs} ms after the delivery`);
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25);
  }
}

export function tierReuse(tier) {
const p = fixture({ fastLane: true, delivery: true, tiers: true });
const archon = useArchon(p);
process.env.ARCHON_HOME = path.join(archon.state, 'archon-home');
importHost(ROOT, builderIdentity(), { HB_HOME: process.env.HB_HOME });
const deliver = () => {
  const result = hb(p, ['deliver', 'DH-1', '--as', COORD, '--admission', 'isolated test capacity']);
  assert.equal(result.status, 0, result.stderr + result.stdout);
  return JSON.parse(result.stdout);
};
assert.equal(deliver().outcome, 'attestation-required');
supervisorsEnded(archon);
const history = task(p.project, ['history', '--task', 'DH-1', '--json']);
const review = history.history.filter((r) => r.type === 'review').map((r) => JSON.parse(git(p.project, 'show', `${history.ledger}:${r.receipt}`))).at(-1);
const art = path.join(archon.state, 'arch/artifacts/runs', review.run);
const shared = path.join(p.project, '.harness/releases/test/archon/hornbook/.shared');
const tiers = JSON.parse(fs.readFileSync(path.join(shared, 'check-tiers.json'), 'utf8'));
const tree = git(p.project, 'rev-parse', `${review.head}^{tree}`);
const key = checksKey(tree, { tier, contract: tiers }, 'test');
const log = path.join(art, 'check-test.log');
fs.writeFileSync(log, 'pass');
fs.writeFileSync(path.join(art, 'checks.json'), JSON.stringify([{ name: 'test', command: tiers.full.test, exitCode: 0, reused: true, head: review.head, tree, key, log, execution: { node: GATE_NODE, platform: process.platform, arch: process.arch, limitSeconds: CHECK_LIMIT_SECONDS } }]));
const dbFile = path.join(archon.state, 'db.json');
const db = JSON.parse(fs.readFileSync(dbFile, 'utf8'));
db.details[review.run].nodes.find((n) => n.nodeId === 'final-gate').outputPreview = `checks key ${key} reused from verify`;
fs.writeFileSync(dbFile, JSON.stringify(db));
const diff = task(p.project, ['fast-lane-diff', 'DH-1', '--json']);
task(p.project, ['fast-lane-diff', 'DH-1', '--attest', 'eligible', '--digest', diff.digest], { as: COORD });
const before = archon.checksRun();
const result = deliver();
assert.equal(result.outcome, 'acceptance-required', JSON.stringify(result));
assert.equal(archon.checksRun(), before + (tier === 'quick' ? 1 : 0));
assert.equal(!!journal(p, result.integration.run).hostChecks[0].reused, tier === 'full');
}

// The same reviewed run for an ordinary task with no fast-lane attestation: `evidence` returns the final-gate preview and
// the run's checks.json as the gate leaves them, and the delivery then integrates under a declared admission. With a
// `checkSetup` argv the release configures it and the run's check-setup.log and each record's setup proof are written (DH-1576).
// `integrate: false` stops before that delivery, with the task and its evidence ready for a lane, and `second` adds DH-2 at
// VERIFY (DH-2738).
export function ordinaryReuse(evidence, { checkSetup, integrate = true, second = false } = {}) {
const p = fixture({ delivery: true, tiers: true, ...(checkSetup && { checkSetup }), ...(second && { second }) });
const archon = useArchon(p);
process.env.ARCHON_HOME = path.join(archon.state, 'archon-home');
importHost(ROOT, builderIdentity(), { HB_HOME: process.env.HB_HOME });
task(p.project, ['set', 'admission', 'declared'], { as: 'human:robert' });
const deliver = () => {
  const result = hb(p, ['deliver', 'DH-1', '--as', COORD, '--admission', 'isolated test capacity']);
  assert.equal(result.status, 0, result.stderr + result.stdout);
  return { result: JSON.parse(result.stdout), stderr: result.stderr };
};
assert.equal(deliver().result.outcome, 'admission-required');
supervisorsEnded(archon);
const history = task(p.project, ['history', '--task', 'DH-1', '--json']);
const review = history.history.filter((r) => r.type === 'review').map((r) => JSON.parse(git(p.project, 'show', `${history.ledger}:${r.receipt}`))).at(-1);
const art = path.join(archon.state, 'arch/artifacts/runs', review.run);
const shared = path.join(p.project, '.harness/releases/test/archon/hornbook/.shared');
const tiers = JSON.parse(fs.readFileSync(path.join(shared, 'check-tiers.json'), 'utf8'));
const tree = git(p.project, 'rev-parse', `${review.head}^{tree}`);
const key = checksKey(tree, { tier: 'full', contract: tiers }, 'test');
const execution = { node: GATE_NODE, platform: process.platform, arch: process.arch, limitSeconds: CHECK_LIMIT_SECONDS };
const log = path.join(art, 'check-test.log');
fs.writeFileSync(log, 'pass');
const setupLog = path.join(art, 'check-setup.log');
if (checkSetup) fs.writeFileSync(setupLog, 'setup\n');
const setup = checkSetup && { command: checkSetup, exitCode: 0, timedOut: false, log: setupLog, outputSha256: createHash('sha256').update('setup\n').digest('hex') };
const entry = { name: 'test', command: tiers.full.test, exitCode: 0, reused: false, step: 'final-gate', head: review.head, tree, key, log, execution, ...(setup && { setup }) };
const { preview, checks } = evidence?.({ p, archon, review, art, tiers, tree, key, execution, entry, setupLog }) ?? { preview: `checks key ${key}`, checks: [entry] };
fs.writeFileSync(path.join(art, 'checks.json'), JSON.stringify(checks));
const dbFile = path.join(archon.state, 'db.json');
const db = JSON.parse(fs.readFileSync(dbFile, 'utf8'));
db.details[review.run].nodes.find((n) => n.nodeId === 'final-gate').outputPreview = preview;
fs.writeFileSync(dbFile, JSON.stringify(db));
const before = archon.checksRun();
if (!integrate) return { p, archon, review, shared, log, before };
const { result, stderr } = deliver();
return { p, archon, review, tiers, tree, key, before, result, stderr, setup };
}
