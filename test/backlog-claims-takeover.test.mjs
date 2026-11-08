import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { clone, commitOnTaskBranch, fixtures, makeReady, refine, task } from './backlog-helpers.mjs';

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
