import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { clone, commitOnTaskBranch, fixtures, gate, git, makeReady, refine, task, tmp, writeJsonFile } from './backlog-helpers.mjs';
import { activeClaim } from '../components/backlog/lib/state.mjs';

describe('backlog claims', () => {
  test('overlapping paths refuse the second claim', () => {
    const { project } = fixtures.tasks(2);
    refine(project, 'DH-2', 'claude:coord', { path: 'src/dh-1/sub' });
    for (const id of ['DH-1', 'DH-2']) makeReady(project, id);
    task(project, ['claim', 'DH-1'], { as: 'codex:w1' });
    assert.match(task(project, ['claim', 'DH-2'], { as: 'codex:w2', fail: true }), /overlap DH-1/);
  });

  test('release allows a takeover that continues on the same task branch and baseline', () => {
    const { project } = fixtures.claimed();
    const baseline = task(project, ['status', 'DH-1', '--json']).batchBaseline;
    commitOnTaskBranch(project, 'DH-1');
    assert.match(task(project, ['release', 'DH-1', '--reason', 'x'], { as: 'codex:w9', fail: true }), /may not release/);
    task(project, ['release', 'DH-1', '--reason', 'reassigned'], { as: 'claude:coord' });
    assert.match(task(project, ['claim', 'DH-1'], { as: 'codex:w2', fail: true }), /not READY/);
    task(project, ['ready', 'DH-1', '--channel', 'readmit'], { as: 'human:robert' });
    task(project, ['claim', 'DH-1'], { as: 'codex:w2' });
    const s = task(project, ['status', 'DH-1', '--json']);
    assert.equal(s.claim.actor.id, 'codex:w2');
    assert.equal(s.claim.baseline, baseline);
    assert.equal(s.stage, 'REVIEW');
  });

  test('the holder claims again after a new task version is approved, and the claim counts for that version', () => {
    const { project } = fixtures.claimed();
    const before = task(project, ['status', 'DH-1', '--json']);
    commitOnTaskBranch(project, 'DH-1');
    // The integration branch moves on between the two claims; the renewal must not take its new head as baseline.
    git(project, 'checkout', '-q', '-B', 'move-main', 'origin/main');
    git(project, 'commit', '-q', '--allow-empty', '-m', 'main moves on');
    git(project, 'push', '-q', 'origin', 'HEAD:refs/heads/main');
    assert.notEqual(git(project, 'rev-parse', 'HEAD'), before.claim.baseline);
    refine(project, 'DH-1', 'claude:coord', { description: 'Do DH-1, said more exactly.' });
    const dir = tmp();
    task(project, ['record', 'DH-1', 'grill', '--file', writeJsonFile(dir, 'g.json', { findings: [] })], { as: 'claude:reviewer', env: { HB_SESSION: 's-rev' } });
    task(project, ['ready', 'DH-1', '--channel', 'chat: "Publish READY again"'], { as: 'human:robert' });
    assert.notEqual(task(project, ['status', 'DH-1', '--json']).version, before.version);
    assert.deepEqual(gate(project, 'DH-1', 'IMPLEMENTING').reasons, ['the claim is for another version']);
    task(project, ['claim', 'DH-1'], { as: 'codex:w1' });
    const s = task(project, ['status', 'DH-1', '--json']);
    assert.equal(gate(project, 'DH-1', 'IMPLEMENTING').ok, true);
    assert.equal(s.claim.actor.id, 'codex:w1');
    assert.notEqual(s.claim.receipt, before.claim.receipt);
    assert.equal(s.claim.baseline, before.claim.baseline);
    assert.equal(s.batchBaseline, before.batchBaseline);
    assert.deepEqual(s.superseded, []);
    // Another actor's claim is still superseded, and the holder stays the holder.
    assert.match(task(project, ['claim', 'DH-1'], { as: 'codex:w2', fail: true }), /is claimed by codex:w1/);
  });

  test('the claim walk: the holder renews, the holder stays as first recorded, another actor stays superseded', () => {
    const c = (id, file, more = {}) => ({ type: 'claim', actor: { id, session: 's1' }, file, ...more });
    const walk = activeClaim([c('a', '1', { taskVersion: 'v1' }), c('b', '2'), { ...c('a', '3', { taskVersion: 'v2' }), actor: { id: 'a', session: 'unknown' } }]);
    assert.equal(walk.claim.file, '3');
    assert.equal(walk.claim.taskVersion, 'v2');
    assert.deepEqual(walk.claim.actor, { id: 'a', session: 's1' });
    assert.deepEqual(walk.superseded, ['2']);
    // A release ends it; the next claim starts again from that claim.
    const after = activeClaim([c('a', '1'), c('a', '2'), { type: 'release', finished: false }, c('b', '3')]);
    assert.equal(after.claim.file, '3');
    assert.equal(after.claim.actor.id, 'b');
  });

  test('two clones racing for one task: exactly one wins', async () => {
    const p = fixtures.ready();
    const others = ['b', 'c', 'd'].map((n) => clone(p.root, p.remote, n));
    // Processes: a claim race needs separate programs pushing at the same time.
    const run = (dir, as) => new Promise((resolve) => {
      const child = spawn(process.execPath, [path.join(dir, '.harness/bin/task.mjs'), 'claim', 'DH-1', '--as', as], { cwd: dir, windowsHide: true });
      let err = '';
      child.stderr.on('data', (d) => (err += d));
      child.on('close', (code) => resolve({ as, code, err }));
    });
    const results = await Promise.all([run(p.project, 'codex:a'), ...others.map((d, i) => run(d, `codex:${'bcd'[i]}`))]);
    const winners = results.filter((r) => r.code === 0);
    assert.equal(winners.length, 1, JSON.stringify(results));
    for (const r of results.filter((x) => x.code !== 0)) assert.match(r.err, new RegExp(`claimed by ${winners[0].as}`));
  });
});
