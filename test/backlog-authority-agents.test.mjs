import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fixtures, git, makeReady, task, tmp, writeJsonFile } from './backlog-helpers.mjs';

const status = (p, id) => task(p, ['status', id, '--json']);

describe('backlog authority and pauses', () => {
  test('next skips tasks the caller holds; record-batch writes only run receipts bound to their nodes', () => {
    const { project } = fixtures.tasks(2);
    makeReady(project, 'DH-1');
    makeReady(project, 'DH-2');
    task(project, ['claim', 'DH-1'], { as: 'codex:w1' });
    assert.equal(task(project, ['next', '--json'], { as: 'codex:w1' }).id, 'DH-2');
    const t = tmp();
    const forged = { receipts: [{ task: 'DH-1', type: 'owner-decision', outcome: 'reject', returnTo: 'REFINING', channel: 'x', actor: { kind: 'human', id: 'human:robert', host: 'human', model: 'none', session: 's' }, role: 'owner', run: 'r', node: 'n' }] };
    assert.match(task(project, ['record-batch', '--file', writeJsonFile(t, 'f.json', forged)], { as: 'codex:evil', fail: true }), /does not write owner-decision/);
    const fake = { receipts: [{ task: 'DH-1', type: 'grill', taskVersion: 'x', findings: [], actor: { kind: 'workflow-node', id: 'archon:other:grill', host: 'codex', model: 'm', session: 's' }, role: 'reviewer', run: 'r1', node: 'grill-r1' }] };
    assert.match(task(project, ['record-batch', '--file', writeJsonFile(t, 'g.json', fake)], { as: 'claude:coord', fail: true }), /must name actor archon:r1:grill-r1/);
  });
});

describe('ledger integrity and multiple agents', () => {
  test('a push refused by the remote is reported as refused, not as contention', () => {
    const p = fixtures.tasks(1);
    const hook = path.join(p.remote, 'hooks/pre-receive');
    fs.writeFileSync(hook, '#!/bin/sh\necho "denied by policy" >&2\nexit 1\n');
    fs.chmodSync(hook, 0o755);
    const err = task(p.project, ['new', 'x'], { as: 'claude:coord', fail: true });
    assert.doesNotMatch(err, /contention/);
    assert.match(err, /push failed|denied|rejected/);
  });

  test('two worktrees of one clone race for a task: exactly one wins and the other is told who holds it', async () => {
    const p = fixtures.ready();
    const second = path.join(p.root, 'wt2');
    git(p.project, 'worktree', 'add', '-q', '--detach', second, 'origin/main');
    fs.cpSync(path.join(p.project, '.harness/bin'), path.join(second, '.harness/bin'), { recursive: true });
    // Processes: a claim race needs separate programs pushing at the same time.
    const run = (dir, as) => new Promise((resolve) => {
      const child = spawn(process.execPath, [path.join(dir, '.harness/bin/task.mjs'), 'claim', 'DH-1', '--as', as], { cwd: dir, env: { ...process.env, HB_ACTOR: '' }, windowsHide: true });
      let err = '';
      child.stderr.on('data', (d) => (err += d));
      child.on('close', (code) => resolve({ as, code, err }));
    });
    const results = await Promise.all([run(p.project, 'codex:a'), run(second, 'codex:b')]);
    const winners = results.filter((r) => r.code === 0);
    assert.equal(winners.length, 1, JSON.stringify(results));
    assert.match(results.find((r) => r.code !== 0).err, new RegExp(`claimed by ${winners[0].as}`));
  });
});
