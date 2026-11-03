import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { clone, commitOnTaskBranch, gate, git, makeProject, makeReady, refine, setup, task, tmp, writeJsonFile } from './backlog-helpers.mjs';

describe('backlog claims', () => {
  test('claims are exclusive, overlap-checked, paused tasks refuse, and next hands out different tasks', () => {
    const { project } = setup(3);
    for (const id of ['DH-1', 'DH-2', 'DH-3']) makeReady(project, id);
    assert.match(task(project, ['claim', 'DH-1'], { fail: true }), /--as/);
    task(project, ['claim', 'DH-1'], { as: 'codex:w1' });
    assert.ok(git(project, 'ls-remote', 'origin', 'refs/heads/hb/task/DH-1'));
    assert.match(task(project, ['claim', 'DH-1'], { as: 'codex:w2', fail: true }), /claimed by codex:w1/);
    assert.match(task(project, ['claim', 'DH-1'], { as: 'human:robert', fail: true }), /claimed by/);
    task(project, ['pause', 'DH-3', '--reason', 'hold'], { as: 'claude:coord' });
    assert.match(task(project, ['claim', 'DH-3'], { as: 'codex:w2', fail: true }), /paused/);
    assert.equal(task(project, ['next', '--json'], { as: 'codex:w2' }).id, 'DH-2');
    assert.match(task(project, ['next'], { as: 'codex:w3', fail: true }), /no task is available/);
    task(project, ['resume', 'DH-3', '--channel', 'chat: go'], { as: 'human:robert' });
    assert.equal(task(project, ['next', '--json'], { as: 'codex:w3' }).id, 'DH-3');
    const who = task(project, ['who', '--json']).claims;
    assert.deepEqual(who.map((c) => [c.task, c.actor.id]), [['DH-1', 'codex:w1'], ['DH-2', 'codex:w2'], ['DH-3', 'codex:w3']]);
  });


  test('overlapping paths refuse the second claim', () => {
    const { project } = setup(2);
    refine(project, 'DH-2', 'claude:coord', { path: 'src/dh-1/sub' });
    for (const id of ['DH-1', 'DH-2']) makeReady(project, id);
    task(project, ['claim', 'DH-1'], { as: 'codex:w1' });
    assert.match(task(project, ['claim', 'DH-2'], { as: 'codex:w2', fail: true }), /overlap DH-1/);
  });


  test('release allows a takeover that continues on the same task branch and baseline', () => {
    const { project } = setup();
    makeReady(project, 'DH-1');
    task(project, ['claim', 'DH-1'], { as: 'codex:w1' });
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
    const p = setup();
    makeReady(p.project, 'DH-1');
    const others = ['b', 'c', 'd'].map((n) => clone(p.root, p.remote, n));
    const run = (dir, as) => new Promise((resolve) => {
      const child = spawn(process.execPath, [path.join(dir, '.harness/bin/task.mjs'), 'claim', 'DH-1', '--as', as], { cwd: dir });
      let err = '';
      child.stderr.on('data', (d) => (err += d));
      child.on('close', (code) => resolve({ as, code, err }));
    });
    const results = await Promise.all([run(p.project, 'codex:a'), ...others.map((d, i) => run(d, `codex:${'bcd'[i]}`))]);
    const winners = results.filter((r) => r.code === 0);
    assert.equal(winners.length, 1, JSON.stringify(results));
    for (const r of results.filter((x) => x.code !== 0)) assert.match(r.err, new RegExp(`claimed by ${winners[0].as}|contention`));
  });

});
