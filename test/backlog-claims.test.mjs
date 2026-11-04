import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { clone, commitOnTaskBranch, fixtures, gate, git, makeProject, makeReady, refine, task, tmp, writeJsonFile } from './backlog-helpers.mjs';

describe('backlog claims', () => {
  test('claims are exclusive, overlap-checked, paused tasks refuse, and next hands out different tasks', () => {
    const { project } = fixtures.tasks(3);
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
});
