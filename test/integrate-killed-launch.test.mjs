// DH-2748: hb ended between writing a landing's journal and Archon making its run. Such a launch has no run to bind, so it
// is closed once it is older than the 30 minutes within which a run could still start.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { git } from './backlog-helpers.mjs';
import { COORD, fixture, hb, journal, journalDir, journalFiles, originMain, ROOT, untilSupervisorsEnd, useArchon, verifies } from './integrate-helpers.mjs';
import { builderIdentity } from '../src/build.mjs';
import { deliver } from '../src/deliver.mjs';
import { importHost } from '../src/host.mjs';
import { cancelLaunch, launchIntegrate, recoverLaunch } from '../src/integrate.mjs';

Object.assign(process.env, { HB_HEAVY_CHECKS: '0', HB_TEST_CHECK_GRACE_MS: '0' });
const MINUTE = 60_000;
const ADMISSION = 'isolated test capacity';
const said = (r) => `${r.stdout}${r.stderr}`;
const bases = (p) => git(p.project, 'branch', '--list', 'hb/integrate-base/*', '--format=%(refname:short)').split('\n').filter(Boolean);

// A landing cut off `minutes` ago: the journal and the base branch are written and Archon was never started.
function killedLaunch(p, minutes) {
  const { file, ...j } = launchIntegrate(p.project, { task: 'DH-1', actor: COORD, listRuns: () => ({ runs: [], total: 0 }) });
  j.at = new Date(Date.now() - minutes * MINUTE).toISOString();
  fs.writeFileSync(file, JSON.stringify(j));
  return j;
}

// DH-1 built and reviewed by hb deliver, and not landed yet.
async function built() {
  const p = fixture({ delivery: true });
  const archon = useArchon(p);
  process.env.ARCHON_HOME = path.join(archon.state, 'archon-home');
  importHost(ROOT, builderIdentity(), { HB_HOME: process.env.HB_HOME });
  const result = await untilSupervisorsEnd(archon, () => deliver(p.project, 'DH-1', COORD, { admission: ADMISSION, buildOnly: true }));
  assert.equal(result.outcome, 'built', JSON.stringify(result));
  return { p, archon };
}

test('a launch that never became a run is closed and the task is landed', async () => {
  const { p, archon } = await built();
  const { launch } = killedLaunch(p, 31);
  const landed = hb(p, ['deliver', 'DH-1', '--as', COORD, '--admission', ADMISSION]);
  assert.equal(landed.status, 0, said(landed));
  const out = JSON.parse(landed.stdout);
  assert.equal(out.outcome, 'acceptance-required');
  assert.match(landed.stderr, new RegExp(`launch ${launch} never became a run`));
  assert.equal(verifies(p).length, 1);
  assert.deepEqual(journalFiles(p), [`${out.integration.run}.json`]);
  assert.deepEqual(bases(p), []);
  assert.deepEqual(archon.argv().filter((a) => a[0] === 'run').map((a) => a[1]), ['hornbook-task', 'hornbook-integrate']);
});

test('a young launch or an incomplete list closes nothing', async () => {
  const { p } = await built();
  const young = killedLaunch(p, 5);
  const main = originMain(p);
  const kept = (j) => {
    assert.deepEqual(journalFiles(p), [`${j.launch}.json`]);
    assert.deepEqual(journal(p, j.launch), j);
    assert.deepEqual(bases(p), [j.base]);
  };
  const free = new Date(Date.parse(young.at) + 30 * MINUTE).toISOString();
  for (const args of [['deliver', 'DH-1', '--as', COORD, '--admission', ADMISSION], ['run', '--recover-launch', young.launch, '--as', COORD]]) {
    const early = hb(p, args);
    assert.equal(early.status, 1, said(early));
    assert.ok(early.stderr.includes(free), `${args[0]} names ${free}: ${said(early)}`);
    assert.match(early.stderr, /may still start/);
    // Waiting is the whole next step of a delivery: a recovery now is refused for the same reason (DH-2852).
    if (args[0] === 'deliver') {
      assert.ok(JSON.parse(early.stdout).nextAction.includes(`after ${free}, run hb deliver DH-1`), said(early));
      assert.doesNotMatch(said(early), /--recover-launch|fix what it reports/);
    }
    kept(young);
  }
  assert.equal(originMain(p), main);

  const old = { ...young, at: new Date(Date.now() - 31 * MINUTE).toISOString() };
  fs.writeFileSync(path.join(journalDir(p), `${old.launch}.json`), JSON.stringify(old));
  const run = (id, message = old.message) => ({ id, workflow_name: 'hornbook-integrate', user_message: message });
  const recover = (listing) => recoverLaunch(p.project, old.launch, COORD, () => listing);
  for (const listing of [
    { runs: [run('other', 'another task')], total: 2 },
    { runs: [], total: 0, scopeFallback: true },
    { runs: [] },
    { runs: [run('run-1'), run('run-2')], total: 2 },
    null,
  ]) {
    assert.throws(() => recover(listing), { code: 'ambiguous-launch' }, JSON.stringify(listing));
    kept(old);
  }
  const stopped = await deliver(p.project, 'DH-1', COORD, { admission: ADMISSION, recover: (project, launch, actor) => recoverLaunch(project, launch, actor, () => ({ runs: [], total: 0, scopeFallback: true })) });
  assert.ok(stopped.reason.includes(`hb run --recover-launch ${old.launch} --as ${COORD}`), JSON.stringify(stopped));
  kept(old);
  // Archon lists the newest runs first and only as many as asked for, so a match past the first page is still found.
  const rows = [...Array.from({ length: 1000 }, (_, i) => run(`new-${i}`, 'another task')), run('run-1')];
  const bound = recoverLaunch(p.project, old.launch, COORD, (limit) => ({ runs: rows.slice(0, limit), total: rows.length }));
  assert.equal(bound.run, 'run-1');
  assert.deepEqual(journalFiles(p), ['run-1.json']);
});

test('a launch stopped before its run was named is cleared by the named command', () => {
  const p = fixture();
  useArchon(p);
  const j = killedLaunch(p, 31);
  cancelLaunch(p.project, j, null);
  assert.equal(journal(p, j.launch).refusal.code, 'ambiguous-launch');
  const again = hb(p, ['run', 'hornbook-integrate', '--task', 'DH-1', '--as', COORD]);
  assert.equal(again.status, 1, said(again));
  assert.match(again.stderr, /integrate refused \[run-unfinished\]/);
  assert.ok(again.stderr.includes(`hb run --recover-launch ${j.launch} --as ${COORD}`), said(again));
  const other = hb(p, ['run', '--recover-launch', j.launch, '--as', 'claude:other']);
  assert.equal(other.status, 1, said(other));
  assert.match(other.stderr, /integrate refused \[wrong-actor\]/);
  assert.deepEqual(journalFiles(p), [`${j.launch}.json`]);
  const cleared = hb(p, ['run', '--recover-launch', j.launch, '--as', COORD]);
  assert.equal(cleared.status, 0, said(cleared));
  assert.match(cleared.stdout, /never became a run/);
  assert.match(cleared.stdout, /hb deliver DH-1/);
  assert.deepEqual(journalFiles(p), []);
  assert.deepEqual(bases(p), []);
});
