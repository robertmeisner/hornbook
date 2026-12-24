// DH-2711: Archon 0.20 names a run while it is pending and makes its workspace afterwards. A detached merge run keeps its
// base branch until it has ended, and one that failed at launch gives its task back once hb reports it.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { git } from './backlog-helpers.mjs';
import { COORD, fixture, hb, journal, runs, untilSupervisorsEnd, useArchon, verifies } from './integrate-helpers.mjs';

const START = ['run', 'hornbook-integrate', '--task', 'DH-1', '--as', COORD];
const said = (r) => `${r.stdout}${r.stderr}`;
const bases = (p) => git(p.project, 'branch', '--list', 'hb/integrate-base/*', '--format=%(refname:short)').split('\n').filter(Boolean);

// Starts a merge run in the background; it is named and pending when this returns.
function start(p, archon) {
  const started = hb(p, START);
  assert.equal(started.status, 0, said(started));
  const [run] = runs(archon);
  assert.equal(run.status, 'pending');
  return run.id;
}

// Lets the stand-in go on to its workspace and returns once the run has ended.
async function letEnd(archon) {
  fs.writeFileSync(path.join(archon.state, 'late.go'), '');
  for (const end = performance.now() + 60000; runs(archon)[0].status === 'pending';) {
    assert.ok(performance.now() < end, 'the run never ended');
    await delay(25);
  }
}

// A merge run that failed at launch whatever hb did with its base branch: the test removes the branch while it is pending.
async function failedLaunch(p, archon) {
  const run = start(p, archon);
  for (const base of bases(p)) git(p.project, 'branch', '-D', base);
  await letEnd(archon);
  return run;
}

const reported = (r) => {
  assert.equal(r.status, 1, said(r));
  assert.match(said(r), /launch-failed: .*Could not create isolated workspace \(fatal: invalid reference: hb\/integrate-base\//);
  assert.match(said(r), /recorded in runs\.jsonl; hb deleted nothing/);
};

test('a detached start keeps its base branch until the engine has made the workspace', async () => {
  const p = fixture();
  const archon = useArchon(p, 'late');
  await untilSupervisorsEnd(archon, async () => {
    const run = start(p, archon);
    const pending = bases(p);
    await letEnd(archon);
    const waited = hb(p, ['run', '--wait', run, '--as', COORD]);
    assert.equal(waited.status, 0, said(waited));
    assert.deepEqual(pending, [journal(p, run).base], 'the base branch is there while the run is pending');
    assert.equal(verifies(p).length, 1);
    assert.deepEqual(bases(p), []);
  });
});

test('a failed launch closes its integration, so the task can be started again', async (t) => {
  for (const how of ['--wait', '--check']) await t.test(how, async () => {
    const p = fixture();
    const archon = useArchon(p, 'late');
    await untilSupervisorsEnd(archon, async () => {
      const run = await failedLaunch(p, archon);
      const report = hb(p, ['run', how, run, '--as', COORD]);
      reported(report);
      archon.mode('merge');
      const again = hb(p, START);
      assert.equal(again.status, 0, said(again));
      assert.ok(said(report).includes('hb run hornbook-integrate --task DH-1'), said(report));
      const { phase, refusal } = journal(p, run);
      assert.deepEqual([phase, refusal?.code], ['refused', 'closed']);
    });
  });
});

test('a failed launch is closed only by those who may close it', async () => {
  const p = fixture();
  const archon = useArchon(p, 'late');
  await untilSupervisorsEnd(archon, async () => {
    const run = await failedLaunch(p, archon);
    const report = hb(p, ['run', '--check', run, '--as', 'claude:other']);
    reported(report);
    assert.match(said(report), /integrate refused \[wrong-actor\]/);
    assert.match(said(report), new RegExp(`the coordinator or PO of DH-1; ${COORD} or they close it`));
    assert.equal(journal(p, run).phase, 'running');
    // The failure is recorded and the integration still open, as an older release left it: the next check frees the task.
    reported(hb(p, ['run', '--check', run, '--as', COORD]));
    assert.equal(journal(p, run).refusal?.code, 'closed');
  });
});
