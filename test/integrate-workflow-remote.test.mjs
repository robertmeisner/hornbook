// DH-1075: a project whose manifest names workflowRemote lands on its private remote. hb deliver, hornbook-integrate and
// their recovery read the target, its permission and the ledger there, move the target and the ledger fence in one
// atomic push to it, and record the verify receipt on its ledger; the public origin keeps its main and no Hornbook ref.
import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { git } from './backlog-helpers.mjs';
import { check, COORD, fixture, hb, integrate, journal, originMain, refusal, ROOT, useArchon, verifies } from './integrate-helpers.mjs';
import { ownerGone } from './integrate-recovery-helpers.mjs';
import { privateMain, privateRoute, publicHb } from './private-route-fixture.mjs';
import { builderIdentity } from '../src/build.mjs';
import { importHost } from '../src/host.mjs';
import { targetLock } from '../src/integrate.mjs';

// The fence the landing pushed with the candidate, on the private ledger.
const fenced = (p, j) => git(p.privateRepo, 'log', '--format=%s', 'refs/heads/hb/backlog').split('\n').includes(`Integration fence ${j.intent.attempt}`);

test('single-task landing: hb deliver reaches ACCEPTANCE with the exact checked candidate on the private main', () => {
  const p = privateRoute(fixture({ delivery: true }));
  const archon = useArchon(p);
  process.env.ARCHON_HOME = path.join(archon.state, 'archon-home');
  importHost(ROOT, builderIdentity(), { HB_HOME: process.env.HB_HOME });
  const publicMain = originMain(p);
  const result = hb(p, ['deliver', 'DH-1', '--as', COORD, '--admission', 'isolated test capacity']);
  assert.equal(result.status, 0, result.stderr + result.stdout);
  const out = JSON.parse(result.stdout);
  assert.equal(out.outcome, 'acceptance-required', JSON.stringify(out));
  assert.deepEqual(archon.argv().filter((a) => a[0] === 'run').map((a) => a[1]), ['hornbook-task', 'hornbook-integrate']);
  const j = journal(p, out.integration.run);
  assert.deepEqual([j.route, out.integration.recorded.candidate, privateMain(p)], [p.route.key, j.candidate, j.candidate]);
  assert.equal(git(p.privateRepo, 'show', 'main:docs/change.md'), 'small change');
  const [v, ...more] = verifies(p);
  assert.equal(more.length, 0);
  assert.deepEqual([v.integrated, v.range.base, v.checks.map((c) => [c.candidate, c.exitCode])], [j.candidate, j.target, [[j.candidate, 0]]]);
  assert.ok(fenced(p, j), 'the fence of the same atomic push is on the private ledger');
  assert.deepEqual([originMain(p), publicHb(p)], [publicMain, '']);
});

test('target permission: integration.allow only on the public main of the same name refuses the private landing', async () => {
  const p = privateRoute(fixture(), { allow: false });
  useArchon(p);
  const target = privateMain(p);
  assert.match(git(p.publicRepo, 'show', 'main:harness.json'), /"actors": \[\s*"claude:coord"/);
  assert.equal(await refusal(integrate(p)), 'permission');
  assert.equal(privateMain(p), target);
  assert.equal(verifies(p).length, 0);
});

test('landing recovery: after the private atomic push, the launch actor reconciles and a plain check keeps one verify receipt', async () => {
  const p = privateRoute(fixture());
  useArchon(p);
  const publicMain = originMain(p);
  const launch = hb(p, ['run', 'hornbook-integrate', '--task', 'DH-1', '--as', COORD]);
  assert.equal(launch.status, 0, launch.stderr);
  const { run } = JSON.parse(launch.stdout);
  const killed = hb(p, ['run', '--check', run, '--as', COORD], { HB_TEST_INTEGRATE_CRASH: 'after-push' });
  assert.notEqual(killed.status, 0, killed.stderr);
  const j = journal(p, run);
  assert.deepEqual([j.phase, j.pushProof, privateMain(p)], ['intent', null, j.candidate]);
  assert.ok(fenced(p, j));
  ownerGone(targetLock(p.project, 'main'));
  // Equality alone proves no push of this run; only the launch actor's reconcile closes the window.
  assert.equal(await refusal(check(p, run)), 'ambiguous-update');
  const reconciled = hb(p, ['run', '--check', run, '--as', COORD, '--reconcile']);
  assert.equal(reconciled.status, 0, reconciled.stderr);
  assert.equal((await check(p, run)).recorded.status, 'ACCEPTANCE');
  const [v, ...more] = verifies(p);
  assert.equal(more.length, 0);
  assert.deepEqual([v.run, v.integrated, v.reconciled], [run, j.candidate, true]);
  assert.deepEqual([journal(p, run).phase, privateMain(p), originMain(p), publicHb(p)], ['done', j.candidate, publicMain, '']);
});
