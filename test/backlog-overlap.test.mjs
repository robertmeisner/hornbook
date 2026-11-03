import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { commitOnTaskBranch, git, makeReady, refine, setup, task, tmp, writeJsonFile } from './backlog-helpers.mjs';

const FUTURE = '2100-01-01T00:00:00.000Z';
const stage = (project, id) => task(project, ['status', id, '--json']).stage;
// One READY task per entry, created in order, so ordinals follow the entries.
function readyTasks(paths) {
  const { project } = setup(0);
  for (const [id, p] of Object.entries(paths)) {
    task(project, ['new', id], { as: 'claude:coord' });
    refine(project, id, 'claude:coord', { path: p });
    makeReady(project, id);
  }
  return project;
}
const overlaps = (project) => task(project, ['groom', '--json', '--no-fetch']).findings.filter((f) => f.rule === 'overlap').map((f) => `${f.task}: ${f.message}`).sort();

// Moves a claimed task forward one stage at a time until it reaches `to`, the way the flow test does.
function advance(project, id, to) {
  const t = tmp();
  const file = `${task(project, ['show', id, '--json']).meta.paths[0]}/${id}.txt`;
  const steps = {
    IMPLEMENTING: () => commitOnTaskBranch(project, id, file),
    REVIEW: () => {
      const base = task(project, ['status', id, '--json']).batchBaseline;
      const head = git(project, 'rev-parse', `origin/hb/task/${id}`);
      task(project, ['record', id, 'review', '--file', writeJsonFile(t, 'r.json', { base, head, findings: [] })], { as: 'claude:reviewer' });
    },
    VERIFY: () => {
      const reviewedHead = git(project, 'rev-parse', `origin/hb/task/${id}`);
      git(project, 'checkout', '-q', 'main');
      git(project, 'pull', '-q', 'origin', 'main');
      const before = git(project, 'rev-parse', 'HEAD');
      git(project, 'merge', '-q', '--squash', `origin/hb/task/${id}`);
      git(project, 'commit', '-qm', `integrate ${id}`);
      git(project, 'push', '-q', 'origin', 'main');
      const integrated = git(project, 'rev-parse', 'HEAD');
      task(project, ['record', id, 'verify', '--file', writeJsonFile(t, 'v.json', { integrated, integration: 'main', range: { base: before, head: integrated }, reviewedHead, checks: [{ name: 'test', exitCode: 0 }] })], { as: 'claude:coord' });
    },
    ACCEPTANCE: () => task(project, ['accept', id, '--channel', 'chat: accepted'], { as: 'human:robert' }),
  };
  for (let s = stage(project, id); s !== to; s = stage(project, id)) {
    assert.ok(steps[s], `cannot advance ${id} from ${s} to ${to}`);
    steps[s]();
  }
}

describe('backlog overlap by stage', () => {
  test('claims on tasks in VERIFY, ACCEPTANCE or DONE stop reserving paths but stay visible', () => {
    // next considers DH-4 before DH-5 before DH-6.
    const project = readyTasks({ 'DH-1': 'lib/v', 'DH-2': 'lib/a', 'DH-3': 'lib/d', 'DH-4': 'lib', 'DH-5': 'lib', 'DH-6': 'other/u' });
    for (const [id, to] of [['DH-1', 'VERIFY'], ['DH-2', 'ACCEPTANCE'], ['DH-3', 'DONE']]) {
      task(project, ['claim', id], { as: `codex:h${id.at(-1)}` });
      advance(project, id, to);
    }
    // AC1: next hands out a task whose only overlapping claims are on exempt stages.
    assert.equal(task(project, ['next', '--json'], { as: 'codex:w1' }).id, 'DH-4');
    // AC2: one IMPLEMENTING holder among three exempt ones refuses the claim, and next skips that candidate.
    assert.match(task(project, ['claim', 'DH-5'], { as: 'codex:w2', fail: true }), /DH-5 paths overlap DH-4, claimed by codex:w1/);
    assert.equal(task(project, ['next', '--json'], { as: 'codex:w3' }).id, 'DH-6');
    advance(project, 'DH-4', 'VERIFY');
    // AC1: claim succeeds with overlapping holders at VERIFY, ACCEPTANCE and DONE.
    task(project, ['claim', 'DH-5'], { as: 'codex:w2' });
    // AC2: a task's own retained claim keeps it exclusive at every stage.
    assert.match(task(project, ['claim', 'DH-1'], { as: 'codex:w9', fail: true }), /DH-1 is claimed by codex:h1/);
    // AC3: no pair is reported while one side is exempt.
    assert.deepEqual(overlaps(project), []);
    // AC5: retained claims stay listed in who, also once expired, and their receipts stay in history.
    const who = task(project, ['who', '--json', '--now', FUTURE, '--no-fetch']).claims;
    assert.deepEqual(who.map((c) => [c.task, c.actor.id, c.paths, c.expired]), [
      ['DH-1', 'codex:h1', ['lib/v'], true], ['DH-2', 'codex:h2', ['lib/a'], true], ['DH-3', 'codex:h3', ['lib/d'], true],
      ['DH-4', 'codex:w1', ['lib'], true], ['DH-5', 'codex:w2', ['lib'], true], ['DH-6', 'codex:w3', ['other/u'], true],
    ]);
    assert.ok(task(project, ['history', '--task', 'DH-3', '--json']).history.some((r) => r.type === 'claim' && r.actor.id === 'codex:h3'));
  });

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
