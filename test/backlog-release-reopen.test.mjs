// DH-40: a release of finished work keeps the task's stage and evidence; an unfinished release still restarts it.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { advance, commitOnTaskBranch, fixtures, git, makeProject, makeReady, refine, run, sameInClone, setup, stageOf, task, tmp, writeJsonFile } from './backlog-helpers.mjs';

const FUTURE = '2100-01-01T00:00:00.000Z';
const status = (p, id = 'DH-1') => task(p, ['status', id, '--json']);
const allOk = (s) => s.gates.every((g) => g.ok);
const release = (p, id = 'DH-1') => run(p, ['release', id, '--reason', 'work is in the release'], { as: 'claude:coord' });
const typesAfter = (p, id, type) => {
  const h = task(p, ['history', '--task', id, '--json']).history;
  return h.slice(h.findLastIndex((r) => r.type === type) + 1).map((r) => r.type);
};

describe('finished releases', () => {
  test('after a finished release, a reject and a scope-change reopen the task as without it', () => {
    const { project } = fixtures.tasks(2);
    for (const id of ['DH-1', 'DH-2']) {
      makeReady(project, id);
      task(project, ['claim', id], { as: 'codex:w1' });
      advance(project, id, 'DONE');
    }
    assert.equal(release(project).status, 0);
    for (const id of ['DH-1', 'DH-2']) {
      const res = run(project, ['reject', id, '--to', 'IMPLEMENTING', '--reason', 'no', '--channel', 'chat: no', '--json'], { as: 'human:robert' });
      assert.equal(JSON.parse(res.stdout).stage, 'READY');
      assert.match(res.stderr, new RegExp(`note: ${id} moved from DONE to READY \\(owner reject\\)`));
    }
    for (const id of ['DH-1', 'DH-2']) {
      const res = run(project, ['scope-change', id, '--reason', 'wider', '--channel', 'chat'], { as: 'human:robert' });
      assert.match(res.stderr, new RegExp(`note: ${id} moved from READY to REFINING \\(scope-change\\)`));
      assert.equal(stageOf(project, id), 'REFINING');
    }
  });
});
