import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { advance, commitOnTaskBranch, setup, stageOf as stage, task, tmp, writeJsonFile } from './backlog-helpers.mjs';

const FUTURE = '2100-01-01T00:00:00.000Z';
// One READY task per entry, in one migrate write: the claims and stages below are what this file checks, not how a
// task reaches READY.
function readyTasks(paths) {
  const { project } = setup(0);
  const tasks = Object.entries(paths).map(([id, p], i) => ({
    meta: {
      id, title: id, labels: [], dependencies: [], ordinal: i + 1,
      po: 'human:robert', owner: 'human:robert', coordinator: 'claude:coord', implementer: 'pool:agents',
      baseline: 'main', integration: 'main', environment: 'local', paths: [p], permissions: 'none',
    },
    sections: {
      description: `Do ${id}.`, scope: 'The change.', excluded: 'Everything else.',
      acceptance: [{ checked: false, text: 'It works' }], dod: [{ checked: false, text: 'Tests pass' }], plan: 'Build it',
    },
    legacyStage: 'READY', history: `migrated test fixture ${id}`,
  }));
  task(project, ['migrate', '--manifest', writeJsonFile(tmp(), 'ready.json', { schema: 1, tasks }), '--json'], { as: 'claude:coord' });
  return project;
}
const overlaps = (project) => task(project, ['groom', '--json', '--no-fetch']).findings.filter((f) => f.rule === 'overlap').map((f) => `${f.task}: ${f.message}`).sort();

describe('backlog overlap by stage', () => {
  test('claims on active stages block, expired or not, and a holder that regresses blocks again', () => {
    const project = readyTasks({ 'DH-1': 'src/s', 'DH-2': 'src/s', 'DH-3': 'other/e', 'DH-4': 'src/s/y', 'DH-5': 'src/s/x' });
    task(project, ['claim', 'DH-1'], { as: 'codex:w1' });
    // AC2 and AC5: IMPLEMENTING blocks, next skips DH-2 and still hands out the unrelated DH-3.
    assert.match(task(project, ['claim', 'DH-2'], { as: 'codex:w2', fail: true }), /overlap DH-1/);
    assert.equal(task(project, ['next', '--json'], { as: 'codex:w2' }).id, 'DH-3');
    // AC5: an expired lease on an active task still blocks.
    assert.equal(task(project, ['who', '--json', '--now', FUTURE, '--no-fetch']).claims.find((c) => c.task === 'DH-1').expired, true);
    assert.match(task(project, ['claim', 'DH-2', '--now', FUTURE], { as: 'codex:w3', fail: true }), /overlap DH-1/);
    // AC2: REVIEW blocks.
    advance(project, 'DH-1', 'REVIEW');
    assert.match(task(project, ['claim', 'DH-2'], { as: 'codex:w3', fail: true }), /overlap DH-1/);
    advance(project, 'DH-1', 'VERIFY');
    task(project, ['claim', 'DH-4'], { as: 'codex:w4' });
    advance(project, 'DH-4', 'VERIFY');
    task(project, ['claim', 'DH-2'], { as: 'codex:w3' });
    advance(project, 'DH-2', 'REVIEW');
    // AC3: a REVIEW and VERIFY pair is not reported; DH-5 is held back by DH-2 only.
    assert.deepEqual(overlaps(project), []);
    assert.match(task(project, ['claim', 'DH-5'], { as: 'codex:w5', fail: true }), /overlap DH-2/);
    // AC4: a new commit on DH-1's branch is not covered by a review, so DH-1 derives REVIEW again.
    commitOnTaskBranch(project, 'DH-1', 'src/s/DH-1.txt');
    assert.equal(stage(project, 'DH-1'), 'REVIEW');
    assert.deepEqual(overlaps(project), ['DH-1: claimed paths overlap DH-2', 'DH-2: claimed paths overlap DH-1']);
    assert.match(task(project, ['claim', 'DH-5'], { as: 'codex:w5', fail: true }), /overlap DH-1/);
    assert.match(task(project, ['next'], { as: 'codex:w5', fail: true }), /no task is available/);
    // AC4 and AC5: nothing was released or revoked.
    assert.deepEqual(task(project, ['who', '--json']).claims.map((c) => [c.task, c.actor.id]), [['DH-1', 'codex:w1'], ['DH-2', 'codex:w3'], ['DH-3', 'codex:w2'], ['DH-4', 'codex:w4']]);
  });
});
